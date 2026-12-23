import { readSheet } from 'read-excel-file/universal-single-thread';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { Cell, Row } from 'write-excel-file/universal-single-thread';
import {
  XlsError,
  cellToString,
  isXls,
  readFirstSheet,
  readXls,
  type Cell as XlsCell,
} from 'xls-reader';

export const MAX_SPREADSHEET_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SPREADSHEET_ROWS = 10_000; // max data rows (+1 header row)
export const MAX_SPREADSHEET_COLS = 200;

export interface WorkbookSheetSpec {
  name: string;
  headers?: readonly string[];
  rows: ReadonlyArray<Record<string, string | number | boolean | null | undefined>>;
  colWidths?: readonly number[];
}

function sanitizeSheetName(raw: string, fallbackIndex: number): string {
  const cleaned = String(raw || '')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || `Sheet${fallbackIndex + 1}`;
}

function toCell(value: string | number | boolean | null | undefined): Cell {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : '';
  }
  if (typeof value === 'boolean') return value;
  return String(value);
}

function buildSheetData(spec: WorkbookSheetSpec): Row[] {
  const headers: string[] =
    spec.headers && spec.headers.length > 0
      ? [...spec.headers]
      : spec.rows.length > 0
        ? Object.keys(spec.rows[0])
        : [];

  if (headers.length === 0) {
    return [[{ value: '', fontWeight: 'bold' }]];
  }

  const headerRow: Row = headers.map((h) => ({
    value: String(h),
    fontWeight: 'bold',
  }));

  const bodyRows: Row[] = spec.rows.map((row) =>
    headers.map((header) => toCell(row[header]))
  );

  return [headerRow, ...bodyRows];
}

export async function buildWorkbookArrayBuffer(
  sheets: readonly WorkbookSheetSpec[]
): Promise<ArrayBuffer> {
  const normalizedSheets = sheets.map((spec, idx) => ({
    sheet: sanitizeSheetName(spec.name, idx),
    data: buildSheetData(spec),
    ...(spec.colWidths && spec.colWidths.length > 0
      ? { columns: spec.colWidths.map((width) => ({ width })) }
      : {}),
  }));

  if (normalizedSheets.length === 1) {
    const only = normalizedSheets[0];
    return writeXlsxFile(only.data, {
      sheet: only.sheet,
      ...(only.columns ? { columns: only.columns } : {}),
    }).toArrayBuffer();
  }

  return writeXlsxFile(normalizedSheets).toArrayBuffer();
}

export async function downloadWorkbookAsXlsx(
  sheets: readonly WorkbookSheetSpec[],
  filename: string
): Promise<void> {
  const safeFilename = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  const normalizedSheets = sheets.map((spec, idx) => ({
    sheet: sanitizeSheetName(spec.name, idx),
    data: buildSheetData(spec),
    ...(spec.colWidths && spec.colWidths.length > 0
      ? { columns: spec.colWidths.map((width) => ({ width })) }
      : {}),
  }));

  const blob =
    normalizedSheets.length === 1
      ? await writeXlsxFile(normalizedSheets[0].data, {
          sheet: normalizedSheets[0].sheet,
          ...(normalizedSheets[0].columns ? { columns: normalizedSheets[0].columns } : {}),
        }).toBlob()
      : await writeXlsxFile(normalizedSheets).toBlob();

  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeFilename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Triggers a browser `.xlsx` download synchronously from UI event handlers without
 * changing existing synchronous caller signatures.
 */
export function triggerXlsxDownload(
  sheets: readonly WorkbookSheetSpec[],
  filename: string
): void {
  void downloadWorkbookAsXlsx(sheets, filename).catch((err) => {
    console.error('Excel export failed:', err);
  });
}

function isZipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function isLegacyOle2Header(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function normalizeXlsCell(cell: XlsCell): string | number | boolean {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') {
    return Number.isFinite(cell) ? cell : '';
  }
  if (typeof cell === 'boolean') return cell;
  return cellToString(cell, { dateFormat: 'compact' });
}

function enforceMatrixLimits(
  rows: unknown[][],
  isHi: boolean
): unknown[][] {
  const nonEmpty = rows.filter((row) =>
    Array.isArray(row) &&
    row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '')
  );

  if (nonEmpty.length > MAX_SPREADSHEET_ROWS + 1) {
    throw new Error(
      isHi
        ? `स्प्रेडशीट ${MAX_SPREADSHEET_ROWS.toLocaleString()} पंक्तियों की अधिकतम सीमा से अधिक है।`
        : `Spreadsheet exceeds maximum limit of ${MAX_SPREADSHEET_ROWS.toLocaleString()} rows.`
    );
  }

  for (const row of nonEmpty) {
    if (row.length > MAX_SPREADSHEET_COLS) {
      throw new Error(
        isHi
          ? `स्प्रेडशीट ${MAX_SPREADSHEET_COLS} कॉलम की अधिकतम सुरक्षा सीमा से अधिक है।`
          : `Spreadsheet exceeds maximum safety limit of ${MAX_SPREADSHEET_COLS} columns.`
      );
    }
  }

  return nonEmpty;
}

/**
 * Safe RFC 4180 CSV / TSV parser supporting quoted fields, escaped quotes, BOM, and CRLF.
 */
export function parseCsvToMatrix(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? '';
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const delimiter =
    tabCount > commaCount && tabCount >= semiCount
      ? '\t'
      : semiCount > commaCount && commaCount === 0
        ? ';'
        : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((v) => v.trim() !== '')) {
    rows.push(row);
  }

  return rows;
}

/**
 * Parses an `.xls` (BIFF8 OLE2), `.xlsx` (OOXML), or `.csv`/`.txt` ArrayBuffer into
 * a bounded 2D row matrix using zero-SheetJS, prototype-pollution-free parsing.
 */
export async function readSpreadsheetMatrixFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  language: 'en' | 'hi' = 'en'
): Promise<unknown[][]> {
  const isHi = language === 'hi';
  const bytes = new Uint8Array(buffer);

  if (bytes.byteLength === 0) {
    throw new Error(
      isHi ? 'अपलोड की गई स्प्रेडशीट खाली है।' : 'The uploaded spreadsheet is empty.'
    );
  }

  if (bytes.byteLength > MAX_SPREADSHEET_FILE_BYTES) {
    throw new Error(
      isHi
        ? 'स्प्रेडशीट फ़ाइल 10 MB सुरक्षा सीमा से अधिक है।'
        : 'Spreadsheet file exceeds the 10 MB safety limit.'
    );
  }

  const lowerName = (fileName || '').toLowerCase();
  const isCsvLike = lowerName.endsWith('.csv') || lowerName.endsWith('.txt');

  if (isLegacyOle2Header(bytes)) {
    if (isCsvLike || !isXls(bytes)) {
      throw new Error(
        isHi
          ? 'अमान्य .xls फ़ाइल। कृपया सुनिश्चित करें कि यह वैध Excel 97-2003 (.xls) वर्कबुक है।'
          : 'Invalid .xls file. Please ensure the file is a valid Excel 97-2003 (.xls) workbook.'
      );
    }
    try {
      const firstSheet =
        readFirstSheet(bytes, { visibleOnly: true }) ?? readXls(bytes).sheets[0];
      if (!firstSheet) {
        throw new Error('NO_WORKSHEET');
      }
      const normalizedRows = firstSheet.rows.map((row) =>
        row.map((cell) => normalizeXlsCell(cell))
      );
      return enforceMatrixLimits(normalizedRows, isHi);
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes('maximum') || err.message.includes('अधिकतम'))
      ) {
        throw err;
      }
      if (err instanceof XlsError && err.reason === 'not-xls') {
        throw new Error(
          isHi
            ? 'अमान्य .xls फ़ाइल। कृपया सुनिश्चित करें कि यह वैध Excel 97-2003 (.xls) वर्कबुक है।'
            : 'Invalid .xls file. Please ensure the file is a valid Excel 97-2003 (.xls) workbook.'
        );
      }
      throw new Error(
        isHi
          ? 'पुराना .xls दस्तावेज़ पढ़ा नहीं जा सका। कृपया सुनिश्चित करें कि फ़ाइल क्षतिग्रस्त या पासवर्ड-संरक्षित नहीं है।'
          : 'Could not parse .xls spreadsheet. Please ensure the file is not corrupted or password-protected.'
      );
    }
  }

  if (isZipHeader(bytes) && !isCsvLike) {
    try {
      const sheetRows = await readSheet(buffer);
      return enforceMatrixLimits(sheetRows, isHi);
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes('maximum') || err.message.includes('अधिकतम'))
      ) {
        throw err;
      }
      throw new Error(
        isHi
          ? 'स्प्रेडशीट पढ़ी नहीं जा सकी। कृपया सुनिश्चित करें कि यह मान्य .xlsx, .xls, या .csv दस्तावेज़ है।'
          : 'Could not parse spreadsheet. Please ensure the file is a valid .xlsx, .xls, or .csv document.'
      );
    }
  }

  try {
    const decoded = new TextDecoder('utf-8').decode(bytes);
    // Reject binary garbage masquerading as CSV/XLS
    if (decoded.includes('\u0000')) {
      throw new Error('binary');
    }
    return enforceMatrixLimits(parseCsvToMatrix(decoded), isHi);
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('maximum') || err.message.includes('अधिकतम'))
    ) {
      throw err;
    }
    throw new Error(
      isHi
        ? 'स्प्रेडशीट पढ़ी नहीं जा सकी। कृपया सुनिश्चित करें कि यह मान्य .xlsx, .xls, या .csv दस्तावेज़ है।'
        : 'Could not parse spreadsheet. Please ensure the file is a valid .xlsx, .xls, or .csv document.'
    );
  }
}

