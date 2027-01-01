import { useDeferredValue, useMemo, useState } from 'react';
import { ArrowRight, Camera, ClipboardCheck, ClipboardList, Clock, Search, TrendingUp } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { getIstDateOffsetIso } from '../lib/dateUtils.ts';
import { buildFsnSummaryMetrics, computePartFsnAgeing } from '../lib/fsnAgeingUtils.ts';
import { useBarcodeInputHandlers, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import { computeInventoryHealthSummary } from '../lib/inventoryService.ts';
import {
  partMatchesSearchQuery,
  resolveSupersessionInfo,
} from '../lib/partLinkingUtils.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { AnimatedCounter } from './MotionPrimitives.tsx';
import type {
  FsnFilterMode,
  Language,
  Movement,
  NavSection,
  Part,
  Rack,
  StockBalance,
} from '../types/rackstock.ts';

interface DashboardViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  onNavigate: (section: NavSection) => void;
  onNavigateToInventoryParts?: () => void;
  onNavigateToFsn?: (mode: FsnFilterMode) => void;
  onQuickSearchInventory: (query: string) => void;
  onOpenScanner: () => void;
  onJumpOperation: (
    op: 'IN' | 'OUT' | 'TRANSFER',
    partId: string,
    rackId?: string
  ) => void;
  canOperate: boolean;
}

export function DashboardView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  movements,
  onNavigate,
  onNavigateToInventoryParts,
  onNavigateToFsn,
  onQuickSearchInventory,
  onOpenScanner,
  onJumpOperation,
  canOperate,
}: DashboardViewProps) {
  const [quickQuery, setQuickQuery] = useState('');
  const deferredQuickQuery = useDeferredValue(quickQuery);
  const [scannerOpen, setScannerOpen] = useState(false);

  const quickSearchInputHandlers = useBarcodeInputHandlers({
    value: quickQuery,
    onValueChange: setQuickQuery,
    onParsed: (parsed) => setQuickQuery(parsed.partNumber),
    mode: 'search',
    language,
  });

  useGlobalHidBarcodeScanner({
    enabled: !scannerOpen,
    language,
    onScan: (parsed) => setQuickQuery(parsed.partNumber),
  });

  const metrics = useMemo(() => {
    const health = computeInventoryHealthSummary(parts, balances);
    const balancesByPart = new Map<string, StockBalance[]>();

    for (const b of balances) {
      const existing = balancesByPart.get(b.partId) ?? [];
      existing.push(b);
      balancesByPart.set(b.partId, existing);
    }

    const alerts: Array<{
      id: string;
      scope: 'part';
      partId: string;
      partNumber: string;
      description: string;
      rackId?: string;
      where: string;
      balance: number;
      minStock: number;
      status: 'low_stock' | 'out_of_stock';
    }> = [];

    for (const p of parts) {
      const status = health.partStatusById.get(p.id);
      if (status !== 'out_of_stock' && status !== 'low_stock') continue;
      const partTotal = health.qtyByPartId.get(p.id) ?? 0;
      const partBals = balancesByPart.get(p.id) ?? [];
      const where =
        partBals.length === 0
          ? t('alertScopePart')
          : partBals
              .slice(0, 3)
              .map((b) => `${b.rackCode} (${Math.max(0, Number(b.currentBalance) || 0)})`)
              .join(', ');
      alerts.push({
        id: `part-${p.id}`,
        scope: 'part',
        partId: p.id,
        partNumber: p.partNumber,
        description: p.description,
        rackId: partBals[0]?.rackId,
        where,
        balance: partTotal,
        minStock: Math.max(0, Number(p.partMinStock) || 0),
        status,
      });
    }

    alerts.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'out_of_stock' ? -1 : 1;
      const deficitA = a.minStock - a.balance;
      const deficitB = b.minStock - b.balance;
      if (deficitB !== deficitA) return deficitB - deficitA;
      return a.balance - b.balance;
    });

    return {
      totalUnits: health.totalUnits,
      outOfStockCount: health.outOfStockCount,
      lowStockCount: health.lowStockCount,
      totalAlerts: health.totalAlertCount,
      alerts: alerts.slice(0, 8),
    };
  }, [parts, balances, t]);

  const smartSummary = useMemo(() => {
    const cutoff = getIstDateOffsetIso(-30);
    const issuedMap = new Map<string, number>();
    for (const m of movements) {
      if (m.type !== 'OUT') continue;
      const d = (m.createdAt ?? '').slice(0, 10);
      if (d && d < cutoff) continue;
      issuedMap.set(m.partId, (issuedMap.get(m.partId) ?? 0) + Math.abs(m.quantity));
    }
    const stockMap = new Map<string, number>();
    for (const b of balances) {
      stockMap.set(b.partId, (stockMap.get(b.partId) ?? 0) + b.currentBalance);
    }

    let fast = 0;
    let slow = 0;
    let reorderNeeded = 0;

    for (const p of parts) {
      const issued = issuedMap.get(p.id) ?? 0;
      const stock = stockMap.get(p.id) ?? 0;
      if (issued >= 3) fast += 1;
      else if (issued > 0) slow += 1;

      const daily = issued / 30;
      const suggested = Math.max(0, Math.ceil((daily * 7) + p.partMinStock - stock));
      if (suggested > 0 || stock <= 0 || (p.partMinStock > 0 && stock <= p.partMinStock)) {
        reorderNeeded += 1;
      }
    }

    return { fast, slow, reorderNeeded };
  }, [parts, balances, movements]);

  const fsnSummary = useMemo(
    () =>
      buildFsnSummaryMetrics(
        computePartFsnAgeing({
          parts,
          balances,
          movements,
        })
      ),
    [parts, balances, movements]
  );

  const quickMatches = useMemo(() => {
    const q = deferredQuickQuery.trim();
    if (!q || q.includes('#')) return [];
    const balByPart = new Map<string, StockBalance[]>();
    for (const b of balances) {
      const arr = balByPart.get(b.partId);
      if (arr) arr.push(b);
      else balByPart.set(b.partId, [b]);
    }
    const matchingParts = parts.filter((p) =>
      partMatchesSearchQuery(p, q, balByPart.get(p.id))
    );
    return matchingParts.slice(0, 5).map((part) => {
      const rackBals = balByPart.get(part.id) ?? [];
      const total = rackBals.reduce((acc, b) => acc + b.currentBalance, 0);
      const supersession = resolveSupersessionInfo({ part }, parts, balances);
      return { part, rackBals, total, supersession };
    });
  }, [deferredQuickQuery, parts, balances]);

  const quickQuerySupersession = useMemo(() => {
    const q = deferredQuickQuery.trim();
    if (!q || q.includes('#')) return null;
    const info = resolveSupersessionInfo({ query: q }, parts, balances);
    return info.isSuperseded && !info.sourcePart ? info : null;
  }, [deferredQuickQuery, parts, balances]);

  const movementTypeLabel = (type: Movement['type']): string => {
    switch (type) {
      case 'IN':
        return t('moveIn');
      case 'OUT':
        return t('moveOut');
      case 'TRANSFER_OUT':
        return t('moveTransferOut');
      case 'TRANSFER_IN':
        return t('moveTransferIn');
      case 'ADJUSTMENT':
        return t('moveAdjustment');
      case 'IMPORT':
        return t('moveImport');
      case 'DELETE':
        return t('moveDelete');
    }
  };

  return (
    <div className="w-full max-w-full min-w-0 space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('dashboardTitle')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('adjustmentRequests')}
            className="rs-btn-secondary h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{language === 'hi' ? 'एडजस्ट अनुरोध' : 'Request Adjust'}</span>
          </button>
          {canOperate && (
            <button
              type="button"
              onClick={() => onNavigate('reorderPo')}
              className="rs-btn-primary h-9 px-3.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <span>{language === 'hi' ? 'बिल रिसीविंग / PO' : 'Receive PO / Bill'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Mobile-first responsive KPI Grid (1 col -> 2 col @ 768px -> 3 col @ 1200px) */}
      <section className="rs-surface rounded-md overflow-hidden rs-dashboard-grid gap-px bg-slate-200 dark:bg-slate-800">
        <button
          type="button"
          onClick={() => onNavigateToInventoryParts?.()}
          className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiTotalParts')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            <AnimatedCounter value={parts.length} />
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {racks.length} {t('kpiRacks')}
            {fsnSummary.deadCount > 0 && (
              <span className="text-rose-600 dark:text-rose-400 font-semibold">
                {' '}
                · {fsnSummary.deadCount} {t('fsnDashDeadBadgeSuffix')}
              </span>
            )}
          </p>
        </button>

        <div className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 transition-colors duration-150">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiTotalUnits')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            <AnimatedCounter value={metrics.totalUnits} />
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {balances.length} {t('racksCount')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('reorderPo')}
          className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-amber-50/50 dark:hover:bg-amber-950/20 cursor-pointer"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiLowStock')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            <AnimatedCounter value={metrics.totalAlerts} />
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {metrics.outOfStockCount} {t('statusOutOfStock')} · {metrics.lowStockCount} {t('statusLowStock')}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('reorderPo')}
          className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-rose-50/50 dark:hover:bg-rose-950/20 cursor-pointer"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiOutOfStock')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            <AnimatedCounter value={metrics.outOfStockCount} />
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {metrics.lowStockCount} {t('statusLowStock')}
          </p>
        </button>
      </section>

      {/* Smart Part Locator Quick Search Bar */}
      <section className="rs-surface rounded-md p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
            {t('quickLocatorTitle')}
          </h2>
          <button
            type="button"
            onClick={() => onQuickSearchInventory(quickQuery)}
            className="group min-h-[36px] text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150"
          >
            <span>{t('navInventory')}</span>
            <ArrowRight
              className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={quickQuery}
              onChange={quickSearchInputHandlers.onChange}
              onKeyDown={quickSearchInputHandlers.onKeyDown}
              onPaste={quickSearchInputHandlers.onPaste}
              placeholder={t('quickLocatorSearchPlaceholderCross')}
              className="rs-input w-full min-h-[40px] pl-10 pr-4 py-1.5 rounded-md text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setScannerOpen(true);
              void onOpenScanner;
            }}
            className="rs-btn-secondary min-h-[40px] px-3.5 py-1.5 rounded-md text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            <span>{t('scanBarcode')}</span>
          </button>
        </div>

        {quickQuerySupersession && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-amber-900 dark:text-amber-200">
              <span className="font-semibold">{t('supersededByPrefix')}</span>{' '}
              <span className="font-mono font-bold">{quickQuerySupersession.replacementPartNumber}</span>{' '}
              —{' '}
              {quickQuerySupersession.replacementPart ? (
                <span className="font-mono tabular-nums">
                  {quickQuerySupersession.replacementStock}{' '}
                  {quickQuerySupersession.replacementRackText
                    ? `${t('inStockAtRackPhrase')} ${quickQuerySupersession.replacementRackText}`
                    : t('noStockAtAnyRack')}
                </span>
              ) : (
                <span>{t('notInCatalogYet')}</span>
              )}
            </div>
            {quickQuerySupersession.replacementPart && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQuickQuery(quickQuerySupersession.replacementPartNumber)}
                  className="px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-semibold transition-colors duration-150"
                >
                  {t('switchToReplacementBtn')}
                </button>
                {canOperate && quickQuerySupersession.replacementStock > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onJumpOperation(
                        'OUT',
                        quickQuerySupersession.replacementPart!.id,
                        quickQuerySupersession.replacementBestRackId
                      )
                    }
                    className="px-2.5 py-1 rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 font-semibold hover:bg-blue-50 transition-colors duration-150"
                  >
                    {t('issueReplacementBtn')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {quickMatches.length > 0 && (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
            {quickMatches.map(({ part, rackBals, total, supersession }) => (
              <li
                key={part.id}
                className="rs-table-row py-3 px-2 -mx-2 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {part.partNumber}
                    </span>
                    <span className="text-sm text-slate-700 dark:text-slate-300 truncate">
                      {part.description}
                    </span>
                    {supersession.isSuperseded && (
                      <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                        {t('badgeSuperseded')}
                      </span>
                    )}
                    {supersession.hasInStockAlternate && (
                      <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                        {t('badgeAltAvailable')}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300">
                      {t('totalAcrossRacks')}: {total} {part.unit}
                    </span>
                    {rackBals.length === 0 ? (
                      <span>{t('noRacksStocked')}</span>
                    ) : (
                      rackBals.map((b) => (
                        <span key={b.id} className="font-mono tabular-nums">
                          {t('rack')} {b.rackCode}: {b.currentBalance}
                        </span>
                      ))
                    )}
                    {part.compatibleModels && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {t('modelsPrefix')}: {part.compatibleModels}
                      </span>
                    )}
                  </div>
                  {supersession.isSuperseded && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
                      <span>
                        {t('supersededByPrefix')}{' '}
                        <strong className="font-mono">{supersession.replacementPartNumber}</strong>
                        {supersession.replacementPart
                          ? ` — ${supersession.replacementStock} ${
                              supersession.replacementRackText
                                ? `${t('inStockAtRackPhrase')} ${supersession.replacementRackText}`
                                : t('noStockAtAnyRack')
                            }`
                          : ` (${t('notInCatalogYet')})`}
                      </span>
                      {canOperate && supersession.replacementPart && supersession.replacementStock > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            onJumpOperation(
                              'OUT',
                              supersession.replacementPart!.id,
                              supersession.replacementBestRackId
                            )
                          }
                          className="px-2 py-0.5 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-semibold transition-colors duration-150"
                        >
                          {t('issueReplacementBtn')}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {canOperate && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onJumpOperation('IN', part.id, rackBals[0]?.rackId)}
                      className="rs-btn-primary min-h-[44px] px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
                    >
                      {t('quickIn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpOperation('OUT', part.id, rackBals[0]?.rackId)}
                      className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      {t('quickOut')}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Compact Smart Stock Monitoring Widget — single-elevation hairline strip */}
      <section className="rs-surface rounded-md overflow-hidden">
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
              {t('smartMonitoringTitle')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('fsnAgeing')}
              className="text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t('fsnOpenAnalysisBtn')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('vehicleRegister')}
              className="group text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            >
              <span>{t('viewSmartAnalytics')}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="rs-dashboard-grid gap-px bg-slate-200 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('FAST')}
            className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 cursor-pointer"
          >
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('fastMoving30d')}
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {smartSummary.fast}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('SLOW')}
            className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-blue-50/40 dark:hover:bg-blue-950/20 cursor-pointer"
          >
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('slowMoving30d')}
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
              {smartSummary.slow}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('DEAD')}
            className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-rose-50/50 dark:hover:bg-rose-950/20 cursor-pointer"
          >
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('fsnKpiDead')}
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
              {fsnSummary.deadCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reorderPo')}
            className="min-w-0 bg-white dark:bg-[#111827] p-4 sm:p-5 text-left transition-colors duration-150 hover:bg-amber-50/50 dark:hover:bg-amber-950/20 cursor-pointer"
          >
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('reorderSuggested')}
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {smartSummary.reorderNeeded}
            </p>
          </button>
        </div>
      </section>

      {/* Two-column Split: Low Stock Alerts + Recent Movements */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
        {/* Minimum Stock Alerts */}
        <section className="lg:col-span-6 min-w-0 max-w-full rs-surface rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
              {t('lowStockAlertsTitle')}
            </h2>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate('reorderPo')}
                className="text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
              >
                <ClipboardList className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('openReorderPoBtn')}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="group text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
              >
                <span>{t('viewAll')}</span>
                <ArrowRight
                  className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          {metrics.alerts.length === 0 ? (
            <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
              {t('lowStockEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {metrics.alerts.map((alert) => (
                <li
                  key={alert.id}
                  className="rs-table-row px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      <span className="font-mono text-[13px] font-semibold">{alert.partNumber}</span> · {alert.description}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {alert.where} · {t('balanceShort')} <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{alert.balance}</strong> ({t('minShort')} <span className="font-mono tabular-nums">{alert.minStock}</span>)
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                      alert.status === 'out_of_stock'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {alert.status === 'out_of_stock' ? t('statusOutOfStock') : t('statusLowStock')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Stock Movements */}
        <section className="lg:col-span-6 min-w-0 max-w-full rs-surface rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex items-center justify-between gap-3">
            <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
              {t('recentMovementsTitle')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('movements')}
              className="group text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            >
              <span>{t('viewAll')}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          {movements.length === 0 ? (
            <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
              {t('recentMovementsEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {movements.slice(0, 5).map((m) => (
                <li key={m.id} className="rs-table-row px-4 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      <span className="font-mono text-[13px] font-semibold">{m.partNumber}</span> · {m.partDescription}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {m.rackCode ? `${t('rack')} ${m.rackCode}` : ''} {m.referenceNo ? `· ${t('refShort')} ${m.referenceNo}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`text-sm font-mono font-bold tabular-nums ${
                        m.quantity > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                    </span>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-mono">
                      {movementTypeLabel(m.type)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={(scanned) => {
          setQuickQuery(scanned.partNumber);
        }}
      />
    </div>
  );
}
