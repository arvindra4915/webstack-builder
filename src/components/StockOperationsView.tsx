import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertTriangle, ArrowRightLeft, Camera, Check, Lock, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { useBarcodeInputHandlers, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import {
  findBalanceForPartAndRack,
  makeIdempotencyKey,
} from '../lib/inventoryService.ts';
import {
  partMatchesSearchQuery,
  resolvePartByCodeOrCrossRef,
  resolveSupersessionInfo,
} from '../lib/partLinkingUtils.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { RackComboInput } from './RackComboInput.tsx';
import { resolveRackSelection } from '../lib/rackSelectionUtils.ts';
import {
  findMatchingActiveDrums,
  findMatchingActiveDrumsForPart,
  searchActiveDrumSuggestions,
} from '../lib/lubricantUtils.ts';
import type {
  Language,
  LubricantDrum,
  Part,
  PendingOfflineOp,
  Rack,
  StockBalance,
  StockOperationPayload,
} from '../types/rackstock.ts';

interface StockOperationsViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  lubricantDrums?: LubricantDrum[];
  canOperate: boolean;
  isOnline: boolean;
  saving: boolean;
  syncing: boolean;
  pendingOps: PendingOfflineOp[];
  preset?: {
    operation: 'IN' | 'OUT' | 'TRANSFER';
    partId: string;
    rackId?: string;
  } | null;
  onExecute: (payload: StockOperationPayload, summaryLabel: string) => Promise<void>;
  onSyncNow: () => void;
  onDiscardPending: (id: string) => void;
  onOpenLubricantsTab?: () => void;
}

type OpType = 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';

export function StockOperationsView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  lubricantDrums = [],
  canOperate,
  isOnline,
  saving,
  syncing,
  pendingOps,
  preset,
  onExecute,
  onSyncNow,
  onDiscardPending,
  onOpenLubricantsTab,
}: StockOperationsViewProps) {
  const [operation, setOperation] = useState<OpType>('IN');
  const [partId, setPartId] = useState('');
  const [partInput, setPartInput] = useState('');
  const [rackId, setRackId] = useState('');
  const [rackText, setRackText] = useState('');
  const [destRackId, setDestRackId] = useState('');
  const [destRackText, setDestRackText] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [targetBalance, setTargetBalance] = useState('0');
  const [rackMinStock, setRackMinStock] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEffect(() => {
    if (!preset) return;
    setOperation(preset.operation);
    setPartId(preset.partId);
    if (preset.rackId) {
      setRackId(preset.rackId);
      const presetRack = racks.find((r) => r.id === preset.rackId);
      if (presetRack) {
        setRackText(presetRack.code);
      }
    }
  }, [preset, racks]);

  const activeRacks = useMemo(() => racks.filter((r) => r.active), [racks]);
  const selectedPart = useMemo(() => parts.find((p) => p.id === partId), [parts, partId]);

  useEffect(() => {
    if (selectedPart) {
      setPartInput(selectedPart.partNumber);
    }
  }, [selectedPart]);

  const applyScannedPartCode = (scannedPartNumber: string) => {
    setPartInput(scannedPartNumber);
    const lookup = resolvePartByCodeOrCrossRef(scannedPartNumber, parts);
    if (
      lookup.matchedPart &&
      (lookup.matchedVia === 'partNumber' || lookup.matchedVia === 'barcode')
    ) {
      setPartId(lookup.matchedPart.id);
    } else {
      setPartId('');
    }
    setError(null);
  };

  const partInputScanHandlers = useBarcodeInputHandlers({
    value: partInput,
    onValueChange: (val) => {
      setPartInput(val);
      if (val.includes('#')) {
        setPartId('');
        return;
      }
      const lookup = resolvePartByCodeOrCrossRef(val, parts);
      if (
        lookup.matchedPart &&
        (lookup.matchedVia === 'partNumber' || lookup.matchedVia === 'barcode')
      ) {
        setPartId(lookup.matchedPart.id);
      } else {
        setPartId('');
      }
    },
    onParsed: (parsed) => applyScannedPartCode(parsed.partNumber),
    mode: 'part-number',
    language,
  });

  useGlobalHidBarcodeScanner({
    enabled: !scannerOpen,
    language,
    onScan: (parsed) => applyScannedPartCode(parsed.partNumber),
  });

  const balancesByPart = useMemo(() => {
    const map = new Map<string, StockBalance[]>();
    for (const b of balances) {
      const list = map.get(b.partId);
      if (list) list.push(b);
      else map.set(b.partId, [b]);
    }
    return map;
  }, [balances]);

  const partSuggestions = useMemo(() => {
    const q = partInput.trim();
    if (!q || (selectedPart && selectedPart.partNumber.toLowerCase() === q.toLowerCase())) return [];
    return parts
      .filter((p) => partMatchesSearchQuery(p, q, balancesByPart.get(p.id)))
      .slice(0, 10);
  }, [parts, partInput, selectedPart, balancesByPart]);

  const matchedOilDrum = useMemo(() => {
    const q = partInput.trim();
    if (selectedPart) {
      return (
        findMatchingActiveDrumsForPart(selectedPart, lubricantDrums)[0] ??
        findMatchingActiveDrums(selectedPart.partNumber, lubricantDrums)[0] ??
        null
      );
    }
    if (!q) return null;
    return findMatchingActiveDrums(q, lubricantDrums)[0] ?? null;
  }, [partInput, selectedPart, lubricantDrums]);

  const oilDrumSuggestions = useMemo(() => {
    const q = partInput.trim();
    if (!q || selectedPart || matchedOilDrum) return [];
    return searchActiveDrumSuggestions(q, lubricantDrums, 5);
  }, [partInput, selectedPart, matchedOilDrum, lubricantDrums]);

  const activeSupersession = useMemo(() => {
    if (!selectedPart && !partInput.trim()) return null;
    const info = resolveSupersessionInfo(
      { part: selectedPart ?? null, query: selectedPart ? selectedPart.partNumber : partInput },
      parts,
      balances
    );
    if (!info.isSuperseded && info.alternateParts.length === 0) return null;
    return info;
  }, [selectedPart, partInput, parts, balances]);

  const switchToLinkedPart = (targetPart: Part, preferredRackId?: string) => {
    setPartId(targetPart.id);
    setPartInput(targetPart.partNumber);
    if (preferredRackId) {
      setRackId(preferredRackId);
      const matched = racks.find((r) => r.id === preferredRackId);
      if (matched) setRackText(matched.code);
    }
    setError(null);
  };

  // Sync newly created racks back to rackId/destRackId once Firestore streams them
  useEffect(() => {
    if (!rackId && rackText.trim()) {
      const m = resolveRackSelection({
        inputText: rackText,
        racks,
        allowCreate: false,
      });
      if (m?.rackId) setRackId(m.rackId);
    }
    if (!destRackId && destRackText.trim()) {
      const m = resolveRackSelection({
        inputText: destRackText,
        racks,
        allowCreate: false,
      });
      if (m?.rackId) setDestRackId(m.rackId);
    }
  }, [racks, rackId, rackText, destRackId, destRackText]);

  const partBalanceByRackId = useMemo(() => {
    if (!partId) return undefined;
    const map = new Map<string, number>();
    for (const b of balancesByPart.get(partId) ?? []) {
      map.set(b.rackId, b.currentBalance);
    }
    return map;
  }, [partId, balancesByPart]);

  const srcBalance = useMemo(() => {
    if (!partId || !rackId) return null;
    return findBalanceForPartAndRack(balances, partId, rackId);
  }, [partId, rackId, balances]);

  const dstBalance = useMemo(() => {
    if (!partId || !destRackId) return null;
    return findBalanceForPartAndRack(balances, partId, destRackId);
  }, [partId, destRackId, balances]);

  useEffect(() => {
    if (operation === 'ADJUSTMENT') {
      setTargetBalance(String(srcBalance?.currentBalance ?? 0));
    }
  }, [operation, srcBalance]);

  if (!canOperate) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <Lock className="w-8 h-8 text-slate-400 mx-auto" />
        <h1 className="text-lg font-semibold">{t('operatorOnlyTitle')}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {t('operatorOnlyBody')}
        </p>
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    let resolvedPartId = partId;
    if (!resolvedPartId && partInput.trim()) {
      const lookup = resolvePartByCodeOrCrossRef(partInput, parts);
      if (
        lookup.matchedPart &&
        (lookup.matchedVia === 'partNumber' || lookup.matchedVia === 'barcode')
      ) {
        resolvedPartId = lookup.matchedPart.id;
        setPartId(lookup.matchedPart.id);
      }
    }

    const resolvedSrcRack = resolveRackSelection({
      inputText: rackText,
      selectedRackId: rackId,
      racks,
      allowCreate: operation === 'IN',
    });

    if (!resolvedPartId || !resolvedSrcRack) {
      setError(
        !resolvedPartId || !rackText.trim()
          ? t('errMissingFields')
          : t('errRackNotFound')
      );
      return;
    }

    const effectiveSrcBal = resolvedSrcRack.rackId
      ? findBalanceForPartAndRack(balances, resolvedPartId, resolvedSrcRack.rackId)
      : null;
    const qtyNum = Number(quantity);
    const currentAvail = effectiveSrcBal?.currentBalance ?? 0;

    if (operation === 'IN' || operation === 'OUT' || operation === 'TRANSFER') {
      if (Number.isNaN(qtyNum) || qtyNum <= 0) {
        setError(t('errInvalidQuantity'));
        return;
      }
    }

    if (operation === 'OUT' || operation === 'TRANSFER') {
      if (qtyNum > currentAvail) {
        setError(t('errInsufficientStock'));
        return;
      }
    }

    let resolvedDstRack = null;
    if (operation === 'TRANSFER') {
      if (!destRackText.trim() && !destRackId) {
        setError(t('errMissingFields'));
        return;
      }
      resolvedDstRack = resolveRackSelection({
        inputText: destRackText,
        selectedRackId: destRackId,
        racks,
        allowCreate: true,
      });
      if (!resolvedDstRack) {
        setError(t('errMissingFields'));
        return;
      }
      if (
        (resolvedSrcRack.rackId &&
          resolvedDstRack.rackId &&
          resolvedSrcRack.rackId === resolvedDstRack.rackId) ||
        resolvedSrcRack.rackCode === resolvedDstRack.rackCode
      ) {
        setError(t('errSameRack'));
        return;
      }
    }

    const effectiveDstBal =
      operation === 'TRANSFER' && resolvedDstRack?.rackId
        ? findBalanceForPartAndRack(balances, resolvedPartId, resolvedDstRack.rackId)
        : null;

    const idempotencyKey = makeIdempotencyKey('tx');

    const payload: StockOperationPayload = {
      idempotencyKey,
      operation,
      partId: resolvedPartId,
      rackId: resolvedSrcRack.rackId,
      rackCode: resolvedSrcRack.rackCode,
      balanceId: effectiveSrcBal?.id,
      destinationRackId: operation === 'TRANSFER' ? resolvedDstRack?.rackId : undefined,
      destinationRackCode: operation === 'TRANSFER' ? resolvedDstRack?.rackCode : undefined,
      destinationBalanceId: operation === 'TRANSFER' ? effectiveDstBal?.id : undefined,
      quantity: operation === 'ADJUSTMENT' ? Number(targetBalance) - currentAvail : qtyNum,
      targetBalance:
        operation === 'ADJUSTMENT' ? Math.max(0, Number(targetBalance) || 0) : undefined,
      rackMinStock:
        operation === 'IN' && rackMinStock !== ''
          ? Math.max(0, Number(rackMinStock) || 0)
          : undefined,
      referenceNo: referenceNo.trim(),
      remarks: remarks.trim(),
    };

    const summaryLabel =
      operation === 'TRANSFER'
        ? `${selectedPart?.partNumber ?? resolvedPartId} (${qtyNum}) ${resolvedSrcRack.rackCode} → ${resolvedDstRack?.rackCode ?? ''}`
        : `${operation} · ${selectedPart?.partNumber ?? resolvedPartId} (${operation === 'ADJUSTMENT' ? `= ${targetBalance}` : qtyNum}) @ ${resolvedSrcRack.rackCode}`;

    try {
      await onExecute(payload, summaryLabel);
      setQuantity('1');
      setReferenceNo('');
      setRemarks('');
      setRackMinStock('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  return (
    <div className="w-full space-y-6">
      <div className="rs-reveal">
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('operationsTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('operationsSubtitle')}
        </p>
      </div>

      {/* Operation Mode Segmented Bar */}
      <div
        role="tablist"
        className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
      >
        {(
          [
            { id: 'IN', label: t('moveIn') },
            { id: 'OUT', label: t('moveOut') },
            { id: 'TRANSFER', label: t('moveTransfer') },
            { id: 'ADJUSTMENT', label: t('moveAdjustment') },
          ] as const
        ).map((tab) => {
          const active = operation === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setOperation(tab.id);
                setError(null);
              }}
              className={`min-h-[40px] px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
                active
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Operation Form */}
      <form
        onSubmit={handleSubmit}
        className="w-full rs-surface rounded-xl p-5 sm:p-6 space-y-5"
      >
        {error && (
          <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-300">
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            {t('selectPart')} *
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                value={partInput}
                onChange={partInputScanHandlers.onChange}
                onKeyDown={partInputScanHandlers.onKeyDown}
                onPaste={partInputScanHandlers.onPaste}
                placeholder={t('typePartSearchPlaceholder')}
                className="rs-input w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl text-sm font-mono uppercase"
              />
            </div>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              aria-label={t('scanBarcode')}
              title={t('scanBarcode')}
              className="rs-btn-secondary min-h-[44px] px-3.5 py-2 rounded-xl text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span className="hidden sm:inline">{t('scanBarcode')}</span>
            </button>
          </div>

          {(partSuggestions.length > 0 || oilDrumSuggestions.length > 0) && !selectedPart && (
            <div className="mt-1.5 rs-surface border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden max-h-60 overflow-y-auto z-10 relative">
              {partSuggestions.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPartId(p.id);
                    setPartInput(p.partNumber);
                  }}
                  className="rs-table-row w-full min-h-[44px] px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-200 dark:border-slate-800 font-mono"
                >
                  <span className="font-semibold text-blue-700 dark:text-blue-400 shrink-0">
                    {p.partNumber}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 truncate flex-1 font-sans">
                    {p.description}
                    {p.replacesPartNo ? ` · ${t('replacesPrefix')}: ${p.replacesPartNo}` : ''}
                    {p.compatibleModels ? ` · ${p.compatibleModels}` : ''}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0 font-sans">
                    {p.supersededBy && (
                      <span className="px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                        {t('badgeSuperseded')}
                      </span>
                    )}
                    <span className="text-slate-400 text-[11px]">{p.unit}</span>
                  </div>
                </button>
              ))}
              {oilDrumSuggestions.map((dMatch) => (
                <button
                  key={`oil-sug-${dMatch.drum.id}`}
                  type="button"
                  onClick={() => {
                    setPartId('');
                    setPartInput(dMatch.code || dMatch.drum.containerId);
                  }}
                  className="rs-table-row w-full min-h-[44px] px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-200 dark:border-slate-800 font-mono"
                >
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-sans font-bold">
                      {t('lubAutoBadge')}
                    </span>
                    <span className="font-semibold text-blue-700 dark:text-blue-400">
                      {dMatch.code || dMatch.drum.containerId}
                    </span>
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 truncate flex-1 font-sans">
                    {dMatch.drum.oilGrade} · {dMatch.drum.rackLocation}
                  </span>
                  <span className="text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold shrink-0">
                    {dMatch.remainingLitres} {dMatch.unitLabel}
                  </span>
                </button>
              ))}
            </div>
          )}

          {matchedOilDrum && (!selectedPart || !srcBalance || srcBalance.currentBalance <= 0) && (
            <div className="mt-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/35 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/70 text-amber-900 dark:text-amber-200 text-[10px] font-bold">
                    {t('lubAutoBadge')}
                  </span>
                  <span className="font-semibold text-amber-950 dark:text-amber-100">
                    {t('lubStockOpsRedirectTitle')}: {matchedOilDrum.drum.oilGrade} ({matchedOilDrum.drum.containerId})
                  </span>
                </div>
                <p className="text-amber-900/85 dark:text-amber-200/85">
                  {matchedOilDrum.drum.rackLocation} · {t('lubRemainingLabel')}:{' '}
                  <strong className="font-mono">
                    {matchedOilDrum.remainingLitres} {matchedOilDrum.unitLabel}
                  </strong>{' '}
                  — {t('lubStockOpsRedirectDesc')}
                </p>
              </div>
              {onOpenLubricantsTab && (
                <button
                  type="button"
                  onClick={onOpenLubricantsTab}
                  className="rs-btn-primary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0"
                >
                  {t('lubStockOpsOpenTabBtn')}
                </button>
              )}
            </div>
          )}

          {selectedPart && (
            <div className="mt-1.5 text-xs text-emerald-700 dark:text-emerald-400 font-medium flex flex-wrap items-center justify-between gap-2 font-mono bg-emerald-50 dark:bg-emerald-950/35 px-3.5 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('selectedLabel')} {selectedPart.partNumber} — {selectedPart.description} ({selectedPart.unit})</span>
                {activeSupersession?.isSuperseded && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-sans font-semibold">
                    {t('badgeSuperseded')}
                  </span>
                )}
                {activeSupersession?.hasInStockAlternate && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[10px] font-sans font-semibold">
                    {t('badgeAltAvailable')}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setPartId('');
                  setPartInput('');
                }}
                className="text-slate-600 hover:text-rose-700 dark:text-slate-400 dark:hover:text-rose-400 underline text-xs shrink-0 font-sans transition-colors duration-150"
              >
                {t('changeBtn')}
              </button>
            </div>
          )}

          {activeSupersession?.isSuperseded && (
            <div className="mt-2 rounded-lg border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-start gap-2 min-w-0 text-amber-900 dark:text-amber-100">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <span className="font-semibold">{t('supersededByPrefix')}</span>{' '}
                  <span className="font-mono font-bold">{activeSupersession.replacementPartNumber}</span>{' '}
                  —{' '}
                  {activeSupersession.replacementPart ? (
                    <span className="font-mono tabular-nums font-medium">
                      {activeSupersession.replacementStock}{' '}
                      {activeSupersession.replacementRackText
                        ? `${t('inStockAtRackPhrase')} ${activeSupersession.replacementRackText}`
                        : t('noStockAtAnyRack')}
                    </span>
                  ) : (
                    <span>{t('notInCatalogYet')}</span>
                  )}
                </div>
              </div>
              {activeSupersession.replacementPart && (
                <button
                  type="button"
                  onClick={() =>
                    switchToLinkedPart(
                      activeSupersession.replacementPart!,
                      activeSupersession.replacementBestRackId
                    )
                  }
                  className="rs-btn-primary min-h-[32px] px-3 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('switchToReplacementBtn')}</span>
                </button>
              )}
            </div>
          )}

          {activeSupersession && activeSupersession.alternateParts.length > 0 && (
            <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-blue-900 dark:text-blue-200">
                <span className="font-semibold">{t('badgeAlternatePart')}:</span>
                {activeSupersession.alternateParts.slice(0, 3).map((alt) => (
                  <button
                    key={alt.part.id}
                    type="button"
                    onClick={() => switchToLinkedPart(alt.part, alt.bestRackId)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 text-blue-800 dark:text-blue-200 hover:bg-blue-100/70 dark:hover:bg-blue-900/50 transition-colors duration-150"
                  >
                    <span className="font-mono font-semibold">{alt.part.partNumber}</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                      ({alt.totalStock} {alt.rackSummaryText ? `@ ${alt.rackSummaryText}` : ''})
                    </span>
                    <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                      · {t('useAlternateBtn')}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Rack Number Selection (Source + Destination when transferring) */}
        <div
          className={`grid grid-cols-1 ${operation === 'TRANSFER' ? 'sm:grid-cols-2' : ''} gap-4`}
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {operation === 'TRANSFER' ? t('sourceRack') : t('selectRack')}
            </label>
            <RackComboInput
              t={t}
              racks={activeRacks}
              selectedRackId={rackId}
              rackText={rackText}
              allowCreate={operation === 'IN'}
              allowEmpty={false}
              required={true}
              balanceByRackId={partBalanceByRackId}
              unitLabel={selectedPart?.unit ?? ''}
              minHeightClass="min-h-[44px]"
              ariaLabel={operation === 'TRANSFER' ? t('sourceRack') : t('selectRack')}
              onChange={({ rackId: nextId, rackText: nextText }) => {
                setRackId(nextId);
                setRackText(nextText);
              }}
            />
          </div>

          {operation === 'TRANSFER' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {t('destRack')}
              </label>
              <RackComboInput
                t={t}
                racks={activeRacks}
                selectedRackId={destRackId}
                rackText={destRackText}
                allowCreate={true}
                allowEmpty={false}
                required={true}
                balanceByRackId={partBalanceByRackId}
                unitLabel={selectedPart?.unit ?? ''}
                minHeightClass="min-h-[44px]"
                ariaLabel={t('destRack')}
                onChange={({ rackId: nextId, rackText: nextText }) => {
                  setDestRackId(nextId);
                  setDestRackText(nextText);
                }}
              />
            </div>
          )}
        </div>

        {/* Live Balance Readouts */}
        {partId && (rackId || rackText.trim()) && (
          <div
            className={`grid grid-cols-1 ${operation === 'TRANSFER' && (destRackId || destRackText.trim()) ? 'sm:grid-cols-2' : ''} gap-3`}
          >
            <div className="px-4 py-3 rounded-xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">
                {operation === 'TRANSFER'
                  ? `${t('sourceRack')} · ${t('availableBalance')}`
                  : t('availableBalance')}
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {srcBalance?.currentBalance ?? 0} {selectedPart?.unit ?? ''}
              </span>
            </div>

            {operation === 'TRANSFER' && (destRackId || destRackText.trim()) && (
              <div className="px-4 py-3 rounded-xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-400">
                  {t('destRack')} · {t('availableBalance')}
                </span>
                <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {dstBalance?.currentBalance ?? 0} {selectedPart?.unit ?? ''}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Quantity / Target Balance & Reference */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {operation === 'ADJUSTMENT' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {t('newTargetBalance')}
              </label>
              <input
                type="number"
                required
                min={0}
                step="any"
                value={targetBalance}
                onChange={(e) => setTargetBalance(e.target.value)}
                className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {t('quantity')}
              </label>
              <input
                type="number"
                required
                min={0.01}
                step="any"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {t('referenceNo')}
            </label>
            <input
              type="text"
              maxLength={80}
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm font-mono"
            />
          </div>
        </div>

        {operation === 'IN' && (
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {t('rackMinStock')}
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={rackMinStock}
              onChange={(e) => setRackMinStock(e.target.value)}
              placeholder={String(srcBalance?.rackMinStock ?? 0)}
              className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            {t('remarks')}
          </label>
          <input
            type="text"
            maxLength={300}
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm"
          />
        </div>

        <div className="pt-2 flex items-center justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rs-btn-primary w-full sm:w-auto min-h-[46px] px-6 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50"
          >
            {saving ? t('saving') : t('executeOperation')}
          </button>
        </div>
      </form>

      {/* Offline Pending Sync Queue */}
      {pendingOps.length > 0 && (
        <section className="w-full rs-surface border-amber-300/80 dark:border-amber-800/80 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('pendingQueueTitle')} ({pendingOps.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('pendingQueueSubtitle')}
              </p>
            </div>
            {isOnline && (
              <button
                type="button"
                disabled={syncing}
                onClick={onSyncNow}
                className="rs-btn-primary min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? t('syncing') : t('syncNow')}</span>
              </button>
            )}
          </div>

          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {pendingOps.map((item) => (
              <li
                key={item.id}
                className="rs-table-row px-5 py-3 flex items-center justify-between gap-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    {item.summaryLabel}
                  </p>
                  {item.error && (
                    <p className="mt-0.5 text-xs text-rose-700 dark:text-rose-400">
                      {item.error}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onDiscardPending(item.id)}
                  className="min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-medium text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('removeFromQueue')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={(scanned) => {
          // Fill Part Number lookup & check direct or cross-reference match; preserve Quantity, Rack, Reference, Remarks
          setPartInput(scanned.partNumber);
          const lookup = resolvePartByCodeOrCrossRef(scanned.partNumber, parts);
          if (
            lookup.matchedPart &&
            (lookup.matchedVia === 'partNumber' || lookup.matchedVia === 'barcode')
          ) {
            setPartId(lookup.matchedPart.id);
          } else {
            setPartId('');
          }
          setError(null);
        }}
      />
    </div>
  );
}
