import type {
  Estimate,
  EstimateGstComponentBreakdown,
  EstimateGstMode,
  EstimateGstRateSlab,
  EstimateGstType,
  EstimateItem,
  EstimateJobCardDraft,
  EstimateTotals,
  LubricantDrum,
  Part,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { getIstDateIso } from './dateUtils.ts';
import {
  findMatchingActiveDrums,
  findMatchingActiveDrumsForPart,
  getDrumDisplayCode,
  makeOilDrumRackId,
} from './lubricantUtils.ts';
import {
  resolveSupersessionInfo,
  type PartMatchSource,
  type SupersessionResolution,
} from './partLinkingUtils.ts';

/**
 * Rounds currency figures cleanly to 2 decimal places to prevent floating-point drift.
 */
export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Parses and clamps any user numeric input to a finite non-negative number.
 */
export function sanitizeNonNegativeNumber(raw: unknown, max = 1_000_000_000): number {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return roundCurrency(Math.min(num, max));
}

/**
 * Parses and clamps part quantity to a finite positive number (returns 0 if invalid).
 */
export function sanitizePositiveQuantity(raw: unknown, max = 100_000_000): number {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(roundCurrency(num), max);
}

/**
 * Parses and clamps GST percentage to [0, 100].
 */
export function sanitizeGstRate(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return roundCurrency(Math.min(num, 100));
}

/**
 * Parses and clamps per-part discount percentage to [0, 100].
 */
export function sanitizeDiscountPercent(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return roundCurrency(Math.min(num, 100));
}

/**
 * Computes line amount = Quantity × Rate with 2-decimal precision.
 */
export function calculateEstimateLineAmount(quantity: number, rate: number): number {
  const safeQty = sanitizeNonNegativeNumber(quantity);
  const safeRate = sanitizeNonNegativeNumber(rate);
  return roundCurrency(safeQty * safeRate);
}

export interface EstimateCalculationItemInput {
  id?: string;
  partNumber?: string;
  description?: string;
  quantity: number;
  rate: number;
  discountPercent?: number;
  gstEnabled?: boolean;
  gstRate?: number;
}

export interface EstimateCalculationManualChargeInput {
  id?: string;
  label?: string;
  amount: number;
  gstEnabled?: boolean;
  gstRate?: number;
}

export interface EstimateCalculationInput {
  items: EstimateCalculationItemInput[];
  computerCharges: number;
  computerGstEnabled?: boolean;
  computerGstRate?: number;
  labourCharges: number;
  labourGstEnabled?: boolean;
  labourGstRate?: number;
  otherCharges: number;
  otherChargesLabel?: string;
  otherGstEnabled?: boolean;
  otherGstRate?: number;
  manualCharges?: EstimateCalculationManualChargeInput[];
  discountAmount?: number;
  gstMode?: EstimateGstMode;
  gstEnabled?: boolean;
  gstType: EstimateGstType;
  gstRate?: number;
}

function computeComponentTax(
  taxableBase: number,
  gstEnabled: boolean,
  gstRate: number,
  gstType: EstimateGstType
): {
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
} {
  const safeRate = gstEnabled ? sanitizeGstRate(gstRate) : 0;
  if (!gstEnabled || safeRate <= 0 || taxableBase <= 0) {
    // RS-16: 0% GST or disabled GST is strictly non-taxable so taxableAmount and rateBreakdown stay consistent
    return {
      taxableAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      gstAmount: 0,
    };
  }

  const safeTaxable = roundCurrency(taxableBase);
  if (gstType === 'INTER_STATE') {
    const igstAmount = roundCurrency((safeTaxable * safeRate) / 100);
    return {
      taxableAmount: safeTaxable,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount,
      gstAmount: igstAmount,
    };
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

/**
 * Pure, deterministic calculation engine for RackStock Estimates / Quotations.
 *
 * Supports two modes cleanly:
 * 1. COMPONENT mode (default for all new Estimates):
 *    - Each Part row, Computer Charges, Labour Charges, and Other Charges has its own
 *      independent GST ON/OFF switch and GST percentage.
 *    - Components with GST OFF have taxableAmount = 0 and gstAmount = 0.
 *    - Discounts are allocated proportionally across all positive components before GST so
 *      taxable amounts are reduced fairly with zero double taxation and zero rounding drift.
 *    - Grand Total = Net Subtotal (after discount) + Total GST.
 * 2. LEGACY_GLOBAL mode (backward compatibility when explicitly invoked with legacy inputs):
 *    - Preserves historical single-rate calculation behavior.
 */
export function calculateEstimateTotals(input: EstimateCalculationInput): EstimateTotals {
  const hasExplicitComponentFlags =
    input.gstMode === 'COMPONENT' ||
    input.computerGstEnabled !== undefined ||
    input.labourGstEnabled !== undefined ||
    input.otherGstEnabled !== undefined ||
    input.manualCharges !== undefined ||
    input.items.some((i) => i.gstEnabled !== undefined || (i.discountPercent ?? 0) > 0);

  const isLegacyGlobal =
    input.gstMode === 'LEGACY_GLOBAL' ||
    (!hasExplicitComponentFlags && Boolean(input.gstEnabled));

  const itemBases = input.items.map((item) =>
    calculateEstimateLineAmount(item.quantity, item.rate)
  );
  const itemDiscountPercents = input.items.map((item) =>
    isLegacyGlobal ? 0 : sanitizeDiscountPercent(item.discountPercent ?? 0)
  );
  const itemDiscountAmounts = itemBases.map((base, idx) =>
    itemDiscountPercents[idx] > 0
      ? roundCurrency((base * itemDiscountPercents[idx]) / 100)
      : 0
  );
  const itemDiscountedBases = itemBases.map((base, idx) =>
    roundCurrency(Math.max(0, base - itemDiscountAmounts[idx]))
  );
  const partsSubtotal = roundCurrency(itemBases.reduce((sum, amt) => sum + amt, 0));
  const partsDiscountTotal = roundCurrency(
    itemDiscountAmounts.reduce((sum, amt) => sum + amt, 0)
  );

  const computer = sanitizeNonNegativeNumber(input.computerCharges);
  const labour = sanitizeNonNegativeNumber(input.labourCharges);
  const hasManualChargesArray = Array.isArray(input.manualCharges);
  const manualList = hasManualChargesArray ? input.manualCharges! : [];
  const other = hasManualChargesArray
    ? roundCurrency(
        manualList.reduce((sum, mc) => sum + sanitizeNonNegativeNumber(mc.amount), 0)
      )
    : sanitizeNonNegativeNumber(input.otherCharges);
  const additionalChargesTotal = roundCurrency(computer + labour + other);

  const grossSubtotal = roundCurrency(partsSubtotal + additionalChargesTotal);
  const postItemDiscountSubtotal = roundCurrency(
    Math.max(0, grossSubtotal - partsDiscountTotal)
  );
  const rawDiscount = sanitizeNonNegativeNumber(input.discountAmount ?? 0);
  const appliedDiscount = roundCurrency(Math.min(postItemDiscountSubtotal, rawDiscount));
  const netSubtotal = roundCurrency(Math.max(0, postItemDiscountSubtotal - appliedDiscount));

  // Legacy global mode (only used for old callers passing global gstEnabled without per-component flags)
  if (isLegacyGlobal) {
    const legacyRate = input.gstEnabled ? sanitizeGstRate(input.gstRate ?? 0) : 0;
    const tax = computeComponentTax(netSubtotal, Boolean(input.gstEnabled), legacyRate, input.gstType);
    const grandTotal = roundCurrency(netSubtotal + tax.gstAmount);
    const rateBreakdown: EstimateGstRateSlab[] =
      Boolean(input.gstEnabled) && legacyRate > 0 && tax.taxableAmount > 0
        ? [
            {
              gstRate: legacyRate,
              taxableAmount: tax.taxableAmount,
              cgstAmount: tax.cgstAmount,
              sgstAmount: tax.sgstAmount,
              igstAmount: tax.igstAmount,
              gstAmount: tax.gstAmount,
            },
          ]
        : [];

    return {
      partsSubtotal,
      partsDiscountTotal: 0,
      additionalChargesTotal,
      grossSubtotal,
      discountAmount: appliedDiscount,
      netSubtotal,
      nonTaxableAmount: Boolean(input.gstEnabled) ? 0 : netSubtotal,
      taxableAmount: Boolean(input.gstEnabled) ? netSubtotal : 0,
      cgstAmount: tax.cgstAmount,
      sgstAmount: tax.sgstAmount,
      igstAmount: tax.igstAmount,
      gstAmount: tax.gstAmount,
      grandTotal,
      anyGstEnabled: Boolean(input.gstEnabled) && legacyRate > 0,
      effectiveUniformGstRate: Boolean(input.gstEnabled) ? legacyRate : 0,
      computerTaxableAmount: 0,
      computerGstAmount: 0,
      labourTaxableAmount: 0,
      labourGstAmount: 0,
      otherTaxableAmount: 0,
      otherGstAmount: 0,
      itemCalculations: itemBases.map((base) => ({
        baseAmount: base,
        discountPercent: 0,
        itemDiscountAmount: 0,
        discountShare: 0,
        netBaseAmount: base,
        gstEnabled: false,
        gstRate: 0,
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
        lineTotal: base,
      })),
      componentBreakdown: [],
      rateBreakdown,
    };
  }

  // Build ordered list of components for exact proportional discount allocation
  interface RawComponent {
    key: string;
    category: 'PART' | 'COMPUTER' | 'LABOUR' | 'OTHER';
    partIdx?: number;
    label: string;
    baseAmount: number;
    discountPercent: number;
    itemDiscountAmount: number;
    postItemDiscountBase: number;
    gstEnabled: boolean;
    gstRate: number;
  }

  const rawComponents: RawComponent[] = [];
  input.items.forEach((item, idx) => {
    const enabled = Boolean(item.gstEnabled);
    const rate = enabled ? sanitizeGstRate(item.gstRate ?? 0) : 0;
    const partLabel =
      item.partNumber && item.description
        ? `${item.partNumber} — ${item.description}`
        : item.partNumber || item.description || `Part #${idx + 1}`;
    rawComponents.push({
      key: item.id || `part_${idx}`,
      category: 'PART',
      partIdx: idx,
      label: partLabel,
      baseAmount: itemBases[idx],
      discountPercent: itemDiscountPercents[idx],
      itemDiscountAmount: itemDiscountAmounts[idx],
      postItemDiscountBase: itemDiscountedBases[idx],
      gstEnabled: enabled,
      gstRate: rate,
    });
  });

  rawComponents.push({
    key: 'charge_computer',
    category: 'COMPUTER',
    label: 'Computer Charges',
    baseAmount: computer,
    discountPercent: 0,
    itemDiscountAmount: 0,
    postItemDiscountBase: computer,
    gstEnabled: Boolean(input.computerGstEnabled),
    gstRate: Boolean(input.computerGstEnabled) ? sanitizeGstRate(input.computerGstRate ?? 0) : 0,
  });

  rawComponents.push({
    key: 'charge_labour',
    category: 'LABOUR',
    label: 'Labour Charges',
    baseAmount: labour,
    discountPercent: 0,
    itemDiscountAmount: 0,
    postItemDiscountBase: labour,
    gstEnabled: Boolean(input.labourGstEnabled),
    gstRate: Boolean(input.labourGstEnabled) ? sanitizeGstRate(input.labourGstRate ?? 0) : 0,
  });

  if (hasManualChargesArray) {
    manualList.forEach((mc, idx) => {
      const enabled = Boolean(mc.gstEnabled);
      const rate = enabled ? sanitizeGstRate(mc.gstRate ?? 0) : 0;
      const baseAmount = sanitizeNonNegativeNumber(mc.amount);
      rawComponents.push({
        key: mc.id || `charge_manual_${idx}`,
        category: 'OTHER',
        label: mc.label?.trim() || `Manual Charge #${idx + 1}`,
        baseAmount,
        discountPercent: 0,
        itemDiscountAmount: 0,
        postItemDiscountBase: baseAmount,
        gstEnabled: enabled,
        gstRate: rate,
      });
    });
  } else {
    rawComponents.push({
      key: 'charge_other',
      category: 'OTHER',
      label: input.otherChargesLabel?.trim() || 'Other Charges',
      baseAmount: other,
      discountPercent: 0,
      itemDiscountAmount: 0,
      postItemDiscountBase: other,
      gstEnabled: Boolean(input.otherGstEnabled),
      gstRate: Boolean(input.otherGstEnabled) ? sanitizeGstRate(input.otherGstRate ?? 0) : 0,
    });
  }

  // Allocate flat estimate-level discount proportionally across post-item-discount bases
  const discountShares = new Array<number>(rawComponents.length).fill(0);
  if (appliedDiscount > 0 && postItemDiscountSubtotal > 0) {
    let allocated = 0;
    let lastPositiveIdx = -1;
    for (let i = 0; i < rawComponents.length; i++) {
      if (rawComponents[i].postItemDiscountBase > 0) {
        lastPositiveIdx = i;
      }
    }
    for (let i = 0; i < rawComponents.length; i++) {
      const base = rawComponents[i].postItemDiscountBase;
      if (base <= 0) continue;
      if (i === lastPositiveIdx) {
        discountShares[i] = roundCurrency(Math.max(0, Math.min(base, appliedDiscount - allocated)));
      } else {
        const share = roundCurrency(
          Math.min(base, (base / postItemDiscountSubtotal) * appliedDiscount)
        );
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

  const itemCalculations: EstimateTotals['itemCalculations'] = [];
  const manualChargeCalculations: NonNullable<EstimateTotals['manualChargeCalculations']> = [];
  const componentBreakdown: EstimateGstComponentBreakdown[] = [];
  const slabMap = new Map<number, EstimateGstRateSlab>();
  const activeRates = new Set<number>();

  for (let i = 0; i < rawComponents.length; i++) {
    const comp = rawComponents[i];
    const disc = discountShares[i];
    const netBase = roundCurrency(Math.max(0, comp.postItemDiscountBase - disc));
    const tax = computeComponentTax(netBase, comp.gstEnabled, comp.gstRate, input.gstType);

    if (comp.gstEnabled && comp.gstRate > 0 && netBase > 0) {
      totalTaxable = roundCurrency(totalTaxable + tax.taxableAmount);
      activeRates.add(comp.gstRate);
      const existingSlab = slabMap.get(comp.gstRate) ?? {
        gstRate: comp.gstRate,
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
      };
      existingSlab.taxableAmount = roundCurrency(existingSlab.taxableAmount + tax.taxableAmount);
      existingSlab.cgstAmount = roundCurrency(existingSlab.cgstAmount + tax.cgstAmount);
      existingSlab.sgstAmount = roundCurrency(existingSlab.sgstAmount + tax.sgstAmount);
      existingSlab.igstAmount = roundCurrency(existingSlab.igstAmount + tax.igstAmount);
      existingSlab.gstAmount = roundCurrency(existingSlab.gstAmount + tax.gstAmount);
      slabMap.set(comp.gstRate, existingSlab);
    } else {
      totalNonTaxable = roundCurrency(totalNonTaxable + netBase);
    }

    totalCgst = roundCurrency(totalCgst + tax.cgstAmount);
    totalSgst = roundCurrency(totalSgst + tax.sgstAmount);
    totalIgst = roundCurrency(totalIgst + tax.igstAmount);
    totalGst = roundCurrency(totalGst + tax.gstAmount);

    const totalWithGst = roundCurrency(netBase + tax.gstAmount);

    if (comp.category === 'PART') {
      itemCalculations.push({
        baseAmount: comp.baseAmount,
        discountPercent: comp.discountPercent,
        itemDiscountAmount: comp.itemDiscountAmount,
        discountShare: disc,
        netBaseAmount: netBase,
        gstEnabled: comp.gstEnabled,
        gstRate: comp.gstRate,
        taxableAmount: tax.taxableAmount,
        cgstAmount: tax.cgstAmount,
        sgstAmount: tax.sgstAmount,
        igstAmount: tax.igstAmount,
        gstAmount: tax.gstAmount,
        lineTotal: totalWithGst,
      });
    } else if (comp.category === 'COMPUTER') {
      computerTaxableAmount = tax.taxableAmount;
      computerGstAmount = tax.gstAmount;
    } else if (comp.category === 'LABOUR') {
      labourTaxableAmount = tax.taxableAmount;
      labourGstAmount = tax.gstAmount;
    } else if (comp.category === 'OTHER') {
      otherTaxableAmount = roundCurrency(otherTaxableAmount + tax.taxableAmount);
      otherGstAmount = roundCurrency(otherGstAmount + tax.gstAmount);
      if (hasManualChargesArray) {
        manualChargeCalculations.push({
          baseAmount: comp.baseAmount,
          discountShare: disc,
          netBaseAmount: netBase,
          gstEnabled: comp.gstEnabled,
          gstRate: comp.gstRate,
          taxableAmount: tax.taxableAmount,
          cgstAmount: tax.cgstAmount,
          sgstAmount: tax.sgstAmount,
          igstAmount: tax.igstAmount,
          gstAmount: tax.gstAmount,
          lineTotal: totalWithGst,
        });
      }
    }

    if (comp.baseAmount > 0) {
      componentBreakdown.push({
        key: comp.key,
        category: comp.category,
        label: comp.label,
        baseAmount: comp.baseAmount,
        discountPercent: comp.discountPercent,
        itemDiscountAmount: comp.itemDiscountAmount,
        discountShare: disc,
        netBaseAmount: netBase,
        gstEnabled: comp.gstEnabled,
        gstRate: comp.gstRate,
        taxableAmount: tax.taxableAmount,
        cgstAmount: tax.cgstAmount,
        sgstAmount: tax.sgstAmount,
        igstAmount: tax.igstAmount,
        gstAmount: tax.gstAmount,
        totalWithGst,
      });
    }
  }

  const anyGstEnabled = rawComponents.some((c) => c.gstEnabled);
  const effectiveUniformGstRate = activeRates.size === 1 ? Array.from(activeRates)[0] : 0;
  const rateBreakdown = Array.from(slabMap.values()).sort((a, b) => a.gstRate - b.gstRate);
  const grandTotal = roundCurrency(netSubtotal + totalGst);

  return {
    partsSubtotal,
    partsDiscountTotal,
    additionalChargesTotal,
    grossSubtotal,
    discountAmount: appliedDiscount,
    netSubtotal,
    nonTaxableAmount: totalNonTaxable,
    taxableAmount: totalTaxable,
    cgstAmount: totalCgst,
    sgstAmount: totalSgst,
    igstAmount: totalIgst,
    gstAmount: totalGst,
    grandTotal,
    anyGstEnabled,
    effectiveUniformGstRate,
    computerTaxableAmount,
    computerGstAmount,
    labourTaxableAmount,
    labourGstAmount,
    otherTaxableAmount,
    otherGstAmount,
    manualChargeCalculations: hasManualChargesArray ? manualChargeCalculations : undefined,
    itemCalculations,
    componentBreakdown,
    rateBreakdown,
  };
}

export interface EstimateDisplaySummary {
  isComponentMode: boolean;
  grossSubtotal: number;
  partsDiscountTotal: number;
  netSubtotal: number;
  nonTaxableAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  grandTotal: number;
  anyGstEnabled: boolean;
  componentBreakdown: EstimateGstComponentBreakdown[];
  rateBreakdown: EstimateGstRateSlab[];
}

/**
 * Produces a read-only display summary for an already-saved Estimate.
 * - For previously saved LEGACY_GLOBAL Estimates: preserves all stored historical totals
 *   verbatim without ever recalculating or altering saved numbers.
 * - For COMPONENT Estimates: builds the exact per-component & per-rate breakdown from the
 *   saved snapshot fields while keeping stored totals authoritative.
 */
export function getEstimateDisplaySummary(estimate: Estimate): EstimateDisplaySummary {
  const grossSubtotal = roundCurrency(
    (Number(estimate.partsSubtotal) || 0) + (Number(estimate.additionalChargesTotal) || 0)
  );
  const discount = sanitizeNonNegativeNumber(estimate.discountAmount);

  if (estimate.gstMode !== 'COMPONENT') {
    const netSubtotal = roundCurrency(Math.max(0, grossSubtotal - discount));
    const legacyGstEnabled = Boolean(estimate.gstEnabled);
    const legacyRate = legacyGstEnabled ? sanitizeGstRate(estimate.gstRate) : 0;
    const rateBreakdown: EstimateGstRateSlab[] =
      legacyGstEnabled && legacyRate > 0 && estimate.gstAmount > 0
        ? [
            {
              gstRate: legacyRate,
              taxableAmount: estimate.taxableAmount,
              cgstAmount: estimate.cgstAmount,
              sgstAmount: estimate.sgstAmount,
              igstAmount: estimate.igstAmount,
              gstAmount: estimate.gstAmount,
            },
          ]
        : [];

    return {
      isComponentMode: false,
      grossSubtotal,
      partsDiscountTotal: 0,
      netSubtotal,
      nonTaxableAmount: legacyGstEnabled ? 0 : netSubtotal,
      taxableAmount: estimate.taxableAmount,
      cgstAmount: estimate.cgstAmount,
      sgstAmount: estimate.sgstAmount,
      igstAmount: estimate.igstAmount,
      gstAmount: estimate.gstAmount,
      grandTotal: estimate.grandTotal,
      anyGstEnabled: legacyGstEnabled,
      componentBreakdown: [],
      rateBreakdown,
    };
  }

  // Reconstruct display breakdown from the saved COMPONENT snapshot without overriding stored totals
  const computed = calculateEstimateTotals({
    items: estimate.items.map((item) => ({
      id: item.id,
      partNumber: item.partNumber,
      description: item.description,
      quantity: item.quantity,
      rate: item.rate,
      discountPercent: item.discountPercent ?? 0,
      gstEnabled: Boolean(item.gstEnabled),
      gstRate: item.gstRate ?? 0,
    })),
    computerCharges: estimate.computerCharges,
    computerGstEnabled: Boolean(estimate.computerGstEnabled),
    computerGstRate: estimate.computerGstRate ?? 0,
    labourCharges: estimate.labourCharges,
    labourGstEnabled: Boolean(estimate.labourGstEnabled),
    labourGstRate: estimate.labourGstRate ?? 0,
    otherCharges: estimate.otherCharges,
    otherChargesLabel: estimate.otherChargesLabel,
    otherGstEnabled: Boolean(estimate.otherGstEnabled),
    otherGstRate: estimate.otherGstRate ?? 0,
    manualCharges:
      Array.isArray(estimate.manualCharges) && estimate.manualCharges.length > 0
        ? estimate.manualCharges.map((mc) => ({
            id: mc.id,
            label: mc.label,
            amount: mc.amount,
            gstEnabled: Boolean(mc.gstEnabled),
            gstRate: mc.gstRate ?? 0,
          }))
        : undefined,
    discountAmount: estimate.discountAmount,
    gstMode: 'COMPONENT',
    gstType: estimate.gstType,
  });

  const partsDiscountTotal =
    typeof estimate.partsDiscountTotal === 'number'
      ? roundCurrency(Math.max(0, estimate.partsDiscountTotal))
      : computed.partsDiscountTotal ?? 0;
  const netSubtotal = roundCurrency(Math.max(0, grossSubtotal - partsDiscountTotal - discount));

  return {
    isComponentMode: true,
    grossSubtotal,
    partsDiscountTotal,
    netSubtotal,
    nonTaxableAmount:
      typeof estimate.nonTaxableAmount === 'number'
        ? estimate.nonTaxableAmount
        : computed.nonTaxableAmount,
    taxableAmount: estimate.taxableAmount,
    cgstAmount: estimate.cgstAmount,
    sgstAmount: estimate.sgstAmount,
    igstAmount: estimate.igstAmount,
    gstAmount: estimate.gstAmount,
    grandTotal: estimate.grandTotal,
    anyGstEnabled: computed.anyGstEnabled || Boolean(estimate.gstEnabled),
    componentBreakdown: computed.componentBreakdown,
    rateBreakdown: computed.rateBreakdown,
  };
}

/**
 * Formats an amount in Indian Rupees (₹) using the Indian numbering system.
 */
export function formatInrCurrency(amount: number, showDecimals = true): string {
  const safe = Number.isFinite(amount) ? roundCurrency(amount) : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * ASCII-safe INR formatter for PDF engines whose built-in Helvetica font
 * does not include the Unicode ₹ glyph.
 */
export function formatPdfInr(amount: number): string {
  const safe = Number.isFinite(amount) ? roundCurrency(amount) : 0;
  return `Rs. ${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function twoDigitWords(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o > 0 ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

function threeDigitWords(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (h > 0) parts.push(`${ONES[h]} Hundred`);
  if (rem > 0) parts.push(twoDigitWords(rem));
  return parts.join(' ');
}

function integerToIndianWords(n: number): string {
  if (n === 0) return 'Zero';
  const sections: string[] = [];
  let remaining = Math.floor(n);

  const crore = Math.floor(remaining / 10_000_000);
  remaining %= 10_000_000;
  if (crore > 0) {
    sections.push(`${integerToIndianWords(crore)} Crore`);
  }

  const lakh = Math.floor(remaining / 100_000);
  remaining %= 100_000;
  if (lakh > 0) {
    sections.push(`${twoDigitWords(lakh)} Lakh`);
  }

  const thousand = Math.floor(remaining / 1_000);
  remaining %= 1_000;
  if (thousand > 0) {
    sections.push(`${twoDigitWords(thousand)} Thousand`);
  }

  if (remaining > 0) {
    sections.push(threeDigitWords(remaining));
  }

  return sections.join(' ');
}

/**
 * Converts a monetary amount into Indian Rupees wording.
 * Example: 12450.50 -> "Indian Rupees Twelve Thousand Four Hundred Fifty and Fifty Paise Only"
 */
export function numberToIndianRupeesWords(amount: number): string {
  const safe = sanitizeNonNegativeNumber(amount);
  const rupees = Math.floor(safe);
  const paise = Math.round((safe - rupees) * 100);

  if (rupees === 0 && paise === 0) {
    return 'Indian Rupees Zero Only';
  }

  const rupeeText = rupees > 0 ? `Indian Rupees ${integerToIndianWords(rupees)}` : 'Indian Rupees Zero';
  if (paise > 0) {
    return `${rupeeText} and ${twoDigitWords(paise)} Paise Only`;
  }
  return `${rupeeText} Only`;
}

/**
 * Generates a unique sequential Estimate Number for the given date: EST-YYYYMMDD-0001
 */
export function generateEstimateNumber(
  existingEstimateNumbers: string[],
  dateIso?: string
): string {
  const istToday = getIstDateIso();
  const cleanDate = (dateIso || istToday).replace(/[^0-9]/g, '');
  const datePart = cleanDate.length === 8 ? cleanDate : istToday.replace(/-/g, '');
  const prefix = `EST-${datePart}-`;
  const existingSet = new Set(existingEstimateNumbers.map((n) => n.trim().toUpperCase()));

  let maxSeq = 0;
  for (const num of existingSet) {
    if (num.startsWith(prefix)) {
      const suffix = num.slice(prefix.length);
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isFinite(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }

  for (let step = 1; step <= 9999; step++) {
    const candidate = `${prefix}${String(maxSeq + step).padStart(4, '0')}`;
    if (!existingSet.has(candidate)) {
      return candidate;
    }
  }

  const fallbackRand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}${fallbackRand}`;
}

export interface PartInventoryDetection {
  matchedPart: Part | null;
  matchedDrum?: LubricantDrum | null;
  matchedVia?: PartMatchSource | 'oilDrum' | null;
  supersession?: SupersessionResolution;
  availableStock: number;
  suggestedRate: number;
  rackSummary: Array<{ rackId: string; rackCode: string; balance: number }>;
}

/**
 * Read-only lookup that detects an inventory part by Part Number or Barcode
 * (and active Oil & Lubricant drums kept in the Oil Room), calculates current
 * available stock across racks/drums (for reference ONLY), resolves any
 * superseded/alternate cross-references, and fetches the most recent recorded
 * selling rate if available.
 *
 * STOCK SAFETY: Pure read-only helper — never mutates inventory or balances.
 */
/**
 * Resolves the best default unit price / rate for a part or oil drum:
 * 1. Saved catalog part `unitPrice` (preferred, edited by Inventory & Job Card saves)
 * 2. Saved catalog part `sellingRate`
 * 3. Most recent Job Card entry price for that partId or partNumber (tie-broken by updatedAt/createdAt)
 * 4. Matched oil drum `unitRate`
 */
export function resolvePartSuggestedPrice(
  matchedPart: Part | null | undefined,
  matchedDrum: LubricantDrum | null | undefined,
  vehicleEntries: readonly VehicleRegisterEntry[],
  rawPartNumber = ''
): number {
  if (matchedPart) {
    if (typeof matchedPart.unitPrice === 'number' && matchedPart.unitPrice > 0) {
      return roundCurrency(matchedPart.unitPrice);
    }
    if (typeof matchedPart.sellingRate === 'number' && matchedPart.sellingRate > 0) {
      return roundCurrency(matchedPart.sellingRate);
    }
  }
  if (matchedDrum && matchedDrum.unitRate > 0 && !matchedPart) {
    return roundCurrency(matchedDrum.unitRate);
  }

  const codeCandidates = new Set(
    [
      matchedPart?.partNumber,
      matchedDrum?.partNumber,
      matchedDrum?.containerId,
      rawPartNumber,
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toUpperCase())
  );

  const matchingEntries = [...vehicleEntries]
    .filter((e) => {
      const entryRate =
        e.paidPrice || e.warrantyPrice || e.amcPrice || e.fmsPrice || 0;
      if (entryRate <= 0) return false;
      return (
        Boolean(matchedPart && e.partId === matchedPart.id) ||
        codeCandidates.has(e.partNumber.trim().toUpperCase())
      );
    })
    .sort((a, b) => {
      const byDate = (b.date ?? '').localeCompare(a.date ?? '');
      if (byDate !== 0) return byDate;
      const aTs = a.updatedAt || a.createdAt || '';
      const bTs = b.updatedAt || b.createdAt || '';
      return bTs.localeCompare(aTs);
    });

  const latestEntry = matchingEntries[0];
  if (latestEntry) {
    const candidateRate =
      latestEntry.paidPrice ||
      latestEntry.warrantyPrice ||
      latestEntry.amcPrice ||
      latestEntry.fmsPrice ||
      0;
    if (candidateRate > 0) {
      return roundCurrency(candidateRate);
    }
  }
  if (matchedDrum && matchedDrum.unitRate > 0) {
    return roundCurrency(matchedDrum.unitRate);
  }
  return 0;
}

export function detectPartFromInventory(
  rawPartNumber: string,
  parts: Part[],
  balances: StockBalance[],
  vehicleEntries: VehicleRegisterEntry[],
  lubricantDrums: readonly LubricantDrum[] = []
): PartInventoryDetection {
  const needle = rawPartNumber.trim().toUpperCase();
  if (!needle) {
    return {
      matchedPart: null,
      matchedDrum: null,
      matchedVia: null,
      availableStock: 0,
      suggestedRate: 0,
      rackSummary: [],
    };
  }

  const byPartNumber =
    parts.find((p) => p.partNumber.trim().toUpperCase() === needle) ?? null;
  const byBarcode =
    !byPartNumber
      ? parts.find((p) => p.barcode && p.barcode.trim().toUpperCase() === needle) ?? null
      : null;

  const matchedPart = byPartNumber ?? byBarcode;
  const matchedViaBase: PartMatchSource | null = byPartNumber
    ? 'partNumber'
    : byBarcode
      ? 'barcode'
      : null;

  const supersession = resolveSupersessionInfo(
    { part: matchedPart, query: rawPartNumber },
    parts,
    balances
  );

  const drumMatches = matchedPart
    ? (() => {
        const linked = findMatchingActiveDrumsForPart(matchedPart, lubricantDrums);
        return linked.length > 0 ? linked : findMatchingActiveDrums(rawPartNumber, lubricantDrums);
      })()
    : findMatchingActiveDrums(rawPartNumber, lubricantDrums);

  const matchedDrum = drumMatches[0]?.drum ?? null;

  if (!matchedPart && !matchedDrum) {
    return {
      matchedPart: null,
      matchedDrum: null,
      matchedVia: null,
      supersession,
      availableStock: 0,
      suggestedRate: 0,
      rackSummary: [],
    };
  }

  const partBalances = matchedPart
    ? balances
        .filter((b) => b.partId === matchedPart.id)
        .map((b) => ({
          rackId: b.rackId,
          rackCode: b.rackCode,
          balance: Math.max(0, Number(b.currentBalance) || 0),
        }))
    : [];

  const drumRackRows = drumMatches.map((m) => ({
    rackId: makeOilDrumRackId(m.drum.id),
    rackCode: `${m.drum.rackLocation} (${m.drum.containerId})`,
    balance: Math.max(0, Number(m.remainingLitres) || 0),
  }));

  const rackSummary = [...partBalances, ...drumRackRows].sort((a, b) => b.balance - a.balance);
  const availableStock = Number(
    rackSummary.reduce((sum, b) => sum + b.balance, 0).toFixed(2)
  );

  // Retrieve latest selling rate prioritizing unitPrice, sellingRate, recent Job Card rate, or drum rate
  const suggestedRate = resolvePartSuggestedPrice(
    matchedPart,
    matchedDrum,
    vehicleEntries,
    rawPartNumber
  );

  return {
    matchedPart,
    matchedDrum,
    matchedVia: matchedViaBase ?? (matchedDrum ? 'oilDrum' : null),
    supersession,
    availableStock,
    suggestedRate,
    rackSummary,
  };
}

/**
 * Prepares a reviewable draft for transferring selected Estimate items into the
 * existing Job Card (Vehicle Register) entry form.
 *
 * STOCK SAFETY: Pure read-only mapping — does NOT deduct stock. Stock is only
 * deducted when the user explicitly reviews and saves the Job Card in the existing
 * Vehicle Register workflow.
 */
export function buildJobCardTransferDraft(
  estimate: Estimate,
  selectedItemIds: string[],
  parts: Part[],
  balances: StockBalance[],
  lubricantDrums: readonly LubricantDrum[] = []
): {
  draft: EstimateJobCardDraft;
  skippedManualParts: EstimateItem[];
} {
  const selectedSet = new Set(selectedItemIds);
  const chosenItems = estimate.items.filter((item) => selectedSet.has(item.id));

  const transferItems: EstimateJobCardDraft['items'] = [];
  const skippedManualParts: EstimateItem[] = [];

  for (const item of chosenItems) {
    const matchedPart =
      (item.partId ? parts.find((p) => p.id === item.partId) : undefined) ??
      parts.find(
        (p) => p.partNumber.trim().toUpperCase() === item.partNumber.trim().toUpperCase()
      );

    if (matchedPart) {
      const bestRack = balances
        .filter((b) => b.partId === matchedPart.id && b.currentBalance > 0)
        .sort((a, b) => b.currentBalance - a.currentBalance)[0];
      const drumMatches = findMatchingActiveDrumsForPart(matchedPart, lubricantDrums);
      const bestDrum = drumMatches[0];
      const resolvedRackId =
        bestRack?.rackId ?? (bestDrum ? makeOilDrumRackId(bestDrum.drum.id) : '');

      transferItems.push({
        estimateItemId: item.id,
        partId: matchedPart.id,
        partNumber: matchedPart.partNumber,
        description: item.description || matchedPart.description,
        quantity: sanitizePositiveQuantity(item.quantity) || 1,
        unitPrice: sanitizeNonNegativeNumber(item.rate),
        rackId: resolvedRackId,
      });
      continue;
    }

    const drumMatches =
      (item.partId
        ? lubricantDrums
            .filter((d) => d.status === 'ACTIVE' && d.id === item.partId)
            .map((d) => ({ drum: d }))
        : []) as Array<{ drum: LubricantDrum }>;
    const resolvedDrum =
      drumMatches[0]?.drum ?? findMatchingActiveDrums(item.partNumber, lubricantDrums)[0]?.drum;

    if (!resolvedDrum) {
      skippedManualParts.push(item);
      continue;
    }

    transferItems.push({
      estimateItemId: item.id,
      partId: resolvedDrum.partId || resolvedDrum.id,
      partNumber: getDrumDisplayCode(resolvedDrum) || item.partNumber,
      description: item.description || resolvedDrum.oilGrade,
      quantity: sanitizePositiveQuantity(item.quantity) || 1,
      unitPrice: sanitizeNonNegativeNumber(item.rate),
      rackId: makeOilDrumRackId(resolvedDrum.id),
    });
  }

  return {
    draft: {
      estimateId: estimate.id,
      estimateNumber: estimate.estimateNumber,
      estimateDate: estimate.estimateDate,
      vehicleNumber: estimate.vehicleNumber,
      customerName: estimate.customerName,
      items: transferItems,
    },
    skippedManualParts,
  };
}
