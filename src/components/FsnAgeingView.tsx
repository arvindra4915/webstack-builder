import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  FileSpreadsheet,
  PackageX,
  Search,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  buildFsnSummaryMetrics,
  computePartFsnAgeing,
  exportDeadStockReportToExcel,
} from '../lib/fsnAgeingUtils.ts';
import type {
  FsnCategory,
  FsnFilterMode,
  FsnPartAgeingRecord,
  Language,
  Movement,
  Part,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

interface FsnAgeingViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  balances: StockBalance[];
  movements: Movement[];
  vehicleEntries: VehicleRegisterEntry[];
  canOperate: boolean;
  initialFilterMode?: FsnFilterMode;
  onJumpOperation: (op: 'IN' | 'OUT' | 'TRANSFER', partId: string) => void;
  onShowToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

function formatInr(amount: number, language: Language): string {
  return `₹${amount.toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function FsnAgeingView({
  t,
  language = 'en',
  parts,
  balances,
  movements,
  vehicleEntries,
  canOperate,
  initialFilterMode = 'ALL',
  onJumpOperation,
  onShowToast,
}: FsnAgeingViewProps) {
  const [filterMode, setFilterMode] = useState<FsnFilterMode>(initialFilterMode);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (initialFilterMode) {
      setFilterMode(initialFilterMode);
    }
  }, [initialFilterMode]);

  const allRecords = useMemo<FsnPartAgeingRecord[]>(
    () =>
      computePartFsnAgeing({
        parts,
        balances,
        movements,
        vehicleEntries,
      }),
    [parts, balances, movements, vehicleEntries]
  );

  const summary = useMemo(() => buildFsnSummaryMetrics(allRecords), [allRecords]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRecords.filter((item) => {
      if (filterMode === 'FAST' && item.fsnCategory !== 'FAST') return false;
      if (filterMode === 'SLOW' && item.fsnCategory !== 'SLOW') return false;
      if (filterMode === 'DEAD' && item.fsnCategory !== 'DEAD') return false;
      if (filterMode === 'CRITICAL_DEAD' && !item.isCriticalDead) return false;
      if (!q) return true;
      return (
        item.partNumber.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.rackLocations.toLowerCase().includes(q)
      );
    });
  }, [allRecords, filterMode, searchQuery]);

  const exportableRecords = useMemo(() => {
    const source =
      filterMode === 'SLOW' || filterMode === 'DEAD' || filterMode === 'CRITICAL_DEAD'
        ? filteredRecords
        : allRecords.filter(
            (r) => r.fsnCategory === 'SLOW' || r.fsnCategory === 'DEAD'
          );
    return source;
  }, [allRecords, filteredRecords, filterMode]);

  const handleExportExcel = () => {
    if (exportableRecords.length === 0) {
      onShowToast?.(t('fsnToastNoExportData'), 'info');
      return;
    }
    const filename = exportDeadStockReportToExcel({
      records: exportableRecords,
      language,
    });
    onShowToast?.(`${t('fsnToastExcelExported')} ${filename}`, 'success');
  };

  const categoryBadge = (cat: FsnCategory, isCriticalDead: boolean) => {
    if (cat === 'FAST') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap">
          {t('fsnBadgeFast')}
        </span>
      );
    }
    if (cat === 'NORMAL') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[11px] font-semibold whitespace-nowrap">
          {t('fsnBadgeNormal')}
        </span>
      );
    }
    if (cat === 'SLOW') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap">
          {t('fsnBadgeSlow')}
        </span>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center px-2 py-0.5 rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[11px] font-semibold whitespace-nowrap">
          {t('fsnBadgeDead')}
        </span>
        {isCriticalDead && (
          <span className="inline-flex items-center px-2 py-0.5 rounded border border-rose-300 dark:border-rose-700 bg-rose-100/90 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200 text-[10px] font-bold whitespace-nowrap">
            {t('fsnBadgeCriticalDead')}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="w-full space-y-6">
      {/* Page Header & Liquidation Excel CTA */}
      <div className="rs-reveal flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('fsnTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('fsnSubtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={exportableRecords.length === 0}
          onClick={handleExportExcel}
          className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start xl:self-auto disabled:opacity-50"
        >
          <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
          <span>{t('fsnExportExcelBtn')}</span>
        </button>
      </div>

      {/* 3-Column Summary Strip: Fast, Slow (91-180d), Dead Stock (180d+) */}
      <section className="rs-reveal rs-stagger-1 rs-surface rounded-xl overflow-hidden grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        <button
          type="button"
          onClick={() => setFilterMode('FAST')}
          className="p-5 text-left transition-colors duration-150 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('fsnKpiFast')}
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {summary.fastCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {t('fsnItemsSuffix')}
            </span>
          </div>
          <p className="mt-1.5 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {t('fsnBlockedCapitalLabel')}: <strong>{formatInr(summary.fastBlockedValue, language)}</strong>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setFilterMode('SLOW')}
          className="p-5 text-left transition-colors duration-150 hover:bg-amber-50/50 dark:hover:bg-amber-950/20"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('fsnKpiSlow')}
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {summary.slowCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {t('fsnItemsSuffix')}
            </span>
          </div>
          <p className="mt-1.5 text-xs font-mono tabular-nums text-amber-800 dark:text-amber-300">
            {t('fsnBlockedCapitalLabel')}: <strong>{formatInr(summary.slowBlockedValue, language)}</strong>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setFilterMode('DEAD')}
          className="p-5 text-left transition-colors duration-150 hover:bg-rose-50/50 dark:hover:bg-rose-950/20"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('fsnKpiDead')}
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
              {summary.deadCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold">
              {summary.criticalDeadCount} · {t('fsnKpiCriticalSub')}
            </span>
          </div>
          <p className="mt-1.5 text-xs font-mono tabular-nums text-rose-700 dark:text-rose-300">
            {t('fsnBlockedCapitalLabel')}: <strong>{formatInr(summary.deadBlockedValue, language)}</strong>
          </p>
        </button>
      </section>

      {/* Filter Tabs & Search Bar */}
      <section className="rs-reveal rs-stagger-2 rs-surface rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { key: 'ALL', label: `${t('fsnTabAll')} (${summary.totalParts})` },
                { key: 'FAST', label: `${t('fsnTabFast')} (${summary.fastCount})` },
                { key: 'SLOW', label: `${t('fsnTabSlow')} (${summary.slowCount})` },
                { key: 'DEAD', label: `${t('fsnTabDead')} (${summary.deadCount})` },
                {
                  key: 'CRITICAL_DEAD',
                  label: `${t('fsnTabCriticalDead')} (${summary.criticalDeadCount})`,
                },
              ] as const
            ).map((tab) => {
              const active = filterMode === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilterMode(tab.key)}
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.985] ${
                    active
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-96">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('fsnSearchPlaceholder')}
              className="rs-input w-full min-h-[40px] pl-10 pr-3.5 py-2 rounded-lg text-sm"
            />
          </div>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          <span>{t('fsnNoteZeroPrice')}</span>
        </p>
      </section>

      {/* Main FSN Ageing & Dead Stock Data Table */}
      <section className="rs-reveal rs-stagger-3 rs-surface rounded-xl overflow-hidden w-full">
        {filteredRecords.length === 0 ? (
          <div className="p-10 text-center space-y-2.5">
            {allRecords.length === 0 ? (
              <PackageX className="w-9 h-9 mx-auto text-slate-300 dark:text-slate-700 stroke-1" />
            ) : (
              <AlertTriangle className="w-9 h-9 mx-auto text-slate-300 dark:text-slate-700 stroke-1" />
            )}
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {allRecords.length === 0 ? t('fsnEmptyAll') : t('fsnEmptyFiltered')}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto w-full">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('fsnColPart')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('fsnColCategory')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('fsnColDaysIdle')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('fsnColLastIssued')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('fsnColStock')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('fsnColUnitPrice')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('fsnColBlockedValue')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('fsnColRacks')}</th>
                  {canOperate && (
                    <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">{t('fsnColAction')}</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRecords.map((item) => (
                  <tr key={item.partId} className="rs-table-row transition-colors">
                    <td className="py-3 pl-5 pr-3 max-w-[260px] align-middle">
                      <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400 truncate">
                        {item.partNumber}
                      </div>
                      <div className="text-xs text-slate-700 dark:text-slate-300 truncate mt-0.5">
                        {item.description}
                      </div>
                    </td>

                    <td className="py-3 px-3 align-middle">
                      {categoryBadge(item.fsnCategory, item.isCriticalDead)}
                    </td>

                    <td
                      className={`py-3 px-3 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap align-middle ${
                        item.fsnCategory === 'DEAD'
                          ? 'text-rose-600 dark:text-rose-400'
                          : item.fsnCategory === 'SLOW'
                            ? 'text-amber-600 dark:text-amber-400'
                            : item.fsnCategory === 'FAST'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {item.daysIdle} {t('fsnDaysSuffix')}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap align-middle">
                      <div className="font-mono text-xs text-slate-700 dark:text-slate-300">
                        {item.lastIssuedDateIso}
                      </div>
                      {(item.neverIssued || item.dateSource === 'IMPORTED_DATE') && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.dateSource === 'IMPORTED_DATE'
                            ? t('fsnImportedDateTag')
                            : item.dateSource === 'FALLBACK_IN'
                              ? `${t('fsnNeverIssuedTag')} · ${t('fsnFallbackInTag')}`
                              : t('fsnNeverIssuedTag')}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap align-middle">
                      {item.totalStock} {item.unit}
                    </td>

                    <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap align-middle">
                      {item.unitPrice > 0 ? formatInr(item.unitPrice, language) : '—'}
                    </td>

                    <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap align-middle">
                      {item.blockedValue > 0 ? formatInr(item.blockedValue, language) : '—'}
                    </td>

                    <td className="py-3 px-3 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap align-middle">
                      {item.rackLocations}
                    </td>

                    {canOperate && (
                      <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap align-middle">
                        {item.totalStock > 0 && (
                          <button
                            type="button"
                            onClick={() => onJumpOperation('OUT', item.partId)}
                            className="rs-btn-secondary min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <span>{t('fsnJumpOutBtn')}</span>
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
