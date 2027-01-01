import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Droplets,
  FileSpreadsheet,
  History,
  Lock,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  isRunningInsideIframe,
  triggerPrintableIframePrint,
} from '../lib/dailyReportPrint.ts';
import { triggerXlsxDownload } from '../lib/spreadsheetWorkbook.ts';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  LUBRICANT_GRADE_PRESETS,
  PACK_CAPACITY_PRESETS,
  QUICK_DISPENSE_STEPS,
  addStockToDrum,
  closeDrumWithReconciliation,
  collectMonthlyDispenseLogs,
  computeDrumMetrics,
  createLubricantDrumRecord,
  deleteDispenseLogEntry,
  dispenseFromDrum,
  exportLubricantAuditToExcel,
  getDisplayOilGrade,
  getDrumLevelIndicator,
  previewDrumClosingVariance,
  reopenLubricantDrum,
  roundLubricantQty,
  suggestContainerId,
  updateDispenseLogEntry,
  updateLubricantDrumDetails,
} from '../lib/lubricantUtils.ts';
import { getIstDateIso, getIstMonthIso } from '../lib/dateUtils.ts';
import { sanitizeRackCode } from '../lib/inputSanitizer.ts';
import { resolvePartByCodeOrCrossRef } from '../lib/partLinkingUtils.ts';
import { resolveRackSelection } from '../lib/rackSelectionUtils.ts';
import type {
  Language,
  LubricantDispenseLog,
  LubricantDrum,
  LubricantUnitLabel,
  Part,
  Rack,
  UserProfile,
} from '../types/rackstock.ts';
import { RackComboInput } from './RackComboInput.tsx';

type LubricantTab = 'ACTIVE' | 'CLOSED' | 'LOGS';

interface LubricantsViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  organizationId: string;
  currentUser: UserProfile;
  drums: LubricantDrum[];
  parts: Part[];
  racks: Rack[];
  canOperate: boolean;
  onSaveDrum: (drum: LubricantDrum, actionLabel?: string) => Promise<void>;
  onDeleteDrum: (drum: LubricantDrum) => Promise<void>;
  onShowToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

function todayIso(): string {
  return getIstDateIso();
}

function currentMonthIso(): string {
  return getIstMonthIso();
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildRemainingOilPrintableHtml(params: {
  drums: LubricantDrum[];
  language?: Language;
}): string {
  const { drums, language = 'en' } = params;
  const activeDrums = drums.filter((d) => d.status === 'ACTIVE');
  const generatedAt = new Date().toLocaleString();

  const bodyRows =
    activeDrums.length === 0
      ? `<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">No active oil drums in stock.</td></tr>`
      : activeDrums
          .map((d, i) => {
            const m = computeDrumMetrics(d);
            const u = d.unitLabel || 'L';
            const partNo = d.partNumber || `OIL-${d.oilGrade.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;
            return `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td><strong>${escapeHtml(d.containerId)}</strong></td>
            <td class="mono">${escapeHtml(partNo)}</td>
            <td>${escapeHtml(d.oilGrade)}</td>
            <td>${escapeHtml(d.rackLocation)}</td>
            <td style="text-align:right;">${d.unitRate > 0 ? `₹${d.unitRate.toFixed(2)}` : '—'}</td>
            <td style="text-align:right;font-weight:bold;color:${m.displayRemainingLitres > 0 ? '#047857' : '#dc2626'};">${m.displayRemainingLitres.toFixed(2)} ${u}</td>
          </tr>
        `;
          })
          .join('');

  return `<!doctype html>
  <html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <title>Oil Stock Summary Report</title>
    <style>
      @page { size: A4 landscape; margin: 12mm; }
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 20px; color: #0f172a; }
      h1 { font-size: 18px; text-align: center; margin-bottom: 4px; }
      p { text-align: center; font-size: 12px; color: #64748b; margin-top: 0; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 16px; }
      th, td { border: 1px solid #cbd5e1; padding: 7px 9px; text-align: left; }
      th { background: #f1f5f9; color: #334155; font-size: 10px; text-transform: uppercase; }
      .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    </style>
  </head>
  <body>
    <h1>RackStock Oil Stock Summary Report</h1>
    <p>Generated on: ${generatedAt}</p>
    <table>
      <thead>
        <tr>
          <th style="text-align:center;">#</th>
          <th>Container ID (DRM)</th>
          <th>Oil Part No</th>
          <th>Oil Name / Grade</th>
          <th>Rack Location</th>
          <th style="text-align:right;">Price (₹)</th>
          <th style="text-align:right;">Physical Stock Rem.</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  </body>
  </html>`;
}

export function LubricantsView({
  t,
  language = 'en',
  organizationId,
  currentUser,
  drums,
  parts,
  racks,
  canOperate,
  onSaveDrum,
  onDeleteDrum,
  onShowToast,
}: LubricantsViewProps) {
  const [activeTab, setActiveTab] = useState<LubricantTab>('ACTIVE');
  const [searchQuery, setSearchQuery] = useState('');
  const [monthFilter, setMonthFilter] = useState<string>(() => currentMonthIso());
  const [saving, setSaving] = useState(false);
  const [compactTableView, setCompactTableView] = useState(true);
  const [filterType, setFilterType] = useState<'month' | 'day'>('month');
  const [selectedDate, setSelectedDate] = useState(() => todayIso());
  const [oilSummaryModalOpen, setOilSummaryModalOpen] = useState(false);

  const handlePrintRemainingStock = async () => {
    const html = buildRemainingOilPrintableHtml({ drums, language });
    if (isRunningInsideIframe()) {
      if (onShowToast) onShowToast('Print preview blocked inside iframe.', 'info');
      return;
    }
    await triggerPrintableIframePrint(html);
  };

  const handleExportOilSummaryExcel = () => {
    const rows = activeDrums.map((d) => {
      const m = computeDrumMetrics(d);
      return {
        'Oil Part Number': d.partNumber || '',
        'Container ID': d.containerId,
        'Oil Name / Grade': d.oilGrade,
        'Rack Location': d.rackLocation,
        'Price (Unit Rate)': d.unitRate,
        'Remaining Physical Stock': `${m.displayRemainingLitres.toFixed(2)} ${d.unitLabel || 'L'}`,
      };
    });
    triggerXlsxDownload(
      [{ name: 'Oil_Stock_Summary', rows }],
      'RackStock_Oil_Stock_Summary.xlsx'
    );
  };

  // Open / Edit Drum Modal State
  const [openModalVisible, setOpenModalVisible] = useState(false);
  const [editingDrum, setEditingDrum] = useState<LubricantDrum | null>(null);
  const [oilGrade, setOilGrade] = useState<string>(LUBRICANT_GRADE_PRESETS[0].value);
  const [containerId, setContainerId] = useState('');
  const [partNumberInput, setPartNumberInput] = useState('');
  const [openingSyncedToCapacity, setOpeningSyncedToCapacity] = useState(true);
  const [capacityInput, setCapacityInput] = useState('210');
  const [remainingTargetInput, setRemainingTargetInput] = useState('210');
  const [unitLabel, setUnitLabel] = useState<LubricantUnitLabel>('L');
  const [rackLocation, setRackLocation] = useState('OIL-BAY-1');
  const [selectedRackId, setSelectedRackId] = useState('');
  const [openedDate, setOpenedDate] = useState(() => todayIso());
  const [unitRateInput, setUnitRateInput] = useState('');
  const [editActualLeftoverInput, setEditActualLeftoverInput] = useState('0');
  const [editClosedDate, setEditClosedDate] = useState('');
  const [editClosingRemarks, setEditClosingRemarks] = useState('');
  const [duplicateExistingDrum, setDuplicateExistingDrum] = useState<LubricantDrum | null>(null);
  const [openFormError, setOpenFormError] = useState<string | null>(null);

  // Add Stock / Top-Up Modal State
  const [addStockTarget, setAddStockTarget] = useState<LubricantDrum | null>(null);
  const [addQtyInput, setAddQtyInput] = useState('20');
  const [addStockDate, setAddStockDate] = useState(() => todayIso());
  const [addStockRateInput, setAddStockRateInput] = useState('');
  const [addStockRemarks, setAddStockRemarks] = useState('');
  const [addStockError, setAddStockError] = useState<string | null>(null);

  // Dispense Loose-Litre Modal State
  const [dispenseTarget, setDispenseTarget] = useState<LubricantDrum | null>(null);
  const [dispenseQtyInput, setDispenseQtyInput] = useState('1');
  const [dispenseDate, setDispenseDate] = useState(() => todayIso());
  const [vehicleOrJobCard, setVehicleOrJobCard] = useState('');
  const [technicianRemarks, setTechnicianRemarks] = useState('');
  const [dispenseError, setDispenseError] = useState<string | null>(null);

  // Edit Dispense Log Modal State
  const [editLogTarget, setEditLogTarget] = useState<{
    drum: LubricantDrum;
    log: LubricantDispenseLog;
  } | null>(null);
  const [editLogQtyInput, setEditLogQtyInput] = useState('');
  const [editLogDate, setEditLogDate] = useState('');
  const [editLogRateInput, setEditLogRateInput] = useState('');
  const [editLogVehicle, setEditLogVehicle] = useState('');
  const [editLogRemarks, setEditLogRemarks] = useState('');
  const [editLogError, setEditLogError] = useState<string | null>(null);
  const [confirmDeleteLogKey, setConfirmDeleteLogKey] = useState<string | null>(null);

  // Close / Empty Drum Reconciliation Modal State
  const [closeTarget, setCloseTarget] = useState<LubricantDrum | null>(null);
  const [actualLeftoverInput, setActualLeftoverInput] = useState('0');
  const [closingRemarks, setClosingRemarks] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);

  // Inline Delete Confirmation State
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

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

  const activeFilterKey = filterType === 'day' ? selectedDate : monthFilter;

  const monthlyLogs = useMemo(() => {
    const logs = collectMonthlyDispenseLogs(drums, activeFilterKey);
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
  }, [drums, activeFilterKey, searchQuery, language]);

  const kpiStats = useMemo(() => {
    let lowCount = 0;
    let totalRemainingBulk = 0;
    for (const d of activeDrums) {
      const m = computeDrumMetrics(d);
      if (m.isLowLevel) lowCount += 1;
      totalRemainingBulk += m.displayRemainingLitres;
    }

    const periodLogs = collectMonthlyDispenseLogs(drums, activeFilterKey);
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
    const clean = partNumberInput.trim();
    if (!clean) return null;
    const resolved = resolvePartByCodeOrCrossRef(clean, parts);
    if (
      resolved.matchedPart &&
      (resolved.matchedVia === 'partNumber' || resolved.matchedVia === 'barcode')
    ) {
      return resolved.matchedPart;
    }
    return null;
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

  const bayRackOptions = useMemo(() => {
    const existingCodes = new Set(racks.map((r) => r.code.trim().toUpperCase()));
    const presetBays = ['OIL-BAY-1', 'OIL-BAY-2', 'OIL-ROOM']
      .filter((code) => !existingCodes.has(code))
      .map(
        (code): Rack => ({
          id: `bay_${code}`,
          workspaceId: organizationId,
          organizationId,
          code,
          name: code,
          zone: 'Lubricants',
          notes: '',
          active: true,
          createdBy: 'system',
          createdAt: null,
          updatedAt: null,
        })
      );
    return [...presetBays, ...racks];
  }, [racks, organizationId]);

  const drumById = useMemo(() => {
    const map = new Map<string, LubricantDrum>();
    for (const d of drums) map.set(d.id, d);
    return map;
  }, [drums]);

  const handleOpenCreateModal = () => {
    const defaultPreset = LUBRICANT_GRADE_PRESETS[0];
    const defaultBay = 'OIL-BAY-1';
    const matchedRack = resolveRackSelection({
      inputText: defaultBay,
      racks: bayRackOptions,
      allowCreate: true,
    })?.matchedRack;

    setEditingDrum(null);
    setOilGrade(defaultPreset.value);
    setUnitLabel(defaultPreset.defaultUnit);
    setContainerId(suggestContainerId(defaultPreset.value, drums));
    setPartNumberInput('');
    setOpeningSyncedToCapacity(true);
    setCapacityInput('210');
    setRemainingTargetInput('210');
    setRackLocation(defaultBay);
    setSelectedRackId(matchedRack?.id ?? '');
    setOpenedDate(todayIso());
    setUnitRateInput('');
    setEditActualLeftoverInput('0');
    setEditClosedDate('');
    setEditClosingRemarks('');
    setDuplicateExistingDrum(null);
    setOpenFormError(null);
    setOpenModalVisible(true);
  };

  const handleOpenEditDrumModal = (drum: LubricantDrum) => {
    const metrics = computeDrumMetrics(drum);
    const matchedRack = resolveRackSelection({
      inputText: drum.rackLocation,
      racks: bayRackOptions,
      allowCreate: true,
    })?.matchedRack;

    setEditingDrum(drum);
    setOilGrade(drum.oilGrade);
    setUnitLabel(drum.unitLabel || 'L');
    setContainerId(drum.containerId);
    setPartNumberInput(drum.partNumber || '');
    setOpeningSyncedToCapacity(
      drum.status !== 'CLOSED' && metrics.openingStockLitres >= drum.capacityLitres - 0.001
    );
    setCapacityInput(String(drum.capacityLitres));
    setRemainingTargetInput(String(metrics.displayRemainingLitres));
    setRackLocation(drum.rackLocation || 'OIL-BAY-1');
    setSelectedRackId(matchedRack?.id ?? '');
    setOpenedDate(drum.openedDate || todayIso());
    setUnitRateInput(drum.unitRate > 0 ? String(drum.unitRate) : '0');
    setEditActualLeftoverInput(String(drum.actualLeftoverLitres ?? 0));
    setEditClosedDate(drum.closedDate || todayIso());
    setEditClosingRemarks(drum.closingRemarks || '');
    setDuplicateExistingDrum(null);
    setOpenFormError(null);
    setOpenModalVisible(true);
  };

  const handleCapacityInputChange = (nextVal: string) => {
    setCapacityInput(nextVal);
    if (openFormError) setOpenFormError(null);

    const parsedCap = roundLubricantQty(Number(nextVal));
    if (!editingDrum) {
      if (openingSyncedToCapacity) {
        setRemainingTargetInput(nextVal);
      }
      return;
    }

    if (editingDrum.status === 'CLOSED') {
      return;
    }

    if (!Number.isFinite(parsedCap) || parsedCap <= 0) {
      return;
    }

    const alreadyIssued = computeDrumMetrics(editingDrum).totalIssuedLitres;
    const currentRem = Number(remainingTargetInput);
    const safeRem = Number.isFinite(currentRem) && currentRem >= 0 ? roundLubricantQty(currentRem) : 0;

    if (openingSyncedToCapacity || roundLubricantQty(alreadyIssued + safeRem) > parsedCap + 0.001) {
      const adjustedRem = Math.max(0, roundLubricantQty(parsedCap - alreadyIssued));
      setOpeningSyncedToCapacity(true);
      setRemainingTargetInput(String(adjustedRem));
    }
  };

  const handleSubmitOpenDrum = async (e: FormEvent) => {
    e.preventDefault();
    setOpenFormError(null);
    setDuplicateExistingDrum(null);

    const cleanContainer = containerId.trim().toUpperCase();
    const rate = Math.max(0, Number(unitRateInput) || 0);
    const cleanRack = sanitizeRackCode(rackLocation) || 'OIL-BAY-1';

    const cap = roundLubricantQty(Number(capacityInput));
    if (!Number.isFinite(cap) || cap <= 0) {
      setOpenFormError(t('lubErrInvalidCapacity'));
      return;
    }

    const targetRem = roundLubricantQty(Number(remainingTargetInput));
    if (!Number.isFinite(targetRem) || targetRem < 0) {
      setOpenFormError(t('lubErrInvalidCapacity'));
      return;
    }

    const alreadyIssued = editingDrum ? computeDrumMetrics(editingDrum).totalIssuedLitres : 0;
    if (editingDrum && editingDrum.status === 'ACTIVE' && cap + 0.001 < alreadyIssued) {
      setOpenFormError(
        `${t('lubErrCapacityBelowIssued')} (${alreadyIssued.toFixed(2)} ${unitText(unitLabel)})`
      );
      return;
    }

    const nextOpeningBaseline =
      editingDrum?.status === 'CLOSED'
        ? Math.min(cap, roundLubricantQty(alreadyIssued + targetRem))
        : roundLubricantQty(alreadyIssued + targetRem);
    if (editingDrum?.status !== 'CLOSED' && nextOpeningBaseline > cap + 0.001) {
      const maxRem = Math.max(0, roundLubricantQty(cap - alreadyIssued));
      setOpenFormError(
        `${t('lubErrRemainingExceedsCapacity')} (Max: ${maxRem.toFixed(2)} ${unitText(unitLabel)})`
      );
      return;
    }

    const conflictingActive = activeDrums.find(
      (d) =>
        d.id !== editingDrum?.id &&
        d.containerId.trim().toUpperCase() === cleanContainer
    );
    if (conflictingActive) {
      setDuplicateExistingDrum(conflictingActive);
      setOpenFormError(t('lubErrDuplicateContainer'));
      return;
    }

    setSaving(true);
    try {
      const resolvedPartNum =
        partNumberInput.trim() ||
        matchedMasterPart?.partNumber ||
        `OIL-${oilGrade.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;

      if (editingDrum) {
        const updatedRecord = updateLubricantDrumDetails(editingDrum, {
          oilGrade,
          containerId: cleanContainer,
          partNumber: resolvedPartNum,
          partId: matchedMasterPart?.id,
          capacityLitres: cap,
          openingStockLitres: nextOpeningBaseline,
          unitLabel,
          rackLocation: cleanRack,
          openedDate,
          unitRate: rate,
          ...(editingDrum.status === 'CLOSED'
            ? {
                actualLeftoverLitres: Math.max(0, Number(editActualLeftoverInput) || 0),
                closedDate: editClosedDate,
                closingRemarks: editClosingRemarks,
              }
            : {}),
        });
        await onSaveDrum(updatedRecord, 'DRUM_UPDATED');
        setOpenModalVisible(false);
        setEditingDrum(null);
        onShowToast?.(`${t('lubToastDrumUpdated')} ${updatedRecord.containerId}`, 'success');
      } else {
        const record = createLubricantDrumRecord({
          organizationId,
          oilGrade,
          partNumber: resolvedPartNum,
          partId: matchedMasterPart?.id,
          containerId: cleanContainer,
          capacityLitres: cap,
          openingStockLitres: nextOpeningBaseline,
          unitLabel,
          rackLocation: cleanRack,
          openedDate,
          unitRate: rate,
          createdBy: currentUser.displayName || currentUser.email,
        });

        await onSaveDrum(record, 'DRUM_CREATED');
        setOpenModalVisible(false);
        setActiveTab('ACTIVE');
        onShowToast?.(`${t('lubToastDrumOpened')} ${record.containerId}`, 'success');
      }
    } catch (err) {
      setOpenFormError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const openAddStockModal = (drum: LubricantDrum) => {
    setAddStockTarget(drum);
    setAddQtyInput('20');
    setAddStockDate(todayIso());
    setAddStockRateInput(drum.unitRate > 0 ? String(drum.unitRate) : '');
    setAddStockRemarks('');
    setAddStockError(null);
  };

  const handleQuickAddTopUpQty = (step: number) => {
    const current = Number(addQtyInput);
    const base = Number.isFinite(current) && current > 0 ? current : 0;
    setAddQtyInput(String(roundLubricantQty(base + step)));
    setAddStockError(null);
  };

  const handleSubmitAddStock = async (e: FormEvent) => {
    e.preventDefault();
    if (!addStockTarget) return;
    setAddStockError(null);

    const qty = roundLubricantQty(Number(addQtyInput));
    if (!Number.isFinite(qty) || qty <= 0) {
      setAddStockError(t('lubErrInvalidAddQty'));
      return;
    }

    const parsedRate =
      addStockRateInput.trim() === '' ? addStockTarget.unitRate : Number(addStockRateInput);

    setSaving(true);
    try {
      const updatedDrum = addStockToDrum(addStockTarget, {
        addedLitres: qty,
        date: addStockDate,
        unitRate: Number.isFinite(parsedRate) && parsedRate >= 0 ? parsedRate : addStockTarget.unitRate,
        remarks: addStockRemarks,
        addedBy: currentUser.displayName || currentUser.email,
      });

      await onSaveDrum(updatedDrum, 'DRUM_REFILL');
      setAddStockTarget(null);
      onShowToast?.(
        `${t('lubToastStockAdded')} +${qty} ${unitText(updatedDrum.unitLabel)} (${updatedDrum.containerId})`,
        'success'
      );
    } catch (err) {
      setAddStockError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const handleReopenDrum = async (drum: LubricantDrum) => {
    setSaving(true);
    try {
      const reopened = reopenLubricantDrum(drum);
      await onSaveDrum(reopened, 'DRUM_REOPENED');
      setActiveTab('ACTIVE');
      onShowToast?.(`${t('lubToastDrumReopened')} ${reopened.containerId}`, 'success');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const openEditLogModal = (drum: LubricantDrum, log: LubricantDispenseLog) => {
    setEditLogTarget({ drum, log });
    setEditLogQtyInput(String(log.quantityLitres));
    setEditLogDate(log.date);
    setEditLogRateInput(String(log.unitRate));
    setEditLogVehicle(log.vehicleOrJobCard);
    setEditLogRemarks(log.technicianRemarks || '');
    setEditLogError(null);
  };

  const handleSubmitEditLog = async (e: FormEvent) => {
    e.preventDefault();
    if (!editLogTarget) return;
    setEditLogError(null);

    const qty = roundLubricantQty(Number(editLogQtyInput));
    if (!Number.isFinite(qty) || qty <= 0) {
      setEditLogError(t('lubErrInvalidDispenseQty'));
      return;
    }
    if (!editLogVehicle.trim()) {
      setEditLogError(t('lubErrVehicleRequired'));
      return;
    }

    const rate =
      editLogRateInput.trim() === ''
        ? editLogTarget.log.unitRate
        : Math.max(0, Number(editLogRateInput) || 0);

    setSaving(true);
    try {
      const updatedDrum = updateDispenseLogEntry(editLogTarget.drum, editLogTarget.log.id, {
        quantityLitres: qty,
        date: editLogDate,
        unitRate: rate,
        vehicleOrJobCard: editLogVehicle,
        technicianRemarks: editLogRemarks,
      });
      await onSaveDrum(updatedDrum, 'DRUM_LOG_EDITED');
      setEditLogTarget(null);
      onShowToast?.(t('lubToastLogUpdated'), 'success');
    } catch (err) {
      setEditLogError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDispenseLog = async (drum: LubricantDrum, logId: string) => {
    setSaving(true);
    try {
      const updatedDrum = deleteDispenseLogEntry(drum, logId);
      await onSaveDrum(updatedDrum, 'DRUM_LOG_DELETED');
      setConfirmDeleteLogKey(null);
      onShowToast?.(t('lubToastLogDeleted'), 'info');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : t('errorGeneric'), 'error');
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

      await onSaveDrum(updatedDrum, 'DRUM_DISPENSED');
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

      await onSaveDrum(closedDrum, 'DRUM_CLOSED');
      setCloseTarget(null);
      onShowToast?.(`${t('lubToastDrumClosed')} ${closedDrum.containerId}`, 'success');
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDrum = async (drum: LubricantDrum) => {
    setSaving(true);
    try {
      await onDeleteDrum(drum);
      setConfirmDeleteId(null);
      onShowToast?.(t('lubToastDrumDeleted'), 'info');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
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
            onClick={() => setOilSummaryModalOpen(true)}
            className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Droplets className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Oil Stock Summary</span>
          </button>

          <button
            type="button"
            onClick={handlePrintRemainingStock}
            className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Printer className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>Print Remaining Stock</span>
          </button>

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
            <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
              <button
                type="button"
                onClick={() => setFilterType('month')}
                className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                  filterType === 'month'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Month Wise
              </button>
              <button
                type="button"
                onClick={() => setFilterType('day')}
                className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                  filterType === 'day'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Day Wise
              </button>
            </div>

            {filterType === 'month' ? (
              <input
                type="month"
                aria-label={t('lubMonthFilterAria')}
                value={monthFilter}
                onChange={(e) => setMonthFilter(e.target.value)}
                className="rs-input min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-mono"
              />
            ) : (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="rs-input min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-mono"
              />
            )}

            <button
              type="button"
              onClick={() => {
                if (filterType === 'month') {
                  setMonthFilter(monthFilter ? '' : currentMonthIso());
                } else {
                  setSelectedDate(todayIso());
                }
              }}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Reset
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

      {/* Tab 1 & 2: Active or Closed Drums Table / Grid View */}
      {(activeTab === 'ACTIVE' || activeTab === 'CLOSED') && (
        <section className="rs-reveal rs-stagger-3 w-full space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {activeTab === 'ACTIVE' ? 'Active Oil Stock List' : 'Closed Oil Drums List'} ({filteredDrums.length})
            </p>
            <button
              type="button"
              onClick={() => setCompactTableView((prev) => !prev)}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <span>{compactTableView ? 'Switch to Card Grid View' : 'Switch to Row-Wise Table View'}</span>
            </button>
          </div>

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
          ) : compactTableView ? (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 shadow-xs">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 font-semibold text-slate-700 dark:text-slate-300">
                    <th className="py-3 px-3 text-center">#</th>
                    <th className="py-3 px-3">Container ID</th>
                    <th className="py-3 px-3">Oil Part No</th>
                    <th className="py-3 px-3">Oil Grade</th>
                    <th className="py-3 px-3">Rack Location</th>
                    <th className="py-3 px-3 text-right">Capacity</th>
                    <th className="py-3 px-3 text-right">Issued</th>
                    <th className="py-3 px-3 text-right">Remaining Stock</th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredDrums.map((drum, idx) => {
                    const metrics = computeDrumMetrics(drum);
                    const u = unitText(drum.unitLabel || 'L');
                    const levelIndicator = getDrumLevelIndicator(metrics, drum.status);
                    const partNo = drum.partNumber || `OIL-${drum.oilGrade.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;

                    return (
                      <tr key={drum.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 text-center font-mono text-slate-400">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-mono font-bold text-blue-700 dark:text-blue-400">{drum.containerId}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300 font-semibold">{partNo}</td>
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100">{getDisplayOilGrade(drum.oilGrade, language)}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">{drum.rackLocation}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{metrics.capacityLitres.toFixed(1)} {u}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{metrics.totalIssuedLitres.toFixed(1)} {u}</td>
                        <td className={`py-2.5 px-3 text-right font-mono font-bold tabular-nums ${levelIndicator.textClass}`}>
                          {metrics.displayRemainingLitres.toFixed(1)} {u} ({metrics.remainingPercent.toFixed(0)}%)
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {drum.status === 'ACTIVE' && canOperate ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={metrics.displayRemainingLitres <= 0}
                                onClick={() => openDispenseModal(drum)}
                                className="px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-semibold text-[11px] disabled:opacity-50"
                              >
                                {t('lubIssueLooseBtn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => openAddStockModal(drum)}
                                className="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-semibold text-[11px]"
                              >
                                + Add
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400 font-mono text-[11px]">Closed</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 w-full">
              {filteredDrums.map((drum) => {
                const metrics = computeDrumMetrics(drum);
                const u = unitText(drum.unitLabel || 'L');
                const levelIndicator = getDrumLevelIndicator(metrics, drum.status);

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
                        <div className="shrink-0 flex items-center gap-1">
                          {confirmDeleteId === drum.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteDrum(drum)}
                                className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50"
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
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenEditDrumModal(drum)}
                                aria-label={t('lubEditDrumBtn')}
                                title={t('lubEditDrumBtn')}
                                className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-blue-950/40 transition-colors"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(drum.id)}
                                aria-label={t('delete')}
                                title={t('delete')}
                                className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Visual Progress Bar & Litre Readout */}
                    <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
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
                        <div className="sm:text-right">
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('lubRemainingLabel')}
                          </p>
                          <p
                            className={`font-mono font-bold tabular-nums ${levelIndicator.textClass}`}
                          >
                            {metrics.displayRemainingLitres.toFixed(2)} {u} ({metrics.remainingPercent.toFixed(0)}%)
                          </p>
                        </div>
                      </div>

                      <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${levelIndicator.barClass}`}
                          style={{ width: `${levelIndicator.widthPercent}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        <button
                          type="button"
                          disabled={(drum.dispenseLogs ?? []).length === 0}
                          onClick={() => {
                            setSearchQuery(drum.containerId);
                            setMonthFilter('');
                            setActiveTab('LOGS');
                          }}
                          className="hover:text-blue-700 dark:hover:text-blue-400 disabled:hover:text-slate-500 underline-offset-2 hover:underline disabled:no-underline"
                        >
                          {(drum.dispenseLogs ?? []).length} {t('lubPoursCountSuffix')}
                        </button>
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
                      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={metrics.displayRemainingLitres <= 0}
                          onClick={() => openDispenseModal(drum)}
                          className="col-span-2 sm:flex-1 rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                        >
                          <Droplets className="w-4 h-4" aria-hidden="true" />
                          <span>{t('lubIssueLooseBtn')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openAddStockModal(drum)}
                          className="min-h-[42px] px-3.5 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          <span>{t('lubAddStockBtn')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenEditDrumModal(drum)}
                          className="rs-btn-secondary min-h-[42px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                          <span>{t('lubEditDrumBtn')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openCloseDrumModal(drum)}
                          className="col-span-2 sm:col-span-1 rs-btn-secondary min-h-[42px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-4 h-4 text-slate-500" aria-hidden="true" />
                          <span>{t('lubCloseDrumBtn')}</span>
                        </button>
                      </div>
                    )}

                    {/* Action Buttons for Closed Drum */}
                    {drum.status === 'CLOSED' && canOperate && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleOpenEditDrumModal(drum)}
                          className="rs-btn-secondary flex-1 min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                          <span>{t('lubEditDrumBtn')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleReopenDrum(drum)}
                          className="rs-btn-secondary flex-1 min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{t('lubReopenDrumBtn')}</span>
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
                    {canOperate && (
                      <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">{t('lubLogColActions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {monthlyLogs.map((row) => {
                    const parentDrum = drumById.get(row.drumId);
                    return (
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
                        {canOperate && (
                          <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                            {parentDrum && (
                              confirmDeleteLogKey === row.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteDispenseLog(parentDrum, row.id)}
                                    className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                                  >
                                    {t('confirm')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteLogKey(null)}
                                    className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px]"
                                  >
                                    {t('cancel')}
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openEditLogModal(parentDrum, row)}
                                    aria-label={t('edit')}
                                    title={t('edit')}
                                    className="min-h-[32px] min-w-[32px] rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteLogKey(row.id)}
                                    aria-label={t('delete')}
                                    title={t('delete')}
                                    className="min-h-[32px] min-w-[32px] rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )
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
        </section>
      )}

      {/* Modal 1: Open / Edit Bulk Drum */}
      {openModalVisible && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) {
              setOpenModalVisible(false);
              setEditingDrum(null);
            }
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {editingDrum ? t('lubModalEditTitle') : t('lubModalOpenTitle')}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setOpenModalVisible(false);
                  setEditingDrum(null);
                }}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitOpenDrum} className="p-5 space-y-4 overflow-y-auto">
              {openFormError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 space-y-2">
                  <p>{openFormError}</p>
                  {duplicateExistingDrum && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = duplicateExistingDrum;
                        setOpenModalVisible(false);
                        handleOpenEditDrumModal(target);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>{t('lubSwitchToExistingDrumBtn')}</span>
                    </button>
                  )}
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
                          if (!editingDrum) {
                            setContainerId(suggestContainerId(preset.value, drums));
                          }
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
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t('lubOptionalPartLabel')}
                  </label>
                  {partNumberInput.trim() && (
                    <button
                      type="button"
                      onClick={() => setPartNumberInput('')}
                      className="text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                    >
                      {t('reset')}
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  maxLength={80}
                  value={partNumberInput}
                  onChange={(e) => setPartNumberInput(e.target.value.toUpperCase())}
                  placeholder={t('lubOptionalPartPlaceholder')}
                  className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono uppercase"
                />
                {matchedMasterPart && (
                  <p className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                    {matchedMasterPart.description}
                    {typeof matchedMasterPart.unitPrice === 'number' && matchedMasterPart.unitPrice > 0
                      ? ` · ₹${matchedMasterPart.unitPrice}`
                      : ''}
                  </p>
                )}
                {partSuggestions.length > 0 && (
                  <div className="mt-1 rs-surface rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden max-h-36 overflow-y-auto">
                    {partSuggestions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setPartNumberInput(p.partNumber);
                          if (
                            typeof p.unitPrice === 'number' &&
                            p.unitPrice > 0 &&
                            (!unitRateInput || unitRateInput === '0')
                          ) {
                            setUnitRateInput(String(p.unitPrice));
                          }
                        }}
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
                          onClick={() => handleCapacityInputChange(String(presetCap))}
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
                      min={0.01}
                      step="any"
                      value={capacityInput}
                      onChange={(e) => handleCapacityInputChange(e.target.value)}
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

              {(() => {
                const previewCap = Math.max(0, roundLubricantQty(Number(capacityInput) || 0));
                const isClosedEdit = editingDrum?.status === 'CLOSED';
                const previewIssued = editingDrum
                  ? computeDrumMetrics(editingDrum).totalIssuedLitres
                  : 0;
                const previewRemInput = Math.max(
                  0,
                  roundLubricantQty(Number(remainingTargetInput) || 0)
                );
                const maxAllowedRem = Math.max(0, roundLubricantQty(previewCap - previewIssued));
                const capacityBelowIssued =
                  Boolean(editingDrum) &&
                  !isClosedEdit &&
                  previewCap > 0 &&
                  previewCap + 0.001 < previewIssued;
                const previewBaseline = roundLubricantQty(previewIssued + previewRemInput);
                const exceedsCap =
                  !isClosedEdit &&
                  !capacityBelowIssued &&
                  previewCap > 0 &&
                  previewBaseline > previewCap + 0.001;
                const previewMetrics = computeDrumMetrics({
                  capacityLitres: previewCap,
                  openingStockLitres: Math.min(previewCap, previewBaseline),
                  dispenseLogs: editingDrum?.dispenseLogs ?? [],
                  status: editingDrum?.status ?? 'ACTIVE',
                  actualLeftoverLitres: editingDrum?.actualLeftoverLitres,
                  remainingLitres: previewRemInput,
                });
                const previewIndicator = getDrumLevelIndicator(
                  previewMetrics,
                  editingDrum?.status ?? 'ACTIVE'
                );
                const u = unitText(unitLabel);
                const shownRem =
                  capacityBelowIssued || exceedsCap
                    ? previewMetrics.displayRemainingLitres
                    : previewRemInput;

                return (
                  <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {editingDrum ? t('lubRemainingTargetLabel') : t('lubOpeningQtyLabel')} ({u}) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          step="any"
                          value={remainingTargetInput}
                          onChange={(e) => {
                            if (openFormError) setOpenFormError(null);
                            setOpeningSyncedToCapacity(false);
                            setRemainingTargetInput(e.target.value);
                          }}
                          className="rs-input w-full min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-mono font-semibold tabular-nums"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                          <span className="text-slate-500 dark:text-slate-400">
                            {t('lubPreviewLevelLabel')}
                          </span>
                          <span className={`font-bold ${previewIndicator.textClass}`}>
                            {shownRem.toFixed(2)} / {previewCap.toFixed(2)} {u} (
                            {previewMetrics.remainingPercent.toFixed(0)}%)
                          </span>
                        </div>
                        <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${previewIndicator.barClass}`}
                            style={{ width: `${previewIndicator.widthPercent}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p
                        className={`text-[11px] ${
                          capacityBelowIssued || exceedsCap
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {capacityBelowIssued
                          ? `${t('lubErrCapacityBelowIssued')} (${previewIssued.toFixed(2)} ${u})`
                          : exceedsCap
                            ? `${t('lubErrRemainingExceedsCapacity')} (Max: ${maxAllowedRem.toFixed(2)} ${u})`
                            : editingDrum && previewIssued > 0
                              ? `${t('lubCurrentIssuedNotePrefix')} ${previewIssued.toFixed(2)} ${u} · ${t('lubOpeningQtyHint')}`
                              : t('lubOpeningQtyHint')}
                      </p>
                      {exceedsCap && (
                        <button
                          type="button"
                          onClick={() => {
                            if (openFormError) setOpenFormError(null);
                            setOpeningSyncedToCapacity(true);
                            setRemainingTargetInput(String(maxAllowedRem));
                          }}
                          className="text-[11px] font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline shrink-0"
                        >
                          {maxAllowedRem.toFixed(2)} {u}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubRackBayLabel')} *
                  </label>
                  <RackComboInput
                    t={t}
                    racks={bayRackOptions}
                    selectedRackId={selectedRackId}
                    rackText={rackLocation}
                    onChange={({ rackId, rackText }) => {
                      setSelectedRackId(rackId);
                      setRackLocation(rackText);
                    }}
                    allowCreate={true}
                    allowEmpty={false}
                    required={true}
                    placeholder={t('lubRackBayPlaceholder')}
                    ariaLabel={t('lubRackBayLabel')}
                  />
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
                    step="any"
                    value={unitRateInput}
                    onChange={(e) => setUnitRateInput(e.target.value)}
                    placeholder="0"
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              {editingDrum?.status === 'CLOSED' && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubActualLeftoverLabel')} ({unitText(unitLabel)})
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={editActualLeftoverInput}
                        onChange={(e) => setEditActualLeftoverInput(e.target.value)}
                        className="rs-input w-full min-h-[40px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubClosedDateLabel')}
                      </label>
                      <input
                        type="date"
                        value={editClosedDate}
                        onChange={(e) => setEditClosedDate(e.target.value)}
                        className="rs-input w-full min-h-[40px] px-3 py-2 rounded-lg text-xs font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('lubClosingRemarksLabel')}
                    </label>
                    <input
                      type="text"
                      maxLength={240}
                      value={editClosingRemarks}
                      onChange={(e) => setEditClosingRemarks(e.target.value)}
                      placeholder={t('lubClosingRemarksPlaceholder')}
                      className="rs-input w-full min-h-[40px] px-3 py-2 rounded-lg text-sm"
                    />
                  </div>
                </div>
              )}

              {openFormError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                  {openFormError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setOpenModalVisible(false);
                    setEditingDrum(null);
                  }}
                  className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                >
                  {saving
                    ? t('saving')
                    : editingDrum
                      ? t('lubSaveDrumChangesBtn')
                      : t('lubRegisterDrumSubmitBtn')}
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
                          step="any"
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
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs">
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
                      <div className="sm:text-right">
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
                        step="any"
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

      {/* Modal 4: Add Stock / Refill Active Drum */}
      {addStockTarget && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setAddStockTarget(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  {t('lubModalAddStockTitle')}
                </h2>
                <p className="text-xs font-mono text-blue-700 dark:text-blue-400">
                  {addStockTarget.containerId} · {getDisplayOilGrade(addStockTarget.oilGrade, language)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddStockTarget(null)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const m = computeDrumMetrics(addStockTarget);
              const u = unitText(addStockTarget.unitLabel || 'L');
              const parsedAdd = Math.max(0, roundLubricantQty(Number(addQtyInput) || 0));
              const nextCap = Math.max(m.capacityLitres, roundLubricantQty(m.openingStockLitres + parsedAdd));
              const nextRem = roundLubricantQty(m.displayRemainingLitres + parsedAdd);

              return (
                <form onSubmit={handleSubmitAddStock} className="p-5 space-y-4 overflow-y-auto">
                  {addStockError && (
                    <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                      {addStockError}
                    </div>
                  )}

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs">
                    <span className="text-slate-600 dark:text-slate-400">
                      {t('lubRemainingLabel')}
                    </span>
                    <span className="font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {m.displayRemainingLitres.toFixed(2)} / {m.capacityLitres.toFixed(2)} {u}
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('lubAddQtyLabel')} ({u}) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0.01}
                          step="any"
                          value={addQtyInput}
                          onChange={(e) => setAddQtyInput(e.target.value)}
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
                          value={addStockDate}
                          onChange={(e) => setAddStockDate(e.target.value)}
                          className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-xs font-mono"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {[1, 5, 10, 20, 50, 210].map((step) => (
                        <button
                          key={step}
                          type="button"
                          onClick={() => handleQuickAddTopUpQty(step)}
                          className="min-h-[34px] px-3 py-1 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 font-mono text-xs font-semibold transition-all duration-150 active:scale-95"
                        >
                          +{step} {u}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setAddQtyInput('0')}
                        className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      >
                        {t('reset')}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubUnitRateInputLabel')}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={addStockRateInput}
                        onChange={(e) => setAddStockRateInput(e.target.value)}
                        placeholder={String(addStockTarget.unitRate || 0)}
                        className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('lubAddRemarksLabel')}
                      </label>
                      <input
                        type="text"
                        maxLength={200}
                        value={addStockRemarks}
                        onChange={(e) => setAddStockRemarks(e.target.value)}
                        placeholder={t('lubAddRemarksPlaceholder')}
                        className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm"
                      />
                    </div>
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <span>
                      {t('lubNewCapacityPreview')}: <strong>{nextCap.toFixed(2)} {u}</strong>
                    </span>
                    <span>
                      {t('lubNewRemainingPreview')}: <strong className="text-emerald-700 dark:text-emerald-400">{nextRem.toFixed(2)} {u}</strong>
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setAddStockTarget(null)}
                      className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                    >
                      {t('cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                    >
                      {saving ? t('saving') : t('lubAddStockSubmitBtn')}
                    </button>
                  </div>
                </form>
              );
            })()}
          </div>
        </div>
      )}

      {/* Modal 5: Edit Dispensing Entry */}
      {editLogTarget && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setEditLogTarget(null);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  {t('lubModalEditLogTitle')}
                </h2>
                <p className="text-xs font-mono text-blue-700 dark:text-blue-400">
                  {editLogTarget.drum.containerId} · {getDisplayOilGrade(editLogTarget.drum.oilGrade, language)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditLogTarget(null)}
                aria-label={t('close')}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitEditLog} className="p-5 space-y-4 overflow-y-auto">
              {editLogError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                  {editLogError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('lubDispenseQtyLabel')} ({unitText(editLogTarget.log.unitLabel || 'L')}) *
                  </label>
                  <input
                    type="number"
                    required
                    min={0.01}
                    step="any"
                    value={editLogQtyInput}
                    onChange={(e) => setEditLogQtyInput(e.target.value)}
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
                    value={editLogDate}
                    onChange={(e) => setEditLogDate(e.target.value)}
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
                    step="any"
                    value={editLogRateInput}
                    onChange={(e) => setEditLogRateInput(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm font-mono tabular-nums"
                  />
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
                  value={editLogVehicle}
                  onChange={(e) => setEditLogVehicle(e.target.value.toUpperCase())}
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
                  value={editLogRemarks}
                  onChange={(e) => setEditLogRemarks(e.target.value)}
                  placeholder={t('lubTechRemarksPlaceholder')}
                  className="rs-input w-full min-h-[42px] px-3 py-2 rounded-lg text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditLogTarget(null)}
                  className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-50"
                >
                  {saving ? t('saving') : t('lubSaveDrumChangesBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Oil Stock Summary Report Modal */}
      {oilSummaryModalOpen && (
        <div
          className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOilSummaryModalOpen(false);
          }}
        >
          <div className="rs-modal-zoom rs-surface w-full sm:max-w-3xl rounded-md overflow-hidden max-h-[90vh] flex flex-col shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Oil Stock Summary Report (Physical Stock)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Part Number, Oil Name, Unit Price & Remaining Physical Stock
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportOilSummaryExcel}
                  className="px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handlePrintRemainingStock}
                  className="px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOilSummaryModalOpen(false)}
                  className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold border-b border-slate-200 dark:border-slate-700">
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">Container ID (DRM)</th>
                      <th className="py-2.5 px-3">Oil Part No</th>
                      <th className="py-2.5 px-3">Oil Name / Grade</th>
                      <th className="py-2.5 px-3">Rack Location</th>
                      <th className="py-2.5 px-3 text-right">Price (₹)</th>
                      <th className="py-2.5 px-3 text-right">Physical Stock Rem.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeDrums.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-slate-500">
                          No active oil drums found.
                        </td>
                      </tr>
                    ) : (
                      activeDrums.map((drum, idx) => {
                        const m = computeDrumMetrics(drum);
                        const u = drum.unitLabel || 'L';
                        const partNo = drum.partNumber || `OIL-${drum.oilGrade.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;
                        return (
                          <tr key={drum.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="py-2.5 px-3 text-center text-slate-400">{idx + 1}</td>
                            <td className="py-2.5 px-3 font-bold text-blue-700 dark:text-blue-400">{drum.containerId}</td>
                            <td className="py-2.5 px-3 font-mono">{partNo}</td>
                            <td className="py-2.5 px-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                              {getDisplayOilGrade(drum.oilGrade, language)}
                            </td>
                            <td className="py-2.5 px-3">{drum.rackLocation}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums">
                              {drum.unitRate > 0 ? `₹${drum.unitRate.toFixed(2)}` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                              {m.displayRemainingLitres.toFixed(2)} {u}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
