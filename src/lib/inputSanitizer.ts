/**
 * Central input sanitization utilities for RackStock PWA.
 *
 * Strips script/HTML payloads, dangerous URI schemes, control characters, and
 * spreadsheet formula prefixes from user inputs and imported cells to prevent
 * XSS, script injection, or malformed data from entering live inventory records.
 */

export interface SanitizeTextOptions {
  maxLength?: number;
  multiline?: boolean;
  uppercase?: boolean;
}

// Removes ASCII control characters (except \n when multiline), zero-width/bidi spoofing characters
const CONTROL_CHARS_SINGLE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CONTROL_CHARS_MULTI = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

// Strips <script>...</script>, <style>...</style>, <iframe>...</iframe> blocks and any remaining HTML tags
const DANGEROUS_BLOCK_RE = /<(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG_RE = /<\/?[a-z][^>]*>/gi;
const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi;
const INLINE_EVENT_RE = /\bon[a-z]+\s*=/gi;

/**
 * Sanitizes general text inputs (descriptions, remarks, notes, rack names, customer names).
 */
export function sanitizeTextInput(
  raw: unknown,
  options: SanitizeTextOptions = {}
): string {
  const { maxLength = 300, multiline = false, uppercase = false } = options;
  let value = String(raw ?? '');

  // Normalize line endings before stripping control chars
  value = value.replace(/\r\n?/g, '\n');

  // Remove dangerous HTML blocks, tags, schemes, and inline event handlers
  value = value
    .replace(DANGEROUS_BLOCK_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(DANGEROUS_SCHEME_RE, '')
    .replace(INLINE_EVENT_RE, '');

  // Strip stray angle brackets so raw HTML fragments can never be injected
  value = value.replace(/[<>]/g, '');

  if (multiline) {
    value = value
      .replace(CONTROL_CHARS_MULTI, '')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else {
    value = value
      .replace(CONTROL_CHARS_SINGLE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (uppercase) {
    value = value.toUpperCase();
  }

  if (maxLength > 0 && value.length > maxLength) {
    value = value.slice(0, maxLength).trim();
  }

  return value;
}

/**
 * Sanitizes a spare Part Number (preserves alphanumeric, -, _, /, ., #, spaces up to 80 chars).
 */
export function sanitizePartNumber(raw: unknown): string {
  return sanitizeTextInput(raw, { maxLength: 80, multiline: false });
}

/**
 * Sanitizes a Rack Code (uppercase, max 40 chars).
 */
export function sanitizeRackCode(raw: unknown): string {
  return sanitizeTextInput(raw, { maxLength: 40, multiline: false, uppercase: true });
}

/**
 * Sanitizes a Vehicle Registration Number (uppercase, max 40 chars).
 */
export function sanitizeVehicleNumber(raw: unknown): string {
  return sanitizeTextInput(raw, { maxLength: 40, multiline: false, uppercase: true });
}

/**
 * Sanitizes imported Excel/CSV text cells.
 * Strips leading CSV/Excel formula injection prefixes (`=`, `@`, `+=`, `-=`) and HTML/script payloads.
 */
export function sanitizeSpreadsheetInputCell(raw: unknown, maxLength = 240): string {
  let cleaned = sanitizeTextInput(raw, { maxLength, multiline: false });
  // Strip single-quote escape added by our own exporter (`'=...`) or formula starters
  if (/^'[=+\-@]/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  while (
    /^[=@]/.test(cleaned) ||
    /^[+-](?:[A-Za-z(=@]|SUM|CMD|HYPERLINK|IMPORT)/i.test(cleaned)
  ) {
    cleaned = cleaned.slice(1).trim();
  }
  return cleaned.slice(0, maxLength).trim();
}

/**
 * Strictly parses a non-negative finite number (rejects NaN, Infinity, negative numbers,
 * and garbage alphanumeric strings like "10abc").
 */
export function parseStrictNonNegativeNumber(
  raw: unknown,
  { allowEmptyAsZero = false, max = 10_000_000 }: { allowEmptyAsZero?: boolean; max?: number } = {}
): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > max) return null;
    return raw;
  }
  const str = String(raw ?? '').trim().replace(/,/g, '');
  if (str === '') {
    return allowEmptyAsZero ? 0 : null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(str)) {
    return null;
  }
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0 || num > max) {
    return null;
  }
  return num;
}

/**
 * Guards against prototype-pollution keys when validating parsed JSON objects.
 */
export function hasDangerousPrototypeKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousPrototypeKeys(item, depth + 1));
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return true;
    }
    if (hasDangerousPrototypeKeys(obj[key], depth + 1)) {
      return true;
    }
  }
  return false;
}
