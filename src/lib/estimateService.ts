import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type {
  Estimate,
  EstimateGstType,
  EstimateInputPayload,
  EstimateItem,
  EstimateStatus,
  UserProfile,
} from '../types/rackstock.ts';
import {
  calculateEstimateLineAmount,
  calculateEstimateTotals,
  generateEstimateNumber,
  sanitizeGstRate,
  sanitizeNonNegativeNumber,
  sanitizePositiveQuantity,
} from './estimateCalculations.ts';
import { OperationType, db, handleFirestoreError } from './firebase.ts';
import {
  sanitizePartNumber,
  sanitizeTextInput,
  sanitizeVehicleNumber,
} from './inputSanitizer.ts';
import {
  BusinessRuleError,
  isAdminRole,
  isStoreOperatorRole,
  makeIdempotencyKey,
  resolveActorOrgId,
  writeAuditLog,
} from './inventoryService.ts';

/**
 * NOTE ON STOCK SAFETY:
 * This module intentionally has ZERO access to `stockBalances`, `movements`,
 * `parts`, or `racks` collections. Every Estimate operation is architecturally
 * incapable of mutating or deducting inventory stock.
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

  const otherCharges = sanitizeNonNegativeNumber(input.otherCharges);
  const otherChargesLabel = sanitizeTextInput(input.otherChargesLabel, { maxLength: 80 });
  const otherGstEnabled = Boolean(input.otherGstEnabled);
  const otherGstRate = otherGstEnabled ? sanitizeGstRate(input.otherGstRate ?? 0) : 0;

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
    otherCharges,
    otherChargesLabel,
    otherGstEnabled,
    otherGstRate,
    discountAmount: rawDiscount,
    gstMode: 'COMPONENT',
    gstType,
  });

  const items: EstimateItem[] = baseItems.map((item, idx) => {
    const calc = totals.itemCalculations[idx];
    return {
      ...item,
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
    otherCharges,
    otherChargesLabel,
    otherGstEnabled,
    otherGstRate,
    otherTaxableAmount: totals.otherTaxableAmount,
    otherGstAmount: totals.otherGstAmount,
    discountAmount: totals.discountAmount,
    gstMode: 'COMPONENT' as const,
    gstEnabled: totals.anyGstEnabled,
    gstType,
    gstRate: totals.effectiveUniformGstRate,
    gstin,
    partsSubtotal: totals.partsSubtotal,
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
  existingEstimateNumbers: string[]
): Promise<{ id: string; estimateNumber: string }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to create estimates.');
  }

  const orgId = resolveActorOrgId(actor);
  const normalized = normalizePayload(input);
  const estimateNumber = generateEstimateNumber(existingEstimateNumbers, normalized.estimateDate);
  const estimateId = makeIdempotencyKey('est');
  const status: 'DRAFT' | 'FINALIZED' = input.status === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';

  try {
    await setDoc(doc(db, 'estimates', estimateId), {
      workspaceId: orgId,
      organizationId: orgId,
      estimateNumber,
      revisionNumber: 1,
      sourceEstimateNumber: '',
      ...normalized,
      status,
      convertedJobCardNumber: '',
      convertedAt: '',
      createdByUid: actor.uid,
      createdBy: actor.displayName.trim().slice(0, 120) || 'User',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(
      actor,
      'ESTIMATE_CREATED',
      'estimate',
      estimateId,
      `Created ${status} estimate ${estimateNumber} for ${normalized.vehicleNumber} (${normalized.customerName}) — ₹${normalized.grandTotal.toLocaleString('en-IN')}`
    );

    return { id: estimateId, estimateNumber };
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.CREATE, `estimates/${estimateId}`);
  }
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

  try {
    await updateDoc(doc(db, 'estimates', existing.id), {
      ...normalized,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(
      actor,
      nextStatus === 'FINALIZED' ? 'ESTIMATE_FINALIZED' : 'ESTIMATE_UPDATED',
      'estimate',
      existing.id,
      `${nextStatus === 'FINALIZED' ? 'Finalized' : 'Updated'} estimate ${existing.estimateNumber} for ${normalized.vehicleNumber} — ₹${normalized.grandTotal.toLocaleString('en-IN')}`
    );
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `estimates/${existing.id}`);
  }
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
  if (existing.status === 'DRAFT' && nextStatus !== 'FINALIZED') {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Finalize the draft estimate before marking it Accepted or Rejected.'
    );
  }

  try {
    await updateDoc(doc(db, 'estimates', existing.id), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(
      actor,
      `ESTIMATE_${nextStatus}`,
      'estimate',
      existing.id,
      `Marked estimate ${existing.estimateNumber} (${existing.vehicleNumber}) as ${nextStatus}`
    );
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `estimates/${existing.id}`);
  }
}

export async function duplicateEstimate(
  actor: UserProfile,
  source: Estimate,
  existingEstimateNumbers: string[]
): Promise<{ id: string; estimateNumber: string }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'You do not have permission to duplicate estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  if (source.organizationId !== orgId && source.workspaceId !== orgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'Estimate does not belong to your store.');
  }

  const today = new Date().toISOString().slice(0, 10);
  const estimateNumber = generateEstimateNumber(existingEstimateNumbers, today);
  const estimateId = makeIdempotencyKey('est');
  const nextRevision = Math.min(1000, Math.max(1, (source.revisionNumber || 1) + 1));

  // Snapshot copy into a fresh COMPONENT-mode Draft so the original estimate stays completely untouched
  const isSourceComponent = source.gstMode === 'COMPONENT';
  const legacyRate = !isSourceComponent && source.gstEnabled ? sanitizeGstRate(source.gstRate) : 0;
  const legacyActive = !isSourceComponent && Boolean(source.gstEnabled) && legacyRate > 0;

  const clonedPayload = normalizePayload({
    estimateDate: today,
    vehicleNumber: source.vehicleNumber,
    customerName: source.customerName,
    customerMobile: source.customerMobile,
    items: source.items.map((item, idx) => ({
      ...item,
      id: `item_${idx + 1}_${Date.now().toString(36)}`,
      gstEnabled: isSourceComponent ? Boolean(item.gstEnabled) : legacyActive,
      gstRate: isSourceComponent
        ? Boolean(item.gstEnabled)
          ? sanitizeGstRate(item.gstRate ?? 0)
          : 0
        : legacyRate,
    })),
    computerCharges: source.computerCharges,
    computerGstEnabled: isSourceComponent
      ? Boolean(source.computerGstEnabled)
      : legacyActive && source.computerCharges > 0,
    computerGstRate: isSourceComponent
      ? Boolean(source.computerGstEnabled)
        ? sanitizeGstRate(source.computerGstRate ?? 0)
        : 0
      : source.computerCharges > 0
        ? legacyRate
        : 0,
    labourCharges: source.labourCharges,
    labourGstEnabled: isSourceComponent
      ? Boolean(source.labourGstEnabled)
      : legacyActive && source.labourCharges > 0,
    labourGstRate: isSourceComponent
      ? Boolean(source.labourGstEnabled)
        ? sanitizeGstRate(source.labourGstRate ?? 0)
        : 0
      : source.labourCharges > 0
        ? legacyRate
        : 0,
    otherCharges: source.otherCharges,
    otherChargesLabel: source.otherChargesLabel,
    otherGstEnabled: isSourceComponent
      ? Boolean(source.otherGstEnabled)
      : legacyActive && source.otherCharges > 0,
    otherGstRate: isSourceComponent
      ? Boolean(source.otherGstEnabled)
        ? sanitizeGstRate(source.otherGstRate ?? 0)
        : 0
      : source.otherCharges > 0
        ? legacyRate
        : 0,
    discountAmount: source.discountAmount,
    gstMode: 'COMPONENT',
    gstType: source.gstType,
    gstin: source.gstin,
    notes: source.notes,
    termsAndConditions: source.termsAndConditions,
    status: 'DRAFT',
  });

  try {
    await setDoc(doc(db, 'estimates', estimateId), {
      workspaceId: orgId,
      organizationId: orgId,
      estimateNumber,
      revisionNumber: nextRevision,
      sourceEstimateNumber: source.estimateNumber,
      ...clonedPayload,
      status: 'DRAFT',
      convertedJobCardNumber: '',
      convertedAt: '',
      createdByUid: actor.uid,
      createdBy: actor.displayName.trim().slice(0, 120) || 'User',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(
      actor,
      'ESTIMATE_DUPLICATED',
      'estimate',
      estimateId,
      `Duplicated ${source.estimateNumber} into new Draft ${estimateNumber} (Rev ${nextRevision})`
    );

    return { id: estimateId, estimateNumber };
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.CREATE, `estimates/${estimateId}`);
  }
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
    return; // Idempotent guard against duplicate conversion calls
  }
  const cleanJc = jobCardNumber.trim().toUpperCase().slice(0, 50);
  if (!cleanJc) {
    throw new BusinessRuleError('INVALID_INPUT', 'Job Card Number is required to mark estimate converted.');
  }

  try {
    await updateDoc(doc(db, 'estimates', existing.id), {
      status: 'CONVERTED',
      convertedJobCardNumber: cleanJc,
      convertedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });

    await writeAuditLog(
      actor,
      'ESTIMATE_CONVERTED_TO_JOB_CARD',
      'estimate',
      existing.id,
      `Converted estimate ${existing.estimateNumber} to Job Card ${cleanJc} (${existing.vehicleNumber})`
    );
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `estimates/${existing.id}`);
  }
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

  try {
    await deleteDoc(doc(db, 'estimates', existing.id));
    await writeAuditLog(
      actor,
      'ESTIMATE_DELETED',
      'estimate',
      existing.id,
      `Deleted estimate ${existing.estimateNumber} (${existing.status}, ${existing.vehicleNumber})`
    );
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    handleFirestoreError(err, OperationType.DELETE, `estimates/${existing.id}`);
  }
}
