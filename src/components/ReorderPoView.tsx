import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  Download,
  FileSpreadsheet,
  FolderOpen,
  History,
  PackageCheck,
  Printer,
  Save,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { triggerPrintableIframePrint } from '../lib/dailyReportPrint.ts';
import { getIstDateIso } from '../lib/dateUtils.ts';
import {
  deletePoDraftFromIdb,
  readPoDraftsFromIdb,
  savePoDraftToIdb,
} from '../lib/indexedDbStorage.ts';
import {
  buildPoDraftPrintableHtml,
  computeReorderCandidates,
  downloadPrintablePoHtml,
  exportPoDraftToExcel,
  generatePoNumber,
} from '../lib/reorderPoUtils.ts';
import type { ReorderCandidate } from '../lib/reorderPoUtils.ts';
import type {
  CompanyProfile,
  Language,
  Movement,
  Part,
  PoDraftItem,
  PoDraftSnapshot,
  PoOrderType,
  Rack,
  StockBalance,
  StockOperationPayload,
  UserProfile,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import { PoReceivePanel } from './PoReceivePanel.tsx';

type ReorderFilterMode = 'ALL' | 'OUT_OF_STOCK' | 'VOR';
type PoSectionTab = 'reorder' | 'receive';

interface RowOverride {
  orderQty?: number;
  orderType?: PoOrderType;
}

interface ReorderPoViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  organizationId: string;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements?: Movement[];
  vehicleEntries: VehicleRegisterEntry[];
  companyProfile?: CompanyProfile | null;
  canOperate: boolean;
  onExecuteStockOperation: (
    payload: StockOperationPayload,
    summaryLabel: string
  ) => Promise<void>;
  onSavePart: (input: {
    partNumber: string;
    description: string;
    barcode: string;
    category: string;
    unit: string;
    partMinStock: number;
    unitPrice?: number;
    rackCode?: string;
    openingQuantity?: number;
    idempotencyKey?: string;
  }) => Promise<void>;
  onShowToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onDraftsChanged?: (count: number) => void;
}

function todayIsoDate(): string {
  return getIstDateIso();
}

export function ReorderPoView({
  t,
  language = 'en',
  organizationId,
  currentUser,
  parts,
  racks,
  balances,
  movements = [],
  vehicleEntries,
  companyProfile,
  canOperate,
  onExecuteStockOperation,
  onSavePart,
  onShowToast,
  onDraftsChanged,
}: ReorderPoViewProps) {
  const isHi = language === 'hi';
  const [activeTab, setActiveTab] = useState<PoSectionTab>('reorder');
  const [prefillDraft, setPrefillDraft] = useState<PoDraftSnapshot | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<ReorderFilterMode>('ALL');
  const [supplierNote, setSupplierNote] = useState('');
  const [draftDate, setDraftDate] = useState<string>(() => todayIsoDate());

  // User-customized row edits & selections (keyed by partId)
  const [rowOverrides, setRowOverrides] = useState<Record<string, RowOverride>>({});
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(() => new Set());
  const autoUncheckedSlowDeadRef = useRef<Set<string>>(new Set());

  // Saved PO snapshots in IndexedDB (`poDrafts` store)
  const [savedDrafts, setSavedDrafts] = useState<PoDraftSnapshot[]>([]);
  const [savingDraft, setSavingDraft] = useState(false);

  // Print preview modal fallback when iframe blocks direct print()
  const [printPreviewHtml, setPrintPreviewHtml] = useState<string | null>(null);
  const [printPreviewDate, setPrintPreviewDate] = useState<string>(todayIsoDate());
  const [printNotice, setPrintNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!organizationId || organizationId.trim().length < 3) {
      setSavedDrafts([]);
      return;
    }
    void readPoDraftsFromIdb(organizationId).then((list) => {
      if (cancelled) return;
      setSavedDrafts(list);
      onDraftsChanged?.(list.length);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId, onDraftsChanged]);

  const baseCandidates = useMemo<ReorderCandidate[]>(
    () =>
      computeReorderCandidates({
        parts,
        balances,
        movements,
        vehicleEntries,
      }),
    [parts, balances, movements, vehicleEntries]
  );

  // Guardrail: keep 90+ day non-moving (Slow / Dead) parts unchecked by default
  useEffect(() => {
    const newSlowDeadIds: string[] = [];
    for (const c of baseCandidates) {
      const isSlowOrDead =
        c.fsnCategory === 'SLOW' ||
        c.fsnCategory === 'DEAD' ||
        (c.daysIdle !== undefined && c.daysIdle >= 91);
      if (isSlowOrDead && !autoUncheckedSlowDeadRef.current.has(c.partId)) {
        autoUncheckedSlowDeadRef.current.add(c.partId);
        newSlowDeadIds.push(c.partId);
      }
    }
    if (newSlowDeadIds.length > 0) {
      setDeselectedIds((prev) => {
        const next = new Set(prev);
        for (const id of newSlowDeadIds) next.add(id);
        return next;
      });
    }
  }, [baseCandidates]);

  const slowDeadCandidateCount = useMemo(
    () =>
      baseCandidates.filter(
        (c) =>
          c.fsnCategory === 'SLOW' ||
          c.fsnCategory === 'DEAD' ||
          (c.daysIdle !== undefined && c.daysIdle >= 91)
      ).length,
    [baseCandidates]
  );

  // Merge user overrides into live reorder candidates
  const mergedCandidates = useMemo<ReorderCandidate[]>(() => {
    return baseCandidates.map((item) => {
      const ov = rowOverrides[item.partId];
      const orderQty =
        ov?.orderQty !== undefined && Number.isFinite(ov.orderQty)
          ? Math.max(1, Math.round(ov.orderQty))
          : item.orderQty;
      const orderType = ov?.orderType ?? item.orderType;
      return {
        ...item,
        orderQty,
        orderType,
      };
    });
  }, [baseCandidates, rowOverrides]);

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mergedCandidates.filter((item) => {
      if (filterMode === 'OUT_OF_STOCK' && item.status !== 'out_of_stock') return false;
      if (filterMode === 'VOR' && item.orderType !== 'VOR') return false;
      if (!q) return true;
      return (
        item.partNumber.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.rackLocations.toLowerCase().includes(q)
      );
    });
  }, [mergedCandidates, filterMode, searchQuery]);

  const selectedItems = useMemo<PoDraftItem[]>(() => {
    return mergedCandidates.filter((item) => !deselectedIds.has(item.partId));
  }, [mergedCandidates, deselectedIds]);

  const kpiStats = useMemo(() => {
    const totalLowOut = mergedCandidates.length;
    const outOfStockCount = mergedCandidates.filter((i) => i.status === 'out_of_stock').length;
    const selectedCount = selectedItems.length;
    const totalSelectedUnits = selectedItems.reduce((acc, i) => acc + i.orderQty, 0);
    const vorCount = selectedItems.filter((i) => i.orderType === 'VOR').length;

    return {
      totalLowOut,
      outOfStockCount,
      selectedCount,
      totalSelectedUnits,
      vorCount,
    };
  }, [mergedCandidates, selectedItems]);

  const allFilteredSelected =
    filteredCandidates.length > 0 &&
    filteredCandidates.every((c) => !deselectedIds.has(c.partId));

  const toggleRowSelection = (partId: string) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  };

  const handleToggleSelectAllVisible = () => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredCandidates) {
          next.add(item.partId);
        }
      } else {
        for (const item of filteredCandidates) {
          next.delete(item.partId);
        }
      }
      return next;
    });
  };

  const updateRowField = (partId: string, patch: RowOverride) => {
    setRowOverrides((prev) => ({
      ...prev,
      [partId]: {
        ...prev[partId],
        ...patch,
      },
    }));
  };

  const currentPoNumber = useMemo(
    () => generatePoNumber(savedDrafts, draftDate),
    [savedDrafts, draftDate]
  );

  const handleExportExcel = (itemsToExport: readonly PoDraftItem[] = selectedItems, poNo = currentPoNumber, dateStr = draftDate, noteStr = supplierNote) => {
    if (itemsToExport.length === 0) {
      onShowToast?.(t('poToastNoSelection'), 'info');
      return;
    }
    const filename = exportPoDraftToExcel({
      items: itemsToExport,
      draftDate: dateStr,
      poNumber: poNo,
      supplierNote: noteStr,
    });
    onShowToast?.(`${t('poToastExcelExported')} ${filename}`, 'success');
  };

  const handlePrintPo = async (
    itemsToPrint: readonly PoDraftItem[] = selectedItems,
    poNo = currentPoNumber,
    dateStr = draftDate,
    noteStr = supplierNote
  ) => {
    if (itemsToPrint.length === 0) {
      onShowToast?.(t('poToastNoSelection'), 'info');
      return;
    }
    const html = buildPoDraftPrintableHtml({
      poNumber: poNo,
      draftDate: dateStr,
      supplierNote: noteStr,
      items: itemsToPrint,
      branding: companyProfile,
      language,
    });
    setPrintNotice(null);
    const printed = await triggerPrintableIframePrint(html);
    if (!printed) {
      setPrintPreviewDate(dateStr);
      setPrintPreviewHtml(html);
      setPrintNotice(t('poPrintBlockedMsg'));
    }
  };

  const handleSavePoSnapshot = async () => {
    if (!canOperate) return;
    if (selectedItems.length === 0) {
      onShowToast?.(t('poToastNoSelection'), 'info');
      return;
    }
    setSavingDraft(true);
    try {
      const totalUnits = selectedItems.reduce((acc, i) => acc + i.orderQty, 0);
      const vorCount = selectedItems.filter((i) => i.orderType === 'VOR').length;
      const poNumber = generatePoNumber(savedDrafts, draftDate);
      const snapshot: PoDraftSnapshot = {
        id: `${poNumber}_${Date.now()}`,
        organizationId,
        poNumber,
        createdAtIso: new Date().toISOString(),
        draftDate,
        createdBy: currentUser.displayName || currentUser.email,
        supplierNote: supplierNote.trim(),
        totalItems: selectedItems.length,
        totalUnits,
        vorCount,
        items: selectedItems,
      };
      const updated = await savePoDraftToIdb(organizationId, snapshot);
      setSavedDrafts(updated);
      onDraftsChanged?.(updated.length);
      onShowToast?.(`${t('poToastSnapshotSaved')} ${poNumber}`, 'success');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleLoadSnapshotIntoEditor = (draft: PoDraftSnapshot) => {
    const nextOverrides: Record<string, RowOverride> = {};
    const draftPartIds = new Set<string>();
    for (const item of draft.items) {
      draftPartIds.add(item.partId);
      nextOverrides[item.partId] = {
        orderQty: item.orderQty,
        orderType: item.orderType,
      };
    }
    const nextDeselected = new Set<string>();
    for (const cand of baseCandidates) {
      autoUncheckedSlowDeadRef.current.add(cand.partId);
      if (!draftPartIds.has(cand.partId)) {
        nextDeselected.add(cand.partId);
      }
    }
    setRowOverrides(nextOverrides);
    setDeselectedIds(nextDeselected);
    setSupplierNote(draft.supplierNote || '');
    setDraftDate(draft.draftDate || todayIsoDate());
    onShowToast?.(`${t('poToastSnapshotLoaded')} ${draft.poNumber}`, 'info');
  };

  const handleDeleteSnapshot = async (draftId: string) => {
    const updated = await deletePoDraftFromIdb(organizationId, draftId);
    setSavedDrafts(updated);
    onDraftsChanged?.(updated.length);
    onShowToast?.(t('poToastSnapshotDeleted'), 'info');
  };

  return (
    <div className="w-full space-y-6">
      {/* Header & Top Action Bar */}
      <div className="rs-reveal flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('poTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('poSubtitle')}
          </p>
        </div>

        {activeTab === 'reorder' && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={selectedItems.length === 0}
              onClick={() => handleExportExcel()}
              className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-md text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
            >
              <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
              <span>{t('poExportExcelBtn')}</span>
            </button>

            <button
              type="button"
              disabled={selectedItems.length === 0}
              onClick={() => void handlePrintPo()}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-md text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              <span>{t('poPrintPdfBtn')}</span>
            </button>

            {canOperate && (
              <button
                type="button"
                disabled={savingDraft || selectedItems.length === 0}
                onClick={() => void handleSavePoSnapshot()}
                className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-md border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
              >
                <Save className="w-4 h-4" aria-hidden="true" />
                <span>{t('poSaveSnapshotBtn')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Segmented Tabs: Reorder List vs Receive PO / Bill Upload */}
      <div className="inline-flex flex-wrap rounded-md border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-1 gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('reorder')}
          className={`min-h-[36px] px-3.5 py-1.5 rounded text-xs sm:text-sm font-semibold transition-colors ${
            activeTab === 'reorder'
              ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          {isHi ? 'रीऑर्डर लिस्ट और PO ड्राफ्ट' : 'Reorder List & PO Drafts'}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('receive')}
          className={`min-h-[36px] px-3.5 py-1.5 rounded text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors ${
            activeTab === 'receive'
              ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <PackageCheck className="w-4 h-4" aria-hidden="true" />
          <span>{isHi ? 'PO रिसीव और बिल अपलोड (GRN)' : 'Receive PO & Bill Upload (GRN)'}</span>
        </button>
      </div>

      {!canOperate && (
        <div className="rs-reveal rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
          {t('poReadOnlyNotice')}
        </div>
      )}

      {activeTab === 'receive' ? (
        <PoReceivePanel
          t={t}
          language={language}
          organizationId={organizationId}
          currentUser={currentUser}
          parts={parts}
          racks={racks}
          balances={balances}
          companyProfile={companyProfile}
          canOperate={canOperate}
          prefillDraft={prefillDraft}
          onClearPrefill={() => setPrefillDraft(null)}
          onExecuteStockOperation={onExecuteStockOperation}
          onSavePart={onSavePart}
          onShowToast={onShowToast}
        />
      ) : (
        <>

      {/* 3-Column KPI Strip */}
      <section className="rs-reveal rs-stagger-1 rs-surface rounded-xl overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('poKpiLowOut')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {kpiStats.totalLowOut}
          </p>
        </div>

        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-rose-50/40 dark:hover:bg-rose-950/20">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('poKpiOutOnly')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            {kpiStats.outOfStockCount}
          </p>
        </div>

        <div className="p-4 sm:p-5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-800/40">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('poKpiSelectedPo')}
          </p>
          <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
            {kpiStats.selectedCount}
          </p>
          <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {kpiStats.totalSelectedUnits} {t('poUnitsWord')} · {kpiStats.vorCount} {t('poVorTagCount')}
          </p>
        </div>
      </section>

      {/* Filter, Search & PO Metadata Controls */}
      <section className="rs-reveal rs-stagger-2 rs-surface rounded-xl p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          <div className="relative md:col-span-5">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('poSearchPlaceholder')}
              className="rs-input w-full min-h-[40px] pl-10 pr-3 py-2 rounded-lg text-sm"
            />
          </div>

          <div className="md:col-span-5">
            <input
              type="text"
              value={supplierNote}
              onChange={(e) => setSupplierNote(e.target.value)}
              placeholder={t('poSupplierPlaceholder')}
              className="rs-input w-full min-h-[40px] px-3.5 py-2 rounded-lg text-sm"
            />
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              aria-label={t('date')}
              value={draftDate}
              onChange={(e) => setDraftDate(e.target.value)}
              className="rs-input w-full min-h-[40px] px-3 py-2 rounded-lg text-xs font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-200/80 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { key: 'ALL', label: t('poFilterAllLow') },
                { key: 'OUT_OF_STOCK', label: t('poFilterOutOnly') },
                { key: 'VOR', label: t('poFilterVorUrgent') },
              ] as const
            ).map((tab) => {
              const active = filterMode === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilterMode(tab.key)}
                  className={`min-h-[34px] px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all duration-150 ease-out active:scale-[0.985] ${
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

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {t('poFormulaHint')}
            </span>
            {filteredCandidates.length > 0 && (
              <button
                type="button"
                onClick={handleToggleSelectAllVisible}
                className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {allFilteredSelected ? (
                  <>
                    <CheckSquare className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                    <span>{t('poDeselectAllBtn')}</span>
                  </>
                ) : (
                  <>
                    <Square className="w-3.5 h-3.5" />
                    <span>{t('poSelectAllBtn')}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </section>

      {slowDeadCandidateCount > 0 && (
        <div className="rs-reveal rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <span className="font-semibold">{t('poGuardrailBannerTitle')}</span>{' '}
            <span className="font-mono font-bold tabular-nums">{slowDeadCandidateCount}</span>{' '}
            <span>{t('poGuardrailBannerBody')}</span>
          </div>
        </div>
      )}

      {/* Main Editable Reorder & PO Draft Table */}
      <section className="rs-reveal rs-stagger-3 rs-surface rounded-xl overflow-hidden w-full">
        {filteredCandidates.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <AlertTriangle className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-700 stroke-1" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {mergedCandidates.length === 0 ? t('poEmptyHealthy') : t('poEmptyFiltered')}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto w-full">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      aria-label={t('poSelectAllAria')}
                      checked={allFilteredSelected}
                      onChange={handleToggleSelectAllVisible}
                      className="w-4 h-4 rounded border-slate-300 text-blue-700 cursor-pointer"
                    />
                  </th>
                  <th className="py-3 px-2 whitespace-nowrap">{t('partNumber')}</th>
                  <th className="py-3 px-2">{t('partDescription')}</th>
                  <th className="py-3 px-2 whitespace-nowrap">{t('poColRacks')}</th>
                  <th className="py-3 px-2 text-right whitespace-nowrap">{t('poColCurrentStock')}</th>
                  <th className="py-3 px-2 text-right whitespace-nowrap">{t('poColMinStock')}</th>
                  <th className="py-3 px-2 text-right whitespace-nowrap">{t('poColSuggestedQty')}</th>
                  <th className="py-3 px-2 text-right whitespace-nowrap">{t('poColOrderQty')}</th>
                  <th className="py-3 pl-2 pr-4 whitespace-nowrap">{t('poColOrderType')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredCandidates.map((item) => {
                  const isSelected = !deselectedIds.has(item.partId);
                  return (
                    <tr
                      key={item.partId}
                      className={`rs-table-row transition-colors ${
                        !isSelected ? 'opacity-55 bg-slate-50/40 dark:bg-slate-950/30' : ''
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`${t('poSelectRowAria')} ${item.partNumber}`}
                          checked={isSelected}
                          onChange={() => toggleRowSelection(item.partId)}
                          className="w-4 h-4 rounded border-slate-300 text-blue-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap align-middle">
                        <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                          {item.partNumber}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                              item.status === 'out_of_stock'
                                ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                            }`}
                          >
                            {item.status === 'out_of_stock'
                              ? t('statusOutOfStock')
                              : t('statusLowStock')}
                          </span>
                          {(item.fsnCategory === 'SLOW' || item.fsnCategory === 'DEAD') && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap ${
                                item.fsnCategory === 'DEAD'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                                  : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                              }`}
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                              <span>
                                {item.fsnCategory === 'DEAD'
                                  ? t('poGuardrailDeadBadge')
                                  : t('poGuardrailSlowBadge')}
                              </span>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-2 text-xs text-slate-700 dark:text-slate-300 max-w-[240px]">
                        <div className="font-medium truncate">{item.description}</div>
                        <div className="text-[11px] font-mono text-slate-400">{item.unit}</div>
                      </td>
                      <td className="py-3 px-2 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {item.rackLocations}
                      </td>
                      <td
                        className={`py-3 px-2 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap ${
                          item.status === 'out_of_stock'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {item.currentStock}
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {item.minStock}
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                        {item.suggestedOrderQty}
                      </td>
                      <td className="py-3 px-2 text-right whitespace-nowrap">
                        <input
                          type="number"
                          min={1}
                          step={1}
                          aria-label={`${t('poColOrderQty')} ${item.partNumber}`}
                          value={item.orderQty}
                          onChange={(e) => {
                            const val = Math.max(1, Math.round(Number(e.target.value) || 1));
                            updateRowField(item.partId, { orderQty: val });
                          }}
                          className="rs-input w-20 min-h-[34px] px-2 py-1 rounded-lg text-right font-mono text-xs font-semibold tabular-nums"
                        />
                      </td>
                      <td className="py-3 pl-2 pr-4 whitespace-nowrap">
                        <select
                          aria-label={`${t('poColOrderType')} ${item.partNumber}`}
                          value={item.orderType}
                          onChange={(e) =>
                            updateRowField(item.partId, {
                              orderType: e.target.value as PoOrderType,
                            })
                          }
                          className={`rs-input min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold ${
                            item.orderType === 'VOR'
                              ? 'text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30'
                              : 'text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30'
                          }`}
                        >
                          <option value="REGULAR">{t('poOrderTypeRegular')}</option>
                          <option value="VOR">{t('poOrderTypeVor')}</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Saved PO Drafts History (IndexedDB) */}
      <section className="rs-reveal rs-stagger-4 rs-surface rounded-xl overflow-hidden w-full">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
              <History className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                {t('poSavedHistoryTitle')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {t('poSavedHistorySubtitle')}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
            {savedDrafts.length}
          </span>
        </div>

        {savedDrafts.length === 0 ? (
          <p className="p-6 text-sm text-slate-500 dark:text-slate-400">
            {t('poSavedHistoryEmpty')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {savedDrafts.map((draft) => (
              <li
                key={draft.id}
                className="rs-table-row px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                      {draft.poNumber}
                    </span>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      {draft.draftDate}
                    </span>
                    {draft.vorCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                        {draft.vorCount} {t('poFilterVorUrgent')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                      {draft.totalItems} {t('poPartsWord')}
                    </span>{' '}
                    ·{' '}
                    <span className="font-mono tabular-nums">
                      {draft.totalUnits} {t('poUnitsWord')}
                    </span>
                    {draft.supplierNote ? ` · ${draft.supplierNote}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {canOperate && (
                    <button
                      type="button"
                      onClick={() => {
                        setPrefillDraft(draft);
                        setActiveTab('receive');
                      }}
                      className="rs-btn-primary min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isHi ? 'माल रिसीव करें' : 'Receive Stock'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleLoadSnapshotIntoEditor(draft)}
                    className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('poLoadDraftBtn')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleExportExcel(
                        draft.items,
                        draft.poNumber,
                        draft.draftDate,
                        draft.supplierNote
                      )
                    }
                    className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                    <span>{t('poReExportExcelBtn')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void handlePrintPo(
                        draft.items,
                        draft.poNumber,
                        draft.draftDate,
                        draft.supplierNote
                      )
                    }
                    className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('poPrintPdfBtn')}</span>
                  </button>

                  {canOperate && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteSnapshot(draft.id)}
                      aria-label={t('delete')}
                      title={t('delete')}
                      className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      </>
      )}

      {/* Print Preview Modal (Fallback when iframe blocks window.print()) */}
      {printPreviewHtml && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPrintPreviewHtml(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-5xl rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t('poPrintModalTitle')}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    downloadPrintablePoHtml(printPreviewHtml, printPreviewDate);
                    onShowToast?.(t('poToastHtmlDownloaded'), 'success');
                  }}
                  className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('poDownloadPrintableBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintPreviewHtml(null)}
                  aria-label={t('close')}
                  className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {printNotice && (
              <div className="px-5 py-2.5 bg-blue-50 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-800 text-xs text-blue-900 dark:text-blue-200">
                {printNotice}
              </div>
            )}

            <div className="flex-1 bg-white overflow-hidden">
              <iframe
                title={t('poPrintModalTitle')}
                srcDoc={printPreviewHtml}
                className="w-full h-[70vh] border-0"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
