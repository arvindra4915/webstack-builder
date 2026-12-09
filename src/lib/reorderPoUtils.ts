import * as XLSX from 'xlsx';
import type {
  CompanyProfile,
  FsnCategory,
  Language,
  Movement,
  Part,
  PoDraftItem,
  PoDraftSnapshot,
  PoOrderType,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { computePartFsnAgeing } from './fsnAgeingUtils.ts';

export interface ReorderCandidate extends PoDraftItem {
  status: 'out_of_stock' | 'low_stock';
  fsnCategory?: FsnCategory;
  daysIdle?: number;
  isCriticalDead?: boolean;
}

export const PO_EXCEL_COLUMNS = [
  'Sr No',
  'Part Number',
  'Part Description',
  'Current Stock',
  'Min Stock',
  'Order Qty',
  'Order Type (Regular/VOR)',
  'Rack Locations',
] as const;

function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Computes recommended order quantity per formula:
 * Suggested Order Qty = max(minStock * 2 - currentStock, 1)
 */
export function calculateSuggestedOrderQty(currentStock: number, minStock: number): number {
  const safeCurrent = Number.isFinite(currentStock) ? currentStock : 0;
  const safeMin = Math.max(0, Number.isFinite(minStock) ? minStock : 0);
  return Math.max(Math.ceil(safeMin * 2 - safeCurrent), 1);
}

/**
 * Automatically detects all spare parts whose total available stock across racks
 * is at or below the part's Minimum Stock threshold (stock <= minStock), or 0 (Out of Stock).
 */
export function computeReorderCandidates(params: {
  parts: Part[];
  balances: StockBalance[];
  vehicleEntries?: VehicleRegisterEntry[];
  movements?: Movement[];
  referenceDate?: Date | string;
}): ReorderCandidate[] {
  const { parts, balances, vehicleEntries = [], movements = [], referenceDate } = params;

  const ageingRecords = computePartFsnAgeing({
    parts,
    balances,
    movements,
    vehicleEntries,
    referenceDate,
  });
  const ageingByPartId = new Map(ageingRecords.map((r) => [r.partId, r]));

  const balancesByPart = new Map<string, StockBalance[]>();
  for (const bal of balances) {
    const existing = balancesByPart.get(bal.partId) ?? [];
    existing.push(bal);
    balancesByPart.set(bal.partId, existing);
  }

  const candidates: ReorderCandidate[] = [];

  for (const part of parts) {
    const partBalances = balancesByPart.get(part.id) ?? [];
    const currentStock = partBalances.reduce(
      (sum, b) => sum + Math.max(0, Number(b.currentBalance) || 0),
      0
    );
    const minStock = Math.max(0, Number(part.partMinStock) || 0);
    const isOutOfStock = currentStock <= 0;
    const isLowStock = minStock > 0 && currentStock <= minStock;

    if (!isOutOfStock && !isLowStock) continue;

    const rackLocations =
      partBalances.length === 0
        ? '—'
        : [...partBalances]
            .sort((a, b) => a.rackCode.localeCompare(b.rackCode))
            .map((b) => `${b.rackCode} (${b.currentBalance})`)
            .join(', ');

    const suggestedOrderQty = calculateSuggestedOrderQty(currentStock, minStock);
    const orderType: PoOrderType = isOutOfStock ? 'VOR' : 'REGULAR';
    const ageing = ageingByPartId.get(part.id);

    candidates.push({
      partId: part.id,
      partNumber: part.partNumber,
      description: part.description,
      unit: part.unit || 'PCS',
      currentStock,
      minStock,
      suggestedOrderQty,
      orderQty: suggestedOrderQty,
      orderType,
      rackLocations,
      status: isOutOfStock ? 'out_of_stock' : 'low_stock',
      fsnCategory: ageing?.fsnCategory,
      daysIdle: ageing?.daysIdle,
      isCriticalDead: ageing?.isCriticalDead,
    });
  }

  candidates.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'out_of_stock' ? -1 : 1;
    }
    const deficitA = a.minStock - a.currentStock;
    const deficitB = b.minStock - a.currentStock;
    if (deficitB !== deficitA) return deficitB - deficitA;
    return a.partNumber.localeCompare(b.partNumber);
  });

  return candidates;
}

export function generatePoNumber(existingDrafts: readonly PoDraftSnapshot[], dateIso: string): string {
  const cleanDate = (dateIso || new Date().toISOString().slice(0, 10)).replace(/[^0-9]/g, '').slice(0, 8);
  const prefix = `PO-${cleanDate}-`;
  let maxSeq = 0;
  for (const draft of existingDrafts) {
    if (draft.poNumber.startsWith(prefix)) {
      const suffix = Number(draft.poNumber.slice(prefix.length));
      if (Number.isFinite(suffix) && suffix > maxSeq) {
        maxSeq = suffix;
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function buildPoExcelRows(items: readonly PoDraftItem[]): Array<Record<string, string | number>> {
  return items.map((item, idx) => ({
    'Sr No': idx + 1,
    'Part Number': sanitizeSpreadsheetCell(item.partNumber),
    'Part Description': sanitizeSpreadsheetCell(item.description),
    'Current Stock': item.currentStock,
    'Min Stock': item.minStock,
    'Order Qty': item.orderQty,
    'Order Type (Regular/VOR)': item.orderType === 'VOR' ? 'VOR Urgent' : 'Regular Stock Order',
    'Rack Locations': sanitizeSpreadsheetCell(item.rackLocations || '—'),
  }));
}

export function exportPoDraftToExcel(params: {
  items: readonly PoDraftItem[];
  draftDate: string;
  poNumber: string;
  supplierNote?: string;
}): string {
  const { items, draftDate, poNumber, supplierNote } = params;
  const safeDate = (draftDate || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');
  const filename = `RackStock_PO_Draft_${safeDate}.xlsx`;

  const rows = buildPoExcelRows(items);
  const worksheet = XLSX.utils.json_to_sheet(rows, {
    header: [...PO_EXCEL_COLUMNS],
  });

  worksheet['!cols'] = [
    { wch: 7 },
    { wch: 20 },
    { wch: 36 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 24 },
    { wch: 26 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'PO Draft');

  const totalUnits = items.reduce((acc, item) => acc + item.orderQty, 0);
  const vorCount = items.filter((item) => item.orderType === 'VOR').length;

  const summarySheet = XLSX.utils.json_to_sheet([
    { Field: 'PO Draft Number', Value: sanitizeSpreadsheetCell(poNumber) },
    { Field: 'Draft Date', Value: safeDate },
    { Field: 'Supplier / Reference', Value: sanitizeSpreadsheetCell(supplierNote || '—') },
    { Field: 'Selected Parts', Value: items.length },
    { Field: 'Total Order Units', Value: totalUnits },
    { Field: 'VOR Urgent Items', Value: vorCount },
  ]);
  summarySheet['!cols'] = [{ wch: 26 }, { wch: 36 }];
  XLSX.utils.book_append_sheet(workbook, summarySheet, 'PO Summary');

  XLSX.writeFile(workbook, filename);
  return filename;
}

export function buildPoDraftPrintableHtml(params: {
  poNumber: string;
  draftDate: string;
  supplierNote?: string;
  items: readonly PoDraftItem[];
  branding?: CompanyProfile | null;
  language?: Language;
}): string {
  const { poNumber, draftDate, supplierNote, items, branding, language = 'en' } = params;
  const isHi = language === 'hi';
  const safePo = escapeHtml(poNumber);
  const safeDate = escapeHtml(draftDate || new Date().toISOString().slice(0, 10));
  const generatedAt = escapeHtml(new Date().toLocaleString(isHi ? 'hi-IN' : 'en-IN'));

  const totalUnits = items.reduce((acc, i) => acc + i.orderQty, 0);
  const vorCount = items.filter((i) => i.orderType === 'VOR').length;

  const companyName = escapeHtml(branding?.companyName || (isHi ? 'रैकस्टॉक वर्कशॉप' : 'RackStock Workshop'));
  const companyAddress = branding?.address ? `<p>${escapeHtml(branding.address)}</p>` : '';
  const companyMeta = [
    branding?.phone ? `${isHi ? 'संपर्क:' : 'Contact:'} ${escapeHtml(branding.phone)}` : '',
    branding?.gstin ? `GSTIN: ${escapeHtml(branding.gstin)}` : '',
  ]
    .filter(Boolean)
    .join(' &bull; ');

  const rowsHtml = items
    .map((item, idx) => {
      const orderTypeText =
        item.orderType === 'VOR'
          ? isHi
            ? 'VOR अत्यावश्यक'
            : 'VOR Urgent'
          : isHi
            ? 'नियमित स्टॉक ऑर्डर'
            : 'Regular Stock Order';
      return `
      <tr>
        <td class="mono num">${idx + 1}</td>
        <td class="mono bold">${escapeHtml(item.partNumber)}</td>
        <td>${escapeHtml(item.description)}</td>
        <td class="mono num">${item.currentStock}</td>
        <td class="mono num">${item.minStock}</td>
        <td class="mono num bold accent">${item.orderQty}</td>
        <td><span class="${item.orderType === 'VOR' ? 'badge-vor' : 'badge-reg'}">${escapeHtml(orderTypeText)}</span></td>
        <td class="mono">${escapeHtml(item.rackLocations || '—')}</td>
      </tr>`;
    })
    .join('');

  return `<!doctype html>
<html lang="${isHi ? 'hi' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${isHi ? 'रैकस्टॉक क्रय आदेश (PO) ड्राफ्ट' : 'RackStock Purchase Order Draft'} - ${safePo}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
    }
    .no-print {
      margin-bottom: 12px;
      display: flex;
      justify-content: flex-end;
    }
    .print-btn {
      padding: 8px 16px;
      background: #1d4ed8;
      color: #ffffff;
      border: 0;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .top-bar {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px solid #cbd5e1;
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .brand {
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }
    .brand img {
      max-width: 110px;
      max-height: 52px;
      object-fit: contain;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 3px;
    }
    .brand h1 {
      margin: 0;
      font-size: 18px;
      color: #0f172a;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 11px;
      color: #475569;
    }
    .doc-meta {
      text-align: right;
      font-size: 12px;
    }
    .doc-meta .title {
      font-size: 16px;
      font-weight: 700;
      color: #1d4ed8;
    }
    .doc-meta .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #334155;
      margin-top: 3px;
    }
    .note-box {
      margin-bottom: 12px;
      padding: 8px 12px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #f8fafc;
      font-size: 12px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11.5px;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 7px 8px;
      text-align: left;
    }
    th {
      background: #f1f5f9;
      color: #334155;
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    tfoot td {
      background: #f1f5f9;
      font-weight: 700;
      border-top: 2px solid #94a3b8;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .num { text-align: right; white-space: nowrap; }
    .bold { font-weight: 700; }
    .accent { color: #1d4ed8; }
    .badge-vor {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 4px;
      background: #fff1f2;
      color: #be123c;
      border: 1px solid #fecdd3;
      font-weight: 700;
      font-size: 10.5px;
      white-space: nowrap;
    }
    .badge-reg {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 4px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-weight: 600;
      font-size: 10.5px;
      white-space: nowrap;
    }
    .footer-meta {
      margin-top: 14px;
      font-size: 11px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
    }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <button class="print-btn" onclick="window.print()">${isHi ? 'प्रिंट / PDF सहेजें' : 'Print / Save PDF'}</button>
  </div>

  <div class="top-bar">
    <div class="brand">
      ${branding?.logoDataUrl ? `<img src="${escapeHtml(branding.logoDataUrl)}" alt="${companyName}" />` : ''}
      <div>
        <h1>${companyName}</h1>
        ${companyAddress}
        ${companyMeta ? `<p class="mono">${companyMeta}</p>` : ''}
      </div>
    </div>
    <div class="doc-meta">
      <div class="title">${isHi ? 'क्रय आदेश (PO) ड्राफ्ट' : 'PURCHASE ORDER DRAFT'}</div>
      <div class="mono">${safePo}</div>
      <div class="mono">${isHi ? 'दिनांक:' : 'Date:'} ${safeDate}</div>
    </div>
  </div>

  ${
    supplierNote?.trim()
      ? `<div class="note-box"><strong>${isHi ? 'आपूर्तिकर्ता / संदर्भ:' : 'Supplier / Reference:'}</strong> ${escapeHtml(supplierNote.trim())}</div>`
      : ''
  }

  <table>
    <thead>
      <tr>
        <th class="num">${isHi ? 'क्र.' : 'Sr No'}</th>
        <th>${isHi ? 'पार्ट नंबर' : 'Part Number'}</th>
        <th>${isHi ? 'पार्ट विवरण' : 'Part Description'}</th>
        <th class="num">${isHi ? 'वर्तमान स्टॉक' : 'Current Stock'}</th>
        <th class="num">${isHi ? 'न्यूनतम स्टॉक' : 'Min Stock'}</th>
        <th class="num">${isHi ? 'ऑर्डर मात्रा' : 'Order Qty'}</th>
        <th>${isHi ? 'ऑर्डर प्रकार' : 'Order Type'}</th>
        <th>${isHi ? 'रैक स्थान' : 'Rack Locations'}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
    <tfoot>
      <tr>
        <td colspan="5" class="num">${isHi ? `कुल (${items.length} पार्ट्स · ${vorCount} VOR)` : `TOTAL (${items.length} Parts · ${vorCount} VOR Urgent)`}</td>
        <td class="mono num accent">${totalUnits}</td>
        <td colspan="2"></td>
      </tr>
    </tfoot>
  </table>

  <div class="footer-meta">
    <span>${isHi ? 'रैकस्टॉक स्मार्ट रीऑर्डर और क्रय आदेश ड्राफ्ट' : 'RackStock Smart Reorder & PO Draft'}</span>
    <span>${isHi ? 'निर्मित:' : 'Generated:'} ${generatedAt}</span>
  </div>
</body>
</html>`;
}

export function downloadPrintablePoHtml(html: string, draftDate: string): void {
  const safeDate = (draftDate || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `RackStock_PO_Draft_${safeDate}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
