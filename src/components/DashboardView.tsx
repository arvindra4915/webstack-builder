import { useDeferredValue, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Camera,
  ClipboardList,
  Clock,
  Layers,
  Package,
  RefreshCw,
  ScanLine,
  Search,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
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
import {
  CircularOccupancyGauge,
  KpiSparkline,
  MicroActivityBars,
  RackCapacityMatrix,
  SalesTrendsChart,
  TopMovingDonutChart,
} from './DashboardCharts.tsx';
import { AnimatedCounter } from './MotionPrimitives.tsx';
import type {
  FsnFilterMode,
  Language,
  Movement,
  NavSection,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

interface DashboardViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  userName?: string;
  organizationName?: string;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  vehicleEntries?: VehicleRegisterEntry[];
  onNavigate: (section: NavSection) => void;
  onNavigateToInventoryParts?: () => void;
  onNavigateToFsn?: (mode: FsnFilterMode) => void;
  onFocusRack?: (rackId: string) => void;
  onQuickSearchInventory: (query: string) => void;
  onOpenScanner: () => void;
  onJumpOperation: (
    op: 'IN' | 'OUT' | 'TRANSFER',
    partId: string,
    rackId?: string
  ) => void;
  canOperate: boolean;
}

interface AlertRow {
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
  badgeLabel?: string;
}

interface ActivityPreviewRow {
  id: string;
  partNumber: string;
  rackCode: string;
  timeText: string;
  label: string;
  quantity: number;
  kind: 'in' | 'out' | 'transfer';
}

const DEMO_LOW_STOCK_ALERTS: AlertRow[] = [
  {
    id: 'demo-alert-1',
    scope: 'part',
    partId: 'demo-1',
    partNumber: 'SKU-40218',
    description: 'Hydraulic Pressure Valve 3/4"',
    where: 'B-12',
    balance: 2,
    minStock: 12,
    status: 'out_of_stock',
    badgeLabel: 'Critical Low',
  },
  {
    id: 'demo-alert-2',
    scope: 'part',
    partId: 'demo-2',
    partNumber: 'SKU-88104',
    description: 'Heavy Duty Oil Filter Assembly',
    where: 'A-02',
    balance: 6,
    minStock: 20,
    status: 'low_stock',
    badgeLabel: 'Reorder Triggered',
  },
  {
    id: 'demo-alert-3',
    scope: 'part',
    partId: 'demo-3',
    partNumber: 'SKU-19402',
    description: 'Brake Caliper Seal Kit',
    where: 'B-10',
    balance: 0,
    minStock: 10,
    status: 'out_of_stock',
    badgeLabel: 'Critical Low',
  },
  {
    id: 'demo-alert-4',
    scope: 'part',
    partId: 'demo-4',
    partNumber: 'SKU-77512',
    description: 'Alternator Drive Belt 6PK',
    where: 'A-06',
    balance: 5,
    minStock: 15,
    status: 'low_stock',
    badgeLabel: 'Reorder Triggered',
  },
  {
    id: 'demo-alert-5',
    scope: 'part',
    partId: 'demo-5',
    partNumber: 'SKU-63091',
    description: 'Pneumatic Air Line Coupling',
    where: 'C-04',
    balance: 4,
    minStock: 12,
    status: 'low_stock',
    badgeLabel: 'Reorder Triggered',
  },
];

const DEMO_RECENT_ACTIVITY: ActivityPreviewRow[] = [
  {
    id: 'demo-act-1',
    partNumber: 'SKU-94021',
    rackCode: 'B-04',
    timeText: '10:42 AM',
    label: 'Scanned • Issued',
    quantity: -4,
    kind: 'out',
  },
  {
    id: 'demo-act-2',
    partNumber: 'SKU-55210',
    rackCode: 'A-02',
    timeText: '10:18 AM',
    label: 'GRN Inbound',
    quantity: 48,
    kind: 'in',
  },
  {
    id: 'demo-act-3',
    partNumber: 'SKU-31807',
    rackCode: 'C-01 → B-12',
    timeText: '09:55 AM',
    label: 'Rack Transfer',
    quantity: 12,
    kind: 'transfer',
  },
  {
    id: 'demo-act-4',
    partNumber: 'SKU-40218',
    rackCode: 'B-12',
    timeText: '09:31 AM',
    label: 'Scanned • Issued',
    quantity: -2,
    kind: 'out',
  },
  {
    id: 'demo-act-5',
    partNumber: 'SKU-88104',
    rackCode: 'A-04',
    timeText: '09:05 AM',
    label: 'PO Stock IN',
    quantity: 30,
    kind: 'in',
  },
];

function formatActivityTime(iso?: string | null, language: Language = 'en'): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  try {
    return dt.toLocaleTimeString(language === 'hi' ? 'hi-IN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(11, 16);
  }
}

export function DashboardView({
  t,
  language = 'en',
  userName = '',
  organizationName = '',
  parts,
  racks,
  balances,
  movements,
  vehicleEntries = [],
  onNavigate,
  onNavigateToInventoryParts,
  onNavigateToFsn,
  onFocusRack,
  onQuickSearchInventory,
  onOpenScanner,
  onJumpOperation,
  canOperate,
}: DashboardViewProps) {
  const [quickQuery, setQuickQuery] = useState('');
  const deferredQuickQuery = useDeferredValue(quickQuery);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Automatic preview fallback when a store has 0 live stock records
  const isPreviewMode =
    parts.length === 0 &&
    racks.length === 0 &&
    balances.length === 0 &&
    movements.length === 0 &&
    vehicleEntries.length === 0;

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

  const firstName = (userName || '').trim().split(/\s+/)[0] || '';

  const metrics = useMemo(() => {
    if (isPreviewMode) {
      return {
        totalUnits: 28540,
        skuCount: 4128,
        totalInventoryValue: 284592,
        outOfStockCount: 6,
        lowStockCount: 17,
        totalAlerts: 23,
        occupiedRacks: 1240,
        totalRacks: 1500,
        occupancyPct: 82.6,
        dailyMovements: [1180, 1420, 1310, 1590, 1680, 1709, 1847],
        dailyInbound: [210, 265, 240, 310, 295, 360, 412],
        movementsToday: 1847,
        todayDeltaPct: 8.1,
        partsDeltaPct: 12.4,
        alerts: DEMO_LOW_STOCK_ALERTS,
      };
    }

    const health = computeInventoryHealthSummary(parts, balances);
    const balancesByPart = new Map<string, StockBalance[]>();
    const occupiedRackIds = new Set<string>();
    const priceByPartId = new Map<string, number>();

    for (const p of parts) {
      if (p.unitPrice && p.unitPrice > 0) priceByPartId.set(p.id, p.unitPrice);
    }

    let totalInventoryValue = 0;
    for (const b of balances) {
      const qty = Math.max(0, Number(b.currentBalance) || 0);
      if (qty > 0 && b.rackId) occupiedRackIds.add(b.rackId);
      totalInventoryValue += qty * (priceByPartId.get(b.partId) ?? 0);
      const existing = balancesByPart.get(b.partId) ?? [];
      existing.push(b);
      balancesByPart.set(b.partId, existing);
    }

    const alerts: AlertRow[] = [];

    for (const p of parts) {
      const status = health.partStatusById.get(p.id);
      if (status !== 'out_of_stock' && status !== 'low_stock') continue;
      const partTotal = health.qtyByPartId.get(p.id) ?? 0;
      const partBals = balancesByPart.get(p.id) ?? [];
      const where =
        partBals.length === 0
          ? t('alertScopePart')
          : partBals
              .slice(0, 2)
              .map((b) => b.rackCode)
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

    const occupiedRacks = occupiedRackIds.size;
    const occupancyPct = racks.length > 0 ? (occupiedRacks / racks.length) * 100 : 0;

    // 7-day daily movement counts (ending today IST) for sparkline & micro bars
    const last7Days: string[] = [];
    for (let i = -6; i <= 0; i += 1) {
      last7Days.push(getIstDateOffsetIso(i));
    }
    const dayCounts = new Map<string, number>();
    const dayNetInbound = new Map<string, number>();
    for (const m of movements) {
      const d = (m.createdAt ?? '').slice(0, 10);
      if (!d) continue;
      dayCounts.set(d, (dayCounts.get(d) ?? 0) + 1);
      if (m.type === 'IN' || m.type === 'IMPORT') {
        dayNetInbound.set(d, (dayNetInbound.get(d) ?? 0) + Math.abs(m.quantity));
      }
    }

    const dailyMovements = last7Days.map((d) => dayCounts.get(d) ?? 0);
    const dailyInbound = last7Days.map((d) => dayNetInbound.get(d) ?? 0);
    const movementsToday = dailyMovements[6] ?? 0;
    const movementsYesterday = dailyMovements[5] ?? 0;

    const todayDeltaPct =
      movementsYesterday > 0
        ? Math.round(((movementsToday - movementsYesterday) / movementsYesterday) * 1000) / 10
        : null;

    return {
      totalUnits: health.totalUnits,
      skuCount: parts.length,
      totalInventoryValue,
      outOfStockCount: health.outOfStockCount,
      lowStockCount: health.lowStockCount,
      totalAlerts: health.totalAlertCount,
      occupiedRacks,
      totalRacks: racks.length,
      occupancyPct,
      dailyMovements,
      dailyInbound,
      movementsToday,
      todayDeltaPct,
      partsDeltaPct: null as number | null,
      alerts: alerts.slice(0, 6),
    };
  }, [isPreviewMode, parts, racks.length, balances, movements, t]);

  const smartSummary = useMemo(() => {
    if (isPreviewMode) {
      return { fast: 142, slow: 68, reorderNeeded: 23, dead: 14 };
    }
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
      const suggested = Math.max(0, Math.ceil(daily * 7 + p.partMinStock - stock));
      if (suggested > 0 || stock <= 0 || (p.partMinStock > 0 && stock <= p.partMinStock)) {
        reorderNeeded += 1;
      }
    }

    const dead = buildFsnSummaryMetrics(
      computePartFsnAgeing({
        parts,
        balances,
        movements,
      })
    ).deadCount;

    return { fast, slow, reorderNeeded, dead };
  }, [isPreviewMode, parts, balances, movements]);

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
      {/* 1. Welcome Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {firstName
                ? language === 'hi'
                  ? `वापसी पर स्वागत है, ${firstName}!`
                  : `Welcome back, ${firstName}!`
                : t('dashboardTitle')}
              <span className="hidden sm:inline text-slate-300 dark:text-slate-600 font-normal mx-2">
                •
              </span>
              <span className="hidden sm:inline text-base sm:text-lg font-medium text-slate-500 dark:text-slate-400">
                {organizationName || `${t('appName')} Dashboard`}
              </span>
            </h1>
            {isPreviewMode && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-blue-500/12 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 border border-blue-500/25 shrink-0">
                <Sparkles className="w-3 h-3" aria-hidden="true" />
                <span>{language === 'hi' ? 'प्रीव्यू डेटा' : 'Demo Preview'}</span>
              </span>
            )}
          </div>
          <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400 mt-0.5">
            {isPreviewMode
              ? language === 'hi'
                ? 'उदाहरण डेटा दिखाया जा रहा है — लाइव स्टॉक जोड़ते ही अपने आप अपडेट हो जाएगा।'
                : 'Showing sample preview data — automatically replaced once you add real inventory.'
              : language === 'hi'
                ? 'रियल-टाइम स्टॉक, रैक क्षमता, और मूवमेंट ओवरव्यू'
                : 'Live inventory health, rack occupancy, and stock movement overview'}
          </p>
        </div>
      </div>

      {/* 2. Compact 2-Column Mobile KPI Grid (2x2 mobile -> 4 cols desktop) */}
      <section className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {/* KPI 1: Total Parts Stocked */}
        <button
          type="button"
          onClick={() => onNavigateToInventoryParts?.()}
          className="rs-card-interactive dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl p-3.5 sm:p-5 text-left flex flex-col justify-between gap-2.5 sm:gap-3 cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1.5 w-full">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
              {language === 'hi' ? 'कुल पार्ट्स' : 'Total Parts'}
            </span>
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-blue-500/12 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Package className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-end justify-between gap-2 w-full">
            <div className="min-w-0">
              <p className="text-lg sm:text-[26px] font-mono font-bold tabular-nums text-slate-900 dark:text-white leading-none">
                <AnimatedCounter value={metrics.totalUnits} animateOnMount />
              </p>
              <div className="mt-1.5 sm:mt-2 flex flex-wrap items-center gap-1.5">
                {metrics.partsDeltaPct !== null ? (
                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-bold tabular-nums whitespace-nowrap">
                    +{metrics.partsDeltaPct}%
                  </span>
                ) : (
                  <span className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                    {metrics.skuCount.toLocaleString()} {language === 'hi' ? 'पार्ट्स' : 'SKUs'}
                  </span>
                )}
              </div>
            </div>
            <KpiSparkline values={metrics.dailyInbound} color="var(--rs-chart-primary)" className="hidden sm:block w-24 h-9" />
          </div>
        </button>

        {/* KPI 2: Active Racks Occupied */}
        <button
          type="button"
          onClick={() => onNavigate('racks')}
          className="rs-card-interactive dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl p-3.5 sm:p-5 text-left flex flex-col justify-between gap-2.5 sm:gap-3 cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1.5 w-full">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
              {language === 'hi' ? 'सक्रिय रैक' : 'Active Racks'}
            </span>
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-purple-500/12 text-purple-600 dark:bg-purple-500/20 dark:text-purple-400 flex items-center justify-center shrink-0">
              <Layers className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-end justify-between gap-1.5 w-full">
            <div className="min-w-0">
              <p className="text-lg sm:text-[26px] font-mono font-bold tabular-nums text-slate-900 dark:text-white leading-none truncate">
                <AnimatedCounter value={metrics.occupiedRacks} animateOnMount />
                <span className="text-[11px] sm:text-sm font-medium text-slate-400 dark:text-slate-500 ml-0.5">
                  /{metrics.totalRacks.toLocaleString()}
                </span>
              </p>
              <span className="mt-1.5 sm:mt-2 inline-block px-1.5 py-0.5 rounded-md bg-purple-500/12 text-purple-700 dark:text-purple-300 text-[10px] font-mono font-bold tabular-nums whitespace-nowrap">
                {metrics.occupancyPct.toFixed(1)}% {language === 'hi' ? 'क्षमता' : 'Cap'}
              </span>
            </div>
            <CircularOccupancyGauge percent={metrics.occupancyPct} />
          </div>
        </button>

        {/* KPI 3: Low Stock Alerts */}
        <button
          type="button"
          onClick={() => onNavigate('reorderPo')}
          className="rs-card-interactive dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl p-3.5 sm:p-5 text-left flex flex-col justify-between gap-2.5 sm:gap-3 cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1.5 w-full">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
              {language === 'hi' ? 'कम स्टॉक' : 'Low Stock'}
            </span>
            <span
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center shrink-0 ${
                metrics.totalAlerts > 0
                  ? 'bg-orange-500/15 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400'
                  : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-end justify-between gap-1.5 w-full">
            <div className="min-w-0">
              <p
                className={`text-lg sm:text-[26px] font-mono font-bold tabular-nums leading-none ${
                  metrics.totalAlerts > 0
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                <AnimatedCounter value={metrics.totalAlerts} animateOnMount />
              </p>
              <span
                className={`mt-1.5 sm:mt-2 inline-block px-1.5 py-0.5 rounded-md text-[10px] font-bold whitespace-nowrap ${
                  metrics.totalAlerts > 0
                    ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border border-orange-500/25'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                }`}
              >
                {metrics.totalAlerts > 0
                  ? language === 'hi'
                    ? 'ध्यान दें'
                    : 'Action Req.'
                  : language === 'hi'
                    ? 'सही'
                    : 'Healthy'}
              </span>
            </div>
            <span className="hidden sm:inline text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {metrics.outOfStockCount} OOS
            </span>
          </div>
        </button>

        {/* KPI 4: Movements / Scans Today */}
        <button
          type="button"
          onClick={() => onNavigate('movements')}
          className="rs-card-interactive dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl p-3.5 sm:p-5 text-left flex flex-col justify-between gap-2.5 sm:gap-3 cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1.5 w-full">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
              {language === 'hi' ? 'आज मूवमेंट्स' : 'Scans Today'}
            </span>
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-cyan-500/12 text-cyan-600 dark:bg-cyan-500/20 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <Activity className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-end justify-between gap-2 w-full">
            <div className="min-w-0">
              <p className="text-lg sm:text-[26px] font-mono font-bold tabular-nums text-slate-900 dark:text-white leading-none">
                <AnimatedCounter value={metrics.movementsToday} animateOnMount />
              </p>
              <div className="mt-1.5 sm:mt-2 flex items-center gap-1">
                {metrics.todayDeltaPct !== null ? (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold tabular-nums whitespace-nowrap ${
                      metrics.todayDeltaPct >= 0
                        ? 'bg-blue-500/12 text-blue-700 dark:text-blue-300'
                        : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {metrics.todayDeltaPct >= 0 ? '+' : ''}
                    {metrics.todayDeltaPct}%
                  </span>
                ) : (
                  <span className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                    {movements.length.toLocaleString()} {language === 'hi' ? 'लॉग्स' : 'logs'}
                  </span>
                )}
              </div>
            </div>
            <MicroActivityBars values={metrics.dailyMovements} />
          </div>
        </button>
      </section>

      {/* 3. Middle Row: Sales & Category Trends + Rack Locations & Capacity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
        <div className="lg:col-span-7 min-w-0 flex flex-col">
          <SalesTrendsChart
            language={language}
            vehicleEntries={vehicleEntries}
            previewMode={isPreviewMode}
            onOpenVehicleRegister={() => onNavigate('vehicleRegister')}
          />
        </div>
        <div className="lg:col-span-5 min-w-0 flex flex-col">
          <RackCapacityMatrix
            language={language}
            racks={racks}
            balances={balances}
            movements={movements}
            previewMode={isPreviewMode}
            onSelectRack={(rackId) => {
              if (onFocusRack) onFocusRack(rackId);
              else onNavigate('racks');
            }}
            onViewAllRacks={() => onNavigate('racks')}
          />
        </div>
      </div>

      {/* Quick Part Locator Search Bar (preserved with barcode camera + HID support) */}
      <section className="rs-surface dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-display font-bold text-slate-900 dark:text-white tracking-tight">
            {t('quickLocatorTitle')}
          </h2>
          <button
            type="button"
            onClick={() => onQuickSearchInventory(quickQuery)}
            className="group text-xs font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-200"
          >
            <span>{t('navInventory')}</span>
            <ArrowRight
              className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5"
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
              className="rs-input w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setScannerOpen(true);
              void onOpenScanner;
            }}
            className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 text-orange-500" aria-hidden="true" />
            <span>{t('scanBarcode')}</span>
          </button>
        </div>

        {quickQuerySupersession && (
          <div className="rounded-xl border border-orange-200 dark:border-orange-500/30 bg-orange-50/90 dark:bg-orange-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-orange-950 dark:text-orange-200">
              <span className="font-semibold">{t('supersededByPrefix')}</span>{' '}
              <span className="font-mono font-bold">
                {quickQuerySupersession.replacementPartNumber}
              </span>{' '}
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
                  className="rs-btn-primary px-2.5 py-1 rounded-lg font-semibold"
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
                    className="rs-btn-secondary px-2.5 py-1 rounded-lg text-orange-700 dark:text-orange-300 font-semibold"
                  >
                    {t('issueReplacementBtn')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {quickMatches.length > 0 && (
          <ul className="divide-y divide-slate-200 dark:divide-white/[0.07] border-t border-slate-200 dark:border-white/[0.07] pt-1">
            {quickMatches.map(({ part, rackBals, total, supersession }) => (
              <li
                key={part.id}
                className="rs-table-row py-3 px-2 -mx-2 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {part.partNumber}
                    </span>
                    <span className="text-sm text-slate-600 dark:text-slate-300 truncate">
                      {part.description}
                    </span>
                    {supersession.isSuperseded && (
                      <span className="text-[11px] font-semibold text-orange-600 dark:text-orange-400">
                        {t('badgeSuperseded')}
                      </span>
                    )}
                    {supersession.hasInStockAlternate && (
                      <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                        {t('badgeAltAvailable')}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200">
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
                      <span className="text-[11px]">
                        {t('modelsPrefix')}: {part.compatibleModels}
                      </span>
                    )}
                  </div>
                  {supersession.isSuperseded && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-orange-700 dark:text-orange-300">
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
                      {canOperate &&
                        supersession.replacementPart &&
                        supersession.replacementStock > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onJumpOperation(
                                'OUT',
                                supersession.replacementPart!.id,
                                supersession.replacementBestRackId
                              )
                            }
                            className="rs-btn-primary px-2 py-0.5 rounded text-[11px] font-semibold"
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
                      className="rs-btn-primary min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap"
                    >
                      {t('quickIn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpOperation('OUT', part.id, rackBals[0]?.rackId)}
                      className="rs-btn-secondary min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap"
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

      {/* 4. Bottom Row: Critical Low Stock Table + Top Moving Products Donut + Recent Activity / Scanner Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch">
        {/* Critical Low Stock Table */}
        <section className="lg:col-span-5 min-w-0 rs-surface dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white tracking-tight truncate">
                {language === 'hi' ? 'गंभीर कम स्टॉक' : 'Critical Low Stock'}
              </h2>
              {isPreviewMode && (
                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-orange-500/12 text-orange-600 dark:text-orange-300 border border-orange-500/20 shrink-0">
                  {language === 'hi' ? 'प्रीव्यू' : 'Preview'}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reorderPo')}
              className="group text-xs font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <ClipboardList className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t('openReorderPoBtn')}</span>
            </button>
          </div>

          {metrics.alerts.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400 flex-1 flex items-center justify-center">
              {t('lowStockEmpty')}
            </div>
          ) : (
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="rs-table-head text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pl-4 pr-2">{language === 'hi' ? 'पार्ट / नाम' : 'SKU / Part'}</th>
                    <th className="py-2.5 px-2 hidden sm:table-cell">{language === 'hi' ? 'रैक' : 'Rack'}</th>
                    <th className="py-2.5 px-2 text-right">{language === 'hi' ? 'स्टॉक' : 'Stock'}</th>
                    <th className="py-2.5 pl-2 pr-4 text-right">{language === 'hi' ? 'स्थिति' : 'Status'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {metrics.alerts.map((alert) => (
                    <tr key={alert.id} className="rs-table-row">
                      <td className="py-2.5 pl-4 pr-2 min-w-[130px] max-w-[190px]">
                        <p className="font-mono font-bold text-slate-900 dark:text-white truncate">
                          {alert.partNumber}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {alert.description}
                        </p>
                      </td>
                      <td className="py-2.5 px-2 hidden sm:table-cell font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {alert.where}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {alert.balance}
                        <span className="text-[10px] font-normal text-slate-400 ml-0.5">
                          /{alert.minStock}
                        </span>
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold ${
                            alert.status === 'out_of_stock'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25'
                              : 'bg-orange-500/12 text-orange-700 dark:text-orange-300 border border-orange-500/25'
                          }`}
                        >
                          {alert.badgeLabel
                            ? alert.badgeLabel
                            : alert.status === 'out_of_stock'
                              ? t('statusOutOfStock')
                              : language === 'hi'
                                ? 'रीऑर्डर'
                                : 'Reorder'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Top Moving Products Donut Chart */}
        <div className="lg:col-span-3 min-w-0 flex flex-col">
          <TopMovingDonutChart
            language={language}
            parts={parts}
            balances={balances}
            movements={movements}
            previewMode={isPreviewMode}
          />
        </div>

        {/* Recent Activity & Quick Scanner Log */}
        <section className="lg:col-span-4 min-w-0 rs-surface dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white tracking-tight truncate">
              {language === 'hi' ? 'हाल की गतिविधि' : 'Recent Activity'}
            </h2>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300 inline-flex items-center gap-1 transition-colors"
                title={t('scanBarcode')}
              >
                <ScanLine className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{language === 'hi' ? 'स्कैन' : 'Scan'}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('movements')}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white inline-flex items-center gap-0.5 transition-colors"
              >
                <span>{t('viewAll')}</span>
                <ArrowRight className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
          </div>

          {!isPreviewMode && movements.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400 flex-1 flex items-center justify-center">
              {t('recentMovementsEmpty')}
            </div>
          ) : isPreviewMode ? (
            <ul className="divide-y divide-slate-100 dark:divide-white/[0.06] flex-1">
              {DEMO_RECENT_ACTIVITY.map((item) => (
                <li
                  key={item.id}
                  className="rs-table-row px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                        item.kind === 'transfer'
                          ? 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
                          : item.kind === 'in'
                            ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                            : 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {item.kind === 'transfer' ? (
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : item.kind === 'in' ? (
                        <ArrowDownLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-900 dark:text-white truncate">
                        <span className="font-mono font-bold">{item.partNumber}</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {' '}
                          at {item.rackCode}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono">
                        {item.timeText} · {item.label}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono font-bold tabular-nums shrink-0 ${
                      item.kind === 'transfer'
                        ? 'text-blue-600 dark:text-blue-400'
                        : item.quantity > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {item.kind === 'transfer'
                      ? `${item.quantity} qty`
                      : item.quantity > 0
                        ? `+${item.quantity}`
                        : item.quantity}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-white/[0.06] flex-1">
              {movements.slice(0, 5).map((m) => {
                const isPositive = m.quantity > 0;
                return (
                  <li
                    key={m.id}
                    className="rs-table-row px-4 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                          m.type === 'TRANSFER_IN' || m.type === 'TRANSFER_OUT'
                            ? 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
                            : isPositive
                              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                              : 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {m.type === 'TRANSFER_IN' || m.type === 'TRANSFER_OUT' ? (
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : isPositive ? (
                          <ArrowDownLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-white truncate">
                          <span className="font-mono font-bold">{m.partNumber}</span>
                          {m.rackCode ? (
                            <span className="text-slate-500 dark:text-slate-400">
                              {' '}
                              · {m.rackCode}
                            </span>
                          ) : null}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono">
                          {formatActivityTime(m.createdAt, language)} · {movementTypeLabel(m.type)}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-xs font-mono font-bold tabular-nums shrink-0 ${
                        isPositive
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {isPositive ? `+${m.quantity}` : m.quantity}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Compact Smart Stock Monitoring Strip */}
      <section className="rs-surface dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10 rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-orange-500 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-display font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              {t('smartMonitoringTitle')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('fsnAgeing')}
              className="text-xs font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t('fsnOpenAnalysisBtn')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('vehicleRegister')}
              className="group text-xs font-semibold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            >
              <span>{t('viewSmartAnalytics')}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/70 dark:divide-white/[0.06]">
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('FAST')}
            className="min-w-0 p-3.5 sm:p-4 text-left transition-colors duration-200 hover:bg-emerald-500/[0.06] cursor-pointer"
          >
            <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('fastMoving30d')}
            </p>
            <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              {smartSummary.fast}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('SLOW')}
            className="min-w-0 p-3.5 sm:p-4 text-left transition-colors duration-200 hover:bg-blue-500/[0.06] cursor-pointer"
          >
            <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('slowMoving30d')}
            </p>
            <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-blue-600 dark:text-blue-400">
              {smartSummary.slow}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigateToFsn?.('DEAD')}
            className="min-w-0 p-3.5 sm:p-4 text-left transition-colors duration-200 hover:bg-rose-500/[0.06] cursor-pointer"
          >
            <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('fsnKpiDead')}
            </p>
            <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400">
              {smartSummary.dead}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reorderPo')}
            className="min-w-0 p-3.5 sm:p-4 text-left transition-colors duration-200 hover:bg-orange-500/[0.06] cursor-pointer"
          >
            <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('reorderSuggested')}
            </p>
            <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-orange-600 dark:text-orange-400">
              {smartSummary.reorderNeeded}
            </p>
          </button>
        </div>
      </section>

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
