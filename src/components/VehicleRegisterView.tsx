/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  FileText,
  Pencil,
  Plus,
  Printer,
  Save,
  Search,
  Smartphone,
  Trash2,
  TrendingUp,
  Truck,
  X,
} from 'lucide-react';
import { triggerXlsxDownload } from '../lib/spreadsheetWorkbook.ts';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  buildDailyReportPrintableHtml,
  downloadPrintableReportHtml,
  isRunningInsideIframe,
  triggerPrintableIframePrint,
} from '../lib/dailyReportPrint.ts';
import { getIstDateIso, getIstDateOffsetIso } from '../lib/dateUtils.ts';
import { exportVehicleRegisterToExcel } from '../lib/excelUtils.ts';
import { looksLikeStructuredBarcode } from '../lib/barcodeParser.ts';
import { parseScannedInputValue } from '../lib/hidBarcode.ts';
import { makeIdempotencyKey } from '../lib/inventoryService.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import {
  computeDailyVehicleReport,
  computeSmartStockMonitoring,
} from '../lib/stockLedger.ts';
import { resolvePartSuggestedPrice } from '../lib/estimateCalculations.ts';
import {
  computeDrumMetrics,
  extractDrumIdFromRackId,
  findMatchingActiveDrums,
  findMatchingActiveDrumsForPart,
  getDrumDisplayCode,
  isOilDrumRackId,
  makeOilDrumRackId,
  roundLubricantQty,
  searchActiveDrumSuggestions,
  type DrumLookupMatch,
} from '../lib/lubricantUtils.ts';
import type {
  EstimateJobCardDraft,
  JobCardDraft,
  JobCardDraftItem,
  Language,
  LubricantDrum,
  Movement,
  Part,
  StockBalance,
  UserProfile,
  VehicleIssueType,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

const DAILY_REPORT_DATE_KEY = 'rackstock_daily_report_date';

function roundDisplayQty(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function roundDisplayMoney(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function formatDisplayQty(value: number): string {
  return roundDisplayQty(value).toLocaleString('en-IN', {
    maximumFractionDigits: 3,
  });
}

function formatDisplayMoney(value: number): string {
  return `₹${roundDisplayMoney(value).toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}`;
}
const VEHICLE_FORM_DRAFT_KEY = 'rackstock_vehicle_form_draft';

function readInitialVehicleDraft() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(VEHICLE_FORM_DRAFT_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

interface VehicleRegisterViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  currentUser: UserProfile;
  parts: Part[];
  racks: any[];
  balances: StockBalance[];
  lubricantDrums?: LubricantDrum[];
  entries: VehicleRegisterEntry[];
  movements: Movement[];
  canOperate: boolean;
  saving: boolean;
  onSaveEntries: (
    items: Array<{
      idempotencyKey?: string;
      date: string;
      vehicleNumber: string;
      partId: string;
      partNumber: string;
      description: string;
      quantity: number;
      jobCardNumber: string;
      issueType?: VehicleIssueType;
      paidPrice: number;
      warrantyPrice: number;
      amcPrice: number;
      fmsPrice: number;
      rackId?: string;
      drumId?: string;
    }>,
    options?: {
      linkedEstimateId?: string;
      linkedEstimateNumber?: string;
      linkedDraftId?: string;
    }
  ) => Promise<void>;
  onUpdateEntry: (
    entry: VehicleRegisterEntry,
    updates: {
      date: string;
      vehicleNumber: string;
      jobCardNumber: string;
      issueType?: VehicleIssueType;
      partId?: string;
      partNumber?: string;
      description?: string;
      rackId?: string;
      quantity: number;
      paidPrice: number;
      warrantyPrice: number;
      amcPrice: number;
      fmsPrice: number;
      remarks?: string;
    },
    idempotencyKey: string
  ) => Promise<void>;
  onDeleteEntry: (id: string, vehicleNumber: string) => Promise<void>;
  drafts?: JobCardDraft[];
  onSaveDraft?: (draft: {
    id?: string;
    date: string;
    vehicleNumber: string;
    jobCardNumber: string;
    notes?: string;
    items: JobCardDraftItem[];
    linkedEstimateId?: string;
    linkedEstimateNumber?: string;
  }) => Promise<{ id: string }>;
  onDeleteDraft?: (draftId: string) => Promise<void>;
  estimateDraft?: EstimateJobCardDraft | null;
  onClearEstimateDraft?: () => void;
  onEstimateJobCardSaved?: (estimateId: string, jobCardNumber: string) => Promise<void>;
}

type ReportTab =
  | 'ledger'
  | 'drafts'
  | 'dateWise'
  | 'monthly'
  | 'financialSummary'
  | 'smartMonitoring';

interface NewItemRow {
  id: string;
  partNumberInput: string;
  partId: string;
  description: string;
  quantity: string;
  issueType: VehicleIssueType;
  category: 'paid' | 'warranty' | 'amc' | 'fms';
  unitPrice: string;
  rackId: string;
  customDescription?: string;
  customRackCode?: string;
}

const createEmptyItemRow = (): NewItemRow => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  partNumberInput: '',
  partId: '',
  description: '',
  quantity: '1',
  issueType: 'FLOOR',
  category: 'paid',
  unitPrice: '0',
  rackId: '',
  customDescription: '',
  customRackCode: '',
});

export function VehicleRegisterView({
  t,
  language = 'en',
  parts,
  balances,
  lubricantDrums = [],
  entries,
  movements,
  canOperate,
  saving,
  onSaveEntries,
  onUpdateEntry,
  onDeleteEntry,
  drafts = [],
  onSaveDraft,
  onDeleteDraft,
  estimateDraft,
  onClearEstimateDraft,
  onEstimateJobCardSaved,
}: VehicleRegisterViewProps) {
  const initialDraft = useMemo(() => readInitialVehicleDraft(), []);
  const [entryFormOpen, setEntryFormOpen] = useState(() =>
    Boolean(
      initialDraft?.entryFormOpen ||
        initialDraft?.vehicleNumber ||
        initialDraft?.jobCardNumber ||
        (Array.isArray(initialDraft?.itemRows) &&
          initialDraft.itemRows.some(
            (r: NewItemRow) => Boolean(r?.partNumberInput || r?.partId || r?.customDescription)
          ))
    )
  );
  const [date, setDate] = useState(() => initialDraft?.date || getIstDateIso());
  const [vehicleNumber, setVehicleNumber] = useState(() => initialDraft?.vehicleNumber || '');
  const [jobCardNumber, setJobCardNumber] = useState(() => initialDraft?.jobCardNumber || '');
  const [itemRows, setItemRows] = useState<NewItemRow[]>(() =>
    initialDraft?.itemRows && Array.isArray(initialDraft.itemRows) && initialDraft.itemRows.length > 0
      ? initialDraft.itemRows
      : [createEmptyItemRow()]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        VEHICLE_FORM_DRAFT_KEY,
        JSON.stringify({ entryFormOpen, date, vehicleNumber, jobCardNumber, itemRows })
      );
    } catch {
      // ignore
    }
  }, [entryFormOpen, date, vehicleNumber, jobCardNumber, itemRows]);
  const [scanningRowIdx, setScanningRowIdx] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [addingToJobCardLabel, setAddingToJobCardLabel] = useState<string | null>(null);
  const [confirmDeleteDraftId, setConfirmDeleteDraftId] = useState<string | null>(null);
  const entryFormPanelRef = useRef<HTMLDivElement | null>(null);
  const [linkedEstimate, setLinkedEstimate] = useState<{
    id: string;
    number: string;
    customerName: string;
  } | null>(null);

  const scrollToEntryForm = () => {
    window.setTimeout(() => {
      entryFormPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const resetFormToBlank = () => {
    setActiveDraftId(null);
    setAddingToJobCardLabel(null);
    setDraftNotes('');
    setLinkedEstimate(null);
    setDate(getIstDateIso());
    setVehicleNumber('');
    setJobCardNumber('');
    setItemRows([createEmptyItemRow()]);
    setFormError(null);
    setSuccessNotice(null);
    try {
      window.localStorage.removeItem(VEHICLE_FORM_DRAFT_KEY);
    } catch {
      // ignore
    }
  };

  const handleOpenDraft = (draft: JobCardDraft, noticeOverride?: string) => {
    setActiveDraftId(draft.id);
    setAddingToJobCardLabel(null);
    setDraftNotes(draft.notes || '');
    setDate(draft.date || getIstDateIso());
    setVehicleNumber(draft.vehicleNumber || '');
    setJobCardNumber(draft.jobCardNumber || '');
    setItemRows(
      Array.isArray(draft.items) && draft.items.length > 0
        ? draft.items.map((item, idx) => ({
            id: item.id || `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
            partNumberInput: item.partNumberInput || '',
            partId: item.partId || '',
            description: item.description || '',
            quantity: item.quantity || '1',
            issueType: item.issueType === 'OTC' ? 'OTC' : 'FLOOR',
            category:
              item.category === 'warranty' ||
              item.category === 'amc' ||
              item.category === 'fms'
                ? item.category
                : 'paid',
            unitPrice: item.unitPrice || '0',
            rackId: item.rackId || '',
            customDescription: item.customDescription || '',
            customRackCode: item.customRackCode || '',
          }))
        : [createEmptyItemRow()]
    );
    if (draft.linkedEstimateId && draft.linkedEstimateNumber) {
      setLinkedEstimate({
        id: draft.linkedEstimateId,
        number: draft.linkedEstimateNumber,
        customerName: '',
      });
    } else {
      setLinkedEstimate(null);
    }
    setFormError(null);
    setSuccessNotice(noticeOverride ?? null);
    setEntryFormOpen(true);
    scrollToEntryForm();
  };

  const handleAddPartToExistingJobCard = (entry: VehicleRegisterEntry) => {
    const jcTarget = entry.jobCardNumber.trim().toUpperCase();
    const existingDraft = jcTarget
      ? drafts.find((d) => d.jobCardNumber.trim().toUpperCase() === jcTarget)
      : undefined;
    if (existingDraft) {
      handleOpenDraft(
        existingDraft,
        language === 'hi'
          ? `जॉब कार्ड ${jcTarget} का खुला ड्राफ्ट लोड हो गया — नीचे नया पार्ट जोड़कर सेव या इश्यू करें।`
          : `Loaded open draft for Job Card ${jcTarget} — add more parts below and save or issue.`
      );
      return;
    }
    setActiveDraftId(null);
    setLinkedEstimate(null);
    setDraftNotes('');
    setDate(entry.date || getIstDateIso());
    setVehicleNumber(entry.vehicleNumber);
    setJobCardNumber(entry.jobCardNumber);
    setItemRows([createEmptyItemRow()]);
    setAddingToJobCardLabel(`${entry.jobCardNumber} — ${entry.vehicleNumber}`);
    setFormError(null);
    setSuccessNotice(null);
    setEntryFormOpen(true);
    scrollToEntryForm();
  };

  const handleSaveAsDraft = async () => {
    if (!onSaveDraft) return;
    setFormError(null);
    setSuccessNotice(null);
    const vNum = vehicleNumber.trim().toUpperCase();
    const jNum = jobCardNumber.trim().toUpperCase();
    if (!date) {
      setFormError(t('errDateRequired'));
      return;
    }
    if (!vNum && !jNum) {
      setFormError(
        language === 'hi'
          ? 'ड्राफ्ट सेव करने के लिए कम से कम वाहन नंबर या जॉब कार्ड नंबर भरें।'
          : 'Enter at least a Vehicle Number or Job Card Number to save as draft.'
      );
      return;
    }
    setSavingDraft(true);
    try {
      const res = await onSaveDraft({
        id: activeDraftId ?? undefined,
        date,
        vehicleNumber: vNum,
        jobCardNumber: jNum,
        notes: draftNotes.trim() || undefined,
        items: itemRows.map((r) => ({
          id: r.id,
          partNumberInput: r.partNumberInput,
          partId: r.partId,
          description: r.description,
          quantity: r.quantity,
          issueType: r.issueType,
          category: r.category,
          unitPrice: r.unitPrice,
          rackId: r.rackId,
          customDescription: r.customDescription,
          customRackCode: r.customRackCode,
        })),
        linkedEstimateId: linkedEstimate?.id,
        linkedEstimateNumber: linkedEstimate?.number,
      });
      setActiveDraftId(res.id);
      setAddingToJobCardLabel(null);
      setSuccessNotice(
        language === 'hi'
          ? `ड्राफ्ट सेव हो गया (${jNum || vNum})। स्टॉक अभी नहीं कटा है — बाद में 'ड्राफ्ट' टैब से खोलकर और पार्ट जोड़ या इश्यू कर सकते हैं।`
          : `Draft saved (${jNum || vNum}). Stock has NOT been deducted yet — reopen from the Drafts tab anytime to edit or add parts.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : language === 'hi'
            ? 'ड्राफ्ट सेव नहीं हो सका।'
            : 'Failed to save draft.'
      );
    } finally {
      setSavingDraft(false);
    }
  };

  useEffect(() => {
    if (!estimateDraft) return;
    setActiveTab('ledger');
    setActiveDraftId(null);
    setAddingToJobCardLabel(null);
    setDraftNotes('');
    setEntryFormOpen(true);
    setDate(estimateDraft.estimateDate || getIstDateIso());
    setVehicleNumber(estimateDraft.vehicleNumber);
    setJobCardNumber('');
    setItemRows(
      estimateDraft.items.length > 0
        ? estimateDraft.items.map((item, idx) => ({
            id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
            partNumberInput: item.partNumber,
            partId: item.partId,
            description: item.description,
            quantity: String(item.quantity),
            issueType: 'FLOOR',
            category: 'paid',
            unitPrice: String(item.unitPrice),
            rackId: item.rackId,
          }))
        : [createEmptyItemRow()]
    );
    setLinkedEstimate({
      id: estimateDraft.estimateId,
      number: estimateDraft.estimateNumber,
      customerName: estimateDraft.customerName,
    });
    setFormError(null);
    setSuccessNotice(null);
    onClearEstimateDraft?.();
  }, [estimateDraft, onClearEstimateDraft]);

  // Edit Job Card entry modal state (supports editing any field + atomic stock reconciliation)
  const [editEntry, setEditEntry] = useState<VehicleRegisterEntry | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editVehicleNumber, setEditVehicleNumber] = useState('');
  const [editJobCardNumber, setEditJobCardNumber] = useState('');
  const [editPartId, setEditPartId] = useState('');
  const [editPartNumber, setEditPartNumber] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editRackId, setEditRackId] = useState('');
  const [editQuantity, setEditQuantity] = useState('1');
  const [editIssueType, setEditIssueType] = useState<VehicleIssueType>('FLOOR');
  const [editCategory, setEditCategory] = useState<'paid' | 'warranty' | 'amc' | 'fms'>('paid');
  const [editUnitPrice, setEditUnitPrice] = useState('0');
  const [editRemarks, setEditRemarks] = useState('');
  const [editScanningBarcode, setEditScanningBarcode] = useState(false);
  const [editIdempotencyKey, setEditIdempotencyKey] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // Filters & Reports state (Exactly 5 tabs)
  const [activeTab, setActiveTab] = useState<ReportTab>('ledger');
  const [searchQuery, setSearchQuery] = useState('');
  const rowScanTimerRef = useRef<Record<number, number>>({});

  useEffect(() => {
    const timers = rowScanTimerRef.current;
    return () => {
      Object.values(timers).forEach((timerId) => window.clearTimeout(timerId));
    };
  }, []);

  const applyScannedBarcodeToRow = (targetIdx: number, rawInput: string): boolean => {
    const parsed = parseScannedInputValue(rawInput, language);
    if (!parsed) return false;
    const pendingTimer = rowScanTimerRef.current[targetIdx];
    if (pendingTimer !== undefined) {
      window.clearTimeout(pendingTimer);
      delete rowScanTimerRef.current[targetIdx];
    }
    setItemRows((prev) =>
      prev.map((row, i) => {
        if (i !== targetIdx) return row;
        const typed = parsed.partNumber.trim().toLowerCase();
        const found = parts.find(
          (p) =>
            p.partNumber.toLowerCase() === typed ||
            p.barcode.toLowerCase() === typed
        );
        const matchedDrum = !found
          ? findMatchingActiveDrums(parsed.partNumber, lubricantDrums)[0]?.drum
          : undefined;
        const resolvedId = found
          ? found.id
          : matchedDrum
            ? matchedDrum.partId || matchedDrum.id
            : '';
        const suggested = resolvePartSuggestedPrice(
          found,
          matchedDrum,
          entries,
          parsed.partNumber
        );
        const priceEmpty = !row.unitPrice.trim() || Number(row.unitPrice) === 0;
        const switchedPart = Boolean(row.partId && resolvedId && row.partId !== resolvedId);
        return {
          ...row,
          partNumberInput: parsed.partNumber,
          partId: resolvedId,
          description:
            parsed.description ||
            found?.description ||
            matchedDrum?.oilGrade ||
            row.description,
          unitPrice:
            suggested > 0 && (priceEmpty || switchedPart)
              ? String(suggested)
              : row.unitPrice,
        };
      })
    );
    return true;
  };
  const [filterVehicle, setFilterVehicle] = useState('');
  const [filterJobCard, setFilterJobCard] = useState('');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterIssueType, setFilterIssueType] = useState<'all' | VehicleIssueType>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Daily Report / Daily Vehicle Summary state (persisted selected date + compact print/screenshot view)
  const [dailyReportDate, setDailyReportDate] = useState(() => {
    try {
      const saved = window.localStorage.getItem(DAILY_REPORT_DATE_KEY);
      if (saved && /^\d{4}-\d{2}-\d{2}$/.test(saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return getIstDateIso();
  });
  const [compactDailyView, setCompactDailyView] = useState(false);
  const [dailyPrintPreviewOpen, setDailyPrintPreviewOpen] = useState(false);
  const [printFeedback, setPrintFeedback] = useState<string | null>(null);

  const handlePrintDailyReport = async (autoTriggerOsDialog = true) => {
    setPrintFeedback(null);
    setDailyPrintPreviewOpen(true);

    if (!autoTriggerOsDialog) return;

    const html = buildDailyReportPrintableHtml({
      reportDate: dailyReportDate,
      rows: dailyVehicleSummary.rows,
      totals: dailyVehicleSummary.totals,
      language,
    });

    if (isRunningInsideIframe()) {
      setPrintFeedback(t('printIframeBlockedMsg'));
      return;
    }

    const ok = await triggerPrintableIframePrint(html);
    if (!ok) {
      setPrintFeedback(t('printFailedMsg'));
    }
  };

  const handleTriggerPrintFromModal = async () => {
    setPrintFeedback(null);
    const html = buildDailyReportPrintableHtml({
      reportDate: dailyReportDate,
      rows: dailyVehicleSummary.rows,
      totals: dailyVehicleSummary.totals,
      language,
    });
    const ok = await triggerPrintableIframePrint(html);
    if (!ok) {
      setPrintFeedback(t('printPreviewIframeBlockedMsg'));
    }
  };

  const handleDownloadPrintableDailyReport = () => {
    const html = buildDailyReportPrintableHtml({
      reportDate: dailyReportDate,
      rows: dailyVehicleSummary.rows,
      totals: dailyVehicleSummary.totals,
      language,
    });
    downloadPrintableReportHtml(html, dailyReportDate);
    setPrintFeedback(t('printableDownloadedMsg'));
  };

  const handleDailyReportDateChange = (nextDate: string) => {
    setDailyReportDate(nextDate);
    try {
      if (nextDate) {
        window.localStorage.setItem(DAILY_REPORT_DATE_KEY, nextDate);
      }
    } catch {
      // ignore storage errors
    }
  };

  // Smart Monitoring state
  const [smartDaysWindow, setSmartDaysWindow] = useState<'7' | '30' | '90' | 'custom'>('30');
  const [smartFromDate, setSmartFromDate] = useState('');
  const [smartToDate, setSmartToDate] = useState('');
  const [supplierLeadTime, setSupplierLeadTime] = useState<number>(7);
  const [smartSearch, setSmartSearch] = useState('');
  const [smartStatusFilter, setSmartStatusFilter] = useState<string>('all');

  const openEditModal = (entry: VehicleRegisterEntry) => {
    let cat: 'paid' | 'warranty' | 'amc' | 'fms' = 'paid';
    let price = entry.paidPrice;
    if (entry.warrantyPrice > 0) {
      cat = 'warranty';
      price = entry.warrantyPrice;
    } else if (entry.amcPrice > 0) {
      cat = 'amc';
      price = entry.amcPrice;
    } else if (entry.fmsPrice > 0) {
      cat = 'fms';
      price = entry.fmsPrice;
    }
    setEditEntry(entry);
    setEditDate(entry.date);
    setEditVehicleNumber(entry.vehicleNumber);
    setEditJobCardNumber(entry.jobCardNumber);
    setEditPartId(entry.partId || '');
    setEditPartNumber(entry.partNumber || '');
    setEditDescription(entry.description || '');
    setEditRackId(entry.rackId || '');
    setEditQuantity(String(entry.quantity));
    setEditIssueType(entry.issueType === 'OTC' ? 'OTC' : 'FLOOR');
    setEditCategory(cat);
    setEditUnitPrice(String(price));
    setEditRemarks(entry.remarks || '');
    setEditScanningBarcode(false);
    setEditIdempotencyKey(makeIdempotencyKey('jc_edit'));
    setEditError(null);
  };

  const handleEditPartNumberChange = (rawValue: string) => {
    const isStructured = looksLikeStructuredBarcode(rawValue);
    const parsed = isStructured ? parseScannedInputValue(rawValue, language) : null;
    const effectiveCode = parsed?.partNumber || rawValue;
    const typed = effectiveCode.trim().toLowerCase();

    setEditPartNumber(parsed ? parsed.partNumber : rawValue);
    setEditIdempotencyKey(makeIdempotencyKey('jc_edit'));

    const foundPart = parts.find(
      (p) => p.partNumber.toLowerCase() === typed || p.barcode.toLowerCase() === typed
    );
    if (foundPart) {
      const switchedPart = editPartId !== '' && editPartId !== foundPart.id;
      const suggested = resolvePartSuggestedPrice(foundPart, null, entries, foundPart.partNumber);
      const priceEmpty = !editUnitPrice.trim() || Number(editUnitPrice) === 0;
      if (suggested > 0 && (priceEmpty || switchedPart)) {
        setEditUnitPrice(String(suggested));
      }
      setEditPartId(foundPart.id);
      setEditDescription(parsed?.description || foundPart.description);
      const partBals = balances
        .filter((b) => b.partId === foundPart.id && b.currentBalance > 0)
        .sort((a, b) => b.currentBalance - a.currentBalance);
      const keepsCurrentRack =
        editEntry &&
        editEntry.partId === foundPart.id &&
        editEntry.rackId &&
        !isOilDrumRackId(editEntry.rackId);
      if (keepsCurrentRack) {
        setEditRackId(editEntry.rackId || '');
      } else if (partBals[0]) {
        setEditRackId(partBals[0].rackId);
      } else {
        const linkedDrum =
          findMatchingActiveDrumsForPart(foundPart, lubricantDrums).find(
            (d) => d.remainingLitres > 0
          ) ?? findMatchingActiveDrumsForPart(foundPart, lubricantDrums)[0];
        setEditRackId(linkedDrum ? makeOilDrumRackId(linkedDrum.drum.id) : '');
      }
      return;
    }

    const matchedDrums = findMatchingActiveDrums(effectiveCode, lubricantDrums);
    const bestDrum =
      matchedDrums.find((m) => m.remainingLitres > 0) ?? matchedDrums[0];
    if (bestDrum) {
      const nextDrumPartId = bestDrum.drum.partId || bestDrum.drum.id;
      const switchedPart = editPartId !== '' && editPartId !== nextDrumPartId;
      const suggested = resolvePartSuggestedPrice(null, bestDrum.drum, entries, effectiveCode);
      const priceEmpty = !editUnitPrice.trim() || Number(editUnitPrice) === 0;
      if (suggested > 0 && (priceEmpty || switchedPart)) {
        setEditUnitPrice(String(suggested));
      }
      setEditPartId(nextDrumPartId);
      setEditDescription(parsed?.description || bestDrum.drum.oilGrade);
      setEditRackId(makeOilDrumRackId(bestDrum.drum.id));
      return;
    }

    if (parsed?.description) {
      setEditDescription(parsed.description);
    }
    if (
      editEntry &&
      effectiveCode.trim().toUpperCase() === editEntry.partNumber.trim().toUpperCase()
    ) {
      setEditPartId(editEntry.partId || '');
      setEditRackId(editEntry.rackId || '');
    } else {
      setEditPartId('');
    }
  };

  const handleUpdateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editEntry) return;
    setEditError(null);

    const vNum = editVehicleNumber.trim().toUpperCase();
    const jNum = editJobCardNumber.trim().toUpperCase();
    const nextPartNo = editPartNumber.trim().toUpperCase();
    const nextDesc = editDescription.trim() || nextPartNo;
    const nextQty = Number(editQuantity);
    const nextPrice = Math.max(0, Number(editUnitPrice) || 0);

    if (!editDate) {
      setEditError(t('errDateRequired'));
      return;
    }
    if (!vNum || !jNum) {
      setEditError(t('errVehAndJcRequired'));
      return;
    }
    if (!nextPartNo) {
      setEditError(t('vehErrPartNoReq'));
      return;
    }
    if (!Number.isFinite(nextQty) || nextQty <= 0) {
      setEditError(t('errQtyGtZero'));
      return;
    }

    const oldRackId = editEntry.rackId || '';
    const oldDrumId = extractDrumIdFromRackId(oldRackId);
    const nextDrumId = extractDrumIdFromRackId(editRackId);
    const nextPartId =
      editPartId ||
      (nextPartNo === editEntry.partNumber.trim().toUpperCase() ? editEntry.partId : '');
    const sameDrum = Boolean(oldDrumId && nextDrumId && oldDrumId === nextDrumId);
    const sameRackAndPart = Boolean(
      !oldDrumId &&
        !nextDrumId &&
        (editEntry.partId || '') === nextPartId &&
        oldRackId === editRackId
    );
    const sourceChanged = !(sameDrum || sameRackAndPart);

    if (sourceChanged) {
      if (nextDrumId) {
        const matchedDrum = lubricantDrums.find((d) => d.id === nextDrumId);
        const avail = matchedDrum ? computeDrumMetrics(matchedDrum).displayRemainingLitres : 0;
        if (!matchedDrum || matchedDrum.status !== 'ACTIVE' || avail + 1e-9 < nextQty) {
          setEditError(
            language === 'hi'
              ? `चयनित ऑयल ड्रम में पर्याप्त स्टॉक नहीं है (${avail} उपलब्ध, ${nextQty} चाहिए)।`
              : `Insufficient stock in selected oil drum (${avail} available, ${nextQty} requested).`
          );
          return;
        }
      } else {
        if (!nextPartId || !editRackId) {
          setEditError(
            language === 'hi'
              ? 'पार्ट बदलने के लिए कृपया कैटलॉग से सही पार्ट और स्रोत रैक (या ऑयल ड्रम) चुनें।'
              : 'Please select a valid catalog Part and Source Rack (or Oil Drum) when changing the issued part.'
          );
          return;
        }
        const matchedBal = balances.find(
          (b) => b.partId === nextPartId && b.rackId === editRackId
        );
        const avail = matchedBal?.currentBalance ?? 0;
        if (!matchedBal || avail + 1e-9 < nextQty) {
          setEditError(
            language === 'hi'
              ? `चयनित रैक (${matchedBal?.rackCode ?? editRackId}) में पर्याप्त स्टॉक नहीं है (${avail} उपलब्ध, ${nextQty} चाहिए)।`
              : `Insufficient stock in selected rack (${matchedBal?.rackCode ?? editRackId}): ${avail} available, ${nextQty} requested.`
          );
          return;
        }
      }
    } else {
      const delta = nextQty - editEntry.quantity;
      if (delta > 0) {
        if (isOilDrumRackId(oldRackId)) {
          const matchedDrum = lubricantDrums.find((d) => d.id === oldDrumId);
          const avail = matchedDrum ? computeDrumMetrics(matchedDrum).displayRemainingLitres : 0;
          if (!matchedDrum || matchedDrum.status !== 'ACTIVE' || avail + 1e-9 < delta) {
            setEditError(
              `${t('vehErrInsufficientInc')} ${delta}. ${t('vehErrAvailInPrefix')} ${
                matchedDrum?.containerId ?? editEntry.rackCode ?? 'OIL'
              }: ${avail}.`
            );
            return;
          }
        } else {
          const matchedBal = oldRackId
            ? balances.find((b) => b.partId === editEntry.partId && b.rackId === oldRackId)
            : balances
                .filter((b) => b.partId === editEntry.partId && b.currentBalance > 0)
                .sort((a, b) => b.currentBalance - a.currentBalance)[0];
          const avail = matchedBal?.currentBalance ?? 0;
          if (avail < delta) {
            setEditError(
              `${t('vehErrInsufficientInc')} ${delta}. ${t('vehErrAvailInPrefix')} ${
                matchedBal?.rackCode ?? editEntry.rackCode ?? t('storeRackWord')
              }: ${avail}.`
            );
            return;
          }
        }
      }
    }

    try {
      await onUpdateEntry(
        editEntry,
        {
          date: editDate,
          vehicleNumber: vNum,
          jobCardNumber: jNum,
          issueType: editIssueType,
          partId: nextPartId,
          partNumber: nextPartNo,
          description: nextDesc,
          rackId: editRackId,
          quantity: nextQty,
          paidPrice: editCategory === 'paid' ? nextPrice : 0,
          warrantyPrice: editCategory === 'warranty' ? nextPrice : 0,
          amcPrice: editCategory === 'amc' ? nextPrice : 0,
          fmsPrice: editCategory === 'fms' ? nextPrice : 0,
          remarks: editRemarks.trim(),
        },
        editIdempotencyKey || makeIdempotencyKey('jc_edit')
      );
      setEditEntry(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : t('errFailedUpdateVehicle'));
    }
  };

  const toggleEntryForm = () => {
    if (entryFormOpen) {
      setEntryFormOpen(false);
      return;
    }
    setDate(getIstDateIso());
    setFormError(null);
    setSuccessNotice(null);
    if (itemRows.length === 0) {
      setItemRows([createEmptyItemRow()]);
    }
    setEntryFormOpen(true);
  };

  const addItemRows = (count = 1) => {
    setItemRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, () => createEmptyItemRow()),
    ]);
  };

  const removeItemRow = (idx: number) => {
    if (itemRows.length <= 1) {
      setItemRows([createEmptyItemRow()]);
      return;
    }
    setItemRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateItemRow = (idx: number, updates: Partial<NewItemRow>) => {
    setItemRows((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const next = { ...r, ...updates };
        if (updates.partNumberInput !== undefined) {
          const typed = updates.partNumberInput.trim().toLowerCase();
          const found = parts.find(
            (p) =>
              p.partNumber.toLowerCase() === typed ||
              p.barcode.toLowerCase() === typed
          );
          if (found) {
            next.partId = found.id;
            next.description = found.description;
            const partBals = balances
              .filter((b) => b.partId === found.id && b.currentBalance > 0)
              .sort((a, b) => b.currentBalance - a.currentBalance);
            const bestRack = partBals[0];
            const linkedDrums = findMatchingActiveDrumsForPart(found, lubricantDrums);
            const linkedDrum =
              linkedDrums.find((d) => d.remainingLitres > 0) ?? linkedDrums[0];
            if (bestRack) {
              next.rackId = bestRack.rackId;
            } else {
              next.rackId = linkedDrum ? makeOilDrumRackId(linkedDrum.drum.id) : '';
            }
            const suggested = resolvePartSuggestedPrice(
              found,
              linkedDrum?.drum ?? null,
              entries,
              found.partNumber
            );
            const priceEmpty = !r.unitPrice.trim() || Number(r.unitPrice) === 0;
            const switchedPart = Boolean(r.partId && r.partId !== found.id);
            if (suggested > 0 && (priceEmpty || switchedPart)) {
              next.unitPrice = String(suggested);
            }
          } else {
            const matchedDrums = findMatchingActiveDrums(updates.partNumberInput, lubricantDrums);
            const bestDrum =
              matchedDrums.find((m) => m.remainingLitres > 0) ?? matchedDrums[0];
            if (bestDrum) {
              const drumPartId = bestDrum.drum.partId || bestDrum.drum.id;
              next.partId = drumPartId;
              next.description = bestDrum.drum.oilGrade;
              next.rackId = makeOilDrumRackId(bestDrum.drum.id);
              const suggested = resolvePartSuggestedPrice(
                null,
                bestDrum.drum,
                entries,
                updates.partNumberInput
              );
              const priceEmpty = !r.unitPrice.trim() || Number(r.unitPrice) === 0;
              const switchedPart = Boolean(r.partId && r.partId !== drumPartId);
              if (suggested > 0 && (priceEmpty || switchedPart)) {
                next.unitPrice = String(suggested);
              }
            } else {
              next.partId = '';
              next.description = '';
              next.rackId = '';
            }
          }
        }
        return next;
      })
    );
  };

  const handleSelectAutocomplete = (idx: number, part: Part) => {
    const partBals = balances
      .filter((b) => b.partId === part.id && b.currentBalance > 0)
      .sort((a, b) => b.currentBalance - a.currentBalance);
    const bestRack = partBals[0];
    const linkedDrum = !bestRack
      ? findMatchingActiveDrumsForPart(part, lubricantDrums).find((d) => d.remainingLitres > 0)
      : undefined;
    const suggested = resolvePartSuggestedPrice(
      part,
      linkedDrum?.drum ?? null,
      entries,
      part.partNumber
    );
    setItemRows((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const priceEmpty = !r.unitPrice.trim() || Number(r.unitPrice) === 0;
        const switchedPart = Boolean(r.partId && r.partId !== part.id);
        return {
          ...r,
          partNumberInput: part.partNumber,
          partId: part.id,
          description: part.description,
          rackId: bestRack?.rackId ?? (linkedDrum ? makeOilDrumRackId(linkedDrum.drum.id) : ''),
          unitPrice:
            suggested > 0 && (priceEmpty || switchedPart)
              ? String(suggested)
              : r.unitPrice,
        };
      })
    );
  };

  const handleSelectDrumAutocomplete = (idx: number, match: DrumLookupMatch) => {
    const drumPartId = match.drum.partId || match.drum.id;
    const suggested = resolvePartSuggestedPrice(
      null,
      match.drum,
      entries,
      match.code || match.drum.containerId
    );
    setItemRows((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const priceEmpty = !r.unitPrice.trim() || Number(r.unitPrice) === 0;
        const switchedPart = Boolean(r.partId && r.partId !== drumPartId);
        return {
          ...r,
          partNumberInput: match.code || match.drum.containerId,
          partId: drumPartId,
          description: match.drum.oilGrade,
          rackId: makeOilDrumRackId(match.drum.id),
          unitPrice:
            suggested > 0 && (priceEmpty || switchedPart)
              ? String(suggested)
              : r.unitPrice,
        };
      })
    );
  };

  const entryDraftTotals = useMemo(() => {
    let filledCount = 0;
    let totalQty = 0;
    let grandTotal = 0;
    for (const row of itemRows) {
      if (row.partNumberInput.trim()) filledCount += 1;
      const q = Math.max(0, Number(row.quantity) || 0);
      const p = Math.max(0, Number(row.unitPrice) || 0);
      if (row.partNumberInput.trim()) {
        totalQty += q;
        grandTotal += q * p;
      }
    }
    return {
      filledCount,
      totalQty: roundDisplayQty(totalQty),
      grandTotal: roundDisplayMoney(grandTotal),
    };
  }, [itemRows]);

  const handleSaveEntries = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessNotice(null);
    const vNum = vehicleNumber.trim().toUpperCase();
    const jNum = jobCardNumber.trim().toUpperCase();
    if (!date) {
      setFormError(t('errDateRequired'));
      return;
    }
    if (!vNum) {
      setFormError(t('errVehRequired'));
      return;
    }
    if (!jNum) {
      setFormError(t('errJcRequired'));
      return;
    }

    const activeRows = itemRows.filter(
      (row) =>
        row.partNumberInput.trim() !== '' ||
        (Number(row.unitPrice) || 0) > 0 ||
        (Number(row.quantity) || 1) !== 1
    );

    if (activeRows.length === 0) {
      setFormError(t('errMinOnePart'));
      return;
    }

    const payload: Array<{
      idempotencyKey?: string;
      date: string;
      vehicleNumber: string;
      partId: string;
      partNumber: string;
      description: string;
      quantity: number;
      jobCardNumber: string;
      issueType?: VehicleIssueType;
      paidPrice: number;
      warrantyPrice: number;
      amcPrice: number;
      fmsPrice: number;
      rackId?: string;
      drumId?: string;
    }> = [];

    const partNumMap = new Map(parts.map((p) => [p.partNumber.trim().toUpperCase(), p]));
    const requestedByPartRack = new Map<string, number>();
    const requestedByDrum = new Map<string, number>();

    for (let i = 0; i < activeRows.length; i++) {
      const row = activeRows[i];
      const typedNum = row.partNumberInput.trim().toUpperCase();
      if (!typedNum) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('vehErrPartNoReq')}`);
        return;
      }

      const part =
        partNumMap.get(typedNum) ??
        parts.find((p) => p.barcode.trim().toUpperCase() === typedNum);
      const drumMatches = part
        ? (() => {
            const linked = findMatchingActiveDrumsForPart(part, lubricantDrums);
            return linked.length > 0 ? linked : findMatchingActiveDrums(typedNum, lubricantDrums);
          })()
        : findMatchingActiveDrums(typedNum, lubricantDrums);

      const qty = Number(row.quantity) || 0;
      if (qty <= 0) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('errQtyGtZero')}`);
        return;
      }

      const price = Math.max(0, Number(row.unitPrice) || 0);
      const selectedOilRackDrumId = extractDrumIdFromRackId(row.rackId);
      const partBals = part
        ? balances
            .filter((b) => b.partId === part.id && b.currentBalance > 0)
            .sort((a, b) => b.currentBalance - a.currentBalance)
        : [];
      const explicitlyPickedSpareBal =
        part && row.rackId && !isOilDrumRackId(row.rackId)
          ? partBals.find((b) => b.rackId === row.rackId)
          : undefined;
      const pickedDrumMatch = selectedOilRackDrumId
        ? drumMatches.find((m) => m.drum.id === selectedOilRackDrumId)
        : undefined;

      const resolvedPartId = part?.id ?? '';
      const resolvedDescription = part?.description || row.customDescription?.trim() || typedNum;
      const resolvedRackId = part
        ? (explicitlyPickedSpareBal?.rackId || partBals[0]?.rackId || row.rackId)
        : (row.customRackCode?.trim().toUpperCase() || row.rackId || 'OTC');

      // Resolve whether this row should deduct from a regular spare rack or an Oil Room drum
      const useOilDrum =
        Boolean(pickedDrumMatch) ||
        (!explicitlyPickedSpareBal && partBals.length === 0 && drumMatches.length > 0);

      if (useOilDrum) {
        const targetDrumMatch =
          pickedDrumMatch ??
          drumMatches.find((m) => m.remainingLitres > 0) ??
          drumMatches[0];
        if (!targetDrumMatch || targetDrumMatch.remainingLitres <= 0) {
          setFormError(
            `${t('errRowPrefix')} ${i + 1}: ${t('vehErrOutOfStockPrefix')} ${getDrumDisplayCode(targetDrumMatch?.drum ?? { partNumber: typedNum, containerId: '', oilGrade: typedNum })} ${t('vehErrOutOfStockBody')}`
          );
          return;
        }
        const prevDrumReq = requestedByDrum.get(targetDrumMatch.drum.id) ?? 0;
        const cumulativeDrumReq = roundLubricantQty(prevDrumReq + qty);
        if (targetDrumMatch.remainingLitres + 0.001 < cumulativeDrumReq) {
          setFormError(
            `${t('errRowPrefix')} ${i + 1}: ${t('vehErrExceedsPrefix')} (${cumulativeDrumReq}) ${t('vehErrExceedsMid')} (${targetDrumMatch.remainingLitres}) ${t('vehErrForPart')} ${getDrumDisplayCode(targetDrumMatch.drum)} ${t('vehErrInRack')} ${targetDrumMatch.drum.rackLocation}.`
          );
          return;
        }
        requestedByDrum.set(targetDrumMatch.drum.id, cumulativeDrumReq);

        payload.push({
          idempotencyKey: `veh_${row.id}`,
          date,
          vehicleNumber: vNum,
          partId: part?.id || targetDrumMatch.drum.partId || targetDrumMatch.drum.id,
          partNumber: part?.partNumber || getDrumDisplayCode(targetDrumMatch.drum) || typedNum,
          description: part?.description || targetDrumMatch.drum.oilGrade,
          quantity: roundLubricantQty(qty),
          jobCardNumber: jNum,
          issueType: row.issueType,
          paidPrice: row.category === 'paid' ? price : 0,
          warrantyPrice: row.category === 'warranty' ? price : 0,
          amcPrice: row.category === 'amc' ? price : 0,
          fmsPrice: row.category === 'fms' ? price : 0,
          rackId: makeOilDrumRackId(targetDrumMatch.drum.id),
          drumId: targetDrumMatch.drum.id,
        });
        continue;
      }

      if (!part) {
        payload.push({
          idempotencyKey: `veh_${row.id}`,
          date,
          vehicleNumber: vNum,
          partId: '',
          partNumber: typedNum,
          description: row.customDescription?.trim() || typedNum,
          quantity: qty,
          jobCardNumber: jNum,
          issueType: row.issueType,
          paidPrice: row.category === 'paid' ? price * qty : 0,
          warrantyPrice: row.category === 'warranty' ? price * qty : 0,
          amcPrice: row.category === 'amc' ? price * qty : 0,
          fmsPrice: row.category === 'fms' ? price * qty : 0,
          rackId: row.customRackCode?.trim().toUpperCase() || row.rackId || 'OTC',
        });
        continue;
      }

      const totalAvail = partBals.reduce((acc, b) => acc + b.currentBalance, 0);
      const targetBal = explicitlyPickedSpareBal ?? partBals[0];

      if (totalAvail <= 0 || !targetBal || targetBal.currentBalance <= 0) {
        setFormError(
          `${t('errRowPrefix')} ${i + 1}: ${t('vehErrOutOfStockPrefix')} ${part.partNumber} ${t('vehErrOutOfStockBody')}`
        );
        return;
      }

      const rackKey = `${part.id}__${targetBal.rackId}`;
      const prevRequested = requestedByPartRack.get(rackKey) ?? 0;
      const cumulativeRequested = prevRequested + qty;

      if (targetBal.currentBalance < cumulativeRequested) {
        setFormError(
          `${t('errRowPrefix')} ${i + 1}: ${t('vehErrExceedsPrefix')} (${cumulativeRequested}) ${t('vehErrExceedsMid')} (${targetBal.currentBalance}) ${t('vehErrForPart')} ${part.partNumber} ${t('vehErrInRack')} ${targetBal.rackCode}.`
        );
        return;
      }

      requestedByPartRack.set(rackKey, cumulativeRequested);

      payload.push({
        idempotencyKey: `veh_${row.id}`,
        date,
        vehicleNumber: vNum,
        partId: part.id,
        partNumber: part.partNumber,
        description: part.description,
        quantity: qty,
        jobCardNumber: jNum,
        issueType: row.issueType,
        paidPrice: row.category === 'paid' ? price : 0,
        warrantyPrice: row.category === 'warranty' ? price : 0,
        amcPrice: row.category === 'amc' ? price : 0,
        fmsPrice: row.category === 'fms' ? price : 0,
        rackId: targetBal.rackId,
      });
    }

    try {
      const convertedRef = linkedEstimate;
      const saveOptions: {
        linkedEstimateId?: string;
        linkedEstimateNumber?: string;
        linkedDraftId?: string;
      } = {};
      if (convertedRef) {
        saveOptions.linkedEstimateId = convertedRef.id;
        saveOptions.linkedEstimateNumber = convertedRef.number;
      }
      if (activeDraftId) {
        saveOptions.linkedDraftId = activeDraftId;
      }
      await onSaveEntries(
        payload,
        Object.keys(saveOptions).length > 0 ? saveOptions : undefined
      );
      if (convertedRef) {
        if (onEstimateJobCardSaved) {
          await onEstimateJobCardSaved(convertedRef.id, jNum);
        }
        setLinkedEstimate(null);
      }
      const hadDraft = Boolean(activeDraftId);
      setActiveDraftId(null);
      setAddingToJobCardLabel(null);
      setDraftNotes('');
      setSuccessNotice(
        convertedRef
          ? `${t('vehSuccessIssuedPrefix')} ${payload.length} ${t('vehSuccessPartsForVeh')} ${vNum} (${t('estJcPrefix')} ${jNum}) ${t('vehSuccessFromEst')} ${convertedRef.number}. ${t('vehSuccessStockDeducted')}`
          : hadDraft
            ? language === 'hi'
              ? `${payload.length} पार्ट ${vNum} (${jNum}) के लिए इश्यू हो गए और ड्राफ्ट बंद कर दिया गया। स्टॉक कट गया।`
              : `Issued ${payload.length} parts for ${vNum} (${jNum}) and closed the draft. Stock deducted.`
            : `${t('vehSuccessIssuedPrefix')} ${payload.length} ${t('vehSuccessPartsForVeh')} ${vNum} (${t('estJcPrefix')} ${jNum}). ${t('vehSuccessStockDeducted')}`
      );
      setVehicleNumber('');
      setJobCardNumber('');
      setItemRows([createEmptyItemRow()]);
      try {
        window.localStorage.removeItem(VEHICLE_FORM_DRAFT_KEY);
      } catch {
        // ignore
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errFailedSaveVehicle'));
    }
  };

  // Filtered entries for All Records (ledger) with Vehicle-wise and Job Card-wise filtering retained
  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (filterVehicle && e.vehicleNumber !== filterVehicle) return false;
      if (filterJobCard && e.jobCardNumber !== filterJobCard) return false;
      if (fromDate && e.date < fromDate) return false;
      if (toDate && e.date > toDate) return false;
      if (filterIssueType !== 'all' && e.issueType !== filterIssueType) return false;
      if (filterCategory !== 'all') {
        if (filterCategory === 'paid' && e.paidPrice <= 0) return false;
        if (filterCategory === 'warranty' && e.warrantyPrice <= 0) return false;
        if (filterCategory === 'amc' && e.amcPrice <= 0) return false;
        if (filterCategory === 'fms' && e.fmsPrice <= 0) return false;
      }
      if (q) {
        const hit =
          e.vehicleNumber.toLowerCase().includes(q) ||
          e.jobCardNumber.toLowerCase().includes(q) ||
          e.partNumber.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q) ||
          (e.issueType ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [entries, searchQuery, filterVehicle, filterJobCard, filterCategory, filterIssueType, fromDate, toDate]);

  // Daily Vehicle Summary Data for Daily Reports (dateWise)
  const dailyVehicleSummary = useMemo(() => {
    const targetDate = dailyReportDate || getIstDateIso();
    return computeDailyVehicleReport(entries, targetDate);
  }, [entries, dailyReportDate]);

  // Monthly Report Summary Data (monthly)
  const monthlySummary = useMemo(() => {
    const map = new Map<string, {
      month: string;
      totalQty: number;
      paid: number;
      warranty: number;
      amc: number;
      fms: number;
    }>();

    for (const e of entries) {
      const monthKey = (e.date ?? '').slice(0, 7) || 'Unknown';
      const existing = map.get(monthKey) ?? {
        month: monthKey,
        totalQty: 0,
        paid: 0,
        warranty: 0,
        amc: 0,
        fms: 0,
      };

      existing.totalQty += e.quantity;
      if (e.paidPrice > 0) existing.paid += e.quantity * e.paidPrice;
      if (e.warrantyPrice > 0) existing.warranty += e.quantity * e.warrantyPrice;
      if (e.amcPrice > 0) existing.amc += e.quantity * e.amcPrice;
      if (e.fmsPrice > 0) existing.fms += e.quantity * e.fmsPrice;

      map.set(monthKey, existing);
    }

    const rows = Array.from(map.values())
      .sort((a, b) => b.month.localeCompare(a.month))
      .map((r) => {
        const paidR = roundDisplayMoney(r.paid);
        const warrantyR = roundDisplayMoney(r.warranty);
        const amcR = roundDisplayMoney(r.amc);
        const fmsR = roundDisplayMoney(r.fms);
        return {
          ...r,
          totalQty: roundDisplayQty(r.totalQty),
          paid: paidR,
          warranty: warrantyR,
          amc: amcR,
          fms: fmsR,
          grandTotal: roundDisplayMoney(paidR + warrantyR + amcR + fmsR),
        };
      });

    let totalQty = 0;
    let paid = 0;
    let warranty = 0;
    let amc = 0;
    let fms = 0;
    let grandTotal = 0;

    for (const r of rows) {
      totalQty += r.totalQty;
      paid += r.paid;
      warranty += r.warranty;
      amc += r.amc;
      fms += r.fms;
      grandTotal += r.grandTotal;
    }

    return {
      rows,
      totals: {
        totalQty: roundDisplayQty(totalQty),
        paid: roundDisplayMoney(paid),
        warranty: roundDisplayMoney(warranty),
        amc: roundDisplayMoney(amc),
        fms: roundDisplayMoney(fms),
        grandTotal: roundDisplayMoney(grandTotal),
      },
    };
  }, [entries]);

  // Financial Summary Data (financialSummary)
  const financialTotals = useMemo(() => {
    let paidAmt = 0;
    let warrantyAmt = 0;
    let amcAmt = 0;
    let fmsAmt = 0;
    let totalQty = 0;

    for (const e of entries) {
      totalQty += e.quantity;
      if (e.paidPrice > 0) paidAmt += e.quantity * e.paidPrice;
      if (e.warrantyPrice > 0) warrantyAmt += e.quantity * e.warrantyPrice;
      if (e.amcPrice > 0) amcAmt += e.quantity * e.amcPrice;
      if (e.fmsPrice > 0) fmsAmt += e.quantity * e.fmsPrice;
    }
    const paidR = roundDisplayMoney(paidAmt);
    const warrantyR = roundDisplayMoney(warrantyAmt);
    const amcR = roundDisplayMoney(amcAmt);
    const fmsR = roundDisplayMoney(fmsAmt);
    const grandTotal = roundDisplayMoney(paidR + warrantyR + amcR + fmsR);
    return {
      totalQty: roundDisplayQty(totalQty),
      paidAmt: paidR,
      warrantyAmt: warrantyR,
      amcAmt: amcR,
      fmsAmt: fmsR,
      grandTotal,
    };
  }, [entries]);

  const uniqueVehicles = useMemo(
    () => Array.from(new Set(entries.map((e) => e.vehicleNumber))).sort(),
    [entries]
  );
  const uniqueJobCards = useMemo(
    () => Array.from(new Set(entries.map((e) => e.jobCardNumber))).sort(),
    [entries]
  );

  const totals = useMemo(() => {
    let qty = 0;
    let paidAmt = 0;
    let warrantyAmt = 0;
    let amcAmt = 0;
    let fmsAmt = 0;
    for (const e of filteredEntries) {
      qty += e.quantity;
      if (e.paidPrice > 0) paidAmt += e.quantity * e.paidPrice;
      if (e.warrantyPrice > 0) warrantyAmt += e.quantity * e.warrantyPrice;
      if (e.amcPrice > 0) amcAmt += e.quantity * e.amcPrice;
      if (e.fmsPrice > 0) fmsAmt += e.quantity * e.fmsPrice;
    }
    const paidR = roundDisplayMoney(paidAmt);
    const warrantyR = roundDisplayMoney(warrantyAmt);
    const amcR = roundDisplayMoney(amcAmt);
    const fmsR = roundDisplayMoney(fmsAmt);
    const grandTotal = roundDisplayMoney(paidR + warrantyR + amcR + fmsR);
    return {
      qty: roundDisplayQty(qty),
      paidAmt: paidR,
      warrantyAmt: warrantyR,
      amcAmt: amcR,
      fmsAmt: fmsR,
      grandTotal,
    };
  }, [filteredEntries]);

  // Smart Monitoring Analytics computation (excludes transfers, deletes, reversals & duplicates)
  const smartAnalysis = useMemo(() => {
    let daysWindow = 30;
    const nowIso = getIstDateIso();
    let cutoffDate = getIstDateOffsetIso(-30);
    let endDate: string | undefined;

    if (smartDaysWindow === '7') {
      daysWindow = 7;
      cutoffDate = getIstDateOffsetIso(-7);
    } else if (smartDaysWindow === '90') {
      daysWindow = 90;
      cutoffDate = getIstDateOffsetIso(-90);
    } else if (smartDaysWindow === 'custom' && smartFromDate) {
      cutoffDate = smartFromDate;
      endDate = smartToDate || nowIso;
      const diff = Math.max(
        1,
        Math.round((new Date(endDate).getTime() - new Date(smartFromDate).getTime()) / 86400000)
      );
      daysWindow = diff;
    }

    const computed = computeSmartStockMonitoring({
      parts,
      balances,
      movements,
      cutoffDate,
      endDate,
      daysWindow,
      leadTimeDays: supplierLeadTime,
    });

    const filteredItems = computed.items.filter((item) => {
      if (smartStatusFilter === 'fast_moving' && item.movementClass !== 'fast_moving') return false;
      if (smartStatusFilter === 'slow_moving' && item.movementClass !== 'slow_moving') return false;
      if (smartStatusFilter === 'non_moving' && item.movementClass !== 'non_moving') return false;
      if (smartStatusFilter === 'low_stock' && !item.isLowStock) return false;
      if (smartStatusFilter === 'out_of_stock' && !item.isOutOfStock) return false;

      if (smartSearch) {
        const q = smartSearch.toLowerCase();
        const hit =
          item.part.partNumber.toLowerCase().includes(q) ||
          item.part.description.toLowerCase().includes(q) ||
          item.part.category.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    return {
      items: filteredItems,
      counts: computed.counts,
      daysWindow: computed.daysWindow,
    };
  }, [parts, balances, movements, smartDaysWindow, smartFromDate, smartToDate, supplierLeadTime, smartSearch, smartStatusFilter]);

  const handleExport = () => {
    if (activeTab === 'smartMonitoring') {
      const rows = smartAnalysis.items.map((i) => ({
        'Part Number': i.part.partNumber,
        'Part Description': i.part.description,
        'Category': i.part.category,
        'Current Stock': i.currentStock,
        'Total Issued': i.totalIssued,
        'Last Issue Date': i.lastIssueDate,
        'Avg Daily Usage': i.avgDailyUsage,
        'Status': i.status,
        'Suggested Reorder Qty': i.suggestedReorder,
      }));
      triggerXlsxDownload(
        [{ name: 'Smart Stock Monitoring', rows }],
        'rackstock-smart-monitoring.xlsx'
      );
      return;
    }

    if (activeTab === 'dateWise') {
      const exportRows = dailyVehicleSummary.rows.map((r) => ({
        'Date': r.date,
        'Vehicle Number': r.vehicleNumber,
        'Job Card Number': r.jobCardNumber,
        'Paid': r.paid,
        'Warranty': r.warranty,
        'AMC': r.amc,
        'FMS': r.fms,
        'Grand Total': r.grandTotal,
      }));
      exportRows.push({
        'Date': 'TOTAL',
        'Vehicle Number': '',
        'Job Card Number': '',
        'Paid': dailyVehicleSummary.totals.paid,
        'Warranty': dailyVehicleSummary.totals.warranty,
        'AMC': dailyVehicleSummary.totals.amc,
        'FMS': dailyVehicleSummary.totals.fms,
        'Grand Total': dailyVehicleSummary.totals.grandTotal,
      });
      triggerXlsxDownload(
        [{ name: `Daily_Summary_${dailyReportDate}`, rows: exportRows }],
        `RackStock_Daily_Vehicle_Report_${dailyReportDate}.xlsx`
      );
      return;
    }

    if (activeTab === 'monthly') {
      const exportRows = monthlySummary.rows.map((r) => ({
        'Month': r.month,
        'Total Quantity': r.totalQty,
        'Paid': r.paid,
        'Warranty': r.warranty,
        'AMC': r.amc,
        'FMS': r.fms,
        'Grand Total': r.grandTotal,
      }));
      exportRows.push({
        'Month': 'TOTAL',
        'Total Quantity': monthlySummary.totals.totalQty,
        'Paid': monthlySummary.totals.paid,
        'Warranty': monthlySummary.totals.warranty,
        'AMC': monthlySummary.totals.amc,
        'FMS': monthlySummary.totals.fms,
        'Grand Total': monthlySummary.totals.grandTotal,
      });
      triggerXlsxDownload(
        [{ name: 'Monthly_Report', rows: exportRows }],
        'RackStock_Monthly_Report.xlsx'
      );
      return;
    }

    if (activeTab === 'financialSummary') {
      const exportRows = [
        { 'Metric': 'Total Entries', 'Value': entries.length },
        { 'Metric': 'Total Quantity Issued', 'Value': financialTotals.totalQty },
        { 'Metric': 'Paid Amount', 'Value': financialTotals.paidAmt },
        { 'Metric': 'Warranty Amount', 'Value': financialTotals.warrantyAmt },
        { 'Metric': 'AMC Amount', 'Value': financialTotals.amcAmt },
        { 'Metric': 'FMS Amount', 'Value': financialTotals.fmsAmt },
        { 'Metric': 'Grand Total', 'Value': financialTotals.grandTotal },
      ];
      triggerXlsxDownload(
        [{ name: 'Financial_Summary', rows: exportRows }],
        'RackStock_Financial_Summary.xlsx'
      );
      return;
    }

    if (activeTab === 'drafts') {
      const exportRows = drafts.map((d) => {
        const filled = d.items.filter((it) => it.partNumberInput.trim());
        const totalQty = roundDisplayQty(
          filled.reduce((sum, it) => sum + Math.max(0, Number(it.quantity) || 0), 0)
        );
        const estVal = roundDisplayMoney(
          filled.reduce(
            (sum, it) =>
              sum +
              Math.max(0, Number(it.quantity) || 0) *
                Math.max(0, Number(it.unitPrice) || 0),
            0
          )
        );
        return {
          'Date': d.date,
          'Vehicle Number': d.vehicleNumber,
          'Job Card Number': d.jobCardNumber,
          'Parts Count': filled.length,
          'Total Quantity': totalQty,
          'Estimated Value': estVal,
          'Notes': d.notes || '',
          'Created By': d.createdBy,
          'Updated At': d.updatedAt ? new Date(d.updatedAt).toLocaleString('en-IN') : '',
        };
      });
      triggerXlsxDownload(
        [{ name: 'Job_Card_Drafts', rows: exportRows }],
        'RackStock_Job_Card_Drafts.xlsx'
      );
      return;
    }

    exportVehicleRegisterToExcel(filteredEntries, `Vehicle_Register_${activeTab}.xlsx`);
  };

  return (
    <div className="space-y-6">
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
            <Truck className="w-7 h-7 text-blue-700 dark:text-blue-400" />
            <span>{t('vehicleRegisterTitle')}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('vehicleRegisterSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleExport}
            className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>
              {activeTab === 'smartMonitoring'
                ? t('exportSmartExcel')
                : activeTab === 'dateWise'
                ? t('exportDailyReportBtn')
                : activeTab === 'monthly'
                ? t('exportMonthlyExcelBtn')
                : activeTab === 'financialSummary'
                ? t('exportFinancialExcelBtn')
                : t('exportVehicleExcel')}
            </span>
          </button>

          {canOperate && (
            <button
              type="button"
              onClick={toggleEntryForm}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                entryFormOpen
                  ? 'rs-btn-secondary'
                  : 'rs-btn-primary'
              }`}
            >
              {entryFormOpen ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{entryFormOpen ? t('close') : t('addVehicleEntry')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline Row-Wise Multi-Part Vehicle Issue Entry Panel (No Pop-up) */}
      {canOperate && entryFormOpen && (
        <div
          ref={entryFormPanelRef}
          className="rs-reveal rs-surface border-blue-200/80 dark:border-blue-900/70 rounded-2xl overflow-hidden print:hidden scroll-mt-4"
        >
          <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-slate-800 bg-blue-50/50 dark:bg-blue-950/20 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('addVehicleEntry')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('vehFormSubtitle')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono">
              <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                {t('partsColonPrefix')} <strong>{entryDraftTotals.filledCount}</strong> / {itemRows.length}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                {t('qtyShortPrefix')} <strong>{entryDraftTotals.totalQty}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-md bg-blue-700 text-white font-semibold">
                {t('totalColonPrefix')} ₹{entryDraftTotals.grandTotal.toLocaleString()}
              </span>
            </div>
          </div>

          <form onSubmit={handleSaveEntries} className="p-5 space-y-5">
            {activeDraftId && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>
                    {language === 'hi'
                      ? 'ड्राफ्ट मोड — अभी स्टॉक नहीं कटा है। और पार्ट जोड़ें, "ड्राफ्ट में सेव करें" दबाएँ, या तैयार होने पर "सेव और इश्यू" करें।'
                      : 'Editing saved Draft — stock is NOT deducted yet. Add/edit parts, Save Draft again, or click Save & Issue when ready.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetFormToBlank}
                  className="text-xs font-semibold text-amber-800 dark:text-amber-300 hover:underline shrink-0"
                >
                  {language === 'hi' ? 'नया खाली फॉर्म' : 'New Blank'}
                </button>
              </div>
            )}

            {!activeDraftId && addingToJobCardLabel && (
              <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Plus className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>
                    {language === 'hi' ? (
                      <>
                        जॉब कार्ड <strong className="font-mono">{addingToJobCardLabel}</strong> में नए पार्ट जोड़ रहे हैं।
                      </>
                    ) : (
                      <>
                        Adding more parts to Job Card <strong className="font-mono">{addingToJobCardLabel}</strong>.
                      </>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetFormToBlank}
                  className="text-xs font-semibold text-blue-700 dark:text-blue-300 hover:underline shrink-0"
                >
                  {language === 'hi' ? 'साफ़ करें' : 'Clear'}
                </button>
              </div>
            )}

            {linkedEstimate && (
              <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>
                    {t('vehPreFilledPrefix')} <strong className="font-mono">{linkedEstimate.number}</strong>
                    {linkedEstimate.customerName ? ` (${linkedEstimate.customerName})` : ''}. {t('vehPreFilledHint')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setLinkedEstimate(null)}
                  className="text-xs font-medium text-blue-700 dark:text-blue-300 hover:underline shrink-0"
                >
                  {t('unlinkEstimateBtn')}
                </button>
              </div>
            )}

            {formError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-900 dark:text-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            {successNotice && (
              <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{successNotice}</span>
              </div>
            )}

            {/* Common Vehicle & Job Card Header */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('date')} *
                </label>
                <input
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('vehicleNumber')} *
                </label>
                <input
                  type="text"
                  required
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value)}
                  placeholder=""
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('jobCardNumber')} *
                </label>
                <input
                  type="text"
                  required
                  value={jobCardNumber}
                  onChange={(e) => setJobCardNumber(e.target.value)}
                  placeholder=""
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase"
                />
              </div>
            </div>

            {onSaveDraft && (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  {language === 'hi' ? 'ड्राफ्ट नोट्स (वैकल्पिक — जैसे मैकेनिक का नाम / काम)' : 'Draft Notes (Optional — e.g. mechanic name / pending work)'}
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder={language === 'hi' ? 'वैकल्पिक टिप्पणी...' : 'Optional note...'}
                  className="w-full min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
            )}

            {/* Row-Wise Parts Table */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  {t('partsListRowWise')}
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => addItemRows(1)}
                    className="min-h-[34px] px-3 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/70 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('addRow')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addItemRows(5)}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('fiveRowsBtn')}</span>
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1220px] text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                        <th className="py-2.5 pl-3 pr-2 w-10 min-w-[40px] text-center whitespace-nowrap">#</th>
                        <th className="py-2.5 px-2 min-w-[230px] whitespace-nowrap">{t('partNumber')} *</th>
                        <th className="py-2.5 px-2 min-w-[210px] whitespace-nowrap">{t('partDescAndStock')}</th>
                        <th className="py-2.5 px-2 min-w-[175px] whitespace-nowrap">{t('vehRackCol')}</th>
                        <th className="py-2.5 px-2 min-w-[96px] whitespace-nowrap">{t('quantity')} *</th>
                        <th className="py-2.5 px-2 min-w-[128px] whitespace-nowrap">{t('floorOtcLabel')}</th>
                        <th className="py-2.5 px-2 min-w-[144px] whitespace-nowrap">{t('vehCategoryCol')}</th>
                        <th className="py-2.5 px-2 min-w-[132px] whitespace-nowrap">{t('unitPriceInrLabel')}</th>
                        <th className="py-2.5 px-2 min-w-[104px] text-right whitespace-nowrap">{t('amountLabel')}</th>
                        <th className="py-2.5 pl-2 pr-3 w-11 min-w-[44px] text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {itemRows.map((row, idx) => {
                        const typed = row.partNumberInput.trim().toLowerCase();
                        const matchedPart = typed
                          ? parts.find(
                              (p) =>
                                p.partNumber.toLowerCase() === typed ||
                                p.barcode.toLowerCase() === typed
                            )
                          : null;

                        const matchedDrums = typed
                          ? matchedPart
                            ? (() => {
                                const linked = findMatchingActiveDrumsForPart(
                                  matchedPart,
                                  lubricantDrums
                                );
                                return linked.length > 0
                                  ? linked
                                  : findMatchingActiveDrums(row.partNumberInput, lubricantDrums);
                              })()
                            : findMatchingActiveDrums(row.partNumberInput, lubricantDrums)
                          : [];

                        const primaryDrum = matchedDrums[0] ?? null;
                        const isMatchedItem = Boolean(matchedPart || primaryDrum);

                        const suggestions =
                          typed && !isMatchedItem
                            ? parts
                                .filter(
                                  (p) =>
                                    p.partNumber.toLowerCase().includes(typed) ||
                                    p.description.toLowerCase().includes(typed) ||
                                    p.barcode.toLowerCase().includes(typed)
                                )
                                .slice(0, 6)
                            : [];
                        const drumSuggestions =
                          typed && !isMatchedItem
                            ? searchActiveDrumSuggestions(row.partNumberInput, lubricantDrums, 5)
                            : [];

                        const partBalances = matchedPart
                          ? balances
                              .filter((b) => b.partId === matchedPart.id && b.currentBalance > 0)
                              .sort((a, b) => b.currentBalance - a.currentBalance)
                          : [];

                        const rackOptions: Array<{
                          value: string;
                          label: string;
                          badge: string;
                          balance: number;
                        }> = [
                          ...partBalances.map((b) => ({
                            value: b.rackId,
                            label: `${b.rackCode} (${b.currentBalance})`,
                            badge: `${b.rackCode} (${b.currentBalance})`,
                            balance: b.currentBalance,
                          })),
                          ...matchedDrums
                            .filter((m) => m.remainingLitres > 0)
                            .map((m) => ({
                              value: makeOilDrumRackId(m.drum.id),
                              label: `${m.drum.rackLocation} · ${m.drum.containerId} (${m.remainingLitres} ${m.unitLabel})`,
                              badge: `${m.drum.rackLocation} (${m.remainingLitres} ${m.unitLabel})`,
                              balance: m.remainingLitres,
                            })),
                        ];

                        const totalAvail = roundLubricantQty(
                          rackOptions.reduce((acc, opt) => acc + opt.balance, 0)
                        );
                        const selectedRackOpt =
                          rackOptions.find((opt) => opt.value === row.rackId) ?? rackOptions[0];
                        const displayDescription =
                          matchedPart?.description || primaryDrum?.drum.oilGrade || '';
                        const displayUnit = matchedPart
                          ? matchedPart.unit
                          : primaryDrum?.unitLabel || 'L';

                        const rowQty = Math.max(0, Number(row.quantity) || 0);
                        const rowPrice = Math.max(0, Number(row.unitPrice) || 0);
                        const rowAmount = rowQty * rowPrice;

                        return (
                          <tr
                            key={row.id}
                            className="align-top bg-white dark:bg-slate-900 hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                          >
                            <td className="py-2.5 pl-3 pr-2 text-center font-mono text-slate-400 pt-4">
                              {idx + 1}
                            </td>

                            <td className="py-2 px-2">
                              <div className="flex items-center gap-1">
                                <div className="relative flex-1">
                                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                  <input
                                    type="text"
                                    value={row.partNumberInput}
                                    onChange={(e) => {
                                      const next = e.target.value;
                                      updateItemRow(idx, { partNumberInput: next });
                                      const prevTimer = rowScanTimerRef.current[idx];
                                      if (prevTimer !== undefined) {
                                        window.clearTimeout(prevTimer);
                                        delete rowScanTimerRef.current[idx];
                                      }
                                      if (looksLikeStructuredBarcode(next)) {
                                        rowScanTimerRef.current[idx] = window.setTimeout(() => {
                                          delete rowScanTimerRef.current[idx];
                                          applyScannedBarcodeToRow(idx, next);
                                        }, 200);
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key !== 'Enter' && e.key !== 'Tab') return;
                                      const current = e.currentTarget.value;
                                      if (
                                        looksLikeStructuredBarcode(current) ||
                                        current.includes('#') ||
                                        /[\r\n]/.test(current)
                                      ) {
                                        if (applyScannedBarcodeToRow(idx, current)) {
                                          e.preventDefault();
                                          e.stopPropagation();
                                        }
                                      }
                                    }}
                                    onPaste={(e) => {
                                      const pasted = e.clipboardData?.getData('text') ?? '';
                                      if (
                                        looksLikeStructuredBarcode(pasted) &&
                                        applyScannedBarcodeToRow(idx, pasted)
                                      ) {
                                        e.preventDefault();
                                      }
                                    }}
                                    placeholder={t('partNoOrScanPlaceholder')}
                                    className="w-full min-h-[36px] pl-8 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setScanningRowIdx(idx)}
                                  aria-label={t('scanBarcode')}
                                  title={t('scanBarcode')}
                                  className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center shrink-0"
                                >
                                  <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>

                              {typed && !isMatchedItem && (suggestions.length > 0 || drumSuggestions.length > 0) && (
                                <div className="mt-1 bg-white dark:bg-slate-950 border border-blue-200 dark:border-blue-900 rounded-lg shadow-sm overflow-hidden max-h-44 overflow-y-auto">
                                  {suggestions.map((p) => {
                                    const sAvail = balances
                                      .filter((b) => b.partId === p.id && b.currentBalance > 0)
                                      .reduce((acc, b) => acc + b.currentBalance, 0);
                                    const linkedOilAvail = findMatchingActiveDrumsForPart(
                                      p,
                                      lubricantDrums
                                    ).reduce((acc, d) => acc + d.remainingLitres, 0);
                                    const combinedAvail = roundLubricantQty(sAvail + linkedOilAvail);
                                    return (
                                      <button
                                        key={p.id}
                                        type="button"
                                        onClick={() => handleSelectAutocomplete(idx, p)}
                                        className="w-full px-2.5 py-1.5 text-left text-[11px] hover:bg-blue-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                                      >
                                        <span className="font-mono font-semibold text-blue-700 dark:text-blue-400 shrink-0">
                                          {p.partNumber}
                                        </span>
                                        <span className="text-slate-500 truncate flex-1">
                                          {p.description}
                                        </span>
                                        <span
                                          className={`font-mono shrink-0 ${
                                            combinedAvail > 0
                                              ? 'text-emerald-700 dark:text-emerald-400'
                                              : 'text-red-600'
                                          }`}
                                        >
                                          ({combinedAvail})
                                        </span>
                                      </button>
                                    );
                                  })}
                                  {drumSuggestions.map((dMatch) => (
                                    <button
                                      key={`drum-${dMatch.drum.id}`}
                                      type="button"
                                      onClick={() => handleSelectDrumAutocomplete(idx, dMatch)}
                                      className="w-full px-2.5 py-1.5 text-left text-[11px] hover:bg-amber-50/70 dark:hover:bg-slate-800 flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                                    >
                                      <span className="inline-flex items-center gap-1 shrink-0">
                                        <span className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[9px] font-bold">
                                          {t('lubAutoBadge')}
                                        </span>
                                        <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                                          {dMatch.code || dMatch.drum.containerId}
                                        </span>
                                      </span>
                                      <span className="text-slate-500 truncate flex-1">
                                        {dMatch.drum.oilGrade} · {dMatch.drum.rackLocation}
                                      </span>
                                      <span
                                        className={`font-mono shrink-0 ${
                                          dMatch.remainingLitres > 0
                                            ? 'text-emerald-700 dark:text-emerald-400'
                                            : 'text-red-600'
                                        }`}
                                      >
                                        ({dMatch.remainingLitres} {dMatch.unitLabel})
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              )}

                              {typed && !isMatchedItem && suggestions.length === 0 && drumSuggestions.length === 0 && (
                                <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 font-medium bg-amber-50 dark:bg-amber-950/40 px-2 py-1 rounded-md border border-amber-200 dark:border-amber-900">
                                  <span>Manual Part — Will be registered at rack</span>
                                </div>
                              )}
                            </td>

                            <td className="py-2 px-2">
                              {isMatchedItem ? (
                                <div className="space-y-0.5 pt-1">
                                  <div className="flex items-center gap-1.5">
                                    {primaryDrum && (
                                      <span className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[9px] font-bold shrink-0">
                                        {t('lubAutoBadge')}
                                      </span>
                                    )}
                                    <p className="text-xs text-slate-800 dark:text-slate-200 font-medium leading-snug">
                                      {displayDescription}
                                    </p>
                                  </div>
                                  <p
                                    className={`font-mono text-[11px] ${
                                      totalAvail === 0
                                        ? 'text-red-600 font-bold'
                                        : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                    }`}
                                  >
                                    {t('availPrefix')} {totalAvail} {displayUnit}
                                  </p>
                                </div>
                              ) : (
                                <input
                                  type="text"
                                  placeholder="Description (e.g. Bolt, Wire, Tape)"
                                  value={row.customDescription ?? ''}
                                  onChange={(e) => updateItemRow(idx, { customDescription: e.target.value })}
                                  className="w-full min-h-[36px] px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/30 text-xs text-slate-900 dark:text-slate-100"
                                />
                              )}
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              {isMatchedItem && rackOptions.length > 1 ? (
                                <select
                                  value={selectedRackOpt?.value ?? ''}
                                  onChange={(e) => updateItemRow(idx, { rackId: e.target.value })}
                                  className="w-full min-w-[160px] min-h-[36px] px-2.5 pr-7 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono whitespace-nowrap"
                                >
                                  {rackOptions.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              ) : isMatchedItem && selectedRackOpt ? (
                                <span className="inline-flex items-center whitespace-nowrap px-2.5 py-1.5 mt-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-200">
                                  {selectedRackOpt.badge}
                                </span>
                              ) : (
                                <input
                                  type="text"
                                  placeholder="Rack (e.g. OTC, A1)"
                                  value={row.customRackCode ?? ''}
                                  onChange={(e) => updateItemRow(idx, { customRackCode: e.target.value })}
                                  className="w-full min-w-[140px] min-h-[36px] px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/30 text-xs text-slate-900 dark:text-slate-100 uppercase font-mono"
                                />
                              )}
                            </td>

                            <td className="py-2 px-2">
                              <input
                                type="number"
                                min="0.001"
                                step="any"
                                value={row.quantity}
                                onChange={(e) => updateItemRow(idx, { quantity: e.target.value })}
                                className="w-full min-w-[82px] min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono tabular-nums"
                              />
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={row.issueType}
                                onChange={(e) =>
                                  updateItemRow(idx, {
                                    issueType: e.target.value as VehicleIssueType,
                                  })
                                }
                                className="w-full min-w-[114px] min-h-[36px] px-2.5 pr-7 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold whitespace-nowrap"
                              >
                                <option value="FLOOR">{t('floorOption')}</option>
                                <option value="OTC">{t('otcOption')}</option>
                              </select>
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={row.category}
                                onChange={(e) =>
                                  updateItemRow(idx, {
                                    category: e.target.value as 'paid' | 'warranty' | 'amc' | 'fms',
                                  })
                                }
                                className="w-full min-w-[130px] min-h-[36px] px-2.5 pr-7 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium whitespace-nowrap"
                              >
                                <option value="paid">{t('paid')}</option>
                                <option value="warranty">{t('warranty')}</option>
                                <option value="amc">{t('amc')}</option>
                                <option value="fms">{t('fms')}</option>
                              </select>
                            </td>

                            <td className="py-2 px-2">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={row.unitPrice}
                                onChange={(e) => updateItemRow(idx, { unitPrice: e.target.value })}
                                className="w-full min-w-[118px] min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-semibold font-mono tabular-nums"
                              />
                            </td>

                            <td className="py-2 px-2 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 pt-4 whitespace-nowrap">
                              ₹{rowAmount.toLocaleString()}
                            </td>

                            <td className="py-2 pl-2 pr-3 text-center">
                              <button
                                type="button"
                                onClick={() => removeItemRow(idx)}
                                aria-label={t('delete')}
                                title={itemRows.length > 1 ? t('removeRowTitle') : t('clearRowTitle')}
                                className="min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center justify-center"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Footer Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => addItemRows(1)}
                  className="min-h-[38px] px-3.5 py-2 rounded-lg border border-dashed border-blue-400 dark:border-blue-700 text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{t('addAnotherPartRow')}</span>
                </button>
                <span className="text-[11px] text-slate-500">
                  {t('allRowsSameVehicleHint')}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={saving || savingDraft}
                  onClick={() => setEntryFormOpen(false)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {t('close')}
                </button>
                {onSaveDraft && (
                  <button
                    type="button"
                    disabled={saving || savingDraft}
                    onClick={() => void handleSaveAsDraft()}
                    className="min-h-[40px] px-4 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>
                      {savingDraft
                        ? t('saving')
                        : activeDraftId
                          ? language === 'hi'
                            ? 'ड्राफ्ट अपडेट करें'
                            : 'Update Draft'
                          : language === 'hi'
                            ? 'ड्राफ्ट में सेव करें'
                            : 'Save as Draft'}
                    </span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving || savingDraft}
                  className="min-h-[40px] px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium disabled:opacity-50"
                >
                  {saving
                    ? t('saving')
                    : entryDraftTotals.filledCount > 1
                      ? `${t('saveIssuePartsPrefix')} ${entryDraftTotals.filledCount} ${t('partsWord')}`
                      : t('saveIssuePartBtn')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Reports & Ledger Tabs */}
      <div className="rs-reveal rs-stagger-1 flex flex-wrap gap-1 p-1.5 bg-slate-200/70 dark:bg-slate-800/80 rounded-2xl text-xs font-medium print:hidden">
        {(
          [
            { id: 'ledger', label: t('tabAllRecords') },
            {
              id: 'drafts',
              label:
                language === 'hi'
                  ? `ड्राफ्ट (${drafts.length})`
                  : `Drafts (${drafts.length})`,
            },
            { id: 'dateWise', label: t('tabDailyReports') },
            { id: 'monthly', label: t('tabMonthlyReport') },
            { id: 'financialSummary', label: t('tabFinancialSummary') },
            { id: 'smartMonitoring', label: t('tabSmartMonitoring') },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as ReportTab)}
            className={`px-3.5 py-2 rounded-xl transition-all duration-150 ease-out active:scale-[0.98] whitespace-nowrap inline-flex items-center gap-1.5 ${
              activeTab === tab.id
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs font-semibold'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Filters Bar directly below tabs (specifically for All Records tab, or global across records) */}
      {activeTab === 'ledger' && (
        <div className="rs-reveal rs-stagger-1 rs-surface rounded-2xl p-4 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('search')}
              className="rs-input w-full min-h-[38px] pl-10 pr-3 py-1.5 rounded-xl text-sm"
            />
          </div>

          <select
            value={filterVehicle}
            onChange={(e) => setFilterVehicle(e.target.value)}
            className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-sm"
          >
            <option value="">{t('vehicleFilterAll')}</option>
            {uniqueVehicles.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={filterJobCard}
            onChange={(e) => setFilterJobCard(e.target.value)}
            className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-sm"
          >
            <option value="">{t('jobCardFilterAll')}</option>
            {uniqueJobCards.map((j) => (
              <option key={j} value={j}>
                {j}
              </option>
            ))}
          </select>

          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="rs-input min-h-[38px] px-3 pr-7 py-1.5 rounded-xl text-sm whitespace-nowrap"
          >
            <option value="all">{t('categoryFilterAll')}</option>
            <option value="paid">{t('paid')}</option>
            <option value="warranty">{t('warranty')}</option>
            <option value="amc">{t('amc')}</option>
            <option value="fms">{t('fms')}</option>
          </select>

          <select
            value={filterIssueType}
            onChange={(e) => setFilterIssueType(e.target.value as 'all' | VehicleIssueType)}
            className="rs-input min-h-[38px] px-3 pr-7 py-1.5 rounded-xl text-sm whitespace-nowrap"
          >
            <option value="all">{t('floorOtcFilterAll')}</option>
            <option value="FLOOR">{t('floorOption')}</option>
            <option value="OTC">{t('otcOption')}</option>
          </select>

          <input
            type="date"
            aria-label={t('fromDate')}
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rs-input min-w-[140px] min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono"
          />
          <input
            type="date"
            aria-label={t('toDate')}
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rs-input min-w-[140px] min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono"
          />

          {(searchQuery || filterVehicle || filterJobCard || filterCategory !== 'all' || filterIssueType !== 'all' || fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setFilterVehicle('');
                setFilterJobCard('');
                setFilterCategory('all');
                setFilterIssueType('all');
                setFromDate('');
                setToDate('');
              }}
              className="text-xs text-blue-700 dark:text-blue-400 hover:underline px-2"
            >
              {t('clearFilters')}
            </button>
          )}
        </div>
      )}

      {activeTab === 'drafts' ? (
        <div className="rs-reveal rs-surface rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                <span>
                  {language === 'hi' ? 'जॉब कार्ड ड्राफ्ट' : 'Job Card Drafts'}
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {language === 'hi'
                  ? 'यहाँ सेव किए गए जॉब कार्ड से अभी स्टॉक नहीं कटा है। कभी भी खोलकर नए पार्ट जोड़ें या सीधे इश्यू करें।'
                  : 'Saved Job Cards here have NOT deducted stock yet. Reopen anytime to edit, add more parts, or issue all at once.'}
              </p>
            </div>
            {canOperate && (
              <button
                type="button"
                onClick={() => {
                  resetFormToBlank();
                  setEntryFormOpen(true);
                  scrollToEntryForm();
                }}
                className="rs-btn-primary min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>{language === 'hi' ? 'नया ड्राफ्ट शुरू करें' : 'New Draft'}</span>
              </button>
            )}
          </div>

          {drafts.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <FileText className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                {language === 'hi'
                  ? 'अभी कोई जॉब कार्ड ड्राफ्ट सेव नहीं है।'
                  : 'No Job Card drafts saved yet.'}
              </p>
              <p className="text-xs text-slate-500">
                {language === 'hi'
                  ? 'एंट्री फॉर्म में पार्ट्स भरकर "ड्राफ्ट में सेव करें" पर क्लिक करें।'
                  : 'Fill a Job Card in the entry panel and click "Save as Draft" to keep it open for more parts.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500">
                    <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('date')}</th>
                    <th className="py-3 px-3 whitespace-nowrap">{t('vehicleNumber')}</th>
                    <th className="py-3 px-3 whitespace-nowrap">{t('jobCardNumber')}</th>
                    <th className="py-3 px-3">{language === 'hi' ? 'पार्ट्स' : 'Parts'}</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">{t('totalQty')}</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">{language === 'hi' ? 'अनुमानित मूल्य' : 'Est. Value'}</th>
                    <th className="py-3 px-3">{language === 'hi' ? 'नोट्स' : 'Notes'}</th>
                    <th className="py-3 px-3 whitespace-nowrap">{language === 'hi' ? 'अपडेट' : 'Updated'}</th>
                    {canOperate && (
                      <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">{t('actions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {drafts.map((d) => {
                    const filledItems = d.items.filter((it) => it.partNumberInput.trim());
                    const draftQty = roundDisplayQty(
                      filledItems.reduce(
                        (sum, it) => sum + Math.max(0, Number(it.quantity) || 0),
                        0
                      )
                    );
                    const draftVal = roundDisplayMoney(
                      filledItems.reduce(
                        (sum, it) =>
                          sum +
                          Math.max(0, Number(it.quantity) || 0) *
                            Math.max(0, Number(it.unitPrice) || 0),
                        0
                      )
                    );
                    const previewCodes = filledItems
                      .slice(0, 3)
                      .map((it) => it.partNumberInput.trim().toUpperCase())
                      .join(', ');
                    const moreCount = Math.max(0, filledItems.length - 3);
                    const updatedLabel = d.updatedAt
                      ? new Date(d.updatedAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : d.date;
                    const isConfirmingDelete = confirmDeleteDraftId === d.id;

                    return (
                      <tr
                        key={d.id}
                        className="hover:bg-amber-50/40 dark:hover:bg-amber-950/15"
                      >
                        <td className="py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {d.date}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {d.vehicleNumber || '—'}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {d.jobCardNumber || '—'}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300 min-w-[180px]">
                          <div className="font-semibold">
                            {filledItems.length}{' '}
                            {language === 'hi' ? 'पार्ट्स' : filledItems.length === 1 ? 'part' : 'parts'}
                          </div>
                          {previewCodes && (
                            <div className="text-[11px] font-mono text-slate-500 truncate max-w-[240px]">
                              {previewCodes}
                              {moreCount > 0 ? ` +${moreCount}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                          {formatDisplayQty(draftQty)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {formatDisplayMoney(draftVal)}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400 max-w-[200px] truncate">
                          {d.notes || '—'}
                        </td>
                        <td className="py-3 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          <div>{updatedLabel}</div>
                          <div className="text-slate-400 truncate max-w-[120px]">
                            {d.createdBy}
                          </div>
                        </td>
                        {canOperate && (
                          <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={async () => {
                                    if (!onDeleteDraft) return;
                                    await onDeleteDraft(d.id);
                                    if (activeDraftId === d.id) {
                                      setActiveDraftId(null);
                                    }
                                    setConfirmDeleteDraftId(null);
                                  }}
                                  className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50"
                                >
                                  {language === 'hi' ? 'हटाएँ' : 'Delete'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDraftId(null)}
                                  className="px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  {t('cancel')}
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleOpenDraft(d)}
                                  className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-xs font-semibold inline-flex items-center gap-1"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span>
                                    {language === 'hi' ? 'खोलें / पार्ट जोड़ें' : 'Edit / Add Parts'}
                                  </span>
                                </button>
                                {onDeleteDraft && (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteDraftId(d.id)}
                                    aria-label={t('delete')}
                                    title={language === 'hi' ? 'ड्राफ्ट हटाएँ' : 'Delete Draft'}
                                    className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : activeTab === 'smartMonitoring' ? (
        <div className="space-y-6">
          {/* Smart Monitoring Header & Filters */}
          <div className="rs-reveal rs-surface rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <TrendingUp className="w-5 h-5 text-blue-700" />
                  <span>{t('smartAnalyticsTitle')}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  {t('smartAnalyticsDesc')}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                  {(['7', '30', '90', 'custom'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setSmartDaysWindow(w)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                        smartDaysWindow === w
                          ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {w === 'custom' ? t('customWindowLabel') : `${w} ${t('daysWindowSuffix')}`}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {t('leadTimeDays')}:
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="90"
                    value={supplierLeadTime}
                    onChange={(e) => setSupplierLeadTime(Math.max(1, Number(e.target.value) || 7))}
                    className="w-16 min-h-[36px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            {smartDaysWindow === 'custom' && (
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <input
                  type="date"
                  aria-label={t('fromDate')}
                  value={smartFromDate}
                  onChange={(e) => setSmartFromDate(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                />
                <input
                  type="date"
                  aria-label={t('toDate')}
                  value={smartToDate}
                  onChange={(e) => setSmartToDate(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                />
              </div>
            )}

            {/* Smart KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-2">
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                <p className="text-xs font-medium text-slate-500">{t('fastMoving')}</p>
                <p className="mt-1 text-2xl font-mono font-bold text-emerald-700 dark:text-emerald-400">
                  {smartAnalysis.counts.fastCount}
                </p>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                <p className="text-xs font-medium text-slate-500">{t('slowMoving')}</p>
                <p className="mt-1 text-2xl font-mono font-bold text-blue-700 dark:text-blue-400">
                  {smartAnalysis.counts.slowCount}
                </p>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                <p className="text-xs font-medium text-slate-500">{t('nonMoving')}</p>
                <p className="mt-1 text-2xl font-mono font-bold text-slate-600 dark:text-slate-400">
                  {smartAnalysis.counts.nonMovingCount}
                </p>
              </div>
              <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20">
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{t('statusLowStock')}</p>
                <p className="mt-1 text-2xl font-mono font-bold text-amber-800 dark:text-amber-300">
                  {smartAnalysis.counts.lowStockCount}
                </p>
              </div>
              <div className="p-4 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20">
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{t('statusOutOfStock')}</p>
                <p className="mt-1 text-2xl font-mono font-bold text-red-800 dark:text-red-300">
                  {smartAnalysis.counts.outOfStockCount}
                </p>
              </div>
            </div>

            {/* Sub-filter Bar */}
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={smartSearch}
                  onChange={(e) => setSmartSearch(e.target.value)}
                  placeholder={t('search')}
                  className="w-full min-h-[38px] pl-10 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <select
                value={smartStatusFilter}
                onChange={(e) => setSmartStatusFilter(e.target.value)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="all">{t('allClassificationsFilter')}</option>
                <option value="fast_moving">{t('fastMoving')}</option>
                <option value="slow_moving">{t('slowMoving')}</option>
                <option value="non_moving">{t('nonMoving')}</option>
                <option value="low_stock">{t('statusLowStock')}</option>
                <option value="out_of_stock">{t('statusOutOfStock')}</option>
              </select>
            </div>
          </div>

          {/* Smart Monitoring Table */}
          <div className="rs-reveal rs-stagger-1 rs-surface rounded-2xl overflow-hidden">
            {smartAnalysis.items.length === 0 ? (
              <p className="p-12 text-center text-sm text-slate-500">{t('noData')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500">
                      <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('partNumber')}</th>
                      <th className="py-3 px-3">{t('partDescription')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('currentStock')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('totalIssuedCol')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('lastIssued')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('avgUsagePerDayCol')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('classificationCol')}</th>
                      <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">{t('suggestedReorder')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {smartAnalysis.items.map((item) => (
                      <tr key={item.part.id} className="rs-table-row">
                        <td className="py-3 pl-5 pr-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {item.part.partNumber}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300 max-w-[240px] truncate">
                          {item.part.description}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                          {item.currentStock} {item.part.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-800 dark:text-slate-200">
                          {item.totalIssued}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                          {item.lastIssueDate}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {item.avgDailyUsage}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              item.status === 'out_of_stock'
                                ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                                : item.status === 'low_stock'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                : item.status === 'fast_moving'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : item.status === 'slow_moving'
                                ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {item.status === 'out_of_stock'
                              ? t('statusOutOfStock')
                              : item.status === 'low_stock'
                              ? t('statusLowStock')
                              : item.status === 'fast_moving'
                              ? t('fastMoving')
                              : item.status === 'slow_moving'
                              ? t('slowMoving')
                              : t('nonMoving')}
                          </span>
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap text-blue-700 dark:text-blue-400">
                          {item.suggestedReorder > 0 ? `+${item.suggestedReorder}` : '0'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'dateWise' ? (
        /* Daily Reports View */
        <div className="space-y-4 sm:space-y-6">
          <div className="rs-reveal rs-surface rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                {t('selectReportDateLabel')}
              </label>
              <input
                type="date"
                value={dailyReportDate}
                onChange={(e) => handleDailyReportDateChange(e.target.value)}
                className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-sm font-mono"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCompactDailyView((prev) => !prev)}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                  compactDailyView
                    ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-700'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{compactDailyView ? t('standardViewBtn') : t('compactMobileViewBtn')}</span>
              </button>

              <button
                type="button"
                onClick={handleExport}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Excel Download</span>
              </button>

              <button
                type="button"
                onClick={() => void handlePrintDailyReport(true)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/70 inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{t('printReportBtn')}</span>
              </button>
            </div>
          </div>

          <div
            className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs print:border-0 print:shadow-none print:p-0 ${
              compactDailyView
                ? 'rounded-xl p-3 sm:p-4 space-y-3'
                : 'rounded-2xl p-4 sm:p-6 space-y-5'
            }`}
          >
            <div
              className={`text-center border-b border-slate-200 dark:border-slate-800 ${
                compactDailyView ? 'pb-2.5 space-y-0.5' : 'pb-4 space-y-1'
              }`}
            >
              <h2
                className={`font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display ${
                  compactDailyView ? 'text-base sm:text-lg' : 'text-xl sm:text-2xl'
                }`}
              >
                {t('dailyVehicleReportTitle')}
              </h2>
              <p
                className={`font-mono font-medium text-slate-600 dark:text-slate-400 ${
                  compactDailyView ? 'text-xs' : 'text-sm'
                }`}
              >
                {t('vehDatePrefix')} {dailyReportDate} • {t('vehiclesCountLabel')} {dailyVehicleSummary.rows.length}
              </p>
            </div>

            {dailyVehicleSummary.rows.length === 0 ? (
              <p className="p-10 text-center text-sm text-slate-500">
                {t('noDailyEntriesForDate')} {dailyReportDate}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  className={`w-full text-left border-collapse ${
                    compactDailyView ? 'text-[11px] leading-tight' : 'text-sm'
                  }`}
                >
                  <thead>
                    <tr
                      className={`border-b-2 border-slate-300 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/60 font-semibold text-slate-700 dark:text-slate-200 uppercase tracking-wider ${
                        compactDailyView ? 'text-[10px]' : 'text-xs'
                      }`}
                    >
                      <th className={compactDailyView ? 'py-1.5 pl-2 pr-1.5 whitespace-nowrap' : 'py-3 pl-4 pr-3 whitespace-nowrap'}>
                        {t('date')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 whitespace-nowrap' : 'py-3 px-3 whitespace-nowrap'}>
                        {t('vehicleNumber')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 whitespace-nowrap' : 'py-3 px-3 whitespace-nowrap'}>
                        {t('jobCardNumber')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 text-right whitespace-nowrap' : 'py-3 px-3 text-right whitespace-nowrap'}>
                        {t('paid')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 text-right whitespace-nowrap' : 'py-3 px-3 text-right whitespace-nowrap'}>
                        {t('warranty')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 text-right whitespace-nowrap' : 'py-3 px-3 text-right whitespace-nowrap'}>
                        {t('amc')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 px-1.5 text-right whitespace-nowrap' : 'py-3 px-3 text-right whitespace-nowrap'}>
                        {t('fms')}
                      </th>
                      <th className={compactDailyView ? 'py-1.5 pl-1.5 pr-2 text-right whitespace-nowrap' : 'py-3 pl-3 pr-4 text-right whitespace-nowrap'}>
                        {t('grandTotal')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {dailyVehicleSummary.rows.map((r, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td
                          className={`font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap ${
                            compactDailyView ? 'py-1.5 pl-2 pr-1.5 text-[10px]' : 'py-3 pl-4 pr-3 text-xs'
                          }`}
                        >
                          {r.date}
                        </td>
                        <td
                          className={`font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          {r.vehicleNumber}
                        </td>
                        <td
                          className={`font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          {r.jobCardNumber}
                        </td>
                        <td
                          className={`text-right font-mono tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-400 font-medium ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          ₹{r.paid.toLocaleString()}
                        </td>
                        <td
                          className={`text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300 ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          ₹{r.warranty.toLocaleString()}
                        </td>
                        <td
                          className={`text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300 ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          ₹{r.amc.toLocaleString()}
                        </td>
                        <td
                          className={`text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300 ${
                            compactDailyView ? 'py-1.5 px-1.5 text-[11px]' : 'py-3 px-3 text-xs'
                          }`}
                        >
                          ₹{r.fms.toLocaleString()}
                        </td>
                        <td
                          className={`text-right font-mono font-bold tabular-nums whitespace-nowrap text-blue-900 dark:text-blue-200 ${
                            compactDailyView ? 'py-1.5 pl-1.5 pr-2 text-[11px]' : 'py-3 pl-3 pr-4 text-xs'
                          }`}
                        >
                          ₹{r.grandTotal.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr
                      className={`border-t-2 border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 font-bold text-slate-900 dark:text-slate-100 ${
                        compactDailyView ? 'text-[11px]' : 'text-xs'
                      }`}
                    >
                      <td
                        colSpan={3}
                        className={`uppercase tracking-wider text-right ${
                          compactDailyView ? 'py-2 pl-2 pr-1.5' : 'py-3.5 pl-4 pr-3'
                        }`}
                      >
                        {t('totalRowLabel')}
                      </td>
                      <td
                        className={`text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap ${
                          compactDailyView ? 'py-2 px-1.5' : 'py-3.5 px-3'
                        }`}
                      >
                        ₹{dailyVehicleSummary.totals.paid.toLocaleString()}
                      </td>
                      <td
                        className={`text-right font-mono tabular-nums whitespace-nowrap ${
                          compactDailyView ? 'py-2 px-1.5' : 'py-3.5 px-3'
                        }`}
                      >
                        ₹{dailyVehicleSummary.totals.warranty.toLocaleString()}
                      </td>
                      <td
                        className={`text-right font-mono tabular-nums whitespace-nowrap ${
                          compactDailyView ? 'py-2 px-1.5' : 'py-3.5 px-3'
                        }`}
                      >
                        ₹{dailyVehicleSummary.totals.amc.toLocaleString()}
                      </td>
                      <td
                        className={`text-right font-mono tabular-nums whitespace-nowrap ${
                          compactDailyView ? 'py-2 px-1.5' : 'py-3.5 px-3'
                        }`}
                      >
                        ₹{dailyVehicleSummary.totals.fms.toLocaleString()}
                      </td>
                      <td
                        className={`text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 whitespace-nowrap ${
                          compactDailyView ? 'py-2 pl-1.5 pr-2 text-xs' : 'py-3.5 pl-3 pr-4 text-sm'
                        }`}
                      >
                        ₹{dailyVehicleSummary.totals.grandTotal.toLocaleString()}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'monthly' ? (
        /* Monthly Report View */
        <div className="space-y-6">
          <div className="rs-reveal rs-surface rounded-2xl p-6 space-y-6">
            <div className="text-center border-b border-slate-200 dark:border-slate-800 pb-5 space-y-1">
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display">
                {t('monthlyReportTitle')}
              </h2>
              <p className="text-sm font-mono font-medium text-slate-600 dark:text-slate-400">
                {t('aggregatedByMonthHint')}
              </p>
            </div>

            {monthlySummary.rows.length === 0 ? (
              <p className="p-12 text-center text-sm text-slate-500">{t('noMonthlyRecords')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b-2 border-slate-300 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/60 text-xs font-semibold text-slate-700 dark:text-slate-200 uppercase tracking-wider">
                      <th className="py-3 pl-4 pr-3 whitespace-nowrap">{t('monthCol')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('totalQty')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('paid')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('warranty')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('amc')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('fms')}</th>
                      <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">{t('grandTotal')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {monthlySummary.rows.map((r, idx) => (
                      <tr key={idx} className="rs-table-row">
                        <td className="py-3 pl-4 pr-3 font-mono text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {r.month}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          {formatDisplayQty(r.totalQty)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-400 font-medium">
                          {r.paid > 0 ? `₹${r.paid.toLocaleString()}` : '₹0'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {r.warranty > 0 ? `₹${r.warranty.toLocaleString()}` : '₹0'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {r.amc > 0 ? `₹${r.amc.toLocaleString()}` : '₹0'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {r.fms > 0 ? `₹${r.fms.toLocaleString()}` : '₹0'}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap text-blue-900 dark:text-blue-200">
                          ₹{r.grandTotal.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 font-bold text-slate-900 dark:text-slate-100 text-xs">
                      <td className="py-3.5 pl-4 pr-3 uppercase tracking-wider">{t('totalRowLabel')}:</td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums">{formatDisplayQty(monthlySummary.totals.totalQty)}</td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        ₹{monthlySummary.totals.paid.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                        ₹{monthlySummary.totals.warranty.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                        ₹{monthlySummary.totals.amc.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                        ₹{monthlySummary.totals.fms.toLocaleString()}
                      </td>
                      <td className="py-3.5 pl-3 pr-4 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 text-sm">
                        ₹{monthlySummary.totals.grandTotal.toLocaleString()}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'financialSummary' ? (
        /* Financial Summary View */
        <div className="space-y-6">
          <div className="rs-reveal rs-surface rounded-2xl p-6 space-y-6">
            <div className="text-center border-b border-slate-200 dark:border-slate-800 pb-5 space-y-1">
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display">
                {t('financialSummaryTitle')}
              </h2>
              <p className="text-sm font-mono font-medium text-slate-600 dark:text-slate-400">
                {t('financialSummarySubtitle')}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20">
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">{t('paidTotalLabel')}</p>
                <p className="mt-2 text-2xl font-mono font-bold tabular-nums text-emerald-800 dark:text-emerald-300">
                  ₹{financialTotals.paidAmt.toLocaleString()}
                </p>
              </div>
              <div className="p-5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20">
                <p className="text-xs font-medium text-blue-700 dark:text-blue-400">{t('warrantyTotalLabel')}</p>
                <p className="mt-2 text-2xl font-mono font-bold tabular-nums text-blue-800 dark:text-blue-300">
                  ₹{financialTotals.warrantyAmt.toLocaleString()}
                </p>
              </div>
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{t('amcTotalLabel')}</p>
                <p className="mt-2 text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  ₹{financialTotals.amcAmt.toLocaleString()}
                </p>
              </div>
              <div className="p-5 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20">
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{t('fmsTotalLabel')}</p>
                <p className="mt-2 text-2xl font-mono font-bold tabular-nums text-amber-800 dark:text-amber-300">
                  ₹{financialTotals.fmsAmt.toLocaleString()}
                </p>
              </div>
            </div>

            <div className="p-6 rounded-xl bg-blue-700 text-white flex flex-col sm:flex-row items-center justify-between gap-4 border border-blue-800">
              <div>
                <p className="text-xs uppercase tracking-wider font-semibold opacity-90">{t('overallGrandTotalLabel')}</p>
                <p className="text-3xl font-mono font-bold tabular-nums mt-1">
                  ₹{financialTotals.grandTotal.toLocaleString()}
                </p>
              </div>
              <div className="text-right font-mono tabular-nums text-xs opacity-90">
                {t('totalPartsIssuedLabel')} {formatDisplayQty(financialTotals.totalQty)} {t('unitsAcrossPrefix')} {entries.length} {t('entriesWord')}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* All Records View (ledger) */
        <>
          {/* Summary KPI Cards */}
          <div className="rs-reveal rs-stagger-2 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="rs-card-interactive rounded-2xl p-4 min-w-0 overflow-hidden">
              <p className="text-xs text-slate-500 truncate">{t('totalEntriesKpi')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 truncate" title={String(filteredEntries.length)}>
                {filteredEntries.length.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="rs-card-interactive rounded-2xl p-4 min-w-0 overflow-hidden">
              <p className="text-xs text-slate-500 truncate">{t('totalQty')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400 truncate" title={formatDisplayQty(totals.qty)}>
                {formatDisplayQty(totals.qty)}
              </p>
            </div>
            <div className="rs-card-interactive rounded-2xl p-4 min-w-0 overflow-hidden">
              <p className="text-xs text-slate-500 truncate">{t('paidAmountKpi')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400 truncate" title={formatDisplayMoney(totals.paidAmt)}>
                {formatDisplayMoney(totals.paidAmt)}
              </p>
            </div>
            <div className="rs-card-interactive rounded-2xl p-4 min-w-0 overflow-hidden">
              <p className="text-xs text-slate-500 truncate">{t('warrantyAmountKpi')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 truncate" title={formatDisplayMoney(totals.warrantyAmt)}>
                {formatDisplayMoney(totals.warrantyAmt)}
              </p>
            </div>
            <div className="rs-card-interactive rounded-2xl p-4 min-w-0 overflow-hidden">
              <p className="text-xs text-slate-500 truncate">{t('amcFmsKpi')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 truncate" title={formatDisplayMoney(totals.amcAmt + totals.fmsAmt)}>
                {formatDisplayMoney(totals.amcAmt + totals.fmsAmt)}
              </p>
            </div>
            <div className="bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-2xl p-4 shadow-xs min-w-0 overflow-hidden">
              <p className="text-xs text-blue-700 dark:text-blue-400 font-semibold truncate">{t('grandTotal')}</p>
              <p className="mt-1 text-lg sm:text-xl font-mono font-bold tabular-nums text-blue-900 dark:text-blue-200 truncate" title={formatDisplayMoney(totals.grandTotal)}>
                {formatDisplayMoney(totals.grandTotal)}
              </p>
            </div>
          </div>

          {/* Main Table: Exact 10-column structure */}
          <div className="rs-reveal rs-stagger-3 rs-surface rounded-2xl overflow-hidden">
            {filteredEntries.length === 0 ? (
              <p className="p-12 text-center text-sm text-slate-500 dark:text-slate-400">
                {t('noData')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500">
                      <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('date')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('vehicleNumber')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('partNumber')}</th>
                      <th className="py-3 px-3">{t('partDescription')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('quantity')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('jobCardNumber')}</th>
                      <th className="py-3 px-3 whitespace-nowrap">{t('floorOtcLabel')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('paid')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('warranty')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('amc')}</th>
                      <th className="py-3 px-3 text-right whitespace-nowrap">{t('fms')}</th>
                      {canOperate && <th className="py-3 pl-3 pr-5 text-right">{t('actions')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredEntries.map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {e.date}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {e.vehicleNumber}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {e.partNumber}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300 min-w-[180px]">
                          <div>{e.description}</div>
                          {e.remarks && (
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {e.remarks}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                          {e.quantity}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {e.jobCardNumber}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {e.issueType === 'OTC' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              {t('otcOption')}
                            </span>
                          ) : e.issueType === 'FLOOR' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                              {t('floorOption')}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                          {e.paidPrice > 0 ? `₹${e.paidPrice}` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {e.warrantyPrice > 0 ? `₹${e.warrantyPrice}` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {e.amcPrice > 0 ? `₹${e.amcPrice}` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {e.fmsPrice > 0 ? `₹${e.fmsPrice}` : '—'}
                        </td>
                        {canOperate && (
                          <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleAddPartToExistingJobCard(e)}
                                aria-label={
                                  language === 'hi'
                                    ? 'इस जॉब कार्ड में नया पार्ट जोड़ें'
                                    : 'Add more parts to this Job Card'
                                }
                                title={
                                  language === 'hi'
                                    ? 'इस जॉब कार्ड में नया पार्ट जोड़ें'
                                    : 'Add Part to Job Card'
                                }
                                className="p-1.5 rounded-md text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                              >
                                <Plus className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(e)}
                                aria-label={t('editEntryAria')}
                                title={t('editEntryTooltip')}
                                className="p-1.5 rounded-md text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/50"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onDeleteEntry(e.id, e.vehicleNumber)}
                                aria-label={t('delete')}
                                title={t('cancelReverseTooltip')}
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Edit Job Card Entry Modal (Full Post-Save Edit with Atomic Stock Reconciliation) */}
      {canOperate && editEntry && (() => {
        const parsedQty = Math.max(0, Number(editQuantity) || 0);
        const oldRackId = editEntry.rackId || '';
        const oldDrumId = extractDrumIdFromRackId(oldRackId);
        const nextDrumId = extractDrumIdFromRackId(editRackId);
        const activePartId =
          editPartId ||
          (editPartNumber.trim().toUpperCase() === editEntry.partNumber.trim().toUpperCase()
            ? editEntry.partId
            : '');
        const sameDrum = Boolean(oldDrumId && nextDrumId && oldDrumId === nextDrumId);
        const sameRackAndPart = Boolean(
          !oldDrumId &&
            !nextDrumId &&
            (editEntry.partId || '') === activePartId &&
            oldRackId === editRackId
        );
        const sourceChanged = !(sameDrum || sameRackAndPart);
        const qtyDelta = parsedQty - editEntry.quantity;

        const partRackOptions = activePartId
          ? balances
              .filter(
                (b) =>
                  b.partId === activePartId &&
                  (b.currentBalance > 0 || b.rackId === editRackId || b.rackId === oldRackId)
              )
              .sort((a, b) => b.currentBalance - a.currentBalance)
          : [];

        const matchedPartObj = activePartId ? parts.find((p) => p.id === activePartId) : undefined;
        const matchingDrumOptions = matchedPartObj
          ? findMatchingActiveDrumsForPart(matchedPartObj, lubricantDrums)
          : findMatchingActiveDrums(editPartNumber, lubricantDrums);

        const drumOptionIds = new Set(matchingDrumOptions.map((d) => makeOilDrumRackId(d.drum.id)));
        const selectedDrumObj = nextDrumId
          ? lubricantDrums.find((d) => d.id === nextDrumId)
          : undefined;
        const selectedRackBal =
          !nextDrumId && editRackId
            ? balances.find((b) => b.partId === activePartId && b.rackId === editRackId)
            : undefined;
        const oldRackLabel = editEntry.rackCode || oldDrumId || oldRackId || t('autoRackLabel');
        const nextAvail = selectedDrumObj
          ? computeDrumMetrics(selectedDrumObj).displayRemainingLitres
          : selectedRackBal?.currentBalance ?? 0;
        const nextRackLabel = selectedDrumObj
          ? `${selectedDrumObj.rackLocation} (${selectedDrumObj.containerId})`
          : selectedRackBal?.rackCode ?? (editRackId || t('autoRackLabel'));

        return (
          <div
            className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 print:hidden"
            role="dialog"
            aria-modal="true"
            onClick={(ev) => {
              if (ev.target === ev.currentTarget && !saving) setEditEntry(null);
            }}
          >
            <div className="rs-modal-zoom rs-surface w-full max-w-2xl rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('editEntryTitle')}
                  </h2>
                  <p className="text-xs font-mono text-slate-500 mt-0.5">
                    {editEntry.jobCardNumber} • {editEntry.vehicleNumber}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setEditEntry(null)}
                  aria-label={t('close')}
                  className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleUpdateSubmit} className="p-5 space-y-4 overflow-y-auto">
                <datalist id="rs-edit-jc-parts-datalist">
                  {parts.map((p) => (
                    <option key={p.id} value={p.partNumber}>
                      {p.description}
                    </option>
                  ))}
                  {lubricantDrums
                    .filter((d) => d.status === 'ACTIVE')
                    .map((d) => (
                      <option key={`drum_${d.id}`} value={getDrumDisplayCode(d) || d.containerId}>
                        {d.oilGrade} ({d.containerId})
                      </option>
                    ))}
                </datalist>

                {editError && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-900 dark:text-red-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>{editError}</span>
                  </div>
                )}

                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                  <span className="text-slate-600 dark:text-slate-300">
                    {t('vehRackColon')} <strong>{nextRackLabel}</strong> ({t('availPrefix')} <strong>{nextAvail}</strong>)
                  </span>
                  <span
                    className={
                      sourceChanged
                        ? 'text-blue-700 dark:text-blue-400 font-semibold'
                        : qtyDelta > 0
                          ? 'text-amber-700 dark:text-amber-400 font-semibold'
                          : qtyDelta < 0
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : 'text-slate-500'
                    }
                  >
                    {sourceChanged
                      ? language === 'hi'
                        ? `${editEntry.quantity} वापस (${oldRackLabel}) → ${parsedQty} घटेगा (${nextRackLabel})`
                        : `Return ${editEntry.quantity} to ${oldRackLabel} → Deduct ${parsedQty} from ${nextRackLabel}`
                      : qtyDelta > 0
                        ? `${t('willDeductMorePrefix')}${qtyDelta} ${t('moreWord')}`
                        : qtyDelta < 0
                          ? `${t('willReturnStockPrefix')} ${Math.abs(qtyDelta)} ${t('toStockSuffix')}`
                          : t('noStockQtyChange')}
                  </span>
                </div>

                {/* Part Number, Description & Source Rack/Drum */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('partNumber')} *
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        list="rs-edit-jc-parts-datalist"
                        required
                        maxLength={512}
                        value={editPartNumber}
                        onChange={(ev) => handleEditPartNumberChange(ev.target.value)}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' && looksLikeStructuredBarcode(editPartNumber)) {
                            ev.preventDefault();
                            handleEditPartNumberChange(editPartNumber);
                          }
                        }}
                        className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase"
                      />
                      <button
                        type="button"
                        onClick={() => setEditScanningBarcode(true)}
                        title={language === 'hi' ? 'बारकोड स्कैन करें' : 'Scan Barcode'}
                        aria-label={language === 'hi' ? 'बारकोड स्कैन करें' : 'Scan Barcode'}
                        className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0"
                      >
                        <Camera className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('partDescription')} *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={300}
                      value={editDescription}
                      onChange={(ev) => setEditDescription(ev.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {language === 'hi' ? 'स्रोत रैक / ऑयल ड्रम *' : 'Source Rack / Oil Drum *'}
                  </label>
                  <select
                    value={editRackId}
                    onChange={(ev) => {
                      setEditRackId(ev.target.value);
                      setEditIdempotencyKey(makeIdempotencyKey('jc_edit'));
                    }}
                    className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  >
                    <option value="">
                      {language === 'hi' ? '-- रैक या ड्रम चुनें --' : '-- Select Rack or Oil Drum --'}
                    </option>
                    {partRackOptions.map((b) => (
                      <option key={b.id} value={b.rackId}>
                        {b.rackCode} ({t('availPrefix')} {b.currentBalance})
                      </option>
                    ))}
                    {matchingDrumOptions.map((m) => {
                      const val = makeOilDrumRackId(m.drum.id);
                      return (
                        <option key={val} value={val}>
                          {m.drum.rackLocation} — {m.drum.containerId} ({t('availPrefix')} {m.remainingLitres} {m.drum.unitLabel})
                        </option>
                      );
                    })}
                    {oldRackId &&
                      !partRackOptions.some((b) => b.rackId === oldRackId) &&
                      !drumOptionIds.has(oldRackId) && (
                        <option value={oldRackId}>
                          {oldRackLabel} ({t('availPrefix')} 0)
                        </option>
                      )}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('date')} *
                    </label>
                    <input
                      type="date"
                      required
                      value={editDate}
                      onChange={(ev) => setEditDate(ev.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('vehicleNumber')} *
                    </label>
                    <input
                      type="text"
                      required
                      value={editVehicleNumber}
                      onChange={(ev) => setEditVehicleNumber(ev.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('jobCardNumber')} *
                    </label>
                    <input
                      type="text"
                      required
                      value={editJobCardNumber}
                      onChange={(ev) => setEditJobCardNumber(ev.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('quantity')} * ({t('wasQtyPrefix')} {editEntry.quantity})
                    </label>
                    <input
                      type="number"
                      min="0.001"
                      step="any"
                      required
                      value={editQuantity}
                      onChange={(ev) => {
                        setEditQuantity(ev.target.value);
                        setEditIdempotencyKey(makeIdempotencyKey('jc_edit'));
                      }}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('floorOtcLabel')}
                    </label>
                    <select
                      value={editIssueType}
                      onChange={(ev) =>
                        setEditIssueType(ev.target.value as VehicleIssueType)
                      }
                      className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
                    >
                      <option value="FLOOR">{t('floorOption')}</option>
                      <option value="OTC">{t('otcOption')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('vehCategoryCol')}
                    </label>
                    <select
                      value={editCategory}
                      onChange={(ev) =>
                        setEditCategory(ev.target.value as 'paid' | 'warranty' | 'amc' | 'fms')
                      }
                      className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      <option value="paid">{t('paid')}</option>
                      <option value="warranty">{t('warranty')}</option>
                      <option value="amc">{t('amc')}</option>
                      <option value="fms">{t('fms')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('unitPriceInrLabel')}
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={editUnitPrice}
                      onChange={(ev) => setEditUnitPrice(ev.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {language === 'hi' ? 'टिप्पणी / नोट्स (वैकल्पिक)' : 'Remarks / Notes (Optional)'}
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={editRemarks}
                    onChange={(ev) => setEditRemarks(ev.target.value)}
                    placeholder={
                      language === 'hi'
                        ? 'जैसे मैकेनिक का नाम या सुधार कारण'
                        : 'Optional note or correction reason'
                    }
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setEditEntry(null)}
                    className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50"
                  >
                    {saving ? t('saving') : t('save')}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Daily Report Print Preview & Printable Download Modal */}
      {dailyPrintPreviewOpen && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/50 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="daily-print-preview-title"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setDailyPrintPreviewOpen(false);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-4xl rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <Printer className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
                <h2
                  id="daily-print-preview-title"
                  className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate"
                >
                  {t('printPreviewDailyTitle')} ({dailyReportDate})
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleTriggerPrintFromModal()}
                  className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('printSavePdfBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPrintableDailyReport}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('downloadPrintableReportBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDailyPrintPreviewOpen(false)}
                  aria-label={t('close')}
                  className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {printFeedback && (
              <div className="px-4 sm:px-5 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200">
                {printFeedback}
              </div>
            )}

            <div className="p-4 sm:p-6 overflow-y-auto bg-slate-100 dark:bg-slate-950 flex-1">
              <div className="bg-white text-slate-900 rounded-xl border border-slate-200 shadow-xs p-5 sm:p-7 space-y-4">
                <div className="text-center border-b-2 border-slate-300 pb-3 space-y-1">
                  <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                    {t('dailyVehicleReportTitle')}
                  </h3>
                  <p className="text-xs font-mono text-slate-600">
                    {t('vehDatePrefix')} {dailyReportDate} • {t('vehiclesCountLabel')} {dailyVehicleSummary.rows.length}
                  </p>
                </div>

                {dailyVehicleSummary.rows.length === 0 ? (
                  <p className="py-8 text-center text-sm text-slate-500">
                    {t('noDailyEntriesForDate')} {dailyReportDate}.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b-2 border-slate-300 bg-slate-100 text-[11px] font-semibold text-slate-700 uppercase">
                          <th className="py-2 px-2.5 border border-slate-300 whitespace-nowrap">{t('date')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 whitespace-nowrap">{t('vehicleNumber')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 whitespace-nowrap">{t('jobCardNumber')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 text-right whitespace-nowrap">{t('paid')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 text-right whitespace-nowrap">{t('warranty')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 text-right whitespace-nowrap">{t('amc')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 text-right whitespace-nowrap">{t('fms')}</th>
                          <th className="py-2 px-2.5 border border-slate-300 text-right whitespace-nowrap">{t('grandTotal')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dailyVehicleSummary.rows.map((r, idx) => (
                          <tr key={idx}>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono whitespace-nowrap">{r.date}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono font-bold whitespace-nowrap">{r.vehicleNumber}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono font-semibold text-blue-700 whitespace-nowrap">{r.jobCardNumber}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono text-right text-emerald-700 whitespace-nowrap">₹{r.paid.toLocaleString()}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono text-right whitespace-nowrap">₹{r.warranty.toLocaleString()}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono text-right whitespace-nowrap">₹{r.amc.toLocaleString()}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono text-right whitespace-nowrap">₹{r.fms.toLocaleString()}</td>
                            <td className="py-2 px-2.5 border border-slate-200 font-mono font-bold text-right text-blue-900 whitespace-nowrap">₹{r.grandTotal.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-100 font-bold">
                          <td colSpan={3} className="py-2.5 px-2.5 border border-slate-300 text-right uppercase">{t('totalRowLabel')}</td>
                          <td className="py-2.5 px-2.5 border border-slate-300 font-mono text-right text-emerald-700 whitespace-nowrap">₹{dailyVehicleSummary.totals.paid.toLocaleString()}</td>
                          <td className="py-2.5 px-2.5 border border-slate-300 font-mono text-right whitespace-nowrap">₹{dailyVehicleSummary.totals.warranty.toLocaleString()}</td>
                          <td className="py-2.5 px-2.5 border border-slate-300 font-mono text-right whitespace-nowrap">₹{dailyVehicleSummary.totals.amc.toLocaleString()}</td>
                          <td className="py-2.5 px-2.5 border border-slate-300 font-mono text-right whitespace-nowrap">₹{dailyVehicleSummary.totals.fms.toLocaleString()}</td>
                          <td className="py-2.5 px-2.5 border border-slate-300 font-mono text-right text-blue-900 whitespace-nowrap">₹{dailyVehicleSummary.totals.grandTotal.toLocaleString()}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        isOpen={entryFormOpen && scanningRowIdx !== null}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScanningRowIdx(null)}
        onScanSuccess={(scanned) => {
          if (scanningRowIdx === null) return;
          const targetIdx = scanningRowIdx;
          setItemRows((prev) =>
            prev.map((row, i) => {
              if (i !== targetIdx) return row;
              const typed = scanned.partNumber.trim().toLowerCase();
              const found = parts.find(
                (p) =>
                  p.partNumber.toLowerCase() === typed ||
                  p.barcode.toLowerCase() === typed
              );
              const matchedDrum = !found
                ? findMatchingActiveDrums(scanned.partNumber, lubricantDrums)[0]?.drum
                : undefined;
              const resolvedId = found
                ? found.id
                : matchedDrum
                  ? matchedDrum.partId || matchedDrum.id
                  : '';
              const suggested = resolvePartSuggestedPrice(
                found,
                matchedDrum,
                entries,
                scanned.partNumber
              );
              const priceEmpty = !row.unitPrice.trim() || Number(row.unitPrice) === 0;
              const switchedPart = Boolean(row.partId && resolvedId && row.partId !== resolvedId);
              // Fill Part Number, Description & saved Unit Price (preserve Rack, Quantity, Category)
              return {
                ...row,
                partNumberInput: scanned.partNumber,
                partId: resolvedId,
                description:
                  scanned.description ||
                  found?.description ||
                  matchedDrum?.oilGrade ||
                  row.description,
                unitPrice:
                  suggested > 0 && (priceEmpty || switchedPart)
                    ? String(suggested)
                    : row.unitPrice,
              };
            })
          );
        }}
      />

      <BarcodeScannerModal
        isOpen={Boolean(editEntry && editScanningBarcode)}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setEditScanningBarcode(false)}
        onScanSuccess={(scanned) => {
          setEditScanningBarcode(false);
          const rawCombined = scanned.description
            ? `${scanned.partNumber}#${scanned.description}`
            : scanned.partNumber;
          handleEditPartNumberChange(rawCombined);
          if (scanned.description) {
            setEditDescription(scanned.description);
          }
        }}
      />
    </div>
  );
}
