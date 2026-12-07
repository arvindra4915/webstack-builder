import { useMemo } from 'react';
import { Download } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { exportInventoryToExcel } from '../lib/excelUtils.ts';
import type {
  Movement,
  Part,
  Rack,
  StockBalance,
} from '../types/rackstock.ts';

interface ReportsViewProps {
  t: (key: TranslationKey) => string;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
}

export function ReportsView({
  t,
  parts,
  racks,
  balances,
  movements,
}: ReportsViewProps) {
  const lowStockRows = useMemo(() => {
    const partMap = new Map(parts.map((p) => [p.id, p]));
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
  }, [parts, balances, t]);

  const rackStats = useMemo(() => {
    return racks.map((r) => {
      const rackBals = balances.filter((b) => b.rackId === r.id);
      const distinctParts = new Set(rackBals.map((b) => b.partId)).size;
      const totalUnits = rackBals.reduce((s, b) => s + b.currentBalance, 0);
      return {
        rack: r,
        distinctParts,
        totalUnits,
      };
    });
  }, [racks, balances]);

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

        <button
          type="button"
          onClick={() => exportInventoryToExcel(balances, parts, 'rackstock-report.xlsx')}
          className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>{t('exportReportExcel')}</span>
        </button>
      </div>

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
                  <th className="py-3.5 pl-3 pr-5 text-right">{t('unitsStored')}</th>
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
                    <td className="py-3 pl-3 pr-5 text-right font-mono text-xs font-semibold tabular-nums">
                      {row.totalUnits.toLocaleString()}
                    </td>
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
