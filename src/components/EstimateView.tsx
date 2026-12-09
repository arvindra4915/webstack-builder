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
  sanitizeGstRate,
  sanitizeNonNegativeNumber,
  sanitizePositiveQuantity,
} from '../lib/estimateCalculations.ts';
import {
  buildEstimatePrintableHtml,
  downloadEstimatePdf,
  resolveEstimateBranding,
} from '../lib/estimatePrint.ts';
import type {
  CompanyProfile,
  Estimate,
  EstimateGstType,
  EstimateInputPayload,
  EstimateItem,
  EstimateJobCardDraft,
  EstimateStatus,
  Organization,
  Part,
  StockBalance,
  UserProfile,
  VehicleRegisterEntry,
  WorkspaceSettings,
} from '../types/rackstock.ts';

interface EstimateViewProps {
  t: (key: TranslationKey) => string;
  currentUser: UserProfile;
  parts: Part[];
  balances: StockBalance[];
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
    isManualPart: false,
    referenceStock: 0,
    gstEnabled: false,
    gstRate: '18',
  };
}

function formatRateLabel(rate: number): string {
  return Number.isInteger(rate) ? `${rate}%` : `${Number(rate.toFixed(2))}%`;
}

function statusMeta(status: EstimateStatus): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'FINALIZED':
      return {
        label: 'Finalized',
        dotClass: 'bg-blue-600',
        textClass: 'text-blue-700 dark:text-blue-400',
      };
    case 'ACCEPTED':
      return {
        label: 'Accepted',
        dotClass: 'bg-emerald-600',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        dotClass: 'bg-rose-600',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    case 'CONVERTED':
      return {
        label: 'Converted to Job Card',
        dotClass: 'bg-blue-700',
        textClass: 'text-blue-700 dark:text-blue-400',
      };
    default:
      return {
        label: 'Draft',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
  }
}

export function EstimateView({
  t,
  parts,
  balances,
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
  const [estimateDate, setEstimateDate] = useState(() => new Date().toISOString().slice(0, 10));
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
  const [otherCharges, setOtherCharges] = useState('0');
  const [otherChargesLabel, setOtherChargesLabel] = useState('');
  const [otherGstEnabled, setOtherGstEnabled] = useState(false);
  const [otherGstRate, setOtherGstRate] = useState('18');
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
    return calculateEstimateTotals({
      items: rows.map((r) => ({
        id: r.id,
        partNumber: r.partNumber.trim().toUpperCase(),
        description: r.description.trim(),
        quantity: sanitizeNonNegativeNumber(r.quantity),
        rate: sanitizeNonNegativeNumber(r.rate),
        gstEnabled: r.gstEnabled,
        gstRate: r.gstEnabled ? sanitizeGstRate(r.gstRate) : 0,
      })),
      computerCharges: sanitizeNonNegativeNumber(computerCharges),
      computerGstEnabled,
      computerGstRate: computerGstEnabled ? sanitizeGstRate(computerGstRate) : 0,
      labourCharges: sanitizeNonNegativeNumber(labourCharges),
      labourGstEnabled,
      labourGstRate: labourGstEnabled ? sanitizeGstRate(labourGstRate) : 0,
      otherCharges: sanitizeNonNegativeNumber(otherCharges),
      otherChargesLabel: otherChargesLabel.trim(),
      otherGstEnabled,
      otherGstRate: otherGstEnabled ? sanitizeGstRate(otherGstRate) : 0,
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
    otherCharges,
    otherChargesLabel,
    otherGstEnabled,
    otherGstRate,
    discountAmount,
    gstType,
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
    setEstimateDate(new Date().toISOString().slice(0, 10));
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
    setOtherCharges('0');
    setOtherChargesLabel('');
    setOtherGstEnabled(false);
    setOtherGstRate('18');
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
    setEstimateDate(est.estimateDate || new Date().toISOString().slice(0, 10));
    setVehicleNumber(est.vehicleNumber);
    setCustomerName(est.customerName);
    setCustomerMobile(est.customerMobile || '');
    setRows(
      est.items.length > 0
        ? est.items.map((item) => {
            const det = detectPartFromInventory(item.partNumber, parts, balances, vehicleEntries);
            const itemGstOn = isComponent ? Boolean(item.gstEnabled) : legacyActive;
            const itemGstRateStr = isComponent
              ? String(item.gstRate && item.gstRate > 0 ? item.gstRate : 18)
              : legacyRateStr;
            return {
              id: item.id,
              partId: item.partId || det.matchedPart?.id || '',
              partNumber: item.partNumber,
              description: item.description,
              quantity: String(item.quantity),
              rate: String(item.rate),
              isManualPart: item.isManualPart,
              referenceStock: det.matchedPart ? det.availableStock : item.referenceStockAtCreation,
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
    setOtherCharges(String(est.otherCharges ?? 0));
    setOtherChargesLabel(est.otherChargesLabel || '');
    setOtherGstEnabled(
      isComponent ? Boolean(est.otherGstEnabled) : legacyActive && est.otherCharges > 0
    );
    setOtherGstRate(
      isComponent
        ? String(est.otherGstRate && est.otherGstRate > 0 ? est.otherGstRate : 18)
        : legacyRateStr
    );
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
    const detection = detectPartFromInventory(rawVal, parts, balances, vehicleEntries);

    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        if (detection.matchedPart) {
          const currentRate = sanitizeNonNegativeNumber(row.rate);
          const nextRate =
            currentRate > 0 && row.partId === detection.matchedPart.id
              ? row.rate
              : detection.suggestedRate > 0
                ? String(detection.suggestedRate)
                : row.rate;

          return {
            ...row,
            partNumber: rawVal,
            partId: detection.matchedPart.id,
            description: detection.matchedPart.description,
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
    field: 'description' | 'quantity' | 'rate' | 'gstRate',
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

  const buildValidatedPayload = (targetStatus: 'DRAFT' | 'FINALIZED'): EstimateInputPayload | null => {
    setFormError(null);
    const cleanDate = estimateDate.trim();
    const cleanVeh = vehicleNumber.trim().toUpperCase();
    const cleanCust = customerName.trim();

    if (!cleanDate) {
      setFormError('Please select an Estimate Date.');
      return null;
    }
    if (!cleanVeh) {
      setFormError('Vehicle Registration Number is required.');
      return null;
    }
    if (!cleanCust) {
      setFormError('Customer Name is required.');
      return null;
    }

    const activeRows = rows.filter(
      (r) => r.partNumber.trim() !== '' || r.description.trim() !== ''
    );
    if (activeRows.length === 0) {
      setFormError('Add at least one part item before saving the estimate.');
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
        setFormError(`Row ${i + 1}: Enter a Part Number.`);
        return null;
      }
      if (!description) {
        setFormError(`Row ${i + 1}: Enter a Part Description.`);
        return null;
      }
      if (qty <= 0) {
        setFormError(`Row ${i + 1}: Quantity must be a positive number.`);
        return null;
      }
      if (!Number.isFinite(rateNum) || rateNum < 0) {
        setFormError(`Row ${i + 1}: Rate must be 0 or greater.`);
        return null;
      }

      const rowGstNum = r.gstEnabled ? Number(r.gstRate) : 0;
      if (r.gstEnabled && (!Number.isFinite(rowGstNum) || rowGstNum < 0 || rowGstNum > 100)) {
        setFormError(`Row ${i + 1}: Enter a valid GST percentage between 0 and 100.`);
        return null;
      }

      const safeRate = sanitizeNonNegativeNumber(rateNum);
      items.push({
        id: r.id,
        partId: r.partId,
        partNumber,
        description,
        quantity: qty,
        rate: safeRate,
        amount: calculateEstimateLineAmount(qty, safeRate),
        isManualPart: r.isManualPart || !r.partId,
        referenceStockAtCreation: sanitizeNonNegativeNumber(r.referenceStock),
        gstEnabled: r.gstEnabled,
        gstRate: r.gstEnabled ? sanitizeGstRate(rowGstNum) : 0,
      });
    }

    const compNum = Number(computerCharges || 0);
    const labNum = Number(labourCharges || 0);
    const othNum = Number(otherCharges || 0);
    const discNum = Number(discountAmount || 0);
    if (
      !Number.isFinite(compNum) || compNum < 0 ||
      !Number.isFinite(labNum) || labNum < 0 ||
      !Number.isFinite(othNum) || othNum < 0 ||
      !Number.isFinite(discNum) || discNum < 0
    ) {
      setFormError('Additional charges and discounts cannot be negative or non-numeric.');
      return null;
    }

    const compGstNum = computerGstEnabled ? Number(computerGstRate) : 0;
    const labGstNum = labourGstEnabled ? Number(labourGstRate) : 0;
    const othGstNum = otherGstEnabled ? Number(otherGstRate) : 0;

    if (computerGstEnabled && (!Number.isFinite(compGstNum) || compGstNum < 0 || compGstNum > 100)) {
      setFormError('Computer Charges: Enter a valid GST percentage between 0 and 100.');
      return null;
    }
    if (labourGstEnabled && (!Number.isFinite(labGstNum) || labGstNum < 0 || labGstNum > 100)) {
      setFormError('Labour Charges: Enter a valid GST percentage between 0 and 100.');
      return null;
    }
    if (otherGstEnabled && (!Number.isFinite(othGstNum) || othGstNum < 0 || othGstNum > 100)) {
      setFormError('Other Charges: Enter a valid GST percentage between 0 and 100.');
      return null;
    }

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
      otherChargesLabel: otherChargesLabel.trim(),
      otherGstEnabled,
      otherGstRate: otherGstEnabled ? sanitizeGstRate(othGstNum) : 0,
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
      setFormError(err instanceof Error ? err.message : 'Failed to save estimate.');
    }
  };

  const handlePrintEstimate = async (est: Estimate) => {
    setPrintNotice(null);
    const html = buildEstimatePrintableHtml(est, branding);
    if (isRunningInsideIframe()) {
      setViewingEstimate(est);
      setPrintNotice(
        'Direct print dialogs may be blocked in preview mode. Use "Download PDF" for an instant A4 PDF file, or open the published app to print directly.'
      );
      return;
    }
    const ok = await triggerPrintableIframePrint(html);
    if (!ok) {
      setViewingEstimate(est);
      setPrintNotice(
        'Print dialog could not open automatically. Click "Download PDF" to save a formatted A4 PDF.'
      );
    }
  };

  const handleDownloadPdf = (est: Estimate) => {
    setPrintNotice(null);
    downloadEstimatePdf(est, branding);
  };

  const openTransferModal = (est: Estimate) => {
    if (!canOperate) return;
    if (est.status !== 'FINALIZED' && est.status !== 'ACCEPTED') return;
    const defaultSelected = new Set<string>();
    for (const item of est.items) {
      const hasInventoryMatch =
        Boolean(item.partId && parts.some((p) => p.id === item.partId)) ||
        parts.some(
          (p) => p.partNumber.trim().toUpperCase() === item.partNumber.trim().toUpperCase()
        );
      if (hasInventoryMatch) {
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
      balances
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
          <strong>Stock Safety Guaranteed:</strong> Creating, editing, duplicating, finalizing,
          printing, or transferring an Estimate never deducts inventory stock. Stock is deducted
          only when a Job Card part entry is reviewed and saved in the Vehicle Register.
        </p>
      </div>

      {!canOperate && (
        <div className="rs-reveal rs-stagger-1 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/60 px-4 py-3 flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300">
          <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
          <p>
            <strong>Store Staff Read-Only Access:</strong> You can view all store estimates, open
            details, print quotations, and download A4 PDFs. Creating, editing, duplicating,
            changing status, deleting, or transferring to a Job Card requires Store Manager or Store
            Admin permission.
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
                    ? `Edit Draft Estimate — ${editingEstimate.estimateNumber}`
                    : t('newEstimate')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Snapshot saved independently — future inventory edits never change past estimates.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                No: <strong>{previewEstimateNumber}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-blue-700 text-white font-semibold">
                Grand Total: {formatInrCurrency(liveTotals.grandTotal)}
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
                  Estimate Date *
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
                  Vehicle Registration Number *
                </label>
                <input
                  type="text"
                  required
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder="e.g. MH12AB1234"
                  maxLength={40}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Customer Name *
                </label>
                <input
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Enter customer / fleet name"
                  maxLength={120}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Customer Mobile (Optional)
                </label>
                <input
                  type="tel"
                  value={customerMobile}
                  onChange={(e) => setCustomerMobile(e.target.value)}
                  placeholder="10-digit mobile number"
                  maxLength={30}
                  className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono"
                />
              </div>
            </div>

            {/* Parts Datalist for Fast Auto-Detection */}
            <datalist id="rs-estimate-parts-datalist">
              {parts.map((p) => (
                <option key={p.id} value={p.partNumber}>
                  {p.description}
                </option>
              ))}
            </datalist>

            {/* Parts Selection Section */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Spare Parts Quotation Items
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Type an existing Part Number to auto-fill description &amp; reference stock, or
                    enter a custom manual part (inventory is never modified).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addPartRow}
                  className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Part Row</span>
                </button>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/90 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 pl-3 pr-2 w-8">#</th>
                      <th className="py-2.5 px-2 min-w-[160px]">Part Number *</th>
                      <th className="py-2.5 px-2 min-w-[190px]">Part Description *</th>
                      <th className="py-2.5 px-2 min-w-[92px] text-right">Qty *</th>
                      <th className="py-2.5 px-2 min-w-[144px] text-right">Rate (₹) *</th>
                      <th className="py-2.5 px-2 min-w-[175px]">Item GST</th>
                      <th className="py-2.5 px-2 min-w-[125px] text-right">Amount / Total</th>
                      <th className="py-2.5 pl-2 pr-3 w-11 text-center">Del</th>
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
                      const rowGstAmt = rowCalc?.gstAmount ?? 0;
                      const rowLineTotal = rowCalc?.lineTotal ?? lineAmount;

                      return (
                        <tr key={row.id} className="align-top bg-white dark:bg-slate-900">
                          <td className="py-2.5 pl-3 pr-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              list="rs-estimate-parts-datalist"
                              value={row.partNumber}
                              onChange={(e) => handleRowPartNumberChange(row.id, e.target.value)}
                              placeholder="Enter or select part no."
                              maxLength={80}
                              className="rs-input w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-mono uppercase"
                            />
                            {row.partId ? (
                              <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    row.referenceStock > 1
                                      ? 'bg-emerald-500'
                                      : row.referenceStock === 1
                                        ? 'bg-amber-500'
                                        : 'bg-red-500'
                                  }`}
                                />
                                <span className="text-slate-500 dark:text-slate-400">
                                  Ref. Stock:{' '}
                                  <strong className="font-mono text-slate-800 dark:text-slate-200">
                                    {row.referenceStock}
                                  </strong>{' '}
                                  (info only)
                                </span>
                              </div>
                            ) : row.isManualPart ? (
                              <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-400 font-medium">
                                Manual item (not in inventory)
                              </div>
                            ) : null}
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={row.description}
                              onChange={(e) => updateRowField(row.id, 'description', e.target.value)}
                              placeholder="Part description"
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
                            <div className="flex items-center gap-2">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  checked={row.gstEnabled}
                                  onChange={(e) => toggleRowGst(row.id, e.target.checked)}
                                  aria-label={`Enable GST for Part row ${idx + 1}`}
                                  className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                                />
                                <span
                                  className={`text-[11px] font-semibold ${
                                    row.gstEnabled
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {row.gstEnabled ? 'ON' : 'OFF'}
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
                                    aria-label={`GST percentage for Part row ${idx + 1}`}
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
                                  GST: {formatInrCurrency(rowGstAmt)}
                                </span>
                              ) : (
                                <span>No GST (Taxable: ₹0.00)</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {formatInrCurrency(lineAmount)}
                            </div>
                            {row.gstEnabled && rowGstAmt > 0 && (
                              <div className="text-[10px] text-blue-700 dark:text-blue-400 font-semibold">
                                Total: {formatInrCurrency(rowLineTotal)}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pl-2 pr-3 text-center">
                            <button
                              type="button"
                              onClick={() => removePartRow(row.id)}
                              aria-label="Remove part row"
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
                      Additional Charges &amp; Independent GST
                    </h3>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Independent GST per charge
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {/* Computer Charges — Compact Single Row */}
                    <div className="px-3 py-2 flex flex-wrap items-center gap-2">
                      <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Computer (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={computerCharges}
                        onChange={(e) => setComputerCharges(e.target.value)}
                        aria-label="Computer Charges"
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={computerGstEnabled}
                            onChange={(e) => setComputerGstEnabled(e.target.checked)}
                            aria-label="Enable GST on Computer Charges"
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <span
                            className={`text-[11px] font-semibold ${
                              computerGstEnabled
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {computerGstEnabled ? 'GST' : 'No GST'}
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
                                aria-label="Computer Charges GST percentage"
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
                        Labour (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={labourCharges}
                        onChange={(e) => setLabourCharges(e.target.value)}
                        aria-label="Labour Charges"
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={labourGstEnabled}
                            onChange={(e) => setLabourGstEnabled(e.target.checked)}
                            aria-label="Enable GST on Labour Charges"
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <span
                            className={`text-[11px] font-semibold ${
                              labourGstEnabled
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {labourGstEnabled ? 'GST' : 'No GST'}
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
                                aria-label="Labour Charges GST percentage"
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

                    {/* Other Charges — Compact Single Row + Slim Optional Label */}
                    <div className="px-3 py-2 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Other (₹)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={otherCharges}
                          onChange={(e) => setOtherCharges(e.target.value)}
                          aria-label="Other Charges"
                          className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                        />
                        <div className="flex items-center gap-2 ml-auto">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                            <input
                              type="checkbox"
                              checked={otherGstEnabled}
                              onChange={(e) => setOtherGstEnabled(e.target.checked)}
                              aria-label="Enable GST on Other Charges"
                              className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                            />
                            <span
                              className={`text-[11px] font-semibold ${
                                otherGstEnabled
                                  ? 'text-blue-700 dark:text-blue-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {otherGstEnabled ? 'GST' : 'No GST'}
                            </span>
                          </label>
                          {otherGstEnabled && (
                            <>
                              <div className="relative w-[68px]">
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="any"
                                  value={otherGstRate}
                                  onChange={(e) => setOtherGstRate(e.target.value)}
                                  aria-label="Other Charges GST percentage"
                                  className="rs-input w-full min-h-[32px] pl-1.5 pr-4 py-0.5 rounded-lg text-xs font-mono text-right tabular-nums"
                                />
                                <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono">
                                  %
                                </span>
                              </div>
                              <span className="text-[11px] font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                                +{formatInrCurrency(liveTotals.otherGstAmount)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-[74px] sm:w-[116px] shrink-0 text-[11px] text-slate-400">
                          Label
                        </span>
                        <input
                          type="text"
                          value={otherChargesLabel}
                          onChange={(e) => setOtherChargesLabel(e.target.value)}
                          placeholder="e.g. Towing / Consumables (Optional)"
                          maxLength={80}
                          className="rs-input flex-1 min-h-[32px] px-2.5 py-1 rounded-lg text-xs"
                        />
                      </div>
                    </div>

                    {/* Discount — Compact Single Row */}
                    <div className="px-3 py-2 flex flex-wrap items-center gap-2 bg-slate-50/40 dark:bg-slate-950/30">
                      <label className="w-[74px] sm:w-[116px] shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Discount (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={discountAmount}
                        onChange={(e) => setDiscountAmount(e.target.value)}
                        aria-label="Discount Amount"
                        className="rs-input flex-1 min-w-[110px] max-w-[160px] min-h-[34px] px-2.5 py-1 rounded-lg text-sm font-mono text-right tabular-nums"
                      />
                      <span className="text-[11px] text-slate-400 ml-auto">
                        Optional · proportional before GST
                      </span>
                    </div>
                  </div>
                </div>

                {/* Tax Supply Settings (No global GST ON/OFF switch) */}
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      GST Supply Type &amp; Store GSTIN
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      GST is enabled independently per Part and per Charge above. Choose Intra-State
                      (CGST + SGST) or Inter-State (IGST) for taxable components.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Supply Type
                      </label>
                      <select
                        value={gstType}
                        onChange={(e) => setGstType(e.target.value as EstimateGstType)}
                        className="rs-input w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium"
                      >
                        <option value="INTRA_STATE">Intra-State (CGST + SGST)</option>
                        <option value="INTER_STATE">Inter-State (IGST)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Store GSTIN (Optional)
                      </label>
                      <input
                        type="text"
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        placeholder="15-char GSTIN"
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
                      Remarks / Notes (Optional)
                    </label>
                    <textarea
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      maxLength={500}
                      placeholder="Optional customer notes or delivery timeframe"
                      className="rs-input w-full px-3 py-2 rounded-xl text-xs resize-y"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Terms &amp; Conditions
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
                      Quotation Summary
                    </h3>
                    <div className="flex justify-between text-slate-700 dark:text-slate-300">
                      <span>Parts Subtotal</span>
                      <span className="font-mono font-semibold tabular-nums">
                        {formatInrCurrency(liveTotals.partsSubtotal)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-400 text-xs">
                      <span>
                        Computer Charges{' '}
                        <span className="text-[10px] font-mono text-slate-400">
                          {computerGstEnabled
                            ? `(GST ${formatRateLabel(sanitizeGstRate(computerGstRate))})`
                            : '(No GST)'}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(sanitizeNonNegativeNumber(computerCharges))}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-400 text-xs">
                      <span>
                        Labour Charges{' '}
                        <span className="text-[10px] font-mono text-slate-400">
                          {labourGstEnabled
                            ? `(GST ${formatRateLabel(sanitizeGstRate(labourGstRate))})`
                            : '(No GST)'}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(sanitizeNonNegativeNumber(labourCharges))}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-400 text-xs">
                      <span>
                        {otherChargesLabel.trim() || 'Other Charges'}{' '}
                        <span className="text-[10px] font-mono text-slate-400">
                          {otherGstEnabled
                            ? `(GST ${formatRateLabel(sanitizeGstRate(otherGstRate))})`
                            : '(No GST)'}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(sanitizeNonNegativeNumber(otherCharges))}
                      </span>
                    </div>
                    {liveTotals.discountAmount > 0 && (
                      <>
                        <div className="flex justify-between text-emerald-700 dark:text-emerald-400 text-xs">
                          <span>Discount (Proportional)</span>
                          <span className="font-mono tabular-nums">
                            - {formatInrCurrency(liveTotals.discountAmount)}
                          </span>
                        </div>
                        <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
                          <span>Net Subtotal</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(liveTotals.netSubtotal)}
                          </span>
                        </div>
                      </>
                    )}

                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                      {liveTotals.nonTaxableAmount > 0 && (
                        <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400">
                          <span>Non-Taxable Amount (GST OFF)</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(liveTotals.nonTaxableAmount)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between font-semibold text-slate-900 dark:text-slate-100">
                        <span>Taxable Amount</span>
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
                                  (on {formatInrCurrency(slab.taxableAmount)})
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
                                    (on {formatInrCurrency(slab.taxableAmount)})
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
                                    (on {formatInrCurrency(slab.taxableAmount)})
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
                          <span>Total GST</span>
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
                          Component GST Breakdown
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
                                  <span className="text-slate-400">OFF &bull; ₹0.00</span>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-3 mt-2 border-t-2 border-blue-200 dark:border-blue-900/70 flex items-baseline justify-between">
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        Grand Total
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
                      {saving ? t('saving') : 'Save as Draft'}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave('FINALIZED')}
                      className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{saving ? t('saving') : 'Save & Finalize'}</span>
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
          <p className="text-xs text-slate-500">Total Estimates</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {kpiStats.total}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">Drafts</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {kpiStats.drafts}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">Finalized / Accepted</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
            {kpiStats.activeQuotes}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs text-slate-500">Converted to JC</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpiStats.converted}
          </p>
        </div>
        <div className="col-span-2 lg:col-span-1 bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-2xl p-4 shadow-xs">
          <p className="text-xs text-blue-700 dark:text-blue-400 font-semibold">Active Quoted Value</p>
          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-blue-900 dark:text-blue-200">
            {formatInrCurrency(kpiStats.totalQuotedValue, false)}
          </p>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[210px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Estimate No, Vehicle No, Customer, Part..."
            className="rs-input w-full min-h-[38px] pl-10 pr-3 py-1.5 rounded-xl text-sm"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'ALL' | EstimateStatus)}
          className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-sm"
        >
          <option value="ALL">All Statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="FINALIZED">Finalized</option>
          <option value="ACCEPTED">Accepted</option>
          <option value="REJECTED">Rejected</option>
          <option value="CONVERTED">Converted to Job Card</option>
        </select>

        <input
          type="date"
          aria-label="From Date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="rs-input min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-mono"
        />
        <input
          type="date"
          aria-label="To Date"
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
                ? 'No customer estimates created yet.'
                : 'No estimates match your search or filters.'}
            </p>
            {canOperate && estimates.length === 0 && (
              <button
                type="button"
                onClick={openNewEstimate}
                className="rs-btn-primary mt-2 min-h-[38px] px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>Create First Estimate</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-5 pr-3 whitespace-nowrap">Estimate No</th>
                  <th className="py-3 px-3 whitespace-nowrap">Date</th>
                  <th className="py-3 px-3 whitespace-nowrap">Vehicle No</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Parts</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Grand Total</th>
                  <th className="py-3 px-3 whitespace-nowrap">Status</th>
                  <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredEstimates.map((est) => {
                  const st = statusMeta(est.status);
                  return (
                    <tr key={est.id} className="rs-table-row">
                      <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                        <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                          {est.estimateNumber}
                        </div>
                        {est.revisionNumber > 1 && (
                          <div className="text-[10px] text-slate-500">
                            Rev {est.revisionNumber}
                            {est.sourceEstimateNumber ? ` • from ${est.sourceEstimateNumber}` : ''}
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
                            incl. GST{' '}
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
                            JC: {est.convertedJobCardNumber}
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
                            title="View Details"
                            className="p-2 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {canOperate && est.status === 'DRAFT' && (
                            <button
                              type="button"
                              onClick={() => openEditDraft(est)}
                              title="Edit Draft"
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
                              title="Duplicate / Create Revision"
                              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                            >
                              <Copy className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void handlePrintEstimate(est)}
                            title="Print Estimate"
                            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            <Printer className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(est)}
                            title="Download A4 PDF"
                            className="p-2 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                          >
                            <Download className="w-4 h-4" />
                          </button>

                          {canOperate &&
                            (est.status === 'ACCEPTED' || est.status === 'FINALIZED') && (
                              <button
                                type="button"
                                onClick={() => openTransferModal(est)}
                                title="Transfer Parts to Job Card"
                                className="p-2 rounded-lg text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
                              >
                                <ArrowRightCircle className="w-4 h-4" />
                              </button>
                            )}

                          {canDeleteRow(est) && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(est)}
                              title="Delete Estimate"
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
                      Snapshot Locked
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
                  <span>Print</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(viewingEstimate)}
                  className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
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
                      alt={branding.companyName || 'Workshop logo'}
                      className="w-16 h-12 object-contain rounded-lg bg-white border border-slate-200 dark:border-slate-700 p-1 shrink-0"
                    />
                  )}
                  <div className="space-y-1 min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Workshop / Company
                    </div>
                    {branding.companyName ? (
                      <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                        {branding.companyName}
                      </div>
                    ) : (
                      <div className="text-slate-500 dark:text-slate-400 italic">
                        Configure Company Profile in Settings
                      </div>
                    )}
                    {branding.address && (
                      <div className="text-slate-600 dark:text-slate-400 whitespace-pre-line">
                        {branding.address}
                      </div>
                    )}
                    {branding.mobile && (
                      <div className="font-mono text-slate-600 dark:text-slate-400">
                        Contact: {branding.mobile}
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
                    Customer &amp; Vehicle
                  </div>
                  <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                    {viewingEstimate.customerName}
                  </div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    Vehicle: <strong>{viewingEstimate.vehicleNumber}</strong>
                    {viewingEstimate.customerMobile ? ` • ${viewingEstimate.customerMobile}` : ''}
                  </div>
                  <div className={`font-semibold ${statusMeta(viewingEstimate.status).textClass}`}>
                    Status: {statusMeta(viewingEstimate.status).label}
                    {viewingEstimate.convertedJobCardNumber
                      ? ` (JC: ${viewingEstimate.convertedJobCardNumber})`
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
                      <th className="py-2.5 px-2">Part Number</th>
                      <th className="py-2.5 px-2">Description</th>
                      <th className="py-2.5 px-2 text-right">Qty</th>
                      <th className="py-2.5 px-2 text-right">Rate</th>
                      <th className="py-2.5 px-2 text-right">Amount</th>
                      {viewingSummary?.isComponentMode && (
                        <>
                          <th className="py-2.5 px-2 text-right">GST</th>
                          <th className="py-2.5 pl-2 pr-3 text-right">Line Total</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {viewingEstimate.items.map((item, idx) => {
                      const comp = viewingSummary?.componentBreakdown.find(
                        (c) => c.category === 'PART' && c.key === item.id
                      );
                      const gstOn = Boolean(item.gstEnabled) && (item.gstRate ?? 0) > 0;
                      const gstAmt =
                        typeof item.gstAmount === 'number' ? item.gstAmount : comp?.gstAmount ?? 0;
                      const lineTot =
                        typeof item.lineTotal === 'number'
                          ? item.lineTotal
                          : comp?.totalWithGst ?? item.amount + gstAmt;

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
                                (Manual)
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
                              <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                                {gstOn ? (
                                  <span className="text-blue-700 dark:text-blue-400">
                                    {formatRateLabel(item.gstRate ?? 0)} ({formatInrCurrency(gstAmt)})
                                  </span>
                                ) : (
                                  <span className="text-slate-400">OFF</span>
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
                      <strong className="text-slate-800 dark:text-slate-200">Notes:</strong>{' '}
                      {viewingEstimate.notes}
                    </div>
                  )}
                  {viewingEstimate.termsAndConditions && (
                    <div className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">
                      <strong className="block text-slate-800 dark:text-slate-200 mb-1">
                        Terms &amp; Conditions
                      </strong>
                      {viewingEstimate.termsAndConditions}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-slate-400">Parts Subtotal</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {formatInrCurrency(viewingEstimate.partsSubtotal)}
                    </span>
                  </div>
                  {viewingEstimate.computerCharges > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-400">
                        Computer Charges
                        {viewingSummary?.isComponentMode && (
                          <span className="ml-1 text-[10px] font-mono text-slate-400">
                            {viewingEstimate.computerGstEnabled &&
                            (viewingEstimate.computerGstRate ?? 0) > 0
                              ? `(GST ${formatRateLabel(viewingEstimate.computerGstRate ?? 0)})`
                              : '(No GST)'}
                          </span>
                        )}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(viewingEstimate.computerCharges)}
                      </span>
                    </div>
                  )}
                  {viewingEstimate.labourCharges > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-400">
                        Labour Charges
                        {viewingSummary?.isComponentMode && (
                          <span className="ml-1 text-[10px] font-mono text-slate-400">
                            {viewingEstimate.labourGstEnabled &&
                            (viewingEstimate.labourGstRate ?? 0) > 0
                              ? `(GST ${formatRateLabel(viewingEstimate.labourGstRate ?? 0)})`
                              : '(No GST)'}
                          </span>
                        )}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(viewingEstimate.labourCharges)}
                      </span>
                    </div>
                  )}
                  {viewingEstimate.otherCharges > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-400">
                        {viewingEstimate.otherChargesLabel || 'Other Charges'}
                        {viewingSummary?.isComponentMode && (
                          <span className="ml-1 text-[10px] font-mono text-slate-400">
                            {viewingEstimate.otherGstEnabled &&
                            (viewingEstimate.otherGstRate ?? 0) > 0
                              ? `(GST ${formatRateLabel(viewingEstimate.otherGstRate ?? 0)})`
                              : '(No GST)'}
                          </span>
                        )}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrCurrency(viewingEstimate.otherCharges)}
                      </span>
                    </div>
                  )}
                  {viewingEstimate.discountAmount > 0 && (
                    <>
                      <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                        <span>Discount</span>
                        <span className="font-mono tabular-nums">
                          - {formatInrCurrency(viewingEstimate.discountAmount)}
                        </span>
                      </div>
                      {viewingSummary && (
                        <div className="flex justify-between font-semibold text-slate-700 dark:text-slate-300">
                          <span>Net Subtotal</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(viewingSummary.netSubtotal)}
                          </span>
                        </div>
                      )}
                    </>
                  )}

                  {viewingSummary?.isComponentMode ? (
                    <>
                      {viewingSummary.nonTaxableAmount > 0 && (
                        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-between text-slate-500">
                          <span>Non-Taxable Amount (GST OFF)</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(viewingSummary.nonTaxableAmount)}
                          </span>
                        </div>
                      )}
                      <div
                        className={`${viewingSummary.nonTaxableAmount > 0 ? '' : 'pt-2 border-t border-slate-200 dark:border-slate-800'} flex justify-between font-semibold`}
                      >
                        <span>Taxable Amount</span>
                        <span className="font-mono tabular-nums">
                          {formatInrCurrency(viewingSummary.taxableAmount)}
                        </span>
                      </div>
                      {viewingSummary.rateBreakdown.map((slab) =>
                        viewingEstimate.gstType === 'INTER_STATE' ? (
                          <div key={slab.gstRate} className="flex justify-between">
                            <span>
                              IGST @ {formatRateLabel(slab.gstRate)} (on{' '}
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
                                CGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))} (on{' '}
                                {formatInrCurrency(slab.taxableAmount)})
                              </span>
                              <span className="font-mono tabular-nums">
                                {formatInrCurrency(slab.cgstAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span>
                                SGST @ {formatRateLabel(Number((slab.gstRate / 2).toFixed(2)))} (on{' '}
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
                          <span>Total GST</span>
                          <span className="font-mono tabular-nums">
                            {formatInrCurrency(viewingSummary.gstAmount)}
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-between font-semibold">
                        <span>Taxable Amount</span>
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
                    <span>Grand Total</span>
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
                    Component-Wise GST Breakdown (
                    {viewingEstimate.gstType === 'INTER_STATE'
                      ? 'Inter-State · IGST'
                      : 'Intra-State · CGST + SGST'}
                    )
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/50 dark:bg-slate-900/40 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                        <th className="py-2 pl-3 pr-2">Component</th>
                        <th className="py-2 px-2 text-right">Taxable</th>
                        <th className="py-2 px-2 text-center">GST %</th>
                        {viewingEstimate.gstType === 'INTER_STATE' ? (
                          <th className="py-2 px-2 text-right">IGST</th>
                        ) : (
                          <>
                            <th className="py-2 px-2 text-right">CGST</th>
                            <th className="py-2 px-2 text-right">SGST</th>
                          </>
                        )}
                        <th className="py-2 pl-2 pr-3 text-right">Total GST</th>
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
                              <span className="text-slate-400">OFF</span>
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
                        <span>Edit Draft</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          await onUpdateEstimateStatus(viewingEstimate, 'FINALIZED');
                          setViewingEstimate((prev) =>
                            prev ? { ...prev, status: 'FINALIZED' } : null
                          );
                        }}
                        className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Finalize Estimate</span>
                      </button>
                    </>
                  )}

                  {viewingEstimate.status === 'FINALIZED' && (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          await onUpdateEstimateStatus(viewingEstimate, 'ACCEPTED');
                          setViewingEstimate((prev) =>
                            prev ? { ...prev, status: 'ACCEPTED' } : null
                          );
                        }}
                        className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Mark Accepted</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          await onUpdateEstimateStatus(viewingEstimate, 'REJECTED');
                          setViewingEstimate((prev) =>
                            prev ? { ...prev, status: 'REJECTED' } : null
                          );
                        }}
                        className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center gap-1.5"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Mark Rejected</span>
                      </button>
                    </>
                  )}

                  {viewingEstimate.status === 'REJECTED' && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={async () => {
                        await onUpdateEstimateStatus(viewingEstimate, 'ACCEPTED');
                        setViewingEstimate((prev) =>
                          prev ? { ...prev, status: 'ACCEPTED' } : null
                        );
                      }}
                      className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Re-open as Accepted</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDuplicateAndOpen(viewingEstimate)}
                    className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Duplicate / New Revision</span>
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
                    <span>Transfer to Job Card</span>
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
                  Transfer Parts to Job Card
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  From {transferEstimate.estimateNumber} &bull; {transferEstimate.vehicleNumber} (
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
                <span>
                  Transferring carries part details into the Job Card form for review.{' '}
                  <strong>No stock is deducted now</strong> — inventory updates only when you save
                  the Job Card.
                </span>
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {transferEstimate.items.map((item) => {
                  const det = detectPartFromInventory(
                    item.partNumber,
                    parts,
                    balances,
                    vehicleEntries
                  );
                  const canTransferItem = Boolean(det.matchedPart);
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
                            Qty: <strong>{item.quantity}</strong> &times;{' '}
                            {formatInrCurrency(item.rate)}
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400 truncate">
                          {item.description}
                        </div>
                        {canTransferItem ? (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Current Stock: <strong className="font-mono">{det.availableStock}</strong>
                          </div>
                        ) : (
                          <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                            Manual non-inventory part — add to Inventory first to issue via Job Card.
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
                  <span>Review in Job Card ({selectedTransferIds.size})</span>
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
                  Delete Estimate {deleteTarget.estimateNumber}?
                </h3>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  This permanently deletes the quotation record for{' '}
                  <strong>{deleteTarget.vehicleNumber}</strong> ({deleteTarget.customerName}).
                  Inventory stock and existing Job Cards are not affected.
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
                {saving ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
