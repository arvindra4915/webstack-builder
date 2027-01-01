import { getIstDateIso } from './dateUtils.ts';
import type { CompanyProfile, Language, Part, Rack, StockBalance } from '../types/rackstock.ts';

export interface PurchaseReceiptItem {
  id: string;
  isNewPart: boolean;
  partId?: string;
  partNumber: string;
  description: string;
  unit: string;
  rackId?: string;
  rackCode: string;
  orderedQty?: number;
  receivedQty: number;
  unitRate?: number;
  lineTotal: number;
}

export interface PurchaseReceiptAttachment {
  id: string;
  fileName: string;
  fileType: 'image' | 'pdf';
  dataUrl: string;
}

export interface PurchaseReceiptRecord {
  id: string;
  organizationId: string;
  grnNumber: string;
  poNumber: string;
  orderNumber?: string;
  supplierName: string;
  billNumber: string;
  billDate: string;
  receivedDate: string;
  notes: string;
  totalItems: number;
  totalQty: number;
  totalAmount: number;
  billAttachments?: PurchaseReceiptAttachment[];
  billFileName?: string;
  billFileType?: 'image' | 'pdf';
  billDataUrl?: string;
  items: PurchaseReceiptItem[];
  receivedBy: string;
  createdAtIso: string;
}

export const GRN_DB_NAME = 'rackstock_grn_v1';
const GRN_STORE_NAME = 'receipts';
const MAX_PDF_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_WIDTH = 1400;
const IMAGE_QUALITY = 0.72;
export const MAX_BILL_ATTACHMENTS = 10;

export function getReceiptAttachments(
  receipt: Pick<
    PurchaseReceiptRecord,
    'billAttachments' | 'billDataUrl' | 'billFileName' | 'billFileType'
  >
): PurchaseReceiptAttachment[] {
  if (Array.isArray(receipt.billAttachments) && receipt.billAttachments.length > 0) {
    return receipt.billAttachments.filter(
      (att): att is PurchaseReceiptAttachment =>
        Boolean(att && typeof att.dataUrl === 'string' && att.dataUrl.length > 0)
    );
  }
  if (receipt.billDataUrl) {
    return [
      {
        id: 'legacy_bill_0',
        fileName:
          receipt.billFileName || (receipt.billFileType === 'pdf' ? 'bill.pdf' : 'bill.jpg'),
        fileType: receipt.billFileType === 'pdf' ? 'pdf' : 'image',
        dataUrl: receipt.billDataUrl,
      },
    ];
  }
  return [];
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function openGrnDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(GRN_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GRN_STORE_NAME)) {
        const store = db.createObjectStore(GRN_STORE_NAME, { keyPath: 'id' });
        store.createIndex('organizationId', 'organizationId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open GRN database'));
  });
}

export async function readPurchaseReceipts(
  organizationId: string
): Promise<PurchaseReceiptRecord[]> {
  if (!organizationId || organizationId.trim().length < 3) return [];
  try {
    const db = await openGrnDb();
    return await new Promise<PurchaseReceiptRecord[]>((resolve, reject) => {
      const tx = db.transaction(GRN_STORE_NAME, 'readonly');
      const index = tx.objectStore(GRN_STORE_NAME).index('organizationId');
      const req = index.getAll(IDBKeyRange.only(organizationId));
      req.onsuccess = () => {
        const rows = (req.result as PurchaseReceiptRecord[]) || [];
        rows.sort((a, b) => (b.createdAtIso ?? '').localeCompare(a.createdAtIso ?? ''));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function savePurchaseReceipt(
  record: PurchaseReceiptRecord
): Promise<PurchaseReceiptRecord[]> {
  const db = await openGrnDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(GRN_STORE_NAME, 'readwrite');
    tx.objectStore(GRN_STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save purchase receipt'));
  });
  return readPurchaseReceipts(record.organizationId);
}

export async function deletePurchaseReceipt(
  organizationId: string,
  receiptId: string
): Promise<PurchaseReceiptRecord[]> {
  const db = await openGrnDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(GRN_STORE_NAME, 'readwrite');
    tx.objectStore(GRN_STORE_NAME).delete(receiptId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete purchase receipt'));
  });
  return readPurchaseReceipts(organizationId);
}

export function generateGrnNumber(
  existing: readonly Pick<PurchaseReceiptRecord, 'grnNumber'>[],
  dateIso?: string
): string {
  const cleanDate = (dateIso || getIstDateIso()).replace(/[^0-9]/g, '').slice(0, 8);
  const prefix = `GRN-${cleanDate}-`;
  let maxSeq = 0;
  for (const r of existing) {
    if (r.grnNumber.startsWith(prefix)) {
      const seq = Number.parseInt(r.grnNumber.slice(prefix.length), 10);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function buildGrnReferenceNote(meta: {
  grnNumber: string;
  billNumber?: string;
  supplierName?: string;
  poNumber?: string;
  orderNumber?: string;
}): string {
  const parts: string[] = [meta.grnNumber];
  if (meta.billNumber?.trim()) parts.push(`Bill #${meta.billNumber.trim()}`);
  if (meta.poNumber?.trim()) parts.push(`PO ${meta.poNumber.trim()}`);
  if (meta.orderNumber?.trim()) parts.push(`Order ${meta.orderNumber.trim()}`);
  if (meta.supplierName?.trim()) parts.push(meta.supplierName.trim());
  return parts.join(' · ').slice(0, 200);
}

export interface GrnValidatedItem extends PurchaseReceiptItem {
  receivedQty: number;
  rackCode: string;
}

export function validateGrnItems(items: readonly PurchaseReceiptItem[]): {
  validItems: GrnValidatedItem[];
  error: string | null;
} {
  const validItems: GrnValidatedItem[] = [];
  for (const item of items) {
    const qty = Math.round(Number(item.receivedQty) * 1000) / 1000;
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const partNumber = item.partNumber.trim().toUpperCase();
    const description = item.description.trim();
    const rackCode = item.rackCode.trim().toUpperCase();
    if (!partNumber) {
      return { validItems: [], error: 'Part number is required for every received item.' };
    }
    if (item.isNewPart && !description) {
      return {
        validItems: [],
        error: `Description is required for new part ${partNumber}.`,
      };
    }
    if (!rackCode) {
      return {
        validItems: [],
        error: `Please select or enter a rack for part ${partNumber}.`,
      };
    }
    const unitRate =
      item.unitRate !== undefined && Number.isFinite(item.unitRate) && item.unitRate >= 0
        ? Math.round(item.unitRate * 100) / 100
        : undefined;
    validItems.push({
      ...item,
      partNumber,
      description: description || partNumber,
      rackCode,
      receivedQty: qty,
      unitRate,
      lineTotal: unitRate !== undefined ? Math.round(qty * unitRate * 100) / 100 : 0,
    });
  }
  if (validItems.length === 0) {
    return {
      validItems: [],
      error: 'Enter a received quantity greater than 0 for at least one item.',
    };
  }
  return { validItems, error: null };
}

/**
 * Matches a typed or scanned Part Number strictly against primary Part Number,
 * Barcode, replacesPartNo, or alternatePartNos (case-insensitive).
 */
export function findExactPartForGrn(rawCode: string, parts: Part[]): Part | null {
  const code = rawCode.trim().toUpperCase();
  if (!code) return null;

  for (const p of parts) {
    if (p.partNumber.trim().toUpperCase() === code) return p;
  }
  for (const p of parts) {
    if (p.barcode && p.barcode.trim().toUpperCase() === code) return p;
  }
  for (const p of parts) {
    if (p.replacesPartNo && p.replacesPartNo.trim().toUpperCase() === code) return p;
    if (
      Array.isArray(p.alternatePartNos) &&
      p.alternatePartNos.some((alt) => alt.trim().toUpperCase() === code)
    ) {
      return p;
    }
  }
  return null;
}

export interface GrnPartAutofillResult {
  part: Part | null;
  description: string;
  rackId?: string;
  rackCode: string;
  unit?: string;
  unitPrice?: number;
}

/**
 * Resolves auto-fill values (description, primary rack/location, unit, rate)
 * for a Part Number entered during bill receiving (GRN).
 */
export function resolveGrnPartAutofill(
  rawCode: string,
  parts: Part[],
  balances: StockBalance[],
  racks: Rack[]
): GrnPartAutofillResult | null {
  const part = findExactPartForGrn(rawCode, parts);
  if (!part) return null;

  const rackById = new Map<string, Rack>();
  const rackByCode = new Map<string, Rack>();
  for (const r of racks) {
    rackById.set(r.id, r);
    rackByCode.set(r.code.trim().toUpperCase(), r);
  }

  const partBalances = balances
    .filter((b) => b.partId === part.id)
    .slice()
    .sort((a, b) => {
      const aActive = rackById.get(a.rackId)?.active ? 1 : 0;
      const bActive = rackById.get(b.rackId)?.active ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.currentBalance - a.currentBalance;
    });

  let rackId: string | undefined;
  let rackCode = '';
  if (partBalances.length > 0) {
    const best = partBalances[0];
    const matchedRack =
      rackById.get(best.rackId) ?? rackByCode.get(best.rackCode.trim().toUpperCase());
    rackId = matchedRack?.id ?? best.rackId;
    rackCode = matchedRack?.code ?? best.rackCode;
  } else if (racks.length > 0) {
    rackId = racks[0].id;
    rackCode = racks[0].code;
  }

  return {
    part,
    description: part.description,
    rackId,
    rackCode,
    unit: part.unit || 'PCS',
    unitPrice:
      part.unitPrice !== undefined && Number.isFinite(part.unitPrice)
        ? part.unitPrice
        : undefined,
  };
}

export async function processBillAttachment(file: File): Promise<{
  billFileName: string;
  billFileType: 'image' | 'pdf';
  billDataUrl: string;
}> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    if (file.size > MAX_PDF_BYTES) {
      throw new Error('PDF bill must be 2 MB or smaller.');
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read PDF file.'));
      reader.readAsDataURL(file);
    });
    if (!dataUrl.startsWith('data:application/pdf;base64,')) {
      throw new Error('Invalid PDF file.');
    }
    return {
      billFileName: file.name,
      billFileType: 'pdf',
      billDataUrl: dataUrl,
    };
  }

  if (!file.type.startsWith('image/')) {
    throw new Error('Only image (JPG, PNG, WebP) or PDF bills are supported.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode bill image.'));
    el.src = rawDataUrl;
  });

  const scale = img.width > MAX_IMAGE_WIDTH ? MAX_IMAGE_WIDTH / img.width : 1;
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable to compress bill image.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const compressed = canvas.toDataURL('image/jpeg', IMAGE_QUALITY);

  return {
    billFileName: file.name,
    billFileType: 'image',
    billDataUrl: compressed,
  };
}

export function buildGrnPrintableHtml(
  receipt: PurchaseReceiptRecord,
  companyProfile?: CompanyProfile | null,
  language: Language = 'en'
): string {
  const isHi = language === 'hi';
  const orgName = companyProfile?.companyName || 'RackStock Store';
  const orgAddr = companyProfile?.address || '';
  const orgPhone = companyProfile?.phone || '';
  const hasPrices = receipt.totalAmount > 0;

  const rowsHtml = receipt.items
    .map(
      (item, idx) => `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td style="font-family:monospace;font-weight:600;">${escapeHtml(item.partNumber)}</td>
        <td>${escapeHtml(item.description)}</td>
        <td style="font-family:monospace;">${escapeHtml(item.rackCode)}</td>
        <td style="text-align:right;font-family:monospace;">${item.receivedQty} ${escapeHtml(item.unit || 'PCS')}</td>
        ${
          hasPrices
            ? `<td style="text-align:right;font-family:monospace;">${item.unitRate !== undefined ? `₹${item.unitRate.toFixed(2)}` : '—'}</td>
               <td style="text-align:right;font-family:monospace;font-weight:600;">${item.lineTotal > 0 ? `₹${item.lineTotal.toFixed(2)}` : '—'}</td>`
            : ''
        }
      </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="${isHi ? 'hi' : 'en'}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(receipt.grnNumber)}</title>
  <style>
    body { font-family: Calibri, Arial, sans-serif; color: #0f172a; margin: 24px; font-size: 13px; }
    .head { display: flex; justify-content: space-between; border-bottom: 2px solid #0b4f9c; padding-bottom: 12px; margin-bottom: 16px; }
    .title { font-size: 20px; font-weight: 700; color: #0b4f9c; margin: 0; }
    .meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 24px; margin-bottom: 16px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 12px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 10px; }
    th { background: #eff5fb; text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
    .tot { margin-top: 12px; text-align: right; font-size: 14px; font-weight: 700; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h1 class="title">${escapeHtml(orgName)}</h1>
      ${orgAddr ? `<div>${escapeHtml(orgAddr)}</div>` : ''}
      ${orgPhone ? `<div>${escapeHtml(orgPhone)}</div>` : ''}
    </div>
    <div style="text-align:right;">
      <div style="font-size:16px;font-weight:700;">${isHi ? 'माल प्राप्ति रसीद (GRN)' : 'GOODS RECEIPT NOTE (GRN)'}</div>
      <div style="font-family:monospace;font-weight:700;margin-top:4px;">${escapeHtml(receipt.grnNumber)}</div>
      <div>${escapeHtml(receipt.receivedDate)}</div>
    </div>
  </div>
  <div class="meta">
    <div><strong>${isHi ? 'सप्लायर:' : 'Supplier:'}</strong> ${escapeHtml(receipt.supplierName || '—')}</div>
    <div><strong>${isHi ? 'बिल / इनवॉइस नं.:' : 'Bill / Invoice No:'}</strong> ${escapeHtml(receipt.billNumber || '—')}</div>
    <div><strong>${isHi ? 'बिल तारीख:' : 'Bill Date:'}</strong> ${escapeHtml(receipt.billDate || '—')}</div>
    <div><strong>${isHi ? 'PO नंबर:' : 'PO Number:'}</strong> ${escapeHtml(receipt.poNumber || '—')}</div>
    <div><strong>${isHi ? 'ऑर्डर नंबर:' : 'Order Number:'}</strong> ${escapeHtml(receipt.orderNumber || '—')}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:36px;text-align:center;">#</th>
        <th>${isHi ? 'पार्ट नंबर' : 'Part Number'}</th>
        <th>${isHi ? 'विवरण' : 'Description'}</th>
        <th>${isHi ? 'रैक' : 'Rack'}</th>
        <th style="text-align:right;">${isHi ? 'प्राप्त मात्रा' : 'Received Qty'}</th>
        ${
          hasPrices
            ? `<th style="text-align:right;">${isHi ? 'दर' : 'Rate'}</th><th style="text-align:right;">${isHi ? 'कुल' : 'Amount'}</th>`
            : ''
        }
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="tot">
    ${isHi ? 'कुल आइटम:' : 'Total Items:'} ${receipt.totalItems} &nbsp;|&nbsp;
    ${isHi ? 'कुल मात्रा:' : 'Total Qty:'} ${receipt.totalQty}
    ${hasPrices ? ` &nbsp;|&nbsp; ${isHi ? 'कुल बिल राशि:' : 'Total Amount:'} ₹${receipt.totalAmount.toFixed(2)}` : ''}
  </div>
  ${receipt.notes ? `<p style="margin-top:14px;"><strong>${isHi ? 'टिप्पणी:' : 'Notes:'}</strong> ${escapeHtml(receipt.notes)}</p>` : ''}
</body>
</html>`;
}
