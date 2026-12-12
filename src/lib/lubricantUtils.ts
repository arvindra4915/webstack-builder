import { triggerXlsxDownload } from './spreadsheetWorkbook.ts';
import type {
  Language,
  LubricantDispenseLog,
  LubricantDrum,
  LubricantTopUpLog,
  LubricantUnitLabel,
  LubricantVarianceStatus,
  UserProfile,
} from '../types/rackstock.ts';
import { getIstDateIso } from './dateUtils.ts';
import {
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
} from './inputSanitizer.ts';

export const OIL_DRUM_RACK_ID_PREFIX = 'oil_drum__';
export const OIL_DISPENSE_MOVEMENT_PREFIX = 'oil_disp__';

export function makeOilDrumRackId(drumId: string): string {
  const clean = drumId.trim().slice(0, 128 - OIL_DRUM_RACK_ID_PREFIX.length);
  return `${OIL_DRUM_RACK_ID_PREFIX}${clean}`;
}

export function isOilDrumRackId(rackId: string | undefined | null): boolean {
  return (
    typeof rackId === 'string' &&
    rackId.startsWith(OIL_DRUM_RACK_ID_PREFIX) &&
    rackId.length > OIL_DRUM_RACK_ID_PREFIX.length
  );
}

export function extractDrumIdFromRackId(rackId: string | undefined | null): string {
  if (!isOilDrumRackId(rackId)) return '';
  return String(rackId).slice(OIL_DRUM_RACK_ID_PREFIX.length).trim();
}

export function makeOilDispenseMovementId(dispenseLogId: string): string {
  const clean = dispenseLogId.trim().slice(0, 128 - OIL_DISPENSE_MOVEMENT_PREFIX.length);
  return `${OIL_DISPENSE_MOVEMENT_PREFIX}${clean}`;
}

export function extractDispenseIdFromMovementId(movementId: string | undefined | null): string {
  if (
    typeof movementId !== 'string' ||
    !movementId.startsWith(OIL_DISPENSE_MOVEMENT_PREFIX) ||
    movementId.length <= OIL_DISPENSE_MOVEMENT_PREFIX.length
  ) {
    return '';
  }
  return movementId.slice(OIL_DISPENSE_MOVEMENT_PREFIX.length).trim();
}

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
  openingStockLitres: number;
  totalIssuedLitres: number;
  theoreticalRemainingLitres: number;
  displayRemainingLitres: number;
  remainingPercent: number;
  issuedPercent: number;
  isLowLevel: boolean;
  totalIssuedValue: number;
}

export function resolveDrumBaselineLitres(
  drum: Pick<LubricantDrum, 'capacityLitres' | 'openingStockLitres'>
): number {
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

export function computeDrumMetrics(
  drum: Pick<
    LubricantDrum,
    | 'capacityLitres'
    | 'openingStockLitres'
    | 'dispenseLogs'
    | 'status'
    | 'actualLeftoverLitres'
    | 'remainingLitres'
  >
): DrumComputedMetrics {
  const capacityLitres = Math.max(0, roundLubricantQty(Number(drum.capacityLitres) || 0));
  const openingStockLitres = resolveDrumBaselineLitres(drum);
  const logs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const totalIssuedLitres = roundLubricantQty(
    logs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const totalIssuedValue = roundCurrency(
    logs.reduce((sum, l) => sum + Math.max(0, Number(l.totalValue) || 0), 0)
  );
  const theoreticalRemainingLitres = roundLubricantQty(openingStockLitres - totalIssuedLitres);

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
    openingStockLitres,
    totalIssuedLitres,
    theoreticalRemainingLitres,
    displayRemainingLitres,
    remainingPercent,
    issuedPercent,
    isLowLevel,
    totalIssuedValue,
  };
}

export interface DrumLevelIndicator {
  widthPercent: number;
  barClass: string;
  textClass: string;
}

/**
 * Returns proportional bar width and progressive Green -> Yellow/Amber -> Orange -> Red
 * visual classes based on remaining drum quantity percentage.
 */
export function getDrumLevelIndicator(
  metrics: Pick<DrumComputedMetrics, 'remainingPercent' | 'displayRemainingLitres'>,
  status: LubricantDrum['status']
): DrumLevelIndicator {
  const pct = Math.max(0, Math.min(100, Number(metrics.remainingPercent) || 0));
  const widthPercent =
    metrics.displayRemainingLitres > 0 && pct > 0 ? Math.max(2, pct) : 0;

  if (status === 'CLOSED') {
    return {
      widthPercent,
      barClass: 'bg-slate-400 dark:bg-slate-600',
      textClass: 'text-slate-600 dark:text-slate-400',
    };
  }

  if (pct >= 75) {
    return {
      widthPercent,
      barClass: 'bg-emerald-600 dark:bg-emerald-500',
      textClass: 'text-emerald-700 dark:text-emerald-400',
    };
  }
  if (pct >= 55) {
    return {
      widthPercent,
      barClass: 'bg-green-500 dark:bg-green-500',
      textClass: 'text-green-700 dark:text-green-400',
    };
  }
  if (pct >= 40) {
    return {
      widthPercent,
      barClass: 'bg-lime-500 dark:bg-lime-500',
      textClass: 'text-lime-700 dark:text-lime-400',
    };
  }
  if (pct >= 25) {
    return {
      widthPercent,
      barClass: 'bg-amber-500 dark:bg-amber-400',
      textClass: 'text-amber-700 dark:text-amber-400',
    };
  }
  if (pct >= LOW_LEVEL_THRESHOLD_PERCENT) {
    return {
      widthPercent,
      barClass: 'bg-orange-500 dark:bg-orange-500',
      textClass: 'text-orange-700 dark:text-orange-400',
    };
  }
  return {
    widthPercent,
    barClass: 'bg-red-600 dark:bg-red-500',
    textClass: 'text-red-600 dark:text-red-400',
  };
}

export interface CreateDrumInput {
  organizationId: string;
  oilGrade: string;
  partNumber?: string;
  partId?: string;
  containerId: string;
  capacityLitres: number;
  openingStockLitres?: number;
  unitLabel?: LubricantUnitLabel;
  rackLocation: string;
  openedDate: string;
  unitRate: number;
  createdBy: string;
}

export function createLubricantDrumRecord(input: CreateDrumInput): LubricantDrum {
  const nowIso = new Date().toISOString();
  const capacityLitres = Math.max(0.1, roundLubricantQty(Number(input.capacityLitres) || 0));
  let openingStockLitres: number | undefined;
  if (
    input.openingStockLitres !== undefined &&
    input.openingStockLitres !== null &&
    Number.isFinite(Number(input.openingStockLitres))
  ) {
    const rawOpening = roundLubricantQty(Number(input.openingStockLitres));
    if (rawOpening < 0 || rawOpening > capacityLitres + 0.001) {
      throw new Error(
        `Current / Opening quantity (${rawOpening}) cannot exceed Pack Capacity (${capacityLitres}) or be negative.`
      );
    }
    const clampedOpening = Math.min(capacityLitres, Math.max(0, rawOpening));
    if (clampedOpening < capacityLitres) {
      openingStockLitres = clampedOpening;
    }
  }
  const initialRemaining = openingStockLitres ?? capacityLitres;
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
    ...(openingStockLitres !== undefined ? { openingStockLitres } : {}),
    unitLabel,
    rackLocation,
    openedDate,
    unitRate,
    totalIssuedLitres: 0,
    remainingLitres: initialRemaining,
    status: 'ACTIVE',
    dispenseLogs: [],
    createdBy: sanitizeTextInput(input.createdBy, { maxLength: 80, multiline: false }) || 'Operator',
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  };
}

export interface DispenseDrumInput {
  id?: string;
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
  const logId =
    input.id && input.id.trim()
      ? input.id.trim().slice(0, 80)
      : `disp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const entry: LubricantDispenseLog = {
    id: logId,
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
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const nextRemaining = Math.max(0, roundLubricantQty(baselineLitres - nextTotalIssued));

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
  drum: Pick<
    LubricantDrum,
    | 'capacityLitres'
    | 'openingStockLitres'
    | 'dispenseLogs'
    | 'status'
    | 'actualLeftoverLitres'
    | 'remainingLitres'
  >,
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

  const currentCapacity = Math.max(0, roundLubricantQty(Number(drum.capacityLitres) || 0));
  const currentBaseline = resolveDrumBaselineLitres(drum);
  const nextBaseline = roundLubricantQty(currentBaseline + addedQty);
  const nextCapacity = Math.max(currentCapacity, nextBaseline);
  const totalIssued = roundLubricantQty(
    (drum.dispenseLogs ?? []).reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const nextRemaining = Math.max(0, roundLubricantQty(nextBaseline - totalIssued));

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

  const nextDrum: LubricantDrum = {
    ...drum,
    capacityLitres: nextCapacity,
    unitRate: nextUnitRate,
    totalIssuedLitres: totalIssued,
    remainingLitres: nextRemaining,
    topUpLogs: [logEntry, ...(drum.topUpLogs ?? [])],
    updatedAtIso: nowIso,
  };
  if (nextBaseline < nextCapacity) {
    nextDrum.openingStockLitres = nextBaseline;
  } else {
    delete nextDrum.openingStockLitres;
  }
  return nextDrum;
}

export interface UpdateDrumDetailsInput {
  oilGrade: string;
  containerId: string;
  partNumber?: string;
  partId?: string;
  capacityLitres: number;
  openingStockLitres?: number;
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

  let baselineLitres = capacityLitres;
  if (
    input.openingStockLitres !== undefined &&
    input.openingStockLitres !== null &&
    Number.isFinite(Number(input.openingStockLitres))
  ) {
    const rawOpening = roundLubricantQty(Number(input.openingStockLitres));
    if (rawOpening < 0 || rawOpening > capacityLitres + 0.001) {
      throw new Error(
        `Current / Opening quantity (${rawOpening}) cannot exceed Pack Capacity (${capacityLitres}) or be negative.`
      );
    }
    baselineLitres = Math.min(capacityLitres, Math.max(0, rawOpening));
  } else if (
    drum.openingStockLitres !== undefined &&
    drum.openingStockLitres !== null &&
    Number.isFinite(Number(drum.openingStockLitres))
  ) {
    baselineLitres = Math.min(capacityLitres, Math.max(0, roundLubricantQty(Number(drum.openingStockLitres))));
  }

  const existingLogs = Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs : [];
  const totalIssued = roundLubricantQty(
    existingLogs.reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );

  if (drum.status === 'ACTIVE' && baselineLitres + 0.001 < totalIssued) {
    throw new Error(
      `Pack Capacity (${baselineLitres}) cannot be less than total issued quantity (${totalIssued}).`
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

  const theoreticalRemaining = roundLubricantQty(baselineLitres - totalIssued);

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

    const closedResult: LubricantDrum = {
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
    if (baselineLitres < capacityLitres) {
      closedResult.openingStockLitres = baselineLitres;
    } else {
      delete closedResult.openingStockLitres;
    }
    return closedResult;
  }

  const activeResult: LubricantDrum = {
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
  if (baselineLitres < capacityLitres) {
    activeResult.openingStockLitres = baselineLitres;
  } else {
    delete activeResult.openingStockLitres;
  }
  return activeResult;
}

export function reopenLubricantDrum(drum: LubricantDrum): LubricantDrum {
  const nowIso = new Date().toISOString();
  const totalIssued = roundLubricantQty(
    (drum.dispenseLogs ?? []).reduce((sum, l) => sum + Math.max(0, Number(l.quantityLitres) || 0), 0)
  );
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const nextRemaining = Math.max(0, roundLubricantQty(baselineLitres - totalIssued));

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
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const nextTotalIssued = roundLubricantQty(otherIssued + qty);
  if (drum.status === 'ACTIVE' && nextTotalIssued > baselineLitres + 0.001) {
    throw new Error(
      `Total issued (${nextTotalIssued}) exceeds drum capacity (${baselineLitres}).`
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

  const theoreticalRemaining = roundLubricantQty(baselineLitres - nextTotalIssued);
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
  const baselineLitres = resolveDrumBaselineLitres(drum);
  const theoreticalRemaining = roundLubricantQty(baselineLitres - nextTotalIssued);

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
  const safeDate = (params.exportDate || getIstDateIso()).replace(
    /[^0-9-]/g,
    ''
  );
  const filename = `RackStock_Lubricant_Log_${safeDate}.xlsx`;
  const payload = buildLubricantExcelSheets(params);

  triggerXlsxDownload(
    [
      {
        name: payload.dispenseSheetName,
        headers: payload.dispenseHeaders,
        rows: payload.dispenseRows,
        colWidths: [8, 13, 18, 24, 16, 14, 20, 14, 8, 13, 14, 24, 16],
      },
      {
        name: payload.drumSheetName,
        headers: payload.drumHeaders,
        rows: payload.drumRows,
        colWidths: [18, 24, 16, 14, 13, 13, 14, 14, 8, 14, 16, 16, 20, 16, 24],
      },
    ],
    filename
  );
  return filename;
}

function normalizeDrumLookupCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function compactDrumLookupCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface DrumLookupMatch {
  drum: LubricantDrum;
  remainingLitres: number;
  unitLabel: LubricantUnitLabel;
  matchedBy: 'partNumber' | 'containerId' | 'oilGrade' | 'partLink';
  code: string;
}

export function getDrumDisplayCode(drum: Pick<LubricantDrum, 'partNumber' | 'oilGrade' | 'containerId'>): string {
  const partNo = (drum.partNumber ?? '').trim().toUpperCase();
  if (partNo) return partNo;
  const container = (drum.containerId ?? '').trim().toUpperCase();
  if (container) return container;
  return (drum.oilGrade ?? '').trim().toUpperCase();
}

/**
 * Matches active oil/lubricant drums by typed Part Number, Container / Drum ID,
 * or Oil / Fluid Grade (including normalized alphanumeric matches such as
 * `TMGOCI4P15W40` matching `TMGOCI4P-15W40` or `TMGO CI4P 15W40`).
 */
export function findMatchingActiveDrums(
  rawQuery: string,
  drums: readonly LubricantDrum[]
): DrumLookupMatch[] {
  const upper = normalizeDrumLookupCode(rawQuery);
  const compact = compactDrumLookupCode(rawQuery);
  if (!upper || drums.length === 0) return [];

  const allowCompact = compact.length >= 4;
  const matches: Array<DrumLookupMatch & { priority: number }> = [];

  for (const drum of drums) {
    if (drum.status !== 'ACTIVE') continue;
    const partUpper = normalizeDrumLookupCode(drum.partNumber ?? '');
    const partCompact = compactDrumLookupCode(drum.partNumber ?? '');
    const containerUpper = normalizeDrumLookupCode(drum.containerId ?? '');
    const containerCompact = compactDrumLookupCode(drum.containerId ?? '');
    const gradeUpper = normalizeDrumLookupCode(drum.oilGrade ?? '');
    const gradeCompact = compactDrumLookupCode(drum.oilGrade ?? '');

    let matchedBy: DrumLookupMatch['matchedBy'] | null = null;
    let priority = 99;

    if (partUpper && (partUpper === upper || (allowCompact && partCompact === compact))) {
      matchedBy = 'partNumber';
      priority = partUpper === upper ? 1 : 2;
    } else if (
      containerUpper &&
      (containerUpper === upper || (allowCompact && containerCompact === compact))
    ) {
      matchedBy = 'containerId';
      priority = containerUpper === upper ? 3 : 4;
    } else if (gradeUpper && (gradeUpper === upper || (allowCompact && gradeCompact === compact))) {
      matchedBy = 'oilGrade';
      priority = gradeUpper === upper ? 5 : 6;
    }

    if (!matchedBy) continue;
    const metrics = computeDrumMetrics(drum);
    matches.push({
      drum,
      remainingLitres: metrics.displayRemainingLitres,
      unitLabel: drum.unitLabel === 'Kg' ? 'Kg' : 'L',
      matchedBy,
      code: getDrumDisplayCode(drum),
      priority,
    });
  }

  matches.sort((a, b) => {
    const aStocked = a.remainingLitres > 0 ? 1 : 0;
    const bStocked = b.remainingLitres > 0 ? 1 : 0;
    if (aStocked !== bStocked) return bStocked - aStocked;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.remainingLitres - a.remainingLitres;
  });

  return matches.map(({ priority: _priority, ...rest }) => rest);
}

/**
 * Matches active oil/lubricant drums linked to a spare Part record (by `partId`
 * or matching `partNumber` / `barcode`).
 */
export function findMatchingActiveDrumsForPart(
  part: { id: string; partNumber: string; barcode?: string } | null | undefined,
  drums: readonly LubricantDrum[]
): DrumLookupMatch[] {
  if (!part || drums.length === 0) return [];
  const pNumUpper = normalizeDrumLookupCode(part.partNumber ?? '');
  const pNumCompact = compactDrumLookupCode(part.partNumber ?? '');
  const barcodeUpper = normalizeDrumLookupCode(part.barcode ?? '');
  const allowCompact = pNumCompact.length >= 4;

  const matches: DrumLookupMatch[] = [];
  for (const drum of drums) {
    if (drum.status !== 'ACTIVE') continue;
    const dPartId = (drum.partId ?? '').trim();
    const dPartUpper = normalizeDrumLookupCode(drum.partNumber ?? '');
    const dPartCompact = compactDrumLookupCode(drum.partNumber ?? '');
    const dGradeUpper = normalizeDrumLookupCode(drum.oilGrade ?? '');
    const dGradeCompact = compactDrumLookupCode(drum.oilGrade ?? '');

    const linked =
      (dPartId && dPartId === part.id) ||
      (dPartUpper && (dPartUpper === pNumUpper || (barcodeUpper && dPartUpper === barcodeUpper))) ||
      (allowCompact && dPartCompact === pNumCompact) ||
      (dGradeUpper && dGradeUpper === pNumUpper) ||
      (allowCompact && dGradeCompact === pNumCompact);

    if (!linked) continue;
    const metrics = computeDrumMetrics(drum);
    matches.push({
      drum,
      remainingLitres: metrics.displayRemainingLitres,
      unitLabel: drum.unitLabel === 'Kg' ? 'Kg' : 'L',
      matchedBy: 'partLink',
      code: getDrumDisplayCode(drum) || part.partNumber.trim().toUpperCase(),
    });
  }

  matches.sort((a, b) => {
    const aStocked = a.remainingLitres > 0 ? 1 : 0;
    const bStocked = b.remainingLitres > 0 ? 1 : 0;
    if (aStocked !== bStocked) return bStocked - aStocked;
    return b.remainingLitres - a.remainingLitres;
  });

  return matches;
}

/**
 * Returns active lubricant drums matching a partial search string for autocomplete dropdowns.
 */
export function searchActiveDrumSuggestions(
  rawQuery: string,
  drums: readonly LubricantDrum[],
  limit = 6
): DrumLookupMatch[] {
  const upper = normalizeDrumLookupCode(rawQuery);
  const compact = compactDrumLookupCode(rawQuery);
  if (!upper || drums.length === 0) return [];

  const matches: DrumLookupMatch[] = [];
  for (const drum of drums) {
    if (drum.status !== 'ACTIVE') continue;
    const partUpper = normalizeDrumLookupCode(drum.partNumber ?? '');
    const containerUpper = normalizeDrumLookupCode(drum.containerId ?? '');
    const gradeUpper = normalizeDrumLookupCode(drum.oilGrade ?? '');
    const rackUpper = normalizeDrumLookupCode(drum.rackLocation ?? '');

    const textHit =
      partUpper.includes(upper) ||
      containerUpper.includes(upper) ||
      gradeUpper.includes(upper) ||
      rackUpper.includes(upper) ||
      (compact.length >= 2 &&
        (compactDrumLookupCode(partUpper).includes(compact) ||
          compactDrumLookupCode(containerUpper).includes(compact) ||
          compactDrumLookupCode(gradeUpper).includes(compact)));

    if (!textHit) continue;
    const metrics = computeDrumMetrics(drum);
    matches.push({
      drum,
      remainingLitres: metrics.displayRemainingLitres,
      unitLabel: drum.unitLabel === 'Kg' ? 'Kg' : 'L',
      matchedBy: partUpper ? 'partNumber' : containerUpper.includes(upper) ? 'containerId' : 'oilGrade',
      code: getDrumDisplayCode(drum),
    });
  }

  matches.sort((a, b) => {
    const aStocked = a.remainingLitres > 0 ? 1 : 0;
    const bStocked = b.remainingLitres > 0 ? 1 : 0;
    if (aStocked !== bStocked) return bStocked - aStocked;
    return b.remainingLitres - a.remainingLitres;
  });

  return matches.slice(0, Math.max(1, limit));
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function sanitizeDispenseLogs(
  logs: readonly LubricantDispenseLog[] | undefined,
  fallbackDrumId: string,
  fallbackContainerId: string,
  fallbackOilGrade: string,
  fallbackUnitLabel: LubricantUnitLabel
): LubricantDispenseLog[] {
  if (!Array.isArray(logs)) return [];
  const cleaned: LubricantDispenseLog[] = [];
  for (const raw of logs) {
    if (!raw || typeof raw !== 'object') continue;
    const qty = roundLubricantQty(Number(raw.quantityLitres) || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const rate = Math.max(0, roundLubricantQty(Number(raw.unitRate) || 0));
    const totalValue = Math.max(0, roundLubricantQty(Number(raw.totalValue) || qty * rate));
    const nowIso = new Date().toISOString();
    cleaned.push({
      id: clampString(raw.id, 80, `disp_${Date.now()}_${cleaned.length}`),
      drumId: clampString(raw.drumId, 128, fallbackDrumId),
      containerId: clampString(raw.containerId, 80, fallbackContainerId),
      oilGrade: clampString(raw.oilGrade, 100, fallbackOilGrade),
      date: clampString(raw.date, 20, nowIso.slice(0, 10)),
      quantityLitres: qty,
      unitLabel: raw.unitLabel === 'Kg' ? 'Kg' : fallbackUnitLabel,
      unitRate: rate,
      totalValue,
      vehicleOrJobCard:
        sanitizeTextInput(String(raw.vehicleOrJobCard ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'UNSPECIFIED',
      technicianRemarks: sanitizeTextInput(String(raw.technicianRemarks ?? ''), {
        maxLength: 200,
        multiline: false,
      }),
      issuedBy:
        sanitizeTextInput(String(raw.issuedBy ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'Operator',
      createdAtIso: clampString(raw.createdAtIso, 40, nowIso),
    });
    if (cleaned.length >= 500) break;
  }
  return cleaned;
}

function sanitizeTopUpLogs(
  logs: readonly LubricantTopUpLog[] | undefined,
  fallbackDrumId: string,
  fallbackContainerId: string,
  fallbackUnitLabel: LubricantUnitLabel
): LubricantTopUpLog[] {
  if (!Array.isArray(logs)) return [];
  const cleaned: LubricantTopUpLog[] = [];
  for (const raw of logs) {
    if (!raw || typeof raw !== 'object') continue;
    const added = roundLubricantQty(Number(raw.addedLitres) || 0);
    if (!Number.isFinite(added) || added <= 0) continue;
    const rate = Math.max(0, roundLubricantQty(Number(raw.unitRate) || 0));
    const nowIso = new Date().toISOString();
    cleaned.push({
      id: clampString(raw.id, 80, `topup_${Date.now()}_${cleaned.length}`),
      drumId: clampString(raw.drumId, 128, fallbackDrumId),
      containerId: clampString(raw.containerId, 80, fallbackContainerId),
      date: clampString(raw.date, 20, nowIso.slice(0, 10)),
      addedLitres: added,
      unitLabel: raw.unitLabel === 'Kg' ? 'Kg' : fallbackUnitLabel,
      unitRate: rate,
      remarks: sanitizeTextInput(String(raw.remarks ?? ''), {
        maxLength: 200,
        multiline: false,
      }),
      addedBy:
        sanitizeTextInput(String(raw.addedBy ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'Operator',
      createdAtIso: clampString(raw.createdAtIso, 40, nowIso),
    });
    if (cleaned.length >= 200) break;
  }
  return cleaned;
}

export function buildLubricantFirestorePayload(
  orgId: string,
  actor: Pick<UserProfile, 'uid' | 'displayName' | 'email'>,
  drum: LubricantDrum,
  docId: string
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const oilGrade =
    sanitizeTextInput(drum.oilGrade, { maxLength: 100, multiline: false }) || 'Engine Oil';
  const containerId = (
    sanitizePartNumber(drum.containerId || docId).toUpperCase() || docId.toUpperCase()
  ).slice(0, 80);
  const partNumber = drum.partNumber
    ? sanitizePartNumber(drum.partNumber).toUpperCase().slice(0, 80)
    : '';
  const unitLabel: LubricantUnitLabel = drum.unitLabel === 'Kg' ? 'Kg' : 'L';
  const rackLocation = (sanitizeRackCode(drum.rackLocation || 'OIL-BAY-1') || 'OIL-BAY-1').slice(
    0,
    40
  );
  const openedDate = clampString(drum.openedDate, 20, nowIso.slice(0, 10));
  const capacityLitres = Math.max(
    0.01,
    Math.min(1_000_000, roundLubricantQty(Number(drum.capacityLitres) || 0) || 1)
  );
  const unitRate = Math.max(0, Math.min(100_000_000, roundLubricantQty(Number(drum.unitRate) || 0)));

  const dispenseLogs = sanitizeDispenseLogs(
    drum.dispenseLogs,
    docId,
    containerId,
    oilGrade,
    unitLabel
  );
  const topUpLogs = sanitizeTopUpLogs(drum.topUpLogs, docId, containerId, unitLabel);

  const computedIssued = roundLubricantQty(
    dispenseLogs.reduce((sum, l) => sum + l.quantityLitres, 0)
  );
  const totalIssuedLitres = Math.max(
    0,
    Math.min(10_000_000, Number.isFinite(computedIssued) ? computedIssued : 0)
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
  const rawRemaining =
    status === 'CLOSED'
      ? Math.max(0, roundLubricantQty(Number(drum.actualLeftoverLitres ?? drum.remainingLitres ?? 0)))
      : Math.max(0, roundLubricantQty(baselineLitres - totalIssuedLitres));
  const remainingLitres = Math.max(0, Math.min(10_000_000, rawRemaining));

  const createdBy =
    sanitizeTextInput(drum.createdBy || actor.displayName || actor.email, {
      maxLength: 120,
      multiline: false,
    }) || 'Operator';
  const createdAtIso = clampString(drum.createdAtIso, 40, nowIso);
  const updatedAtIso = clampString(drum.updatedAtIso, 40, nowIso);

  const payload: Record<string, unknown> = {
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade,
    partNumber,
    containerId,
    capacityLitres,
    unitLabel,
    rackLocation,
    openedDate: openedDate.length >= 4 ? openedDate : nowIso.slice(0, 10),
    unitRate,
    totalIssuedLitres,
    remainingLitres,
    status,
    dispenseLogs,
    createdByUid:
      drum.createdByUid && /^[a-zA-Z0-9_-]{1,128}$/.test(drum.createdByUid)
        ? drum.createdByUid
        : actor.uid,
    createdBy,
    createdAtIso: createdAtIso.length >= 4 ? createdAtIso : nowIso,
    updatedAtIso: updatedAtIso.length >= 4 ? updatedAtIso : nowIso,
  };

  if (clampedOpening < capacityLitres) {
    payload.openingStockLitres = clampedOpening;
  }
  if (drum.partId && String(drum.partId).trim()) {
    payload.partId = String(drum.partId).trim().slice(0, 128);
  }
  if (topUpLogs.length > 0) {
    payload.topUpLogs = topUpLogs;
  }

  if (status === 'CLOSED') {
    const leftover = Math.max(
      0,
      Math.min(10_000_000, roundLubricantQty(Number(drum.actualLeftoverLitres ?? 0)))
    );
    const theoretical = Math.max(
      -10_000_000,
      Math.min(
        10_000_000,
        roundLubricantQty(
          drum.theoreticalRemainingLitres ?? roundLubricantQty(baselineLitres - totalIssuedLitres)
        )
      )
    );
    const variance = Math.max(
      -10_000_000,
      Math.min(10_000_000, roundLubricantQty(drum.varianceLitres ?? leftover - theoretical))
    );
    const varianceStatus: LubricantVarianceStatus =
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
    if (drum.closedAtIso) payload.closedAtIso = clampString(drum.closedAtIso, 40, nowIso);
    if (drum.closedDate) payload.closedDate = clampString(drum.closedDate, 20, nowIso.slice(0, 10));
    if (drum.closedBy) {
      payload.closedBy =
        sanitizeTextInput(drum.closedBy, { maxLength: 120, multiline: false }) || createdBy;
    }
    if (drum.closingRemarks !== undefined) {
      payload.closingRemarks = sanitizeTextInput(drum.closingRemarks, {
        maxLength: 240,
        multiline: false,
      });
    }
  }

  return payload;
}

export function mapLubricantDrumDoc(
  docId: string,
  orgId: string,
  data: Record<string, unknown>
): LubricantDrum {
  const unitLabel: LubricantUnitLabel = data.unitLabel === 'Kg' ? 'Kg' : 'L';
  const status = data.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';
  const rawVarianceStatus = String(data.varianceStatus ?? '');
  const varianceStatus: LubricantVarianceStatus | undefined =
    rawVarianceStatus === 'MATCHED' ||
    rawVarianceStatus === 'SHORT' ||
    rawVarianceStatus === 'EXCESS'
      ? rawVarianceStatus
      : undefined;

  return {
    id: docId,
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade: String(data.oilGrade ?? ''),
    partNumber: String(data.partNumber ?? ''),
    partId: data.partId ? String(data.partId) : undefined,
    containerId: String(data.containerId ?? ''),
    capacityLitres: Number(data.capacityLitres) || 0,
    openingStockLitres:
      typeof data.openingStockLitres === 'number' ? data.openingStockLitres : undefined,
    unitLabel,
    rackLocation: String(data.rackLocation ?? 'OIL-BAY-1'),
    openedDate: String(data.openedDate ?? ''),
    unitRate: Number(data.unitRate) || 0,
    totalIssuedLitres: Number(data.totalIssuedLitres) || 0,
    remainingLitres: Number(data.remainingLitres) || 0,
    status,
    dispenseLogs: Array.isArray(data.dispenseLogs)
      ? (data.dispenseLogs as LubricantDispenseLog[])
      : [],
    topUpLogs: Array.isArray(data.topUpLogs) ? (data.topUpLogs as LubricantTopUpLog[]) : undefined,
    actualLeftoverLitres:
      typeof data.actualLeftoverLitres === 'number' ? data.actualLeftoverLitres : undefined,
    theoreticalRemainingLitres:
      typeof data.theoreticalRemainingLitres === 'number'
        ? data.theoreticalRemainingLitres
        : undefined,
    varianceLitres: typeof data.varianceLitres === 'number' ? data.varianceLitres : undefined,
    varianceStatus,
    closedAtIso: data.closedAtIso ? String(data.closedAtIso) : undefined,
    closedDate: data.closedDate ? String(data.closedDate) : undefined,
    closedBy: data.closedBy ? String(data.closedBy) : undefined,
    closingRemarks: typeof data.closingRemarks === 'string' ? data.closingRemarks : undefined,
    createdByUid: data.createdByUid ? String(data.createdByUid) : undefined,
    createdBy: String(data.createdBy ?? ''),
    createdAtIso: String(data.createdAtIso ?? ''),
    updatedAtIso: String(data.updatedAtIso ?? ''),
  };
}
