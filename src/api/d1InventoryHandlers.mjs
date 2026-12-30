import {
  ApiRuleError,
  buildAuditLogStmt,
  buildBumpOrgRevStmt,
  buildOptimisticUpdateRecordStmts,
  buildSoftDeleteRecordStmt,
  buildUpsertRecordStmt,
  executeBatchedStatements,
  extractDispenseIdFromMovementId,
  extractDrumIdFromRackId,
  getIstDateIso,
  getOrgRev,
  getRecord,
  getSettingsDocId,
  isAdminRole,
  isOilDrumRackId,
  isStoreOperatorRole,
  listRecordsByWorkspace,
  makeBalanceId,
  makeIdempotencyKey,
  makeOilDispenseMovementId,
  makeOilDrumRackId,
  makeOrgScopedId,
  normalizePartCode,
  parseAlternatePartNos,
  resolveActorOrgId,
  roundLubricantQty,
  roundStockQty,
  runWithOptimisticRetry,
  sanitizeCompatibleModels,
  sanitizeId,
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeText,
  sanitizeVehicleNumber,
} from './d1Helpers.mjs';

function roundCurrency(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function sanitizeNonNegative(raw, max = 1_000_000_000) {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return roundCurrency(Math.min(num, max));
}

function sanitizePositiveQty(raw, max = 100_000_000) {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(roundCurrency(num), max);
}

function sanitizeGstRate(raw) {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return roundCurrency(Math.min(num, 100));
}

function parseFlexibleDateToIso(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return str.slice(0, 20);
}

function sanitizeCompanyName(raw) {
  return sanitizeText(raw, { maxLength: 120 });
}

function sanitizeCompanyAddress(raw) {
  return sanitizeText(raw, { maxLength: 300, multiline: true });
}

function sanitizeCompanyLogoDataUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/') && s.length <= 280_000) return s;
  return '';
}

function assertOrgOwnership(record, orgId, label = 'Record') {
  if (!record || !record.data) {
    throw new ApiRuleError(404, 'INVALID_INPUT', `${label} not found.`);
  }
  const recOrg = String(record.row.workspace_id || record.data.workspaceId || record.data.organizationId || '').trim();
  if (recOrg !== orgId) {
    throw new ApiRuleError(403, 'INVALID_INPUT', `Cross-store ${label.toLowerCase()} access denied.`);
  }
}

// ============================================================================
// Lubricant Drum Math & Normalization
// ============================================================================

function resolveDrumBaselineLitres(drum) {
  const capacityLitres = Math.max(0, roundLubricantQty(Number(drum.capacityLitres) || 0));
  if (
    drum.openingStockLitres !== undefined &&
    drum.openingStockLitres !== null &&
    Number.isFinite(Number(drum.openingStockLitres))
  ) {
    const rawOpening = Math.max(0, roundLubricantQty(Number(drum.openingStockLitres)));
    return capacityLitres > 0 ? Math.min(capacityLitres, rawOpening) : rawOpening;
  }
  return capacityLitres;
}

function computeDrumMetrics(drum) {
  const capacityLitres = Math.max(0, roundLubricantQty(Number(drum.capacityLitres) || 0));
  const openingStockLitres = resolveDrumBaselineLitres(drum);
  const logs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const totalIssuedLitres = roundLubricantQty(
    logs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const theoreticalRemainingLitres = roundLubricantQty(openingStockLitres - totalIssuedLitres);
  const displayRemainingLitres =
    drum.status === 'CLOSED'
      ? Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? drum.remainingLitres ?? 0))
      : Math.max(0, theoreticalRemainingLitres);
  return {
    capacityLitres,
    openingStockLitres,
    totalIssuedLitres,
    theoreticalRemainingLitres,
    displayRemainingLitres,
  };
}

function normalizeDrumPayload(orgId, actor, drum, docId) {
  const nowIso = new Date().toISOString();
  const oilGrade = sanitizeText(drum.oilGrade, { maxLength: 100 }) || 'Engine Oil';
  const containerId = (sanitizePartNumber(drum.containerId || docId) || docId.toUpperCase()).slice(0, 80);
  const partNumber = drum.partNumber ? sanitizePartNumber(drum.partNumber).slice(0, 80) : '';
  const unitLabel = drum.unitLabel === 'Kg' ? 'Kg' : 'L';
  const rackLocation = (sanitizeRackCode(drum.rackLocation || 'OIL-BAY-1') || 'OIL-BAY-1').slice(0, 40);
  const openedDate = String(drum.openedDate ?? nowIso.slice(0, 10)).trim().slice(0, 20) || nowIso.slice(0, 10);
  const capacityLitres = Math.max(0.01, Math.min(1_000_000, roundLubricantQty(Number(drum.capacityLitres) || 0) || 1));
  const unitRate = Math.max(0, Math.min(100_000_000, roundLubricantQty(Number(drum.unitRate) || 0)));

  const dispenseLogs = Array.isArray(drum.dispenseLogs)
    ? drum.dispenseLogs
        .filter((l) => l && typeof l === 'object' && Number(l.quantityLitres) > 0)
        .slice(0, 500)
        .map((l, idx) => {
          const qty = roundLubricantQty(Number(l.quantityLitres) || 0);
          const rate = Math.max(0, roundLubricantQty(Number(l.unitRate) || 0));
          return {
            id: String(l.id ?? `disp_${Date.now()}_${idx}`).trim().slice(0, 80),
            drumId: docId,
            containerId,
            oilGrade,
            date: String(l.date ?? nowIso.slice(0, 10)).trim().slice(0, 20) || nowIso.slice(0, 10),
            quantityLitres: qty,
            unitLabel: l.unitLabel === 'Kg' ? 'Kg' : unitLabel,
            unitRate: rate,
            totalValue: Math.max(0, roundCurrency(Number(l.totalValue) || qty * rate)),
            vehicleOrJobCard: sanitizeText(l.vehicleOrJobCard, { maxLength: 80 }) || 'UNSPECIFIED',
            technicianRemarks: sanitizeText(l.technicianRemarks ?? '', { maxLength: 200 }),
            issuedBy: sanitizeText(l.issuedBy ?? '', { maxLength: 80 }) || 'Operator',
            createdAtIso: String(l.createdAtIso ?? nowIso).trim().slice(0, 40) || nowIso,
          };
        })
    : [];

  const topUpLogs = Array.isArray(drum.topUpLogs)
    ? drum.topUpLogs
        .filter((l) => l && typeof l === 'object' && Number(l.addedLitres) > 0)
        .slice(0, 200)
        .map((l, idx) => ({
          id: String(l.id ?? `topup_${Date.now()}_${idx}`).trim().slice(0, 80),
          drumId: docId,
          containerId,
          date: String(l.date ?? nowIso.slice(0, 10)).trim().slice(0, 20) || nowIso.slice(0, 10),
          addedLitres: roundLubricantQty(Number(l.addedLitres) || 0),
          unitLabel: l.unitLabel === 'Kg' ? 'Kg' : unitLabel,
          unitRate: Math.max(0, roundLubricantQty(Number(l.unitRate) || 0)),
          remarks: sanitizeText(l.remarks ?? '', { maxLength: 200 }),
          addedBy: sanitizeText(l.addedBy ?? '', { maxLength: 80 }) || 'Operator',
          createdAtIso: String(l.createdAtIso ?? nowIso).trim().slice(0, 40) || nowIso,
        }))
    : undefined;

  const totalIssuedLitres = roundLubricantQty(
    dispenseLogs.reduce((sum, l) => sum + l.quantityLitres, 0)
  );
  const hasPartialOpening =
    drum.openingStockLitres !== undefined &&
    drum.openingStockLitres !== null &&
    Number.isFinite(Number(drum.openingStockLitres));
  const clampedOpening = hasPartialOpening
    ? Math.max(0, Math.min(capacityLitres, roundLubricantQty(Number(drum.openingStockLitres))))
    : capacityLitres;
  const baselineLitres = clampedOpening < capacityLitres ? clampedOpening : capacityLitres;

  const status = drum.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';
  const remainingLitres =
    status === 'CLOSED'
      ? Math.max(0, roundLubricantQty(Number(drum.actualLeftoverLitres ?? drum.remainingLitres ?? 0)))
      : Math.max(0, roundLubricantQty(baselineLitres - totalIssuedLitres));

  const createdBy =
    sanitizeText(drum.createdBy || actor.displayName || actor.email, { maxLength: 120 }) || 'Operator';
  const createdAtIso = String(drum.createdAtIso ?? nowIso).trim().slice(0, 40) || nowIso;
  const updatedAtIso = nowIso;

  const payload = {
    id: docId,
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade,
    partNumber,
    ...(drum.partId ? { partId: String(drum.partId).trim().slice(0, 128) } : {}),
    containerId,
    capacityLitres,
    ...(clampedOpening < capacityLitres ? { openingStockLitres: clampedOpening } : {}),
    unitLabel,
    rackLocation,
    openedDate,
    unitRate,
    totalIssuedLitres,
    remainingLitres,
    status,
    dispenseLogs,
    ...(topUpLogs && topUpLogs.length > 0 ? { topUpLogs } : {}),
    createdByUid:
      drum.createdByUid && /^[a-zA-Z0-9_-]{1,128}$/.test(String(drum.createdByUid))
        ? String(drum.createdByUid)
        : actor.uid,
    createdBy,
    createdAtIso,
    updatedAtIso,
  };

  if (status === 'CLOSED') {
    const leftover = Math.max(0, roundLubricantQty(Number(drum.actualLeftoverLitres ?? 0)));
    const theoretical = roundLubricantQty(
      drum.theoreticalRemainingLitres ?? roundLubricantQty(baselineLitres - totalIssuedLitres)
    );
    const variance = roundLubricantQty(drum.varianceLitres ?? leftover - theoretical);
    const varianceStatus =
      drum.varianceStatus === 'SHORT' || drum.varianceStatus === 'EXCESS'
        ? drum.varianceStatus
        : variance === 0
          ? 'MATCHED'
          : variance < 0
            ? 'SHORT'
            : 'EXCESS';
    payload.actualLeftoverLitres = leftover;
    payload.theoreticalRemainingLitres = theoretical;
    payload.varianceLitres = variance;
    payload.varianceStatus = varianceStatus;
    if (drum.closedAtIso) payload.closedAtIso = String(drum.closedAtIso).trim().slice(0, 40);
    if (drum.closedDate) payload.closedDate = String(drum.closedDate).trim().slice(0, 20);
    if (drum.closedBy) payload.closedBy = sanitizeText(drum.closedBy, { maxLength: 120 }) || createdBy;
    if (drum.closingRemarks !== undefined) {
      payload.closingRemarks = sanitizeText(drum.closingRemarks, { maxLength: 240 });
    }
  }

  return payload;
}

function dispenseFromDrumObj(drum, input) {
  if (drum.status !== 'ACTIVE') {
    throw new ApiRuleError(400, 'INSUFFICIENT_STOCK', 'Cannot dispense from a closed drum.');
  }
  const qty = roundLubricantQty(Number(input.quantityLitres) || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Dispense quantity must be greater than 0.');
  }
  const metrics = computeDrumMetrics(drum);
  if (qty > metrics.displayRemainingLitres + 0.001) {
    throw new ApiRuleError(
      409,
      'INSUFFICIENT_STOCK',
      `Insufficient stock in ${drum.containerId} (${drum.oilGrade}). Requested: ${qty} ${drum.unitLabel}, Available: ${metrics.displayRemainingLitres} ${drum.unitLabel}`
    );
  }
  const nowIso = new Date().toISOString();
  const unitRate = Math.max(0, roundCurrency(Number(drum.unitRate) || 0));
  const entry = {
    id: String(input.id || makeIdempotencyKey('disp')).trim().slice(0, 80),
    drumId: drum.id,
    containerId: drum.containerId,
    oilGrade: drum.oilGrade,
    date: String(input.date || nowIso.slice(0, 10)).slice(0, 10),
    quantityLitres: qty,
    unitLabel: drum.unitLabel || 'L',
    unitRate,
    totalValue: roundCurrency(qty * unitRate),
    vehicleOrJobCard: sanitizeText(input.vehicleOrJobCard, { maxLength: 80 }) || 'UNSPECIFIED',
    technicianRemarks: sanitizeText(input.technicianRemarks ?? '', { maxLength: 200 }),
    issuedBy: sanitizeText(input.issuedBy ?? '', { maxLength: 80 }) || 'Operator',
    createdAtIso: nowIso,
  };
  const nextLogs = [entry, ...(drum.dispenseLogs ?? [])];
  const nextTotalIssued = roundLubricantQty(nextLogs.reduce((s, l) => s + l.quantityLitres, 0));
  const baselineLitres = resolveDrumBaselineLitres(drum);
  return {
    ...drum,
    dispenseLogs: nextLogs,
    totalIssuedLitres: nextTotalIssued,
    remainingLitres: Math.max(0, roundLubricantQty(baselineLitres - nextTotalIssued)),
    updatedAtIso: nowIso,
  };
}

function updateDispenseLogEntryObj(drum, logId, input) {
  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const target = existingLogs.find((l) => l.id === logId);
  if (!target) {
    throw new ApiRuleError(404, 'INVALID_INPUT', 'Dispensing entry not found.');
  }
  const qty = roundLubricantQty(Number(input.quantityLitres) || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Dispense quantity must be greater than 0.');
  }
  const otherIssued = roundLubricantQty(
    existingLogs.filter((l) => l.id !== logId).reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const nextTotalIssued = roundLubricantQty(otherIssued + qty);
  if (drum.status === 'ACTIVE' && nextTotalIssued > baselineLitres + 0.001) {
    throw new ApiRuleError(
      409,
      'INSUFFICIENT_STOCK',
      `Total issued (${nextTotalIssued}) exceeds drum capacity (${baselineLitres}).`
    );
  }
  const nowIso = new Date().toISOString();
  const unitRate = Math.max(0, roundCurrency(target.unitRate));
  const nextLogs = existingLogs.map((log) =>
    log.id === logId
      ? {
          ...log,
          date: String(input.date || target.date || nowIso.slice(0, 10)).slice(0, 10),
          quantityLitres: qty,
          unitRate,
          totalValue: roundCurrency(qty * unitRate),
          vehicleOrJobCard: sanitizeText(input.vehicleOrJobCard, { maxLength: 80 }) || log.vehicleOrJobCard,
          technicianRemarks: sanitizeText(input.technicianRemarks ?? '', { maxLength: 200 }),
        }
      : log
  );
  const theoreticalRemaining = roundLubricantQty(baselineLitres - nextTotalIssued);
  if (drum.status === 'CLOSED') {
    const leftover = Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? 0));
    const varianceLitres = roundLubricantQty(leftover - theoreticalRemaining);
    return {
      ...drum,
      dispenseLogs: nextLogs,
      totalIssuedLitres: nextTotalIssued,
      theoreticalRemainingLitres: theoreticalRemaining,
      varianceLitres,
      varianceStatus: varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS',
      updatedAtIso: nowIso,
    };
  }
  return {
    ...drum,
    dispenseLogs: nextLogs,
    totalIssuedLitres: nextTotalIssued,
    remainingLitres: Math.max(0, theoreticalRemaining),
    updatedAtIso: nowIso,
  };
}

function deleteDispenseLogEntryObj(drum, logId) {
  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const nextLogs = existingLogs.filter((l) => l.id !== logId);
  const nowIso = new Date().toISOString();
  const nextTotalIssued = roundLubricantQty(
    nextLogs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const theoreticalRemaining = roundLubricantQty(baselineLitres - nextTotalIssued);
  if (drum.status === 'CLOSED') {
    const leftover = Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? 0));
    const varianceLitres = roundLubricantQty(leftover - theoreticalRemaining);
    return {
      ...drum,
      dispenseLogs: nextLogs,
      totalIssuedLitres: nextTotalIssued,
      theoreticalRemainingLitres: theoreticalRemaining,
      varianceLitres,
      varianceStatus: varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS',
      updatedAtIso: nowIso,
    };
  }
  return {
    ...drum,
    dispenseLogs: nextLogs,
    totalIssuedLitres: nextTotalIssued,
    remainingLitres: Math.max(0, theoreticalRemaining),
    updatedAtIso: nowIso,
  };
}

// ============================================================================
// Estimate Totals Calculation (mirrors src/lib/estimateCalculations.ts)
// ============================================================================

function computeComponentTax(taxableBase, gstEnabled, gstRate, gstType) {
  const safeRate = gstEnabled ? sanitizeGstRate(gstRate) : 0;
  if (!gstEnabled || safeRate <= 0 || taxableBase <= 0) {
    return { taxableAmount: 0, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, gstAmount: 0 };
  }
  const safeTaxable = roundCurrency(taxableBase);
  if (gstType === 'INTER_STATE') {
    const igstAmount = roundCurrency((safeTaxable * safeRate) / 100);
    return { taxableAmount: safeTaxable, cgstAmount: 0, sgstAmount: 0, igstAmount, gstAmount: igstAmount };
  }
  const halfRate = safeRate / 2;
  const cgstAmount = roundCurrency((safeTaxable * halfRate) / 100);
  const sgstAmount = roundCurrency((safeTaxable * halfRate) / 100);
  return {
    taxableAmount: safeTaxable,
    cgstAmount,
    sgstAmount,
    igstAmount: 0,
    gstAmount: roundCurrency(cgstAmount + sgstAmount),
  };
}

function normalizeAndComputeEstimatePayload(input) {
  const estimateDate = sanitizeText(input.estimateDate, { maxLength: 20 });
  const vehicleNumber = sanitizeVehicleNumber(input.vehicleNumber);
  const customerName = sanitizeText(input.customerName, { maxLength: 120 });
  const customerMobile = sanitizeText(input.customerMobile ?? '', { maxLength: 30 });

  if (!estimateDate || estimateDate.length < 4) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Estimate Date is required.');
  }
  if (!vehicleNumber) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Vehicle Registration Number is required.');
  }
  if (!customerName) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Customer Name is required.');
  }

  const rawItems = Array.isArray(input.items) ? input.items : [];
  const baseItems = [];
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const partNumber = sanitizePartNumber(raw?.partNumber);
    const description = sanitizeText(raw?.description, { maxLength: 300 });
    const quantity = sanitizePositiveQty(raw?.quantity);
    const rate = sanitizeNonNegative(raw?.rate);
    const gstEnabled = Boolean(raw?.gstEnabled);
    const gstRate = gstEnabled ? sanitizeGstRate(raw?.gstRate ?? 0) : 0;

    if (!partNumber) {
      throw new ApiRuleError(400, 'INVALID_INPUT', `Part row ${i + 1}: Part Number is required.`);
    }
    if (!description) {
      throw new ApiRuleError(400, 'INVALID_INPUT', `Part row ${i + 1}: Part Description is required.`);
    }
    if (quantity <= 0) {
      throw new ApiRuleError(400, 'INVALID_INPUT', `Part row ${i + 1}: Quantity must be greater than 0.`);
    }
    const safeId =
      String(raw?.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) ||
      `item_${i + 1}_${Date.now().toString(36)}`;
    const amount = roundCurrency(quantity * rate);
    const discountPercent = sanitizeGstRate(raw?.discountPercent ?? 0);
    const discountAmount =
      discountPercent > 0 ? roundCurrency((amount * discountPercent) / 100) : 0;
    const discountedBase = roundCurrency(Math.max(0, amount - discountAmount));
    baseItems.push({
      id: safeId,
      partId: String(raw?.partId ?? '').trim().slice(0, 128),
      partNumber,
      description,
      quantity,
      rate,
      amount,
      discountPercent,
      discountAmount,
      discountedBase,
      isManualPart: Boolean(raw?.isManualPart || !String(raw?.partId ?? '').trim()),
      referenceStockAtCreation: sanitizeNonNegative(raw?.referenceStockAtCreation ?? 0),
      gstEnabled,
      gstRate,
    });
  }
  if (baseItems.length === 0) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Add at least one part item to save an estimate.');
  }
  if (baseItems.length > 100) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'An estimate can contain at most 100 part items.');
  }

  const hasManualInputArray = Array.isArray(input.manualCharges);
  const baseManualCharges = [];
  if (hasManualInputArray) {
    for (let i = 0; i < input.manualCharges.length; i++) {
      const raw = input.manualCharges[i];
      const label = sanitizeText(raw?.label, { maxLength: 80 });
      const amount = sanitizeNonNegative(raw?.amount);
      const gstEnabled = Boolean(raw?.gstEnabled);
      const gstRate = gstEnabled ? sanitizeGstRate(raw?.gstRate ?? 0) : 0;
      if (!label && amount <= 0) continue;
      if (!label) {
        throw new ApiRuleError(400, 'INVALID_INPUT', `Manual charge row ${i + 1}: Description / Work Name is required.`);
      }
      baseManualCharges.push({
        id:
          String(raw?.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) ||
          `mc_${i + 1}_${Date.now().toString(36)}`,
        label,
        amount,
        gstEnabled,
        gstRate,
      });
    }
    if (baseManualCharges.length > 50) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'An estimate can contain at most 50 manual charge rows.');
    }
  }

  const computerCharges = sanitizeNonNegative(input.computerCharges);
  const computerGstEnabled = Boolean(input.computerGstEnabled);
  const computerGstRate = computerGstEnabled ? sanitizeGstRate(input.computerGstRate ?? 0) : 0;
  const labourCharges = sanitizeNonNegative(input.labourCharges);
  const labourGstEnabled = Boolean(input.labourGstEnabled);
  const labourGstRate = labourGstEnabled ? sanitizeGstRate(input.labourGstRate ?? 0) : 0;

  let otherCharges = sanitizeNonNegative(input.otherCharges);
  let otherChargesLabel = sanitizeText(input.otherChargesLabel ?? '', { maxLength: 80 });
  let otherGstEnabled = Boolean(input.otherGstEnabled);
  let otherGstRate = otherGstEnabled ? sanitizeGstRate(input.otherGstRate ?? 0) : 0;

  if (hasManualInputArray && baseManualCharges.length > 0) {
    otherCharges = roundCurrency(baseManualCharges.reduce((s, c) => s + c.amount, 0));
    otherChargesLabel =
      baseManualCharges.length === 1
        ? baseManualCharges[0].label
        : baseManualCharges.map((c) => c.label).join(', ').slice(0, 80);
    otherGstEnabled = baseManualCharges.some((c) => c.gstEnabled);
    const enabledRates = new Set(baseManualCharges.filter((c) => c.gstEnabled && c.gstRate > 0).map((c) => c.gstRate));
    otherGstRate = enabledRates.size === 1 ? Array.from(enabledRates)[0] : 0;
  } else if (hasManualInputArray) {
    otherCharges = 0;
    otherChargesLabel = '';
    otherGstEnabled = false;
    otherGstRate = 0;
  }

  const gstType = input.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE';
  const rawDiscount = sanitizeNonNegative(input.discountAmount ?? 0);

  const rawComponents = [
    ...baseItems.map((it, idx) => ({
      category: 'PART',
      idx,
      baseAmount: it.discountedBase,
      gstEnabled: it.gstEnabled,
      gstRate: it.gstRate,
    })),
    { category: 'COMPUTER', baseAmount: computerCharges, gstEnabled: computerGstEnabled, gstRate: computerGstRate },
    { category: 'LABOUR', baseAmount: labourCharges, gstEnabled: labourGstEnabled, gstRate: labourGstRate },
    ...(hasManualInputArray
      ? baseManualCharges.map((mc, idx) => ({
          category: 'OTHER',
          idx,
          baseAmount: mc.amount,
          gstEnabled: mc.gstEnabled,
          gstRate: mc.gstRate,
        }))
      : [{ category: 'OTHER', idx: 0, baseAmount: otherCharges, gstEnabled: otherGstEnabled, gstRate: otherGstRate }]),
  ];

  const partsSubtotal = roundCurrency(baseItems.reduce((s, i) => s + i.amount, 0));
  const partsDiscountTotal = roundCurrency(baseItems.reduce((s, i) => s + i.discountAmount, 0));
  const additionalChargesTotal = roundCurrency(computerCharges + labourCharges + otherCharges);
  const grossSubtotal = roundCurrency(partsSubtotal + additionalChargesTotal);
  const postItemDiscountSubtotal = roundCurrency(Math.max(0, grossSubtotal - partsDiscountTotal));
  const appliedDiscount = roundCurrency(Math.min(postItemDiscountSubtotal, rawDiscount));
  const netSubtotal = roundCurrency(Math.max(0, postItemDiscountSubtotal - appliedDiscount));

  const discountShares = new Array(rawComponents.length).fill(0);
  if (appliedDiscount > 0 && postItemDiscountSubtotal > 0) {
    let allocated = 0;
    let lastPos = -1;
    for (let i = 0; i < rawComponents.length; i++) {
      if (rawComponents[i].baseAmount > 0) lastPos = i;
    }
    for (let i = 0; i < rawComponents.length; i++) {
      const base = rawComponents[i].baseAmount;
      if (base <= 0) continue;
      if (i === lastPos) {
        discountShares[i] = roundCurrency(Math.max(0, Math.min(base, appliedDiscount - allocated)));
      } else {
        const share = roundCurrency(Math.min(base, (base / postItemDiscountSubtotal) * appliedDiscount));
        discountShares[i] = share;
        allocated = roundCurrency(allocated + share);
      }
    }
  }

  let totalTaxable = 0;
  let totalNonTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalGst = 0;
  let computerTaxableAmount = 0;
  let computerGstAmount = 0;
  let labourTaxableAmount = 0;
  let labourGstAmount = 0;
  let otherTaxableAmount = 0;
  let otherGstAmount = 0;
  const activeRates = new Set();
  const computedItems = [...baseItems];
  const computedManuals = [...baseManualCharges];

  for (let i = 0; i < rawComponents.length; i++) {
    const comp = rawComponents[i];
    const disc = discountShares[i];
    const netBase = roundCurrency(Math.max(0, comp.baseAmount - disc));
    const tax = computeComponentTax(netBase, comp.gstEnabled, comp.gstRate, gstType);
    if (comp.gstEnabled && comp.gstRate > 0 && netBase > 0) {
      totalTaxable = roundCurrency(totalTaxable + tax.taxableAmount);
      activeRates.add(comp.gstRate);
    } else {
      totalNonTaxable = roundCurrency(totalNonTaxable + netBase);
    }
    totalCgst = roundCurrency(totalCgst + tax.cgstAmount);
    totalSgst = roundCurrency(totalSgst + tax.sgstAmount);
    totalIgst = roundCurrency(totalIgst + tax.igstAmount);
    totalGst = roundCurrency(totalGst + tax.gstAmount);
    const lineTotal = roundCurrency(netBase + tax.gstAmount);

    if (comp.category === 'PART') {
      const { discountedBase: _drop, ...cleanItem } = computedItems[comp.idx];
      computedItems[comp.idx] = {
        ...cleanItem,
        gstEnabled: comp.gstEnabled,
        gstRate: comp.gstRate,
        taxableAmount: tax.taxableAmount,
        cgstAmount: tax.cgstAmount,
        sgstAmount: tax.sgstAmount,
        igstAmount: tax.igstAmount,
        gstAmount: tax.gstAmount,
        lineTotal,
      };
    } else if (comp.category === 'COMPUTER') {
      computerTaxableAmount = tax.taxableAmount;
      computerGstAmount = tax.gstAmount;
    } else if (comp.category === 'LABOUR') {
      labourTaxableAmount = tax.taxableAmount;
      labourGstAmount = tax.gstAmount;
    } else if (comp.category === 'OTHER') {
      otherTaxableAmount = roundCurrency(otherTaxableAmount + tax.taxableAmount);
      otherGstAmount = roundCurrency(otherGstAmount + tax.gstAmount);
      if (hasManualInputArray && computedManuals[comp.idx]) {
        computedManuals[comp.idx] = {
          ...computedManuals[comp.idx],
          taxableAmount: tax.taxableAmount,
          cgstAmount: tax.cgstAmount,
          sgstAmount: tax.sgstAmount,
          igstAmount: tax.igstAmount,
          gstAmount: tax.gstAmount,
          lineTotal,
        };
      }
    }
  }

  return {
    estimateDate,
    vehicleNumber,
    customerName,
    customerMobile,
    items: computedItems,
    computerCharges,
    computerGstEnabled,
    computerGstRate,
    computerTaxableAmount,
    computerGstAmount,
    labourCharges,
    labourGstEnabled,
    labourGstRate,
    labourTaxableAmount,
    labourGstAmount,
    otherCharges,
    otherChargesLabel,
    otherGstEnabled,
    otherGstRate,
    otherTaxableAmount,
    otherGstAmount,
    manualCharges: computedManuals,
    discountAmount: appliedDiscount,
    gstMode: 'COMPONENT',
    gstEnabled: rawComponents.some((c) => c.gstEnabled),
    gstType,
    gstRate: activeRates.size === 1 ? Array.from(activeRates)[0] : 0,
    gstin: sanitizeText(input.gstin ?? '', { maxLength: 30, uppercase: true }),
    partsSubtotal,
    partsDiscountTotal,
    additionalChargesTotal,
    nonTaxableAmount: totalNonTaxable,
    taxableAmount: totalTaxable,
    cgstAmount: totalCgst,
    sgstAmount: totalSgst,
    igstAmount: totalIgst,
    gstAmount: totalGst,
    grandTotal: roundCurrency(netSubtotal + totalGst),
    notes: sanitizeText(input.notes ?? '', { maxLength: 500, multiline: true }),
    termsAndConditions: sanitizeText(input.termsAndConditions ?? '', { maxLength: 1000, multiline: true }),
  };
}

// ============================================================================
// Inventory, Racks, Stock Ops, Excel, Lubricants, Vehicle Register, Estimates
// ============================================================================

export async function handleSavePartRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const partNumber = sanitizePartNumber(input.partNumber);
  const description = sanitizeText(input.description, { maxLength: 300 });
  const barcode = sanitizeText(input.barcode ?? '', { maxLength: 120 });
  const category = sanitizeText(input.category ?? '', { maxLength: 80 });
  const unit = sanitizeText(input.unit ?? 'PCS', { maxLength: 30 }) || 'PCS';
  if (!partNumber) throw new ApiRuleError(400, 'INVALID_INPUT', 'Part Number is required.');
  if (!description) throw new ApiRuleError(400, 'INVALID_INPUT', 'Part Description is required.');

  const ownNorm = normalizePartCode(partNumber);
  const rawSup = normalizePartCode(input.supersededBy ?? '');
  const supersededBy = rawSup && rawSup !== ownNorm ? rawSup : '';
  const rawRep = normalizePartCode(input.replacesPartNo ?? '');
  const replacesPartNo = rawRep && rawRep !== ownNorm ? rawRep : '';
  const alternatePartNos = parseAlternatePartNos(input.alternatePartNos, partNumber);
  const compatibleModels = sanitizeCompatibleModels(input.compatibleModels ?? '');
  const unitPrice = Math.min(100_000_000, Math.max(0, Number(input.unitPrice) || 0));
  const lastIssuedDate = parseFlexibleDateToIso(input.lastIssuedDate) || '';
  const partMinStock = Math.max(0, Number(input.partMinStock) || 0);
  const openingQty = Math.max(0, Number(input.openingQuantity) || 0);
  const stockAdjustDirection = input.stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
  const rackMin = input.rackMinStock !== undefined ? Math.max(0, Number(input.rackMinStock) || 0) : 0;
  const inputRackCode = sanitizeRackCode(input.rackCode ?? '');
  const partId = String(input.id || makeOrgScopedId(orgId, 'part', partNumber)).trim();
  const openMoveId = String(input.idempotencyKey || makeIdempotencyKey('open')).slice(0, 120);

  return runWithOptimisticRetry(async () => {
    const nowIso = new Date().toISOString();
    const dupRow = await db
      .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
      .bind('parts', orgId, partNumber)
      .first();
    if (dupRow && dupRow.id !== partId) {
      throw new ApiRuleError(409, 'DUPLICATE_PART', `Part Number "${partNumber}" already exists in this store.`);
    }

    let resolvedRackId = String(input.rackId ?? '').trim();
    if (!resolvedRackId && inputRackCode) {
      const rackMatch = await db
        .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
        .bind('racks', orgId, inputRackCode)
        .first();
      resolvedRackId = rackMatch?.id ?? makeOrgScopedId(orgId, 'rack', inputRackCode);
    }

    if (input.idempotencyKey && openingQty > 0) {
      const existingMove = await getRecord(db, 'movements', openMoveId);
      if (existingMove) return { partId, skippedDuplicate: true };
    }

    const existingPart = await getRecord(db, 'parts', partId);
    if (existingPart) assertOrgOwnership(existingPart, orgId, 'Part');

    // Non-admins may only add opening stock for a brand-new part (e.g., GRN bill receiving).
    // Adjusting existing stock or deducting stock requires Admin approval via Stock Adjustment Request.
    if (!isAdminRole(actor.role) && openingQty > 0) {
      if (stockAdjustDirection === 'OUT' || existingPart) {
        throw new ApiRuleError(
          403,
          'ADMIN_REQUIRED',
          'Direct stock adjustment requires Admin approval. Please submit a Stock Adjustment Request.'
        );
      }
    }

    const existingPartBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [partId]);
    let targetBalId = '';
    let existingRack = null;
    let existingBal = null;
    if (resolvedRackId) {
      const matchedBal = existingPartBalances.find((b) => b.data.rackId === resolvedRackId);
      targetBalId = matchedBal?.row.id ?? makeBalanceId(partId, resolvedRackId);
      [existingRack, existingBal] = await Promise.all([
        getRecord(db, 'racks', resolvedRackId),
        getRecord(db, 'stockBalances', targetBalId),
      ]);
      if (!existingRack && !inputRackCode) {
        throw new ApiRuleError(400, 'INVALID_INPUT', 'Selected Rack Number does not exist.');
      }
      if (existingRack) assertOrgOwnership(existingRack, orgId, 'Rack');
    }

    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    const createdPart = !existingPart;
    const partData = {
      id: partId,
      workspaceId: orgId,
      organizationId: orgId,
      partNumber,
      description,
      barcode,
      category,
      unit,
      partMinStock,
      unitPrice,
      lastIssuedDate,
      supersededBy,
      replacesPartNo,
      alternatePartNos,
      compatibleModels,
      createdBy: existingPart?.data.createdBy ?? actor.uid,
    };

    if (existingPart) {
      stmts.push(
        ...buildOptimisticUpdateRecordStmts(db, {
          col: 'parts',
          id: partId,
          expectedVer: existingPart.row.ver,
          workspaceId: orgId,
          ownerUid: existingPart.row.owner_uid || actor.uid,
          keyA: partNumber,
          keyB: barcode,
          rev,
          data: partData,
          createdAtIso: existingPart.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );
    } else {
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'parts',
          id: partId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: partNumber,
          keyB: barcode,
          rev,
          data: partData,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
      for (const orphan of existingPartBalances) {
        if (orphan.row.id !== targetBalId) {
          stmts.push(buildSoftDeleteRecordStmt(db, { col: 'stockBalances', id: orphan.row.id, rev, nowIso }));
        }
      }
    }

    let addedRackCode = '';
    if (resolvedRackId) {
      const rackCode = existingRack ? String(existingRack.data.code ?? inputRackCode).slice(0, 40) : inputRackCode;
      addedRackCode = rackCode;
      if (!existingRack) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'racks',
            id: resolvedRackId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: rackCode,
            active: 1,
            rev,
            data: {
              id: resolvedRackId,
              workspaceId: orgId,
              organizationId: orgId,
              code: rackCode,
              name: rackCode,
              zone: '',
              notes: 'Auto-created during part entry',
              active: true,
              createdBy: actor.uid,
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      const isOrphanReset = !existingPart;
      const prevBal = existingBal && !isOrphanReset ? Number(existingBal.data.currentBalance) || 0 : 0;
      const prevIn = existingBal && !isOrphanReset ? Number(existingBal.data.totalIn) || 0 : 0;
      const prevOut = existingBal && !isOrphanReset ? Number(existingBal.data.totalOut) || 0 : 0;
      const prevMin = existingBal ? Number(existingBal.data.rackMinStock ?? existingBal.data.locationMinStock) || 0 : rackMin;
      const isDeduct = stockAdjustDirection === 'OUT' && openingQty > 0;
      if (isDeduct && openingQty > prevBal) {
        throw new ApiRuleError(
          409,
          'INSUFFICIENT_STOCK',
          `Insufficient stock in Rack ${rackCode}. Available: ${prevBal}`
        );
      }
      const nextBal = isDeduct ? prevBal - openingQty : prevBal + openingQty;
      const nextIn = isDeduct ? prevIn : prevIn + openingQty;
      const nextOut = isDeduct ? prevOut + openingQty : prevOut;
      const nextMin = input.rackMinStock !== undefined ? rackMin : prevMin;

      const balPayload = {
        id: targetBalId,
        workspaceId: orgId,
        organizationId: orgId,
        partId,
        partNumber,
        partDescription: description,
        barcode,
        rackId: resolvedRackId,
        rackCode,
        totalIn: nextIn,
        totalOut: nextOut,
        currentBalance: nextBal,
        rackMinStock: nextMin,
        updatedBy: actor.uid,
      };
      if (existingBal) {
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: targetBalId,
            expectedVer: existingBal.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: resolvedRackId,
            rev,
            data: balPayload,
            createdAtIso: existingBal.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'stockBalances',
            id: targetBalId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: resolvedRackId,
            rev,
            data: balPayload,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      if (openingQty > 0) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'movements',
            id: openMoveId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: isDeduct ? 'OUT' : 'IN',
            rev,
            data: {
              id: openMoveId,
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: openMoveId,
              type: isDeduct ? 'OUT' : 'IN',
              transferGroupId: '',
              partId,
              partNumber,
              partDescription: description,
              rackId: resolvedRackId,
              rackCode,
              counterpartRackCode: '',
              quantity: openingQty,
              previousBalance: prevBal,
              newBalance: nextBal,
              referenceNo: isDeduct ? 'PART-STOCK-OUT' : 'OPENING-STOCK',
              remarks: (isDeduct ? `Deducted stock from Rack ${rackCode}` : `Added stock to Rack ${rackCode}`).slice(0, 300),
              performedByUid: actor.uid,
              performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }
    }

    // Propagate updated part metadata to any other racks holding this part
    if (existingPart) {
      for (const other of existingPartBalances) {
        if (other.row.id === targetBalId) continue;
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: other.row.id,
            expectedVer: other.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: String(other.data.rackId ?? ''),
            rev,
            data: {
              ...other.data,
              partNumber,
              partDescription: description,
              barcode,
              updatedBy: actor.uid,
            },
            createdAtIso: other.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      }
    }

    stmts.push(
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: createdPart ? 'PART_CREATED' : 'PART_UPDATED',
        entityType: 'part',
        entityId: partId,
        summary: addedRackCode
          ? `${createdPart ? 'Created' : 'Updated'} part ${partNumber} in Rack ${addedRackCode} (${stockAdjustDirection === 'OUT' ? 'deducted qty' : 'opening qty'}: ${openingQty})`
          : `${createdPart ? 'Created' : 'Updated'} part ${partNumber} (${description})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { partId, skippedDuplicate: false, rev };
  });
}

export async function handleDeleteStockBalanceRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(
      403,
      'ADMIN_REQUIRED',
      'Only Store Admin can delete or zero out stock entries directly.'
    );
  }
  const orgId = resolveActorOrgId(actor);
  const balanceId = String(input.balanceId ?? '').trim();
  const moveId = String(input.idempotencyKey || makeIdempotencyKey('delbal')).slice(0, 120);
  if (!balanceId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Balance ID is required.');

  return runWithOptimisticRetry(async () => {
    const existingMove = await getRecord(db, 'movements', moveId);
    if (existingMove) return { skippedDuplicate: true, deletedQuantity: 0 };

    const balRec = await getRecord(db, 'stockBalances', balanceId);
    if (!balRec) {
      throw new ApiRuleError(404, 'INVALID_INPUT', 'Stock entry was already deleted.');
    }
    assertOrgOwnership(balRec, orgId, 'Stock entry');

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const prevBal = Math.max(0, Number(balRec.data.currentBalance) || 0);
    const partId = String(balRec.data.partId ?? '');
    const partNumber = String(balRec.data.partNumber ?? '').slice(0, 80);
    const partDescription = String(balRec.data.partDescription ?? '').slice(0, 300);
    const rackId = String(balRec.data.rackId ?? '');
    const rackCode = String(balRec.data.rackCode ?? '').slice(0, 40);

    await db.batch([
      buildSoftDeleteRecordStmt(db, { col: 'stockBalances', id: balanceId, rev, nowIso }),
      buildUpsertRecordStmt(db, {
        col: 'movements',
        id: moveId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: partId,
        keyB: 'DELETE',
        rev,
        data: {
          id: moveId,
          workspaceId: orgId,
          organizationId: orgId,
          idempotencyKey: moveId,
          type: 'DELETE',
          transferGroupId: '',
          partId,
          partNumber,
          partDescription,
          rackId,
          rackCode,
          counterpartRackCode: '',
          quantity: prevBal === 0 ? 0 : -prevBal,
          previousBalance: prevBal,
          newBalance: 0,
          referenceNo: 'STOCK-DELETE',
          remarks: `Stock deleted from Rack ${rackCode} (Qty removed: ${prevBal}, Balance: ${prevBal} → 0)`.slice(0, 300),
          performedByUid: actor.uid,
          performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'STOCK_DELETED',
        entityType: 'stockBalance',
        entityId: balanceId,
        summary: `Deleted ${partNumber} (${partDescription}) from Rack ${rackCode}: removed ${prevBal} (${prevBal} → 0)`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);

    return { skippedDuplicate: false, deletedQuantity: prevBal, rev };
  });
}

export async function handleDeletePartRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required to delete parts.');
  }
  const orgId = resolveActorOrgId(actor);
  const partId = String(input.partId ?? '').trim();
  const baseKey = String(input.idempotencyKey || makeIdempotencyKey('delpart')).slice(0, 96);
  if (!partId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Part ID is required.');

  return runWithOptimisticRetry(async () => {
    const firstMoveId = `${baseKey}_0`.slice(0, 120);
    const [partRec, firstMove, balList] = await Promise.all([
      getRecord(db, 'parts', partId),
      getRecord(db, 'movements', firstMoveId),
      listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [partId]),
    ]);

    if (partRec) assertOrgOwnership(partRec, orgId, 'Part');
    if (!partRec && firstMove) {
      return { skippedDuplicate: true, clearedRacks: 0, totalRemoved: 0 };
    }
    if (!partRec && balList.length === 0) {
      throw new ApiRuleError(404, 'INVALID_INPUT', 'Part was already deleted.');
    }

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    let clearedRacks = 0;
    let totalRemoved = 0;
    const rackSummaries = [];
    const partNumber = String(partRec?.data.partNumber ?? input.partNumber ?? '');
    const partDesc = String(partRec?.data.description ?? input.description ?? '');

    for (let i = 0; i < balList.length; i++) {
      const b = balList[i];
      const prevBal = Math.max(0, Number(b.data.currentBalance) || 0);
      const rackId = String(b.data.rackId ?? '');
      const rackCode = String(b.data.rackCode ?? '').slice(0, 40);
      const bPartNum = String(b.data.partNumber ?? partNumber).slice(0, 80);
      const bPartDesc = String(b.data.partDescription ?? partDesc).slice(0, 300);

      stmts.push(buildSoftDeleteRecordStmt(db, { col: 'stockBalances', id: b.row.id, rev, nowIso }));
      clearedRacks += 1;
      totalRemoved += prevBal;
      rackSummaries.push(`${rackCode}:${prevBal}`);

      const moveId = `${baseKey}_${i}`.slice(0, 120);
      if (partRec && rackId && rackCode) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'movements',
            id: moveId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: 'DELETE',
            rev,
            data: {
              id: moveId,
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: moveId,
              type: 'DELETE',
              transferGroupId: '',
              partId,
              partNumber: bPartNum,
              partDescription: bPartDesc,
              rackId,
              rackCode,
              counterpartRackCode: '',
              quantity: prevBal === 0 ? 0 : -prevBal,
              previousBalance: prevBal,
              newBalance: 0,
              referenceNo: 'PART-DELETE',
              remarks: `Part ${bPartNum} deleted; removed Rack ${rackCode} stock (${prevBal} → 0)`.slice(0, 300),
              performedByUid: actor.uid,
              performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }
    }

    if (partRec) {
      stmts.push(buildSoftDeleteRecordStmt(db, { col: 'parts', id: partId, rev, nowIso }));
    }
    stmts.push(
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'PART_DELETED',
        entityType: 'part',
        entityId: partId,
        summary:
          rackSummaries.length > 0
            ? `Deleted part ${partNumber} (${partDesc}) and cleared ${clearedRacks} rack(s) [${rackSummaries.join(', ')}], total removed: ${totalRemoved}`
            : `Deleted part ${partNumber} (${partDesc}) with 0 stocked racks`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { skippedDuplicate: false, clearedRacks, totalRemoved, rev };
  });
}

export async function handleSaveRackRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const code = sanitizeRackCode(input.code);
  const name = sanitizeText(input.name, { maxLength: 100 }) || code;
  const zone = sanitizeText(input.zone ?? '', { maxLength: 80 });
  const notes = sanitizeText(input.notes ?? '', { maxLength: 300, multiline: true });
  const active = Boolean(input.active ?? true);
  if (!code) throw new ApiRuleError(400, 'INVALID_INPUT', 'Rack Number is required.');

  const rackId = String(input.id || makeOrgScopedId(orgId, 'rack', code)).trim();

  return runWithOptimisticRetry(async () => {
    const dup = await db
      .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
      .bind('racks', orgId, code)
      .first();
    if (dup && dup.id !== rackId) {
      throw new ApiRuleError(409, 'DUPLICATE_RACK', `Rack Number ${code} already exists.`);
    }

    const existingRack = await getRecord(db, 'racks', rackId);
    if (existingRack) assertOrgOwnership(existingRack, orgId, 'Rack');

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    const rackPayload = {
      id: rackId,
      workspaceId: orgId,
      organizationId: orgId,
      code,
      name,
      zone,
      notes,
      active,
      createdBy: existingRack?.data.createdBy ?? actor.uid,
    };

    if (existingRack) {
      stmts.push(
        ...buildOptimisticUpdateRecordStmts(db, {
          col: 'racks',
          id: rackId,
          expectedVer: existingRack.row.ver,
          workspaceId: orgId,
          ownerUid: existingRack.row.owner_uid || actor.uid,
          keyA: code,
          active: active ? 1 : 0,
          rev,
          data: rackPayload,
          createdAtIso: existingRack.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );
      const affected = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_b = ?', [rackId]);
      for (const b of affected) {
        if (b.data.rackCode !== code) {
          stmts.push(
            ...buildOptimisticUpdateRecordStmts(db, {
              col: 'stockBalances',
              id: b.row.id,
              expectedVer: b.row.ver,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: String(b.data.partId ?? ''),
              keyB: rackId,
              rev,
              data: { ...b.data, rackCode: code, updatedBy: actor.uid },
              createdAtIso: b.row.created_at_iso,
              updatedAtIso: nowIso,
            })
          );
        }
      }
    } else {
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'racks',
          id: rackId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: code,
          active: active ? 1 : 0,
          rev,
          data: rackPayload,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
    }

    stmts.push(
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: existingRack ? 'RACK_UPDATED' : 'RACK_CREATED',
        entityType: 'rack',
        entityId: rackId,
        summary: `${existingRack ? 'Updated' : 'Created'} rack ${code} (${name})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { rackId, rev };
  });
}

export async function handleDeleteRackRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required to delete racks.');
  }
  const orgId = resolveActorOrgId(actor);
  const rackId = String(input.rackId ?? '').trim();
  if (!rackId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Rack ID is required.');

  const rackRec = await getRecord(db, 'racks', rackId);
  if (!rackRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Rack not found.');
  assertOrgOwnership(rackRec, orgId, 'Rack');

  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  const balList = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_b = ?', [rackId]);
  const stmts = balList.map((b) =>
    buildSoftDeleteRecordStmt(db, { col: 'stockBalances', id: b.row.id, rev, nowIso })
  );
  stmts.push(
    buildSoftDeleteRecordStmt(db, { col: 'racks', id: rackId, rev, nowIso }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'RACK_DELETED',
      entityType: 'rack',
      entityId: rackId,
      summary: `Deleted rack ${rackRec.data.code}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
  );
  await executeBatchedStatements(db, stmts);
  return { ok: true, rev };
}

export async function handleUpdateRackMinStockRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const balanceId = String(input.balanceId ?? '').trim();
  const safeMin = Math.max(0, Number(input.newMinStock) || 0);

  return runWithOptimisticRetry(async () => {
    const balRec = await getRecord(db, 'stockBalances', balanceId);
    if (!balRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Stock balance not found.');
    assertOrgOwnership(balRec, orgId, 'Stock balance');
    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;

    await db.batch([
      ...buildOptimisticUpdateRecordStmts(db, {
        col: 'stockBalances',
        id: balanceId,
        expectedVer: balRec.row.ver,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: String(balRec.data.partId ?? ''),
        keyB: String(balRec.data.rackId ?? ''),
        rev,
        data: { ...balRec.data, rackMinStock: safeMin, updatedBy: actor.uid },
        createdAtIso: balRec.row.created_at_iso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'MIN_STOCK_UPDATED',
        entityType: 'stockBalance',
        entityId: balanceId,
        summary: `Set rack min stock for ${balRec.data.partNumber} in Rack ${balRec.data.rackCode} to ${safeMin}`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);
    return { ok: true, rev };
  });
}

export async function handleExecuteStockOperationRpc(db, actor, payload) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const referenceNo = sanitizeText(payload.referenceNo ?? '', { maxLength: 80 });
  const remarks = sanitizeText(payload.remarks ?? '', { maxLength: 300 });
  const cleanSrcRackCode = sanitizeRackCode(payload.rackCode ?? '');
  const cleanDstRackCode = sanitizeRackCode(payload.destinationRackCode ?? '');
  const operation = String(payload.operation ?? '').toUpperCase();
  const idempotencyKey = String(payload.idempotencyKey || makeIdempotencyKey('tx')).slice(0, 100);

  if (!payload.partId || (!payload.rackId && !cleanSrcRackCode)) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Part and Rack Number are required.');
  }

  if (operation === 'TRANSFER') {
    if (!payload.destinationRackId && !cleanDstRackCode) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Destination Rack Number is required.');
    }
    if (!(Number(payload.quantity) > 0)) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Transfer quantity must be positive.');
    }
  } else if (operation === 'IN' || operation === 'OUT') {
    if (!(Number(payload.quantity) > 0)) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Quantity must be positive.');
    }
  } else if (operation === 'ADJUSTMENT') {
    if (!isAdminRole(actor.role)) {
      throw new ApiRuleError(
        403,
        'ADMIN_REQUIRED',
        'Direct stock adjustment requires Admin approval. Please submit a Stock Adjustment Request.'
      );
    }
    if (payload.targetBalance === undefined || Number(payload.targetBalance) < 0) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Target balance must be zero or greater.');
    }
  } else {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Unsupported stock operation.');
  }

  return runWithOptimisticRetry(async () => {
    let effectiveRackId = String(payload.rackId ?? '').trim();
    if (!effectiveRackId && cleanSrcRackCode) {
      const m = await db
        .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
        .bind('racks', orgId, cleanSrcRackCode)
        .first();
      effectiveRackId = m?.id ?? makeOrgScopedId(orgId, 'rack', cleanSrcRackCode);
    }

    let effectiveDestRackId = String(payload.destinationRackId ?? '').trim();
    if (operation === 'TRANSFER' && !effectiveDestRackId && cleanDstRackCode) {
      const m = await db
        .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
        .bind('racks', orgId, cleanDstRackCode)
        .first();
      effectiveDestRackId = m?.id ?? makeOrgScopedId(orgId, 'rack', cleanDstRackCode);
    }

    if (
      operation === 'TRANSFER' &&
      ((effectiveRackId && effectiveDestRackId && effectiveRackId === effectiveDestRackId) ||
        (cleanSrcRackCode && cleanDstRackCode && cleanSrcRackCode === cleanDstRackCode))
    ) {
      throw new ApiRuleError(400, 'SAME_RACK', 'Source and destination Rack Numbers must be different.');
    }

    const primaryMoveId =
      operation === 'TRANSFER' ? `${idempotencyKey}_out`.slice(0, 120) : idempotencyKey.slice(0, 120);
    const dstMoveId = `${idempotencyKey}_in`.slice(0, 120);

    const existingPrimaryMove = await getRecord(db, 'movements', primaryMoveId);
    if (existingPrimaryMove) {
      return { skippedDuplicate: true };
    }

    const srcBalId = payload.balanceId ?? makeBalanceId(payload.partId, effectiveRackId);
    const [partRec, srcRackRec, srcBalRec] = await Promise.all([
      getRecord(db, 'parts', payload.partId),
      getRecord(db, 'racks', effectiveRackId),
      getRecord(db, 'stockBalances', srcBalId),
    ]);

    if (!partRec) {
      throw new ApiRuleError(404, 'INVALID_INPUT', 'Part or Rack Number does not exist.');
    }
    assertOrgOwnership(partRec, orgId, 'Part');
    const canAutoCreateSrcRack = operation === 'IN' && Boolean(cleanSrcRackCode);
    if (!srcRackRec && !canAutoCreateSrcRack) {
      throw new ApiRuleError(404, 'INVALID_INPUT', 'Part or Rack Number does not exist.');
    }
    if (srcRackRec) assertOrgOwnership(srcRackRec, orgId, 'Rack');

    const srcRackCode = srcRackRec ? String(srcRackRec.data.code ?? cleanSrcRackCode).slice(0, 40) : cleanSrcRackCode;
    const prevSrcBal = srcBalRec ? roundStockQty(Number(srcBalRec.data.currentBalance) || 0) : 0;
    const prevSrcIn = srcBalRec ? roundStockQty(Number(srcBalRec.data.totalIn) || 0) : 0;
    const prevSrcOut = srcBalRec ? roundStockQty(Number(srcBalRec.data.totalOut) || 0) : 0;
    const prevSrcMin = srcBalRec
      ? Number(srcBalRec.data.rackMinStock ?? srcBalRec.data.locationMinStock) || 0
      : Math.max(0, Number(payload.rackMinStock) || 0);

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    const partNumber = String(partRec.data.partNumber ?? '').slice(0, 80);
    const partDescription = String(partRec.data.description ?? '').slice(0, 300);
    const barcode = String(partRec.data.barcode ?? '').slice(0, 120);
    const performedByName = (actor.displayName || actor.email || 'User').slice(0, 120);

    if (operation === 'TRANSFER') {
      const dstBalId = payload.destinationBalanceId ?? makeBalanceId(payload.partId, effectiveDestRackId);
      const [dstRackRec, dstBalRec, existingDstMove] = await Promise.all([
        getRecord(db, 'racks', effectiveDestRackId),
        getRecord(db, 'stockBalances', dstBalId),
        getRecord(db, 'movements', dstMoveId),
      ]);
      if (existingDstMove) return { skippedDuplicate: true };
      if (!dstRackRec && !cleanDstRackCode) {
        throw new ApiRuleError(404, 'INVALID_INPUT', 'Destination Rack Number does not exist.');
      }
      if (dstRackRec) assertOrgOwnership(dstRackRec, orgId, 'Destination Rack');
      const qty = roundStockQty(Number(payload.quantity));
      if (prevSrcBal + 1e-9 < qty) {
        throw new ApiRuleError(409, 'INSUFFICIENT_STOCK', `Insufficient stock. Available: ${prevSrcBal}`);
      }

      const dstRackCode = dstRackRec ? String(dstRackRec.data.code ?? cleanDstRackCode).slice(0, 40) : cleanDstRackCode;
      const prevDstBal = dstBalRec ? roundStockQty(Number(dstBalRec.data.currentBalance) || 0) : 0;
      const prevDstIn = dstBalRec ? roundStockQty(Number(dstBalRec.data.totalIn) || 0) : 0;
      const prevDstOut = dstBalRec ? roundStockQty(Number(dstBalRec.data.totalOut) || 0) : 0;
      const prevDstMin = dstBalRec ? Number(dstBalRec.data.rackMinStock ?? dstBalRec.data.locationMinStock) || 0 : 0;
      const nextSrcBal = Math.max(0, roundStockQty(prevSrcBal - qty));
      const nextDstBal = roundStockQty(prevDstBal + qty);

      if (!dstRackRec && cleanDstRackCode) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'racks',
            id: effectiveDestRackId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: cleanDstRackCode,
            active: 1,
            rev,
            data: {
              id: effectiveDestRackId,
              workspaceId: orgId,
              organizationId: orgId,
              code: cleanDstRackCode,
              name: cleanDstRackCode,
              zone: '',
              notes: 'Auto-created during Stock Transfer',
              active: true,
              createdBy: actor.uid,
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      if (!srcBalRec) {
        throw new ApiRuleError(409, 'INSUFFICIENT_STOCK', 'Insufficient stock. Available: 0');
      }
      stmts.push(
        ...buildOptimisticUpdateRecordStmts(db, {
          col: 'stockBalances',
          id: srcBalId,
          expectedVer: srcBalRec.row.ver,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: payload.partId,
          keyB: effectiveRackId,
          rev,
          data: {
            ...srcBalRec.data,
            partNumber,
            partDescription,
            barcode,
            rackCode: srcRackCode,
            totalIn: prevSrcIn,
            totalOut: roundStockQty(prevSrcOut + qty),
            currentBalance: nextSrcBal,
            rackMinStock: prevSrcMin,
            updatedBy: actor.uid,
          },
          createdAtIso: srcBalRec.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );

      const dstBalPayload = {
        id: dstBalId,
        workspaceId: orgId,
        organizationId: orgId,
        partId: payload.partId,
        partNumber,
        partDescription,
        barcode,
        rackId: effectiveDestRackId,
        rackCode: dstRackCode,
        totalIn: roundStockQty(prevDstIn + qty),
        totalOut: prevDstOut,
        currentBalance: nextDstBal,
        rackMinStock: prevDstMin,
        updatedBy: actor.uid,
      };
      if (dstBalRec) {
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: dstBalId,
            expectedVer: dstBalRec.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: payload.partId,
            keyB: effectiveDestRackId,
            rev,
            data: dstBalPayload,
            createdAtIso: dstBalRec.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'stockBalances',
            id: dstBalId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: payload.partId,
            keyB: effectiveDestRackId,
            rev,
            data: dstBalPayload,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: primaryMoveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: payload.partId,
          keyB: 'TRANSFER_OUT',
          rev,
          data: {
            id: primaryMoveId,
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: primaryMoveId,
            type: 'TRANSFER_OUT',
            transferGroupId: idempotencyKey,
            partId: payload.partId,
            partNumber,
            partDescription,
            rackId: effectiveRackId,
            rackCode: srcRackCode,
            counterpartRackCode: dstRackCode,
            quantity: qty,
            previousBalance: prevSrcBal,
            newBalance: nextSrcBal,
            referenceNo,
            remarks,
            performedByUid: actor.uid,
            performedByName,
          },
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        }),
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: dstMoveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: payload.partId,
          keyB: 'TRANSFER_IN',
          rev,
          data: {
            id: dstMoveId,
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: dstMoveId,
            type: 'TRANSFER_IN',
            transferGroupId: idempotencyKey,
            partId: payload.partId,
            partNumber,
            partDescription,
            rackId: effectiveDestRackId,
            rackCode: dstRackCode,
            counterpartRackCode: srcRackCode,
            quantity: qty,
            previousBalance: prevDstBal,
            newBalance: nextDstBal,
            referenceNo,
            remarks,
            performedByUid: actor.uid,
            performedByName,
          },
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
    } else {
      const qty = roundStockQty(Number(payload.quantity) || 0);
      let nextBal = prevSrcBal;
      let nextIn = prevSrcIn;
      let nextOut = prevSrcOut;
      let moveQty = qty;

      if (operation === 'IN') {
        nextBal = roundStockQty(prevSrcBal + qty);
        nextIn = roundStockQty(prevSrcIn + qty);
      } else if (operation === 'OUT') {
        if (prevSrcBal + 1e-9 < qty) {
          throw new ApiRuleError(409, 'INSUFFICIENT_STOCK', `Insufficient stock. Available: ${prevSrcBal}`);
        }
        nextBal = Math.max(0, roundStockQty(prevSrcBal - qty));
        nextOut = roundStockQty(prevSrcOut + qty);
      } else if (operation === 'ADJUSTMENT') {
        const target = Math.max(0, roundStockQty(Number(payload.targetBalance) || 0));
        const diff = roundStockQty(target - prevSrcBal);
        if (diff === 0) {
          throw new ApiRuleError(400, 'INVALID_INPUT', 'Adjusted balance equals current balance.');
        }
        nextBal = target;
        moveQty = diff;
        if (diff > 0) nextIn = roundStockQty(prevSrcIn + diff);
        if (diff < 0) nextOut = roundStockQty(prevSrcOut + Math.abs(diff));
      }

      const nextMinStock =
        payload.rackMinStock !== undefined ? Math.max(0, Number(payload.rackMinStock) || 0) : prevSrcMin;

      if (!srcRackRec && canAutoCreateSrcRack) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'racks',
            id: effectiveRackId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: cleanSrcRackCode,
            active: 1,
            rev,
            data: {
              id: effectiveRackId,
              workspaceId: orgId,
              organizationId: orgId,
              code: cleanSrcRackCode,
              name: cleanSrcRackCode,
              zone: '',
              notes: 'Auto-created during Stock IN',
              active: true,
              createdBy: actor.uid,
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      const balPayload = {
        id: srcBalId,
        workspaceId: orgId,
        organizationId: orgId,
        partId: payload.partId,
        partNumber,
        partDescription,
        barcode,
        rackId: effectiveRackId,
        rackCode: srcRackCode,
        totalIn: nextIn,
        totalOut: nextOut,
        currentBalance: nextBal,
        rackMinStock: nextMinStock,
        updatedBy: actor.uid,
      };
      if (srcBalRec) {
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: srcBalId,
            expectedVer: srcBalRec.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: payload.partId,
            keyB: effectiveRackId,
            rev,
            data: balPayload,
            createdAtIso: srcBalRec.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'stockBalances',
            id: srcBalId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: payload.partId,
            keyB: effectiveRackId,
            rev,
            data: balPayload,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: primaryMoveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: payload.partId,
          keyB: operation,
          rev,
          data: {
            id: primaryMoveId,
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: primaryMoveId,
            type: operation,
            transferGroupId: '',
            partId: payload.partId,
            partNumber,
            partDescription,
            rackId: effectiveRackId,
            rackCode: srcRackCode,
            counterpartRackCode: '',
            quantity: moveQty,
            previousBalance: prevSrcBal,
            newBalance: nextBal,
            referenceNo,
            remarks,
            performedByUid: actor.uid,
            performedByName,
          },
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
    }

    stmts.push(
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: `STOCK_${operation}`,
        entityType: 'movement',
        entityId: idempotencyKey,
        summary: `${operation} operation for part ${partNumber} (qty: ${payload.quantity})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { skippedDuplicate: false, rev };
  });
}

export async function handleExcelReconciliationRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(
      403,
      'ADMIN_REQUIRED',
      'Only Store Admin can apply bulk Excel stock adjustments.'
    );
  }
  const items = Array.isArray(input.items) ? input.items : [];
  const actionable = items.filter((it) => it && it.action !== 'invalid' && it.action !== 'unchanged');
  if (actionable.length === 0) return { appliedCount: 0 };

  const orgId = resolveActorOrgId(actor);
  const nowIso = new Date().toISOString();
  const [liveParts, liveRacks, liveBalances] = await Promise.all([
    listRecordsByWorkspace(db, 'parts', orgId),
    listRecordsByWorkspace(db, 'racks', orgId),
    listRecordsByWorkspace(db, 'stockBalances', orgId),
  ]);

  const partByNumber = new Map(liveParts.map((p) => [String(p.data.partNumber ?? '').trim().toUpperCase(), p.data]));
  const rackByCode = new Map(liveRacks.map((r) => [String(r.data.code ?? '').trim().toUpperCase(), r.data]));
  const balById = new Map(liveBalances.map((b) => [b.row.id, b.data]));

  const createdParts = new Set();
  const updatedPartIds = new Set();
  const createdRacks = new Set();
  const rev = (await getOrgRev(db, orgId)) + 1;
  const stmts = [];

  for (const item of actionable) {
    const row = item.row;
    const partNo = sanitizePartNumber(row.partNumber);
    const rackCode = sanitizeRackCode(row.rackCode);
    if (!partNo || !rackCode) continue;

    const rowSup = normalizePartCode(row.supersededBy ?? '');
    const rowRep = normalizePartCode(row.replacesPartNo ?? '');
    const rowAlt = parseAlternatePartNos(row.alternatePartNos, partNo);
    const rowModels = sanitizeCompatibleModels(row.compatibleModels ?? '');
    const rowUnitPrice = Math.min(100_000_000, Math.max(0, Number(row.unitPrice) || 0));
    const rowLastIssued = parseFlexibleDateToIso(row.lastIssuedDate) || '';
    const minStock = Math.max(0, Number(row.minStock) || 0);
    const targetBal = Math.max(0, roundStockQty(Number(row.targetBalance) || 0));

    let part = partByNumber.get(partNo);
    if (!part) {
      const partId = makeOrgScopedId(orgId, 'part', partNo);
      part = {
        id: partId,
        workspaceId: orgId,
        organizationId: orgId,
        partNumber: partNo,
        description: sanitizeText(row.partDescription || partNo, { maxLength: 300 }) || partNo,
        barcode: sanitizeText(row.barcode ?? '', { maxLength: 120 }),
        category: sanitizeText(row.category ?? '', { maxLength: 80 }),
        unit: sanitizeText(row.unit || 'PCS', { maxLength: 30 }) || 'PCS',
        partMinStock: minStock,
        unitPrice: rowUnitPrice,
        lastIssuedDate: rowLastIssued,
        supersededBy: rowSup !== partNo ? rowSup : '',
        replacesPartNo: rowRep !== partNo ? rowRep : '',
        alternatePartNos: rowAlt,
        compatibleModels: rowModels,
        createdBy: actor.uid,
      };
      if (!createdParts.has(partId)) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'parts',
            id: partId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partNo,
            keyB: part.barcode,
            rev,
            data: part,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
        createdParts.add(partId);
      }
      partByNumber.set(partNo, part);
    } else if (
      !createdParts.has(part.id) &&
      !updatedPartIds.has(part.id) &&
      (rowSup || rowRep || rowAlt.length > 0 || rowModels || rowUnitPrice > 0 || rowLastIssued)
    ) {
      const mergedPart = {
        ...part,
        unitPrice: rowUnitPrice > 0 ? rowUnitPrice : Math.max(0, Number(part.unitPrice) || 0),
        lastIssuedDate: rowLastIssued || part.lastIssuedDate || '',
        supersededBy: rowSup && rowSup !== partNo ? rowSup : normalizePartCode(part.supersededBy ?? ''),
        replacesPartNo: rowRep && rowRep !== partNo ? rowRep : normalizePartCode(part.replacesPartNo ?? ''),
        alternatePartNos: rowAlt.length > 0 ? rowAlt : parseAlternatePartNos(part.alternatePartNos, part.partNumber),
        compatibleModels: rowModels || sanitizeCompatibleModels(part.compatibleModels ?? ''),
      };
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'parts',
          id: part.id,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: part.partNumber,
          keyB: part.barcode ?? '',
          rev,
          data: mergedPart,
          createdAtIso: part.createdAt || nowIso,
          updatedAtIso: nowIso,
        })
      );
      partByNumber.set(partNo, mergedPart);
      updatedPartIds.add(part.id);
    }

    let rack = rackByCode.get(rackCode);
    if (!rack) {
      const rackId = makeOrgScopedId(orgId, 'rack', rackCode);
      rack = {
        id: rackId,
        workspaceId: orgId,
        organizationId: orgId,
        code: rackCode,
        name: rackCode,
        zone: '',
        notes: 'Created via Excel import',
        active: true,
        createdBy: actor.uid,
      };
      if (!createdRacks.has(rackId)) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'racks',
            id: rackId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: rackCode,
            active: 1,
            rev,
            data: rack,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
        createdRacks.add(rackId);
      }
      rackByCode.set(rackCode, rack);
    }

    const balId = makeBalanceId(part.id, rack.id);
    let existingBal = balById.get(balId);
    if (!existingBal) {
      for (const candidate of balById.values()) {
        if (candidate.partId === part.id && candidate.rackId === rack.id) {
          existingBal = candidate;
          break;
        }
      }
    }
    const resolvedBalId = existingBal?.id ?? balId;
    const prevBal = existingBal ? Number(existingBal.currentBalance) || 0 : 0;
    const diff = roundStockQty(targetBal - prevBal);
    const nextIn = roundStockQty((existingBal?.totalIn ?? 0) + (diff > 0 ? diff : 0));
    const nextOut = roundStockQty((existingBal?.totalOut ?? 0) + (diff < 0 ? Math.abs(diff) : 0));

    const nextBalData = {
      id: resolvedBalId,
      workspaceId: orgId,
      organizationId: orgId,
      partId: part.id,
      partNumber: part.partNumber,
      partDescription: part.description,
      barcode: part.barcode ?? '',
      rackId: rack.id,
      rackCode: rack.code,
      totalIn: nextIn,
      totalOut: nextOut,
      currentBalance: targetBal,
      rackMinStock: minStock,
      updatedBy: actor.uid,
    };
    balById.set(resolvedBalId, nextBalData);

    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'stockBalances',
        id: resolvedBalId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: part.id,
        keyB: rack.id,
        rev,
        data: nextBalData,
        createdAtIso: existingBal?.createdAt || nowIso,
        updatedAtIso: nowIso,
      })
    );

    if (diff !== 0) {
      const moveId = makeIdempotencyKey('imp');
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: moveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: part.id,
          keyB: 'IMPORT',
          rev,
          data: {
            id: moveId,
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: moveId,
            type: 'IMPORT',
            transferGroupId: '',
            partId: part.id,
            partNumber: part.partNumber,
            partDescription: part.description,
            rackId: rack.id,
            rackCode: rack.code,
            counterpartRackCode: '',
            quantity: diff,
            previousBalance: prevBal,
            newBalance: targetBal,
            referenceNo: 'EXCEL-IMPORT',
            remarks: `Excel reconciliation row ${row.rowIndex ?? ''}`.trim(),
            performedByUid: actor.uid,
            performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
          },
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
    }
  }

  stmts.push(
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'EXCEL_IMPORT',
      entityType: 'stockBalance',
      entityId: 'batch',
      summary: `Applied Excel reconciliation for ${actionable.length} rows`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
  );

  await executeBatchedStatements(db, stmts);
  return { appliedCount: actionable.length, rev };
}

export async function handleSaveLubricantDrumRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Store Admin or Store Manager can modify lubricant drums.');
  }
  const orgId = resolveActorOrgId(actor);
  const rawDrum = input.drum ?? input;
  const docId = sanitizeId(rawDrum.id || makeIdempotencyKey('drum'), 'drum').replace(/^DRUM_DRUM_/, 'drum_').slice(0, 120);
  // Keep original sanitized id if already valid `[a-zA-Z0-9_-]`
  const cleanId = /^[a-zA-Z0-9_-]{3,120}$/.test(String(rawDrum.id ?? '').trim())
    ? String(rawDrum.id).trim()
    : docId;

  return runWithOptimisticRetry(async () => {
    const existing = await getRecord(db, 'lubricantDrums', cleanId);
    if (existing) assertOrgOwnership(existing, orgId, 'Lubricant drum');
    const normalized = normalizeDrumPayload(orgId, actor, {
      ...rawDrum,
      createdByUid: existing?.data.createdByUid ?? rawDrum.createdByUid ?? actor.uid,
      createdAtIso: existing?.data.createdAtIso ?? rawDrum.createdAtIso,
    }, cleanId);

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = existing
      ? buildOptimisticUpdateRecordStmts(db, {
          col: 'lubricantDrums',
          id: cleanId,
          expectedVer: existing.row.ver,
          workspaceId: orgId,
          ownerUid: existing.row.owner_uid || actor.uid,
          keyA: normalized.containerId,
          keyB: normalized.partNumber,
          status: normalized.status,
          rev,
          data: normalized,
          createdAtIso: existing.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      : [
          buildUpsertRecordStmt(db, {
            col: 'lubricantDrums',
            id: cleanId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: normalized.containerId,
            keyB: normalized.partNumber,
            status: normalized.status,
            rev,
            data: normalized,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          }),
        ];

    if (!input.skipAuditLog) {
      const action = input.actionLabel || (existing ? 'DRUM_UPDATED' : 'DRUM_CREATED');
      stmts.push(
        buildAuditLogStmt(db, {
          actor,
          orgId,
          action,
          entityType: 'lubricantDrum',
          entityId: cleanId,
          summary: `${existing ? 'Updated' : 'Opened'} ${normalized.containerId} (${normalized.oilGrade}, ${normalized.remainingLitres}/${normalized.capacityLitres} ${normalized.unitLabel})`,
          rev,
          nowIso,
        })
      );
    }
    stmts.push(buildBumpOrgRevStmt(orgId, rev, nowIso)(db));
    await executeBatchedStatements(db, stmts);
    return { drum: normalized, rev };
  });
}

export async function handleDeleteLubricantDrumRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Store Admin or Store Manager can delete lubricant drums.');
  }
  const orgId = resolveActorOrgId(actor);
  const drumId = String(input.drumId ?? input.id ?? '').trim();
  if (!drumId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Drum ID is required.');
  const existing = await getRecord(db, 'lubricantDrums', drumId);
  if (!existing) return { ok: true };
  assertOrgOwnership(existing, orgId, 'Lubricant drum');

  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    buildSoftDeleteRecordStmt(db, { col: 'lubricantDrums', id: drumId, rev, nowIso }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'DRUM_DELETED',
      entityType: 'lubricantDrum',
      entityId: drumId,
      summary: `Deleted drum ${existing.data.containerId} (${existing.data.oilGrade})`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleMigrateLubricantDrumsRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    return { migratedCount: 0, skippedCount: 0 };
  }
  const orgId = resolveActorOrgId(actor);
  const localDrums = Array.isArray(input.localDrums) ? input.localDrums : [];
  if (localDrums.length === 0) return { migratedCount: 0, skippedCount: 0 };

  const existingRecords = await listRecordsByWorkspace(db, 'lubricantDrums', orgId);
  const existingIds = new Set(existingRecords.map((r) => r.row.id));
  const activeContainers = new Set(
    existingRecords
      .filter((r) => r.data.status === 'ACTIVE')
      .map((r) => String(r.data.containerId ?? '').trim().toUpperCase())
  );

  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  const stmts = [];
  let migratedCount = 0;
  let skippedCount = 0;

  for (const d of localDrums) {
    const cleanId = String(d?.id ?? '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 120) || makeIdempotencyKey('drum');
    const upperContainer = String(d?.containerId ?? '').trim().toUpperCase();
    if (existingIds.has(cleanId) || (d?.status === 'ACTIVE' && activeContainers.has(upperContainer))) {
      skippedCount += 1;
      continue;
    }
    const normalized = normalizeDrumPayload(orgId, actor, d, cleanId);
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'lubricantDrums',
        id: cleanId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: normalized.containerId,
        keyB: normalized.partNumber,
        status: normalized.status,
        rev,
        data: normalized,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      })
    );
    existingIds.add(cleanId);
    if (normalized.status === 'ACTIVE') activeContainers.add(upperContainer);
    migratedCount += 1;
  }

  if (migratedCount > 0) {
    stmts.push(
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'DRUMS_CLOUD_MIGRATED',
        entityType: 'lubricantDrum',
        entityId: orgId,
        summary: `Synced ${migratedCount} locally saved oil/lubricant drum(s) to cloud`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );
    await executeBatchedStatements(db, stmts);
  }
  return { migratedCount, skippedCount, rev };
}

function extractVehicleLinePrice(item) {
  const raw =
    Number(item?.paidPrice) ||
    Number(item?.warrantyPrice) ||
    Number(item?.amcPrice) ||
    Number(item?.fmsPrice) ||
    0;
  return Number.isFinite(raw) ? Math.min(100_000_000, Math.max(0, raw)) : 0;
}

export async function handleSaveVehicleEntriesRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const entries = Array.isArray(input.entries) ? input.entries : [];
  if (entries.length === 0) return { savedCount: 0, skippedDuplicates: 0 };

  const linkedEstimateId = String(input.options?.linkedEstimateId ?? '').trim();
  const linkedEstimateNumber = String(input.options?.linkedEstimateNumber ?? '').trim();
  const linkedDraftId = String(input.options?.linkedDraftId ?? '').trim();

  return runWithOptimisticRetry(async () => {
    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;

    const prepared = [];
    for (const item of entries) {
      const rawQty = Number(item.quantity);
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        throw new ApiRuleError(400, 'INVALID_INPUT', `Quantity must be greater than zero for part ${item.partNumber}.`);
      }
      const drumId = String(item.drumId ?? '').trim() || extractDrumIdFromRackId(item.rackId);
      const entryId = item.idempotencyKey
        ? sanitizeId(item.idempotencyKey, 'veh').slice(0, 80)
        : makeIdempotencyKey('veh');

      if (drumId) {
        const qty = roundLubricantQty(rawQty);
        const dispenseLogId = sanitizeId(`disp_${entryId}`, 'disp').slice(0, 80);
        prepared.push({
          kind: 'OIL_DRUM',
          item,
          qty,
          drumId,
          entryId,
          dispenseLogId,
          moveId: makeOilDispenseMovementId(dispenseLogId),
        });
      } else {
        const qty = roundStockQty(rawQty);
        const partNumber = sanitizePartNumber(item.partNumber);
        let resolvedPartId = String(item.partId ?? '').trim();
        if (!resolvedPartId) resolvedPartId = makeOrgScopedId(orgId, 'part', partNumber);
        prepared.push({
          kind: 'PART',
          item,
          qty,
          resolvedPartId,
          partNumber,
          entryId,
          moveId: sanitizeId(`out_${entryId}`, 'out').slice(0, 80),
        });
      }
    }

    // Deduplicate against already committed vehicleRegisters / movements
    let skippedDuplicates = 0;
    const activeRows = [];
    for (const row of prepared) {
      const existingEntry = await getRecord(db, 'vehicleRegisters', row.entryId);
      const existingMove = row.kind === 'PART' ? await getRecord(db, 'movements', row.moveId) : null;
      if (existingEntry || existingMove) {
        skippedDuplicates += 1;
      } else {
        activeRows.push(row);
      }
    }

    const stmts = [];
    const balStateMap = new Map();
    const drumStateMap = new Map();
    const createdPartsMap = new Map();
    const partPriceUpdates = new Map();
    for (const row of activeRows) {
      if (row.kind !== 'PART') continue;
      const linePrice = extractVehicleLinePrice(row.item);
      if (linePrice > 0) {
        partPriceUpdates.set(row.resolvedPartId, linePrice);
      }
    }

    // Load affected balances & drums
    for (const row of activeRows) {
      if (row.kind === 'PART') {
        const partBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [row.resolvedPartId]);
        let balRec = row.item.rackId
          ? partBalances.find((b) => b.data.rackId === row.item.rackId || b.row.id === makeBalanceId(row.resolvedPartId, row.item.rackId))
          : [...partBalances].sort((a, b) => (Number(b.data.currentBalance) || 0) - (Number(a.data.currentBalance) || 0))[0];

        const isCustomUnlisted = !row.item.partId;
        if (!isCustomUnlisted && (!balRec || (Number(balRec.data.currentBalance) || 0) <= 0)) {
          throw new ApiRuleError(
            409,
            'INSUFFICIENT_STOCK',
            `Insufficient stock for part ${row.item.partNumber}. Requested: ${row.qty}, Available: ${balRec?.data.currentBalance ?? 0}`
          );
        }

        let targetBalId = balRec?.row.id;
        let resolvedRackId = balRec?.data.rackId ?? row.item.rackId ?? makeOrgScopedId(orgId, 'rack', 'OTC');
        let resolvedRackCode = balRec?.data.rackCode ?? sanitizeRackCode(row.item.rackId || 'OTC') ?? 'OTC';
        if (!targetBalId) {
          targetBalId = makeBalanceId(row.resolvedPartId, resolvedRackId);
          balRec = await getRecord(db, 'stockBalances', targetBalId);
        }

        let bState = balStateMap.get(targetBalId);
        if (!bState) {
          if (!balRec) {
            if (!createdPartsMap.has(row.resolvedPartId)) {
              const pRec = await getRecord(db, 'parts', row.resolvedPartId);
              if (!pRec) {
                createdPartsMap.set(row.resolvedPartId, true);
                stmts.push(
                  buildUpsertRecordStmt(db, {
                    col: 'parts',
                    id: row.resolvedPartId,
                    workspaceId: orgId,
                    ownerUid: actor.uid,
                    keyA: row.partNumber,
                    rev,
                    data: {
                      id: row.resolvedPartId,
                      workspaceId: orgId,
                      organizationId: orgId,
                      partNumber: row.partNumber,
                      description: sanitizeText(row.item.description || row.partNumber, { maxLength: 300 }),
                      barcode: '',
                      category: 'General',
                      unit: 'PCS',
                      partMinStock: 1,
                      unitPrice: partPriceUpdates.get(row.resolvedPartId) ?? 0,
                      sellingRate: partPriceUpdates.get(row.resolvedPartId) ?? 0,
                      createdBy: actor.uid,
                    },
                    createdAtIso: nowIso,
                    updatedAtIso: nowIso,
                  })
                );
              }
            }
            bState = {
              isNew: true,
              balId: targetBalId,
              partId: row.resolvedPartId,
              partNumber: row.partNumber,
              partDescription: sanitizeText(row.item.description || row.partNumber, { maxLength: 300 }),
              rackId: resolvedRackId,
              rackCode: resolvedRackCode,
              currentBal: 0,
              runningBal: 0,
              totalOut: 0,
              totalDeducted: 0,
              rackMinStock: 1,
              existing: null,
            };
          } else {
            assertOrgOwnership(balRec, orgId, 'Stock balance');
            const liveBal = roundStockQty(Number(balRec.data.currentBalance) || 0);
            bState = {
              isNew: false,
              balId: targetBalId,
              partId: row.resolvedPartId,
              partNumber: String(balRec.data.partNumber ?? row.partNumber),
              partDescription: String(balRec.data.partDescription ?? row.item.description ?? ''),
              rackId: String(balRec.data.rackId ?? resolvedRackId),
              rackCode: String(balRec.data.rackCode ?? resolvedRackCode),
              currentBal: liveBal,
              runningBal: liveBal,
              totalOut: roundStockQty(Number(balRec.data.totalOut) || 0),
              totalDeducted: 0,
              rackMinStock: Number(balRec.data.rackMinStock ?? balRec.data.locationMinStock) || 0,
              existing: balRec,
            };
          }
          balStateMap.set(targetBalId, bState);
        }

        const nextTotalDeducted = roundStockQty(bState.totalDeducted + row.qty);
        if (!isCustomUnlisted && bState.currentBal + 1e-9 < nextTotalDeducted) {
          throw new ApiRuleError(
            409,
            'INSUFFICIENT_STOCK',
            `Insufficient stock for part ${row.item.partNumber} in Rack ${bState.rackCode}. Requested: ${nextTotalDeducted}, Available: ${bState.currentBal}`
          );
        }
        bState.totalDeducted = nextTotalDeducted;
        row.resolvedBalId = targetBalId;
      } else {
        let dState = drumStateMap.get(row.drumId);
        if (!dState) {
          const dRec = await getRecord(db, 'lubricantDrums', row.drumId);
          if (!dRec) {
            throw new ApiRuleError(404, 'INSUFFICIENT_STOCK', `Oil drum record missing for ${row.item.partNumber}`);
          }
          assertOrgOwnership(dRec, orgId, 'Oil drum');
          dState = { rec: dRec, drum: dRec.data, changed: false };
          drumStateMap.set(row.drumId, dState);
        }
        if ((dState.drum.dispenseLogs ?? []).some((l) => l.id === row.dispenseLogId)) {
          row.skipOil = true;
          skippedDuplicates += 1;
          continue;
        }
        const cleanVehicleNo = sanitizeVehicleNumber(row.item.vehicleNumber);
        const cleanJobCardNo = sanitizeText(row.item.jobCardNumber, { maxLength: 50, uppercase: true });
        const issueType = row.item.issueType === 'OTC' ? 'OTC' : 'FLOOR';
        const lineRate = extractVehicleLinePrice(row.item);
        const drumForDispense =
          lineRate > 0 ? { ...dState.drum, unitRate: lineRate } : dState.drum;
        const nextDrum = dispenseFromDrumObj(drumForDispense, {
          id: row.dispenseLogId,
          quantityLitres: row.qty,
          date: sanitizeText(row.item.date, { maxLength: 20 }),
          vehicleOrJobCard: `${cleanVehicleNo} / ${cleanJobCardNo}`,
          technicianRemarks: `Job Card [${issueType}]`,
          issuedBy: actor.displayName || actor.email || 'Operator',
        });
        dState.drum = {
          ...nextDrum,
          unitRate: lineRate > 0 ? lineRate : dState.drum.unitRate,
        };
        dState.changed = true;
        row.drumRackLocation = dState.drum.rackLocation;
      }
    }

    for (const [, state] of balStateMap.entries()) {
      const finalBal = Math.max(0, roundStockQty(state.currentBal - state.totalDeducted));
      const balData = {
        ...(state.existing?.data ?? {}),
        id: state.balId,
        workspaceId: orgId,
        organizationId: orgId,
        partId: state.partId,
        partNumber: state.partNumber,
        partDescription: state.partDescription,
        barcode: String(state.existing?.data?.barcode ?? ''),
        rackId: state.rackId,
        rackCode: state.rackCode,
        totalIn: Number(state.existing?.data?.totalIn) || 0,
        totalOut: roundStockQty(state.totalOut + state.totalDeducted),
        currentBalance: finalBal,
        rackMinStock: state.rackMinStock,
        updatedBy: actor.uid,
      };
      if (state.isNew) {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'stockBalances',
            id: state.balId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: state.partId,
            keyB: state.rackId,
            rev,
            data: balData,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: state.balId,
            expectedVer: state.existing.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: state.partId,
            keyB: state.rackId,
            rev,
            data: balData,
            createdAtIso: state.existing.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      }
    }

    for (const [drumId, dState] of drumStateMap.entries()) {
      if (!dState.changed) continue;
      const normalized = normalizeDrumPayload(orgId, actor, dState.drum, drumId);
      stmts.push(
        ...buildOptimisticUpdateRecordStmts(db, {
          col: 'lubricantDrums',
          id: drumId,
          expectedVer: dState.rec.row.ver,
          workspaceId: orgId,
          ownerUid: dState.rec.row.owner_uid || actor.uid,
          keyA: normalized.containerId,
          keyB: normalized.partNumber,
          status: normalized.status,
          rev,
          data: normalized,
          createdAtIso: dState.rec.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );
    }

    // Persist entered Job Card unit prices back onto existing part master records
    for (const [partId, price] of partPriceUpdates.entries()) {
      if (createdPartsMap.has(partId) || price <= 0) continue;
      const partRec = await getRecord(db, 'parts', partId);
      if (!partRec) continue;
      const partOrg = String(partRec.row.workspace_id || partRec.data.organizationId || '');
      if (partOrg !== orgId) continue;
      const curUnit = Number(partRec.data.unitPrice) || 0;
      const curSell = Number(partRec.data.sellingRate) || 0;
      if (curUnit === price && curSell === price) continue;
      stmts.push(
        ...buildOptimisticUpdateRecordStmts(db, {
          col: 'parts',
          id: partId,
          expectedVer: partRec.row.ver,
          workspaceId: orgId,
          ownerUid: partRec.row.owner_uid || actor.uid,
          keyA: partRec.row.key_a || String(partRec.data.partNumber ?? ''),
          keyB: partRec.row.key_b || String(partRec.data.barcode ?? ''),
          rev,
          data: {
            ...partRec.data,
            unitPrice: price,
            sellingRate: price,
          },
          createdAtIso: partRec.row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );
    }

    let savedCount = 0;
    for (const row of activeRows) {
      if (row.skipOil) continue;
      const issueType = row.item.issueType === 'OTC' ? 'OTC' : 'FLOOR';
      const cleanVehicleNo = sanitizeVehicleNumber(row.item.vehicleNumber);
      const cleanJobCardNo = sanitizeText(row.item.jobCardNumber, { maxLength: 50, uppercase: true });
      const cleanPartNo = sanitizePartNumber(row.item.partNumber) || (row.drumId ? row.drumId.slice(0, 80).toUpperCase() : 'PART');
      const cleanDesc = sanitizeText(row.item.description, { maxLength: 300 }) || cleanPartNo;

      if (row.kind === 'PART') {
        const bState = balStateMap.get(row.resolvedBalId);
        const prevBal = bState.runningBal;
        const nextBal = Math.max(0, roundStockQty(prevBal - row.qty));
        bState.runningBal = nextBal;

        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'movements',
            id: row.moveId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: row.resolvedPartId,
            keyB: 'OUT',
            rev,
            data: {
              id: row.moveId,
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: row.moveId,
              type: 'OUT',
              transferGroupId: '',
              partId: row.resolvedPartId,
              partNumber: cleanPartNo,
              partDescription: cleanDesc,
              rackId: bState.rackId,
              rackCode: bState.rackCode.slice(0, 40),
              counterpartRackCode: '',
              quantity: -row.qty,
              previousBalance: prevBal,
              newBalance: nextBal,
              referenceNo: cleanVehicleNo.slice(0, 80),
              remarks: sanitizeText(`Vehicle Issue [${issueType}]: ${cleanVehicleNo} (JC: ${cleanJobCardNo})`, { maxLength: 300 }),
              performedByUid: actor.uid,
              performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          }),
          buildUpsertRecordStmt(db, {
            col: 'vehicleRegisters',
            id: row.entryId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: cleanVehicleNo,
            keyB: cleanJobCardNo,
            rev,
            data: {
              id: row.entryId,
              workspaceId: orgId,
              organizationId: orgId,
              date: sanitizeText(row.item.date, { maxLength: 20 }),
              vehicleNumber: cleanVehicleNo,
              partId: row.resolvedPartId,
              partNumber: cleanPartNo,
              description: cleanDesc,
              quantity: row.qty,
              jobCardNumber: cleanJobCardNo,
              issueType,
              paidPrice: Math.max(0, Number(row.item.paidPrice) || 0),
              warrantyPrice: Math.max(0, Number(row.item.warrantyPrice) || 0),
              amcPrice: Math.max(0, Number(row.item.amcPrice) || 0),
              fmsPrice: Math.max(0, Number(row.item.fmsPrice) || 0),
              rackId: bState.rackId,
              rackCode: bState.rackCode.slice(0, 40),
              movementId: row.moveId,
              createdByUid: actor.uid,
              createdBy: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        const safePartId =
          row.item.partId && /^[a-zA-Z0-9_-]{1,128}$/.test(row.item.partId)
            ? row.item.partId
            : /^[a-zA-Z0-9_-]{1,128}$/.test(row.drumId)
              ? row.drumId
              : sanitizeId(row.drumId, 'oil');

        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'vehicleRegisters',
            id: row.entryId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: cleanVehicleNo,
            keyB: cleanJobCardNo,
            rev,
            data: {
              id: row.entryId,
              workspaceId: orgId,
              organizationId: orgId,
              date: sanitizeText(row.item.date, { maxLength: 20 }),
              vehicleNumber: cleanVehicleNo,
              partId: safePartId,
              partNumber: cleanPartNo,
              description: cleanDesc,
              quantity: row.qty,
              jobCardNumber: cleanJobCardNo,
              issueType,
              paidPrice: Math.max(0, Number(row.item.paidPrice) || 0),
              warrantyPrice: Math.max(0, Number(row.item.warrantyPrice) || 0),
              amcPrice: Math.max(0, Number(row.item.amcPrice) || 0),
              fmsPrice: Math.max(0, Number(row.item.fmsPrice) || 0),
              rackId: makeOilDrumRackId(row.drumId),
              rackCode: (row.drumRackLocation || 'OIL-BAY-1').slice(0, 40),
              movementId: row.moveId,
              createdByUid: actor.uid,
              createdBy: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }
      savedCount += 1;
    }

    const primaryJobCardNumber = sanitizeText(entries[0]?.jobCardNumber ?? '', { maxLength: 50, uppercase: true });
    let estimateConverted = false;
    if (linkedEstimateId && savedCount > 0 && primaryJobCardNumber) {
      const estRec = await getRecord(db, 'estimates', linkedEstimateId);
      if (estRec) {
        const estOrg = String(estRec.row.workspace_id || estRec.data.organizationId || '');
        const estStatus = String(estRec.data.status ?? '');
        if (estOrg === orgId && (estStatus === 'FINALIZED' || estStatus === 'ACCEPTED')) {
          stmts.push(
            ...buildOptimisticUpdateRecordStmts(db, {
              col: 'estimates',
              id: linkedEstimateId,
              expectedVer: estRec.row.ver,
              workspaceId: orgId,
              ownerUid: estRec.row.owner_uid || actor.uid,
              keyA: String(estRec.data.estimateNumber ?? ''),
              status: 'CONVERTED',
              rev,
              data: {
                ...estRec.data,
                status: 'CONVERTED',
                convertedJobCardNumber: primaryJobCardNumber,
                convertedAt: nowIso,
              },
              createdAtIso: estRec.row.created_at_iso,
              updatedAtIso: nowIso,
            })
          );
          estimateConverted = true;
        }
      }
    }

    let draftClosed = false;
    if (linkedDraftId && savedCount > 0) {
      const draftRec = await getRecord(db, 'jobCardDrafts', linkedDraftId);
      if (draftRec) {
        const draftOrg = String(draftRec.row.workspace_id || draftRec.data.organizationId || '');
        if (draftOrg === orgId) {
          stmts.push(
            buildSoftDeleteRecordStmt(db, { col: 'jobCardDrafts', id: linkedDraftId, rev, nowIso })
          );
          draftClosed = true;
        }
      }
    }

    if (savedCount > 0) {
      stmts.push(
        buildAuditLogStmt(db, {
          actor,
          orgId,
          action: 'VEHICLE_REGISTER_SAVED_WITH_STOCK_OUT',
          entityType: 'vehicleRegister',
          entityId: 'batch',
          summary: `Atomically issued ${savedCount} item(s) for Job Card ${primaryJobCardNumber || 'batch'} with Stock OUT${estimateConverted && linkedEstimateNumber ? ` (converted ${linkedEstimateNumber})` : ''}${draftClosed ? ' (from draft)' : ''}`,
          rev,
          nowIso,
        }),
        buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
      );
      await executeBatchedStatements(db, stmts);
    }

    return { savedCount, skippedDuplicates, estimateConverted, draftClosed, rev };
  });
}

export async function handleUpdateVehicleEntryRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const entryId = String(input.entry?.id ?? input.entryId ?? '').trim();
  const updates = input.updates ?? {};
  const rawNextQty = Number(updates.quantity);
  if (!entryId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Job Card entry ID is required.');
  if (!Number.isFinite(rawNextQty) || rawNextQty <= 0) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Quantity must be greater than zero.');
  }
  const moveId = sanitizeId(input.idempotencyKey || makeIdempotencyKey('jcedit'), 'jcedit').slice(0, 80);
  const revMoveId = sanitizeId(`${moveId}_rev`, 'jcrev').slice(0, 80);
  const outMoveId = sanitizeId(`${moveId}_out`, 'jcout').slice(0, 80);

  return runWithOptimisticRetry(async () => {
    const [entryRec, existingMove, existingRevMove, existingOutMove] = await Promise.all([
      getRecord(db, 'vehicleRegisters', entryId),
      getRecord(db, 'movements', moveId),
      getRecord(db, 'movements', revMoveId),
      getRecord(db, 'movements', outMoveId),
    ]);
    if (!entryRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Job Card entry no longer exists.');
    assertOrgOwnership(entryRec, orgId, 'Job Card entry');

    const data = entryRec.data;
    const oldPartId = String(data.partId ?? '').trim();
    const oldPartNumber = String(data.partNumber ?? '').trim();
    const oldDescription = String(data.description ?? '').trim();
    const oldRackId = String(data.rackId ?? '').trim();
    const oldRackCode = String(data.rackCode ?? '').trim();
    const oldMovementId = String(data.movementId ?? '').trim();
    const oldDrumId = extractDrumIdFromRackId(oldRackId);
    const oldQty = roundStockQty(Number(data.quantity) || 0);

    const cleanedDate = String(updates.date ?? data.date ?? '').trim().slice(0, 20);
    const cleanedVehicle = sanitizeVehicleNumber(updates.vehicleNumber);
    const cleanedJobCard = sanitizeText(updates.jobCardNumber, { maxLength: 50, uppercase: true });
    if (!cleanedDate) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Date is required.');
    }
    if (!cleanedVehicle || !cleanedJobCard) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Vehicle Number and Job Card Number are required.');
    }
    const issueType =
      updates.issueType === 'OTC'
        ? 'OTC'
        : updates.issueType === 'FLOOR'
          ? 'FLOOR'
          : data.issueType === 'OTC'
            ? 'OTC'
            : 'FLOOR';

    const nextPartNumber =
      updates.partNumber !== undefined ? sanitizePartNumber(updates.partNumber) : oldPartNumber;
    if (!nextPartNumber) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Part Number is required.');
    }
    const nextDescription =
      updates.description !== undefined
        ? sanitizeText(updates.description, { maxLength: 300 }) || nextPartNumber
        : oldDescription;
    let nextPartId =
      updates.partId !== undefined ? String(updates.partId ?? '').trim().slice(0, 128) : oldPartId;
    const nextRackId =
      updates.rackId !== undefined ? String(updates.rackId ?? '').trim() : oldRackId;
    const nextDrumId = extractDrumIdFromRackId(nextRackId);
    const nextIsOil = isOilDrumRackId(nextRackId);
    const nextQty = nextIsOil ? roundLubricantQty(rawNextQty) : roundStockQty(rawNextQty);
    const nextRemarks =
      updates.remarks !== undefined
        ? sanitizeText(updates.remarks, { maxLength: 300 })
        : sanitizeText(data.remarks ?? '', { maxLength: 300 });

    const delta = roundStockQty(nextQty - oldQty);
    const sameDrum = Boolean(oldDrumId && nextDrumId && oldDrumId === nextDrumId);
    const sameRackAndPart = Boolean(
      !oldDrumId && !nextDrumId && oldPartId === nextPartId && oldRackId === nextRackId
    );
    const sourceChanged = !(sameDrum || sameRackAndPart);
    const nextPaidPrice = Math.max(0, Number(updates.paidPrice) || 0);
    const nextWarrantyPrice = Math.max(0, Number(updates.warrantyPrice) || 0);
    const nextAmcPrice = Math.max(0, Number(updates.amcPrice) || 0);
    const nextFmsPrice = Math.max(0, Number(updates.fmsPrice) || 0);
    const nextLinePrice = extractVehicleLinePrice({
      paidPrice: nextPaidPrice,
      warrantyPrice: nextWarrantyPrice,
      amcPrice: nextAmcPrice,
      fmsPrice: nextFmsPrice,
    });

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    let nextRackCode = oldRackCode;
    let nextMovementId = oldMovementId;

    if (!sourceChanged) {
      // Same source (same Oil Drum OR same Part + Rack): atomic difference adjustment
      if (oldDrumId) {
        const drumRec = await getRecord(db, 'lubricantDrums', oldDrumId);
        if (drumRec) {
          assertOrgOwnership(drumRec, orgId, 'Oil drum');
          nextRackCode = String(drumRec.data.rackLocation ?? oldRackCode ?? 'OIL-BAY-1').slice(0, 40);
          const dispId = extractDispenseIdFromMovementId(oldMovementId);
          const hasDisp = Boolean(dispId && (drumRec.data.dispenseLogs ?? []).some((l) => l.id === dispId));
          const drumRemarks = nextRemarks
            ? `${nextRemarks} [${issueType}]`.slice(0, 200)
            : `Job Card [${issueType}]`;
          let nextDrum = null;
          if (hasDisp) {
            nextDrum = updateDispenseLogEntryObj(drumRec.data, dispId, {
              quantityLitres: nextQty,
              date: cleanedDate,
              vehicleOrJobCard: `${cleanedVehicle} / ${cleanedJobCard}`,
              technicianRemarks: drumRemarks,
            });
          } else if (delta > 0) {
            const nextDispId = dispId || sanitizeId(`disp_${entryId}_${moveId}`, 'disp').slice(0, 80);
            nextDrum = dispenseFromDrumObj(drumRec.data, {
              id: nextDispId,
              quantityLitres: delta,
              date: cleanedDate,
              vehicleOrJobCard: `${cleanedVehicle} / ${cleanedJobCard}`,
              technicianRemarks: `Job Card qty increased [${issueType}]`,
              issuedBy: actor.displayName || actor.email || 'Operator',
            });
            if (!oldMovementId) {
              nextMovementId = makeOilDispenseMovementId(nextDispId);
            }
          }
          if (!nextDrum && nextLinePrice > 0 && (Number(drumRec.data.unitRate) || 0) !== nextLinePrice) {
            nextDrum = { ...drumRec.data, unitRate: nextLinePrice };
          } else if (nextDrum && nextLinePrice > 0) {
            nextDrum = { ...nextDrum, unitRate: nextLinePrice };
          }
          if (nextDrum) {
            const normalized = normalizeDrumPayload(orgId, actor, nextDrum, oldDrumId);
            stmts.push(
              ...buildOptimisticUpdateRecordStmts(db, {
                col: 'lubricantDrums',
                id: oldDrumId,
                expectedVer: drumRec.row.ver,
                workspaceId: orgId,
                ownerUid: drumRec.row.owner_uid || actor.uid,
                keyA: normalized.containerId,
                keyB: normalized.partNumber,
                status: normalized.status,
                rev,
                data: normalized,
                createdAtIso: drumRec.row.created_at_iso,
                updatedAtIso: nowIso,
              })
            );
          }
        }
      } else if (delta !== 0 && !existingMove && oldPartId && oldRackId) {
        const partBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [oldPartId]);
        const canonicalId = makeBalanceId(oldPartId, oldRackId);
        const balRec =
          partBalances.find((b) => b.row.id === canonicalId) ??
          partBalances.find((b) => b.data.rackId === oldRackId) ??
          null;
        const balId = balRec?.row.id ?? canonicalId;

        if (delta > 0) {
          if (!balRec) {
            throw new ApiRuleError(
              409,
              'INSUFFICIENT_STOCK',
              `No stock balance available in Rack ${oldRackCode || oldRackId} for part ${nextPartNumber}.`
            );
          }
          const currentBal = roundStockQty(Number(balRec.data.currentBalance) || 0);
          if (currentBal + 1e-9 < delta) {
            throw new ApiRuleError(
              409,
              'INSUFFICIENT_STOCK',
              `Insufficient stock in Rack ${oldRackCode || oldRackId} to add +${delta} for ${nextPartNumber}. Available: ${currentBal}`
            );
          }
          const nextBal = Math.max(0, roundStockQty(currentBal - delta));
          nextRackCode = String(balRec.data.rackCode ?? oldRackCode ?? '').slice(0, 40);
          stmts.push(
            ...buildOptimisticUpdateRecordStmts(db, {
              col: 'stockBalances',
              id: balId,
              expectedVer: balRec.row.ver,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: oldPartId,
              keyB: oldRackId,
              rev,
              data: {
                ...balRec.data,
                currentBalance: nextBal,
                totalOut: roundStockQty((Number(balRec.data.totalOut) || 0) + delta),
                updatedBy: actor.uid,
              },
              createdAtIso: balRec.row.created_at_iso,
              updatedAtIso: nowIso,
            }),
            buildUpsertRecordStmt(db, {
              col: 'movements',
              id: moveId,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: oldPartId,
              keyB: 'OUT',
              rev,
              data: {
                id: moveId,
                workspaceId: orgId,
                organizationId: orgId,
                idempotencyKey: moveId,
                type: 'OUT',
                transferGroupId: '',
                partId: oldPartId,
                partNumber: nextPartNumber.slice(0, 80),
                partDescription: nextDescription.slice(0, 300),
                rackId: oldRackId,
                rackCode: nextRackCode,
                counterpartRackCode: '',
                quantity: -delta,
                previousBalance: currentBal,
                newBalance: nextBal,
                referenceNo: cleanedVehicle.slice(0, 80),
                remarks: `Job Card qty increased (${oldQty} -> ${nextQty}) for ${cleanedVehicle}`.slice(0, 300),
                performedByUid: actor.uid,
                performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
              },
              createdAtIso: nowIso,
              updatedAtIso: nowIso,
            })
          );
        } else {
          const returnQty = roundStockQty(Math.abs(delta));
          const prevBal = balRec ? roundStockQty(Number(balRec.data.currentBalance) || 0) : 0;
          const resolvedRackCode = String(balRec?.data.rackCode ?? oldRackCode ?? '').slice(0, 40);
          nextRackCode = resolvedRackCode;
          const balPayload = {
            ...(balRec?.data ?? {}),
            id: balId,
            workspaceId: orgId,
            organizationId: orgId,
            partId: oldPartId,
            partNumber: oldPartNumber.slice(0, 80),
            partDescription: oldDescription.slice(0, 300),
            barcode: String(balRec?.data.barcode ?? ''),
            rackId: oldRackId,
            rackCode: resolvedRackCode,
            totalIn: balRec ? Number(balRec.data.totalIn) || 0 : returnQty,
            totalOut: balRec ? Math.max(0, roundStockQty((Number(balRec.data.totalOut) || 0) - returnQty)) : 0,
            currentBalance: roundStockQty(prevBal + returnQty),
            rackMinStock: balRec ? Number(balRec.data.rackMinStock ?? balRec.data.locationMinStock) || 0 : 0,
            updatedBy: actor.uid,
          };
          if (balRec) {
            stmts.push(
              ...buildOptimisticUpdateRecordStmts(db, {
                col: 'stockBalances',
                id: balId,
                expectedVer: balRec.row.ver,
                workspaceId: orgId,
                ownerUid: actor.uid,
                keyA: oldPartId,
                keyB: oldRackId,
                rev,
                data: balPayload,
                createdAtIso: balRec.row.created_at_iso,
                updatedAtIso: nowIso,
              })
            );
          } else {
            stmts.push(
              buildUpsertRecordStmt(db, {
                col: 'stockBalances',
                id: balId,
                workspaceId: orgId,
                ownerUid: actor.uid,
                keyA: oldPartId,
                keyB: oldRackId,
                rev,
                data: balPayload,
                createdAtIso: nowIso,
                updatedAtIso: nowIso,
              })
            );
          }
          stmts.push(
            buildUpsertRecordStmt(db, {
              col: 'movements',
              id: moveId,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: oldPartId,
              keyB: 'IN',
              rev,
              data: {
                id: moveId,
                workspaceId: orgId,
                organizationId: orgId,
                idempotencyKey: moveId,
                type: 'IN',
                transferGroupId: '',
                partId: oldPartId,
                partNumber: oldPartNumber.slice(0, 80),
                partDescription: oldDescription.slice(0, 300),
                rackId: oldRackId,
                rackCode: resolvedRackCode,
                counterpartRackCode: '',
                quantity: returnQty,
                previousBalance: prevBal,
                newBalance: roundStockQty(prevBal + returnQty),
                referenceNo: `REV-${cleanedVehicle}`.slice(0, 80),
                remarks: `[REVERSAL] Job Card qty reduced (${oldQty} -> ${nextQty}) for ${cleanedVehicle}`.slice(0, 300),
                performedByUid: actor.uid,
                performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
              },
              createdAtIso: nowIso,
              updatedAtIso: nowIso,
            })
          );
        }
      }
    } else if (!existingRevMove && !existingOutMove) {
      // Source changed (Part changed, Rack changed, or Rack <-> Oil Drum swapped)
      // Step A: Reverse OLD entry stock atomically
      if (oldDrumId) {
        const oldDrumRec = await getRecord(db, 'lubricantDrums', oldDrumId);
        if (oldDrumRec) {
          assertOrgOwnership(oldDrumRec, orgId, 'Oil drum');
          const oldDispId = extractDispenseIdFromMovementId(oldMovementId);
          if (oldDispId && (oldDrumRec.data.dispenseLogs ?? []).some((l) => l.id === oldDispId)) {
            const revertedDrum = deleteDispenseLogEntryObj(oldDrumRec.data, oldDispId);
            const normalizedOld = normalizeDrumPayload(orgId, actor, revertedDrum, oldDrumId);
            stmts.push(
              ...buildOptimisticUpdateRecordStmts(db, {
                col: 'lubricantDrums',
                id: oldDrumId,
                expectedVer: oldDrumRec.row.ver,
                workspaceId: orgId,
                ownerUid: oldDrumRec.row.owner_uid || actor.uid,
                keyA: normalizedOld.containerId,
                keyB: normalizedOld.partNumber,
                status: normalizedOld.status,
                rev,
                data: normalizedOld,
                createdAtIso: oldDrumRec.row.created_at_iso,
                updatedAtIso: nowIso,
              })
            );
          }
        }
      } else if (oldPartId && oldRackId && oldQty > 0) {
        const oldPartBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [oldPartId]);
        const oldCanonicalId = makeBalanceId(oldPartId, oldRackId);
        const oldBalRec =
          oldPartBalances.find((b) => b.row.id === oldCanonicalId) ??
          oldPartBalances.find((b) => b.data.rackId === oldRackId) ??
          null;
        const oldBalId = oldBalRec?.row.id ?? oldCanonicalId;
        const prevOldBal = oldBalRec ? roundStockQty(Number(oldBalRec.data.currentBalance) || 0) : 0;
        const resolvedOldRackCode = String(oldBalRec?.data.rackCode ?? oldRackCode ?? '').slice(0, 40);
        const revertedOldBal = {
          ...(oldBalRec?.data ?? {}),
          id: oldBalId,
          workspaceId: orgId,
          organizationId: orgId,
          partId: oldPartId,
          partNumber: oldPartNumber.slice(0, 80),
          partDescription: oldDescription.slice(0, 300),
          barcode: String(oldBalRec?.data.barcode ?? ''),
          rackId: oldRackId,
          rackCode: resolvedOldRackCode,
          totalIn: oldBalRec ? Number(oldBalRec.data.totalIn) || 0 : oldQty,
          totalOut: oldBalRec ? Math.max(0, roundStockQty((Number(oldBalRec.data.totalOut) || 0) - oldQty)) : 0,
          currentBalance: roundStockQty(prevOldBal + oldQty),
          rackMinStock: oldBalRec ? Number(oldBalRec.data.rackMinStock ?? oldBalRec.data.locationMinStock) || 0 : 0,
          updatedBy: actor.uid,
        };
        if (oldBalRec) {
          stmts.push(
            ...buildOptimisticUpdateRecordStmts(db, {
              col: 'stockBalances',
              id: oldBalId,
              expectedVer: oldBalRec.row.ver,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: oldPartId,
              keyB: oldRackId,
              rev,
              data: revertedOldBal,
              createdAtIso: oldBalRec.row.created_at_iso,
              updatedAtIso: nowIso,
            })
          );
        } else {
          stmts.push(
            buildUpsertRecordStmt(db, {
              col: 'stockBalances',
              id: oldBalId,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: oldPartId,
              keyB: oldRackId,
              rev,
              data: revertedOldBal,
              createdAtIso: nowIso,
              updatedAtIso: nowIso,
            })
          );
        }
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'movements',
            id: revMoveId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: oldPartId,
            keyB: 'IN',
            rev,
            data: {
              id: revMoveId,
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: revMoveId,
              type: 'IN',
              transferGroupId: '',
              partId: oldPartId,
              partNumber: oldPartNumber.slice(0, 80),
              partDescription: oldDescription.slice(0, 300),
              rackId: oldRackId,
              rackCode: resolvedOldRackCode,
              counterpartRackCode: '',
              quantity: oldQty,
              previousBalance: prevOldBal,
              newBalance: roundStockQty(prevOldBal + oldQty),
              referenceNo: `REV-${cleanedVehicle}`.slice(0, 80),
              remarks: `[REVERSAL] Job Card edited (${oldPartNumber} -> ${nextPartNumber}) for ${cleanedVehicle}`.slice(0, 300),
              performedByUid: actor.uid,
              performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }

      // Step B: Deduct NEW entry stock atomically
      if (nextDrumId) {
        const nextDrumRec = await getRecord(db, 'lubricantDrums', nextDrumId);
        if (!nextDrumRec) {
          throw new ApiRuleError(404, 'INVALID_INPUT', 'Selected oil drum was not found.');
        }
        assertOrgOwnership(nextDrumRec, orgId, 'Oil drum');
        if (nextDrumRec.data.status !== 'ACTIVE') {
          throw new ApiRuleError(400, 'INSUFFICIENT_STOCK', 'Cannot issue from a closed oil drum.');
        }
        const newDispId = sanitizeId(`disp_${entryId}_${moveId}`, 'disp').slice(0, 80);
        const drumRemarks = nextRemarks
          ? `${nextRemarks} [${issueType}]`.slice(0, 200)
          : `Job Card edited [${issueType}]`;
        const updatedNextDrum = dispenseFromDrumObj(nextDrumRec.data, {
          id: newDispId,
          quantityLitres: nextQty,
          date: cleanedDate,
          vehicleOrJobCard: `${cleanedVehicle} / ${cleanedJobCard}`,
          technicianRemarks: drumRemarks,
          issuedBy: actor.displayName || actor.email || 'Operator',
        });
        const drumWithRate =
          nextLinePrice > 0 ? { ...updatedNextDrum, unitRate: nextLinePrice } : updatedNextDrum;
        const normalizedNext = normalizeDrumPayload(orgId, actor, drumWithRate, nextDrumId);
        nextRackCode = String(normalizedNext.rackLocation ?? 'OIL-BAY-1').slice(0, 40);
        nextMovementId = makeOilDispenseMovementId(newDispId);
        nextPartId = nextPartId || normalizedNext.partId || nextDrumId;
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'lubricantDrums',
            id: nextDrumId,
            expectedVer: nextDrumRec.row.ver,
            workspaceId: orgId,
            ownerUid: nextDrumRec.row.owner_uid || actor.uid,
            keyA: normalizedNext.containerId,
            keyB: normalizedNext.partNumber,
            status: normalizedNext.status,
            rev,
            data: normalizedNext,
            createdAtIso: nextDrumRec.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        if (!nextPartId || !nextRackId) {
          throw new ApiRuleError(
            400,
            'INVALID_INPUT',
            'Select a valid catalog Part and Source Rack (or Oil Drum) when changing the issued part.'
          );
        }
        const nextPartBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [nextPartId]);
        const nextCanonicalId = makeBalanceId(nextPartId, nextRackId);
        const nextBalRec =
          nextPartBalances.find((b) => b.row.id === nextCanonicalId) ??
          nextPartBalances.find((b) => b.data.rackId === nextRackId) ??
          null;
        if (!nextBalRec) {
          throw new ApiRuleError(
            409,
            'INSUFFICIENT_STOCK',
            `No stock balance available in selected Rack for part ${nextPartNumber}.`
          );
        }
        const currentNewBal = roundStockQty(Number(nextBalRec.data.currentBalance) || 0);
        if (currentNewBal + 1e-9 < nextQty) {
          throw new ApiRuleError(
            409,
            'INSUFFICIENT_STOCK',
            `Insufficient stock in Rack ${nextBalRec.data.rackCode || nextRackId} for ${nextPartNumber}. Requested: ${nextQty}, Available: ${currentNewBal}`
          );
        }
        const finalNewBal = Math.max(0, roundStockQty(currentNewBal - nextQty));
        nextRackCode = String(nextBalRec.data.rackCode ?? nextRackId).slice(0, 40);
        nextMovementId = outMoveId;
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: nextBalRec.row.id,
            expectedVer: nextBalRec.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: nextPartId,
            keyB: nextRackId,
            rev,
            data: {
              ...nextBalRec.data,
              currentBalance: finalNewBal,
              totalOut: roundStockQty((Number(nextBalRec.data.totalOut) || 0) + nextQty),
              updatedBy: actor.uid,
            },
            createdAtIso: nextBalRec.row.created_at_iso,
            updatedAtIso: nowIso,
          }),
          buildUpsertRecordStmt(db, {
            col: 'movements',
            id: outMoveId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: nextPartId,
            keyB: 'OUT',
            rev,
            data: {
              id: outMoveId,
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: outMoveId,
              type: 'OUT',
              transferGroupId: '',
              partId: nextPartId,
              partNumber: nextPartNumber.slice(0, 80),
              partDescription: nextDescription.slice(0, 300),
              rackId: nextRackId,
              rackCode: nextRackCode,
              counterpartRackCode: '',
              quantity: -nextQty,
              previousBalance: currentNewBal,
              newBalance: finalNewBal,
              referenceNo: cleanedVehicle.slice(0, 80),
              remarks: `Job Card edited issue (${nextQty} of ${nextPartNumber}) for ${cleanedVehicle} (JC: ${cleanedJobCard})`.slice(0, 300),
              performedByUid: actor.uid,
              performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
            },
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }
    }

    // Persist edited Job Card unit price back onto the part master record
    if (!nextDrumId && nextPartId && nextLinePrice > 0) {
      const partRec = await getRecord(db, 'parts', nextPartId);
      if (partRec) {
        const partOrg = String(partRec.row.workspace_id || partRec.data.organizationId || '');
        const curUnit = Number(partRec.data.unitPrice) || 0;
        const curSell = Number(partRec.data.sellingRate) || 0;
        if (partOrg === orgId && (curUnit !== nextLinePrice || curSell !== nextLinePrice)) {
          stmts.push(
            ...buildOptimisticUpdateRecordStmts(db, {
              col: 'parts',
              id: nextPartId,
              expectedVer: partRec.row.ver,
              workspaceId: orgId,
              ownerUid: partRec.row.owner_uid || actor.uid,
              keyA: partRec.row.key_a || String(partRec.data.partNumber ?? ''),
              keyB: partRec.row.key_b || String(partRec.data.barcode ?? ''),
              rev,
              data: {
                ...partRec.data,
                unitPrice: nextLinePrice,
                sellingRate: nextLinePrice,
              },
              createdAtIso: partRec.row.created_at_iso,
              updatedAtIso: nowIso,
            })
          );
        }
      }
    }

    const auditSummary = sourceChanged
      ? `Updated Job Card ${cleanedJobCard} (${cleanedVehicle}): ${oldPartNumber} (${oldQty} from ${oldRackCode || oldRackId}) -> ${nextPartNumber} (${nextQty} from ${nextRackCode || nextRackId})`
      : `Updated Job Card ${cleanedJobCard} (${cleanedVehicle}) part ${nextPartNumber}: qty ${oldQty} -> ${nextQty}`;

    stmts.push(
      ...buildOptimisticUpdateRecordStmts(db, {
        col: 'vehicleRegisters',
        id: entryId,
        expectedVer: entryRec.row.ver,
        workspaceId: orgId,
        ownerUid: entryRec.row.owner_uid || actor.uid,
        keyA: cleanedVehicle,
        keyB: cleanedJobCard,
        rev,
        data: {
          ...data,
          date: cleanedDate,
          vehicleNumber: cleanedVehicle,
          jobCardNumber: cleanedJobCard,
          issueType,
          partId: nextPartId,
          partNumber: nextPartNumber.slice(0, 80),
          description: nextDescription.slice(0, 300),
          rackId: nextRackId,
          rackCode: nextRackCode.slice(0, 40),
          movementId: nextMovementId,
          quantity: nextQty,
          paidPrice: nextPaidPrice,
          warrantyPrice: nextWarrantyPrice,
          amcPrice: nextAmcPrice,
          fmsPrice: nextFmsPrice,
          remarks: nextRemarks,
        },
        createdAtIso: entryRec.row.created_at_iso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'VEHICLE_REGISTER_UPDATED',
        entityType: 'vehicleRegister',
        entityId: entryId,
        summary: auditSummary.slice(0, 400),
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { ok: true, rev };
  });
}

export async function handleDeleteVehicleEntryRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Permission denied.');
  }
  const orgId = resolveActorOrgId(actor);
  const entryId = String(input.entry?.id ?? input.entryId ?? '').trim();
  if (!entryId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Entry ID is required.');
  const revMoveId = sanitizeId(`rev_${entryId}`, 'rev').slice(0, 80);

  return runWithOptimisticRetry(async () => {
    const [entryRec, existingRevMove] = await Promise.all([
      getRecord(db, 'vehicleRegisters', entryId),
      getRecord(db, 'movements', revMoveId),
    ]);
    if (!entryRec) return { ok: true };
    assertOrgOwnership(entryRec, orgId, 'Job Card entry');

    const data = entryRec.data;
    const partId = String(data.partId ?? '');
    const partNumber = String(data.partNumber ?? '');
    const partDesc = String(data.description ?? '');
    const rackId = String(data.rackId ?? '');
    const rackCode = String(data.rackCode ?? '');
    const vehicleNumber = String(data.vehicleNumber ?? '');
    const jobCardNumber = String(data.jobCardNumber ?? '');
    const qty = roundStockQty(Number(data.quantity) || 0);

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const stmts = [];
    const docDrumId = extractDrumIdFromRackId(rackId);

    if (docDrumId) {
      const drumRec = await getRecord(db, 'lubricantDrums', docDrumId);
      const dispId = extractDispenseIdFromMovementId(String(data.movementId ?? ''));
      if (drumRec && dispId && (drumRec.data.dispenseLogs ?? []).some((l) => l.id === dispId)) {
        const restored = deleteDispenseLogEntryObj(drumRec.data, dispId);
        const normalized = normalizeDrumPayload(orgId, actor, restored, docDrumId);
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'lubricantDrums',
            id: docDrumId,
            expectedVer: drumRec.row.ver,
            workspaceId: orgId,
            ownerUid: drumRec.row.owner_uid || actor.uid,
            keyA: normalized.containerId,
            keyB: normalized.partNumber,
            status: normalized.status,
            rev,
            data: normalized,
            createdAtIso: drumRec.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      }
    } else if (partId && rackId && qty > 0 && !existingRevMove) {
      const partBalances = await listRecordsByWorkspace(db, 'stockBalances', orgId, 'AND key_a = ?', [partId]);
      const canonicalId = makeBalanceId(partId, rackId);
      const balRec =
        partBalances.find((b) => b.row.id === canonicalId) ??
        partBalances.find((b) => b.data.rackId === rackId) ??
        null;
      const balId = balRec?.row.id ?? canonicalId;
      const prevBal = balRec ? roundStockQty(Number(balRec.data.currentBalance) || 0) : 0;
      const resolvedRackCode = String(balRec?.data.rackCode ?? rackCode).slice(0, 40);
      const balPayload = {
        ...(balRec?.data ?? {}),
        id: balId,
        workspaceId: orgId,
        organizationId: orgId,
        partId,
        partNumber: partNumber.slice(0, 80),
        partDescription: partDesc.slice(0, 300),
        barcode: String(balRec?.data.barcode ?? ''),
        rackId,
        rackCode: resolvedRackCode,
        totalIn: balRec ? Number(balRec.data.totalIn) || 0 : qty,
        totalOut: balRec ? Math.max(0, roundStockQty((Number(balRec.data.totalOut) || 0) - qty)) : 0,
        currentBalance: roundStockQty(prevBal + qty),
        rackMinStock: balRec ? Number(balRec.data.rackMinStock ?? balRec.data.locationMinStock) || 0 : 0,
        updatedBy: actor.uid,
      };
      if (balRec) {
        stmts.push(
          ...buildOptimisticUpdateRecordStmts(db, {
            col: 'stockBalances',
            id: balId,
            expectedVer: balRec.row.ver,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: rackId,
            rev,
            data: balPayload,
            createdAtIso: balRec.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        );
      } else {
        stmts.push(
          buildUpsertRecordStmt(db, {
            col: 'stockBalances',
            id: balId,
            workspaceId: orgId,
            ownerUid: actor.uid,
            keyA: partId,
            keyB: rackId,
            rev,
            data: balPayload,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
          })
        );
      }
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: revMoveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: partId,
          keyB: 'IN',
          rev,
          data: {
            id: revMoveId,
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: revMoveId,
            type: 'IN',
            transferGroupId: '',
            partId,
            partNumber: partNumber.slice(0, 80),
            partDescription: partDesc.slice(0, 300),
            rackId,
            rackCode: resolvedRackCode,
            counterpartRackCode: '',
            quantity: qty,
            previousBalance: prevBal,
            newBalance: roundStockQty(prevBal + qty),
            referenceNo: `CANCEL-${vehicleNumber}`.slice(0, 80),
            remarks: `[REVERSAL] Cancelled Job Card ${jobCardNumber} for ${vehicleNumber}`.slice(0, 300),
            performedByUid: actor.uid,
            performedByName: (actor.displayName || actor.email || 'User').slice(0, 120),
          },
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        })
      );
    }

    stmts.push(
      buildSoftDeleteRecordStmt(db, { col: 'vehicleRegisters', id: entryId, rev, nowIso }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'VEHICLE_REGISTER_REVERSED',
        entityType: 'vehicleRegister',
        entityId: entryId,
        summary: `Cancelled Job Card ${jobCardNumber} for vehicle ${vehicleNumber} and reversed ${qty} unit(s) of ${partNumber}`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
    );

    await executeBatchedStatements(db, stmts);
    return { ok: true, rev };
  });
}

// ============================================================================
// Job Card Drafts (Zero inventory stock mutation until explicitly issued)
// ============================================================================

export async function handleSaveJobCardDraftRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const raw = input.draft ?? input ?? {};
  const draftDate = sanitizeText(raw.date, { maxLength: 20 });
  const vehicleNumber = sanitizeVehicleNumber(raw.vehicleNumber);
  const jobCardNumber = sanitizeText(raw.jobCardNumber, { maxLength: 50, uppercase: true });
  const notes = sanitizeText(raw.notes ?? '', { maxLength: 300 });
  const rawItems = Array.isArray(raw.items) ? raw.items.slice(0, 150) : [];

  if (!draftDate) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Date is required to save a Job Card draft.');
  }
  if (!vehicleNumber && !jobCardNumber) {
    throw new ApiRuleError(
      400,
      'INVALID_INPUT',
      'Enter at least Vehicle Number or Job Card Number to save a draft.'
    );
  }

  const sanitizedItems = rawItems
    .map((item, idx) => ({
      id: sanitizeId(item?.id || `row_${idx + 1}`, 'row').slice(0, 80),
      partNumberInput: sanitizeText(item?.partNumberInput ?? '', { maxLength: 80 }),
      partId: String(item?.partId ?? '').trim().slice(0, 128),
      description: sanitizeText(item?.description ?? '', { maxLength: 300 }),
      quantity: String(item?.quantity ?? '1').trim().slice(0, 24),
      issueType: item?.issueType === 'OTC' ? 'OTC' : 'FLOOR',
      category:
        item?.category === 'warranty' || item?.category === 'amc' || item?.category === 'fms'
          ? item.category
          : 'paid',
      unitPrice: String(item?.unitPrice ?? '0').trim().slice(0, 24),
      rackId: String(item?.rackId ?? '').trim().slice(0, 128),
      customDescription: sanitizeText(item?.customDescription ?? '', { maxLength: 300 }),
      customRackCode: sanitizeText(item?.customRackCode ?? '', { maxLength: 40, uppercase: true }),
    }))
    .filter(
      (item) =>
        item.partNumberInput ||
        item.customDescription ||
        (Number(item.unitPrice) || 0) > 0
    );

  const requestedId = String(raw.id ?? '').trim();
  const draftId = requestedId
    ? sanitizeId(requestedId, 'jcdraft').slice(0, 80)
    : makeIdempotencyKey('jcdraft');

  const linkedEstimateId = String(raw.linkedEstimateId ?? '').trim().slice(0, 128);
  const linkedEstimateNumber = sanitizeText(raw.linkedEstimateNumber ?? '', { maxLength: 60 });

  return runWithOptimisticRetry(async () => {
    const existing = await getRecord(db, 'jobCardDrafts', draftId);
    if (existing) assertOrgOwnership(existing, orgId, 'Job Card draft');

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const payload = {
      id: draftId,
      workspaceId: orgId,
      organizationId: orgId,
      date: draftDate,
      vehicleNumber,
      jobCardNumber,
      notes,
      items: sanitizedItems,
      linkedEstimateId: linkedEstimateId || undefined,
      linkedEstimateNumber: linkedEstimateNumber || undefined,
      createdByUid: existing?.data?.createdByUid ?? actor.uid,
      createdBy: existing?.data?.createdBy ?? (actor.displayName || actor.email || 'Operator').slice(0, 120),
    };

    const stmts = [
      ...(existing
        ? buildOptimisticUpdateRecordStmts(db, {
            col: 'jobCardDrafts',
            id: draftId,
            expectedVer: existing.row.ver,
            workspaceId: orgId,
            ownerUid: existing.row.owner_uid || actor.uid,
            keyA: vehicleNumber || 'DRAFT',
            keyB: jobCardNumber || 'DRAFT',
            rev,
            data: payload,
            createdAtIso: existing.row.created_at_iso,
            updatedAtIso: nowIso,
          })
        : [
            buildUpsertRecordStmt(db, {
              col: 'jobCardDrafts',
              id: draftId,
              workspaceId: orgId,
              ownerUid: actor.uid,
              keyA: vehicleNumber || 'DRAFT',
              keyB: jobCardNumber || 'DRAFT',
              rev,
              data: payload,
              createdAtIso: nowIso,
              updatedAtIso: nowIso,
            }),
          ]),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: existing ? 'JOB_CARD_DRAFT_UPDATED' : 'JOB_CARD_DRAFT_CREATED',
        entityType: 'jobCardDraft',
        entityId: draftId,
        summary: `${existing ? 'Updated' : 'Saved'} Job Card draft ${jobCardNumber || '(no JC)'} (${vehicleNumber || 'no vehicle'}) with ${sanitizedItems.length} part row(s) [no stock deducted]`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ];

    await executeBatchedStatements(db, stmts);
    return {
      ok: true,
      id: draftId,
      draft: {
        ...payload,
        createdAt: existing?.row.created_at_iso ?? nowIso,
        updatedAt: nowIso,
      },
      rev,
    };
  });
}

export async function handleDeleteJobCardDraftRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Operator permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const draftId = String(input.draftId ?? input.id ?? '').trim();
  if (!draftId) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Draft ID is required.');
  }

  return runWithOptimisticRetry(async () => {
    const existing = await getRecord(db, 'jobCardDrafts', draftId);
    if (!existing) {
      throw new ApiRuleError(404, 'INVALID_INPUT', 'Job Card draft not found.');
    }
    assertOrgOwnership(existing, orgId, 'Job Card draft');

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    await executeBatchedStatements(db, [
      buildSoftDeleteRecordStmt(db, { col: 'jobCardDrafts', id: draftId, rev, nowIso }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'JOB_CARD_DRAFT_DELETED',
        entityType: 'jobCardDraft',
        entityId: draftId,
        summary: `Deleted Job Card draft ${existing.data.jobCardNumber || draftId} (${existing.data.vehicleNumber || ''})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);
    return { ok: true, rev };
  });
}

// ============================================================================
// Estimates (Zero inventory stock mutation)
// ============================================================================

async function allocateSequentialEstimateNumber(db, orgId, dateIso, nowIso) {
  const istToday = getIstDateIso();
  const clean = String(dateIso || istToday).replace(/[^0-9]/g, '');
  const dateKey = clean.length === 8 ? clean : istToday.replace(/-/g, '');
  const prefix = `EST-${dateKey}-`;

  const existing = await listRecordsByWorkspace(db, 'estimates', orgId, 'AND key_a LIKE ?', [`${prefix}%`]);
  let maxLocal = 0;
  for (const r of existing) {
    const num = String(r.data.estimateNumber ?? r.row.key_a ?? '').toUpperCase();
    if (num.startsWith(prefix)) {
      const n = Number.parseInt(num.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxLocal) maxLocal = n;
    }
  }

  const counterKey = `est_${orgId}_${dateKey}`;
  await db
    .prepare(
      `INSERT INTO d1_counters (counter_key, seq, updated_at_iso) VALUES (?, ?, ?)
       ON CONFLICT(counter_key) DO UPDATE SET seq = MAX(d1_counters.seq, excluded.seq - 1) + 1, updated_at_iso = excluded.updated_at_iso`
    )
    .bind(counterKey, maxLocal + 1, nowIso)
    .run();
  const row = await db.prepare('SELECT seq FROM d1_counters WHERE counter_key = ?').bind(counterKey).first();
  const nextSeq = Math.max(maxLocal + 1, Number(row?.seq) || 1);
  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

export async function handleCreateEstimateRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You do not have permission to create estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  const payload = normalizeAndComputeEstimatePayload(input.payload ?? input);
  const status = (input.payload?.status ?? input.status) === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';
  const estimateId = makeIdempotencyKey('est');
  const nowIso = new Date().toISOString();
  const estimateNumber = await allocateSequentialEstimateNumber(db, orgId, payload.estimateDate, nowIso);
  const rev = (await getOrgRev(db, orgId)) + 1;

  const docData = {
    id: estimateId,
    workspaceId: orgId,
    organizationId: orgId,
    estimateNumber,
    revisionNumber: 1,
    sourceEstimateNumber: '',
    ...payload,
    status,
    convertedJobCardNumber: '',
    convertedAt: '',
    createdByUid: actor.uid,
    createdBy: (actor.displayName || actor.email || 'User').slice(0, 120),
  };

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'estimates',
      id: estimateId,
      workspaceId: orgId,
      ownerUid: actor.uid,
      keyA: estimateNumber,
      status,
      rev,
      data: docData,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'ESTIMATE_CREATED',
      entityType: 'estimate',
      entityId: estimateId,
      summary: `Created ${status} estimate ${estimateNumber} for ${payload.vehicleNumber} (${payload.customerName}) — ₹${payload.grandTotal.toLocaleString('en-IN')}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);

  return { id: estimateId, estimateNumber, rev };
}

export async function handleUpdateDraftEstimateRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You do not have permission to edit estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  const estimateId = String(input.estimateId ?? input.existing?.id ?? '').trim();
  const existing = await getRecord(db, 'estimates', estimateId);
  assertOrgOwnership(existing, orgId, 'Estimate');
  if (existing.data.status !== 'DRAFT') {
    throw new ApiRuleError(
      400,
      'INVALID_INPUT',
      'Finalized estimates are snapshot-locked and cannot be edited directly. Create a duplicate / new revision instead.'
    );
  }
  const payload = normalizeAndComputeEstimatePayload(input.payload ?? input);
  const nextStatus = (input.payload?.status ?? input.status) === 'FINALIZED' ? 'FINALIZED' : 'DRAFT';
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;

  await db.batch([
    ...buildOptimisticUpdateRecordStmts(db, {
      col: 'estimates',
      id: estimateId,
      expectedVer: existing.row.ver,
      workspaceId: orgId,
      ownerUid: existing.row.owner_uid || actor.uid,
      keyA: String(existing.data.estimateNumber ?? ''),
      status: nextStatus,
      rev,
      data: {
        ...existing.data,
        ...payload,
        status: nextStatus,
        convertedJobCardNumber: '',
        convertedAt: '',
      },
      createdAtIso: existing.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: nextStatus === 'FINALIZED' ? 'ESTIMATE_FINALIZED' : 'ESTIMATE_UPDATED',
      entityType: 'estimate',
      entityId: estimateId,
      summary: `${nextStatus === 'FINALIZED' ? 'Finalized' : 'Updated'} estimate ${existing.data.estimateNumber} for ${payload.vehicleNumber} — ₹${payload.grandTotal.toLocaleString('en-IN')}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleUpdateEstimateStatusRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You do not have permission to change estimate status.');
  }
  const orgId = resolveActorOrgId(actor);
  const estimateId = String(input.estimateId ?? '').trim();
  const nextStatus = String(input.nextStatus ?? '').trim();
  if (!['FINALIZED', 'ACCEPTED', 'REJECTED'].includes(nextStatus)) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Invalid target estimate status.');
  }
  const existing = await getRecord(db, 'estimates', estimateId);
  assertOrgOwnership(existing, orgId, 'Estimate');
  if (existing.data.status === 'CONVERTED') {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Converted estimates are permanently locked.');
  }
  if (existing.data.status === nextStatus) return { ok: true };
  if (existing.data.status === 'DRAFT' && nextStatus !== 'FINALIZED') {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Finalize the draft estimate before marking it Accepted or Rejected.');
  }
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    ...buildOptimisticUpdateRecordStmts(db, {
      col: 'estimates',
      id: estimateId,
      expectedVer: existing.row.ver,
      workspaceId: orgId,
      ownerUid: existing.row.owner_uid || actor.uid,
      keyA: String(existing.data.estimateNumber ?? ''),
      status: nextStatus,
      rev,
      data: { ...existing.data, status: nextStatus },
      createdAtIso: existing.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: `ESTIMATE_${nextStatus}`,
      entityType: 'estimate',
      entityId: estimateId,
      summary: `Marked estimate ${existing.data.estimateNumber} (${existing.data.vehicleNumber}) as ${nextStatus}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleDuplicateEstimateRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You do not have permission to duplicate estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  const sourceId = String(input.estimateId ?? input.source?.id ?? '').trim();
  const sourceRec = await getRecord(db, 'estimates', sourceId);
  assertOrgOwnership(sourceRec, orgId, 'Estimate');
  const src = sourceRec.data;
  const today = getIstDateIso();
  const nextRevision = Math.min(1000, Math.max(1, (Number(src.revisionNumber) || 1) + 1));
  const isSrcComp = src.gstMode === 'COMPONENT';
  const legacyRate = !isSrcComp && src.gstEnabled ? sanitizeGstRate(src.gstRate) : 0;
  const legacyActive = !isSrcComp && Boolean(src.gstEnabled) && legacyRate > 0;

  const clonedPayload = normalizeAndComputeEstimatePayload({
    estimateDate: today,
    vehicleNumber: src.vehicleNumber,
    customerName: src.customerName,
    customerMobile: src.customerMobile,
    items: (src.items ?? []).map((item, idx) => ({
      ...item,
      id: `item_${idx + 1}_${Date.now().toString(36)}`,
      discountPercent: isSrcComp ? sanitizeGstRate(item.discountPercent ?? 0) : 0,
      gstEnabled: isSrcComp ? Boolean(item.gstEnabled) : legacyActive,
      gstRate: isSrcComp ? (item.gstEnabled ? sanitizeGstRate(item.gstRate ?? 0) : 0) : legacyRate,
    })),
    computerCharges: src.computerCharges,
    computerGstEnabled: isSrcComp ? Boolean(src.computerGstEnabled) : legacyActive && src.computerCharges > 0,
    computerGstRate: isSrcComp ? (src.computerGstEnabled ? sanitizeGstRate(src.computerGstRate ?? 0) : 0) : src.computerCharges > 0 ? legacyRate : 0,
    labourCharges: src.labourCharges,
    labourGstEnabled: isSrcComp ? Boolean(src.labourGstEnabled) : legacyActive && src.labourCharges > 0,
    labourGstRate: isSrcComp ? (src.labourGstEnabled ? sanitizeGstRate(src.labourGstRate ?? 0) : 0) : src.labourCharges > 0 ? legacyRate : 0,
    otherCharges: src.otherCharges,
    otherChargesLabel: src.otherChargesLabel,
    otherGstEnabled: isSrcComp ? Boolean(src.otherGstEnabled) : legacyActive && src.otherCharges > 0,
    otherGstRate: isSrcComp ? (src.otherGstEnabled ? sanitizeGstRate(src.otherGstRate ?? 0) : 0) : src.otherCharges > 0 ? legacyRate : 0,
    manualCharges: Array.isArray(src.manualCharges) && src.manualCharges.length > 0
      ? src.manualCharges.map((mc, idx) => ({
          ...mc,
          id: `mc_${idx + 1}_${Date.now().toString(36)}`,
          gstEnabled: isSrcComp ? Boolean(mc.gstEnabled) : legacyActive && mc.amount > 0,
          gstRate: isSrcComp ? (mc.gstEnabled ? sanitizeGstRate(mc.gstRate ?? 0) : 0) : legacyRate,
        }))
      : undefined,
    discountAmount: src.discountAmount,
    gstType: src.gstType,
    gstin: src.gstin,
    notes: src.notes,
    termsAndConditions: src.termsAndConditions,
  });

  const estimateId = makeIdempotencyKey('est');
  const nowIso = new Date().toISOString();
  const estimateNumber = await allocateSequentialEstimateNumber(db, orgId, today, nowIso);
  const rev = (await getOrgRev(db, orgId)) + 1;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'estimates',
      id: estimateId,
      workspaceId: orgId,
      ownerUid: actor.uid,
      keyA: estimateNumber,
      status: 'DRAFT',
      rev,
      data: {
        id: estimateId,
        workspaceId: orgId,
        organizationId: orgId,
        estimateNumber,
        revisionNumber: nextRevision,
        sourceEstimateNumber: src.estimateNumber,
        ...clonedPayload,
        status: 'DRAFT',
        convertedJobCardNumber: '',
        convertedAt: '',
        createdByUid: actor.uid,
        createdBy: (actor.displayName || actor.email || 'User').slice(0, 120),
      },
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'ESTIMATE_DUPLICATED',
      entityType: 'estimate',
      entityId: estimateId,
      summary: `Duplicated ${src.estimateNumber} into new Draft ${estimateNumber} (Rev ${nextRevision})`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { id: estimateId, estimateNumber, rev };
}

export async function handleMarkEstimateConvertedRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You do not have permission to convert estimates.');
  }
  const orgId = resolveActorOrgId(actor);
  const estimateId = String(input.estimateId ?? '').trim();
  const jobCardNumber = sanitizeText(input.jobCardNumber ?? '', { maxLength: 50, uppercase: true });
  if (!jobCardNumber) throw new ApiRuleError(400, 'INVALID_INPUT', 'Job Card Number is required to mark estimate converted.');

  const existing = await getRecord(db, 'estimates', estimateId);
  assertOrgOwnership(existing, orgId, 'Estimate');
  if (existing.data.status === 'CONVERTED') return { ok: true };

  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    ...buildOptimisticUpdateRecordStmts(db, {
      col: 'estimates',
      id: estimateId,
      expectedVer: existing.row.ver,
      workspaceId: orgId,
      ownerUid: existing.row.owner_uid || actor.uid,
      keyA: String(existing.data.estimateNumber ?? ''),
      status: 'CONVERTED',
      rev,
      data: {
        ...existing.data,
        status: 'CONVERTED',
        convertedJobCardNumber: jobCardNumber,
        convertedAt: nowIso,
      },
      createdAtIso: existing.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'ESTIMATE_CONVERTED_TO_JOB_CARD',
      entityType: 'estimate',
      entityId: estimateId,
      summary: `Converted estimate ${existing.data.estimateNumber} to Job Card ${jobCardNumber} (${existing.data.vehicleNumber})`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleDeleteEstimateRpc(db, actor, input) {
  const orgId = resolveActorOrgId(actor);
  const estimateId = String(input.estimateId ?? '').trim();
  const existing = await getRecord(db, 'estimates', estimateId);
  assertOrgOwnership(existing, orgId, 'Estimate');

  const canDelete =
    existing.data.status === 'DRAFT' ? isStoreOperatorRole(actor.role) : isAdminRole(actor.role);
  if (!canDelete) {
    throw new ApiRuleError(
      403,
      'INVALID_INPUT',
      existing.data.status === 'DRAFT'
        ? 'You do not have permission to delete estimates.'
        : 'Only Store Admins can delete finalized or historical estimates.'
    );
  }
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    buildSoftDeleteRecordStmt(db, { col: 'estimates', id: estimateId, rev, nowIso }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'ESTIMATE_DELETED',
      entityType: 'estimate',
      entityId: estimateId,
      summary: `Deleted estimate ${existing.data.estimateNumber} (${existing.data.status}, ${existing.data.vehicleNumber})`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

// ============================================================================
// Settings, Company Profile, Backup Restore, Clear Inventory, Audit Log
// ============================================================================

export async function handleSaveSettingsRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const settingDocId = getSettingsDocId(orgId);
  const organizationName = sanitizeText(input.organizationName, { maxLength: 120 }) || 'RackStock Store';
  const warehouseCode = sanitizeRackCode(input.warehouseCode) || 'WH-01';
  const defaultMinStock = Math.max(0, Math.min(1_000_000, Number(input.defaultMinStock) || 0));
  const lowStockAlertPercent = Math.max(0, Math.min(500, Number(input.lowStockAlertPercent) || 0));
  const nowIso = new Date().toISOString();
  const existing = await getRecord(db, 'settings', settingDocId);
  const rev = (await getOrgRev(db, orgId)) + 1;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'settings',
      id: settingDocId,
      workspaceId: orgId,
      ownerUid: actor.uid,
      rev,
      data: {
        ...(existing?.data ?? {}),
        id: settingDocId,
        workspaceId: orgId,
        organizationId: orgId,
        organizationName,
        warehouseCode,
        defaultMinStock,
        lowStockAlertPercent,
        updatedBy: actor.uid,
      },
      createdAtIso: existing?.row.created_at_iso ?? nowIso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: settingDocId,
      summary: `Updated warehouse settings (${organizationName}, ${warehouseCode})`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleSaveCompanyProfileRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Store Admins can update the Company / Workshop Profile.');
  }
  const orgId = resolveActorOrgId(actor);
  const cleanName = sanitizeCompanyName(input.companyName);
  const cleanAddress = sanitizeCompanyAddress(input.address);
  const cleanPhone = String(input.phone ?? '').trim().slice(0, 30);
  const cleanGstin = String(input.gstin ?? '').trim().toUpperCase().slice(0, 30);
  const cleanLogo = sanitizeCompanyLogoDataUrl(input.logoDataUrl);
  const cleanTerms = String(input.termsAndConditions ?? '').trim().slice(0, 1000);
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  const settingDocId = getSettingsDocId(orgId);

  const [orgRec, setRec] = await Promise.all([
    getRecord(db, 'organizations', orgId),
    getRecord(db, 'settings', settingDocId),
  ]);
  const stmts = [];

  if (orgRec) {
    const nextStoreName = cleanName.length >= 2 ? cleanName : String(orgRec.data.storeName ?? 'RackStock Store');
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'organizations',
        id: orgId,
        workspaceId: orgId,
        ownerUid: orgRec.row.owner_uid || actor.uid,
        status: orgRec.data.status || 'ACTIVE',
        rev,
        data: {
          ...orgRec.data,
          storeName: nextStoreName.slice(0, 120),
          mobile: cleanPhone,
          address: cleanAddress,
        },
        createdAtIso: orgRec.row.created_at_iso,
        updatedAtIso: nowIso,
      })
    );
  }

  stmts.push(
    buildUpsertRecordStmt(db, {
      col: 'settings',
      id: settingDocId,
      workspaceId: orgId,
      ownerUid: actor.uid,
      rev,
      data: {
        ...(setRec?.data ?? {}),
        id: settingDocId,
        workspaceId: orgId,
        organizationId: orgId,
        organizationName: (cleanName || setRec?.data.organizationName || orgRec?.data.storeName || 'RackStock Store').slice(0, 120),
        warehouseCode: setRec?.data.warehouseCode ?? 'WH-01',
        defaultMinStock: setRec?.data.defaultMinStock ?? 5,
        lowStockAlertPercent: setRec?.data.lowStockAlertPercent ?? 20,
        companyName: cleanName,
        companyLogoDataUrl: cleanLogo,
        companyAddress: cleanAddress,
        companyPhone: cleanPhone,
        companyGstin: cleanGstin,
        companyTermsAndConditions: cleanTerms,
        companyProfileUpdatedAt: nowIso,
        updatedBy: actor.uid,
      },
      createdAtIso: setRec?.row.created_at_iso ?? nowIso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'COMPANY_PROFILE_UPDATED',
      entityType: 'organization',
      entityId: orgId,
      summary: `Updated Company / Workshop Profile${cleanName ? ` (${cleanName})` : ''}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
  );

  if (orgRec) {
    const platRev = (await getOrgRev(db, '__platform__')) + 1;
    stmts.push(buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db));
  }

  await executeBatchedStatements(db, stmts);
  return {
    profile: {
      companyName: cleanName,
      logoDataUrl: cleanLogo,
      address: cleanAddress,
      phone: cleanPhone,
      gstin: cleanGstin,
      termsAndConditions: cleanTerms,
      updatedAt: nowIso,
    },
    rev,
  };
}

export async function handleRestoreBackupRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required to restore backups.');
  }
  const orgId = resolveActorOrgId(actor);
  const snapshot = input.snapshot;
  if (!snapshot || typeof snapshot !== 'object') {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Backup snapshot payload is required.');
  }

  const settingDocId = getSettingsDocId(orgId);
  const isSameOrgLegacy =
    orgId === 'rackstock-main' && (!snapshot.organizationId || snapshot.organizationId === 'rackstock-main');
  const isSameOrgRestore = isSameOrgLegacy || snapshot.organizationId === orgId;
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;

  const [existingEsts, existingSet] = await Promise.all([
    listRecordsByWorkspace(db, 'estimates', orgId),
    getRecord(db, 'settings', settingDocId),
  ]);
  const existingEstIds = new Set(existingEsts.map((e) => e.row.id));

  const rackIdMap = new Map();
  const partIdMap = new Map();
  const stmts = [];

  for (const r of snapshot.racks ?? []) {
    const code = sanitizeRackCode(r.code);
    if (!code) continue;
    const targetRackId = isSameOrgRestore && r.id ? String(r.id) : makeOrgScopedId(orgId, 'rack', code);
    if (r.id) rackIdMap.set(r.id, targetRackId);
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'racks',
        id: targetRackId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: code,
        active: r.active ? 1 : 0,
        rev,
        data: {
          id: targetRackId,
          workspaceId: orgId,
          organizationId: orgId,
          code,
          name: sanitizeText(r.name || code, { maxLength: 100 }) || code,
          zone: sanitizeText(r.zone ?? '', { maxLength: 80 }),
          notes: sanitizeText(r.notes ?? '', { maxLength: 300, multiline: true }),
          active: Boolean(r.active),
          createdBy: actor.uid,
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  for (const p of snapshot.parts ?? []) {
    const cleanPartNo = sanitizePartNumber(p.partNumber);
    if (!cleanPartNo) continue;
    const targetPartId = isSameOrgRestore && p.id ? String(p.id) : makeOrgScopedId(orgId, 'part', cleanPartNo);
    if (p.id) partIdMap.set(p.id, targetPartId);
    const barcode = sanitizeText(p.barcode ?? '', { maxLength: 120 });
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'parts',
        id: targetPartId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: cleanPartNo,
        keyB: barcode,
        rev,
        data: {
          id: targetPartId,
          workspaceId: orgId,
          organizationId: orgId,
          partNumber: cleanPartNo,
          description: sanitizeText(p.description || cleanPartNo, { maxLength: 300 }) || cleanPartNo,
          barcode,
          category: sanitizeText(p.category ?? '', { maxLength: 80 }),
          unit: sanitizeText(p.unit || 'PCS', { maxLength: 30 }) || 'PCS',
          partMinStock: Math.max(0, Number(p.partMinStock) || 0),
          unitPrice: Math.min(100_000_000, Math.max(0, Number(p.unitPrice ?? p.sellingRate) || 0)),
          lastIssuedDate: parseFlexibleDateToIso(p.lastIssuedDate) || '',
          supersededBy: normalizePartCode(p.supersededBy ?? ''),
          replacesPartNo: normalizePartCode(p.replacesPartNo ?? ''),
          alternatePartNos: parseAlternatePartNos(p.alternatePartNos, cleanPartNo),
          compatibleModels: sanitizeCompatibleModels(p.compatibleModels ?? ''),
          createdBy: actor.uid,
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  for (const b of snapshot.stockBalances ?? []) {
    const mappedPartId = partIdMap.get(b.partId) ?? (isSameOrgRestore ? b.partId : makeOrgScopedId(orgId, 'part', b.partNumber));
    const mappedRackId = rackIdMap.get(b.rackId) ?? (isSameOrgRestore ? b.rackId : makeOrgScopedId(orgId, 'rack', b.rackCode));
    const targetBalId = isSameOrgRestore && b.id ? String(b.id) : makeBalanceId(mappedPartId, mappedRackId);
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'stockBalances',
        id: targetBalId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: mappedPartId,
        keyB: mappedRackId,
        rev,
        data: {
          id: targetBalId,
          workspaceId: orgId,
          organizationId: orgId,
          partId: mappedPartId,
          partNumber: sanitizePartNumber(b.partNumber),
          partDescription: sanitizeText(b.partDescription ?? '', { maxLength: 300 }),
          barcode: sanitizeText(b.barcode ?? '', { maxLength: 120 }),
          rackId: mappedRackId,
          rackCode: sanitizeRackCode(b.rackCode),
          totalIn: Math.max(0, Number(b.totalIn) || 0),
          totalOut: Math.max(0, Number(b.totalOut) || 0),
          currentBalance: Math.max(0, Number(b.currentBalance) || 0),
          rackMinStock: Math.max(0, Number(b.rackMinStock ?? b.locationMinStock) || 0),
          updatedBy: actor.uid,
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  if (snapshot.settings) {
    const cp = snapshot.companyProfile;
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'settings',
        id: settingDocId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        rev,
        data: {
          ...(existingSet?.data ?? {}),
          id: settingDocId,
          workspaceId: orgId,
          organizationId: orgId,
          organizationName: sanitizeText(snapshot.settings.organizationName, { maxLength: 120 }) || 'RackStock Store',
          warehouseCode: sanitizeRackCode(snapshot.settings.warehouseCode) || 'WH-01',
          defaultMinStock: Math.max(0, Number(snapshot.settings.defaultMinStock) || 0),
          lowStockAlertPercent: Math.max(0, Math.min(500, Number(snapshot.settings.lowStockAlertPercent) || 0)),
          ...(cp
            ? {
                companyName: sanitizeCompanyName(cp.companyName),
                companyLogoDataUrl: sanitizeCompanyLogoDataUrl(cp.logoDataUrl),
                companyAddress: sanitizeCompanyAddress(cp.address),
                companyPhone: String(cp.phone ?? '').trim().slice(0, 30),
                companyGstin: String(cp.gstin ?? '').trim().toUpperCase().slice(0, 30),
                companyTermsAndConditions: String(cp.termsAndConditions ?? '').trim().slice(0, 1000),
                companyProfileUpdatedAt: nowIso,
              }
            : {}),
          updatedBy: actor.uid,
        },
        createdAtIso: existingSet?.row.created_at_iso ?? nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  if (Array.isArray(snapshot.movements)) {
    for (const m of snapshot.movements) {
      if (!m || !m.type) continue;
      const mappedPartId = partIdMap.get(m.partId) ?? m.partId ?? '';
      const mappedRackId = rackIdMap.get(m.rackId) ?? m.rackId ?? '';
      const targetMoveId = String(m.id || m.idempotencyKey || makeIdempotencyKey('mov')).slice(0, 120);
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'movements',
          id: targetMoveId,
          workspaceId: orgId,
          ownerUid: actor.uid,
          keyA: mappedPartId,
          keyB: String(m.type),
          rev,
          data: {
            ...m,
            id: targetMoveId,
            workspaceId: orgId,
            organizationId: orgId,
            partId: mappedPartId,
            rackId: mappedRackId,
          },
          createdAtIso: String(m.createdAt ?? nowIso),
          updatedAtIso: nowIso,
        })
      );
    }
  }

  for (const drum of snapshot.lubricantDrums ?? []) {
    const targetDrumId = isSameOrgRestore && drum.id ? String(drum.id) : makeOrgScopedId(orgId, 'drum', drum.containerId || drum.id);
    const normalized = normalizeDrumPayload(orgId, actor, { ...drum, partId: drum.partId ? (partIdMap.get(drum.partId) ?? drum.partId) : '' }, targetDrumId);
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'lubricantDrums',
        id: targetDrumId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: normalized.containerId,
        keyB: normalized.partNumber,
        status: normalized.status,
        rev,
        data: normalized,
        createdAtIso: normalized.createdAtIso || nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  for (const entry of snapshot.vehicleEntries ?? []) {
    const targetEntryId = isSameOrgRestore && entry.id ? String(entry.id) : makeOrgScopedId(orgId, 'veh', entry.id || makeIdempotencyKey('veh'));
    const mappedPartId = partIdMap.get(entry.partId) ?? entry.partId ?? '';
    const mappedRackId = entry.rackId ? (rackIdMap.get(entry.rackId) ?? entry.rackId) : '';
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'vehicleRegisters',
        id: targetEntryId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: sanitizeVehicleNumber(entry.vehicleNumber),
        keyB: sanitizeText(entry.jobCardNumber ?? 'JC', { maxLength: 50, uppercase: true }),
        rev,
        data: {
          id: targetEntryId,
          workspaceId: orgId,
          organizationId: orgId,
          date: String(entry.date ?? '2026-01-01').slice(0, 20),
          vehicleNumber: sanitizeVehicleNumber(entry.vehicleNumber || 'UNKNOWN'),
          partId: String(mappedPartId).slice(0, 128),
          partNumber: sanitizePartNumber(entry.partNumber || 'PART'),
          description: sanitizeText(entry.description || 'Part', { maxLength: 300 }),
          quantity: Math.max(0.001, Number(entry.quantity) || 1),
          jobCardNumber: sanitizeText(entry.jobCardNumber || 'JC', { maxLength: 50, uppercase: true }),
          issueType: entry.issueType === 'OTC' ? 'OTC' : 'FLOOR',
          paidPrice: Math.max(0, Number(entry.paidPrice) || 0),
          warrantyPrice: Math.max(0, Number(entry.warrantyPrice) || 0),
          amcPrice: Math.max(0, Number(entry.amcPrice) || 0),
          fmsPrice: Math.max(0, Number(entry.fmsPrice) || 0),
          rackId: String(mappedRackId).slice(0, 128),
          rackCode: sanitizeRackCode(entry.rackCode ?? ''),
          movementId: String(entry.movementId ?? '').slice(0, 128),
          createdByUid: entry.createdByUid ?? actor.uid,
          createdBy: String(entry.createdBy ?? actor.displayName ?? 'Admin').slice(0, 120),
        },
        createdAtIso: String(entry.createdAt ?? nowIso),
        updatedAtIso: nowIso,
      })
    );
  }

  for (const est of snapshot.estimates ?? []) {
    if (!Array.isArray(est.items) || est.items.length === 0) continue;
    const targetEstId = isSameOrgRestore && est.id ? String(est.id) : makeOrgScopedId(orgId, 'est', est.estimateNumber || est.id);
    if (existingEstIds.has(targetEstId)) continue;
    const validStatuses = ['DRAFT', 'FINALIZED', 'ACCEPTED', 'REJECTED', 'CONVERTED'];
    const restoredStatus = validStatuses.includes(String(est.status)) ? est.status : 'FINALIZED';
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'estimates',
        id: targetEstId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: String(est.estimateNumber ?? targetEstId).slice(0, 50),
        status: restoredStatus,
        rev,
        data: {
          ...est,
          id: targetEstId,
          workspaceId: orgId,
          organizationId: orgId,
          status: restoredStatus,
          createdByUid: est.createdByUid ?? actor.uid,
          createdBy: String(est.createdBy ?? actor.displayName ?? 'Admin').slice(0, 120),
        },
        createdAtIso: String(est.createdAt ?? nowIso),
        updatedAtIso: nowIso,
      })
    );
  }

  stmts.push(
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'BACKUP_RESTORED',
      entityType: 'workspace',
      entityId: orgId,
      summary: `Restored backup (${(snapshot.parts ?? []).length} parts, ${(snapshot.racks ?? []).length} racks, ${(snapshot.stockBalances ?? []).length} balances)`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db)
  );

  await executeBatchedStatements(db, stmts);
  return { ok: true, rev };
}

export async function handleClearAllInventoryRpc(db, actor) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    db
      .prepare(
        `UPDATE d1_records
         SET deleted = 1, rev = ?, ver = ver + 1, updated_at_iso = ?
         WHERE workspace_id = ? AND deleted = 0 AND col IN ('stockBalances', 'parts', 'racks', 'movements', 'vehicleRegisters')`
      )
      .bind(rev, nowIso, orgId),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'CLEAR_ALL_INVENTORY',
      entityType: 'warehouse',
      entityId: orgId,
      summary: `Cleared all parts, racks, balances, movements, and vehicle register records for store ${orgId}`,
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

export async function handleWriteAuditLogRpc(db, actor, input) {
  if (!isStoreOperatorRole(actor.role)) return { ok: true };
  const orgId = resolveActorOrgId(actor);
  const nowIso = new Date().toISOString();
  const rev = (await getOrgRev(db, orgId)) + 1;
  await db.batch([
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: String(input.action ?? ''),
      entityType: String(input.entityType ?? ''),
      entityId: String(input.entityId ?? ''),
      summary: String(input.summary ?? ''),
      rev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
  ]);
  return { ok: true, rev };
}

// ============================================================================
// Physical Stock Adjustment Request & Admin Approval Workflow
// ============================================================================

export async function handleSubmitStockAdjustmentRequestRpc(db, actor, input) {
  const orgId = resolveActorOrgId(actor);
  const partNumber = sanitizePartNumber(input.partNumber ?? '');
  const description = sanitizeText(input.description ?? '', { maxLength: 300 });
  const rackCode = sanitizeRackCode(input.rackCode ?? '');
  const unit = sanitizeText(input.unit ?? 'PCS', { maxLength: 30 }) || 'PCS';
  const reason = sanitizeText(input.reason ?? '', { maxLength: 300 });
  const adjustmentDirection = String(input.adjustmentDirection ?? 'IN').toUpperCase() === 'OUT' ? 'OUT' : 'IN';
  const requestedQty = roundStockQty(Number(input.requestedQty));

  if (!partNumber) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Part Number is required.');
  }
  if (!rackCode) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Rack / Location code is required.');
  }
  if (!Number.isFinite(requestedQty) || requestedQty <= 0 || requestedQty > 100_000_000) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Requested quantity must be greater than 0.');
  }

  return runWithOptimisticRetry(async () => {
    const nowIso = new Date().toISOString();
    const partRow = await db
      .prepare('SELECT id, data_json FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
      .bind('parts', orgId, partNumber)
      .first();

    let resolvedPartId = '';
    let resolvedDescription = description;
    let resolvedUnit = unit;
    let requestType = 'NEW_PART_STOCK';

    if (partRow && partRow.id) {
      resolvedPartId = String(partRow.id);
      requestType = 'ADD_STOCK';
      try {
        const parsedPart = JSON.parse(partRow.data_json);
        if (!resolvedDescription) {
          resolvedDescription = sanitizeText(parsedPart.description ?? partNumber, { maxLength: 300 });
        }
        resolvedUnit = sanitizeText(parsedPart.unit ?? unit, { maxLength: 30 }) || 'PCS';
      } catch {
        if (!resolvedDescription) resolvedDescription = partNumber;
      }
    }

    if (!resolvedDescription) {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'Description is required for a new part request.');
    }

    let resolvedRackId = String(input.rackId ?? '').trim();
    const rackRow = await db
      .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
      .bind('racks', orgId, rackCode)
      .first();
    if (rackRow?.id) {
      resolvedRackId = String(rackRow.id);
    }

    // Server-derived current system balance so client cannot spoof it
    let currentSystemQty = 0;
    if (resolvedPartId && resolvedRackId) {
      const balRec = await getRecord(db, 'stockBalances', makeBalanceId(resolvedPartId, resolvedRackId));
      if (balRec) {
        currentSystemQty = Math.max(0, roundStockQty(Number(balRec.data.currentBalance) || 0));
      }
    }

    const reqId = `adjreq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const rev = (await getOrgRev(db, orgId)) + 1;
    const requestedByName = sanitizeText(actor.displayName || actor.email || 'User', { maxLength: 120 }) || 'User';
    const docData = {
      id: reqId,
      workspaceId: orgId,
      organizationId: orgId,
      requestType,
      adjustmentDirection,
      ...(resolvedPartId ? { partId: resolvedPartId } : {}),
      partNumber,
      description: resolvedDescription,
      unit: resolvedUnit,
      ...(resolvedRackId ? { rackId: resolvedRackId } : {}),
      rackCode,
      requestedQty,
      currentSystemQty,
      reason: reason || 'Physical stock adjustment request',
      status: 'PENDING',
      requestedByUid: actor.uid,
      requestedByName,
      requestedByRole: actor.role,
      reviewedByUid: '',
      reviewedByName: '',
      reviewedAt: null,
      adminNote: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await db.batch([
      buildUpsertRecordStmt(db, {
        col: 'stockAdjustmentRequests',
        id: reqId,
        workspaceId: orgId,
        ownerUid: actor.uid,
        keyA: partNumber,
        keyB: rackCode,
        status: 'PENDING',
        active: 1,
        rev,
        data: docData,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'STOCK_ADJUST_REQUESTED',
        entityType: 'STOCK_ADJUST_REQ',
        entityId: reqId,
        summary: `${requestedByName} requested ${adjustmentDirection === 'OUT' ? '-' : '+'}${requestedQty} ${resolvedUnit} for ${partNumber} (${rackCode})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);

    return { ok: true, id: reqId, request: docData, rev };
  });
}

export async function handleApproveStockAdjustmentRequestRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'ADMIN_REQUIRED', 'Only Store Admin can approve stock adjustment requests.');
  }
  const orgId = resolveActorOrgId(actor);
  const requestId = String(input.requestId ?? '').trim();
  const adminNote = sanitizeText(input.adminNote ?? '', { maxLength: 300 });
  if (!requestId) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Request ID is required.');
  }

  const reqRec = await getRecord(db, 'stockAdjustmentRequests', requestId);
  if (!reqRec) {
    throw new ApiRuleError(404, 'NOT_FOUND', 'Adjustment request not found.');
  }
  assertOrgOwnership(reqRec, orgId, 'Adjustment request');
  if (reqRec.data.status !== 'PENDING') {
    throw new ApiRuleError(409, 'ALREADY_REVIEWED', `This request is already ${reqRec.data.status}.`);
  }

  const reqData = reqRec.data;
  const approvedQtyRaw =
    input.approvedQty !== undefined && input.approvedQty !== '' && input.approvedQty !== null
      ? Number(input.approvedQty)
      : Number(reqData.requestedQty);
  const approvedQty = roundStockQty(approvedQtyRaw);
  if (!Number.isFinite(approvedQty) || approvedQty <= 0 || approvedQty > 100_000_000) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Approved quantity must be greater than 0.');
  }

  const idempotencyKey = `adjapp_${requestId}`.slice(0, 100);
  const reviewerName = sanitizeText(actor.displayName || actor.email || 'Admin', { maxLength: 120 }) || 'Admin';
  const remarkParts = [
    `Approved Physical Adj`,
    `Req by ${reqData.requestedByName || 'Staff'}`,
    reqData.reason ? `Reason: ${reqData.reason}` : '',
    adminNote ? `Admin: ${adminNote}` : '',
  ].filter(Boolean);
  const combinedRemark = remarkParts.join(' · ').slice(0, 300);

  // Check if part currently exists in catalog
  const existingPartRow = reqData.partId
    ? await getRecord(db, 'parts', reqData.partId)
    : null;
  const partLookupRow = existingPartRow
    ? { id: existingPartRow.row.id }
    : await db
        .prepare('SELECT id FROM d1_records WHERE col = ? AND workspace_id = ? AND key_a = ? AND deleted = 0 LIMIT 1')
        .bind('parts', orgId, sanitizePartNumber(reqData.partNumber))
        .first();

  const adjustmentDirection =
    String(reqData.adjustmentDirection ?? 'IN').toUpperCase() === 'OUT' ? 'OUT' : 'IN';

  if (adjustmentDirection === 'OUT') {
    if (!partLookupRow?.id) {
      throw new ApiRuleError(
        400,
        'INVALID_INPUT',
        'Cannot deduct stock for a part that does not exist in inventory.'
      );
    }
    await handleExecuteStockOperationRpc(db, actor, {
      idempotencyKey,
      operation: 'OUT',
      partId: String(partLookupRow.id),
      rackId: reqData.rackId || undefined,
      rackCode: reqData.rackCode,
      quantity: approvedQty,
      referenceNo: requestId.slice(0, 24),
      remarks: combinedRemark,
    });
  } else if (partLookupRow?.id) {
    await handleExecuteStockOperationRpc(db, actor, {
      idempotencyKey,
      operation: 'IN',
      partId: String(partLookupRow.id),
      rackId: reqData.rackId || undefined,
      rackCode: reqData.rackCode,
      quantity: approvedQty,
      referenceNo: requestId.slice(0, 24),
      remarks: combinedRemark,
    });
  } else {
    await handleSavePartRpc(db, actor, {
      partNumber: reqData.partNumber,
      description: reqData.description || reqData.partNumber,
      barcode: '',
      category: '',
      unit: reqData.unit || 'PCS',
      partMinStock: 1,
      rackCode: reqData.rackCode,
      openingQuantity: approvedQty,
      idempotencyKey,
    });
  }

  return runWithOptimisticRetry(async () => {
    const freshRec = await getRecord(db, 'stockAdjustmentRequests', requestId);
    if (!freshRec) return { ok: true, id: requestId };
    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const updatedData = {
      ...freshRec.data,
      status: 'APPROVED',
      approvedQty,
      reviewedByUid: actor.uid,
      reviewedByName: reviewerName,
      reviewedAt: nowIso,
      adminNote,
      updatedAt: nowIso,
    };

    await db.batch([
      buildUpsertRecordStmt(db, {
        col: 'stockAdjustmentRequests',
        id: requestId,
        workspaceId: orgId,
        ownerUid: freshRec.row.owner_uid || freshRec.data.requestedByUid || actor.uid,
        keyA: freshRec.data.partNumber,
        keyB: freshRec.data.rackCode,
        status: 'APPROVED',
        active: 1,
        rev,
        data: updatedData,
        createdAtIso: freshRec.row.created_at_iso || freshRec.data.createdAt || nowIso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'STOCK_ADJUST_APPROVED',
        entityType: 'STOCK_ADJUST_REQ',
        entityId: requestId,
        summary: `Approved ${adjustmentDirection === 'OUT' ? '-' : '+'}${approvedQty} ${freshRec.data.unit || 'PCS'} for ${freshRec.data.partNumber} (${freshRec.data.rackCode})`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);

    return { ok: true, id: requestId, request: updatedData, rev };
  });
}

export async function handleRejectStockAdjustmentRequestRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'ADMIN_REQUIRED', 'Only Store Admin can reject stock adjustment requests.');
  }
  const orgId = resolveActorOrgId(actor);
  const requestId = String(input.requestId ?? '').trim();
  const adminNote = sanitizeText(input.adminNote ?? '', { maxLength: 300 });
  if (!requestId) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Request ID is required.');
  }

  return runWithOptimisticRetry(async () => {
    const reqRec = await getRecord(db, 'stockAdjustmentRequests', requestId);
    if (!reqRec) {
      throw new ApiRuleError(404, 'NOT_FOUND', 'Adjustment request not found.');
    }
    assertOrgOwnership(reqRec, orgId, 'Adjustment request');
    if (reqRec.data.status !== 'PENDING') {
      throw new ApiRuleError(409, 'ALREADY_REVIEWED', `This request is already ${reqRec.data.status}.`);
    }

    const nowIso = new Date().toISOString();
    const rev = (await getOrgRev(db, orgId)) + 1;
    const reviewerName = sanitizeText(actor.displayName || actor.email || 'Admin', { maxLength: 120 }) || 'Admin';
    const updatedData = {
      ...reqRec.data,
      status: 'REJECTED',
      reviewedByUid: actor.uid,
      reviewedByName: reviewerName,
      reviewedAt: nowIso,
      adminNote,
      updatedAt: nowIso,
    };

    await db.batch([
      buildUpsertRecordStmt(db, {
        col: 'stockAdjustmentRequests',
        id: requestId,
        workspaceId: orgId,
        ownerUid: reqRec.row.owner_uid || reqRec.data.requestedByUid || actor.uid,
        keyA: reqRec.data.partNumber,
        keyB: reqRec.data.rackCode,
        status: 'REJECTED',
        active: 1,
        rev,
        data: updatedData,
        createdAtIso: reqRec.row.created_at_iso || reqRec.data.createdAt || nowIso,
        updatedAtIso: nowIso,
      }),
      buildAuditLogStmt(db, {
        actor,
        orgId,
        action: 'STOCK_ADJUST_REJECTED',
        entityType: 'STOCK_ADJUST_REQ',
        entityId: requestId,
        summary: `Rejected adjustment request for ${reqRec.data.partNumber} (${reqRec.data.rackCode})${adminNote ? `: ${adminNote}` : ''}`,
        rev,
        nowIso,
      }),
      buildBumpOrgRevStmt(orgId, rev, nowIso)(db),
    ]);

    return { ok: true, id: requestId, request: updatedData, rev };
  });
}
