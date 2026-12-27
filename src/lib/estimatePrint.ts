import { jsPDF } from 'jspdf';
import type {
  CompanyProfile,
  Estimate,
  Organization,
  WorkspaceSettings,
} from '../types/rackstock.ts';
import {
  resolveEffectiveCompanyProfile,
  sanitizeCompanyAddress,
  sanitizeCompanyLogoDataUrl,
  sanitizeCompanyName,
} from './companyProfile.ts';
import {
  formatInrCurrency,
  formatPdfInr,
  getEstimateDisplaySummary,
  roundCurrency,
  sanitizeDiscountPercent,
} from './estimateCalculations.ts';

export interface EstimateBranding {
  companyName: string;
  logoDataUrl: string;
  address: string;
  mobile: string;
  gstin: string;
  termsAndConditions: string;
}

export interface EstimatePdfDevanagariFonts {
  regularBase64: string;
  boldBase64?: string;
}

export interface EstimatePdfOptions {
  language?: 'en' | 'hi';
  devanagariFonts?: EstimatePdfDevanagariFonts | null;
}

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/;
const DEVANAGARI_RUN_RE = /([\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)*)/g;

export function containsDevanagari(text: string): boolean {
  return DEVANAGARI_CHAR_RE.test(String(text ?? ''));
}

export function estimateNeedsDevanagariFont(
  estimate: Estimate,
  branding: EstimateBranding,
  language: 'en' | 'hi' = 'en'
): boolean {
  if (language === 'hi') return true;
  const fields: string[] = [
    branding.companyName,
    branding.address,
    branding.termsAndConditions,
    estimate.customerName,
    estimate.notes ?? '',
    estimate.otherChargesLabel ?? '',
    estimate.termsAndConditions ?? '',
    ...estimate.items.flatMap((i) => [i.partNumber, i.description]),
    ...(estimate.manualCharges ?? []).map((mc) => mc.label),
  ];
  return fields.some((value) => containsDevanagari(value));
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

let cachedDevanagariFontsPromise: Promise<EstimatePdfDevanagariFonts | null> | null = null;

export async function loadDevanagariPdfFonts(): Promise<EstimatePdfDevanagariFonts | null> {
  if (typeof fetch !== 'function' || typeof btoa !== 'function') {
    return null;
  }
  if (cachedDevanagariFontsPromise) {
    return cachedDevanagariFontsPromise;
  }
  cachedDevanagariFontsPromise = (async () => {
    try {
      const [regRes, boldRes] = await Promise.all([
        fetch('/fonts/NotoSansDevanagari-Regular.ttf'),
        fetch('/fonts/NotoSansDevanagari-Bold.ttf'),
      ]);
      if (!regRes.ok) {
        cachedDevanagariFontsPromise = null;
        return null;
      }
      const regBuf = await regRes.arrayBuffer();
      const regularBase64 = arrayBufferToBase64(regBuf);
      let boldBase64: string | undefined;
      if (boldRes.ok) {
        const boldBuf = await boldRes.arrayBuffer();
        boldBase64 = arrayBufferToBase64(boldBuf);
      }
      return { regularBase64, boldBase64 };
    } catch {
      cachedDevanagariFontsPromise = null;
      return null;
    }
  })();
  return cachedDevanagariFontsPromise;
}

export interface EstimatePdfSummaryRow {
  label: string;
  value: string;
  gstValue?: string;
  bold?: boolean;
  grand?: boolean;
  muted?: boolean;
  dividerBefore?: boolean;
}

export interface EstimatePdfItemRow {
  index: number;
  partNumber: string;
  description: string;
  isManualPart: boolean;
  quantity: number;
  rate: number;
  amount: number;
  discountPercent: number;
  discountAmount: number;
  discountRateLabel: string;
  discountLabel: string;
  gstEnabled: boolean;
  gstRate: number;
  gstRateLabel: string;
  gstAmount: number;
  gstLabel: string;
  lineTotal: number;
}

export interface EstimatePdfChargeRow {
  label: string;
  amount: number;
  gstAmount: number;
  total: number;
  amountValue: string;
  gstValue: string;
  totalValue: string;
  bold?: boolean;
}

export interface EstimatePdfBreakdown {
  isComponentMode: boolean;
  hasAnyPartDiscount: boolean;
  showSummaryGstColumn: boolean;
  items: EstimatePdfItemRow[];
  chargeRows: EstimatePdfChargeRow[];
  chargesSubtotal: {
    amount: number;
    gstAmount: number;
    total: number;
    amountValue: string;
    gstValue: string;
    totalValue: string;
    label: string;
  };
  taxRows: EstimatePdfSummaryRow[];
  summaryRows: EstimatePdfSummaryRow[];
  componentBreakdown: ReturnType<typeof getEstimateDisplaySummary>['componentBreakdown'];
  rateBreakdown: ReturnType<typeof getEstimateDisplaySummary>['rateBreakdown'];
  partsDiscountTotal: number;
  nonTaxableAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  grandTotal: number;
}

/**
 * Resolves customer-facing workshop branding for Estimates.
 * Strictly strips internal platform/seed labels ("RackStock Store", "Primary Owner Warehouse",
 * internal warehouse codes like "WH-01") and never invents unconfigured details.
 */
export function resolveEstimateBranding(
  settings: WorkspaceSettings | null,
  organization: Organization | null,
  companyProfile?: CompanyProfile | null
): EstimateBranding {
  const effective = resolveEffectiveCompanyProfile(companyProfile ?? null, settings, organization);
  return {
    companyName: sanitizeCompanyName(effective.companyName),
    logoDataUrl: sanitizeCompanyLogoDataUrl(effective.logoDataUrl),
    address: sanitizeCompanyAddress(effective.address),
    mobile: effective.phone,
    gstin: effective.gstin,
    termsAndConditions: effective.termsAndConditions,
  };
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRateLabel(rate: number): string {
  return Number.isInteger(rate) ? `${rate}%` : `${Number(rate.toFixed(2))}%`;
}

function formatDisplayDate(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return trimmed;
}

function formatPdfCompactAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? roundCurrency(amount) : 0;
  return safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function parseLogoDimensions(dataUrl: string): { format: 'PNG' | 'JPEG'; width: number; height: number } | null {
  const cleaned = sanitizeCompanyLogoDataUrl(dataUrl);
  if (!cleaned) return null;
  const isPng = cleaned.startsWith('data:image/png;base64,');
  const format: 'PNG' | 'JPEG' = isPng ? 'PNG' : 'JPEG';

  // Read native pixel dimensions from PNG IHDR header when possible so PDF keeps exact aspect ratio
  if (isPng && typeof atob === 'function') {
    try {
      const b64 = cleaned.slice('data:image/png;base64,'.length, 'data:image/png;base64,'.length + 64);
      const bin = atob(b64);
      if (bin.length >= 24) {
        const w =
          ((bin.charCodeAt(16) & 0xff) << 24) |
          ((bin.charCodeAt(17) & 0xff) << 16) |
          ((bin.charCodeAt(18) & 0xff) << 8) |
          (bin.charCodeAt(19) & 0xff);
        const h =
          ((bin.charCodeAt(20) & 0xff) << 24) |
          ((bin.charCodeAt(21) & 0xff) << 16) |
          ((bin.charCodeAt(22) & 0xff) << 8) |
          (bin.charCodeAt(23) & 0xff);
        if (w > 0 && h > 0 && w < 10000 && h < 10000) {
          return { format, width: w, height: h };
        }
      }
    } catch {
      // Fall back safely
    }
  }

  // Read native pixel dimensions from JPEG SOF marker so JPEG logos keep exact aspect ratio
  const jpegMatch = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/.exec(cleaned);
  if (jpegMatch && typeof atob === 'function') {
    try {
      const sliceLen = Math.min(jpegMatch[1].length, 43692);
      const alignedLen = sliceLen - (sliceLen % 4);
      const bin = atob(jpegMatch[1].slice(0, alignedLen));
      if (bin.length >= 4 && bin.charCodeAt(0) === 0xff && bin.charCodeAt(1) === 0xd8) {
        let i = 2;
        while (i + 3 < bin.length) {
          if (bin.charCodeAt(i) !== 0xff) {
            i += 1;
            continue;
          }
          while (i < bin.length && bin.charCodeAt(i) === 0xff) {
            i += 1;
          }
          if (i >= bin.length) break;
          const marker = bin.charCodeAt(i++);
          if (marker === 0xd9 || marker === 0xda) break;
          if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
          if (i + 1 >= bin.length) break;
          const segLen = (bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1);
          if (segLen < 2 || i + segLen > bin.length) break;
          const isSof =
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf);
          if (isSof && segLen >= 7) {
            const h = (bin.charCodeAt(i + 3) << 8) | bin.charCodeAt(i + 4);
            const w = (bin.charCodeAt(i + 5) << 8) | bin.charCodeAt(i + 6);
            if (w > 0 && h > 0 && w < 10000 && h < 10000) {
              return { format: 'JPEG', width: w, height: h };
            }
          }
          i += segLen;
        }
      }
    } catch {
      // Fall back safely
    }
  }

  return { format, width: 200, height: 200 };
}

/**
 * Pure structured breakdown builder used by PDF generation, Print HTML, and automated tests.
 * Preserves existing independent GST calculations and legacy saved Estimates verbatim.
 */
export function buildEstimatePdfBreakdown(estimate: Estimate): EstimatePdfBreakdown {
  const summary = getEstimateDisplaySummary(estimate);
  const otherLabel = estimate.otherChargesLabel?.trim() || 'Other Charges';

  const items: EstimatePdfItemRow[] = estimate.items.map((item, idx) => {
    if (!summary.isComponentMode) {
      return {
        index: idx + 1,
        partNumber: item.partNumber,
        description: item.description,
        isManualPart: item.isManualPart,
        quantity: item.quantity,
        rate: item.rate,
        amount: item.amount,
        discountPercent: 0,
        discountAmount: 0,
        discountRateLabel: '—',
        discountLabel: '—',
        gstEnabled: false,
        gstRate: 0,
        gstRateLabel: '—',
        gstAmount: 0,
        gstLabel: '—',
        lineTotal: item.amount,
      };
    }

    const compEntry = summary.componentBreakdown.find(
      (c) => c.category === 'PART' && c.key === item.id
    );
    const discountPercent = sanitizeDiscountPercent(item.discountPercent ?? 0);
    const discountAmount =
      typeof item.discountAmount === 'number'
        ? roundCurrency(Math.max(0, item.discountAmount))
        : discountPercent > 0
          ? roundCurrency((item.amount * discountPercent) / 100)
          : 0;
    const hasDiscount = discountPercent > 0 || discountAmount > 0;
    const gstEnabled = Boolean(item.gstEnabled);
    const gstRate = gstEnabled ? Number(item.gstRate) || 0 : 0;
    const gstAmt =
      typeof item.gstAmount === 'number' ? item.gstAmount : compEntry?.gstAmount ?? 0;
    const lineTotal =
      typeof item.lineTotal === 'number'
        ? item.lineTotal
        : compEntry?.totalWithGst ??
          roundCurrency(Math.max(0, item.amount - discountAmount) + gstAmt);

    const hasTax = gstEnabled && gstRate > 0;
    return {
      index: idx + 1,
      partNumber: item.partNumber,
      description: item.description,
      isManualPart: item.isManualPart,
      quantity: item.quantity,
      rate: item.rate,
      amount: item.amount,
      discountPercent,
      discountAmount,
      discountRateLabel: hasDiscount ? formatRateLabel(discountPercent) : '0%',
      discountLabel: hasDiscount
        ? `${formatRateLabel(discountPercent)} (-${formatPdfCompactAmount(discountAmount)})`
        : '0%',
      gstEnabled: hasTax,
      gstRate,
      gstRateLabel: hasTax ? formatRateLabel(gstRate) : '0%',
      gstAmount: gstAmt,
      gstLabel: hasTax ? `${formatRateLabel(gstRate)} (${formatPdfCompactAmount(gstAmt)})` : '0%',
      lineTotal,
    };
  });

  const hasAnyPartDiscount = items.some((it) => it.discountPercent > 0 || it.discountAmount > 0);
  const partsDiscountTotal = summary.partsDiscountTotal ?? 0;
  const hasAnyDiscount = partsDiscountTotal > 0 || estimate.discountAmount > 0;

  const showSummaryGstColumn =
    summary.isComponentMode && (summary.gstAmount > 0 || summary.rateBreakdown.length > 0);

  const partsGstTotal = roundCurrency(
    summary.componentBreakdown
      .filter((c) => c.category === 'PART')
      .reduce((acc, c) => acc + c.gstAmount, 0)
  );
  const laptopGst = roundCurrency(
    summary.componentBreakdown.find((c) => c.category === 'COMPUTER')?.gstAmount ??
      estimate.computerGstAmount ??
      0
  );
  const labourGst = roundCurrency(
    summary.componentBreakdown.find((c) => c.category === 'LABOUR')?.gstAmount ??
      estimate.labourGstAmount ??
      0
  );
  const otherGstTotal = roundCurrency(
    summary.componentBreakdown
      .filter((c) => c.category === 'OTHER')
      .reduce((acc, c) => acc + c.gstAmount, 0)
  );

  const chargeTag = (enabled?: boolean, rate?: number): string => {
    if (!summary.isComponentMode) return '';
    if (enabled && (rate ?? 0) > 0) return ` (GST ${formatRateLabel(rate ?? 0)})`;
    return '';
  };

  const makeChargeRow = (
    label: string,
    amount: number,
    gstAmount: number,
    bold?: boolean
  ): EstimatePdfChargeRow => {
    const safeAmt = roundCurrency(amount);
    const safeGst = roundCurrency(gstAmount);
    const safeTotal = roundCurrency(safeAmt + safeGst);
    return {
      label,
      amount: safeAmt,
      gstAmount: safeGst,
      total: safeTotal,
      amountValue: formatPdfInr(safeAmt),
      gstValue: formatPdfInr(safeGst),
      totalValue: formatPdfInr(safeTotal),
      bold,
    };
  };

  // Dedicated itemized Charges rows — every cell populated, zero blank boxes
  const chargeRows: EstimatePdfChargeRow[] = [
    makeChargeRow('Parts Total', estimate.partsSubtotal, partsGstTotal, true),
  ];

  const summaryRows: EstimatePdfSummaryRow[] = [
    {
      label: 'Parts Total',
      value: formatPdfInr(estimate.partsSubtotal),
      ...(showSummaryGstColumn ? { gstValue: formatPdfInr(partsGstTotal) } : {}),
      bold: true,
    },
  ];

  if (partsDiscountTotal > 0) {
    summaryRows.push({
      label: 'Parts Discount',
      value: `- ${formatPdfInr(partsDiscountTotal)}`,
    });
  }

  if (estimate.computerCharges > 0) {
    const label = `Laptop Charges${chargeTag(estimate.computerGstEnabled, estimate.computerGstRate)}`;
    chargeRows.push(makeChargeRow(label, estimate.computerCharges, laptopGst));
    summaryRows.push({
      label,
      value: formatPdfInr(estimate.computerCharges),
      ...(showSummaryGstColumn ? { gstValue: formatPdfInr(laptopGst) } : {}),
    });
  }
  if (estimate.labourCharges > 0) {
    const label = `Labour Charges${chargeTag(estimate.labourGstEnabled, estimate.labourGstRate)}`;
    chargeRows.push(makeChargeRow(label, estimate.labourCharges, labourGst));
    summaryRows.push({
      label,
      value: formatPdfInr(estimate.labourCharges),
      ...(showSummaryGstColumn ? { gstValue: formatPdfInr(labourGst) } : {}),
    });
  }
  if (Array.isArray(estimate.manualCharges) && estimate.manualCharges.length > 0) {
    estimate.manualCharges.forEach((mc, idx) => {
      if (mc.amount > 0 || mc.label.trim()) {
        const mcKey = mc.id || `charge_manual_${idx}`;
        const mcGst = roundCurrency(
          summary.componentBreakdown.find((c) => c.category === 'OTHER' && c.key === mcKey)
            ?.gstAmount ??
            mc.gstAmount ??
            0
        );
        const label = `${mc.label.trim() || otherLabel}${chargeTag(mc.gstEnabled, mc.gstRate)}`;
        chargeRows.push(makeChargeRow(label, mc.amount, mcGst));
        summaryRows.push({
          label,
          value: formatPdfInr(mc.amount),
          ...(showSummaryGstColumn ? { gstValue: formatPdfInr(mcGst) } : {}),
        });
      }
    });
  } else if (estimate.otherCharges > 0) {
    const gstAmt = roundCurrency(otherGstTotal || estimate.otherGstAmount || 0);
    const label = `${otherLabel}${chargeTag(estimate.otherGstEnabled, estimate.otherGstRate)}`;
    chargeRows.push(makeChargeRow(label, estimate.otherCharges, gstAmt));
    summaryRows.push({
      label,
      value: formatPdfInr(estimate.otherCharges),
      ...(showSummaryGstColumn ? { gstValue: formatPdfInr(gstAmt) } : {}),
    });
  }

  const totalChargeBase = roundCurrency(chargeRows.reduce((acc, r) => acc + r.amount, 0));
  const totalChargeGst = roundCurrency(chargeRows.reduce((acc, r) => acc + r.gstAmount, 0));
  const totalChargeWithGst = roundCurrency(totalChargeBase + totalChargeGst);
  const chargesSubtotal = {
    amount: totalChargeBase,
    gstAmount: totalChargeGst,
    total: totalChargeWithGst,
    amountValue: formatPdfInr(totalChargeBase),
    gstValue: formatPdfInr(totalChargeGst),
    totalValue: formatPdfInr(totalChargeWithGst),
    label: hasAnyDiscount ? 'Subtotal (Before Discount)' : 'Subtotal (Parts & Charges)',
  };

  // Dedicated 2-column Tax & Final Total rows — zero blank cells
  const taxRows: EstimatePdfSummaryRow[] = [];
  if (partsDiscountTotal > 0) {
    taxRows.push({
      label: 'Parts Discount',
      value: `- ${formatPdfInr(partsDiscountTotal)}`,
    });
  }
  if (estimate.discountAmount > 0) {
    const row: EstimatePdfSummaryRow = {
      label: 'Discount',
      value: `- ${formatPdfInr(estimate.discountAmount)}`,
    };
    taxRows.push(row);
    summaryRows.push(row);
  }
  if (hasAnyDiscount) {
    const row: EstimatePdfSummaryRow = {
      label: 'Net Subtotal',
      value: formatPdfInr(summary.netSubtotal),
      bold: true,
      dividerBefore: true,
    };
    taxRows.push(row);
    summaryRows.push(row);
  }

  if (summary.isComponentMode) {
    const hasAnyTax = summary.gstAmount > 0 || summary.rateBreakdown.length > 0;
    if (hasAnyTax) {
      if (summary.nonTaxableAmount > 0) {
        taxRows.push({
          label: 'Non-Taxable Amount',
          value: formatPdfInr(summary.nonTaxableAmount),
          muted: true,
          dividerBefore: hasAnyDiscount,
        });
        summaryRows.push({
          label: 'Non-Taxable Amount',
          value: formatPdfInr(summary.nonTaxableAmount),
          ...(showSummaryGstColumn ? { gstValue: '-' } : {}),
          muted: true,
          dividerBefore: !hasAnyDiscount,
        });
      }
      taxRows.push({
        label: 'Taxable Amount',
        value: formatPdfInr(summary.taxableAmount),
        bold: true,
        dividerBefore: summary.nonTaxableAmount === 0 && hasAnyDiscount,
      });
      summaryRows.push({
        label: 'Taxable Amount',
        value: formatPdfInr(summary.taxableAmount),
        ...(showSummaryGstColumn ? { gstValue: formatPdfInr(summary.gstAmount) } : {}),
        bold: true,
        dividerBefore: summary.nonTaxableAmount === 0 && !hasAnyDiscount,
      });

      for (const slab of summary.rateBreakdown) {
        if (estimate.gstType === 'INTER_STATE') {
          const row: EstimatePdfSummaryRow = {
            label: `IGST @ ${formatRateLabel(slab.gstRate)}`,
            value: formatPdfInr(slab.igstAmount),
          };
          taxRows.push(row);
          summaryRows.push(row);
        } else {
          const half = Number((slab.gstRate / 2).toFixed(2));
          const cgstRow: EstimatePdfSummaryRow = {
            label: `CGST @ ${formatRateLabel(half)}`,
            value: formatPdfInr(slab.cgstAmount),
          };
          const sgstRow: EstimatePdfSummaryRow = {
            label: `SGST @ ${formatRateLabel(half)}`,
            value: formatPdfInr(slab.sgstAmount),
          };
          taxRows.push(cgstRow, sgstRow);
          summaryRows.push(cgstRow, sgstRow);
        }
      }

      const totalGstRow: EstimatePdfSummaryRow = {
        label: 'Total GST',
        value: formatPdfInr(summary.gstAmount),
        bold: true,
      };
      taxRows.push(totalGstRow);
      summaryRows.push(totalGstRow);
    }
  } else if (estimate.gstEnabled && summary.gstAmount > 0) {
    // Legacy saved Estimate — preserve exact stored tax values untouched
    const taxableRow: EstimatePdfSummaryRow = {
      label: 'Taxable Amount',
      value: formatPdfInr(summary.taxableAmount),
      bold: true,
      dividerBefore: !hasAnyDiscount,
    };
    taxRows.push(taxableRow);
    summaryRows.push(taxableRow);
    if (estimate.gstType === 'INTER_STATE') {
      const igstRow: EstimatePdfSummaryRow = {
        label: `IGST @ ${formatRateLabel(estimate.gstRate)}`,
        value: formatPdfInr(summary.igstAmount),
      };
      taxRows.push(igstRow);
      summaryRows.push(igstRow);
    } else {
      const half = Number((estimate.gstRate / 2).toFixed(2));
      const cgstRow: EstimatePdfSummaryRow = {
        label: `CGST @ ${formatRateLabel(half)}`,
        value: formatPdfInr(summary.cgstAmount),
      };
      const sgstRow: EstimatePdfSummaryRow = {
        label: `SGST @ ${formatRateLabel(half)}`,
        value: formatPdfInr(summary.sgstAmount),
      };
      taxRows.push(cgstRow, sgstRow);
      summaryRows.push(cgstRow, sgstRow);
    }
    const totalGstRow: EstimatePdfSummaryRow = {
      label: 'Total GST',
      value: formatPdfInr(summary.gstAmount),
      bold: true,
    };
    taxRows.push(totalGstRow);
    summaryRows.push(totalGstRow);
  }

  const grandRow: EstimatePdfSummaryRow = {
    label: 'GRAND TOTAL',
    value: formatPdfInr(summary.grandTotal),
    bold: true,
    grand: true,
  };
  taxRows.push(grandRow);
  summaryRows.push(grandRow);

  return {
    isComponentMode: summary.isComponentMode,
    hasAnyPartDiscount,
    showSummaryGstColumn,
    items,
    chargeRows,
    chargesSubtotal,
    taxRows,
    summaryRows,
    componentBreakdown: summary.componentBreakdown,
    rateBreakdown: summary.rateBreakdown,
    partsDiscountTotal,
    nonTaxableAmount: summary.nonTaxableAmount,
    taxableAmount: summary.taxableAmount,
    cgstAmount: summary.cgstAmount,
    sgstAmount: summary.sgstAmount,
    igstAmount: summary.igstAmount,
    gstAmount: summary.gstAmount,
    grandTotal: summary.grandTotal,
  };
}

/**
 * Generates a unified, clean A4 portrait HTML Estimate document matching the jsPDF output 1:1.
 * Contains no internal platform names, warehouse codes, or Amount in Words.
 */
export function buildEstimatePrintableHtml(
  estimate: Estimate,
  branding: EstimateBranding,
  language: 'en' | 'hi' = 'en'
): string {
  const isHi = language === 'hi';
  const breakdown = buildEstimatePdfBreakdown(estimate);
  const companyName = sanitizeCompanyName(branding.companyName);
  const address = sanitizeCompanyAddress(branding.address);
  const mobile = String(branding.mobile ?? '').trim();
  const logoDataUrl = sanitizeCompanyLogoDataUrl(branding.logoDataUrl);
  const effectiveGstin = (estimate.gstin || branding.gstin || '').trim().toUpperCase();
  const effectiveTerms = (estimate.termsAndConditions || branding.termsAndConditions || '').trim();
  const formattedDate = formatDisplayDate(estimate.estimateDate);

  const contactParts = [
    mobile ? `${isHi ? 'संपर्क:' : 'Contact:'} ${escapeHtml(mobile)}` : '',
    effectiveGstin ? `GSTIN: ${escapeHtml(effectiveGstin)}` : '',
  ].filter(Boolean);

  const localizeSummaryLabel = (rawLabel: string): string => {
    if (!isHi) return rawLabel;
    if (rawLabel === 'Parts Total') return 'पार्ट्स कुल';
    if (rawLabel.startsWith('Laptop Charges')) {
      return rawLabel.replace('Laptop Charges', 'लैपटॉप शुल्क').replace('(GST ', '(जीएसटी ');
    }
    if (rawLabel.startsWith('Labour Charges')) {
      return rawLabel.replace('Labour Charges', 'लेबर शुल्क').replace('(GST ', '(जीएसटी ');
    }
    if (rawLabel.startsWith('Other Charges')) {
      return rawLabel.replace('Other Charges', 'अन्य शुल्क').replace('(GST ', '(जीएसटी ');
    }
    if (rawLabel.includes('(GST ')) {
      return rawLabel.replace('(GST ', '(जीएसटी ');
    }
    if (rawLabel === 'Parts Discount') return 'पार्ट्स छूट';
    if (rawLabel === 'Discount') return 'छूट';
    if (rawLabel === 'Net Subtotal') return 'शुद्ध उप-योग';
    if (rawLabel === 'Non-Taxable Amount') return 'गैर-कर योग्य राशि';
    if (rawLabel === 'Taxable Amount') return 'कर योग्य राशि';
    if (rawLabel === 'Total GST') return 'कुल जीएसटी';
    if (rawLabel === 'GRAND TOTAL') return 'कुल योग';
    return rawLabel;
  };

  const showDiscCol = breakdown.hasAnyPartDiscount;

  const itemRowsHtml = breakdown.items
    .map((item) => {
      const discCellHtml = item.discountAmount > 0
        ? `<div class="mono bold">${escapeHtml(item.discountRateLabel)}</div><div class="sub-amt mono">-${formatInrCurrency(item.discountAmount)}</div>`
        : `<span class="muted mono">0%</span>`;

      const gstCellHtml = breakdown.isComponentMode
        ? item.gstEnabled
          ? `<div class="mono bold">${escapeHtml(item.gstRateLabel)}</div><div class="sub-amt mono">${formatInrCurrency(item.gstAmount)}</div>`
          : `<span class="muted mono">0%</span>`
        : `<span class="muted mono">—</span>`;

      return `
      <tr>
        <td class="center mono">${item.index}</td>
        <td class="mono bold">${escapeHtml(item.partNumber)}</td>
        <td>${escapeHtml(item.description)}</td>
        <td class="num mono">${item.quantity}</td>
        <td class="num mono">${formatInrCurrency(item.rate)}</td>
        ${showDiscCol ? `<td class="num">${discCellHtml}</td>` : ''}
        <td class="num">${gstCellHtml}</td>
        <td class="num mono bold">${formatInrCurrency(item.lineTotal)}</td>
      </tr>`;
    })
    .join('');

  const showSummaryGstCol = breakdown.showSummaryGstColumn;

  const localizeSubtotalLabel = (rawLabel: string): string => {
    if (!isHi) return rawLabel;
    if (rawLabel === 'Subtotal (Before Discount)') return 'उप-योग (छूट से पहले)';
    return 'उप-योग (पार्ट्स एवं शुल्क)';
  };

  const chargeRowsHtml = breakdown.chargeRows
    .map((row) => {
      const amtHtml = escapeHtml(row.amountValue.replace(/^Rs\.\s*/, '₹'));
      const gstHtml = escapeHtml(row.gstValue.replace(/^Rs\.\s*/, '₹'));
      const totHtml = escapeHtml(row.totalValue.replace(/^Rs\.\s*/, '₹'));
      const localizedLabel = localizeSummaryLabel(row.label);
      return `<tr class="${row.bold ? 'bold-row' : ''}"><td>${escapeHtml(localizedLabel)}</td><td class="num mono">${amtHtml}</td>${showSummaryGstCol ? `<td class="num mono">${gstHtml}</td><td class="num mono bold-cell">${totHtml}</td>` : ''}</tr>`;
    })
    .join('');

  const chargeSubtotalHtml = showSummaryGstCol
    ? `<tr class="subtotal-row"><td>${escapeHtml(localizeSubtotalLabel(breakdown.chargesSubtotal.label))}</td><td class="num mono">${escapeHtml(breakdown.chargesSubtotal.amountValue.replace(/^Rs\.\s*/, '₹'))}</td><td class="num mono">${escapeHtml(breakdown.chargesSubtotal.gstValue.replace(/^Rs\.\s*/, '₹'))}</td><td class="num mono">${escapeHtml(breakdown.chargesSubtotal.totalValue.replace(/^Rs\.\s*/, '₹'))}</td></tr>`
    : `<tr class="subtotal-row"><td>${escapeHtml(localizeSubtotalLabel(breakdown.chargesSubtotal.label))}</td><td class="num mono">${escapeHtml(breakdown.chargesSubtotal.amountValue.replace(/^Rs\.\s*/, '₹'))}</td></tr>`;

  const taxBodyRowsHtml = breakdown.taxRows
    .filter((row) => !row.grand)
    .map((row) => {
      const valHtml = escapeHtml(row.value.replace(/^Rs\.\s*/, '₹'));
      const localizedLabel = localizeSummaryLabel(row.label);
      const cls = [
        row.dividerBefore ? 'divider-top' : '',
        row.muted ? 'muted-row' : '',
        row.bold ? 'bold-row' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<tr class="${cls}"><td>${escapeHtml(localizedLabel)}</td><td class="num mono">${valHtml}</td></tr>`;
    })
    .join('');

  const grandTaxRowObj = breakdown.taxRows.find((row) => row.grand);
  const taxGrandHtml = grandTaxRowObj
    ? `<table class="tax-table tax-grand-bar"><tbody><tr class="grand"><td>${escapeHtml(localizeSummaryLabel(grandTaxRowObj.label))}</td><td class="num mono">${escapeHtml(grandTaxRowObj.value.replace(/^Rs\.\s*/, '₹'))}</td></tr></tbody></table>`
    : '';

  const termsLines = effectiveTerms
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const termsHtml = termsLines.map((line) => `<li>${escapeHtml(line)}</li>`).join('');

  const docWord = isHi ? 'एस्टिमेट' : 'Estimate';
  const pageTitle = companyName
    ? `${docWord} ${escapeHtml(estimate.estimateNumber)} — ${escapeHtml(companyName)}`
    : `${docWord} ${escapeHtml(estimate.estimateNumber)}`;

  return `<!doctype html>
<html lang="${isHi ? 'hi' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${pageTitle}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    body {
      margin: 0;
      padding: 14px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 11px;
      line-height: 1.4;
    }
    .sheet {
      max-width: 794px;
      margin: 0 auto;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding-bottom: 10px;
      border-bottom: 2px solid #0f172a;
    }
    .brand-wrap {
      display: flex;
      align-items: center;
      gap: 12px;
      flex: 1;
      min-width: 0;
    }
    .brand-logo {
      max-width: 92px;
      max-height: 50px;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
      flex-shrink: 0;
    }
    .brand-text h1 {
      margin: 0;
      font-size: 17px;
      font-weight: 800;
      color: #0f172a;
      letter-spacing: -0.01em;
      line-height: 1.2;
    }
    .brand-line {
      margin-top: 2px;
      font-size: 10px;
      color: #334155;
      white-space: pre-line;
    }
    .doc-meta {
      text-align: right;
      flex-shrink: 0;
      min-width: 175px;
    }
    .doc-title {
      font-size: 16px;
      font-weight: 800;
      color: #0f172a;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      line-height: 1.15;
    }
    .meta-table {
      margin-top: 5px;
      margin-left: auto;
      border-collapse: collapse;
    }
    .meta-table td {
      border: none;
      padding: 1px 0 1px 10px;
      font-size: 10px;
    }
    .meta-table td:first-child {
      color: #64748b;
      text-align: right;
      padding-left: 0;
    }
    .meta-table td:last-child {
      color: #0f172a;
      font-weight: 700;
      text-align: right;
    }
    .info-bar {
      display: grid;
      grid-template-columns: 1fr 1fr;
      border: 1px solid #94a3b8;
      margin-top: 10px;
      background: #f8fafc;
    }
    .info-cell {
      padding: 7px 10px;
    }
    .info-cell + .info-cell {
      border-left: 1px solid #94a3b8;
    }
    .info-label {
      font-size: 8.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #475569;
    }
    .info-val {
      margin-top: 2px;
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
    }
    .info-sub {
      margin-top: 1px;
      font-size: 10px;
      color: #334155;
    }
    table.parts-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 10px;
    }
    table.parts-table th,
    table.parts-table td {
      border: 1px solid #94a3b8;
      padding: 5.5px 7px;
      vertical-align: top;
    }
    table.parts-table th {
      background: #f1f5f9;
      color: #0f172a;
      font-size: 8.8px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      text-align: left;
      white-space: nowrap;
      border-top: 1.5px solid #0f172a;
      border-bottom: 1.5px solid #0f172a;
    }
    table.parts-table tbody tr:nth-child(even) {
      background: #f8fafc;
    }
    .center { text-align: center; }
    .num { text-align: right; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .bold { font-weight: 700; }
    .muted { color: #64748b; }
    .sub-amt { font-size: 9px; color: #475569; margin-top: 1px; }
    .section-block {
      margin-top: 10px;
      page-break-inside: avoid;
    }
    table.charges-table {
      width: 100%;
      border-collapse: collapse;
      margin: 0;
    }
    table.charges-table th,
    table.charges-table td {
      border: 1px solid #94a3b8;
      padding: 5.5px 8px;
      font-size: 10.5px;
      vertical-align: middle;
    }
    table.charges-table th {
      background: #f1f5f9;
      color: #0f172a;
      font-size: 9px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      text-align: left;
      border-top: 1.5px solid #0f172a;
      border-bottom: 1.5px solid #0f172a;
    }
    table.charges-table th.num {
      text-align: right;
      white-space: nowrap;
    }
    table.charges-table td.num {
      width: 112px;
      color: #1e293b;
    }
    table.charges-table td.bold-cell {
      font-weight: 700;
      color: #0f172a;
    }
    table.charges-table tbody tr:nth-child(even):not(.subtotal-row) {
      background: #f8fafc;
    }
    table.charges-table tr.bold-row td {
      font-weight: 700;
      color: #0f172a;
    }
    table.charges-table tr.subtotal-row td {
      background: #f1f5f9;
      border-top: 1.5px solid #475569;
      font-weight: 800;
      color: #0f172a;
      padding: 6px 8px;
    }
    .bottom-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.25fr) minmax(248px, 0.85fr);
      gap: 12px;
      margin-top: 10px;
      align-items: stretch;
      page-break-inside: avoid;
    }
    .bottom-grid.single-col {
      grid-template-columns: 1fr;
    }
    .bottom-left {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .info-panel {
      border: 1px solid #94a3b8;
      padding: 8px 10px;
      background: #f8fafc;
      flex: 1;
    }
    .info-panel h3 {
      margin: 0 0 4px;
      font-size: 8.5px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #334155;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 3px;
    }
    .info-panel p {
      margin: 0;
      font-size: 10px;
      color: #334155;
      white-space: pre-line;
    }
    .info-panel ol {
      margin: 0;
      padding-left: 15px;
      font-size: 9.5px;
      color: #334155;
      line-height: 1.4;
    }
    .info-panel li { margin-bottom: 2px; }
    .tax-box {
      border: 1px solid #94a3b8;
      display: flex;
      flex-direction: column;
      background: #ffffff;
    }
    .tax-box-body {
      flex: 1;
    }
    .bottom-grid.single-col .tax-box {
      width: 310px;
      margin-left: auto;
    }
    .tax-box-head {
      background: #f1f5f9;
      color: #0f172a;
      font-size: 9px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      padding: 5.5px 9px;
      border-bottom: 1.5px solid #0f172a;
    }
    table.tax-table {
      width: 100%;
      border-collapse: collapse;
      margin: 0;
    }
    table.tax-table td {
      border-bottom: 1px solid #e2e8f0;
      padding: 5.5px 9px;
      font-size: 10.5px;
      color: #334155;
    }
    table.tax-table td.num {
      width: 112px;
      border-left: 1px solid #cbd5e1;
      color: #0f172a;
    }
    table.tax-table tr.divider-top td {
      border-top: 1px solid #94a3b8;
    }
    table.tax-table tr.bold-row td {
      font-weight: 700;
      color: #0f172a;
    }
    table.tax-table tr.muted-row td {
      color: #64748b;
      font-size: 10px;
    }
    table.tax-table tr.grand td {
      border-top: 2px solid #0f172a;
      border-bottom: none;
      background: #e2e8f0;
      color: #0f172a;
      font-size: 12px;
      font-weight: 800;
      padding: 7.5px 9px;
    }
    table.tax-table tr.grand td.num {
      border-left: 1px solid #94a3b8;
      color: #0f172a;
    }
    .signatures {
      margin-top: 26px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 44px;
      page-break-inside: avoid;
    }
    .sig-box {
      padding-top: 22px;
      border-top: 1px solid #475569;
      text-align: center;
    }
    .sig-box strong {
      display: block;
      font-size: 10.5px;
      color: #0f172a;
    }
    .sig-box span {
      display: block;
      margin-top: 2px;
      font-size: 9.5px;
      color: #64748b;
    }
    .doc-footer {
      margin-top: 14px;
      padding-top: 6px;
      border-top: 1px solid #cbd5e1;
      display: flex;
      justify-content: space-between;
      font-size: 9px;
      color: #64748b;
    }
    @media print {
      body { padding: 0; }
      thead { display: table-header-group; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        ${logoDataUrl ? `<img class="brand-logo" src="${logoDataUrl}" alt="${escapeHtml(companyName || (isHi ? 'वर्कशॉप लोगो' : 'Workshop Logo'))}" />` : ''}
        <div class="brand-text">
          ${companyName ? `<h1>${escapeHtml(companyName)}</h1>` : ''}
          ${address ? `<div class="brand-line">${escapeHtml(address)}</div>` : ''}
          ${contactParts.length > 0 ? `<div class="brand-line">${contactParts.join(' &nbsp;|&nbsp; ')}</div>` : ''}
        </div>
      </div>
      <div class="doc-meta">
        <div class="doc-title">${isHi ? 'एस्टिमेट' : 'ESTIMATE'}</div>
        <table class="meta-table">
          <tr><td>${isHi ? 'एस्टिमेट क्र.:' : 'Estimate No:'}</td><td class="mono">${escapeHtml(estimate.estimateNumber)}</td></tr>
          <tr><td>${isHi ? 'तिथि:' : 'Date:'}</td><td class="mono">${escapeHtml(formattedDate)}</td></tr>
          ${estimate.revisionNumber > 1 ? `<tr><td>${isHi ? 'संशोधन:' : 'Revision:'}</td><td class="mono">${isHi ? 'संशोधन' : 'Rev'} ${estimate.revisionNumber}</td></tr>` : ''}
        </table>
      </div>
    </div>

    <div class="info-bar">
      <div class="info-cell">
        <div class="info-label">${isHi ? 'ग्राहक विवरण' : 'Customer Details'}</div>
        <div class="info-val">${escapeHtml(estimate.customerName)}</div>
        ${estimate.customerMobile ? `<div class="info-sub mono">${isHi ? 'संपर्क:' : 'Contact:'} ${escapeHtml(estimate.customerMobile)}</div>` : ''}
      </div>
      <div class="info-cell">
        <div class="info-label">${isHi ? 'वाहन पंजीकरण नंबर' : 'Vehicle Registration Number'}</div>
        <div class="info-val mono">${escapeHtml(estimate.vehicleNumber)}</div>
      </div>
    </div>

    <table class="parts-table">
      <thead>
        <tr>
          <th class="center" style="width:46px">${isHi ? 'क्र.' : 'S. No.'}</th>
          <th style="width:128px">${isHi ? 'पार्ट नंबर' : 'Part Number'}</th>
          <th>${isHi ? 'विवरण' : 'Description'}</th>
          <th class="num" style="width:48px">${isHi ? 'मात्रा' : 'Qty'}</th>
          <th class="num" style="width:84px">${isHi ? 'दर' : 'Rate'}</th>
          ${showDiscCol ? `<th class="num" style="width:74px">${isHi ? 'छूट' : 'Disc.'}</th>` : ''}
          <th class="num" style="width:82px">${isHi ? 'जीएसटी' : 'GST'}</th>
          <th class="num" style="width:94px">${isHi ? 'राशि' : 'Amount'}</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
      </tbody>
    </table>

    <div class="section-block">
      <table class="charges-table">
        <thead>
          <tr>
            <th>${isHi ? 'पार्ट्स एवं शुल्क विवरण' : 'Parts &amp; Charges Summary'}</th>
            <th class="num">${isHi ? 'राशि' : 'Amount'}</th>
            ${
              showSummaryGstCol
                ? `<th class="num">${isHi ? 'जीएसटी राशि' : 'GST Amount'}</th><th class="num">${isHi ? 'कुल राशि' : 'Total'}</th>`
                : ''
            }
          </tr>
        </thead>
        <tbody>
          ${chargeRowsHtml}
          ${chargeSubtotalHtml}
        </tbody>
      </table>
    </div>

    <div class="bottom-grid${estimate.notes || termsHtml ? '' : ' single-col'}">
      ${
        estimate.notes || termsHtml
          ? `<div class="bottom-left">
        ${
          estimate.notes
            ? `<div class="info-panel">
          <h3>${isHi ? 'टिप्पणी / नोट्स' : 'Remarks / Notes'}</h3>
          <p>${escapeHtml(estimate.notes)}</p>
        </div>`
            : ''
        }
        ${
          termsHtml
            ? `<div class="info-panel">
          <h3>${isHi ? 'नियम और शर्तें' : 'Terms &amp; Conditions'}</h3>
          <ol>${termsHtml}</ol>
        </div>`
            : ''
        }
      </div>`
          : ''
      }
      <div class="tax-box">
        <div class="tax-box-head">${isHi ? 'टैक्स सारांश एवं कुल योग' : 'Tax Summary &amp; Total'}</div>
        <div class="tax-box-body">
          ${
            taxBodyRowsHtml
              ? `<table class="tax-table"><tbody>${taxBodyRowsHtml}</tbody></table>`
              : ''
          }
        </div>
        ${taxGrandHtml}
      </div>
    </div>

    <div class="signatures">
      <div class="sig-box">
        <strong>${isHi ? 'ग्राहक के हस्ताक्षर' : 'Customer Signature'}</strong>
      </div>
      <div class="sig-box">
        <strong>${isHi ? 'अधिकृत हस्ताक्षर' : 'Authorized Signature'}</strong>
        ${companyName ? `<span>${isHi ? 'कृते:' : 'For'} ${escapeHtml(companyName)}</span>` : ''}
      </div>
    </div>

    <div class="doc-footer">
      <span>${isHi ? 'एस्टिमेट क्र.:' : 'Estimate No:'} <strong class="mono">${escapeHtml(estimate.estimateNumber)}</strong></span>
      <span>${isHi ? 'वाहन:' : 'Vehicle:'} <strong class="mono">${escapeHtml(estimate.vehicleNumber)}</strong></span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Creates a clean, unified, professionally aligned A4 portrait jsPDF document
 * designed for Tata Commercial Vehicle workshops (A4 print, mobile viewing, WhatsApp sharing).
 */
export function createEstimatePdfDocument(
  estimate: Estimate,
  branding: EstimateBranding,
  options: EstimatePdfOptions = {}
): jsPDF {
  const breakdown = buildEstimatePdfBreakdown(estimate);
  const companyName = sanitizeCompanyName(branding.companyName);
  const address = sanitizeCompanyAddress(branding.address);
  const mobile = String(branding.mobile ?? '').trim();
  const logoDataUrl = sanitizeCompanyLogoDataUrl(branding.logoDataUrl);
  const effectiveGstin = (estimate.gstin || branding.gstin || '').trim().toUpperCase();
  const effectiveTerms = (estimate.termsAndConditions || branding.termsAndConditions || '').trim();
  const formattedDate = formatDisplayDate(estimate.estimateDate);

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth(); // 210mm
  const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
  const margin = 10;
  const contentWidth = pageWidth - margin * 2; // 190mm
  const rightEdge = pageWidth - margin; // 200mm
  const footerReserve = 12;
  let y = margin;

  let hasDevanagariFont = false;
  if (options.devanagariFonts?.regularBase64) {
    try {
      pdf.addFileToVFS('NotoSansDevanagari-Regular.ttf', options.devanagariFonts.regularBase64);
      pdf.addFont('NotoSansDevanagari-Regular.ttf', 'NotoSansDevanagari', 'normal');
      if (options.devanagariFonts.boldBase64) {
        pdf.addFileToVFS('NotoSansDevanagari-Bold.ttf', options.devanagariFonts.boldBase64);
        pdf.addFont('NotoSansDevanagari-Bold.ttf', 'NotoSansDevanagari', 'bold');
      } else {
        pdf.addFont('NotoSansDevanagari-Regular.ttf', 'NotoSansDevanagari', 'bold');
      }
      hasDevanagariFont = true;
    } catch {
      hasDevanagariFont = false;
    }
  }

  const splitMixedText = (
    text: string,
    maxWidth: number,
    style: 'normal' | 'bold',
    fontSize: number
  ): string[] => {
    pdf.setFont(hasDevanagariFont && containsDevanagari(text) ? 'NotoSansDevanagari' : 'helvetica', style);
    pdf.setFontSize(fontSize);
    return pdf.splitTextToSize(text, maxWidth);
  };

  const drawSingleLineMixed = (
    line: string,
    x: number,
    baselineY: number,
    style: 'normal' | 'bold',
    fontSize: number,
    align: 'left' | 'right' | 'center' = 'left'
  ) => {
    pdf.setFontSize(fontSize);
    if (!hasDevanagariFont || !containsDevanagari(line)) {
      pdf.setFont('helvetica', style);
      pdf.text(line, x, baselineY, align === 'left' ? undefined : { align });
      return;
    }

    const parts = line.split(DEVANAGARI_RUN_RE).filter((seg) => seg.length > 0);
    const measured = parts.map((seg) => {
      const font = containsDevanagari(seg) ? 'NotoSansDevanagari' : 'helvetica';
      pdf.setFont(font, style);
      return { seg, font, width: pdf.getTextWidth(seg) };
    });
    const totalW = measured.reduce((sum, item) => sum + item.width, 0);
    let cursorX = x;
    if (align === 'right') cursorX = x - totalW;
    else if (align === 'center') cursorX = x - totalW / 2;

    for (const item of measured) {
      pdf.setFont(item.font, style);
      pdf.text(item.seg, cursorX, baselineY);
      cursorX += item.width;
    }
  };

  const drawMixedLines = (
    lines: string | string[],
    x: number,
    startY: number,
    style: 'normal' | 'bold',
    fontSize: number,
    lineStepMm: number,
    align: 'left' | 'right' | 'center' = 'left'
  ) => {
    const arr = Array.isArray(lines) ? lines : [lines];
    arr.forEach((line, idx) => {
      drawSingleLineMixed(line, x, startY + idx * lineStepMm, style, fontSize, align);
    });
  };

  // Color palette: disciplined executive charcoal & neutral slate
  const INK: [number, number, number] = [15, 23, 42];
  const BODY: [number, number, number] = [51, 65, 85];
  const MUTED: [number, number, number] = [100, 116, 139];
  const BORDER: [number, number, number] = [203, 213, 225];
  const HAIRLINE: [number, number, number] = [226, 232, 240];
  const TINT: [number, number, number] = [248, 250, 252];
  const SUBTLE_FILL: [number, number, number] = [241, 245, 249];

  const drawContinuationHeader = () => {
    pdf.setTextColor(...INK);
    const leftTitle = companyName ? `${companyName}  —  ESTIMATE` : 'ESTIMATE';
    drawSingleLineMixed(leftTitle, margin, margin + 3.5, 'bold', 9, 'left');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(...BODY);
    pdf.text(`No: ${estimate.estimateNumber}   |   Date: ${formattedDate}`, rightEdge, margin + 3.5, {
      align: 'right',
    });
    pdf.setDrawColor(...INK);
    pdf.setLineWidth(0.4);
    pdf.line(margin, margin + 6, rightEdge, margin + 6);
    y = margin + 10;
  };

  const startNewPage = () => {
    pdf.addPage();
    drawContinuationHeader();
  };

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - footerReserve) {
      startNewPage();
    }
  };

  // ==================== A. COMPANY HEADER ====================
  const rightBlockWidth = 56;
  const leftBlockMaxWidth = contentWidth - rightBlockWidth - 4; // 126mm
  const logoMeta = parseLogoDimensions(logoDataUrl);
  const contactBits = [
    mobile ? `Contact: ${mobile}` : '',
    effectiveGstin ? `GSTIN: ${effectiveGstin}` : '',
  ].filter(Boolean);

  // Compute left text metrics cleanly so logo + company name + right ESTIMATE block align equally
  const computeBrandTextLayout = (availWidth: number) => {
    let nameLines: string[] = [];
    let addrLines: string[] = [];
    let contactLines: string[] = [];
    let relBaseline = 0;
    let nameFirstOffset = 0;
    let addrFirstOffset = 0;
    let contactFirstOffset = 0;

    if (companyName) {
      nameLines = splitMixedText(companyName, availWidth, 'bold', 14.5);
      nameFirstOffset = 3.7;
      relBaseline = nameFirstOffset + (nameLines.length - 1) * 5.0;
    }

    if (address) {
      addrLines = splitMixedText(address.replace(/\r?\n/g, ', '), availWidth, 'normal', 8.5);
      addrFirstOffset = relBaseline > 0 ? relBaseline + 4.2 : 2.2;
      relBaseline = addrFirstOffset + (addrLines.length - 1) * 3.6;
    }

    if (contactBits.length > 0) {
      contactLines = splitMixedText(contactBits.join('   |   '), availWidth, 'normal', 8.5);
      contactFirstOffset = relBaseline > 0 ? relBaseline + 3.8 : 2.2;
      relBaseline = contactFirstOffset + (contactLines.length - 1) * 3.6;
    }

    const totalH = relBaseline > 0 ? relBaseline + 0.8 : 0;
    return {
      nameLines,
      addrLines,
      contactLines,
      nameFirstOffset,
      addrFirstOffset,
      contactFirstOffset,
      totalH,
    };
  };

  let drawW = 0;
  let drawH = 0;
  let textStartX = margin;

  if (logoMeta && logoDataUrl) {
    // Estimate logo width first, then tighten logo height to match brand text block height
    const maxLogoW = 26;
    const roughScale = Math.min(maxLogoW / logoMeta.width, 14 / logoMeta.height);
    const roughW = Math.max(8, logoMeta.width * roughScale);
    const probeTextLayout = computeBrandTextLayout(
      Math.max(40, leftBlockMaxWidth - roughW - 4)
    );
    const targetLogoH = Math.min(16, Math.max(11.5, probeTextLayout.totalH + 0.8));
    const scale = Math.min(maxLogoW / logoMeta.width, targetLogoH / logoMeta.height);
    drawW = Math.max(8, logoMeta.width * scale);
    drawH = Math.max(8, logoMeta.height * scale);
    textStartX = margin + drawW + 4;
  }

  const brandTextWidth = Math.max(40, margin + leftBlockMaxWidth - textStartX);
  const leftLayout = computeBrandTextLayout(brandTextWidth);

  const rightTotalH = estimate.revisionNumber > 1 ? 16.4 : 12.6;
  const headerBandH = Math.max(leftLayout.totalH, drawH, rightTotalH);

  // Vertically center logo within header band so it sits equal to company name & details
  if (logoMeta && logoDataUrl && drawW > 0 && drawH > 0) {
    const logoY = y + (headerBandH - drawH) / 2;
    try {
      pdf.addImage(logoDataUrl, logoMeta.format, margin, logoY, drawW, drawH);
    } catch {
      textStartX = margin;
    }
  }

  // Draw vertically centered company name, address, and contact lines
  const leftTopY = y + (headerBandH - leftLayout.totalH) / 2;
  if (leftLayout.nameLines.length > 0) {
    pdf.setTextColor(...INK);
    drawMixedLines(leftLayout.nameLines, textStartX, leftTopY + leftLayout.nameFirstOffset, 'bold', 14.5, 5.0);
  }

  pdf.setTextColor(...BODY);

  if (leftLayout.addrLines.length > 0) {
    drawMixedLines(leftLayout.addrLines, textStartX, leftTopY + leftLayout.addrFirstOffset, 'normal', 8.5, 3.6);
  }

  if (leftLayout.contactLines.length > 0) {
    drawMixedLines(leftLayout.contactLines, textStartX, leftTopY + leftLayout.contactFirstOffset, 'normal', 8.5, 3.6);
  }

  // Right side of header: ESTIMATE heading + Number + Date (equally centered in header band)
  const rightTopY = y + (headerBandH - rightTotalH) / 2;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.setTextColor(...INK);
  pdf.text('ESTIMATE', rightEdge, rightTopY + 3.8, { align: 'right' });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.8);
  pdf.setTextColor(...INK);
  pdf.text(`No: ${estimate.estimateNumber}`, rightEdge, rightTopY + 8.1, { align: 'right' });

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(...BODY);
  pdf.text(`Date: ${formattedDate}`, rightEdge, rightTopY + 11.9, { align: 'right' });

  if (estimate.revisionNumber > 1) {
    pdf.text(`Revision: Rev ${estimate.revisionNumber}`, rightEdge, rightTopY + 15.7, {
      align: 'right',
    });
  }

  y = y + headerBandH + 3;
  pdf.setDrawColor(...INK);
  pdf.setLineWidth(0.6);
  pdf.line(margin, y, rightEdge, y);
  y += 4;

  // ==================== B. CUSTOMER & VEHICLE INFORMATION ====================
  const midX = margin + contentWidth / 2;
  const custNameLines = splitMixedText(estimate.customerName, contentWidth / 2 - 8, 'bold', 9.8);
  const infoHeight = Math.max(16, 9 + custNameLines.length * 4.2 + (estimate.customerMobile ? 4.2 : 1));

  pdf.setFillColor(...TINT);
  pdf.setDrawColor(...BORDER);
  pdf.setLineWidth(0.3);
  pdf.rect(margin, y, contentWidth, infoHeight, 'FD');
  pdf.line(midX, y, midX, y + infoHeight);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(...MUTED);
  pdf.text('CUSTOMER DETAILS', margin + 3.5, y + 4.8);
  pdf.text('VEHICLE REGISTRATION NUMBER', midX + 3.5, y + 4.8);

  pdf.setTextColor(...INK);
  drawMixedLines(custNameLines, margin + 3.5, y + 9.8, 'bold', 9.8, 4.2);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.8);
  pdf.text(estimate.vehicleNumber, midX + 3.5, y + 9.8);

  if (estimate.customerMobile) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(...BODY);
    pdf.text(`Contact: ${estimate.customerMobile}`, margin + 3.5, y + 9.8 + custNameLines.length * 4.2);
  }

  y += infoHeight + 4.5;

  // ==================== C. 7-COLUMN (OR 8-COLUMN WITH DISCOUNT) PARTS TABLE ====================
  // Dynamically adds a clean DISC. column when any part has a discount > 0; preserves original 7 columns otherwise.
  const showDiscCol = breakdown.hasAnyPartDiscount;
  const col = showDiscCol
    ? {
        snoL: margin, // 10
        partL: margin + 10, // 20
        descL: margin + 40, // 50
        qtyL: margin + 92, // 102
        rateL: margin + 103, // 113
        discL: margin + 124, // 134
        gstL: margin + 144, // 154
        amtL: margin + 165, // 175
        endR: rightEdge, // 200
      }
    : {
        snoL: margin,
        partL: margin + 10,
        descL: margin + 42,
        qtyL: margin + 100,
        rateL: margin + 112,
        discL: margin + 136,
        gstL: margin + 136,
        amtL: margin + 160,
        endR: rightEdge,
      };

  const vLines = showDiscCol
    ? [col.partL, col.descL, col.qtyL, col.rateL, col.discL, col.gstL, col.amtL]
    : [col.partL, col.descL, col.qtyL, col.rateL, col.gstL, col.amtL];

  const drawPartsHeader = () => {
    const h = 7.5;
    pdf.setFillColor(...SUBTLE_FILL);
    pdf.setDrawColor(...BORDER);
    pdf.setLineWidth(0.25);
    pdf.rect(margin, y, contentWidth, h, 'FD');
    pdf.setDrawColor(...INK);
    pdf.setLineWidth(0.45);
    pdf.line(margin, y, rightEdge, y);
    pdf.line(margin, y + h, rightEdge, y + h);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.4);
    pdf.setTextColor(...INK);

    pdf.text('S.No', (col.snoL + col.partL) / 2, y + 5, { align: 'center' });
    pdf.text('PART NUMBER', col.partL + 1.8, y + 5);
    pdf.text('DESCRIPTION', col.descL + 1.8, y + 5);
    pdf.text('QTY', col.rateL - 1.8, y + 5, { align: 'right' });
    pdf.text('RATE', (showDiscCol ? col.discL : col.gstL) - 1.8, y + 5, { align: 'right' });
    if (showDiscCol) {
      pdf.text('DISC.', col.gstL - 1.8, y + 5, { align: 'right' });
    }
    pdf.text('GST', col.amtL - 1.8, y + 5, { align: 'right' });
    pdf.text('AMOUNT', col.endR - 1.8, y + 5, { align: 'right' });

    y += h;
  };

  drawPartsHeader();

  breakdown.items.forEach((item, idx) => {
    const partLines = splitMixedText(item.partNumber, col.descL - col.partL - 3.6, 'bold', 7.8);
    const descLines = splitMixedText(item.description, col.qtyL - col.descL - 3.6, 'normal', 8);
    const discLineCount = showDiscCol && item.discountAmount > 0 ? 2 : 1;
    const gstLineCount = breakdown.isComponentMode && item.gstEnabled ? 2 : 1;
    const maxLines = Math.max(partLines.length, descLines.length, discLineCount, gstLineCount, 1);
    const rowH = Math.max(7.4, maxLines * 3.8 + 3);

    if (y + rowH > pageHeight - footerReserve - 4) {
      startNewPage();
      drawPartsHeader();
    }

    // Subtle alternating shading
    if (idx % 2 === 1) {
      pdf.setFillColor(...TINT);
      pdf.rect(margin, y, contentWidth, rowH, 'F');
    }

    // Cell borders
    pdf.setDrawColor(...BORDER);
    pdf.setLineWidth(0.22);
    pdf.rect(margin, y, contentWidth, rowH, 'S');
    for (const vx of vLines) {
      pdf.line(vx, y, vx, y + rowH);
    }

    const baseTextY = y + 4.6;

    // S. No.
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(...BODY);
    pdf.text(String(item.index), (col.snoL + col.partL) / 2, baseTextY, { align: 'center' });

    // Part Number
    pdf.setTextColor(...INK);
    drawMixedLines(partLines, col.partL + 1.8, baseTextY, 'bold', 7.8, 3.8);

    // Description
    pdf.setTextColor(...INK);
    drawMixedLines(descLines, col.descL + 1.8, baseTextY, 'normal', 8, 3.8);

    // Quantity
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(...INK);
    pdf.text(String(item.quantity), col.rateL - 1.8, baseTextY, { align: 'right' });

    // Rate
    pdf.text(formatPdfCompactAmount(item.rate), (showDiscCol ? col.discL : col.gstL) - 1.8, baseTextY, {
      align: 'right',
    });

    // Discount (Rate + Discount amount stacked cleanly inside dedicated DISC. column)
    if (showDiscCol) {
      if (item.discountAmount > 0) {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(7.6);
        pdf.setTextColor(...INK);
        pdf.text(item.discountRateLabel, col.gstL - 1.8, baseTextY, { align: 'right' });
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.1);
        pdf.setTextColor(...MUTED);
        pdf.text(`-${formatPdfCompactAmount(item.discountAmount)}`, col.gstL - 1.8, baseTextY + 3.6, {
          align: 'right',
        });
      } else {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.8);
        pdf.setTextColor(...MUTED);
        pdf.text('0%', col.gstL - 1.8, baseTextY, { align: 'right' });
      }
    }

    // GST (Rate + Tax amount stacked cleanly inside dedicated column — zero overlap)
    if (breakdown.isComponentMode) {
      if (item.gstEnabled) {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(7.6);
        pdf.setTextColor(...INK);
        pdf.text(item.gstRateLabel, col.amtL - 1.8, baseTextY, { align: 'right' });
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.1);
        pdf.setTextColor(...MUTED);
        pdf.text(formatPdfCompactAmount(item.gstAmount), col.amtL - 1.8, baseTextY + 3.6, {
          align: 'right',
        });
      } else {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.8);
        pdf.setTextColor(...MUTED);
        pdf.text('0%', col.amtL - 1.8, baseTextY, { align: 'right' });
      }
    } else {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(...MUTED);
      pdf.text('-', col.amtL - 1.8, baseTextY, { align: 'right' });
    }

    // Amount (Line Total)
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(...INK);
    pdf.text(formatPdfCompactAmount(item.lineTotal), col.endR - 1.8, baseTextY, { align: 'right' });

    y += rowH;
  });

  y += 5;

  // ==================== D. COMPACT CHARGES SUMMARY TABLE (ZERO BLANK CELLS) ====================
  const showSummaryGstCol = breakdown.showSummaryGstColumn;
  const chTotalColW = showSummaryGstCol ? 30 : 0;
  const chGstColW = showSummaryGstCol ? 28 : 0;
  const chAmtColW = showSummaryGstCol ? 30 : 38;
  const chTotalDivX = rightEdge - chTotalColW; // 170 when GST col shown
  const chGstDivX = chTotalDivX - chGstColW; // 142 when GST col shown
  const chAmtDivX = chGstDivX - chAmtColW; // 112 when GST col shown, else 162

  const chHeaderH = 6.8;
  const chRowH = 6.6;
  const chSubH = 7.2;
  const chTableH = chHeaderH + breakdown.chargeRows.length * chRowH + chSubH;
  ensureSpace(chTableH + 4);

  // Header bar (light slate tint + strong dark top/bottom borders — sharp in color and B&W print)
  pdf.setFillColor(...SUBTLE_FILL);
  pdf.setDrawColor(...BORDER);
  pdf.setLineWidth(0.25);
  pdf.rect(margin, y, contentWidth, chHeaderH, 'FD');
  pdf.setDrawColor(...INK);
  pdf.setLineWidth(0.45);
  pdf.line(margin, y, rightEdge, y);
  pdf.line(margin, y + chHeaderH, rightEdge, y + chHeaderH);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(...INK);
  pdf.text('PARTS & CHARGES SUMMARY', margin + 2.8, y + 4.5);
  pdf.text('AMOUNT', (showSummaryGstCol ? chGstDivX : rightEdge) - 2.6, y + 4.5, { align: 'right' });
  if (showSummaryGstCol) {
    pdf.text('GST AMOUNT', chTotalDivX - 2.6, y + 4.5, { align: 'right' });
    pdf.text('TOTAL', rightEdge - 2.6, y + 4.5, { align: 'right' });
  }
  y += chHeaderH;

  const chRowsStartY = y;
  breakdown.chargeRows.forEach((row, idx) => {
    if (idx % 2 === 1) {
      pdf.setFillColor(...TINT);
      pdf.rect(margin, y, contentWidth, chRowH, 'F');
    }
    const style = row.bold ? 'bold' : 'normal';
    pdf.setTextColor(...(row.bold ? INK : BODY));
    drawSingleLineMixed(row.label, margin + 2.8, y + 4.4, style, 8.2, 'left');
    pdf.setFont('helvetica', style);
    pdf.setFontSize(8.2);
    pdf.text(row.amountValue, (showSummaryGstCol ? chGstDivX : rightEdge) - 2.6, y + 4.4, {
      align: 'right',
    });
    if (showSummaryGstCol) {
      pdf.text(row.gstValue, chTotalDivX - 2.6, y + 4.4, { align: 'right' });
      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(...INK);
      pdf.text(row.totalValue, rightEdge - 2.6, y + 4.4, { align: 'right' });
    }
    pdf.setDrawColor(...HAIRLINE);
    pdf.setLineWidth(0.2);
    pdf.line(margin, y + chRowH, rightEdge, y + chRowH);
    y += chRowH;
  });

  // Subtotal row
  pdf.setFillColor(...SUBTLE_FILL);
  pdf.rect(margin, y, contentWidth, chSubH, 'F');
  pdf.setDrawColor(...BODY);
  pdf.setLineWidth(0.35);
  pdf.line(margin, y, rightEdge, y);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.4);
  pdf.setTextColor(...INK);
  pdf.text(breakdown.chargesSubtotal.label, margin + 2.8, y + 4.8);
  pdf.text(
    breakdown.chargesSubtotal.amountValue,
    (showSummaryGstCol ? chGstDivX : rightEdge) - 2.6,
    y + 4.8,
    { align: 'right' }
  );
  if (showSummaryGstCol) {
    pdf.text(breakdown.chargesSubtotal.gstValue, chTotalDivX - 2.6, y + 4.8, { align: 'right' });
    pdf.text(breakdown.chargesSubtotal.totalValue, rightEdge - 2.6, y + 4.8, { align: 'right' });
  }
  y += chSubH;

  // Outer border & vertical dividers for charges table
  pdf.setDrawColor(...BORDER);
  pdf.setLineWidth(0.26);
  pdf.rect(margin, chRowsStartY - chHeaderH, contentWidth, chTableH, 'S');
  pdf.line(chAmtDivX, chRowsStartY - chHeaderH, chAmtDivX, y);
  if (showSummaryGstCol) {
    pdf.line(chGstDivX, chRowsStartY - chHeaderH, chGstDivX, y);
    pdf.line(chTotalDivX, chRowsStartY - chHeaderH, chTotalDivX, y);
  }

  y += 4.5;

  // ==================== E. SIDE-BY-SIDE: NOTES + TERMS (LEFT) & TAX SUMMARY (RIGHT) ====================
  const termLines = effectiveTerms
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const hasNotes = Boolean(estimate.notes && estimate.notes.trim());
  const hasLeftPanel = hasNotes || termLines.length > 0;

  const gapMm = 4;
  const taxBoxW = hasLeftPanel ? 78 : 86;
  const taxBoxX = rightEdge - taxBoxW;
  const leftPanelW = contentWidth - taxBoxW - gapMm;

  const noteLines = hasNotes
    ? splitMixedText(estimate.notes!.trim(), leftPanelW - 6, 'normal', 7.6)
    : [];
  const wrappedTerms = termLines.flatMap((line, i) =>
    splitMixedText(`${i + 1}. ${line}`, leftPanelW - 6, 'normal', 7.5)
  );

  const notesBoxH = hasNotes ? Math.max(12, 7 + noteLines.length * 3.5) : 0;
  const termsBoxH = termLines.length > 0 ? Math.max(14, 7.5 + wrappedTerms.length * 3.5) : 0;
  const leftTotalH =
    (notesBoxH > 0 ? notesBoxH : 0) +
    (notesBoxH > 0 && termsBoxH > 0 ? 3 : 0) +
    (termsBoxH > 0 ? termsBoxH : 0);

  const taxHeaderH = 6.5;
  const taxRowH = 6.4;
  const taxGrandH = 8.8;
  const nonGrandTaxCount = breakdown.taxRows.filter((r) => !r.grand).length;
  const taxTotalH = taxHeaderH + nonGrandTaxCount * taxRowH + taxGrandH;
  const blockH = Math.max(leftTotalH, taxTotalH);

  ensureSpace(blockH + 4);
  const blockTopY = y;

  // Draw Left Panel (Remarks / Notes + Terms & Conditions) aligned cleanly alongside Tax Summary
  if (hasLeftPanel) {
    let lCursor = blockTopY;
    if (notesBoxH > 0) {
      const drawNotesH = termsBoxH === 0 ? blockH : notesBoxH;
      pdf.setFillColor(...TINT);
      pdf.setDrawColor(...BORDER);
      pdf.setLineWidth(0.26);
      pdf.rect(margin, lCursor, leftPanelW, drawNotesH, 'FD');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.setTextColor(...BODY);
      pdf.text('REMARKS / NOTES', margin + 2.8, lCursor + 4.3);
      pdf.setDrawColor(...BORDER);
      pdf.setLineWidth(0.2);
      pdf.line(margin + 2.8, lCursor + 5.5, margin + leftPanelW - 2.8, lCursor + 5.5);

      pdf.setTextColor(...BODY);
      drawMixedLines(noteLines, margin + 2.8, lCursor + 9, 'normal', 7.6, 3.5);
      lCursor += drawNotesH + 3;
    }

    if (termsBoxH > 0) {
      const drawTermsH = Math.max(termsBoxH, blockTopY + blockH - lCursor);
      pdf.setFillColor(...TINT);
      pdf.setDrawColor(...BORDER);
      pdf.setLineWidth(0.26);
      pdf.rect(margin, lCursor, leftPanelW, drawTermsH, 'FD');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.setTextColor(...BODY);
      pdf.text('TERMS & CONDITIONS', margin + 2.8, lCursor + 4.3);
      pdf.setDrawColor(...BORDER);
      pdf.setLineWidth(0.2);
      pdf.line(margin + 2.8, lCursor + 5.5, margin + leftPanelW - 2.8, lCursor + 5.5);

      pdf.setTextColor(...BODY);
      drawMixedLines(wrappedTerms, margin + 2.8, lCursor + 9, 'normal', 7.5, 3.5);
    }
  }

  // Draw Right Panel (Compact 2-col Tax Summary & Grand Total — zero empty cells)
  pdf.setFillColor(255, 255, 255);
  pdf.setDrawColor(...BORDER);
  pdf.setLineWidth(0.26);
  pdf.rect(taxBoxX, blockTopY, taxBoxW, blockH, 'FD');

  pdf.setFillColor(...SUBTLE_FILL);
  pdf.rect(taxBoxX, blockTopY, taxBoxW, taxHeaderH, 'F');
  pdf.setDrawColor(...INK);
  pdf.setLineWidth(0.45);
  pdf.line(taxBoxX, blockTopY, rightEdge, blockTopY);
  pdf.line(taxBoxX, blockTopY + taxHeaderH, rightEdge, blockTopY + taxHeaderH);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(...INK);
  pdf.text('TAX SUMMARY & TOTAL', taxBoxX + 2.8, blockTopY + 4.4);

  const taxValDivX = rightEdge - 31;
  let tCursor = blockTopY + taxHeaderH;
  const nonGrandTaxRows = breakdown.taxRows.filter((r) => !r.grand);
  const grandTaxRow = breakdown.taxRows.find((r) => r.grand);

  nonGrandTaxRows.forEach((row) => {
    if (row.dividerBefore) {
      pdf.setDrawColor(...MUTED);
      pdf.setLineWidth(0.28);
      pdf.line(taxBoxX, tCursor, rightEdge, tCursor);
    }
    const rowFontStyle = row.bold ? 'bold' : 'normal';
    const rowFontSize = row.muted ? 7.8 : 8.1;
    pdf.setTextColor(...(row.muted ? MUTED : row.bold ? INK : BODY));
    drawSingleLineMixed(row.label, taxBoxX + 2.8, tCursor + 4.3, rowFontStyle, rowFontSize, 'left');
    pdf.setFont('helvetica', rowFontStyle);
    pdf.setFontSize(rowFontSize);
    pdf.text(row.value, rightEdge - 2.6, tCursor + 4.3, { align: 'right' });

    pdf.setDrawColor(...HAIRLINE);
    pdf.setLineWidth(0.2);
    pdf.line(taxBoxX, tCursor + taxRowH, rightEdge, tCursor + taxRowH);
    pdf.setDrawColor(...BORDER);
    pdf.setLineWidth(0.2);
    pdf.line(taxValDivX, tCursor, taxValDivX, tCursor + taxRowH);
    tCursor += taxRowH;
  });

  if (grandTaxRow) {
    // Anchor Grand Total cleanly at the bottom of the Tax Summary box so both panels end perfectly flush
    const grandTopY = blockTopY + blockH - taxGrandH;
    pdf.setFillColor(226, 232, 240);
    pdf.setDrawColor(...INK);
    pdf.setLineWidth(0.45);
    pdf.rect(taxBoxX, grandTopY, taxBoxW, taxGrandH, 'FD');
    pdf.setDrawColor(...BORDER);
    pdf.setLineWidth(0.22);
    pdf.line(taxValDivX, grandTopY + 0.3, taxValDivX, grandTopY + taxGrandH - 0.3);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9.2);
    pdf.setTextColor(...INK);
    pdf.text(grandTaxRow.label, taxBoxX + 2.8, grandTopY + 5.8);
    pdf.text(grandTaxRow.value, rightEdge - 2.6, grandTopY + 5.8, { align: 'right' });
  }

  y = blockTopY + blockH + 6;

  // ==================== F. SIGNATURE SECTION ====================
  const sigBlockHeight = 24;
  ensureSpace(sigBlockHeight);
  // Keep signatures balanced directly beneath content without creating an awkward blank gulf
  const sigTopY = y + 4;
  const sigW = (contentWidth - 28) / 2;

  pdf.setDrawColor(...BODY);
  pdf.setLineWidth(0.35);
  pdf.line(margin, sigTopY + 12, margin + sigW, sigTopY + 12);
  pdf.line(rightEdge - sigW, sigTopY + 12, rightEdge, sigTopY + 12);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(...INK);
  pdf.text('Customer Signature', margin + sigW / 2, sigTopY + 16.5, { align: 'center' });
  pdf.text('Authorized Signature', rightEdge - sigW / 2, sigTopY + 16.5, { align: 'center' });

  if (companyName) {
    pdf.setTextColor(...MUTED);
    drawSingleLineMixed(`For ${companyName}`, rightEdge - sigW / 2, sigTopY + 20.5, 'normal', 7.5, 'center');
  }

  // ==================== CONSISTENT MULTI-PAGE FOOTERS ====================
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(...BORDER);
    pdf.setLineWidth(0.25);
    pdf.line(margin, pageHeight - 12.5, rightEdge, pageHeight - 12.5);

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(...MUTED);
    pdf.text(
      `Estimate: ${estimate.estimateNumber}   |   Vehicle: ${estimate.vehicleNumber}`,
      margin,
      pageHeight - 8.5
    );
    pdf.text(`Page ${p} of ${totalPages}`, rightEdge, pageHeight - 8.5, { align: 'right' });
  }

  return pdf;
}

/**
 * Generates and downloads a crisp, vector-text A4 PDF (`Estimate_<No>.pdf`)
 * directly in the browser using jsPDF — lazily embeds NotoSansDevanagari when Hindi text is present.
 */
export async function downloadEstimatePdf(
  estimate: Estimate,
  branding: EstimateBranding,
  language: 'en' | 'hi' = 'en'
): Promise<void> {
  const needsDevanagari = estimateNeedsDevanagariFont(estimate, branding, language);
  const devanagariFonts = needsDevanagari ? await loadDevanagariPdfFonts() : null;
  const pdf = createEstimatePdfDocument(estimate, branding, {
    language,
    devanagariFonts,
  });
  const safeFile = estimate.estimateNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
  pdf.save(`Estimate_${safeFile}.pdf`);
}
