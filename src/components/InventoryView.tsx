import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Camera,
  Minus,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { lookupMasterPartDescription } from '../lib/barcodeParser.ts';
import { useBarcodeInputHandlers, useGlobalHidBarcodeScanner } from '../lib/hidBarcode.ts';
import { computeStockStatus, makeIdempotencyKey } from '../lib/inventoryService.ts';
import {
  formatAlternatePartNos,
  partMatchesSearchQuery,
  resolveSupersessionInfo,
} from '../lib/partLinkingUtils.ts';
import {
  BarcodeScannerModal,
  type ScannedBarcodePayload,
} from './BarcodeScannerModal.tsx';
import { RackComboInput } from './RackComboInput.tsx';
import {
  findBestStockedRackForPart,
  findPartBalanceForRackSelection,
  resolveRackSelection,
} from '../lib/rackSelectionUtils.ts';
import type {
  Language,
  Part,
  Rack,
  StockBalance,
  StockStatus,
} from '../types/rackstock.ts';

interface InventoryViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  canOperate: boolean;
  isAdmin: boolean;
  saving: boolean;
  onOpenScanner: () => void;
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
  onDeletePart: (part: Part) => void;
  onDeleteBalance: (balance: StockBalance) => void;
  onUpdateRackMin: (balance: StockBalance, minStock: number) => Promise<void>;
  onJumpOperation: (
    op: 'IN' | 'OUT' | 'TRANSFER',
    partId: string,
    rackId?: string
  ) => void;
  onQuickAddRack?: () => void;
  onOpenRackManager?: (rackId: string) => void;
}

export function InventoryView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  searchQuery,
  onSearchQueryChange,
  canOperate,
  isAdmin,
  saving,
  onOpenScanner,
  onSavePart,
  onDeletePart,
  onDeleteBalance,
  onUpdateRackMin,
  onJumpOperation,
  onQuickAddRack,
  onOpenRackManager,
}: InventoryViewProps) {
  const [viewMode, setViewMode] = useState<'locator' | 'ledger'>('locator');
  const [rackFilter, setRackFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | StockStatus>('all');
  const [multiRackOnly, setMultiRackOnly] = useState<boolean>(false);

  // Part Modal (supports Add New Part + Opening Rack/Qty, Add Existing Part to Another Rack, or Edit Part)
  const [partModalOpen, setPartModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit' | 'add_to_rack'>('add');
  const [editingPart, setEditingPart] = useState<Part | null>(null);
  const [editingTargetBalance, setEditingTargetBalance] = useState<StockBalance | null>(null);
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
  const [selectedRackId, setSelectedRackId] = useState('');
  const [rackText, setRackText] = useState('');
  const [openingQuantity, setOpeningQuantity] = useState('0');
  const [stockAdjustDirection, setStockAdjustDirection] = useState<'IN' | 'OUT'>('IN');
  const [rackMinStock, setRackMinStock] = useState('1');
  const [submitKey, setSubmitKey] = useState(() => makeIdempotencyKey('open'));
  const [formError, setFormError] = useState<string | null>(null);
  const [partFormScannerOpen, setPartFormScannerOpen] = useState(false);
  const [searchScannerOpen, setSearchScannerOpen] = useState(false);
  const lastAutoDetectedPartIdRef = useRef<string | null>(null);
  const userEditedPartMinRef = useRef(false);
  const userEditedRackMinRef = useRef(false);

  // Rack Minimum Stock Modal
  const [editingBalMin, setEditingBalMin] = useState<StockBalance | null>(null);
  const [rackMinInput, setRackMinInput] = useState('0');

  // Progressive rendering window so large inventories paint on the very first frame (<15ms)
  const INITIAL_VISIBLE_ROWS = 40;
  const ROWS_PER_CHUNK = 40;
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_ROWS);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const deferredSearchQuery = useDeferredValue(searchQuery);

  const activeRacks = useMemo(() => racks.filter((r) => r.active), [racks]);
  const selectedFilterRack = useMemo(
    () => (rackFilter ? racks.find((r) => r.id === rackFilter) ?? null : null),
    [rackFilter, racks]
  );
  const partMap = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);

  // O(M) index of balances by partId (eliminates O(N * M) nested filtering)
  const balancesByPartId = useMemo(() => {
    const map = new Map<string, StockBalance[]>();
    for (const b of balances) {
      const list = map.get(b.partId);
      if (list) {
        list.push(b);
      } else {
        map.set(b.partId, [b]);
      }
    }
    return map;
  }, [balances]);

  // Detect if typed Part Number in "Add Part" already exists so user can adjust or add stock seamlessly
  const matchedExistingPart = useMemo(() => {
    if (modalMode !== 'add') return null;
    const cleaned = partNumber.trim().toUpperCase();
    if (!cleaned) return null;
    return parts.find((p) => p.partNumber.trim().toUpperCase() === cleaned) ?? null;
  }, [modalMode, partNumber, parts]);

  const matchedExistingBestRack = useMemo(
    () =>
      matchedExistingPart
        ? findBestStockedRackForPart(matchedExistingPart.id, balances, racks)
        : null,
    [matchedExistingPart, balances, racks]
  );

  const targetPartForStock =
    matchedExistingPart ??
    (modalMode === 'add_to_rack' || (modalMode === 'edit' && editingTargetBalance)
      ? editingPart
      : null);

  const targetPartBalances = useMemo(
    () => (targetPartForStock ? (balancesByPartId.get(targetPartForStock.id) ?? []) : []),
    [targetPartForStock, balancesByPartId]
  );

  const targetPartBalanceByRackId = useMemo(() => {
    if (!targetPartForStock) return undefined;
    const map = new Map<string, number>();
    for (const b of targetPartBalances) {
      map.set(b.rackId, b.currentBalance);
    }
    return map;
  }, [targetPartForStock, targetPartBalances]);

  const selectedRackBalance = useMemo(
    () =>
      targetPartForStock
        ? findPartBalanceForRackSelection(targetPartBalances, selectedRackId, rackText)
        : null,
    [targetPartForStock, targetPartBalances, selectedRackId, rackText]
  );

  // Automatically select the existing part's stocked rack whenever an existing Part Number is entered or scanned
  useEffect(() => {
    if (modalMode !== 'add' || !partModalOpen) return;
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
    setOpeningQuantity('0');
    if (!userEditedPartMinRef.current) {
      setPartMinStock(String(matchedExistingPart.partMinStock));
    }
    if (selectedFilterRack) {
      const existingInFilteredRack = balances.find(
        (b) => b.partId === matchedExistingPart.id && b.rackId === selectedFilterRack.id
      );
      setSelectedRackId(selectedFilterRack.id);
      setRackText(selectedFilterRack.code);
      if (!userEditedRackMinRef.current) {
        setRackMinStock(
          existingInFilteredRack ? String(existingInFilteredRack.rackMinStock) : '1'
        );
      }
    } else if (matchedExistingBestRack) {
      setSelectedRackId(matchedExistingBestRack.rackId);
      setRackText(matchedExistingBestRack.rackCode);
      if (!userEditedRackMinRef.current) {
        setRackMinStock(String(matchedExistingBestRack.rackMinStock));
      }
    } else if (!userEditedRackMinRef.current) {
      setRackMinStock('1');
    }
  }, [
    modalMode,
    partModalOpen,
    matchedExistingPart,
    matchedExistingBestRack,
    selectedFilterRack,
    balances,
  ]);

  useEffect(() => {
    if (!matchedExistingPart) return;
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
    if (!unitPriceText.trim() && (matchedExistingPart.unitPrice ?? matchedExistingPart.sellingRate)) {
      setUnitPriceText(String(matchedExistingPart.unitPrice ?? matchedExistingPart.sellingRate));
    }
    if (!lastIssuedDate.trim() && matchedExistingPart.lastIssuedDate) {
      setLastIssuedDate(matchedExistingPart.lastIssuedDate);
    }
  }, [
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

  const handlePartFormScanSuccess = (scanned: ScannedBarcodePayload) => {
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
    setFormError(null);
  };

  const inventorySearchHandlers = useBarcodeInputHandlers({
    value: searchQuery,
    onValueChange: onSearchQueryChange,
    onParsed: (parsed) => onSearchQueryChange(parsed.partNumber),
    mode: 'search',
    language,
  });

  const partNumberScanHandlers = useBarcodeInputHandlers({
    value: partNumber,
    onValueChange: setPartNumber,
    onParsed: handlePartFormScanSuccess,
    mode: 'part-number',
    language,
  });

  const barcodeScanHandlers = useBarcodeInputHandlers({
    value: barcode,
    onValueChange: setBarcode,
    onParsed: handlePartFormScanSuccess,
    mode: 'barcode',
    language,
  });

  const descriptionScanHandlers = useBarcodeInputHandlers({
    value: description,
    onValueChange: setDescription,
    onParsed: handlePartFormScanSuccess,
    mode: 'description',
    language,
  });

  useGlobalHidBarcodeScanner({
    enabled: !partFormScannerOpen && !searchScannerOpen,
    language,
    onScan: (parsed) => {
      if (partModalOpen && modalMode !== 'add_to_rack') {
        handlePartFormScanSuccess(parsed);
      } else if (!partModalOpen) {
        onSearchQueryChange(parsed.partNumber);
      }
    },
  });

  const openAddPartModal = () => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = false;
    userEditedRackMinRef.current = false;
    setPartFormScannerOpen(false);
    setModalMode('add');
    setEditingPart(null);
    setEditingTargetBalance(null);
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
    const defaultRack = selectedFilterRack ?? activeRacks[0] ?? null;
    setSelectedRackId(defaultRack?.id ?? '');
    setRackText(defaultRack?.code ?? '');
    setOpeningQuantity('0');
    setStockAdjustDirection('IN');
    setRackMinStock('1');
    setSubmitKey(makeIdempotencyKey('open'));
    setFormError(null);
    setPartModalOpen(true);
  };

  const openEditPartModal = (part: Part, targetBalance: StockBalance | null = null) => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = true;
    userEditedRackMinRef.current = true;
    setPartFormScannerOpen(false);
    setModalMode('edit');
    setEditingPart(part);
    setEditingTargetBalance(targetBalance);
    setPartNumber(part.partNumber);
    setDescription(part.description);
    setBarcode(part.barcode);
    setCategory(part.category);
    setUnit(part.unit);
    setPartMinStock(String(part.partMinStock));
    setUnitPriceText(
      part.unitPrice !== undefined && part.unitPrice > 0
        ? String(part.unitPrice)
        : part.sellingRate !== undefined && part.sellingRate > 0
          ? String(part.sellingRate)
          : ''
    );
    setLastIssuedDate(part.lastIssuedDate ?? '');
    setSupersededBy(part.supersededBy ?? '');
    setReplacesPartNo(part.replacesPartNo ?? '');
    setAlternatePartNosText(formatAlternatePartNos(part.alternatePartNos));
    setCompatibleModels(part.compatibleModels ?? '');
    setSelectedRackId(targetBalance?.rackId ?? '');
    setRackText(targetBalance?.rackCode ?? '');
    setOpeningQuantity('0');
    setStockAdjustDirection('IN');
    setRackMinStock(targetBalance ? String(targetBalance.rackMinStock) : '0');
    setSubmitKey(makeIdempotencyKey('open'));
    setFormError(null);
    setPartModalOpen(true);
  };

  const openAddToRackModal = (part: Part) => {
    lastAutoDetectedPartIdRef.current = null;
    userEditedPartMinRef.current = true;
    userEditedRackMinRef.current = false;
    const stockedRackIds = new Set(
      balances.filter((b) => b.partId === part.id).map((b) => b.rackId)
    );
    const unstockedRack = activeRacks.find((r) => !stockedRackIds.has(r.id));

    setModalMode('add_to_rack');
    setEditingPart(part);
    setEditingTargetBalance(null);
    setPartNumber(part.partNumber);
    setDescription(part.description);
    setBarcode(part.barcode);
    setCategory(part.category);
    setUnit(part.unit);
    setPartMinStock(String(part.partMinStock));
    setUnitPriceText(
      part.unitPrice !== undefined && part.unitPrice > 0
        ? String(part.unitPrice)
        : part.sellingRate !== undefined && part.sellingRate > 0
          ? String(part.sellingRate)
          : ''
    );
    setLastIssuedDate(part.lastIssuedDate ?? '');
    setSupersededBy(part.supersededBy ?? '');
    setReplacesPartNo(part.replacesPartNo ?? '');
    setAlternatePartNosText(formatAlternatePartNos(part.alternatePartNos));
    setCompatibleModels(part.compatibleModels ?? '');
    const defaultRack =
      (selectedFilterRack && selectedFilterRack.active ? selectedFilterRack : null) ??
      unstockedRack ??
      activeRacks[0] ??
      null;
    const existingInDefaultRack = defaultRack
      ? balances.find((b) => b.partId === part.id && b.rackId === defaultRack.id)
      : undefined;
    setSelectedRackId(defaultRack?.id ?? '');
    setRackText(defaultRack?.code ?? '');
    setOpeningQuantity('1');
    setStockAdjustDirection('IN');
    setRackMinStock(
      existingInDefaultRack ? String(existingInDefaultRack.rackMinStock) : '1'
    );
    setSubmitKey(makeIdempotencyKey('open'));
    setFormError(null);
    setPartModalOpen(true);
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

  // Filtered Part Locator groups (O(N + M) multi-rack breakdown per Part Number + Cross-Ref Search)
  const locatorGroups = useMemo(() => {
    const q = deferredSearchQuery.trim();
    const groups: Array<{
      part: Part;
      partBalances: StockBalance[];
      totalQty: number;
      overallStatus: StockStatus;
      supersession: ReturnType<typeof resolveSupersessionInfo>;
    }> = [];

    for (const part of parts) {
      const allPartBals = balancesByPartId.get(part.id);
      if (multiRackOnly && (!allPartBals || allPartBals.length <= 1)) continue;

      const partBalances = !allPartBals
        ? []
        : rackFilter
          ? allPartBals.filter((b) => b.rackId === rackFilter)
          : allPartBals;

      if (rackFilter && partBalances.length === 0) continue;

      let totalQty = 0;
      for (const b of partBalances) {
        totalQty += Math.max(0, Number(b.currentBalance) || 0);
      }
      const overallStatus = computeStockStatus(totalQty, part.partMinStock);
      if (statusFilter !== 'all' && overallStatus !== statusFilter) continue;

      if (q && !partMatchesSearchQuery(part, q, allPartBals)) continue;

      const supersession = resolveSupersessionInfo({ part }, parts, balances);
      groups.push({ part, partBalances, totalQty, overallStatus, supersession });
    }
    return groups;
  }, [parts, balances, balancesByPartId, rackFilter, statusFilter, deferredSearchQuery, multiRackOnly]);

  // Live supersession / replacement alert for searched Part Number (including 0-stock or reverse-linked old parts)
  const searchSupersession = useMemo(() => {
    const q = deferredSearchQuery.trim();
    if (!q) return null;
    const info = resolveSupersessionInfo({ query: q }, parts, balances);
    if (!info.isSuperseded) return null;
    if (info.sourcePart && info.sourceStock > 0 && !info.sourcePart.supersededBy) return null;
    return info;
  }, [deferredSearchQuery, parts, balances]);

  // Filtered flat Rack Stock balances
  const filteredBalances = useMemo(() => {
    const q = deferredSearchQuery.trim();
    return balances.filter((b) => {
      if (rackFilter && b.rackId !== rackFilter) return false;
      const part = partMap.get(b.partId);
      const effectiveMin =
        b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
      const st = computeStockStatus(b.currentBalance, effectiveMin);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (q) {
        if (part) {
          if (!partMatchesSearchQuery(part, q, [b])) return false;
        } else {
          const ql = q.toLowerCase();
          const hit =
            b.partNumber.toLowerCase().includes(ql) ||
            b.partDescription.toLowerCase().includes(ql) ||
            b.barcode.toLowerCase().includes(ql) ||
            b.rackCode.toLowerCase().includes(ql);
          if (!hit) return false;
        }
      }
      return true;
    });
  }, [balances, partMap, rackFilter, statusFilter, deferredSearchQuery]);

  const totalResultCount =
    viewMode === 'locator' ? locatorGroups.length : filteredBalances.length;

  // Reset visible window when filters or view mode change so results stay snappy
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_ROWS);
  }, [viewMode, rackFilter, statusFilter, deferredSearchQuery]);

  // Automatically reveal next chunk as user scrolls near bottom of the list
  useEffect(() => {
    const node = loadMoreSentinelRef.current;
    if (!node || visibleCount >= totalResultCount) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(totalResultCount, prev + ROWS_PER_CHUNK));
        }
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visibleCount, totalResultCount, viewMode]);

  const visibleLocatorGroups = useMemo(
    () => locatorGroups.slice(0, visibleCount),
    [locatorGroups, visibleCount]
  );

  const visibleBalances = useMemo(
    () => filteredBalances.slice(0, visibleCount),
    [filteredBalances, visibleCount]
  );

  const handleSubmitPart = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!partNumber.trim() || !description.trim()) {
      setFormError(t('errMissingFields'));
      return;
    }

    const normalizedSubmittedPartNo = partNumber.trim().toUpperCase();
    if (modalMode === 'edit' && editingPart) {
      const duplicatePart = parts.find(
        (p) =>
          p.id !== editingPart.id &&
          p.partNumber.trim().toUpperCase() === normalizedSubmittedPartNo
      );
      if (duplicatePart) {
        setFormError(
          `Part Number "${normalizedSubmittedPartNo}" already exists in this store.`
        );
        return;
      }
    }

    const showRackSectionInModal =
      modalMode !== 'edit' || editingTargetBalance !== null;
    const resolvedRack = showRackSectionInModal
      ? resolveRackSelection({
          inputText: rackText,
          selectedRackId,
          racks,
          allowCreate: modalMode !== 'edit',
        })
      : null;
    const hasTargetRack = Boolean(resolvedRack);

    const qtyNum = Number(openingQuantity);
    if (showRackSectionInModal && hasTargetRack && (Number.isNaN(qtyNum) || qtyNum < 0)) {
      setFormError(t('errInvalidQuantity'));
      return;
    }

    const currentRackQty = selectedRackBalance?.currentBalance ?? 0;
    const effectiveAdjustDir: 'IN' | 'OUT' =
      targetPartForStock && stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
    if (
      showRackSectionInModal &&
      hasTargetRack &&
      effectiveAdjustDir === 'OUT' &&
      qtyNum > currentRackQty
    ) {
      setFormError(t('errInsufficientStock'));
      return;
    }

    if (modalMode === 'add_to_rack' && !resolvedRack) {
      setFormError(t('errMissingFields'));
      return;
    }

    const allowDirectStockEdit = isAdmin || !targetPartForStock;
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
        rackId: hasTargetRack && resolvedRack?.rackId ? resolvedRack.rackId : undefined,
        rackCode: hasTargetRack ? resolvedRack?.rackCode : undefined,
        openingQuantity:
          hasTargetRack && allowDirectStockEdit ? Math.max(0, qtyNum || 0) : undefined,
        stockAdjustDirection:
          hasTargetRack && allowDirectStockEdit ? effectiveAdjustDir : undefined,
        rackMinStock: hasTargetRack ? Math.max(0, Number(rackMinStock) || 0) : undefined,
        idempotencyKey: submitKey,
      });
      setPartModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const handleSubmitRackMin = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingBalMin) return;
    await onUpdateRackMin(editingBalMin, Number(rackMinInput) || 0);
    setEditingBalMin(null);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('inventoryTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('inventorySubtitle')}
          </p>
        </div>

        {canOperate && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0 self-start sm:self-auto">
            {onQuickAddRack && (
              <button
                type="button"
                onClick={onQuickAddRack}
                className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <Plus className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span>{t('addRack')}</span>
              </button>
            )}
            {selectedFilterRack && onOpenRackManager && (
              <button
                type="button"
                onClick={() => onOpenRackManager(selectedFilterRack.id)}
                className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <span>
                  {t('rackManagePartsBtn')} · {selectedFilterRack.code}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={openAddPartModal}
              className="rs-btn-primary min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>
                {selectedFilterRack
                  ? `${t('rackFilteredAddBtnPrefix')} ${selectedFilterRack.code}`
                  : t('addPart')}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Controls Bar */}
      <div className="space-y-3">
        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={inventorySearchHandlers.onChange}
              onKeyDown={inventorySearchHandlers.onKeyDown}
              onPaste={inventorySearchHandlers.onPaste}
              placeholder={t('quickLocatorSearchPlaceholderCross')}
              className="rs-input w-full min-h-[44px] pl-10 pr-10 py-2 rounded-lg text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                aria-label={t('reset')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors duration-150"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSearchScannerOpen(true);
                void onOpenScanner;
              }}
              className="rs-btn-secondary min-h-[44px] px-3.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Camera className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>{t('scanBarcode')}</span>
            </button>

            <select
              aria-label={t('filterByRack')}
              value={rackFilter}
              onChange={(e) => setRackFilter(e.target.value)}
              className="rs-input flex-1 sm:flex-initial min-h-[44px] px-3 py-2 rounded-lg text-sm text-slate-700 dark:text-slate-200"
            >
              <option value="">{t('filterByRack')}</option>
              {racks.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code}
                  {r.name && r.name !== r.code ? ` — ${r.name}` : ''}
                </option>
              ))}
            </select>

            <select
              aria-label={t('filterByStatus')}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | StockStatus)}
              className="rs-input flex-1 sm:flex-initial min-h-[44px] px-3 py-2 rounded-lg text-sm text-slate-700 dark:text-slate-200"
            >
              <option value="all">{t('filterByStatus')}</option>
              <option value="in_stock">{t('statusInStock')}</option>
              <option value="low_stock">{t('statusLowStock')}</option>
              <option value="out_of_stock">{t('statusOutOfStock')}</option>
            </select>
          </div>
        </div>

        {/* View Mode & Multi-Rack Filter Segmented Switch */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <div
              role="tablist"
              className="inline-flex p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'locator'}
                onClick={() => setViewMode('locator')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
                  viewMode === 'locator'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {t('viewModeLocator')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'ledger'}
                onClick={() => setViewMode('ledger')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
                  viewMode === 'ledger'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {t('viewModeLedger')}
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setMultiRackOnly((prev) => !prev);
                if (viewMode !== 'locator') setViewMode('locator');
              }}
              className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                multiRackOnly
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/70 dark:border-slate-700/70 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
              }`}
              title={t('multiRackFilterHint')}
            >
              <span>{t('multiRackFilter')}</span>
            </button>
          </div>

          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {viewMode === 'locator' ? locatorGroups.length : filteredBalances.length}
          </span>
        </div>

        {/* Live Counter Supersession Alert Banner */}
        {searchSupersession && (
          <div className="rs-reveal rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="text-xs sm:text-sm text-amber-950 dark:text-amber-100">
                <span className="font-semibold">{t('supersededByPrefix')}</span>{' '}
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {searchSupersession.replacementPartNumber}
                </span>{' '}
                —{' '}
                {searchSupersession.replacementPart ? (
                  <span className="font-mono tabular-nums font-medium">
                    {searchSupersession.replacementStock}{' '}
                    {searchSupersession.replacementRackText
                      ? `${t('inStockAtRackPhrase')} ${searchSupersession.replacementRackText}`
                      : t('noStockAtAnyRack')}
                  </span>
                ) : (
                  <span className="text-amber-800 dark:text-amber-300">
                    {t('notInCatalogYet')}
                  </span>
                )}
              </div>
            </div>
            {searchSupersession.replacementPart && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onSearchQueryChange(searchSupersession.replacementPartNumber)}
                  className="rs-btn-primary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('switchToReplacementBtn')}</span>
                </button>
                {canOperate && searchSupersession.replacementStock > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onJumpOperation(
                        'OUT',
                        searchSupersession.replacementPart!.id,
                        searchSupersession.replacementBestRackId
                      )
                    }
                    className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold text-blue-700 dark:text-blue-300"
                  >
                    {t('issueReplacementBtn')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mode 1: Smart Part Locator (Multi-rack breakdown per Part Number) */}
      {viewMode === 'locator' ? (
        locatorGroups.length === 0 ? (
          <div className="rs-surface rounded-md p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {t('noData')}
            </p>
            {(searchQuery || rackFilter || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  onSearchQueryChange('');
                  setRackFilter('');
                  setStatusFilter('all');
                }}
                className="rs-btn-secondary px-4 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                {t('clearFilters')}
              </button>
            )}
          </div>
        ) : (
          <div className="rs-surface rounded-md overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-3.5 pl-4 pr-3 whitespace-nowrap">{t('partNumber')}</th>
                    <th className="py-3.5 px-3">{t('partDescription')}</th>
                    <th className="py-3.5 px-3">{t('rackLocationsStock')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('totalQty')}</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('stockStatus')}</th>
                    {canOperate && (
                      <th className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">{t('actions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {visibleLocatorGroups.map(({ part, partBalances, totalQty, overallStatus, supersession }) => (
                    <tr
                      key={part.id}
                      className="rs-table-row"
                    >
                      <td className="py-3.5 pl-4 pr-3 whitespace-nowrap align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {part.partNumber}
                          </span>
                          {supersession.isSuperseded && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                              {t('badgeSuperseded')}
                            </span>
                          )}
                          {supersession.hasInStockAlternate && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[10px] font-semibold">
                              {t('badgeAltAvailable')}
                            </span>
                          )}
                        </div>
                        {part.category && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {part.category}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top max-w-xs">
                        <div className="font-medium text-slate-900 dark:text-slate-100 text-xs">
                          {part.description}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {part.barcode && <span className="font-mono">{t('barcodeShort')} {part.barcode}</span>}
                          <span className="tabular-nums">{t('minShort')} {part.partMinStock} {part.unit}</span>
                        </div>
                        {part.compatibleModels && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                            <span className="font-semibold">{t('modelsPrefix')}:</span> {part.compatibleModels}
                          </div>
                        )}
                        {part.replacesPartNo && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 font-mono">
                            <span className="font-sans font-semibold">{t('replacesPrefix')}:</span> {part.replacesPartNo}
                          </div>
                        )}
                        {(part.alternatePartNos?.length ?? 0) > 0 && (
                          <div className="text-[11px] text-blue-700 dark:text-blue-300 mt-0.5 font-mono">
                            <span className="font-sans font-semibold">{t('alternatesPrefix')}:</span>{' '}
                            {formatAlternatePartNos(part.alternatePartNos)}
                          </div>
                        )}
                        {supersession.isSuperseded && (
                          <div className="mt-1.5 px-2 py-1 rounded-md border border-amber-200 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/35 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                            <div>
                              {t('supersededByPrefix')}{' '}
                              <strong className="font-mono">{supersession.replacementPartNumber}</strong>
                              {supersession.replacementPart
                                ? ` — ${supersession.replacementStock} ${
                                    supersession.replacementRackText
                                      ? `${t('inStockAtRackPhrase')} ${supersession.replacementRackText}`
                                      : t('noStockAtAnyRack')
                                  }`
                                : ` (${t('notInCatalogYet')})`}
                            </div>
                            {supersession.replacementPart && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onSearchQueryChange(supersession.replacementPartNumber)}
                                  className="px-2 py-0.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-semibold transition-colors duration-150"
                                >
                                  {t('switchToReplacementBtn')}
                                </button>
                                {canOperate && supersession.replacementStock > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onJumpOperation(
                                        'OUT',
                                        supersession.replacementPart!.id,
                                        supersession.replacementBestRackId
                                      )
                                    }
                                    className="px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 font-semibold hover:bg-blue-50 transition-colors duration-150"
                                  >
                                    {t('issueReplacementBtn')}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        {partBalances.length === 0 ? (
                          <span className="text-xs text-slate-400">{t('noRacksStocked')}</span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {partBalances.map((b) => {
                              const effMin = b.rackMinStock > 0 ? b.rackMinStock : part.partMinStock;
                              const rackSt = computeStockStatus(b.currentBalance, effMin);
                              return (
                                <div
                                  key={b.id}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/70 dark:border-slate-700/70 font-mono text-[11px]"
                                >
                                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                                    {b.rackCode}:
                                  </span>
                                  <span className={`font-bold tabular-nums ${statusColor(rackSt)}`}>
                                    {b.currentBalance} {part.unit}
                                  </span>
                                  {isAdmin && (
                                    <div className="flex items-center gap-0.5 ml-1 pl-1 border-l border-slate-300 dark:border-slate-700">
                                      <button
                                        type="button"
                                        onClick={() => onJumpOperation('IN', b.partId, b.rackId)}
                                        title={t('quickIn')}
                                        className="px-1 text-blue-600 hover:text-blue-800 dark:text-blue-400 font-bold transition-transform active:scale-90"
                                      >
                                        +
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onJumpOperation('OUT', b.partId, b.rackId)}
                                        title={t('quickOut')}
                                        className="px-1 text-amber-600 hover:text-amber-800 dark:text-amber-400 font-bold transition-transform active:scale-90"
                                      >
                                        -
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onDeleteBalance(b)}
                                        aria-label={`${t('rackDeleteFromRackBtn')} ${b.partNumber} ${b.rackCode}`}
                                        title={t('rackDeleteFromRackBtn')}
                                        className="px-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 text-right font-mono text-xs font-semibold tabular-nums align-top whitespace-nowrap">
                        {totalQty} {part.unit}
                      </td>

                      <td className="py-3.5 px-3 text-xs font-semibold whitespace-nowrap align-top">
                        <span className={statusColor(overallStatus)}>{statusText(overallStatus)}</span>
                      </td>

                      {canOperate && (
                        <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap align-top">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => openAddToRackModal(part)}
                              title={t('addToRack')}
                              className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors active:scale-95"
                            >
                              {t('addRackShort')}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openEditPartModal(
                                  part,
                                  selectedFilterRack
                                    ? partBalances.find((b) => b.rackId === selectedFilterRack.id) ??
                                        null
                                    : null
                                )
                              }
                              aria-label={t('editPart')}
                              title={t('editPart')}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => onDeletePart(part)}
                                aria-label={t('delete')}
                                title={t('delete')}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : (
        /* Mode 2: 8-Column Flat Rack Stock Table */
        <div className="rs-surface rounded-md overflow-hidden">
          {filteredBalances.length === 0 ? (
            <p className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {t('noData')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-3.5 pl-5 pr-3 whitespace-nowrap">{t('partNumber')}</th>
                    <th className="py-3.5 px-3">{t('partDescription')}</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('rackNumber')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('totalIn')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('totalOut')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">
                      {t('currentBalance')}
                    </th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">
                      {t('minimumStock')}
                    </th>
                    <th className="py-3.5 pl-3 pr-5 whitespace-nowrap">{t('stockStatus')}</th>
                    {canOperate && (
                      <th className="py-3.5 pl-2 pr-5 text-right whitespace-nowrap">{t('actions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {visibleBalances.map((b) => {
                    const part = partMap.get(b.partId);
                    const effMin =
                      b.rackMinStock > 0 ? b.rackMinStock : part?.partMinStock ?? 0;
                    const st = computeStockStatus(b.currentBalance, effMin);
                    return (
                      <tr
                        key={b.id}
                        className="rs-table-row"
                      >
                        <td className="py-3 pl-5 pr-3 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span>{b.partNumber}</span>
                            {part?.supersededBy && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-sans font-semibold">
                                {t('badgeSuperseded')}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-700 dark:text-slate-300 max-w-xs truncate">
                          {b.partDescription}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs font-semibold whitespace-nowrap">
                          {b.rackCode}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums">
                          {b.totalIn}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums">
                          {b.totalOut}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <span>{b.currentBalance}</span>
                            {canOperate && (
                              <div className="inline-flex items-center gap-0.5 ml-1">
                                <button
                                  type="button"
                                  onClick={() => onJumpOperation('IN', b.partId, b.rackId)}
                                  title={t('quickIn')}
                                  className="w-5 h-5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-blue-600 dark:text-blue-400 font-mono font-bold text-[11px] hover:bg-blue-50 flex items-center justify-center"
                                >
                                  +
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onJumpOperation('OUT', b.partId, b.rackId)}
                                  title={t('quickOut')}
                                  className="w-5 h-5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-amber-600 dark:text-amber-400 font-mono font-bold text-[11px] hover:bg-amber-50 flex items-center justify-center"
                                >
                                  -
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <span>{effMin}</span>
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
                        <td className="py-3 pl-3 pr-5 text-xs font-semibold whitespace-nowrap">
                          <span className={statusColor(st)}>{statusText(st)}</span>
                        </td>
                        {canOperate && (
                          <td className="py-3 pl-2 pr-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              {part && (
                                <button
                                  type="button"
                                  onClick={() => openEditPartModal(part, b)}
                                  aria-label={`${t('editPart')} ${b.partNumber}`}
                                  title={t('editPart')}
                                  className="min-h-[32px] min-w-[32px] rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteBalance(b)}
                                  aria-label={`${t('deleteStockEntry')} ${b.partNumber} ${b.rackCode}`}
                                  title={t('deleteStockEntry')}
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
      )}

      {/* Progressive Auto-Load Footer for Large Inventories */}
      {totalResultCount > visibleCount && (
        <div
          ref={loadMoreSentinelRef}
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs"
        >
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
            {t('showingLabel')} {visibleCount} {t('ofLabel')} {totalResultCount}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setVisibleCount((prev) => Math.min(totalResultCount, prev + ROWS_PER_CHUNK))
              }
              className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg font-semibold text-slate-700 dark:text-slate-200"
            >
              {t('loadMorePrefix')} {Math.min(ROWS_PER_CHUNK, totalResultCount - visibleCount)} {t('loadMoreSuffix')}
            </button>
            <button
              type="button"
              onClick={() => setVisibleCount(totalResultCount)}
              className="rs-btn-secondary min-h-[34px] px-3 py-1.5 rounded-lg font-medium text-blue-700 dark:text-blue-400"
            >
              {t('showAll')} ({totalResultCount})
            </button>
          </div>
        </div>
      )}

      {/* Add / Edit Part Modal (with Rack Selection & Opening Quantity) */}
      {partModalOpen && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPartModalOpen(false);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-xl sm:rounded-xl max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-display font-semibold">
                {modalMode === 'edit'
                  ? t('editPart')
                  : modalMode === 'add_to_rack'
                    ? `${t('addToRack')} · ${editingPart?.partNumber}`
                    : t('addPart')}
              </h2>
              <button
                type="button"
                onClick={() => setPartModalOpen(false)}
                aria-label={t('close')}
                className="min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors duration-150"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              id="part-form"
              onSubmit={handleSubmitPart}
              className="overflow-y-auto p-5 space-y-4"
            >
              {formError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              {matchedExistingPart && (
                <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-800 dark:text-blue-200 space-y-2">
                  <p>{t('existingPartHint')}</p>
                  {matchedExistingBestRack && matchedExistingBestRack.allRacks.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[11px] text-blue-900 dark:text-blue-100">
                        {t('currentlyStockedInLabel')}
                      </span>
                      {matchedExistingBestRack.allRacks.map((rb) => {
                        const isSelected =
                          (selectedRackId && selectedRackId === rb.rackId) ||
                          rackText.trim().toUpperCase() === rb.rackCode;
                        return (
                          <button
                            key={rb.rackId}
                            type="button"
                            onClick={() => {
                              setSelectedRackId(rb.rackId);
                              setRackText(rb.rackCode);
                              setRackMinStock(String(rb.rackMinStock));
                              if (rb.currentBalance <= 0) {
                                setStockAdjustDirection('IN');
                              }
                            }}
                            className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border transition-colors ${
                              isSelected
                                ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-500 dark:border-blue-500'
                                : 'bg-white dark:bg-slate-900 text-blue-800 dark:text-blue-200 border-blue-300 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                            }`}
                          >
                            {rb.rackCode}: {rb.currentBalance} {unit}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {modalMode !== 'add_to_rack' && (
                <>
                  <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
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
                      onClick={() => setPartFormScannerOpen(true)}
                      className="rs-btn-primary min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Camera className="w-4 h-4" aria-hidden="true" />
                      <span>{t('scanBarcode')}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('partNumber')}
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={512}
                        value={partNumber}
                        onChange={partNumberScanHandlers.onChange}
                        onKeyDown={partNumberScanHandlers.onKeyDown}
                        onPaste={partNumberScanHandlers.onPaste}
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
                        onChange={barcodeScanHandlers.onChange}
                        onKeyDown={barcodeScanHandlers.onKeyDown}
                        onPaste={barcodeScanHandlers.onPaste}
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
                      onChange={descriptionScanHandlers.onChange}
                      onKeyDown={descriptionScanHandlers.onKeyDown}
                      onPaste={descriptionScanHandlers.onPaste}
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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

                  {/* Unit Price & Last Issued Date (FSN Valuation & Ageing) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

                  {/* Superseded & Cross-Reference Linking Fields */}
                  <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3">
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {t('partLinkingSectionTitle')}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('partSupersededByLabel')}
                        </label>
                        <input
                          type="text"
                          maxLength={80}
                          value={supersededBy}
                          onChange={(e) => setSupersededBy(e.target.value.toUpperCase())}
                          placeholder={t('partSupersededByPlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('partReplacesOldLabel')}
                        </label>
                        <input
                          type="text"
                          maxLength={80}
                          value={replacesPartNo}
                          onChange={(e) => setReplacesPartNo(e.target.value.toUpperCase())}
                          placeholder={t('partReplacesOldPlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('partAlternatesLabel')}
                        </label>
                        <input
                          type="text"
                          maxLength={300}
                          value={alternatePartNosText}
                          onChange={(e) => setAlternatePartNosText(e.target.value.toUpperCase())}
                          placeholder={t('partAlternatesPlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('partCompatibleModelsLabel')}
                        </label>
                        <input
                          type="text"
                          maxLength={300}
                          value={compatibleModels}
                          onChange={(e) => setCompatibleModels(e.target.value)}
                          placeholder={t('partCompatibleModelsPlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Rack Number & Opening / Plus-Minus Quantity (shown for Add Part, Add to Rack, or Rack-specific Edit) */}
              {(modalMode !== 'edit' || editingTargetBalance !== null) && (() => {
                const hasRackSelected = Boolean(selectedRackId || rackText.trim());
                const currentRackQty = selectedRackBalance?.currentBalance ?? 0;
                const parsedQty = Math.max(0, Number(openingQuantity) || 0);
                const canDirectAdjustStock = isAdmin || !targetPartForStock;
                const canDeduct = Boolean(isAdmin && targetPartForStock && currentRackQty > 0);
                const effectiveDir: 'IN' | 'OUT' =
                  canDeduct && stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
                const projectedQty =
                  effectiveDir === 'OUT'
                    ? currentRackQty - parsedQty
                    : currentRackQty + parsedQty;

                return (
                  <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {t('openingStockSection')}
                      </p>
                      {targetPartForStock && hasRackSelected && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono font-semibold tabular-nums">
                            {t('currentRackStockLabel')} {currentRackQty} {unit}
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
                      )}
                    </div>

                    {targetPartForStock && hasRackSelected && canDeduct && (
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

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('rackNumber')}
                        </label>
                        <RackComboInput
                          t={t}
                          racks={activeRacks}
                          selectedRackId={selectedRackId}
                          rackText={rackText}
                          allowCreate={true}
                          allowEmpty={modalMode === 'add'}
                          required={modalMode === 'add_to_rack'}
                          balanceByRackId={targetPartBalanceByRackId}
                          unitLabel={unit}
                          ariaLabel={t('rackNumber')}
                          onChange={({ rackId, rackText: nextText }) => {
                            setSelectedRackId(rackId);
                            setRackText(nextText);
                            if (targetPartForStock) {
                              const nextBal = findPartBalanceForRackSelection(
                                targetPartBalances,
                                rackId,
                                nextText
                              );
                              if (nextBal) {
                                setRackMinStock(String(nextBal.rackMinStock));
                              } else if (!userEditedRackMinRef.current) {
                                setRackMinStock('1');
                              }
                              if (!nextBal || nextBal.currentBalance <= 0) {
                                setStockAdjustDirection('IN');
                              }
                            }
                          }}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {targetPartForStock
                            ? t('adjustQuantityLabel')
                            : t('openingQuantity')}
                        </label>
                        {!canDirectAdjustStock ? (
                          <div className="min-h-[42px] px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] font-medium text-amber-800 dark:text-amber-200 flex items-center">
                            {language === 'hi'
                              ? 'एडजस्ट करने के लिए Admin अनुमोदन अनुरोध भेजें'
                              : 'Requires Admin approval request'}
                          </div>
                        ) : targetPartForStock ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={t('qtyMinusAction')}
                              disabled={
                                !hasRackSelected ||
                                (!canDeduct && parsedQty === 0) ||
                                (effectiveDir === 'OUT' && parsedQty >= currentRackQty)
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
                                    String(Math.min(currentRackQty, parsedQty + 1))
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
                              max={effectiveDir === 'OUT' ? currentRackQty : undefined}
                              step="any"
                              disabled={!hasRackSelected}
                              value={openingQuantity}
                              onChange={(e) => setOpeningQuantity(e.target.value)}
                              className="rs-input w-full min-h-[42px] px-2.5 py-2 rounded-xl text-sm font-mono tabular-nums text-center disabled:opacity-50"
                            />
                            <button
                              type="button"
                              aria-label={t('qtyPlusAction')}
                              disabled={!hasRackSelected}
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
                              className="rs-btn-secondary min-h-[42px] min-w-[40px] px-2.5 rounded-xl flex items-center justify-center text-emerald-700 dark:text-emerald-400 disabled:opacity-40"
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="any"
                            disabled={!hasRackSelected}
                            value={openingQuantity}
                            onChange={(e) => setOpeningQuantity(e.target.value)}
                            className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums disabled:opacity-50"
                          />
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
                          disabled={!hasRackSelected}
                          value={rackMinStock}
                          onChange={(e) => {
                            userEditedRackMinRef.current = true;
                            setRackMinStock(e.target.value);
                          }}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums disabled:opacity-50"
                        />
                      </div>
                    </div>
                  </div>
                );
              })()}
            </form>

            {formError && (
              <div className="mx-5 mb-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 break-words">
                {formError}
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
                form="part-form"
                disabled={saving}
                className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"
              >
                {saving ? t('saving') : t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rack Minimum Stock Modal */}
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

      {/* Part Form Barcode Scanner Modal (fills ONLY Part Number & Description from Tata '#' or any 1D/2D barcode) */}
      <BarcodeScannerModal
        isOpen={partModalOpen && partFormScannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setPartFormScannerOpen(false)}
        onScanSuccess={handlePartFormScanSuccess}
      />

      {/* Inventory Search Barcode Scanner Modal (stays on Inventory screen) */}
      <BarcodeScannerModal
        isOpen={searchScannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setSearchScannerOpen(false)}
        onScanSuccess={(scanned) => {
          onSearchQueryChange(scanned.partNumber);
        }}
      />
    </div>
  );
}
