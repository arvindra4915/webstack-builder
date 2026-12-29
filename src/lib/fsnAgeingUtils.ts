import { triggerXlsxDownload } from './spreadsheetWorkbook.ts';
import type {
  FsnCategory,
  FsnDateSource,
  FsnPartAgeingRecord,
  FsnSummaryMetrics,
  Language,
  Movement,
  Part,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { getIstDateIso } from './dateUtils.ts';

function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Math.abs(rounded) < 0.005 ? 0 : rounded;
}

function toIsoDateParts(year: number, month: number, day: number): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses Dates, ISO timestamps, YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, or Excel serial numbers
 * into a clean YYYY-MM-DD calendar string.
 */
export function parseFlexibleDateToIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return raw.toISOString().slice(0, 10);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 && raw <= 100000) {
    const excelEpochMs = Date.UTC(1899, 11, 30);
    const ms = excelEpochMs + Math.round(raw) * 86_400_000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }

  const str = String(raw).trim();
  if (!str) return null;

  // Numeric Excel serial passed as string
  if (/^\d{4,5}(\.\d+)?$/.test(str)) {
    const serial = Number(str);
    if (serial >= 1000 && serial <= 100000) {
      return parseFlexibleDateToIso(serial);
    }
  }

  // ISO prefix YYYY-MM-DD...
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(str);
  if (isoMatch) {
    return toIsoDateParts(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
  }

  // Indian / DMS format DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(str);
  if (dmyMatch) {
    return toIsoDateParts(
      Number(dmyMatch[3]),
      Number(dmyMatch[2]),
      Number(dmyMatch[1])
    );
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return null;
}

/**
 * Deterministic UTC calendar day difference (referenceIsoDate - olderIsoDate), clamped >= 0.
 */
export function diffDaysUtc(olderIsoDate: string, referenceIsoDate: string): number {
  const older = parseFlexibleDateToIso(olderIsoDate);
  const ref = parseFlexibleDateToIso(referenceIsoDate);
  if (!older || !ref) return 0;

  const [oy, om, od] = older.split('-').map(Number);
  const [ry, rm, rd] = ref.split('-').map(Number);
  const olderMs = Date.UTC(oy, om - 1, od);
  const refMs = Date.UTC(ry, rm - 1, rd);
  const diff = Math.floor((refMs - olderMs) / 86_400_000);
  return Math.max(0, diff);
}

/**
 * Classifies Days Idle into dealership-standard FSN buckets:
 * - Fast-Moving (F): 0-30 days
 * - Normal / Moderate (N): 31-90 days
 * - Slow-Moving (S): 91-180 days
 * - Non-Moving / Dead Stock (D): > 180 days (Critical Dead sub-tag if > 365 days)
 */
export function classifyDaysIdle(daysIdle: number): {
  category: FsnCategory;
  isCriticalDead: boolean;
} {
  const safeDays = Math.max(0, Math.floor(Number.isFinite(daysIdle) ? daysIdle : 0));
  if (safeDays <= 30) {
    return { category: 'FAST', isCriticalDead: false };
  }
  if (safeDays <= 90) {
    return { category: 'NORMAL', isCriticalDead: false };
  }
  if (safeDays <= 180) {
    return { category: 'SLOW', isCriticalDead: false };
  }
  return {
    category: 'DEAD',
    isCriticalDead: safeDays > 365,
  };
}

function pickLatestDate(dates: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const raw of dates) {
    const iso = parseFlexibleDateToIso(raw);
    if (!iso) continue;
    if (!best || iso > best) {
      best = iso;
    }
  }
  return best;
}

function resolveVehicleEntryUnitPrice(entry: VehicleRegisterEntry): number {
  const qty = Math.max(1, Number(entry.quantity) || 1);
  const candidates = [entry.paidPrice, entry.warrantyPrice, entry.amcPrice, entry.fmsPrice];
  for (const val of candidates) {
    const n = Number(val) || 0;
    if (n > 0) return roundCurrency(n / qty);
  }
  return 0;
}

export function computePartFsnAgeing(params: {
  parts: readonly Part[];
  balances: readonly StockBalance[];
  movements: readonly Movement[];
  vehicleEntries?: readonly VehicleRegisterEntry[];
  referenceDate?: Date | string;
}): FsnPartAgeingRecord[] {
  const {
    parts,
    balances,
    movements,
    vehicleEntries = [],
    referenceDate = new Date(),
  } = params;

  const refIso =
    (params.referenceDate !== undefined
      ? parseFlexibleDateToIso(referenceDate)
      : null) ?? getIstDateIso();

  const balancesByPart = new Map<string, StockBalance[]>();
  for (const bal of balances) {
    const arr = balancesByPart.get(bal.partId);
    if (arr) arr.push(bal);
    else balancesByPart.set(bal.partId, [bal]);
  }

  const latestOutDateByPart = new Map<string, string>();
  const latestInDateByPart = new Map<string, string>();
  for (const m of movements) {
    const iso = parseFlexibleDateToIso(m.createdAt);
    if (!iso) continue;
    if (m.type === 'OUT') {
      const prev = latestOutDateByPart.get(m.partId);
      if (!prev || iso > prev) latestOutDateByPart.set(m.partId, iso);
    } else if (m.type === 'IN' || m.type === 'IMPORT' || m.type === 'TRANSFER_IN') {
      const prev = latestInDateByPart.get(m.partId);
      if (!prev || iso > prev) latestInDateByPart.set(m.partId, iso);
    }
  }

  const latestVehicleOutByPart = new Map<string, string>();
  const fallbackPriceByPart = new Map<string, { date: string; price: number }>();
  for (const v of vehicleEntries) {
    const iso = pickLatestDate([v.date, v.createdAt]);
    if (iso) {
      const prev = latestVehicleOutByPart.get(v.partId);
      if (!prev || iso > prev) latestVehicleOutByPart.set(v.partId, iso);
    }
    const unitRate = resolveVehicleEntryUnitPrice(v);
    if (unitRate > 0) {
      const vDate = iso ?? '';
      const existing = fallbackPriceByPart.get(v.partId);
      if (!existing || vDate >= existing.date) {
        fallbackPriceByPart.set(v.partId, { date: vDate, price: unitRate });
      }
    }
  }

  const records: FsnPartAgeingRecord[] = [];

  for (const part of parts) {
    const partBalances = balancesByPart.get(part.id) ?? [];
    const totalStock = roundCurrency(
      partBalances.reduce((sum, b) => sum + Math.max(0, Number(b.currentBalance) || 0), 0)
    );

    const rackLocations =
      partBalances.length === 0
        ? '—'
        : [...partBalances]
            .sort((a, b) =>
              a.rackCode.localeCompare(b.rackCode, undefined, { numeric: true, sensitivity: 'base' })
            )
            .map((b) => `${b.rackCode} (${b.currentBalance})`)
            .join(', ');

    const unitPrice = roundCurrency(
      Math.max(
        0,
        Number(part.unitPrice ?? part.sellingRate ?? fallbackPriceByPart.get(part.id)?.price ?? 0) ||
          0
      )
    );
    const blockedValue = roundCurrency(totalStock * unitPrice);

    const importedOutIso = parseFlexibleDateToIso(part.lastIssuedDate);
    const movementOutIso = pickLatestDate([
      latestOutDateByPart.get(part.id),
      latestVehicleOutByPart.get(part.id),
    ]);
    const effectiveOutIso = pickLatestDate([importedOutIso, movementOutIso]);

    let lastIssuedDateIso: string;
    let neverIssued = false;
    let dateSource: FsnDateSource;

    if (effectiveOutIso) {
      lastIssuedDateIso = effectiveOutIso;
      dateSource =
        importedOutIso && (!movementOutIso || importedOutIso >= movementOutIso)
          ? 'IMPORTED_DATE'
          : 'OUT_MOVEMENT';
    } else {
      neverIssued = true;
      const inIso = latestInDateByPart.get(part.id) ?? null;
      const createdIso = pickLatestDate([part.createdAt, part.updatedAt]);
      if (inIso && (!createdIso || inIso >= createdIso)) {
        lastIssuedDateIso = inIso;
        dateSource = 'FALLBACK_IN';
      } else if (createdIso) {
        lastIssuedDateIso = createdIso;
        dateSource = 'FALLBACK_CREATED';
      } else {
        lastIssuedDateIso = refIso;
        dateSource = 'FALLBACK_CREATED';
      }
    }

    const daysIdle = diffDaysUtc(lastIssuedDateIso, refIso);
    const { category, isCriticalDead } = classifyDaysIdle(daysIdle);

    records.push({
      partId: part.id,
      partNumber: part.partNumber,
      description: part.description,
      category: part.category || '',
      unit: part.unit || 'PCS',
      totalStock,
      unitPrice,
      blockedValue,
      rackLocations,
      lastIssuedDateIso,
      neverIssued,
      dateSource,
      daysIdle,
      fsnCategory: category,
      isCriticalDead,
    });
  }

  records.sort((a, b) => {
    if (b.daysIdle !== a.daysIdle) return b.daysIdle - a.daysIdle;
    if (b.blockedValue !== a.blockedValue) return b.blockedValue - a.blockedValue;
    return a.partNumber.localeCompare(b.partNumber, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  return records;
}

export function buildFsnSummaryMetrics(
  records: readonly FsnPartAgeingRecord[]
): FsnSummaryMetrics {
  let fastCount = 0;
  let fastBlockedValue = 0;
  let normalCount = 0;
  let normalBlockedValue = 0;
  let slowCount = 0;
  let slowBlockedValue = 0;
  let deadCount = 0;
  let deadBlockedValue = 0;
  let criticalDeadCount = 0;
  let criticalDeadBlockedValue = 0;
  let totalBlockedValue = 0;

  for (const r of records) {
    totalBlockedValue += r.blockedValue;
    if (r.fsnCategory === 'FAST') {
      fastCount += 1;
      fastBlockedValue += r.blockedValue;
    } else if (r.fsnCategory === 'NORMAL') {
      normalCount += 1;
      normalBlockedValue += r.blockedValue;
    } else if (r.fsnCategory === 'SLOW') {
      slowCount += 1;
      slowBlockedValue += r.blockedValue;
    } else {
      deadCount += 1;
      deadBlockedValue += r.blockedValue;
      if (r.isCriticalDead) {
        criticalDeadCount += 1;
        criticalDeadBlockedValue += r.blockedValue;
      }
    }
  }

  return {
    totalParts: records.length,
    fastCount,
    fastBlockedValue: roundCurrency(fastBlockedValue),
    normalCount,
    normalBlockedValue: roundCurrency(normalBlockedValue),
    slowCount,
    slowBlockedValue: roundCurrency(slowBlockedValue),
    deadCount,
    deadBlockedValue: roundCurrency(deadBlockedValue),
    criticalDeadCount,
    criticalDeadBlockedValue: roundCurrency(criticalDeadBlockedValue),
    slowAndDeadCount: slowCount + deadCount,
    totalBlockedValue: roundCurrency(totalBlockedValue),
  };
}

export function getFsnCategoryExportLabel(
  category: FsnCategory,
  isCriticalDead: boolean,
  language: Language
): string {
  const isHi = language === 'hi';
  if (category === 'FAST') return isHi ? 'तेज़ खपत (0-30 दिन)' : 'Fast-Moving (0-30d)';
  if (category === 'NORMAL') return isHi ? 'सामान्य खपत (31-90 दिन)' : 'Normal / Moderate (31-90d)';
  if (category === 'SLOW') return isHi ? 'धीमी खपत (91-180 दिन)' : 'Slow-Moving (91-180d)';
  if (isCriticalDead) {
    return isHi ? 'मृत स्टॉक (365+ दिन अत्यंत मृत)' : 'Dead Stock (365+ Days Critical Dead)';
  }
  return isHi ? 'मृत स्टॉक (180+ दिन)' : 'Non-Moving / Dead Stock (>180d)';
}

export const DEAD_STOCK_EXCEL_COLUMNS_EN = [
  'Sr No',
  'Part Number',
  'Description',
  'FSN Category',
  'Days Idle',
  'Last Issue Date',
  'Current Stock',
  'Unit Price',
  'Blocked Value',
  'Rack Locations',
] as const;

export const DEAD_STOCK_EXCEL_COLUMNS_HI = [
  'क्र. सं.',
  'पार्ट नंबर',
  'पार्ट विवरण',
  'FSN श्रेणी',
  'निष्क्रिय दिन',
  'अंतिम जारी तिथि',
  'वर्तमान स्टॉक',
  'इकाई मूल्य (₹)',
  'अवरुद्ध मूल्य (₹)',
  'रैक स्थान',
] as const;

export function buildDeadStockExcelRows(params: {
  records: readonly FsnPartAgeingRecord[];
  language?: Language;
}): {
  headers: readonly string[];
  rows: Array<Record<string, string | number>>;
  sheetName: string;
} {
  const { records, language = 'en' } = params;
  const isHi = language === 'hi';
  const headers = isHi ? DEAD_STOCK_EXCEL_COLUMNS_HI : DEAD_STOCK_EXCEL_COLUMNS_EN;

  const rows: Array<Record<string, string | number>> = records.map(
    (item, idx): Record<string, string | number> => {
      const catLabel = getFsnCategoryExportLabel(
        item.fsnCategory,
        item.isCriticalDead,
        language
      );
      const lastIssueText = item.neverIssued
        ? `${item.lastIssuedDateIso} (${isHi ? 'कभी जारी नहीं' : 'Never Issued'})`
        : item.lastIssuedDateIso;

      if (isHi) {
        return {
          'क्र. सं.': idx + 1,
          'पार्ट नंबर': sanitizeSpreadsheetCell(item.partNumber),
          'पार्ट विवरण': sanitizeSpreadsheetCell(item.description),
          'FSN श्रेणी': catLabel,
          'निष्क्रिय दिन': item.daysIdle,
          'अंतिम जारी तिथि': lastIssueText,
          'वर्तमान स्टॉक': item.totalStock,
          'इकाई मूल्य (₹)': item.unitPrice,
          'अवरुद्ध मूल्य (₹)': item.blockedValue,
          'रैक स्थान': sanitizeSpreadsheetCell(item.rackLocations || '—'),
        };
      }

      return {
        'Sr No': idx + 1,
        'Part Number': sanitizeSpreadsheetCell(item.partNumber),
        Description: sanitizeSpreadsheetCell(item.description),
        'FSN Category': catLabel,
        'Days Idle': item.daysIdle,
        'Last Issue Date': lastIssueText,
        'Current Stock': item.totalStock,
        'Unit Price': item.unitPrice,
        'Blocked Value': item.blockedValue,
        'Rack Locations': sanitizeSpreadsheetCell(item.rackLocations || '—'),
      };
    }
  );

  return {
    headers,
    rows,
    sheetName: isHi ? 'धीमा व मृत स्टॉक रिपोर्ट' : 'Slow & Dead Stock',
  };
}

export function exportDeadStockReportToExcel(params: {
  records: readonly FsnPartAgeingRecord[];
  language?: Language;
  exportDate?: string;
}): string {
  const { records, language = 'en', exportDate } = params;
  const safeDate = (exportDate || getIstDateIso()).replace(
    /[^0-9-]/g,
    ''
  );
  const filename = `RackStock_Dead_Stock_Report_${safeDate}.xlsx`;
  const payload = buildDeadStockExcelRows({ records, language });

  triggerXlsxDownload(
    [
      {
        name: payload.sheetName,
        headers: payload.headers,
        rows: payload.rows,
        colWidths: [8, 20, 34, 28, 12, 24, 14, 14, 16, 26],
      },
    ],
    filename
  );
  return filename;
}
