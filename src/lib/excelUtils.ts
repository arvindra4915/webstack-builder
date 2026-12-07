import * as XLSX from 'xlsx';
import type {
  ExcelImportRow,
  ExcelReconciliationItem,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { computeStockStatus, findBalanceForPartAndRack } from './inventoryService.ts';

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

function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function statusToExportText(balance: number, minStock: number): string {
  const status = computeStockStatus(balance, minStock);
  if (status === 'out_of_stock') return 'Out of Stock';
  if (status === 'low_stock') return 'Low Stock';
  return 'In Stock';
}

export function exportInventoryToExcel(
  balances: StockBalance[],
  parts: Part[],
  filename = 'rackstock-inventory.xlsx'
): void {
  const partMap = new Map(parts.map((p) => [p.id, p]));

  const rows = balances.map((b) => {
    const part = partMap.get(b.partId);
    const effectiveMin =
      b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;

    return {
      'Part Number': sanitizeSpreadsheetCell(b.partNumber),
      'Part Description': sanitizeSpreadsheetCell(b.partDescription),
      'Rack Number': sanitizeSpreadsheetCell(b.rackCode),
      'Total IN': b.totalIn,
      'Total OUT': b.totalOut,
      'Current Balance': b.currentBalance,
      'Minimum Stock': effectiveMin,
      'Stock Status': statusToExportText(b.currentBalance, effectiveMin),
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(rows, {
    header: [...EXCEL_EXPORT_COLUMNS],
  });

  worksheet['!cols'] = [
    { wch: 18 },
    { wch: 32 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 16 },
    { wch: 15 },
    { wch: 14 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'RackStock Inventory');
  XLSX.writeFile(workbook, filename);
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
  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Import Template');
  XLSX.writeFile(workbook, 'rackstock-import-template.xlsx');
}

function getColumnValue(
  raw: Record<string, unknown>,
  candidates: string[]
): string {
  const normalizedEntries = Object.entries(raw).map(([k, v]) => [
    k.trim().toLowerCase().replace(/[\s_-]+/g, ''),
    v,
  ] as const);

  for (const candidate of candidates) {
    const target = candidate.toLowerCase().replace(/[\s_-]+/g, '');
    const hit = normalizedEntries.find(([k]) => k === target);
    if (hit && hit[1] !== undefined && hit[1] !== null) {
      return String(hit[1]).trim();
    }
  }
  return '';
}

export async function parseExcelFile(file: File): Promise<ExcelImportRow[]> {
  const fileName = (file.name || '').toLowerCase();
  const isValidExt =
    fileName.endsWith('.xlsx') ||
    fileName.endsWith('.xls') ||
    fileName.endsWith('.csv') ||
    fileName.endsWith('.txt');

  if (!isValidExt && file.size > 0) {
    // Check if MIME type is recognized as spreadsheet or text
    const mime = (file.type || '').toLowerCase();
    const isSpreadsheetMime =
      mime.includes('sheet') ||
      mime.includes('excel') ||
      mime.includes('csv') ||
      mime.includes('text') ||
      mime.includes('octet-stream');
    if (!isSpreadsheetMime) {
      throw new Error('Unsupported file type. Please upload a valid .xlsx, .xls, or .csv file.');
    }
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    throw new Error('Could not read file. Please try selecting the file again.');
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, {
      type: 'array',
      cellDates: true,
      cellNF: false,
      cellText: false,
    });
  } catch (err) {
    throw new Error('Could not parse spreadsheet. Please ensure the file is a valid Excel or CSV document.');
  }

  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) {
    throw new Error('The uploaded spreadsheet contains no worksheets.');
  }

  const sheet = workbook.Sheets[firstSheet];
  const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
  });

  return jsonRows.map((raw, idx) => {
    const partNumber = getColumnValue(raw, ['Part Number', 'PartNo', 'SKU', 'Part']);
    const partDescription = getColumnValue(raw, [
      'Part Description',
      'Description',
      'Part Name',
      'Name',
    ]);
    const rackCode = getColumnValue(raw, ['Rack Number', 'Rack', 'Rack Code', 'RackNo']).toUpperCase();
    const balanceStr = getColumnValue(raw, [
      'Current Balance',
      'Balance',
      'Stock',
      'Opening Quantity',
      'Quantity',
      'Qty',
    ]);
    const minStr = getColumnValue(raw, [
      'Minimum Stock',
      'Min Stock',
      'Min',
      'Reorder Level',
    ]);
    const barcode = getColumnValue(raw, ['Barcode', 'Bar Code', 'EAN', 'QR']);
    const category = getColumnValue(raw, ['Category', 'Group']);
    const unit = getColumnValue(raw, ['Unit', 'UOM']) || 'PCS';

    return {
      rowIndex: idx + 2,
      partNumber,
      partDescription,
      barcode,
      category,
      unit,
      rackCode,
      targetBalance: Number(balanceStr),
      minStock: minStr === '' ? 0 : Number(minStr),
    };
  });
}

export function buildReconciliationPreview(
  rows: ExcelImportRow[],
  parts: Part[],
  racks: Rack[],
  balances: StockBalance[]
): ExcelReconciliationItem[] {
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
        errorReason: 'Missing Part Number',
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
        errorReason: 'Missing Rack Number',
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
        errorReason: 'Invalid Current Balance (must be >= 0)',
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
        errorReason: 'Invalid Minimum Stock (must be >= 0)',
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
        errorReason: 'Duplicate Part + Rack Number row in file',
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
    if (minChanged) {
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

  const worksheet = XLSX.utils.json_to_sheet(rows, {
    header: [...VEHICLE_REGISTER_EXPORT_COLUMNS],
  });

  worksheet['!cols'] = [
    { wch: 14 },
    { wch: 16 },
    { wch: 16 },
    { wch: 32 },
    { wch: 10 },
    { wch: 16 },
    { wch: 13 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Vehicle Register');
  XLSX.writeFile(workbook, filename);
}

