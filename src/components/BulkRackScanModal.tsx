import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Minus,
  Plus,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { looksLikeStructuredBarcode } from '../lib/barcodeParser.ts';
import { upsertBulkScanRow, type BulkScanRow } from '../lib/bulkRackScan.ts';
import { parseScannedInputValue, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import { makeIdempotencyKey } from '../lib/inventoryService.ts';
import type { Language, Part, Rack, StockBalance } from '../types/rackstock.ts';
import { BarcodeScannerModal, type ScannedBarcodePayload } from './BarcodeScannerModal.tsx';

interface BulkRackScanModalProps {
  isOpen: boolean;
  rack: Rack | null;
  parts: Part[];
  balances: StockBalance[];
  language: Language;
  t: (key: TranslationKey) => string;
  onClose: () => void;
  onSavePart: (input: {
    id?: string;
    partNumber: string;
    description: string;
    barcode: string;
    category: string;
    unit: string;
    partMinStock: number;
    supersededBy?: string;
    replacesPartNo?: string;
    alternatePartNos?: string[] | string;
    compatibleModels?: string;
    unitPrice?: number;
    lastIssuedDate?: string;
    rackId?: string;
    rackCode?: string;
    openingQuantity?: number;
    stockAdjustDirection?: 'IN' | 'OUT';
    rackMinStock?: number;
    idempotencyKey?: string;
  }) => Promise<void>;
}

const ENTER_SAVE_COOLDOWN_MS = 350;
const IDLE_SETTLE_MS = 200;

export function BulkRackScanModal({
  isOpen,
  rack,
  parts,
  balances,
  language,
  t,
  onClose,
  onSavePart,
}: BulkRackScanModalProps) {
  const isHi = language === 'hi';
  const [rows, setRows] = useState<BulkScanRow[]>([]);
  const [scanInput, setScanInput] = useState('');
  const [lastFeedback, setLastFeedback] = useState<{
    text: string;
    merged: boolean;
    rowKey: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ done: number; total: number } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const lastScanAtRef = useRef(0);
  const latestScanInputRef = useRef('');
  const rowsRef = useRef<BulkScanRow[]>([]);

  latestScanInputRef.current = scanInput;
  rowsRef.current = rows;

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  // Reset state whenever opened for a rack
  useEffect(() => {
    if (!isOpen) return;
    setRows([]);
    setScanInput('');
    setLastFeedback(null);
    setError(null);
    setSavingBatch(false);
    setSaveProgress(null);
    setCameraOpen(false);
    lastScanAtRef.current = 0;
    const focusTimer = window.setTimeout(() => {
      scanInputRef.current?.focus();
    }, 60);
    return () => {
      window.clearTimeout(focusTimer);
      clearSettleTimer();
    };
  }, [isOpen, rack?.id, clearSettleTimer]);

  const totalQty = useMemo(
    () => rows.reduce((sum, r) => sum + (Number.isFinite(r.qty) ? Math.max(0, r.qty) : 0), 0),
    [rows]
  );

  const addScannedPayload = useCallback(
    (scanned: Pick<ScannedBarcodePayload, 'partNumber' | 'description'>) => {
      if (!rack || !scanned.partNumber.trim()) return;
      const result = upsertBulkScanRow(
        rowsRef.current,
        scanned,
        parts,
        balances,
        rack.id,
        () => makeIdempotencyKey('bulkscan')
      );
      rowsRef.current = result.rows;
      setRows(result.rows);
      setError(null);
      lastScanAtRef.current = Date.now();
      setLastFeedback({
        rowKey: result.targetRow.rowKey,
        merged: result.merged,
        text: result.merged
          ? isHi
            ? `+1 Qty जोड़ी गई: ${result.targetRow.partNumber} (कुल: ${result.targetRow.qty})`
            : `+1 Qty: ${result.targetRow.partNumber} (Total: ${result.targetRow.qty})`
          : isHi
            ? `नया पार्ट जुड़ा: ${result.targetRow.partNumber} (Qty: 1)`
            : `Added: ${result.targetRow.partNumber} (Qty: 1)`,
      });
    },
    [rack, parts, balances, isHi]
  );

  const processRawScanText = useCallback(
    (rawText: string): boolean => {
      const trimmed = rawText.trim();
      if (!trimmed) return false;
      const parsed = parseScannedInputValue(trimmed, language);
      if (!parsed) {
        setError(
          isHi
            ? 'अमान्य बारकोड। कृपया सही बारकोड स्कैन करें या पार्ट नंबर लिखें।'
            : 'Invalid barcode. Please scan a valid barcode or type a Part Number.'
        );
        return false;
      }
      clearSettleTimer();
      latestScanInputRef.current = '';
      setScanInput('');
      addScannedPayload(parsed);
      return true;
    },
    [language, isHi, clearSettleTimer, addScannedPayload]
  );

  const handleSaveAll = useCallback(async () => {
    if (!rack || savingBatch) return;
    const currentRows = rowsRef.current;
    if (currentRows.length === 0) return;

    // Validate descriptions and quantities before sending any write
    for (const row of currentRows) {
      if (!row.partNumber.trim() || !row.description.trim()) {
        setError(
          isHi
            ? `पार्ट ${row.partNumber || '#'} का Description खाली है। कृपया सेव करने से पहले भरें।`
            : `Description is required for ${row.partNumber || 'row'}. Please enter it before saving.`
        );
        return;
      }
      if (!Number.isFinite(row.qty) || row.qty <= 0) {
        setError(
          isHi
            ? `पार्ट ${row.partNumber} की Qty 0 से ज़्यादा होनी चाहिए।`
            : `Quantity must be greater than 0 for ${row.partNumber}.`
        );
        return;
      }
    }

    setError(null);
    setSavingBatch(true);
    // Save oldest-scanned first so audit movements appear chronologically
    const ordered = [...currentRows].sort((a, b) => a.scanOrder - b.scanOrder);
    const succeededKeys = new Set<string>();
    setSaveProgress({ done: 0, total: ordered.length });

    let failedMsg: string | null = null;
    for (let i = 0; i < ordered.length; i += 1) {
      const row = ordered[i];
      const existingPart = row.existingPartId
        ? parts.find((p) => p.id === row.existingPartId)
        : undefined;

      try {
        await onSavePart({
          id: existingPart?.id,
          partNumber: row.partNumber.trim(),
          description: row.description.trim(),
          barcode: existingPart?.barcode ?? '',
          category: existingPart?.category ?? '',
          unit: existingPart?.unit ?? 'PCS',
          partMinStock: existingPart?.partMinStock ?? 1,
          unitPrice: existingPart?.unitPrice ?? 0,
          lastIssuedDate: existingPart?.lastIssuedDate ?? '',
          supersededBy: existingPart?.supersededBy ?? '',
          replacesPartNo: existingPart?.replacesPartNo ?? '',
          alternatePartNos: existingPart?.alternatePartNos ?? [],
          compatibleModels: existingPart?.compatibleModels ?? '',
          rackId: rack.id,
          rackCode: rack.code,
          openingQuantity: row.qty,
          stockAdjustDirection: 'IN',
          rackMinStock: row.existingRackMinStock ?? 1,
          idempotencyKey: row.idempotencyKey,
        });
        succeededKeys.add(row.rowKey);
        setSaveProgress({ done: succeededKeys.size, total: ordered.length });
      } catch (err) {
        failedMsg = err instanceof Error ? err.message : t('errorGeneric');
        break;
      }
    }

    setSavingBatch(false);
    setSaveProgress(null);

    if (failedMsg) {
      // Keep ONLY unsaved rows so retrying never double-adds succeeded items
      const remaining = rowsRef.current.filter((r) => !succeededKeys.has(r.rowKey));
      rowsRef.current = remaining;
      setRows(remaining);
      setError(
        isHi
          ? `${succeededKeys.size}/${ordered.length} पार्ट सेव हो गए। बाकी पर त्रुटि: ${failedMsg}`
          : `Saved ${succeededKeys.size}/${ordered.length} parts. Error on remaining item: ${failedMsg}`
      );
      return;
    }

    onClose();
  }, [rack, savingBatch, parts, onSavePart, onClose, isHi, t]);

  // Capture USB/HID scanner bursts even when focus is outside the input inside this modal
  useGlobalHidBarcodeScanner({
    enabled: isOpen && !cameraOpen && !savingBatch,
    language,
    onScan: (parsed) => {
      addScannedPayload(parsed);
      scanInputRef.current?.focus();
    },
  });

  // Escape closes modal when idle
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cameraOpen && !savingBatch) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, cameraOpen, savingBatch, onClose]);

  if (!isOpen || !rack) return null;

  const updateRowQty = (rowKey: string, nextQty: number) => {
    const safeQty = Math.max(1, Math.min(999999, Math.round(nextQty) || 1));
    setRows((prev) => prev.map((r) => (r.rowKey === rowKey ? { ...r, qty: safeQty } : r)));
  };

  const updateRowDescription = (rowKey: string, nextDescription: string) => {
    setRows((prev) =>
      prev.map((r) => (r.rowKey === rowKey ? { ...r, description: nextDescription } : r))
    );
    if (error) setError(null);
  };

  const removeRow = (rowKey: string) => {
    setRows((prev) => prev.filter((r) => r.rowKey !== rowKey));
    if (lastFeedback?.rowKey === rowKey) {
      setLastFeedback(null);
    }
  };

  return (
    <div
      className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-rack-scan-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !savingBatch) onClose();
      }}
    >
      <div className="rs-modal-zoom rs-surface w-full sm:max-w-3xl rounded-t-2xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
              <ScanLine className="w-5 h-5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="bulk-rack-scan-title"
                  className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 truncate"
                >
                  {isHi ? 'एक साथ स्कैन कर जोड़ें' : 'Bulk Scan & Add'}
                </h2>
                <span className="px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-200 font-mono text-xs font-bold">
                  {t('rack')} {rack.code}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {isHi
                  ? 'लगातार स्कैन करें — एक ही पार्ट = +1 Qty · खाली बॉक्स में Enter = सब सेव करें'
                  : 'Scan continuously — same part = +1 Qty · empty box + Enter = Save All'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={savingBatch}
            onClick={onClose}
            aria-label={t('close')}
            className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scanner Input Bar */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1 min-w-0">
              <ScanLine
                className="w-4 h-4 text-blue-600 dark:text-blue-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={scanInputRef}
                type="text"
                autoFocus
                disabled={savingBatch}
                value={scanInput}
                maxLength={512}
                onChange={(e) => {
                  const next = e.target.value;
                  latestScanInputRef.current = next;
                  setScanInput(next);
                  if (error) setError(null);
                  clearSettleTimer();

                  if (looksLikeStructuredBarcode(next)) {
                    settleTimerRef.current = window.setTimeout(() => {
                      settleTimerRef.current = null;
                      const current = latestScanInputRef.current;
                      if (looksLikeStructuredBarcode(current)) {
                        processRawScanText(current);
                      }
                    }, IDLE_SETTLE_MS);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== 'Tab') return;
                  const current = (e.currentTarget.value || latestScanInputRef.current).trim();
                  if (current) {
                    if (e.key === 'Tab' && !current.includes('#') && !/[\r\n]/.test(current)) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    processRawScanText(current);
                    return;
                  }
                  // Empty box + Enter -> Save All (with cooldown so scanner CRLF never saves prematurely)
                  if (
                    e.key === 'Enter' &&
                    rowsRef.current.length > 0 &&
                    !savingBatch &&
                    Date.now() - lastScanAtRef.current > ENTER_SAVE_COOLDOWN_MS
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleSaveAll();
                  }
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text') ?? '';
                  if (looksLikeStructuredBarcode(pasted)) {
                    e.preventDefault();
                    processRawScanText(pasted);
                  }
                }}
                placeholder={
                  isHi
                    ? 'USB स्कैनर से बारकोड स्कैन करें या पार्ट नंबर लिखें...'
                    : 'Scan barcode with USB scanner or type Part Number...'
                }
                className="rs-input w-full min-h-[46px] pl-10 pr-3 py-2 rounded-xl text-sm font-mono bg-white dark:bg-slate-950"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={savingBatch || !scanInput.trim()}
                onClick={() => {
                  processRawScanText(scanInput);
                  scanInputRef.current?.focus();
                }}
                className="rs-btn-secondary min-h-[46px] px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50"
              >
                {isHi ? 'जोड़ें' : 'Add'}
              </button>
              <button
                type="button"
                disabled={savingBatch}
                onClick={() => setCameraOpen(true)}
                aria-label={t('scanBarcode')}
                title={t('scanBarcode')}
                className="rs-btn-secondary min-h-[46px] px-3.5 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span className="hidden sm:inline">{t('scanBarcode')}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-h-[20px] flex items-center gap-1.5">
              {lastFeedback && (
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    lastFeedback.merged
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-blue-700 dark:text-blue-400'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="font-mono">{lastFeedback.text}</span>
                </span>
              )}
            </div>
            <div className="font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
              {rows.length} {isHi ? 'पार्ट्स' : 'parts'} · {totalQty} {isHi ? 'कुल Qty' : 'total qty'}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="flex-1">{error}</span>
            </div>
          )}
        </div>

        {/* Queued Scanned Rows */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {rows.length === 0 ? (
            <div className="py-12 px-4 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400">
              <ScanLine className="w-8 h-8 mx-auto mb-2.5 text-slate-400" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                {isHi
                  ? `रैक ${rack.code} के लिए पहला पार्ट स्कैन करें`
                  : `Scan the first part for Rack ${rack.code}`}
              </p>
              <p className="text-xs mt-1">
                {isHi
                  ? 'बार-बार एक ही पार्ट स्कैन करने पर उसकी Qty अपने-आप बढ़ती जाएगी।'
                  : 'Scanning the same part again automatically increments its Qty by +1.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[560px] text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    <th className="py-2.5 pl-3 pr-2 w-10 text-center">#</th>
                    <th className="py-2.5 px-2 min-w-[160px]">{t('partNumber')}</th>
                    <th className="py-2.5 px-2 min-w-[200px]">{t('partDescription')}</th>
                    <th className="py-2.5 px-2 w-[132px] text-center">{t('quantity')}</th>
                    <th className="py-2.5 pl-2 pr-3 w-11 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((row) => {
                    const isLast = lastFeedback?.rowKey === row.rowKey;
                    const missingDesc = !row.description.trim();
                    return (
                      <tr
                        key={row.rowKey}
                        className={`transition-colors ${
                          isLast
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'bg-white dark:bg-slate-900'
                        }`}
                      >
                        <td className="py-2.5 pl-3 pr-2 text-center font-mono text-slate-400 tabular-nums">
                          {row.scanOrder}
                        </td>
                        <td className="py-2.5 px-2 align-middle">
                          <div className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                            {row.partNumber}
                          </div>
                          {row.isExistingCatalogPart && (
                            <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 mt-0.5">
                              {isHi
                                ? `मौजूदा स्टॉक (${rack.code}): ${row.existingRackQty}`
                                : `In ${rack.code}: ${row.existingRackQty}`}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 align-middle">
                          <input
                            type="text"
                            maxLength={300}
                            disabled={savingBatch}
                            value={row.description}
                            onChange={(e) => updateRowDescription(row.rowKey, e.target.value)}
                            placeholder={
                              isHi ? 'Description दर्ज करें *' : 'Enter description *'
                            }
                            className={`rs-input w-full min-h-[36px] px-2.5 py-1 rounded-lg text-xs ${
                              missingDesc
                                ? 'border-amber-400 dark:border-amber-600 bg-amber-50/60 dark:bg-amber-950/30'
                                : ''
                            }`}
                          />
                        </td>
                        <td className="py-2 px-2 align-middle">
                          <div className="inline-flex items-center justify-center gap-1 w-full">
                            <button
                              type="button"
                              disabled={savingBatch || row.qty <= 1}
                              onClick={() => updateRowQty(row.rowKey, row.qty - 1)}
                              aria-label="Decrease quantity"
                              className="min-h-[32px] min-w-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 inline-flex items-center justify-center disabled:opacity-40"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <input
                              type="number"
                              min={1}
                              step={1}
                              disabled={savingBatch}
                              value={row.qty}
                              onChange={(e) => updateRowQty(row.rowKey, Number(e.target.value))}
                              className="rs-input w-14 min-h-[32px] px-1.5 py-1 rounded-lg text-center font-mono text-sm font-bold tabular-nums"
                            />
                            <button
                              type="button"
                              disabled={savingBatch}
                              onClick={() => updateRowQty(row.rowKey, row.qty + 1)}
                              aria-label="Increase quantity"
                              className="min-h-[32px] min-w-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 inline-flex items-center justify-center disabled:opacity-40"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                        <td className="py-2 pl-2 pr-3 text-center align-middle">
                          <button
                            type="button"
                            disabled={savingBatch}
                            onClick={() => removeRow(row.rowKey)}
                            aria-label={t('delete')}
                            title={t('delete')}
                            className="min-h-[32px] min-w-[32px] rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center justify-center disabled:opacity-40"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2.5">
          <div>
            {rows.length > 0 && (
              <button
                type="button"
                disabled={savingBatch}
                onClick={() => {
                  setRows([]);
                  setLastFeedback(null);
                  setError(null);
                  scanInputRef.current?.focus();
                }}
                className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
              >
                {isHi ? 'लिस्ट खाली करें' : 'Clear List'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              disabled={savingBatch}
              onClick={onClose}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium disabled:opacity-50"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={savingBatch || rows.length === 0}
              onClick={() => void handleSaveAll()}
              className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50"
            >
              {savingBatch && saveProgress
                ? isHi
                  ? `सेव हो रहा है ${saveProgress.done}/${saveProgress.total}...`
                  : `Saving ${saveProgress.done}/${saveProgress.total}...`
                : isHi
                  ? `सब सेव करें (${rows.length} पार्ट · ${totalQty} Qty)`
                  : `Save All (${rows.length} parts · ${totalQty} qty)`}
            </button>
          </div>
        </div>
      </div>

      <BarcodeScannerModal
        isOpen={cameraOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => {
          setCameraOpen(false);
          window.setTimeout(() => scanInputRef.current?.focus(), 60);
        }}
        onScanSuccess={(scanned) => {
          addScannedPayload(scanned);
        }}
      />
    </div>
  );
}
