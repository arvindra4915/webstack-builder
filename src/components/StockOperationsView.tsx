import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Camera, Lock, RefreshCw, Search, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  findBalanceForPartAndRack,
  makeIdempotencyKey,
} from '../lib/inventoryService.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { RS_EASE } from './MotionPrimitives.tsx';
import type {
  Part,
  PendingOfflineOp,
  Rack,
  StockBalance,
  StockOperationPayload,
} from '../types/rackstock.ts';

interface StockOperationsViewProps {
  t: (key: TranslationKey) => string;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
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
}

type OpType = 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';

export function StockOperationsView({
  t,
  parts,
  racks,
  balances,
  canOperate,
  isOnline,
  saving,
  syncing,
  pendingOps,
  preset,
  onExecute,
  onSyncNow,
  onDiscardPending,
}: StockOperationsViewProps) {
  const [operation, setOperation] = useState<OpType>('IN');
  const [partId, setPartId] = useState('');
  const [partInput, setPartInput] = useState('');
  const [rackId, setRackId] = useState('');
  const [destRackId, setDestRackId] = useState('');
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
    if (preset.rackId) setRackId(preset.rackId);
  }, [preset]);

  const activeRacks = useMemo(() => racks.filter((r) => r.active), [racks]);
  const selectedPart = useMemo(() => parts.find((p) => p.id === partId), [parts, partId]);

  useEffect(() => {
    if (selectedPart) {
      setPartInput(selectedPart.partNumber);
    }
  }, [selectedPart]);

  const partSuggestions = useMemo(() => {
    const q = partInput.trim().toLowerCase();
    if (!q || (selectedPart && selectedPart.partNumber.toLowerCase() === q)) return [];
    return parts
      .filter(
        (p) =>
          p.partNumber.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [parts, partInput, selectedPart]);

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
      const typed = partInput.trim().toUpperCase();
      const found = parts.find((p) => p.partNumber.trim().toUpperCase() === typed);
      if (found) {
        resolvedPartId = found.id;
        setPartId(found.id);
      }
    }

    if (!resolvedPartId || !rackId) {
      setError(t('errMissingFields'));
      return;
    }

    const qtyNum = Number(quantity);
    const currentAvail = srcBalance?.currentBalance ?? 0;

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

    if (operation === 'TRANSFER') {
      if (!destRackId) {
        setError(t('errMissingFields'));
        return;
      }
      if (rackId === destRackId) {
        setError(t('errSameRack'));
        return;
      }
    }

    const idempotencyKey = makeIdempotencyKey('tx');
    const srcRack = racks.find((r) => r.id === rackId);
    const dstRack = racks.find((r) => r.id === destRackId);

    const payload: StockOperationPayload = {
      idempotencyKey,
      operation,
      partId,
      rackId,
      balanceId: srcBalance?.id,
      destinationRackId: operation === 'TRANSFER' ? destRackId : undefined,
      destinationBalanceId: operation === 'TRANSFER' ? dstBalance?.id : undefined,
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
        ? `${selectedPart?.partNumber ?? partId} (${qtyNum}) ${srcRack?.code} → ${dstRack?.code}`
        : `${operation} · ${selectedPart?.partNumber ?? partId} (${operation === 'ADJUSTMENT' ? `= ${targetBalance}` : qtyNum}) @ ${srcRack?.code}`;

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
    <div className="space-y-6">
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
        className="rs-reveal rs-stagger-1 inline-flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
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
              className={`relative px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
                active
                  ? 'text-slate-900 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="rs-op-tab-pill"
                  transition={{ duration: 0.24, ease: RS_EASE }}
                  className="absolute inset-0 rounded-lg bg-white dark:bg-slate-900 shadow-sm border border-slate-200/70 dark:border-slate-700/70"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Operation Form */}
      <form
        onSubmit={handleSubmit}
        className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-5 sm:p-6 space-y-5 max-w-3xl"
      >
        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-800 dark:text-red-300">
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
                onChange={(e) => {
                  const val = e.target.value;
                  setPartInput(val);
                  const match = parts.find((p) => p.partNumber.trim().toUpperCase() === val.trim().toUpperCase());
                  if (match) {
                    setPartId(match.id);
                  } else {
                    setPartId('');
                  }
                }}
                placeholder="Type Part No. or description to search..."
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

          {partSuggestions.length > 0 && !selectedPart && (
            <div className="mt-1.5 rs-surface border-blue-200/80 dark:border-blue-800/70 rounded-xl shadow-lg overflow-hidden max-h-48 overflow-y-auto z-10 relative">
              {partSuggestions.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPartId(p.id);
                    setPartInput(p.partNumber);
                  }}
                  className="rs-table-row w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100 dark:border-slate-800 font-mono"
                >
                  <span className="font-semibold text-blue-700 dark:text-blue-400 shrink-0">
                    {p.partNumber}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 truncate flex-1 font-sans">
                    {p.description}
                  </span>
                  <span className="text-slate-400 text-[11px] shrink-0 font-sans">
                    {p.unit}
                  </span>
                </button>
              ))}
            </div>
          )}

          {selectedPart && (
            <div className="mt-1.5 text-xs text-emerald-700 dark:text-emerald-400 font-medium flex items-center justify-between gap-2 font-mono bg-emerald-50/90 dark:bg-emerald-950/35 px-3.5 py-2.5 rounded-xl border border-emerald-200/80 dark:border-emerald-900">
              <span className="truncate">✓ Selected: {selectedPart.partNumber} — {selectedPart.description} ({selectedPart.unit})</span>
              <button
                type="button"
                onClick={() => {
                  setPartId('');
                  setPartInput('');
                }}
                className="text-slate-500 hover:text-red-700 dark:text-slate-400 underline text-xs shrink-0 font-sans transition-colors"
              >
                Change
              </button>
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
            <select
              required
              value={rackId}
              onChange={(e) => setRackId(e.target.value)}
              className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm font-mono"
            >
              <option value="">{t('selectRack')}</option>
              {activeRacks.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code}
                  {r.name && r.name !== r.code ? ` — ${r.name}` : ''}
                </option>
              ))}
            </select>
          </div>

          {operation === 'TRANSFER' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {t('destRack')}
              </label>
              <select
                required
                value={destRackId}
                onChange={(e) => setDestRackId(e.target.value)}
                className="rs-input w-full min-h-[44px] px-3 py-2 rounded-xl text-sm font-mono"
              >
                <option value="">{t('selectRack')}</option>
                {activeRacks.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}
                    {r.name && r.name !== r.code ? ` — ${r.name}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Live Balance Readouts */}
        {partId && rackId && (
          <div
            className={`grid grid-cols-1 ${operation === 'TRANSFER' && destRackId ? 'sm:grid-cols-2' : ''} gap-3`}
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

            {operation === 'TRANSFER' && destRackId && (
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
              className="rs-input w-full sm:w-56 min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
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
        <section className="rs-surface border-amber-300/80 dark:border-amber-800/80 rounded-2xl overflow-hidden max-w-3xl">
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
                    <p className="mt-0.5 text-xs text-red-700 dark:text-red-400">
                      {item.error}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onDiscardPending(item.id)}
                  className="min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 inline-flex items-center gap-1 shrink-0"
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
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={(scanned) => {
          // Fill ONLY the Part Number lookup field; preserve Quantity, Rack, Reference, Remarks
          setPartInput(scanned.partNumber);
          const match = parts.find(
            (p) => p.partNumber.trim().toUpperCase() === scanned.partNumber.trim().toUpperCase()
          );
          setPartId(match ? match.id : '');
          setError(null);
        }}
      />
    </div>
  );
}
