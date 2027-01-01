import type { ExtractedInvoiceData, ExtractedInvoiceItem } from './invoiceExtractionHelpers.ts';

export interface CatalogPartLite {
  partNumber: string;
  description: string;
  unit?: string;
  unitPrice?: number;
  barcode?: string;
  alternatePartNos?: string[];
}

export interface PositionedTextItem {
  x: number;
  y: number;
  w?: number;
  str: string;
}

export interface PositionedPdfRow {
  y: number;
  items: PositionedTextItem[];
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

const KNOWN_UNITS = new Set([
  'PCS',
  'PC',
  'NOS',
  'NO',
  'SET',
  'SETS',
  'LTR',
  'LTRS',
  'LT',
  'KG',
  'KGS',
  'MTR',
  'MTRS',
  'BOX',
  'PKT',
  'PAIR',
  'UNIT',
  'EA',
  'BAG',
  'CAN',
  'DRUM',
]);

const SKIP_SUPPLIER_RE =
  /^(?:tax\s+invoice|invoice|issued\s+under|gst\s+invoice|cash\s+memo|delivery\s+challan|challan|original|duplicate|triplicate|buyer|bill\s+to|ship\s+to|consignee|customer|account\s+name|vehicle\s*\/?\s*order|vehicle\s*\/?\s*goods|gate\s+pass|\*\s*gate\s+pass|gstin|pan\s*:|state\s*:|date|dated|invoice\s+no|bill\s+no|page\s+\d|subject\s+to|terms|e\.?\s*&\s*o\.?\s*e|irn\s*:|ack\s*(?:no|date)|e-?way|vehicle\s+no|mobile|phone|tel|email|www\.|http|prepared\s+by|customer'?s?\s+sign|authori[sz]ed\s+sign|for\s+(?:recipient|supplier|insurance|usage))/i;

const DMS_TRAILING_COL_RE =
  /\s+(?:Paid|Warranty|AMC|FMS|Goodwill|Free|FOC|Insurance)(?:\s+[YN])?\s*$/i;

const SUMMARY_LINE_RE =
  /\b(?:sub\s*-?\s*total|grand\s+total|net\s+total|total\s+amount|total\s+qty|total\s*:|parts\s+net\s+taxable|final\s+parts\s+invoice|final\s+labour\s+invoice|cgst\s*@|sgst\s*@|igst\s*@|utgst\s*@|round\s*off|taxable\s+(?:value|amount)|amount\s+in\s+words|bank\s+details|ifsc|a\/c\s+no|authorised\s+signatory|authorized\s+signatory|authorized\s+signature|authorised\s+signature|terms\s+and\s+conditions|loyalty\s+info|declaration|hsn\s+summary)\b/i;

const COMMON_HSN_PREFIXES =
  /^(?:8708|8421|8409|8482|8483|8484|8511|8512|8536|8544|8703|8704|2710|3403|3819|3820|4010|4011|4016|6813|7007|7009|7318|7320|9029|9031|9987|9954)/;

const NON_PART_CODE_WORDS = new Set([
  'TAX',
  'GST',
  'GSTIN',
  'CGST',
  'SGST',
  'IGST',
  'UTGST',
  'HSN',
  'SAC',
  'TOTAL',
  'DATE',
  'DATED',
  'BILL',
  'INVOICE',
  'NUMBER',
  'QTY',
  'QUANTITY',
  'RATE',
  'PRICE',
  'AMOUNT',
  'DISC',
  'DISCOUNT',
  'IFSC',
  'NEFT',
  'RTGS',
  'UPI',
  'BANK',
  'CODE',
  'NAME',
  'STATE',
  'PLACE',
  'SUPPLY',
  'MOBILE',
  'PHONE',
  'EMAIL',
  'PAGE',
  'PART',
  'PART#',
  'DESC',
  'DESCRIPTION',
  'PARTICULARS',
  'UNIT',
  'UOM',
  'MRP',
  'NET',
  'GROSS',
  'INDIA',
  'ROAD',
  'DIST',
  'MOTOR',
  'MOTORS',
  'AUTO',
  'SPARES',
  'LIMITED',
  'PRIVATE',
  'ENTERPRISES',
  'ORDER',
  'CHALLAN',
  'PAID',
]);

const TABLE_HEADER_RE =
  /\b(?:part\s*#|part\s*no|part\/job|part\s*code|item\s*code|particulars|description\s+of\s+goods|hsn\/sac)\b/i;

function normalizeLine(raw: string): string {
  return raw.replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanRefToken(raw: string): string {
  return raw
    .replace(/^[:#.\-\s/]+/, '')
    .replace(/[,;:\s]+$/, '')
    .trim()
    .slice(0, 60);
}

function normalizeUnitToken(raw: string): string {
  const u = raw.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!u || !KNOWN_UNITS.has(u)) return '';
  if (u === 'NO') return 'NOS';
  if (u === 'PC') return 'PCS';
  if (u === 'SETS') return 'SET';
  if (u === 'LTRS' || u === 'LT') return 'LTR';
  if (u === 'KGS') return 'KG';
  if (u === 'MTRS') return 'MTR';
  return u;
}

function parseNumberValue(raw: string): number | undefined {
  const cleaned = raw.replace(/[,₹\s]/g, '').replace(/[^0-9.-]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Normalizes Indian invoice date strings (DD/MM/YYYY, DD-MM-YYYY, DD-MMM-YYYY, YYYY-MM-DD)
 * into YYYY-MM-DD. Returns empty string if unparseable.
 */
export function normalizeInvoiceDateString(raw: string): string {
  const s = normalizeLine(raw);
  if (!s) return '';

  const isoMatch = s.match(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/);
  if (isoMatch) {
    const yyyy = Number(isoMatch[1]);
    const mm = Number(isoMatch[2]);
    const dd = Number(isoMatch[3]);
    if (yyyy >= 2000 && yyyy <= 2100 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  const dmyMatch = s.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/);
  if (dmyMatch) {
    const dd = Number(dmyMatch[1]);
    const mm = Number(dmyMatch[2]);
    let yyyy = Number(dmyMatch[3]);
    if (yyyy < 100) yyyy += 2000;
    if (yyyy >= 2000 && yyyy <= 2100 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  const dMonYMatch = s.match(
    /\b(\d{1,2})[\s./-]([A-Za-z]{3,9})[\s.,/-]+(\d{2,4})\b/
  );
  if (dMonYMatch) {
    const dd = Number(dMonYMatch[1]);
    const mon = MONTH_MAP[dMonYMatch[2].toLowerCase()];
    let yyyy = Number(dMonYMatch[3]);
    if (yyyy < 100) yyyy += 2000;
    if (mon && yyyy >= 2000 && yyyy <= 2100 && dd >= 1 && dd <= 31) {
      return `${yyyy}-${mon}-${String(dd).padStart(2, '0')}`;
    }
  }

  return '';
}

export function looksLikeHsnCode(token: string): boolean {
  const clean = token.replace(/[^0-9A-Z]/gi, '').toUpperCase();
  if (!/^\d{4,8}$/.test(clean)) return false;
  if (clean.length === 4 || clean.length === 6) return true;
  return COMMON_HSN_PREFIXES.test(clean);
}

function cleanSupplierCandidate(raw: string): string {
  return raw
    .replace(/\b(?:Customer'?s?\s+Sign\w*|Prepared\s+By|Authorized\s+Sign\w*|Authorised\s+Sign\w*|Date\s*:.*)$/i, '')
    .replace(/^(?:for|m\/s\.?|supplier\s*name?|vendor\s*name?|seller|from)\s*[:.-]?\s*/i, '')
    .replace(/^[-–:.\s]+|[-–:\s]+$/g, '')
    .trim();
}

function extractSupplierName(lines: string[]): string {
  // Pass 1: Directly above "Authorized signatory" / "Authorized signature"
  // (Handles both "For 2089354-Sv&Pa-Indore-IndMot" and "Shree Ram Motors Pvt. Ltd.")
  for (let i = 0; i < lines.length; i += 1) {
    if (/authori[sz]ed\s+signat(?:ory|ure)/i.test(lines[i])) {
      for (let back = 1; back <= 4 && i - back >= 0; back += 1) {
        const prev = lines[i - back];
        if (!prev || prev.length < 3) continue;
        if (
          /^(?:customer'?s?\s+sign|prepared\s+by|date\s*:|vehicle\s*\/?\s*goods|terms|e\.?\s*&\s*o\.?\s*e|\d+\)\s)/i.test(
            prev
          )
        ) {
          continue;
        }
        const cleaned = cleanSupplierCandidate(prev);
        if (
          cleaned.length >= 4 &&
          !/^(?:recipient|supplier|office|original|duplicate|triplicate|insurance|usage)/i.test(
            cleaned
          ) &&
          !SKIP_SUPPLIER_RE.test(cleaned) &&
          !/^\d+$/.test(cleaned)
        ) {
          return cleaned.slice(0, 120);
        }
      }
    }
  }

  // Pass 2: Explicit "Account Name :" label (Gate Pass / Tata DMS invoices)
  for (const line of lines) {
    const acctMatch = line.match(
      /\bAccount\s+Name\s*:\s*([A-Za-z0-9][A-Za-z0-9&.,'()/-]{3,80}?)(?=\s+(?:Invoice|Bill|Date|Amount|Rs\.?|Job|Order|Gate\s+Pass|PAN|GSTIN)|$)/i
    );
    if (acctMatch && acctMatch[1]) {
      const val = acctMatch[1].trim();
      if (!SKIP_SUPPLIER_RE.test(val) && val.length >= 4) return val.slice(0, 120);
    }
  }

  // Pass 3: Explicit "For <dealer-code-name>" or standalone "For <Company>"
  for (const line of lines) {
    const forDealerMatch = line.match(
      /\bFor\s+(\d{4,}-[A-Za-z0-9&.,'()/-]{3,80})(?=\s+(?:Customer|Authorized|Authorised|Prepared|Date|Gate|\*)|$)/i
    );
    if (forDealerMatch && forDealerMatch[1]) {
      return forDealerMatch[1].trim().slice(0, 120);
    }
  }

  for (const line of lines) {
    const forCompanyMatch = line.match(
      /^For\s+([A-Za-z0-9][A-Za-z0-9&.,'()/-]+(?:\s+[A-Za-z0-9&.,'()/-]+){0,6})\s*$/i
    );
    if (forCompanyMatch && forCompanyMatch[1]) {
      const val = forCompanyMatch[1].trim();
      if (
        val.length >= 4 &&
        !/^(?:recipient|supplier|office|original|duplicate|triplicate|insurance|usage)/i.test(val) &&
        !SKIP_SUPPLIER_RE.test(val)
      ) {
        return val.slice(0, 120);
      }
    }
  }

  // Pass 4: Standard vendor header lines on top of GST invoices
  const headerSlice = lines.slice(0, 16);
  let fallback = '';

  for (const line of headerSlice) {
    if (line.length < 3 || line.length > 90) continue;
    if (SKIP_SUPPLIER_RE.test(line)) continue;
    if (/\b(?:original|duplicate|triplicate)\s*:/i.test(line)) continue;
    if (/^\d[\d\s./-]*$/.test(line)) continue;
    if (/\b\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z\d]\b/i.test(line)) continue; // GSTIN line
    if (/@/.test(line)) continue;

    const cleaned = cleanSupplierCandidate(line);
    if (cleaned.length < 3 || SKIP_SUPPLIER_RE.test(cleaned)) continue;

    if (
      /\b(?:pvt|private|ltd|limited|llp|motors|auto|spares|parts|enterprises|traders|trading|agencies|agency|services|industries|corp|co\.?)\b/i.test(
        cleaned
      )
    ) {
      return cleaned.slice(0, 120);
    }

    if (!fallback && /[A-Za-z]{3,}/.test(cleaned)) {
      fallback = cleaned.slice(0, 120);
    }
  }

  return fallback;
}

function extractLabeledValue(lines: string[], patterns: RegExp[]): string {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const pattern of patterns) {
      const m = line.match(pattern);
      if (m && m[1]) {
        const val = cleanRefToken(m[1]);
        if (val && val.length >= 2 && !/^(?:no|date|dated|gst|tax|invoice|bill|po|order)$/i.test(val)) {
          return val;
        }
      }
      if (pattern.source.endsWith('$') && pattern.test(line) && i + 1 < lines.length) {
        const nextVal = cleanRefToken(lines[i + 1].split(/\s{2,}/)[0] || '');
        if (nextVal && nextVal.length >= 2) return nextVal;
      }
    }
  }
  return '';
}

function extractTrailingQtyRateUnit(segment: string): {
  quantity: number;
  unit: string;
  unitRate?: number;
} {
  let unit = 'PCS';
  const unitMatch = segment.match(
    /\b(PCS|PC|NOS|NO|SET|SETS|LTR|LTRS|LT|KG|KGS|MTR|MTRS|BOX|PKT|PAIR|UNIT|EA|BAG|CAN|DRUM)\b/i
  );
  if (unitMatch) {
    unit = normalizeUnitToken(unitMatch[1]) || 'PCS';
  }

  // Case 1: Explicit qty right before unit (e.g., "4 NOS" or "2.5 LTR")
  let quantity = 1;
  let rateCandidateText = segment;
  const qtyBeforeUnit = segment.match(
    /\b(\d+(?:\.\d{1,3})?)\s*(?:PCS|PC|NOS|NO|SET|SETS|LTR|LTRS|LT|KG|KGS|MTR|MTRS|BOX|PKT|PAIR|UNIT|EA|BAG|CAN|DRUM)\b/i
  );
  if (qtyBeforeUnit) {
    const q = Number(qtyBeforeUnit[1]);
    if (Number.isFinite(q) && q > 0 && q <= 10000) {
      quantity = Math.round(q * 1000) / 1000;
      rateCandidateText = segment.slice((qtyBeforeUnit.index ?? 0) + qtyBeforeUnit[0].length);
    }
  }

  const rawNumMatches =
    rateCandidateText.match(/\b\d{1,3}(?:,\d{2,3})*(?:\.\d{1,3})?\b|\b\d+(?:\.\d{1,3})?\b/g) || [];
  const allNums: Array<{ val: number; isDecimal: boolean; raw: string }> = [];
  for (const m of rawNumMatches) {
    const val = Number(m.replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) {
      allNums.push({ val, isDecimal: m.includes('.'), raw: m });
    }
  }

  // Case 2: No explicit unit token — remove Qty from the rate candidates so Qty is NEVER picked as Rate!
  let qtyIdx = -1;
  if (!qtyBeforeUnit && allNums.length >= 2) {
    for (let i = 0; i < allNums.length; i += 1) {
      const n = allNums[i];
      if (!n.isDecimal && n.val <= 500 && !looksLikeHsnCode(n.raw)) {
        quantity = Math.round(n.val * 1000) / 1000;
        qtyIdx = i;
        break;
      }
    }
  }

  // Never drop decimal/comma prices (like 4,413.00 or 1450.00) as HSN codes!
  const ratePool = allNums
    .filter((_, idx) => idx !== qtyIdx)
    .filter((n) => n.isDecimal || n.raw.includes(',') || !looksLikeHsnCode(n.raw) || n.val < 1000)
    .map((x) => x.val);

  let unitRate: number | undefined;
  if (ratePool.length === 1) {
    unitRate = Math.round(ratePool[0] * 100) / 100;
  } else if (ratePool.length >= 2) {
    // Prefer a rate candidate where rate * quantity ≈ another amount (allowing discount/GST margin)
    let matchedRate: number | undefined;
    for (let i = 0; i < ratePool.length - 1; i += 1) {
      const r = ratePool[i];
      if (r <= 0 || r === 5 || r === 12 || r === 18 || r === 28) continue;
      for (let j = i + 1; j < ratePool.length; j += 1) {
        const tot = ratePool[j];
        const expected = r * quantity;
        if (expected > 0 && Math.abs(tot - expected) / expected <= 0.35) {
          matchedRate = r;
          break;
        }
      }
      if (matchedRate !== undefined) break;
    }
    const decimalFirst = allNums.find((n, idx) => idx !== qtyIdx && n.isDecimal && n.val > 0)?.val;
    unitRate = Math.round((matchedRate ?? decimalFirst ?? ratePool[0]) * 100) / 100;
  }

  return { quantity, unit, unitRate };
}

function buildCatalogLookup(catalogParts: readonly CatalogPartLite[]): Map<string, CatalogPartLite> {
  const map = new Map<string, CatalogPartLite>();
  for (const p of catalogParts) {
    const keys = [p.partNumber, p.barcode, ...(p.alternatePartNos || [])];
    for (const k of keys) {
      const clean = (k || '').trim().toUpperCase().replace(/\s+/g, '');
      if (clean.length >= 4 && !map.has(clean)) {
        map.set(clean, p);
      }
    }
  }
  return map;
}

type ColumnRole = 'sno' | 'hsn' | 'part' | 'desc' | 'type' | 'uom' | 'float' | 'qty' | 'rate' | 'other';

interface DetectedColumn {
  role: ColumnRole;
  xCenter: number;
  xMin: number;
  xMax: number;
}

function classifyHeaderText(text: string): ColumnRole | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/^s\.?\s*no\.?$|^sr\.?\s*no\.?$|^sl\.?\s*no\.?$|^s$|^no$/i.test(t)) return 'sno';
  if (/hsn|sac/i.test(t)) return 'hsn';
  if (/(?:part\s*#|part\s*no|part\/job|part\s*code|item\s*code|sku)/i.test(t)) return 'part';
  if (/particulars|description|item\s*name/i.test(t)) return 'desc';
  if (/^type$/i.test(t)) return 'type';
  if (/uom|unit/i.test(t)) return 'uom';
  if (/^float$/i.test(t)) return 'float';
  if (/^qty$|^quantity$|billed\s*qty/i.test(t)) return 'qty';
  if (/^rate$|unit\s*price|^price$|mrp/i.test(t)) return 'rate';
  if (/total|extra|disc|taxable|cgst|sgst|igst|amount|amt/i.test(t)) return 'other';
  return null;
}

function buildColumnRanges(rawCols: Array<{ role: ColumnRole; x: number; w: number }>): DetectedColumn[] {
  // Sort left-to-right and keep ONLY the FIRST `rate` column (before CGST/SGST tax Rate % columns!)
  const sorted = rawCols.slice().sort((a, b) => a.x - b.x);
  const kept: Array<{ role: ColumnRole; xCenter: number }> = [];
  let seenRate = false;
  let seenPart = false;
  let seenDesc = false;
  let seenQty = false;

  for (const col of sorted) {
    if (col.role === 'rate') {
      if (seenRate) {
        kept.push({ role: 'other', xCenter: col.x + col.w / 2 });
        continue;
      }
      seenRate = true;
    }
    if (col.role === 'part') {
      if (seenPart) continue;
      seenPart = true;
    }
    if (col.role === 'desc') {
      if (seenDesc) continue;
      seenDesc = true;
    }
    if (col.role === 'qty') {
      if (seenQty) continue;
      seenQty = true;
    }
    kept.push({ role: col.role, xCenter: col.x + col.w / 2 });
  }

  return kept.map((c, idx) => {
    const prev = kept[idx - 1];
    const next = kept[idx + 1];
    const xMin = prev ? (prev.xCenter + c.xCenter) / 2 : -Infinity;
    const xMax = next ? (c.xCenter + next.xCenter) / 2 : Infinity;
    return {
      role: c.role,
      xCenter: c.xCenter,
      xMin,
      xMax,
    };
  });
}

/**
 * Extracts invoice line items directly from PDF positioned rows by aligning each cell's
 * X-coordinate to the real detected table header columns (Part# / Part/Job Code, Particulars,
 * UoM, Qty, Rate). Accurate even for 10-digit OEM part codes, wrapped descriptions, and
 * invoices with extra Disc/CGST/SGST columns.
 */
export function extractItemsFromPositionedPdfRows(
  pageRows: readonly (readonly PositionedPdfRow[])[],
  catalogParts: readonly CatalogPartLite[] = []
): ExtractedInvoiceItem[] {
  const catalogMap = buildCatalogLookup(catalogParts);
  const items: ExtractedInvoiceItem[] = [];
  const seenKeys = new Set<string>();

  for (const rows of pageRows) {
    // Locate the header row containing at least part/desc AND qty/rate
    let headerIdx = -1;
    let columns: DetectedColumn[] = [];

    for (let i = 0; i < rows.length; i += 1) {
      const rowText = rows[i].items.map((it) => it.str).join(' ');
      if (!TABLE_HEADER_RE.test(rowText)) continue;
      if (!/\b(?:qty|quantity|rate|price|particulars|description)\b/i.test(rowText)) continue;

      const rawCols: Array<{ role: ColumnRole; x: number; w: number }> = [];
      for (const it of rows[i].items) {
        const role = classifyHeaderText(it.str);
        if (role) {
          rawCols.push({ role, x: it.x, w: it.w ?? it.str.length * 4.5 });
        }
      }
      // Also peek 1 line below for split 2-line headers (e.g., "Part/Job" + "Code")
      const rolesFound = new Set(rawCols.map((c) => c.role));
      if (rolesFound.has('part') && (rolesFound.has('qty') || rolesFound.has('rate'))) {
        headerIdx = i;
        columns = buildColumnRanges(rawCols);
        break;
      }
    }

    if (headerIdx < 0 || columns.length === 0) continue;

    // Skip sub-header row if immediately below (e.g. "Code | (Rate x Qty) | Chg | Amt | %")
    let dataStart = headerIdx + 1;
    if (dataStart < rows.length) {
      const subText = rows[dataStart].items.map((it) => it.str).join(' ');
      if (/\b(?:code|rate\s*x\s*qty|incl\.?\s*taxes|amount)\b/i.test(subText) && !/\d{4,}/.test(subText)) {
        dataStart += 1;
      }
    }

    for (let i = dataStart; i < rows.length; i += 1) {
      const row = rows[i];
      const fullText = row.items.map((it) => it.str).join(' ').trim();
      if (!fullText) continue;
      if (SUMMARY_LINE_RE.test(fullText)) break;
      if (/^For\s+\S+/i.test(fullText)) break;

      const bucket: Record<ColumnRole, string[]> = {
        sno: [],
        hsn: [],
        part: [],
        desc: [],
        type: [],
        uom: [],
        float: [],
        qty: [],
        rate: [],
        other: [],
      };

      for (const it of row.items) {
        const s = it.str.trim();
        if (!s) continue;
        const cx = it.x + (it.w ?? s.length * 4) / 2;
        let matched = columns.find((col) => cx >= col.xMin && cx < col.xMax);
        if (!matched) {
          matched = columns.reduce((best, col) =>
            Math.abs(col.xCenter - cx) < Math.abs(best.xCenter - cx) ? col : best
          );
        }
        bucket[matched.role].push(s);
      }

      const rawPart = bucket.part
        .join('')
        .replace(/^[,.;:()]+|[,.;:()]+$/g, '')
        .trim()
        .toUpperCase();
      const rawDesc = bucket.desc.join(' ').replace(/\s+/g, ' ').trim();
      const rawQty = bucket.qty.join(' ').trim();
      const rawRate = bucket.rate.join(' ').trim();
      const rawUom = bucket.uom.join(' ').trim();

      // Handle wrapped description continuation line (no part code, no qty, only desc text)
      if (!rawPart && !rawQty && !rawRate && rawDesc && items.length > 0) {
        items[items.length - 1].description = `${items[items.length - 1].description} ${rawDesc}`.slice(0, 160);
        continue;
      }

      if (!rawPart || rawPart.length < 3) continue;
      if (NON_PART_CODE_WORDS.has(rawPart)) continue;
      if (looksLikeHsnCode(rawPart) && !catalogMap.has(rawPart)) continue;

      const qtyVal = parseNumberValue(rawQty);
      const rateVal = parseNumberValue(rawRate);
      if (qtyVal === undefined && rateVal === undefined) continue;

      const catalogHit =
        catalogMap.get(rawPart) || catalogMap.get(rawPart.replace(/[_/-]/g, ''));

      const finalPn = (catalogHit?.partNumber || rawPart).toUpperCase();
      const rowKey = `${finalPn}:${items.length}`;
      if (seenKeys.has(finalPn)) continue;
      seenKeys.add(finalPn);
      seenKeys.add(rowKey);

      const cleanDesc = rawDesc
        .replace(DMS_TRAILING_COL_RE, '')
        .replace(DMS_TRAILING_COL_RE, '')
        .trim();

      items.push({
        partNumber: finalPn,
        description: (cleanDesc || catalogHit?.description || finalPn).slice(0, 160),
        quantity: qtyVal !== undefined ? Math.round(qtyVal * 1000) / 1000 : 1,
        unit: normalizeUnitToken(rawUom) || catalogHit?.unit || 'PCS',
        unitRate:
          rateVal !== undefined ? Math.round(rateVal * 100) / 100 : catalogHit?.unitPrice,
      });
    }
  }

  return items.slice(0, 100);
}

/**
 * Parses raw OCR or PDF invoice text into structured RackStock GRN fields.
 * Pure & deterministic — safe to run in browser or Node unit tests.
 */
export function parseInvoiceOcrText(
  rawText: string,
  catalogParts: readonly CatalogPartLite[] = []
): ExtractedInvoiceData {
  const lines = rawText
    .split(/\r?\n/)
    .map(normalizeLine)
    .filter((l) => l.length > 0);

  const supplierName = extractSupplierName(lines);

  const billNumber = extractLabeledValue(lines, [
    /\b(?:tax\s+)?(?:invoice|inv\.?|bill)\s*(?:no\.?|number|ref\.?|#)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/_-]{1,35})/i,
    /\binv\s*#\s*([A-Z0-9][A-Z0-9/_-]{1,35})/i,
  ]);

  let billDate = '';
  for (const line of lines) {
    if (/\b(?:invoice|inv\.?|bill)\s*date\b|\bdated\b/i.test(line)) {
      const d = normalizeInvoiceDateString(line);
      if (d) {
        billDate = d;
        break;
      }
    }
  }
  if (!billDate) {
    for (const line of lines.slice(0, 18)) {
      const d = normalizeInvoiceDateString(line);
      if (d) {
        billDate = d;
        break;
      }
    }
  }

  const poNumber = extractLabeledValue(lines, [
    /\b(?:customer\s+)?(?:p\.?\s*o\.?|purchase\s+order)\s*(?:no\.?|number|#)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i,
    /\b(?:p\.?\s*o\.?|purchase\s+order)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i,
  ]);

  const orderNumber = extractLabeledValue(lines, [
    /\bjob\s*card\s*\/\s*(?:sales\s+)?order\s*(?:no\.?|number|ref\.?|#)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i,
    /\b(?:buyer(?:'s)?\s+order|sales\s+order|ord\.?|order)\s*(?:no\.?|number|ref\.?|#)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i,
  ]);

  const catalogMap = buildCatalogLookup(catalogParts);
  const items: ExtractedInvoiceItem[] = [];
  const seenParts = new Set<string>();

  // Pass 1: Catalog-first exact matching
  if (catalogMap.size > 0) {
    for (const line of lines) {
      if (SUMMARY_LINE_RE.test(line)) continue;
      const tokens = line.match(/[A-Z0-9][A-Z0-9/_-]{3,28}/gi) || [];
      let matchedPart: CatalogPartLite | null = null;
      let matchedToken = '';

      for (const tok of tokens) {
        const key = tok.toUpperCase().replace(/[^A-Z0-9/_-]/g, '');
        const hit = catalogMap.get(key) || catalogMap.get(key.replace(/[_/-]/g, ''));
        if (hit) {
          matchedPart = hit;
          matchedToken = tok;
          break;
        }
      }

      if (matchedPart && !seenParts.has(matchedPart.partNumber.toUpperCase())) {
        seenParts.add(matchedPart.partNumber.toUpperCase());
        const afterTokIdx = line.indexOf(matchedToken);
        const tail = afterTokIdx >= 0 ? line.slice(afterTokIdx + matchedToken.length) : line;
        const parsedNums = extractTrailingQtyRateUnit(tail);
        items.push({
          partNumber: matchedPart.partNumber.toUpperCase(),
          description: matchedPart.description,
          quantity: parsedNums.quantity,
          unit: matchedPart.unit || parsedNums.unit || 'PCS',
          unitRate: parsedNums.unitRate ?? matchedPart.unitPrice,
        });
      }
    }
  }

  // Pass 2: General table-row heuristic for non-catalog / new parts
  let inItemsSection = false;
  for (const line of lines) {
    if (TABLE_HEADER_RE.test(line)) {
      inItemsSection = true;
      continue;
    }
    if (SUMMARY_LINE_RE.test(line)) {
      if (inItemsSection) inItemsSection = false;
      continue;
    }
    if (!inItemsSection && !/\b(?:PCS|NOS|SET|LTR|KG|MTR|BOX|PKT|PAIR)\b/i.test(line)) {
      continue;
    }
    if (/\b(?:invoice|gstin|pan|bank|ifsc|date|order|phone|mobile|address|pin\s*code)\b/i.test(line)) {
      continue;
    }

    const stripped = line.replace(/^\s*\d{1,3}[.)]?\s+/, '');
    const tokens = stripped.split(/\s+/);
    if (tokens.length < 3) continue;

    let partIdx = -1;
    let candidatePn = '';
    for (let i = 0; i < Math.min(tokens.length, 4); i += 1) {
      const clean = tokens[i].replace(/^[,.;:()]+|[,.;:()]+$/g, '').toUpperCase();
      if (clean.length < 4 || clean.length > 26) continue;
      if (NON_PART_CODE_WORDS.has(clean)) continue;
      if (looksLikeHsnCode(clean)) continue;
      if (KNOWN_UNITS.has(clean)) continue;
      const hasDigit = /\d/.test(clean);
      const hasLetter = /[A-Z]/.test(clean);
      // Allow 10-digit OEM part codes inside the items table (only exclude pure short qty/rates)
      if (hasDigit && (hasLetter || /^\d{7,18}$/.test(clean))) {
        partIdx = i;
        candidatePn = clean;
        break;
      }
    }

    if (partIdx < 0 || !candidatePn || seenParts.has(candidatePn)) continue;

    const restTokens = tokens.slice(partIdx + 1);
    const descParts: string[] = [];
    let numStartIdx = restTokens.length;
    for (let i = 0; i < restTokens.length; i += 1) {
      const tok = restTokens[i].replace(/[,.;:()]/g, '').toUpperCase();
      if (
        looksLikeHsnCode(tok) ||
        KNOWN_UNITS.has(tok) ||
        /^\d+(?:\.\d{1,3})?$/.test(tok)
      ) {
        numStartIdx = i;
        break;
      }
      descParts.push(restTokens[i]);
    }

    const tailStr = restTokens.slice(numStartIdx).join(' ');
    if (!/\d/.test(tailStr)) continue;

    const parsedNums = extractTrailingQtyRateUnit(tailStr);
    const cleanedDesc = descParts
      .join(' ')
      .replace(/[-–:|]+$/, '')
      .replace(DMS_TRAILING_COL_RE, '')
      .replace(DMS_TRAILING_COL_RE, '')
      .trim();
    const description = cleanedDesc || candidatePn;

    seenParts.add(candidatePn);
    items.push({
      partNumber: candidatePn,
      description: description.slice(0, 140),
      quantity: parsedNums.quantity,
      unit: parsedNums.unit,
      unitRate: parsedNums.unitRate,
    });
  }

  return {
    supplierName,
    billNumber,
    billDate,
    poNumber,
    orderNumber,
    items: items.slice(0, 100),
  };
}
