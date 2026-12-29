export interface ParsedBarcodeSuccess {
  ok: true;
  partNumber: string;
  description: string;
  raw: string;
}

export interface ParsedBarcodeFailure {
  ok: false;
  error: string;
  raw: string;
}

export type ParsedBarcodeResult = ParsedBarcodeSuccess | ParsedBarcodeFailure;

export interface ParseBarcodeOptions {
  /**
   * When true, strictly requires a '#'-delimited Tata barcode containing both
   * a Part Number and a Description.
   */
  requireDescription?: boolean;
  language?: 'en' | 'hi';
}

function stripControlChars(value: string): string {
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ');
}

function normalizeWhitespace(value: string): string {
  return stripControlChars(value).replace(/\s+/g, ' ').trim();
}

function cleanPartSegment(value: string): string {
  return normalizeWhitespace(value);
}

function hasAlphanumeric(value: string): boolean {
  return /[A-Za-z0-9]/.test(value);
}

function isValidPartNumber(value: string): boolean {
  if (!value || value.length < 1 || value.length > 80) return false;
  return hasAlphanumeric(value);
}

function isValidDescription(value: string): boolean {
  if (!value || value.length < 2) return false;
  return /[A-Za-z]/.test(value);
}

function looksLikeTataPartCode(value: string): boolean {
  if (!value || value.length < 4 || value.length > 40) return false;
  if (/\s/.test(value)) return false;
  if (!/[A-Za-z0-9]/.test(value) || !/\d/.test(value)) return false;
  if (/^\d{1,2}[\/\-]\d{2,4}$/.test(value)) return false;
  if (/^\d+\.\d{1,2}$/.test(value)) return false;
  return true;
}

function looksLikeTataDescription(value: string): boolean {
  if (!value || value.length < 3) return false;
  if (!/[A-Za-z]{2,}/.test(value) && !(/[A-Za-z]/.test(value) && /\s/.test(value))) {
    return false;
  }
  if (/^(PCS|NOS|SET|KIT|BOX|LTR|KGS?|ML|EA|UNIT)$/i.test(value)) return false;
  if (/^\d{1,2}[\/\-]\d{2,4}$/.test(value)) return false;
  if (/^\d+\.\d{1,2}$/.test(value)) return false;
  return true;
}

function stripGluedTataDeliveryCode(description: string, nextSegment: string): string {
  const trimmed = normalizeWhitespace(description);
  if (!trimmed) return '';
  // When a USB HID scanner drops the '#' between Description and the 10-digit Tata SAP
  // delivery code (e.g. "assy. lift axle control valve bs3/4/68124462370" followed by "2087260"),
  // strip only the trailing 81xxxxxxxx / 82xxxxxxxx delivery code while keeping BS3/4/6 intact.
  const nextIsNumeric = /^\d{4,12}$/.test(nextSegment);
  if (nextIsNumeric) {
    const afterBs = trimmed.match(/^(.*?\bbs\s*\d(?:\s*\/\s*\d)*)[\s\-_\/]*(8[12]\d{8})$/i);
    if (afterBs && afterBs[1]) {
      return normalizeWhitespace(afterBs[1]);
    }
    const afterNonDigit = trimmed.match(/^(.*?[A-Za-z.\-_/)\]])\s*(8[12]\d{8})$/);
    if (afterNonDigit && afterNonDigit[1] && looksLikeTataDescription(afterNonDigit[1])) {
      return normalizeWhitespace(afterNonDigit[1]);
    }
  }
  return trimmed;
}

function commonPrefixLength(a: string, b: string): number {
  const maxLen = Math.min(a.length, b.length);
  let i = 0;
  while (i < maxLen && a[i].toLowerCase() === b[i].toLowerCase()) {
    i += 1;
  }
  return i;
}

const EXPLICIT_PART_PREFIX_RE =
  /^(?:P\s*\/\s*N|P\.?\s*N\.?|PART\s*(?:NO\.?|NUMBER|#)|PARTNO|ITEM\s*CODE|MATERIAL\s*(?:NO\.?|NUMBER|CODE)?|MAT\s*NO\.?|SKU|CAT\s*NO\.?|REF\s*NO\.?)\s*[:=\-#]?\s*(.+)$/i;

const EXPLICIT_DESC_PREFIX_RE =
  /^(?:DESC(?:RIPTION)?|PART\s*NAME|ITEM\s*(?:NAME|DESC(?:RIPTION)?)|MATERIAL\s*DESC(?:RIPTION)?|PROD(?:UCT)?\s*NAME|PRODUCT|NAME)\s*[:=\-]\s*(.+)$/i;

const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|org|net|co\.in|io|biz|info)\b(?:\/\S*)?/gi;

const DATE_TOKEN_RE =
  /^(?:\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}|\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{1,2}[\/.\-]\d{2,4})$/;

const PRICE_TOKEN_RE =
  /^(?:₹|rs\.?|inr)?\s*\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})$|^(?:₹|rs\.?|inr)\s*\d[\d,]*(?:\.\d{1,2})?$/i;

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;

const PURE_NUMBER_RE = /^[\d,.\s]+$/;

const NOISE_WORDS = new Set([
  // Prices / currency
  'MRP',
  'RS',
  'INR',
  'PRICE',
  'RATE',
  'AMT',
  'AMOUNT',
  'INCL',
  'TAX',
  'TAXES',
  'ALL',
  'OF',
  'MAX',
  'RETAIL',
  // Quantities & labels
  'QTY',
  'QUANTITY',
  'NOS',
  'NO',
  'PCS',
  'PC',
  'SET',
  'KIT',
  'PKD',
  'PACKED',
  'PACK',
  'PKG',
  'MFG',
  'MFD',
  'EXP',
  'DATE',
  'DT',
  'MONTH',
  'YEAR',
  'BATCH',
  'BNO',
  'LOT',
  'SERIAL',
  'SR',
  'SRNO',
  'SNO',
  'VENDOR',
  'SUPPLIER',
  'PLANT',
  'CODE',
  'GST',
  'GSTIN',
  'HSN',
  'EAN',
  'UPC',
  'UNIT',
  'UOM',
  'BOX',
  'LTR',
  'ML',
  'KG',
  'GM',
  'EA',
  'EACH',
  'WT',
  'NET',
  'GROSS',
  'PN',
  'DESC',
  'DESCRIPTION',
  'PARTNO',
  'REF',
  'ID',
  'SKU',
  'SAP',
  'DO',
  // Company names, generic terms & locations
  'INDIA',
  'IND',
  'LTD',
  'PVT',
  'LIMITED',
  'PRIVATE',
  'MOTORS',
  'MOTOR',
  'AUTOMOTIVE',
  'AUTO',
  'AUTOS',
  'GENUINE',
  'PARTS',
  'PART',
  'ORIGINAL',
  'SPARE',
  'SPARES',
  'OEM',
  'OES',
  'CORPORATION',
  'CORP',
  'CO',
  'COMPANY',
  'INDUSTRIES',
  'MANUFACTURED',
  'MARKETED',
  'BY',
  'FOR',
  'MUMBAI',
  'PUNE',
  'DELHI',
  'PITHAMPUR',
  'MANESAR',
  'GURGAON',
  'GURUGRAM',
  'CHENNAI',
  'HOSUR',
  'JAMSHEDPUR',
  'LUCKNOW',
  'NOIDA',
  'FARIDABAD',
  'CHAKAN',
  'PANTNAGAR',
  'SANAND',
  'DHARWAD',
  'BENGALURU',
  'BANGALORE',
  'HYDERABAD',
  'KOLKATA',
  'AHMEDABAD',
  'JAIPUR',
  'INDORE',
  'NAGPUR',
  'TATA',
  'EICHER',
  'VECV',
  'VOLVO',
  'MAHINDRA',
  'ASHOK',
  'LEYLAND',
  'BHARATBENZ',
  'BHARAT',
  'BENZ',
  'DAIMLER',
  'MARUTI',
  'SUZUKI',
  'MSIL',
  'HYUNDAI',
  'KIA',
  'HONDA',
  'HERO',
  'BAJAJ',
  'TVS',
  'ROYAL',
  'ENFIELD',
]);

function normalizeNoiseWord(word: string): string {
  return word.toUpperCase().replace(/[^A-Z]/g, '');
}

function isUrlLike(value: string): boolean {
  if (!value) return false;
  URL_RE.lastIndex = 0;
  return URL_RE.test(value);
}

function stripUrls(value: string): string {
  return normalizeWhitespace(value.replace(URL_RE, ' '));
}

function isDateOrPriceOrNumeric(value: string): boolean {
  const clean = normalizeWhitespace(value);
  if (!clean) return true;
  if (PURE_NUMBER_RE.test(clean)) return true;
  if (DATE_TOKEN_RE.test(clean)) return true;
  if (PRICE_TOKEN_RE.test(clean)) return true;
  if (/^₹/.test(clean)) return true;
  return false;
}

function isOnlyNoiseWords(value: string): boolean {
  const cleaned = value
    .replace(/\b(?:SR|S)\.\s*NO\.?\b/gi, 'SRNO')
    .replace(/\bP\s*\/\s*N\b/gi, 'PN')
    .replace(/₹/g, ' RS ');
  const tokens = cleaned
    .split(/[\s,;|:/\-_.()]+/)
    .map((tok) => tok.trim())
    .filter(Boolean);
  if (tokens.length === 0) return true;

  let meaningful = 0;
  for (const tok of tokens) {
    if (isDateOrPriceOrNumeric(tok)) continue;
    const upperAlpha = normalizeNoiseWord(tok);
    if (!upperAlpha) continue;
    if (NOISE_WORDS.has(upperAlpha)) continue;
    if (upperAlpha.length === 1 && !/\d/.test(tok)) continue;
    meaningful += 1;
  }
  return meaningful === 0;
}

function cleanNoiseFromSegment(segment: string): string {
  let out = stripUrls(segment);
  out = out.replace(/^[\s\-_:,;|/]+|[\s\-_:,;|/]+$/g, '');
  return normalizeWhitespace(out);
}

function scoreMultiBrandPartCode(rawToken: string): number {
  const token = rawToken
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    .toUpperCase();
  if (!token || token.length < 6 || token.length > 18) return 0;
  if (/\s/.test(token)) return 0;
  if (!/^[A-Z0-9][A-Z0-9\-\/]*[A-Z0-9]$/.test(token)) return 0;
  if (!/\d/.test(token)) return 0;
  if (isUrlLike(token)) return 0;
  if (DATE_TOKEN_RE.test(token)) return 0;
  if (PRICE_TOKEN_RE.test(token)) return 0;
  if (GSTIN_RE.test(token)) return 0;
  // Reject glued label+number like MRP450, QTY10, RS1250, LOT99, BATCH123
  if (/^(?:MRP|RS|INR|QTY|NOS|PCS|PKD|MFG|MFD|EXP|DATE|BATCH|LOT|SERIAL|SRNO|SNO|VENDOR|PLANT|CODE|GST|HSN|EAN|UPC|BOX)\d+$/i.test(token)) {
    return 0;
  }
  // Reject year-like tokens or price decimals
  if (/^\d+\.\d+$/.test(token)) return 0;

  // Brand-specific high-confidence patterns
  if (/^(?:IA|IB|IC|ID|IE|IF|MF)\d{6}[A-Z0-9]?$/.test(token)) return 100; // Eicher / VECV
  if (/^[AN]\d{10}[A-Z0-9]?$/.test(token)) return 100; // BharatBenz / Mercedes
  if (/^[A-Z]{2}\d{6}$/.test(token)) return 98; // Bajaj
  if (/^\d{5}-[A-Z0-9]{2,5}-[A-Z0-9]{2,5}$/.test(token)) return 100; // Honda / Hero / Hyundai
  if (/^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(token)) return 98; // Maruti / Hyundai / Kia
  if (/^\d{5}[A-Z][A-Z0-9]{4,7}$/.test(token)) return 98; // Maruti Suzuki (e.g. 13780M79G00)
  if (/^\d{12}$/.test(token)) return 95; // Tata 12-digit
  if (/^[A-Z0-9]{10,14}$/.test(token) && /[A-Z]/.test(token) && /\d/.test(token)) return 94; // Mahindra / Ashok Leyland
  if (/^[A-Z0-9]+[\-\/][A-Z0-9\-\/]+$/.test(token)) return 88;
  if (/[A-Z]/.test(token) && /\d/.test(token)) return 84;
  if (/^\d{6,18}$/.test(token)) return 70;
  return 0;
}

function isCleanMultiBrandDescription(rawCandidate: string, partNumber: string): boolean {
  const candidate = cleanNoiseFromSegment(rawCandidate);
  if (!candidate || candidate.length < 3 || candidate.length > 60) return false;
  if (partNumber && candidate.toUpperCase() === partNumber.toUpperCase()) return false;
  if (isUrlLike(candidate)) return false;
  if (isDateOrPriceOrNumeric(candidate)) return false;
  if (GSTIN_RE.test(candidate)) return false;
  // Require at least 3 letters
  const letterMatches = candidate.match(/[A-Za-z]/g);
  if (!letterMatches || letterMatches.length < 3) return false;
  // Reject if candidate itself is just a part code with no spaces
  if (!/\s/.test(candidate) && scoreMultiBrandPartCode(candidate) >= 84) return false;
  // Reject pure label-value noise like "QTY 2", "MFG 12/2026", "MRP RS 450", "BATCH AB12"
  if (/^(?:MRP|RS|INR|QTY|NOS|PCS|PKD|MFG|MFD|EXP|DATE|BATCH|LOT|SERIAL|SR\.?\s*NO|S\.?\s*NO|VENDOR|PLANT|CODE|GST|HSN|EAN|UPC)\b/i.test(candidate)) {
    return false;
  }
  if (isOnlyNoiseWords(candidate)) return false;
  return true;
}

function stripEmbeddedNoiseTokens(text: string, partNumber: string): string {
  const upperPn = partNumber.toUpperCase();
  const withoutUrls = stripUrls(text)
    .replace(/\b(?:SR|S)\.\s*NO\.?\b/gi, 'SRNO')
    .replace(/\bP\s*\/\s*N\b/gi, 'PN');
  const rawTokens = withoutUrls.split(/\s+/).filter(Boolean);
  const kept: string[] = [];

  for (let i = 0; i < rawTokens.length; i += 1) {
    const rawTok = rawTokens[i];
    const cleanTok = rawTok.replace(/^[^A-Za-z0-9₹]+|[^A-Za-z0-9]+$/g, '');
    if (!cleanTok) continue;
    if (upperPn && cleanTok.toUpperCase() === upperPn) continue;
    if (isUrlLike(rawTok) || isDateOrPriceOrNumeric(cleanTok) || GSTIN_RE.test(cleanTok)) {
      continue;
    }
    if (rawTok.includes(':') && /^(?:MRP|RS|INR|QTY|PKD|MFG|MFD|EXP|DATE|BATCH|LOT|SERIAL|SRNO|SNO|VENDOR|PLANT|CODE|GST|HSN)\s*:/i.test(rawTok)) {
      continue;
    }
    const alphaUpper = normalizeNoiseWord(cleanTok);
    if (alphaUpper && NOISE_WORDS.has(alphaUpper)) continue;
    if (/^(?:MRP|RS|INR|QTY|NOS|PCS|PKD|MFG|MFD|EXP|DATE|BATCH|LOT|SERIAL|SRNO|SNO|VENDOR|PLANT|CODE|GST|HSN)\d+$/i.test(cleanTok)) {
      continue;
    }
    kept.push(rawTok.replace(/^[,;|]+|[,;|]+$/g, ''));
  }

  return cleanNoiseFromSegment(kept.join(' '));
}

function normalizeDescriptionForOutput(value: string): string {
  return cleanNoiseFromSegment(value).slice(0, 60);
}

/**
 * Universal multi-brand spare-parts barcode / QR parser (fallback after Tata Motors priority parser).
 * Extracts ONLY two clean fields: `partNumber` and `description`, actively filtering out
 * MRP/prices, dates, qty/batch/mfg labels, URLs, company names, generic words, and locations.
 */
export function extractCleanPartAndDesc(rawScan: string): {
  partNumber: string;
  description: string;
} {
  const raw = typeof rawScan === 'string' ? stripControlChars(rawScan).trim() : '';
  if (!raw || !hasAlphanumeric(raw)) {
    return { partNumber: '', description: '' };
  }

  // Split by newlines, |, ,, ;, tabs, or 2+ spaces
  const segments = raw
    .split(/(?:\r?\n|\t|\||,|;| {2,})+/)
    .map((s) => cleanNoiseFromSegment(s))
    .filter(Boolean);

  let partNumber = '';
  let description = '';

  // Pass 1: Explicit prefixes (P/N:, PART NO:, DESC:, DESCRIPTION:, PART NAME:, etc.)
  const unclaimedSegments: string[] = [];
  for (const seg of segments) {
    if (!seg || isUrlLike(seg)) continue;
    const partMatch = seg.match(EXPLICIT_PART_PREFIX_RE);
    if (partMatch && partMatch[1] && !partNumber) {
      const candidateToken = partMatch[1]
        .trim()
        .split(/\s+/)[0]
        ?.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '') ?? '';
      if (scoreMultiBrandPartCode(candidateToken) > 0) {
        partNumber = candidateToken.toUpperCase();
        continue;
      }
      if (candidateToken && candidateToken.length >= 4 && candidateToken.length <= 24 && /\d/.test(candidateToken) && !isDateOrPriceOrNumeric(candidateToken)) {
        partNumber = candidateToken.toUpperCase();
        continue;
      }
    }

    const descMatch = seg.match(EXPLICIT_DESC_PREFIX_RE);
    if (descMatch && descMatch[1] && !description) {
      const cleanedDesc = normalizeDescriptionForOutput(descMatch[1]);
      if (isCleanMultiBrandDescription(cleanedDesc, partNumber)) {
        description = cleanedDesc;
        continue;
      }
    }

    unclaimedSegments.push(seg);
  }

  // Pass 2: Handle inline prefix pairs inside a single segment (e.g. "P/N: IA123456 DESC: OIL FILTER")
  if (!partNumber || !description) {
    const inlineCleaned = stripUrls(raw.replace(/[\r\n\t|;,]+/g, ' '));
    if (!partNumber) {
      const inlinePart = inlineCleaned.match(
        /\b(?:P\s*\/\s*N|PART\s*(?:NO\.?|NUMBER|#)|PARTNO|ITEM\s*CODE|SKU)\s*[:=\-#]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]{4,17})\b/i
      );
      if (inlinePart && inlinePart[1] && scoreMultiBrandPartCode(inlinePart[1]) > 0) {
        partNumber = inlinePart[1].toUpperCase();
      }
    }
    if (!description) {
      const inlineDesc = inlineCleaned.match(
        /\b(?:DESC(?:RIPTION)?|PART\s*NAME|ITEM\s*NAME)\s*[:=\-]\s*([^:;|,\r\n]{3,60})/i
      );
      if (inlineDesc && inlineDesc[1]) {
        const cleaned = normalizeDescriptionForOutput(
          stripEmbeddedNoiseTokens(inlineDesc[1], partNumber)
        );
        if (isCleanMultiBrandDescription(cleaned, partNumber)) {
          description = cleaned;
        }
      }
    }
  }

  // Pass 3: Detect best Part No across delimited segments
  if (!partNumber) {
    let bestScore = 0;
    let bestCandidate = '';
    for (const seg of unclaimedSegments) {
      if (isDateOrPriceOrNumeric(seg)) continue;
      // Exact single-token segment
      if (!/\s/.test(seg)) {
        const score = scoreMultiBrandPartCode(seg);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = seg.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toUpperCase();
        }
      } else {
        // Space-separated tokens inside segment
        const tokens = seg.split(/\s+/);
        for (const tok of tokens) {
          const score = scoreMultiBrandPartCode(tok);
          if (score > bestScore) {
            bestScore = score;
            bestCandidate = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toUpperCase();
          }
        }
      }
    }
    if (bestCandidate) {
      partNumber = bestCandidate;
    }
  }

  // Pass 4: Detect best clean Description across delimited segments
  if (!description && unclaimedSegments.length >= 2) {
    const upperPn = partNumber.toUpperCase();
    for (const seg of unclaimedSegments) {
      if (upperPn && seg.toUpperCase().includes(upperPn)) continue;
      if (isCleanMultiBrandDescription(seg, partNumber)) {
        description = normalizeDescriptionForOutput(seg);
        break;
      }
    }
  }

  // Pass 5: Fallback for single space-separated string without delimiters
  if (partNumber && !description) {
    const cleanedRemaining = normalizeDescriptionForOutput(
      stripEmbeddedNoiseTokens(
        segments.length === 1 ? segments[0] : unclaimedSegments.join(' '),
        partNumber
      )
    );
    if (isCleanMultiBrandDescription(cleanedRemaining, partNumber)) {
      description = cleanedRemaining;
    }
  }

  return { partNumber, description };
}

/**
 * Looks up a scanned Part Number in the RackStock master parts list and returns its Description
 * when the barcode itself only carried a Part Number (common on 1D barcodes).
 */
export function lookupMasterPartDescription(
  partNumber: string,
  parts: readonly {
    partNumber: string;
    description: string;
    barcode?: string;
    alternatePartNos?: string[];
  }[]
): string {
  const clean = normalizeWhitespace(String(partNumber ?? '')).toUpperCase();
  if (!clean || !parts.length) return '';
  const compact = clean.replace(/[^A-Z0-9]/g, '');

  // 1. Exact partNumber match
  for (const p of parts) {
    if (p.partNumber.trim().toUpperCase() === clean && p.description.trim()) {
      return p.description.trim();
    }
  }
  // 2. Exact barcode or alternatePartNos match
  for (const p of parts) {
    if (!p.description.trim()) continue;
    if (p.barcode && p.barcode.trim().toUpperCase() === clean) {
      return p.description.trim();
    }
    if (
      Array.isArray(p.alternatePartNos) &&
      p.alternatePartNos.some((alt) => alt.trim().toUpperCase() === clean)
    ) {
      return p.description.trim();
    }
  }
  // 3. Punctuation-insensitive fallback (e.g. 04511-01020 vs 0451101020)
  if (compact.length >= 6) {
    for (const p of parts) {
      if (!p.description.trim()) continue;
      if (p.partNumber.toUpperCase().replace(/[^A-Z0-9]/g, '') === compact) {
        return p.description.trim();
      }
    }
  }
  return '';
}

/**
 * Returns true when a raw string clearly looks like a structured barcode payload
 * (e.g. Tata '#'-delimited scan, multi-line QR, pipe/semicolon multi-brand QR,
 * explicit P/N:/DESC: labels, or explicit mapped delivery code)
 * rather than ordinary manual typing such as "BOLT #12".
 */
export function looksLikeStructuredBarcode(rawInput: string): boolean {
  const raw = typeof rawInput === 'string' ? stripControlChars(rawInput).trim() : '';
  if (!raw) return false;
  if (raw === '8126397633') return true;
  if (/[\r\n]/.test(raw) && raw.split(/\r?\n/).filter((l) => l.trim()).length >= 2) {
    return true;
  }
  if (raw.includes('#')) {
    const segments = raw.split('#').map((s) => cleanPartSegment(s));
    // Multiple '#' delimiters (e.g. full Tata payload or leading '#')
    if (segments.length >= 3) return true;
    // Exactly one '#': require first segment to look like a Tata/alphanumeric part code with digits
    const first = segments[0] ?? '';
    const second = segments[1] ?? '';
    return looksLikeTataPartCode(first) && second.length >= 2;
  }
  // Multi-brand structured QR delimiters or explicit labels
  if (
    /[|;]/.test(raw) ||
    /\b(?:P\s*\/\s*N|PART\s*(?:NO\.?|NUMBER)|DESC(?:RIPTION)?|PART\s*NAME)\s*[:=]/i.test(raw)
  ) {
    const extracted = extractCleanPartAndDesc(raw);
    return extracted.partNumber.length >= 6;
  }
  return false;
}

/**
 * Parses Tata spare-parts barcodes and delivery codes.
 * - Maps delivery code "8126397633" to Part Number "570909120180" and Description "WATER SENSOR ASSEMBLY BS6 - PH2".
 * - Extracts #7 (Part Number) and #8 (Description) from extended Tata '#' barcodes, as well as index 0/1 formats.
 * - Handles repeated/double-scanned USB HID payloads and dropped '#' before a 10-digit Tata delivery code.
 * - Supports any standard 1D/2D barcode immediately.
 */
export function parseTataBarcode(
  rawInput: string,
  options: ParseBarcodeOptions = {}
): ParsedBarcodeResult {
  const { requireDescription = false, language = 'en' } = options;
  const isHi = language === 'hi';
  const raw = typeof rawInput === 'string' ? stripControlChars(rawInput).trim() : '';

  if (!raw || !hasAlphanumeric(raw)) {
    return {
      ok: false,
      error: isHi
        ? 'स्कैन किया गया बारकोड खाली या अस्पष्ट है। कृपया फिर से स्कैन करें।'
        : 'Scanned barcode is empty or unreadable. Please try scanning again.',
      raw,
    };
  }

  // Explicit mapping for delivery code 8126397633 scanned from water sensor sticker
  if (raw === '8126397633') {
    return {
      ok: true,
      partNumber: '570909120180',
      description: 'WATER SENSOR ASSEMBLY BS6 - PH2',
      raw,
    };
  }

  // 1. '#' delimited Tata barcodes: support #7 Part Number & #8 Description as well as standard index 0 & 1
  if (raw.includes('#')) {
    const rawSegments = raw.split('#').map((segment) => cleanPartSegment(segment));

    if (rawSegments.includes('8126397633')) {
      return {
        ok: true,
        partNumber: '570909120180',
        description: 'WATER SENSOR ASSEMBLY BS6 - PH2',
        raw,
      };
    }

    let partNumber = '';
    let description = '';

    const seg6 = cleanPartSegment(rawSegments[6] ?? '');
    const seg7 = cleanPartSegment(rawSegments[7] ?? '');
    const seg8 = normalizeWhitespace(rawSegments[8] ?? '');
    const seg7AsDesc = normalizeWhitespace(rawSegments[7] ?? '');

    if (
      raw.startsWith('#') &&
      rawSegments.length >= 9 &&
      looksLikeTataPartCode(seg7) &&
      looksLikeTataDescription(seg8)
    ) {
      // Leading '#' shifts 1-based #7 to index 7 and #8 to index 8
      partNumber = seg7;
      description = stripGluedTataDeliveryCode(seg8, rawSegments[9] ?? '');
    } else if (
      !raw.startsWith('#') &&
      rawSegments.length >= 8 &&
      looksLikeTataPartCode(seg6) &&
      looksLikeTataDescription(seg7AsDesc)
    ) {
      // 1-based #7 = segment[6], #8 = segment[7]
      partNumber = seg6;
      description = stripGluedTataDeliveryCode(seg7AsDesc, rawSegments[8] ?? '');
    } else if (
      rawSegments.length >= 9 &&
      looksLikeTataPartCode(seg7) &&
      looksLikeTataDescription(seg8)
    ) {
      // 0-based #7 = segment[7], #8 = segment[8]
      partNumber = seg7;
      description = stripGluedTataDeliveryCode(seg8, rawSegments[9] ?? '');
    } else if (raw.startsWith('#') && rawSegments.length >= 2 && isValidPartNumber(rawSegments[1] ?? '')) {
      partNumber = cleanPartSegment(rawSegments[1] ?? '');
      description = stripGluedTataDeliveryCode(rawSegments[2] ?? '', rawSegments[3] ?? '');
    } else {
      partNumber = cleanPartSegment(rawSegments[0] ?? '');
      description = stripGluedTataDeliveryCode(rawSegments[1] ?? '', rawSegments[2] ?? '');

      // Handle concatenated / double-scanned USB HID payloads where the first part number
      // lost leading digits (e.g. "333900140#assy. lift axle...#05/2026#504333900140#assy. lift axle...")
      // or the full scan repeats after a date/numeric field.
      const upperInitial = partNumber.toUpperCase();
      for (let i = 3; i < rawSegments.length - 1; i += 1) {
        const candidatePart = cleanPartSegment(rawSegments[i] ?? '').toUpperCase();
        const candidateDescRaw = normalizeWhitespace(rawSegments[i + 1] ?? '');
        if (!looksLikeTataPartCode(candidatePart) || !looksLikeTataDescription(candidateDescRaw)) {
          continue;
        }
        const candidateDesc = stripGluedTataDeliveryCode(
          candidateDescRaw,
          rawSegments[i + 2] ?? ''
        );
        const sameOrFullSuffix =
          candidatePart === upperInitial ||
          (upperInitial.length >= 5 &&
            candidatePart.length > upperInitial.length &&
            candidatePart.length <= upperInitial.length + 6 &&
            candidatePart.endsWith(upperInitial));
        const descMatches =
          description.length >= 4 && commonPrefixLength(description, candidateDesc) >= 4;
        if (sameOrFullSuffix && descMatches) {
          if (candidatePart.length > partNumber.length) {
            partNumber = candidatePart;
          }
          if (candidateDesc.length > description.length) {
            description = candidateDesc;
          }
        }
      }
    }

    partNumber = partNumber.toUpperCase();

    if (!isValidPartNumber(partNumber)) {
      return {
        ok: false,
        error: isHi
          ? 'अमान्य बारकोड: मान्य पार्ट नंबर नहीं मिला। मौजूदा डेटा नहीं बदला गया।'
          : 'Invalid barcode: could not extract a valid Part Number. Existing fields were not changed.',
        raw,
      };
    }

    if (!isValidDescription(description)) {
      if (requireDescription) {
        return {
          ok: false,
          error: isHi
            ? 'अमान्य बारकोड: मान्य विवरण नहीं मिला। अपेक्षित प्रारूप: PART_NUMBER#DESCRIPTION'
            : 'Invalid barcode: could not extract a valid Description. Expected format: PART_NUMBER#DESCRIPTION',
          raw,
        };
      }

      return {
        ok: true,
        partNumber,
        description: '',
        raw,
      };
    }

    return {
      ok: true,
      partNumber,
      description,
      raw,
    };
  }

  // 2. Non-'#' barcodes (any 1D/2D barcode: Code128, Code39, EAN, UPC, QR, DataMatrix, PDF417, etc.)
  if (requireDescription) {
    return {
      ok: false,
      error: isHi
        ? 'अमान्य बारकोड प्रारूप। "#" विभाजक के साथ पार्ट नंबर और विवरण अपेक्षित है (उदा. 571009770112#FUEL FILTER ASSY)।'
        : 'Invalid delimited barcode format. Expected "#" separator with Part Number and Description (e.g. 571009770112#FUEL FILTER ASSY).',
      raw,
    };
  }

  // 2. Non-'#' barcodes: smart universal multi-brand extractor (fallback after Tata Motors priority parser)
  const extracted = extractCleanPartAndDesc(raw);
  if (extracted.partNumber) {
    return {
      ok: true,
      partNumber: extracted.partNumber,
      description: extracted.description,
      raw,
    };
  }

  // Fallback for short/unusual 1D barcodes (< 6 chars or custom SKUs) so existing scans keep working
  const lines = raw
    .split(/\r?\n|\t/)
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);

  if (lines.length >= 2 && isValidPartNumber(lines[0]) && isValidDescription(lines[1])) {
    return {
      ok: true,
      partNumber: lines[0].toUpperCase(),
      description: lines[1],
      raw,
    };
  }

  const cleanedCode = normalizeWhitespace(raw).toUpperCase();
  if (!isValidPartNumber(cleanedCode)) {
    return {
      ok: false,
      error: isHi
        ? 'अमान्य बारकोड: मान्य पार्ट नंबर नहीं मिला। मौजूदा डेटा नहीं बदला गया।'
        : 'Invalid barcode: could not extract a valid Part Number. Existing fields were not changed.',
      raw,
    };
  }

  return {
    ok: true,
    partNumber: cleanedCode,
    description: '',
    raw,
  };
}

const EXPLICIT_MAPPED_DELIVERY_CODES = new Set(['8126397633']);

/**
 * Detects 10-digit Tata SAP delivery / handling unit 1D barcodes (e.g. 8126041650)
 * printed alongside the `#`-delimited DataMatrix/QR sticker so the scanner does not
 * prematurely fill the delivery number instead of the real Part Number & Description.
 */
export function isUnmappedTataDeliveryCode(rawInput: string): boolean {
  const cleaned = normalizeWhitespace(String(rawInput ?? '')).toUpperCase();
  if (!cleaned || cleaned.includes('#')) return false;
  if (EXPLICIT_MAPPED_DELIVERY_CODES.has(cleaned)) return false;
  return /^8[12]\d{8}$/.test(cleaned);
}

export interface RankedBarcodeCandidate {
  parsed: ParsedBarcodeSuccess;
  /**
   * 4 = `#`-delimited Tata barcode with Part Number + Description
   * 3 = Other barcode with non-empty Description (multi-line QR or explicit mapping)
   * 2 = Standard 1D/2D barcode without Description (not a 10-digit Tata delivery code)
   * 1 = Unmapped 10-digit Tata delivery/batch barcode (`81xxxxxxxx` / `82xxxxxxxx`)
   */
  rank: 1 | 2 | 3 | 4;
}

export function selectBestBarcodeCandidate(
  rawValues: string[],
  options: ParseBarcodeOptions = {}
): { best: RankedBarcodeCandidate | null; firstError: string | null } {
  let best: RankedBarcodeCandidate | null = null;
  let firstError: string | null = null;

  for (const rawValue of rawValues) {
    const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!trimmed) continue;

    const parsed = parseTataBarcode(trimmed, options);
    if (!parsed.ok) {
      if (!firstError) firstError = parsed.error;
      continue;
    }

    let rank: 1 | 2 | 3 | 4;
    if (trimmed.includes('#') && parsed.description.length > 0) {
      rank = 4;
    } else if (parsed.description.length > 0) {
      rank = 3;
    } else if (!isUnmappedTataDeliveryCode(parsed.partNumber)) {
      rank = 2;
    } else {
      rank = 1;
    }

    if (!best || rank > best.rank) {
      best = { parsed, rank };
      if (rank === 4) break;
    }
  }

  return { best, firstError };
}
