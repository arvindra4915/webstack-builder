import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Droplets,
  FileSpreadsheet,
  History,
  Lock,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  deleteLubricantDrumFromIdb,
  readLubricantDrumsFromIdb,
  saveLubricantDrumToIdb,
} from '../lib/indexedDbStorage.ts';
import {
  LUBRICANT_GRADE_PRESETS,
  PACK_CAPACITY_PRESETS,
  QUICK_DISPENSE_STEPS,
  closeDrumWithReconciliation,
  collectMonthlyDispenseLogs,
  computeDrumMetrics,
  createLubricantDrumRecord,
  dispenseFromDrum,
  exportLubricantAuditToExcel,
  getDisplayOilGrade,
  previewDrumClosingVariance,
  roundLubricantQty,
  suggestContainerId,
} from '../lib/lubricantUtils.ts';
import type {
  Language,
  LubricantDrum,
  LubricantUnitLabel,
  Part,
  Rack,
  UserProfile,
} from '../types/rackstock.ts';

type LubricantTab = 'ACTIVE' | 'CLOSED' | 'LOGS';

interface LubricantsViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  organizationId: string;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  canOperate: boolean;
  onShowToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onDrumsChanged?: (meta: { total: number; lowLevel: number }) => void;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function currentMonthIso(): string {
  return new Date().toISOString().slice(0, 7);
}

export function LubricantsView({
  t,
  language = 'en',
  organizationId,
  currentUser,
  parts,
  racks,
  canOperate,
  onShowToast,
  onDrumsChanged,
}: LubricantsViewProps) {
  const [drums, setDrums] = useState<LubricantDrum[]>([]);
  const [activeTab, setActiveTab] = useState<LubricantTab>('ACTIVE');
  const [searchQuery, setSearchQuery] = useState('');
  const [monthFilter, setMonthFilter] = useState<string>(() => currentMonthIso());
  const [saving, setSaving] = useState(false);

  // Open / Register Drum Modal State
  const [openModalVisible, setOpenModalVisible] = useState(false);
  const [oilGrade, setOilGrade] = useState<string>(LUBRICANT_GRADE_PRESETS[0].value);
  const [containerId, setContainerId] = useState('');
  const [partNumberInput, setPartNumberInput] = useState('');
  const [capacityInput, setCapacityInput] = useState('210');
  const [unitLabel, setUnitLabel] = useState<LubricantUnitLabel>('L');
  const [rackLocation, setRackLocation] = useState('OIL-BAY-1');
  const [openedDate, setOpenedDate] = useState(() => todayIso());
  const [unitRateInput, setUnitRateInput] = useState('0');
  const [openFormError, setOpenFormError] = useState<string | null>(null);

  // Dispense Loose-Litre Modal State
  const [dispenseTarget, setDispenseTarget] = useState<LubricantDrum | null>(null);
  const [dispenseQtyInput, setDispenseQtyInput] = useState('1');
  const [dispenseDate, setDispenseDate] = useState(() => todayIso());
  const [vehicleOrJobCard, setVehicleOrJobCard] = useState('');
  const [technicianRemarks, setTechnicianRemarks] = useState('');
  const [dispenseError, setDispenseError] = useState<string | null>(null);

  // Close / Empty Drum Reconciliation Modal State
  const [closeTarget, setCloseTarget] = useState<LubricantDrum | null>(null);
  const [actualLeftoverInput, setActualLeftoverInput] = useState('0');
  const [closingRemarks, setClosingRemarks] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);

  // Inline Delete Confirmation State
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const notifyParentCounts = (list: readonly LubricantDrum[]) => {
    const lowLevel = list.filter((d) => computeDrumMetrics(d).isLowLevel).length;
    onDrumsChanged?.({ total: list.length, lowLevel });
  };

  useEffect(() => {
    let cancelled = false;
    if (!organizationId || organizationId.trim().length < 3) {
      setDrums([]);
      return;
    }
    void readLubricantDrumsFromIdb(organizationId).then((list) => {
      if (cancelled) return;
      setDrums(list);
      notifyParentCounts(list);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);

  const unitText = (unit: LubricantUnitLabel) =>
    unit === 'Kg' ? t('lubUnitKg') : t('lubUnitLitre');

  const activeDrums = useMemo(
    () => drums.filter((d) => d.status === 'ACTIVE'),
    [drums]
  );

  const closedDrums = useMemo(
    () => drums.filter((d) => d.status === 'CLOSED'),
    [drums]
  );

  const filteredDrums = useMemo(() => {
    const source = activeTab === 'CLOSED' ? closedDrums : activeDrums;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return source;
    return source.filter((d) => {
      const displayGrade = getDisplayOilGrade(d.oilGrade, language).toLowerCase();
      return (
        d.containerId.toLowerCase().includes(q) ||
        d.oilGrade.toLowerCase().includes(q) ||
        displayGrade.includes(q) ||
        d.partNumber.toLowerCase().includes(q) ||
        d.rackLocation.toLowerCase().includes(q)
      );
    });
  }, [activeTab, activeDrums, closedDrums, searchQuery, language]);

  const monthlyLogs = useMemo(() => {
    const logs = collectMonthlyDispenseLogs(drums, monthFilter);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((l) => {
      const displayGrade = getDisplayOilGrade(l.oilGrade, language).toLowerCase();
      return (
        l.containerId.toLowerCase().includes(q) ||
        l.oilGrade.toLowerCase().includes(q) ||
        displayGrade.includes(q) ||
        l.partNumber.toLowerCase().includes(q) ||
        l.rackLocation.toLowerCase().includes(q) ||
        l.vehicleOrJobCard.toLowerCase().includes(q) ||
        l.technicianRemarks.toLowerCase().includes(q)
      );
    });
  }, [drums, monthFilter, searchQuery, language]);

  const kpiStats = useMemo(() => {
    let lowCount = 0;
    let totalRemainingBulk = 0;
    for (const d of activeDrums) {
      const m = computeDrumMetrics(d);
      if (m.isLowLevel) lowCount += 1;
      totalRemainingBulk += m.displayRemainingLitres;
    }

    const periodLogs = collectMonthlyDispenseLogs(drums, monthFilter);
    const issuedPeriodQty = roundLubricantQty(
      periodLogs.reduce((acc, l) => acc + l.quantityLitres, 0)
    );
    const issuedPeriodValue = roundLubricantQty(
      periodLogs.reduce((acc, l) => acc + l.totalValue, 0)
    );

    const netVariance = roundLubricantQty(
      closedDrums.reduce((acc, d) => acc + (d.varianceLitres ?? 0), 0)
    );

    return {
      activeCount: activeDrums.length,
      lowCount,
      totalRemainingBulk: roundLubricantQty(totalRemainingBulk),
      issuedPeriodQty,
      issuedPeriodValue,
      closedCount: closedDrums.length,
      netVariance,
    };
  }, [activeDrums, closedDrums, drums, monthFilter]);

  const matchedMasterPart = useMemo(() => {
    const clean = partNumberInput.trim().toUpperCase();
    if (!clean) return null;
    return parts.find((p) => p.partNumber.toUpperCase() === clean) ?? null;
  }, [partNumberInput, parts]);

  const partSuggestions = useMemo(() => {
    const q = partNumberInput.trim().toLowerCase();
    if (!q || matchedMasterPart) return [];
    return parts
      .filter(
        (p) =>
          p.partNumber.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [partNumberInput, parts, matchedMasterPart]);

  const handleOpenCreateModal = () => {
    const defaultPreset = LUBRICANT_GRADE_PRESETS[0];
    setOilGrade(defaultPreset.value);
    setUnitLabel(defaultPreset.defaultUnit);
    setContainerId(suggestContainerId(defaultPreset.value, drums));
    setPartNumberInput('');
    setCapacityInput('210');
    setRackLocation('OIL-BAY-1');
    setOpenedDate(todayIso());
    setUnitRateInput('0');
    setOpenFormError(null);
    setOpenModalVisible(true);
  };

  const handleSubmitOpenDrum = async (e: FormEvent) => {
    e.preventDefault();
    setOpenFormError(null);

    const cleanContainer = containerId.trim().toUpperCase();
    const cap = Number(capacityInput);
    const rate = Number(unitRateInput) || 0;

    if (!Number.isFinite(cap) || cap <= 0) {
      setOpenFormError(t('lubErrInvalidCapacity'));
      return;
    }

    if (
      activeDrums.some(
        (d) => d.containerId.trim().toUpperCase() === cleanContainer
      )
    ) {
      setOpenFormError(t('lubErrDuplicateContainer'));
      return;
    }

    setSaving(true);
    try {
      const record = createLubricantDrumRecord({
        organizationId,
        oilGrade,
        partNumber: partNumberInput.trim(),
        partId: matchedMasterPart?.id,
        containerId: cleanContainer,
        capacityLitres: cap,
        unitLabel,
        rackLocation,
        openedDate,
        unitRate: rate,
        createdBy: currentUser.displayName || currentUser.email,
      });

      const updated = await saveLubricantDrumToIdb(organizationId, record);
      setDrums(updated);
      notifyParentCounts(updated);
      setOpenModalVisible(false);
      setActiveTab('ACTIVE');
      onShowToast?.(`${t('lubToastDrumOpened')} ${record.containerId}`, 'success');
    } catch (err) {
      setOpenFormError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const openDispenseModal = (drum: LubricantDrum) => {
    const metrics = computeDrumMetrics(drum);
    setDispenseTarget(drum);
    setDispenseQtyInput(metrics.displayRemainingLitres >= 1 ? '1' : String(metrics.displayRemainingLitres || '0.5'));
    setDispenseDate(todayIso());
    setVehicleOrJobCard('');
    setTechnicianRemarks('');
    setDispenseError(null);
  };

  const handleQuickAddDispenseQty = (step: number) => {
    if (!dispenseTarget) return;
    const metrics = computeDrumMetrics(dispenseTarget);
    const current = Number(dispenseQtyInput);
    const base = Number.isFinite(current) && current > 0 ? current : 0;
    const next = Math.min(
      metrics.displayRemainingLitres,
      roundLubricantQty(base + step)
    );
    setDispenseQtyInput(String(next));
    setDispenseError(null);
  };

  const handleSubmitDispense = async (e: FormEvent) => {
    e.preventDefault();
    if (!dispenseTarget) return;
    setDispenseError(null);

    const qty = roundLubricantQty(Number(dispenseQtyInput));
    const metrics = computeDrumMetrics(dispenseTarget);

    if (!Number.isFinite(qty) || qty <= 0) {
      setDispenseError(t('lubErrInvalidDispenseQty'));
      return;
    }
    if (qty > metrics.displayRemainingLitres + 0.001) {
      setDispenseError(t('lubErrExceedsRemaining'));
      return;
    }
    if (!vehicleOrJobCard.trim()) {
      setDispenseError(t('lubErrVehicleRequired'));
      return;
    }

    setSaving(true);
    try {
      const updatedDrum = dispenseFromDrum(dispenseTarget, {
        quantityLitres: qty,
        date: dispenseDate,
        vehicleOrJobCard,
        technicianRemarks,
        issuedBy: currentUser.displayName || currentUser.email,
      });

      const updatedList = await saveLubricantDrumToIdb(organizationId, updatedDrum);
      setDrums(updatedList);
      notifyParentCounts(updatedList);
      setDispenseTarget(null);
      onShowToast?.(
        `${t('lubToastDispensed')} ${qty} ${unitText(updatedDrum.unitLabel)} (${updatedDrum.containerId})`,
        'success'
      );
    } catch (err) {
      setDispenseError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const openCloseDrumModal = (drum: LubricantDrum) => {
    setCloseTarget(drum);
    setActualLeftoverInput('0');
    setClosingRemarks('');
    setCloseError(null);
  };

  const closePreview = useMemo(() => {
    if (!closeTarget) return null;
    return previewDrumClosingVariance(
      closeTarget,
      Math.max(0, Number(actualLeftoverInput) || 0)
    );
  }, [closeTarget, actualLeftoverInput]);

  const handleSubmitCloseDrum = async (e: FormEvent) => {
    e.preventDefault();
    if (!closeTarget) return;
    setCloseError(null);

    const leftover = Math.max(0, Number(actualLeftoverInput) || 0);
    setSaving(true);
    try {
      const closedDrum = closeDrumWithReconciliation(closeTarget, {
        actualLeftoverLitres: leftover,
        closingRemarks,
        closedBy: currentUser.displayName || currentUser.email,
        closedDate: todayIso(),
      });

      const updatedList = await saveLubricantDrumToIdb(organizationId, closedDrum);
      setDrums(updatedList);
      notifyParentCounts(updatedList);
      setCloseTarget(null);
      onShowToast?.(`${t('lubToastDrumClosed')} ${closedDrum.containerId}`, 'success');
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDrum = async (drumId: string) => {
    const updatedList = await deleteLubricantDrumFromIdb(organizationId, drumId);
    setDrums(updatedList);
    notifyParentCounts(updatedList);
    setConfirmDeleteId(null);
    onShowToast?.(t('lubToastDrumDeleted'), 'info');
  };

  const handleExportExcel = () => {
    if (drums.length === 0) {
      onShowToast?.(t('lubToastNoExportData'), 'info');
      return;
    }
    const filename = exportLubricantAuditToExcel({
      drums,
      monthFilter,
      language,
      exportDate: todayIso(),
    });
    onShowToast?.(`${t('lubToastExcelExported')} ${filename}`, 'success');
  };

  const varianceBadgeLabel = (status?: LubricantDrum['varianceStatus']) => {
    if (status === 'SHORT') return t('lubVarianceShort');
    if (status === 'EXCESS') return t('lubVarianceExcess');
    return t('lubVarianceMatched');
  };

  const formatVarianceSigned = (val: number, unit: LubricantUnitLabel) => {
    const u = unitText(unit);
    if (val > 0) return `+${val.toFixed(2)} ${u}`;
    if (val < 0) return `${val.toFixed(2)} ${u}`;
    return `0.00 ${u}`;
  };

  const localeStr = language === 'hi' ? 'hi-IN' : 'en-IN';

  return (
    <div className="w-full space-y-6">
      {/* Header & Top Action Bar */}
      <div className="rs-reveal flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('lubTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('lubSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={drums.length === 0}
            onClick={handleExportExcel}
            className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            <span>{t('lubExportExcelBtn')}</span>
          </button>

          {canOperate && (
            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{t('lubOpenDrumBtn')}</span>
            </button>
          )}
        </div>
      </div>

      {!canOperate && (
        <div className="rs-reveal rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-4 py-3 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>{t('lubReadOnlyNotice')}</span>
        </div>
      )}

      {/* 4-Column Single-Elevation KPI Strip */}
      <section className="rs-reveal rs-stagger-1 rs-surface rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('lubKpiActiveDrums')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {kpiStats.activeCount}
          </p>
          {kpiStats.lowCount > 0 && (
            <p className="mt-1 text-xs font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {kpiStats.lowCount} {t('lubLowLevelCountSuffix')}
            </p>
          )}
        </div>

        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('lubKpiRemainingBulk')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
            {kpiStats.totalRemainingBulk.toLocaleString(localeStr)} {t('lubUnitLitre')}
          </p>
        </div>

        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('lubKpiIssuedMonth')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpiStats.issuedPeriodQty.toLocaleString(localeStr)} {t('lubUnitLitre')}
          </p>
          {kpiStats.issuedPeriodValue > 0 && (
            <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              ₹{kpiStats.issuedPeriodValue.toLocaleString(localeStr, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          )}
        </div>

        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('lubKpiClosedAudited')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {kpiStats.closedCount}
          </p>
          {kpiStats.closedCount > 0 && (
            <p
              className={`mt-1 text-xs font-mono tabular-nums ${
                kpiStats.netVariance < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : kpiStats.netVariance > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {t('lubNetVariancePrefix')} {formatVarianceSigned(kpiStats.netVariance, 'L')}
            </p>
          )}
        </div>
      </section>

      {/* Tabs, Search & Month Filter Bar */}
      <section className="rs-reveal rs-stagger-2 rs-surface rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div
            role="tablist"
            className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
          >
            {(
              [
                { id: 'ACTIVE', label: `${t('lubTabActive')} (${activeDrums.length})` },
                { id: 'CLOSED', label: `${t('lubTabClosed')} (${closedDrums.length})` },
                { id: 'LOGS', label: `${t('lubTabLogs')} (${monthlyLogs.length})` },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-md text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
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

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              aria-label={t('lubMonthFilterAria')}
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="rs-input min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-mono"
            />
            <button
              type="button"
              onClick={() => setMonthFilter(monthFilter ? '' : currentMonthIso())}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all duration-150 ${
                monthFilter === ''
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {t('lubAllMonthsBtn')}
            </button>
          </div>
        </div>

        <div className="relative w-full">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('lubSearchPlaceholder')}
            className="rs-input w-full min-h-[42px] pl-10 pr-4 py-2 rounded-lg text-sm"
          />
        </div>
      </section>

      {/* Tab 1 & 2: Active or Closed Drums Grid */}
      {(activeTab === 'ACTIVE' || activeTab === 'CLOSED') && (
        <section className="rs-reveal rs-stagger-3 w-full">
          {filteredDrums.length === 0 ? (
            <div className="rs-surface rounded-xl p-10 text-center space-y-3">
              <Droplets className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-700 stroke-1" />
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {activeTab === 'ACTIVE' ? t('lubEmptyActiveDrums') : t('lubEmptyClosedDrums')}
              </p>
              {activeTab === 'ACTIVE' && canOperate && (
                <button
                  type="button"
                  onClick={handleOpenCreateModal}
                  className="rs-btn-primary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{t('lubOpenDrumBtn')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 w-full">
              {filteredDrums.map((drum) => {
                const metrics = computeDrumMetrics(drum);
                const u = unitText(drum.unitLabel || 'L');
                const barFillClass =
                  drum.status === 'CLOSED'
                    ? 'bg-slate-400 dark:bg-slate-600'
                    : metrics.remainingPercent < 15
                      ? 'bg-rose-600'
                      : metrics.remainingPercent < 30
                        ? 'bg-amber-500'
                        : 'bg-blue-700 dark:bg-blue-500';

                return (
                  <article
                    key={drum.id}
                    className="rs-surface rounded-xl p-5 space-y-4 transition-all duration-150 ease-out"
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-blue-700 dark:text-blue-400">
                            {drum.containerId}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              drum.status === 'ACTIVE'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                                : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {drum.status === 'ACTIVE'
                              ? t('lubActiveDrumBadge')
                              : t('lubClosedDrumBadge')}
                          </span>
                          {metrics.isLowLevel && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              {t('lubLowLevelBadge')}
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                          {getDisplayOilGrade(drum.oilGrade, language)}
                        </h3>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                          <span>
                            {t('lubBayLocationLabel')}: <strong className="text-slate-700 dark:text-slate-300">{drum.rackLocation}</strong>
                          </span>
                          {drum.partNumber && (
                            <span>
                              {t('lubPartLinkedLabel')}: <strong className="text-slate-700 dark:text-slate-300">{drum.partNumber}</strong>
                            </span>
                          )}
                          <span>
                            {t('lubOpenedDateLabel')}: {drum.openedDate}
                          </span>
                          {drum.unitRate > 0 && (
                            <span>
                              {t('lubUnitRateLabel')}: ₹{drum.unitRate.toFixed(2)}/{u}
                            </span>
                          )}
                        </div>
                      </div>

                      {canOperate && (
                        <div className="shrink-0">
                          {confirmDeleteId === drum.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleDeleteDrum(drum.id)}
                                className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                              >
                                {t('confirm')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs"
                              >
                                {t('cancel')}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(drum.id)}
                              aria-label={t('delete')}
                              title={t('delete')}
                              className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Visual Progress Bar & Litre Readout */}
                    <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('lubCapacityLabel')}
                          </p>
                          <p className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {metrics.capacityLitres.toFixed(2)} {u}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('lubIssuedLabel')}
                          </p>
                          <p className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {metrics.totalIssuedLitres.toFixed(2)} {u}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('lubRemainingLabel')}
                          </p>
                          <p
                            className={`font-mono font-bold tabular-nums ${
                              metrics.isLowLevel
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-blue-700 dark:text-blue-400'
                            }`}
                          >
                            {metrics.displayRemainingLitres.toFixed(2)} {u} ({metrics.remainingPercent.toFixed(0)}%)
                          </p>
                        </div>
                      </div>

                      <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${barFillClass}`}
                          style={{ width: `${Math.max(0, Math.min(100, metrics.remainingPercent))}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        <span>
                          {(drum.dispenseLogs ?? []).length} {t('lubPoursCountSuffix')}
                        </span>
                        {drum.dispenseLogs?.[0] && (
                          <span className="truncate max-w-[65%]">
                            {drum.dispenseLogs[0].date} · {drum.dispenseLogs[0].vehicleOrJobCard} ({drum.dispenseLogs[0].quantityLitres} {u})
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Closed Drum Variance Summary */}
                    {drum.status === 'CLOSED' && (
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="space-y-0.5">
                          <p className="text-slate-500 dark:text-slate-400 font-mono">
                            {t('lubClosedDateLabel')}: {drum.closedDate ?? '—'} ·{' '}
                            {t('lubActualLeftoverLabel')}: {(drum.actualLeftoverLitres ?? 0).toFixed(2)} {u}
                          </p>
                          {drum.closingRemarks && (
                            <p className="text-slate-600 dark:text-slate-300">
                              {drum.closingRemarks}
                            </p>
                          )}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border font-mono text-xs font-semibold ${
                            drum.varianceStatus === 'SHORT'
                              ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                              : drum.varianceStatus === 'EXCESS'
                                ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                          }`}
                        >
                          {varianceBadgeLabel(drum.varianceStatus)} ·{' '}
                          {formatVarianceSigned(drum.varianceLitres ?? 0, drum.unitLabel || 'L')}
                        </span>
                      </div>
                    )}

                    {/* Action Buttons for Active Drum */}
                    {drum.status === 'ACTIVE' && canOperate && (
                      <div className="flex flex-wrap items-center gap-2.5 pt-1">
                        <button
                          type="button"
                          disabled={metrics.displayRemainingLitres <= 0}
                          onClick={() => openDispenseModal(drum)}
                          className="rs-btn-primary flex-1 min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                        >
                          <Droplets className="w-4 h-4" aria-hidden="true" />
                          <span>{t('lubIssueLooseBtn')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openCloseDrumModal(drum)}
                          className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-4 h-4 text-slate-500" aria-hidden="true" />
                          <span>{t('lubCloseDrumBtn')}</span>
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Tab 3: Monthly Dispensing Log Table */}
      {activeTab === 'LOGS' && (
        <section className="rs-reveal rs-stagger-3 rs-surface rounded-xl overflow-hidden w-full">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                <History className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              </div>
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('lubTabLogs')}
              </h2>
            </div>
            <span className="font-mono text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400">
              {monthlyLogs.length}
            </span>
          </div>

          {monthlyLogs.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              {t('lubEmptyDispenseLogs')}
            </p>
          ) : (
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('lubLogColDate')}</th>
                    <th className="py-3 px-3 whitespace-nowrap">{t('lubLogColDrum')}</th>
                    <th className="py-3 px-3 whitespace-nowrap">{t('lubLogColVehicle')}</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">{t('lubLogColQty')}</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">{t('lubLogColRate')}</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">{t('lubLogColValue')}</th>
                    <th className="py-3 px-3">{t('lubLogColRemarks')}</th>
                    <th className="py-3 pl-3 pr-5 whitespace-nowrap">{t('lubLogColIssuedBy')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {monthlyLogs.map((row) => (
                    <tr key={row.id} className="rs-table-row">
                      <td className="py-3 pl-5 pr-3 font-mono text-xs whitespace-nowrap text-slate-600 dark:text-slate-400">
                        {row.date}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                          {row.containerId}
                        </div>
                        <div className="text-xs text-slate-700 dark:text-slate-300">
                          {getDisplayOilGrade(row.oilGrade, language)}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.vehicleOrJobCard}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs font-bold tabular-nums text-blue-700 dark:text-blue-400 whitespace-nowrap">
                        {row.quantityLitres.toFixed(2)} {unitText(row.unitLabel)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        ₹{row.unitRate.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        ₹{row.totalValue.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400 max-w-[220px] truncate">
                        {row.technicianRemarks || '—'}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.issuedBy}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Modal 1: Open / Register New Bulk Drum */}
      {openModalVisible && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setOpenModalVisible(false);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('lubModalOpenTitle')}
              </h2>
              <button
                type="button"
                onClick={() => setOpenModalVisible(false)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitOpenDrum} className="p-5 space-y-4 overflow-y-auto">
              {openFormError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                  {openFormError}
                </div>
              )}

              <div>
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('lubGradePresetsLabel')}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {LUBRICANT_GRADE_PRESETS.map((preset) => {
                    const selected = oilGrade.trim().toLowerCase() === preset.value.toLowerCase();
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => {
                          setOilGrade(preset.value);
                          setUnitLabel(preset.defaultUnit);
                          setContainerId(suggestContainerId(preset.value, drums));
                        }}
                        className={`px-2.5 py-1 rounded-md border text-xs font-medium transition-all duration-150 ${
                          selected
                            ? 'bg-blue-700 border-blue-700 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                        }`}
                      >
                        {language === 'hi' ? preset.hi : preset.en}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubOilGradeLabel')} *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={oilGrade}
                    onChange={(e) => setOilGrade(e.target.value)}
                    placeholder={t('lubOilGradePlaceholder')}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubContainerIdLabel')} *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={60}
                    value={containerId}
                    onChange={(e) => setContainerId(e.target.value.toUpperCase())}
                    placeholder={t('lubContainerIdPlaceholder')}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono uppercase"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('lubOptionalPartLabel')}
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={partNumberInput}
                  onChange={(e) => setPartNumberInput(e.target.value.toUpperCase())}
                  placeholder={t('lubOptionalPartPlaceholder')}
                  className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono uppercase"
                />
                {partSuggestions.length > 0 && (
                  <div className="mt-1 rs-surface rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden max-h-36 overflow-y-auto">
                    {partSuggestions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPartNumberInput(p.partNumber)}
                        className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                      >
                        <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                          {p.partNumber}
                        </span>
                        <span className="text-slate-600 dark:text-slate-400 truncate">
                          {p.description}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-end">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t('lubCapacityPresetsLabel')} *
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PACK_CAPACITY_PRESETS.map((presetCap) => {
                      const activeCap = Number(capacityInput) === presetCap;
                      return (
                        <button
                          key={presetCap}
                          type="button"
                          onClick={() => setCapacityInput(String(presetCap))}
                          className={`min-h-[36px] px-3 py-1 rounded-md border font-mono text-xs font-semibold transition-all duration-150 ${
                            activeCap
                              ? 'bg-blue-700 border-blue-700 text-white'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {presetCap} {unitText(unitLabel)}
                        </button>
                      );
                    })}
                    <input
                      type="number"
                      required
                      min={0.1}
                      step="0.1"
                      value={capacityInput}
                      onChange={(e) => setCapacityInput(e.target.value)}
                      placeholder={t('lubCustomCapacityPlaceholder')}
                      className="rs-input flex-1 min-w-[90px] min-h-[36px] px-2.5 py-1 rounded-md text-xs font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubUnitSelectLabel')}
                  </label>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                    {(['L', 'Kg'] as const).map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setUnitLabel(u)}
                        className={`min-h-[32px] rounded text-xs font-semibold ${
                          unitLabel === u
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {unitText(u)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubRackBayLabel')} *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={40}
                    list="lubricant-bay-suggestions"
                    value={rackLocation}
                    onChange={(e) => setRackLocation(e.target.value.toUpperCase())}
                    placeholder={t('lubRackBayPlaceholder')}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono uppercase"
                  />
                  <datalist id="lubricant-bay-suggestions">
                    <option value="OIL-BAY-1" />
                    <option value="OIL-BAY-2" />
                    {racks.map((r) => (
                      <option key={r.id} value={r.code} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubOpenedDateInputLabel')} *
                  </label>
                  <input
                    type="date"
                    required
                    value={openedDate}
                    onChange={(e) => setOpenedDate(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubUnitRateInputLabel')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={unitRateInput}
                    onChange={(e) => setUnitRateInput(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setOpenModalVisible(false)}
                  className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                >
                  {saving ? t('saving') : t('lubRegisterDrumSubmitBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Issue Decimal Loose Litres */}
      {dispenseTarget && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setDispenseTarget(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  {t('lubModalDispenseTitle')}
                </h2>
                <p className="text-xs font-mono text-blue-700 dark:text-blue-400">
                  {dispenseTarget.containerId} · {getDisplayOilGrade(dispenseTarget.oilGrade, language)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDispenseTarget(null)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const m = computeDrumMetrics(dispenseTarget);
              const u = unitText(dispenseTarget.unitLabel || 'L');
              const parsedQty = Math.max(0, roundLubricantQty(Number(dispenseQtyInput) || 0));
              const remainingAfter = Math.max(
                0,
                roundLubricantQty(m.displayRemainingLitres - parsedQty)
              );
              const estValue = roundLubricantQty(parsedQty * (dispenseTarget.unitRate || 0));

              return (
                <form onSubmit={handleSubmitDispense} className="p-5 space-y-4 overflow-y-auto">
                  {dispenseError && (
                    <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                      {dispenseError}
                    </div>
                  )}

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs">
                    <span className="text-slate-600 dark:text-slate-400">
                      {t('lubRemainingLabel')}
                    </span>
                    <span className="font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {m.displayRemainingLitres.toFixed(2)} {u}
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('lubDispenseQtyLabel')} ({u}) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0.01}
                          max={m.displayRemainingLitres}
                          step="0.01"
                          value={dispenseQtyInput}
                          onChange={(e) => setDispenseQtyInput(e.target.value)}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono font-semibold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('date')} *
                        </label>
                        <input
                          type="date"
                          required
                          value={dispenseDate}
                          onChange={(e) => setDispenseDate(e.target.value)}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-xs font-mono"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {t('lubQuickTapLabel')}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {QUICK_DISPENSE_STEPS.map((step) => (
                          <button
                            key={step}
                            type="button"
                            onClick={() => handleQuickAddDispenseQty(step)}
                            className="min-h-[34px] px-3 py-1 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 font-mono text-xs font-semibold transition-all duration-150 active:scale-95"
                          >
                            +{step} {u}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setDispenseQtyInput(String(m.displayRemainingLitres))}
                          className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          {t('lubFillRemainingBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDispenseQtyInput('0')}
                          className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400"
                        >
                          {t('reset')}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('lubVehicleJcLabel')} *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={vehicleOrJobCard}
                      onChange={(e) => setVehicleOrJobCard(e.target.value.toUpperCase())}
                      placeholder={t('lubVehicleJcPlaceholder')}
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono uppercase"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('lubTechRemarksLabel')}
                    </label>
                    <input
                      type="text"
                      maxLength={200}
                      value={technicianRemarks}
                      onChange={(e) => setTechnicianRemarks(e.target.value)}
                      placeholder={t('lubTechRemarksPlaceholder')}
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm"
                    />
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <span>
                      {t('lubAfterIssuePreview')}: <strong>{remainingAfter.toFixed(2)} {u}</strong>
                    </span>
                    {dispenseTarget.unitRate > 0 && (
                      <span>
                        {t('lubEstLineValuePreview')}: <strong>₹{estValue.toFixed(2)}</strong>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setDispenseTarget(null)}
                      className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                    >
                      {t('cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                    >
                      {saving ? t('saving') : t('lubConfirmIssueBtn')}
                    </button>
                  </div>
                </form>
              );
            })()}
          </div>
        </div>
      )}

      {/* Modal 3: Close / Empty Drum Reconciliation */}
      {closeTarget && closePreview && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setCloseTarget(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  {t('lubModalCloseTitle')}
                </h2>
                <p className="text-xs font-mono text-blue-700 dark:text-blue-400">
                  {closeTarget.containerId} · {getDisplayOilGrade(closeTarget.oilGrade, language)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCloseTarget(null)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitCloseDrum} className="p-5 space-y-4 overflow-y-auto">
              {closeError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                  {closeError}
                </div>
              )}

              {(() => {
                const u = unitText(closeTarget.unitLabel || 'L');
                return (
                  <>
                    <div className="grid grid-cols-3 gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs">
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {t('lubCapacityLabel')}
                        </p>
                        <p className="font-mono font-semibold tabular-nums">
                          {closeTarget.capacityLitres.toFixed(2)} {u}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {t('lubIssuedLabel')}
                        </p>
                        <p className="font-mono font-semibold tabular-nums">
                          {closePreview.totalIssuedLitres.toFixed(2)} {u}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {t('lubTheoreticalRemLabel')}
                        </p>
                        <p className="font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                          {closePreview.theoreticalRemainingLitres.toFixed(2)} {u}
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubActualLeftoverLabel')} ({u}) *
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        step="0.01"
                        value={actualLeftoverInput}
                        onChange={(e) => setActualLeftoverInput(e.target.value)}
                        className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono font-semibold tabular-nums"
                      />
                    </div>

                    <div
                      className={`p-3.5 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                        closePreview.varianceStatus === 'SHORT'
                          ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                          : closePreview.varianceStatus === 'EXCESS'
                            ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                            : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                      }`}
                    >
                      <span className="font-semibold">{t('lubHandlingVarianceLabel')}</span>
                      <span className="font-mono font-bold tabular-nums">
                        {formatVarianceSigned(closePreview.varianceLitres, closeTarget.unitLabel || 'L')} (
                        {varianceBadgeLabel(closePreview.varianceStatus)})
                      </span>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubClosingRemarksLabel')}
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={closingRemarks}
                        onChange={(e) => setClosingRemarks(e.target.value)}
                        placeholder={t('lubClosingRemarksPlaceholder')}
                        className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => setCloseTarget(null)}
                        className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                      >
                        {t('cancel')}
                      </button>
                      <button
                        type="submit"
                        disabled={saving}
                        className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                      >
                        {saving ? t('saving') : t('lubConfirmCloseBtn')}
                      </button>
                    </div>
                  </>
                );
              })()}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
