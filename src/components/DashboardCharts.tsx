import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Boxes,
  ChevronLeft,
  ChevronRight,
  IndianRupee,
  List,
  PieChart,
  Table2,
} from 'lucide-react';
import { getIstDateOffsetIso } from '../lib/dateUtils.ts';
import { DailyTotalModal } from './DailyTotalModal.tsx';
import type {
  Language,
  Movement,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function KpiSparkline({
  values,
  color = 'var(--rs-chart-primary)',
  className = 'w-14 sm:w-24 h-7 sm:h-9',
}: {
  values: number[];
  color?: string;
  className?: string;
}) {
  const safe = values.length >= 2 ? values : [0, 0, 0, 0, 0, 0, 0];
  const width = 96;
  const height = 34;
  const max = Math.max(1, ...safe);
  const min = Math.min(0, ...safe);
  const range = Math.max(1, max - min);
  const pts = safe.map((v, i) => ({
    x: (i / (safe.length - 1)) * width,
    y: height - 4 - ((v - min) / range) * (height - 8),
  }));
  const linePath = buildSmoothPath(pts);
  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={`${className} overflow-visible shrink-0`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="rsSparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#rsSparkFill)" />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CircularOccupancyGauge({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const size = 44;
  const stroke = 4.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative w-9 h-9 sm:w-11 sm:h-11 shrink-0" aria-hidden="true">
      <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          className="text-slate-200 dark:text-white/10"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--rs-accent)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-all duration-700 ease-out"
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[9px] sm:text-[10px] font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

export function MicroActivityBars({ values }: { values: number[] }) {
  const safe = values.length === 7 ? values : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(1, ...safe);

  return (
    <div
      className="flex items-end gap-0.5 sm:gap-1 h-7 sm:h-9 w-14 sm:w-20 shrink-0"
      aria-hidden="true"
    >
      {safe.map((v, idx) => {
        const isToday = idx === safe.length - 1;
        const pct = Math.max(16, Math.round((v / max) * 100));
        return (
          <span
            key={idx}
            style={{ height: `${pct}%` }}
            className={`flex-1 rounded-t-sm transition-all duration-500 ${
              isToday
                ? 'bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.45)]'
                : 'bg-blue-500/45 dark:bg-blue-400/40'
            }`}
          />
        );
      })}
    </div>
  );
}

export type SalesRangeMode = 'today' | '7d' | '30d' | '12m';
type SalesCategoryKey = 'all' | 'paid' | 'warranty' | 'amc' | 'fms';

interface SalesBucket {
  key: string;
  label: string;
  paid: number;
  warranty: number;
  amc: number;
  fms: number;
  total: number;
  paidQty: number;
  warrantyQty: number;
  amcQty: number;
  fmsQty: number;
}

interface SalesTrendsChartProps {
  language: Language;
  vehicleEntries: VehicleRegisterEntry[];
  previewMode?: boolean;
  onOpenVehicleRegister?: () => void;
}

const SALES_COLORS = {
  total: '#2563eb',
  totalDark: '#3b82f6',
  paid: '#10b981',
  warranty: '#8b5cf6',
  amc: '#f97316',
  fms: '#06b6d4',
};

const MONTH_LABELS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LABELS_HI = ['जन', 'फर', 'मार्च', 'अप्रै', 'मई', 'जून', 'जुला', 'अग', 'सित', 'अक्टू', 'नव', 'दिस'];

function formatInrCompact(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 10000000) return `₹${(val / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `₹${(val / 1000).toFixed(1)}k`;
  return `₹${Math.round(val)}`;
}

function formatInr(val: number): string {
  return `₹${Math.round(val).toLocaleString('en-IN')}`;
}

function formatDayShort(isoDate: string, language: Language): string {
  const dt = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return isoDate.slice(5);
  try {
    return dt.toLocaleDateString(language === 'hi' ? 'hi-IN' : 'en-IN', {
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return isoDate.slice(5);
  }
}

function formatFullDate(key: string, isMonthly: boolean, language: Language): string {
  if (isMonthly) {
    const [yearStr, monthStr] = key.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month) return key;
    const labels = language === 'hi' ? MONTH_LABELS_HI : MONTH_LABELS_EN;
    return `${labels[month - 1] ?? monthStr} ${year}`;
  }
  const dt = new Date(`${key}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return key;
  try {
    return dt.toLocaleDateString(language === 'hi' ? 'hi-IN' : 'en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return key;
  }
}

export function SalesTrendsChart({
  language,
  vehicleEntries,
  previewMode = false,
  onOpenVehicleRegister,
}: SalesTrendsChartProps) {
  const [range, setRange] = useState<SalesRangeMode>('today');
  const [viewMode, setViewMode] = useState<'chart' | 'list'>('chart');
  const [dailyTotalOpen, setDailyTotalOpen] = useState(false);
  const [activeCat, setActiveCat] = useState<SalesCategoryKey>('all');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const computed = useMemo(() => {
    const todayIso = getIstDateOffsetIso(0);
    const emptyBucket = (key: string, label: string): SalesBucket => ({
      key,
      label,
      paid: 0,
      warranty: 0,
      amc: 0,
      fms: 0,
      total: 0,
      paidQty: 0,
      warrantyQty: 0,
      amcQty: 0,
      fmsQty: 0,
    });

    if (previewMode) {
      let buckets: SalesBucket[] = [];
      if (range === 'today') {
        const b = emptyBucket(todayIso, language === 'hi' ? 'आज' : 'Today');
        b.paid = 48500; b.paidQty = 18;
        b.warranty = 19200; b.warrantyQty = 7;
        b.amc = 14800; b.amcQty = 6;
        b.fms = 9400; b.fmsQty = 4;
        b.total = b.paid + b.warranty + b.amc + b.fms;
        buckets = [b];
      } else if (range === '7d') {
        const vals = [
          [28000, 12000, 9500, 6200],
          [34200, 14500, 11000, 7400],
          [31000, 11800, 8900, 6900],
          [42000, 16500, 12400, 8100],
          [39500, 15200, 13800, 8800],
          [45100, 17900, 14100, 9000],
          [48500, 19200, 14800, 9400],
        ];
        buckets = vals.map(([p, w, a, f], i) => {
          const iso = getIstDateOffsetIso(i - 6);
          const b = emptyBucket(iso, formatDayShort(iso, language));
          b.paid = p; b.warranty = w; b.amc = a; b.fms = f;
          b.paidQty = Math.round(p / 2600);
          b.warrantyQty = Math.round(w / 2700);
          b.amcQty = Math.round(a / 2450);
          b.fmsQty = Math.round(f / 2300);
          b.total = p + w + a + f;
          return b;
        });
      } else if (range === '30d') {
        for (let i = 0; i < 10; i += 1) {
          const iso = getIstDateOffsetIso((i - 9) * 3);
          const factor = 0.72 + Math.sin(i * 0.75) * 0.22 + i * 0.04;
          const p = Math.round(115000 * factor);
          const w = Math.round(46000 * factor);
          const a = Math.round(35000 * factor);
          const f = Math.round(22000 * factor);
          const b = emptyBucket(iso, formatDayShort(iso, language));
          b.paid = p; b.warranty = w; b.amc = a; b.fms = f;
          b.paidQty = Math.round(p / 2600);
          b.warrantyQty = Math.round(w / 2700);
          b.amcQty = Math.round(a / 2450);
          b.fmsQty = Math.round(f / 2300);
          b.total = p + w + a + f;
          buckets.push(b);
        }
      } else {
        const labels = language === 'hi' ? MONTH_LABELS_HI : MONTH_LABELS_EN;
        const mult = [0.68, 0.74, 0.81, 0.78, 0.89, 0.94, 0.91, 1.05, 0.98, 1.12, 1.18, 1.26];
        buckets = labels.map((lbl, i) => {
          const p = Math.round(320000 * mult[i]);
          const w = Math.round(125000 * mult[i]);
          const a = Math.round(92000 * mult[i]);
          const f = Math.round(61000 * mult[i]);
          const b = emptyBucket(`2026-${String(i + 1).padStart(2, '0')}`, lbl);
          b.paid = p; b.warranty = w; b.amc = a; b.fms = f;
          b.paidQty = Math.round(p / 2600);
          b.warrantyQty = Math.round(w / 2700);
          b.amcQty = Math.round(a / 2450);
          b.fmsQty = Math.round(f / 2300);
          b.total = p + w + a + f;
          return b;
        });
      }

      const totals = buckets.reduce(
        (acc, b) => ({
          paid: acc.paid + b.paid,
          warranty: acc.warranty + b.warranty,
          amc: acc.amc + b.amc,
          fms: acc.fms + b.fms,
          total: acc.total + b.total,
          paidQty: acc.paidQty + b.paidQty,
          warrantyQty: acc.warrantyQty + b.warrantyQty,
          amcQty: acc.amcQty + b.amcQty,
          fmsQty: acc.fmsQty + b.fmsQty,
        }),
        { paid: 0, warranty: 0, amc: 0, fms: 0, total: 0, paidQty: 0, warrantyQty: 0, amcQty: 0, fmsQty: 0 }
      );
      return { buckets, totals, hasSales: true, isSample: true };
    }

    // Live sales aggregation from VehicleRegisterEntry[]
    let buckets: SalesBucket[] = [];
    if (range === 'today') {
      buckets = [emptyBucket(todayIso, language === 'hi' ? 'आज' : 'Today')];
    } else if (range === '7d') {
      for (let i = -6; i <= 0; i += 1) {
        const iso = getIstDateOffsetIso(i);
        buckets.push(emptyBucket(iso, formatDayShort(iso, language)));
      }
    } else if (range === '30d') {
      for (let i = -29; i <= 0; i += 1) {
        const iso = getIstDateOffsetIso(i);
        buckets.push(emptyBucket(iso, formatDayShort(iso, language)));
      }
    } else {
      const now = new Date();
      const labels = language === 'hi' ? MONTH_LABELS_HI : MONTH_LABELS_EN;
      for (let offset = 11; offset >= 0; offset -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        buckets.push(emptyBucket(key, labels[d.getMonth()]));
      }
    }

    const idxMap = new Map(buckets.map((b, idx) => [b.key, idx]));

    for (const entry of vehicleEntries) {
      const rawDate = (entry.date || entry.createdAt || '').slice(0, range === '12m' ? 7 : 10);
      const idx = idxMap.get(rawDate);
      if (idx === undefined) continue;
      const qty = Math.max(0, Number(entry.quantity) || 0);
      if (qty <= 0) continue;

      const paidUnit = Math.max(0, Number(entry.paidPrice) || 0);
      const warrantyUnit = Math.max(0, Number(entry.warrantyPrice) || 0);
      const amcUnit = Math.max(0, Number(entry.amcPrice) || 0);
      const fmsUnit = Math.max(0, Number(entry.fmsPrice) || 0);

      const paid = qty * paidUnit;
      const warranty = qty * warrantyUnit;
      const amc = qty * amcUnit;
      const fms = qty * fmsUnit;

      const b = buckets[idx];
      if (paidUnit > 0) {
        b.paid += paid;
        b.paidQty += qty;
      }
      if (warrantyUnit > 0) {
        b.warranty += warranty;
        b.warrantyQty += qty;
      }
      if (amcUnit > 0) {
        b.amc += amc;
        b.amcQty += qty;
      }
      if (fmsUnit > 0) {
        b.fms += fms;
        b.fmsQty += qty;
      }
      b.total += paid + warranty + amc + fms;
    }

    const totals = buckets.reduce(
      (acc, b) => ({
        paid: acc.paid + b.paid,
        warranty: acc.warranty + b.warranty,
        amc: acc.amc + b.amc,
        fms: acc.fms + b.fms,
        total: acc.total + b.total,
        paidQty: acc.paidQty + b.paidQty,
        warrantyQty: acc.warrantyQty + b.warrantyQty,
        amcQty: acc.amcQty + b.amcQty,
        fmsQty: acc.fmsQty + b.fmsQty,
      }),
      { paid: 0, warranty: 0, amc: 0, fms: 0, total: 0, paidQty: 0, warrantyQty: 0, amcQty: 0, fmsQty: 0 }
    );

    return {
      buckets,
      totals,
      hasSales: totals.total > 0,
      isSample: false,
    };
  }, [language, previewMode, range, vehicleEntries]);

  const { buckets, totals, hasSales, isSample } = computed;
  const totalPartsQty = totals.paidQty + totals.warrantyQty + totals.amcQty + totals.fmsQty;

  const pctOf = (amt: number) =>
    totals.total > 0 ? ((amt / totals.total) * 100).toFixed(1) : '0.0';

  const rangeTabs: Array<{ id: SalesRangeMode; label: string }> = [
    { id: 'today', label: language === 'hi' ? 'आज' : 'Today' },
    { id: '7d', label: language === 'hi' ? '7 दिन' : '7D' },
    { id: '30d', label: language === 'hi' ? '30 दिन' : '30D' },
    { id: '12m', label: language === 'hi' ? '12 माह' : '12M' },
  ];

  const categoryCards: Array<{
    key: SalesCategoryKey;
    label: string;
    amount: number;
    qty: number;
    color: string;
    badgeBg: string;
  }> = [
    {
      key: 'paid',
      label: language === 'hi' ? 'Paid (पेड)' : 'Paid',
      amount: totals.paid,
      qty: totals.paidQty,
      color: SALES_COLORS.paid,
      badgeBg: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300',
    },
    {
      key: 'warranty',
      label: language === 'hi' ? 'Warranty' : 'Warranty',
      amount: totals.warranty,
      qty: totals.warrantyQty,
      color: SALES_COLORS.warranty,
      badgeBg: 'bg-purple-500/10 border-purple-500/25 text-purple-700 dark:text-purple-300',
    },
    {
      key: 'amc',
      label: 'AMC',
      amount: totals.amc,
      qty: totals.amcQty,
      color: SALES_COLORS.amc,
      badgeBg: 'bg-orange-500/10 border-orange-500/25 text-orange-700 dark:text-orange-300',
    },
    {
      key: 'fms',
      label: 'FMS',
      amount: totals.fms,
      qty: totals.fmsQty,
      color: SALES_COLORS.fms,
      badgeBg: 'bg-cyan-500/10 border-cyan-500/25 text-cyan-700 dark:text-cyan-300',
    },
  ];

  // SVG dimensions for multi-point line/area chart
  const width = 680;
  const height = 210;
  const padLeft = 48;
  const padRight = 18;
  const padTop = 24;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const seriesMax = useMemo(() => {
    const pick = (b: SalesBucket) => {
      if (activeCat === 'paid') return b.paid;
      if (activeCat === 'warranty') return b.warranty;
      if (activeCat === 'amc') return b.amc;
      if (activeCat === 'fms') return b.fms;
      return b.total;
    };
    return Math.max(100, ...buckets.map(pick)) * 1.12;
  }, [buckets, activeCat]);

  const makePoints = (getter: (b: SalesBucket) => number) =>
    buckets.map((b, i) => ({
      x:
        buckets.length === 1
          ? padLeft + plotW / 2
          : padLeft + (i / (buckets.length - 1)) * plotW,
      y: padTop + plotH - (getter(b) / seriesMax) * plotH,
    }));

  const totalPts = makePoints((b) => b.total);
  const paidPts = makePoints((b) => b.paid);
  const warrantyPts = makePoints((b) => b.warranty);
  const amcPts = makePoints((b) => b.amc);
  const fmsPts = makePoints((b) => b.fms);

  const areaFor = (pts: Array<{ x: number; y: number }>) => {
    const line = buildSmoothPath(pts);
    return `${line} L ${pts[pts.length - 1].x} ${padTop + plotH} L ${pts[0].x} ${padTop + plotH} Z`;
  };

  const todayBars = [
    { key: 'paid', label: 'Paid', amount: totals.paid, qty: totals.paidQty, color: SALES_COLORS.paid },
    { key: 'warranty', label: 'Warranty', amount: totals.warranty, qty: totals.warrantyQty, color: SALES_COLORS.warranty },
    { key: 'amc', label: 'AMC', amount: totals.amc, qty: totals.amcQty, color: SALES_COLORS.amc },
    { key: 'fms', label: 'FMS', amount: totals.fms, qty: totals.fmsQty, color: SALES_COLORS.fms },
    { key: 'total', label: language === 'hi' ? 'कुल (Total)' : 'Total', amount: totals.total, qty: totalPartsQty, color: 'var(--rs-chart-primary)' },
  ];

  const todayBarMax = Math.max(100, totals.total) * 1.18;
  const activeBucket = hoveredIdx !== null ? buckets[hoveredIdx] : null;
  const activeX = hoveredIdx !== null && totalPts[hoveredIdx] ? totalPts[hoveredIdx].x : 0;

  return (
    <section className="rs-surface rounded-2xl p-4 sm:p-5 flex flex-col min-w-0 dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10">
      {/* Header + Time Range Switcher */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white tracking-tight inline-flex items-center gap-1.5">
              <IndianRupee className="w-4 h-4 text-orange-500 shrink-0" aria-hidden="true" />
              <span>
                {language === 'hi' ? 'बिक्री और श्रेणी ट्रेंड (Sales)' : 'Sales & Category Trends'}
              </span>
            </h2>
            {isSample && (
              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-blue-500/12 text-blue-600 dark:text-blue-300 border border-blue-500/20">
                {language === 'hi' ? 'प्रीव्यू' : 'Preview'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {language === 'hi'
              ? 'Paid, Warranty, AMC और FMS के अनुसार कुल पार्ट्स बिक्री'
              : 'Parts sales breakdown by Paid, Warranty, AMC & FMS'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="tablist"
            aria-label={language === 'hi' ? 'बिक्री समय अवधि' : 'Sales period'}
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950/60 border border-slate-200 dark:border-white/10"
          >
            {rangeTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={range === tab.id}
                onClick={() => {
                  setRange(tab.id);
                  setHoveredIdx(null);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all duration-200 whitespace-nowrap ${
                  range === tab.id
                    ? 'bg-orange-500 text-white shadow-sm shadow-orange-500/30'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            role="tablist"
            aria-label={language === 'hi' ? 'देखने का तरीका' : 'View mode'}
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950/60 border border-slate-200 dark:border-white/10"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'chart'}
              onClick={() => setViewMode('chart')}
              title={language === 'hi' ? 'ग्राफ दृश्य' : 'Graph View'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-all duration-200 ${
                viewMode === 'chart'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{language === 'hi' ? 'ग्राफ' : 'Graph'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              title={language === 'hi' ? 'तारीख अनुसार सूची' : 'Date-wise List'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-all duration-200 ${
                viewMode === 'list'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{language === 'hi' ? 'लिस्ट' : 'List'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDailyTotalOpen(true)}
            title={
              language === 'hi'
                ? 'डेली टोटल शीट और ग्राफ खोलें'
                : 'Open monthly Daily Total sheet & chart'
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#3f6f78] hover:bg-[#325960] dark:bg-teal-600/85 dark:hover:bg-teal-500 text-white shadow-sm transition-all whitespace-nowrap cursor-pointer"
          >
            <Table2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{language === 'hi' ? 'Daily Total' : 'Daily Total'}</span>
          </button>

          {onOpenVehicleRegister && (
            <button
              type="button"
              onClick={onOpenVehicleRegister}
              title={language === 'hi' ? 'वाहन रजिस्टर खोलें' : 'Open Vehicle Register'}
              className="hidden sm:inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors whitespace-nowrap"
            >
              <span>{language === 'hi' ? 'रजिस्टर' : 'Register'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Category Breakdown Strip: Paid, Warranty, AMC, FMS + Grand Total */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4">
        {categoryCards.map((c) => {
          const isSelected = activeCat === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setActiveCat((prev) => (prev === c.key ? 'all' : c.key))}
              className={`rounded-xl px-2.5 py-2 text-left border transition-all duration-200 min-w-0 ${
                isSelected
                  ? `${c.badgeBg} ring-1 ring-current/30 scale-[1.01]`
                  : 'bg-slate-50/90 dark:bg-slate-950/45 border-slate-200/80 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: c.color }}
                  />
                  {c.label}
                </span>
                <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                  {pctOf(c.amount)}%
                </span>
              </div>
              <p className="mt-1 text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white truncate">
                {formatInr(c.amount)}
              </p>
              <p className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                {c.qty} {language === 'hi' ? 'पार्ट्स' : 'parts'}
              </p>
            </button>
          );
        })}

        {/* Combined Grand Total */}
        <button
          type="button"
          onClick={() => setActiveCat('all')}
          className={`col-span-2 sm:col-span-1 rounded-xl px-3 py-2 text-left border transition-all duration-200 min-w-0 ${
            activeCat === 'all'
              ? 'bg-gradient-to-br from-blue-600/12 to-purple-600/12 dark:from-blue-500/20 dark:to-purple-500/20 border-blue-500/35 dark:border-blue-400/40'
              : 'bg-slate-50/90 dark:bg-slate-950/45 border-slate-200/80 dark:border-white/[0.08]'
          }`}
        >
          <span className="block text-[10px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300 truncate">
            {language === 'hi' ? 'कुल बिक्री' : 'Total Sale'}
          </span>
          <p className="mt-1 text-sm font-mono font-bold tabular-nums text-blue-700 dark:text-white truncate">
            {formatInr(totals.total)}
          </p>
          <p className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-300 truncate">
            {totalPartsQty} {language === 'hi' ? 'कुल पार्ट्स' : 'total parts'}
          </p>
        </button>
      </div>

      {/* Chart Canvas */}
      {!hasSales ? (
        <div className="flex-1 min-h-[185px] rounded-xl border border-dashed border-slate-200 dark:border-white/10 flex flex-col items-center justify-center text-center p-5 text-slate-500 dark:text-slate-400">
          <BarChart3 className="w-8 h-8 mb-2 opacity-40" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            {range === 'today'
              ? language === 'hi'
                ? 'आज अभी कोई बिक्री दर्ज नहीं है'
                : 'No sales recorded today yet'
              : language === 'hi'
                ? 'इस अवधि में कोई बिक्री डेटा नहीं है'
                : 'No sales recorded for this period'}
          </p>
          <p className="text-xs mt-1 max-w-xs">
            {language === 'hi'
              ? 'Vehicle Register में Paid, Warranty, AMC या FMS एंट्री जोड़ते ही ग्राफ अपडेट हो जाएगा।'
              : 'Add Paid, Warranty, AMC, or FMS entries in Vehicle Register to see live totals here.'}
          </p>
          {onOpenVehicleRegister && (
            <button
              type="button"
              onClick={onOpenVehicleRegister}
              className="rs-btn-primary mt-3 px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <span>{language === 'hi' ? 'बिक्री दर्ज करें' : 'Open Vehicle Register'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      ) : viewMode === 'list' ? (
        /* Date-wise Sales Breakdown List */
        <div className="flex-1 flex flex-col min-w-0">
          {range === 'today' && (
            <div className="flex items-center justify-between gap-2 mb-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {language === 'hi'
                  ? 'आज की बिक्री सूची'
                  : "Showing today's date-wise summary"}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRange('7d')}
                  className="font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
                >
                  {language === 'hi' ? '7 दिन की लिस्ट देखें' : 'View 7D'}
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => setRange('30d')}
                  className="font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
                >
                  {language === 'hi' ? '30 दिन' : '30D'}
                </button>
              </div>
            </div>
          )}
          <div className="overflow-auto max-h-[224px] rounded-xl border border-slate-200/80 dark:border-white/10">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-900/95 backdrop-blur-sm text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-white/10">
                <tr>
                  <th className="py-2 px-2.5 whitespace-nowrap">
                    {range === '12m'
                      ? language === 'hi'
                        ? 'महीना'
                        : 'Month'
                      : language === 'hi'
                        ? 'तारीख'
                        : 'Date'}
                  </th>
                  <th
                    className={`py-2 px-2 text-right whitespace-nowrap ${
                      activeCat === 'paid' ? 'text-emerald-600 dark:text-emerald-400' : ''
                    }`}
                  >
                    Paid
                  </th>
                  <th
                    className={`py-2 px-2 text-right whitespace-nowrap ${
                      activeCat === 'warranty' ? 'text-purple-600 dark:text-purple-400' : ''
                    }`}
                  >
                    Warranty
                  </th>
                  <th
                    className={`py-2 px-2 text-right whitespace-nowrap ${
                      activeCat === 'amc' ? 'text-orange-600 dark:text-orange-400' : ''
                    }`}
                  >
                    AMC
                  </th>
                  <th
                    className={`py-2 px-2 text-right whitespace-nowrap ${
                      activeCat === 'fms' ? 'text-cyan-600 dark:text-cyan-400' : ''
                    }`}
                  >
                    FMS
                  </th>
                  <th className="py-2 px-2.5 text-right whitespace-nowrap text-blue-700 dark:text-blue-300">
                    {language === 'hi' ? 'कुल' : 'Total'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-white/[0.06] font-mono tabular-nums">
                {buckets
                  .filter((b) => b.total > 0)
                  .slice()
                  .reverse()
                  .map((b) => {
                    const rowQty = b.paidQty + b.warrantyQty + b.amcQty + b.fmsQty;
                    return (
                      <tr
                        key={b.key}
                        className="hover:bg-slate-50/90 dark:hover:bg-white/[0.04] transition-colors"
                      >
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <div className="font-sans font-semibold text-slate-900 dark:text-white leading-tight">
                            {formatFullDate(b.key, range === '12m', language)}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500">
                            {rowQty} {language === 'hi' ? 'पार्ट्स' : 'pcs'}
                          </div>
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap ${
                            activeCat === 'paid'
                              ? 'font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/[0.05]'
                              : b.paid > 0
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-slate-300 dark:text-slate-600'
                          }`}
                        >
                          {b.paid > 0 ? formatInr(b.paid) : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap ${
                            activeCat === 'warranty'
                              ? 'font-bold text-purple-600 dark:text-purple-400 bg-purple-500/[0.05]'
                              : b.warranty > 0
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-slate-300 dark:text-slate-600'
                          }`}
                        >
                          {b.warranty > 0 ? formatInr(b.warranty) : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap ${
                            activeCat === 'amc'
                              ? 'font-bold text-orange-600 dark:text-orange-400 bg-orange-500/[0.05]'
                              : b.amc > 0
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-slate-300 dark:text-slate-600'
                          }`}
                        >
                          {b.amc > 0 ? formatInr(b.amc) : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap ${
                            activeCat === 'fms'
                              ? 'font-bold text-cyan-600 dark:text-cyan-400 bg-cyan-500/[0.05]'
                              : b.fms > 0
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-slate-300 dark:text-slate-600'
                          }`}
                        >
                          {b.fms > 0 ? formatInr(b.fms) : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-bold text-blue-700 dark:text-blue-300 whitespace-nowrap">
                          {formatInr(b.total)}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
              <tfoot className="sticky bottom-0 bg-slate-100/95 dark:bg-slate-900/95 backdrop-blur-sm border-t border-slate-200 dark:border-white/10 font-mono tabular-nums font-bold text-[11px]">
                <tr>
                  <td className="py-2 px-2.5 font-sans text-slate-900 dark:text-white whitespace-nowrap">
                    {language === 'hi' ? 'कुल योग' : 'Total'}
                  </td>
                  <td className="py-2 px-2 text-right text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                    {formatInr(totals.paid)}
                  </td>
                  <td className="py-2 px-2 text-right text-purple-600 dark:text-purple-400 whitespace-nowrap">
                    {formatInr(totals.warranty)}
                  </td>
                  <td className="py-2 px-2 text-right text-orange-600 dark:text-orange-400 whitespace-nowrap">
                    {formatInr(totals.amc)}
                  </td>
                  <td className="py-2 px-2 text-right text-cyan-600 dark:text-cyan-400 whitespace-nowrap">
                    {formatInr(totals.fms)}
                  </td>
                  <td className="py-2 px-2.5 text-right text-blue-700 dark:text-white whitespace-nowrap">
                    {formatInr(totals.total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : range === 'today' ? (
        /* Today's Category Comparison Column Bar Chart */
        <div className="flex-1 min-h-[185px] flex flex-col justify-end pt-3">
          <div className="grid grid-cols-5 gap-2 sm:gap-4 items-end h-44 px-1 sm:px-3 border-b border-slate-200 dark:border-white/10">
            {todayBars.map((bar) => {
              const heightPct =
                bar.amount > 0 ? Math.max(8, Math.round((bar.amount / todayBarMax) * 100)) : 2;
              const isHighlighted = activeCat === 'all' || activeCat === bar.key || bar.key === 'total';
              return (
                <div
                  key={bar.key}
                  onMouseEnter={() => setActiveCat(bar.key === 'total' ? 'all' : (bar.key as SalesCategoryKey))}
                  onMouseLeave={() => setActiveCat('all')}
                  className={`flex flex-col items-center justify-end h-full group transition-opacity duration-200 ${
                    isHighlighted ? 'opacity-100' : 'opacity-40'
                  }`}
                >
                  <span className="mb-1.5 text-[10px] sm:text-[11px] font-mono font-bold tabular-nums text-slate-700 dark:text-slate-100 whitespace-nowrap">
                    {formatInrCompact(bar.amount)}
                  </span>
                  <div
                    style={{
                      height: `${heightPct}%`,
                      backgroundColor: bar.color,
                      boxShadow: bar.amount > 0 ? `0 0 18px -4px ${bar.color}` : undefined,
                    }}
                    className="w-full max-w-[54px] rounded-t-xl transition-all duration-500 ease-out group-hover:brightness-110 relative"
                    title={`${bar.label}: ${formatInr(bar.amount)} (${bar.qty} parts)`}
                  >
                    <span className="absolute inset-x-0 top-0 h-1/3 rounded-t-xl bg-white/20 pointer-events-none" />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-5 gap-2 sm:gap-4 px-1 sm:px-3 pt-2 text-center">
            {todayBars.map((bar) => (
              <div key={bar.key} className="min-w-0">
                <p className="text-[10px] sm:text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate">
                  {bar.label}
                </p>
                <p className="text-[9px] sm:text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 truncate">
                  {bar.qty} {language === 'hi' ? 'पीस' : 'pcs'}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* 7D / 30D / 12M Smooth Multi-Line Area Chart */
        <div className="relative flex-1 min-w-0">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-48 sm:h-56 overflow-visible"
            role="img"
            aria-label="Sales trends by Paid, Warranty, AMC, and FMS"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <linearGradient id="rsSalesTotalFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--rs-chart-primary)', stopOpacity: 0.3 }} />
                <stop offset="100%" style={{ stopColor: 'var(--rs-chart-primary)', stopOpacity: 0.01 }} />
              </linearGradient>
              <filter id="rsSalesGlow" x="-10%" y="-10%" width="120%" height="120%">
                <feGaussianBlur stdDeviation="2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Horizontal gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = padTop + plotH - t * plotH;
              const val = Math.round(t * seriesMax);
              return (
                <g key={t}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="currentColor"
                    strokeDasharray={t === 0 ? undefined : '3 4'}
                    className="text-slate-200 dark:text-white/[0.08]"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono tabular-nums"
                  >
                    {formatInrCompact(val)}
                  </text>
                </g>
              );
            })}

            {/* Total Area + Curve */}
            {activeCat === 'all' && (
              <>
                <path d={areaFor(totalPts)} fill="url(#rsSalesTotalFill)" />
                <path
                  d={buildSmoothPath(totalPts)}
                  fill="none"
                  style={{ stroke: 'var(--rs-chart-primary)' }}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  filter="url(#rsSalesGlow)"
                />
              </>
            )}

            {/* Category curves */}
            {(activeCat === 'all' || activeCat === 'paid') && (
              <path
                d={buildSmoothPath(paidPts)}
                fill="none"
                stroke={SALES_COLORS.paid}
                strokeWidth={activeCat === 'paid' ? 3 : 2}
                strokeLinecap="round"
              />
            )}
            {(activeCat === 'all' || activeCat === 'warranty') && (
              <path
                d={buildSmoothPath(warrantyPts)}
                fill="none"
                stroke={SALES_COLORS.warranty}
                strokeWidth={activeCat === 'warranty' ? 3 : 1.8}
                strokeLinecap="round"
              />
            )}
            {(activeCat === 'all' || activeCat === 'amc') && (
              <path
                d={buildSmoothPath(amcPts)}
                fill="none"
                stroke={SALES_COLORS.amc}
                strokeWidth={activeCat === 'amc' ? 3 : 1.8}
                strokeLinecap="round"
              />
            )}
            {(activeCat === 'all' || activeCat === 'fms') && (
              <path
                d={buildSmoothPath(fmsPts)}
                fill="none"
                stroke={SALES_COLORS.fms}
                strokeWidth={activeCat === 'fms' ? 3 : 1.8}
                strokeLinecap="round"
              />
            )}

            {/* Hover vertical guide */}
            {hoveredIdx !== null && totalPts[hoveredIdx] && (
              <g>
                <line
                  x1={activeX}
                  y1={padTop}
                  x2={activeX}
                  y2={padTop + plotH}
                  stroke="currentColor"
                  strokeDasharray="3 3"
                  className="text-slate-300 dark:text-blue-400/50"
                />
                <circle
                  cx={activeX}
                  cy={
                    activeCat === 'paid'
                      ? paidPts[hoveredIdx].y
                      : activeCat === 'warranty'
                        ? warrantyPts[hoveredIdx].y
                        : activeCat === 'amc'
                          ? amcPts[hoveredIdx].y
                          : activeCat === 'fms'
                            ? fmsPts[hoveredIdx].y
                            : totalPts[hoveredIdx].y
                  }
                  r="4.5"
                  style={{
                    fill:
                      activeCat === 'all'
                        ? 'var(--rs-chart-primary)'
                        : SALES_COLORS[activeCat],
                  }}
                  stroke="#ffffff"
                  strokeWidth="2"
                />
              </g>
            )}

            {/* X-axis labels & hover hit targets */}
            {buckets.map((b, i) => {
              const x = totalPts[i].x;
              const colW = buckets.length > 1 ? plotW / (buckets.length - 1) : plotW;
              const showLabel =
                buckets.length <= 12 || i === 0 || i === buckets.length - 1 || i % 5 === 0;
              return (
                <g key={b.key}>
                  {showLabel && (
                    <text
                      x={x}
                      y={height - 8}
                      textAnchor="middle"
                      className={`text-[10px] font-mono transition-colors ${
                        hoveredIdx === i
                          ? 'fill-orange-500 dark:fill-blue-400 font-bold'
                          : 'fill-slate-400 dark:fill-slate-500'
                      }`}
                    >
                      {b.label}
                    </text>
                  )}
                  <rect
                    x={x - colW / 2}
                    y={padTop}
                    width={colW}
                    height={plotH + 20}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(i)}
                  />
                </g>
              );
            })}
          </svg>

          {/* Interactive Tooltip */}
          {activeBucket && hoveredIdx !== null && (
            <div
              style={{
                left: `${Math.min(78, Math.max(22, (activeX / width) * 100))}%`,
              }}
              className="pointer-events-none absolute top-1 -translate-x-1/2 z-10 rs-glass-panel rounded-xl px-3 py-2 text-[11px] shadow-lg min-w-[164px]"
            >
              <p className="font-mono font-bold text-slate-900 dark:text-white mb-1 border-b border-slate-200/70 dark:border-white/10 pb-1">
                {activeBucket.label}
              </p>
              <div className="space-y-0.5 font-mono tabular-nums">
                <div className="flex justify-between gap-3">
                  <span className="text-emerald-600 dark:text-emerald-400">Paid</span>
                  <span className="font-semibold text-slate-900 dark:text-white">{formatInr(activeBucket.paid)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-purple-600 dark:text-purple-400">Warranty</span>
                  <span className="font-semibold text-slate-900 dark:text-white">{formatInr(activeBucket.warranty)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-orange-600 dark:text-orange-400">AMC</span>
                  <span className="font-semibold text-slate-900 dark:text-white">{formatInr(activeBucket.amc)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-cyan-600 dark:text-cyan-400">FMS</span>
                  <span className="font-semibold text-slate-900 dark:text-white">{formatInr(activeBucket.fms)}</span>
                </div>
                <div className="flex justify-between gap-3 pt-1 mt-1 border-t border-slate-200/70 dark:border-white/10 font-bold">
                  <span className="text-blue-600 dark:text-blue-400">Total</span>
                  <span className="text-slate-900 dark:text-white">{formatInr(activeBucket.total)}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <DailyTotalModal
        isOpen={dailyTotalOpen}
        onClose={() => setDailyTotalOpen(false)}
        language={language}
        vehicleEntries={vehicleEntries}
        previewMode={previewMode}
      />
    </section>
  );
}

interface RackCellView {
  id: string;
  code: string;
  zone: string;
  skuCount: number;
  units: number;
  outUnits: number;
  outCount: number;
  activityPct: number;
  isDemo?: boolean;
}

const DEMO_AISLES: Array<{ aisle: string; items: RackCellView[] }> = [
  {
    aisle: 'A',
    items: [
      { id: 'demo-a01', code: 'A1', zone: 'Filters', skuCount: 14, units: 192, outUnits: 84, outCount: 19, activityPct: 86, isDemo: true },
      { id: 'demo-a02', code: 'A2', zone: 'Filters', skuCount: 18, units: 260, outUnits: 96, outCount: 24, activityPct: 98, isDemo: true },
      { id: 'demo-a03', code: 'A3', zone: 'Engine', skuCount: 9, units: 120, outUnits: 18, outCount: 5, activityPct: 19, isDemo: true },
      { id: 'demo-a04', code: 'A4', zone: 'Engine', skuCount: 22, units: 280, outUnits: 52, outCount: 13, activityPct: 54, isDemo: true },
      { id: 'demo-a05', code: 'A5', zone: 'Gaskets', skuCount: 6, units: 68, outUnits: 10, outCount: 3, activityPct: 10, isDemo: true },
      { id: 'demo-a06', code: 'A6', zone: 'Belts', skuCount: 0, units: 0, outUnits: 0, outCount: 0, activityPct: 0, isDemo: true },
    ],
  },
  {
    aisle: 'B',
    items: [
      { id: 'demo-b04', code: 'B4', zone: 'Electrical', skuCount: 15, units: 204, outUnits: 61, outCount: 15, activityPct: 62, isDemo: true },
      { id: 'demo-b08', code: 'B8', zone: 'Sensors', skuCount: 11, units: 152, outUnits: 24, outCount: 6, activityPct: 25, isDemo: true },
      { id: 'demo-b10', code: 'B10', zone: 'Brakes', skuCount: 17, units: 230, outUnits: 74, outCount: 18, activityPct: 76, isDemo: true },
      { id: 'demo-b12', code: 'B12', zone: 'Heavy Hydraulics', skuCount: 24, units: 312, outUnits: 98, outCount: 27, activityPct: 100, isDemo: true },
      { id: 'demo-b14', code: 'B14', zone: 'Valves', skuCount: 8, units: 96, outUnits: 12, outCount: 3, activityPct: 12, isDemo: true },
      { id: 'demo-b16', code: 'B16', zone: 'Clutches', skuCount: 13, units: 174, outUnits: 44, outCount: 11, activityPct: 45, isDemo: true },
    ],
  },
  {
    aisle: 'C',
    items: [
      { id: 'demo-c01', code: 'C1', zone: 'Bearings', skuCount: 19, units: 272, outUnits: 78, outCount: 21, activityPct: 80, isDemo: true },
      { id: 'demo-c02', code: 'C2', zone: 'Seals', skuCount: 12, units: 145, outUnits: 26, outCount: 7, activityPct: 27, isDemo: true },
      { id: 'demo-c03', code: 'C3', zone: 'Axle Parts', skuCount: 21, units: 256, outUnits: 48, outCount: 12, activityPct: 49, isDemo: true },
      { id: 'demo-c04', code: 'C4', zone: 'Pneumatics', skuCount: 7, units: 84, outUnits: 9, outCount: 2, activityPct: 9, isDemo: true },
      { id: 'demo-c05', code: 'C5', zone: 'Hoses', skuCount: 0, units: 0, outUnits: 0, outCount: 0, activityPct: 0, isDemo: true },
      { id: 'demo-c06', code: 'C6', zone: 'Fasteners', skuCount: 16, units: 218, outUnits: 66, outCount: 16, activityPct: 67, isDemo: true },
    ],
  },
  {
    aisle: 'D',
    items: [
      { id: 'demo-d01', code: 'D1', zone: 'Lubes', skuCount: 14, units: 186, outUnits: 42, outCount: 10, activityPct: 43, isDemo: true },
      { id: 'demo-d02', code: 'D2', zone: 'Coolants', skuCount: 20, units: 266, outUnits: 72, outCount: 17, activityPct: 73, isDemo: true },
      { id: 'demo-d03', code: 'D3', zone: 'Lighting', skuCount: 10, units: 112, outUnits: 14, outCount: 4, activityPct: 14, isDemo: true },
      { id: 'demo-d04', code: 'D4', zone: 'Body Parts', skuCount: 17, units: 244, outUnits: 29, outCount: 8, activityPct: 30, isDemo: true },
      { id: 'demo-d05', code: 'D5', zone: 'Hardware', skuCount: 9, units: 98, outUnits: 6, outCount: 2, activityPct: 6, isDemo: true },
      { id: 'demo-d06', code: 'D6', zone: 'Wipers', skuCount: 23, units: 294, outUnits: 88, outCount: 22, activityPct: 90, isDemo: true },
    ],
  },
];

interface RackCapacityMatrixProps {
  language: Language;
  racks: Rack[];
  balances: StockBalance[];
  movements?: Movement[];
  previewMode?: boolean;
  onSelectRack: (rackId: string) => void;
  onViewAllRacks: () => void;
}

interface AisleGroupSummary {
  aisle: string;
  items: RackCellView[];
  occupiedCount: number;
  totalCount: number;
  totalSkus: number;
  totalUnits: number;
  totalOutUnits: number;
  groupActivityPct: number;
}

export function RackCapacityMatrix({
  language,
  racks,
  balances,
  movements = [],
  previewMode = false,
  onSelectRack,
  onViewAllRacks,
}: RackCapacityMatrixProps) {
  const [selectedAisle, setSelectedAisle] = useState<string | null>(null);
  const [hoveredRackId, setHoveredRackId] = useState<string | null>(previewMode ? 'demo-b12' : null);
  const [hoveredAisle, setHoveredAisle] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const finalizeGroups = (rawGroups: Array<{ aisle: string; items: RackCellView[] }>): AisleGroupSummary[] => {
      const prelim = rawGroups.map(({ aisle, items }) => {
        let occupiedCount = 0;
        let totalSkus = 0;
        let totalUnits = 0;
        let totalOutUnits = 0;
        for (const item of items) {
          if (item.units > 0 || item.outUnits > 0) occupiedCount += 1;
          totalSkus += item.skuCount;
          totalUnits += item.units;
          totalOutUnits += item.outUnits;
        }
        return {
          aisle,
          items,
          occupiedCount,
          totalCount: items.length,
          totalSkus,
          totalUnits,
          totalOutUnits,
          groupActivityPct: 0,
        };
      });

      const maxGroupOut = Math.max(0, ...prelim.map((g) => g.totalOutUnits));
      if (maxGroupOut > 0) {
        for (const g of prelim) {
          g.groupActivityPct =
            g.totalOutUnits > 0 ? Math.round((g.totalOutUnits / maxGroupOut) * 100) : 0;
        }
      }
      return prelim;
    };

    if (previewMode) {
      const aisles = finalizeGroups(DEMO_AISLES);
      const flat = aisles.flatMap((a) => a.items);
      const activeAisleObj = selectedAisle
        ? aisles.find((a) => a.aisle === selectedAisle) ?? null
        : null;
      const hovered = hoveredRackId
        ? flat.find((e) => e.id === hoveredRackId) ?? null
        : activeAisleObj
          ? activeAisleObj.items[0] ?? null
          : flat.find((e) => e.id === 'demo-b12') ?? flat[0] ?? null;
      const hoveredAisleSummary = hoveredAisle
        ? aisles.find((a) => a.aisle === hoveredAisle) ?? null
        : null;
      return {
        aisles,
        activeAisleObj,
        occupiedCount: 1240,
        totalRacks: 1500,
        hovered,
        hoveredAisleSummary,
        isSample: true,
      };
    }

    const statsByRack = new Map<string, { skuCount: number; units: number }>();
    for (const b of balances) {
      const qty = Math.max(0, Number(b.currentBalance) || 0);
      const cur = statsByRack.get(b.rackId) ?? { skuCount: 0, units: 0 };
      if (qty > 0) {
        cur.skuCount += 1;
        cur.units += qty;
      }
      statsByRack.set(b.rackId, cur);
    }

    // Build outgoing activity map from OUT / TRANSFER_OUT movements
    const rackIdByCode = new Map<string, string>();
    for (const r of racks) {
      const normalized = (r.code || '').trim().toUpperCase();
      if (normalized) rackIdByCode.set(normalized, r.id);
    }

    const outByRack = new Map<string, { outUnits: number; outCount: number }>();
    for (const m of movements) {
      if (m.type !== 'OUT' && m.type !== 'TRANSFER_OUT') continue;
      const qty = Math.abs(Number(m.quantity) || 0);
      if (qty <= 0) continue;
      const targetId =
        m.rackId && rackIdByCode.size > 0 && racks.some((r) => r.id === m.rackId)
          ? m.rackId
          : rackIdByCode.get((m.rackCode || '').trim().toUpperCase()) ?? m.rackId;
      if (!targetId) continue;
      const cur = outByRack.get(targetId) ?? { outUnits: 0, outCount: 0 };
      cur.outUnits += qty;
      cur.outCount += 1;
      outByRack.set(targetId, cur);
    }

    let maxOutUnits = 0;
    let occupiedCount = 0;
    const enriched: RackCellView[] = racks.map((r) => {
      const stat = statsByRack.get(r.id) ?? { skuCount: 0, units: 0 };
      const outStat = outByRack.get(r.id) ?? { outUnits: 0, outCount: 0 };
      if (stat.units > 0) occupiedCount += 1;
      if (outStat.outUnits > maxOutUnits) maxOutUnits = outStat.outUnits;
      return {
        id: r.id,
        code: r.code,
        zone: r.zone || r.name || '',
        skuCount: stat.skuCount,
        units: stat.units,
        outUnits: outStat.outUnits,
        outCount: outStat.outCount,
        activityPct: 0,
      };
    });

    if (maxOutUnits > 0) {
      for (const e of enriched) {
        e.activityPct = e.outUnits > 0 ? Math.round((e.outUnits / maxOutUnits) * 100) : 0;
      }
    }

    const groupsMap = new Map<string, RackCellView[]>();
    for (const item of enriched) {
      const rawPrefix = (item.code || 'R').trim().charAt(0).toUpperCase();
      const aisle = /[A-Z0-9]/.test(rawPrefix) ? rawPrefix : '#';
      const arr = groupsMap.get(aisle) ?? [];
      arr.push(item);
      groupsMap.set(aisle, arr);
    }

    const sortedGroups = Array.from(groupsMap.entries())
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
      .map(([aisle, items]) => ({
        aisle,
        items: items.sort((a, b) =>
          a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' })
        ),
      }));

    const aisles = finalizeGroups(sortedGroups);

    const activeAisleObj = selectedAisle
      ? aisles.find((a) => a.aisle === selectedAisle) ?? null
      : null;

    const hovered = hoveredRackId
      ? enriched.find((e) => e.id === hoveredRackId) ?? null
      : null;
    const hoveredAisleSummary = hoveredAisle
      ? aisles.find((a) => a.aisle === hoveredAisle) ?? null
      : null;

    return {
      aisles,
      activeAisleObj,
      occupiedCount,
      totalRacks: racks.length,
      hovered,
      hoveredAisleSummary,
      isSample: false,
    };
  }, [racks, balances, movements, hoveredRackId, hoveredAisle, selectedAisle, previewMode]);

  // Activity color coding: Green = high outgoing, Blue = medium, Orange = low outgoing, Slate = no outgoing
  const cellColorClass = (pct: number): string => {
    if (pct <= 0) {
      return 'bg-slate-100 text-slate-500 border-slate-200/80 dark:bg-white/[0.04] dark:text-slate-400 dark:border-white/[0.07]';
    }
    if (pct >= 70) {
      return 'bg-emerald-500 text-white border-emerald-500 shadow-sm shadow-emerald-500/25';
    }
    if (pct >= 35) {
      return 'bg-blue-600/90 text-white border-blue-500/80 dark:bg-blue-500/85 dark:border-blue-400/50 shadow-sm shadow-blue-500/20';
    }
    return 'bg-orange-500 text-white border-orange-500 shadow-sm shadow-orange-500/25';
  };

  const dotColorClass = (pct: number): string => {
    if (pct <= 0) return 'bg-slate-200 dark:bg-white/10';
    if (pct >= 70) return 'bg-emerald-500';
    if (pct >= 35) return 'bg-blue-500';
    return 'bg-orange-500';
  };

  const badgeToneClass = (pct: number): string => {
    if (pct <= 0) {
      return 'bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-white/[0.06] dark:text-slate-300 dark:border-white/[0.08]';
    }
    if (pct >= 70) {
      return 'bg-emerald-500 text-white border-emerald-500 shadow-sm shadow-emerald-500/25';
    }
    if (pct >= 35) {
      return 'bg-blue-600 text-white border-blue-500 dark:bg-blue-500/85 dark:border-blue-400/60 shadow-sm shadow-blue-500/20';
    }
    return 'bg-orange-500 text-white border-orange-500 shadow-sm shadow-orange-500/25';
  };

  const activeAisle = grouped.activeAisleObj;

  const handleOpenAisle = (aisle: string) => {
    setSelectedAisle(aisle);
    setHoveredAisle(null);
    setHoveredRackId(null);
  };

  const handleBackToAisles = () => {
    setSelectedAisle(null);
    setHoveredRackId(previewMode ? 'demo-b12' : null);
  };

  return (
    <section className="rs-surface rounded-2xl p-4 sm:p-5 flex flex-col min-w-0 dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white tracking-tight">
              {language === 'hi' ? 'रैक लोकेशन और क्षमता' : 'Rack Locations & Capacity'}
            </h2>
            {grouped.isSample && (
              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-purple-500/12 text-purple-600 dark:text-purple-300 border border-purple-500/20">
                {language === 'hi' ? 'प्रीव्यू' : 'Preview'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {activeAisle ? (
              <>
                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                  {activeAisle.aisle}
                </span>{' '}
                · {activeAisle.occupiedCount} / {activeAisle.totalCount}{' '}
                {language === 'hi' ? 'सक्रिय' : 'active'} ·{' '}
                {activeAisle.totalOutUnits.toLocaleString()}{' '}
                {language === 'hi' ? 'आउट' : 'out'}
              </>
            ) : (
              <>
                {grouped.occupiedCount.toLocaleString()} / {grouped.totalRacks.toLocaleString()}{' '}
                {language === 'hi' ? 'रैक सक्रिय' : 'racks occupied'} ·{' '}
                {language === 'hi' ? 'आउट एक्टिविटी के अनुसार रंग' : 'colored by OUT activity'}
              </>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={onViewAllRacks}
          className="text-xs font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300 whitespace-nowrap shrink-0 transition-colors"
        >
          {language === 'hi' ? 'सभी रैक' : 'Manage'}
        </button>
      </div>

      {/* Interactive hover readout strip */}
      <div className="mb-3 min-h-[34px] px-3 py-1.5 rounded-lg bg-slate-100/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] transition-all duration-200">
        {activeAisle && grouped.hovered ? (
          <>
            <span className="font-mono font-bold text-slate-900 dark:text-white truncate">
              {grouped.hovered.code}
              {grouped.hovered.zone ? ` • ${grouped.hovered.zone}` : ''}
            </span>
            <span
              className={`font-mono tabular-nums font-semibold whitespace-nowrap shrink-0 ${
                grouped.hovered.activityPct >= 70
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : grouped.hovered.activityPct >= 35
                    ? 'text-blue-600 dark:text-blue-400'
                    : grouped.hovered.outUnits > 0
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {grouped.hovered.outUnits.toLocaleString()} {language === 'hi' ? 'आउट' : 'out'} ·{' '}
              {grouped.hovered.units.toLocaleString()} {language === 'hi' ? 'स्टॉक' : 'stock'}
            </span>
          </>
        ) : !activeAisle && grouped.hoveredAisleSummary ? (
          <>
            <span className="font-mono font-bold text-slate-900 dark:text-white truncate">
              {grouped.hoveredAisleSummary.aisle} • {grouped.hoveredAisleSummary.totalCount}{' '}
              {language === 'hi' ? 'रैक' : grouped.hoveredAisleSummary.totalCount === 1 ? 'rack' : 'racks'}
            </span>
            <span
              className={`font-mono tabular-nums font-semibold whitespace-nowrap shrink-0 ${
                grouped.hoveredAisleSummary.groupActivityPct >= 70
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : grouped.hoveredAisleSummary.groupActivityPct >= 35
                    ? 'text-blue-600 dark:text-blue-400'
                    : grouped.hoveredAisleSummary.totalOutUnits > 0
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {grouped.hoveredAisleSummary.totalOutUnits.toLocaleString()}{' '}
              {language === 'hi' ? 'आउट' : 'out'} ·{' '}
              {grouped.hoveredAisleSummary.totalUnits.toLocaleString()}{' '}
              {language === 'hi' ? 'स्टॉक' : 'stock'}
            </span>
          </>
        ) : !activeAisle && grouped.hovered ? (
          <>
            <span className="font-mono font-bold text-slate-900 dark:text-white truncate">
              {grouped.hovered.code}
              {grouped.hovered.zone ? ` • ${grouped.hovered.zone}` : ''}
            </span>
            <span
              className={`font-mono tabular-nums font-semibold whitespace-nowrap shrink-0 ${
                grouped.hovered.activityPct >= 70
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : grouped.hovered.activityPct >= 35
                    ? 'text-blue-600 dark:text-blue-400'
                    : grouped.hovered.outUnits > 0
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {grouped.hovered.outUnits.toLocaleString()} {language === 'hi' ? 'आउट' : 'out'} ·{' '}
              {grouped.hovered.units.toLocaleString()} {language === 'hi' ? 'स्टॉक' : 'stock'}
            </span>
          </>
        ) : (
          <span className="text-slate-500 dark:text-slate-400 truncate">
            {activeAisle
              ? language === 'hi'
                ? `${activeAisle.aisle} की किसी भी रैक पर क्लिक/होवर करें`
                : `Hover or click any rack inside ${activeAisle.aisle}`
              : language === 'hi'
                ? 'A, B, C, D... पर क्लिक करके अंदर की सभी रैक देखें'
                : 'Click A, B, C, D... to open all racks inside'}
          </span>
        )}
      </div>

      {grouped.aisles.length === 0 ? (
        <div className="flex-1 min-h-[168px] rounded-xl border border-dashed border-slate-200 dark:border-white/10 flex flex-col items-center justify-center text-center p-5 text-slate-500 dark:text-slate-400">
          <Boxes className="w-8 h-8 mb-2 opacity-40" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            {language === 'hi' ? 'कोई रैक नहीं जोड़ा गया' : 'No warehouse racks yet'}
          </p>
          <button
            type="button"
            onClick={onViewAllRacks}
            className="rs-btn-primary mt-3 px-3.5 py-1.5 rounded-lg text-xs font-semibold"
          >
            {language === 'hi' ? 'रैक जोड़ें' : 'Add Racks'}
          </button>
        </div>
      ) : activeAisle ? (
        /* Drill-down view: ALL racks inside the clicked group (e.g., A1, A2, A3, A4...) */
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex items-center gap-2 mb-2.5 flex-wrap">
            <button
              type="button"
              onClick={handleBackToAisles}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200/80 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-200 dark:border-white/10 transition-colors shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              {language === 'hi' ? 'वापस' : 'All'}
            </button>
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 flex-1 min-w-0">
              {grouped.aisles.map((a) => (
                <button
                  key={a.aisle}
                  type="button"
                  onClick={() => handleOpenAisle(a.aisle)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-bold transition-all shrink-0 border cursor-pointer ${
                    a.aisle === activeAisle.aisle
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white shadow-sm'
                      : 'bg-slate-100/80 text-slate-600 border-slate-200/70 hover:bg-slate-200/80 dark:bg-white/[0.04] dark:text-slate-300 dark:border-white/[0.08] dark:hover:bg-white/[0.1]'
                  }`}
                >
                  {a.aisle}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 gap-1.5 max-h-[248px] overflow-y-auto pr-0.5">
            {activeAisle.items.map((cell) => (
              <button
                key={cell.id}
                type="button"
                onClick={() => (cell.isDemo ? onViewAllRacks() : onSelectRack(cell.id))}
                onMouseEnter={() => setHoveredRackId(cell.id)}
                onFocus={() => setHoveredRackId(cell.id)}
                onMouseLeave={() => {
                  if (!grouped.isSample) setHoveredRackId(null);
                }}
                title={`${cell.code}${cell.zone ? ` • ${cell.zone}` : ''} | Out: ${cell.outUnits} units (${cell.outCount} moves) | Stock: ${cell.units} units (${cell.skuCount} SKUs)`}
                className={`h-9 px-1.5 rounded-lg border text-[10px] font-mono font-bold tabular-nums transition-all duration-200 ease-in-out hover:scale-105 cursor-pointer flex flex-col items-center justify-center leading-none ${cellColorClass(
                  cell.activityPct
                )} ${
                  grouped.hovered?.id === cell.id
                    ? 'ring-2 ring-slate-900/40 dark:ring-white/60 scale-105 z-10'
                    : ''
                }`}
              >
                <span className="truncate max-w-full">{cell.code}</span>
                <span className="text-[8px] font-medium opacity-85 mt-0.5">
                  {cell.outUnits > 0 ? `${cell.outUnits} out` : '0 out'}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        /* Top-level overview: clean A, B, C, D, E... cards — click to open all racks inside */
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 flex-1 max-h-[268px] overflow-y-auto pr-0.5 content-start">
          {grouped.aisles.map((group) => (
            <button
              key={group.aisle}
              type="button"
              onClick={() => handleOpenAisle(group.aisle)}
              onMouseEnter={() => setHoveredAisle(group.aisle)}
              onFocus={() => setHoveredAisle(group.aisle)}
              onMouseLeave={() => setHoveredAisle(null)}
              title={`${group.aisle}: ${group.totalCount} racks · ${group.totalOutUnits.toLocaleString()} out · ${group.totalUnits.toLocaleString()} stock`}
              className="group text-left rounded-xl p-2.5 border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/80 hover:bg-white dark:bg-white/[0.03] dark:hover:bg-white/[0.07] hover:border-emerald-400/50 dark:hover:border-emerald-400/40 transition-all duration-200 cursor-pointer flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-9 h-9 rounded-lg border text-base font-mono font-extrabold flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${badgeToneClass(
                      group.groupActivityPct
                    )}`}
                  >
                    {group.aisle}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100 leading-tight">
                      {group.totalCount} {language === 'hi' ? 'रैक' : group.totalCount === 1 ? 'rack' : 'racks'}
                    </div>
                    <div
                      className={`text-[10px] font-mono font-semibold tabular-nums leading-tight mt-0.5 ${
                        group.groupActivityPct >= 70
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : group.groupActivityPct >= 35
                            ? 'text-blue-600 dark:text-blue-400'
                            : group.totalOutUnits > 0
                              ? 'text-orange-600 dark:text-orange-400'
                              : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {group.totalOutUnits.toLocaleString()} {language === 'hi' ? 'आउट' : 'out'}
                    </div>
                  </div>
                </div>
                <ChevronRight
                  className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-500 transition-transform duration-200 group-hover:translate-x-0.5 shrink-0"
                  aria-hidden="true"
                />
              </div>

              {/* Micro activity dots for racks inside */}
              <div className="flex items-center gap-1 flex-wrap min-h-[8px]">
                {group.items.slice(0, 10).map((item) => (
                  <span
                    key={item.id}
                    className={`w-2 h-2 rounded-[2px] ${dotColorClass(item.activityPct)}`}
                  />
                ))}
                {group.items.length > 10 && (
                  <span className="text-[9px] font-mono font-semibold text-slate-400 dark:text-slate-500 leading-none">
                    +{group.items.length - 10}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400 pt-0.5 border-t border-slate-200/60 dark:border-white/[0.06]">
                <span>{group.totalSkus} SKUs</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {group.totalUnits.toLocaleString()} u
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Activity Legend */}
      <div className="mt-4 pt-3 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-200 dark:bg-white/10" />
            {language === 'hi' ? '0 आउट' : 'No Out'}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-orange-500" />
            {language === 'hi' ? 'कम आउट' : 'Low Out'}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-blue-500" />
            {language === 'hi' ? 'मध्यम' : 'Medium'}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
            {language === 'hi' ? 'ज़्यादा आउट' : 'High Out'}
          </span>
        </div>
        {!activeAisle && grouped.aisles.length > 0 && (
          <span className="text-[10px] text-emerald-600/90 dark:text-emerald-400/90 font-medium">
            {language === 'hi' ? 'क्लिक करें → अंदर की रैक' : 'Tap A, B, C → open racks'}
          </span>
        )}
      </div>
    </section>
  );
}

interface TopMovingDonutChartProps {
  language: Language;
  parts: Part[];
  balances: StockBalance[];
  movements: Movement[];
  previewMode?: boolean;
}

const DONUT_COLORS = ['#2563eb', '#8b5cf6', '#f97316', '#06b6d4', '#10b981'];

const DEMO_CATEGORIES = [
  { label: 'Engine & Mechanical', labelHi: 'इंजन और मैकेनिकल', value: 13014, percent: 45.6 },
  { label: 'Electrical', labelHi: 'इलेक्ट्रिकल', value: 6336, percent: 22.2 },
  { label: 'Hydraulic', labelHi: 'हाइड्रोलिक', value: 4509, percent: 15.8 },
  { label: 'Pneumatic', labelHi: 'न्यूमैटिक', value: 2911, percent: 10.2 },
  { label: 'Hardware', labelHi: 'हार्डवेयर', value: 1770, percent: 6.2 },
];

export function TopMovingDonutChart({
  language,
  parts,
  balances,
  movements,
  previewMode = false,
}: TopMovingDonutChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const data = useMemo(() => {
    if (previewMode) {
      return {
        segments: DEMO_CATEGORIES.map((c, i) => ({
          label: language === 'hi' ? c.labelHi : c.label,
          value: c.value,
          percent: c.percent,
          color: DONUT_COLORS[i % DONUT_COLORS.length],
        })),
        grandTotal: 28540,
        usedOutbound: true,
        isSample: true,
      };
    }

    const categoryByPartId = new Map<string, string>();
    const fallbackLabel = language === 'hi' ? 'सामान्य' : 'General';
    for (const p of parts) {
      const cat = (p.category || '').trim() || fallbackLabel;
      categoryByPartId.set(p.id, cat);
    }

    const totals = new Map<string, number>();
    let usedOutbound = false;
    for (const m of movements) {
      if (m.type !== 'OUT') continue;
      const qty = Math.abs(Number(m.quantity) || 0);
      if (qty <= 0) continue;
      usedOutbound = true;
      const cat = categoryByPartId.get(m.partId) ?? fallbackLabel;
      totals.set(cat, (totals.get(cat) ?? 0) + qty);
    }

    if (!usedOutbound) {
      for (const b of balances) {
        const qty = Math.max(0, Number(b.currentBalance) || 0);
        if (qty <= 0) continue;
        const cat = categoryByPartId.get(b.partId) ?? fallbackLabel;
        totals.set(cat, (totals.get(cat) ?? 0) + qty);
      }
    }

    const sorted = Array.from(totals.entries()).sort((a, b) => b[1] - a[1]);
    const top4 = sorted.slice(0, 4);
    const otherSum = sorted.slice(4).reduce((sum, [, val]) => sum + val, 0);
    if (otherSum > 0) {
      top4.push([language === 'hi' ? 'अन्य' : 'Other', otherSum]);
    }

    const grandTotal = top4.reduce((sum, [, val]) => sum + val, 0);
    const segments = top4.map(([label, value], i) => ({
      label,
      value,
      percent: grandTotal > 0 ? (value / grandTotal) * 100 : 0,
      color: DONUT_COLORS[i % DONUT_COLORS.length],
    }));

    return { segments, grandTotal, usedOutbound, isSample: false };
  }, [language, parts, balances, movements, previewMode]);

  const size = 140;
  const stroke = 18;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  let cumulative = 0;
  const activeSeg = hoveredIdx !== null ? data.segments[hoveredIdx] : null;

  return (
    <section className="rs-surface rounded-2xl p-4 sm:p-5 flex flex-col min-w-0 dark:bg-slate-900/60 dark:backdrop-blur-xl dark:border-white/10">
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white tracking-tight">
            {language === 'hi' ? 'टॉप मूविंग प्रोडक्ट्स' : 'Top Moving Products'}
          </h2>
          {data.isSample && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-orange-500/12 text-orange-600 dark:text-orange-300 border border-orange-500/20">
              {language === 'hi' ? 'प्रीव्यू' : 'Preview'}
            </span>
          )}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          {data.usedOutbound
            ? language === 'hi'
              ? 'आउटबाउंड खपत का अनुपात'
              : 'Share by part category'
            : language === 'hi'
              ? 'वर्तमान स्टॉक का अनुपात'
              : 'Share of current stocked units'}
        </p>
      </div>

      {data.segments.length === 0 ? (
        <div className="flex-1 min-h-[180px] rounded-xl border border-dashed border-slate-200 dark:border-white/10 flex flex-col items-center justify-center text-center p-5 text-slate-500 dark:text-slate-400">
          <PieChart className="w-8 h-8 mb-2 opacity-40" aria-hidden="true" />
          <p className="text-xs">
            {language === 'hi'
              ? 'स्टॉक डेटा जुड़ने पर श्रेणी चार्ट दिखेगा।'
              : 'Category mix will appear once stock is recorded.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3.5 flex-1 justify-center">
          <div className="relative w-32 h-32 shrink-0" onMouseLeave={() => setHoveredIdx(null)}>
            <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90">
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth={stroke}
                className="text-slate-100 dark:text-white/[0.06]"
              />
              {data.segments.map((seg, i) => {
                const segLen = (seg.percent / 100) * circumference;
                const dashOffset = -cumulative;
                cumulative += segLen;
                const isHovered = hoveredIdx === i;
                return (
                  <circle
                    key={seg.label}
                    cx={size / 2}
                    cy={size / 2}
                    r={radius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth={isHovered ? stroke + 4 : stroke}
                    strokeDasharray={`${Math.max(1, segLen - 1.5)} ${circumference}`}
                    strokeDashoffset={dashOffset}
                    className="transition-all duration-300 cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(i)}
                  />
                );
              })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-2">
              <span className="text-sm sm:text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white leading-none">
                {activeSeg
                  ? `${activeSeg.percent.toFixed(1)}%`
                  : data.grandTotal.toLocaleString()}
              </span>
              <span className="text-[9px] text-slate-500 dark:text-slate-400 mt-1 truncate max-w-[78px]">
                {activeSeg
                  ? activeSeg.label
                  : language === 'hi'
                    ? 'कुल यूनिट्स'
                    : 'Total Units'}
              </span>
            </div>
          </div>

          <ul className="w-full space-y-1 text-xs">
            {data.segments.map((seg, i) => (
              <li
                key={seg.label}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className={`flex items-center justify-between gap-2 px-2 py-1 rounded-lg transition-colors duration-200 cursor-pointer ${
                  hoveredIdx === i ? 'bg-slate-100 dark:bg-white/[0.06]' : ''
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0 text-slate-700 dark:text-slate-300">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: seg.color }}
                  />
                  <span className="truncate text-[11px]">{seg.label}</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white shrink-0 text-[11px]">
                  {seg.percent.toFixed(1)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
