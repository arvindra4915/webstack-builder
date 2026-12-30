import { useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  Send,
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

  // Request submission form state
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
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Admin review controls per request
  const [qtyOverrides, setQtyOverrides] = useState<Record<string, string>>({});
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const lookupBalanceForPartRack = (partId: string | undefined, targetRackCode: string): number => {
    if (!partId || !targetRackCode) return 0;
    const normCode = targetRackCode.trim().toUpperCase();
    const match = balances.find(
      (b) => b.partId === partId && b.rackCode.trim().toUpperCase() === normCode
    );
    return match ? Math.max(0, Number(match.currentBalance) || 0) : 0;
  };

  const applyPartAutofill = (rawValue: string) => {
    setPartNo(rawValue);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanPn = partNo.trim().toUpperCase();
    const cleanDesc = description.trim();
    const cleanRack = rackCode.trim().toUpperCase();
    const qtyNum = Number(requestedQty);

    if (!cleanPn) {
      setFormError(isHi ? 'पार्ट नंबर दर्ज करें।' : 'Part Number is required.');
      return;
    }
    if (!cleanDesc) {
      setFormError(
        isHi ? 'पार्ट का विवरण दर्ज करें।' : 'Description is required.'
      );
      return;
    }
    if (!cleanRack) {
      setFormError(
        isHi ? 'रैक / लोकेशन चुनें या लिखें।' : 'Please select or enter a Rack / Location.'
      );
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setFormError(
        isHi ? 'सही मात्रा (0 से अधिक) दर्ज करें।' : 'Enter a valid quantity greater than 0.'
      );
      return;
    }
    if (!isOnline) {
      setFormError(
        isHi
          ? 'अनुरोध भेजने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'You must be online to submit an adjustment request.'
      );
      return;
    }

    setSubmitting(true);
    try {
      if (adjustmentDirection === 'OUT' && qtyNum > currentSystemQtyLive) {
        setFormError(
          isHi
            ? `घटाने की मात्रा मौजूदा सिस्टम स्टॉक (${currentSystemQtyLive}) से अधिक नहीं हो सकती।`
            : `Deduct quantity cannot exceed current system stock (${currentSystemQtyLive}).`
        );
        return;
      }
      await onSubmitRequest({
        partNumber: cleanPn,
        description: cleanDesc,
        unit: unit.trim().toUpperCase() || 'PCS',
        rackId: rackId || undefined,
        rackCode: cleanRack,
        requestedQty: qtyNum,
        adjustmentDirection,
        reason: reason.trim(),
      });
      setPartNo('');
      setDescription('');
      setUnit('PCS');
      setRackId('');
      setRackCode('');
      setRequestedQty('1');
      setAdjustmentDirection('IN');
      setReason('');
      setAutoMatchedPart(null);
      autoFilledPnRef.current = '';
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSubmitting(false);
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
        .sort((a, b) => (b.reviewedAt ?? b.updatedAt ?? '').localeCompare(a.reviewedAt ?? a.updatedAt ?? ''))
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {isHi ? 'स्टॉक एडजस्ट अनुरोध और अनुमोदन' : 'Stock Adjustment Requests'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            {isHi
              ? 'अगर कोई पार्ट आपके पास फिजिकल पड़ा है लेकिन सिस्टम स्टॉक में कम या गायब है, तो यहां अनुरोध डालें। एडमिन अनुमोदन के बाद ही स्टॉक अपने आप अपडेट होगा।'
              : 'Request a stock addition for physical parts missing or short in system stock. Actual inventory updates only after Admin approval.'}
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

      {/* Submit Adjustment Request Form */}
      <form onSubmit={handleSubmit} className="rs-surface rounded-md p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h2 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'फिजिकल स्टॉक जोड़ने का अनुरोध डालें' : 'Submit Physical Stock Request'}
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
                className="rs-input w-full h-9 px-3 rounded-md text-xs font-mono"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 items-end">
          <div className="lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'कारण / टिप्पणी' : 'Reason / Remarks'}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                isHi
                  ? 'जैसे: रैक में फिजिकल स्टॉक मिला, सिस्टम में एंट्री नहीं थी'
                  : 'e.g., Physical stock found on rack, missing in system'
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
            type="submit"
            disabled={submitting || !isOnline}
            className="rs-btn-primary h-9 px-4 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>
              {submitting
                ? t('saving')
                : isHi
                  ? 'एडमिन को अनुरोध भेजें'
                  : 'Submit for Approval'}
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

        {formError && (
          <div className="p-2.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {formError}
          </div>
        )}
      </form>

      {/* Pending Requests Queue */}
      <section className="rs-surface rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'अनुमोदन के लिए लंबित अनुरोध' : 'Pending Approval Requests'}
            </h2>
          </div>
          <span className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
            {pendingRequests.length}
          </span>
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
              const busy = reviewingId === req.id;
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
