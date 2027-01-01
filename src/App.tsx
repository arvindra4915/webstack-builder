import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Droplets,
  FileText,
  Info,
  Package,
  Truck,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AppShell } from './components/AppShell.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { RS_EASE, ViewSkeletonFallback } from './components/MotionPrimitives.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import type { RegisterStorePayload } from './components/AuthScreen.tsx';
import { SessionPinModal } from './components/SessionPinModal.tsx';

const LAZY_RETRY_STORAGE_KEY = 'rackstock_lazy_reload_attempted';

function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.removeItem(LAZY_RETRY_STORAGE_KEY);
        } catch {
          // ignore
        }
      }
      return mod;
    } catch (firstErr) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        return await factory();
      } catch (secondErr) {
        if (typeof window !== 'undefined') {
          let alreadyReloaded = false;
          try {
            alreadyReloaded = window.sessionStorage.getItem(LAZY_RETRY_STORAGE_KEY) === '1';
            if (!alreadyReloaded) {
              window.sessionStorage.setItem(LAZY_RETRY_STORAGE_KEY, '1');
            }
          } catch {
            alreadyReloaded = true;
          }
          if (!alreadyReloaded) {
            window.location.reload();
            return new Promise<{ default: T }>(() => {});
          }
        }
        throw secondErr ?? firstErr;
      }
    }
  });
}

// Route-level code splitting for heavy views & scanner modal
const AuditTaskView = lazyWithRetry(() =>
  import('./components/AuditTaskView.tsx').then((m) => ({ default: m.AuditTaskView }))
);
const BarcodeScannerModal = lazyWithRetry(() =>
  import('./components/BarcodeScannerModal.tsx').then((m) => ({ default: m.BarcodeScannerModal }))
);
const DashboardView = lazyWithRetry(() =>
  import('./components/DashboardView.tsx').then((m) => ({ default: m.DashboardView }))
);
const InventoryView = lazyWithRetry(() =>
  import('./components/InventoryView.tsx').then((m) => ({ default: m.InventoryView }))
);
const StockAdjustmentRequestsView = lazyWithRetry(() =>
  import('./components/StockAdjustmentRequestsView.tsx').then((m) => ({
    default: m.StockAdjustmentRequestsView,
  }))
);
const StockOperationsView = lazyWithRetry(() =>
  import('./components/StockOperationsView.tsx').then((m) => ({ default: m.StockOperationsView }))
);
const VehicleRegisterView = lazyWithRetry(() =>
  import('./components/VehicleRegisterView.tsx').then((m) => ({ default: m.VehicleRegisterView }))
);

// Route-level code splitting for heavy secondary views (RS-20)
const BackupRestoreView = lazyWithRetry(() =>
  import('./components/BackupRestoreView.tsx').then((m) => ({ default: m.BackupRestoreView }))
);
const EstimateView = lazyWithRetry(() =>
  import('./components/EstimateView.tsx').then((m) => ({ default: m.EstimateView }))
);
const ExcelView = lazyWithRetry(() =>
  import('./components/ExcelView.tsx').then((m) => ({ default: m.ExcelView }))
);
const FsnAgeingView = lazyWithRetry(() =>
  import('./components/FsnAgeingView.tsx').then((m) => ({ default: m.FsnAgeingView }))
);
const LubricantsView = lazyWithRetry(() =>
  import('./components/LubricantsView.tsx').then((m) => ({ default: m.LubricantsView }))
);
const MovementHistoryView = lazyWithRetry(() =>
  import('./components/MovementHistoryView.tsx').then((m) => ({ default: m.MovementHistoryView }))
);
const PlatformOwnerView = lazyWithRetry(() =>
  import('./components/PlatformOwnerView.tsx').then((m) => ({ default: m.PlatformOwnerView }))
);
const RacksView = lazyWithRetry(() =>
  import('./components/RacksView.tsx').then((m) => ({ default: m.RacksView }))
);
const ReorderPoView = lazyWithRetry(() =>
  import('./components/ReorderPoView.tsx').then((m) => ({ default: m.ReorderPoView }))
);
const ReportsView = lazyWithRetry(() =>
  import('./components/ReportsView.tsx').then((m) => ({ default: m.ReportsView }))
);
const SettingsView = lazyWithRetry(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const UsersView = lazyWithRetry(() =>
  import('./components/UsersView.tsx').then((m) => ({ default: m.UsersView }))
);
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { createTranslator } from './i18n/translations.ts';
import {
  EMPTY_BACKUP_TRACKER,
  markBackupCompleted,
  markInventoryChanged,
  readBackupTracker,
} from './lib/backupTracker.ts';
import type { BackupTrackerState } from './lib/backupTracker.ts';
import {
  INACTIVITY_LOCK_MS,
  hasConfiguredPin,
  isSessionInactiveExpired,
} from './lib/sessionSecurity.ts';
import {
  createEstimate,
  deleteEstimateRecord,
  duplicateEstimate,
  updateDraftEstimate,
  updateEstimateStatus,
} from './lib/estimateService.ts';
import { d1Sync, isD1NotBoundError } from './lib/d1Client.ts';
import {
  auth,
  formatFirebaseAuthError,
  googleProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
} from './lib/firebase.ts';
import {
  readStoreCompanyProfile,
  resolveEffectiveCompanyProfile,
} from './lib/companyProfile.ts';
import {
  BusinessRuleError,
  applyExcelReconciliation,
  approveUserAccount,
  approveStockAdjustmentRequest,
  clearAllInventoryData,
  computeInventoryHealthSummary,
  computeStockStatus,
  deletePartRecord,
  deleteRackRecord,
  deleteStockBalanceRecord,
  ensureUserProfile,
  executeAtomicStockOperation,
  getSettingsDocId,
  isAdminRole,
  isPlatformOwnerRole,
  isStoreOperatorRole,
  makeIdempotencyKey,
  rejectUserAccount,
  rejectStockAdjustmentRequest,
  restoreFromBackupSnapshot,
  saveCompanyProfile,
  savePart,
  saveRack,
  saveWorkspaceSettings,
  saveVehicleRegisterEntries,
  updateVehicleRegisterEntry,
  deleteVehicleRegisterEntry,
  saveJobCardDraft,
  deleteJobCardDraft,
  submitStockAdjustmentRequest,
  timestampToIso,
  updateOwnPreferences,
  updateRackMinStock,
  updateUserRoleOrStatus,
  createUserAccount,
  resetUserAccount,
  deleteUserAccount,
  writeAuditLog,
} from './lib/inventoryService.ts';
import type { SubmitStockAdjustmentRequestInput } from './lib/inventoryService.ts';
import {
  clearOrgIdbCache,
  loadOrgBulkDataFromIdb,
  readLubricantDrumsFromIdb,
  readPoDraftsFromIdb,
  saveLubricantDrumsToIdb,
  saveOrgCollectionToIdb,
} from './lib/indexedDbStorage.ts';
import { buildFsnSummaryMetrics, computePartFsnAgeing } from './lib/fsnAgeingUtils.ts';
import { computeDrumMetrics } from './lib/lubricantUtils.ts';
import {
  deleteLubricantDrumRecord,
  mapLubricantDrumDoc,
  migrateLocalLubricantDrumsToCloud,
  saveLubricantDrumRecord,
} from './lib/lubricantService.ts';
import {
  enqueueOfflineOperation,
  hydrateOfflineQueueFromIdb,
  readOfflineQueue,
  removeOfflineOperation,
  syncOfflineQueue,
} from './lib/offlineQueue.ts';
import {
  approveStoreRegistration,
  ensureOwnerOrganizationAndMigrate,
  mapOrganizationDoc,
  mapPlatformAuditLogDoc,
  mapStoreRegistrationDoc,
  rejectStoreRegistration,
  setOrganizationStatus,
  setStoreSupportAccess,
  submitStoreRegistrationRequest,
} from './lib/platformService.ts';
import { filterActiveStockBalances } from './lib/stockLedger.ts';
import {
  OWNER_ORGANIZATION_ID,
  isVerifiedBootstrapOwnerIdentity,
  normalizeUserRole,
} from './types/rackstock.ts';
import type {
  AuditLog,
  BackupSnapshot,
  CompanyProfile,
  Estimate,
  EstimateGstType,
  EstimateInputPayload,
  EstimateItem,
  EstimateJobCardDraft,
  EstimateStatus,
  ExcelReconciliationItem,
  FsnFilterMode,
  JobCardDraft,
  JobCardDraftItem,
  Language,
  LubricantDrum,
  Movement,
  MovementType,
  NavSection,
  Organization,
  OwnerMigrationReport,
  Part,
  PendingOfflineOp,
  PlatformAuditLog,
  Rack,
  StockAdjustmentRequest,
  StockBalance,
  StockOperationPayload,
  StoreRegistrationRequest,
  StoreStatus,
  ThemeMode,
  UserProfile,
  UserRole,
  WorkspaceSettings,
  VehicleRegisterEntry,
} from './types/rackstock.ts';

function mergeById<T extends { id: string }>(
  existing: T[],
  incoming: T[],
  deletedIds: string[],
  sortFn?: (a: T, b: T) => number
): T[] {
  const deletedSet = new Set(deletedIds);
  const map = new Map<string, T>();
  for (const item of existing) {
    if (!deletedSet.has(item.id)) {
      map.set(item.id, item);
    }
  }
  for (const item of incoming) {
    if (!deletedSet.has(item.id)) {
      map.set(item.id, item);
    }
  }
  const result = Array.from(map.values());
  if (sortFn) result.sort(sortFn);
  return result;
}

function mapStockAdjustmentRequestRow(
  data: Record<string, unknown>,
  orgId: string
): StockAdjustmentRequest {
  const statusRaw = String(data.status ?? 'PENDING').toUpperCase();
  const status: StockAdjustmentRequest['status'] =
    statusRaw === 'APPROVED' || statusRaw === 'REJECTED' ? statusRaw : 'PENDING';
  const reqTypeRaw = String(data.requestType ?? 'ADD_STOCK').toUpperCase();
  const requestType: StockAdjustmentRequest['requestType'] =
    reqTypeRaw === 'NEW_PART_STOCK' ? 'NEW_PART_STOCK' : 'ADD_STOCK';
  const dirRaw = String(data.adjustmentDirection ?? 'IN').toUpperCase();
  const adjustmentDirection: 'IN' | 'OUT' = dirRaw === 'OUT' ? 'OUT' : 'IN';
  return {
    id: String(data.id ?? ''),
    workspaceId: String(data.workspaceId ?? orgId),
    organizationId: String(data.organizationId ?? orgId),
    requestType,
    adjustmentDirection,
    partId: data.partId ? String(data.partId) : undefined,
    partNumber: String(data.partNumber ?? ''),
    description: String(data.description ?? ''),
    unit: String(data.unit ?? 'PCS'),
    rackId: data.rackId ? String(data.rackId) : undefined,
    rackCode: String(data.rackCode ?? ''),
    requestedQty: Number(data.requestedQty) || 0,
    approvedQty:
      data.approvedQty !== undefined && data.approvedQty !== null
        ? Number(data.approvedQty)
        : undefined,
    currentSystemQty: Number(data.currentSystemQty) || 0,
    reason: String(data.reason ?? ''),
    status,
    requestedByUid: String(data.requestedByUid ?? ''),
    requestedByName: String(data.requestedByName ?? 'User'),
    requestedByRole: normalizeUserRole(data.requestedByRole),
    reviewedByUid: data.reviewedByUid ? String(data.reviewedByUid) : undefined,
    reviewedByName: data.reviewedByName ? String(data.reviewedByName) : undefined,
    reviewedAt: data.reviewedAt ? timestampToIso(data.reviewedAt) : null,
    adminNote: data.adminNote ? String(data.adminNote) : undefined,
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function sortStockAdjustmentRequests(
  a: StockAdjustmentRequest,
  b: StockAdjustmentRequest
): number {
  const aTime = Date.parse(a.createdAt || '') || 0;
  const bTime = Date.parse(b.createdAt || '') || 0;
  return bTime - aTime;
}

const sortParts = (a: Part, b: Part) =>
  a.partNumber.localeCompare(b.partNumber, undefined, { numeric: true, sensitivity: 'base' });
const sortRacks = (a: Rack, b: Rack) =>
  a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' });
const sortBalances = (a: StockBalance, b: StockBalance) => {
  const p = a.partNumber.localeCompare(b.partNumber, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  return p !== 0
    ? p
    : a.rackCode.localeCompare(b.rackCode, undefined, { numeric: true, sensitivity: 'base' });
};
const sortMovements = (a: Movement, b: Movement) =>
  (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
const sortVehicles = (a: VehicleRegisterEntry, b: VehicleRegisterEntry) =>
  (b.date ?? '').localeCompare(a.date ?? '');
const sortJobCardDrafts = (a: JobCardDraft, b: JobCardDraft) =>
  (b.updatedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.createdAt ?? '');
const sortEstimates = (a: Estimate, b: Estimate) => {
  const dateCmp = (b.estimateDate ?? '').localeCompare(a.estimateDate ?? '');
  if (dateCmp !== 0) return dateCmp;
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
};
const sortDrums = (a: LubricantDrum, b: LubricantDrum) => {
  if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
  return (b.updatedAtIso ?? b.createdAtIso ?? '').localeCompare(
    a.updatedAtIso ?? a.createdAtIso ?? ''
  );
};
const sortAudits = (a: AuditLog, b: AuditLog) =>
  (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
const sortUsers = (a: UserProfile, b: UserProfile) =>
  a.displayName.localeCompare(b.displayName);

function mapPartRow(data: Record<string, unknown>, orgId: string): Part {
  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    partNumber: String(data.partNumber ?? ''),
    description: String(data.description ?? ''),
    barcode: String(data.barcode ?? ''),
    category: String(data.category ?? ''),
    unit: String(data.unit ?? 'PCS'),
    partMinStock: Number(data.partMinStock) || 0,
    supersededBy: data.supersededBy ? String(data.supersededBy) : undefined,
    replacesPartNo: data.replacesPartNo ? String(data.replacesPartNo) : undefined,
    alternatePartNos: Array.isArray(data.alternatePartNos)
      ? data.alternatePartNos.map((v: unknown) => String(v))
      : undefined,
    compatibleModels: data.compatibleModels ? String(data.compatibleModels) : undefined,
    unitPrice: data.unitPrice !== undefined ? Number(data.unitPrice) || 0 : undefined,
    lastIssuedDate: data.lastIssuedDate ? String(data.lastIssuedDate) : undefined,
    createdBy: String(data.createdBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapRackRow(data: Record<string, unknown>, orgId: string): Rack {
  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    code: String(data.code ?? ''),
    name: String(data.name ?? ''),
    zone: String(data.zone ?? ''),
    notes: String(data.notes ?? ''),
    active: Boolean(data.active),
    createdBy: String(data.createdBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapBalanceRow(data: Record<string, unknown>, orgId: string): StockBalance {
  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    partId: String(data.partId ?? ''),
    partNumber: String(data.partNumber ?? ''),
    partDescription: String(data.partDescription ?? ''),
    barcode: String(data.barcode ?? ''),
    rackId: String(data.rackId ?? ''),
    rackCode: String(data.rackCode ?? ''),
    totalIn: Number(data.totalIn) || 0,
    totalOut: Number(data.totalOut) || 0,
    currentBalance: Number(data.currentBalance) || 0,
    rackMinStock: Number(data.rackMinStock ?? data.locationMinStock) || 0,
    updatedBy: String(data.updatedBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapMovementRow(data: Record<string, unknown>, orgId: string): Movement {
  const id = String(data.id ?? '');
  return {
    id,
    workspaceId: orgId,
    organizationId: orgId,
    idempotencyKey: String(data.idempotencyKey ?? id),
    type: data.type as MovementType,
    transferGroupId: String(data.transferGroupId ?? ''),
    partId: String(data.partId ?? ''),
    partNumber: String(data.partNumber ?? ''),
    partDescription: String(data.partDescription ?? ''),
    rackId: String(data.rackId ?? ''),
    rackCode: String(data.rackCode ?? ''),
    counterpartRackCode: String(data.counterpartRackCode ?? ''),
    quantity: Number(data.quantity) || 0,
    previousBalance: Number(data.previousBalance) || 0,
    newBalance: Number(data.newBalance) || 0,
    referenceNo: String(data.referenceNo ?? ''),
    remarks: String(data.remarks ?? ''),
    performedByUid: String(data.performedByUid ?? ''),
    performedByName: String(data.performedByName ?? ''),
    createdAt: timestampToIso(data.createdAt),
  };
}

function mapSettingsRow(data: Record<string, unknown>, orgId: string): WorkspaceSettings {
  return {
    id: String(data.id ?? getSettingsDocId(orgId)),
    workspaceId: orgId,
    organizationId: orgId,
    organizationName: String(data.organizationName ?? 'RackStock Store'),
    warehouseCode: String(data.warehouseCode ?? 'WH-01'),
    defaultMinStock: Number(data.defaultMinStock) || 0,
    lowStockAlertPercent: Number(data.lowStockAlertPercent) || 20,
    companyName: data.companyName ? String(data.companyName) : undefined,
    companyLogoDataUrl: data.companyLogoDataUrl ? String(data.companyLogoDataUrl) : undefined,
    companyAddress: data.companyAddress ? String(data.companyAddress) : undefined,
    companyPhone: data.companyPhone ? String(data.companyPhone) : undefined,
    companyGstin: data.companyGstin ? String(data.companyGstin) : undefined,
    companyTermsAndConditions: data.companyTermsAndConditions
      ? String(data.companyTermsAndConditions)
      : undefined,
    companyProfileUpdatedAt: data.companyProfileUpdatedAt
      ? String(data.companyProfileUpdatedAt)
      : undefined,
    updatedBy: String(data.updatedBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapVehicleRow(data: Record<string, unknown>, orgId: string): VehicleRegisterEntry {
  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    date: String(data.date ?? ''),
    vehicleNumber: String(data.vehicleNumber ?? ''),
    partId: String(data.partId ?? ''),
    partNumber: String(data.partNumber ?? ''),
    description: String(data.description ?? ''),
    quantity: Number(data.quantity) || 0,
    jobCardNumber: String(data.jobCardNumber ?? ''),
    issueType: (
      data.issueType === 'OTC'
        ? 'OTC'
        : data.issueType === 'FLOOR'
          ? 'FLOOR'
          : undefined
    ) as VehicleRegisterEntry['issueType'],
    paidPrice: Number(data.paidPrice) || 0,
    warrantyPrice: Number(data.warrantyPrice) || 0,
    amcPrice: Number(data.amcPrice) || 0,
    fmsPrice: Number(data.fmsPrice) || 0,
    rackId: data.rackId ? String(data.rackId) : undefined,
    rackCode: data.rackCode ? String(data.rackCode) : undefined,
    movementId: data.movementId ? String(data.movementId) : undefined,
    remarks: data.remarks ? String(data.remarks) : undefined,
    createdByUid: String(data.createdByUid ?? ''),
    createdBy: String(data.createdBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapJobCardDraftRow(data: Record<string, unknown>, orgId: string): JobCardDraft {
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: JobCardDraftItem[] = rawItems.map((raw, idx) => {
    const it = (raw ?? {}) as Record<string, unknown>;
    return {
      id: String(it.id ?? `row_${idx + 1}`),
      partNumberInput: String(it.partNumberInput ?? ''),
      partId: String(it.partId ?? ''),
      description: String(it.description ?? ''),
      quantity: String(it.quantity ?? '1'),
      issueType: it.issueType === 'OTC' ? 'OTC' : 'FLOOR',
      category:
        it.category === 'warranty' || it.category === 'amc' || it.category === 'fms'
          ? it.category
          : 'paid',
      unitPrice: String(it.unitPrice ?? '0'),
      rackId: String(it.rackId ?? ''),
      customDescription: it.customDescription ? String(it.customDescription) : '',
      customRackCode: it.customRackCode ? String(it.customRackCode) : '',
    };
  });
  return {
    id: String(data.id ?? ''),
    workspaceId: String(data.workspaceId ?? orgId),
    organizationId: String(data.organizationId ?? orgId),
    date: String(data.date ?? ''),
    vehicleNumber: String(data.vehicleNumber ?? ''),
    jobCardNumber: String(data.jobCardNumber ?? ''),
    notes: data.notes ? String(data.notes) : '',
    items,
    linkedEstimateId: data.linkedEstimateId ? String(data.linkedEstimateId) : undefined,
    linkedEstimateNumber: data.linkedEstimateNumber ? String(data.linkedEstimateNumber) : undefined,
    createdByUid: data.createdByUid ? String(data.createdByUid) : undefined,
    createdBy: String(data.createdBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

const VALID_ESTIMATE_STATUSES: EstimateStatus[] = [
  'DRAFT',
  'FINALIZED',
  'ACCEPTED',
  'REJECTED',
  'CONVERTED',
];

function mapEstimateRow(data: Record<string, unknown>, orgId: string): Estimate {
  const rawStatus = String(data.status ?? 'DRAFT') as EstimateStatus;
  const status: EstimateStatus = VALID_ESTIMATE_STATUSES.includes(rawStatus) ? rawStatus : 'DRAFT';
  const rawGstType = String(data.gstType ?? 'INTRA_STATE');
  const gstType: EstimateGstType =
    rawGstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE';
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: EstimateItem[] = rawItems.map((rawItem: unknown, idx: number) => {
    const item = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>;
    const parsed: EstimateItem = {
      id: String(item.id ?? `item_${idx + 1}`),
      partId: String(item.partId ?? ''),
      partNumber: String(item.partNumber ?? ''),
      description: String(item.description ?? ''),
      quantity: Number(item.quantity) || 0,
      rate: Number(item.rate) || 0,
      amount: Number(item.amount) || 0,
      isManualPart: Boolean(item.isManualPart),
      referenceStockAtCreation: Number(item.referenceStockAtCreation) || 0,
    };
    if (typeof item.gstEnabled === 'boolean') parsed.gstEnabled = item.gstEnabled;
    if (typeof item.gstRate === 'number') parsed.gstRate = item.gstRate;
    if (typeof item.taxableAmount === 'number') parsed.taxableAmount = item.taxableAmount;
    if (typeof item.cgstAmount === 'number') parsed.cgstAmount = item.cgstAmount;
    if (typeof item.sgstAmount === 'number') parsed.sgstAmount = item.sgstAmount;
    if (typeof item.igstAmount === 'number') parsed.igstAmount = item.igstAmount;
    if (typeof item.gstAmount === 'number') parsed.gstAmount = item.gstAmount;
    if (typeof item.lineTotal === 'number') parsed.lineTotal = item.lineTotal;
    return parsed;
  });

  const gstMode: Estimate['gstMode'] =
    data.gstMode === 'COMPONENT' ? 'COMPONENT' : 'LEGACY_GLOBAL';

  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    estimateNumber: String(data.estimateNumber ?? ''),
    revisionNumber: Number(data.revisionNumber) || 1,
    sourceEstimateNumber: String(data.sourceEstimateNumber ?? ''),
    estimateDate: String(data.estimateDate ?? ''),
    vehicleNumber: String(data.vehicleNumber ?? ''),
    customerName: String(data.customerName ?? ''),
    customerMobile: String(data.customerMobile ?? ''),
    status,
    items,
    computerCharges: Number(data.computerCharges) || 0,
    computerGstEnabled:
      typeof data.computerGstEnabled === 'boolean' ? data.computerGstEnabled : undefined,
    computerGstRate: typeof data.computerGstRate === 'number' ? data.computerGstRate : undefined,
    computerTaxableAmount:
      typeof data.computerTaxableAmount === 'number' ? data.computerTaxableAmount : undefined,
    computerGstAmount:
      typeof data.computerGstAmount === 'number' ? data.computerGstAmount : undefined,
    labourCharges: Number(data.labourCharges) || 0,
    labourGstEnabled:
      typeof data.labourGstEnabled === 'boolean' ? data.labourGstEnabled : undefined,
    labourGstRate: typeof data.labourGstRate === 'number' ? data.labourGstRate : undefined,
    labourTaxableAmount:
      typeof data.labourTaxableAmount === 'number' ? data.labourTaxableAmount : undefined,
    labourGstAmount: typeof data.labourGstAmount === 'number' ? data.labourGstAmount : undefined,
    otherCharges: Number(data.otherCharges) || 0,
    otherChargesLabel: String(data.otherChargesLabel ?? ''),
    otherGstEnabled: typeof data.otherGstEnabled === 'boolean' ? data.otherGstEnabled : undefined,
    otherGstRate: typeof data.otherGstRate === 'number' ? data.otherGstRate : undefined,
    otherTaxableAmount:
      typeof data.otherTaxableAmount === 'number' ? data.otherTaxableAmount : undefined,
    otherGstAmount: typeof data.otherGstAmount === 'number' ? data.otherGstAmount : undefined,
    manualCharges: Array.isArray(data.manualCharges)
      ? data.manualCharges.map((rawItem: unknown, idx: number) => {
          const rawMc = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>;
          return {
            id: String(rawMc.id ?? `mc_${idx + 1}`),
            label: String(rawMc.label ?? ''),
            amount: Number(rawMc.amount) || 0,
            gstEnabled: Boolean(rawMc.gstEnabled),
            gstRate: Number(rawMc.gstRate) || 0,
            taxableAmount:
              typeof rawMc.taxableAmount === 'number' ? rawMc.taxableAmount : undefined,
            cgstAmount: typeof rawMc.cgstAmount === 'number' ? rawMc.cgstAmount : undefined,
            sgstAmount: typeof rawMc.sgstAmount === 'number' ? rawMc.sgstAmount : undefined,
            igstAmount: typeof rawMc.igstAmount === 'number' ? rawMc.igstAmount : undefined,
            gstAmount: typeof rawMc.gstAmount === 'number' ? rawMc.gstAmount : undefined,
            lineTotal: typeof rawMc.lineTotal === 'number' ? rawMc.lineTotal : undefined,
          };
        })
      : undefined,
    discountAmount: Number(data.discountAmount) || 0,
    gstMode,
    gstEnabled: Boolean(data.gstEnabled),
    gstType,
    gstRate: Number(data.gstRate) || 0,
    gstin: String(data.gstin ?? ''),
    partsSubtotal: Number(data.partsSubtotal) || 0,
    additionalChargesTotal: Number(data.additionalChargesTotal) || 0,
    nonTaxableAmount:
      typeof data.nonTaxableAmount === 'number' ? data.nonTaxableAmount : undefined,
    taxableAmount: Number(data.taxableAmount) || 0,
    cgstAmount: Number(data.cgstAmount) || 0,
    sgstAmount: Number(data.sgstAmount) || 0,
    igstAmount: Number(data.igstAmount) || 0,
    gstAmount: Number(data.gstAmount) || 0,
    grandTotal: Number(data.grandTotal) || 0,
    notes: String(data.notes ?? ''),
    termsAndConditions: String(data.termsAndConditions ?? ''),
    convertedJobCardNumber: String(data.convertedJobCardNumber ?? ''),
    convertedAt: String(data.convertedAt ?? ''),
    createdByUid: String(data.createdByUid ?? ''),
    createdBy: String(data.createdBy ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapAuditRow(data: Record<string, unknown>, orgId: string): AuditLog {
  return {
    id: String(data.id ?? ''),
    workspaceId: orgId,
    organizationId: orgId,
    action: String(data.action ?? ''),
    entityType: String(data.entityType ?? ''),
    entityId: String(data.entityId ?? ''),
    summary: String(data.summary ?? ''),
    actorUid: String(data.actorUid ?? ''),
    actorName: String(data.actorName ?? ''),
    actorRole: normalizeUserRole(data.actorRole),
    createdAt: timestampToIso(data.createdAt),
  };
}

type DeleteTarget =
  | { type: 'part'; item: Part; idempotencyKey: string }
  | { type: 'balance'; item: StockBalance; idempotencyKey: string }
  | { type: 'rack'; item: Rack }
  | { type: 'user'; item: UserProfile }
  | { type: 'vehicleEntry'; item: VehicleRegisterEntry };

interface ToastState {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

function readInitialLanguage(): Language {
  if (typeof window === 'undefined') return 'en';
  try {
    return window.localStorage.getItem('rackstock_lang') === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const stored = window.localStorage.getItem('rackstock_theme');
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function readInitialSection(): NavSection {
  if (typeof window === 'undefined') return 'dashboard';
  const hash = window.location.hash.replace('#', '').trim();
  const validSections: NavSection[] = [
    'dashboard', 'inventory', 'adjustmentRequests', 'operations', 'vehicleRegister', 'reorderPo',
    'fsnAgeing', 'audit', 'movements', 'reports', 'excel', 'users', 'backup', 'settings', 'platform'
  ];
  if (validSections.includes(hash as NavSection)) {
    return hash as NavSection;
  }
  return 'dashboard';
}

const ACTIVE_SESSION_UID_KEY = 'rackstock_active_session_uid';

function writeActiveSessionUid(uid: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (uid) {
      window.localStorage.setItem(ACTIVE_SESSION_UID_KEY, uid);
    } else {
      window.localStorage.removeItem(ACTIVE_SESSION_UID_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  // Preferences
  const [language, setLanguage] = useState<Language>(readInitialLanguage);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const t = useMemo(() => createTranslator(language), [language]);

  // Always require explicit sign-in on fresh app load; Remember checkbox only auto-fills email ID
  const [authReady, setAuthReady] = useState(false);
  const [authTokenReady, setAuthTokenReady] = useState(false);
  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [sessionUnlocked, setSessionUnlocked] = useState<boolean>(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<Error | null>(null);
  const [d1NotBoundMessage, setD1NotBoundMessage] = useState<string | null>(null);
  const [hasRecoverableLocalCache, setHasRecoverableLocalCache] = useState(false);
  const hydratedPrefsForUidRef = useRef<string | null>(null);
  const activeAuthUidRef = useRef<string | null>(null);
  const d1RevRef = useRef<{ orgId: string; orgRev: number; platformRev: number }>({
    orgId: '',
    orgRev: 0,
    platformRev: 0,
  });
  const knownScopesRef = useRef<Set<string>>(new Set());
  const syncInFlightRef = useRef(false);
  const pendingResyncRef = useRef(false);
  const syncFromD1Ref = useRef<(opts?: { forceFull?: boolean }) => Promise<void>>(async () => {});

  // Navigation & UI state
  const [activeSection, setActiveSection] = useState<NavSection>(readInitialSection);

  useEffect(() => {
    try {
      if (window.location.hash !== `#${activeSection}`) {
        window.location.hash = activeSection;
      }
    } catch {
      // ignore
    }
  }, [activeSection]);

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace('#', '').trim() as NavSection;
      const validSections: NavSection[] = [
        'dashboard', 'inventory', 'adjustmentRequests', 'operations', 'vehicleRegister', 'reorderPo',
        'fsnAgeing', 'audit', 'movements', 'reports', 'excel', 'users', 'backup', 'settings', 'platform'
      ];
      if (validSections.includes(hash)) {
        setActiveSection(hash);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);
  const [inventorySubTab, setInventorySubTab] = useState<'parts' | 'racks' | 'lubricants'>('parts');
  const [openAddRackTrigger, setOpenAddRackTrigger] = useState(0);
  const [focusedRackRequest, setFocusedRackRequest] = useState<{
    rackId: string;
    nonce: number;
  } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [tableDensity, setTableDensity] = useState<'comfortable' | 'compact'>(() => {
    try {
      return window.localStorage.getItem('rackstock_density') === 'compact'
        ? 'compact'
        : 'comfortable';
    } catch {
      return 'comfortable';
    }
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.density = tableDensity;
    }
    try {
      window.localStorage.setItem('rackstock_density', tableDensity);
    } catch {
      // ignore
    }
  }, [tableDensity]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [vehicleSubTab, setVehicleSubTab] = useState<'register' | 'estimate'>('register');
  const [inventorySearch, setInventorySearch] = useState('');
  const [fsnFilterRequest, setFsnFilterRequest] = useState<FsnFilterMode>('ALL');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [operationPreset, setOperationPreset] = useState<{
    operation: 'IN' | 'OUT' | 'TRANSFER';
    partId: string;
    rackId?: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Session PIN lock & 15-minute inactivity auto-lock state
  const [isPinLocked, setIsPinLocked] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinLockReason, setPinLockReason] = useState<'manual' | 'inactivity'>('manual');
  const [pinConfigVersion, setPinConfigVersion] = useState(0);
  const lastActivityMsRef = useRef<number>(Date.now());

  // Store-scoped offline backup tracker (`lastBackupAt` & `hasUnsavedChanges`)
  const [backupStatus, setBackupStatus] = useState<BackupTrackerState>(() => ({
    ...EMPTY_BACKUP_TRACKER,
  }));

  // Handle mobile hardware back button (popstate) only when scanner modal opens
  useEffect(() => {
    if (!sessionUnlocked || !scannerOpen) return;

    try {
      window.history.pushState({ scanner: true }, '');
    } catch {
      // Ignore history API restrictions in sandboxed iframes
    }

    const handlePopState = () => {
      setScannerOpen(false);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [sessionUnlocked, scannerOpen]);

  // Shared D1 cloud data (strictly scoped to caller's organizationId)
  const [parts, setParts] = useState<Part[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [balances, setBalances] = useState<StockBalance[]>([]);
  const [partsLoaded, setPartsLoaded] = useState(false);
  const [racksLoaded, setRacksLoaded] = useState(false);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [vehicleEntries, setVehicleEntries] = useState<VehicleRegisterEntry[]>([]);
  const [jobCardDrafts, setJobCardDrafts] = useState<JobCardDraft[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [lubricantDrums, setLubricantDrums] = useState<LubricantDrum[]>([]);
  const [lubricantDrumsLoaded, setLubricantDrumsLoaded] = useState(false);
  const [stockAdjustmentRequests, setStockAdjustmentRequests] = useState<StockAdjustmentRequest[]>([]);
  const partsRef = useRef<Part[]>([]);
  partsRef.current = parts;
  const racksRef = useRef<Rack[]>([]);
  racksRef.current = racks;
  const balancesRef = useRef<StockBalance[]>([]);
  balancesRef.current = balances;
  const movementsRef = useRef<Movement[]>([]);
  movementsRef.current = movements;
  const vehicleEntriesRef = useRef<VehicleRegisterEntry[]>([]);
  vehicleEntriesRef.current = vehicleEntries;
  const jobCardDraftsRef = useRef<JobCardDraft[]>([]);
  jobCardDraftsRef.current = jobCardDrafts;
  const estimatesRef = useRef<Estimate[]>([]);
  estimatesRef.current = estimates;
  const lubricantDrumsRef = useRef<LubricantDrum[]>([]);
  lubricantDrumsRef.current = lubricantDrums;
  const stockAdjustmentRequestsRef = useRef<StockAdjustmentRequest[]>([]);
  stockAdjustmentRequestsRef.current = stockAdjustmentRequests;
  const lubricantMigrationInFlightRef = useRef(false);
  const [poDraftsCount, setPoDraftsCount] = useState(0);
  const lubricantStats = useMemo(
    () => ({
      total: lubricantDrums.length,
      lowLevel: lubricantDrums.filter((d) => computeDrumMetrics(d).isLowLevel).length,
    }),
    [lubricantDrums]
  );
  const [estimateTransferDraft, setEstimateTransferDraft] = useState<EstimateJobCardDraft | null>(
    null
  );
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [savedCompanyProfile, setSavedCompanyProfile] = useState<CompanyProfile | null>(null);

  // Multi-Tenant Organization & Platform Owner state
  const [currentOrganization, setCurrentOrganization] = useState<Organization | null>(null);
  const [myRegistration, setMyRegistration] = useState<StoreRegistrationRequest | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [storeRegistrations, setStoreRegistrations] = useState<StoreRegistrationRequest[]>([]);
  const [platformAuditLogs, setPlatformAuditLogs] = useState<PlatformAuditLog[]>([]);
  const [migrationReport, setMigrationReport] = useState<OwnerMigrationReport | null>(null);

  // Active balances exclude any legacy orphaned balances whose part or rack no longer exists
  const activeBalances = useMemo(
    () =>
      partsLoaded && racksLoaded
        ? filterActiveStockBalances(parts, racks, balances)
        : balances,
    [parts, racks, balances, partsLoaded, racksLoaded]
  );

  // O(N + M) memoized low-stock count aligned via shared computeInventoryHealthSummary across all views
  const lowStockCount = useMemo(
    () => computeInventoryHealthSummary(parts, activeBalances).totalAlertCount,
    [parts, activeBalances]
  );

  const deadStockCount = useMemo(() => {
    const records = computePartFsnAgeing({
      parts,
      balances: activeBalances,
      movements,
      vehicleEntries,
    });
    return buildFsnSummaryMetrics(records).deadCount;
  }, [parts, activeBalances, movements, vehicleEntries]);

  // Offline queue state (scoped per organizationId)
  const [pendingOps, setPendingOps] = useState<PendingOfflineOp[]>([]);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const pendingSignUpNameRef = useRef<string | null>(null);
  const pendingStoreRegistrationRef = useRef<boolean>(false);
  const ranOwnerMigrationForUidRef = useRef<string | null>(null);

  const showToast = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'success') => {
      setToast({ id: Date.now(), message, tone });
    },
    []
  );

  const handleClearEstimateDraft = useCallback(() => {
    setEstimateTransferDraft(null);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);



  // Apply language attribute to <html>
  useEffect(() => {
    document.documentElement.lang = language;
    try {
      window.localStorage.setItem('rackstock_lang', language);
    } catch {
      // ignore storage errors
    }
  }, [language]);

  // Apply Light / Dark / System theme to <html>
  useEffect(() => {
    try {
      window.localStorage.setItem('rackstock_theme', theme);
    } catch {
      // ignore storage errors
    }

    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = theme === 'dark' || (theme === 'system' && mql.matches);
      document.documentElement.classList.toggle('dark', isDark);
    };
    apply();

    if (theme === 'system') {
      mql.addEventListener('change', apply);
      return () => mql.removeEventListener('change', apply);
    }
    return undefined;
  }, [theme]);


  // Sync explicit sign-out across browser tabs and proactively keep auth tokens fresh on tab resume
  useEffect(() => {
    // Clear any stale legacy auto-unlock key from earlier sessions so app always opens at Login
    writeActiveSessionUid('');

    const handleStorageSync = (event: StorageEvent) => {
      if (event.key !== ACTIVE_SESSION_UID_KEY) return;
      if (!event.newValue) {
        setIsPinLocked(false);
        setPinModalOpen(false);
        setSessionUnlocked(false);
        setFatalError(null);
      }
    };

    const handleTabVisible = () => {
      if (
        document.visibilityState === 'visible' &&
        auth.currentUser &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        void auth.currentUser.getIdToken().catch(() => {});
      }
    };

    window.addEventListener('storage', handleStorageSync);
    document.addEventListener('visibilitychange', handleTabVisible);
    return () => {
      window.removeEventListener('storage', handleStorageSync);
      document.removeEventListener('visibilitychange', handleTabVisible);
    };
  }, []);

  // Firebase Auth listener + D1 profile bootstrap
  useEffect(() => {
    let effectDisposed = false;
    let authRunSeq = 0;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let tokenTimerId: ReturnType<typeof setTimeout> | null = null;
    let authBootTimeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!effectDisposed) {
        setAuthReady(true);
      }
    }, 5000);

    const authUnsub = onAuthStateChanged(auth, (fbUser) => {
      const runSeq = ++authRunSeq;
      if (authBootTimeoutId) {
        clearTimeout(authBootTimeoutId);
        authBootTimeoutId = null;
      }
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (tokenTimerId) {
        clearTimeout(tokenTimerId);
        tokenTimerId = null;
      }

      setAuthUser(fbUser);
      setAuthError(null);
      setFatalError(null);

      if (!fbUser) {
        activeAuthUidRef.current = null;
        hydratedPrefsForUidRef.current = null;
        ranOwnerMigrationForUidRef.current = null;
        d1RevRef.current = { orgId: '', orgRev: 0, platformRev: 0 };
        knownScopesRef.current = new Set();
        setD1NotBoundMessage(null);
        setHasRecoverableLocalCache(false);
        // NOTE: Do NOT wipe ACTIVE_SESSION_UID_KEY in localStorage here — a transient null or partitioned
        // tab must never log out other open tabs. Only explicit Sign Out clears ACTIVE_SESSION_UID_KEY.
        setAuthTokenReady(false);
        setSessionUnlocked(false);
        setUserProfile(null);
        setCurrentOrganization(null);
        setMyRegistration(null);
        setOrganizations([]);
        setStoreRegistrations([]);
        setPlatformAuditLogs([]);
        setMigrationReport(null);
        setParts([]);
        setRacks([]);
        setBalances([]);
        setPartsLoaded(false);
        setRacksLoaded(false);
        setMovements([]);
        setVehicleEntries([]);
        setEstimates([]);
        setLubricantDrums([]);
        setStockAdjustmentRequests([]);
        setLubricantDrumsLoaded(false);
        setPoDraftsCount(0);
        setEstimateTransferDraft(null);
        setAuditLogs([]);
        setUsers([]);
        setSettings(null);
        setPendingOps([]);
        setAuthReady(true);
        return;
      }

      const isSameUid = activeAuthUidRef.current === fbUser.uid;
      activeAuthUidRef.current = fbUser.uid;

      // Never auto-unlock the Dashboard from cached localStorage/IndexedDB auth state.
      // Only explicit user sign-in (Email/Password, Google, or Register) sets sessionUnlocked = true.

      if (!isSameUid) {
        setAuthTokenReady(false);
      }
      tokenTimerId = setTimeout(() => {
        if (!effectDisposed && runSeq === authRunSeq) {
          setAuthTokenReady(true);
        }
      }, 2500);
      void fbUser
        .getIdToken()
        .catch(() => '')
        .finally(() => {
          if (tokenTimerId) {
            clearTimeout(tokenTimerId);
            tokenTimerId = null;
          }
          if (!effectDisposed && runSeq === authRunSeq) {
            setAuthTokenReady(true);
          }
        });

      // If a customer store registration is actively in-flight, let handleRegisterStore
      // create the D1 store registration & profile directly.
      if (pendingStoreRegistrationRef.current) {
        setAuthReady(true);
        return;
      }

      // Safety fallback timeout: if profile loading takes > 4s, unblock app with safe default profile
      const fallbackTimer = setTimeout(() => {
        if (effectDisposed || runSeq !== authRunSeq) return;
        const email = fbUser.email ?? 'user@rackstock.local';
        const isOwner = isVerifiedBootstrapOwnerIdentity(
          fbUser.uid,
          email,
          fbUser.emailVerified
        );
        const defaultProf: UserProfile = {
          uid: fbUser.uid,
          email,
          displayName: pendingSignUpNameRef.current || fbUser.displayName || email.split('@')[0] || 'User',
          role: isOwner ? 'PLATFORM_OWNER' : 'STORE_STAFF',
          organizationId: isOwner ? OWNER_ORGANIZATION_ID : '',
          active: isOwner,
          accountStatus: isOwner ? 'ACTIVE' : 'PENDING',
          approvalStatus: isOwner ? 'approved' : 'pending',
          language: 'en',
          theme: 'system',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        setUserProfile(defaultProf);
        setAuthReady(true);
      }, 4000);
      timeoutId = fallbackTimer;

      const signUpDisplayName = pendingSignUpNameRef.current;
      pendingSignUpNameRef.current = null;

      void ensureUserProfile({
        uid: fbUser.uid,
        email: fbUser.email,
        displayName: signUpDisplayName || fbUser.displayName,
        emailVerified: fbUser.emailVerified,
      })
        .then((initialProfile) => {
          if (effectDisposed || runSeq !== authRunSeq) return;
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          setD1NotBoundMessage(null);
          setAuthError(null);
          setUserProfile(initialProfile);
          if (hydratedPrefsForUidRef.current !== initialProfile.uid) {
            hydratedPrefsForUidRef.current = initialProfile.uid;
            setLanguage(initialProfile.language);
            const localTheme = readInitialTheme();
            const activeTheme = localTheme !== 'system' ? localTheme : initialProfile.theme;
            setTheme(activeTheme);
            if (activeTheme !== initialProfile.theme) {
              void updateOwnPreferences(initialProfile.uid, { theme: activeTheme }).catch(() => {});
            }
          }
          setAuthReady(true);
        })
        .catch((err) => {
          if (effectDisposed || runSeq !== authRunSeq) return;
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          if (isD1NotBoundError(err)) {
            setD1NotBoundMessage(
              err instanceof Error
                ? err.message
                : 'Cloudflare D1 database binding (DB) is not configured yet.'
            );
          }
          const email = fbUser.email ?? 'user@rackstock.local';
          const isOwner = isVerifiedBootstrapOwnerIdentity(
            fbUser.uid,
            email,
            fbUser.emailVerified
          );
          const defaultProf: UserProfile = {
            uid: fbUser.uid,
            email,
            displayName: signUpDisplayName || fbUser.displayName || email.split('@')[0] || 'User',
            role: isOwner ? 'PLATFORM_OWNER' : 'STORE_STAFF',
            organizationId: isOwner ? OWNER_ORGANIZATION_ID : '',
            active: isOwner,
            accountStatus: isOwner ? 'ACTIVE' : 'PENDING',
            approvalStatus: isOwner ? 'approved' : 'pending',
            language: 'en',
            theme: 'system',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          setUserProfile(defaultProf);
          setAuthReady(true);
          if (!isD1NotBoundError(err)) {
            setAuthError(err instanceof Error ? err.message : String(err));
          }
        });
    });

    return () => {
      effectDisposed = true;
      if (authBootTimeoutId) clearTimeout(authBootTimeoutId);
      if (timeoutId) clearTimeout(timeoutId);
      if (tokenTimerId) clearTimeout(tokenTimerId);
      authUnsub();
    };
  }, []);

  // Inactivity lock is handled cleanly via the 15-minute Read-Only Mode lock below.

  const authUid = authUser?.uid ?? '';
  const userProfileUid = userProfile?.uid ?? '';
  const userProfileActive = Boolean(userProfile?.active);

  // Poll caller's Store Registration & approval status via D1 when awaiting approval or rejected
  useEffect(() => {
    if (!authReady || !authUid || !userProfileUid || userProfileActive) {
      setMyRegistration(null);
      return;
    }

    let cancelled = false;
    const pollStatus = async () => {
      if (cancelled || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      try {
        const res = await d1Sync({ sinceRev: 0, platformRev: 0, scopes: [], knownScopes: [] });
        if (cancelled) return;
        setD1NotBoundMessage(null);
        if (res.myRegistration) {
          setMyRegistration(
            mapStoreRegistrationDoc(
              res.myRegistration.id || authUid,
              res.myRegistration as unknown as Record<string, unknown>
            )
          );
        } else {
          setMyRegistration(null);
        }
        if (res.profile) {
          setUserProfile(res.profile);
        }
      } catch (err) {
        if (!cancelled && isD1NotBoundError(err)) {
          setD1NotBoundMessage(err instanceof Error ? err.message : 'Cloudflare D1 database is not bound.');
        }
      }
    };

    void pollStatus();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollStatus();
      }
    }, 15_000);
    const onFocus = () => void pollStatus();
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
    };
  }, [authReady, authUid, userProfileUid, userProfileActive]);

  const activeOrgId = (userProfile?.organizationId ?? '').trim();
  const isPlatformOwner = isPlatformOwnerRole(userProfile?.role);
  const canOperate = isStoreOperatorRole(userProfile?.role);
  const isAdmin = isAdminRole(userProfile?.role);

  useEffect(() => {
    if (!authReady || !authUid || !userProfileUid || !userProfileActive || activeOrgId.length < 3) {
      setCurrentOrganization(null);
    }
  }, [authReady, authUid, userProfileUid, userProfileActive, activeOrgId]);

  const isStoreSuspended = Boolean(
    !isPlatformOwner && currentOrganization && currentOrganization.status === 'SUSPENDED'
  );

  // Clear store data immediately if store gets suspended in real time
  useEffect(() => {
    if (!isStoreSuspended) return;
    setParts([]);
    setRacks([]);
    setBalances([]);
    setMovements([]);
    setVehicleEntries([]);
    setEstimates([]);
    setLubricantDrums([]);
    setStockAdjustmentRequests([]);
    setLubricantDrumsLoaded(false);
    setPoDraftsCount(0);
    setEstimateTransferDraft(null);
    setAuditLogs([]);
    setUsers([]);
    setSettings(null);
  }, [isStoreSuspended]);

  // Guard navigation if a non-owner somehow targets the Platform Owner section
  useEffect(() => {
    if (activeSection === 'platform' && !isPlatformOwner) {
      setActiveSection('dashboard');
    }
  }, [activeSection, isPlatformOwner]);

  // Reload org-scoped IndexedDB offline queue, bulk inventory snapshot, Company Profile, and backup tracker
  useEffect(() => {
    let cancelled = false;
    if (activeOrgId.length >= 3) {
      setPendingOps(readOfflineQueue(activeOrgId));
      setSavedCompanyProfile(readStoreCompanyProfile(activeOrgId));
      setBackupStatus(readBackupTracker(activeOrgId));
      void hydrateOfflineQueueFromIdb(activeOrgId).then((hydrated) => {
        if (!cancelled) setPendingOps(hydrated);
      });
      void loadOrgBulkDataFromIdb(activeOrgId).then((cached) => {
        if (cancelled || !cached) return;
        setParts((prev) => (prev.length === 0 && cached.parts.length > 0 ? cached.parts : prev));
        setRacks((prev) => (prev.length === 0 && cached.racks.length > 0 ? cached.racks : prev));
        setBalances((prev) =>
          prev.length === 0 && cached.balances.length > 0 ? cached.balances : prev
        );
        setMovements((prev) =>
          prev.length === 0 && cached.movements.length > 0 ? cached.movements : prev
        );
        setVehicleEntries((prev) =>
          prev.length === 0 && cached.vehicleEntries.length > 0 ? cached.vehicleEntries : prev
        );
        setEstimates((prev) =>
          prev.length === 0 && cached.estimates.length > 0 ? cached.estimates : prev
        );
      });
      void readPoDraftsFromIdb(activeOrgId).then((drafts) => {
        if (!cancelled) setPoDraftsCount(drafts.length);
      });
      void readLubricantDrumsFromIdb(activeOrgId).then((cachedDrums) => {
        if (!cancelled && cachedDrums.length > 0) {
          setLubricantDrums((prev) => (prev.length === 0 ? cachedDrums : prev));
        }
      });
    } else {
      setPendingOps([]);
      setSavedCompanyProfile(null);
      setBackupStatus({ ...EMPTY_BACKUP_TRACKER });
      setPoDraftsCount(0);
      setLubricantDrums([]);
      setStockAdjustmentRequests([]);
      setLubricantDrumsLoaded(false);
    }
    return () => {
      cancelled = true;
    };
  }, [activeOrgId]);

  const handleClearLocalIdbCache = useCallback(async () => {
    if (activeOrgId.length < 3) return;
    await clearOrgIdbCache(activeOrgId);
    // Immediately re-cache live state if currently loaded
    void Promise.all([
      saveOrgCollectionToIdb(activeOrgId, 'parts', parts),
      saveOrgCollectionToIdb(activeOrgId, 'racks', racks),
      saveOrgCollectionToIdb(activeOrgId, 'stockBalances', balances),
      saveOrgCollectionToIdb(activeOrgId, 'movements', movements),
      saveOrgCollectionToIdb(activeOrgId, 'vehicleEntries', vehicleEntries),
      saveOrgCollectionToIdb(activeOrgId, 'estimates', estimates),
      saveLubricantDrumsToIdb(activeOrgId, lubricantDrums),
      saveOrgCollectionToIdb(activeOrgId, 'offlineQueue', pendingOps),
    ]);
    showToast(t('toastIdbCompacted'), 'success');
  }, [
    activeOrgId,
    parts,
    racks,
    balances,
    movements,
    vehicleEntries,
    estimates,
    lubricantDrums,
    pendingOps,
    showToast,
    t,
  ]);

  const pinScopeId = useMemo(
    () => (userProfile && activeOrgId.length >= 3 ? `${activeOrgId}_${userProfile.uid}` : ''),
    [activeOrgId, userProfile]
  );

  const hasPinConfigured = useMemo(() => {
    void pinConfigVersion;
    return pinScopeId ? hasConfiguredPin(pinScopeId) : false;
  }, [pinScopeId, pinConfigVersion]);

  const noteInventoryMutated = useCallback(() => {
    if (activeOrgId.length < 3) return;
    setBackupStatus((prev) => markInventoryChanged(activeOrgId, prev));
  }, [activeOrgId]);

  const handleExcelExported = useCallback(() => {
    if (activeOrgId.length < 3) return;
    setBackupStatus((prev) => markBackupCompleted(activeOrgId, 'excel', prev));
    showToast(t('toastExcelBackupUpdated'), 'success');
  }, [activeOrgId, showToast, t]);

  const handleLockSession = useCallback((reason: 'manual' | 'inactivity' = 'manual') => {
    setIsPinLocked(true);
    setPinLockReason(reason);
    setPinModalOpen(true);
  }, []);

  const handlePinUnlocked = useCallback(() => {
    lastActivityMsRef.current = Date.now();
    setIsPinLocked(false);
    setPinModalOpen(false);
    showToast(t('toastSessionUnlocked'), 'success');
  }, [showToast, t]);

  // Automatic 15-minute inactivity lock -> switches session to Locked / Read-Only Mode
  useEffect(() => {
    if (!sessionUnlocked || !userProfile || isPinLocked) return;

    lastActivityMsRef.current = Date.now();

    let lastRecorded = Date.now();
    const recordActivity = () => {
      const now = Date.now();
      if (now - lastRecorded > 1000) {
        lastRecorded = now;
        lastActivityMsRef.current = now;
      }
    };

    const checkInactivity = () => {
      if (isSessionInactiveExpired(lastActivityMsRef.current, Date.now(), INACTIVITY_LOCK_MS)) {
        handleLockSession('inactivity');
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
      'mousemove',
    ];
    for (const evt of events) {
      window.addEventListener(evt, recordActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const intervalId = window.setInterval(checkInactivity, 15_000);

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, recordActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, [sessionUnlocked, userProfile, isPinLocked, handleLockSession]);

  const effectiveCompanyProfile = useMemo(
    () => resolveEffectiveCompanyProfile(savedCompanyProfile, settings, currentOrganization),
    [savedCompanyProfile, settings, currentOrganization]
  );

  // D1 cloud sync gate (strictly gated on active unlocked session, valid ID token, & active org)
  const canSubscribe = Boolean(
    authReady &&
      authTokenReady &&
      authUser &&
      userProfile &&
      userProfile.active &&
      sessionUnlocked &&
      activeOrgId.length >= 3 &&
      !isStoreSuspended
  );

  // Lazy-latch secondary collection listeners once a relevant tab is opened in the current session,
  // avoiding startup reads while also preventing duplicate re-reads when switching tabs.
  const subscriptionScopeKey = `${authUid ?? ''}:${activeOrgId}`;
  const [deferredSyncFlags, setDeferredSyncFlags] = useState({
    scope: '',
    vehicle: false,
    estimates: false,
    auditLogs: false,
  });

  const needsVehicleSync =
    activeSection === 'vehicleRegister' ||
    activeSection === 'estimate' ||
    activeSection === 'reorderPo' ||
    activeSection === 'fsnAgeing' ||
    activeSection === 'reports' ||
    activeSection === 'backup';
  const needsEstimatesSync =
    activeSection === 'estimate' ||
    activeSection === 'vehicleRegister' ||
    activeSection === 'backup';
  const needsAuditLogsSync = activeSection === 'movements';

  useEffect(() => {
    setDeferredSyncFlags((prev) => {
      const sameScope = prev.scope === subscriptionScopeKey;
      const nextVehicle = (sameScope ? prev.vehicle : false) || needsVehicleSync;
      const nextEstimates = (sameScope ? prev.estimates : false) || needsEstimatesSync;
      const nextAuditLogs = (sameScope ? prev.auditLogs : false) || needsAuditLogsSync;
      if (
        sameScope &&
        prev.vehicle === nextVehicle &&
        prev.estimates === nextEstimates &&
        prev.auditLogs === nextAuditLogs
      ) {
        return prev;
      }
      return {
        scope: subscriptionScopeKey,
        vehicle: nextVehicle,
        estimates: nextEstimates,
        auditLogs: nextAuditLogs,
      };
    });
  }, [subscriptionScopeKey, needsVehicleSync, needsEstimatesSync, needsAuditLogsSync]);

  const vehicleSyncEnabled =
    deferredSyncFlags.scope === subscriptionScopeKey
      ? deferredSyncFlags.vehicle
      : needsVehicleSync;
  const estimatesSyncEnabled =
    deferredSyncFlags.scope === subscriptionScopeKey
      ? deferredSyncFlags.estimates
      : needsEstimatesSync;
  const auditLogsSyncEnabled =
    deferredSyncFlags.scope === subscriptionScopeKey
      ? deferredSyncFlags.auditLogs
      : needsAuditLogsSync;

  // Auto-run safe idempotent owner organization creation & legacy staff migration once per account/browser
  // (Manual re-verification remains available anytime in Platform Control -> Owner Store Integrity)
  useEffect(() => {
    if (!canSubscribe || !isPlatformOwner || !userProfile) return;
    if (ranOwnerMigrationForUidRef.current === userProfile.uid) return;
    ranOwnerMigrationForUidRef.current = userProfile.uid;

    const ownerMigratedKey = `rackstock_owner_migrated_v1_${userProfile.uid}`;
    try {
      if (typeof window !== 'undefined' && window.localStorage.getItem(ownerMigratedKey) === '1') {
        return;
      }
    } catch {
      // ignore storage read failure
    }

    void ensureOwnerOrganizationAndMigrate(userProfile, settings?.organizationName)
      .then((report) => {
        setMigrationReport(report);
        try {
          if (typeof window !== 'undefined') {
            window.localStorage.setItem(ownerMigratedKey, '1');
          }
        } catch {
          // ignore storage write failure
        }
        void syncFromD1Ref.current({ forceFull: true });
      })
      .catch(() => {
        // Non-fatal; Owner can also re-run manually in Platform Owner Dashboard
      });
  }, [canSubscribe, isPlatformOwner, userProfile, settings?.organizationName]);

  // Incremental D1 Sync Engine (/api/sync): replaces all Firestore onSnapshot listeners
  const syncFromD1 = useCallback(
    async (options?: { forceFull?: boolean }) => {
      if (!canSubscribe || !authUid || activeOrgId.length < 3) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      if (syncInFlightRef.current) {
        pendingResyncRef.current = true;
        return;
      }
      syncInFlightRef.current = true;
      const orgId = activeOrgId;

      try {
        if (options?.forceFull || d1RevRef.current.orgId !== orgId) {
          d1RevRef.current = { orgId, orgRev: 0, platformRev: 0 };
          knownScopesRef.current = new Set();
        }

        const scopes: string[] = ['core'];
        if (vehicleSyncEnabled) scopes.push('vehicle');
        if (estimatesSyncEnabled) scopes.push('estimates');
        if (canOperate && auditLogsSyncEnabled) scopes.push('audit');
        if (isAdmin && (isPlatformOwner || activeSection === 'users' || activeSection === 'platform')) {
          scopes.push('users');
        }
        if (isPlatformOwner) {
          scopes.push('platform');
        }

        const res = await d1Sync({
          sinceRev: d1RevRef.current.orgRev,
          platformRev: d1RevRef.current.platformRev,
          scopes,
          knownScopes: Array.from(knownScopesRef.current),
        });

        setD1NotBoundMessage(null);
        d1RevRef.current = { orgId, orgRev: res.orgRev, platformRev: res.platformRev };

        if (res.organization) {
          setCurrentOrganization(
            mapOrganizationDoc(
              res.organization.id || orgId,
              res.organization as unknown as Record<string, unknown>
            )
          );
        } else if (res.suspended) {
          setCurrentOrganization(null);
        }

        if (res.profile) {
          setUserProfile((prev) => {
            if (
              prev &&
              prev.uid === res.profile.uid &&
              prev.active === res.profile.active &&
              prev.role === res.profile.role &&
              prev.organizationId === res.profile.organizationId &&
              prev.updatedAt === res.profile.updatedAt &&
              prev.approvalStatus === res.profile.approvalStatus
            ) {
              return prev;
            }
            return res.profile;
          });
        }

        if (res.suspended) {
          return;
        }

        const fullScopes = new Set(res.fullScopes ?? []);
        const deltaScopes = new Set(res.deltaScopes ?? []);
        for (const s of fullScopes) knownScopesRef.current.add(s);
        for (const s of deltaScopes) knownScopesRef.current.add(s);

        const cols = res.collections ?? {};
        const dels = res.deletedIds ?? {};

        // Safe non-destructive recovery check: if D1 is brand new (orgRev === 0 & core collections empty),
        // preserve existing IndexedDB cache so the admin can upload it to D1 instead of losing local history.
        let preserveLocalCoreCache = false;
        if (fullScopes.has('core')) {
          const serverCoreEmpty =
            res.orgRev === 0 &&
            (cols.parts ?? []).length === 0 &&
            (cols.racks ?? []).length === 0 &&
            (cols.stockBalances ?? []).length === 0 &&
            (cols.movements ?? []).length === 0 &&
            (cols.lubricantDrums ?? []).length === 0;

          if (serverCoreEmpty) {
            const [idbBulk, idbDrums] = await Promise.all([
              loadOrgBulkDataFromIdb(orgId),
              readLubricantDrumsFromIdb(orgId),
            ]);
            const hasLocalCore =
              Boolean(
                idbBulk &&
                  (idbBulk.parts.length > 0 ||
                    idbBulk.racks.length > 0 ||
                    idbBulk.balances.length > 0 ||
                    idbBulk.movements.length > 0)
              ) ||
              idbDrums.length > 0 ||
              partsRef.current.length > 0 ||
              racksRef.current.length > 0 ||
              balancesRef.current.length > 0 ||
              movementsRef.current.length > 0 ||
              lubricantDrumsRef.current.length > 0;

            if (hasLocalCore) {
              preserveLocalCoreCache = true;
              if (idbBulk) {
                if (partsRef.current.length === 0 && idbBulk.parts.length > 0) {
                  setParts(idbBulk.parts);
                }
                if (racksRef.current.length === 0 && idbBulk.racks.length > 0) {
                  setRacks(idbBulk.racks);
                }
                if (balancesRef.current.length === 0 && idbBulk.balances.length > 0) {
                  setBalances(idbBulk.balances);
                }
                if (movementsRef.current.length === 0 && idbBulk.movements.length > 0) {
                  setMovements(idbBulk.movements);
                }
              }
              if (lubricantDrumsRef.current.length === 0 && idbDrums.length > 0) {
                setLubricantDrums(idbDrums);
              }
              setHasRecoverableLocalCache(true);
              setPartsLoaded(true);
              setRacksLoaded(true);
              setLubricantDrumsLoaded(true);
            }
          } else {
            setHasRecoverableLocalCache(false);
          }
        }

        if (!preserveLocalCoreCache && (fullScopes.has('core') || deltaScopes.has('core'))) {
          const isFull = fullScopes.has('core');

          if (isFull || (cols.parts ?? []).length > 0 || (dels.parts ?? []).length > 0) {
            const incomingParts = (cols.parts ?? []).map((r) => mapPartRow(r, orgId));
            const nextParts = isFull
              ? incomingParts.sort(sortParts)
              : mergeById(partsRef.current, incomingParts, dels.parts ?? [], sortParts);
            setParts(nextParts);
            void saveOrgCollectionToIdb(orgId, 'parts', nextParts);
          }
          setPartsLoaded(true);

          if (isFull || (cols.racks ?? []).length > 0 || (dels.racks ?? []).length > 0) {
            const incomingRacks = (cols.racks ?? []).map((r) => mapRackRow(r, orgId));
            const nextRacks = isFull
              ? incomingRacks.sort(sortRacks)
              : mergeById(racksRef.current, incomingRacks, dels.racks ?? [], sortRacks);
            setRacks(nextRacks);
            void saveOrgCollectionToIdb(orgId, 'racks', nextRacks);
          }
          setRacksLoaded(true);

          if (isFull || (cols.stockBalances ?? []).length > 0 || (dels.stockBalances ?? []).length > 0) {
            const incomingBalances = (cols.stockBalances ?? []).map((r) => mapBalanceRow(r, orgId));
            const nextBalances = isFull
              ? incomingBalances.sort(sortBalances)
              : mergeById(balancesRef.current, incomingBalances, dels.stockBalances ?? [], sortBalances);
            setBalances(nextBalances);
            void saveOrgCollectionToIdb(orgId, 'stockBalances', nextBalances);
          }

          if (isFull || (cols.movements ?? []).length > 0 || (dels.movements ?? []).length > 0) {
            const incomingMovements = (cols.movements ?? []).map((r) => mapMovementRow(r, orgId));
            const nextMovements = isFull
              ? incomingMovements.sort(sortMovements)
              : mergeById(movementsRef.current, incomingMovements, dels.movements ?? [], sortMovements);
            setMovements(nextMovements);
            void saveOrgCollectionToIdb(orgId, 'movements', nextMovements);
          }

          if (isFull || (cols.settings ?? []).length > 0 || (dels.settings ?? []).length > 0) {
            const expectedSettingId = getSettingsDocId(orgId);
            const rawSettingsList = cols.settings ?? [];
            const matchedSetting =
              rawSettingsList.find((r) => String(r.id ?? '') === expectedSettingId) ?? rawSettingsList[0];
            if (matchedSetting) {
              setSettings(mapSettingsRow(matchedSetting, orgId));
            } else if (isFull || (dels.settings ?? []).length > 0) {
              setSettings(null);
            }
          }

          if (isFull || (cols.lubricantDrums ?? []).length > 0 || (dels.lubricantDrums ?? []).length > 0) {
            const incomingDrums = (cols.lubricantDrums ?? [])
              .map((r) => mapLubricantDrumDoc(String(r.id ?? ''), orgId, r))
              .sort(sortDrums);
            let migratedFlag = false;
            try {
              migratedFlag =
                typeof window !== 'undefined' &&
                window.localStorage.getItem(`rackstock_lub_cloud_migrated_v1_${orgId}`) === '1';
            } catch {
              migratedFlag = false;
            }
            const nextDrums = isFull
              ? incomingDrums
              : mergeById(lubricantDrumsRef.current, incomingDrums, dels.lubricantDrums ?? [], sortDrums);

            setLubricantDrums((prev) => {
              if (isFull && !migratedFlag && canOperate && nextDrums.length === 0 && prev.length > 0) {
                return prev;
              }
              return nextDrums;
            });
            setLubricantDrumsLoaded(true);
            if (!isFull || migratedFlag || !canOperate || nextDrums.length > 0) {
              void saveLubricantDrumsToIdb(orgId, nextDrums);
            }
          } else {
            setLubricantDrumsLoaded(true);
          }

          if (
            isFull ||
            (cols.stockAdjustmentRequests ?? []).length > 0 ||
            (dels.stockAdjustmentRequests ?? []).length > 0
          ) {
            const incomingReqs = (cols.stockAdjustmentRequests ?? []).map((r) =>
              mapStockAdjustmentRequestRow(r, orgId)
            );
            const nextReqs = isFull
              ? incomingReqs.sort(sortStockAdjustmentRequests)
              : mergeById(
                  stockAdjustmentRequestsRef.current,
                  incomingReqs,
                  dels.stockAdjustmentRequests ?? [],
                  sortStockAdjustmentRequests
                );
            setStockAdjustmentRequests(nextReqs);
          }
        }

        if (!preserveLocalCoreCache && (fullScopes.has('vehicle') || deltaScopes.has('vehicle'))) {
          const isFull = fullScopes.has('vehicle');
          if (isFull || (cols.vehicleRegisters ?? []).length > 0 || (dels.vehicleRegisters ?? []).length > 0) {
            const incomingVehicles = (cols.vehicleRegisters ?? []).map((r) => mapVehicleRow(r, orgId));
            const nextVehicles = isFull
              ? incomingVehicles.sort(sortVehicles)
              : mergeById(
                  vehicleEntriesRef.current,
                  incomingVehicles,
                  dels.vehicleRegisters ?? [],
                  sortVehicles
                );
            setVehicleEntries(nextVehicles);
            void saveOrgCollectionToIdb(orgId, 'vehicleEntries', nextVehicles);
          }
          if (isFull || (cols.jobCardDrafts ?? []).length > 0 || (dels.jobCardDrafts ?? []).length > 0) {
            const incomingDrafts = (cols.jobCardDrafts ?? []).map((r) => mapJobCardDraftRow(r, orgId));
            const nextDrafts = isFull
              ? incomingDrafts.sort(sortJobCardDrafts)
              : mergeById(
                  jobCardDraftsRef.current,
                  incomingDrafts,
                  dels.jobCardDrafts ?? [],
                  sortJobCardDrafts
                );
            setJobCardDrafts(nextDrafts);
          }
        }

        if (!preserveLocalCoreCache && (fullScopes.has('estimates') || deltaScopes.has('estimates'))) {
          const isFull = fullScopes.has('estimates');
          if (isFull || (cols.estimates ?? []).length > 0 || (dels.estimates ?? []).length > 0) {
            const incomingEsts = (cols.estimates ?? []).map((r) => mapEstimateRow(r, orgId));
            const nextEsts = isFull
              ? incomingEsts.sort(sortEstimates)
              : mergeById(estimatesRef.current, incomingEsts, dels.estimates ?? [], sortEstimates);
            setEstimates(nextEsts);
            void saveOrgCollectionToIdb(orgId, 'estimates', nextEsts);
          }
        }

        if (canOperate && (fullScopes.has('audit') || deltaScopes.has('audit'))) {
          const isFull = fullScopes.has('audit');
          if (isFull || (cols.auditLogs ?? []).length > 0 || (dels.auditLogs ?? []).length > 0) {
            const incomingAudits = (cols.auditLogs ?? []).map((r) => mapAuditRow(r, orgId));
            setAuditLogs((prev) =>
              isFull
                ? incomingAudits.sort(sortAudits)
                : mergeById(prev, incomingAudits, dels.auditLogs ?? [], sortAudits).slice(0, 500)
            );
          }
        }

        if (isAdmin && fullScopes.has('users') && Array.isArray(cols.users)) {
          const nextUsers = (cols.users as unknown as UserProfile[]).slice().sort(sortUsers);
          setUsers(nextUsers);
        }

        if (isPlatformOwner && fullScopes.has('platform')) {
          if (Array.isArray(cols.organizations)) {
            setOrganizations(
              cols.organizations
                .map((r) => mapOrganizationDoc(String(r.id ?? ''), r))
                .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
            );
          }
          if (Array.isArray(cols.storeRegistrations)) {
            setStoreRegistrations(
              cols.storeRegistrations
                .map((r) => mapStoreRegistrationDoc(String(r.id ?? r.uid ?? ''), r))
                .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
            );
          }
          if (Array.isArray(cols.platformAuditLogs)) {
            setPlatformAuditLogs(
              cols.platformAuditLogs
                .map((r) => mapPlatformAuditLogDoc(String(r.id ?? ''), r))
                .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
            );
          }
        }
      } catch (err) {
        if (isD1NotBoundError(err)) {
          setD1NotBoundMessage(
            err instanceof Error
              ? err.message
              : 'Cloudflare D1 database binding (DB) is missing.'
          );
        }
        // Preserve offline IndexedDB cache on transient network / server errors
      } finally {
        syncInFlightRef.current = false;
        if (pendingResyncRef.current) {
          pendingResyncRef.current = false;
          void syncFromD1Ref.current();
        }
      }
    },
    [
      canSubscribe,
      authUid,
      activeOrgId,
      vehicleSyncEnabled,
      estimatesSyncEnabled,
      canOperate,
      auditLogsSyncEnabled,
      isAdmin,
      isPlatformOwner,
      activeSection,
    ]
  );
  syncFromD1Ref.current = syncFromD1;

  // Trigger initial & scope-activated D1 sync
  useEffect(() => {
    if (!canSubscribe || !authUid || activeOrgId.length < 3) return;
    void syncFromD1();
  }, [canSubscribe, authUid, activeOrgId, syncFromD1]);

  // Lightweight 15s foreground poll + focus / visibility / online triggers (1-row rev check when idle)
  useEffect(() => {
    if (!canSubscribe || !authUid || activeOrgId.length < 3) return;
    const triggerVisibleSync = () => {
      if (
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        void syncFromD1Ref.current();
      }
    };
    const intervalId = window.setInterval(triggerVisibleSync, 15_000);
    window.addEventListener('focus', triggerVisibleSync);
    window.addEventListener('online', triggerVisibleSync);
    document.addEventListener('visibilitychange', triggerVisibleSync);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', triggerVisibleSync);
      window.removeEventListener('online', triggerVisibleSync);
      document.removeEventListener('visibilitychange', triggerVisibleSync);
    };
  }, [canSubscribe, authUid, activeOrgId]);

  useEffect(() => {
    if (!isAdmin) {
      setUsers([]);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isPlatformOwner) {
      setOrganizations([]);
      setStoreRegistrations([]);
      setPlatformAuditLogs([]);
    }
  }, [isPlatformOwner]);

  // One-time safe upload of any locally saved mobile oil drums to D1 cloud
  useEffect(() => {
    if (
      !canSubscribe ||
      !canOperate ||
      !isOnline ||
      !lubricantDrumsLoaded ||
      !userProfile ||
      activeOrgId.length < 3
    ) {
      return;
    }

    const migrationKey = `rackstock_lub_cloud_migrated_v1_${activeOrgId}`;
    try {
      if (window.localStorage.getItem(migrationKey) === '1') return;
    } catch {
      // ignore storage read failure
    }
    if (lubricantMigrationInFlightRef.current) return;
    lubricantMigrationInFlightRef.current = true;

    void readLubricantDrumsFromIdb(activeOrgId)
      .then(async (localDrums) => {
        const cloudDrums = lubricantDrumsRef.current;
        if (localDrums.length === 0) {
          try {
            window.localStorage.setItem(migrationKey, '1');
          } catch {
            // ignore
          }
          await saveLubricantDrumsToIdb(activeOrgId, cloudDrums);
          return;
        }

        const res = await migrateLocalLubricantDrumsToCloud(
          userProfile,
          cloudDrums,
          localDrums
        );
        try {
          window.localStorage.setItem(migrationKey, '1');
        } catch {
          // ignore
        }
        if (res.migratedCount === 0) {
          await saveLubricantDrumsToIdb(activeOrgId, cloudDrums);
        } else {
          void syncFromD1Ref.current();
          showToast(
            language === 'hi'
              ? `${res.migratedCount} ऑयल ड्रम क्लाउड पर सिंक हो गए (अब फोन और PC दोनों पर दिखेंगे)`
              : `Synced ${res.migratedCount} local oil drum(s) to cloud`,
            'success'
          );
        }
      })
      .catch(() => {
        // Non-fatal; will retry automatically next time online
      })
      .finally(() => {
        lubricantMigrationInFlightRef.current = false;
      });
  }, [
    canSubscribe,
    canOperate,
    isOnline,
    lubricantDrumsLoaded,
    userProfile,
    activeOrgId,
    language,
    showToast,
  ]);

  const pendingStoresCount = useMemo(
    () =>
      isPlatformOwner
        ? storeRegistrations.filter((r) => r.status === 'PENDING').length
        : 0,
    [isPlatformOwner, storeRegistrations]
  );

  // Pending individual account approvals (exclude users already represented by a pending storeRegistration)
  const pendingApprovalsCount = useMemo(() => {
    if (!isPlatformOwner) return 0;
    const regUids = new Set(storeRegistrations.map((r) => r.uid));
    return users.filter(
      (u) => !u.active && u.approvalStatus === 'pending' && !regUids.has(u.uid)
    ).length;
  }, [isPlatformOwner, users, storeRegistrations]);

  const pendingAdjustmentRequestsCount = useMemo(
    () =>
      isAdmin
        ? stockAdjustmentRequests.filter((r) => r.status === 'PENDING').length
        : 0,
    [isAdmin, stockAdjustmentRequests]
  );

  // Offline Queue Sync (strictly scoped to caller's activeOrgId)
  const handleSyncNow = useCallback(async () => {
    if (!userProfile || !userProfile.active || !isStoreOperatorRole(userProfile.role)) return;
    if (!isOnline || syncingRef.current || activeOrgId.length < 3) return;

    const currentQueue = readOfflineQueue(activeOrgId);
    if (currentQueue.length === 0) return;

    syncingRef.current = true;
    setSyncing(true);
    try {
      const result = await syncOfflineQueue(userProfile);
      setPendingOps(result.remaining);
      if (result.synced > 0) {
        void syncFromD1Ref.current();
        showToast(`${t('operationSuccessToast')} (${result.synced})`, 'success');
      } else if (result.failed > 0) {
        showToast(t('errorGeneric'), 'error');
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [activeOrgId, isOnline, showToast, t, userProfile]);

  // Automatic background sync when connectivity returns
  useEffect(() => {
    if (isOnline && canSubscribe && canOperate && pendingOps.length > 0) {
      void handleSyncNow();
    }
  }, [isOnline, canSubscribe, canOperate, pendingOps.length, handleSyncNow]);

  // Preference handlers
  const handleChangeLanguage = useCallback(
    (nextLang: Language) => {
      setLanguage(nextLang);
      if (userProfile?.active) {
        void updateOwnPreferences(userProfile.uid, { language: nextLang }).catch(() => {
          // Local storage preserves choice offline
        });
      }
    },
    [userProfile]
  );

  const handleChangeTheme = useCallback(
    (nextTheme: ThemeMode) => {
      setTheme(nextTheme);
      if (userProfile?.active) {
        void updateOwnPreferences(userProfile.uid, { theme: nextTheme }).catch(() => {
          // Local storage preserves choice offline
        });
      }
    },
    [userProfile]
  );

  // Auth actions
  const handleEmailPasswordSignIn = async (email: string, pass: string, remember: boolean) => {
    try {
      window.localStorage.setItem('rackstock_remember_login', remember ? 'true' : 'false');
      if (remember) {
        window.localStorage.setItem('rackstock_last_userid', email.trim());
      } else {
        window.localStorage.removeItem('rackstock_last_userid');
      }
    } catch {
      // ignore
    }
    setSigningIn(true);
    setAuthError(null);
    setFatalError(null);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), pass);
      writeActiveSessionUid(cred.user.uid);
      setAuthTokenReady(true);
      setSessionUnlocked(true);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err, language));
    } finally {
      setSigningIn(false);
    }
  };

  const handleRegisterStore = async (payload: RegisterStorePayload) => {
    const cleanedEmail = payload.email.trim().toLowerCase();
    try {
      window.localStorage.setItem('rackstock_last_userid', cleanedEmail);
    } catch {
      // ignore
    }
    pendingStoreRegistrationRef.current = true;
    setSigningIn(true);
    setAuthError(null);
    setFatalError(null);
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanedEmail, payload.password);
      void updateProfile(cred.user, { displayName: payload.adminName.trim() }).catch(() => {});

      await submitStoreRegistrationRequest({
        uid: cred.user.uid,
        storeName: payload.storeName,
        adminName: payload.adminName,
        mobile: payload.mobile,
        email: cleanedEmail,
        address: payload.address,
        language,
        theme,
      });

      setUserProfile({
        uid: cred.user.uid,
        email: cleanedEmail,
        displayName: payload.adminName.trim().slice(0, 120),
        mobile: payload.mobile.trim().slice(0, 30),
        role: 'STORE_STAFF',
        organizationId: '',
        active: false,
        accountStatus: 'PENDING',
        approvalStatus: 'pending',
        language,
        theme,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      writeActiveSessionUid(cred.user.uid);
      setAuthTokenReady(true);
      setSessionUnlocked(true);
      showToast(t('storeRegisteredToast'), 'info');
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        setAuthError(err.message);
      } else {
        setAuthError(formatFirebaseAuthError(err, language));
      }
    } finally {
      pendingStoreRegistrationRef.current = false;
      setSigningIn(false);
    }
  };

  const handleGoogleSignIn = async (remember: boolean) => {
    try {
      window.localStorage.setItem('rackstock_remember_login', remember ? 'true' : 'false');
    } catch {
      // ignore
    }
    setSigningIn(true);
    setAuthError(null);
    setFatalError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (remember && cred.user.email) {
        try {
          window.localStorage.setItem('rackstock_last_userid', cred.user.email);
        } catch {
          // ignore
        }
      } else if (!remember) {
        try {
          window.localStorage.removeItem('rackstock_last_userid');
        } catch {
          // ignore
        }
      }
      writeActiveSessionUid(cred.user.uid);
      setAuthTokenReady(true);
      setSessionUnlocked(true);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err, language));
    } finally {
      setSigningIn(false);
    }
  };

  const handleForgotPassword = async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  };

  const handleSignOut = async () => {
    writeActiveSessionUid('');
    setFatalError(null);
    setAuthTokenReady(false);
    setIsPinLocked(false);
    setPinModalOpen(false);
    setSessionUnlocked(false);
    await signOut(auth);
  };

  // Automatically close global scanner if the user navigates to another section
  useEffect(() => {
    setScannerOpen(false);
  }, [activeSection]);

  const navigateToSection = useCallback((section: NavSection) => {
    if (section === 'racks') {
      setInventorySubTab('racks');
      setActiveSection('inventory');
      return;
    }
    if (section === 'lubricants') {
      setInventorySubTab('lubricants');
      setActiveSection('inventory');
      return;
    }
    if (section === 'estimate') {
      setVehicleSubTab('estimate');
      setActiveSection('vehicleRegister');
      return;
    }
    setActiveSection(section);
  }, []);

  // Global topbar barcode scan handler -> fills Smart Part Locator with extracted Part Number
  const handleBarcodeDetected = useCallback(
    (result: { partNumber: string; description: string; raw: string }) => {
      setInventorySearch(result.partNumber);
      setInventorySubTab('parts');
      setActiveSection('inventory');
    },
    []
  );

  const handleQuickSearchInventory = useCallback((q: string) => {
    setInventorySearch(q);
    setInventorySubTab('parts');
    setActiveSection('inventory');
  }, []);

  const handleJumpOperation = useCallback(
    (op: 'IN' | 'OUT' | 'TRANSFER', partId: string, rackId?: string) => {
      if (!isAdmin) {
        setActiveSection('adjustmentRequests');
        return;
      }
      setOperationPreset({ operation: op, partId, rackId });
      setActiveSection('operations');
    },
    [isAdmin]
  );

  const handleSubmitAdjustmentRequest = useCallback(
    async (input: SubmitStockAdjustmentRequestInput) => {
      if (!userProfile) return;
      const created = await submitStockAdjustmentRequest(userProfile, input);
      setStockAdjustmentRequests((prev) =>
        [created, ...prev.filter((r) => r.id !== created.id)].sort(sortStockAdjustmentRequests)
      );
      showToast(
        language === 'hi'
          ? 'स्टॉक एडजस्ट अनुरोध Admin approval के लिए भेजा गया।'
          : 'Stock adjustment request submitted for Admin approval.',
        'success'
      );
      void syncFromD1Ref.current();
    },
    [userProfile, language, showToast]
  );

  const handleApproveAdjustmentRequest = useCallback(
    async (requestId: string, options?: { approvedQty?: number; adminNote?: string }) => {
      if (!userProfile) return;
      const updated = await approveStockAdjustmentRequest(userProfile, requestId, options);
      setStockAdjustmentRequests((prev) =>
        prev
          .map((r) => (r.id === updated.id ? updated : r))
          .sort(sortStockAdjustmentRequests)
      );
      showToast(
        language === 'hi'
          ? 'अनुरोध स्वीकृत हुआ और स्टॉक अपडेट हो गया।'
          : 'Request approved and stock updated.',
        'success'
      );
      void syncFromD1Ref.current();
    },
    [userProfile, language, showToast]
  );

  const handleRejectAdjustmentRequest = useCallback(
    async (requestId: string, adminNote?: string) => {
      if (!userProfile) return;
      const updated = await rejectStockAdjustmentRequest(userProfile, requestId, adminNote);
      setStockAdjustmentRequests((prev) =>
        prev
          .map((r) => (r.id === updated.id ? updated : r))
          .sort(sortStockAdjustmentRequests)
      );
      showToast(
        language === 'hi'
          ? 'स्टॉक एडजस्ट अनुरोध अस्वीकार किया गया।'
          : 'Stock adjustment request rejected.',
        'info'
      );
      void syncFromD1Ref.current();
    },
    [userProfile, language, showToast]
  );

  // CRUD & Stock operation handlers
  const handleSavePart = async (input: {
    id?: string;
    partNumber: string;
    description: string;
    barcode: string;
    category: string;
    unit: string;
    partMinStock: number;
    supersededBy?: string;
    replacesPartNo?: string;
    alternatePartNos?: string[] | string;
    compatibleModels?: string;
    unitPrice?: number;
    lastIssuedDate?: string;
    rackId?: string;
    rackCode?: string;
    openingQuantity?: number;
    stockAdjustDirection?: 'IN' | 'OUT';
    rackMinStock?: number;
    idempotencyKey?: string;
  }) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockSaveParts'), 'info');
      return;
    }
    setSaving(true);
    try {
      await savePart(userProfile, {
        ...input,
        existingBalances: activeBalances,
      });
      noteInventoryMutated();
      void syncFromD1Ref.current();
      showToast(t('savedSuccessfully'), 'success');
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        showToast(err.message, 'error');
        throw err;
      }
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateRackMin = async (balance: StockBalance, minStock: number) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockUpdateMin'), 'info');
      return;
    }
    setSaving(true);
    try {
      await updateRackMinStock(userProfile, balance, minStock);
      noteInventoryMutated();
      void syncFromD1Ref.current();
      showToast(t('savedSuccessfully'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRack = async (input: {
    id?: string;
    code: string;
    name: string;
    zone: string;
    notes: string;
    active: boolean;
  }) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditRacks'), 'info');
      return;
    }
    setSaving(true);
    try {
      await saveRack(userProfile, {
        ...input,
        existingRacks: racks,
        existingBalances: activeBalances,
      });
      noteInventoryMutated();
      void syncFromD1Ref.current();
      showToast(t('savedSuccessfully'), 'success');
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        const msg =
          err.code === 'DUPLICATE_RACK' ? t('errDuplicateRackCode') : err.message;
        showToast(msg, 'error');
        throw new Error(msg);
      }
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!userProfile || !deleteTarget) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockDeleteRecords'), 'info');
      setDeleteTarget(null);
      return;
    }
    setSaving(true);
    try {
      if (deleteTarget.type === 'balance') {
        const res = await deleteStockBalanceRecord(
          userProfile,
          deleteTarget.item,
          deleteTarget.idempotencyKey
        );
        if (res.skippedDuplicate) {
          showToast(t('errDuplicateTx'), 'info');
        } else {
          noteInventoryMutated();
          void syncFromD1Ref.current();
          showToast(t('deletedSuccessfully'), 'success');
        }
      } else if (deleteTarget.type === 'part') {
        const res = await deletePartRecord(
          userProfile,
          deleteTarget.item,
          deleteTarget.idempotencyKey
        );
        if (res.skippedDuplicate) {
          showToast(t('errDuplicateTx'), 'info');
        } else {
          noteInventoryMutated();
          void syncFromD1Ref.current();
          showToast(t('deletedSuccessfully'), 'success');
        }
      } else if (deleteTarget.type === 'rack') {
        await deleteRackRecord(userProfile, deleteTarget.item);
        noteInventoryMutated();
        void syncFromD1Ref.current();
        showToast(t('deletedSuccessfully'), 'success');
      } else if (deleteTarget.type === 'user') {
        const res = await deleteUserAccount(userProfile, deleteTarget.item);
        void syncFromD1Ref.current();
        showToast(
          res.authRemovalRequired
            ? language === 'hi'
              ? `${t('toastUserDeleted')} (Firebase Auth अकाउंट हटाने के लिए Firebase Console उपयोग करें)`
              : `${t('toastUserDeleted')} Remove their login in Firebase Console if permanent auth deletion is needed.`
            : t('toastUserDeleted'),
          'success'
        );
      } else if (deleteTarget.type === 'vehicleEntry') {
        if (!isOnline) {
          showToast(
            language === 'hi'
              ? 'जॉब कार्ड डिलीट करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
              : 'An active internet connection is required to delete a Job Card entry.',
            'error'
          );
          return;
        }
        await deleteVehicleRegisterEntry(userProfile, deleteTarget.item, activeBalances);
        noteInventoryMutated();
        void syncFromD1Ref.current();
        showToast(t('deletedSuccessfully'), 'success');
      }
      setDeleteTarget(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExecuteStockOperation = async (
    payload: StockOperationPayload,
    summaryLabel: string
  ) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockStockOps'), 'info');
      return;
    }

    if (!isOnline) {
      const next = enqueueOfflineOperation(
        {
          id: payload.idempotencyKey,
          organizationId: activeOrgId,
          createdAtIso: new Date().toISOString(),
          payload,
          summaryLabel,
        },
        activeOrgId
      );
      setPendingOps(next);
      noteInventoryMutated();
      showToast(t('queuedOfflineToast'), 'info');
      return;
    }

    setSaving(true);
    try {
      const res = await executeAtomicStockOperation(userProfile, payload);
      if (res.skippedDuplicate) {
        showToast(t('errDuplicateTx'), 'info');
      } else {
        noteInventoryMutated();
        void syncFromD1Ref.current();
        showToast(t('operationSuccessToast'), 'success');
      }
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        const msg =
          err.code === 'INSUFFICIENT_STOCK'
            ? t('errInsufficientStock')
            : err.code === 'SAME_RACK'
              ? t('errSameRack')
              : err.code === 'DUPLICATE_TX'
                ? t('errDuplicateTx')
                : err.message;
        throw new Error(msg);
      }

      const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
      if (
        !navigator.onLine ||
        rawMsg.includes('offline') ||
        rawMsg.includes('unavailable') ||
        rawMsg.includes('network')
      ) {
        const next = enqueueOfflineOperation(
          {
            id: payload.idempotencyKey,
            organizationId: activeOrgId,
            createdAtIso: new Date().toISOString(),
            payload,
            summaryLabel,
          },
          activeOrgId
        );
        setPendingOps(next);
        showToast(t('queuedOfflineToast'), 'info');
        return;
      }

      throw new Error(t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  };

  const handleDiscardPending = (id: string) => {
    setPendingOps(removeOfflineOperation(id, activeOrgId));
  };

  const handleApplyExcelReconciliation = async (items: ExcelReconciliationItem[]) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockExcelImport'), 'info');
      return;
    }
    if (!isOnline) {
      showToast(
        language === 'hi'
          ? 'Excel इम्पोर्ट करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to apply Excel reconciliation.',
        'error'
      );
      return;
    }
    setSaving(true);
    try {
      const { appliedCount } = await applyExcelReconciliation(
        userProfile,
        items,
        parts,
        racks,
        activeBalances
      );
      if (appliedCount > 0) {
        noteInventoryMutated();
        void syncFromD1Ref.current();
      }
      showToast(`${t('importCompleteToast')} (${appliedCount})`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleClearInventoryData = async () => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockClearData'), 'info');
      return;
    }
    setSaving(true);
    try {
      await clearAllInventoryData(userProfile);
      noteInventoryMutated();
      void syncFromD1Ref.current({ forceFull: true });
      showToast(t('clearInventorySuccess'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateUser = async (
    target: UserProfile,
    updates: { displayName?: string; mobile?: string; role?: UserRole; active?: boolean }
  ) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await updateUserRoleOrStatus(userProfile, target, updates);
      void syncFromD1Ref.current();
      showToast(t('roleUpdatedToast'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleApproveUser = async (target: UserProfile, role: UserRole) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await approveUserAccount(userProfile, target, role);
      void syncFromD1Ref.current();
      showToast(t('userApprovedToast'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRejectUser = async (target: UserProfile) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await rejectUserAccount(userProfile, target);
      void syncFromD1Ref.current();
      showToast(t('userRejectedToast'), 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateUser = async (input: {
    email: string;
    displayName: string;
    mobile?: string;
    role: UserRole;
    password?: string;
  }) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await createUserAccount(userProfile, input);
      void syncFromD1Ref.current();
      showToast(t('toastStaffCreated'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  // Platform Owner Governance Actions
  const handleApproveStore = async (req: StoreRegistrationRequest) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await approveStoreRegistration(userProfile, req);
      void syncFromD1Ref.current();
      showToast(t('storeApprovedToast'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRejectStore = async (req: StoreRegistrationRequest, reason: string) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await rejectStoreRegistration(userProfile, req, reason);
      void syncFromD1Ref.current();
      showToast(t('storeRejectedToast'), 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSetOrganizationStatus = async (org: Organization, status: StoreStatus) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await setOrganizationStatus(userProfile, org, status);
      void syncFromD1Ref.current();
      showToast(
        status === 'SUSPENDED' ? t('storeSuspendedToast') : t('storeReactivatedToast'),
        status === 'SUSPENDED' ? 'info' : 'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSupportAccess = async (grant: boolean) => {
    if (!userProfile || !currentOrganization) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await setStoreSupportAccess(userProfile, currentOrganization, grant, 60);
      void syncFromD1Ref.current();
      showToast(grant ? t('supportAccessGrantedToast') : t('supportAccessRevokedToast'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRunOwnerMigration = async () => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      const report = await ensureOwnerOrganizationAndMigrate(
        userProfile,
        settings?.organizationName
      );
      setMigrationReport(report);
      void syncFromD1Ref.current({ forceFull: true });
      showToast(t('ownerMigrationCompleteToast'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetUser = async (target: UserProfile) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      const res = await resetUserAccount(userProfile, target);
      void syncFromD1Ref.current();
      if (res.resetEmailSent) {
        showToast(`${t('toastResetEmailSent')} ${target.email}.`, 'success');
      } else if (res.resetEmailError) {
        showToast(`${t('toastUserSettingsReset')} (${res.resetEmailError})`, 'info');
      } else {
        showToast(t('toastUserSettingsReset'), 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (target: UserProfile) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockDeleteRecords'), 'info');
      return;
    }
    setDeleteTarget({ type: 'user', item: target });
  };

  const handleExportBackupLogged = async () => {
    if (!userProfile) return;
    if (activeOrgId.length >= 3) {
      setBackupStatus((prev) => markBackupCompleted(activeOrgId, 'json', prev));
    }
    try {
      await writeAuditLog(
        userProfile,
        'BACKUP_EXPORTED',
        'workspace',
        activeOrgId || OWNER_ORGANIZATION_ID,
        `Exported SHA-256 signed JSON backup (${parts.length} parts, ${balances.length} balances)`
      );
      void syncFromD1Ref.current();
    } catch {
      // Download still proceeds
    }
  };

  const handleRestoreBackup = async (snapshot: BackupSnapshot) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockRestoreBackup'), 'info');
      return;
    }
    if (!isOnline) {
      showToast(
        language === 'hi'
          ? 'बैकअप रीस्टोर करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to restore a backup.',
        'error'
      );
      return;
    }
    setSaving(true);
    try {
      await restoreFromBackupSnapshot(userProfile, snapshot, {
        parts: new Set(parts.map((p) => p.id)),
        racks: new Set(racks.map((r) => r.id)),
        balances: new Set(balances.map((b) => b.id)),
        hasSettings: settings !== null,
        lubricantDrums: new Set(lubricantDrums.map((d) => d.id)),
        vehicleEntries: new Set(vehicleEntries.map((v) => v.id)),
        estimates: new Set(estimates.map((e) => e.id)),
      });
      setHasRecoverableLocalCache(false);
      noteInventoryMutated();
      await syncFromD1({ forceFull: true });
      showToast(t('restoreSuccessToast'), 'success');
    } catch {
      showToast(t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncCachedDataToCloud = async () => {
    if (!userProfile || activeOrgId.length < 3) return;
    if (!isAdminRole(userProfile.role)) {
      showToast(
        language === 'hi'
          ? 'क्लाउड डेटा अपलोड करने के लिए Store Admin अनुमति आवश्यक है।'
          : 'Store Admin permission is required to sync cached data to cloud.',
        'error'
      );
      return;
    }
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockRestoreBackup'), 'info');
      return;
    }
    if (!isOnline) {
      showToast(
        language === 'hi'
          ? 'कैश डेटा क्लाउड पर भेजने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to sync cached data to cloud.',
        'error'
      );
      return;
    }

    setSaving(true);
    try {
      const [idbBulk, idbDrums] = await Promise.all([
        loadOrgBulkDataFromIdb(activeOrgId),
        readLubricantDrumsFromIdb(activeOrgId),
      ]);
      const cachedParts = mergeById(parts, idbBulk?.parts ?? [], [], sortParts);
      const cachedRacks = mergeById(racks, idbBulk?.racks ?? [], [], sortRacks);
      const cachedBalances = mergeById(balances, idbBulk?.balances ?? [], [], sortBalances);
      const cachedMovements = mergeById(movements, idbBulk?.movements ?? [], [], sortMovements);
      const cachedVehicles = mergeById(vehicleEntries, idbBulk?.vehicleEntries ?? [], [], sortVehicles);
      const cachedEstimates = mergeById(estimates, idbBulk?.estimates ?? [], [], sortEstimates);
      const cachedDrums = mergeById(lubricantDrums, idbDrums, [], sortDrums);

      if (
        cachedParts.length === 0 &&
        cachedRacks.length === 0 &&
        cachedBalances.length === 0 &&
        cachedMovements.length === 0 &&
        cachedDrums.length === 0 &&
        cachedVehicles.length === 0 &&
        cachedEstimates.length === 0
      ) {
        setHasRecoverableLocalCache(false);
        showToast(
          language === 'hi'
            ? 'सिंक करने के लिए कोई स्थानीय कैश डेटा नहीं मिला।'
            : 'No local cached data found to upload.',
          'info'
        );
        return;
      }

      const snapshot: BackupSnapshot = {
        app: 'RackStock',
        version: '2.0',
        exportedAt: new Date().toISOString(),
        exportedBy: userProfile.email || userProfile.displayName,
        organizationId: activeOrgId,
        counts: {
          parts: cachedParts.length,
          racks: cachedRacks.length,
          stockBalances: cachedBalances.length,
          movements: cachedMovements.length,
          lubricantDrums: cachedDrums.length,
          estimates: cachedEstimates.length,
          vehicleEntries: cachedVehicles.length,
        },
        settings: settings
          ? {
              workspaceId: settings.workspaceId,
              organizationId: activeOrgId,
              organizationName: settings.organizationName,
              warehouseCode: settings.warehouseCode,
              defaultMinStock: settings.defaultMinStock,
              lowStockAlertPercent: settings.lowStockAlertPercent,
            }
          : null,
        companyProfile: effectiveCompanyProfile,
        parts: cachedParts.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
        racks: cachedRacks.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
        stockBalances: cachedBalances.map(
          ({ createdAt: _c, updatedAt: _u, updatedBy: _ub, ...rest }) => rest
        ),
        movements: cachedMovements.map(({ createdAt: _c, ...rest }) => rest),
        lubricantDrums: cachedDrums,
        vehicleEntries: cachedVehicles,
        estimates: cachedEstimates,
      };

      await restoreFromBackupSnapshot(userProfile, snapshot);
      setHasRecoverableLocalCache(false);
      noteInventoryMutated();
      await syncFromD1({ forceFull: true });
      showToast(
        language === 'hi'
          ? `स्थानीय कैश डेटा (${cachedParts.length} पार्ट्स, ${cachedRacks.length} रैक) क्लाउड पर सिंक हो गया!`
          : `Synced cached data (${cachedParts.length} parts, ${cachedRacks.length} racks) to D1 cloud!`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (input: {
    organizationName: string;
    warehouseCode: string;
    defaultMinStock: number;
    lowStockAlertPercent: number;
  }) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditSettings'), 'info');
      return;
    }
    setSaving(true);
    try {
      await saveWorkspaceSettings(userProfile, settings, input);
      void syncFromD1Ref.current();
      showToast(t('settingsSavedToast'), 'success');
    } catch {
      showToast(t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCompanyProfile = async (input: Omit<CompanyProfile, 'updatedAt'>) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditCompany'), 'info');
      return;
    }
    setSaving(true);
    try {
      const updated = await saveCompanyProfile(userProfile, currentOrganization, settings, input);
      setSavedCompanyProfile(updated);
      void syncFromD1Ref.current();
      showToast(t('toastCompanyProfileSaved'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveVehicleEntries = async (
    items: Array<{
      idempotencyKey?: string;
      date: string;
      vehicleNumber: string;
      partId: string;
      partNumber: string;
      description: string;
      quantity: number;
      jobCardNumber: string;
      issueType?: 'FLOOR' | 'OTC';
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
  ) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockLogVehicle'), 'info');
      return;
    }
    if (!isOnline) {
      const offlineMsg =
        language === 'hi'
          ? 'जॉब कार्ड एंट्री सेव करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to save Job Card entries.';
      showToast(offlineMsg, 'error');
      throw new Error(offlineMsg);
    }
    setSaving(true);
    try {
      const res = await saveVehicleRegisterEntries(userProfile, items, activeBalances, options);
      if (res.savedCount === 0 && res.skippedDuplicates > 0) {
        showToast(t('errDuplicateTx'), 'info');
      } else {
        noteInventoryMutated();
        void syncFromD1Ref.current();
        if (res.estimateConverted && options?.linkedEstimateNumber && items[0]?.jobCardNumber) {
          showToast(
            `${options.linkedEstimateNumber} — ${t('toastEstConverted')} ${items[0].jobCardNumber}`,
            'success'
          );
        } else {
          showToast(t('savedSuccessfully'), 'success');
        }
      }
    } catch (err) {
      if (err instanceof BusinessRuleError && err.code === 'INSUFFICIENT_STOCK') {
        showToast(err.message, 'error');
        throw err;
      }
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateVehicleEntry = async (
    entry: VehicleRegisterEntry,
    updates: {
      date: string;
      vehicleNumber: string;
      jobCardNumber: string;
      issueType?: 'FLOOR' | 'OTC';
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
  ) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockEditVehicle'), 'info');
      return;
    }
    if (!isOnline) {
      const offlineMsg =
        language === 'hi'
          ? 'जॉब कार्ड अपडेट करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to update a Job Card entry.';
      showToast(offlineMsg, 'error');
      throw new Error(offlineMsg);
    }
    setSaving(true);
    try {
      await updateVehicleRegisterEntry(userProfile, entry, updates, idempotencyKey, activeBalances);
      noteInventoryMutated();
      void syncFromD1Ref.current();
      showToast(t('savedSuccessfully'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVehicleEntry = async (entryOrId: VehicleRegisterEntry | string) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockDeleteVehicle'), 'info');
      return;
    }
    const entry = typeof entryOrId === 'string'
      ? vehicleEntries.find((e) => e.id === entryOrId)
      : entryOrId;
    if (!entry) return;
    setDeleteTarget({ type: 'vehicleEntry', item: entry });
  };

  const handleSaveJobCardDraft = async (draft: {
    id?: string;
    date: string;
    vehicleNumber: string;
    jobCardNumber: string;
    notes?: string;
    items: JobCardDraftItem[];
    linkedEstimateId?: string;
    linkedEstimateNumber?: string;
  }) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockLogVehicle'));
    }
    if (!isOnline) {
      const offlineMsg =
        language === 'hi'
          ? 'जॉब कार्ड ड्राफ्ट सेव करने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'An active internet connection is required to save a Job Card draft.';
      showToast(offlineMsg, 'error');
      throw new Error(offlineMsg);
    }
    setSaving(true);
    try {
      const res = await saveJobCardDraft(userProfile, draft);
      void syncFromD1Ref.current();
      showToast(
        language === 'hi'
          ? 'जॉब कार्ड ड्राफ्ट सेव हो गया (स्टॉक अभी नहीं कटा)'
          : 'Job Card draft saved (no stock deducted yet)',
        'success'
      );
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteJobCardDraft = async (draftId: string) => {
    if (!userProfile) return;
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockDeleteVehicle'), 'info');
      return;
    }
    if (!isOnline) {
      showToast(
        language === 'hi'
          ? 'ड्राफ्ट हटाने के लिए इंटरनेट कनेक्शन आवश्यक है।'
          : 'Internet connection is required to delete a draft.',
        'error'
      );
      return;
    }
    setSaving(true);
    try {
      await deleteJobCardDraft(userProfile, draftId);
      void syncFromD1Ref.current();
      showToast(
        language === 'hi' ? 'जॉब कार्ड ड्राफ्ट हटाया गया' : 'Job Card draft deleted',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  // --- Estimate / Quotation Handlers (Zero stock mutation; operators only for writes) ---
  const handleCreateEstimate = async (input: EstimateInputPayload) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockCreateEstimate'));
    }
    if (!canOperate) throw new Error(t('errStaffCannotCreateEst'));
    setSaving(true);
    try {
      const res = await createEstimate(
        userProfile,
        input,
        estimates.map((e) => e.estimateNumber)
      );
      void syncFromD1Ref.current();
      showToast(`${t('toastEstSaved')} (${res.estimateNumber})`, 'success');
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateDraftEstimate = async (existing: Estimate, input: EstimateInputPayload) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockCreateEstimate'));
    }
    if (!canOperate) throw new Error(t('errStaffCannotEditEst'));
    setSaving(true);
    try {
      await updateDraftEstimate(userProfile, existing, input);
      void syncFromD1Ref.current();
      showToast(
        input.status === 'FINALIZED'
          ? `${t('toastEstFinalized')} (${existing.estimateNumber})`
          : `${t('toastEstDraftUpdated')} (${existing.estimateNumber})`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateEstimateStatus = async (
    existing: Estimate,
    nextStatus: Exclude<EstimateStatus, 'DRAFT' | 'CONVERTED'>
  ) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockCreateEstimate'));
    }
    if (!canOperate) {
      throw new Error(t('errStaffCannotStatusEst'));
    }
    setSaving(true);
    try {
      await updateEstimateStatus(userProfile, existing, nextStatus);
      void syncFromD1Ref.current();
      const statusLabel =
        nextStatus === 'FINALIZED'
          ? t('estStatusFinalized')
          : nextStatus === 'ACCEPTED'
            ? t('estStatusAccepted')
            : t('estStatusRejected');
      showToast(`${existing.estimateNumber} — ${t('toastEstStatusMarked')} ${statusLabel}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicateEstimate = async (source: Estimate) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockCreateEstimate'));
    }
    if (!canOperate) throw new Error(t('errStaffCannotDupEst'));
    setSaving(true);
    try {
      const res = await duplicateEstimate(
        userProfile,
        source,
        estimates.map((e) => e.estimateNumber)
      );
      void syncFromD1Ref.current();
      showToast(
        `${t('toastEstDuplicated')} ${res.estimateNumber} (${t('estFromPrefix')} ${source.estimateNumber})`,
        'success'
      );
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteEstimate = async (estimate: Estimate) => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockDeleteRecords'));
    }
    if (!canOperate) throw new Error(t('errStaffCannotDelEst'));
    setSaving(true);
    try {
      await deleteEstimateRecord(userProfile, estimate);
      void syncFromD1Ref.current();
      showToast(`${t('toastEstDeleted')} (${estimate.estimateNumber})`, 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleTransferEstimateToJobCard = (draft: EstimateJobCardDraft) => {
    if (isPinLocked) {
      setPinModalOpen(true);
      showToast(t('toastLockLogVehicle'), 'info');
      return;
    }
    if (!canOperate) return;
    setEstimateTransferDraft(draft);
    setVehicleSubTab('register');
    setActiveSection('vehicleRegister');
    showToast(`${draft.estimateNumber}: ${t('toastEstPreFilled')}`, 'info');
  };

  // --- Lubricants & Drums Cloud Handlers (Cross-device D1 sync + IDB cache) ---
  const handleSaveLubricantDrum = async (
    drum: LubricantDrum,
    actionLabel?: string
  ): Promise<void> => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockSaveParts'));
    }
    setSaving(true);
    try {
      const saved = await saveLubricantDrumRecord(userProfile, drum, { actionLabel });
      setLubricantDrums((prev) => {
        const next = [saved, ...prev.filter((d) => d.id !== saved.id)].sort(sortDrums);
        void saveLubricantDrumsToIdb(activeOrgId, next);
        return next;
      });
      noteInventoryMutated();
      void syncFromD1Ref.current();
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLubricantDrum = async (drum: LubricantDrum): Promise<void> => {
    if (!userProfile) throw new Error(t('errNotSignedIn'));
    if (isPinLocked) {
      setPinModalOpen(true);
      throw new Error(t('toastLockDeleteRecords'));
    }
    setSaving(true);
    try {
      await deleteLubricantDrumRecord(userProfile, drum);
      setLubricantDrums((prev) => {
        const next = prev.filter((d) => d.id !== drum.id);
        void saveLubricantDrumsToIdb(activeOrgId, next);
        return next;
      });
      noteInventoryMutated();
      void syncFromD1Ref.current();
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSaving(false);
    }
  };


  // Show helpful slow-loading hint only after 1.5s so fast boots stay clean
  const isAuthBootLoading =
    !authReady || (Boolean(authUser) && sessionUnlocked && !userProfile && !authError);
  const [showSlowLoadingHint, setShowSlowLoadingHint] = useState(false);

  useEffect(() => {
    if (!isAuthBootLoading) {
      setShowSlowLoadingHint(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSlowLoadingHint(true), 1500);
    return () => window.clearTimeout(timer);
  }, [isAuthBootLoading]);

  // Surface fatal Firestore rule/connection errors to ErrorBoundary
  if (fatalError) {
    throw fatalError;
  }

  // Initial auth loading screen
  if (isAuthBootLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 p-5">
        <div className="text-center space-y-4 max-w-sm">
          <div className="w-8 h-8 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-medium">{t('loading')}</p>
          {showSlowLoadingHint && (
            <>
              <p className="text-xs text-slate-400">{t('loadingTakingLonger')}</p>
              <button
                type="button"
                onClick={() => {
                  if (authUser) {
                    const email = authUser.email ?? 'user@rackstock.local';
                    const isOwner = isVerifiedBootstrapOwnerIdentity(
                      authUser.uid,
                      email,
                      authUser.emailVerified
                    );
                    setUserProfile({
                      uid: authUser.uid,
                      email,
                      displayName: authUser.displayName ?? email.split('@')[0] ?? 'User',
                      role: isOwner ? 'PLATFORM_OWNER' : 'STORE_STAFF',
                      organizationId: isOwner ? OWNER_ORGANIZATION_ID : '',
                      active: isOwner,
                      accountStatus: isOwner ? 'ACTIVE' : 'PENDING',
                      approvalStatus: isOwner ? 'approved' : 'pending',
                      language,
                      theme,
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    });
                  }
                  setAuthReady(true);
                }}
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-medium transition-colors"
              >
                {t('retryContinueBtn')}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // Pending or Rejected account / store registration approval gate
  if (
    authUser &&
    userProfile &&
    !userProfile.active &&
    (userProfile.approvalStatus === 'pending' || userProfile.approvalStatus === 'rejected')
  ) {
    return (
      <AuthScreen
        t={t}
        language={language}
        onChangeLanguage={handleChangeLanguage}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        signingIn={false}
        error={null}
        approvalStatus={userProfile.approvalStatus}
        pendingUserInfo={{ email: userProfile.email, displayName: userProfile.displayName }}
        registrationRequest={myRegistration}
        onSignIn={handleEmailPasswordSignIn}
        onRegisterStore={handleRegisterStore}
        onGoogleSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
      />
    );
  }

  // Always show Login screen when not signed in; Remember checkbox only auto-fills email ID
  if (!authUser || !userProfile || !sessionUnlocked) {
    return (
      <AuthScreen
        t={t}
        language={language}
        onChangeLanguage={handleChangeLanguage}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        signingIn={signingIn}
        error={authError}
        onSignIn={handleEmailPasswordSignIn}
        onRegisterStore={handleRegisterStore}
        onGoogleSignIn={handleGoogleSignIn}
        onForgotPassword={handleForgotPassword}
      />
    );
  }

  // Suspended Store gate (blocks Store Admin, Store Manager, and Store Staff immediately)
  if (isStoreSuspended) {
    return (
      <AuthScreen
        t={t}
        language={language}
        onChangeLanguage={handleChangeLanguage}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        signingIn={false}
        error={null}
        storeSuspended
        suspendedStoreName={currentOrganization?.storeName ?? null}
        onSignIn={handleEmailPasswordSignIn}
        onRegisterStore={handleRegisterStore}
        onGoogleSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
      />
    );
  }

  // Deactivated account gate
  if (!userProfile.active || activeOrgId.length < 3) {
    return (
      <AuthScreen
        t={t}
        language={language}
        onChangeLanguage={handleChangeLanguage}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        signingIn={false}
        error={null}
        deactivated
        onSignIn={handleEmailPasswordSignIn}
        onRegisterStore={handleRegisterStore}
        onGoogleSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
      />
    );
  }

  const effectiveCanOperate = canOperate && !isPinLocked;
  const effectiveIsAdmin = isAdmin && !isPinLocked;

  return (
    <>
      <AppShell
        t={t}
        language={language}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        activeSection={activeSection}
        onSelectSection={navigateToSection}
        user={userProfile}
        organizationName={
          settings?.organizationName ?? currentOrganization?.storeName ?? t('appName')
        }
        organizationLogoUrl={effectiveCompanyProfile?.logoDataUrl}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        tableDensity={tableDensity}
        onToggleTableDensity={() =>
          setTableDensity((prev) => (prev === 'compact' ? 'comfortable' : 'compact'))
        }
        isOnline={isOnline}
        pendingCount={pendingOps.length}
        pendingApprovalsCount={pendingApprovalsCount}
        pendingAdjustmentRequestsCount={pendingAdjustmentRequestsCount}
        pendingStoresCount={pendingStoresCount}
        lowStockCount={lowStockCount}
        lowLubricantCount={lubricantStats.lowLevel}
        deadStockCount={deadStockCount}
        syncing={syncing}
        onSyncNow={handleSyncNow}
        onOpenScanner={() => setScannerOpen(true)}
        onSignOut={handleSignOut}
        backupStatus={backupStatus}
        isPinLocked={isPinLocked}
        onLockSession={() => handleLockSession('manual')}
        onOpenUnlockModal={() => setPinModalOpen(true)}
        quotaExceeded={false}
        onDismissQuotaNotice={() => {}}
      >
        {d1NotBoundMessage && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 text-sm text-rose-900 dark:text-rose-100">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {language === 'hi'
                    ? 'Cloudflare D1 डेटाबेस बाइंडिंग सेटअप बाकी है'
                    : 'Cloudflare D1 Database Binding Required'}
                </p>
                <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">
                  {d1NotBoundMessage}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void syncFromD1({ forceFull: true })}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors"
              >
                {language === 'hi' ? 'पुनः प्रयास करें' : 'Retry Sync'}
              </button>
              <button
                type="button"
                onClick={() => setD1NotBoundMessage(null)}
                aria-label={t('close')}
                className="p-1.5 rounded-lg text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {hasRecoverableLocalCache && isAdmin && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 text-sm text-amber-900 dark:text-amber-100">
              <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {language === 'hi'
                    ? 'नया D1 क्लाउड डेटाबेस खाली है — आपका पुराना कैश डेटा सुरक्षित है'
                    : 'Fresh D1 Cloud Database Ready — Local Cached Data Detected'}
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-200 mt-0.5">
                  {language === 'hi'
                    ? 'आप इस डिवाइस का पुराना स्टॉक, रैक और पार्ट्स डेटा एक क्लिक में क्लाउड पर अपलोड कर सकते हैं।'
                    : 'Upload this device’s locally cached parts, racks, balances, and logs to your D1 cloud store with one click.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={saving || !isOnline}
                onClick={() => void handleSyncCachedDataToCloud()}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors disabled:opacity-50"
              >
                {saving
                  ? t('saving')
                  : language === 'hi'
                    ? 'कैश डेटा क्लाउड पर सिंक करें'
                    : 'Sync Cached Data to Cloud'}
              </button>
              <button
                type="button"
                onClick={() => setHasRecoverableLocalCache(false)}
                aria-label={t('close')}
                className="p-1.5 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <Suspense fallback={<ViewSkeletonFallback />}>
        <motion.div
          key={activeSection}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          className="w-full"
        >
            {activeSection === 'platform' && isPlatformOwner && (
          <PlatformOwnerView
            t={t}
            currentUser={userProfile}
            organizations={organizations}
            registrations={storeRegistrations}
            platformAuditLogs={platformAuditLogs}
            allUsers={users}
            migrationReport={migrationReport}
            saving={saving}
            onApproveStore={handleApproveStore}
            onRejectStore={handleRejectStore}
            onSetOrganizationStatus={handleSetOrganizationStatus}
            onRunOwnerMigration={handleRunOwnerMigration}
          />
        )}

        {activeSection === 'dashboard' && (
          <DashboardView
            t={t}
            language={language}
            userName={userProfile.displayName}
            organizationName={
              settings?.organizationName ?? currentOrganization?.storeName ?? t('appName')
            }
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            vehicleEntries={vehicleEntries}
            onNavigate={navigateToSection}
            onNavigateToInventoryParts={() => {
              setInventorySubTab('parts');
              setActiveSection('inventory');
            }}
            onNavigateToFsn={(mode) => {
              setFsnFilterRequest(mode);
              setActiveSection('fsnAgeing');
            }}
            onFocusRack={(rackId) => {
              setFocusedRackRequest((prev) => ({
                rackId,
                nonce: (prev?.nonce ?? 0) + 1,
              }));
              setInventorySubTab('racks');
              setActiveSection('inventory');
            }}
            onQuickSearchInventory={handleQuickSearchInventory}
            onOpenScanner={() => setScannerOpen(true)}
            onJumpOperation={handleJumpOperation}
            canOperate={effectiveCanOperate}
          />
        )}

        {(activeSection === 'inventory' ||
          activeSection === 'racks' ||
          activeSection === 'lubricants') && (
          <div className="w-full space-y-5">
            <div
              role="tablist"
              className="w-full inline-flex flex-wrap gap-1.5 p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700"
            >
              {(
                [
                  {
                    id: 'parts' as const,
                    label: t('navInventory'),
                    icon: Package,
                    count: parts.length,
                    badgeTone: 'neutral' as const,
                  },
                  {
                    id: 'racks' as const,
                    label: t('navRacks'),
                    icon: Boxes,
                    count: racks.length,
                    badgeTone: 'neutral' as const,
                  },
                  {
                    id: 'lubricants' as const,
                    label: t('navLubricants'),
                    icon: Droplets,
                    count: lubricantStats.lowLevel > 0 ? lubricantStats.lowLevel : undefined,
                    badgeTone: 'amber' as const,
                  },
                ] as const
              ).map((tab) => {
                const TabIcon = tab.icon;
                const active = inventorySubTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setInventorySubTab(tab.id)}
                    className={`flex-1 sm:flex-initial min-h-[40px] px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 ease-out active:scale-[0.985] whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 border border-slate-200/80 dark:border-slate-700 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <TabIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold ${
                          tab.badgeTone === 'amber'
                            ? 'bg-amber-600 text-white'
                            : active
                              ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                              : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {inventorySubTab === 'parts' && (
              <InventoryView
                t={t}
                language={language}
                parts={parts}
                racks={racks}
                balances={activeBalances}
                searchQuery={inventorySearch}
                onSearchQueryChange={setInventorySearch}
                canOperate={effectiveCanOperate}
                isAdmin={effectiveIsAdmin}
                saving={saving}
                onOpenScanner={() => setScannerOpen(true)}
                onSavePart={handleSavePart}
                onDeletePart={(part) =>
                  setDeleteTarget({
                    type: 'part',
                    item: part,
                    idempotencyKey: makeIdempotencyKey('delpart'),
                  })
                }
                onDeleteBalance={(balance) =>
                  setDeleteTarget({
                    type: 'balance',
                    item: balance,
                    idempotencyKey: makeIdempotencyKey('delbal'),
                  })
                }
                onUpdateRackMin={handleUpdateRackMin}
                onJumpOperation={handleJumpOperation}
                onQuickAddRack={() => {
                  setInventorySubTab('racks');
                  setOpenAddRackTrigger((n) => n + 1);
                }}
                onOpenRackManager={(rackId) => {
                  setFocusedRackRequest((prev) => ({
                    rackId,
                    nonce: (prev?.nonce ?? 0) + 1,
                  }));
                  setInventorySubTab('racks');
                }}
              />
            )}

            {inventorySubTab === 'racks' && (
              <RacksView
                t={t}
                language={language}
                parts={parts}
                racks={racks}
                balances={activeBalances}
                canOperate={effectiveCanOperate}
                isAdmin={effectiveIsAdmin}
                saving={saving}
                openAddRequest={openAddRackTrigger}
                focusedRackRequest={focusedRackRequest}
                onSaveRack={handleSaveRack}
                onDeleteRack={(rack) => setDeleteTarget({ type: 'rack', item: rack })}
                onSavePart={handleSavePart}
                onDeleteBalance={(balance) =>
                  setDeleteTarget({
                    type: 'balance',
                    item: balance,
                    idempotencyKey: makeIdempotencyKey('delbal'),
                  })
                }
                onUpdateRackMin={handleUpdateRackMin}
                onJumpOperation={handleJumpOperation}
              />
            )}

            {inventorySubTab === 'lubricants' && (
              <LubricantsView
                t={t}
                language={language}
                organizationId={activeOrgId}
                currentUser={userProfile}
                drums={lubricantDrums}
                parts={parts}
                racks={racks}
                canOperate={effectiveCanOperate}
                onSaveDrum={handleSaveLubricantDrum}
                onDeleteDrum={handleDeleteLubricantDrum}
                onShowToast={showToast}
              />
            )}
          </div>
        )}

        {activeSection === 'adjustmentRequests' && (
          <StockAdjustmentRequestsView
            t={t}
            language={language}
            currentUser={userProfile}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            requests={stockAdjustmentRequests}
            isOnline={isOnline}
            onSubmitRequest={handleSubmitAdjustmentRequest}
            onApproveRequest={handleApproveAdjustmentRequest}
            onRejectRequest={handleRejectAdjustmentRequest}
            onNavigate={navigateToSection}
          />
        )}

        {activeSection === 'operations' && (
          isAdmin ? (
            <StockOperationsView
              t={t}
              language={language}
              parts={parts}
              racks={racks}
              balances={activeBalances}
              lubricantDrums={lubricantDrums}
              canOperate={effectiveCanOperate}
              isOnline={isOnline}
              saving={saving}
              syncing={syncing}
              pendingOps={pendingOps}
              preset={operationPreset}
              onExecute={handleExecuteStockOperation}
              onSyncNow={handleSyncNow}
              onDiscardPending={handleDiscardPending}
              onOpenLubricantsTab={() => {
                setInventorySubTab('lubricants');
                setActiveSection('inventory');
              }}
            />
          ) : (
            <div className="rs-surface rounded-xl p-6 sm:p-8 max-w-xl mx-auto text-center space-y-4">
              <div className="w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-lg font-display font-bold text-slate-900 dark:text-slate-100">
                  {language === 'hi'
                    ? 'डायरेक्ट स्टॉक ऑपरेशन सिर्फ Admin के लिए है'
                    : 'Direct Stock Operations Restricted to Admin'}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {language === 'hi'
                    ? 'बिल से माल जोड़ने के लिए Bill Receiving (GRN) इस्तेमाल करें, या फिजिकल स्टॉक जोड़ने के लिए Admin को अनुरोध भेजें।'
                    : 'Use Bill Receiving (GRN) for incoming invoices, or submit a Stock Adjustment Request for Admin approval.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => navigateToSection('adjustmentRequests')}
                  className="rs-btn-primary h-10 px-4 rounded-lg text-sm font-semibold"
                >
                  {language === 'hi' ? 'एडजस्ट अनुरोध भेजें' : 'Open Adjust Requests'}
                </button>
                <button
                  type="button"
                  onClick={() => navigateToSection('reorderPo')}
                  className="rs-btn-secondary h-10 px-4 rounded-lg text-sm font-semibold"
                >
                  {language === 'hi' ? 'बिल रिसीविंग (GRN)' : 'Bill Receiving (GRN)'}
                </button>
              </div>
            </div>
          )
        )}

        {(activeSection === 'vehicleRegister' || activeSection === 'estimate') && (
          <div className="w-full space-y-5">
            <div
              role="tablist"
              className="w-full inline-flex flex-wrap gap-1.5 p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 print:hidden"
            >
              {(
                [
                  {
                    id: 'register' as const,
                    label: t('navVehicleRegister'),
                    icon: Truck,
                    count: vehicleEntries.length,
                  },
                  {
                    id: 'estimate' as const,
                    label: t('navEstimate'),
                    icon: FileText,
                    count: estimates.length,
                  },
                ] as const
              ).map((tab) => {
                const TabIcon = tab.icon;
                const active = vehicleSubTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setVehicleSubTab(tab.id)}
                    className={`flex-1 sm:flex-initial min-h-[40px] px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 ease-out active:scale-[0.985] whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 border border-slate-200/80 dark:border-slate-700 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <TabIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{tab.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {vehicleSubTab === 'register' && (
              <VehicleRegisterView
                t={t}
                language={language}
                currentUser={userProfile}
                parts={parts}
                racks={racks}
                balances={activeBalances}
                lubricantDrums={lubricantDrums}
                entries={vehicleEntries}
                drafts={jobCardDrafts}
                movements={movements}
                canOperate={effectiveCanOperate}
                saving={saving}
                onSaveEntries={handleSaveVehicleEntries}
                onUpdateEntry={handleUpdateVehicleEntry}
                onDeleteEntry={handleDeleteVehicleEntry}
                onSaveDraft={handleSaveJobCardDraft}
                onDeleteDraft={handleDeleteJobCardDraft}
                estimateDraft={estimateTransferDraft}
                onClearEstimateDraft={handleClearEstimateDraft}
              />
            )}

            {vehicleSubTab === 'estimate' && (
              <EstimateView
                t={t}
                language={language}
                currentUser={userProfile}
                parts={parts}
                balances={activeBalances}
                lubricantDrums={lubricantDrums}
                vehicleEntries={vehicleEntries}
                estimates={estimates}
                settings={settings}
                organization={currentOrganization}
                companyProfile={effectiveCompanyProfile}
                canOperate={effectiveCanOperate}
                canDeleteFinalized={effectiveIsAdmin}
                saving={saving}
                onCreateEstimate={handleCreateEstimate}
                onUpdateDraftEstimate={handleUpdateDraftEstimate}
                onUpdateEstimateStatus={handleUpdateEstimateStatus}
                onDuplicateEstimate={handleDuplicateEstimate}
                onDeleteEstimate={handleDeleteEstimate}
                onTransferToJobCard={handleTransferEstimateToJobCard}
              />
            )}
          </div>
        )}

        {activeSection === 'reorderPo' && (
          <ReorderPoView
            t={t}
            language={language}
            organizationId={activeOrgId}
            currentUser={userProfile}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            vehicleEntries={vehicleEntries}
            companyProfile={effectiveCompanyProfile}
            canOperate={effectiveCanOperate}
            onExecuteStockOperation={handleExecuteStockOperation}
            onSavePart={handleSavePart}
            onShowToast={showToast}
            onDraftsChanged={setPoDraftsCount}
          />
        )}

        {activeSection === 'fsnAgeing' && (
          <FsnAgeingView
            t={t}
            language={language}
            parts={parts}
            balances={activeBalances}
            movements={movements}
            vehicleEntries={vehicleEntries}
            canOperate={effectiveCanOperate}
            initialFilterMode={fsnFilterRequest}
            onJumpOperation={handleJumpOperation}
            onShowToast={showToast}
          />
        )}

        {activeSection === 'audit' && (
          <AuditTaskView
            t={t}
            language={language}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            lubricantDrums={lubricantDrums}
            canOperate={effectiveCanOperate}
            isAdmin={effectiveIsAdmin}
            saving={saving}
            onExecuteStockOperation={async (payload, summaryLabel) => {
              await handleExecuteStockOperation(
                {
                  idempotencyKey: payload.idempotencyKey,
                  operation: 'ADJUSTMENT',
                  partId: payload.partId,
                  rackId: payload.rackId,
                  rackCode: payload.rackCode,
                  quantity: payload.quantity,
                  targetBalance: payload.targetBalance,
                  referenceNo: 'PHYSICAL_AUDIT',
                  remarks: payload.notes,
                },
                summaryLabel
              );
            }}
            onSubmitAdjustmentRequest={async (input) => {
              if (!userProfile) return;
              const created = await submitStockAdjustmentRequest(userProfile, input);
              setStockAdjustmentRequests((prev) =>
                [created, ...prev.filter((r) => r.id !== created.id)].sort(sortStockAdjustmentRequests)
              );
              void syncFromD1Ref.current();
            }}
            onSaveDrum={handleSaveLubricantDrum}
          />
        )}

        {activeSection === 'movements' && (
          <MovementHistoryView
            t={t}
            movements={movements}
            auditLogs={auditLogs}
            racks={racks}
            canViewAudit={canOperate}
          />
        )}

        {activeSection === 'reports' && (
          <ReportsView
            t={t}
            language={language}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            lubricantDrums={lubricantDrums}
            vehicleEntries={vehicleEntries}
          />
        )}

        {activeSection === 'excel' && (
          <ExcelView
            t={t}
            language={language}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            lubricantDrums={lubricantDrums}
            canOperate={effectiveCanOperate}
            isAdmin={effectiveIsAdmin}
            saving={saving}
            onApplyReconciliation={handleApplyExcelReconciliation}
            onExcelExported={handleExcelExported}
          />
        )}

        {activeSection === 'users' && (
          <UsersView
            t={t}
            currentUser={userProfile}
            users={users}
            saving={saving}
            onUpdateUser={handleUpdateUser}
            onApproveUser={handleApproveUser}
            onRejectUser={handleRejectUser}
            onCreateUser={handleCreateUser}
            onResetUser={handleResetUser}
            onDeleteUser={handleDeleteUser}
          />
        )}

        {activeSection === 'backup' && (
          <BackupRestoreView
            t={t}
            language={language}
            currentUser={userProfile}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            lubricantDrums={lubricantDrums}
            estimates={estimates}
            vehicleEntries={vehicleEntries}
            companyProfile={effectiveCompanyProfile}
            settings={settings}
            backupStatus={backupStatus}
            saving={saving}
            hasRecoverableLocalCache={hasRecoverableLocalCache}
            onExportBackupLogged={handleExportBackupLogged}
            onRestoreBackup={handleRestoreBackup}
            onSyncCachedDataToCloud={handleSyncCachedDataToCloud}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            t={t}
            user={userProfile}
            organization={currentOrganization}
            companyProfile={effectiveCompanyProfile}
            language={language}
            onChangeLanguage={handleChangeLanguage}
            theme={theme}
            onChangeTheme={handleChangeTheme}
            settings={settings}
            saving={saving}
            isOnline={isOnline}
            pendingCount={pendingOps.length}
            syncing={syncing}
            onSyncNow={handleSyncNow}
            onSaveCompanyProfile={handleSaveCompanyProfile}
            onSaveSettings={handleSaveSettings}
            onToggleSupportAccess={handleToggleSupportAccess}
            onClearInventoryData={handleClearInventoryData}
            pinScopeId={pinScopeId}
            hasPinConfigured={hasPinConfigured}
            isPinLocked={isPinLocked}
            onPinConfigChanged={() => setPinConfigVersion((v) => v + 1)}
            onLockSessionNow={() => handleLockSession('manual')}
            storageOrgId={activeOrgId}
            storageLiveCounts={{
              parts: parts.length,
              racks: racks.length,
              stockBalances: activeBalances.length,
              movements: movements.length,
              vehicleEntries: vehicleEntries.length,
              estimates: estimates.length,
              poDrafts: poDraftsCount,
              lubricantDrums: lubricantStats.total,
              offlineQueue: pendingOps.length,
            }}
            onClearLocalCache={handleClearLocalIdbCache}
          />
        )}
        </motion.div>
        </Suspense>
      </AppShell>

      {/* Session PIN Lock / Unlock Modal */}
      <SessionPinModal
        t={t}
        language={language}
        isOpen={pinModalOpen}
        scopeId={pinScopeId}
        hasPinConfigured={hasPinConfigured}
        lockReason={pinLockReason}
        userName={userProfile.displayName}
        onUnlocked={handlePinUnlocked}
        onContinueReadOnly={() => setPinModalOpen(false)}
        onReauthenticate={() => {
          writeActiveSessionUid('');
          setPinModalOpen(false);
          setIsPinLocked(false);
          setSessionUnlocked(false);
        }}
      />

      {/* Camera & Handheld Barcode Scanner Modal */}
      {scannerOpen && (
        <Suspense fallback={null}>
          <BarcodeScannerModal
            isOpen={scannerOpen}
            t={t}
            language={language}
            requireDescription={false}
            onClose={() => setScannerOpen(false)}
            onScanSuccess={handleBarcodeDetected}
          />
        </Suspense>
      )}

      {/* Delete Confirmation Dialog */}
      <AnimatePresence>
        {deleteTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !saving) setDeleteTarget(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.15, ease: RS_EASE }}
              className="w-full max-w-md rs-surface rounded-xl p-6 space-y-4"
            >
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                    {t('confirmDeleteTitle')}
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {deleteTarget.type === 'balance'
                      ? t('confirmDeleteBalanceBody')
                      : deleteTarget.type === 'part'
                        ? t('confirmDeletePartBody')
                        : deleteTarget.type === 'rack'
                          ? t('confirmDeleteRackBody')
                          : deleteTarget.type === 'user'
                            ? t('confirmDeleteUserBody')
                            : t('confirmDeleteVehicleBody')}
                  </p>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 pt-1.5 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/70">
                    {deleteTarget.type === 'balance'
                      ? `${deleteTarget.item.partNumber} · ${t('rack')} ${deleteTarget.item.rackCode} (${t('qtyShortPrefix')} ${deleteTarget.item.currentBalance} → 0)`
                      : deleteTarget.type === 'part'
                        ? `${deleteTarget.item.partNumber} · ${deleteTarget.item.description}`
                        : deleteTarget.type === 'rack'
                          ? `${deleteTarget.item.code} · ${deleteTarget.item.name}`
                          : deleteTarget.type === 'user'
                            ? `${deleteTarget.item.displayName} · ${deleteTarget.item.email}`
                            : `${deleteTarget.item.vehicleNumber} · ${t('estJcPrefix')} ${deleteTarget.item.jobCardNumber} · ${deleteTarget.item.partNumber} (${t('qtyShortPrefix')} ${deleteTarget.item.quantity})`}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setDeleteTarget(null)}
                  className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleConfirmDelete}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold transition-colors duration-150 disabled:opacity-50"
                >
                  {saving ? t('saving') : t('delete')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Non-blocking Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            key={`${toast.tone}-${toast.message}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            role="status"
            aria-live="polite"
            className="fixed bottom-[calc(120px+env(safe-area-inset-bottom,0px))] lg:bottom-[68px] right-4 left-4 sm:left-auto sm:w-96 z-50"
          >
            <div
              className={`px-4 py-3.5 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${
                toast.tone === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                  : toast.tone === 'info'
                    ? 'bg-slate-900 dark:bg-slate-800 border-slate-700 text-white'
                    : 'bg-emerald-50 dark:bg-emerald-950 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {toast.tone === 'error' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                ) : toast.tone === 'info' ? (
                  <Info className="w-4 h-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">{toast.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label={t('close')}
                className="p-1 rounded-lg opacity-70 hover:opacity-100 transition-opacity shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        t={t}
        language={language}
        user={userProfile}
        parts={parts}
        racks={racks}
        onNavigate={navigateToSection}
        onSelectRack={(rackId) => {
          setInventorySubTab('racks');
          setFocusedRackRequest((prev) => ({
            rackId,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
          navigateToSection('inventory');
        }}
        onQuickSearchPart={(partNumber) => {
          setInventorySubTab('parts');
          setInventorySearch(partNumber);
          navigateToSection('inventory');
        }}
        onJumpOperation={(op, partId) => {
          if (!isAdmin) {
            navigateToSection('adjustmentRequests');
            return;
          }
          setOperationPreset({ operation: op, partId });
          navigateToSection('operations');
        }}
        canOperate={effectiveCanOperate}
      />
    </>
  );
}
