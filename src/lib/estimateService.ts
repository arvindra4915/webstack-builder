import {
  deleteDoc,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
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

function computeDateKeyAndMaxSeq(existingEstimateNumbers: string[], dateIso: string): {
  dateKey: string;
  localMaxSeq: number;
} {
  const istToday = getIstDateIso();
  const clean = (dateIso || istToday).replace(/[^0-9]/g, '');
  const dateKey = clean.length === 8 ? clean : istToday.replace(/-/g, '');
  const prefix = `EST-${dateKey}-`;
  let localMaxSeq = 0;
  for (const raw of existingEstimateNumbers) {
    const num = raw.trim().toUpperCase();
    if (num.startsWith(prefix)) {
      const parsed = Number.parseInt(num.slice(prefix.length), 10);
      if (Number.isFinite(parsed) && parsed > localMaxSeq) {
        localMaxSeq = parsed;
      }
    }
  }
  return { dateKey, localMaxSeq };
}

/**
 * RS-15: Atomically reserves the next sequential Estimate Number for `(orgId, dateKey)`
 * using `/estimateCounters/{orgId}_{YYYYMMDD}` inside a Firestore transaction, and writes
 * the new Estimate document in the same transaction. Zero inventory collections touched.
 */
async function createEstimateAtomicallyWithCounter(params: {
  orgId: string;
  actorUid: string;
  dateIso: string;
  existingEstimateNumbers: string[];
  estimateId: string;
  buildDocData: (estimateNumber: string) => Record<string, unknown>;
}): Promise<string> {
  const { orgId, actorUid, dateIso, existingEstimateNumbers, estimateId, buildDocData } = params;
  const { dateKey, localMaxSeq } = computeDateKeyAndMaxSeq(existingEstimateNumbers, dateIso);
  const counterId = `${orgId}_${dateKey}`;
  const counterRef = doc(db, 'estimateCounters', counterId);
  const estimateRef = doc(db, 'estimates', estimateId);

  try {
    return await runTransaction(db, async (tx) => {
      const counterSnap = await tx.get(counterRef);
      const prevSeq = counterSnap.exists() ? Number(counterSnap.data().nextSeq) || 0 : 0;
      const nextSeq = Math.max(prevSeq, localMaxSeq) + 1;
      const estimateNumber = `EST-${dateKey}-${String(nextSeq).padStart(4, '0')}`;

      if (counterSnap.exists()) {
        tx.update(counterRef, {
          nextSeq,
          updatedBy: actorUid,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(counterRef, {
          workspaceId: orgId,
          organizationId: orgId,
          dateKey,
          nextSeq,
          updatedBy: actorUid,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(estimateRef, buildDocData(estimateNumber));
      return estimateNumber;
    });
  } catch (err) {
    // Offline fallback only when Firestore cannot execute transactions due to network unavailability
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('offline') || msg.includes('unavailable') || msg.includes('network')) {
      const fallbackNum = generateEstimateNumber(existingEstimateNumbers, dateIso);
      await setDoc(estimateRef, buildDocData(fallbackNum));
      return fallbackNum;
    }
    throw err;
  }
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
  const estimateId = makeIdempotencyKey('est');
  const status: 'DRAFT' | 'FINALIZED' = input.status === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';

  try {
    const estimateNumber = await createEstimateAtomicallyWithCounter({
      orgId,
      actorUid: actor.uid,
      dateIso: normalized.estimateDate,
      existingEstimateNumbers,
      estimateId,
      buildDocData: (allocatedNumber) => ({
        workspaceId: orgId,
        organizationId: orgId,
        estimateNumber: allocatedNumber,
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
      }),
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
      workspaceId: orgId,
      organizationId: orgId,
      revisionNumber: Math.max(1, existing.revisionNumber || 1),
      sourceEstimateNumber: existing.sourceEstimateNumber ?? '',
      convertedJobCardNumber: '',
      convertedAt: '',
      ...(!existing.createdByUid?.trim() ? { createdByUid: actor.uid } : {}),
      ...(!existing.createdBy?.trim()
        ? { createdBy: actor.displayName.trim().slice(0, 120) || 'User' }
        : {}),
      ...(!existing.createdAt?.trim() ? { createdAt: serverTimestamp() } : {}),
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
  if (existing.status === nextStatus) {
    return;
  }
  if (existing.status === 'DRAFT' && nextStatus !== 'FINALIZED') {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Finalize the draft estimate before marking it Accepted or Rejected.'
    );
  }

  try {
    const updatePayload =
      existing.status === 'DRAFT'
        ? {
            workspaceId: orgId,
            organizationId: orgId,
            revisionNumber: Math.max(1, existing.revisionNumber || 1),
            sourceEstimateNumber: existing.sourceEstimateNumber ?? '',
            customerMobile: existing.customerMobile ?? '',
            items: existing.items,
            computerCharges: sanitizeNonNegativeNumber(existing.computerCharges),
            labourCharges: sanitizeNonNegativeNumber(existing.labourCharges),
            otherCharges: sanitizeNonNegativeNumber(existing.otherCharges),
            otherChargesLabel: existing.otherChargesLabel ?? '',
            discountAmount: sanitizeNonNegativeNumber(existing.discountAmount),
            gstEnabled: Boolean(existing.gstEnabled),
            gstType: existing.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE',
            gstRate: sanitizeGstRate(existing.gstRate ?? 0),
            gstin: existing.gstin ?? '',
            partsSubtotal: sanitizeNonNegativeNumber(existing.partsSubtotal),
            additionalChargesTotal: sanitizeNonNegativeNumber(existing.additionalChargesTotal),
            taxableAmount: sanitizeNonNegativeNumber(existing.taxableAmount),
            cgstAmount: sanitizeNonNegativeNumber(existing.cgstAmount),
            sgstAmount: sanitizeNonNegativeNumber(existing.sgstAmount),
            igstAmount: sanitizeNonNegativeNumber(existing.igstAmount),
            gstAmount: sanitizeNonNegativeNumber(existing.gstAmount),
            grandTotal: sanitizeNonNegativeNumber(existing.grandTotal),
            notes: existing.notes ?? '',
            termsAndConditions: existing.termsAndConditions ?? '',
            ...(!existing.createdByUid?.trim() ? { createdByUid: actor.uid } : {}),
            ...(!existing.createdBy?.trim()
              ? { createdBy: actor.displayName.trim().slice(0, 120) || 'User' }
              : {}),
            ...(!existing.createdAt?.trim() ? { createdAt: serverTimestamp() } : {}),
            status: nextStatus,
            convertedJobCardNumber: '',
            convertedAt: '',
            updatedAt: serverTimestamp(),
          }
        : {
            status: nextStatus,
            convertedJobCardNumber: '',
            convertedAt: '',
            updatedAt: serverTimestamp(),
          };

    await updateDoc(doc(db, 'estimates', existing.id), updatePayload);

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

  const today = getIstDateIso();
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
    manualCharges:
      Array.isArray(source.manualCharges) && source.manualCharges.length > 0
        ? source.manualCharges.map((mc, idx) => ({
            ...mc,
            id: `mc_${idx + 1}_${Date.now().toString(36)}`,
            gstEnabled: isSourceComponent
              ? Boolean(mc.gstEnabled)
              : legacyActive && mc.amount > 0,
            gstRate: isSourceComponent
              ? Boolean(mc.gstEnabled)
                ? sanitizeGstRate(mc.gstRate ?? 0)
                : 0
              : legacyRate,
          }))
        : undefined,
    discountAmount: source.discountAmount,
    gstMode: 'COMPONENT',
    gstType: source.gstType,
    gstin: source.gstin,
    notes: source.notes,
    termsAndConditions: source.termsAndConditions,
    status: 'DRAFT',
  });

  try {
    const estimateNumber = await createEstimateAtomicallyWithCounter({
      orgId,
      actorUid: actor.uid,
      dateIso: today,
      existingEstimateNumbers,
      estimateId,
      buildDocData: (allocatedNumber) => ({
        workspaceId: orgId,
        organizationId: orgId,
        estimateNumber: allocatedNumber,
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
      }),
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
