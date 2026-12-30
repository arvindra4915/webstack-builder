import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Droplets,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { buildDailyAuditAdjustments } from '../lib/auditSubmissionUtils.ts';
import { useBarcodeInputHandlers, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import { makeIdempotencyKey } from '../lib/inventoryService.ts';
import { partMatchesSearchQuery } from '../lib/partLinkingUtils.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import type {
  Language,
  LubricantDrum,
  Part,
  Rack,
  StockBalance,
} from '../types/rackstock.ts';

interface AuditRow {
  balanceId: string;
  partId: string;
  partNumber: string;
  partDescription: string;
  rackId: string;
  rackCode: string;
  systemBalance: number;
  countedQty: string;
}

interface AuditTaskViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  lubricantDrums: LubricantDrum[];
  canOperate: boolean;
  isAdmin?: boolean;
  saving: boolean;
  onExecuteStockOperation: (
    payload: {
      idempotencyKey: string;
      type: 'ADJUSTMENT';
      partId: string;
      rackId: string;
      rackCode: string;
      quantity: number;
      targetBalance: number;
      notes: string;
    },
    summaryLabel: string
  ) => Promise<void>;
  onSubmitAdjustmentRequest?: (input: {
    partNumber: string;
    description: string;
    unit?: string;
    rackId?: string;
    rackCode: string;
    requestedQty: number;
    adjustmentDirection: 'IN' | 'OUT';
    reason?: string;
  }) => Promise<void>;
  onSaveDrum: (drum: LubricantDrum, actionLabel?: string) => Promise<void>;
}

function balanceToAuditRow(b: StockBalance): AuditRow {
  return {
    balanceId: b.id,
    partId: b.partId,
    partNumber: b.partNumber,
    partDescription: b.partDescription,
    rackId: b.rackId,
    rackCode: b.rackCode,
    systemBalance: b.currentBalance,
    countedQty: String(b.currentBalance),
  };
}

export function AuditTaskView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  lubricantDrums,
  canOperate,
  isAdmin = true,
  saving,
  onExecuteStockOperation,
  onSubmitAdjustmentRequest,
  onSaveDrum,
}: AuditTaskViewProps) {
  const [activeTab, setActiveTab] = useState<'daily' | 'oil'>('daily');
  const [selectedAuditRackId, setSelectedAuditRackId] = useState<string>('');
  const [auditRows, setAuditRows] = useState<AuditRow[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [highlightedBalanceId, setHighlightedBalanceId] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<{
    type: 'success' | 'info' | 'warn';
    text: string;
  } | null>(null);
  const [auditSuccessMsg, setAuditSuccessMsg] = useState<string | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Oil audit state
  const [oilAuditCounts, setOilAuditCounts] = useState<Record<string, string>>({});
  const [oilSuccessMsg, setOilSuccessMsg] = useState<string | null>(null);

  const qtyInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const pendingFocusIdRef = useRef<string | null>(null);

  const partMap = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);

  const activeRacks = useMemo(
    () =>
      racks
        .filter((r) => r.active)
        .sort((a, b) =>
          a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' })
        ),
    [racks]
  );

  useEffect(() => {
    const targetId = pendingFocusIdRef.current;
    if (!targetId) return;
    const input = qtyInputRefs.current.get(targetId);
    if (input) {
      input.focus();
      input.select();
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingFocusIdRef.current = null;
    }
  }, [auditRows, searchQuery]);

  const focusRowInput = useCallback((balanceId: string) => {
    setHighlightedBalanceId(balanceId);
    pendingFocusIdRef.current = balanceId;
    const input = qtyInputRefs.current.get(balanceId);
    if (input) {
      input.focus();
      input.select();
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingFocusIdRef.current = null;
    }
  }, []);

  const loadRackAudit = useCallback(
    (rackId: string, limitRandom15: boolean) => {
      setAuditSuccessMsg(null);
      setAuditError(null);
      setScanNotice(null);
      setSearchQuery('');
      setHighlightedBalanceId(null);
      setSelectedAuditRackId(rackId);

      const rackBalances = balances.filter(
        (b) => rackId === 'default' || !rackId || b.rackId === rackId
      );

      if (rackBalances.length === 0) {
        setAuditRows([]);
        if (rackId && rackId !== 'default') {
          setScanNotice({
            type: 'warn',
            text:
              language === 'hi'
                ? 'इस रैक में अभी कोई स्टॉक पार्ट नहीं मिला।'
                : 'No stocked parts found in this rack.',
          });
        }
        return;
      }

      const nextList = limitRandom15
        ? [...rackBalances].sort(() => 0.5 - Math.random()).slice(0, 15)
        : [...rackBalances].sort((a, b) =>
            a.partNumber.localeCompare(b.partNumber, undefined, {
              numeric: true,
              sensitivity: 'base',
            })
          );

      setAuditRows(nextList.map(balanceToAuditRow));
    },
    [balances, language]
  );

  const generateDailyAudit = () => {
    setAuditSuccessMsg(null);
    setAuditError(null);
    setScanNotice(null);
    setSearchQuery('');
    setHighlightedBalanceId(null);

    if (activeRacks.length === 0 && balances.length === 0) {
      setAuditError(t('noActiveRacksForAudit'));
      return;
    }

    const candidateRacks =
      activeRacks.length > 0 ? activeRacks : [{ id: 'default', code: 'GENERAL' }];
    const randomRack = candidateRacks[Math.floor(Math.random() * candidateRacks.length)];
    setSelectedAuditRackId(randomRack.id);

    const rackBalances = balances.filter(
      (b) => randomRack.id === 'default' || b.rackId === randomRack.id
    );

    const selected = [...rackBalances].sort(() => 0.5 - Math.random()).slice(0, 15);
    if (selected.length === 0) {
      const fallbackSelected = [...balances].sort(() => 0.5 - Math.random()).slice(0, 15);
      setAuditRows(fallbackSelected.map(balanceToAuditRow));
      return;
    }

    setAuditRows(selected.map(balanceToAuditRow));
  };

  const matchBalanceByQuery = useCallback(
    (b: StockBalance, q: string): boolean => {
      const needle = q.trim().toLowerCase();
      if (!needle) return true;
      if (
        b.partNumber.toLowerCase().includes(needle) ||
        b.partDescription.toLowerCase().includes(needle) ||
        b.rackCode.toLowerCase().includes(needle)
      ) {
        return true;
      }
      const part = partMap.get(b.partId);
      if (part) {
        if (part.barcode && part.barcode.toLowerCase().includes(needle)) return true;
        return partMatchesSearchQuery(part, q, [b]);
      }
      return false;
    },
    [partMap]
  );

  const addBalanceToAudit = useCallback(
    (b: StockBalance) => {
      setAuditRows((prev) => {
        if (prev.some((r) => r.balanceId === b.id)) return prev;
        return [balanceToAuditRow(b), ...prev];
      });
      setScanNotice({
        type: 'success',
        text:
          language === 'hi'
            ? `${b.partNumber} (${b.rackCode}) ऑडिट में जोड़ा गया — वास्तविक मात्रा दर्ज करें।`
            : `Added ${b.partNumber} (${b.rackCode}) to audit — enter actual qty.`,
      });
      focusRowInput(b.id);
    },
    [focusRowInput, language]
  );

  const handleBarcodeMatch = useCallback(
    (rawPartNumber: string) => {
      const code = rawPartNumber.trim();
      if (!code) return;
      const needle = code.toLowerCase();
      setSearchQuery(code);
      setAuditError(null);
      setAuditSuccessMsg(null);

      // 1. Check already loaded audit rows (exact part/barcode match first, then substring)
      const exactRow = auditRows.find((r) => {
        const part = partMap.get(r.partId);
        return (
          r.partNumber.toLowerCase() === needle ||
          (part?.barcode ?? '').toLowerCase() === needle
        );
      });
      const subRow =
        exactRow ??
        auditRows.find((r) => {
          const part = partMap.get(r.partId);
          return (
            r.partNumber.toLowerCase().includes(needle) ||
            r.partDescription.toLowerCase().includes(needle) ||
            (part ? partMatchesSearchQuery(part, code) : false)
          );
        });

      if (subRow) {
        setScanNotice({
          type: 'info',
          text:
            language === 'hi'
              ? `${subRow.partNumber} (${subRow.rackCode}) मिला — वास्तविक मात्रा दर्ज करें।`
              : `Found ${subRow.partNumber} (${subRow.rackCode}) — enter actual qty.`,
        });
        focusRowInput(subRow.balanceId);
        return;
      }

      // 2. Not in current rows — search in currently selected rack (or all balances if no rack chosen)
      const pool =
        selectedAuditRackId && selectedAuditRackId !== 'default'
          ? balances.filter((b) => b.rackId === selectedAuditRackId)
          : balances;

      const exactBal = pool.find((b) => {
        const part = partMap.get(b.partId);
        return (
          b.partNumber.toLowerCase() === needle ||
          (part?.barcode ?? '').toLowerCase() === needle
        );
      });
      const matchedBal = exactBal ?? pool.find((b) => matchBalanceByQuery(b, code));

      if (matchedBal) {
        if (!selectedAuditRackId) {
          setSelectedAuditRackId(matchedBal.rackId);
        }
        addBalanceToAudit(matchedBal);
        return;
      }

      // 3. Notify if part wasn't found in selected rack (check if it's in another rack)
      const otherBal =
        selectedAuditRackId && selectedAuditRackId !== 'default'
          ? balances.find((b) => matchBalanceByQuery(b, code))
          : undefined;
      if (otherBal) {
        setScanNotice({
          type: 'warn',
          text:
            language === 'hi'
              ? `${code} इस रैक में नहीं है (रैक ${otherBal.rackCode} में मिला)।`
              : `${code} is not in this rack (found in Rack ${otherBal.rackCode}).`,
        });
      } else {
        setScanNotice({
          type: 'warn',
          text:
            language === 'hi'
              ? `${code} इस रैक के स्टॉक में नहीं मिला।`
              : `${code} was not found in the selected rack stock.`,
        });
      }
    },
    [
      addBalanceToAudit,
      auditRows,
      balances,
      focusRowInput,
      language,
      matchBalanceByQuery,
      partMap,
      selectedAuditRackId,
    ]
  );

  const searchInputHandlers = useBarcodeInputHandlers({
    value: searchQuery,
    onValueChange: setSearchQuery,
    onParsed: (parsed) => handleBarcodeMatch(parsed.partNumber),
    mode: 'search',
    language,
  });

  useGlobalHidBarcodeScanner({
    enabled: activeTab === 'daily' && !scannerOpen,
    language,
    onScan: (parsed) => handleBarcodeMatch(parsed.partNumber),
  });

  const filteredAuditRows = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return auditRows;
    return auditRows.filter((row) => {
      const bal = balances.find((b) => b.id === row.balanceId);
      if (bal) return matchBalanceByQuery(bal, q);
      const needle = q.toLowerCase();
      return (
        row.partNumber.toLowerCase().includes(needle) ||
        row.partDescription.toLowerCase().includes(needle) ||
        row.rackCode.toLowerCase().includes(needle)
      );
    });
  }, [auditRows, balances, matchBalanceByQuery, searchQuery]);

  // Extra matching parts inside the currently audited rack that aren't in the random 15 rows yet
  const extraRackMatches = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    const existingIds = new Set(auditRows.map((r) => r.balanceId));
    const pool =
      selectedAuditRackId && selectedAuditRackId !== 'default'
        ? balances.filter((b) => b.rackId === selectedAuditRackId)
        : balances;
    return pool
      .filter((b) => !existingIds.has(b.id) && matchBalanceByQuery(b, q))
      .slice(0, 8);
  }, [auditRows, balances, matchBalanceByQuery, searchQuery, selectedAuditRackId]);

  const modifiedCount = useMemo(() => buildDailyAuditAdjustments(auditRows).length, [auditRows]);

  const handleSubmitDailyAudit = async (e: FormEvent) => {
    e.preventDefault();
    setAuditError(null);
    setAuditSuccessMsg(null);
    setScanNotice(null);

    const adjustments = buildDailyAuditAdjustments(auditRows);
    let adjustedCount = 0;
    const updatedBalances = new Map<string, number>();

    try {
      if (!isAdmin) {
        if (!onSubmitAdjustmentRequest) {
          setAuditError(
            language === 'hi'
              ? 'एडजस्टमेंट के लिए Admin अनुमोदन आवश्यक है।'
              : 'Admin approval is required for stock adjustments.'
          );
          return;
        }
        for (const adj of adjustments) {
          const direction: 'IN' | 'OUT' = adj.quantity >= 0 ? 'IN' : 'OUT';
          const absQty = Math.abs(adj.quantity);
          if (absQty <= 0) continue;
          const partMeta = parts.find((p) => p.id === adj.partId);
          const rowMeta = auditRows.find((r) => r.balanceId === adj.balanceId);
          await onSubmitAdjustmentRequest({
            partNumber: adj.partNumber,
            description: rowMeta?.partDescription || partMeta?.description || adj.partNumber,
            unit: partMeta?.unit || 'PCS',
            rackId: adj.rackId,
            rackCode: adj.rackCode,
            requestedQty: absQty,
            adjustmentDirection: direction,
            reason: `Physical audit count: ${adj.targetBalance} (was ${adj.targetBalance - adj.quantity})`,
          });
          adjustedCount += 1;
        }
        setAuditSuccessMsg(
          language === 'hi'
            ? `${adjustedCount} ऑडिट बदलाव Admin अनुमोदन के लिए भेजे गए। स्वीकृति के बाद ही स्टॉक बदलेगा।`
            : `${adjustedCount} audit adjustment(s) submitted for Admin approval. Stock updates after approval.`
        );
        return;
      }

      for (const adj of adjustments) {
        await onExecuteStockOperation(
          {
            idempotencyKey: makeIdempotencyKey(`audit_${adj.balanceId}`),
            type: 'ADJUSTMENT',
            partId: adj.partId,
            rackId: adj.rackId,
            rackCode: adj.rackCode,
            quantity: adj.quantity,
            targetBalance: adj.targetBalance,
            notes: adj.notes,
          },
          `Audit Adjustment ${adj.partNumber}`
        );
        adjustedCount += 1;
        updatedBalances.set(adj.balanceId, adj.targetBalance);
      }

      setAuditSuccessMsg(
        adjustedCount > 0
          ? `${t('auditSuccessNotice')} (${adjustedCount})`
          : t('auditSuccessNotice')
      );
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      if (updatedBalances.size > 0) {
        setAuditRows((prev) =>
          prev.map((r) => {
            const nextBal = updatedBalances.get(r.balanceId);
            return nextBal !== undefined
              ? { ...r, systemBalance: nextBal, countedQty: String(nextBal) }
              : r;
          })
        );
      }
    }
  };

  const handleSubmitOilAudit = async (e: FormEvent) => {
    e.preventDefault();
    setAuditError(null);
    setOilSuccessMsg(null);
    try {
      for (const drum of lubricantDrums) {
        const valStr = oilAuditCounts[drum.id];
        if (valStr === undefined || valStr.trim() === '') continue;
        const countedLitres = Math.round(Number(valStr) * 1000) / 1000;
        if (!Number.isFinite(countedLitres) || countedLitres < 0) continue;
        if (countedLitres !== drum.remainingLitres) {
          const updated: LubricantDrum = {
            ...drum,
            remainingLitres: countedLitres,
            updatedAtIso: new Date().toISOString(),
          };
          await onSaveDrum(updated, 'DRUM_AUDIT_ADJUSTMENT');
        }
      }
      setOilSuccessMsg(t('auditSuccessNotice'));
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const selectedRackObj = racks.find((r) => r.id === selectedAuditRackId);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ClipboardCheck className="w-6 h-6 text-blue-700 dark:text-blue-400" />
            <span>{t('auditCenterTitle')}</span>
          </h1>
        </div>

        <div
          role="tablist"
          className="inline-flex p-1 rounded-md bg-slate-200/70 dark:bg-slate-800 border border-slate-300 dark:border-slate-700"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'daily'}
            onClick={() => setActiveTab('daily')}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'daily'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('dailyRackAuditTab')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'oil'}
            onClick={() => setActiveTab('oil')}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'oil'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('weeklyOilAuditTab')}
          </button>
        </div>
      </div>

      {auditError && (
        <div className="p-3 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{auditError}</span>
        </div>
      )}

      {activeTab === 'daily' && (
        <div className="space-y-4">
          {/* Controls Strip */}
          <div className="rs-surface rounded-md p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={selectedAuditRackId}
                onChange={(e) => loadRackAudit(e.target.value, false)}
                aria-label={t('selectRack')}
                className="rs-input min-h-[38px] px-3 py-1.5 rounded-md text-xs font-semibold text-slate-900 dark:text-slate-100"
              >
                <option value="">
                  {language === 'hi' ? 'रैक चुनें (सभी पार्ट्स लोड हों)' : 'Select Rack (Load All)'}
                </option>
                {activeRacks.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}
                    {r.name ? ` — ${r.name}` : ''}
                  </option>
                ))}
              </select>

              {selectedRackObj && (
                <div className="flex items-center gap-1.5 text-xs font-mono">
                  <span className="text-slate-500">{t('auditRandomRackLabel')}</span>
                  <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-bold border border-blue-200 dark:border-blue-800">
                    {selectedRackObj.code}
                  </span>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={generateDailyAudit}
              className="rs-btn-primary min-h-[38px] px-4 py-1.5 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-2 shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{t('startDailyAuditBtn')}</span>
            </button>
          </div>

          {/* Search Bar + Barcode Scanner */}
          <div className="rs-surface rounded-md p-3.5 space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={searchInputHandlers.onChange}
                  onKeyDown={searchInputHandlers.onKeyDown}
                  onPaste={searchInputHandlers.onPaste}
                  placeholder={
                    language === 'hi'
                      ? 'पार्ट नंबर, विवरण या बारकोड खोजें / स्कैन करें...'
                      : 'Search or scan part number, description, or barcode...'
                  }
                  className="rs-input w-full min-h-[40px] pl-9 pr-9 py-1.5 rounded-md text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label={t('close')}
                    onClick={() => {
                      setSearchQuery('');
                      setScanNotice(null);
                      setHighlightedBalanceId(null);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="rs-btn-secondary min-h-[40px] px-4 py-1.5 rounded-md text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span>{t('scanBarcode')}</span>
              </button>
            </div>

            {scanNotice && (
              <p
                className={`text-xs font-medium ${
                  scanNotice.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : scanNotice.type === 'warn'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-blue-700 dark:text-blue-400'
                }`}
              >
                {scanNotice.text}
              </p>
            )}

            {/* Quick-add matching items from the rack that weren't in the initial 15 random rows */}
            {extraRackMatches.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {language === 'hi'
                    ? 'ऑडिट सूची में जोड़ने के लिए उपलब्ध'
                    : 'Available in rack — add to audit'}
                </p>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {extraRackMatches.map((b) => (
                    <div
                      key={b.id}
                      className="py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {b.partNumber}
                        </span>{' '}
                        <span className="text-slate-600 dark:text-slate-400 truncate">
                          · {b.partDescription}
                        </span>{' '}
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          ({t('rack')} {b.rackCode} · {b.currentBalance})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => addBalanceToAudit(b)}
                        className="rs-btn-secondary h-7 px-2.5 rounded text-xs font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center gap-1 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('add')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {auditSuccessMsg && (
            <div className="p-3.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{auditSuccessMsg}</span>
            </div>
          )}

          {auditRows.length > 0 && (
            <form onSubmit={handleSubmitDailyAudit} className="space-y-3.5">
              <div className="rs-surface rounded-md overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="rs-table-head text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                        <th className="py-2.5 px-3 w-10 text-center">#</th>
                        <th className="py-2.5 px-3">{t('partNumber')}</th>
                        <th className="py-2.5 px-3">{t('partDescription')}</th>
                        <th className="py-2.5 px-3">{t('rack')}</th>
                        <th className="py-2.5 px-3 text-right">{t('currentBalance')}</th>
                        <th className="py-2.5 px-3 text-right min-w-[140px]">
                          {t('physicalCountedCol')}
                        </th>
                        <th className="py-2.5 px-3 text-right">{t('varianceCol')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredAuditRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="py-6 px-3 text-center text-slate-500 dark:text-slate-400"
                          >
                            {t('noData')}
                          </td>
                        </tr>
                      ) : (
                        filteredAuditRows.map((row, idx) => {
                          const raw = row.countedQty.trim();
                          const counted = raw === '' ? NaN : Number(raw);
                          const hasCounted = raw !== '' && Number.isFinite(counted) && counted >= 0;
                          const diff = hasCounted
                            ? Math.round((counted - row.systemBalance) * 1000) / 1000
                            : 0;
                          const isHighlighted = highlightedBalanceId === row.balanceId;
                          return (
                            <tr
                              key={row.balanceId}
                              className={`rs-table-row ${
                                isHighlighted ? 'bg-blue-50/80 dark:bg-blue-950/40' : ''
                              }`}
                            >
                              <td className="py-2.5 px-3 text-center font-mono text-slate-400">
                                {idx + 1}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {row.partNumber}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 max-w-[260px] truncate">
                                {row.partDescription}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-xs whitespace-nowrap">
                                {row.rackCode}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                                {row.systemBalance}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <input
                                  ref={(el) => {
                                    if (el) qtyInputRefs.current.set(row.balanceId, el);
                                    else qtyInputRefs.current.delete(row.balanceId);
                                  }}
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={row.countedQty}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setAuditRows((prev) =>
                                      prev.map((r) =>
                                        r.balanceId === row.balanceId
                                          ? { ...r, countedQty: val }
                                          : r
                                      )
                                    );
                                  }}
                                  className="rs-input w-24 min-h-[34px] px-2.5 py-1 text-right rounded-md font-mono font-bold tabular-nums"
                                />
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                                {diff === 0 ? (
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    0 (Match)
                                  </span>
                                ) : diff > 0 ? (
                                  <span className="text-blue-700 dark:text-blue-400">+{diff}</span>
                                ) : (
                                  <span className="text-rose-700 dark:text-rose-400">{diff}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {canOperate && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                    {filteredAuditRows.length} / {auditRows.length} {t('partsWord')}
                    {modifiedCount > 0 && ` · ${modifiedCount} changed`}
                  </span>
                  <button
                    type="submit"
                    disabled={saving || (!isAdmin && modifiedCount === 0)}
                    className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-md text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {isAdmin
                        ? `${t('submitAuditBtn')}${modifiedCount > 0 ? ` (${modifiedCount})` : ''}`
                        : language === 'hi'
                          ? `एडमिन अनुमोदन के लिए भेजें${modifiedCount > 0 ? ` (${modifiedCount})` : ''}`
                          : `Submit for Admin Approval${modifiedCount > 0 ? ` (${modifiedCount})` : ''}`}
                    </span>
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      )}

      {activeTab === 'oil' && (
        <div className="space-y-4">
          <div className="rs-surface rounded-md p-4 space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Droplets className="w-4 h-4 text-amber-500" />
              <span>{t('weeklyOilAuditTab')}</span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {t('oilAuditInstructions')}
            </p>
          </div>

          {oilSuccessMsg && (
            <div className="p-3.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{oilSuccessMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmitOilAudit} className="space-y-3.5">
            <div className="rs-surface rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="rs-table-head text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                      <th className="py-2.5 px-3 w-10 text-center">#</th>
                      <th className="py-2.5 px-3">{t('oilAuditDrumIdCol')}</th>
                      <th className="py-2.5 px-3">{t('oilAuditGradeCol')}</th>
                      <th className="py-2.5 px-3">{t('oilAuditLocationCol')}</th>
                      <th className="py-2.5 px-3 text-right">{t('oilAuditSystemLitresCol')}</th>
                      <th className="py-2.5 px-3 text-right min-w-[140px]">
                        {t('oilAuditPhysicalLitresCol')}
                      </th>
                      <th className="py-2.5 px-3 text-right">{t('varianceCol')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {lubricantDrums.map((drum, idx) => {
                      const valStr = oilAuditCounts[drum.id] ?? String(drum.remainingLitres);
                      const raw = valStr.trim();
                      const counted = raw === '' ? NaN : Number(raw);
                      const hasCounted = raw !== '' && Number.isFinite(counted) && counted >= 0;
                      const diff = hasCounted
                        ? Math.round((counted - drum.remainingLitres) * 1000) / 1000
                        : 0;
                      return (
                        <tr key={drum.id} className="rs-table-row">
                          <td className="py-2.5 px-3 text-center font-mono text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 dark:text-slate-100">
                            {drum.containerId}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-800 dark:text-slate-200">
                            {drum.oilGrade}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-xs">{drum.rackLocation}</td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                            {drum.remainingLitres} L
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={valStr}
                              onChange={(e) => {
                                const val = e.target.value;
                                setOilAuditCounts((prev) => ({ ...prev, [drum.id]: val }));
                              }}
                              className="rs-input w-24 min-h-[34px] px-2.5 py-1 text-right rounded-md font-mono font-bold tabular-nums"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                            {diff === 0 ? (
                              <span className="text-emerald-700 dark:text-emerald-400">0 L</span>
                            ) : diff > 0 ? (
                              <span className="text-blue-700 dark:text-blue-400">+{diff} L</span>
                            ) : (
                              <span className="text-rose-700 dark:text-rose-400">{diff} L</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {canOperate && lubricantDrums.length > 0 && (
              <div className="flex justify-end">
                {isAdmin ? (
                  <button
                    type="submit"
                    disabled={saving}
                    className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-md text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{t('submitOilAuditBtn')}</span>
                  </button>
                ) : (
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                    {language === 'hi'
                      ? 'ऑयल ड्रम बैलेंस एडजस्ट करने के लिए Admin अनुमति आवश्यक है।'
                      : 'Store Admin permission is required to adjust oil drum balances.'}
                  </p>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={(scanned) => {
          handleBarcodeMatch(scanned.partNumber);
        }}
      />
    </div>
  );
}
