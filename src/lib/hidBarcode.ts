import { useCallback, useEffect, useRef } from 'react';
import type { ChangeEvent, ClipboardEvent, KeyboardEvent } from 'react';
import {
  looksLikeStructuredBarcode,
  parseTataBarcode,
  type ParsedBarcodeSuccess,
} from './barcodeParser.ts';
import type { Language } from '../types/rackstock.ts';

export type BarcodeInputMode = 'search' | 'part-number' | 'barcode' | 'description';

const HID_MAX_INTER_KEY_MS = 75;
const HID_IDLE_SETTLE_MS = 200;
const HID_MIN_SCAN_LENGTH = 4;

export function parseScannedInputValue(
  rawValue: string,
  language: Language = 'en'
): ParsedBarcodeSuccess | null {
  const parsed = parseTataBarcode(rawValue, {
    requireDescription: false,
    language,
  });
  return parsed.ok ? parsed : null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function shouldHandleTriggerKey(raw: string, mode: BarcodeInputMode): boolean {
  if (!raw) return false;
  if (looksLikeStructuredBarcode(raw)) return true;
  if (mode !== 'description' && (raw.includes('#') || /[|;\r\n]/.test(raw))) {
    return true;
  }
  return false;
}

export interface UseBarcodeInputHandlersOptions {
  value: string;
  onValueChange: (next: string) => void;
  onParsed: (parsed: ParsedBarcodeSuccess) => void;
  mode?: BarcodeInputMode;
  language?: Language;
}

/**
 * Reusable handlers for laptop USB/HID barcode scanner input inside controlled <input> fields.
 * - Normal manual typing is never interrupted.
 * - When a scanner dumps a Tata '#'-delimited QR/barcode (or multiline QR / mapped delivery code),
 *   waits for Enter/Tab (immediate) or a short 200ms idle settle, then extracts ONLY Part Number
 *   and Description via the same parseTataBarcode() used by the mobile camera scanner.
 * - Prevents trailing Enter/Tab from accidentally submitting forms or jumping focus.
 */
export function useBarcodeInputHandlers({
  value,
  onValueChange,
  onParsed,
  mode = 'part-number',
  language = 'en',
}: UseBarcodeInputHandlersOptions) {
  const settleTimerRef = useRef<number | null>(null);
  const latestValueRef = useRef(value);
  const onParsedRef = useRef(onParsed);
  const languageRef = useRef(language);
  const modeRef = useRef(mode);

  latestValueRef.current = value;
  onParsedRef.current = onParsed;
  languageRef.current = language;
  modeRef.current = mode;

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearSettleTimer();
    };
  }, [clearSettleTimer]);

  const tryApplyScan = useCallback((rawCandidate: string): boolean => {
    const parsed = parseScannedInputValue(rawCandidate, languageRef.current);
    if (!parsed) return false;
    clearSettleTimer();
    latestValueRef.current = parsed.partNumber;
    onParsedRef.current(parsed);
    return true;
  }, [clearSettleTimer]);

  const handleChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const next = e.target.value;
      latestValueRef.current = next;
      onValueChange(next);
      clearSettleTimer();

      if (looksLikeStructuredBarcode(next)) {
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          const current = latestValueRef.current;
          if (looksLikeStructuredBarcode(current)) {
            tryApplyScan(current);
          }
        }, HID_IDLE_SETTLE_MS);
      }
    },
    [onValueChange, clearSettleTimer, tryApplyScan]
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter' && e.key !== 'Tab') return;
      const current = e.currentTarget.value || latestValueRef.current;
      if (!shouldHandleTriggerKey(current, modeRef.current)) return;

      const applied = tryApplyScan(current);
      if (applied) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    [tryApplyScan]
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLInputElement>) => {
      const pasted = e.clipboardData?.getData('text') ?? '';
      if (!pasted) return;
      if (!looksLikeStructuredBarcode(pasted)) return;

      const applied = tryApplyScan(pasted);
      if (applied) {
        e.preventDefault();
      }
    },
    [tryApplyScan]
  );

  return {
    onChange: handleChange,
    onKeyDown: handleKeyDown,
    onPaste: handlePaste,
  };
}

export interface UseGlobalHidBarcodeScannerOptions {
  enabled: boolean;
  onScan: (parsed: ParsedBarcodeSuccess) => void;
  language?: Language;
}

/**
 * Listens for rapid USB/HID keyboard-wedge barcode scanner bursts when NO text input is focused
 * (e.g., user scans while looking at Dashboard or an open Add/Edit Part modal without clicking a box).
 */
export function useGlobalHidBarcodeScanner({
  enabled,
  onScan,
  language = 'en',
}: UseGlobalHidBarcodeScannerOptions) {
  const onScanRef = useRef(onScan);
  const languageRef = useRef(language);
  const bufferRef = useRef('');
  const lastKeyAtRef = useRef(0);
  const settleTimerRef = useRef<number | null>(null);

  onScanRef.current = onScan;
  languageRef.current = language;

  useEffect(() => {
    if (!enabled) return;

    const reset = () => {
      bufferRef.current = '';
      lastKeyAtRef.current = 0;
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };

    const commitBuffer = (rawCandidate: string, allowPlain: boolean): boolean => {
      const candidate = rawCandidate.trim();
      if (!candidate) return false;
      if (!allowPlain && !looksLikeStructuredBarcode(candidate)) return false;
      if (allowPlain && candidate.length < HID_MIN_SCAN_LENGTH) return false;
      const parsed = parseScannedInputValue(candidate, languageRef.current);
      if (!parsed) return false;
      reset();
      onScanRef.current(parsed);
      return true;
    };

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) {
        reset();
        return;
      }

      const now = Date.now();
      const gap = lastKeyAtRef.current > 0 ? now - lastKeyAtRef.current : 0;

      if (e.key === 'Enter' || e.key === 'Tab') {
        const buffered = bufferRef.current;
        if (buffered.length >= HID_MIN_SCAN_LENGTH && gap <= HID_MAX_INTER_KEY_MS * 2) {
          const committed = commitBuffer(buffered, true);
          if (committed) {
            e.preventDefault();
            e.stopPropagation();
          }
        } else {
          reset();
        }
        return;
      }

      // Only collect printable single characters
      if (e.key.length !== 1) return;

      if (lastKeyAtRef.current > 0 && gap > HID_MAX_INTER_KEY_MS) {
        bufferRef.current = '';
      }

      bufferRef.current += e.key;
      lastKeyAtRef.current = now;

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }

      if (looksLikeStructuredBarcode(bufferRef.current)) {
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          commitBuffer(bufferRef.current, false);
        }, HID_IDLE_SETTLE_MS);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      reset();
    };
  }, [enabled]);
}
