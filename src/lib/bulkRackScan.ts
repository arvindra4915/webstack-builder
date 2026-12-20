import type { ScannedBarcodePayload } from '../components/BarcodeScannerModal.tsx';
import type { Part, StockBalance } from '../types/rackstock.ts';

export interface BulkScanRow {
  rowKey: string;
  scanOrder: number;
  partNumber: string;
  description: string;
  qty: number;
  existingPartId?: string;
  existingRackQty: number;
  existingRackMinStock?: number;
  isExistingCatalogPart: boolean;
  idempotencyKey: string;
}

export interface UpsertBulkScanResult {
  rows: BulkScanRow[];
  targetRow: BulkScanRow;
  merged: boolean;
}

/**
 * Adds a scanned part into the rack bulk-scan queue:
 * - Same Part Number (case-insensitive) -> increments existing row qty by +1 (no duplicate row)
 * - Different Part Number -> adds a new row with qty 1, autofilling Part Number & Description
 */
export function upsertBulkScanRow(
  currentRows: BulkScanRow[],
  scanned: Pick<ScannedBarcodePayload, 'partNumber' | 'description'>,
  parts: Part[],
  balances: StockBalance[],
  rackId: string,
  makeIdempotencyKey: () => string
): UpsertBulkScanResult {
  const normalizedScannedPartNo = scanned.partNumber.trim().toUpperCase();
  const scannedDesc = scanned.description.trim();

  const existingCatalogPart = parts.find(
    (p) =>
      p.partNumber.trim().toUpperCase() === normalizedScannedPartNo ||
      (p.barcode && p.barcode.trim().toUpperCase() === normalizedScannedPartNo)
  );

  const canonicalPartNumber = existingCatalogPart
    ? existingCatalogPart.partNumber.trim().toUpperCase()
    : normalizedScannedPartNo;

  const existingRowIdx = currentRows.findIndex(
    (row) =>
      row.partNumber.trim().toUpperCase() === canonicalPartNumber ||
      (existingCatalogPart && row.existingPartId === existingCatalogPart.id)
  );

  if (existingRowIdx >= 0) {
    const existingRow = currentRows[existingRowIdx];
    const nextQty = Math.max(1, existingRow.qty) + 1;
    const updatedRow: BulkScanRow = {
      ...existingRow,
      qty: nextQty,
      description:
        existingRow.description.trim() ||
        scannedDesc ||
        existingCatalogPart?.description.trim() ||
        '',
    };
    const nextRows = [...currentRows];
    nextRows[existingRowIdx] = updatedRow;
    return {
      rows: nextRows,
      targetRow: updatedRow,
      merged: true,
    };
  }

  const existingBalance = existingCatalogPart
    ? balances.find((b) => b.partId === existingCatalogPart.id && b.rackId === rackId)
    : undefined;

  const maxOrder = currentRows.reduce((max, r) => Math.max(max, r.scanOrder), 0);
  const newRow: BulkScanRow = {
    rowKey: canonicalPartNumber,
    scanOrder: maxOrder + 1,
    partNumber: canonicalPartNumber,
    description: scannedDesc || existingCatalogPart?.description.trim() || '',
    qty: 1,
    existingPartId: existingCatalogPart?.id,
    existingRackQty: existingBalance?.currentBalance ?? 0,
    existingRackMinStock: existingBalance?.rackMinStock,
    isExistingCatalogPart: Boolean(existingCatalogPart),
    idempotencyKey: makeIdempotencyKey(),
  };

  // Prepend newest row so the user always sees the latest scan immediately without scrolling
  return {
    rows: [newRow, ...currentRows],
    targetRow: newRow,
    merged: false,
  };
}
