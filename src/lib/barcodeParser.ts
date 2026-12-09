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
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
}

function normalizeWhitespace(value: string): string {
  return stripControlChars(value).replace(/\s+/g, ' ').trim();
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

/**
 * Parses Tata spare-parts barcodes and delivery codes.
 * - Maps delivery code "8126397633" to Part Number "570909120180" and Description "WATER SENSOR ASSEMBLY BS6 - PH2".
 * - Extracts Part Number (index 0) and Description (index 1) from '#' delimited Tata barcodes.
 * - Supports any standard 1D/2D barcode immediately.
 */
export function parseTataBarcode(
  rawInput: string,
  options: ParseBarcodeOptions = {}
): ParsedBarcodeResult {
  const { requireDescription = false, language = 'en' } = options;
  const isHi = language === 'hi';
  const raw = typeof rawInput === 'string' ? rawInput.trim() : '';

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

  // 1. Extract Part Number from index 0 (or index 1 if leading #) and Description from index 1 (or index 2)
  if (raw.includes('#')) {
    const rawSegments = raw.split('#').map((segment) => segment.trim());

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

    if (raw.startsWith('#') && rawSegments.length >= 2 && isValidPartNumber(rawSegments[1] ?? '')) {
      partNumber = (rawSegments[1] ?? '').trim();
      description = normalizeWhitespace(rawSegments[2] ?? '');
    } else {
      partNumber = (rawSegments[0] ?? '').trim();
      description = normalizeWhitespace(rawSegments[1] ?? '');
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
