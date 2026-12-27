import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileText,
  Lock,
  Pencil,
  Plus,
  Printer,
  Search,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  isRunningInsideIframe,
  triggerPrintableIframePrint,
} from '../lib/dailyReportPrint.ts';
import {
  buildJobCardTransferDraft,
  calculateEstimateLineAmount,
  calculateEstimateTotals,
  detectPartFromInventory,
  formatInrCurrency,
  generateEstimateNumber,
  getEstimateDisplaySummary,
  roundCurrency,
  sanitizeDiscountPercent,
  sanitizeGstRate,
  sanitizeNonNegativeNumber,
  sanitizePositiveQuantity,
} from '../lib/estimateCalculations.ts';
import { getIstDateIso } from '../lib/dateUtils.ts';
import {
  buildEstimatePrintableHtml,
  downloadEstimatePdf,
  resolveEstimateBranding,
} from '../lib/estimatePrint.ts';
import {
  findMatchingActiveDrums,
  getDrumDisplayCode,
} from '../lib/lubricantUtils.ts';
import type {
  CompanyProfile,
  Estimate,
  EstimateGstType,
  EstimateInputPayload,
  EstimateItem,
  EstimateJobCardDraft,
  EstimateManualCharge,
  EstimateStatus,
  Language,
  LubricantDrum,
  Organization,
  Part,
  StockBalance,
  UserProfile,
  VehicleRegisterEntry,
  WorkspaceSettings,
} from '../types/rackstock.ts';

interface EstimateViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  currentUser: UserProfile;
  parts: Part[];
  balances: StockBalance[];
  lubricantDrums?: LubricantDrum[];
  vehicleEntries: VehicleRegisterEntry[];
  estimates: Estimate[];
  settings: WorkspaceSettings | null;
  organization: Organization | null;
  companyProfile?: CompanyProfile | null;
  canOperate: boolean;
  canDeleteFinalized: boolean;
  saving: boolean;
  onCreateEstimate: (input: EstimateInputPayload) => Promise<{ id: string; estimateNumber: string }>;
  onUpdateDraftEstimate: (existing: Estimate, input: EstimateInputPayload) => Promise<void>;
  onUpdateEstimateStatus: (
    existing: Estimate,
    nextStatus: Exclude<EstimateStatus, 'DRAFT' | 'CONVERTED'>
  ) => Promise<void>;
  onDuplicateEstimate: (source: Estimate) => Promise<{ id: string; estimateNumber: string }>;
  onDeleteEstimate: (estimate: Estimate) => Promise<void>;
  onTransferToJobCard: (draft: EstimateJobCardDraft) => void;
}

interface DraftRowState {
  id: string;
  partId: string;
  partNumber: string;
  description: string;
  quantity: string;
  rate: string;
  discountPercent: string;
  isManualPart: boolean;
  referenceStock: number;
  gstEnabled: boolean;
  gstRate: string;
}

function createEmptyRow(): DraftRowState {
  return {
    id: `row_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    partId: '',
    partNumber: '',
    description: '',
    quantity: '1',
    rate: '0',
    discountPercent: '0',
    isManualPart: false,
    referenceStock: 0,
    gstEnabled: false,
    gstRate: '18',
  };
}

interface DraftManualChargeRow {
  id: string;
  label: string;
  amount: string;
  gstEnabled: boolean;
  gstRate: string;
}

function createEmptyManualChargeRow(label = ''): DraftManualChargeRow {
  return {
    id: `mc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    label,
    amount: '0',
    gstEnabled: false,
    gstRate: '18',
  };
}

function formatRateLabel(rate: number): string {
  return Number.isInteger(rate) ? `${rate}%` : `${Number(rate.toFixed(2))}%`;
}

function statusMeta(
  status: EstimateStatus,
  t: (key: TranslationKey) => string
): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'FINALIZED':
      return {
        label: t('estStatusFinalized'),
        dotClass: 'bg-blue-600',
        textClass: 'text-blue-700 dark:text-blue-400',
      };
    case 'ACCEPTED':
      return {
        label: t('estStatusAccepted'),
        dotClass: 'bg-emerald-600',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'REJECTED':
      return {
        label: t('estStatusRejected'),
        dotClass: 'bg-rose-600',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    case 'CONVERTED':
      return {
        label: t('estStatusConverted'),
        dotClass: 'bg-blue-700',
        textClass: 'text-blue-700 dark:text-blue-400',
      };
    default:
      return {
        label: t('estStatusDraft'),
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
  }
}

export function EstimateView({
  t,
  language = 'en',
  parts,
  balances,
  lubricantDrums = [],
  vehicleEntries,
  estimates,
  settings,
  organization,
  companyProfile = null,
  canOperate,
  canDeleteFinalized,
  saving,
  onCreateEstimate,
  onUpdateDraftEstimate,
  onUpdateEstimateStatus,
  onDuplicateEstimate,
  onDeleteEstimate,
  onTransferToJobCard,
}: EstimateViewProps) {
  const branding = useMemo(
    () => resolveEstimateBranding(settings, organization, companyProfile),
    [settings, organization, companyProfile]
  );

  // Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEstimate, setEditingEstimate] = useState<Estimate | null>(null);
  const [estimateDate, setEstimateDate] = useState(() => getIstDateIso());
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [rows, setRows] = useState<DraftRowState[]>(() => [createEmptyRow()]);
  const [computerCharges, setComputerCharges] = useState('0');
  const [computerGstEnabled, setComputerGstEnabled] = useState(false);
  const [computerGstRate, setComputerGstRate] = useState('18');
  const [labourCharges, setLabourCharges] = useState('0');
  const [labourGstEnabled, setLabourGstEnabled] = useState(false);
  const [labourGstRate, setLabourGstRate] = useState('18');
  const [manualChargeRows, setManualChargeRows] = useState<DraftManualChargeRow[]>(() => [
    createEmptyManualChargeRow(),
  ]);
  const [discountAmount, setDiscountAmount] = useState('0');
  const [gstType, setGstType] = useState<EstimateGstType>('INTRA_STATE');
  const [gstin, setGstin] = useState(() => branding.gstin);
  const [notes, setNotes] = useState('');
  const [termsAndConditions, setTermsAndConditions] = useState(() => branding.termsAndConditions);
  const [formError, setFormError] = useState<string | null>(null);

  // Filters & history state
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | EstimateStatus>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Modals state
  const [viewingEstimate, setViewingEstimate] = useState<Estimate | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [transferEstimate, setTransferEstimate] = useState<Estimate | null>(null);
  const [selectedTransferIds, setSelectedTransferIds] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<Estimate | null>(null);

  const existingNumbers = useMemo(() => estimates.map((e) => e.estimateNumber), [estimates]);

  const previewEstimateNumber = useMemo(() => {
    if (editingEstimate) return editingEstimate.estimateNumber;
    return generateEstimateNumber(existingNumbers, estimateDate);
  }, [editingEstimate, existingNumbers, estimateDate]);

  // Live totals calculation (independent per-component GST engine)
  const liveTotals = useMemo(() => {
    const manualInputs = manualChargeRows.map((mc, idx) => ({
      id: mc.id,
      label: mc.label.trim() || `${t('estOtherChargesDefault')} #${idx + 1}`,
      amount: sanitizeNonNegativeNumber(mc.amount),
      gstEnabled: mc.gstEnabled,
      gstRate: mc.gstEnabled ? sanitizeGstRate(mc.gstRate) : 0,
    }));
    const otherTotal = manualInputs.reduce((sum, mc) => sum + mc.amount, 0);
    const otherLabels = manualInputs
      .filter((mc) => mc.amount > 0 || mc.label.trim())
      .map((mc) => mc.label.trim())
      .join(', ')
      .slice(0, 80);

    return calculateEstimateTotals({
      items: rows.map((r) => ({
        id: r.id,
        partNumber: r.partNumber.trim().toUpperCase(),
        description: r.description.trim(),
        quantity: sanitizeNonNegativeNumber(r.quantity),
        rate: sanitizeNonNegativeNumber(r.rate),
        discountPercent: sanitizeDiscountPercent(r.discountPercent),
        gstEnabled: r.gstEnabled,
        gstRate: r.gstEnabled ? sanitizeGstRate(r.gstRate) : 0,
      })),
      computerCharges: sanitizeNonNegativeNumber(computerCharges),
      computerGstEnabled,
      computerGstRate: computerGstEnabled ? sanitizeGstRate(computerGstRate) : 0,
      labourCharges: sanitizeNonNegativeNumber(labourCharges),
      labourGstEnabled,
      labourGstRate: labourGstEnabled ? sanitizeGstRate(labourGstRate) : 0,
      otherCharges: otherTotal,
      otherChargesLabel: otherLabels,
      otherGstEnabled: manualInputs.some((mc) => mc.gstEnabled),
      otherGstRate: 0,
      manualCharges: manualInputs,
      discountAmount: sanitizeNonNegativeNumber(discountAmount),
      gstMode: 'COMPONENT',
      gstType,
    });
  }, [
    rows,
    computerCharges,
    computerGstEnabled,
    computerGstRate,
    labourCharges,
    labourGstEnabled,
    labourGstRate,
    manualChargeRows,
    discountAmount,
    gstType,
    t,
  ]);

  const viewingSummary = useMemo(
    () => (viewingEstimate ? getEstimateDisplaySummary(viewingEstimate) : null),
    [viewingEstimate]
  );

  // KPI metrics
  const kpiStats = useMemo(() => {
    let drafts = 0;
    let activeQuotes = 0;
    let converted = 0;
    let totalQuotedValue = 0;
    for (const e of estimates) {
      if (e.status === 'DRAFT') drafts++;
      if (e.status === 'FINALIZED' || e.status === 'ACCEPTED') activeQuotes++;
      if (e.status === 'CONVERTED') converted++;
      if (e.status !== 'REJECTED') totalQuotedValue += e.grandTotal;
    }
    return { total: estimates.length, drafts, activeQuotes, converted, totalQuotedValue };
  }, [estimates]);

  // Filtered list
  const filteredEstimates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return estimates.filter((e) => {
      if (statusFilter !== 'ALL' && e.status !== statusFilter) return false;
      if (fromDate && e.estimateDate < fromDate) return false;
      if (toDate && e.estimateDate > toDate) return false;
      if (q) {
        const hit =
          e.estimateNumber.toLowerCase().includes(q) ||
          e.vehicleNumber.toLowerCase().includes(q) ||
          e.customerName.toLowerCase().includes(q) ||
          e.customerMobile.toLowerCase().includes(q) ||
          e.estimateDate.toLowerCase().includes(q) ||
          e.convertedJobCardNumber.toLowerCase().includes(q) ||
          (e.otherChargesLabel || '').toLowerCase().includes(q) ||
          Boolean(e.manualCharges?.some((mc) => mc.label.toLowerCase().includes(q))) ||
          e.items.some(
            (item) =>
              item.partNumber.toLowerCase().includes(q) ||
              item.description.toLowerCase().includes(q)
          );
        if (!hit) return false;
      }
      return true;
    });
  }, [estimates, searchQuery, statusFilter, fromDate, toDate]);

  const resetEditor = () => {
    setEditingEstimate(null);
    setEstimateDate(getIstDateIso());
    setVehicleNumber('');
    setCustomerName('');
    setCustomerMobile('');
    setRows([createEmptyRow()]);
    setComputerCharges('0');
    setComputerGstEnabled(false);
    setComputerGstRate('18');
    setLabourCharges('0');
    setLabourGstEnabled(false);
    setLabourGstRate('18');
    setManualChargeRows([createEmptyManualChargeRow()]);
    setDiscountAmount('0');
    setGstType('INTRA_STATE');
    setGstin(branding.gstin);
    setNotes('');
    setTermsAndConditions(branding.termsAndConditions);
    setFormError(null);
  };

  const openNewEstimate = () => {
    if (!canOperate) return;
    resetEditor();
    setEditorOpen(true);
  };

  const openEditDraft = (est: Estimate) => {
    if (!canOperate || est.status !== 'DRAFT') return;
    const isComponent = est.gstMode === 'COMPONENT';
    const legacyActive = !isComponent && Boolean(est.gstEnabled) && est.gstRate > 0;
    const legacyRateStr = String(est.gstRate > 0 ? est.gstRate : 18);

    setEditingEstimate(est);
    setEstimateDate(est.estimateDate || getIstDateIso());
    setVehicleNumber(est.vehicleNumber);
    setCustomerName(est.customerName);
    setCustomerMobile(est.customerMobile || '');
    setRows(
      est.items.length > 0
        ? est.items.map((item) => {
            const det = detectPartFromInventory(
              item.partNumber,
              parts,
              balances,
              vehicleEntries,
              lubricantDrums
            );
            const itemGstOn = isComponent ? Boolean(item.gstEnabled) : legacyActive;
            const itemGstRateStr = isComponent
              ? String(item.gstRate && item.gstRate > 0 ? item.gstRate : 18)
              : legacyRateStr;
            return {
              id: item.id,
              partId: item.partId || det.matchedPart?.id || det.matchedDrum?.partId || det.matchedDrum?.id || '',
              partNumber: item.partNumber,
              description: item.description,
              quantity: String(item.quantity),
              rate: String(item.rate),
              discountPercent:
                isComponent && item.discountPercent && item.discountPercent > 0
                  ? String(item.discountPercent)
                  : '0',
              isManualPart: item.isManualPart,
              referenceStock:
                det.matchedPart || det.matchedDrum
                  ? det.availableStock
                  : item.referenceStockAtCreation,
              gstEnabled: itemGstOn,
              gstRate: itemGstRateStr,
            };
          })
        : [createEmptyRow()]
    );
    setComputerCharges(String(est.computerCharges ?? 0));
    setComputerGstEnabled(
      isComponent ? Boolean(est.computerGstEnabled) : legacyActive && est.computerCharges > 0
    );
    setComputerGstRate(
      isComponent
        ? String(est.computerGstRate && est.computerGstRate > 0 ? est.computerGstRate : 18)
        : legacyRateStr
    );
    setLabourCharges(String(est.labourCharges ?? 0));
    setLabourGstEnabled(
      isComponent ? Boolean(est.labourGstEnabled) : legacyActive && est.labourCharges > 0
    );
    setLabourGstRate(
      isComponent
        ? String(est.labourGstRate && est.labourGstRate > 0 ? est.labourGstRate : 18)
        : legacyRateStr
    );
    if (Array.isArray(est.manualCharges) && est.manualCharges.length > 0) {
      setManualChargeRows(
        est.manualCharges.map((mc) => ({
          id: mc.id,
          label: mc.label,
          amount: String(mc.amount ?? 0),
          gstEnabled: isComponent ? Boolean(mc.gstEnabled) : legacyActive && mc.amount > 0,
          gstRate: isComponent
            ? String(mc.gstRate && mc.gstRate > 0 ? mc.gstRate : 18)
            : legacyRateStr,
        }))
      );
    } else if ((est.otherCharges ?? 0) > 0 || (est.otherChargesLabel ?? '').trim()) {
      setManualChargeRows([
        {
          id: `mc_legacy_${Date.now().toString(36)}`,
          label: est.otherChargesLabel || t('estOtherChargesDefault'),
          amount: String(est.otherCharges ?? 0),
          gstEnabled: isComponent
            ? Boolean(est.otherGstEnabled)
            : legacyActive && est.otherCharges > 0,
          gstRate: isComponent
            ? String(est.otherGstRate && est.otherGstRate > 0 ? est.otherGstRate : 18)
            : legacyRateStr,
        },
      ]);
    } else {
      setManualChargeRows([createEmptyManualChargeRow()]);
    }
    setDiscountAmount(String(est.discountAmount ?? 0));
    setGstType(est.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE');
    setGstin(est.gstin || '');
    setNotes(est.notes || '');
    setTermsAndConditions(est.termsAndConditions || '');
    setFormError(null);
    setViewingEstimate(null);
    setEditorOpen(true);
  };

  const handleRowPartNumberChange = (rowId: string, rawVal: string) => {
    const detection = detectPartFromInventory(
      rawVal,
      parts,
      balances,
      vehicleEntries,
      lubricantDrums
    );

    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        const resolvedId =
          detection.matchedPart?.id ||
          detection.matchedDrum?.partId ||
          detection.matchedDrum?.id ||
          '';
        const resolvedDescription =
          detection.matchedPart?.description || detection.matchedDrum?.oilGrade || '';
        if (detection.matchedPart || detection.matchedDrum) {
          const currentRate = sanitizeNonNegativeNumber(row.rate);
          const nextRate =
            currentRate > 0 && row.partId === resolvedId
              ? row.rate
              : detection.suggestedRate > 0
                ? String(detection.suggestedRate)
                : row.rate;

          return {
            ...row,
            partNumber: rawVal,
            partId: resolvedId,
            description: resolvedDescription,
            rate: nextRate,
            isManualPart: false,
            referenceStock: detection.availableStock,
          };
        }

        return {
          ...row,
          partNumber: rawVal,
          partId: '',
          isManualPart: rawVal.trim().length > 0,
          referenceStock: 0,
        };
      })
    );
  };

  const updateRowField = (
    rowId: string,
    field: 'description' | 'quantity' | 'rate' | 'discountPercent' | 'gstRate',
    value: string
  ) => {
    setRows((prev) =>
      prev.map((row) => (row.id === rowId ? { ...row, [field]: value } : row))
    );
  };

  const toggleRowGst = (rowId: string, enabled: boolean) => {
    setRows((prev) =>
      prev.map((row) =>
        row.id === rowId
          ? {
              ...row,
              gstEnabled: enabled,
              gstRate: enabled && (!row.gstRate || Number(row.gstRate) <= 0) ? '18' : row.gstRate,
            }
          : row
      )
    );
  };

  const addPartRow = () => {
    setRows((prev) => [...prev, createEmptyRow()]);
  };

  const removePartRow = (rowId: string) => {
    setRows((prev) => (prev.length <= 1 ? [createEmptyRow()] : prev.filter((r) => r.id !== rowId)));
  };

  const addManualChargeRow = (presetLabel = '') => {
    setManualChargeRows((prev) => [...prev, createEmptyManualChargeRow(presetLabel)]);
  };

  const addPresetManualCharge = (presetLabel: string) => {
    setManualChargeRows((prev) => {
      const emptyIdx = prev.findIndex(
        (mc) => mc.label.trim() === '' && sanitizeNonNegativeNumber(mc.amount) === 0
      );
      if (emptyIdx >= 0) {
        return prev.map((mc, i) => (i === emptyIdx ? { ...mc, label: presetLabel } : mc));
      }
      return [...prev, createEmptyManualChargeRow(presetLabel)];
    });
  };

  const updateManualChargeField = (
    rowId: string,
    field: 'label' | 'amount' | 'gstRate',
    value: string
  ) => {
    setManualChargeRows((prev) =>
      prev.map((row) => (row.id === rowId ? { ...row, [field]: value } : row))
    );
  };

  const toggleManualChargeGst = (rowId: string, enabled: boolean) => {
    setManualChargeRows((prev) =>
      prev.map((row) =>
        row.id === rowId
          ? {
              ...row,
              gstEnabled: enabled,
              gstRate: enabled && (!row.gstRate || Number(row.gstRate) <= 0) ? '18' : row.gstRate,
            }
          : row
      )
    );
  };

  const removeManualChargeRow = (rowId: string) => {
    setManualChargeRows((prev) =>
      prev.length <= 1 ? [createEmptyManualChargeRow()] : prev.filter((r) => r.id !== rowId)
    );
  };

  const buildValidatedPayload = (targetStatus: 'DRAFT' | 'FINALIZED'): EstimateInputPayload | null => {
    setFormError(null);
    const cleanDate = estimateDate.trim();
    const cleanVeh = vehicleNumber.trim().toUpperCase();
    const cleanCust = customerName.trim();

    if (!cleanDate) {
      setFormError(t('estErrSelectDate'));
      return null;
    }
    if (!cleanVeh) {
      setFormError(t('estErrVehReq'));
      return null;
    }
    if (!cleanCust) {
      setFormError(t('estErrCustReq'));
      return null;
    }

    const activeRows = rows.filter(
      (r) => r.partNumber.trim() !== '' || r.description.trim() !== ''
    );
    if (activeRows.length === 0) {
      setFormError(t('estErrMinOneItem'));
      return null;
    }

    const items: EstimateItem[] = [];
    for (let i = 0; i < activeRows.length; i++) {
      const r = activeRows[i];
      const partNumber = r.partNumber.trim().toUpperCase();
      const description = r.description.trim();
      const qty = sanitizePositiveQuantity(r.quantity);
      const rateNum = Number(r.rate);

      if (!partNumber) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('vehErrPartNoReq')}`);
        return null;
      }
      if (!description) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('estErrPartDescReq')}`);
        return null;
      }
      if (qty <= 0) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('errQtyGtZero')}`);
        return null;
      }
      if (!Number.isFinite(rateNum) || rateNum < 0) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('estErrRateNonNeg')}`);
        return null;
      }

      const discPctRaw = String(r.discountPercent ?? '').trim();
      const rowDiscPctNum = discPctRaw === '' ? 0 : Number(discPctRaw);
      if (!Number.isFinite(rowDiscPctNum) || rowDiscPctNum < 0 || rowDiscPctNum > 100) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('estErrInvalidDiscPct')}`);
        return null;
      }

      const rowGstNum = r.gstEnabled ? Number(r.gstRate) : 0;
      if (r.gstEnabled && (!Number.isFinite(rowGstNum) || rowGstNum < 0 || rowGstNum > 100)) {
        setFormError(`${t('errRowPrefix')} ${i + 1}: ${t('estErrInvalidGstPct')}`);
        return null;
      }

      const safeRate = sanitizeNonNegativeNumber(rateNum);
      const lineAmount = calculateEstimateLineAmount(qty, safeRate);
      const safeDiscPct = sanitizeDiscountPercent(rowDiscPctNum);
      const safeDiscAmt =
        safeDiscPct > 0 ? roundCurrency((lineAmount * safeDiscPct) / 100) : 0;
      items.push({
        id: r.id,
        partId: r.partId,
        partNumber,
        description,
        quantity: qty,
        rate: safeRate,
        amount: lineAmount,
        discountPercent: safeDiscPct,
        discountAmount: safeDiscAmt,
        isManualPart: r.isManualPart || !r.partId,
        referenceStockAtCreation: sanitizeNonNegativeNumber(r.referenceStock),
        gstEnabled: r.gstEnabled,
        gstRate: r.gstEnabled ? sanitizeGstRate(rowGstNum) : 0,
      });
    }

    const compNum = Number(computerCharges || 0);
    const labNum = Number(labourCharges || 0);
    const discNum = Number(discountAmount || 0);
    if (
      !Number.isFinite(compNum) || compNum < 0 ||
      !Number.isFinite(labNum) || labNum < 0 ||
      !Number.isFinite(discNum) || discNum < 0
    ) {
      setFormError(t('estErrChargesNonNeg'));
      return null;
    }

    const compGstNum = computerGstEnabled ? Number(computerGstRate) : 0;
    const labGstNum = labourGstEnabled ? Number(labourGstRate) : 0;

    if (computerGstEnabled && (!Number.isFinite(compGstNum) || compGstNum < 0 || compGstNum > 100)) {
      setFormError(`${t('estComputerCharges')}: ${t('estErrInvalidGstPct')}`);
      return null;
    }
    if (labourGstEnabled && (!Number.isFinite(labGstNum) || labGstNum < 0 || labGstNum > 100)) {
      setFormError(`${t('estLabourCharges')}: ${t('estErrInvalidGstPct')}`);
      return null;
    }

    const manualCharges: EstimateManualCharge[] = [];
    for (let i = 0; i < manualChargeRows.length; i++) {
      const mc = manualChargeRows[i];
      const cleanLabel = mc.label.trim();
      const rawAmt = Number(mc.amount || 0);
      if (!cleanLabel && (!mc.amount.trim() || rawAmt === 0)) {
        continue;
      }
      if (!cleanLabel) {
        setFormError(`${t('estErrManualLabelReq')} #${i + 1}`);
        return null;
      }
      if (!Number.isFinite(rawAmt) || rawAmt < 0) {
        setFormError(t('estErrChargesNonNeg'));
        return null;
      }
      const mcGstNum = mc.gstEnabled ? Number(mc.gstRate) : 0;
      if (mc.gstEnabled && (!Number.isFinite(mcGstNum) || mcGstNum < 0 || mcGstNum > 100)) {
        setFormError(`${cleanLabel}: ${t('estErrInvalidGstPct')}`);
        return null;
      }
      manualCharges.push({
        id: mc.id,
        label: cleanLabel.slice(0, 80),
        amount: sanitizeNonNegativeNumber(rawAmt),
        gstEnabled: mc.gstEnabled,
        gstRate: mc.gstEnabled ? sanitizeGstRate(mcGstNum) : 0,
      });
    }

    const othNum = manualCharges.reduce((sum, mc) => sum + mc.amount, 0);
    const othLabel =
      manualCharges.length === 1
        ? manualCharges[0].label
        : manualCharges
            .map((mc) => mc.label)
            .join(', ')
            .slice(0, 80);
    const activeManualRates = new Set(
      manualCharges.filter((mc) => mc.gstEnabled && mc.gstRate > 0).map((mc) => mc.gstRate)
    );

    return {
      estimateDate: cleanDate,
      vehicleNumber: cleanVeh,
      customerName: cleanCust,
      customerMobile: customerMobile.trim(),
      status: targetStatus,
      items,
      computerCharges: sanitizeNonNegativeNumber(compNum),
      computerGstEnabled,
      computerGstRate: computerGstEnabled ? sanitizeGstRate(compGstNum) : 0,
      labourCharges: sanitizeNonNegativeNumber(labNum),
      labourGstEnabled,
      labourGstRate: labourGstEnabled ? sanitizeGstRate(labGstNum) : 0,
      otherCharges: sanitizeNonNegativeNumber(othNum),
      otherChargesLabel: othLabel,
      otherGstEnabled: manualCharges.some((mc) => mc.gstEnabled),
      otherGstRate: activeManualRates.size === 1 ? Array.from(activeManualRates)[0] : 0,
      manualCharges,
      discountAmount: sanitizeNonNegativeNumber(discNum),
      gstMode: 'COMPONENT',
      gstType,
      gstin: gstin.trim().toUpperCase(),
      notes: notes.trim(),
      termsAndConditions: termsAndConditions.trim(),
    };
  };

  const handleSave = async (targetStatus: 'DRAFT' | 'FINALIZED', e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!canOperate) return;
    const payload = buildValidatedPayload(targetStatus);
    if (!payload) return;

    try {
      if (editingEstimate) {
        await onUpdateDraftEstimate(editingEstimate, payload);
      } else {
        await onCreateEstimate(payload);
      }
      resetEditor();
      setEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('estErrFailedSave'));
    }
  };

  const handlePrintEstimate = async (est: Estimate) => {
    setPrintNotice(null);
    const html = buildEstimatePrintableHtml(est, branding, language);
    if (isRunningInsideIframe()) {
      setViewingEstimate(est);
      setPrintNotice(t('estPrintBlockedNotice'));
      return;
    }
    const ok = await triggerPrintableIframePrint(html);
    if (!ok) {
      setViewingEstimate(est);
      setPrintNotice(t('estPrintAutoFailNotice'));
    }
  };

  const handleDownloadPdf = (est: Estimate) => {
    setPrintNotice(null);
    void downloadEstimatePdf(est, branding, language);
  };

  const openTransferModal = (est: Estimate) => {
    if (!canOperate) return;
    if (est.status !== 'FINALIZED' && est.status !== 'ACCEPTED') return;
    const defaultSelected = new Set<string>();
    for (const item of est.items) {
      const hasPartMatch =
        Boolean(item.partId && parts.some((p) => p.id === item.partId)) ||
        parts.some(
          (p) => p.partNumber.trim().toUpperCase() === item.partNumber.trim().toUpperCase()
        );
      const hasDrumMatch =
        Boolean(
          item.partId &&
            lubricantDrums.some((d) => d.status === 'ACTIVE' && d.id === item.partId)
        ) || findMatchingActiveDrums(item.partNumber, lubricantDrums).length > 0;
      if (hasPartMatch || hasDrumMatch) {
        defaultSelected.add(item.id);
      }
    }
    setSelectedTransferIds(defaultSelected);
    setTransferEstimate(est);
  };

  const toggleTransferItem = (itemId: string) => {
    if (!canOperate) return;
    setSelectedTransferIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleConfirmTransferToJobCard = () => {
    if (!canOperate || !transferEstimate) return;
    const { draft } = buildJobCardTransferDraft(
      transferEstimate,
      Array.from(selectedTransferIds),
      parts,
      balances,
      lubricantDrums
    );
    if (draft.items.length === 0) return;
    setTransferEstimate(null);
    setViewingEstimate(null);
    onTransferToJobCard(draft);
  };

  const handleDuplicateAndOpen = async (est: Estimate) => {
    if (!canOperate) return;
    await onDuplicateEstimate(est);
    setViewingEstimate(null);
  };

  const canDeleteRow = (est: Estimate) =>
    est.status === 'DRAFT' ? canOperate : canDeleteFinalized;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
            <FileText className="w-7 h-7 text-blue-700 dark:text-blue-400" />
            <span>{t('estimateTitle')}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('estimateSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {canOperate && (
            <button
              type="button"
              onClick={() => (editorOpen ? setEditorOpen(false) : openNewEstimate())}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                editorOpen ? 'rs-btn-secondary' : 'rs-btn-primary'
              }`}
            >
              {editorOpen ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{editorOpen ? t('close') : t('newEstimate')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Stock Safety Banner & Store Staff Read-Only Indicator */}
      <div className="rs-reveal rs-stagger-1 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 px-4 py-3 flex items-start gap-3 text-xs text-emerald-900 dark:text-emerald-200">
        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <p>
          <strong>{t('estStockSafetyTitle')}</strong> {t('estStockSafetyBody')}
        </p>
      </div>

      {!canOperate && (
        <div className="rs-reveal rs-stagger-1 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/60 px-4 py-3 flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300">
          <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
          <p>
            <strong>{t('estReadOnlyTitle')}</strong> {t('estReadOnlyBody')}
          </p>
        </div>
      )}

      {/* Inline Estimate Builder / Draft Editor */}
      {canOperate && editorOpen && (
        <div className="rs-reveal rs-surface border-blue-200/80 dark:border-blue-900/70 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-slate-800 bg-blue-50/50 dark:bg-blue-950/20 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileText className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {editingEstimate
                    ? `${t('estEditDraftPrefix')} ${editingEstimate.estimateNumber}`
                    : t('newEstimate')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('estSnapshotHint')}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                {t('estNoPrefix')} <strong>{previewEstimateNumber}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-blue-700 text-white font-semibold">
                {t('grandTotal')}: {formatInrCurrency(liveTotals.grandTotal)}
              </span>
            </div>
          </div>

          <form onSubmit={(e) => void handleSave('DRAFT', e)} className="p-5 space-y-6">
            {formError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-900 dark:text-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            {/* Estimate Header Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('estDateLabel')}
                </label>
                <input
                  type="date"
                  required
                  value={estimateDate}
                  onChange={(e) => setEstimateDate(e.target.value)}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('estVehicleRegLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder={t('estVehicleRegPlaceholder')}
                  maxLength={40}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('estCustomerNameLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder={t('estCustomerNamePlaceholder')}
                  maxLength={120}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('estCustomerMobileLabel')}
                </label>
                <input
                  type="tel"
                  value={customerMobile}
                  onChange={(e) => setCustomerMobile(e.target.value)}
                  placeholder={t('estCustomerMobilePlaceholder')}
                  maxLength={30}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono"
                />
              </div>
            </div>

            {/* Parts Datalist for Fast Auto-Detection (Spare Parts + Active Oil Drums) */}
            <datalist id="rs-estimate-parts-datalist">
              {parts.map((p) => (
                <option key={p.id} value={p.partNumber}>
                  {p.description}
                </option>
              ))}
              {lubricantDrums
                .filter((d) => d.status === 'ACTIVE')
                .map((d) => {
                  const code = getDrumDisplayCode(d);
                  if (!code) return null;
                  return (
                    <option key={`oil-${d.id}`} value={code}>
                      {`${d.oilGrade} · ${d.rackLocation}`}
                    </option>
                  );
                })}
            </datalist>

            {/* Parts Selection Section */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {t('estPartsItemsTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('estPartsItemsHint')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addPartRow}
                  className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('estAddPartRowBtn')}</span>
                </button>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/90 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 pl-3 pr-2 w-8">#</th>
                      <th className="py-2.5 px-2 min-w-[160px]">{t('estPartNumCol')}</th>
                      <th className="py-2.5 px-2 min-w-[190px]">{t('estPartDescCol')}</th>
                      <th className="py-2.5 px-2 min-w-[92px] text-right">{t('estQtyCol')}</th>
                      <th className="py-2.5 px-2 min-w-[144px] text-right">{t('estRateCol')}</th>
                      <th className="py-2.5 px-2 min-w-[104px] text-right">{t('estItemDiscCol')}</th>
                      <th className="py-2.5 px-2 min-w-[175px]">{t('estItemGstCol')}</th>
                      <th className="py-2.5 px-2 min-w-[125px] text-right">{t('estAmountTotalCol')}</th>
                      <th className="py-2.5 pl-2 pr-3 w-11 text-center">{t('estDelCol')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {rows.map((row, idx) => {
                      const rowCalc = liveTotals.itemCalculations[idx];
                      const lineAmount =
                        rowCalc?.baseAmount ??
                        calculateEstimateLineAmount(
                          sanitizeNonNegativeNumber(row.quantity),
                          sanitizeNonNegativeNumber(row.rate)
                        );
                      const rowDiscAmt = rowCalc?.itemDiscountAmount ?? 0;
                      const rowAfterDisc = roundCurrency(Math.max(0, lineAmount - rowDiscAmt));
                      const rowGstAmt = rowCalc?.gstAmount ?? 0;
                      const rowLineTotal = rowCalc?.lineTotal ?? rowAfterDisc;
                      const rowDetection = row.partNumber.trim()
                        ? detectPartFromInventory(
                            row.partNumber,
                            parts,
                            balances,
                            vehicleEntries,
                            lubricantDrums
                          )
                        : null;
                      const rowSup = rowDetection?.supersession;

                      return (
                        <tr key={row.id} className="align-top bg-white dark:bg-slate-900">
                          <td className="py-2.5 pl-3 pr-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              list="rs-estimate-parts-datalist"
                              value={row.partNumber}
                              onChange={(e) => handleRowPartNumberChange(row.id, e.target.value)}
                              placeholder={t('estEnterOrSelectPart')}
                              maxLength={80}
                              className="rs-input w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-mono uppercase"
                            />
                            {row.partId ? (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    row.referenceStock > 1
                                      ? 'bg-emerald-500'
                                      : row.referenceStock === 1
                                        ? 'bg-amber-500'
                                        : 'bg-red-500'
                                  }`}
                                />
                                {rowDetection?.matchedDrum && !rowDetection.matchedPart && (
                                  <span className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[9px] font-bold">
                                    {t('lubAutoBadge')}
                                  </span>
                                )}
                                <span className="text-slate-500 dark:text-slate-400">
                                  {t('estRefStockPrefix')}{' '}
                                  <strong className="font-mono text-slate-800 dark:text-slate-200">
                                    {row.referenceStock}
                                  </strong>{' '}
                                  {t('estInfoOnlySuffix')}
                                </span>
                                {rowSup?.isSuperseded && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                                    {t('badgeSuperseded')}
                                  </span>
                                )}
                                {rowSup?.hasInStockAlternate && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[10px] font-semibold">
                                    {t('badgeAltAvailable')}
                                  </span>
                                )}
                              </div>
                            ) : row.isManualPart ? (
                              <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-400 font-medium">
                                {t('estManualItemNote')}
                              </div>
                            ) : null}

                            {rowSup?.isSuperseded && (
                              <div className="mt-1.5 rounded-md border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-2 py-1.5 text-[11px] text-amber-900 dark:text-amber-100 space-y-1">
                                <div>
                                  {t('supersededByPrefix')}{' '}
                                  <strong className="font-mono">{rowSup.replacementPartNumber}</strong>
                                  {rowSup.replacementPart
                                    ? ` — ${rowSup.replacementStock} ${
                                        rowSup.replacementRackText
                                          ? `${t('inStockAtRackPhrase')} ${rowSup.replacementRackText}`
                                          : t('noStockAtAnyRack')
                                      }`
                                    : ` (${t('notInCatalogYet')})`}
                                </div>
                                {rowSup.replacementPart && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRowPartNumberChange(row.id, rowSup.replacementPartNumber)
                                    }
                                    className="px-2 py-0.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-semibold transition-colors duration-150"
                                  >
                                    {t('switchToReplacementBtn')}
                                  </button>
                                )}
                              </div>
                            )}

                            {!rowSup?.isSuperseded &&
                              rowSup?.hasInStockAlternate &&
                              row.referenceStock <= 0 && (
                                <div className="mt-1.5 rounded-md border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 px-2 py-1 text-[11px] text-blue-900 dark:text-blue-200 flex flex-wrap items-center gap-1.5">
                                  <span>{t('badgeAlternatePart')}:</span>
                                  {rowSup.alternateParts
                                    .filter((a) => a.totalStock > 0)
                                    .slice(0, 2)
                                    .map((alt) => (
                                      <button
                                        key={alt.part.id}
                                        type="button"
                                        onClick={() =>
                                          handleRowPartNumberChange(row.id, alt.part.partNumber)
                                        }
                                        className="px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 font-mono font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100/70"
                                      >
                                        {alt.part.partNumber} ({alt.totalStock})
                                      </button>
                                    ))}
                                </div>
                              )}
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={row.description}
                              onChange={(e) => updateRowField(row.id, 'description', e.target.value)}
                              placeholder={t('estPartDescPlaceholder')}
                              maxLength={300}
                              className="rs-input w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min="0.01"
                              step="any"
                              value={row.quantity}
                              onChange={(e) => updateRowField(row.id, 'quantity', e.target.value)}
                              className="rs-input w-full min-w-[78px] min-h-[36px] px-2.5 py-1.5 rounded-lg text-sm font-mono text-right tabular-nums"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={row.rate}
                              onChange={(e) => updateRowField(row.id, 'rate', e.target.value)}
                              className="rs-input w-full min-w-[128px] min-h-[36px] px-2.5 py-1.5 rounded-lg text-sm font-mono text-right tabular-nums"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <div className="relative min-w-[78px]">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="any"
                                value={row.discountPercent}
                                onChange={(e) =>
                                  updateRowField(row.id, 'discountPercent', e.target.value)
                                }
                                placeholder="0"
                                aria-label={`${t('estDiscPctForPartRow')} ${idx + 1}`}
                                className="rs-input w-full min-h-[36px] pl-2 pr-5 py-1.5 rounded-lg text-xs font-mono text-right tabular-nums"
                              />
                              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                %
                              </span>
                            </div>
                            {rowDiscAmt > 0 && (
                              <div className="mt-1 text-[10px] font-mono text-right text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                -{formatInrCurrency(rowDiscAmt)}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2">
                            <div className="flex items-center gap-2">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  checked={row.gstEnabled}
                                  onChange={(e) => toggleRowGst(row.id, e.target.checked)}
                                  aria-label={`${t('estEnableGstForPartRow')} ${idx + 1}`}
                                  className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                                />
                                <span
                                  className={`text-[11px] font-semibold ${
                                    row.gstEnabled
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {row.gstEnabled ? t('estGstOn') : t('estGstOff')}
                                </span>
                              </label>
                              {row.gstEnabled && (
                                <div className="relative flex-1 min-w-[72px] max-w-[84px]">
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="any"
                                    value={row.gstRate}
                                    onChange={(e) =>
                                      updateRowField(row.id, 'gstRate', e.target.value)
                                    }
                                    aria-label={`${t('estGstPctForPartRow')} ${idx + 1}`}
                                    className="rs-input w-full min-h-[34px] pl-2 pr-5 py-1 rounded-lg text-xs font-mono text-right tabular-nums"
                                  />
                                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                    %
                                  </span>
                                </div>
                              )}
                            </div>
                            <div className="mt-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                              {row.gstEnabled ? (
                                <span className="text-blue-700 dark:text-blue-400">
                                  {t('estGstPrefix')} {formatInrCurrency(rowGstAmt)}
                                </span>
                              ) : (
                                <span>{t('estNoGstTaxZero')}</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {rowDiscAmt > 0 && (
                              <div className="text-[10px] text-slate-400 line-through">
                                {formatInrCurrency(lineAmount)}
                              </div>
                            )}
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {formatInrCurrency(rowAfterDisc)}
                            </div>
                            {row.gstEnabled && rowGstAmt > 0 && (
                              <div className="text-[10px] text-blue-700 dark:text-blue-400 font-semibold">
                                {t('estTotalPrefix')} {formatInrCurrency(rowLineTotal)}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pl-2 pr-3 text-center">
                            <button
                              type="button"
                              onClick={() => removePartRow(row.id)}
                              aria-label={t('estRemoveRowLabel')}
                              className="min-h-[34px] min-w-[34px] rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Additional Charges (with Independent GST) + Tax Supply Settings + Live Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left 7 cols: Additional Charges & Supply Settings & Notes */}
              <div className="lg:col-span-7 space-y-5">
                {/* Additional Charges with Compact Row-Wise Independent GST Controls */}
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-1.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      {t('estAddChargesTitle')}
                    </h3>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t('estAddChargesHint')}
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {/* Computer Charges — Compact Single Row */}
                    <div className="px-3 py-2 flex flex-wrap items-center gap-2">
                      <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        {t('estComputerLabel')}
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={computerCharges}
                        onChange={(e) => setComputerCharges(e.target.value)}
                        aria-label={t('estComputerCharges')}
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={computerGstEnabled}
                            onChange={(e) => setComputerGstEnabled(e.target.checked)}
                            aria-label={`${t('estEnableGstAria')} - ${t('estComputerCharges')}`}
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <span
                            className={`text-[11px] font-semibold ${
                              computerGstEnabled
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {computerGstEnabled ? t('estGstLabel') : t('estNoGstLabel')}
                          </span>
                        </label>
                        {computerGstEnabled && (
                          <>
                            <div className="relative w-[68px]">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="any"
                                value={computerGstRate}
                                onChange={(e) => setComputerGstRate(e.target.value)}
                                aria-label={`${t('estComputerCharges')} ${t('estGstPctCol')}`}
                                className="rs-input w-full min-h-[32px] pl-1.5 pr-4 py-0.5 rounded-lg text-xs font-mono text-right tabular-nums"
                              />
                              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                %
                              </span>
                            </div>
                            <span className="text-[11px] font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                              +{formatInrCurrency(liveTotals.computerGstAmount)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Labour Charges — Compact Single Row */}
                    <div className="px-3 py-2 flex flex-wrap items-center gap-2">
                      <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        {t('estLabourLabel')}
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={labourCharges}
                        onChange={(e) => setLabourCharges(e.target.value)}
                        aria-label={t('estLabourCharges')}
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={labourGstEnabled}
                            onChange={(e) => setLabourGstEnabled(e.target.checked)}
                            aria-label={`${t('estEnableGstAria')} - ${t('estLabourCharges')}`}
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <span
                            className={`text-[11px] font-semibold ${
                              labourGstEnabled
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {labourGstEnabled ? t('estGstLabel') : t('estNoGstLabel')}
                          </span>
                        </label>
                        {labourGstEnabled && (
                          <>
                            <div className="relative w-[68px]">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="any"
                                value={labourGstRate}
                                onChange={(e) => setLabourGstRate(e.target.value)}
                                aria-label={`${t('estLabourCharges')} ${t('estGstPctCol')}`}
                                className="rs-input w-full min-h-[32px] pl-1.5 pr-4 py-0.5 rounded-lg text-xs font-mono text-right tabular-nums"
                              />
                              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                %
                              </span>
                            </div>
                            <span className="text-[11px] font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                              +{formatInrCurrency(liveTotals.labourGstAmount)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Manual Work / Extra Charges — Multi-Row Below Computer & Labour */}
                    <div className="px-3 py-3 space-y-2.5 bg-blue-50/35 dark:bg-blue-950/15">
                      <datalist id="rs-estimate-manual-datalist">
                        <option value="Up-down Charges" />
                        <option value="Engine Opening & Fitting Charges" />
                        <option value="Transportation Charges" />
                        <option value="Lathe Work Charges" />
                        <option value="Diesel" />
                        <option value="Cleaning" />
                        <option value="Washing" />
                        <option value="Greasing" />
                        <option value="Towing Charges" />
                      </datalist>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="block text-xs font-bold text-slate-800 dark:text-slate-100">
                            {t('estManualBoxTitle')}
                          </span>
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                            {t('estManualBoxHint')}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => addManualChargeRow()}
                          className="rs-btn-secondary min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t('estAddManualChargeBtn')}</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          t('estPresetUpdown'),
                          t('estPresetEngineOpening'),
                          t('estPresetTransport'),
                          t('estPresetLatheWork'),
                          t('estPresetDiesel'),
                          t('estPresetCleaning'),
                        ].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => addPresetManualCharge(preset)}
                            className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-700 dark:hover:text-blue-300 transition-colors"
                          >
                            + {preset}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-2">
                        {manualChargeRows.map((mc, idx) => {
                          const mcCalc = liveTotals.manualChargeCalculations?.[idx];
                          const mcGstAmt = mcCalc?.gstAmount ?? 0;
                          const mcAmtNum = sanitizeNonNegativeNumber(mc.amount);
                          return (
                            <div
                              key={mc.id}
                              className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] font-mono text-slate-400 w-5 shrink-0">
                                  #{idx + 1}
                                </span>
                                <input
                                  type="text"
                                  list="rs-estimate-manual-datalist"
                                  value={mc.label}
                                  onChange={(e) =>
                                    updateManualChargeField(mc.id, 'label', e.target.value)
                                  }
                                  placeholder={t('estManualChargePlaceholder')}
                                  maxLength={80}
                                  aria-label={`${t('estLabelWord')} #${idx + 1}`}
                                  className="rs-input flex-1 min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium"
                                />
                                <button
                                  type="button"
                                  onClick={() => removeManualChargeRow(mc.id)}
                                  aria-label={t('estRemoveManualRowLabel')}
                                  className="min-h-[32px] min-w-[32px] rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 pl-0 sm:pl-7">
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={mc.amount}
                                  onChange={(e) =>
                                    updateManualChargeField(mc.id, 'amount', e.target.value)
                                  }
                                  aria-label={`${t('estOtherChargesDefault')} #${idx + 1}`}
                                  className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                                />
                                <div className="flex items-center gap-2 ml-auto">
                                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                                    <input
                                      type="checkbox"
                                      checked={mc.gstEnabled}
                                      onChange={(e) =>
                                        toggleManualChargeGst(mc.id, e.target.checked)
                                      }
                                      aria-label={`${t('estEnableGstAria')} - ${mc.label || t('estOtherChargesDefault')} #${idx + 1}`}
                                      className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                                    />
                                    <span
                                      className={`text-[11px] font-semibold ${
                                        mc.gstEnabled
                                          ? 'text-blue-700 dark:text-blue-400'
                                          : 'text-slate-500 dark:text-slate-400'
                                      }`}
                                    >
                                      {mc.gstEnabled ? t('estGstLabel') : t('estNoGstLabel')}
                                    </span>
                                  </label>
                                  {mc.gstEnabled && (
                                    <>
                                      <div className="relative w-[68px]">
                                        <input
                                          type="number"
                                          min="0"
                                          max="100"
                                          step="any"
                                          value={mc.gstRate}
                                          onChange={(e) =>
                                            updateManualChargeField(mc.id, 'gstRate', e.target.value)
                                          }
                                          aria-label={`${mc.label || t('estOtherChargesDefault')} #${idx + 1} ${t('estGstPctCol')}`}
                                          className="rs-input w-full min-h-[32px] pl-1.5 pr-4 py-0.5 rounded-lg text-xs font-mono text-right tabular-nums"
                                        />
                                        <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                          %
                                        </span>
                                      </div>
                                      <span className="text-[11px] font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                                        +{formatInrCurrency(mcGstAmt)}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              {mc.label.trim().length > 0 && mcAmtNum <= 0 && (
                                <p className="text-[11px] text-amber-700 dark:text-amber-400 pl-0 sm:pl-7">
                                  {t('estManualAmountZeroHint')}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Discount — Compact Single Row */}
                    <div className="px-3 py-2 flex flex-wrap items-center gap-2 bg-slate-50/40 dark:bg-slate-950/30">
                      <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        {t('estDiscountLabel')}
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={discountAmount}
                        onChange={(e) => setDiscountAmount(e.target.value)}
                        aria-label={t('estDiscountShort')}
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <span className="text-[11px] text-slate-400 ml-auto">
                        {t('estDiscountHint')}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Tax Supply Settings (No global GST ON/OFF switch) */}
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      {t('estSupplyTypeTitle')}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('estSupplyTypeDesc')}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t('estSupplyTypeLabel')}
                      </label>
                      <select
                        value={gstType}
                        onChange={(e) => setGstType(e.target.value as EstimateGstType)}
                        className="rs-input w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium"
                      >
                        <option value="INTRA_STATE">{t('estIntraStateOption')}</option>
                        <option value="INTER_STATE">{t('estInterStateOption')}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t('estStoreGstinLabel')}
                      </label>
                      <input
                        type="text"
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        placeholder={t('estStoreGstinPlaceholder')}
                        maxLength={30}
                        className="rs-input w-full min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono uppercase"
                      />
                    </div>
                  </div>
                </div>

                {/* Notes & Terms */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('estNotesOptionalLabel')}
                    </label>
                    <textarea
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      maxLength={500}
                      placeholder={t('estNotesPlaceholder')}
                      className="rs-input w-full px-3 py-2 rounded-xl text-xs resize-y"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('estTermsLabel')}
                    </label>
                    <textarea
                      rows={3}
                      value={termsAndConditions}
                      onChange={(e) => setTermsAndConditions(e.target.value)}
                      maxLength={1000}
                      className="rs-input w-full px-3 py-2 rounded-xl text-xs resize-y"
                    />
                  </div>
                </div>
              </div>

              {/* Right 5 cols: Live Financial Summary */}
              <div className="lg:col-span-5">
                <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-5 space-y-3 h-full flex flex-col justify-between">
                  <div className="space-y-2.5 text-sm">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      {t('estQuotationSummaryTitle')}
                    </h3>
                    {liveTotals.anyGstEnabled && (
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-200/80 dark:border-slate-800 pb-1">
                        <span>{language === 'hi' ? 'विवरण' : 'Item'}</span>
                        <span className="text-right min-w-[74px]">{language === 'hi' ? 'राशि' : 'Amount'}</span>
                        <span className="text-right min-w-[66px]">{language === 'hi' ? 'जीएसटी' : 'GST Amt'}</span>
                      </div>
                    )}
                    <div className={`${liveTotals.anyGstEnabled ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'} text-slate-700 dark:text-slate-300`}>
                      <span>{t('estPartsSubtotal')}</span>
                      <span className={`font-mono font-semibold tabular-nums text-right ${liveTotals.anyGstEnabled ? 'min-w-[74px]' : ''}`}>
                        {formatInrCurrency(liveTotals.partsSubtotal)}
                      </span>
                      {liveTotals.anyGstEnabled && (
                        <span className="font-mono text-xs text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[66px]">
                          {formatInrCurrency(
                            liveTotals.componentBreakdown
                              .filter((c) => c.category === 'PART')
                              .reduce((acc, c) => acc + c.gstAmount, 0)
                          )}
                        </span>
                      )}
                    </div>
                    <div className={`${liveTotals.anyGstEnabled ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'} text-slate-600 dark:text-slate-400 text-xs`}>
                      <span>
                        {t('estComputerCharges')}{' '}
                        <span className="text-[10px] font-mono text-slate-400">
                          {computerGstEnabled
                            ? `(${t('estGstLabel')} ${formatRateLabel(sanitizeGstRate(computerGstRate))})`
                            : `(${t('estNoGstLabel')})`}
                        </span>
                      </span>
                      <span className={`font-mono tabular-nums text-right ${liveTotals.anyGstEnabled ? 'min-w-[74px]' : ''}`}>
                        {formatInrCurrency(sanitizeNonNegativeNumber(computerCharges))}
                      </span>
                      {liveTotals.anyGstEnabled && (
                        <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[66px]">
                          {formatInrCurrency(liveTotals.computerGstAmount)}
                        </span>
                      )}
                    </div>
                    <div className={`${liveTotals.anyGstEnabled ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'} text-slate-600 dark:text-slate-400 text-xs`}>
                      <span>
                        {t('estLabourCharges')}{' '}
                        <span className="text-[10px] font-mono text-slate-400">
                          {labourGstEnabled
                            ? `(${t('estGstLabel')} ${formatRateLabel(sanitizeGstRate(labourGstRate))})`
                            : `(${t('estNoGstLabel')})`}
                        </span>
                      </span>
                      <span className={`font-mono tabular-nums text-right ${liveTotals.anyGstEnabled ? 'min-w-[74px]' : ''}`}>
                        {formatInrCurrency(sanitizeNonNegativeNumber(labourCharges))}
                      </span>
                      {liveTotals.anyGstEnabled && (
                        <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[66px]">
                          {formatInrCurrency(liveTotals.labourGstAmount)}
                        </span>
                      )}
                    </div>
                    {manualChargeRows.map((mc, idx) => {
                      const amt = sanitizeNonNegativeNumber(mc.amount);
                      if (amt <= 0 && !mc.label.trim()) return null;
                      const mcKey = mc.id || `charge_manual_${idx}`;
                      const mcGst =
                        liveTotals.componentBreakdown.find(
                          (c) => c.category === 'OTHER' && c.key === mcKey
                        )?.gstAmount ?? 0;
                      return (
                        <div
                          key={mc.id}
                          className={`${liveTotals.anyGstEnabled ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between gap-2'} text-slate-600 dark:text-slate-400 text-xs`}
                        >
                          <span className="truncate">
                            {mc.label.trim() || `${t('estOtherChargesDefault')} #${idx + 1}`}{' '}
                            <span className="text-[10px] font-mono text-slate-400">
                              {mc.gstEnabled
                                ? `(${t('estGstLabel')} ${formatRateLabel(sanitizeGstRate(mc.gstRate))})`
                                : `(${t('estNoGstLabel')})`}
                            </span>
                          </span>
                          <span className={`font-mono tabular-nums whitespace-nowrap text-right ${liveTotals.anyGstEnabled ? 'min-w-[74px]' : ''}`}>
                            {formatInrCurrency(amt)}
                          </span>
                          {liveTotals.anyGstEnabled && (
                            <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap text-right min-w-[66px]">
                              {formatInrCurrency(mcGst)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                    {(liveTotals.partsDiscountTotal ?? 0) > 0 && (
                      <div className="flex justify-between text-emerald-700 dark:text-emerald-400 text-xs">
                        <span>{t('estPartsDiscount')}</span>
                        <span className="font-mono tabular-nums">
                          - {formatInrCurrency(liveTotals.partsDiscountTotal ?? 0)}
                        </span>
                      </div>
                    )}
                    {liveTotals.discountAmount > 0 && (
                      <div className="flex justify-between text-emerald-700 dark:text-emerald-400 text-xs">
                        <span>{t('estDiscountProportional')}</span>
                        <span className="font-mono tabular-nums">
                          - {formatInrCurrency(liveTotals.discountAmount)}
                        </span>
                      </div>
                    )}
                    {((liveTotals.partsDiscountTotal ?? 0) > 0 || liveTotals.discountAmount > 0) && (
                      <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
                        <span>{t('estNetSubtotal')}</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(liveTotals.netSubtotal)}
                        </span>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                      {liveTotals.nonTaxableAmount > 0 && (
                        <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400">
                          <span>{t('estNonTaxableOff')}</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(liveTotals.nonTaxableAmount)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between font-semibold text-slate-900 dark:text-slate-100">
                        <span>{t('estTaxableAmount')}</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(liveTotals.taxableAmount)}
                        </span>
                      </div>
                    </div>

                    {liveTotals.rateBreakdown.length > 0 && (
                      <div className="space-y-1.5 pt-1 text-xs text-slate-700 dark:text-slate-300">
                        {liveTotals.rateBreakdown.map((slab) =>
                          gstType === 'INTER_STATE' ? (
                            <div key={slab.gstRate} className="flex justify-between">
                              <span>
                                IGST @ {formatRateLabel(slab.gstRate)}{' '}
                                <span className="text-[10px] text-slate-400">
                                  ({t('estOnPrefix')} {formatInrCurrency(slab.taxableAmount)})
                                </span>
                              </span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(slab.igstAmount)}
                              </span>
                            </div>
                          ) : (
                            <div key={slab.gstRate} className="space-y-1">
                              <div className="flex justify-between">
                                <span>
                                  CGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))}{' '}
                                  <span className="text-[10px] text-slate-400">
                                    ({t('estOnPrefix')} {formatInrCurrency(slab.taxableAmount)})
                                  </span>
                                </span>
                                <span className="font-mono tabular-nums">
                                  {formatInrCurrency(slab.cgstAmount)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>
                                  SGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))}{' '}
                                  <span className="text-[10px] text-slate-400">
                                    ({t('estOnPrefix')} {formatInrCurrency(slab.taxableAmount)})
                                  </span>
                                </span>
                                <span className="font-mono tabular-nums">
                                  {formatInrCurrency(slab.sgstAmount)}
                                </span>
                              </div>
                            </div>
                          )
                        )}
                        <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800 flex justify-between font-semibold text-blue-700 dark:text-blue-400">
                          <span>{t('estTotalGst')}</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(liveTotals.gstAmount)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Compact Per-Component GST Preview */}
                    {liveTotals.componentBreakdown.length > 0 && liveTotals.anyGstEnabled && (
                      <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {t('estComponentBreakdownHeading')}
                        </div>
                        <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
                          {liveTotals.componentBreakdown.map((comp) => (
                            <div
                              key={comp.key}
                              className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400"
                            >
                              <span className="truncate">{comp.label}</span>
                              <span className="font-mono whitespace-nowrap tabular-nums">
                                {comp.gstEnabled && comp.gstRate > 0 ? (
                                  <span className="text-blue-700 dark:text-blue-400">
                                    {formatRateLabel(comp.gstRate)} &bull;{' '}
                                    {formatInrCurrency(comp.gstAmount)}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">{t('estGstOff')} &bull; ₹0.00</span>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-3 mt-2 border-t-2 border-blue-200 dark:border-blue-900/70 flex items-baseline justify-between">
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {t('grandTotal')}
                      </span>
                      <span className="text-xl font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {formatInrCurrency(liveTotals.grandTotal)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        resetEditor();
                        setEditorOpen(false);
                      }}
                      className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-xs font-medium"
                    >
                      {t('cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800 disabled:opacity-50"
                    >
                      {saving ? t('saving') : t('estSaveAsDraftBtn')}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave('FINALIZED')}
                      className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{saving ? t('saving') : t('estSaveAndFinalizeBtn')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* KPI Strip */}
      <div className="rs-reveal rs-stagger-2 grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">{t('estKpiTotal')}</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {kpiStats.total}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">{t('estKpiDrafts')}</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {kpiStats.drafts}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">{t('estKpiFinalAccepted')}</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
            {kpiStats.activeQuotes}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">{t('estKpiConverted')}</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpiStats.converted}
          </p>
        </div>
        <div className="col-span-2 lg:col-span-1 bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-2xl p-4 shadow-xs">
          <p className="text-xs text-blue-700 dark:text-blue-400 font-semibold">{t('estKpiQuotedValue')}</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-blue-900 dark:text-blue-200">
            {formatInrCurrency(kpiStats.totalQuotedValue, false)}
          </p>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[210px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('estSearchPlaceholder')}
            className="rs-input w-full min-h-[38px] pl-10 pr-3 py-1.5 rounded-xl text-sm"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'ALL' | EstimateStatus)}
          className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-sm"
        >
          <option value="ALL">{t('allStatusesOption')}</option>
          <option value="DRAFT">{t('estStatusDraft')}</option>
          <option value="FINALIZED">{t('estStatusFinalized')}</option>
          <option value="ACCEPTED">{t('estStatusAccepted')}</option>
          <option value="REJECTED">{t('estStatusRejected')}</option>
          <option value="CONVERTED">{t('estStatusConverted')}</option>
        </select>

        <input
          type="date"
          aria-label={t('fromDate')}
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono"
        />
        <input
          type="date"
          aria-label={t('toDate')}
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono"
        />

        {(searchQuery || statusFilter !== 'ALL' || fromDate || toDate) && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('ALL');
              setFromDate('');
              setToDate('');
            }}
            className="text-xs text-blue-700 dark:text-blue-400 hover:underline px-2"
          >
            {t('clearFilters')}
          </button>
        )}
      </div>

      {/* Estimate History Table */}
      <div className="rs-reveal rs-stagger-3 rs-surface rounded-2xl overflow-hidden">
        {filteredEstimates.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <FileText className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {estimates.length === 0
                ? t('estEmptyNone')
                : t('estEmptyFiltered')}
            </p>
            {canOperate && estimates.length === 0 && (
              <button
                type="button"
                onClick={openNewEstimate}
                className="rs-btn-primary mt-2 min-h-[38px] px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>{t('estCreateFirstBtn')}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-5 pr-3 whitespace-nowrap">{t('estColNo')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('date')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('estColVehicle')}</th>
                  <th className="py-3 px-3">{t('estColCustomer')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('estColParts')}</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">{t('grandTotal')}</th>
                  <th className="py-3 px-3 whitespace-nowrap">{t('status')}</th>
                  <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredEstimates.map((est) => {
                  const st = statusMeta(est.status, t);
                  return (
                    <tr key={est.id} className="rs-table-row">
                      <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                        <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                          {est.estimateNumber}
                        </div>
                        {est.revisionNumber > 1 && (
                          <div className="text-[10px] text-slate-500">
                            {t('estRevPrefix')} {est.revisionNumber}
                            {est.sourceEstimateNumber ? ` • ${t('estFromPrefix')} ${est.sourceEstimateNumber}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {est.estimateDate}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {est.vehicleNumber}
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                          {est.customerName}
                        </div>
                        {est.customerMobile && (
                          <div className="text-[11px] font-mono text-slate-500">
                            {est.customerMobile}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {est.items.length}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100">
                          {formatInrCurrency(est.grandTotal)}
                        </div>
                        {est.gstAmount > 0 && (
                          <div className="text-[10px] text-slate-500 font-mono">
                            {t('estInclGstPrefix')}{' '}
                            {est.gstRate > 0 ? formatRateLabel(est.gstRate) : formatInrCurrency(est.gstAmount)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className={`inline-flex items-center gap-1.5 text-xs font-semibold ${st.textClass}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dotClass}`} />
                          <span>{st.label}</span>
                        </div>
                        {est.convertedJobCardNumber && (
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                            {t('estJcPrefix')} {est.convertedJobCardNumber}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setPrintNotice(null);
                              setViewingEstimate(est);
                            }}
                            title={t('estViewDetailsTip')}
                            className="p-2 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {canOperate && est.status === 'DRAFT' && (
                            <button
                              type="button"
                              onClick={() => openEditDraft(est)}
                              title={t('estEditDraftTip')}
                              className="p-2 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                          )}

                          {canOperate && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleDuplicateAndOpen(est)}
                              title={t('estDuplicateTip')}
                              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                            >
                              <Copy className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void handlePrintEstimate(est)}
                            title={t('estPrintTip')}
                            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            <Printer className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(est)}
                            title={t('estDownloadPdfTip')}
                            className="p-2 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                          >
                            <Download className="w-4 h-4" />
                          </button>

                          {canOperate &&
                            (est.status === 'ACCEPTED' || est.status === 'FINALIZED') && (
                              <button
                                type="button"
                                onClick={() => openTransferModal(est)}
                                title={t('estTransferTip')}
                                className="p-2 rounded-lg text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
                              >
                                <ArrowRightCircle className="w-4 h-4" />
                              </button>
                            )}

                          {canDeleteRow(est) && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(est)}
                              title={t('estDeleteTip')}
                              className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Estimate Detail & Snapshot Preview Modal */}
      {viewingEstimate && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setViewingEstimate(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-3xl rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono">
                    {viewingEstimate.estimateNumber}
                  </h2>
                  {viewingEstimate.status !== 'DRAFT' && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                      <Lock className="w-3 h-3" />
                      {t('estSnapshotLockedBadge')}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {viewingEstimate.customerName} &bull; {viewingEstimate.vehicleNumber} &bull;{' '}
                  {viewingEstimate.estimateDate}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePrintEstimate(viewingEstimate)}
                  className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('estPrintBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(viewingEstimate)}
                  className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('estDownloadPdfBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewingEstimate(null)}
                  aria-label={t('close')}
                  className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="overflow-y-auto p-5 space-y-5">
              {printNotice && (
                <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-xs text-blue-900 dark:text-blue-200">
                  {printNotice}
                </div>
              )}

              {/* Branding & Customer Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50/80 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800 text-xs">
                <div className="flex items-start gap-3">
                  {branding.logoDataUrl && (
                    <img
                      src={branding.logoDataUrl}
                      alt={branding.companyName || t('estWorkshopHeading')}
                      className="w-16 h-12 object-contain rounded-lg bg-white border border-slate-200 dark:border-slate-700 p-1 shrink-0"
                    />
                  )}
                  <div className="space-y-1 min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {t('estWorkshopHeading')}
                    </div>
                    {branding.companyName ? (
                      <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                        {branding.companyName}
                      </div>
                    ) : (
                      <div className="text-slate-500 dark:text-slate-400 italic">
                        {t('estConfigureCompanyHint')}
                      </div>
                    )}
                    {branding.address && (
                      <div className="text-slate-600 dark:text-slate-400 whitespace-pre-line">
                        {branding.address}
                      </div>
                    )}
                    {branding.mobile && (
                      <div className="font-mono text-slate-600 dark:text-slate-400">
                        {t('estContactPrefix')} {branding.mobile}
                      </div>
                    )}
                    {(viewingEstimate.gstin || branding.gstin) && (
                      <div className="font-mono text-slate-600 dark:text-slate-400">
                        GSTIN: {viewingEstimate.gstin || branding.gstin}
                      </div>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {t('estCustomerVehicleHeading')}
                  </div>
                  <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                    {viewingEstimate.customerName}
                  </div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    {t('estVehiclePrefix')} <strong>{viewingEstimate.vehicleNumber}</strong>
                    {viewingEstimate.customerMobile ? ` • ${viewingEstimate.customerMobile}` : ''}
                  </div>
                  <div className={`font-semibold ${statusMeta(viewingEstimate.status, t).textClass}`}>
                    {t('estStatusPrefix')} {statusMeta(viewingEstimate.status, t).label}
                    {viewingEstimate.convertedJobCardNumber
                      ? ` (${t('estJcPrefix')} ${viewingEstimate.convertedJobCardNumber})`
                      : ''}
                  </div>
                </div>
              </div>

              {/* Quoted Items Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2.5 pl-3 pr-2">#</th>
                      <th className="py-2.5 px-2">{t('partNumber')}</th>
                      <th className="py-2.5 px-2">{t('estDescriptionCol')}</th>
                      <th className="py-2.5 px-2 text-right">{t('estQtyColShort')}</th>
                      <th className="py-2.5 px-2 text-right">{t('estRateColShort')}</th>
                      <th className="py-2.5 px-2 text-right">{t('amountLabel')}</th>
                      {viewingSummary?.isComponentMode && (
                        <>
                          {viewingEstimate.items.some(
                            (it) => (it.discountPercent ?? 0) > 0 || (it.discountAmount ?? 0) > 0
                          ) && (
                            <th className="py-2.5 px-2 text-right">{t('estDiscShortCol')}</th>
                          )}
                          <th className="py-2.5 px-2 text-right">{t('estGstLabel')}</th>
                          <th className="py-2.5 pl-2 pr-3 text-right">{t('estLineTotalCol')}</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {viewingEstimate.items.map((item, idx) => {
                      const comp = viewingSummary?.componentBreakdown.find(
                        (c) => c.category === 'PART' && c.key === item.id
                      );
                      const hasAnyViewDiscount = Boolean(
                        viewingSummary?.isComponentMode &&
                          viewingEstimate.items.some(
                            (it) => (it.discountPercent ?? 0) > 0 || (it.discountAmount ?? 0) > 0
                          )
                      );
                      const discPct = sanitizeDiscountPercent(item.discountPercent ?? 0);
                      const discAmt =
                        typeof item.discountAmount === 'number'
                          ? item.discountAmount
                          : discPct > 0
                            ? roundCurrency((item.amount * discPct) / 100)
                            : 0;
                      const gstOn = Boolean(item.gstEnabled) && (item.gstRate ?? 0) > 0;
                      const gstAmt =
                        typeof item.gstAmount === 'number' ? item.gstAmount : comp?.gstAmount ?? 0;
                      const lineTot =
                        typeof item.lineTotal === 'number'
                          ? item.lineTotal
                          : comp?.totalWithGst ??
                            roundCurrency(Math.max(0, item.amount - discAmt) + gstAmt);

                      return (
                        <tr key={item.id}>
                          <td className="py-2.5 pl-3 pr-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="py-2.5 px-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {item.partNumber}
                          </td>
                          <td className="py-2.5 px-2 text-slate-700 dark:text-slate-300">
                            {item.description}
                            {item.isManualPart && (
                              <span className="ml-1.5 text-[10px] text-amber-700 dark:text-amber-400">
                                {t('estManualTag')}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                            {item.quantity}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                            {formatInrCurrency(item.rate)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {formatInrCurrency(item.amount)}
                          </td>
                          {viewingSummary?.isComponentMode && (
                            <>
                              {hasAnyViewDiscount && (
                                <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                                  {discPct > 0 || discAmt > 0 ? (
                                    <span className="text-emerald-700 dark:text-emerald-400">
                                      {formatRateLabel(discPct)} (-{formatInrCurrency(discAmt)})
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">0%</span>
                                  )}
                                </td>
                              )}
                              <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                                {gstOn ? (
                                  <span className="text-blue-700 dark:text-blue-400">
                                    {formatRateLabel(item.gstRate ?? 0)} ({formatInrCurrency(gstAmt)})
                                  </span>
                                ) : (
                                  <span className="text-slate-400">{t('estGstOff')}</span>
                                )}
                              </td>
                              <td className="py-2.5 pl-2 pr-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {formatInrCurrency(lineTot)}
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Totals & Notes / Terms */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div className="space-y-3">
                  {viewingEstimate.notes && (
                    <div className="text-xs text-slate-600 dark:text-slate-400">
                      <strong className="text-slate-800 dark:text-slate-200">{t('estNotesShortLabel')}</strong>{' '}
                      {viewingEstimate.notes}
                    </div>
                  )}
                  {viewingEstimate.termsAndConditions && (
                    <div className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">
                      <strong className="block text-slate-800 dark:text-slate-200 mb-1">
                        {t('estTermsLabel')}
                      </strong>
                      {viewingEstimate.termsAndConditions}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800 space-y-2 text-xs">
                {(() => {
                  const showViewGstCol = Boolean(
                    viewingSummary?.isComponentMode &&
                      (viewingSummary.gstAmount > 0 || viewingSummary.rateBreakdown.length > 0)
                  );
                  const viewPartsGst = showViewGstCol
                    ? viewingSummary!.componentBreakdown
                        .filter((c) => c.category === 'PART')
                        .reduce((acc, c) => acc + c.gstAmount, 0)
                    : 0;
                  const viewLaptopGst = showViewGstCol
                    ? viewingSummary!.componentBreakdown.find((c) => c.category === 'COMPUTER')
                        ?.gstAmount ??
                      viewingEstimate.computerGstAmount ??
                      0
                    : 0;
                  const viewLabourGst = showViewGstCol
                    ? viewingSummary!.componentBreakdown.find((c) => c.category === 'LABOUR')
                        ?.gstAmount ??
                      viewingEstimate.labourGstAmount ??
                      0
                    : 0;
                  const viewOtherGst = showViewGstCol
                    ? viewingSummary!.componentBreakdown
                        .filter((c) => c.category === 'OTHER')
                        .reduce((acc, c) => acc + c.gstAmount, 0)
                    : 0;
                  return (
                    <>
                      {showViewGstCol && (
                        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-1">
                          <span>{language === 'hi' ? 'विवरण' : 'Item'}</span>
                          <span className="text-right min-w-[70px]">{language === 'hi' ? 'राशि' : 'Amount'}</span>
                          <span className="text-right min-w-[62px]">{language === 'hi' ? 'जीएसटी' : 'GST Amt'}</span>
                        </div>
                      )}
                      <div className={`${showViewGstCol ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'}`}>
                        <span className="text-slate-600 dark:text-slate-400">{t('estPartsSubtotal')}</span>
                        <span className={`font-mono font-semibold tabular-nums text-right ${showViewGstCol ? 'min-w-[70px]' : ''}`}>
                          {formatInrCurrency(viewingEstimate.partsSubtotal)}
                        </span>
                        {showViewGstCol && (
                          <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[62px]">
                            {formatInrCurrency(viewPartsGst)}
                          </span>
                        )}
                      </div>
                      {viewingEstimate.computerCharges > 0 && (
                        <div className={`${showViewGstCol ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'}`}>
                          <span className="text-slate-600 dark:text-slate-400">
                            {t('estComputerCharges')}
                            {viewingSummary?.isComponentMode && (
                              <span className="ml-1 text-[10px] font-mono text-slate-400">
                                {viewingEstimate.computerGstEnabled &&
                                (viewingEstimate.computerGstRate ?? 0) > 0
                                  ? `(${t('estGstLabel')} ${formatRateLabel(viewingEstimate.computerGstRate ?? 0)})`
                                  : `(${t('estNoGstLabel')})`}
                              </span>
                            )}
                          </span>
                          <span className={`font-mono tabular-nums text-right ${showViewGstCol ? 'min-w-[70px]' : ''}`}>
                            {formatInrCurrency(viewingEstimate.computerCharges)}
                          </span>
                          {showViewGstCol && (
                            <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[62px]">
                              {formatInrCurrency(viewLaptopGst)}
                            </span>
                          )}
                        </div>
                      )}
                      {viewingEstimate.labourCharges > 0 && (
                        <div className={`${showViewGstCol ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'}`}>
                          <span className="text-slate-600 dark:text-slate-400">
                            {t('estLabourCharges')}
                            {viewingSummary?.isComponentMode && (
                              <span className="ml-1 text-[10px] font-mono text-slate-400">
                                {viewingEstimate.labourGstEnabled &&
                                (viewingEstimate.labourGstRate ?? 0) > 0
                                  ? `(${t('estGstLabel')} ${formatRateLabel(viewingEstimate.labourGstRate ?? 0)})`
                                  : `(${t('estNoGstLabel')})`}
                              </span>
                            )}
                          </span>
                          <span className={`font-mono tabular-nums text-right ${showViewGstCol ? 'min-w-[70px]' : ''}`}>
                            {formatInrCurrency(viewingEstimate.labourCharges)}
                          </span>
                          {showViewGstCol && (
                            <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[62px]">
                              {formatInrCurrency(viewLabourGst)}
                            </span>
                          )}
                        </div>
                      )}
                      {Array.isArray(viewingEstimate.manualCharges) &&
                      viewingEstimate.manualCharges.length > 0 ? (
                        viewingEstimate.manualCharges.map((mc, idx) => {
                          const mcKey = mc.id || `charge_manual_${idx}`;
                          const mcGst = showViewGstCol
                            ? viewingSummary!.componentBreakdown.find(
                                (c) => c.category === 'OTHER' && c.key === mcKey
                              )?.gstAmount ??
                              mc.gstAmount ??
                              0
                            : 0;
                          return (
                            <div
                              key={mc.id}
                              className={`${showViewGstCol ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between gap-2'}`}
                            >
                              <span className="text-slate-600 dark:text-slate-400">
                                {mc.label || t('estOtherChargesDefault')}
                                {viewingSummary?.isComponentMode && (
                                  <span className="ml-1 text-[10px] font-mono text-slate-400">
                                    {mc.gstEnabled && (mc.gstRate ?? 0) > 0
                                      ? `(${t('estGstLabel')} ${formatRateLabel(mc.gstRate ?? 0)})`
                                      : `(${t('estNoGstLabel')})`}
                                  </span>
                                )}
                              </span>
                              <span className={`font-mono tabular-nums whitespace-nowrap text-right ${showViewGstCol ? 'min-w-[70px]' : ''}`}>
                                {formatInrCurrency(mc.amount)}
                              </span>
                              {showViewGstCol && (
                                <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap text-right min-w-[62px]">
                                  {formatInrCurrency(mcGst)}
                                </span>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        viewingEstimate.otherCharges > 0 && (
                          <div className={`${showViewGstCol ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 items-baseline' : 'flex justify-between'}`}>
                            <span className="text-slate-600 dark:text-slate-400">
                              {viewingEstimate.otherChargesLabel || t('estOtherChargesDefault')}
                              {viewingSummary?.isComponentMode && (
                                <span className="ml-1 text-[10px] font-mono text-slate-400">
                                  {viewingEstimate.otherGstEnabled &&
                                  (viewingEstimate.otherGstRate ?? 0) > 0
                                    ? `(${t('estGstLabel')} ${formatRateLabel(viewingEstimate.otherGstRate ?? 0)})`
                                    : `(${t('estNoGstLabel')})`}
                                </span>
                              )}
                            </span>
                            <span className={`font-mono tabular-nums text-right ${showViewGstCol ? 'min-w-[70px]' : ''}`}>
                              {formatInrCurrency(viewingEstimate.otherCharges)}
                            </span>
                            {showViewGstCol && (
                              <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums text-right min-w-[62px]">
                                {formatInrCurrency(viewOtherGst || viewingEstimate.otherGstAmount || 0)}
                              </span>
                            )}
                          </div>
                        )
                      )}
                    </>
                  );
                })()}
                  {(viewingSummary?.partsDiscountTotal ?? 0) > 0 && (
                    <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                      <span>{t('estPartsDiscount')}</span>
                      <span className="font-mono tabular-nums">
                        - {formatInrCurrency(viewingSummary?.partsDiscountTotal ?? 0)}
                      </span>
                    </div>
                  )}
                  {viewingEstimate.discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                      <span>{t('estDiscountShort')}</span>
                      <span className="font-mono tabular-nums">
                        - {formatInrCurrency(viewingEstimate.discountAmount)}
                      </span>
                    </div>
                  )}
                  {viewingSummary &&
                    ((viewingSummary.partsDiscountTotal ?? 0) > 0 ||
                      viewingEstimate.discountAmount > 0) && (
                      <div className="flex justify-between font-semibold text-slate-700 dark:text-slate-300">
                        <span>{t('estNetSubtotal')}</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(viewingSummary.netSubtotal)}
                        </span>
                      </div>
                    )}

                  {viewingSummary?.isComponentMode ? (
                    <>
                      {viewingSummary.nonTaxableAmount > 0 && (
                        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-between text-slate-500">
                          <span>{t('estNonTaxableOff')}</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(viewingSummary.nonTaxableAmount)}
                          </span>
                        </div>
                      )}
                      <div
                        className={`${viewingSummary.nonTaxableAmount > 0 ? '' : 'pt-2 border-t border-slate-200 dark:border-slate-800'} flex justify-between font-semibold`}
                      >
                        <span>{t('estTaxableAmount')}</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(viewingSummary.taxableAmount)}
                        </span>
                      </div>
                      {viewingSummary.rateBreakdown.map((slab) =>
                        viewingEstimate.gstType === 'INTER_STATE' ? (
                          <div key={slab.gstRate} className="flex justify-between">
                            <span>
                              IGST @ {formatRateLabel(slab.gstRate)} ({t('estOnPrefix')}{' '}
                              {formatInrCurrency(slab.taxableAmount)})
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatInrCurrency(slab.igstAmount)}
                            </span>
                          </div>
                        ) : (
                          <div key={slab.gstRate} className="space-y-1">
                            <div className="flex justify-between">
                              <span>
                                CGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))} ({t('estOnPrefix')}{' '}
                                {formatInrCurrency(slab.taxableAmount)})
                              </span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(slab.cgstAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span>
                                SGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))} ({t('estOnPrefix')}{' '}
                                {formatInrCurrency(slab.taxableAmount)})
                              </span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(slab.sgstAmount)}
                              </span>
                            </div>
                          </div>
                        )
                      )}
                      {viewingSummary.gstAmount > 0 && (
                        <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800 flex justify-between font-semibold text-blue-700 dark:text-blue-400">
                          <span>{t('estTotalGst')}</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(viewingSummary.gstAmount)}
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-between font-semibold">
                        <span>{t('estTaxableAmount')}</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(viewingEstimate.taxableAmount)}
                        </span>
                      </div>
                      {viewingEstimate.gstEnabled &&
                        (viewingEstimate.gstType === 'INTER_STATE' ? (
                          <div className="flex justify-between">
                            <span>IGST ({viewingEstimate.gstRate}%)</span>
                            <span className="font-mono tabular-nums">
                              {formatInrCurrency(viewingEstimate.igstAmount)}
                            </span>
                          </div>
                        ) : (
                          <>
                            <div className="flex justify-between">
                              <span>CGST ({Number((viewingEstimate.gstRate / 2).toFixed(2))}%)</span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(viewingEstimate.cgstAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span>SGST ({Number((viewingEstimate.gstRate / 2).toFixed(2))}%)</span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(viewingEstimate.sgstAmount)}
                              </span>
                            </div>
                          </>
                        ))}
                    </>
                  )}
                  <div className="pt-2.5 border-t-2 border-blue-200 dark:border-blue-900 flex justify-between items-baseline text-sm font-bold text-blue-800 dark:text-blue-300">
                    <span>{t('grandTotal')}</span>
                    <span className="font-mono text-base tabular-nums">
                      {formatInrCurrency(viewingEstimate.grandTotal)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Component-Wise GST Breakdown Table in Detail Modal */}
              {viewingSummary?.isComponentMode && viewingSummary.componentBreakdown.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <div className="px-3 py-2 bg-slate-50/90 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    {t('estComponentTableHeading')} (
                    {viewingEstimate.gstType === 'INTER_STATE'
                      ? t('estInterStateShort')
                      : t('estIntraStateShort')}
                    )
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/50 dark:bg-slate-900/40 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                        <th className="py-2 pl-3 pr-2">{t('estComponentCol')}</th>
                        <th className="py-2 px-2 text-right">{t('estTaxableCol')}</th>
                        <th className="py-2 px-2 text-center">{t('estGstPctCol')}</th>
                        {viewingEstimate.gstType === 'INTER_STATE' ? (
                          <th className="py-2 px-2 text-right">IGST</th>
                        ) : (
                          <>
                            <th className="py-2 px-2 text-right">CGST</th>
                            <th className="py-2 px-2 text-right">SGST</th>
                          </>
                        )}
                        <th className="py-2 pl-2 pr-3 text-right">{t('estTotalGst')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {viewingSummary.componentBreakdown.map((comp) => (
                        <tr key={comp.key}>
                          <td className="py-2 pl-3 pr-2 font-sans text-slate-700 dark:text-slate-300">
                            {comp.label}
                          </td>
                          <td className="py-2 px-2 text-right">
                            {formatInrCurrency(comp.taxableAmount)}
                          </td>
                          <td className="py-2 px-2 text-center">
                            {comp.gstEnabled && comp.gstRate > 0 ? (
                              <span className="text-blue-700 dark:text-blue-400 font-semibold">
                                {formatRateLabel(comp.gstRate)}
                              </span>
                            ) : (
                              <span className="text-slate-400">{t('estGstOff')}</span>
                            )}
                          </td>
                          {viewingEstimate.gstType === 'INTER_STATE' ? (
                            <td className="py-2 px-2 text-right">
                              {formatInrCurrency(comp.igstAmount)}
                            </td>
                          ) : (
                            <>
                              <td className="py-2 px-2 text-right">
                                {formatInrCurrency(comp.cgstAmount)}
                              </td>
                              <td className="py-2 px-2 text-right">
                                {formatInrCurrency(comp.sgstAmount)}
                              </td>
                            </>
                          )}
                          <td className="py-2 pl-2 pr-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                            {formatInrCurrency(comp.gstAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Workflow Status Actions Footer */}
            {canOperate && (
              <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {viewingEstimate.status === 'DRAFT' && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditDraft(viewingEstimate)}
                        className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{t('estEditDraftTip')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          try {
                            await onUpdateEstimateStatus(viewingEstimate, 'FINALIZED');
                            setViewingEstimate((prev) =>
                              prev ? { ...prev, status: 'FINALIZED' } : null
                            );
                          } catch {
                            // Error toast handled by caller
                          }
                        }}
                        className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('estFinalizeBtn')}</span>
                      </button>
                    </>
                  )}

                  {viewingEstimate.status === 'FINALIZED' && (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          try {
                            await onUpdateEstimateStatus(viewingEstimate, 'ACCEPTED');
                            setViewingEstimate((prev) =>
                              prev ? { ...prev, status: 'ACCEPTED' } : null
                            );
                          } catch {
                            // Error toast handled by caller
                          }
                        }}
                        className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('estMarkAcceptedBtn')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          try {
                            await onUpdateEstimateStatus(viewingEstimate, 'REJECTED');
                            setViewingEstimate((prev) =>
                              prev ? { ...prev, status: 'REJECTED' } : null
                            );
                          } catch {
                            // Error toast handled by caller
                          }
                        }}
                        className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center gap-1.5"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{t('estMarkRejectedBtn')}</span>
                      </button>
                    </>
                  )}

                  {viewingEstimate.status === 'REJECTED' && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={async () => {
                        try {
                          await onUpdateEstimateStatus(viewingEstimate, 'ACCEPTED');
                          setViewingEstimate((prev) =>
                            prev ? { ...prev, status: 'ACCEPTED' } : null
                          );
                        } catch {
                          // Error toast handled by caller
                        }
                      }}
                      className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{t('estReopenAcceptedBtn')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDuplicateAndOpen(viewingEstimate)}
                    className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{t('estDuplicateRevBtn')}</span>
                  </button>
                </div>

                {(viewingEstimate.status === 'ACCEPTED' ||
                  viewingEstimate.status === 'FINALIZED') && (
                  <button
                    type="button"
                    onClick={() => openTransferModal(viewingEstimate)}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
                  >
                    <ArrowRightCircle className="w-4 h-4" />
                    <span>{t('estTransferToJcBtn')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Estimate -> Job Card Transfer Selection Modal */}
      {canOperate && transferEstimate && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTransferEstimate(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-xl rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('estTransferModalTitle')}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {t('estFromPrefix')} {transferEstimate.estimateNumber} &bull; {transferEstimate.vehicleNumber} (
                  {transferEstimate.customerName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferEstimate(null)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>{t('estTransferBannerBody')}</span>
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {transferEstimate.items.map((item) => {
                  const det = detectPartFromInventory(
                    item.partNumber,
                    parts,
                    balances,
                    vehicleEntries,
                    lubricantDrums
                  );
                  const canTransferItem = Boolean(det.matchedPart || det.matchedDrum);
                  const checked = selectedTransferIds.has(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-3 p-3 text-xs ${
                        canTransferItem
                          ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          : 'opacity-60 bg-slate-50/60 dark:bg-slate-950/40 cursor-not-allowed'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!canTransferItem}
                        checked={canTransferItem && checked}
                        onChange={() => toggleTransferItem(item.id)}
                        className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-700"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {item.partNumber}
                          </span>
                          <span className="font-mono text-slate-600 dark:text-slate-400">
                            {t('estQtyShort')} <strong>{item.quantity}</strong> &times;{' '}
                            {formatInrCurrency(item.rate)}
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400 truncate">
                          {item.description}
                        </div>
                        {canTransferItem ? (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {t('estCurrentStockPrefix')} <strong className="font-mono">{det.availableStock}</strong>
                          </div>
                        ) : (
                          <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                            {t('estManualPartTransferNote')}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setTransferEstimate(null)}
                  className="rs-btn-secondary min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={selectedTransferIds.size === 0}
                  onClick={handleConfirmTransferToJobCard}
                  className="rs-btn-primary min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <ArrowRightCircle className="w-4 h-4" />
                  <span>{t('estReviewInJcBtn')} ({selectedTransferIds.size})</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteTarget && canDeleteRow(deleteTarget) && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setDeleteTarget(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-md rounded-xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('estDeleteConfirmTitle')} {deleteTarget.estimateNumber}?
                </h3>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  {t('estDeleteRecordForPrefix')}{' '}
                  <strong>{deleteTarget.vehicleNumber}</strong> ({deleteTarget.customerName}).{' '}
                  {t('estDeleteStockUnaffectedSuffix')}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeleteTarget(null)}
                className="rs-btn-secondary min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  await onDeleteEstimate(deleteTarget);
                  if (viewingEstimate?.id === deleteTarget.id) setViewingEstimate(null);
                  setDeleteTarget(null);
                }}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {saving ? t('estDeletingText') : t('estConfirmDeleteBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
