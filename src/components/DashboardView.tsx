import { useMemo, useState } from 'react';
import { ArrowRight, Camera, Search, TrendingUp } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { computeStockStatus } from '../lib/inventoryService.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import type {
  Movement,
  NavSection,
  Part,
  Rack,
  StockBalance,
} from '../types/rackstock.ts';

interface DashboardViewProps {
  t: (key: TranslationKey) => string;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  onNavigate: (section: NavSection) => void;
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
  parts,
  racks,
  balances,
  movements,
  onNavigate,
  onQuickSearchInventory,
  onOpenScanner,
  onJumpOperation,
  canOperate,
}: DashboardViewProps) {
  const [quickQuery, setQuickQuery] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  const metrics = useMemo(() => {
    const partMap = new Map(parts.map((p) => [p.id, p]));
    let totalUnits = 0;
    let outOfStockRacks = 0;
    let lowStockRacks = 0;

    const totalByPart = new Map<string, number>();

    for (const b of balances) {
      totalUnits += b.currentBalance;
      totalByPart.set(b.partId, (totalByPart.get(b.partId) ?? 0) + b.currentBalance);
      const part = partMap.get(b.partId);
      const effectiveMin =
        b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
      const st = computeStockStatus(b.currentBalance, effectiveMin);
      if (st === 'out_of_stock') outOfStockRacks += 1;
      else if (st === 'low_stock') lowStockRacks += 1;
    }

    const alerts: Array<{
      id: string;
      scope: 'part' | 'rack';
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
      const partTotal = totalByPart.get(p.id) ?? 0;
      if (p.partMinStock > 0 && partTotal <= p.partMinStock) {
        alerts.push({
          id: `part-${p.id}`,
          scope: 'part',
          partId: p.id,
          partNumber: p.partNumber,
          description: p.description,
          where: t('alertScopePart'),
          balance: partTotal,
          minStock: p.partMinStock,
          status: partTotal <= 0 ? 'out_of_stock' : 'low_stock',
        });
      }
    }

    for (const b of balances) {
      if (b.rackMinStock > 0 && b.currentBalance <= b.rackMinStock) {
        alerts.push({
          id: `rack-${b.id}`,
          scope: 'rack',
          partId: b.partId,
          partNumber: b.partNumber,
          description: b.partDescription,
          rackId: b.rackId,
          where: `${t('rack')} ${b.rackCode}`,
          balance: b.currentBalance,
          minStock: b.rackMinStock,
          status: b.currentBalance <= 0 ? 'out_of_stock' : 'low_stock',
        });
      }
    }

    alerts.sort((a, b) => a.balance - b.balance);

    return {
      totalUnits,
      outOfStockRacks,
      lowStockRacks,
      alerts: alerts.slice(0, 8),
      totalAlerts: alerts.length,
    };
  }, [parts, balances, t]);

  const smartSummary = useMemo(() => {
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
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

  const quickMatches = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    if (!q) return [];
    const matchingParts = parts.filter((p) => {
      if (
        p.partNumber.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q)
      ) {
        return true;
      }
      return balances.some(
        (b) => b.partId === p.id && b.rackCode.toLowerCase().includes(q)
      );
    });
    return matchingParts.slice(0, 5).map((part) => {
      const rackBals = balances.filter((b) => b.partId === part.id);
      const total = rackBals.reduce((acc, b) => acc + b.currentBalance, 0);
      return { part, rackBals, total };
    });
  }, [quickQuery, parts, balances]);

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
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('dashboardTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('dashboardSubtitle')}
        </p>
      </div>

      {/* Single-elevation 4-column KPI Strip */}
      <section className="rs-surface rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiTotalParts')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {parts.length}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {racks.length} {t('kpiRacks')}
          </p>
        </div>

        <div className="p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiTotalUnits')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {metrics.totalUnits.toLocaleString()}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {balances.length} {t('racksCount')}
          </p>
        </div>

        <div className="p-5 transition-colors duration-150 hover:bg-amber-50/50 dark:hover:bg-amber-950/20">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiLowStock')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {metrics.totalAlerts}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {t('alertScopePart')} · {t('alertScopeRack')}
          </p>
        </div>

        <div className="p-5 transition-colors duration-150 hover:bg-rose-50/50 dark:hover:bg-rose-950/20">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('kpiOutOfStock')}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            {metrics.outOfStockRacks}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {metrics.lowStockRacks} {t('statusLowStock')}
          </p>
        </div>
      </section>

      {/* Smart Part Locator Quick Search Bar */}
      <section className="rs-surface rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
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
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder={t('quickLocatorPlaceholder')}
              className="rs-input w-full min-h-[44px] pl-10 pr-4 py-2 rounded-lg text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setScannerOpen(true);
              void onOpenScanner;
            }}
            className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            <span>{t('scanBarcode')}</span>
          </button>
        </div>

        {quickMatches.length > 0 && (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
            {quickMatches.map(({ part, rackBals, total }) => (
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
                  </div>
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
      <section className="rs-surface rounded-xl overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            </div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Smart Stock Monitoring & Reorder Suggestions
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('vehicleRegister')}
            className="group min-h-[36px] text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150"
          >
            <span>View Smart Analytics</span>
            <ArrowRight
              className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="grid grid-cols-3 divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Fast-Moving (30d)
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {smartSummary.fast}
            </p>
          </div>
          <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Slow-Moving (30d)
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
              {smartSummary.slow}
            </p>
          </div>
          <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Reorder Suggested
            </p>
            <p className="mt-1.5 text-xl sm:text-2xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {smartSummary.reorderNeeded}
            </p>
          </div>
        </div>
      </section>

      {/* Two-column Split: Low Stock Alerts + Recent Movements */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Minimum Stock Alerts */}
        <section className="lg:col-span-6 rs-surface rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              {t('lowStockAlertsTitle')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="group min-h-[36px] text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150"
            >
              <span>{t('viewAll')}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          {metrics.alerts.length === 0 ? (
            <p className="p-6 text-sm text-slate-500 dark:text-slate-400">
              {t('lowStockEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {metrics.alerts.map((alert) => (
                <li
                  key={alert.id}
                  className="rs-table-row px-5 py-3.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      <span className="font-mono font-semibold">{alert.partNumber}</span> · {alert.description}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {alert.where} · Balance: <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{alert.balance}</strong> (Min: <span className="font-mono tabular-nums">{alert.minStock}</span>)
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-semibold whitespace-nowrap shrink-0 ${
                      alert.status === 'out_of_stock'
                        ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                        : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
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
        <section className="lg:col-span-6 rs-surface rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              {t('recentMovementsTitle')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('movements')}
              className="group min-h-[36px] text-xs font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150"
            >
              <span>{t('viewAll')}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          {movements.length === 0 ? (
            <p className="p-6 text-sm text-slate-500 dark:text-slate-400">
              {t('recentMovementsEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {movements.slice(0, 5).map((m) => (
                <li key={m.id} className="rs-table-row px-5 py-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      <span className="font-mono font-semibold">{m.partNumber}</span> · {m.partDescription}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {m.rackCode ? `${t('rack')} ${m.rackCode}` : ''} {m.referenceNo ? `· Ref: ${m.referenceNo}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-mono font-semibold tabular-nums ${
                        m.quantity > 0
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                          : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                      }`}
                    >
                      {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                    </span>
                    <p className="mt-1 text-[10px] text-slate-400 uppercase tracking-wider font-mono">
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
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={(scanned) => {
          setQuickQuery(scanned.partNumber);
        }}
      />
    </div>
  );
}
