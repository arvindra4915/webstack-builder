import type { ExtractedInvoiceData, ExtractedInvoiceItem } from './invoiceExtractionHelpers.ts';

export interface CatalogPartLite {
  partNumber: string;
  description: string;
  unit?: string;
  unitPrice?: number;
  barcode?: string;
  alternatePartNos?: string[];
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
  /^(?:tax\s+invoice|invoice|issued\s+under|gst\s+invoice|cash\s+memo|delivery\s+challan|challan|original|duplicate|triplicate|buyer|bill\s+to|ship\s+to|consignee|customer|account\s+name|vehicle\s*\/?\s*order|gate\s+pass|\*\s*gate\s+pass|gstin|pan\s*:|state\s*:|date|dated|invoice\s+no|bill\s+no|page\s+\d|subject\s+to|terms|e\.?\s*&\s*o\.?\s*e|irn\s*:|ack\s*(?:no|date)|e-?way|vehicle\s+no|mobile|phone|tel|email|www\.|http|for\s+(?:recipient|supplier|insurance|usage))/i;

const DMS_TRAILING_COL_RE =
  /\s+(?:Paid|Warranty|AMC|FMS|Goodwill|Free|FOC|Insurance)(?:\s+[YN])?\s*$/i;

const SUMMARY_LINE_RE =
  /\b(?:sub\s*-?\s*total|grand\s+total|net\s+total|total\s+amount|total\s+qty|total\s*:|cgst|sgst|igst|utgst|round\s*off|taxable\s+(?:value|amount)|amount\s+in\s+words|bank\s+details|ifsc|a\/c\s+no|authorised\s+signatory|authorized\s+signatory|declaration|hsn\s+summary)\b/i;

const COMMON_HSN_PREFIXES = /^(?:8708|8421|8409|8482|8483|8484|8511|8512|8536|8544|8703|8704|2710|3403|3819|3820|4010|4011|4016|6813|7007|7009|7318|7320|9029|9031|9987|9954)/;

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
  'DESC',
  'DESCRIPTION',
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
]);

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

function extractSupplierName(lines: string[]): string {
  // Pass 1: Explicit seller / dealer labels common in Tata Motors & automotive DMS invoices
  // (e.g., "Account Name : 2089354-Sv&Pa-Indore-IndMot" or "For 2089354-Sv&Pa-Indore-IndMot").
  for (const line of lines) {
    const acctMatch = line.match(
      /\bAccount\s+Name\s*:\s*([A-Za-z0-9][A-Za-z0-9&.,'()/-]{3,80}?)(?=\s+(?:Invoice|Bill|Date|Amount|Rs\.?|Job|Order|Gate\s+Pass|PAN|GSTIN)|$)/i
    );
    if (acctMatch && acctMatch[1]) {
      const val = acctMatch[1].trim();
      if (!SKIP_SUPPLIER_RE.test(val) && val.length >= 4) return val.slice(0, 120);
    }
  }

  for (const line of lines) {
    const forDealerMatch = line.match(
      /\bFor\s+(\d{4,}-[A-Za-z0-9&.,'()/-]{3,80})(?=\s+(?:Customer|Authorized|Prepared|Date|Gate|\*)|$)/i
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

  // Pass 2: Standard vendor header lines on top of GST invoices
  const headerSlice = lines.slice(0, 16);
  let fallback = '';

  for (const line of headerSlice) {
    if (line.length < 3 || line.length > 90) continue;
    if (SKIP_SUPPLIER_RE.test(line)) continue;
    if (/\b(?:original|duplicate|triplicate)\s*:/i.test(line)) continue;
    if (/^\d[\d\s./-]*$/.test(line)) continue;
    if (/\b\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z\d]\b/i.test(line)) continue; // GSTIN line
    if (/@/.test(line)) continue;

    // Strip leading "M/s" or "Supplier:" label if present
    const cleaned = line
      .replace(/^(?:m\/s\.?|supplier\s*name?|vendor\s*name?|seller|from)\s*[:.-]?\s*/i, '')
      .trim();
    if (cleaned.length < 3 || SKIP_SUPPLIER_RE.test(cleaned)) continue;

    // Prefer lines containing typical Indian business identifiers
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
      // Label at end of line, value on next line
      if (pattern.source.endsWith('$') && pattern.test(line) && i + 1 < lines.length) {
        const nextVal = cleanRefToken(lines[i + 1].split(/\s{2,}/)[0] || '');
        if (nextVal && nextVal.length >= 2) return nextVal;
      }
    }
  }
  return '';
}

function parsePositiveNumbers(text: string): number[] {
  const matches = text.match(/\b\d{1,3}(?:,\d{2,3})*(?:\.\d{1,3})?\b|\b\d+(?:\.\d{1,3})?\b/g) || [];
  const nums: number[] = [];
  for (const m of matches) {
    const n = Number(m.replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) nums.push(n);
  }
  return nums;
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
    const u = unitMatch[1].toUpperCase();
    unit = u === 'NO' ? 'NOS' : u === 'PC' ? 'PCS' : u === 'SETS' ? 'SET' : u === 'LTRS' || u === 'LT' ? 'LTR' : u;
  }

  // Prefer explicit qty right before unit (e.g., "4 NOS" or "2.5 LTR")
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

  const tailNums = parsePositiveNumbers(rateCandidateText).filter((n) => !looksLikeHsnCode(String(Math.round(n))) || n < 1000);
  if (!qtyBeforeUnit && tailNums.length >= 2) {
    // Common column order: [Qty] [Rate] [Tax%] [Amount]
    const firstSmall = tailNums.find((n) => n <= 500 && !String(n).includes('.00'));
    if (firstSmall !== undefined) {
      quantity = Math.round(firstSmall * 1000) / 1000;
    }
  }

  // Pick unit rate heuristically (prefer decimal price or value where qty * rate ≈ last total)
  let unitRate: number | undefined;
  const allTail = parsePositiveNumbers(rateCandidateText);
  if (allTail.length === 1) {
    unitRate = Math.round(allTail[0] * 100) / 100;
  } else if (allTail.length >= 2) {
    // Check if any candidate satisfies candidate * quantity ≈ another larger value (within 25% for GST)
    let matchedRate: number | undefined;
    for (let i = 0; i < allTail.length - 1; i += 1) {
      const r = allTail[i];
      if (r <= 0 || r === 18 || r === 28 || r === 12 || r === 5) continue;
      for (let j = i + 1; j < allTail.length; j += 1) {
        const tot = allTail[j];
        const expected = r * quantity;
        if (expected > 0 && Math.abs(tot - expected) / expected <= 0.35) {
          matchedRate = r;
          break;
        }
      }
      if (matchedRate !== undefined) break;
    }
    unitRate = Math.round((matchedRate ?? allTail[0]) * 100) / 100;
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

  // Pass 1: Catalog-first exact matching (highest precision on automotive OEM numbers)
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
    if (/\b(?:part\s*no|item\s*code|description\s+of\s+goods|particulars|hsn\/sac)\b/i.test(line)) {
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

    // Remove leading serial number like "1." or "01 "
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
      // Must contain at least one digit AND be either OEM long digit code (>=9 digits) or alphanumeric
      const hasDigit = /\d/.test(clean);
      const hasLetter = /[A-Z]/.test(clean);
      if (hasDigit && (hasLetter || (/^\d{9,18}$/.test(clean) && !/^\d{10}$/.test(clean)))) {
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
