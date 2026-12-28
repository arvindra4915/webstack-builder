import {
  readSpreadsheetMatrixFromBuffer,
  triggerXlsxDownload,
  type WorkbookSheetSpec,
} from './spreadsheetWorkbook.ts';
import type {
  ExcelImportRow,
  ExcelReconciliationItem,
  LubricantDrum,
  Movement,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { computeStockStatus, findBalanceForPartAndRack } from './inventoryService.ts';
import {
  parseStrictNonNegativeNumber,
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeSpreadsheetInputCell,
} from './inputSanitizer.ts';
import {
  formatAlternatePartNos,
  normalizePartCode,
  parseAlternatePartNosInput,
  sanitizeCompatibleModels,
} from './partLinkingUtils.ts';
import { parseFlexibleDateToIso } from './fsnAgeingUtils.ts';

export const EXCEL_EXPORT_COLUMNS = [
  'Part Number',
  'Part Description',
  'Rack Number',
  'Total IN',
  'Total OUT',
  'Current Balance',
  'Minimum Stock',
  'Stock Status',
] as const;

export const MAX_EXCEL_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_EXCEL_IMPORT_ROWS = 10_000;

const PART_NUMBER_HEADERS = ['Part Number', 'PartNo', 'SKU', 'Part'];
const RACK_CODE_HEADERS = ['Rack Number', 'Rack', 'Rack Code', 'RackNo'];
const BALANCE_HEADERS = [
  'Current Balance',
  'Balance',
  'Stock',
  'Opening Quantity',
  'Quantity',
  'Qty',
];

function normalizeHeaderName(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

/**
 * Strictly validates that an uploaded spreadsheet contains the required column headers
 * before any rows are parsed or reconciled against live inventory.
 */
export function validateExcelHeaders(rawHeaders: string[]): {
  valid: boolean;
  missingColumns: string[];
} {
  const normalized = new Set(rawHeaders.map(normalizeHeaderName).filter(Boolean));
  const hasPart = PART_NUMBER_HEADERS.some((h) => normalized.has(normalizeHeaderName(h)));
  const hasRack = RACK_CODE_HEADERS.some((h) => normalized.has(normalizeHeaderName(h)));
  const hasBalance = BALANCE_HEADERS.some((h) => normalized.has(normalizeHeaderName(h)));

  const missingColumns: string[] = [];
  if (!hasPart) missingColumns.push('Part Number');
  if (!hasRack) missingColumns.push('Rack Number');
  if (!hasBalance) missingColumns.push('Current Balance / Quantity');

  return {
    valid: missingColumns.length === 0,
    missingColumns,
  };
}

function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function statusToExportText(balance: number, minStock: number): string {
  const status = computeStockStatus(balance, minStock);
  if (status === 'out_of_stock') return 'Out of Stock';
  if (status === 'low_stock') return 'Low Stock';
  return 'In Stock';
}

function roundExportQty(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function getExportableOilDrums(lubricantDrums: readonly LubricantDrum[]): LubricantDrum[] {
  return [...lubricantDrums]
    .filter((d) => d.status === 'ACTIVE' || (Number(d.remainingLitres) || 0) > 0)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
      const byRack = (a.rackLocation || '').localeCompare(b.rackLocation || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (byRack !== 0) return byRack;
      return (a.containerId || '').localeCompare(b.containerId || '');
    });
}

function buildOilInventoryRows(
  lubricantDrums: readonly LubricantDrum[],
  partMap: ReadonlyMap<string, Part>
) {
  return getExportableOilDrums(lubricantDrums).map((d) => {
    const remaining = roundExportQty(Math.max(0, Number(d.remainingLitres) || 0));
    const capacity = roundExportQty(Math.max(0, Number(d.capacityLitres) || 0));
    const issued = roundExportQty(Math.max(0, Number(d.totalIssuedLitres) || 0));
    const totalIn = roundExportQty(Math.max(capacity, remaining + issued));
    const linkedMin = d.partId ? partMap.get(d.partId)?.partMinStock : undefined;
    const minStock =
      linkedMin && linkedMin > 0
        ? roundExportQty(linkedMin)
        : roundExportQty(Math.max(0, capacity * 0.1));
    const unitLabel = d.unitLabel || 'LTR';
    const partCode = (d.partNumber || d.containerId || 'OIL').trim();
    const desc = `${d.oilGrade || 'Lubricant Oil'} (${d.containerId}, ${unitLabel})`;
    return {
      partNumber: partCode,
      description: desc,
      rackCode: d.rackLocation || 'OIL-BAY-1',
      totalIn,
      totalOut: issued,
      currentBalance: remaining,
      minStock,
      rate: Math.max(0, Number(d.unitRate) || 0),
      stockStatus: statusToExportText(remaining, minStock),
    };
  });
}

export function exportInventoryToExcel(
  balances: StockBalance[],
  parts: Part[],
  filename = 'rackstock-inventory.xlsx',
  lubricantDrums: readonly LubricantDrum[] = []
): void {
  const partMap = new Map(parts.map((p) => [p.id, p]));

  const partRows = balances.map((b) => {
    const part = partMap.get(b.partId);
    const effectiveMin =
      b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
    const totalIn = roundExportQty(b.totalIn);
    const totalOut = roundExportQty(b.totalOut);
    const currentBalance = roundExportQty(b.currentBalance);
    const minStock = roundExportQty(effectiveMin);

    return {
      'Part Number': sanitizeSpreadsheetCell(b.partNumber),
      'Part Description': sanitizeSpreadsheetCell(b.partDescription),
      'Rack Number': sanitizeSpreadsheetCell(b.rackCode),
      'Total IN': totalIn,
      'Total OUT': totalOut,
      'Current Balance': currentBalance,
      'Minimum Stock': minStock,
      'Stock Status': statusToExportText(currentBalance, minStock),
    };
  });

  const oilRows = buildOilInventoryRows(lubricantDrums, partMap).map((o) => ({
    'Part Number': sanitizeSpreadsheetCell(o.partNumber),
    'Part Description': sanitizeSpreadsheetCell(o.description),
    'Rack Number': sanitizeSpreadsheetCell(o.rackCode),
    'Total IN': o.totalIn,
    'Total OUT': o.totalOut,
    'Current Balance': o.currentBalance,
    'Minimum Stock': o.minStock,
    'Stock Status': o.stockStatus,
  }));

  triggerXlsxDownload(
    [
      {
        name: 'RackStock Inventory',
        headers: EXCEL_EXPORT_COLUMNS,
        rows: [...partRows, ...oilRows],
        colWidths: [18, 34, 14, 12, 12, 16, 15, 14],
      },
    ],
    filename
  );
}

export function downloadExcelImportTemplate(): void {
  const sampleRows = [
    {
      'Part Number': 'BRG-6205-2RS',
      'Part Description': 'Deep Groove Ball Bearing 25x52x15mm',
      'Rack Number': 'A1',
      'Total IN': 20,
      'Total OUT': 4,
      'Current Balance': 16,
      'Minimum Stock': 5,
      'Stock Status': 'In Stock',
      Barcode: '8901000620501',
      Category: 'Bearings',
      Unit: 'PCS',
    },
    {
      'Part Number': 'BRG-6205-2RS',
      'Part Description': 'Deep Groove Ball Bearing 25x52x15mm',
      'Rack Number': 'B2',
      'Total IN': 10,
      'Total OUT': 0,
      'Current Balance': 10,
      'Minimum Stock': 3,
      'Stock Status': 'In Stock',
      Barcode: '8901000620501',
      Category: 'Bearings',
      Unit: 'PCS',
    },
  ];
  triggerXlsxDownload(
    [
      {
        name: 'Import Template',
        rows: sampleRows,
        colWidths: [18, 32, 14, 12, 12, 16, 15, 14, 18, 14, 10],
      },
    ],
    'rackstock-import-template.xlsx'
  );
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function getColumnValue(
  raw: Record<string, unknown>,
  candidates: string[]
): string {
  const normalizedEntries: Array<readonly [string, unknown]> = [];
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    normalizedEntries.push([normalizeHeaderName(key), raw[key]] as const);
  }

  for (const candidate of candidates) {
    const target = normalizeHeaderName(candidate);
    const hit = normalizedEntries.find(([k]) => k === target);
    if (hit && hit[1] !== undefined && hit[1] !== null) {
      return String(hit[1]).trim();
    }
  }
  return '';
}

export async function parseExcelFile(
  file: File,
  language: 'en' | 'hi' = 'en'
): Promise<ExcelImportRow[]> {
  const isHi = language === 'hi';
  if (file.size === 0) {
    throw new Error(isHi ? 'अपलोड की गई स्प्रेडशीट खाली है।' : 'The uploaded spreadsheet is empty.');
  }
  if (file.size > MAX_EXCEL_FILE_BYTES) {
    throw new Error(
      isHi
        ? 'स्प्रेडशीट फ़ाइल 10 MB सुरक्षा सीमा से अधिक है।'
        : 'Spreadsheet file exceeds the 10 MB safety limit.'
    );
  }

  const fileName = (file.name || '').toLowerCase();
  const isValidExt =
    fileName.endsWith('.xlsx') ||
    fileName.endsWith('.xls') ||
    fileName.endsWith('.csv') ||
    fileName.endsWith('.txt');

  if (!isValidExt && file.size > 0) {
    const mime = (file.type || '').toLowerCase();
    const isSpreadsheetMime =
      mime.includes('sheet') ||
      mime.includes('excel') ||
      mime.includes('csv') ||
      mime.includes('text') ||
      mime.includes('octet-stream');
    if (!isSpreadsheetMime) {
      throw new Error(
        isHi
          ? 'असमर्थित फ़ाइल प्रकार। कृपया मान्य .xlsx, .xls, या .csv फ़ाइल अपलोड करें।'
          : 'Unsupported file type. Please upload a valid .xlsx, .xls, or .csv file.'
      );
    }
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new Error(
      isHi
        ? 'फ़ाइल पढ़ी नहीं जा सकी। कृपया फ़ाइल पुनः चुनें।'
        : 'Could not read file. Please try selecting the file again.'
    );
  }

  const matrix = await readSpreadsheetMatrixFromBuffer(buffer, file.name || '', language);
  if (matrix.length === 0) {
    throw new Error(
      isHi ? 'अपलोड की गई स्प्रेडशीट में कोई वर्कशीट नहीं है।' : 'The uploaded spreadsheet contains no worksheets.'
    );
  }

  const firstRowHeaders = Array.isArray(matrix[0])
    ? matrix[0].map((cell) => sanitizeSpreadsheetInputCell(cell, 80))
    : [];

  if (firstRowHeaders.filter(Boolean).length === 0) {
    throw new Error(
      isHi ? 'स्प्रेडशीट में मान्य हेडर पंक्ति मौजूद नहीं है।' : 'Spreadsheet is missing a valid header row.'
    );
  }

  const headerCheck = validateExcelHeaders(firstRowHeaders);
  if (!headerCheck.valid) {
    throw new Error(
      isHi
        ? `अमान्य स्प्रेडशीट कॉलम। आवश्यक हेडर अनुपलब्ध हैं: ${headerCheck.missingColumns.join(', ')}। अपेक्षित प्रारूप के लिए आयात टेम्पलेट डाउनलोड करें।`
        : `Invalid spreadsheet columns. Missing required header(s): ${headerCheck.missingColumns.join(', ')}. Download the import template for the expected format.`
    );
  }

  const dataRows = matrix.slice(1);
  if (dataRows.length === 0) {
    throw new Error(
      isHi ? 'स्प्रेडशीट में हेडर हैं लेकिन डेटा पंक्तियाँ नहीं हैं।' : 'The spreadsheet contains headers but no data rows.'
    );
  }
  if (dataRows.length > MAX_EXCEL_IMPORT_ROWS) {
    throw new Error(
      isHi
        ? `स्प्रेडशीट ${MAX_EXCEL_IMPORT_ROWS.toLocaleString()} पंक्तियों की अधिकतम सीमा से अधिक है।`
        : `Spreadsheet exceeds maximum limit of ${MAX_EXCEL_IMPORT_ROWS.toLocaleString()} rows.`
    );
  }

  const jsonRows: Array<Record<string, unknown>> = dataRows.map((rowArr) => {
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (let c = 0; c < firstRowHeaders.length; c++) {
      const headerKey = firstRowHeaders[c];
      if (!headerKey || FORBIDDEN_PROTO_KEYS.has(headerKey)) continue;
      const val = Array.isArray(rowArr) ? rowArr[c] : '';
      obj[headerKey] = val === null || val === undefined ? '' : val;
    }
    return obj;
  });

  return jsonRows.map((raw, idx) => {
    const partNumber = sanitizePartNumber(
      sanitizeSpreadsheetInputCell(getColumnValue(raw, PART_NUMBER_HEADERS), 80)
    );
    const partDescription = sanitizeSpreadsheetInputCell(
      getColumnValue(raw, ['Part Description', 'Description', 'Part Name', 'Name']),
      240
    );
    const rackCode = sanitizeRackCode(
      sanitizeSpreadsheetInputCell(getColumnValue(raw, RACK_CODE_HEADERS), 40)
    );
    const balanceStr = getColumnValue(raw, BALANCE_HEADERS);
    const minStr = getColumnValue(raw, [
      'Minimum Stock',
      'Min Stock',
      'Min',
      'Reorder Level',
    ]);
    const barcode = sanitizeSpreadsheetInputCell(
      getColumnValue(raw, ['Barcode', 'Bar Code', 'EAN', 'QR']),
      160
    );
    const category = sanitizeSpreadsheetInputCell(
      getColumnValue(raw, ['Category', 'Group']),
      80
    );
    const unit =
      sanitizeSpreadsheetInputCell(getColumnValue(raw, ['Unit', 'UOM']), 24) || 'PCS';
    const supersededBy = normalizePartCode(
      sanitizeSpreadsheetInputCell(
        getColumnValue(raw, [
          'Superseded By',
          'SupersededBy',
          'New Part No',
          'Replacement Part No',
          'Replacement Part',
        ]),
        80
      )
    );
    const replacesPartNo = normalizePartCode(
      sanitizeSpreadsheetInputCell(
        getColumnValue(raw, [
          'Replaces Part No',
          'ReplacesPartNo',
          'Old Part No',
          'Replaces',
        ]),
        80
      )
    );
    const alternatePartNos = parseAlternatePartNosInput(
      sanitizeSpreadsheetInputCell(
        getColumnValue(raw, [
          'Alternate Parts',
          'Alternate Part Nos',
          'AlternatePartNos',
          'Cross Part Nos',
          'Cross Ref',
          'Alternates',
        ]),
        300
      ),
      partNumber
    );
    const compatibleModels = sanitizeCompatibleModels(
      sanitizeSpreadsheetInputCell(
        getColumnValue(raw, [
          'Compatible Models',
          'Compatible Vehicle Models',
          'CompatibleModels',
          'Vehicle Models',
          'Models',
        ]),
        300
      )
    );

    const unitPriceRaw = getColumnValue(raw, [
      'Unit Price',
      'UnitPrice',
      'Rate',
      'Selling Rate',
      'Price',
      'MRP',
    ]);
    const parsedUnitPrice = unitPriceRaw
      ? parseStrictNonNegativeNumber(unitPriceRaw, { allowEmptyAsZero: true })
      : undefined;
    const rawLastIssued = getColumnValue(raw, [
      'Last Issued Date',
      'LastIssuedDate',
      'Last Issue Date',
      'LastIssueDate',
      'Last Outward Date',
      'LastOutwardDate',
      'Last Sold Date',
    ]);
    const lastIssuedDate = rawLastIssued ? parseFlexibleDateToIso(rawLastIssued) ?? undefined : undefined;

    const parsedBalance = parseStrictNonNegativeNumber(balanceStr, { allowEmptyAsZero: false });
    const parsedMin = parseStrictNonNegativeNumber(minStr, { allowEmptyAsZero: true });

    return {
      rowIndex: idx + 2,
      partNumber,
      partDescription,
      barcode,
      category,
      unit,
      rackCode,
      targetBalance: parsedBalance === null ? Number.NaN : parsedBalance,
      minStock: parsedMin === null ? Number.NaN : parsedMin,
      unitPrice: parsedUnitPrice !== null && parsedUnitPrice !== undefined ? parsedUnitPrice : undefined,
      lastIssuedDate,
      supersededBy,
      replacesPartNo,
      alternatePartNos,
      compatibleModels,
    };
  });
}

export function buildReconciliationPreview(
  rows: ExcelImportRow[],
  parts: Part[],
  racks: Rack[],
  balances: StockBalance[],
  language: 'en' | 'hi' = 'en'
): ExcelReconciliationItem[] {
  const isHi = language === 'hi';
  const partMap = new Map(parts.map((p) => [p.partNumber.trim().toUpperCase(), p]));
  const rackMap = new Map(racks.map((r) => [r.code.trim().toUpperCase(), r]));
  const seenKeys = new Set<string>();

  return rows.map((row) => {
    if (!row.partNumber) {
      return {
        row,
        action: 'invalid',
        existingBalance: null,
        existingMinStock: null,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
        errorReason: isHi ? 'पार्ट नंबर अनुपलब्ध है' : 'Missing Part Number',
      };
    }
    if (!row.rackCode) {
      return {
        row,
        action: 'invalid',
        existingBalance: null,
        existingMinStock: null,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
        errorReason: isHi ? 'रैक नंबर अनुपलब्ध है' : 'Missing Rack Number',
      };
    }
    if (Number.isNaN(row.targetBalance) || row.targetBalance < 0) {
      return {
        row,
        action: 'invalid',
        existingBalance: null,
        existingMinStock: null,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
        errorReason: isHi ? 'अमान्य वर्तमान शेष (>= 0 होना चाहिए)' : 'Invalid Current Balance (must be >= 0)',
      };
    }
    if (Number.isNaN(row.minStock) || row.minStock < 0) {
      return {
        row,
        action: 'invalid',
        existingBalance: null,
        existingMinStock: null,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
        errorReason: isHi ? 'अमान्य न्यूनतम स्टॉक (>= 0 होना चाहिए)' : 'Invalid Minimum Stock (must be >= 0)',
      };
    }

    const dedupeKey = `${row.partNumber.toUpperCase()}::${row.rackCode}`;
    if (seenKeys.has(dedupeKey)) {
      return {
        row,
        action: 'invalid',
        existingBalance: null,
        existingMinStock: null,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
        errorReason: isHi ? 'फ़ाइल में डुप्लिकेट पार्ट + रैक नंबर पंक्ति' : 'Duplicate Part + Rack Number row in file',
      };
    }
    seenKeys.add(dedupeKey);

    const existingPart = partMap.get(row.partNumber.toUpperCase());
    const existingRack = rackMap.get(row.rackCode);
    const existingBal =
      existingPart && existingRack
        ? findBalanceForPartAndRack(balances, existingPart.id, existingRack.id)
        : null;

    if (!existingBal) {
      return {
        row,
        action: 'create_new',
        existingBalance: null,
        existingMinStock: null,
        delta: row.targetBalance,
        willCreatePart: !existingPart,
        willCreateRack: !existingRack,
      };
    }

    const delta = row.targetBalance - existingBal.currentBalance;
    const minChanged = row.minStock !== existingBal.rackMinStock;
    const linkingChanged =
      existingPart != null &&
      ((Boolean(row.supersededBy) &&
        row.supersededBy !== normalizePartCode(existingPart.supersededBy ?? '')) ||
        (Boolean(row.replacesPartNo) &&
          row.replacesPartNo !== normalizePartCode(existingPart.replacesPartNo ?? '')) ||
        (Boolean(row.alternatePartNos?.length) &&
          formatAlternatePartNos(row.alternatePartNos) !==
            formatAlternatePartNos(existingPart.alternatePartNos)) ||
        (Boolean(row.compatibleModels) &&
          row.compatibleModels !== sanitizeCompatibleModels(existingPart.compatibleModels ?? '')) ||
        (row.unitPrice !== undefined &&
          row.unitPrice > 0 &&
          row.unitPrice !== (Number(existingPart.unitPrice ?? 0) || 0)) ||
        (Boolean(row.lastIssuedDate) &&
          row.lastIssuedDate !== (existingPart.lastIssuedDate ?? '')));

    if (delta > 0) {
      return {
        row,
        action: 'increase',
        existingBalance: existingBal.currentBalance,
        existingMinStock: existingBal.rackMinStock,
        delta,
        willCreatePart: false,
        willCreateRack: false,
      };
    }
    if (delta < 0) {
      return {
        row,
        action: 'decrease',
        existingBalance: existingBal.currentBalance,
        existingMinStock: existingBal.rackMinStock,
        delta,
        willCreatePart: false,
        willCreateRack: false,
      };
    }
    if (minChanged || linkingChanged) {
      return {
        row,
        action: 'min_only',
        existingBalance: existingBal.currentBalance,
        existingMinStock: existingBal.rackMinStock,
        delta: 0,
        willCreatePart: false,
        willCreateRack: false,
      };
    }

    return {
      row,
      action: 'unchanged',
      existingBalance: existingBal.currentBalance,
      existingMinStock: existingBal.rackMinStock,
      delta: 0,
      willCreatePart: false,
      willCreateRack: false,
    };
  });
}

export const VEHICLE_REGISTER_EXPORT_COLUMNS = [
  'Date',
  'Vehicle Number',
  'Part Number',
  'Description',
  'Quantity',
  'Job Card Number',
  'FLOOR / OTC',
  'Paid',
  'Warranty',
  'AMC',
  'FMS',
] as const;

export function exportVehicleRegisterToExcel(
  entries: VehicleRegisterEntry[],
  filename = 'Vehicle_Register_Report.xlsx'
): void {
  const rows = entries.map((e) => ({
    'Date': sanitizeSpreadsheetCell(e.date),
    'Vehicle Number': sanitizeSpreadsheetCell(e.vehicleNumber),
    'Part Number': sanitizeSpreadsheetCell(e.partNumber),
    'Description': sanitizeSpreadsheetCell(e.description),
    'Quantity': e.quantity,
    'Job Card Number': sanitizeSpreadsheetCell(e.jobCardNumber),
    'FLOOR / OTC': e.issueType ?? '',
    'Paid': e.paidPrice > 0 ? e.paidPrice : '',
    'Warranty': e.warrantyPrice > 0 ? e.warrantyPrice : '',
    'AMC': e.amcPrice > 0 ? e.amcPrice : '',
    'FMS': e.fmsPrice > 0 ? e.fmsPrice : '',
  }));

  triggerXlsxDownload(
    [
      {
        name: 'Vehicle Register',
        headers: VEHICLE_REGISTER_EXPORT_COLUMNS,
        rows,
        colWidths: [14, 16, 16, 32, 10, 16, 13, 12, 12, 12, 12],
      },
    ],
    filename
  );
}

export interface ReportsWorkbookInput {
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  lubricantDrums?: LubricantDrum[];
}

/**
 * Exports a comprehensive multi-sheet Excel report workbook (Summary & Valuation, Low Stock,
 * Rack Utilization, Movement Summary, Lubricant Drums, and Full Inventory Stock) (RS-09).
 */
export function exportReportsWorkbookToExcel(
  input: ReportsWorkbookInput,
  filename = 'rackstock-report.xlsx'
): void {
  const { parts, racks, balances, movements, lubricantDrums = [] } = input;
  const partMap = new Map(parts.map((p) => [p.id, p]));
  const sheets: WorkbookSheetSpec[] = [];

  // Compute movement totals & stock valuation
  let totalIn = 0;
  let totalOut = 0;
  let transfers = 0;
  let adjustments = 0;
  for (const m of movements) {
    if (m.type === 'IN') totalIn += Math.abs(m.quantity);
    else if (m.type === 'OUT') totalOut += Math.abs(m.quantity);
    else if (m.type === 'TRANSFER_OUT') transfers += Math.abs(m.quantity);
    else if (m.type === 'ADJUSTMENT') adjustments += 1;
  }

  let totalUnits = 0;
  let totalPartsStockValue = 0;
  let outOfStockCount = 0;
  let lowStockCount = 0;
  const totalsByPart = new Map<string, number>();

  const lowStockSheetRows: Array<Record<string, string | number>> = [];
  for (const b of balances) {
    totalUnits += b.currentBalance;
    totalsByPart.set(b.partId, (totalsByPart.get(b.partId) ?? 0) + b.currentBalance);
    const part = partMap.get(b.partId);
    const rate = Number(part?.unitPrice ?? part?.sellingRate ?? 0) || 0;
    totalPartsStockValue += b.currentBalance * rate;
    const effMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
    const st = computeStockStatus(b.currentBalance, effMin);
    if (st === 'out_of_stock') outOfStockCount += 1;
    else if (st === 'low_stock') lowStockCount += 1;

    if (st === 'out_of_stock' || st === 'low_stock') {
      lowStockSheetRows.push({
        Scope: 'Rack',
        'Part Number': sanitizeSpreadsheetCell(b.partNumber),
        'Part Description': sanitizeSpreadsheetCell(b.partDescription),
        'Rack / Scope': sanitizeSpreadsheetCell(b.rackCode),
        'Current Balance': b.currentBalance,
        'Minimum Stock': effMin,
        Shortfall: Math.max(0, effMin - b.currentBalance),
        Status: st === 'out_of_stock' ? 'Out of Stock' : 'Low Stock',
      });
    }
  }

  for (const p of parts) {
    const total = totalsByPart.get(p.id) ?? 0;
    if (p.partMinStock > 0 && total <= p.partMinStock) {
      lowStockSheetRows.push({
        Scope: 'Part Total',
        'Part Number': sanitizeSpreadsheetCell(p.partNumber),
        'Part Description': sanitizeSpreadsheetCell(p.description),
        'Rack / Scope': 'All Racks',
        'Current Balance': total,
        'Minimum Stock': p.partMinStock,
        Shortfall: Math.max(0, p.partMinStock - total),
        Status: total <= 0 ? 'Out of Stock' : 'Low Stock',
      });
    }
  }

  const activeDrums = lubricantDrums.filter((d) => d.status === 'ACTIVE');
  const totalLubricantRemaining = activeDrums.reduce(
    (sum, d) => sum + Math.max(0, Number(d.remainingLitres) || 0),
    0
  );
  const totalLubricantValue = activeDrums.reduce(
    (sum, d) => sum + Math.max(0, Number(d.remainingLitres) || 0) * Math.max(0, Number(d.unitRate) || 0),
    0
  );

  // Sheet 1: Summary & Valuation
  const summaryRows = [
    { Metric: 'Total Parts in Catalog', Value: parts.length },
    { Metric: 'Total Active Racks', Value: racks.filter((r) => r.active).length },
    { Metric: 'Total Stocked Units', Value: Math.round(totalUnits * 1000) / 1000 },
    { Metric: 'Estimated Parts Stock Value (INR)', Value: Math.round(totalPartsStockValue * 100) / 100 },
    { Metric: 'Out of Stock Rack Entries', Value: outOfStockCount },
    { Metric: 'Low Stock Rack Entries', Value: lowStockCount },
    { Metric: 'Total Stock IN Units', Value: totalIn },
    { Metric: 'Total Stock OUT Units', Value: totalOut },
    { Metric: 'Total Stock Transfer Units', Value: transfers },
    { Metric: 'Total Stock Adjustments (Count)', Value: adjustments },
    { Metric: 'Active Bulk Lubricant Drums', Value: activeDrums.length },
    { Metric: 'Active Lubricant Remaining (L/Kg)', Value: Math.round(totalLubricantRemaining * 100) / 100 },
    { Metric: 'Estimated Lubricant Stock Value (INR)', Value: Math.round(totalLubricantValue * 100) / 100 },
    {
      Metric: 'Combined Estimated Inventory Value (INR)',
      Value: Math.round((totalPartsStockValue + totalLubricantValue) * 100) / 100,
    },
  ];
  sheets.push({
    name: 'Summary & Valuation',
    rows: summaryRows,
    colWidths: [38, 20],
  });

  // Sheet 2: Low Stock
  sheets.push({
    name: 'Low Stock',
    rows:
      lowStockSheetRows.length > 0
        ? lowStockSheetRows
        : [
            {
              Scope: 'None',
              'Part Number': '',
              'Part Description': 'All items above minimum stock',
              'Rack / Scope': '',
              'Current Balance': 0,
              'Minimum Stock': 0,
              Shortfall: 0,
              Status: 'OK',
            },
          ],
    colWidths: [12, 18, 32, 14, 16, 14, 12, 14],
  });

  // Sheet 3: Rack Utilization
  const rackRows = racks.map((r) => {
    const rackBals = balances.filter((b) => b.rackId === r.id);
    const distinctParts = new Set(rackBals.map((b) => b.partId)).size;
    const unitsStored = rackBals.reduce((s, b) => s + b.currentBalance, 0);
    const rackValue = rackBals.reduce((s, b) => {
      const p = partMap.get(b.partId);
      const rate = Number(p?.unitPrice ?? p?.sellingRate ?? 0) || 0;
      return s + b.currentBalance * rate;
    }, 0);
    return {
      'Rack Code': sanitizeSpreadsheetCell(r.code),
      'Rack Name': sanitizeSpreadsheetCell(r.name),
      Zone: sanitizeSpreadsheetCell(r.zone || ''),
      Status: r.active ? 'Active' : 'Inactive',
      'Distinct Parts': distinctParts,
      'Units Stored': unitsStored,
      'Estimated Value (INR)': Math.round(rackValue * 100) / 100,
    };
  });
  sheets.push({
    name: 'Rack Utilization',
    rows: rackRows,
    colWidths: [14, 22, 14, 10, 15, 14, 20],
  });

  // Sheet 4: Lubricant Drums (if present)
  if (lubricantDrums.length > 0) {
    const drumRows = lubricantDrums.map((d) => ({
      'Drum Code': sanitizeSpreadsheetCell(d.containerId),
      'Oil Grade': sanitizeSpreadsheetCell(d.oilGrade),
      'Part Number': sanitizeSpreadsheetCell(d.partNumber || ''),
      'Rack / Bay': sanitizeSpreadsheetCell(d.rackLocation),
      Status: d.status,
      Unit: d.unitLabel,
      'Pack Capacity': d.capacityLitres,
      'Remaining Qty': d.remainingLitres,
      'Issued Qty': d.totalIssuedLitres,
      'Unit Rate (INR)': d.unitRate ?? 0,
      'Remaining Value (INR)':
        Math.round(
          Math.max(0, d.remainingLitres) * Math.max(0, d.unitRate ?? 0) * 100
        ) / 100,
    }));
    sheets.push({
      name: 'Lubricant Drums',
      rows: drumRows,
      colWidths: [18, 22, 16, 14, 10, 8, 14, 14, 14, 15, 18],
    });
  }

  // Sheet 5: Full Inventory Stock (Parts + Oil Drums together)
  const invPartRows = balances.map((b) => {
    const part = partMap.get(b.partId);
    const effectiveMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
    const rate = Number(part?.unitPrice ?? part?.sellingRate ?? 0) || 0;
    const bal = roundExportQty(b.currentBalance);
    return {
      'Part Number': sanitizeSpreadsheetCell(b.partNumber),
      'Part Description': sanitizeSpreadsheetCell(b.partDescription),
      'Rack Number': sanitizeSpreadsheetCell(b.rackCode),
      'Total IN': roundExportQty(b.totalIn),
      'Total OUT': roundExportQty(b.totalOut),
      'Current Balance': bal,
      'Minimum Stock': roundExportQty(effectiveMin),
      'Unit Price (INR)': rate,
      'Stock Value (INR)': Math.round(bal * rate * 100) / 100,
      'Stock Status': statusToExportText(bal, effectiveMin),
    };
  });
  const invOilRows = buildOilInventoryRows(lubricantDrums, partMap).map((o) => ({
    'Part Number': sanitizeSpreadsheetCell(o.partNumber),
    'Part Description': sanitizeSpreadsheetCell(o.description),
    'Rack Number': sanitizeSpreadsheetCell(o.rackCode),
    'Total IN': o.totalIn,
    'Total OUT': o.totalOut,
    'Current Balance': o.currentBalance,
    'Minimum Stock': o.minStock,
    'Unit Price (INR)': o.rate,
    'Stock Value (INR)': Math.round(o.currentBalance * o.rate * 100) / 100,
    'Stock Status': o.stockStatus,
  }));
  sheets.push({
    name: 'Inventory Stock',
    rows: [...invPartRows, ...invOilRows],
    colWidths: [18, 34, 14, 12, 12, 16, 15, 15, 16, 14],
  });

  triggerXlsxDownload(sheets, filename);
}

export function exportInventoryToCsv(
  balances: StockBalance[],
  parts: Part[],
  filename = 'rackstock-inventory.csv',
  lubricantDrums: readonly LubricantDrum[] = []
): void {
  const partMap = new Map(parts.map((p) => [p.id, p]));
  const headers = [...EXCEL_EXPORT_COLUMNS];
  const csvRows = [headers.join(',')];

  for (const b of balances) {
    const part = partMap.get(b.partId);
    const effectiveMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
    const bal = roundExportQty(b.currentBalance);
    const rowValues = [
      `"${String(b.partNumber).replace(/"/g, '""')}"`,
      `"${String(b.partDescription).replace(/"/g, '""')}"`,
      `"${String(b.rackCode).replace(/"/g, '""')}"`,
      roundExportQty(b.totalIn),
      roundExportQty(b.totalOut),
      bal,
      roundExportQty(effectiveMin),
      `"${statusToExportText(bal, effectiveMin)}"`,
    ];
    csvRows.push(rowValues.join(','));
  }

  for (const o of buildOilInventoryRows(lubricantDrums, partMap)) {
    const rowValues = [
      `"${String(o.partNumber).replace(/"/g, '""')}"`,
      `"${String(o.description).replace(/"/g, '""')}"`,
      `"${String(o.rackCode).replace(/"/g, '""')}"`,
      o.totalIn,
      o.totalOut,
      o.currentBalance,
      o.minStock,
      `"${o.stockStatus}"`,
    ];
    csvRows.push(rowValues.join(','));
  }

  const csvContent = '\uFEFF' + csvRows.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function downloadCsvImportTemplate(filename = 'rackstock-import-template.csv'): void {
  const headers = [
    'Part Number',
    'Part Description',
    'Rack Number',
    'Total IN',
    'Total OUT',
    'Current Balance',
    'Minimum Stock',
    'Stock Status',
    'Barcode',
    'Category',
    'Unit',
  ];
  const sample = [
    [
      'BRG-6205-2RS',
      'Deep Groove Ball Bearing 25x52x15mm',
      'A1',
      20,
      4,
      16,
      5,
      'In Stock',
      '8901000620501',
      'Bearings',
      'PCS',
    ],
    [
      'BRG-6205-2RS',
      'Deep Groove Ball Bearing 25x52x15mm',
      'B2',
      10,
      0,
      10,
      3,
      'In Stock',
      '8901000620501',
      'Bearings',
      'PCS',
    ],
  ];

  const csvRows = [headers.join(',')];
  for (const s of sample) {
    csvRows.push(s.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
  }

  const csvContent = '\uFEFF' + csvRows.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}



