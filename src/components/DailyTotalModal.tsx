import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
  Table2,
  X,
} from 'lucide-react';
import { getIstDateOffsetIso } from '../lib/dateUtils.ts';
import type { Language, VehicleRegisterEntry } from '../types/rackstock.ts';

interface DailyTotalRow {
  iso: string;
  label: string;
  paid: number;
  amc: number;
  warranty: number;
  fms: number;
  grandTotal: number;
}

type SeriesKey = 'paid' | 'amc' | 'warranty' | 'fms' | 'grandTotal';
type ModalViewMode = 'both' | 'chart' | 'table';

const SERIES_META: Array<{
  key: SeriesKey;
  label: string;
  color: string;
  textClass: string;
}> = [
  {
    key: 'paid',
    label: 'SUM of PAID',
    color: '#2c5f6e',
    textClass: 'text-[#2c5f6e] dark:text-cyan-300',
  },
  {
    key: 'amc',
    label: 'SUM of AMC',
    color: '#f59e0b',
    textClass: 'text-amber-600 dark:text-amber-400',
  },
  {
    key: 'warranty',
    label: 'SUM of Warranty',
    color: '#991b1b',
    textClass: 'text-red-700 dark:text-red-400',
  },
  {
    key: 'fms',
    label: 'SUM of Fms',
    color: '#9333ea',
    textClass: 'text-purple-600 dark:text-purple-400',
  },
  {
    key: 'grandTotal',
    label: 'GRAND TOTAL',
    color: '#4caf50',
    textClass: 'text-emerald-700 dark:text-emerald-400',
  },
];

const MONTH_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_FULL_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTH_FULL_HI = [
  'जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून',
  'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर',
];

// Sample monthly dataset shown ONLY when live store has 0 records (previewMode)
const SAMPLE_DEC_2026: Array<[number, number, number, number]> = [
  [31716, 42909, 43278, 0],
  [33573, 9322, 0, 0],
  [11150, 14309, 0, 0],
  [10913, 0, 0, 0],
  [4371, 9572, 0, 0],
  [0, 2744, 0, 0],
  [18327, 1804, 21710, 0],
  [1887, 271, 0, 7784],
  [11523, 0, 0, 0],
  [46735, 31925, 0, 1976],
  [5498, 0, 0, 0],
  [73226, 0, 25562, 0],
  [30969, 7053, 14568, 3952],
  [1701, 7643, 1700, 0],
  [13160, 65200, 0, 0],
  [3748, 28925, 0, 3952],
  [5416, 705, 0, 0],
  [16505, 0, 11337, 7643],
  [20123, 0, 25562, 0],
  [70401, 0, 0, 0],
  [19075, 6782, 1172, 0],
  [81546, 8513, 0, 0],
  [19815, 57938, 0, 0],
  [10783, 1581, 0, 0],
  [50431, 435, 0, 0],
  [1841, 6135, 0, 0],
  [7379, 52680, 0, 0],
  [2300, 0, 37094, 1225],
  [26727, 11930, 0, 0],
  [1501, 936, 0, 0],
  [17800, 0, 46996, 0],
];

function formatMoney2(val: number): string {
  return Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatMoney0(val: number): string {
  return Math.round(Number(val || 0)).toLocaleString('en-IN');
}

function formatMonthLabel(monthKey: string, language: Language): string {
  const [yStr, mStr] = monthKey.split('-');
  const m = Number(mStr);
  if (!yStr || !m || m < 1 || m > 12) return monthKey;
  const names = language === 'hi' ? MONTH_FULL_HI : MONTH_FULL_EN;
  return `${names[m - 1]} ${yStr}`;
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const d = new Date(Number(yStr), Number(mStr) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function csvCell(val: string | number): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function computeNiceAxis(maxVal: number): { ceil: number; step: number; ticks: number[] } {
  if (maxVal <= 0) {
    return { ceil: 100000, step: 25000, ticks: [0, 25000, 50000, 75000, 100000] };
  }
  const targetSteps = 5;
  const rawStep = maxVal / targetSteps;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceNorm = 10;
  if (norm <= 1) niceNorm = 1;
  else if (norm <= 2) niceNorm = 2;
  else if (norm <= 2.5) niceNorm = 2.5;
  else if (norm <= 5) niceNorm = 5;
  const step = niceNorm * mag;
  const ceil = Math.ceil(maxVal / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= ceil + step * 0.001; t += step) {
    ticks.push(Math.round(t));
  }
  return { ceil, step, ticks };
}

interface DailyTotalModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: Language;
  vehicleEntries: VehicleRegisterEntry[];
  previewMode?: boolean;
}

export function DailyTotalModal({
  isOpen,
  onClose,
  language,
  vehicleEntries,
  previewMode = false,
}: DailyTotalModalProps) {
  const defaultMonth = useMemo(() => {
    if (previewMode) return '2026-12';
    // Prefer latest month that actually has entries, else current IST month
    let latest = '';
    for (const e of vehicleEntries) {
      const m = (e.date || e.createdAt || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m) && m > latest) latest = m;
    }
    return latest || getIstDateOffsetIso(0).slice(0, 7);
  }, [previewMode, vehicleEntries]);

  const [selectedMonth, setSelectedMonth] = useState<string>(defaultMonth);
  const [viewMode, setViewMode] = useState<ModalViewMode>('both');
  const [hiddenSeries, setHiddenSeries] = useState<Partial<Record<SeriesKey, boolean>>>({});
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Available months dropdown list
  const monthOptions = useMemo(() => {
    const set = new Set<string>();
    const current = getIstDateOffsetIso(0).slice(0, 7);
    set.add(current);
    set.add(shiftMonthKey(current, -1));
    set.add(selectedMonth);
    if (previewMode) {
      set.add('2026-12');
    } else {
      for (const e of vehicleEntries) {
        const m = (e.date || e.createdAt || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(m)) set.add(m);
      }
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [previewMode, selectedMonth, vehicleEntries]);

  const data = useMemo(() => {
    const [yStr, mStr] = selectedMonth.split('-');
    const year = Number(yStr);
    const monthIndex = Number(mStr) - 1;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const shortMon = MONTH_SHORT_EN[monthIndex] ?? mStr;

    const rows: DailyTotalRow[] = [];
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${yStr}-${mStr}-${String(day).padStart(2, '0')}`;
      rows.push({
        iso,
        label: `${day}-${shortMon}-${yStr}`,
        paid: 0,
        amc: 0,
        warranty: 0,
        fms: 0,
        grandTotal: 0,
      });
    }

    if (previewMode && selectedMonth === '2026-12') {
      SAMPLE_DEC_2026.forEach(([paid, amc, warranty, fms], idx) => {
        if (rows[idx]) {
          rows[idx].paid = paid;
          rows[idx].amc = amc;
          rows[idx].warranty = warranty;
          rows[idx].fms = fms;
          rows[idx].grandTotal = paid + amc + warranty + fms;
        }
      });
    } else if (!previewMode) {
      const byIso = new Map<string, DailyTotalRow>(rows.map((r) => [r.iso, r]));
      for (const entry of vehicleEntries) {
        const iso = (entry.date || entry.createdAt || '').slice(0, 10);
        const row = byIso.get(iso);
        if (!row) continue;
        const qty = Math.max(0, Number(entry.quantity) || 0);
        if (qty <= 0) continue;
        const paid = qty * Math.max(0, Number(entry.paidPrice) || 0);
        const amc = qty * Math.max(0, Number(entry.amcPrice) || 0);
        const warranty = qty * Math.max(0, Number(entry.warrantyPrice) || 0);
        const fms = qty * Math.max(0, Number(entry.fmsPrice) || 0);
        row.paid += paid;
        row.amc += amc;
        row.warranty += warranty;
        row.fms += fms;
        row.grandTotal += paid + amc + warranty + fms;
      }
    }

    const totals = rows.reduce(
      (acc, r) => ({
        paid: acc.paid + r.paid,
        amc: acc.amc + r.amc,
        warranty: acc.warranty + r.warranty,
        fms: acc.fms + r.fms,
        grandTotal: acc.grandTotal + r.grandTotal,
      }),
      { paid: 0, amc: 0, warranty: 0, fms: 0, grandTotal: 0 }
    );

    const activeSeries = SERIES_META.filter((s) => !hiddenSeries[s.key]);
    let maxVal = 0;
    for (const r of rows) {
      for (const s of activeSeries) {
        if (r[s.key] > maxVal) maxVal = r[s.key];
      }
    }

    return {
      rows,
      totals,
      axis: computeNiceAxis(maxVal),
      hasAnySales: totals.grandTotal > 0,
    };
  }, [hiddenSeries, previewMode, selectedMonth, vehicleEntries]);

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const toggleSeries = (key: SeriesKey) => {
    setHiddenSeries((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleExportCsv = () => {
    const header = [
      'DATE',
      'SUM of PAID',
      'SUM of AMC',
      'SUM of Warranty',
      'SUM of Fms',
      'GRAND TOTAL',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of data.rows) {
      lines.push(
        [
          r.label,
          r.paid.toFixed(2),
          r.amc.toFixed(2),
          r.warranty.toFixed(2),
          r.fms.toFixed(2),
          r.grandTotal.toFixed(2),
        ]
          .map(csvCell)
          .join(',')
      );
    }
    lines.push(
      [
        'Grand Total',
        data.totals.paid.toFixed(2),
        data.totals.amc.toFixed(2),
        data.totals.warranty.toFixed(2),
        data.totals.fms.toFixed(2),
        data.totals.grandTotal.toFixed(2),
      ]
        .map(csvCell)
        .join(',')
    );
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DAILY_TOTAL_${selectedMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const visibleSeries = SERIES_META.filter((s) => !hiddenSeries[s.key]);
  const todayIso = getIstDateOffsetIso(0);
  const { rows, totals, axis } = data;
  const chartHeight = 290;
  const padTop = 34;
  const padBottom = 64;
  const padLeft = 74;
  const padRight = 18;
  const groupW = 40;
  const plotW = rows.length * groupW;
  const chartWidth = padLeft + plotW + padRight;
  const plotH = chartHeight - padTop - padBottom;
  const barGap = 1.5;
  const barW = Math.max(3, Math.min(7, (groupW - 10 - barGap * (Math.max(1, visibleSeries.length) - 1)) / Math.max(1, visibleSeries.length)));
  const activeRow = hoveredIdx !== null ? rows[hoveredIdx] ?? null : null;

  const modalContent = (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-0 sm:p-4 bg-slate-950/75 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Daily Total Sales Report"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[1320px] h-[100dvh] sm:h-auto sm:max-h-[94vh] flex flex-col sm:rounded-2xl bg-white dark:bg-[#0d1321] border-0 sm:border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="px-4 sm:px-6 pt-[max(0.875rem,env(safe-area-inset-top))] pb-3.5 sm:py-3.5 bg-[#3f6f78] dark:bg-gradient-to-r dark:from-[#1f444d] dark:to-[#162638] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
              <Calendar className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-display font-bold tracking-wide uppercase">
                  DAILY TOTAL
                </h2>
                {previewMode && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-white/20 text-white">
                    {language === 'hi' ? 'प्रीव्यू' : 'Preview'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-white/80 truncate">
                {language === 'hi'
                  ? 'रोज़ाना PAID, AMC, Warranty, FMS और Grand Total रिपोर्ट + ग्राफ'
                  : 'Day-by-day PAID, AMC, Warranty, FMS & Grand Total sheet and chart'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Month Switcher */}
            <div className="inline-flex items-center rounded-lg bg-black/20 border border-white/15 p-0.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedMonth((m) => shiftMonthKey(m, -1));
                  setHoveredIdx(null);
                }}
                aria-label="Previous month"
                className="p-1.5 rounded-md hover:bg-white/15 transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <select
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setHoveredIdx(null);
                }}
                className="bg-transparent text-xs font-semibold px-2 py-1 focus:outline-none cursor-pointer text-white"
              >
                {monthOptions.map((m) => (
                  <option key={m} value={m} className="text-slate-900 bg-white">
                    {formatMonthLabel(m, language)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setSelectedMonth((m) => shiftMonthKey(m, 1));
                  setHoveredIdx(null);
                }}
                aria-label="Next month"
                className="p-1.5 rounded-md hover:bg-white/15 transition-colors"
              >
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {/* View Switcher */}
            <div className="inline-flex items-center rounded-lg bg-black/20 border border-white/15 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setViewMode('both')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                  viewMode === 'both' ? 'bg-white text-[#2c5f6e]' : 'text-white/85 hover:bg-white/10'
                }`}
              >
                <Layers className="w-3 h-3" aria-hidden="true" />
                <span className="hidden sm:inline">{language === 'hi' ? 'दोनों' : 'Both'}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('chart')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                  viewMode === 'chart' ? 'bg-white text-[#2c5f6e]' : 'text-white/85 hover:bg-white/10'
                }`}
              >
                <BarChart3 className="w-3 h-3" aria-hidden="true" />
                <span className="hidden sm:inline">{language === 'hi' ? 'ग्राफ' : 'Graph'}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                  viewMode === 'table' ? 'bg-white text-[#2c5f6e]' : 'text-white/85 hover:bg-white/10'
                }`}
              >
                <Table2 className="w-3 h-3" aria-hidden="true" />
                <span className="hidden sm:inline">{language === 'hi' ? 'शीट' : 'Sheet'}</span>
              </button>
            </div>

            {/* CSV Export */}
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/20 text-xs font-semibold transition-colors"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">CSV</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Daily Total"
              className="p-1.5 rounded-lg hover:bg-white/20 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-5 bg-slate-50 dark:bg-[#0b0f19]">
          {/* Compact Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {SERIES_META.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => toggleSeries(s.key)}
                className={`rounded-xl px-3 py-2 text-left border transition-all cursor-pointer ${
                  s.key === 'grandTotal' ? 'col-span-2 sm:col-span-1' : ''
                } ${
                  hiddenSeries[s.key]
                    ? 'opacity-40 bg-slate-100 dark:bg-white/[0.02] border-slate-200 dark:border-white/5'
                    : 'bg-white dark:bg-slate-900/70 border-slate-200/80 dark:border-white/10 shadow-sm'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <span
                    className="w-2.5 h-2.5 rounded-[2px] shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.label}
                </span>
                <p className={`mt-1 text-sm sm:text-[15px] font-mono font-bold tabular-nums ${s.textClass}`}>
                  ₹{formatMoney2(totals[s.key])}
                </p>
              </button>
            ))}
          </div>

          {/* Clustered Bar Chart (matches attached graph layout) */}
          {(viewMode === 'both' || viewMode === 'chart') && (
            <div className="rounded-2xl bg-white dark:bg-slate-900/70 border border-slate-200/80 dark:border-white/10 p-3 sm:p-4 shadow-sm">
              {/* Top Legend */}
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 mb-2 text-[11px]">
                {SERIES_META.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => toggleSeries(s.key)}
                    className={`inline-flex items-center gap-1.5 font-semibold transition-opacity cursor-pointer ${
                      hiddenSeries[s.key]
                        ? 'opacity-35 line-through text-slate-400'
                        : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-[2px] shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>

              {/* Active Hover Readout Strip */}
              <div className="mb-2 min-h-[28px] px-3 py-1 rounded-lg bg-slate-100/90 dark:bg-slate-950/60 border border-slate-200/70 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                {activeRow ? (
                  <>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {activeRow.label}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span className="text-[#2c5f6e] dark:text-cyan-300">
                        Paid: <strong>{formatMoney2(activeRow.paid)}</strong>
                      </span>
                      <span className="text-amber-600 dark:text-amber-400">
                        AMC: <strong>{formatMoney2(activeRow.amc)}</strong>
                      </span>
                      <span className="text-red-700 dark:text-red-400">
                        Warranty: <strong>{formatMoney2(activeRow.warranty)}</strong>
                      </span>
                      <span className="text-purple-600 dark:text-purple-400">
                        Fms: <strong>{formatMoney2(activeRow.fms)}</strong>
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                        Total: {formatMoney2(activeRow.grandTotal)}
                      </span>
                    </div>
                  </>
                ) : (
                  <span className="font-sans text-slate-500 dark:text-slate-400">
                    {language === 'hi'
                      ? 'किसी भी तारीख की बार पर होवर करें'
                      : 'Hover any date bar cluster to inspect Paid, AMC, Warranty, FMS & Grand Total'}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto pb-1">
                <svg
                  viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                  style={{ minWidth: `${Math.max(760, chartWidth * 0.85)}px` }}
                  className="w-full h-auto block"
                  role="img"
                  aria-label="Daily Total clustered bar chart"
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  {/* Y-axis horizontal gridlines & labels */}
                  {axis.ticks.map((tick) => {
                    const y = padTop + plotH - (tick / axis.ceil) * plotH;
                    return (
                      <g key={tick}>
                        <line
                          x1={padLeft}
                          y1={y}
                          x2={chartWidth - padRight}
                          y2={y}
                          stroke="currentColor"
                          className={
                            tick === 0
                              ? 'text-slate-400 dark:text-white/25'
                              : 'text-slate-200 dark:text-white/10'
                          }
                          strokeWidth={tick === 0 ? 1.2 : 1}
                        />
                        <text
                          x={padLeft - 8}
                          y={y + 3.5}
                          textAnchor="end"
                          className="text-[9.5px] font-mono fill-slate-500 dark:fill-slate-400"
                        >
                          {formatMoney2(tick)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Daily Clustered Bars */}
                  {rows.map((row, idx) => {
                    const groupX = padLeft + idx * groupW;
                    const totalClusterW =
                      visibleSeries.length * barW +
                      Math.max(0, visibleSeries.length - 1) * barGap;
                    const startX = groupX + (groupW - totalClusterW) / 2;
                    const isHovered = hoveredIdx === idx;
                    const isToday = row.iso === todayIso;
                    const grandBarTop =
                      padTop + plotH - (row.grandTotal / axis.ceil) * plotH;

                    return (
                      <g
                        key={row.iso}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={groupX}
                          y={padTop}
                          width={groupW}
                          height={plotH + padBottom}
                          fill={
                            isHovered
                              ? 'rgba(59,130,246,0.09)'
                              : isToday
                                ? 'rgba(16,185,129,0.06)'
                                : 'transparent'
                          }
                        />

                        {visibleSeries.map((s, sIdx) => {
                          const val = row[s.key];
                          if (val <= 0) return null;
                          const bh = Math.max(2, (val / axis.ceil) * plotH);
                          const bx = startX + sIdx * (barW + barGap);
                          const by = padTop + plotH - bh;
                          return (
                            <rect
                              key={s.key}
                              x={bx}
                              y={by}
                              width={barW}
                              height={bh}
                              rx={1.5}
                              fill={s.color}
                              opacity={isHovered ? 1 : 0.92}
                            />
                          );
                        })}

                        {/* Grand Total label above cluster */}
                        {row.grandTotal > 0 && (
                          <text
                            x={groupX + groupW / 2}
                            y={Math.max(12, grandBarTop - 6)}
                            textAnchor="middle"
                            className={`text-[9px] font-mono font-bold tabular-nums ${
                              isHovered
                                ? 'fill-emerald-600 dark:fill-emerald-400'
                                : 'fill-slate-800 dark:fill-slate-100'
                            }`}
                          >
                            {formatMoney0(row.grandTotal)}
                          </text>
                        )}

                        {/* Rotated Date Label */}
                        <text
                          x={groupX + groupW / 2}
                          y={padTop + plotH + 10}
                          textAnchor="end"
                          transform={`rotate(-42 ${groupX + groupW / 2} ${padTop + plotH + 10})`}
                          className={`text-[9px] font-mono ${
                            isHovered || isToday
                              ? 'fill-slate-900 dark:fill-white font-bold'
                              : 'fill-slate-600 dark:fill-slate-400'
                          }`}
                        >
                          {row.label}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          )}

          {/* Spreadsheet-style DAILY TOTAL Table (matches attached table layout) */}
          {(viewMode === 'both' || viewMode === 'table') && (
            <div className="rounded-2xl overflow-hidden border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-900/70 shadow-sm">
              <div className="px-4 py-2 bg-[#4a7c85] dark:bg-[#1f444d] text-white text-center font-display font-bold tracking-wider uppercase text-sm">
                DAILY TOTAL — {formatMonthLabel(selectedMonth, language)}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse font-mono tabular-nums">
                  <thead className="bg-[#1e3d3b] dark:bg-slate-950 text-white text-[11px]">
                    <tr>
                      <th className="sticky left-0 z-10 bg-[#1e3d3b] dark:bg-slate-950 py-2 px-3 text-left italic font-semibold border-r border-white/15 whitespace-nowrap">
                        DATE
                      </th>
                      <th className="py-2 px-3 text-right font-semibold border-r border-white/15 whitespace-nowrap">
                        SUM of PAID
                      </th>
                      <th className="py-2 px-3 text-right font-semibold border-r border-white/15 whitespace-nowrap">
                        SUM of AMC.
                      </th>
                      <th className="py-2 px-3 text-right font-semibold border-r border-white/15 whitespace-nowrap">
                        SUM of Warranty.
                      </th>
                      <th className="py-2 px-3 text-right font-semibold border-r border-white/15 whitespace-nowrap">
                        SUM of Fms.
                      </th>
                      <th className="py-2 px-3 text-right font-bold whitespace-nowrap">
                        GRAND TOTAL
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, idx) => {
                      const isToday = r.iso === todayIso;
                      const isLast = idx === rows.length - 1;
                      return (
                        <tr
                          key={r.iso}
                          onMouseEnter={() => setHoveredIdx(idx)}
                          onMouseLeave={() => setHoveredIdx(null)}
                          className={`border-b border-slate-200 dark:border-white/[0.07] transition-colors ${
                            hoveredIdx === idx
                              ? 'bg-blue-50 dark:bg-blue-500/15'
                              : isToday
                                ? 'bg-emerald-50/70 dark:bg-emerald-500/10'
                                : idx % 2 === 1
                                  ? 'bg-slate-50/60 dark:bg-white/[0.02]'
                                  : ''
                          }`}
                        >
                          <td
                            className={`sticky left-0 z-[1] py-1.5 px-3 font-bold border-r border-slate-200 dark:border-white/[0.08] whitespace-nowrap text-slate-900 dark:text-slate-100 ${
                              hoveredIdx === idx
                                ? 'bg-blue-50 dark:bg-[#14223a]'
                                : isToday
                                  ? 'bg-emerald-50 dark:bg-[#102423]'
                                  : idx % 2 === 1
                                    ? 'bg-slate-50 dark:bg-[#141a2a]'
                                    : 'bg-white dark:bg-[#0f172a]'
                            } ${isLast ? 'font-extrabold' : ''}`}
                          >
                            {r.label}
                          </td>
                          <td
                            className={`py-1.5 px-3 text-right border-r border-slate-200 dark:border-white/[0.08] whitespace-nowrap ${
                              r.paid > 0
                                ? 'text-slate-800 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatMoney2(r.paid)}
                          </td>
                          <td
                            className={`py-1.5 px-3 text-right border-r border-slate-200 dark:border-white/[0.08] whitespace-nowrap ${
                              r.amc > 0
                                ? 'text-slate-800 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatMoney2(r.amc)}
                          </td>
                          <td
                            className={`py-1.5 px-3 text-right border-r border-slate-200 dark:border-white/[0.08] whitespace-nowrap ${
                              r.warranty > 0
                                ? 'text-slate-800 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatMoney2(r.warranty)}
                          </td>
                          <td
                            className={`py-1.5 px-3 text-right border-r border-slate-200 dark:border-white/[0.08] whitespace-nowrap ${
                              r.fms > 0
                                ? 'text-slate-800 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatMoney2(r.fms)}
                          </td>
                          <td className="py-1.5 px-3 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                            {formatMoney2(r.grandTotal)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-[#b8cbc3] dark:bg-[#1a3330] text-slate-900 dark:text-emerald-100 font-bold border-t-2 border-slate-400 dark:border-emerald-500/40">
                    <tr>
                      <td className="sticky left-0 z-[1] bg-[#b8cbc3] dark:bg-[#1a3330] py-2 px-3 font-sans border-r border-slate-400/50 dark:border-white/15 whitespace-nowrap">
                        Grand Total
                      </td>
                      <td className="py-2 px-3 text-right border-r border-slate-400/50 dark:border-white/15 whitespace-nowrap">
                        {formatMoney2(totals.paid)}
                      </td>
                      <td className="py-2 px-3 text-right border-r border-slate-400/50 dark:border-white/15 whitespace-nowrap">
                        {formatMoney2(totals.amc)}
                      </td>
                      <td className="py-2 px-3 text-right border-r border-slate-400/50 dark:border-white/15 whitespace-nowrap">
                        {formatMoney2(totals.warranty)}
                      </td>
                      <td className="py-2 px-3 text-right border-r border-slate-400/50 dark:border-white/15 whitespace-nowrap">
                        {formatMoney2(totals.fms)}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-950 dark:text-white whitespace-nowrap">
                        {formatMoney2(totals.grandTotal)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {!data.hasAnySales && !previewMode && (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-1">
              {language === 'hi'
                ? 'इस महीने में कोई बिक्री दर्ज नहीं है — महीना बदलें या Vehicle Register में एंट्री जोड़ें।'
                : 'No sales recorded for this month — switch months above or add entries in Vehicle Register.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
