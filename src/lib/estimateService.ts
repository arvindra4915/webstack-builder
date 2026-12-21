import { getIstDateIso } from './dateUtils.ts';
import type {
  Estimate,
  EstimateGstType,
  EstimateInputPayload,
  EstimateItem,
  EstimateManualCharge,
  EstimateStatus,
  UserProfile,
} from '../types/rackstock.ts';
import { d1Rpc } from './d1Client.ts';
import {
  calculateEstimateLineAmount,
  calculateEstimateTotals,
  roundCurrency,
  sanitizeDiscountPercent,
  sanitizeGstRate,
  sanitizeNonNegativeNumber,
  sanitizePositiveQuantity,
} from './estimateCalculations.ts';
import {
  sanitizePartNumber,
  sanitizeTextInput,
  sanitizeVehicleNumber,
} from './inputSanitizer.ts';
import {
  BusinessRuleError,
  isAdminRole,
  isStoreOperatorRole,
  resolveActorOrgId,
} from './inventoryService.ts';

/**
 * NOTE ON STOCK SAFETY:
 * This module intentionally has ZERO access to inventory stock tables or mutation endpoints.
 * Every Estimate operation is architecturally incapable of mutating or deducting inventory stock.
 */

function normalizeEstimateItems(rawItems: EstimateItem[]): EstimateItem[] {
  const cleaned: EstimateItem[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const partNumber = sanitizePartNumber(raw.partNumber).toUpperCase();
    const description = sanitizeTextInput(raw.description, { maxLength: 300 });
    const quantity = sanitizePositiveQuantity(raw.quantity);
    const rate = sanitizeNonNegativeNumber(raw.rate);
    const gstEnabled = Boolean(raw.gstEnabled);
    const gstRate = gstEnabled ? sanitizeGstRate(raw.gstRate ?? 0) : 0;

    if (!partNumber) {
      throw new BusinessRuleError('INVALID_INPUT', `Part row ${i + 1}: Part Number is required.`);
    }
    if (!description) {
      throw new BusinessRuleError('INVALID_INPUT', `Part row ${i + 1}: Part Description is required.`);
    }
    if (quantity <= 0) {
      throw new BusinessRuleError('INVALID_INPUT', `Part row ${i + 1}: Quantity must be greater than 0.`);
    }

    const amount = calculateEstimateLineAmount(quantity, rate);
    const discountPercent = sanitizeDiscountPercent(raw.discountPercent ?? 0);
    const discountAmount =
      discountPercent > 0 ? roundCurrency((amount * discountPercent) / 100) : 0;
    const safeId =
      String(raw.id ?? '')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 64) || `item_${i + 1}_${Date.now().toString(36)}`;

    cleaned.push({
      id: safeId,
      partId: String(raw.partId ?? '').trim().slice(0, 128),
      partNumber,
      description,
      quantity,
      rate,
      amount,
      discountPercent,
      discountAmount,
      isManualPart: Boolean(raw.isManualPart || !String(raw.partId ?? '').trim()),
      referenceStockAtCreation: sanitizeNonNegativeNumber(raw.referenceStockAtCreation ?? 0),
      gstEnabled,
      gstRate,
    });
  }

  if (cleaned.length === 0) {
    throw new BusinessRuleError('INVALID_INPUT', 'Add at least one part item to save an estimate.');
  }
  if (cleaned.length > 100) {
    throw new BusinessRuleError('INVALID_INPUT', 'An estimate can contain at most 100 part items.');
  }

  return cleaned;
}

function normalizeManualCharges(rawCharges?: EstimateManualCharge[]): EstimateManualCharge[] {
  if (!Array.isArray(rawCharges) || rawCharges.length === 0) return [];
  const cleaned: EstimateManualCharge[] = [];
  for (let i = 0; i < rawCharges.length; i++) {
    const raw = rawCharges[i];
    const label = sanitizeTextInput(raw.label, { maxLength: 80 });
    const amount = sanitizeNonNegativeNumber(raw.amount);
    const gstEnabled = Boolean(raw.gstEnabled);
    const gstRate = gstEnabled ? sanitizeGstRate(raw.gstRate ?? 0) : 0;

    if (!label && amount <= 0) {
      continue;
    }
    if (!label) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        `Manual charge row ${i + 1}: Description / Work Name is required.`
      );
    }

    const safeId =
      String(raw.id ?? '')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 64) || `mc_${i + 1}_${Date.now().toString(36)}`;

    cleaned.push({
      id: safeId,
      label,
      amount,
      gstEnabled,
      gstRate,
    });
  }

  if (cleaned.length > 50) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'An estimate can contain at most 50 manual charge rows.'
    );
  }
  return cleaned;
}

function summarizeManualChargesForLegacyFields(
  charges: EstimateManualCharge[],
  fallbackAmount: number,
  fallbackLabel: string,
  fallbackGstEnabled: boolean,
  fallbackGstRate: number
): {
  otherCharges: number;
  otherChargesLabel: string;
  otherGstEnabled: boolean;
  otherGstRate: number;
} {
  if (charges.length === 0) {
    return {
      otherCharges: fallbackAmount,
      otherChargesLabel: fallbackLabel,
      otherGstEnabled: fallbackGstEnabled,
      otherGstRate: fallbackGstRate,
    };
  }
  const totalAmount = charges.reduce((sum, c) => sum + c.amount, 0);
  const combinedLabel =
    charges.length === 1
      ? charges[0].label
      : charges.map((c) => c.label).join(', ').slice(0, 80);
  const enabledRates = new Set(
    charges.filter((c) => c.gstEnabled && c.gstRate > 0).map((c) => c.gstRate)
  );
  return {
    otherCharges: Math.round((totalAmount + Number.EPSILON) * 100) / 100,
    otherChargesLabel: combinedLabel,
    otherGstEnabled: charges.some((c) => c.gstEnabled),
    otherGstRate: enabledRates.size === 1 ? Array.from(enabledRates)[0] : 0,
  };
}

function normalizePayload(input: EstimateInputPayload) {
  const estimateDate = sanitizeTextInput(input.estimateDate, { maxLength: 20 });
  const vehicleNumber = sanitizeVehicleNumber(input.vehicleNumber);
  const customerName = sanitizeTextInput(input.customerName, { maxLength: 120 });
  const customerMobile = sanitizeTextInput(input.customerMobile, { maxLength: 30 });

  if (!estimateDate || estimateDate.length < 4) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate Date is required.');
  }
  if (!vehicleNumber) {
    throw new BusinessRuleError('INVALID_INPUT', 'Vehicle Registration Number is required.');
  }
  if (!customerName) {
    throw new BusinessRuleError('INVALID_INPUT', 'Customer Name is required.');
  }

  const baseItems = normalizeEstimateItems(input.items);
  const computerCharges = sanitizeNonNegativeNumber(input.computerCharges);
  const computerGstEnabled = Boolean(input.computerGstEnabled);
  const computerGstRate = computerGstEnabled ? sanitizeGstRate(input.computerGstRate ?? 0) : 0;

  const labourCharges = sanitizeNonNegativeNumber(input.labourCharges);
  const labourGstEnabled = Boolean(input.labourGstEnabled);
  const labourGstRate = labourGstEnabled ? sanitizeGstRate(input.labourGstRate ?? 0) : 0;

  const hasManualInputArray = Array.isArray(input.manualCharges);
  const baseManualCharges = hasManualInputArray
    ? normalizeManualCharges(input.manualCharges)
    : [];

  const legacyOtherCharges = sanitizeNonNegativeNumber(input.otherCharges);
  const legacyOtherChargesLabel = sanitizeTextInput(input.otherChargesLabel, { maxLength: 80 });
  const legacyOtherGstEnabled = Boolean(input.otherGstEnabled);
  const legacyOtherGstRate = legacyOtherGstEnabled
    ? sanitizeGstRate(input.otherGstRate ?? 0)
    : 0;

  const otherRollup = hasManualInputArray
    ? summarizeManualChargesForLegacyFields(baseManualCharges, 0, '', false, 0)
    : {
        otherCharges: legacyOtherCharges,
        otherChargesLabel: legacyOtherChargesLabel,
        otherGstEnabled: legacyOtherGstEnabled,
        otherGstRate: legacyOtherGstRate,
      };

  const rawDiscount = sanitizeNonNegativeNumber(input.discountAmount);
  const gstType: EstimateGstType = input.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE';
  const gstin = sanitizeTextInput(input.gstin, { maxLength: 30, uppercase: true });
  const notes = sanitizeTextInput(input.notes, { maxLength: 500, multiline: true });
  const termsAndConditions = sanitizeTextInput(input.termsAndConditions, {
    maxLength: 1000,
    multiline: true,
  });

  const totals = calculateEstimateTotals({
    items: baseItems,
    computerCharges,
    computerGstEnabled,
    computerGstRate,
    labourCharges,
    labourGstEnabled,
    labourGstRate,
    otherCharges: otherRollup.otherCharges,
    otherChargesLabel: otherRollup.otherChargesLabel,
    otherGstEnabled: otherRollup.otherGstEnabled,
    otherGstRate: otherRollup.otherGstRate,
    manualCharges: hasManualInputArray ? baseManualCharges : undefined,
    discountAmount: rawDiscount,
    gstMode: 'COMPONENT',
    gstType,
  });

  const items: EstimateItem[] = baseItems.map((item, idx) => {
    const calc = totals.itemCalculations[idx];
    return {
      ...item,
      discountPercent: calc.discountPercent ?? item.discountPercent ?? 0,
      discountAmount: calc.itemDiscountAmount ?? item.discountAmount ?? 0,
      gstEnabled: calc.gstEnabled,
      gstRate: calc.gstRate,
      taxableAmount: calc.taxableAmount,
      cgstAmount: calc.cgstAmount,
      sgstAmount: calc.sgstAmount,
      igstAmount: calc.igstAmount,
      gstAmount: calc.gstAmount,
      lineTotal: calc.lineTotal,
    };
  });

  const manualCharges: EstimateManualCharge[] = baseManualCharges.map((mc, idx) => {
    const calc = totals.manualChargeCalculations?.[idx];
    if (!calc) return mc;
    return {
      ...mc,
      gstEnabled: calc.gstEnabled,
      gstRate: calc.gstRate,
      taxableAmount: calc.taxableAmount,
      cgstAmount: calc.cgstAmount,
      sgstAmount: calc.sgstAmount,
      igstAmount: calc.igstAmount,
      gstAmount: calc.gstAmount,
      lineTotal: calc.lineTotal,
    };
  });

  return {
    estimateDate,
    vehicleNumber,
    customerName,
    customerMobile,
    items,
    computerCharges,
    computerGstEnabled,
    computerGstRate,
    computerTaxableAmount: totals.computerTaxableAmount,
    computerGstAmount: totals.computerGstAmount,
    labourCharges,
    labourGstEnabled,
    labourGstRate,
    labourTaxableAmount: totals.labourTaxableAmount,
    labourGstAmount: totals.labourGstAmount,
    otherCharges: otherRollup.otherCharges,
    otherChargesLabel: otherRollup.otherChargesLabel,
    otherGstEnabled: otherRollup.otherGstEnabled,
    otherGstRate: otherRollup.otherGstRate,
    otherTaxableAmount: totals.otherTaxableAmount,
    otherGstAmount: totals.otherGstAmount,
    manualCharges,
    discountAmount: totals.discountAmount,
    gstMode: 'COMPONENT' as const,
    gstEnabled: totals.anyGstEnabled,
    gstType,
    gstRate: totals.effectiveUniformGstRate,
    gstin,
    partsSubtotal: totals.partsSubtotal,
    partsDiscountTotal: totals.partsDiscountTotal ?? 0,
    additionalChargesTotal: totals.additionalChargesTotal,
    nonTaxableAmount: totals.nonTaxableAmount,
    taxableAmount: totals.taxableAmount,
    cgstAmount: totals.cgstAmount,
    sgstAmount: totals.sgstAmount,
    igstAmount: totals.igstAmount,
    gstAmount: totals.gstAmount,
    grandTotal: totals.grandTotal,
    notes,
    termsAndConditions,
  };
}

export async function createEstimate(
  actor: UserProfile,
  input: EstimateInputPayload,
  _existingEstimateNumbers: string[]
): Promise<{ id: string; estimateNumber: string }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to create estimates.');
  }

  resolveActorOrgId(actor);
  const normalized = normalizePayload(input);
  const status: 'DRAFT' | 'FINALIZED' = input.status === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';

  const res = await d1Rpc<{ id: string; estimateNumber: string }>('createEstimate', {
    payload: {
      ...normalized,
      status,
    },
  });
  return { id: res.id, estimateNumber: res.estimateNumber };
}

export async function updateDraftEstimate(
  actor: UserProfile,
  existing: Estimate,
  input: EstimateInputPayload
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to edit estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  if (existing.organizationId !== orgId && existing.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }
  if (existing.status !== 'DRAFT') {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Finalized estimates are snapshot-locked and cannot be edited directly. Create a duplicate / new revision instead.'
    );
  }

  const normalized = normalizePayload(input);
  const nextStatus: 'DRAFT' | 'FINALIZED' = input.status === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';

  await d1Rpc('updateDraftEstimate', {
    estimateId: existing.id,
    payload: {
      ...normalized,
      status: nextStatus,
    },
  });
}

export async function updateEstimateStatus(
  actor: UserProfile,
  existing: Estimate,
  nextStatus: Exclude<EstimateStatus, 'DRAFT' | 'CONVERTED'>
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to change estimate status.');
  }
  const orgId = resolveActorOrgId(actor);
  if (existing.organizationId !== orgId && existing.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }
  if (existing.status === 'CONVERTED') {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Converted estimates are permanently locked.'
    );
  }
  if (existing.status === nextStatus) {
    return;
  }
  if (existing.status === 'DRAFT' && nextStatus !== 'FINALIZED') {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Finalize the draft estimate before marking it Accepted or Rejected.'
    );
  }

  await d1Rpc('updateEstimateStatus', {
    estimateId: existing.id,
    nextStatus,
  });
}

export async function duplicateEstimate(
  actor: UserProfile,
  source: Estimate,
  _existingEstimateNumbers: string[]
): Promise<{ id: string; estimateNumber: string }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to duplicate estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  if (source.organizationId !== orgId && source.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }
  void getIstDateIso;

  const res = await d1Rpc<{ id: string; estimateNumber: string }>('duplicateEstimate', {
    estimateId: source.id,
  });
  return { id: res.id, estimateNumber: res.estimateNumber };
}

/**
 * Marks an Estimate as CONVERTED **ONLY AFTER** the existing Job Card workflow
 * has successfully persisted its Part Entries and atomically deducted stock.
 */
export async function markEstimateConverted(
  actor: UserProfile,
  existing: Estimate,
  jobCardNumber: string
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to convert estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  if (existing.organizationId !== orgId && existing.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }
  if (existing.status === 'CONVERTED') {
    return;
  }
  const cleanJc = jobCardNumber.trim().toUpperCase().slice(0, 50);
  if (!cleanJc) {
    throw new BusinessRuleError('INVALID_INPUT', 'Job Card Number is required to mark estimate converted.');
  }

  await d1Rpc('markEstimateConverted', {
    estimateId: existing.id,
    jobCardNumber: cleanJc,
  });
}

export async function deleteEstimateRecord(
  actor: UserProfile,
  existing: Estimate
): Promise<void> {
  const canDelete =
    existing.status === 'DRAFT'
      ? isStoreOperatorRole(actor.role)
      : isAdminRole(actor.role);

  if (!canDelete) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      existing.status === 'DRAFT'
        ? 'You do not have permission to delete estimates.'
        : 'Only Store Admins can delete finalized or historical estimates.'
    );
  }

  const orgId = resolveActorOrgId(actor);
  if (existing.organizationId !== orgId && existing.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }

  await d1Rpc('deleteEstimate', {
    estimateId: existing.id,
  });
}
