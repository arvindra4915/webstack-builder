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

/**
 * Returns true when a raw string clearly looks like a structured barcode payload
 * (e.g. Tata '#'-delimited scan, multi-line QR, or explicit mapped delivery code)
 * rather than ordinary manual typing such as "BOLT #12".
 */
export function looksLikeStructuredBarcode(rawInput: string): boolean {
  const raw = typeof rawInput === 'string' ? stripControlChars(rawInput).trim() : '';
  if (!raw) return false;
  if (raw === '8126397633') return true;
  if (/[\r\n]/.test(raw) && raw.split(/\r?\n/).filter((l) => l.trim()).length >= 2) {
    return true;
  }
  if (!raw.includes('#')) return false;
  const segments = raw.split('#').map((s) => cleanPartSegment(s));
  // Multiple '#' delimiters (e.g. full Tata payload or leading '#')
  if (segments.length >= 3) return true;
  // Exactly one '#': require first segment to look like a Tata/alphanumeric part code with digits
  const first = segments[0] ?? '';
  const second = segments[1] ?? '';
  return looksLikeTataPartCode(first) && second.length >= 2;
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
        ? 'अमान्य टाटा बारकोड प्रारूप। "#" विभाजक के साथ पार्ट नंबर और विवरण अपेक्षित है (उदा. 571009770112#FUEL FILTER ASSY BS6)।'
        : 'Invalid Tata barcode format. Expected "#" delimiter with Part Number and Description (e.g. 571009770112#FUEL FILTER ASSY BS6).',
      raw,
    };
  }

  // Handle multi-line QR/DataMatrix labels where line 0 is Part Number and line 1 is Description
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
