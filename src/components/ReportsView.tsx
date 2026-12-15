import { useMemo, useState } from 'react';
import { Download, BarChart3, Target } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { exportReportsWorkbookToExcel } from '../lib/excelUtils.ts';
import { getIstDateIso } from '../lib/dateUtils.ts';
import type {
  Language,
  LubricantDrum,
  Movement,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

interface ReportsViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  lubricantDrums?: LubricantDrum[];
  vehicleEntries?: VehicleRegisterEntry[];
}

function formatInr(amount: number, language: Language): string {
  return `₹${amount.toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function ReportsView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  movements,
  lubricantDrums = [],
  vehicleEntries = [],
}: ReportsViewProps) {
  const [reportTab, setReportTab] = useState<'overview' | 'sales'>('overview');
  const [targetInput, setTargetInput] = useState<string>(() => {
    try {
      return window.localStorage.getItem('rackstock_daily_target') || '70000';
    } catch {
      return '70000';
    }
  });
  const [dailyTarget, setDailyTarget] = useState<number>(() => {
    try {
      const stored = window.localStorage.getItem('rackstock_daily_target');
      return stored ? Number(stored) || 70000 : 70000;
    } catch {
      return 70000;
    }
  });

  const handleSaveTarget = (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(targetInput) || 0;
    setDailyTarget(val);
    try {
      window.localStorage.setItem('rackstock_daily_target', String(val));
    } catch {
      // ignore
    }
  };

  const partMap = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);

  const lowStockRows = useMemo(() => {
    const rows: Array<{
      id: string;
      scope: 'part' | 'rack';
      partNumber: string;
      description: string;
      rackLabel: string;
      balance: number;
      minStock: number;
      shortfall: number;
    }> = [];

    const totalsByPart = new Map<string, number>();
    for (const b of balances) {
      totalsByPart.set(b.partId, (totalsByPart.get(b.partId) ?? 0) + b.currentBalance);
      const part = partMap.get(b.partId);
      const effMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
      if (b.currentBalance <= 0 || (effMin > 0 && b.currentBalance <= effMin)) {
        rows.push({
          id: `rack-${b.id}`,
          scope: 'rack',
          partNumber: b.partNumber,
          description: b.partDescription,
          rackLabel: `${t('rack')} ${b.rackCode}`,
          balance: b.currentBalance,
          minStock: effMin,
          shortfall: Math.max(0, effMin - b.currentBalance),
        });
      }
    }

    for (const p of parts) {
      const total = totalsByPart.get(p.id) ?? 0;
      if (p.partMinStock > 0 && total <= p.partMinStock) {
        rows.push({
          id: `part-${p.id}`,
          scope: 'part',
          partNumber: p.partNumber,
          description: p.description,
          rackLabel: t('alertScopePart'),
          balance: total,
          minStock: p.partMinStock,
          shortfall: Math.max(0, p.partMinStock - total),
        });
      }
    }

    return rows.sort((a, b) => b.shortfall - a.shortfall);
  }, [parts, balances, partMap, t]);

  const valuationSummary = useMemo(() => {
    let totalUnits = 0;
    let totalPartsValue = 0;
    for (const b of balances) {
      totalUnits += b.currentBalance;
      const part = partMap.get(b.partId);
      const rate = Number(part?.unitPrice ?? part?.sellingRate ?? 0) || 0;
      totalPartsValue += b.currentBalance * rate;
    }

    const activeDrums = lubricantDrums.filter((d) => d.status === 'ACTIVE');
    let totalLubricantRemaining = 0;
    let totalLubricantValue = 0;
    for (const d of activeDrums) {
      const rem = Math.max(0, Number(d.remainingLitres) || 0);
      const rate = Math.max(0, Number(d.unitRate) || 0);
      totalLubricantRemaining += rem;
      totalLubricantValue += rem * rate;
    }

    return {
      totalUnits,
      totalPartsValue: Math.round(totalPartsValue * 100) / 100,
      activeDrumCount: activeDrums.length,
      totalLubricantRemaining: Math.round(totalLubricantRemaining * 100) / 100,
      totalLubricantValue: Math.round(totalLubricantValue * 100) / 100,
      combinedValue: Math.round((totalPartsValue + totalLubricantValue) * 100) / 100,
    };
  }, [balances, partMap, lubricantDrums]);

  const rackStats = useMemo(() => {
    return racks.map((r) => {
      const rackBals = balances.filter((b) => b.rackId === r.id);
      const distinctParts = new Set(rackBals.map((b) => b.partId)).size;
      const totalUnits = rackBals.reduce((s, b) => s + b.currentBalance, 0);
      const estimatedValue = rackBals.reduce((s, b) => {
        const part = partMap.get(b.partId);
        const rate = Number(part?.unitPrice ?? part?.sellingRate ?? 0) || 0;
        return s + b.currentBalance * rate;
      }, 0);
      return {
        rack: r,
        distinctParts,
        totalUnits,
        estimatedValue: Math.round(estimatedValue * 100) / 100,
      };
    });
  }, [racks, balances, partMap]);

  const movementTotals = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    let transfers = 0;
    let adjustments = 0;
    for (const m of movements) {
      if (m.type === 'IN') totalIn += Math.abs(m.quantity);
      else if (m.type === 'OUT') totalOut += Math.abs(m.quantity);
      else if (m.type === 'TRANSFER_OUT') transfers += Math.abs(m.quantity);
      else if (m.type === 'ADJUSTMENT') adjustments += 1;
    }
    return { totalIn, totalOut, transfers, adjustments };
  }, [movements]);

  // Date-wise Sales aggregation for Target & Performance Chart
  const salesByDateRows = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        paid: number;
        amc: number;
        warranty: number;
        fms: number;
        grandTotal: number;
        entriesCount: number;
      }
    >();

    for (const entry of vehicleEntries) {
      const d = entry.date || getIstDateIso();
      const existing = map.get(d) ?? {
        date: d,
        paid: 0,
        amc: 0,
        warranty: 0,
        fms: 0,
        grandTotal: 0,
        entriesCount: 0,
      };

      const qty = Math.max(0, Number(entry.quantity) || 1);
      const paid = qty * (Number(entry.paidPrice) || 0);
      const amc = qty * (Number(entry.amcPrice) || 0);
      const warranty = qty * (Number(entry.warrantyPrice) || 0);
      const fms = qty * (Number(entry.fmsPrice) || 0);
      const total = paid + amc + warranty + fms;

      existing.paid += paid;
      existing.amc += amc;
      existing.warranty += warranty;
      existing.fms += fms;
      existing.grandTotal += total;
      existing.entriesCount += 1;

      map.set(d, existing);
    }

    const rows = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
    let cumulativeGrandTotal = 0;
    return rows.map((r) => {
      cumulativeGrandTotal += r.grandTotal;
      const variance = r.grandTotal - dailyTarget;
      const achievementPercent = dailyTarget > 0 ? Math.round((r.grandTotal / dailyTarget) * 100) : 0;
      return {
        ...r,
        cumulativeGrandTotal,
        variance,
        achievementPercent,
      };
    });
  }, [vehicleEntries, dailyTarget]);

  const salesSummaryTotals = useMemo(() => {
    let paid = 0;
    let amc = 0;
    let warranty = 0;
    let fms = 0;
    let grandTotal = 0;
    for (const r of salesByDateRows) {
      paid += r.paid;
      amc += r.amc;
      warranty += r.warranty;
      fms += r.fms;
      grandTotal += r.grandTotal;
    }
    const daysCount = salesByDateRows.length;
    const totalTarget = daysCount * dailyTarget;
    const overallAchievement = totalTarget > 0 ? Math.round((grandTotal / totalTarget) * 100) : 0;
    return {
      paid,
      amc,
      warranty,
      fms,
      grandTotal,
      daysCount,
      totalTarget,
      overallAchievement,
    };
  }, [salesByDateRows, dailyTarget]);

  // Max value for chart scaling
  const maxChartValue = useMemo(() => {
    let max = dailyTarget * 1.2;
    for (const r of salesByDateRows) {
      if (r.grandTotal > max) max = r.grandTotal;
      if (r.paid > max) max = r.paid;
    }
    return max || 100000;
  }, [salesByDateRows, dailyTarget]);

  return (
    <div className="space-y-6">
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('reportsTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('reportsSubtitle')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div
            role="tablist"
            className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
          >
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === 'overview'}
              onClick={() => setReportTab('overview')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                reportTab === 'overview'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t('navReports')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reportTab === 'sales'}
              onClick={() => setReportTab('sales')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 ${
                reportTab === 'sales'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
              <span>{t('salesGraphTab')}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              exportReportsWorkbookToExcel(
                { parts, racks, balances, movements, lubricantDrums },
                `rackstock-report-${getIstDateIso()}.xlsx`
              )
            }
            className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>{t('exportReportExcel')}</span>
          </button>
        </div>
      </div>

      {reportTab === 'sales' ? (
        <div className="space-y-6">
          {/* Target configuration bar */}
          <section className="rs-surface rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
                <Target className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('dailySalesTarget')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Default daily part sales target (e.g. ₹70,000 / day)
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveTarget} className="flex items-center gap-2">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono text-slate-400">₹</span>
                <input
                  type="number"
                  min="0"
                  step="1000"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  className="w-36 min-h-[40px] pl-7 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono font-bold text-sm"
                />
              </div>
              <button
                type="submit"
                className="rs-btn-primary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap"
              >
                {t('setDailyTargetBtn')}
              </button>
            </form>
          </section>

          {/* Summary KPI Strip */}
          <section className="rs-surface rounded-2xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80 dark:divide-slate-800/80">
            <div className="p-5">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Total Sales (Grand)</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-blue-700 dark:text-blue-400">
                {formatInr(salesSummaryTotals.grandTotal, language)}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Total Target ({salesSummaryTotals.daysCount} days)</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {formatInr(salesSummaryTotals.totalTarget, language)}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500">{t('achievement')}</p>
              <p className={`mt-2 text-2xl font-display font-semibold font-mono tabular-nums ${salesSummaryTotals.overallAchievement >= 100 ? 'text-emerald-600' : 'text-amber-600'}`}>
                {salesSummaryTotals.overallAchievement}%
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Daily Target</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {formatInr(dailyTarget, language)}
              </p>
            </div>
          </section>

          {/* Visual Bar Chart & Target Comparison */}
          <section className="rs-surface rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-blue-600" />
                <span>{t('reportSalesOverview')}</span>
              </h2>
              <div className="flex items-center gap-4 text-xs font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-blue-600 inline-block"></span> Grand Total</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-amber-500 inline-block"></span> Target ({formatInr(dailyTarget, language)})</span>
              </div>
            </div>

            {salesByDateRows.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-500">No vehicle register sales entries recorded yet.</p>
            ) : (
              <div className="space-y-3 pt-2">
                <div className="h-64 flex items-end gap-2 sm:gap-4 overflow-x-auto pb-6 pt-4 px-2 border-b border-slate-200 dark:border-slate-800">
                  {salesByDateRows.map((row) => {
                    const heightPercent = Math.min(100, Math.max(8, Math.round((row.grandTotal / maxChartValue) * 100)));
                    const targetHeightPercent = Math.min(100, Math.max(8, Math.round((dailyTarget / maxChartValue) * 100)));
                    const isMet = row.grandTotal >= dailyTarget;
                    return (
                      <div key={row.date} className="flex-1 min-w-[50px] flex flex-col items-center gap-2 h-full justify-end group relative">
                        {/* Tooltip */}
                        <div className="absolute -top-12 opacity-0 group-hover:opacity-150 transition-opacity bg-slate-900 text-white text-[10px] rounded px-2 py-1 pointer-events-none whitespace-nowrap z-10 font-mono">
                          {row.date}: {formatInr(row.grandTotal, language)} ({row.achievementPercent}%)
                        </div>

                        <div className="w-full flex items-end justify-center gap-1 h-52 relative">
                          {/* Target Line marker */}
                          <div
                            className="absolute w-full border-t border-dashed border-amber-500 z-0"
                            style={{ bottom: `${targetHeightPercent}%` }}
                            title={`Target: ${formatInr(dailyTarget, language)}`}
                          />
                          {/* Actual Bar */}
                          <div
                            className={`w-full max-w-[36px] rounded-t-lg transition-all duration-300 ${
                              isMet ? 'bg-blue-600 hover:bg-blue-700' : 'bg-indigo-500 hover:bg-indigo-600'
                            }`}
                            style={{ height: `${heightPercent}%` }}
                          />
                        </div>
                        <span className="text-[10px] font-mono text-slate-500 truncate max-w-full">
                          {row.date.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Date-wise Sales Table matching user screenshot */}
          <section className="rs-surface rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('monthlySalesSummary')} (Date-wise Cumulative)
              </h2>
            </div>
            {salesByDateRows.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No sales records found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3.5 pl-5 pr-3">Date</th>
                      <th className="py-3.5 px-3 text-right">SUM of PAID</th>
                      <th className="py-3.5 px-3 text-right">SUM of AMC</th>
                      <th className="py-3.5 px-3 text-right">SUM of Warranty</th>
                      <th className="py-3.5 px-3 text-right">SUM of Fms</th>
                      <th className="py-3.5 px-3 text-right font-bold text-blue-700 dark:text-blue-400">GRAND TOTAL</th>
                      <th className="py-3.5 px-3 text-right">Target</th>
                      <th className="py-3.5 pl-3 pr-5 text-right">Achievement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono text-xs">
                    {salesByDateRows.map((row) => (
                      <tr key={row.date} className="rs-table-row">
                        <td className="py-3 pl-5 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                          {row.date}
                        </td>
                        <td className="py-3 px-3 text-right">{row.paid ? formatInr(row.paid, language) : '—'}</td>
                        <td className="py-3 px-3 text-right">{row.amc ? formatInr(row.amc, language) : '—'}</td>
                        <td className="py-3 px-3 text-right">{row.warranty ? formatInr(row.warranty, language) : '—'}</td>
                        <td className="py-3 px-3 text-right">{row.fms ? formatInr(row.fms, language) : '—'}</td>
                        <td className="py-3 px-3 text-right font-bold text-blue-700 dark:text-blue-400 text-sm">
                          {formatInr(row.grandTotal, language)}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-500">{formatInr(dailyTarget, language)}</td>
                        <td className="py-3 pl-3 pr-5 text-right font-bold">
                          <span className={`px-2 py-0.5 rounded text-[11px] ${row.achievementPercent >= 100 ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'}`}>
                            {row.achievementPercent}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 dark:bg-slate-800/70 font-mono font-bold text-xs border-t-2 border-slate-300 dark:border-slate-700">
                      <td className="py-4 pl-5 pr-3 uppercase">Grand Total</td>
                      <td className="py-4 px-3 text-right">{formatInr(salesSummaryTotals.paid, language)}</td>
                      <td className="py-4 px-3 text-right">{formatInr(salesSummaryTotals.amc, language)}</td>
                      <td className="py-4 px-3 text-right">{formatInr(salesSummaryTotals.warranty, language)}</td>
                      <td className="py-4 px-3 text-right">{formatInr(salesSummaryTotals.fms, language)}</td>
                      <td className="py-4 px-3 text-right text-sm text-blue-700 dark:text-blue-400">
                        {formatInr(salesSummaryTotals.grandTotal, language)}
                      </td>
                      <td className="py-4 px-3 text-right text-slate-600">{formatInr(salesSummaryTotals.totalTarget, language)}</td>
                      <td className="py-4 pl-3 pr-5 text-right">
                        <span className={`px-2 py-1 rounded text-xs ${salesSummaryTotals.overallAchievement >= 100 ? 'bg-emerald-600 text-white' : 'bg-amber-600 text-white'}`}>
                          {salesSummaryTotals.overallAchievement}%
                        </span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
          {/* Valuation & Stock Health Strip */}
          <section className="rs-reveal rs-surface rounded-2xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80 dark:divide-slate-800/80">
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {t('totalUnitsLabel')}
              </p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {valuationSummary.totalUnits.toLocaleString()}
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Parts Valuation
              </p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-blue-700 dark:text-blue-400">
                ₹{valuationSummary.totalPartsValue.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Active Oil Drums ({valuationSummary.activeDrumCount})
              </p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {valuationSummary.totalLubricantRemaining.toLocaleString()} L
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Combined Stock Value
              </p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                ₹{valuationSummary.combinedValue.toLocaleString('en-IN')}
              </p>
            </div>
          </section>

          {/* Movement Summary Strip */}
          <section className="rs-reveal rs-stagger-1 rs-surface rounded-2xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80 dark:divide-slate-800/80">
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">{t('moveIn')}</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {movementTotals.totalIn.toLocaleString()}
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">{t('moveOut')}</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-red-700 dark:text-red-400">
                {movementTotals.totalOut.toLocaleString()}
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">{t('moveTransfer')}</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {movementTotals.transfers.toLocaleString()}
              </p>
            </div>
            <div className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">{t('moveAdjustment')}</p>
              <p className="mt-2 text-2xl font-display font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {movementTotals.adjustments}
              </p>
            </div>
          </section>

          {/* Low Stock & Reorder Report */}
          <section className="rs-reveal rs-stagger-2 rs-surface rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('reportLowStock')}
              </h2>
            </div>
            {lowStockRows.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 dark:text-slate-400">
                {t('lowStockEmpty')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3.5 pl-5 pr-3">{t('partNumber')}</th>
                      <th className="py-3.5 px-3">{t('partDescription')}</th>
                      <th className="py-3.5 px-3">{t('rackNumber')}</th>
                      <th className="py-3.5 px-3 text-right">{t('currentBalance')}</th>
                      <th className="py-3.5 px-3 text-right">{t('minimumStock')}</th>
                      <th className="py-3.5 pl-3 pr-5 text-right">{t('shortfall')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {lowStockRows.map((row) => (
                      <tr key={row.id} className="rs-table-row">
                        <td className="py-3 pl-5 pr-3 font-mono text-xs font-semibold">
                          {row.partNumber}
                        </td>
                        <td className="py-3 px-3 text-slate-700 dark:text-slate-300">
                          {row.description}
                        </td>
                        <td className="py-3 px-3 text-xs font-mono">{row.rackLabel}</td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400">
                          {row.balance}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums">
                          {row.minStock}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-xs font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                          {row.shortfall}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Rack Utilization Summary */}
          <section className="rs-reveal rs-stagger-3 rs-surface rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('reportRackSummary')}
              </h2>
            </div>
            {rackStats.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 dark:text-slate-400">{t('noData')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3.5 pl-5 pr-3">{t('rackCode')}</th>
                      <th className="py-3.5 px-3">{t('rackName')}</th>
                      <th className="py-3.5 px-3">{t('zone')}</th>
                      <th className="py-3.5 px-3 text-right">{t('distinctParts')}</th>
                      <th className="py-3.5 px-3 text-right">{t('unitsStored')}</th>
                      <th className="py-3.5 pl-3 pr-5 text-right">Est. Value (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {rackStats.map((row) => (
                      <tr key={row.rack.id} className="rs-table-row">
                        <td className="py-3 pl-5 pr-3 font-mono text-xs font-semibold">
                          {row.rack.code}
                        </td>
                        <td className="py-3 px-3">{row.rack.name}</td>
                        <td className="py-3 px-3 text-xs text-slate-500">
                          {row.rack.zone || '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums">
                          {row.distinctParts}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums">
                          {row.totalUnits.toLocaleString()}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                          ₹{row.estimatedValue.toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
