import * as XLSX from 'xlsx';
import type {
  Language,
  LubricantDispenseLog,
  LubricantDrum,
  LubricantTopUpLog,
  LubricantUnitLabel,
  LubricantVarianceStatus,
} from '../types/rackstock.ts';
import {
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
} from './inputSanitizer.ts';

export const PACK_CAPACITY_PRESETS = [20, 50, 210] as const;
export const QUICK_DISPENSE_STEPS = [0.5, 1, 5, 10] as const;
export const LOW_LEVEL_THRESHOLD_PERCENT = 15;

export interface LubricantGradePreset {
  value: string;
  en: string;
  hi: string;
  defaultUnit: LubricantUnitLabel;
  codePrefix: string;
}

export const LUBRICANT_GRADE_PRESETS: readonly LubricantGradePreset[] = [
  {
    value: '15W40 CI4+ Engine Oil',
    en: '15W40 CI4+ Engine Oil',
    hi: '15W40 CI4+ इंजन ऑयल',
    defaultUnit: 'L',
    codePrefix: '15W40',
  },
  {
    value: '80W90 Gear Oil',
    en: '80W90 Gear Oil',
    hi: '80W90 गियर ऑयल',
    defaultUnit: 'L',
    codePrefix: '80W90',
  },
  {
    value: 'DEF / AdBlue',
    en: 'DEF / AdBlue',
    hi: 'DEF / एडब्लू',
    defaultUnit: 'L',
    codePrefix: 'DEF',
  },
  {
    value: 'Coolant',
    en: 'Coolant',
    hi: 'कूलेंट',
    defaultUnit: 'L',
    codePrefix: 'COOL',
  },
  {
    value: 'Hydraulic Oil',
    en: 'Hydraulic Oil',
    hi: 'हाइड्रोलिक ऑयल',
    defaultUnit: 'L',
    codePrefix: 'HYD',
  },
  {
    value: 'Grease',
    en: 'Grease',
    hi: 'ग्रीस',
    defaultUnit: 'Kg',
    codePrefix: 'GRS',
  },
] as const;

export function roundLubricantQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Math.abs(rounded) < 0.005 ? 0 : rounded;
}

function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Math.abs(rounded) < 0.005 ? 0 : rounded;
}

function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function getDisplayOilGrade(oilGrade: string, language: Language): string {
  const clean = oilGrade.trim();
  const preset = LUBRICANT_GRADE_PRESETS.find(
    (p) => p.value.toLowerCase() === clean.toLowerCase()
  );
  if (!preset) return clean;
  return language === 'hi' ? preset.hi : preset.en;
}

export function suggestContainerId(
  oilGrade: string,
  existingDrums: readonly LubricantDrum[]
): string {
  const preset = LUBRICANT_GRADE_PRESETS.find(
    (p) => p.value.toLowerCase() === oilGrade.trim().toLowerCase()
  );
  const rawSlug = preset
    ? preset.codePrefix
    : sanitizePartNumber(oilGrade)
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase()
        .slice(0, 6) || 'OIL';
  const prefix = `DRM-${rawSlug}-`;
  let maxSeq = 0;
  for (const d of existingDrums) {
    if (d.containerId.toUpperCase().startsWith(prefix)) {
      const seq = Number.parseInt(d.containerId.slice(prefix.length), 10);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
}

export interface DrumComputedMetrics {
  capacityLitres: number;
  totalIssuedLitres: number;
  theoreticalRemainingLitres: number;
  displayRemainingLitres: number;
  remainingPercent: number;
  issuedPercent: number;
  isLowLevel: boolean;
  totalIssuedValue: number;
}

export function computeDrumMetrics(
  drum: Pick<
    LubricantDrum,
    'capacityLitres' | 'dispenseLogs' | 'status' | 'actualLeftoverLitres' | 'remainingLitres'
  >
): DrumComputedMetrics {
  const capacityLitres = Math.max(0, roundLubricantQty(Number(drum.capacityLitres) || 0));
  const logs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const totalIssuedLitres = roundLubricantQty(
    logs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const totalIssuedValue = roundCurrency(
    logs.reduce((sum, l) => sum + Math.max(0, Number(l.totalValue) || 0), 0)
  );
  const theoreticalRemainingLitres = roundLubricantQty(capacityLitres - totalIssuedLitres);

  const displayRemainingLitres =
    drum.status === 'CLOSED'
      ? Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? drum.remainingLitres ?? 0))
      : Math.max(0, theoreticalRemainingLitres);

  const remainingPercent =
    capacityLitres > 0
      ? Math.min(100, Math.max(0, roundLubricantQty((displayRemainingLitres / capacityLitres) * 100)))
      : 0;
  const issuedPercent =
    capacityLitres > 0
      ? Math.min(100, Math.max(0, roundLubricantQty((totalIssuedLitres / capacityLitres) * 100)))
      : 0;

  const isLowLevel =
    drum.status === 'ACTIVE' &&
    capacityLitres > 0 &&
    remainingPercent < LOW_LEVEL_THRESHOLD_PERCENT;

  return {
    capacityLitres,
    totalIssuedLitres,
    theoreticalRemainingLitres,
    displayRemainingLitres,
    remainingPercent,
    issuedPercent,
    isLowLevel,
    totalIssuedValue,
  };
}

export interface CreateDrumInput {
  organizationId: string;
  oilGrade: string;
  partNumber?: string;
  partId?: string;
  containerId: string;
  capacityLitres: number;
  unitLabel?: LubricantUnitLabel;
  rackLocation: string;
  openedDate: string;
  unitRate: number;
  createdBy: string;
}

export function createLubricantDrumRecord(input: CreateDrumInput): LubricantDrum {
  const nowIso = new Date().toISOString();
  const capacityLitres = Math.max(0.1, roundLubricantQty(Number(input.capacityLitres) || 0));
  const unitRate = Math.max(0, roundCurrency(Number(input.unitRate) || 0));
  const oilGrade = sanitizeTextInput(input.oilGrade, { maxLength: 100, multiline: false });
  const containerId = sanitizePartNumber(input.containerId).toUpperCase();
  const partNumber = input.partNumber ? sanitizePartNumber(input.partNumber).toUpperCase() : '';
  const rackLocation = sanitizeRackCode(input.rackLocation || 'OIL-BAY-1') || 'OIL-BAY-1';
  const openedDate = (input.openedDate || nowIso.slice(0, 10)).slice(0, 10);
  const unitLabel: LubricantUnitLabel = input.unitLabel === 'Kg' ? 'Kg' : 'L';

  if (!oilGrade) {
    throw new Error('Oil / Fluid Grade is required.');
  }
  if (!containerId) {
    throw new Error('Container / Drum ID is required.');
  }

  return {
    id: `drum_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    organizationId: input.organizationId.trim(),
    oilGrade,
    partNumber,
    partId: input.partId || undefined,
    containerId,
    capacityLitres,
    unitLabel,
    rackLocation,
    openedDate,
    unitRate,
    totalIssuedLitres: 0,
    remainingLitres: capacityLitres,
    status: 'ACTIVE',
    dispenseLogs: [],
    createdBy: sanitizeTextInput(input.createdBy, { maxLength: 80, multiline: false }) || 'Operator',
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  };
}

export interface DispenseDrumInput {
  quantityLitres: number;
  date: string;
  vehicleOrJobCard: string;
  technicianRemarks?: string;
  issuedBy: string;
}

export function dispenseFromDrum(
  drum: LubricantDrum,
  input: DispenseDrumInput
): LubricantDrum {
  if (drum.status !== 'ACTIVE') {
    throw new Error('Cannot dispense from a closed drum.');
  }

  const qty = roundLubricantQty(Number(input.quantityLitres) || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Dispense quantity must be greater than 0.');
  }

  const metrics = computeDrumMetrics(drum);
  if (qty > metrics.displayRemainingLitres + 0.001) {
    throw new Error(
      `Requested quantity (${qty}) exceeds remaining drum balance (${metrics.displayRemainingLitres}).`
    );
  }

  const vehicleOrJobCard = sanitizeTextInput(input.vehicleOrJobCard, {
    maxLength: 80,
    multiline: false,
  });
  if (!vehicleOrJobCard) {
    throw new Error('Vehicle Number / Job Card No is required.');
  }

  const technicianRemarks = sanitizeTextInput(input.technicianRemarks ?? '', {
    maxLength: 200,
    multiline: false,
  });
  const issuedBy = sanitizeTextInput(input.issuedBy, { maxLength: 80, multiline: false }) || 'Operator';
  const nowIso = new Date().toISOString();
  const date = (input.date || nowIso.slice(0, 10)).slice(0, 10);
  const unitRate = Math.max(0, roundCurrency(drum.unitRate));
  const totalValue = roundCurrency(qty * unitRate);

  const entry: LubricantDispenseLog = {
    id: `disp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    drumId: drum.id,
    containerId: drum.containerId,
    oilGrade: drum.oilGrade,
    date,
    quantityLitres: qty,
    unitLabel: drum.unitLabel || 'L',
    unitRate,
    totalValue,
    vehicleOrJobCard,
    technicianRemarks,
    issuedBy,
    createdAtIso: nowIso,
  };

  const nextLogs = [entry, ...(drum.dispenseLogs ?? [])];
  const nextTotalIssued = roundLubricantQty(
    nextLogs.reduce((sum, l) => sum + l.quantityLitres, 0)
  );
  const nextRemaining = Math.max(0, roundLubricantQty(drum.capacityLitres - nextTotalIssued));

  return {
    ...drum,
    dispenseLogs: nextLogs,
    totalIssuedLitres: nextTotalIssued,
    remainingLitres: nextRemaining,
    updatedAtIso: nowIso,
  };
}

export interface CloseDrumInput {
  actualLeftoverLitres: number;
  closingRemarks?: string;
  closedBy: string;
  closedDate?: string;
}

export function previewDrumClosingVariance(
  drum: Pick<LubricantDrum, 'capacityLitres' | 'dispenseLogs' | 'status' | 'actualLeftoverLitres' | 'remainingLitres'>,
  actualLeftoverRaw: number
): {
  totalIssuedLitres: number;
  theoreticalRemainingLitres: number;
  actualLeftoverLitres: number;
  varianceLitres: number;
  varianceStatus: LubricantVarianceStatus;
} {
  const metrics = computeDrumMetrics(drum);
  const actualLeftoverLitres = Math.max(0, roundLubricantQty(Number(actualLeftoverRaw) || 0));
  const varianceLitres = roundLubricantQty(
    actualLeftoverLitres - metrics.theoreticalRemainingLitres
  );
  const varianceStatus: LubricantVarianceStatus =
    varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS';

  return {
    totalIssuedLitres: metrics.totalIssuedLitres,
    theoreticalRemainingLitres: metrics.theoreticalRemainingLitres,
    actualLeftoverLitres,
    varianceLitres,
    varianceStatus,
  };
}

export function closeDrumWithReconciliation(
  drum: LubricantDrum,
  input: CloseDrumInput
): LubricantDrum {
  if (drum.status === 'CLOSED') {
    throw new Error('Drum is already closed.');
  }

  const preview = previewDrumClosingVariance(drum, input.actualLeftoverLitres);
  const nowIso = new Date().toISOString();
  const closedDate = (input.closedDate || nowIso.slice(0, 10)).slice(0, 10);
  const closedBy = sanitizeTextInput(input.closedBy, { maxLength: 80, multiline: false }) || 'Operator';
  const closingRemarks = sanitizeTextInput(input.closingRemarks ?? '', {
    maxLength: 240,
    multiline: false,
  });

  return {
    ...drum,
    status: 'CLOSED',
    totalIssuedLitres: preview.totalIssuedLitres,
    theoreticalRemainingLitres: preview.theoreticalRemainingLitres,
    actualLeftoverLitres: preview.actualLeftoverLitres,
    remainingLitres: preview.actualLeftoverLitres,
    varianceLitres: preview.varianceLitres,
    varianceStatus: preview.varianceStatus,
    closedAtIso: nowIso,
    closedDate,
    closedBy,
    closingRemarks,
    updatedAtIso: nowIso,
  };
}

export interface AddDrumStockInput {
  addedLitres: number;
  date?: string;
  unitRate?: number;
  remarks?: string;
  addedBy: string;
}

export function addStockToDrum(
  drum: LubricantDrum,
  input: AddDrumStockInput
): LubricantDrum {
  if (drum.status !== 'ACTIVE') {
    throw new Error('Reopen a closed drum before adding more stock.');
  }

  const addedQty = roundLubricantQty(Number(input.addedLitres) || 0);
  if (!Number.isFinite(addedQty) || addedQty <= 0) {
    throw new Error('Added quantity must be greater than 0.');
  }

  const nowIso = new Date().toISOString();
  const date = (input.date || nowIso.slice(0, 10)).slice(0, 10);
  const nextUnitRate =
    input.unitRate !== undefined && Number.isFinite(Number(input.unitRate)) && Number(input.unitRate) >= 0
      ? roundCurrency(Number(input.unitRate))
      : Math.max(0, roundCurrency(drum.unitRate));
  const remarks = sanitizeTextInput(input.remarks ?? '', {
    maxLength: 200,
    multiline: false,
  });
  const addedBy =
    sanitizeTextInput(input.addedBy, { maxLength: 80, multiline: false }) || 'Operator';

  const nextCapacity = roundLubricantQty((Number(drum.capacityLitres) || 0) + addedQty);
  const totalIssued = roundLubricantQty(
    (drum.dispenseLogs ?? []).reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const nextRemaining = Math.max(0, roundLubricantQty(nextCapacity - totalIssued));

  const logEntry: LubricantTopUpLog = {
    id: `topup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    drumId: drum.id,
    containerId: drum.containerId,
    date,
    addedLitres: addedQty,
    unitLabel: drum.unitLabel || 'L',
    unitRate: nextUnitRate,
    remarks,
    addedBy,
    createdAtIso: nowIso,
  };

  return {
    ...drum,
    capacityLitres: nextCapacity,
    unitRate: nextUnitRate,
    totalIssuedLitres: totalIssued,
    remainingLitres: nextRemaining,
    topUpLogs: [logEntry, ...(drum.topUpLogs ?? [])],
    updatedAtIso: nowIso,
  };
}

export interface UpdateDrumDetailsInput {
  oilGrade: string;
  containerId: string;
  partNumber?: string;
  partId?: string;
  capacityLitres: number;
  unitLabel?: LubricantUnitLabel;
  rackLocation: string;
  openedDate: string;
  unitRate: number;
  actualLeftoverLitres?: number;
  closedDate?: string;
  closingRemarks?: string;
}

export function updateLubricantDrumDetails(
  drum: LubricantDrum,
  input: UpdateDrumDetailsInput
): LubricantDrum {
  const nowIso = new Date().toISOString();
  const oilGrade = sanitizeTextInput(input.oilGrade, { maxLength: 100, multiline: false });
  const containerId = sanitizePartNumber(input.containerId).toUpperCase();
  const partNumber = input.partNumber ? sanitizePartNumber(input.partNumber).toUpperCase() : '';
  const rackLocation = sanitizeRackCode(input.rackLocation || drum.rackLocation || 'OIL-BAY-1') || 'OIL-BAY-1';
  const openedDate = (input.openedDate || drum.openedDate || nowIso.slice(0, 10)).slice(0, 10);
  const unitLabel: LubricantUnitLabel = input.unitLabel === 'Kg' ? 'Kg' : 'L';
  const capacityLitres = roundLubricantQty(Number(input.capacityLitres) || 0);
  const unitRate = Math.max(0, roundCurrency(Number(input.unitRate) || 0));

  if (!oilGrade) {
    throw new Error('Oil / Fluid Grade is required.');
  }
  if (!containerId) {
    throw new Error('Container / Drum ID is required.');
  }
  if (!Number.isFinite(capacityLitres) || capacityLitres <= 0) {
    throw new Error('Pack Capacity must be greater than 0.');
  }

  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const totalIssued = roundLubricantQty(
    existingLogs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );

  if (drum.status === 'ACTIVE' && capacityLitres + 0.001 < totalIssued) {
    throw new Error(
      `Pack Capacity (${capacityLitres}) cannot be less than total issued quantity (${totalIssued}).`
    );
  }

  const updatedDispenseLogs: LubricantDispenseLog[] = existingLogs.map((log) => ({
    ...log,
    containerId,
    oilGrade,
    unitLabel,
  }));

  const updatedTopUpLogs: LubricantTopUpLog[] | undefined = drum.topUpLogs?.map((tLog) => ({
    ...tLog,
    containerId,
    unitLabel,
  }));

  const theoreticalRemaining = roundLubricantQty(capacityLitres - totalIssued);

  if (drum.status === 'CLOSED') {
    const leftover = Math.max(
      0,
      roundLubricantQty(
        input.actualLeftoverLitres !== undefined
          ? Number(input.actualLeftoverLitres) || 0
          : drum.actualLeftoverLitres ?? 0
      )
    );
    const varianceLitres = roundLubricantQty(leftover - theoreticalRemaining);
    const varianceStatus: LubricantVarianceStatus =
      varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS';
    const closedDate = (input.closedDate ?? drum.closedDate ?? nowIso.slice(0, 10)).slice(0, 10);
    const closingRemarks = sanitizeTextInput(
      input.closingRemarks !== undefined ? input.closingRemarks : drum.closingRemarks ?? '',
      { maxLength: 240, multiline: false }
    );

    return {
      ...drum,
      oilGrade,
      containerId,
      partNumber,
      partId: input.partId || undefined,
      capacityLitres,
      unitLabel,
      rackLocation,
      openedDate,
      unitRate,
      totalIssuedLitres: totalIssued,
      theoreticalRemainingLitres: theoreticalRemaining,
      actualLeftoverLitres: leftover,
      remainingLitres: leftover,
      varianceLitres,
      varianceStatus,
      closedDate,
      closingRemarks,
      dispenseLogs: updatedDispenseLogs,
      topUpLogs: updatedTopUpLogs,
      updatedAtIso: nowIso,
    };
  }

  return {
    ...drum,
    oilGrade,
    containerId,
    partNumber,
    partId: input.partId || undefined,
    capacityLitres,
    unitLabel,
    rackLocation,
    openedDate,
    unitRate,
    totalIssuedLitres: totalIssued,
    remainingLitres: Math.max(0, theoreticalRemaining),
    dispenseLogs: updatedDispenseLogs,
    topUpLogs: updatedTopUpLogs,
    updatedAtIso: nowIso,
  };
}

export function reopenLubricantDrum(drum: LubricantDrum): LubricantDrum {
  const nowIso = new Date().toISOString();
  const totalIssued = roundLubricantQty(
    (drum.dispenseLogs ?? []).reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const nextRemaining = Math.max(0, roundLubricantQty((Number(drum.capacityLitres) || 0) - totalIssued));

  const next: LubricantDrum = {
    ...drum,
    status: 'ACTIVE',
    totalIssuedLitres: totalIssued,
    remainingLitres: nextRemaining,
    updatedAtIso: nowIso,
  };
  delete next.actualLeftoverLitres;
  delete next.theoreticalRemainingLitres;
  delete next.varianceLitres;
  delete next.varianceStatus;
  delete next.closedAtIso;
  delete next.closedDate;
  delete next.closedBy;
  delete next.closingRemarks;
  return next;
}

export interface UpdateDispenseLogInput {
  quantityLitres: number;
  date: string;
  unitRate?: number;
  vehicleOrJobCard: string;
  technicianRemarks?: string;
}

export function updateDispenseLogEntry(
  drum: LubricantDrum,
  logId: string,
  input: UpdateDispenseLogInput
): LubricantDrum {
  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const target = existingLogs.find((l) => l.id === logId);
  if (!target) {
    throw new Error('Dispensing entry not found.');
  }

  const qty = roundLubricantQty(Number(input.quantityLitres) || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Dispense quantity must be greater than 0.');
  }

  const vehicleOrJobCard = sanitizeTextInput(input.vehicleOrJobCard, {
    maxLength: 80,
    multiline: false,
  });
  if (!vehicleOrJobCard) {
    throw new Error('Vehicle Number / Job Card No is required.');
  }

  const otherIssued = roundLubricantQty(
    existingLogs
      .filter((l) => l.id !== logId)
      .reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const nextTotalIssued = roundLubricantQty(otherIssued + qty);
  if (drum.status === 'ACTIVE' && nextTotalIssued > drum.capacityLitres + 0.001) {
    throw new Error(
      `Total issued (${nextTotalIssued}) exceeds drum capacity (${drum.capacityLitres}).`
    );
  }

  const nowIso = new Date().toISOString();
  const unitRate =
    input.unitRate !== undefined && Number.isFinite(Number(input.unitRate)) && Number(input.unitRate) >= 0
      ? roundCurrency(Number(input.unitRate))
      : Math.max(0, roundCurrency(target.unitRate));
  const date = (input.date || target.date || nowIso.slice(0, 10)).slice(0, 10);
  const technicianRemarks = sanitizeTextInput(input.technicianRemarks ?? '', {
    maxLength: 200,
    multiline: false,
  });

  const nextLogs = existingLogs.map((log) =>
    log.id === logId
      ? {
          ...log,
          date,
          quantityLitres: qty,
          unitRate,
          totalValue: roundCurrency(qty * unitRate),
          vehicleOrJobCard,
          technicianRemarks,
        }
      : log
  );

  const theoreticalRemaining = roundLubricantQty(drum.capacityLitres - nextTotalIssued);
  if (drum.status === 'CLOSED') {
    const leftover = Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? 0));
    const varianceLitres = roundLubricantQty(leftover - theoreticalRemaining);
    const varianceStatus: LubricantVarianceStatus =
      varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS';
    return {
      ...drum,
      dispenseLogs: nextLogs,
      totalIssuedLitres: nextTotalIssued,
      theoreticalRemainingLitres: theoreticalRemaining,
      varianceLitres,
      varianceStatus,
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

export function deleteDispenseLogEntry(
  drum: LubricantDrum,
  logId: string
): LubricantDrum {
  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const nextLogs = existingLogs.filter((l) => l.id !== logId);
  const nowIso = new Date().toISOString();
  const nextTotalIssued = roundLubricantQty(
    nextLogs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const theoreticalRemaining = roundLubricantQty(drum.capacityLitres - nextTotalIssued);

  if (drum.status === 'CLOSED') {
    const leftover = Math.max(0, roundLubricantQty(drum.actualLeftoverLitres ?? 0));
    const varianceLitres = roundLubricantQty(leftover - theoreticalRemaining);
    const varianceStatus: LubricantVarianceStatus =
      varianceLitres === 0 ? 'MATCHED' : varianceLitres < 0 ? 'SHORT' : 'EXCESS';
    return {
      ...drum,
      dispenseLogs: nextLogs,
      totalIssuedLitres: nextTotalIssued,
      theoreticalRemainingLitres: theoreticalRemaining,
      varianceLitres,
      varianceStatus,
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

export interface FlattenedDispenseLogRow extends LubricantDispenseLog {
  rackLocation: string;
  partNumber: string;
}

export function collectMonthlyDispenseLogs(
  drums: readonly LubricantDrum[],
  monthFilter = ''
): FlattenedDispenseLogRow[] {
  const cleanMonth = monthFilter.trim();
  const rows: FlattenedDispenseLogRow[] = [];

  for (const drum of drums) {
    for (const log of drum.dispenseLogs ?? []) {
      if (cleanMonth && !log.date.startsWith(cleanMonth)) continue;
      rows.push({
        ...log,
        rackLocation: drum.rackLocation,
        partNumber: drum.partNumber,
      });
    }
  }

  rows.sort((a, b) => {
    const d = b.date.localeCompare(a.date);
    if (d !== 0) return d;
    return b.createdAtIso.localeCompare(a.createdAtIso);
  });

  return rows;
}

export interface LubricantExcelExportPayload {
  dispenseHeaders: readonly string[];
  dispenseRows: Array<Record<string, string | number>>;
  drumHeaders: readonly string[];
  drumRows: Array<Record<string, string | number>>;
  dispenseSheetName: string;
  drumSheetName: string;
}

export function buildLubricantExcelSheets(params: {
  drums: readonly LubricantDrum[];
  monthFilter?: string;
  language?: Language;
}): LubricantExcelExportPayload {
  const { drums, monthFilter = '', language = 'en' } = params;
  const isHi = language === 'hi';

  const dispenseHeaders = isHi
    ? ([
        'क्र. सं.',
        'दिनांक',
        'कंटेनर / ड्रम आईडी',
        'ऑयल / फ्लूइड ग्रेड',
        'पार्ट नंबर',
        'रैक / बे स्थान',
        'वाहन / जॉब कार्ड नंबर',
        'जारी मात्रा (ली./किग्रा)',
        'इकाई',
        'इकाई दर (₹)',
        'कुल मूल्य (₹)',
        'टेक्नीशियन / टिप्पणी',
        'जारीकर्ता',
      ] as const)
    : ([
        'Sr No',
        'Date',
        'Container / Drum ID',
        'Oil / Fluid Grade',
        'Part Number',
        'Rack / Bay Location',
        'Vehicle / Job Card No',
        'Issued Qty',
        'Unit',
        'Unit Rate (₹)',
        'Total Value (₹)',
        'Technician / Remarks',
        'Issued By',
      ] as const);

  const drumHeaders = isHi
    ? ([
        'कंटेनर / ड्रम आईडी',
        'ऑयल / फ्लूइड ग्रेड',
        'पार्ट नंबर',
        'रैक / बे स्थान',
        'खुलने की तारीख',
        'बंद होने की तारीख',
        'ड्रम स्थिति',
        'पैकिंग क्षमता',
        'इकाई',
        'कुल जारी मात्रा',
        'अपेक्षित शेष मात्रा',
        'वास्तविक बचा हुआ (ड्रेग्स)',
        'हैंडलिंग / वाष्पीकरण अंतर',
        'अंतर स्थिति',
        'बंद करने की टिप्पणी',
      ] as const)
    : ([
        'Container / Drum ID',
        'Oil / Fluid Grade',
        'Part Number',
        'Rack / Bay Location',
        'Opened Date',
        'Closed Date',
        'Status',
        'Pack Capacity',
        'Unit',
        'Total Issued',
        'Theoretical Remaining',
        'Actual Leftover',
        'Handling / Evaporation Variance',
        'Variance Status',
        'Closing Remarks',
      ] as const);

  const logs = collectMonthlyDispenseLogs(drums, monthFilter);

  const dispenseRows: Array<Record<string, string | number>> = logs.map(
    (log, idx): Record<string, string | number> => {
      const gradeLabel = getDisplayOilGrade(log.oilGrade, language);
    const unitText = log.unitLabel === 'Kg' ? (isHi ? 'किग्रा' : 'Kg') : isHi ? 'ली.' : 'L';
    if (isHi) {
      return {
        'क्र. सं.': idx + 1,
        'दिनांक': log.date,
        'कंटेनर / ड्रम आईडी': sanitizeSpreadsheetCell(log.containerId),
        'ऑयल / फ्लूइड ग्रेड': sanitizeSpreadsheetCell(gradeLabel),
        'पार्ट नंबर': sanitizeSpreadsheetCell(log.partNumber || '—'),
        'रैक / बे स्थान': sanitizeSpreadsheetCell(log.rackLocation),
        'वाहन / जॉब कार्ड नंबर': sanitizeSpreadsheetCell(log.vehicleOrJobCard),
        'जारी मात्रा (ली./किग्रा)': log.quantityLitres,
        'इकाई': unitText,
        'इकाई दर (₹)': log.unitRate,
        'कुल मूल्य (₹)': log.totalValue,
        'टेक्नीशियन / टिप्पणी': sanitizeSpreadsheetCell(log.technicianRemarks || '—'),
        'जारीकर्ता': sanitizeSpreadsheetCell(log.issuedBy),
      };
    }
    return {
      'Sr No': idx + 1,
      Date: log.date,
      'Container / Drum ID': sanitizeSpreadsheetCell(log.containerId),
      'Oil / Fluid Grade': sanitizeSpreadsheetCell(gradeLabel),
      'Part Number': sanitizeSpreadsheetCell(log.partNumber || '—'),
      'Rack / Bay Location': sanitizeSpreadsheetCell(log.rackLocation),
      'Vehicle / Job Card No': sanitizeSpreadsheetCell(log.vehicleOrJobCard),
      'Issued Qty': log.quantityLitres,
      Unit: unitText,
      'Unit Rate (₹)': log.unitRate,
      'Total Value (₹)': log.totalValue,
      'Technician / Remarks': sanitizeSpreadsheetCell(log.technicianRemarks || '—'),
      'Issued By': sanitizeSpreadsheetCell(log.issuedBy),
    };
  });

  const drumRows: Array<Record<string, string | number>> = drums.map(
    (drum): Record<string, string | number> => {
      const metrics = computeDrumMetrics(drum);
    const gradeLabel = getDisplayOilGrade(drum.oilGrade, language);
    const unitText = drum.unitLabel === 'Kg' ? (isHi ? 'किग्रा' : 'Kg') : isHi ? 'ली.' : 'L';
    const statusLabel =
      drum.status === 'CLOSED'
        ? isHi
          ? 'बंद ड्रम'
          : 'Closed Drum'
        : isHi
          ? 'सक्रिय ड्रम'
          : 'Active Drum';

    const varianceLabel =
      drum.status !== 'CLOSED'
        ? '—'
        : drum.varianceStatus === 'SHORT'
          ? isHi
            ? 'कम (शॉर्ट)'
            : 'Short'
          : drum.varianceStatus === 'EXCESS'
            ? isHi
              ? 'अतिरिक्त (एक्सेस)'
              : 'Excess'
            : isHi
              ? 'मिलान सही'
              : 'Matched';

    if (isHi) {
      return {
        'कंटेनर / ड्रम आईडी': sanitizeSpreadsheetCell(drum.containerId),
        'ऑयल / फ्लूइड ग्रेड': sanitizeSpreadsheetCell(gradeLabel),
        'पार्ट नंबर': sanitizeSpreadsheetCell(drum.partNumber || '—'),
        'रैक / बे स्थान': sanitizeSpreadsheetCell(drum.rackLocation),
        'खुलने की तारीख': drum.openedDate,
        'बंद होने की तारीख': drum.closedDate || '—',
        'ड्रम स्थिति': statusLabel,
        'पैकिंग क्षमता': metrics.capacityLitres,
        'इकाई': unitText,
        'कुल जारी मात्रा': metrics.totalIssuedLitres,
        'अपेक्षित शेष मात्रा': metrics.theoreticalRemainingLitres,
        'वास्तविक बचा हुआ (ड्रेग्स)':
          drum.status === 'CLOSED' ? (drum.actualLeftoverLitres ?? 0) : metrics.displayRemainingLitres,
        'हैंडलिंग / वाष्पीकरण अंतर': drum.status === 'CLOSED' ? (drum.varianceLitres ?? 0) : 0,
        'अंतर स्थिति': varianceLabel,
        'बंद करने की टिप्पणी': sanitizeSpreadsheetCell(drum.closingRemarks || '—'),
      };
    }

    return {
      'Container / Drum ID': sanitizeSpreadsheetCell(drum.containerId),
      'Oil / Fluid Grade': sanitizeSpreadsheetCell(gradeLabel),
      'Part Number': sanitizeSpreadsheetCell(drum.partNumber || '—'),
      'Rack / Bay Location': sanitizeSpreadsheetCell(drum.rackLocation),
      'Opened Date': drum.openedDate,
      'Closed Date': drum.closedDate || '—',
      Status: statusLabel,
      'Pack Capacity': metrics.capacityLitres,
      Unit: unitText,
      'Total Issued': metrics.totalIssuedLitres,
      'Theoretical Remaining': metrics.theoreticalRemainingLitres,
      'Actual Leftover':
        drum.status === 'CLOSED' ? (drum.actualLeftoverLitres ?? 0) : metrics.displayRemainingLitres,
      'Handling / Evaporation Variance': drum.status === 'CLOSED' ? (drum.varianceLitres ?? 0) : 0,
      'Variance Status': varianceLabel,
      'Closing Remarks': sanitizeSpreadsheetCell(drum.closingRemarks || '—'),
    };
  });

  return {
    dispenseHeaders,
    dispenseRows,
    drumHeaders,
    drumRows,
    dispenseSheetName: isHi ? 'डिस्पेंसिंग लॉग' : 'Dispensing Log',
    drumSheetName: isHi ? 'ड्रम मिलान सारांश' : 'Drum Reconciliation',
  };
}

export function exportLubricantAuditToExcel(params: {
  drums: readonly LubricantDrum[];
  monthFilter?: string;
  language?: Language;
  exportDate?: string;
}): string {
  const safeDate = (params.exportDate || new Date().toISOString().slice(0, 10)).replace(
    /[^0-9-]/g,
    ''
  );
  const filename = `RackStock_Lubricant_Log_${safeDate}.xlsx`;
  const payload = buildLubricantExcelSheets(params);

  const dispenseSheet = XLSX.utils.json_to_sheet(payload.dispenseRows, {
    header: [...payload.dispenseHeaders],
  });
  dispenseSheet['!cols'] = [
    { wch: 8 },
    { wch: 13 },
    { wch: 18 },
    { wch: 24 },
    { wch: 16 },
    { wch: 14 },
    { wch: 20 },
    { wch: 14 },
    { wch: 8 },
    { wch: 13 },
    { wch: 14 },
    { wch: 24 },
    { wch: 16 },
  ];

  const drumSheet = XLSX.utils.json_to_sheet(payload.drumRows, {
    header: [...payload.drumHeaders],
  });
  drumSheet['!cols'] = [
    { wch: 18 },
    { wch: 24 },
    { wch: 16 },
    { wch: 14 },
    { wch: 13 },
    { wch: 13 },
    { wch: 14 },
    { wch: 14 },
    { wch: 8 },
    { wch: 14 },
    { wch: 16 },
    { wch: 16 },
    { wch: 20 },
    { wch: 16 },
    { wch: 24 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, dispenseSheet, payload.dispenseSheetName);
  XLSX.utils.book_append_sheet(workbook, drumSheet, payload.drumSheetName);

  XLSX.writeFile(workbook, filename);
  return filename;
}
