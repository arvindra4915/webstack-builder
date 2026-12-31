import { useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  Plus,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { lookupMasterPartDescription } from '../lib/barcodeParser.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import type { SubmitStockAdjustmentRequestInput } from '../lib/inventoryService.ts';
import {
  findExactPartForGrn,
  resolveGrnPartAutofill,
} from '../lib/purchaseReceiptStorage.ts';
import { compareNatural } from '../lib/sortUtils.ts';
import type {
  Language,
  NavSection,
  Part,
  Rack,
  StockAdjustmentRequest,
  StockBalance,
  UserProfile,
} from '../types/rackstock.ts';
import { BarcodeScannerModal, type ScannedBarcodePayload } from './BarcodeScannerModal.tsx';
import { RackComboInput } from './RackComboInput.tsx';

interface DraftAdjustmentItem {
  id: string;
  partNumber: string;
  description: string;
  unit: string;
  rackId?: string;
  rackCode: string;
  requestedQty: number;
  adjustmentDirection: 'IN' | 'OUT';
  systemQty: number;
  reason: string;
}

interface StockAdjustmentRequestsViewProps {
  t: (key: TranslationKey) => string;
  language: Language;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  requests: StockAdjustmentRequest[];
  isOnline: boolean;
  onSubmitRequest: (input: SubmitStockAdjustmentRequestInput) => Promise<void>;
  onApproveRequest: (
    requestId: string,
    options?: { approvedQty?: number; adminNote?: string }
  ) => Promise<void>;
  onRejectRequest: (requestId: string, adminNote?: string) => Promise<void>;
  onNavigate?: (section: NavSection) => void;
}

export function StockAdjustmentRequestsView({
  t,
  language,
  currentUser,
  parts,
  racks,
  balances,
  requests,
  isOnline,
  onSubmitRequest,
  onApproveRequest,
  onRejectRequest,
  onNavigate,
}: StockAdjustmentRequestsViewProps) {
  const isHi = language === 'hi';
  const isAdmin = isAdminRole(currentUser.role);
  const sortedRacks = useMemo(
    () => racks.slice().sort((a, b) => compareNatural(a.code, b.code)),
    [racks]
  );

  // Current part entry row state
  const [partNo, setPartNo] = useState('');
  const [description, setDescription] = useState('');
  const [unit, setUnit] = useState('PCS');
  const [rackId, setRackId] = useState('');
  const [rackCode, setRackCode] = useState('');
  const [requestedQty, setRequestedQty] = useState('1');
  const [adjustmentDirection, setAdjustmentDirection] = useState<'IN' | 'OUT'>('IN');
  const [reason, setReason] = useState('');
  const [autoMatchedPart, setAutoMatchedPart] = useState<{
    partNumber: string;
    rackCode: string;
    systemQty: number;
  } | null>(null);
  const autoFilledPnRef = useRef('');

  // Multi-part batch queue
  const [draftItems, setDraftItems] = useState<DraftAdjustmentItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<{ done: number; total: number } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Admin review controls per request
  const [qtyOverrides, setQtyOverrides] = useState<Record<string, string>>({});
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const lookupBalanceForPartRack = (partId: string | undefined, targetRackCode: string): number => {
    if (!partId || !targetRackCode) return 0;
    const normCode = targetRackCode.trim().toUpperCase();
    const match = balances.find(
      (b) => b.partId === partId && b.rackCode.trim().toUpperCase() === normCode
    );
    return match ? Math.max(0, Number(match.currentBalance) || 0) : 0;
  };

  const resetEntryFields = () => {
    setPartNo('');
    setDescription('');
    setUnit('PCS');
    setRackId('');
    setRackCode('');
    setRequestedQty('1');
    setAutoMatchedPart(null);
    autoFilledPnRef.current = '';
  };

  const applyPartAutofill = (rawValue: string) => {
    setPartNo(rawValue);
    setFormSuccess(null);
    const trimmed = rawValue.trim().toUpperCase();
    if (!trimmed) {
      if (autoFilledPnRef.current) {
        setDescription('');
        setRackId('');
        setRackCode('');
        setUnit('PCS');
        autoFilledPnRef.current = '';
      }
      setAutoMatchedPart(null);
      return;
    }

    const resolved = resolveGrnPartAutofill(trimmed, parts, balances, sortedRacks);
    if (resolved?.part) {
      const sysQty = lookupBalanceForPartRack(resolved.part.id, resolved.rackCode);
      if (autoFilledPnRef.current !== resolved.part.partNumber.toUpperCase()) {
        setDescription(resolved.description);
        setRackId(resolved.rackId ?? '');
        setRackCode(resolved.rackCode);
        setUnit(resolved.unit || 'PCS');
        autoFilledPnRef.current = resolved.part.partNumber.toUpperCase();
      }
      setAutoMatchedPart({
        partNumber: resolved.part.partNumber,
        rackCode: resolved.rackCode,
        systemQty: sysQty,
      });
      return;
    }

    if (autoFilledPnRef.current && autoFilledPnRef.current !== trimmed) {
      setDescription('');
      setRackId('');
      setRackCode('');
      setUnit('PCS');
      autoFilledPnRef.current = '';
    }
    setAutoMatchedPart(null);

    const masterDesc = lookupMasterPartDescription(trimmed, parts);
    if (masterDesc && !description.trim()) {
      setDescription(masterDesc);
    }
  };

  const handleScanSuccess = (scanned: ScannedBarcodePayload) => {
    const cleanPn = scanned.partNumber.trim().toUpperCase();
    applyPartAutofill(cleanPn);
    const match = findExactPartForGrn(cleanPn, parts);
    if (!match && scanned.description) {
      setDescription(scanned.description);
    }
    setScannerOpen(false);
  };

  const currentSystemQtyLive = useMemo(() => {
    const match = findExactPartForGrn(partNo, parts);
    if (!match) return 0;
    return lookupBalanceForPartRack(match.id, rackCode);
  }, [partNo, rackCode, parts, balances]);

  const validateCurrentEntry = (): { item: DraftAdjustmentItem | null; error: string | null } => {
    const cleanPn = partNo.trim().toUpperCase();
    const cleanDesc = description.trim();
    const cleanRack = rackCode.trim().toUpperCase();
    const qtyNum = Math.round(Number(requestedQty) * 1000) / 1000;

    if (!cleanPn) {
      return { item: null, error: isHi ? 'पार्ट नंबर दर्ज करें।' : 'Part Number is required.' };
    }
    if (!cleanDesc) {
      return { item: null, error: isHi ? 'पार्ट का विवरण दर्ज करें।' : 'Description is required.' };
    }
    if (!cleanRack) {
      return {
        item: null,
        error: isHi ? 'रैक / लोकेशन चुनें या लिखें।' : 'Please select or enter a Rack / Location.',
      };
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      return {
        item: null,
        error: isHi ? 'सही मात्रा (0 से अधिक) दर्ज करें।' : 'Enter a valid quantity greater than 0.',
      };
    }
    if (adjustmentDirection === 'OUT' && qtyNum > currentSystemQtyLive) {
      return {
        item: null,
        error: isHi
          ? `घटाने की मात्रा मौजूदा सिस्टम स्टॉक (${currentSystemQtyLive}) से अधिक नहीं हो सकती।`
          : `Deduct quantity cannot exceed current system stock (${currentSystemQtyLive}).`,
      };
    }

    return {
      item: {
        id: `adj_draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        partNumber: cleanPn,
        description: cleanDesc,
        unit: unit.trim().toUpperCase() || 'PCS',
        rackId: rackId || undefined,
        rackCode: cleanRack,
        requestedQty: qtyNum,
        adjustmentDirection,
        systemQty: currentSystemQtyLive,
        reason: reason.trim(),
      },
      error: null,
    };
  };

  const mergeDraftItem = (existingList: DraftAdjustmentItem[], newItem: DraftAdjustmentItem) => {
    const matchIdx = existingList.findIndex(
      (it) =>
        it.partNumber === newItem.partNumber &&
        it.rackCode === newItem.rackCode &&
        it.adjustmentDirection === newItem.adjustmentDirection
    );
    if (matchIdx >= 0) {
      const next = existingList.slice();
      const mergedQty =
        Math.round((next[matchIdx].requestedQty + newItem.requestedQty) * 1000) / 1000;
      next[matchIdx] = {
        ...next[matchIdx],
        requestedQty: mergedQty,
        description: newItem.description || next[matchIdx].description,
        reason: newItem.reason || next[matchIdx].reason,
        systemQty: newItem.systemQty,
      };
      return next;
    }
    return [...existingList, newItem];
  };

  const handleAddToQueue = () => {
    setFormError(null);
    setFormSuccess(null);
    const { item, error } = validateCurrentEntry();
    if (!item || error) {
      setFormError(error || t('errorGeneric'));
      return;
    }

    if (item.adjustmentDirection === 'OUT') {
      const existingOutQty = draftItems
        .filter(
          (d) =>
            d.partNumber === item.partNumber &&
            d.rackCode === item.rackCode &&
            d.adjustmentDirection === 'OUT'
        )
        .reduce((sum, d) => sum + d.requestedQty, 0);
      if (existingOutQty + item.requestedQty > item.systemQty) {
        setFormError(
          isHi
            ? `${item.partNumber} के लिए कुल घटाने की मात्रा (${existingOutQty + item.requestedQty}) सिस्टम स्टॉक (${item.systemQty}) से अधिक है।`
            : `Total deduct qty (${existingOutQty + item.requestedQty}) for ${item.partNumber} exceeds system stock (${item.systemQty}).`
        );
        return;
      }
    }

    setDraftItems((prev) => mergeDraftItem(prev, item));
    resetEntryFields();
  };

  const updateDraftItem = (id: string, patch: Partial<DraftAdjustmentItem>) => {
    setFormError(null);
    setDraftItems((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        if (patch.rackCode !== undefined) {
          const matchedPart = findExactPartForGrn(next.partNumber, parts);
          next.systemQty = matchedPart
            ? lookupBalanceForPartRack(matchedPart.id, patch.rackCode)
            : 0;
        }
        return next;
      })
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    let batchToSubmit = draftItems.slice();
    const hasCurrentInput = partNo.trim().length > 0;

    if (hasCurrentInput) {
      const { item, error } = validateCurrentEntry();
      if (!item || error) {
        setFormError(error || t('errorGeneric'));
        return;
      }
      batchToSubmit = mergeDraftItem(batchToSubmit, item);
    }

    if (batchToSubmit.length === 0) {
      setFormError(
        isHi
          ? 'कम से कम एक पार्ट जोड़ें या भरें।'
          : 'Add or enter at least one part to submit.'
      );
      return;
    }

    // Validate every OUT item against live system stock before submitting
    for (const row of batchToSubmit) {
      if (!Number.isFinite(row.requestedQty) || row.requestedQty <= 0) {
        setFormError(
          isHi
            ? `${row.partNumber} के लिए सही मात्रा (0 से अधिक) दर्ज करें।`
            : `Enter a valid quantity (> 0) for ${row.partNumber}.`
        );
        return;
      }
      if (row.adjustmentDirection === 'OUT' && row.requestedQty > row.systemQty) {
        setFormError(
          isHi
            ? `${row.partNumber} (${row.rackCode}) के लिए घटाने की मात्रा सिस्टम स्टॉक (${row.systemQty}) से अधिक नहीं हो सकती।`
            : `Deduct quantity for ${row.partNumber} (${row.rackCode}) cannot exceed system stock (${row.systemQty}).`
        );
        return;
      }
    }

    if (!isOnline) {
      setFormError(
        isHi
          ? 'अनुरोध भेजने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'You must be online to submit adjustment requests.'
      );
      return;
    }

    setSubmitting(true);
    setSubmitProgress({ done: 0, total: batchToSubmit.length });

    const failedItems: DraftAdjustmentItem[] = [];
    const failedMessages: string[] = [];
    let succeededCount = 0;

    for (let i = 0; i < batchToSubmit.length; i += 1) {
      const item = batchToSubmit[i];
      try {
        await onSubmitRequest({
          partNumber: item.partNumber,
          description: item.description,
          unit: item.unit,
          rackId: item.rackId,
          rackCode: item.rackCode,
          requestedQty: item.requestedQty,
          adjustmentDirection: item.adjustmentDirection,
          reason: item.reason || reason.trim(),
        });
        succeededCount += 1;
      } catch (err) {
        failedItems.push(item);
        const msg = err instanceof Error ? err.message : t('errorGeneric');
        failedMessages.push(`${item.partNumber}: ${msg}`);
      } finally {
        setSubmitProgress({ done: i + 1, total: batchToSubmit.length });
      }
    }

    setSubmitting(false);
    setSubmitProgress(null);

    if (failedItems.length === 0) {
      setDraftItems([]);
      resetEntryFields();
      setReason('');
      setFormSuccess(
        isHi
          ? `${succeededCount} स्टॉक एडजस्ट अनुरोध सफलतापूर्वक एडमिन को भेज दिए गए!`
          : `${succeededCount} stock adjustment ${succeededCount === 1 ? 'request' : 'requests'} submitted for Admin approval!`
      );
    } else {
      setDraftItems(failedItems);
      if (hasCurrentInput) resetEntryFields();
      setFormError(
        isHi
          ? `${succeededCount} अनुरोध भेजे गए, ${failedItems.length} असफल रहे: ${failedMessages.join(' | ')}`
          : `${succeededCount} submitted, ${failedItems.length} failed: ${failedMessages.join(' | ')}`
      );
    }
  };

  const pendingRequests = useMemo(
    () =>
      requests
        .filter((r) => r.status === 'PENDING')
        .slice()
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
    [requests]
  );

  const reviewedRequests = useMemo(
    () =>
      requests
        .filter((r) => r.status !== 'PENDING')
        .slice()
        .sort((a, b) =>
          (b.reviewedAt ?? b.updatedAt ?? '').localeCompare(a.reviewedAt ?? a.updatedAt ?? '')
        )
        .slice(0, 60),
    [requests]
  );

  const handleApprove = async (req: StockAdjustmentRequest) => {
    setReviewError(null);
    setReviewingId(req.id);
    try {
      const overrideStr = qtyOverrides[req.id];
      const overrideQty =
        overrideStr !== undefined && overrideStr.trim() !== ''
          ? Number(overrideStr)
          : undefined;
      await onApproveRequest(req.id, {
        approvedQty: overrideQty,
        adminNote: adminNotes[req.id]?.trim() || undefined,
      });
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setReviewingId(null);
    }
  };

  const handleApproveAll = async () => {
    if (!isAdmin || pendingRequests.length === 0 || !isOnline) return;
    setReviewError(null);
    setApprovingAll(true);
    const errors: string[] = [];
    for (const req of pendingRequests) {
      try {
        const overrideStr = qtyOverrides[req.id];
        const overrideQty =
          overrideStr !== undefined && overrideStr.trim() !== ''
            ? Number(overrideStr)
            : undefined;
        await onApproveRequest(req.id, {
          approvedQty: overrideQty,
          adminNote: adminNotes[req.id]?.trim() || undefined,
        });
      } catch (err) {
        errors.push(`${req.partNumber}: ${err instanceof Error ? err.message : t('errorGeneric')}`);
      }
    }
    setApprovingAll(false);
    if (errors.length > 0) {
      setReviewError(errors.join(' | '));
    }
  };

  const handleReject = async (req: StockAdjustmentRequest) => {
    setReviewError(null);
    setReviewingId(req.id);
    try {
      await onRejectRequest(req.id, adminNotes[req.id]?.trim() || undefined);
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setReviewingId(null);
    }
  };

  const formatDateTime = (iso?: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString(isHi ? 'hi-IN' : undefined, {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso.slice(0, 16);
    }
  };

  const totalPendingSubmitCount = draftItems.length + (partNo.trim() ? 1 : 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {isHi ? 'स्टॉक एडजस्ट अनुरोध और अनुमोदन' : 'Stock Adjustment Requests'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            {isHi
              ? 'एक या एक से ज़्यादा पार्ट सूची में जोड़कर एक ही बार में एडमिन को अनुरोध भेजें। एडमिन अनुमोदन के बाद ही सिस्टम स्टॉक अपडेट होगा।'
              : 'Add one or multiple parts to the list and submit them all together for Admin approval. Actual inventory updates only after approval.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('reorderPo')}
              className="rs-btn-secondary h-9 px-3 rounded-md text-xs font-semibold whitespace-nowrap"
            >
              {isHi ? 'बिल रिसीविंग (GRN) खोलें' : 'Open Bill Receiving (GRN)'}
            </button>
          )}
          {isAdmin && onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('operations')}
              className="rs-btn-secondary h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5 text-slate-500" />
              <span>{t('navOperations')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Part Adjustment Request Form */}
      <form onSubmit={handleSubmit} className="rs-surface rounded-md p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h2 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'एक या अनेक पार्ट का एडजस्ट अनुरोध डालें' : 'Submit Single or Multiple Stock Requests'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setScannerOpen(true)}
            className="rs-btn-secondary h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Camera className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
            <span>{t('scanBarcode')}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'पार्ट नंबर *' : 'Part No. *'}
            </label>
            <input
              type="text"
              value={partNo}
              onChange={(e) => applyPartAutofill(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && partNo.trim() && description.trim() && rackCode.trim()) {
                  e.preventDefault();
                  handleAddToQueue();
                }
              }}
              placeholder={isHi ? 'पार्ट नंबर डालें' : 'Enter part no.'}
              className="rs-input w-full h-9 px-3 rounded-md text-xs font-mono uppercase"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'विवरण *' : 'Description *'}
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={isHi ? 'अपने आप भरेगा या लिखें' : 'Auto-fills or enter'}
              className="rs-input w-full h-9 px-3 rounded-md text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'रैक / लोकेशन *' : 'Rack / Location *'}
            </label>
            <RackComboInput
              t={t}
              racks={sortedRacks}
              selectedRackId={rackId}
              rackText={rackCode}
              onChange={({ rackId: nextId, rackText }) => {
                setRackId(nextId);
                setRackCode(rackText);
              }}
              placeholder="A1"
              allowCreate
              minHeightClass="min-h-[36px]"
              ariaLabel={isHi ? 'रैक / लोकेशन' : 'Rack / Location'}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {adjustmentDirection === 'OUT'
                ? isHi
                  ? 'मात्रा घटानी है (-)*'
                  : 'Qty to Deduct (-)*'
                : isHi
                  ? 'मात्रा जोड़नी है (+)*'
                  : 'Qty to Add (+)*'}
            </label>
            <div className="flex items-center gap-1.5">
              <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden shrink-0">
                <button
                  type="button"
                  onClick={() => setAdjustmentDirection('IN')}
                  title={isHi ? 'स्टॉक जोड़ें' : 'Add Stock'}
                  className={`h-9 w-8 text-xs font-bold transition-colors ${
                    adjustmentDirection === 'IN'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustmentDirection('OUT')}
                  title={isHi ? 'स्टॉक घटाएं' : 'Deduct Stock'}
                  className={`h-9 w-8 text-xs font-bold transition-colors ${
                    adjustmentDirection === 'OUT'
                      ? 'bg-rose-600 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  −
                </button>
              </div>
              <input
                type="number"
                min="0.001"
                step="any"
                value={requestedQty}
                onChange={(e) => setRequestedQty(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && partNo.trim() && description.trim() && rackCode.trim()) {
                    e.preventDefault();
                    handleAddToQueue();
                  }
                }}
                className="rs-input w-full h-9 px-3 rounded-md text-xs font-mono"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'कारण / टिप्पणी (सभी पार्ट्स के लिए)' : 'Reason / Remarks (applies to added parts)'}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                isHi
                  ? 'जैसे: रैक गिनती में फिजिकल स्टॉक अंतर मिला'
                  : 'e.g., Physical stock count variance on rack'
              }
              className="rs-input w-full h-9 px-3 rounded-md text-xs"
            />
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-400 font-mono pb-2">
            {isHi ? 'सिस्टम स्टॉक:' : 'System Qty:'}{' '}
            <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
              {currentSystemQtyLive}
            </strong>{' '}
            {unit}
          </div>

          <button
            type="button"
            onClick={handleAddToQueue}
            disabled={submitting}
            className="rs-btn-secondary h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
            <span>{isHi ? 'लिस्ट में जोड़ें' : 'Add to List'}</span>
          </button>

          <button
            type="submit"
            disabled={submitting || !isOnline || totalPendingSubmitCount === 0}
            className="rs-btn-primary h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>
              {submitting && submitProgress
                ? `${submitProgress.done}/${submitProgress.total}...`
                : totalPendingSubmitCount > 1
                  ? isHi
                    ? `सभी ${totalPendingSubmitCount} अनुरोध भेजें`
                    : `Submit All (${totalPendingSubmitCount})`
                  : isHi
                    ? 'एडमिन को भेजें'
                    : 'Submit Request'}
            </span>
          </button>
        </div>

        {autoMatchedPart && (
          <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isHi
                ? `${autoMatchedPart.partNumber} मिला — विवरण, लोकेशन (${autoMatchedPart.rackCode || '—'}) और मौजूदा स्टॉक (${currentSystemQtyLive}) अपने आप भर गए।`
                : `Matched ${autoMatchedPart.partNumber} — description, location (${autoMatchedPart.rackCode || '—'}) & current stock (${currentSystemQtyLive}) auto-filled.`}
            </span>
          </p>
        )}

        {/* Queued Multiple Parts Table */}
        {draftItems.length > 0 && (
          <div className="border border-slate-200 dark:border-slate-700 rounded-md overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                {isHi
                  ? `भेजने के लिए तैयार पार्ट्स (${draftItems.length})`
                  : `Queued Parts Ready to Submit (${draftItems.length})`}
              </span>
              <button
                type="button"
                onClick={() => setDraftItems([])}
                disabled={submitting}
                className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline disabled:opacity-50"
              >
                {isHi ? 'लिस्ट खाली करें' : 'Clear List'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="rs-table-head text-[11px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                    <th className="py-2 px-3">{isHi ? 'पार्ट' : 'Part'}</th>
                    <th className="py-2 px-3">{isHi ? 'रैक' : 'Rack'}</th>
                    <th className="py-2 px-3 text-right">{isHi ? 'सिस्टम' : 'System'}</th>
                    <th className="py-2 px-3">{isHi ? 'बदलाव / मात्रा' : 'Adjust / Qty'}</th>
                    <th className="py-2 px-2 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {draftItems.map((item) => (
                    <tr key={item.id} className="rs-table-row">
                      <td className="py-2 px-3">
                        <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {item.partNumber}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                          {item.description}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono font-semibold text-slate-700 dark:text-slate-300">
                        {item.rackCode}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {item.systemQty}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1.5">
                          <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                updateDraftItem(item.id, { adjustmentDirection: 'IN' })
                              }
                              className={`h-7 w-6 text-xs font-bold ${
                                item.adjustmentDirection === 'IN'
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              +
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateDraftItem(item.id, { adjustmentDirection: 'OUT' })
                              }
                              className={`h-7 w-6 text-xs font-bold ${
                                item.adjustmentDirection === 'OUT'
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              −
                            </button>
                          </div>
                          <input
                            type="number"
                            min="0.001"
                            step="any"
                            value={item.requestedQty}
                            onChange={(e) =>
                              updateDraftItem(item.id, {
                                requestedQty: Number(e.target.value),
                              })
                            }
                            className="rs-input w-20 h-7 px-2 rounded-md text-xs font-mono text-right"
                          />
                          <span className="font-mono text-[11px] text-slate-500">{item.unit}</span>
                        </div>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            setDraftItems((prev) => prev.filter((row) => row.id !== item.id))
                          }
                          aria-label={t('delete')}
                          className="p-1 rounded text-slate-400 hover:text-rose-600 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {formSuccess && (
          <div className="p-2.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300">
            {formSuccess}
          </div>
        )}

        {formError && (
          <div className="p-2.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {formError}
          </div>
        )}
      </form>

      {/* Pending Requests Queue */}
      <section className="rs-surface rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'अनुमोदन के लिए लंबित अनुरोध' : 'Pending Approval Requests'}
            </h2>
            <span className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
              {pendingRequests.length}
            </span>
          </div>
          {isAdmin && pendingRequests.length > 1 && (
            <button
              type="button"
              disabled={approvingAll || !isOnline}
              onClick={() => void handleApproveAll()}
              className="rs-btn-primary h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {approvingAll
                  ? t('saving')
                  : isHi
                    ? `सभी स्वीकृत करें (${pendingRequests.length})`
                    : `Approve All (${pendingRequests.length})`}
              </span>
            </button>
          )}
        </div>

        {reviewError && (
          <div className="mx-4 mt-3 p-2.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {reviewError}
          </div>
        )}

        {pendingRequests.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 dark:text-slate-400">
            {isHi ? 'अभी कोई लंबित स्टॉक एडजस्ट अनुरोध नहीं है।' : 'No pending stock adjustment requests right now.'}
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {pendingRequests.map((req) => {
              const busy = reviewingId === req.id || approvingAll;
              return (
                <li key={req.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                          {req.partNumber}
                        </span>
                        <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                          · {req.rackCode}
                        </span>
                        {req.requestType === 'NEW_PART_STOCK' && (
                          <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            · {isHi ? 'नया पार्ट' : 'New Part'}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">
                        {req.description}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {isHi ? 'अनुरोधकर्ता:' : 'By:'} {req.requestedByName} · {formatDateTime(req.createdAt)}
                        {req.reason ? ` · ${req.reason}` : ''}
                      </p>
                    </div>

                    <div className="text-right font-mono tabular-nums shrink-0">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {isHi ? 'सिस्टम:' : 'System:'} {req.currentSystemQty}
                      </p>
                      <p
                        className={`text-sm font-bold ${
                          req.adjustmentDirection === 'OUT'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {req.adjustmentDirection === 'OUT' ? '−' : '+'}
                        {req.requestedQty} {req.unit}
                      </p>
                    </div>
                  </div>

                  {isAdmin ? (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                      <input
                        type="number"
                        min="0.001"
                        step="any"
                        aria-label={isHi ? 'स्वीकृत मात्रा' : 'Approved qty'}
                        value={qtyOverrides[req.id] ?? String(req.requestedQty)}
                        onChange={(e) =>
                          setQtyOverrides((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        className="rs-input w-full sm:w-28 h-8 px-2.5 rounded-md text-xs font-mono"
                      />
                      <input
                        type="text"
                        placeholder={isHi ? 'एडमिन नोट (वैकल्पिक)' : 'Admin note (optional)'}
                        value={adminNotes[req.id] ?? ''}
                        onChange={(e) =>
                          setAdminNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        className="rs-input flex-1 h-8 px-2.5 rounded-md text-xs"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy || !isOnline}
                          onClick={() => void handleApprove(req)}
                          className="rs-btn-primary h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {req.adjustmentDirection === 'OUT'
                              ? isHi
                                ? 'अनुमोदित कर घटाएं'
                                : 'Approve & Deduct'
                              : isHi
                                ? 'अनुमोदित कर स्टॉक जोड़ें'
                                : 'Approve & Add Stock'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy || !isOnline}
                          onClick={() => void handleReject(req)}
                          className="rs-btn-secondary h-8 px-3 rounded-md text-xs font-semibold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{isHi ? 'अस्वीकार' : 'Reject'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                      {isHi ? 'एडमिन अनुमोदन की प्रतीक्षा में...' : 'Waiting for Store Admin approval...'}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Reviewed History */}
      {reviewedRequests.length > 0 && (
        <section className="rs-surface rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'पिछले अनुरोधों का इतिहास' : 'Reviewed Request History'}
            </h2>
            <span className="font-mono text-xs text-slate-500">{reviewedRequests.length}</span>
          </div>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {reviewedRequests.map((req) => (
              <li
                key={req.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {req.partNumber}
                    </span>
                    <span className="font-mono text-slate-500">· {req.rackCode}</span>
                    <span
                      className={`font-semibold ${
                        req.status === 'APPROVED'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      · {req.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {req.description} · {isHi ? 'द्वारा:' : 'Req:'} {req.requestedByName}
                    {req.reviewedByName ? ` · ${isHi ? 'समीक्षा:' : 'Reviewed:'} ${req.reviewedByName}` : ''}
                    {req.adminNote ? ` · ${req.adminNote}` : ''}
                  </p>
                </div>
                <div className="font-mono tabular-nums text-right shrink-0">
                  <span
                    className={
                      req.status === 'APPROVED'
                        ? req.adjustmentDirection === 'OUT'
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : 'text-slate-400 line-through'
                    }
                  >
                    {req.adjustmentDirection === 'OUT' ? '−' : '+'}
                    {req.approvedQty ?? req.requestedQty} {req.unit}
                  </span>
                  <div className="text-[10px] text-slate-400">{formatDateTime(req.reviewedAt)}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={handleScanSuccess}
      />
    </div>
  );
}
