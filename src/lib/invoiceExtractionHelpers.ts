import { resolveGrnPartAutofill } from './purchaseReceiptStorage.ts';
import type { PurchaseReceiptItem } from './purchaseReceiptStorage.ts';
import type { Part, Rack, StockBalance } from '../types/rackstock.ts';

export interface ExtractedInvoiceItem {
  partNumber: string;
  description: string;
  quantity: number;
  unit: string;
  unitRate?: number;
}

export interface ExtractedInvoiceData {
  supplierName: string;
  billNumber: string;
  billDate: string;
  poNumber: string;
  orderNumber: string;
  items: ExtractedInvoiceItem[];
}

/**
 * Converts AI-extracted invoice items into editable GRN line items, automatically
 * matching against the store's master parts catalog and filling best active rack.
 */
export function buildGrnItemsFromExtraction(
  extractedItems: readonly ExtractedInvoiceItem[],
  parts: Part[],
  balances: StockBalance[],
  racks: Rack[],
  idPrefix = 'grn_ai'
): {
  rows: PurchaseReceiptItem[];
  matchedCount: number;
  unmatchedCount: number;
} {
  let matchedCount = 0;
  let unmatchedCount = 0;
  const fallbackRack = racks.find((r) => r.active) ?? racks[0];
  const now = Date.now();

  const rows: PurchaseReceiptItem[] = extractedItems.map((it, idx) => {
    const cleanPn = (it.partNumber || '').trim().toUpperCase();
    const resolved = cleanPn
      ? resolveGrnPartAutofill(cleanPn, parts, balances, racks)
      : null;

    const qty =
      Number.isFinite(it.quantity) && it.quantity > 0
        ? Math.round(it.quantity * 1000) / 1000
        : 1;
    const rate =
      it.unitRate !== undefined && Number.isFinite(it.unitRate) && it.unitRate > 0
        ? Math.round(it.unitRate * 100) / 100
        : resolved?.unitPrice;
    const lineTotal =
      rate !== undefined && Number.isFinite(rate) && rate >= 0
        ? Math.round(qty * rate * 100) / 100
        : 0;

    if (resolved?.part) {
      matchedCount += 1;
      return {
        id: `${idPrefix}_${resolved.part.id}_${now}_${idx}`,
        isNewPart: false,
        partId: resolved.part.id,
        partNumber: resolved.part.partNumber,
        description: resolved.description || it.description || resolved.part.partNumber,
        unit: resolved.unit || it.unit || 'PCS',
        rackId: resolved.rackId,
        rackCode: resolved.rackCode || fallbackRack?.code || '',
        orderedQty: qty,
        receivedQty: qty,
        unitRate: rate,
        lineTotal,
      };
    }

    unmatchedCount += 1;
    return {
      id: `${idPrefix}_new_${now}_${idx}`,
      isNewPart: true,
      partId: undefined,
      partNumber: cleanPn,
      description: (it.description || '').trim() || cleanPn,
      unit: (it.unit || '').trim().toUpperCase() || 'PCS',
      rackId: fallbackRack?.id,
      rackCode: fallbackRack?.code || '',
      orderedQty: qty,
      receivedQty: qty,
      unitRate: rate,
      lineTotal,
    };
  });

  return { rows, matchedCount, unmatchedCount };
}
