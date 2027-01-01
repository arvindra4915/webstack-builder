import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  PackagePlus,
  Plus,
  Printer,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { lookupMasterPartDescription } from '../lib/barcodeParser.ts';
import { triggerPrintableIframePrint } from '../lib/dailyReportPrint.ts';
import { getIstDateIso } from '../lib/dateUtils.ts';
import { useBarcodeInputHandlers } from '../lib/hidBarcode.ts';
import { makeIdempotencyKey } from '../lib/inventoryService.ts';
import {
  buildGrnItemsFromExtraction,
  requestInvoiceExtraction,
} from '../lib/invoiceExtractorClient.ts';
import { partMatchesSearchQuery } from '../lib/partLinkingUtils.ts';
import {
  buildGrnPrintableHtml,
  buildGrnReferenceNote,
  deletePurchaseReceipt,
  findExactPartForGrn,
  generateGrnNumber,
  getReceiptAttachments,
  MAX_BILL_ATTACHMENTS,
  processBillAttachment,
  readPurchaseReceipts,
  resolveGrnPartAutofill,
  savePurchaseReceipt,
  validateGrnItems,
} from '../lib/purchaseReceiptStorage.ts';
import type {
  PurchaseReceiptAttachment,
  PurchaseReceiptItem,
  PurchaseReceiptRecord,
} from '../lib/purchaseReceiptStorage.ts';
import { resolveRackSelection } from '../lib/rackSelectionUtils.ts';
import { compareNatural } from '../lib/sortUtils.ts';
import type {
  CompanyProfile,
  Language,
  Part,
  PoDraftSnapshot,
  Rack,
  StockBalance,
  StockOperationPayload,
  UserProfile,
} from '../types/rackstock.ts';
import { BarcodeScannerModal, type ScannedBarcodePayload } from './BarcodeScannerModal.tsx';
import { RackComboInput } from './RackComboInput.tsx';

interface PoReceivePanelProps {
  t: (key: TranslationKey) => string;
  language: Language;
  organizationId: string;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  companyProfile?: CompanyProfile | null;
  canOperate: boolean;
  prefillDraft?: PoDraftSnapshot | null;
  onClearPrefill?: () => void;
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
}

export function PoReceivePanel({
  t,
  language,
  organizationId,
  currentUser,
  parts,
  racks,
  balances,
  companyProfile,
  canOperate,
  prefillDraft,
  onClearPrefill,
  onExecuteStockOperation,
  onSavePart,
  onShowToast,
}: PoReceivePanelProps) {
  const isHi = language === 'hi';
  const sortedRacks = useMemo(
    () => racks.slice().sort((a, b) => compareNatural(a.code, b.code)),
    [racks]
  );

  const [supplierName, setSupplierName] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(() => getIstDateIso());
  const [poNumber, setPoNumber] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [notes, setNotes] = useState('');

  const [billAttachments, setBillAttachments] = useState<PurchaseReceiptAttachment[]>([]);
  const [uploadingBills, setUploadingBills] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [scanningBillIds, setScanningBillIds] = useState<string[]>([]);
  const [scanStatus, setScanStatus] = useState<{
    tone: 'info' | 'success' | 'warning';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const billDateTouchedRef = useRef(false);
  const headerRef = useRef({
    supplierName: '',
    billNumber: '',
    billDate: '',
    poNumber: '',
    orderNumber: '',
  });
  headerRef.current = {
    supplierName,
    billNumber,
    billDate,
    poNumber,
    orderNumber,
  };

  const [items, setItems] = useState<PurchaseReceiptItem[]>([]);
  const [partSearch, setPartSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  // Quick New Part form
  const [newPartNo, setNewPartNo] = useState('');
  const [newPartDesc, setNewPartDesc] = useState('');
  const [newPartUnit, setNewPartUnit] = useState('PCS');
  const [newPartRackId, setNewPartRackId] = useState('');
  const [newPartRack, setNewPartRack] = useState('');
  const [newPartQty, setNewPartQty] = useState('1');
  const [newPartRate, setNewPartRate] = useState('');
  const [autoMatchedPart, setAutoMatchedPart] = useState<{
    partId: string;
    partNumber: string;
    rackCode: string;
  } | null>(null);
  const autoFilledPnRef = useRef<string>('');
  const [showNewPartForm, setShowNewPartForm] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<PurchaseReceiptRecord[]>([]);
  const [previewReceipt, setPreviewReceipt] = useState<PurchaseReceiptRecord | null>(null);
  const [activePreviewIdx, setActivePreviewIdx] = useState(0);
  const [previewBlobUrls, setPreviewBlobUrls] = useState<Record<string, string>>({});

  const previewAttachments = useMemo(
    () => (previewReceipt ? getReceiptAttachments(previewReceipt) : []),
    [previewReceipt]
  );

  useEffect(() => {
    setActivePreviewIdx(0);
  }, [previewReceipt?.id]);

  useEffect(() => {
    if (
      previewAttachments.length === 0 ||
      typeof window === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      setPreviewBlobUrls({});
      return;
    }
    let revoked = false;
    const createdUrls: string[] = [];
    const urlMap: Record<string, string> = {};

    for (const att of previewAttachments) {
      try {
        const dataUrl = att.dataUrl;
        const commaIdx = dataUrl.indexOf(',');
        if (commaIdx > 0 && dataUrl.startsWith('data:')) {
          const header = dataUrl.slice(5, commaIdx);
          const mime =
            header.split(';')[0] ||
            (att.fileType === 'pdf' ? 'application/pdf' : 'image/jpeg');
          const isBase64 = header.includes(';base64');
          const payload = dataUrl.slice(commaIdx + 1);
          const binary = isBase64 ? window.atob(payload) : decodeURIComponent(payload);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: mime });
          const objectUrl = URL.createObjectURL(blob);
          createdUrls.push(objectUrl);
          urlMap[att.id] = objectUrl;
        } else {
          urlMap[att.id] = dataUrl;
        }
      } catch {
        // leave unmapped; fallback UI handles it
      }
    }

    if (!revoked) setPreviewBlobUrls(urlMap);

    return () => {
      revoked = true;
      for (const objectUrl of createdUrls) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      }
    };
  }, [previewAttachments]);

  useEffect(() => {
    let cancelled = false;
    void readPurchaseReceipts(organizationId).then((rows) => {
      if (!cancelled) setReceipts(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId]);

  const pickBestRackForPart = (partId: string): { rackId?: string; rackCode: string } => {
    const partBals = balances
      .filter((b) => b.partId === partId)
      .slice()
      .sort((a, b) => {
        const aActive = sortedRacks.find((r) => r.id === a.rackId)?.active ? 1 : 0;
        const bActive = sortedRacks.find((r) => r.id === b.rackId)?.active ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        return b.currentBalance - a.currentBalance;
      });
    if (partBals.length > 0) {
      return { rackId: partBals[0].rackId, rackCode: partBals[0].rackCode };
    }
    if (sortedRacks.length > 0) {
      return { rackId: sortedRacks[0].id, rackCode: sortedRacks[0].code };
    }
    return { rackCode: '' };
  };

  const applyPartNoAutofill = (rawValue: string) => {
    setNewPartNo(rawValue);
    const trimmed = rawValue.trim().toUpperCase();
    if (!trimmed) {
      if (autoFilledPnRef.current) {
        setNewPartDesc('');
        setNewPartRackId('');
        setNewPartRack('');
        setNewPartRate('');
        setNewPartUnit('PCS');
        autoFilledPnRef.current = '';
      }
      setAutoMatchedPart(null);
      return;
    }

    const resolved = resolveGrnPartAutofill(trimmed, parts, balances, sortedRacks);
    if (resolved?.part) {
      if (autoFilledPnRef.current !== resolved.part.partNumber.toUpperCase()) {
        setNewPartDesc(resolved.description);
        setNewPartRackId(resolved.rackId ?? '');
        setNewPartRack(resolved.rackCode);
        setNewPartUnit(resolved.unit || 'PCS');
        setNewPartRate(
          resolved.unitPrice !== undefined ? String(resolved.unitPrice) : ''
        );
        autoFilledPnRef.current = resolved.part.partNumber.toUpperCase();
      }
      setAutoMatchedPart({
        partId: resolved.part.id,
        partNumber: resolved.part.partNumber,
        rackCode: resolved.rackCode,
      });
      return;
    }

    if (autoFilledPnRef.current && autoFilledPnRef.current !== trimmed) {
      setNewPartDesc('');
      setNewPartRackId('');
      setNewPartRack('');
      setNewPartRate('');
      setNewPartUnit('PCS');
      autoFilledPnRef.current = '';
    }
    setAutoMatchedPart(null);

    const masterDesc = lookupMasterPartDescription(trimmed, parts);
    if (masterDesc && !newPartDesc.trim()) {
      setNewPartDesc(masterDesc);
    }
  };

  // Pre-fill from a saved PO Draft when user clicks "Receive Stock"
  useEffect(() => {
    if (!prefillDraft) return;
    setPoNumber(prefillDraft.poNumber || '');
    setSupplierName(prefillDraft.supplierNote || '');
    setItems(
      prefillDraft.items.map((it) => {
        const matchPart = parts.find(
          (p) => p.id === it.partId || p.partNumber.toUpperCase() === it.partNumber.toUpperCase()
        );
        const rackPick = matchPart
          ? pickBestRackForPart(matchPart.id)
          : { rackCode: sortedRacks[0]?.code ?? '' };
        return {
          id: `grn_row_${it.partId}_${Date.now()}`,
          isNewPart: !matchPart,
          partId: matchPart?.id,
          partNumber: it.partNumber,
          description: it.description,
          unit: it.unit || matchPart?.unit || 'PCS',
          rackId: rackPick.rackId,
          rackCode: rackPick.rackCode,
          orderedQty: it.orderQty,
          receivedQty: it.orderQty,
          unitRate: matchPart?.unitPrice,
          lineTotal:
            matchPart?.unitPrice !== undefined ? Math.round(it.orderQty * matchPart.unitPrice * 100) / 100 : 0,
        };
      })
    );
    setFormError(null);
    onClearPrefill?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillDraft]);

  const searchMatches = useMemo(() => {
    const q = partSearch.trim();
    if (!q) return [];
    return parts.filter((p) => partMatchesSearchQuery(p, q)).slice(0, 8);
  }, [partSearch, parts]);

  const addExistingPart = (
    part: Part,
    qtyToAdd = 1,
    overrides?: { rackId?: string; rackCode?: string; unitRate?: number }
  ) => {
    setItems((prev) => {
      const idx = prev.findIndex((r) => r.partId === part.id);
      if (idx >= 0) {
        const next = prev.slice();
        const updatedQty = Math.round((next[idx].receivedQty + qtyToAdd) * 1000) / 1000;
        const nextRate =
          overrides?.unitRate !== undefined && Number.isFinite(overrides.unitRate)
            ? overrides.unitRate
            : next[idx].unitRate;
        const nextRackCode = overrides?.rackCode?.trim().toUpperCase() || next[idx].rackCode;
        const nextRackId = overrides?.rackCode ? overrides.rackId : next[idx].rackId;
        next[idx] = {
          ...next[idx],
          rackId: nextRackId,
          rackCode: nextRackCode,
          receivedQty: updatedQty,
          unitRate: nextRate,
          lineTotal:
            nextRate !== undefined
              ? Math.round(updatedQty * (nextRate || 0) * 100) / 100
              : 0,
        };
        return next;
      }
      const rackPick = pickBestRackForPart(part.id);
      const chosenRackCode = overrides?.rackCode?.trim().toUpperCase() || rackPick.rackCode;
      const chosenRackId = overrides?.rackCode ? overrides.rackId : rackPick.rackId;
      const chosenRate =
        overrides?.unitRate !== undefined && Number.isFinite(overrides.unitRate)
          ? overrides.unitRate
          : part.unitPrice;
      return [
        ...prev,
        {
          id: `grn_row_${part.id}_${Date.now()}`,
          isNewPart: false,
          partId: part.id,
          partNumber: part.partNumber,
          description: part.description,
          unit: part.unit || 'PCS',
          rackId: chosenRackId,
          rackCode: chosenRackCode,
          receivedQty: qtyToAdd,
          unitRate: chosenRate,
          lineTotal: chosenRate ? Math.round(qtyToAdd * chosenRate * 100) / 100 : 0,
        },
      ];
    });
    setPartSearch('');
    setFormError(null);
  };

  const handleScanSuccess = (scanned: ScannedBarcodePayload) => {
    const cleanPn = scanned.partNumber.trim().toUpperCase();
    const match = findExactPartForGrn(cleanPn, parts);
    if (match) {
      addExistingPart(match, 1);
      onShowToast?.(
        isHi ? `${match.partNumber} जोड़ा गया` : `Added ${match.partNumber}`,
        'success'
      );
    } else {
      setShowNewPartForm(true);
      autoFilledPnRef.current = '';
      setAutoMatchedPart(null);
      setNewPartNo(cleanPn);
      setNewPartDesc(
        scanned.description || lookupMasterPartDescription(cleanPn, parts) || ''
      );
      setNewPartRackId(sortedRacks[0]?.id ?? '');
      setNewPartRack(sortedRacks[0]?.code ?? '');
      onShowToast?.(
        isHi ? 'नया पार्ट मिला — विवरण जांच कर जोड़ें' : 'New part detected — confirm details to add',
        'info'
      );
    }
    setScannerOpen(false);
  };

  const searchInputHandlers = useBarcodeInputHandlers({
    value: partSearch,
    onValueChange: setPartSearch,
    onParsed: handleScanSuccess,
    mode: 'search',
    language,
  });

  const handleAddNewPartRow = () => {
    const pn = newPartNo.trim().toUpperCase();
    const desc = newPartDesc.trim();
    const qty = Math.round(Number(newPartQty) * 1000) / 1000;
    const rate = newPartRate.trim() !== '' ? Number(newPartRate) : undefined;
    const rackCode = newPartRack.trim().toUpperCase() || sortedRacks[0]?.code || '';
    if (!pn || !desc) {
      setFormError(isHi ? 'पार्ट नंबर और विवरण आवश्यक हैं।' : 'Part number and description are required.');
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      setFormError(isHi ? 'सही प्राप्त मात्रा दर्ज करें।' : 'Enter a valid quantity greater than 0.');
      return;
    }
    const existing = findExactPartForGrn(pn, parts);
    if (existing) {
      addExistingPart(existing, qty, {
        rackId: newPartRackId || undefined,
        rackCode,
        unitRate: rate !== undefined && Number.isFinite(rate) && rate >= 0 ? rate : undefined,
      });
    } else {
      setItems((prev) => [
        ...prev,
        {
          id: `grn_new_${pn}_${Date.now()}`,
          isNewPart: true,
          partNumber: pn,
          description: desc,
          unit: newPartUnit.trim().toUpperCase() || 'PCS',
          rackId: newPartRackId || undefined,
          rackCode,
          receivedQty: qty,
          unitRate: rate !== undefined && Number.isFinite(rate) && rate >= 0 ? rate : undefined,
          lineTotal:
            rate !== undefined && Number.isFinite(rate) && rate >= 0
              ? Math.round(qty * rate * 100) / 100
              : 0,
        },
      ]);
    }
    setNewPartNo('');
    setNewPartDesc('');
    setNewPartRackId('');
    setNewPartRack('');
    setNewPartQty('1');
    setNewPartRate('');
    setAutoMatchedPart(null);
    autoFilledPnRef.current = '';
    setShowNewPartForm(false);
    setFormError(null);
  };

  const scanSingleAttachment = async (
    att: PurchaseReceiptAttachment,
    options?: { overwriteExisting?: boolean }
  ) => {
    const overwrite = Boolean(options?.overwriteExisting);
    setScanningBillIds((prev) => (prev.includes(att.id) ? prev : [...prev, att.id]));
    setScanStatus({
      tone: 'info',
      message: isHi
        ? `"${att.fileName}" से बिल की जानकारी और पार्ट्स पढ़े जा रहे हैं...`
        : `Reading details & parts from "${att.fileName}"...`,
    });

    try {
      const { data, source } = await requestInvoiceExtraction({
        dataUrl: att.dataUrl,
        fileName: att.fileName,
        fileType: att.fileType,
        knownParts: parts,
        onProgress: (label) => {
          setScanStatus({
            tone: 'info',
            message: `${att.fileName}: ${label}`,
          });
        },
      });

      const currentHeader = headerRef.current;
      let filledHeaderFields = 0;

      if ((overwrite || !currentHeader.supplierName.trim()) && data.supplierName) {
        headerRef.current.supplierName = data.supplierName;
        setSupplierName(data.supplierName);
        filledHeaderFields += 1;
      }
      if ((overwrite || !currentHeader.billNumber.trim()) && data.billNumber) {
        headerRef.current.billNumber = data.billNumber;
        setBillNumber(data.billNumber);
        filledHeaderFields += 1;
      }
      if ((overwrite || !billDateTouchedRef.current) && data.billDate) {
        headerRef.current.billDate = data.billDate;
        setBillDate(data.billDate);
        billDateTouchedRef.current = true;
        filledHeaderFields += 1;
      }
      if ((overwrite || !currentHeader.poNumber.trim()) && data.poNumber) {
        headerRef.current.poNumber = data.poNumber;
        setPoNumber(data.poNumber);
        filledHeaderFields += 1;
      }
      if ((overwrite || !currentHeader.orderNumber.trim()) && data.orderNumber) {
        headerRef.current.orderNumber = data.orderNumber;
        setOrderNumber(data.orderNumber);
        filledHeaderFields += 1;
      }

      const { rows, matchedCount, unmatchedCount } = buildGrnItemsFromExtraction(
        data.items,
        parts,
        balances,
        sortedRacks
      );

      if (rows.length > 0) {
        setItems((prev) => [...prev, ...rows]);
        setFormError(null);
      }

      const modeBadge =
        source === 'ai'
          ? 'AI'
          : source === 'local_pdf'
            ? isHi
              ? 'फ्री लोकल PDF'
              : 'Free Local PDF'
            : isHi
              ? 'फ्री लोकल OCR'
              : 'Free Local OCR';

      if (rows.length === 0 && filledHeaderFields === 0) {
        const msg = isHi
          ? `"${att.fileName}" (${modeBadge}) से कोई साफ़ जानकारी नहीं मिली — कृपया हाथ से भरें या साफ़ फोटो लगाएं।`
          : `No clear fields found in "${att.fileName}" (${modeBadge}) — please enter manually or upload a clearer image.`;
        setScanStatus({ tone: 'warning', message: msg });
        onShowToast?.(msg, 'info');
      } else {
        const verifyNote =
          source === 'ai'
            ? ''
            : isHi
              ? ' कृपया नंबर जांच लें।'
              : ' Please double-check values.';
        const msg = isHi
          ? `"${att.fileName}" (${modeBadge}) से ${filledHeaderFields} विवरण और ${rows.length} पार्ट भरे गए (${matchedCount} स्टॉक से मैच${unmatchedCount > 0 ? `, ${unmatchedCount} जांचें/एडिट करें` : ''})।${verifyNote}`
          : `Auto-filled ${filledHeaderFields} detail(s) & ${rows.length} part(s) from "${att.fileName}" (${modeBadge}: ${matchedCount} matched${unmatchedCount > 0 ? `, ${unmatchedCount} to review/edit` : ''}).${verifyNote}`;
        setScanStatus({ tone: 'success', message: msg });
        onShowToast?.(msg, 'success');
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : isHi
            ? 'बिल स्कैन नहीं हो पाया — आप हाथ से विवरण भर सकते हैं।'
            : 'Could not scan invoice automatically — you can fill details manually.';
      setScanStatus({ tone: 'warning', message: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setScanningBillIds((prev) => prev.filter((id) => id !== att.id));
    }
  };

  const handleBillFilesChange = async (fileList: FileList | null) => {
    setUploadError(null);
    if (!fileList || fileList.length === 0) return;

    const remainingSlots = MAX_BILL_ATTACHMENTS - billAttachments.length;
    if (remainingSlots <= 0) {
      setUploadError(
        isHi
          ? `अधिकतम ${MAX_BILL_ATTACHMENTS} बिल फोटो/PDF ही जोड़ सकते हैं।`
          : `Maximum ${MAX_BILL_ATTACHMENTS} bill attachments allowed per receipt.`
      );
      return;
    }

    const files = Array.from(fileList).slice(0, remainingSlots);
    const skippedCount = fileList.length - files.length;

    setUploadingBills(true);
    const added: PurchaseReceiptAttachment[] = [];
    const errors: string[] = [];

    try {
      for (const file of files) {
        try {
          const processed = await processBillAttachment(file);
          added.push({
            id: `bill_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            fileName: processed.billFileName,
            fileType: processed.billFileType,
            dataUrl: processed.billDataUrl,
          });
        } catch (err) {
          errors.push(
            `${file.name}: ${err instanceof Error ? err.message : 'Failed to attach bill file.'}`
          );
        }
      }

      if (added.length > 0) {
        setBillAttachments((prev) => [...prev, ...added]);
      }

      if (skippedCount > 0) {
        errors.push(
          isHi
            ? `लिमिट (${MAX_BILL_ATTACHMENTS}) के कारण ${skippedCount} अतिरिक्त फ़ाइल नहीं जोड़ी गई।`
            : `${skippedCount} extra file(s) skipped due to ${MAX_BILL_ATTACHMENTS}-bill limit.`
        );
      }
      if (errors.length > 0) {
        setUploadError(errors.join(' '));
      }
    } finally {
      setUploadingBills(false);
    }

    // Automatically extract invoice fields & line items sequentially so multi-bill uploads don't race.
    for (const att of added) {
      await scanSingleAttachment(att);
    }
  };

  const handleRowPartNumberChange = (rowId: string, rawValue: string) => {
    const nextPn = rawValue.toUpperCase();
    const trimmed = nextPn.trim();
    const resolved = trimmed
      ? resolveGrnPartAutofill(trimmed, parts, balances, sortedRacks)
      : null;

    setItems((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        if (resolved?.part) {
          const nextRate =
            row.unitRate !== undefined && Number.isFinite(row.unitRate) && row.unitRate > 0
              ? row.unitRate
              : resolved.unitPrice;
          const qty = Number(row.receivedQty) || 0;
          return {
            ...row,
            partNumber: nextPn,
            partId: resolved.part.id,
            isNewPart: false,
            description: resolved.description || row.description,
            unit: resolved.unit || row.unit || 'PCS',
            rackId: resolved.rackId,
            rackCode: resolved.rackCode || row.rackCode,
            unitRate: nextRate,
            lineTotal: nextRate !== undefined ? Math.round(qty * nextRate * 100) / 100 : 0,
          };
        }
        return {
          ...row,
          partNumber: nextPn,
          partId: undefined,
          isNewPart: true,
        };
      })
    );
  };

  const updateRow = (id: string, patch: Partial<PurchaseReceiptItem>) => {
    setItems((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        const qty = Number(next.receivedQty) || 0;
        const rate = next.unitRate !== undefined && Number.isFinite(next.unitRate) ? next.unitRate : 0;
        next.lineTotal = next.unitRate !== undefined ? Math.round(qty * rate * 100) / 100 : 0;
        return next;
      })
    );
  };

  const totals = useMemo(() => {
    let totalQty = 0;
    let totalAmount = 0;
    for (const r of items) {
      const q = Number(r.receivedQty);
      if (Number.isFinite(q) && q > 0) totalQty += q;
      if (Number.isFinite(r.lineTotal) && r.lineTotal > 0) totalAmount += r.lineTotal;
    }
    return {
      totalItems: items.length,
      totalQty: Math.round(totalQty * 1000) / 1000,
      totalAmount: Math.round(totalAmount * 100) / 100,
    };
  }, [items]);

  const handleReceiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const { validItems, error } = validateGrnItems(items);
    if (error) {
      setFormError(error);
      return;
    }
    setSubmitting(true);
    try {
      const receivedDate = getIstDateIso();
      const grnNumber = generateGrnNumber(receipts, receivedDate);
      const refNote = buildGrnReferenceNote({
        grnNumber,
        billNumber,
        supplierName,
        poNumber,
        orderNumber,
      });

      for (const item of validItems) {
        const resolvedRack = resolveRackSelection({
          inputText: item.rackCode,
          selectedRackId: item.rackId,
          racks: sortedRacks,
          allowCreate: true,
        });
        if (!resolvedRack) {
          throw new Error(
            isHi
              ? `पार्ट ${item.partNumber} के लिए सही रैक चुनें या लिखें।`
              : `Please select or enter a valid rack for part ${item.partNumber}.`
          );
        }
        if (item.isNewPart || !item.partId) {
          await onSavePart({
            partNumber: item.partNumber,
            description: item.description,
            barcode: '',
            category: '',
            unit: item.unit || 'PCS',
            partMinStock: 1,
            unitPrice: item.unitRate,
            rackCode: resolvedRack.rackCode,
            openingQuantity: item.receivedQty,
            idempotencyKey: makeIdempotencyKey(`grn_new_${item.partNumber}`),
          });
        } else {
          await onExecuteStockOperation(
            {
              idempotencyKey: makeIdempotencyKey(`grn_in_${item.partId}`),
              operation: 'IN',
              partId: item.partId,
              rackId: resolvedRack.rackId,
              rackCode: resolvedRack.rackCode,
              quantity: item.receivedQty,
              referenceNo: billNumber.trim() || orderNumber.trim() || grnNumber,
              remarks: refNote,
            },
            `GRN Stock IN ${item.partNumber} (+${item.receivedQty})`
          );
        }
      }

      const primaryBill = billAttachments[0];
      const record: PurchaseReceiptRecord = {
        id: `grn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        organizationId,
        grnNumber,
        poNumber: poNumber.trim(),
        orderNumber: orderNumber.trim(),
        supplierName: supplierName.trim(),
        billNumber: billNumber.trim(),
        billDate,
        receivedDate,
        notes: notes.trim(),
        totalItems: validItems.length,
        totalQty: Math.round(validItems.reduce((s, i) => s + i.receivedQty, 0) * 1000) / 1000,
        totalAmount: Math.round(validItems.reduce((s, i) => s + i.lineTotal, 0) * 100) / 100,
        billAttachments: billAttachments.length > 0 ? billAttachments : undefined,
        billFileName: primaryBill?.fileName,
        billFileType: primaryBill?.fileType,
        billDataUrl: primaryBill?.dataUrl,
        items: validItems,
        receivedBy: currentUser.displayName || currentUser.email || 'Staff',
        createdAtIso: new Date().toISOString(),
      };

      const updatedReceipts = await savePurchaseReceipt(record);
      setReceipts(updatedReceipts);
      setItems([]);
      setSupplierName('');
      setBillNumber('');
      setPoNumber('');
      setOrderNumber('');
      setNotes('');
      setBillAttachments([]);
      setScanStatus(null);
      billDateTouchedRef.current = false;

      onShowToast?.(
        isHi
          ? `${grnNumber} सफलतापूर्वक सेव हुआ और स्टॉक अपडेट हो गया!`
          : `${grnNumber} received and stock updated!`,
        'success'
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintGrn = async (receipt: PurchaseReceiptRecord) => {
    const html = buildGrnPrintableHtml(receipt, companyProfile, language);
    const printed = await triggerPrintableIframePrint(html);
    if (!printed) {
      setPreviewReceipt(receipt);
      onShowToast?.(
        isHi
          ? 'सीधा प्रिंट ब्लॉक हुआ — रसीद प्रीव्यू खोल दिया गया है।'
          : 'Direct print was blocked — opened receipt preview.',
        'info'
      );
    }
  };

  const handleDeleteReceipt = async (receiptId: string) => {
    const updated = await deletePurchaseReceipt(organizationId, receiptId);
    setReceipts(updated);
    onShowToast?.(
      isHi ? 'बिल रिकॉर्ड हटाया गया (स्टॉक नहीं बदलेगा)।' : 'Receipt record removed (stock unchanged).',
      'info'
    );
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleReceiveSubmit} className="rs-surface rounded-md p-4 sm:p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-base font-display font-bold text-slate-900 dark:text-slate-100">
              {isHi ? 'नया माल रिसीव करें और बिल अपलोड करें (GRN)' : 'Receive Purchase Order & Upload Bill (GRN)'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isHi
                ? 'पार्ट्स जोड़ें, बिल फोटो/PDF अटैच करें और एक क्लिक में स्टॉक बढ़ाएं।'
                : 'Add received items, attach invoice photo/PDF, and update stock automatically.'}
            </p>
          </div>
          {billAttachments.length > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {billAttachments.length === 1
                ? billAttachments[0].fileName
                : isHi
                  ? `${billAttachments.length} बिल जुड़े`
                  : `${billAttachments.length} Bills Attached`}
            </span>
          )}
        </div>

        {/* Bill & Supplier Metadata */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'सप्लायर / कंपनी का नाम' : 'Supplier / Vendor Name'}
            </label>
            <input
              type="text"
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder={isHi ? 'सप्लायर नाम' : 'Supplier name'}
              className="rs-input w-full h-9 px-3 rounded-md text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'बिल / इनवॉइस नंबर' : 'Bill / Invoice No.'}
            </label>
            <input
              type="text"
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
              placeholder="INV-2026-001"
              className="rs-input w-full h-9 px-3 rounded-md text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'बिल की तारीख' : 'Bill Date'}
            </label>
            <input
              type="date"
              value={billDate}
              onChange={(e) => {
                billDateTouchedRef.current = true;
                setBillDate(e.target.value);
              }}
              className="rs-input w-full h-9 px-3 rounded-md text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'PO नंबर (वैकल्पिक)' : 'PO Number (Optional)'}
            </label>
            <input
              type="text"
              value={poNumber}
              onChange={(e) => setPoNumber(e.target.value)}
              placeholder="PO-..."
              className="rs-input w-full h-9 px-3 rounded-md text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'ऑर्डर नंबर (वैकल्पिक)' : 'Order Number (Optional)'}
            </label>
            <input
              type="text"
              value={orderNumber}
              onChange={(e) => setOrderNumber(e.target.value)}
              placeholder="ORD-..."
              className="rs-input w-full h-9 px-3 rounded-md text-sm font-mono"
            />
          </div>
        </div>

        {/* Multi-Bill Upload + Notes Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi
                ? 'बिल फोटो / PDF अपलोड करें (एक से ज़्यादा जोड़ सकते हैं)'
                : 'Upload Bill Photos / PDFs (Multiple Allowed)'}
            </label>
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => {
                  void handleBillFilesChange(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={uploadingBills || billAttachments.length >= MAX_BILL_ATTACHMENTS}
                onClick={() => fileInputRef.current?.click()}
                className="rs-btn-secondary h-9 px-3.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>
                  {uploadingBills
                    ? isHi
                      ? 'जोड़ा जा रहा है...'
                      : 'Adding...'
                    : billAttachments.length > 0
                      ? isHi
                        ? `+ और बिल जोड़ें (${billAttachments.length}/${MAX_BILL_ATTACHMENTS})`
                        : `+ Add More Bills (${billAttachments.length}/${MAX_BILL_ATTACHMENTS})`
                      : isHi
                        ? 'बिल चुनें (फोटो/PDF)'
                        : 'Upload Bills (Photo/PDF)'}
                </span>
              </button>
              {billAttachments.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setBillAttachments([]);
                    setUploadError(null);
                    setScanStatus(null);
                  }}
                  className="h-9 px-2.5 rounded-md text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>{isHi ? 'सभी हटाएं' : 'Clear All'}</span>
                </button>
              )}
            </div>
            {billAttachments.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {billAttachments.map((att, idx) => {
                  const isScanning = scanningBillIds.includes(att.id);
                  return (
                    <div
                      key={att.id}
                      className="group relative flex items-center gap-2 pl-1.5 pr-1.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 max-w-full"
                    >
                      {att.fileType === 'image' ? (
                        <img
                          src={att.dataUrl}
                          alt={att.fileName}
                          className="w-8 h-8 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
                          <FileText className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                        </div>
                      )}
                      <div className="min-w-0 max-w-[130px]">
                        <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                          #{idx + 1} · {att.fileName}
                        </p>
                        <p className="text-[10px] uppercase font-mono text-slate-500 dark:text-slate-400">
                          {isScanning
                            ? isHi
                              ? 'स्कैन जारी...'
                              : 'Scanning...'
                            : att.fileType === 'pdf'
                              ? 'PDF'
                              : isHi
                                ? 'फोटो'
                                : 'Photo'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isScanning}
                        onClick={() => void scanSingleAttachment(att, { overwriteExisting: true })}
                        title={
                          isHi
                            ? 'इस बिल को दोबारा स्कैन करके भरें'
                            : 'Re-scan this bill to auto-fill'
                        }
                        aria-label={`${isHi ? 'स्कैन करें' : 'Scan'} ${att.fileName}`}
                        className="p-1 rounded text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 disabled:opacity-50 shrink-0"
                      >
                        {isScanning ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBillAttachments((prev) => prev.filter((item) => item.id !== att.id))
                        }
                        aria-label={`${isHi ? 'हटाएं' : 'Remove'} ${att.fileName}`}
                        className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {scanStatus && (
              <div
                className={`mt-2 px-2.5 py-2 rounded-md border text-[11px] flex items-start gap-2 ${
                  scanStatus.tone === 'info'
                    ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200'
                    : scanStatus.tone === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                      : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                }`}
              >
                {scanStatus.tone === 'info' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 mt-0.5" />
                ) : scanStatus.tone === 'success' ? (
                  <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <span>{scanStatus.message}</span>
              </div>
            )}
            {uploadError && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{uploadError}</p>
            )}
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {isHi
                ? `बिल फोटो/PDF अपलोड करते ही सप्लायर, बिल नं., तारीख, PO, ऑर्डर नं. और पार्ट्स अपने आप भर जाते हैं। गलत डिटेक्ट होने पर नीचे से एडिट कर सकते हैं (अधिकतम ${MAX_BILL_ATTACHMENTS} बिल)।`
                : `Uploading a bill auto-fills supplier, invoice no., date, PO, order no., and parts. You can edit any field or part number below (up to ${MAX_BILL_ATTACHMENTS} bills).`}
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isHi ? 'नोट / टिप्पणी' : 'Notes / Remarks'}
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={isHi ? 'ट्रांसपोर्ट / डिलीवरी नोट' : 'Transport or delivery remarks'}
              className="rs-input w-full h-9 px-3 rounded-md text-sm"
            />
          </div>
        </div>

        {/* Add Part Search / Barcode Scan / New Part */}
        <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={partSearch}
                onChange={searchInputHandlers.onChange}
                onKeyDown={(e) => {
                  searchInputHandlers.onKeyDown(e);
                  if (e.key === 'Enter' && !e.defaultPrevented && partSearch.trim()) {
                    const exact = findExactPartForGrn(partSearch, parts);
                    if (exact) {
                      e.preventDefault();
                      addExistingPart(exact, 1);
                      onShowToast?.(
                        isHi ? `${exact.partNumber} जोड़ा गया` : `Added ${exact.partNumber}`,
                        'success'
                      );
                    }
                  }
                }}
                onPaste={searchInputHandlers.onPaste}
                placeholder={
                  isHi
                    ? 'पार्ट नंबर या नाम से खोजें / बारकोड स्कैन करें...'
                    : 'Search existing part by number/name or scan barcode...'
                }
                className="rs-input w-full h-10 pl-9 pr-3 rounded-md text-sm"
              />
              {searchMatches.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 bg-white dark:bg-[#111827] border border-slate-300 dark:border-slate-700 rounded-md shadow-lg max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {searchMatches.map((p) => {
                    const rackPick = pickBestRackForPart(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addExistingPart(p, 1)}
                        className="w-full px-3 py-2 text-left hover:bg-blue-50 dark:hover:bg-blue-950/50 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex items-center flex-wrap gap-x-2 gap-y-0.5">
                          <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {p.partNumber}
                          </span>
                          {rackPick.rackCode && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-semibold text-slate-700 dark:text-slate-300">
                              {rackPick.rackCode}
                            </span>
                          )}
                          <span className="text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                            {p.description}
                          </span>
                        </div>
                        <Plus className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="rs-btn-secondary h-10 px-3.5 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <span>{t('scanBarcode')}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowNewPartForm((prev) => !prev)}
              className="rs-btn-secondary h-10 px-3.5 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <PackagePlus className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              <span>{isHi ? '+ नया पार्ट' : '+ New Part'}</span>
            </button>
          </div>

          {showNewPartForm && (
            <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/60 border border-slate-300 dark:border-slate-700 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{isHi ? 'पार्ट नंबर *' : 'Part No. *'}</label>
                  <input
                    type="text"
                    value={newPartNo}
                    onChange={(e) => applyPartNoAutofill(e.target.value)}
                    placeholder={isHi ? 'पार्ट नंबर डालें' : 'Enter part no.'}
                    className="rs-input w-full h-9 px-2.5 rounded-md text-xs font-mono uppercase"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold mb-1">{isHi ? 'विवरण *' : 'Description *'}</label>
                  <input
                    type="text"
                    value={newPartDesc}
                    onChange={(e) => setNewPartDesc(e.target.value)}
                    placeholder={isHi ? 'अपने आप भरेगा या लिखें' : 'Auto-fills or enter'}
                    className="rs-input w-full h-9 px-2.5 rounded-md text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{isHi ? 'रैक *' : 'Rack *'}</label>
                  <RackComboInput
                    t={t}
                    racks={sortedRacks}
                    selectedRackId={newPartRackId}
                    rackText={newPartRack}
                    onChange={({ rackId, rackText }) => {
                      setNewPartRackId(rackId);
                      setNewPartRack(rackText);
                    }}
                    placeholder="A1"
                    allowCreate
                    minHeightClass="min-h-[36px]"
                    ariaLabel={isHi ? 'रैक' : 'Rack'}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="block text-[11px] font-semibold mb-1">{isHi ? 'मात्रा' : 'Qty'}</label>
                    <input
                      type="number"
                      min="0.001"
                      step="any"
                      value={newPartQty}
                      onChange={(e) => setNewPartQty(e.target.value)}
                      className="rs-input w-full h-9 px-2 rounded-md text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold mb-1">{isHi ? 'दर (₹)' : 'Rate (₹)'}</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={newPartRate}
                      onChange={(e) => setNewPartRate(e.target.value)}
                      className="rs-input w-full h-9 px-2 rounded-md text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddNewPartRow}
                    className="rs-btn-primary h-9 px-3 rounded-md text-xs font-semibold flex-1"
                  >
                    {isHi ? 'जोड़ें' : 'Add'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowNewPartForm(false);
                      setAutoMatchedPart(null);
                      autoFilledPnRef.current = '';
                    }}
                    className="rs-btn-secondary h-9 w-9 rounded-md flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {autoMatchedPart && (
                <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {isHi
                      ? `${autoMatchedPart.partNumber} स्टॉक में मिला — विवरण और लोकेशन${autoMatchedPart.rackCode ? ` (${autoMatchedPart.rackCode})` : ''} अपने आप भर गए।`
                      : `Matched ${autoMatchedPart.partNumber} in stock — description & location${autoMatchedPart.rackCode ? ` (${autoMatchedPart.rackCode})` : ''} auto-filled.`}
                  </span>
                </p>
              )}
            </div>
          )}
        </div>

        {/* Received Line Items Table */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
          {items.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {isHi
                ? 'अभी कोई पार्ट नहीं जोड़ा गया है। ऊपर से खोजें, स्कैन करें या PO ड्राफ्ट से "Receive Stock" दबाएं।'
                : 'No items added yet. Search/scan above, add a new part, or click "Receive Stock" on any saved PO draft.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="rs-table-head text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 px-3">{isHi ? 'पार्ट' : 'Part'}</th>
                    <th className="py-2.5 px-3 min-w-[140px]">{isHi ? 'रैक' : 'Target Rack'}</th>
                    <th className="py-2.5 px-3 text-right w-24">{isHi ? 'प्राप्त मात्रा' : 'Qty'}</th>
                    <th className="py-2.5 px-3 text-right w-28">{isHi ? 'खरीद दर (₹)' : 'Rate (₹)'}</th>
                    <th className="py-2.5 px-3 text-right w-28">{isHi ? 'राशि' : 'Amount'}</th>
                    <th className="py-2.5 px-2 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {items.map((row) => (
                    <tr key={row.id} className="rs-table-row">
                      <td className="py-2 px-3 min-w-[200px]">
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={row.partNumber}
                              onChange={(e) => handleRowPartNumberChange(row.id, e.target.value)}
                              placeholder={isHi ? 'पार्ट नंबर' : 'Part No.'}
                              aria-label={isHi ? 'पार्ट नंबर' : 'Part Number'}
                              className="rs-input h-7 px-2 rounded text-xs font-mono font-bold uppercase w-full min-w-[125px]"
                            />
                            {row.isNewPart ? (
                              <span
                                title={
                                  isHi
                                    ? 'स्टॉक में नहीं मिला — नया पार्ट बनेगा या पार्ट नंबर सुधारें'
                                    : 'Not matched in stock — will create new part or fix part no.'
                                }
                                className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-[10px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap shrink-0"
                              >
                                {isHi ? 'नया/जांचें' : 'NEW'}
                              </span>
                            ) : (
                              <CheckCircle2
                                className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                                aria-label={isHi ? 'स्टॉक से मैच' : 'Matched in stock'}
                              />
                            )}
                          </div>
                          <input
                            type="text"
                            value={row.description}
                            onChange={(e) => updateRow(row.id, { description: e.target.value })}
                            placeholder={isHi ? 'विवरण लिखें' : 'Description'}
                            aria-label={isHi ? 'विवरण' : 'Description'}
                            className="rs-input h-7 px-2 rounded text-[11px] text-slate-700 dark:text-slate-200 w-full min-w-[160px]"
                          />
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <RackComboInput
                          t={t}
                          racks={sortedRacks}
                          selectedRackId={row.rackId ?? ''}
                          rackText={row.rackCode}
                          onChange={({ rackId, rackText }) =>
                            updateRow(row.id, { rackId: rackId || undefined, rackCode: rackText })
                          }
                          placeholder="A1"
                          allowCreate
                          minHeightClass="min-h-[34px]"
                          ariaLabel={`${isHi ? 'रैक' : 'Target Rack'} ${row.partNumber}`}
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={row.receivedQty}
                          onChange={(e) =>
                            updateRow(row.id, { receivedQty: Number(e.target.value) })
                          }
                          className="rs-input w-20 h-8 px-2 rounded-md text-right font-mono text-xs"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={row.unitRate ?? ''}
                          onChange={(e) =>
                            updateRow(row.id, {
                              unitRate:
                                e.target.value.trim() === '' ? undefined : Number(e.target.value),
                            })
                          }
                          placeholder="0"
                          className="rs-input w-24 h-8 px-2 rounded-md text-right font-mono text-xs"
                        />
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-semibold tabular-nums">
                        {row.lineTotal > 0 ? `₹${row.lineTotal.toFixed(2)}` : '—'}
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => setItems((prev) => prev.filter((x) => x.id !== row.id))}
                          className="p-1 rounded text-slate-400 hover:text-rose-600"
                          aria-label={t('delete')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {formError && (
          <div className="p-3 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {formError}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
            {isHi ? 'कुल आइटम:' : 'Items:'} <strong>{totals.totalItems}</strong> ·{' '}
            {isHi ? 'कुल मात्रा:' : 'Total Qty:'} <strong>{totals.totalQty}</strong>
            {totals.totalAmount > 0 && (
              <>
                {' '}
                · {isHi ? 'कुल बिल:' : 'Total:'}{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  ₹{totals.totalAmount.toFixed(2)}
                </strong>
              </>
            )}
          </div>

          <button
            type="submit"
            disabled={!canOperate || submitting || items.length === 0}
            className="rs-btn-primary h-10 px-5 rounded-md text-xs sm:text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {submitting
                ? t('saving')
                : isHi
                  ? 'स्टॉक अपडेट करें और बिल सेव करें'
                  : 'Receive Stock & Save Bill'}
            </span>
          </button>
        </div>
      </form>

      {/* Received Purchase Bills / GRN History */}
      <section className="rs-surface rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-display font-bold text-slate-900 dark:text-slate-100">
            {isHi ? 'रिसीव किए गए बिल / GRN इतिहास' : 'Received Purchase Bills / GRN History'}
          </h3>
          <span className="font-mono text-xs text-slate-500">{receipts.length}</span>
        </div>

        {receipts.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 dark:text-slate-400">
            {isHi ? 'अभी कोई रिसीव बिल सेव नहीं है।' : 'No received purchase bills yet.'}
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {receipts.map((rec) => {
              const recAttachments = getReceiptAttachments(rec);
              return (
              <li
                key={rec.id}
                className="rs-table-row px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-blue-700 dark:text-blue-400">
                      {rec.grnNumber}
                    </span>
                    <span className="font-mono text-slate-500">{rec.receivedDate}</span>
                    {rec.billNumber && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                        Bill #{rec.billNumber}
                      </span>
                    )}
                    {rec.poNumber && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                        PO {rec.poNumber}
                      </span>
                    )}
                    {rec.orderNumber && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-mono text-[11px]">
                        Order {rec.orderNumber}
                      </span>
                    )}
                    {recAttachments.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                        <FileText className="w-3 h-3" />
                        {recAttachments.length === 1
                          ? recAttachments[0].fileType === 'pdf'
                            ? 'PDF'
                            : isHi
                              ? 'फोटो'
                              : 'Photo'
                          : isHi
                            ? `${recAttachments.length} बिल`
                            : `${recAttachments.length} Bills`}
                      </span>
                    )}
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 truncate">
                    {rec.supplierName ? `${rec.supplierName} · ` : ''}
                    {rec.totalItems} {t('poPartsWord')} · {rec.totalQty} {t('poUnitsWord')}
                    {rec.totalAmount > 0 ? ` · ₹${rec.totalAmount.toFixed(2)}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPreviewReceipt(rec)}
                    className="rs-btn-secondary h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{isHi ? 'देखें' : 'View'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePrintGrn(rec)}
                    className="rs-btn-secondary h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{isHi ? 'प्रिंट' : 'Print'}</span>
                  </button>
                  {canOperate && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteReceipt(rec.id)}
                      className="h-8 w-8 rounded-md flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      aria-label={t('delete')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Receipt / Bill Attachment Preview Modal */}
      {previewReceipt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewReceipt(null);
          }}
        >
          <div className="rs-surface w-full max-w-3xl rounded-md overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <h3 className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                  {previewReceipt.grnNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {[
                    previewReceipt.supplierName,
                    previewReceipt.billNumber ? `Bill #${previewReceipt.billNumber}` : '',
                    previewReceipt.poNumber ? `PO ${previewReceipt.poNumber}` : '',
                    previewReceipt.orderNumber ? `Order ${previewReceipt.orderNumber}` : '',
                    previewReceipt.billDate,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewReceipt(null)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto space-y-4">
              {previewAttachments.length > 0 && (() => {
                const safeIdx = Math.min(activePreviewIdx, previewAttachments.length - 1);
                const activeAtt = previewAttachments[safeIdx];
                const activeBlobUrl = previewBlobUrls[activeAtt.id];
                return (
                <div className="border border-slate-200 dark:border-slate-700 rounded-md overflow-hidden bg-slate-50 dark:bg-slate-900">
                  {previewAttachments.length > 1 && (
                    <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/70 flex flex-wrap items-center gap-1.5">
                      {previewAttachments.map((att, idx) => (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => setActivePreviewIdx(idx)}
                          className={`px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                            idx === safeIdx
                              ? 'bg-blue-700 text-white'
                              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`}
                        >
                          <FileText className="w-3 h-3 shrink-0" />
                          <span className="truncate max-w-[140px]">
                            {isHi ? `बिल ${idx + 1}` : `Bill ${idx + 1}`}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 truncate">
                      <FileText className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
                      <span className="truncate">
                        {activeAtt.fileName ||
                          (activeAtt.fileType === 'pdf' ? 'bill.pdf' : 'bill.jpg')}
                      </span>
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {activeBlobUrl && (
                        <a
                          href={activeBlobUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rs-btn-secondary h-7 px-2.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{isHi ? 'अलग खोलें' : 'Open'}</span>
                        </a>
                      )}
                      <a
                        href={activeBlobUrl || activeAtt.dataUrl}
                        download={
                          activeAtt.fileName ||
                          `${previewReceipt.grnNumber}_${safeIdx + 1}.${activeAtt.fileType === 'pdf' ? 'pdf' : 'jpg'}`
                        }
                        className="rs-btn-primary h-7 px-2.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span>{isHi ? 'डाउनलोड' : 'Download'}</span>
                      </a>
                    </div>
                  </div>
                  {activeAtt.fileType === 'pdf' ? (
                    activeBlobUrl ? (
                      <>
                        <iframe
                          title={activeAtt.fileName || 'Bill PDF'}
                          src={activeBlobUrl}
                          className="w-full h-[380px] border-0 bg-white"
                        />
                        <p className="px-3 py-1.5 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-700">
                          {isHi
                            ? 'अगर मोबाइल या ब्राउज़र में PDF न दिखे तो ऊपर "अलग खोलें" या "डाउनलोड" बटन दबाएं।'
                            : 'If your browser or mobile viewer does not show the PDF inline, use Open or Download above.'}
                        </p>
                      </>
                    ) : (
                      <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        {isHi
                          ? 'PDF तैयार करने में समस्या आई — ऊपर "डाउनलोड" से खोलें।'
                          : 'Could not render inline preview — use Download above to view this PDF.'}
                      </div>
                    )
                  ) : (
                    <img
                      src={activeBlobUrl || activeAtt.dataUrl}
                      alt={activeAtt.fileName || 'Bill photo'}
                      className="w-full max-h-[420px] object-contain"
                    />
                  )}
                </div>
                );
              })()}
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="rs-table-head text-[11px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                    <th className="py-2 px-2.5">{isHi ? 'पार्ट नंबर' : 'Part No.'}</th>
                    <th className="py-2 px-2.5">{isHi ? 'विवरण' : 'Description'}</th>
                    <th className="py-2 px-2.5">{isHi ? 'रैक' : 'Rack'}</th>
                    <th className="py-2 px-2.5 text-right">{isHi ? 'मात्रा' : 'Qty'}</th>
                    <th className="py-2 px-2.5 text-right">{isHi ? 'राशि' : 'Amount'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {previewReceipt.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 px-2.5 font-mono font-semibold">{it.partNumber}</td>
                      <td className="py-2 px-2.5">{it.description}</td>
                      <td className="py-2 px-2.5 font-mono">{it.rackCode}</td>
                      <td className="py-2 px-2.5 text-right font-mono">{it.receivedQty}</td>
                      <td className="py-2 px-2.5 text-right font-mono">
                        {it.lineTotal > 0 ? `₹${it.lineTotal.toFixed(2)}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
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
