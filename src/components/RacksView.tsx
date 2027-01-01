import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Boxes,
  Camera,
  LayoutGrid,
  List,
  Minus,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TranslationKey } from '../i18n/translations.ts';
import { lookupMasterPartDescription } from '../lib/barcodeParser.ts';
import { useBarcodeInputHandlers, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import { computeStockStatus, makeIdempotencyKey } from '../lib/inventoryService.ts';
import { formatAlternatePartNos, partMatchesSearchQuery } from '../lib/partLinkingUtils.ts';
import { findBestStockedRackForPart } from '../lib/rackSelectionUtils.ts';
import type { Language, Part, Rack, StockBalance, StockStatus } from '../types/rackstock.ts';
import { BarcodeScannerModal, type ScannedBarcodePayload } from './BarcodeScannerModal.tsx';
import { BulkRackScanModal } from './BulkRackScanModal.tsx';
import { RS_EASE, StaggerGroup, StaggerItem } from './MotionPrimitives.tsx';

interface RacksViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  canOperate: boolean;
  isAdmin: boolean;
  saving: boolean;
  openAddRequest?: number;
  focusedRackRequest?: { rackId: string; nonce: number } | null;
  onSaveRack: (input: {
    id?: string;
    code: string;
    name: string;
    zone: string;
    notes: string;
    active: boolean;
  }) => Promise<void>;
  onDeleteRack: (rack: Rack) => void;
  onSavePart: (input: {
    id?: string;
    partNumber: string;
    description: string;
    barcode: string;
    category: string;
    unit: string;
    partMinStock: number;
    unitPrice?: number;
    lastIssuedDate?: string;
    supersededBy?: string;
    replacesPartNo?: string;
    alternatePartNos?: string[] | string;
    compatibleModels?: string;
    rackId?: string;
    rackCode?: string;
    openingQuantity?: number;
    stockAdjustDirection?: 'IN' | 'OUT';
    rackMinStock?: number;
    idempotencyKey?: string;
  }) => Promise<void>;
  onDeleteBalance: (balance: StockBalance) => void;
  onUpdateRackMin: (balance: StockBalance, minStock: number) => Promise<void>;
  onJumpOperation: (op: 'IN' | 'OUT' | 'TRANSFER', partId: string, rackId?: string) => void;
}

export function RacksView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  canOperate,
  isAdmin,
  saving,
  openAddRequest = 0,
  focusedRackRequest = null,
  onSaveRack,
  onDeleteRack,
  onSavePart,
  onDeleteBalance,
  onUpdateRackMin,
  onJumpOperation,
}: RacksViewProps) {
  // Selected Rack Workspace state (null = All Racks grid)
  const [selectedRackId, setSelectedRackId] = useState<string | null>(
    focusedRackRequest?.rackId ?? null
  );
  const [rackListSearch, setRackListSearch] = useState('');
  const [rackPartsSearch, setRackPartsSearch] = useState('');
  const [rackStatusFilter, setRackStatusFilter] = useState<'all' | StockStatus>('all');
  const [rackDisplayMode, setRackDisplayMode] = useState<'cards' | 'map'>(() => {
    try {
      return window.localStorage.getItem('rackstock_rack_view_mode') === 'map' ? 'map' : 'cards';
    } catch {
      return 'cards';
    }
  });
  const toggleRackDisplayMode = (mode: 'cards' | 'map') => {
    setRackDisplayMode(mode);
    try {
      window.localStorage.setItem('rackstock_rack_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };
  const deferredRackListSearch = useDeferredValue(rackListSearch);
  const deferredRackPartsSearch = useDeferredValue(rackPartsSearch);

  // Add / Rename Rack Modal
  const [rackModalOpen, setRackModalOpen] = useState(false);
  const [editingRack, setEditingRack] = useState<Rack | null>(null);
  const [rackCode, setRackCode] = useState('');
  const [rackName, setRackName] = useState('');
  const [rackZone, setRackZone] = useState('');
  const [rackNotes, setRackNotes] = useState('');
  const [rackActive, setRackActive] = useState(true);
  const [rackFormError, setRackFormError] = useState<string | null>(null);

  // Add / Edit Part inside Selected Rack Modal
  const [partModalOpen, setPartModalOpen] = useState(false);
  const [partModalMode, setPartModalMode] = useState<'add' | 'edit'>('add');
  const [editingPart, setEditingPart] = useState<Part | null>(null);
  const [editingBalance, setEditingBalance] = useState<StockBalance | null>(null);
  const [targetRack, setTargetRack] = useState<Rack | null>(null);
  const [catalogPickQuery, setCatalogPickQuery] = useState('');
  const [partNumber, setPartNumber] = useState('');
  const [description, setDescription] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState('');
  const [unit, setUnit] = useState('PCS');
  const [partMinStock, setPartMinStock] = useState('1');
  const [unitPriceText, setUnitPriceText] = useState('');
  const [lastIssuedDate, setLastIssuedDate] = useState('');
  const [supersededBy, setSupersededBy] = useState('');
  const [replacesPartNo, setReplacesPartNo] = useState('');
  const [alternatePartNosText, setAlternatePartNosText] = useState('');
  const [compatibleModels, setCompatibleModels] = useState('');
  const [openingQuantity, setOpeningQuantity] = useState('1');
  const [stockAdjustDirection, setStockAdjustDirection] = useState<'IN' | 'OUT'>('IN');
  const [rackMinStock, setRackMinStock] = useState('1');
  const [submitKey, setSubmitKey] = useState(() => makeIdempotencyKey('rackpart'));
  const [partFormError, setPartFormError] = useState<string | null>(null);
  const [partScannerOpen, setPartScannerOpen] = useState(false);
  const [bulkScanOpen, setBulkScanOpen] = useState(false);
  const lastAutoDetectedPartIdRef = useRef<string | null>(null);
  const userEditedPartMinRef = useRef(false);
  const userEditedRackMinRef = useRef(false);

  // Edit Rack Minimum Stock Modal
  const [editingBalMin, setEditingBalMin] = useState<StockBalance | null>(null);
  const [rackMinInput, setRackMinInput] = useState('0');

  useEffect(() => {
    if (focusedRackRequest?.rackId) {
      setSelectedRackId(focusedRackRequest.rackId);
      setRackPartsSearch('');
      setRackStatusFilter('all');
    }
  }, [focusedRackRequest]);

  useEffect(() => {
    if (!canOperate || openAddRequest <= 0) return;
    setEditingRack(null);
    setRackCode('');
    setRackName('');
    setRackZone('');
    setRackNotes('');
    setRackActive(true);
    setRackFormError(null);
    setRackModalOpen(true);
  }, [openAddRequest, canOperate]);

  const partMap = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);

  const balancesByRackId = useMemo(() => {
    const map = new Map<string, StockBalance[]>();
    for (const b of balances) {
      const list = map.get(b.rackId);
      if (list) list.push(b);
      else map.set(b.rackId, [b]);
    }
    return map;
  }, [balances]);

  const selectedRack = useMemo(
    () => (selectedRackId ? racks.find((r) => r.id === selectedRackId) ?? null : null),
    [racks, selectedRackId]
  );

  // Filtered rack list for grid view
  const filteredRacks = useMemo(() => {
    const q = deferredRackListSearch.trim().toLowerCase();
    const list = !q
      ? [...racks]
      : racks.filter(
          (r) =>
            r.code.toLowerCase().includes(q) ||
            r.name.toLowerCase().includes(q) ||
            r.zone.toLowerCase().includes(q) ||
            r.notes.toLowerCase().includes(q)
        );
    return list.sort((a, b) =>
      a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [racks, deferredRackListSearch]);

  // Balances inside currently selected rack
  const selectedRackAllBalances = useMemo(() => {
    if (!selectedRack) return [];
    return (balancesByRackId.get(selectedRack.id) ?? []).slice().sort((a, b) =>
      a.partNumber.localeCompare(b.partNumber, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [selectedRack, balancesByRackId]);

  const selectedRackStats = useMemo(() => {
    let totalUnits = 0;
    let lowOrOutCount = 0;
    for (const b of selectedRackAllBalances) {
      totalUnits += b.currentBalance;
      const part = partMap.get(b.partId);
      const effMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
      if (computeStockStatus(b.currentBalance, effMin) !== 'in_stock') {
        lowOrOutCount += 1;
      }
    }
    return {
      distinctParts: selectedRackAllBalances.length,
      totalUnits,
      lowOrOutCount,
    };
  }, [selectedRackAllBalances, partMap]);

  const filteredSelectedRackBalances = useMemo(() => {
    const q = deferredRackPartsSearch.trim();
    return selectedRackAllBalances.filter((b) => {
      const part = partMap.get(b.partId);
      const effMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
      const st = computeStockStatus(b.currentBalance, effMin);
      if (rackStatusFilter !== 'all' && st !== rackStatusFilter) return false;
      if (q) {
        if (part) {
          if (!partMatchesSearchQuery(part, q, [b])) return false;
        } else {
          const ql = q.toLowerCase();
          const hit =
            b.partNumber.toLowerCase().includes(ql) ||
            b.partDescription.toLowerCase().includes(ql) ||
            b.barcode.toLowerCase().includes(ql);
          if (!hit) return false;
        }
      }
      return true;
    });
  }, [selectedRackAllBalances, partMap, rackStatusFilter, deferredRackPartsSearch]);

  // Auto-detect existing catalog part in Add Part to Rack modal
  const matchedExistingPart = useMemo(() => {
    if (partModalMode !== 'add') return null;
    const cleaned = partNumber.trim().toUpperCase();
    if (!cleaned) return null;
    return parts.find((p) => p.partNumber.trim().toUpperCase() === cleaned) ?? null;
  }, [partModalMode, partNumber, parts]);

  const matchedExistingRackBreakdown = useMemo(
    () =>
      matchedExistingPart
        ? findBestStockedRackForPart(matchedExistingPart.id, balances, racks)
        : null,
    [matchedExistingPart, balances, racks]
  );

  // Quick-pick existing catalog parts when typing in quick-pick box
  const quickPickResults = useMemo(() => {
    const q = catalogPickQuery.trim();
    if (!q || partModalMode !== 'add') return [];
    const results: Part[] = [];
    for (const p of parts) {
      if (partMatchesSearchQuery(p, q)) {
        results.push(p);
        if (results.length >= 6) break;
      }
    }
    return results;
  }, [catalogPickQuery, parts, partModalMode]);

  const activeTargetPart =
    partModalMode === 'edit' ? editingPart : matchedExistingPart;

  const currentTargetRackBalance = useMemo(() => {
    if (!targetRack) return null;
    if (partModalMode === 'edit' && editingBalance) return editingBalance;
    if (!activeTargetPart) return null;
    return (
      balances.find(
        (b) => b.partId === activeTargetPart.id && b.rackId === targetRack.id
      ) ?? null
    );
  }, [targetRack, partModalMode, editingBalance, activeTargetPart, balances]);

  // Pre-fill existing part fields when matched by typing or scanning
  useEffect(() => {
    if (partModalMode !== 'add' || !partModalOpen) return;
    if (!matchedExistingPart) {
      if (lastAutoDetectedPartIdRef.current !== null) {
        lastAutoDetectedPartIdRef.current = null;
        if (!userEditedPartMinRef.current) {
          setPartMinStock('1');
        }
        if (!userEditedRackMinRef.current) {
          setRackMinStock('1');
        }
      }
      setStockAdjustDirection('IN');
      return;
    }
    if (lastAutoDetectedPartIdRef.current === matchedExistingPart.id) {
      return;
    }
    lastAutoDetectedPartIdRef.current = matchedExistingPart.id;
    setStockAdjustDirection('IN');
    if (!userEditedPartMinRef.current) {
      setPartMinStock(String(matchedExistingPart.partMinStock));
    }
    if (!userEditedRackMinRef.current) {
      setRackMinStock(
        currentTargetRackBalance ? String(currentTargetRackBalance.rackMinStock) : '1'
      );
    }
  }, [partModalMode, partModalOpen, matchedExistingPart, currentTargetRackBalance]);

  useEffect(() => {
    if (partModalMode !== 'add' || !matchedExistingPart) return;
    if (!description.trim()) setDescription(matchedExistingPart.description);
    if (!barcode.trim() && matchedExistingPart.barcode) setBarcode(matchedExistingPart.barcode);
    if (!category.trim() && matchedExistingPart.category) {
      setCategory(matchedExistingPart.category);
    }
    if (unit === 'PCS' && matchedExistingPart.unit) setUnit(matchedExistingPart.unit);
    if (!supersededBy.trim() && matchedExistingPart.supersededBy) {
      setSupersededBy(matchedExistingPart.supersededBy);
    }
    if (!replacesPartNo.trim() && matchedExistingPart.replacesPartNo) {
      setReplacesPartNo(matchedExistingPart.replacesPartNo);
    }
    if (!alternatePartNosText.trim() && matchedExistingPart.alternatePartNos?.length) {
      setAlternatePartNosText(formatAlternatePartNos(matchedExistingPart.alternatePartNos));
    }
    if (!compatibleModels.trim() && matchedExistingPart.compatibleModels) {
      setCompatibleModels(matchedExistingPart.compatibleModels);
    }
    if (
      !unitPriceText.trim() &&
      (matchedExistingPart.unitPrice ?? matchedExistingPart.sellingRate)
    ) {
      setUnitPriceText(
        String(matchedExistingPart.unitPrice ?? matchedExistingPart.sellingRate)
      );
    }
    if (!lastIssuedDate.trim() && matchedExistingPart.lastIssuedDate) {
      setLastIssuedDate(matchedExistingPart.lastIssuedDate);
    }
  }, [
    partModalMode,
    matchedExistingPart,
    description,
    barcode,
    category,
    unit,
    supersededBy,
    replacesPartNo,
    alternatePartNosText,
    compatibleModels,
    unitPriceText,
    lastIssuedDate,
  ]);

  const applyCatalogPartSelection = (p: Part) => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = false;
    userEditedRackMinRef.current = false;
    setPartNumber(p.partNumber);
    setDescription(p.description);
    setBarcode(p.barcode);
    setCategory(p.category);
    setUnit(p.unit || 'PCS');
    setPartMinStock(String(p.partMinStock));
    setUnitPriceText(
      p.unitPrice !== undefined && p.unitPrice > 0
        ? String(p.unitPrice)
        : p.sellingRate !== undefined && p.sellingRate > 0
          ? String(p.sellingRate)
          : ''
    );
    setLastIssuedDate(p.lastIssuedDate ?? '');
    setSupersededBy(p.supersededBy ?? '');
    setReplacesPartNo(p.replacesPartNo ?? '');
    setAlternatePartNosText(formatAlternatePartNos(p.alternatePartNos));
    setCompatibleModels(p.compatibleModels ?? '');
    const balInTarget = targetRack
      ? balances.find((b) => b.partId === p.id && b.rackId === targetRack.id)
      : undefined;
    setRackMinStock(balInTarget ? String(balInTarget.rackMinStock) : '1');
    setOpeningQuantity('1');
    setStockAdjustDirection('IN');
    setCatalogPickQuery('');
    setPartFormError(null);
  };

  const openNewRack = () => {
    setEditingRack(null);
    setRackCode('');
    setRackName('');
    setRackZone('');
    setRackNotes('');
    setRackActive(true);
    setRackFormError(null);
    setRackModalOpen(true);
  };

  const openEditRack = (r: Rack) => {
    setEditingRack(r);
    setRackCode(r.code);
    setRackName(r.name === r.code ? '' : r.name);
    setRackZone(r.zone);
    setRackNotes(r.notes);
    setRackActive(r.active);
    setRackFormError(null);
    setRackModalOpen(true);
  };

  const submitRack = async (e: FormEvent) => {
    e.preventDefault();
    setRackFormError(null);
    const cleanedCode = rackCode.trim().toUpperCase();
    if (!cleanedCode) return;

    try {
      await onSaveRack({
        id: editingRack?.id,
        code: cleanedCode,
        name: rackName.trim() || cleanedCode,
        zone: rackZone,
        notes: rackNotes,
        active: rackActive,
      });
      setRackModalOpen(false);
    } catch (err) {
      setRackFormError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const openAddPartInRack = (rack: Rack) => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = false;
    userEditedRackMinRef.current = false;
    setPartScannerOpen(false);
    setPartModalMode('add');
    setTargetRack(rack);
    setEditingPart(null);
    setEditingBalance(null);
    setCatalogPickQuery('');
    setPartNumber('');
    setDescription('');
    setBarcode('');
    setCategory('');
    setUnit('PCS');
    setPartMinStock('1');
    setUnitPriceText('');
    setLastIssuedDate('');
    setSupersededBy('');
    setReplacesPartNo('');
    setAlternatePartNosText('');
    setCompatibleModels('');
    setOpeningQuantity('1');
    setStockAdjustDirection('IN');
    setRackMinStock('1');
    setSubmitKey(makeIdempotencyKey('rackpart'));
    setPartFormError(null);
    setPartModalOpen(true);
  };

  const openEditPartInRack = (rack: Rack, bal: StockBalance) => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = true;
    userEditedRackMinRef.current = true;
    const part = partMap.get(bal.partId);
    setPartScannerOpen(false);
    setPartModalMode('edit');
    setTargetRack(rack);
    setEditingPart(
      part ?? {
        id: bal.partId,
        workspaceId: bal.workspaceId,
        partNumber: bal.partNumber,
        description: bal.partDescription,
        barcode: bal.barcode,
        category: '',
        unit: 'PCS',
        partMinStock: bal.rackMinStock,
        createdBy: bal.updatedBy,
        createdAt: bal.createdAt,
        updatedAt: bal.updatedAt,
      }
    );
    setEditingBalance(bal);
    setCatalogPickQuery('');
    setPartNumber(part?.partNumber ?? bal.partNumber);
    setDescription(part?.description ?? bal.partDescription);
    setBarcode(part?.barcode ?? bal.barcode);
    setCategory(part?.category ?? '');
    setUnit(part?.unit ?? 'PCS');
    setPartMinStock(String(part?.partMinStock ?? 0));
    setUnitPriceText(
      part?.unitPrice !== undefined && part.unitPrice > 0
        ? String(part.unitPrice)
        : part?.sellingRate !== undefined && part.sellingRate > 0
          ? String(part.sellingRate)
          : ''
    );
    setLastIssuedDate(part?.lastIssuedDate ?? '');
    setSupersededBy(part?.supersededBy ?? '');
    setReplacesPartNo(part?.replacesPartNo ?? '');
    setAlternatePartNosText(formatAlternatePartNos(part?.alternatePartNos));
    setCompatibleModels(part?.compatibleModels ?? '');
    setOpeningQuantity('0');
    setStockAdjustDirection('IN');
    setRackMinStock(String(bal.rackMinStock));
    setSubmitKey(makeIdempotencyKey('rackedit'));
    setPartFormError(null);
    setPartModalOpen(true);
  };

  const handleRackPartScanSuccess = (scanned: ScannedBarcodePayload) => {
    const isDifferentFromAutoDetected =
      lastAutoDetectedPartIdRef.current !== null &&
      scanned.partNumber.trim().toUpperCase() !== partNumber.trim().toUpperCase();
    if (isDifferentFromAutoDetected) {
      userEditedPartMinRef.current = false;
      userEditedRackMinRef.current = false;
    }
    setPartNumber(scanned.partNumber);
    const resolvedDesc =
      scanned.description || lookupMasterPartDescription(scanned.partNumber, parts);
    if (resolvedDesc) {
      setDescription(resolvedDesc);
    } else if (isDifferentFromAutoDetected) {
      setDescription('');
    }
    setPartFormError(null);
  };

  const rackPartsSearchHandlers = useBarcodeInputHandlers({
    value: rackPartsSearch,
    onValueChange: setRackPartsSearch,
    onParsed: (parsed) => setRackPartsSearch(parsed.partNumber),
    mode: 'search',
    language,
  });

  const catalogPickScanHandlers = useBarcodeInputHandlers({
    value: catalogPickQuery,
    onValueChange: setCatalogPickQuery,
    onParsed: (parsed) => {
      setCatalogPickQuery('');
      handleRackPartScanSuccess(parsed);
    },
    mode: 'search',
    language,
  });

  const rackPartNumberScanHandlers = useBarcodeInputHandlers({
    value: partNumber,
    onValueChange: setPartNumber,
    onParsed: handleRackPartScanSuccess,
    mode: 'part-number',
    language,
  });

  const rackBarcodeScanHandlers = useBarcodeInputHandlers({
    value: barcode,
    onValueChange: setBarcode,
    onParsed: handleRackPartScanSuccess,
    mode: 'barcode',
    language,
  });

  const rackDescriptionScanHandlers = useBarcodeInputHandlers({
    value: description,
    onValueChange: setDescription,
    onParsed: handleRackPartScanSuccess,
    mode: 'description',
    language,
  });

  useGlobalHidBarcodeScanner({
    enabled: !partScannerOpen && !rackModalOpen && !bulkScanOpen,
    language,
    onScan: (parsed) => {
      if (partModalOpen) {
        handleRackPartScanSuccess(parsed);
      } else if (selectedRackId) {
        setRackPartsSearch(parsed.partNumber);
      }
    },
  });

  const handleSubmitRackPart = async (e: FormEvent) => {
    e.preventDefault();
    setPartFormError(null);

    if (!targetRack) {
      setPartFormError(t('errMissingFields'));
      return;
    }
    if (!partNumber.trim() || !description.trim()) {
      setPartFormError(t('errMissingFields'));
      return;
    }

    const qtyNum = Number(openingQuantity);
    if (Number.isNaN(qtyNum) || qtyNum < 0) {
      setPartFormError(t('errInvalidQuantity'));
      return;
    }

    const currentQty = currentTargetRackBalance?.currentBalance ?? 0;
    const effectiveDir: 'IN' | 'OUT' =
      activeTargetPart && stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
    if (effectiveDir === 'OUT' && qtyNum > currentQty) {
      setPartFormError(t('errInsufficientStock'));
      return;
    }

    const allowDirectStockEdit = isAdmin || !activeTargetPart;
    try {
      await onSavePart({
        id: editingPart?.id ?? matchedExistingPart?.id,
        partNumber,
        description,
        barcode,
        category,
        unit,
        partMinStock: Number(partMinStock) || 0,
        unitPrice: Math.max(0, Number(unitPriceText) || 0),
        lastIssuedDate: lastIssuedDate.trim(),
        supersededBy,
        replacesPartNo,
        alternatePartNos: alternatePartNosText,
        compatibleModels,
        rackId: targetRack.id,
        rackCode: targetRack.code,
        openingQuantity: allowDirectStockEdit ? Math.max(0, qtyNum || 0) : undefined,
        stockAdjustDirection: allowDirectStockEdit ? effectiveDir : undefined,
        rackMinStock: Math.max(0, Number(rackMinStock) || 0),
        idempotencyKey: submitKey,
      });
      setPartModalOpen(false);
    } catch (err) {
      setPartFormError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const handleSubmitRackMin = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingBalMin) return;
    await onUpdateRackMin(editingBalMin, Number(rackMinInput) || 0);
    setEditingBalMin(null);
  };

  const statusText = (s: StockStatus) => {
    if (s === 'out_of_stock') return t('statusOutOfStock');
    if (s === 'low_stock') return t('statusLowStock');
    return t('statusInStock');
  };

  const statusColor = (s: StockStatus) => {
    if (s === 'out_of_stock') return 'text-rose-700 dark:text-rose-400';
    if (s === 'low_stock') return 'text-amber-700 dark:text-amber-400';
    return 'text-emerald-700 dark:text-emerald-400';
  };

  return (
    <div className="space-y-6">
      {!selectedRack ? (
        /* ==================== ALL RACKS GRID VIEW ==================== */
        <>
          <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {t('racksTitle')}
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {t('racksSubtitle')}
              </p>
            </div>

            {canOperate && (
              <button
                type="button"
                onClick={openNewRack}
                className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>{t('addRack')}</span>
              </button>
            )}
          </div>

          {racks.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={rackListSearch}
                  onChange={(e) => setRackListSearch(e.target.value)}
                  placeholder={t('rackSearchListPlaceholder')}
                  className="rs-input w-full min-h-[42px] pl-10 pr-9 py-2 rounded-xl text-sm"
                />
                {rackListSearch && (
                  <button
                    type="button"
                    onClick={() => setRackListSearch('')}
                    aria-label={t('reset')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <select
                aria-label={t('rackSelectToManage')}
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedRackId(e.target.value);
                    setRackPartsSearch('');
                    setRackStatusFilter('all');
                  }
                }}
                className="rs-input sm:w-72 min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium text-slate-800 dark:text-slate-100"
              >
                <option value="">{t('rackSelectToManage')}</option>
                {racks.map((r) => {
                  const cnt = balancesByRackId.get(r.id)?.length ?? 0;
                  return (
                    <option key={r.id} value={r.id}>
                      {r.code}
                      {r.name && r.name !== r.code ? ` — ${r.name}` : ''} ({cnt}{' '}
                      {t('distinctParts')})
                    </option>
                  );
                })}
              </select>

              <div
                role="group"
                aria-label={language === 'hi' ? 'रैक दृश्य मोड' : 'Rack view mode'}
                className="inline-flex p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0 self-start sm:self-auto"
              >
                <button
                  type="button"
                  onClick={() => toggleRackDisplayMode('cards')}
                  title={language === 'hi' ? 'कार्ड दृश्य' : 'Card view'}
                  className={`h-9 px-2.5 rounded inline-flex items-center gap-1.5 text-xs font-semibold transition-colors ${
                    rackDisplayMode === 'cards'
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <List className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{language === 'hi' ? 'सूची' : 'Cards'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleRackDisplayMode('map')}
                  title={language === 'hi' ? 'रैक हेल्थ ग्रिड' : 'Rack Health Grid'}
                  className={`h-9 px-2.5 rounded inline-flex items-center gap-1.5 text-xs font-semibold transition-colors ${
                    rackDisplayMode === 'map'
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{language === 'hi' ? 'ग्रिड' : 'Grid'}</span>
                </button>
              </div>
            </div>
          )}

          {racks.length === 0 ? (
            <div className="rs-reveal rs-stagger-1 rs-surface rounded-md p-10 text-center space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-400">{t('noRacksYet')}</p>
              {canOperate && (
                <button
                  type="button"
                  onClick={openNewRack}
                  className="rs-btn-primary px-4 py-2.5 rounded-md text-sm font-semibold"
                >
                  {t('addRack')}
                </button>
              )}
            </div>
          ) : filteredRacks.length === 0 ? (
            <div className="rs-surface rounded-md p-10 text-center space-y-3">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('rackNoMatchingSearch')}
              </p>
              <button
                type="button"
                onClick={() => setRackListSearch('')}
                className="rs-btn-secondary px-4 py-2 rounded-md text-xs font-medium"
              >
                {t('clearFilters')}
              </button>
            </div>
          ) : rackDisplayMode === 'map' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                  {language === 'hi' ? 'सामान्य' : 'Healthy'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />
                  {t('statusLowStock')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                  {t('statusOutOfStock')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-slate-300 dark:bg-slate-600" />
                  {language === 'hi' ? 'खाली' : 'Empty'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                {filteredRacks.map((rack) => {
                  const rackBalances = balancesByRackId.get(rack.id) ?? [];
                  const totalUnits = rackBalances.reduce((s, b) => s + b.currentBalance, 0);
                  let hasOut = false;
                  let hasLow = false;
                  for (const b of rackBalances) {
                    const part = partMap.get(b.partId);
                    const effMin = b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
                    const st = computeStockStatus(b.currentBalance, effMin);
                    if (st === 'out_of_stock') hasOut = true;
                    else if (st === 'low_stock') hasLow = true;
                  }
                  const edgeClass =
                    rackBalances.length === 0
                      ? 'border-l-slate-300 dark:border-l-slate-600'
                      : hasOut
                        ? 'border-l-rose-500'
                        : hasLow
                          ? 'border-l-amber-500'
                          : 'border-l-emerald-500';
                  return (
                    <button
                      key={rack.id}
                      type="button"
                      onClick={() => {
                        setSelectedRackId(rack.id);
                        setRackPartsSearch('');
                        setRackStatusFilter('all');
                      }}
                      className={`rs-card-interactive rounded-md border-l-4 ${edgeClass} p-3 text-left flex flex-col gap-1`}
                    >
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {rack.code}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {rackBalances.length} SKU · {totalUnits.toLocaleString()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <StaggerGroup className="rs-dashboard-grid gap-5">
              {filteredRacks.map((rack) => {
                const rackBalances = balancesByRackId.get(rack.id) ?? [];
                const totalUnits = rackBalances.reduce((s, b) => s + b.currentBalance, 0);

                return (
                  <StaggerItem key={rack.id}>
                    <section className="rs-card-interactive rounded-md overflow-hidden flex flex-col h-full">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedRackId(rack.id);
                          setRackPartsSearch('');
                          setRackStatusFilter('all');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedRackId(rack.id);
                            setRackPartsSearch('');
                            setRackStatusFilter('all');
                          }
                        }}
                        className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-start justify-between gap-3 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <h2 className="font-mono text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                              {rack.code}
                            </h2>
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-semibold ${
                                rack.active
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  rack.active ? 'bg-emerald-500' : 'bg-slate-400'
                                }`}
                                aria-hidden="true"
                              />
                              {rack.active ? t('active') : t('inactive')}
                            </span>
                          </div>
                          {(rack.name && rack.name !== rack.code) || rack.zone ? (
                            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 truncate">
                              {[rack.name !== rack.code ? rack.name : '', rack.zone]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          ) : null}
                          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            {rackBalances.length} {t('distinctParts')} · {totalUnits.toLocaleString()}{' '}
                            {t('unitsStored')}
                          </p>
                        </div>

                        {canOperate && (
                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => openEditRack(rack)}
                              aria-label={t('editRack')}
                              title={t('editRack')}
                              className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => onDeleteRack(rack)}
                                aria-label={t('delete')}
                                title={t('delete')}
                                className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {rack.notes && (
                        <p className="px-5 py-2.5 text-xs text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-800/25">
                          {rack.notes}
                        </p>
                      )}

                      <div
                        className="flex-1 cursor-pointer"
                        onClick={() => {
                          setSelectedRackId(rack.id);
                          setRackPartsSearch('');
                          setRackStatusFilter('all');
                        }}
                      >
                        {rackBalances.length === 0 ? (
                          <p className="px-5 py-4 text-xs text-slate-500 dark:text-slate-400">
                            {t('noPartsInRack')}
                          </p>
                        ) : (
                          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {rackBalances.slice(0, 5).map((b) => (
                              <li
                                key={b.id}
                                className="rs-table-row px-5 py-2.5 flex items-center justify-between gap-3 text-xs"
                              >
                                <div className="min-w-0">
                                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                    {b.partNumber}
                                  </span>
                                  <span className="ml-2 text-slate-500 dark:text-slate-400 truncate">
                                    {b.partDescription}
                                  </span>
                                </div>
                                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                                  {b.currentBalance}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="mt-auto px-4 py-3 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/60 dark:bg-slate-800/30 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRackId(rack.id);
                            setRackPartsSearch('');
                            setRackStatusFilter('all');
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/50 inline-flex items-center gap-1.5 transition-colors"
                        >
                          <span>
                            {t('rackManagePartsBtn')} ({rackBalances.length})
                          </span>
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>

                        {canOperate && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRackId(rack.id);
                              setRackPartsSearch('');
                              setRackStatusFilter('all');
                              openAddPartInRack(rack);
                            }}
                            className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                            <span>{t('addPart')}</span>
                          </button>
                        )}
                      </div>
                    </section>
                  </StaggerItem>
                );
              })}
            </StaggerGroup>
          )}
        </>
      ) : (
        /* ==================== SELECTED RACK PARTS WORKSPACE ==================== */
        <>
          <div className="rs-reveal flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setSelectedRackId(null)}
                className="rs-btn-secondary min-h-[40px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>{t('rackBackToAllBtn')}</span>
              </button>

              <select
                aria-label={t('rackSelectToManage')}
                value={selectedRack.id}
                onChange={(e) => {
                  setSelectedRackId(e.target.value);
                  setRackPartsSearch('');
                  setRackStatusFilter('all');
                }}
                className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono font-bold text-slate-900 dark:text-slate-100"
              >
                {racks.map((r) => {
                  const cnt = balancesByRackId.get(r.id)?.length ?? 0;
                  return (
                    <option key={r.id} value={r.id}>
                      {t('rack')} {r.code} ({cnt} {t('distinctParts')})
                    </option>
                  );
                })}
              </select>

              {canOperate && (
                <button
                  type="button"
                  onClick={() => openEditRack(selectedRack)}
                  aria-label={t('editRack')}
                  title={t('editRack')}
                  className="rs-btn-secondary min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t('editRack')}</span>
                </button>
              )}

              {canOperate && isAdmin && (
                <button
                  type="button"
                  onClick={() => onDeleteRack(selectedRack)}
                  aria-label={t('delete')}
                  title={t('delete')}
                  className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40 inline-flex items-center justify-center transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            {canOperate && (
              <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
                <button
                  type="button"
                  onClick={() => setBulkScanOpen(true)}
                  className="rs-btn-secondary min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-blue-700 dark:text-blue-400 inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <ScanLine className="w-4 h-4" aria-hidden="true" />
                  <span>{language === 'hi' ? 'एक साथ स्कैन करें' : 'Bulk Scan'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openAddPartInRack(selectedRack)}
                  className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {t('rackFilteredAddBtnPrefix')} {selectedRack.code}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Selected Rack Header Card */}
          <div className="rs-surface rounded-md p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
                <Boxes className="w-5 h-5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="font-mono text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                    {t('rack')} {selectedRack.code}
                  </h1>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold ${
                      selectedRack.active
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {selectedRack.active ? t('active') : t('inactive')}
                  </span>
                </div>
                {(selectedRack.name && selectedRack.name !== selectedRack.code) ||
                selectedRack.zone ||
                selectedRack.notes ? (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {[
                      selectedRack.name !== selectedRack.code ? selectedRack.name : '',
                      selectedRack.zone,
                      selectedRack.notes,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 w-full sm:w-auto sm:shrink-0">
              <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t('distinctParts')}
                </div>
                <div className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {selectedRackStats.distinctParts}
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t('unitsStored')}
                </div>
                <div className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {selectedRackStats.totalUnits.toLocaleString()}
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t('rackLowOutCountLabel')}
                </div>
                <div
                  className={`font-mono text-base font-bold tabular-nums ${
                    selectedRackStats.lowOrOutCount > 0
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {selectedRackStats.lowOrOutCount}
                </div>
              </div>
            </div>
          </div>

          {/* Search & Status Filter inside Selected Rack */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={rackPartsSearch}
                onChange={rackPartsSearchHandlers.onChange}
                onKeyDown={rackPartsSearchHandlers.onKeyDown}
                onPaste={rackPartsSearchHandlers.onPaste}
                placeholder={t('rackSearchPartsPlaceholder')}
                className="rs-input w-full min-h-[42px] pl-10 pr-9 py-2 rounded-xl text-sm"
              />
              {rackPartsSearch && (
                <button
                  type="button"
                  onClick={() => setRackPartsSearch('')}
                  aria-label={t('reset')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <select
              aria-label={t('filterByStatus')}
              value={rackStatusFilter}
              onChange={(e) => setRackStatusFilter(e.target.value as 'all' | StockStatus)}
              className="rs-input sm:w-44 min-h-[42px] px-3 py-2 rounded-xl text-sm text-slate-700 dark:text-slate-200"
            >
              <option value="all">{t('filterByStatus')}</option>
              <option value="in_stock">{t('statusInStock')}</option>
              <option value="low_stock">{t('statusLowStock')}</option>
              <option value="out_of_stock">{t('statusOutOfStock')}</option>
            </select>
          </div>

          {/* Rack Parts Table */}
          <div className="rs-surface rounded-md overflow-hidden">
            {filteredSelectedRackBalances.length === 0 ? (
              <div className="p-10 text-center space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {selectedRackAllBalances.length === 0 ? t('noPartsInRack') : t('noData')}
                </p>
                {selectedRackAllBalances.length === 0 && canOperate ? (
                  <button
                    type="button"
                    onClick={() => openAddPartInRack(selectedRack)}
                    className="rs-btn-primary px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {t('rackFilteredAddBtnPrefix')} {selectedRack.code}
                    </span>
                  </button>
                ) : (rackPartsSearch || rackStatusFilter !== 'all') ? (
                  <button
                    type="button"
                    onClick={() => {
                      setRackPartsSearch('');
                      setRackStatusFilter('all');
                    }}
                    className="rs-btn-secondary px-4 py-2 rounded-xl text-xs font-medium"
                  >
                    {t('clearFilters')}
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-3.5 pl-4 pr-3 whitespace-nowrap">{t('partNumber')}</th>
                      <th className="py-3.5 px-3">{t('partDescription')}</th>
                      <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('totalIn')}</th>
                      <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('totalOut')}</th>
                      <th className="py-3.5 px-3 text-right whitespace-nowrap">
                        {t('currentBalance')}
                      </th>
                      <th className="py-3.5 px-3 text-right whitespace-nowrap">
                        {t('rackMinStock')}
                      </th>
                      <th className="py-3.5 px-3 whitespace-nowrap">{t('stockStatus')}</th>
                      {canOperate && (
                        <th className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                          {t('actions')}
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredSelectedRackBalances.map((b) => {
                      const part = partMap.get(b.partId);
                      const effMin =
                        b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
                      const st = computeStockStatus(b.currentBalance, effMin);
                      const unitLabel = part?.unit ?? 'PCS';

                      return (
                        <tr key={b.id} className="rs-table-row">
                          <td className="py-3 pl-4 pr-3 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap align-top">
                            <div className="flex items-center gap-1.5">
                              <span>{b.partNumber}</span>
                              {part?.supersededBy && (
                                <span className="px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-sans font-semibold">
                                  {t('badgeSuperseded')}
                                </span>
                              )}
                            </div>
                            {part?.category && (
                              <div className="text-[11px] font-sans font-normal text-slate-500 dark:text-slate-400 mt-0.5">
                                {part.category}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 align-top max-w-xs">
                            <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                              {b.partDescription}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                              {b.barcode && (
                                <span className="font-mono">
                                  {t('barcodeShort')} {b.barcode}
                                </span>
                              )}
                              <span>{unitLabel}</span>
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono text-xs tabular-nums align-top">
                            {b.totalIn}
                          </td>

                          <td className="py-3 px-3 text-right font-mono text-xs tabular-nums align-top">
                            {b.totalOut}
                          </td>

                          <td className="py-3 px-3 text-right whitespace-nowrap align-top">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <span className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                {b.currentBalance} {unitLabel}
                              </span>
                              {canOperate && (
                                <div className="inline-flex items-center gap-0.5 ml-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onJumpOperation('IN', b.partId, selectedRack.id)
                                    }
                                    title={t('quickIn')}
                                    className="w-6 h-6 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-blue-600 dark:text-blue-400 font-mono font-bold text-xs hover:bg-blue-50 dark:hover:bg-blue-950/60 flex items-center justify-center"
                                  >
                                    +
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onJumpOperation('OUT', b.partId, selectedRack.id)
                                    }
                                    title={t('quickOut')}
                                    className="w-6 h-6 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-amber-600 dark:text-amber-400 font-mono font-bold text-xs hover:bg-amber-50 dark:hover:bg-amber-950/60 flex items-center justify-center"
                                  >
                                    -
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono text-xs tabular-nums align-top whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              <span>{b.rackMinStock}</span>
                              {canOperate && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingBalMin(b);
                                    setRackMinInput(String(b.rackMinStock));
                                  }}
                                  aria-label={t('editRackMin')}
                                  title={t('editRackMin')}
                                  className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-xs font-semibold whitespace-nowrap align-top">
                            <span className={statusColor(st)}>{statusText(st)}</span>
                          </td>

                          {canOperate && (
                            <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap align-top">
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditPartInRack(selectedRack, b)}
                                  aria-label={t('rackEditPartModalTitle')}
                                  title={t('rackEditPartModalTitle')}
                                  className="min-h-[32px] min-w-[32px] px-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 transition-colors"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">{t('edit')}</span>
                                </button>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => onDeleteBalance(b)}
                                    aria-label={`${t('rackDeleteFromRackBtn')} ${b.partNumber}`}
                                    title={t('rackDeleteFromRackBtn')}
                                    className="min-h-[32px] min-w-[32px] rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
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
        </>
      )}

      {/* Add / Rename Rack Modal */}
      <AnimatePresence>
        {rackModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setRackModalOpen(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.15, ease: RS_EASE }}
              className="rs-surface w-full sm:max-w-md rounded-t-xl sm:rounded-xl"
            >
              <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
                <h2 className="text-base font-display font-semibold">
                  {editingRack ? t('editRack') : t('addRack')}
                </h2>
                <button
                  type="button"
                  onClick={() => setRackModalOpen(false)}
                  aria-label={t('close')}
                  className="min-h-[38px] min-w-[38px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={submitRack} className="p-5 space-y-4 pb-safe">
                {rackFormError && (
                  <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                    {rackFormError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1.5">{t('rackCode')}</label>
                    <input
                      type="text"
                      required
                      maxLength={40}
                      value={rackCode}
                      onChange={(e) => setRackCode(e.target.value.toUpperCase())}
                      placeholder="A1"
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1.5">{t('zone')}</label>
                    <input
                      type="text"
                      maxLength={80}
                      value={rackZone}
                      onChange={(e) => setRackZone(e.target.value)}
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">{t('rackName')}</label>
                  <input
                    type="text"
                    maxLength={100}
                    value={rackName}
                    onChange={(e) => setRackName(e.target.value)}
                    placeholder="A1"
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">{t('notes')}</label>
                  <input
                    type="text"
                    maxLength={300}
                    value={rackNotes}
                    onChange={(e) => setRackNotes(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rackActive}
                    onChange={(e) => setRackActive(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>{t('active')}</span>
                </label>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRackModalOpen(false)}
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
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Add / Edit Part Inside Selected Rack Modal */}
      {partModalOpen && targetRack && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPartModalOpen(false);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-xl sm:rounded-xl max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-base font-display font-semibold truncate">
                  {partModalMode === 'edit'
                    ? `${t('rackEditPartModalTitle')} · ${targetRack.code}`
                    : `${t('rackAddPartModalTitle')} · ${targetRack.code}`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPartModalOpen(false)}
                aria-label={t('close')}
                className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              id="rack-part-form"
              onSubmit={handleSubmitRackPart}
              className="overflow-y-auto p-5 space-y-4"
            >
              {partFormError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                  {partFormError}
                </div>
              )}

              {/* Target Rack Badge */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-blue-900 dark:text-blue-200">
                    {t('rackTargetRackLabel')}:
                  </span>
                  <span className="px-2 py-0.5 rounded bg-blue-700 text-white font-mono font-bold">
                    {targetRack.code}
                  </span>
                  {targetRack.zone && (
                    <span className="text-blue-700 dark:text-blue-300">{targetRack.zone}</span>
                  )}
                </div>
                {currentTargetRackBalance && (
                  <span className="text-xs font-mono font-semibold text-blue-900 dark:text-blue-100">
                    {t('currentRackStockLabel')} {currentTargetRackBalance.currentBalance} {unit}
                  </span>
                )}
              </div>

              {/* Quick-pick existing catalog part & Barcode scanner in Add mode */}
              {partModalMode === 'add' && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search
                      className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={catalogPickQuery}
                      onChange={catalogPickScanHandlers.onChange}
                      onKeyDown={catalogPickScanHandlers.onKeyDown}
                      onPaste={catalogPickScanHandlers.onPaste}
                      placeholder={t('rackQuickPickExistingPlaceholder')}
                      className="rs-input w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-xl text-xs"
                    />
                    {quickPickResults.length > 0 && (
                      <div className="mt-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 shadow-sm max-h-48 overflow-y-auto">
                        {quickPickResults.map((p) => {
                          const existingInRack = balances.find(
                            (b) => b.partId === p.id && b.rackId === targetRack.id
                          );
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => applyCatalogPartSelection(p)}
                              className="w-full text-left px-3 py-2 hover:bg-blue-50 dark:hover:bg-blue-950/40 flex items-center justify-between gap-2 text-xs transition-colors"
                            >
                              <div className="min-w-0">
                                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                                  {p.partNumber}
                                </span>
                                <span className="ml-2 text-slate-600 dark:text-slate-400 truncate">
                                  {p.description}
                                </span>
                              </div>
                              {existingInRack && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-mono text-[10px] font-semibold">
                                  {targetRack.code}: {existingInRack.currentBalance}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {t('scanBarcode')}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {t('barcodeScannerHint')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPartScannerOpen(true)}
                      className="rs-btn-primary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Camera className="w-4 h-4" aria-hidden="true" />
                      <span>{t('scanBarcode')}</span>
                    </button>
                  </div>
                </div>
              )}

              {matchedExistingPart && partModalMode === 'add' && (
                <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-800 dark:text-blue-200 space-y-1.5">
                  <p>{t('rackExistingCatalogHint')}</p>
                  {matchedExistingRackBreakdown &&
                    matchedExistingRackBreakdown.allRacks.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[11px]">
                          {t('currentlyStockedInLabel')}
                        </span>
                        {matchedExistingRackBreakdown.allRacks.map((rb) => (
                          <span
                            key={rb.rackId}
                            className={`px-2 py-0.5 rounded font-mono text-[11px] font-semibold border ${
                              rb.rackId === targetRack.id
                                ? 'bg-blue-700 text-white border-blue-700'
                                : 'bg-white dark:bg-slate-900 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800'
                            }`}
                          >
                            {rb.rackCode}: {rb.currentBalance} {unit}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('partNumber')}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={512}
                    value={partNumber}
                    onChange={rackPartNumberScanHandlers.onChange}
                    onKeyDown={rackPartNumberScanHandlers.onKeyDown}
                    onPaste={rackPartNumberScanHandlers.onPaste}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('barcode')}
                  </label>
                  <input
                    type="text"
                    maxLength={512}
                    value={barcode}
                    onChange={rackBarcodeScanHandlers.onChange}
                    onKeyDown={rackBarcodeScanHandlers.onKeyDown}
                    onPaste={rackBarcodeScanHandlers.onPaste}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {t('partDescription')}
                </label>
                <input
                  type="text"
                  required
                  maxLength={512}
                  value={description}
                  onChange={rackDescriptionScanHandlers.onChange}
                  onKeyDown={rackDescriptionScanHandlers.onKeyDown}
                  onPaste={rackDescriptionScanHandlers.onPaste}
                  className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('category')}
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('unit')}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={30}
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('partMinStock')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={partMinStock}
                    onChange={(e) => {
                      userEditedPartMinRef.current = true;
                      setPartMinStock(e.target.value);
                    }}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('partUnitPriceLabel')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={unitPriceText}
                    onChange={(e) => setUnitPriceText(e.target.value)}
                    placeholder="0.00"
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('partLastIssuedDateLabel')}
                  </label>
                  <input
                    type="date"
                    value={lastIssuedDate}
                    onChange={(e) => setLastIssuedDate(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono"
                  />
                </div>
              </div>

              {/* Quantity & Rack Min Stock inside Target Rack */}
              {(() => {
                const currentQty = currentTargetRackBalance?.currentBalance ?? 0;
                const parsedQty = Math.max(0, Number(openingQuantity) || 0);
                const canDirectAdjustStock = isAdmin || !activeTargetPart;
                const canDeduct = Boolean(isAdmin && activeTargetPart && currentQty > 0);
                const effectiveDir: 'IN' | 'OUT' =
                  canDeduct && stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
                const projectedQty =
                  effectiveDir === 'OUT' ? currentQty - parsedQty : currentQty + parsedQty;

                return (
                  <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {t('rack')} {targetRack.code} · {t('adjustQuantityLabel')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono font-semibold tabular-nums">
                          {t('currentRackStockLabel')} {currentQty} {unit}
                        </span>
                        {parsedQty > 0 && (
                          <span
                            className={`px-2 py-0.5 rounded-md font-mono font-semibold tabular-nums ${
                              projectedQty < 0
                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                                : effectiveDir === 'OUT'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            }`}
                          >
                            {t('newBalancePreviewLabel')} {projectedQty} {unit}
                          </span>
                        )}
                      </div>
                    </div>

                    {canDeduct && (
                      <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 gap-1">
                        <button
                          type="button"
                          onClick={() => setStockAdjustDirection('IN')}
                          className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                            effectiveDir === 'IN'
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {t('qtyPlusAction')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setStockAdjustDirection('OUT')}
                          className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                            effectiveDir === 'OUT'
                              ? 'bg-rose-600 text-white'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {t('qtyMinusAction')}
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {activeTargetPart
                            ? t('adjustQuantityLabel')
                            : t('openingQuantity')}
                        </label>
                        {!canDirectAdjustStock ? (
                          <div className="min-h-[42px] px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] font-medium text-amber-800 dark:text-amber-200 flex items-center">
                            {language === 'hi'
                              ? 'एडजस्ट करने के लिए Admin अनुमोदन अनुरोध भेजें'
                              : 'Requires Admin approval request'}
                          </div>
                        ) : (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            aria-label={t('qtyMinusAction')}
                            disabled={
                              (!canDeduct && parsedQty === 0) ||
                              (effectiveDir === 'OUT' && parsedQty >= currentQty)
                            }
                            onClick={() => {
                              if (effectiveDir === 'IN') {
                                if (parsedQty > 0) {
                                  setOpeningQuantity(String(Math.max(0, parsedQty - 1)));
                                } else if (canDeduct) {
                                  setStockAdjustDirection('OUT');
                                  setOpeningQuantity('1');
                                }
                              } else {
                                setOpeningQuantity(
                                  String(Math.min(currentQty, parsedQty + 1))
                                );
                              }
                            }}
                            className="rs-btn-secondary min-h-[42px] min-w-[40px] px-2.5 rounded-xl flex items-center justify-center text-rose-700 dark:text-rose-400 disabled:opacity-40"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                          <input
                            type="number"
                            min={0}
                            max={effectiveDir === 'OUT' ? currentQty : undefined}
                            step="any"
                            value={openingQuantity}
                            onChange={(e) => setOpeningQuantity(e.target.value)}
                            className="rs-input w-full min-h-[42px] px-2.5 py-2 rounded-xl text-sm font-mono tabular-nums text-center"
                          />
                          <button
                            type="button"
                            aria-label={t('qtyPlusAction')}
                            onClick={() => {
                              if (effectiveDir === 'OUT') {
                                if (parsedQty > 1) {
                                  setOpeningQuantity(String(parsedQty - 1));
                                } else {
                                  setStockAdjustDirection('IN');
                                  setOpeningQuantity('0');
                                }
                              } else {
                                setOpeningQuantity(String(parsedQty + 1));
                              }
                            }}
                            className="rs-btn-secondary min-h-[42px] min-w-[40px] px-2.5 rounded-xl flex items-center justify-center text-emerald-700 dark:text-emerald-400"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('rackMinStock')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={rackMinStock}
                          onChange={(e) => {
                            userEditedRackMinRef.current = true;
                            setRackMinStock(e.target.value);
                          }}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                );
              })()}
            </form>

            {partFormError && (
              <div className="mx-5 mb-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 break-words">
                {partFormError}
              </div>
            )}

            <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 pb-safe flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPartModalOpen(false)}
                className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                form="rack-part-form"
                disabled={saving}
                className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"
              >
                {saving ? t('saving') : t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Rack Minimum Stock Modal */}
      {editingBalMin && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingBalMin(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full max-w-sm rounded-xl p-5 space-y-4">
            <h2 className="text-base font-display font-semibold">{t('editRackMin')}</h2>
            <p className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {editingBalMin.partNumber} · {t('rack')} {editingBalMin.rackCode}
            </p>
            <form onSubmit={handleSubmitRackMin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1.5">
                  {t('rackMinStock')}
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={rackMinInput}
                  onChange={(e) => setRackMinInput(e.target.value)}
                  className="rs-input w-full min-h-[44px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingBalMin(null)}
                  className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"
                >
                  {saving ? t('saving') : t('save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Barcode Scanner Modal for Rack Part Entry */}
      <BarcodeScannerModal
        isOpen={partModalOpen && partScannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setPartScannerOpen(false)}
        onScanSuccess={handleRackPartScanSuccess}
      />

      {/* Bulk Multi-Scan Modal for Rapid Rack Stock Entry */}
      <BulkRackScanModal
        isOpen={bulkScanOpen && Boolean(selectedRack)}
        rack={selectedRack}
        parts={parts}
        balances={balances}
        language={language}
        t={t}
        onClose={() => setBulkScanOpen(false)}
        onSavePart={onSavePart}
      />
    </div>
  );
}
