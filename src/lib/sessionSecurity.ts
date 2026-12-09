/**
 * Session & PIN Security utilities for RackStock PWA.
 *
 * - Hashes all Admin / Staff PINs using Web Crypto API (`crypto.subtle.digest('SHA-256', ...)`)
 *   with a per-PIN random 128-bit salt before storing in LocalStorage (never stores plain-text PINs).
 * - Brute-force protection: locks PIN entry for 30 seconds after 5 consecutive failed attempts.
 * - Automatic 15-minute inactivity lock switches the session back to locked / read-only mode
 *   until unlocked.
 */

export const PIN_MAX_FAILED_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30_000; // 30 seconds
export const INACTIVITY_LOCK_MS = 15 * 60 * 1000; // 15 minutes

const PIN_STORAGE_PREFIX = 'rackstock_pin_hash_v1::';
const ATTEMPT_STORAGE_PREFIX = 'rackstock_pin_attempts_v1::';

export interface StoredPinRecord {
  algorithm: 'SHA-256';
  saltHex: string;
  hashHex: string;
  updatedAt: string;
}

export interface PinAttemptState {
  failedAttempts: number;
  lockoutUntilMs: number;
}

export interface PinVerificationResult {
  ok: boolean;
  lockedOut: boolean;
  remainingLockoutSeconds: number;
  remainingAttempts: number;
  error?: string;
}

function getStorageKey(prefix: string, scopeId: string): string {
  const safeScope = scopeId.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
  return `${prefix}${safeScope}`;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateSaltHex(byteLength = 16): string {
  const buf = new Uint8Array(byteLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHex(buf);
}

/**
 * Constant-time string comparison to avoid timing leaks when checking hex digests.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Validates PIN format (4 to 8 numeric digits).
 */
export function validatePinFormat(
  rawPin: string,
  language: 'en' | 'hi' = 'en'
): string | null {
  const pin = String(rawPin ?? '').trim();
  if (!/^\d{4,8}$/.test(pin)) {
    return language === 'hi'
      ? 'पिन 4 से 8 अंकों की संख्या होनी चाहिए।'
      : 'PIN must be 4 to 8 numeric digits.';
  }
  return null;
}

/**
 * Computes a salted SHA-256 hex digest using the browser / Node Web Crypto API.
 */
export async function hashPinSha256(pin: string, saltHex: string): Promise<string> {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Secure Web Crypto API is unavailable in this environment.');
  }
  const normalizedPin = String(pin ?? '').trim();
  const payload = new TextEncoder().encode(`rackstock-pin-v1:${saltHex}:${normalizedPin}`);
  const digestBuffer = await globalThis.crypto.subtle.digest('SHA-256', payload);
  return bytesToHex(new Uint8Array(digestBuffer));
}

export function readStoredPinRecord(scopeId: string): StoredPinRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(PIN_STORAGE_PREFIX, scopeId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPinRecord>;
    if (
      parsed.algorithm === 'SHA-256' &&
      typeof parsed.saltHex === 'string' &&
      parsed.saltHex.length >= 16 &&
      typeof parsed.hashHex === 'string' &&
      /^[0-9a-f]{64}$/i.test(parsed.hashHex)
    ) {
      return {
        algorithm: 'SHA-256',
        saltHex: parsed.saltHex,
        hashHex: parsed.hashHex.toLowerCase(),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasConfiguredPin(scopeId: string): boolean {
  return readStoredPinRecord(scopeId) !== null;
}

/**
 * Hashes and saves a new Admin/Staff PIN using SHA-256 + random salt.
 * Plain-text PINs are never persisted.
 */
export async function saveHashedPin(
  scopeId: string,
  rawPin: string,
  language: 'en' | 'hi' = 'en'
): Promise<StoredPinRecord> {
  const formatError = validatePinFormat(rawPin, language);
  if (formatError) {
    throw new Error(formatError);
  }
  const saltHex = generateSaltHex(16);
  const hashHex = await hashPinSha256(rawPin.trim(), saltHex);
  const record: StoredPinRecord = {
    algorithm: 'SHA-256',
    saltHex,
    hashHex,
    updatedAt: new Date().toISOString(),
  };

  if (typeof window !== 'undefined') {
    window.localStorage.setItem(getStorageKey(PIN_STORAGE_PREFIX, scopeId), JSON.stringify(record));
    resetPinAttempts(scopeId);
  }
  return record;
}

export function clearHashedPin(scopeId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getStorageKey(PIN_STORAGE_PREFIX, scopeId));
    window.localStorage.removeItem(getStorageKey(ATTEMPT_STORAGE_PREFIX, scopeId));
  } catch {
    // ignore storage errors
  }
}

export function readPinAttemptState(scopeId: string): PinAttemptState {
  if (typeof window === 'undefined') {
    return { failedAttempts: 0, lockoutUntilMs: 0 };
  }
  try {
    const raw = window.localStorage.getItem(getStorageKey(ATTEMPT_STORAGE_PREFIX, scopeId));
    if (!raw) return { failedAttempts: 0, lockoutUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<PinAttemptState>;
    return {
      failedAttempts:
        typeof parsed.failedAttempts === 'number' && parsed.failedAttempts >= 0
          ? Math.floor(parsed.failedAttempts)
          : 0,
      lockoutUntilMs:
        typeof parsed.lockoutUntilMs === 'number' && parsed.lockoutUntilMs >= 0
          ? parsed.lockoutUntilMs
          : 0,
    };
  } catch {
    return { failedAttempts: 0, lockoutUntilMs: 0 };
  }
}

export function writePinAttemptState(scopeId: string, state: PinAttemptState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStorageKey(ATTEMPT_STORAGE_PREFIX, scopeId), JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export function resetPinAttempts(scopeId: string): void {
  writePinAttemptState(scopeId, { failedAttempts: 0, lockoutUntilMs: 0 });
}

export function getPinLockoutRemainingSeconds(state: PinAttemptState, nowMs = Date.now()): number {
  if (state.lockoutUntilMs <= nowMs) return 0;
  return Math.ceil((state.lockoutUntilMs - nowMs) / 1000);
}

/**
 * Pure brute-force verifier that can be called both in browser storage flow and unit tests.
 */
export async function verifyPinAgainstRecord(
  rawPin: string,
  record: StoredPinRecord,
  attemptState: PinAttemptState,
  nowMs = Date.now(),
  language: 'en' | 'hi' = 'en'
): Promise<{ result: PinVerificationResult; nextAttemptState: PinAttemptState }> {
  const isHi = language === 'hi';
  const lockedSec = getPinLockoutRemainingSeconds(attemptState, nowMs);
  if (lockedSec > 0) {
    return {
      result: {
        ok: false,
        lockedOut: true,
        remainingLockoutSeconds: lockedSec,
        remainingAttempts: 0,
        error: isHi
          ? `बहुत अधिक गलत पिन प्रयास। ${lockedSec} सेकंड बाद पुनः प्रयास करें।`
          : `Too many failed PIN attempts. Try again in ${lockedSec}s.`,
      },
      nextAttemptState: attemptState,
    };
  }

  // If a prior lockout just expired, start a fresh attempt window
  const baseFailures = attemptState.lockoutUntilMs > 0 ? 0 : attemptState.failedAttempts;

  const candidateHash = await hashPinSha256(String(rawPin ?? '').trim(), record.saltHex);
  if (timingSafeEqual(candidateHash, record.hashHex)) {
    return {
      result: {
        ok: true,
        lockedOut: false,
        remainingLockoutSeconds: 0,
        remainingAttempts: PIN_MAX_FAILED_ATTEMPTS,
      },
      nextAttemptState: { failedAttempts: 0, lockoutUntilMs: 0 },
    };
  }

  const nextFailures = baseFailures + 1;
  if (nextFailures >= PIN_MAX_FAILED_ATTEMPTS) {
    const lockoutUntilMs = nowMs + PIN_LOCKOUT_MS;
    const sec = Math.ceil(PIN_LOCKOUT_MS / 1000);
    return {
      result: {
        ok: false,
        lockedOut: true,
        remainingLockoutSeconds: sec,
        remainingAttempts: 0,
        error: isHi
          ? `लगातार ${PIN_MAX_FAILED_ATTEMPTS} गलत प्रयासों के बाद पिन ${sec} सेकंड के लिए लॉक किया गया।`
          : `PIN locked for ${sec} seconds after ${PIN_MAX_FAILED_ATTEMPTS} consecutive failed attempts.`,
      },
      nextAttemptState: { failedAttempts: nextFailures, lockoutUntilMs },
    };
  }

  const remaining = PIN_MAX_FAILED_ATTEMPTS - nextFailures;
  return {
    result: {
      ok: false,
      lockedOut: false,
      remainingLockoutSeconds: 0,
      remainingAttempts: remaining,
      error: isHi
        ? `गलत पिन। 30 सेकंड लॉक से पहले ${remaining} प्रयास शेष हैं।`
        : `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before 30s lock.`,
    },
    nextAttemptState: { failedAttempts: nextFailures, lockoutUntilMs: 0 },
  };
}

/**
 * Verifies a PIN against the persisted SHA-256 record for `scopeId`, updating lockout state.
 */
export async function verifyStoredPin(
  scopeId: string,
  rawPin: string,
  language: 'en' | 'hi' = 'en'
): Promise<PinVerificationResult> {
  const record = readStoredPinRecord(scopeId);
  if (!record) {
    return {
      ok: false,
      lockedOut: false,
      remainingLockoutSeconds: 0,
      remainingAttempts: PIN_MAX_FAILED_ATTEMPTS,
      error: language === 'hi' ? 'कोई सत्र पिन सेट नहीं है।' : 'No session PIN configured.',
    };
  }
  const currentAttempts = readPinAttemptState(scopeId);
  const { result, nextAttemptState } = await verifyPinAgainstRecord(
    rawPin,
    record,
    currentAttempts,
    Date.now(),
    language
  );
  writePinAttemptState(scopeId, nextAttemptState);
  return result;
}

export function isSessionInactiveExpired(
  lastActivityMs: number,
  nowMs = Date.now(),
  timeoutMs = INACTIVITY_LOCK_MS
): boolean {
  return nowMs - lastActivityMs >= timeoutMs;
}
