import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { User as FirebaseUser } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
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
import { RS_EASE } from './components/MotionPrimitives.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import type { RegisterStorePayload } from './components/AuthScreen.tsx';
import { BarcodeScannerModal } from './components/BarcodeScannerModal.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { SessionPinModal } from './components/SessionPinModal.tsx';
import { StockOperationsView } from './components/StockOperationsView.tsx';
import { VehicleRegisterView } from './components/VehicleRegisterView.tsx';
import { AuditTaskView } from './components/AuditTaskView.tsx';

// Route-level code splitting for heavy secondary views (RS-20)
const BackupRestoreView = lazy(() =>
  import('./components/BackupRestoreView.tsx').then((m) => ({ default: m.BackupRestoreView }))
);
const EstimateView = lazy(() =>
  import('./components/EstimateView.tsx').then((m) => ({ default: m.EstimateView }))
);
const ExcelView = lazy(() =>
  import('./components/ExcelView.tsx').then((m) => ({ default: m.ExcelView }))
);
const FsnAgeingView = lazy(() =>
  import('./components/FsnAgeingView.tsx').then((m) => ({ default: m.FsnAgeingView }))
);
const LubricantsView = lazy(() =>
  import('./components/LubricantsView.tsx').then((m) => ({ default: m.LubricantsView }))
);
const MovementHistoryView = lazy(() =>
  import('./components/MovementHistoryView.tsx').then((m) => ({ default: m.MovementHistoryView }))
);
const PlatformOwnerView = lazy(() =>
  import('./components/PlatformOwnerView.tsx').then((m) => ({ default: m.PlatformOwnerView }))
);
const RacksView = lazy(() =>
  import('./components/RacksView.tsx').then((m) => ({ default: m.RacksView }))
);
const ReorderPoView = lazy(() =>
  import('./components/ReorderPoView.tsx').then((m) => ({ default: m.ReorderPoView }))
);
const ReportsView = lazy(() =>
  import('./components/ReportsView.tsx').then((m) => ({ default: m.ReportsView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const UsersView = lazy(() =>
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
import {
  OperationType,
  auth,
  db,
  formatFirebaseAuthError,
  googleProvider,
  handleFirestoreError,
  isFirestoreQuotaExceededError,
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
  clearAllInventoryData,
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
  restoreFromBackupSnapshot,
  saveCompanyProfile,
  savePart,
  saveRack,
  saveWorkspaceSettings,
  saveVehicleRegisterEntries,
  updateVehicleRegisterEntry,
  deleteVehicleRegisterEntry,
  timestampToIso,
  updateOwnPreferences,
  updateRackMinStock,
  updateUserRoleOrStatus,
  createUserAccount,
  resetUserAccount,
  deleteUserAccount,
  writeAuditLog,
} from './lib/inventoryService.ts';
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
  deriveAccountStatus,
  isPlatformOwnerEmail,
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
  StockBalance,
  StockOperationPayload,
  StoreRegistrationRequest,
  StoreStatus,
  ThemeMode,
  UserApprovalStatus,
  UserProfile,
  UserRole,
  WorkspaceSettings,
  VehicleRegisterEntry,
} from './types/rackstock.ts';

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
    'dashboard', 'inventory', 'operations', 'vehicleRegister', 'reorderPo',
    'fsnAgeing', 'audit', 'movements', 'reports', 'excel', 'users', 'backup', 'settings', 'platform'
  ];
  if (validSections.includes(hash as NavSection)) {
    return hash as NavSection;
  }
  return 'dashboard';
}

const ACTIVE_SESSION_UID_KEY = 'rackstock_active_session_uid';

function readActiveSessionUid(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(ACTIVE_SESSION_UID_KEY) || '';
  } catch {
    return '';
  }
}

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

function shouldAutoUnlockSession(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    if (readActiveSessionUid() === uid) return true;
    return window.localStorage.getItem('rackstock_remember_login') !== 'false';
  } catch {
    return true;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  // Preferences
  const [language, setLanguage] = useState<Language>(readInitialLanguage);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const t = useMemo(() => createTranslator(language), [language]);

  // Auth state (persisted per active UID in localStorage so new tabs & reloads stay logged in)
  const [authReady, setAuthReady] = useState(false);
  const [authTokenReady, setAuthTokenReady] = useState(false);
  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [sessionUnlocked, setSessionUnlocked] = useState<boolean>(() =>
    Boolean(readActiveSessionUid())
  );
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<Error | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState(false);
  const [listenerRetryNonce, setListenerRetryNonce] = useState(0);
  const hydratedPrefsForUidRef = useRef<string | null>(null);
  const activeAuthUidRef = useRef<string | null>(null);
  const tokenRefreshStateRef = useRef<{
    promise: Promise<boolean> | null;
    cycles: number;
    windowStartMs: number;
    lastSuccessMs: number;
  }>({
    promise: null,
    cycles: 0,
    windowStartMs: 0,
    lastSuccessMs: 0,
  });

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
        'dashboard', 'inventory', 'operations', 'vehicleRegister', 'reorderPo',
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

  // Non-destructive PWA update prompt state (RS-11)
  const [pwaUpdateAvailable, setPwaUpdateAvailable] = useState(false);
  const pwaUpdateFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  const handleApplyPwaUpdate = useCallback(() => {
    setPwaUpdateAvailable(false);
    if (pwaUpdateFnRef.current) {
      void pwaUpdateFnRef.current(true);
    } else {
      window.location.reload();
    }
  }, []);

  const handleDismissPwaUpdate = useCallback(() => {
    setPwaUpdateAvailable(false);
  }, []);

  useEffect(() => {
    const onPwaUpdate = (event: Event) => {
      const customEvent = event as CustomEvent<{
        updateSW?: (reloadPage?: boolean) => Promise<void>;
      }>;
      if (typeof customEvent.detail?.updateSW === 'function') {
        pwaUpdateFnRef.current = customEvent.detail.updateSW;
      }
      setPwaUpdateAvailable(true);
    };
    window.addEventListener('rackstock:pwa-update-available', onPwaUpdate);
    return () => {
      window.removeEventListener('rackstock:pwa-update-available', onPwaUpdate);
    };
  }, []);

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

  // Shared Firestore data (strictly scoped to caller's organizationId)
  const [parts, setParts] = useState<Part[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [balances, setBalances] = useState<StockBalance[]>([]);
  const [partsLoaded, setPartsLoaded] = useState(false);
  const [racksLoaded, setRacksLoaded] = useState(false);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [vehicleEntries, setVehicleEntries] = useState<VehicleRegisterEntry[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [lubricantDrums, setLubricantDrums] = useState<LubricantDrum[]>([]);
  const [lubricantDrumsLoaded, setLubricantDrumsLoaded] = useState(false);
  const lubricantDrumsRef = useRef<LubricantDrum[]>([]);
  lubricantDrumsRef.current = lubricantDrums;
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

  // O(N + M) memoized low-stock count aligned with computeStockStatus across all views (RS-02)
  const lowStockCount = useMemo(() => {
    const qtyByPartId = new Map<string, number>();
    for (const b of activeBalances) {
      qtyByPartId.set(b.partId, (qtyByPartId.get(b.partId) ?? 0) + b.currentBalance);
    }
    let count = 0;
    for (const part of parts) {
      const totalQty = qtyByPartId.get(part.id) ?? 0;
      const status = computeStockStatus(totalQty, part.partMinStock);
      if (status === 'out_of_stock' || status === 'low_stock') count += 1;
    }
    return count;
  }, [parts, activeBalances]);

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

  // Helper that recovers from transient token-refresh races and forwards persistent Firestore errors to ErrorBoundary
  const reportListenerError = useCallback(
    (error: unknown, operationType: OperationType, path: string) => {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
      const message = error instanceof Error ? error.message : String(error ?? '');
      const isTransientTransportError =
        code === 'unavailable' ||
        code === 'deadline-exceeded' ||
        code === 'cancelled' ||
        code === 'already-exists' ||
        message.includes('Target ID already exists');
      if (isTransientTransportError) {
        return;
      }

      if (isFirestoreQuotaExceededError(error)) {
        setQuotaExceeded(true);
        return;
      }

      const isPermissionDenied =
        code === 'permission-denied' || message.includes('Missing or insufficient permissions');
      if (isPermissionDenied) {
        const currentUser = auth.currentUser;
        if (!currentUser) {
          // Signed out or auth session not active; let onAuthStateChanged handle cleanly
          return;
        }

        const now = Date.now();
        const refreshState = tokenRefreshStateRef.current;

        // If another listener just refreshed the token within the last 2s, skip duplicate failure
        if (now - refreshState.lastSuccessMs < 2000) {
          return;
        }

        if (now - refreshState.windowStartMs > 60_000) {
          refreshState.cycles = 0;
          refreshState.windowStartMs = now;
        }

        const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine;
        if (isOnlineNow && (refreshState.promise !== null || refreshState.cycles < 3)) {
          if (!refreshState.promise) {
            refreshState.cycles += 1;
            refreshState.promise = currentUser
              .getIdToken(true)
              .then(async () => {
                // Allow Firestore SDK's auth credentials listener to propagate the new JWT token
                await new Promise((resolve) => setTimeout(resolve, 350));
                refreshState.lastSuccessMs = Date.now();
                return true;
              })
              .catch(() => false)
              .finally(() => {
                refreshState.promise = null;
              });
          }
          void refreshState.promise.then((refreshed) => {
            if (refreshed && auth.currentUser?.uid === currentUser.uid) {
              setFatalError(null);
              setListenerRetryNonce((n) => n + 1);
              return;
            }
            try {
              handleFirestoreError(error, operationType, path);
            } catch (wrapped) {
              setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
            }
          });
          return;
        }
      }

      try {
        handleFirestoreError(error, operationType, path);
      } catch (wrapped) {
        setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
    []
  );

  // Sync login / sign-out across browser tabs and proactively keep auth tokens fresh on tab resume
  useEffect(() => {
    const handleStorageSync = (event: StorageEvent) => {
      if (event.key !== ACTIVE_SESSION_UID_KEY) return;
      if (!event.newValue) {
        setIsPinLocked(false);
        setPinModalOpen(false);
        setSessionUnlocked(false);
        setFatalError(null);
      } else if (auth.currentUser && event.newValue === auth.currentUser.uid) {
        setSessionUnlocked(true);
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

  // Firebase Auth listener + live UserProfile subscription
  useEffect(() => {
    let effectDisposed = false;
    let authRunSeq = 0;
    let profileUnsub: (() => void) | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let tokenTimerId: ReturnType<typeof setTimeout> | null = null;
    let resubTimerId: ReturnType<typeof setTimeout> | null = null;
    let authBootTimeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!effectDisposed) {
        setAuthReady(true);
      }
    }, 5000);

    const detachProfileListener = () => {
      if (resubTimerId) {
        clearTimeout(resubTimerId);
        resubTimerId = null;
      }
      if (profileUnsub) {
        profileUnsub();
        profileUnsub = null;
      }
    };

    const authUnsub = onAuthStateChanged(auth, (fbUser) => {
      const runSeq = ++authRunSeq;
      if (authBootTimeoutId) {
        clearTimeout(authBootTimeoutId);
        authBootTimeoutId = null;
      }
      detachProfileListener();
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

      if (shouldAutoUnlockSession(fbUser.uid)) {
        writeActiveSessionUid(fbUser.uid);
        setSessionUnlocked(true);
      }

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

      const attachProfileListener = (retryCount = 0) => {
        if (effectDisposed || runSeq !== authRunSeq) return;
        detachProfileListener();

        profileUnsub = onSnapshot(
          doc(db, 'users', fbUser.uid),
          (snap) => {
            if (effectDisposed || runSeq !== authRunSeq) return;
            if (!snap.exists()) return;
            const d = snap.data();
            const email = String(d.email ?? fbUser.email ?? '');
            const isOwner = isVerifiedBootstrapOwnerIdentity(
              fbUser.uid,
              email,
              fbUser.emailVerified
            );
            const rawStatus = String(d.approvalStatus ?? '');
            const approvalStatus: UserApprovalStatus =
              rawStatus === 'pending' || rawStatus === 'approved' || rawStatus === 'rejected'
                ? rawStatus
                : 'approved';
            const active = isOwner ? true : Boolean(d.active);
            const role = normalizeUserRole(d.role, isOwner ? email : undefined);
            const rawOrgId = String(d.organizationId ?? '').trim();
            const isLegacyActiveOwnerStaff =
              !rawOrgId && active && approvalStatus === 'approved';
            const organizationId = rawOrgId
              ? rawOrgId
              : isOwner || isLegacyActiveOwnerStaff
                ? OWNER_ORGANIZATION_ID
                : '';
            const accountStatus = isOwner
              ? 'ACTIVE'
              : deriveAccountStatus(d.accountStatus, active, approvalStatus);

            setUserProfile({
              uid: fbUser.uid,
              email,
              displayName: String(d.displayName ?? fbUser.displayName ?? email.split('@')[0] ?? 'User'),
              mobile: d.mobile ? String(d.mobile) : undefined,
              role,
              organizationId,
              active,
              accountStatus,
              approvalStatus: isOwner ? 'approved' : approvalStatus,
              language: (d.language === 'hi' ? 'hi' : 'en') as Language,
              theme: (['light', 'dark', 'system'].includes(String(d.theme))
                ? d.theme
                : 'system') as ThemeMode,
              createdAt: timestampToIso(d.createdAt),
              updatedAt: timestampToIso(d.updatedAt),
            });
          },
          (err) => {
            if (effectDisposed || runSeq !== authRunSeq) return;
            const msg = err instanceof Error ? err.message : String(err ?? '');
            const code =
              typeof err === 'object' && err !== null && 'code' in err
                ? String((err as { code?: unknown }).code ?? '')
                : '';
            if (
              (code === 'already-exists' || msg.includes('Target ID already exists')) &&
              retryCount < 2
            ) {
              detachProfileListener();
              resubTimerId = setTimeout(() => {
                attachProfileListener(retryCount + 1);
              }, 350);
              return;
            }
            reportListenerError(err, OperationType.GET, `users/${fbUser.uid}`);
          }
        );
      };

      // If a customer store registration is actively in-flight, let handleRegisterStore
      // atomically create /storeRegistrations/{uid} + /users/{uid} and attach the live profile listener directly.
      if (pendingStoreRegistrationRef.current) {
        attachProfileListener();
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
          attachProfileListener();
        })
        .catch((err) => {
          if (effectDisposed || runSeq !== authRunSeq) return;
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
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
          if (isFirestoreQuotaExceededError(err)) {
            setQuotaExceeded(true);
          } else {
            setAuthError(err instanceof Error ? err.message : String(err));
          }
        });
    });

    return () => {
      effectDisposed = true;
      if (authBootTimeoutId) clearTimeout(authBootTimeoutId);
      if (timeoutId) clearTimeout(timeoutId);
      if (tokenTimerId) clearTimeout(tokenTimerId);
      detachProfileListener();
      authUnsub();
    };
  }, [reportListenerError]);

  // Inactivity lock is handled cleanly via the 15-minute Read-Only Mode lock below.

  const authUid = authUser?.uid ?? '';
  const userProfileUid = userProfile?.uid ?? '';
  const userProfileActive = Boolean(userProfile?.active);

  // Live subscription to caller's own Store Registration Request when awaiting approval or rejected
  useEffect(() => {
    if (!authReady || !authUid || !userProfileUid || userProfileActive) {
      setMyRegistration(null);
      return;
    }

    const unsub = onSnapshot(
      doc(db, 'storeRegistrations', authUid),
      (snap) => {
        if (!snap.exists()) {
          setMyRegistration(null);
          return;
        }
        setMyRegistration(
          mapStoreRegistrationDoc(snap.id, snap.data() as Record<string, unknown>)
        );
      },
      () => {
        // Non-fatal if user signed in via Google without submitting a store registration doc
        setMyRegistration(null);
      }
    );

    return () => unsub();
  }, [authReady, authUid, userProfileUid, userProfileActive]);

  const activeOrgId = (userProfile?.organizationId ?? '').trim();
  const isPlatformOwner = isPlatformOwnerRole(userProfile?.role);
  const canOperate = isStoreOperatorRole(userProfile?.role);
  const isAdmin = isAdminRole(userProfile?.role);

  // Live subscription to caller's own Organization doc (enforces immediate SUSPENDED gate)
  useEffect(() => {
    if (!authReady || !authUid || !userProfileUid || !userProfileActive || activeOrgId.length < 3) {
      setCurrentOrganization(null);
      return;
    }

    const unsub = onSnapshot(
      doc(db, 'organizations', activeOrgId),
      (snap) => {
        if (!snap.exists()) {
          setCurrentOrganization(null);
          return;
        }
        setCurrentOrganization(
          mapOrganizationDoc(snap.id, snap.data() as Record<string, unknown>)
        );
      },
      () => {
        // Owner's org doc may not exist until auto-migration finishes on first launch
        setCurrentOrganization(null);
      }
    );

    return () => unsub();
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

  // Firestore real-time subscriptions (strictly gated on active unlocked session, valid ID token, & active org)
  const canSubscribe = Boolean(
    authReady &&
      authTokenReady &&
      authUser &&
      userProfile &&
      userProfile.active &&
      sessionUnlocked &&
      activeOrgId.length >= 3 &&
      !isStoreSuspended &&
      !quotaExceeded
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
      })
      .catch(() => {
        // Non-fatal; Owner can also re-run manually in Platform Owner Dashboard
      });
  }, [canSubscribe, isPlatformOwner, userProfile, settings?.organizationName]);

  useEffect(() => {
    if (!canSubscribe || !authUid || activeOrgId.length < 3) return;

    const orgId = activeOrgId;
    const unsubs: Array<() => void> = [];
    setPartsLoaded(false);
    setRacksLoaded(false);
    setLubricantDrumsLoaded(false);

    // 1. Parts (Strictly scoped to activeOrgId)
    const partsQuery = query(collection(db, 'parts'), where('workspaceId', '==', orgId));
    unsubs.push(
      onSnapshot(
        partsQuery,
        (snap) => {
          const list: Part[] = snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: d.id,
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
                unitPrice:
                  data.unitPrice !== undefined ? Number(data.unitPrice) || 0 : undefined,
                lastIssuedDate: data.lastIssuedDate ? String(data.lastIssuedDate) : undefined,
                createdBy: String(data.createdBy ?? ''),
                createdAt: timestampToIso(data.createdAt),
                updatedAt: timestampToIso(data.updatedAt),
              };
            })
            .sort((a, b) => a.partNumber.localeCompare(b.partNumber));
          setParts(list);
          setPartsLoaded(true);
          void saveOrgCollectionToIdb(orgId, 'parts', list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'parts')
      )
    );

    // 2. Racks (Strictly scoped to activeOrgId)
    const racksQuery = query(collection(db, 'racks'), where('workspaceId', '==', orgId));
    unsubs.push(
      onSnapshot(
        racksQuery,
        (snap) => {
          const list: Rack[] = snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: d.id,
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
            })
            .sort((a, b) => a.code.localeCompare(b.code));
          setRacks(list);
          setRacksLoaded(true);
          void saveOrgCollectionToIdb(orgId, 'racks', list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'racks')
      )
    );

    // 3. Stock Balances (Strictly scoped to activeOrgId)
    const balancesQuery = query(collection(db, 'stockBalances'), where('workspaceId', '==', orgId));
    unsubs.push(
      onSnapshot(
        balancesQuery,
        (snap) => {
          const list: StockBalance[] = snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: d.id,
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
            })
            .sort((a, b) => {
              const p = a.partNumber.localeCompare(b.partNumber);
              if (p !== 0) return p;
              return a.rackCode.localeCompare(b.rackCode);
            });
          setBalances(list);
          void saveOrgCollectionToIdb(orgId, 'stockBalances', list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'stockBalances')
      )
    );

    // 4. Movements (Strictly scoped to activeOrgId)
    const movementsQuery = query(collection(db, 'movements'), where('workspaceId', '==', orgId));
    unsubs.push(
      onSnapshot(
        movementsQuery,
        (snap) => {
          const list: Movement[] = snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: d.id,
                workspaceId: orgId,
                organizationId: orgId,
                idempotencyKey: String(data.idempotencyKey ?? d.id),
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
            })
            .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
          setMovements(list);
          void saveOrgCollectionToIdb(orgId, 'movements', list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'movements')
      )
    );

    // 5. Settings (Strictly scoped to activeOrgId)
    const expectedSettingId = getSettingsDocId(orgId);
    unsubs.push(
      onSnapshot(
        query(collection(db, 'settings'), where('workspaceId', '==', orgId)),
        (snap) => {
          const docSnap = snap.docs.find((d) => d.id === expectedSettingId) ?? snap.docs[0];
          if (!docSnap) {
            setSettings(null);
            return;
          }
          const data = docSnap.data();
          setSettings({
            id: docSnap.id,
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
          });
        },
        (err) => reportListenerError(err, OperationType.LIST, 'settings')
      )
    );

    // 6. Lubricant Drums (Strictly scoped to activeOrgId; synced across all devices)
    const lubricantsQuery = query(
      collection(db, 'lubricantDrums'),
      where('workspaceId', '==', orgId)
    );
    unsubs.push(
      onSnapshot(
        lubricantsQuery,
        (snap) => {
          const list = snap.docs
            .map((d) => mapLubricantDrumDoc(d.id, orgId, d.data() as Record<string, unknown>))
            .sort((a, b) => {
              if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
              return (b.updatedAtIso ?? b.createdAtIso ?? '').localeCompare(
                a.updatedAtIso ?? a.createdAtIso ?? ''
              );
            });
          let migratedFlag = false;
          try {
            migratedFlag =
              typeof window !== 'undefined' &&
              window.localStorage.getItem(`rackstock_lub_cloud_migrated_v1_${orgId}`) === '1';
          } catch {
            migratedFlag = false;
          }
          setLubricantDrums((prev) => {
            // Preserve pre-migration local mobile drums in UI until one-time cloud upload completes
            if (!migratedFlag && canOperate && list.length === 0 && prev.length > 0) {
              return prev;
            }
            return list;
          });
          setLubricantDrumsLoaded(true);
          if (migratedFlag || !canOperate || list.length > 0) {
            void saveLubricantDrumsToIdb(orgId, list);
          }
        },
        (err) => reportListenerError(err, OperationType.LIST, 'lubricantDrums')
      )
    );

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [canSubscribe, canOperate, authUid, activeOrgId, listenerRetryNonce, reportListenerError]);

  // Deferred Vehicle Register subscription (latches once Vehicle Register, Estimate, Reorder, FSN, Reports, or Backup opens)
  useEffect(() => {
    if (!canSubscribe || !authUid || activeOrgId.length < 3 || !vehicleSyncEnabled) {
      return;
    }

    const uid = authUid;
    const orgId = activeOrgId;
    const vehicleQuery = canOperate
      ? query(collection(db, 'vehicleRegisters'), where('workspaceId', '==', orgId))
      : query(
          collection(db, 'vehicleRegisters'),
          where('workspaceId', '==', orgId),
          where('createdByUid', '==', uid)
        );

    const unsub = onSnapshot(
      vehicleQuery,
      (snap) => {
        const list: VehicleRegisterEntry[] = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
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
              createdByUid: String(data.createdByUid ?? ''),
              createdBy: String(data.createdBy ?? ''),
              createdAt: timestampToIso(data.createdAt),
              updatedAt: timestampToIso(data.updatedAt),
            };
          })
          .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
        setVehicleEntries(list);
        void saveOrgCollectionToIdb(orgId, 'vehicleEntries', list);
      },
      (err) => reportListenerError(err, OperationType.LIST, 'vehicleRegisters')
    );

    return () => unsub();
  }, [
    canSubscribe,
    canOperate,
    authUid,
    activeOrgId,
    vehicleSyncEnabled,
    listenerRetryNonce,
    reportListenerError,
  ]);

  // Deferred Estimates / Quotations subscription (latches once Estimate, Vehicle Register, or Backup opens)
  useEffect(() => {
    if (!canSubscribe || activeOrgId.length < 3 || !estimatesSyncEnabled) {
      return;
    }

    const orgId = activeOrgId;
    const estimatesQuery = query(collection(db, 'estimates'), where('workspaceId', '==', orgId));
    const unsub = onSnapshot(
      estimatesQuery,
      (snap) => {
        const validStatuses: EstimateStatus[] = [
          'DRAFT',
          'FINALIZED',
          'ACCEPTED',
          'REJECTED',
          'CONVERTED',
        ];
        const list: Estimate[] = snap.docs
          .map((d) => {
            const data = d.data();
            const rawStatus = String(data.status ?? 'DRAFT') as EstimateStatus;
            const status: EstimateStatus = validStatuses.includes(rawStatus)
              ? rawStatus
              : 'DRAFT';
            const rawGstType = String(data.gstType ?? 'INTRA_STATE');
            const gstType: EstimateGstType =
              rawGstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE';
            const rawItems = Array.isArray(data.items) ? data.items : [];
            const items: EstimateItem[] = rawItems.map((item: Record<string, unknown>, idx) => {
              const parsed: EstimateItem = {
                id: String(item?.id ?? `item_${idx + 1}`),
                partId: String(item?.partId ?? ''),
                partNumber: String(item?.partNumber ?? ''),
                description: String(item?.description ?? ''),
                quantity: Number(item?.quantity) || 0,
                rate: Number(item?.rate) || 0,
                amount: Number(item?.amount) || 0,
                isManualPart: Boolean(item?.isManualPart),
                referenceStockAtCreation: Number(item?.referenceStockAtCreation) || 0,
              };
              if (typeof item?.gstEnabled === 'boolean') parsed.gstEnabled = item.gstEnabled;
              if (typeof item?.gstRate === 'number') parsed.gstRate = item.gstRate;
              if (typeof item?.taxableAmount === 'number') parsed.taxableAmount = item.taxableAmount;
              if (typeof item?.cgstAmount === 'number') parsed.cgstAmount = item.cgstAmount;
              if (typeof item?.sgstAmount === 'number') parsed.sgstAmount = item.sgstAmount;
              if (typeof item?.igstAmount === 'number') parsed.igstAmount = item.igstAmount;
              if (typeof item?.gstAmount === 'number') parsed.gstAmount = item.gstAmount;
              if (typeof item?.lineTotal === 'number') parsed.lineTotal = item.lineTotal;
              return parsed;
            });

            const gstMode: Estimate['gstMode'] =
              data.gstMode === 'COMPONENT' ? 'COMPONENT' : 'LEGACY_GLOBAL';

            return {
              id: d.id,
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
              computerGstRate:
                typeof data.computerGstRate === 'number' ? data.computerGstRate : undefined,
              computerTaxableAmount:
                typeof data.computerTaxableAmount === 'number'
                  ? data.computerTaxableAmount
                  : undefined,
              computerGstAmount:
                typeof data.computerGstAmount === 'number' ? data.computerGstAmount : undefined,
              labourCharges: Number(data.labourCharges) || 0,
              labourGstEnabled:
                typeof data.labourGstEnabled === 'boolean' ? data.labourGstEnabled : undefined,
              labourGstRate:
                typeof data.labourGstRate === 'number' ? data.labourGstRate : undefined,
              labourTaxableAmount:
                typeof data.labourTaxableAmount === 'number'
                  ? data.labourTaxableAmount
                  : undefined,
              labourGstAmount:
                typeof data.labourGstAmount === 'number' ? data.labourGstAmount : undefined,
              otherCharges: Number(data.otherCharges) || 0,
              otherChargesLabel: String(data.otherChargesLabel ?? ''),
              otherGstEnabled:
                typeof data.otherGstEnabled === 'boolean' ? data.otherGstEnabled : undefined,
              otherGstRate:
                typeof data.otherGstRate === 'number' ? data.otherGstRate : undefined,
              otherTaxableAmount:
                typeof data.otherTaxableAmount === 'number' ? data.otherTaxableAmount : undefined,
              otherGstAmount:
                typeof data.otherGstAmount === 'number' ? data.otherGstAmount : undefined,
              manualCharges: Array.isArray(data.manualCharges)
                ? data.manualCharges.map((rawMc: Record<string, unknown>, idx: number) => ({
                    id: String(rawMc?.id ?? `mc_${idx + 1}`),
                    label: String(rawMc?.label ?? ''),
                    amount: Number(rawMc?.amount) || 0,
                    gstEnabled: Boolean(rawMc?.gstEnabled),
                    gstRate: Number(rawMc?.gstRate) || 0,
                    taxableAmount:
                      typeof rawMc?.taxableAmount === 'number'
                        ? rawMc.taxableAmount
                        : undefined,
                    cgstAmount:
                      typeof rawMc?.cgstAmount === 'number' ? rawMc.cgstAmount : undefined,
                    sgstAmount:
                      typeof rawMc?.sgstAmount === 'number' ? rawMc.sgstAmount : undefined,
                    igstAmount:
                      typeof rawMc?.igstAmount === 'number' ? rawMc.igstAmount : undefined,
                    gstAmount:
                      typeof rawMc?.gstAmount === 'number' ? rawMc.gstAmount : undefined,
                    lineTotal:
                      typeof rawMc?.lineTotal === 'number' ? rawMc.lineTotal : undefined,
                  }))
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
          })
          .sort((a, b) => {
            const dateCmp = (b.estimateDate ?? '').localeCompare(a.estimateDate ?? '');
            if (dateCmp !== 0) return dateCmp;
            return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
          });
        setEstimates(list);
        void saveOrgCollectionToIdb(orgId, 'estimates', list);
      },
      (err) => reportListenerError(err, OperationType.LIST, 'estimates')
    );

    return () => unsub();
  }, [canSubscribe, activeOrgId, estimatesSyncEnabled, listenerRetryNonce, reportListenerError]);

  // One-time safe upload of any locally saved mobile oil drums to Cloud Firestore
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

  // Role-gated subscriptions: Audit Logs (deferred until Movements/Audit Logs view is opened, then latched)
  useEffect(() => {
    if (!canSubscribe || !canOperate || activeOrgId.length < 3 || !auditLogsSyncEnabled) {
      return;
    }

    const orgId = activeOrgId;
    const unsub = onSnapshot(
      query(collection(db, 'auditLogs'), where('workspaceId', '==', orgId), limit(500)),
      (snap) => {
        const list: AuditLog[] = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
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
          })
          .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
        setAuditLogs(list);
      },
      (err) => reportListenerError(err, OperationType.LIST, 'auditLogs')
    );

    return () => unsub();
  }, [
    canSubscribe,
    canOperate,
    activeOrgId,
    auditLogsSyncEnabled,
    listenerRetryNonce,
    reportListenerError,
  ]);

  // Role-gated subscriptions: Users list (deferred to Users / Platform views; Owner gets lightweight pending query elsewhere)
  useEffect(() => {
    if (!canSubscribe || !isAdmin || activeOrgId.length < 3) {
      setUsers([]);
      return;
    }

    const needFullUsersList = activeSection === 'users' || activeSection === 'platform';
    if (!needFullUsersList && !isPlatformOwner) {
      return;
    }

    const usersQuery = isPlatformOwner
      ? needFullUsersList
        ? collection(db, 'users')
        : query(collection(db, 'users'), where('active', '==', false), limit(100))
      : query(collection(db, 'users'), where('organizationId', '==', activeOrgId));

    const unsub = onSnapshot(
      usersQuery,
      (snap) => {
        const list: UserProfile[] = snap.docs
          .map((d) => {
            const data = d.data();
            const email = String(data.email ?? '');
            const isOwner = isPlatformOwnerEmail(email);
            const rawStatus = String(data.approvalStatus ?? '');
            const approvalStatus: UserApprovalStatus =
              rawStatus === 'pending' || rawStatus === 'approved' || rawStatus === 'rejected'
                ? rawStatus
                : 'approved';
            const active = isOwner ? true : Boolean(data.active);
            const role = normalizeUserRole(data.role, email);
            const rawOrgId = String(data.organizationId ?? '').trim();
            const isLegacyActiveOwnerStaff =
              !rawOrgId && active && approvalStatus === 'approved';
            const organizationId = rawOrgId
              ? rawOrgId
              : isOwner || isLegacyActiveOwnerStaff
                ? OWNER_ORGANIZATION_ID
                : '';

            return {
              uid: String(data.uid ?? d.id),
              email,
              displayName: String(data.displayName ?? ''),
              mobile: data.mobile ? String(data.mobile) : undefined,
              role,
              organizationId,
              active,
              accountStatus: isOwner
                ? 'ACTIVE'
                : deriveAccountStatus(data.accountStatus, active, approvalStatus),
              approvalStatus: isOwner ? 'approved' : approvalStatus,
              language: (data.language === 'hi' ? 'hi' : 'en') as Language,
              theme: (['light', 'dark', 'system'].includes(String(data.theme))
                ? data.theme
                : 'system') as ThemeMode,
              createdAt: timestampToIso(data.createdAt),
              updatedAt: timestampToIso(data.updatedAt),
            };
          })
          .sort((a, b) => a.displayName.localeCompare(b.displayName));
        setUsers(list);
      },
      (err) => reportListenerError(err, OperationType.LIST, 'users')
    );

    return () => unsub();
  }, [canSubscribe, isAdmin, isPlatformOwner, activeOrgId, activeSection, listenerRetryNonce, reportListenerError]);

  // Platform Owner exclusive subscriptions: organizations & platformAuditLogs deferred to Platform tab;
  // only PENDING storeRegistrations are subscribed outside Platform tab for the notification badge.
  useEffect(() => {
    if (!canSubscribe || !isPlatformOwner) {
      setOrganizations([]);
      setStoreRegistrations([]);
      setPlatformAuditLogs([]);
      return;
    }

    const unsubs: Array<() => void> = [];
    const onPlatformTab = activeSection === 'platform';

    if (onPlatformTab) {
      unsubs.push(
        onSnapshot(
          collection(db, 'organizations'),
          (snap) => {
            const list = snap.docs
              .map((d) => mapOrganizationDoc(d.id, d.data() as Record<string, unknown>))
              .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
            setOrganizations(list);
          },
          (err) => reportListenerError(err, OperationType.LIST, 'organizations')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'platformAuditLogs'), limit(300)),
          (snap) => {
            const list = snap.docs
              .map((d) => mapPlatformAuditLogDoc(d.id, d.data() as Record<string, unknown>))
              .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
            setPlatformAuditLogs(list);
          },
          (err) => reportListenerError(err, OperationType.LIST, 'platformAuditLogs')
        )
      );
    }

    const regQuery = onPlatformTab
      ? collection(db, 'storeRegistrations')
      : query(collection(db, 'storeRegistrations'), where('status', '==', 'PENDING'), limit(100));

    unsubs.push(
      onSnapshot(
        regQuery,
        (snap) => {
          const list = snap.docs
            .map((d) => mapStoreRegistrationDoc(d.id, d.data() as Record<string, unknown>))
            .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
          setStoreRegistrations(list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'storeRegistrations')
      )
    );

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [canSubscribe, isPlatformOwner, activeSection, listenerRetryNonce, reportListenerError]);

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
      window.localStorage.setItem('rackstock_last_userid', email.trim());
      window.localStorage.setItem('rackstock_remember_login', remember ? 'true' : 'false');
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
      if (cred.user.email) {
        try {
          window.localStorage.setItem('rackstock_last_userid', cred.user.email);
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

  const handleContinueRemembered = () => {
    if (authUser && userProfile) {
      if (userProfile.email) {
        try {
          window.localStorage.setItem('rackstock_last_userid', userProfile.email);
        } catch {
          // ignore
        }
      }
      writeActiveSessionUid(authUser.uid);
      setFatalError(null);
      setSessionUnlocked(true);
    }
  };

  const handleForgetRemembered = async () => {
    try {
      window.localStorage.setItem('rackstock_remember_login', 'false');
    } catch {
      // ignore
    }
    writeActiveSessionUid('');
    setFatalError(null);
    setAuthTokenReady(false);
    setSessionUnlocked(false);
    await signOut(auth);
  };

  const handleSignOut = async () => {
    try {
      window.localStorage.setItem('rackstock_remember_login', 'false');
    } catch {
      // ignore
    }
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
      setOperationPreset({ operation: op, partId, rackId });
      setActiveSection('operations');
    },
    []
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
          showToast(t('deletedSuccessfully'), 'success');
        }
      } else if (deleteTarget.type === 'rack') {
        await deleteRackRecord(userProfile, deleteTarget.item);
        noteInventoryMutated();
        showToast(t('deletedSuccessfully'), 'success');
      } else if (deleteTarget.type === 'user') {
        const res = await deleteUserAccount(userProfile, deleteTarget.item);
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
      if (appliedCount > 0) noteInventoryMutated();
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
      noteInventoryMutated();
      showToast(t('restoreSuccessToast'), 'success');
    } catch {
      showToast(t('errorGeneric'), 'error');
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
      quantity: number;
      paidPrice: number;
      warrantyPrice: number;
      amcPrice: number;
      fmsPrice: number;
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

  // --- Lubricants & Drums Cloud Handlers (Cross-device Firestore sync + IDB cache) ---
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
        const next = [saved, ...prev.filter((d) => d.id !== saved.id)].sort((a, b) => {
          if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
          return (b.updatedAtIso ?? b.createdAtIso ?? '').localeCompare(
            a.updatedAtIso ?? a.createdAtIso ?? ''
          );
        });
        void saveLubricantDrumsToIdb(activeOrgId, next);
        return next;
      });
      noteInventoryMutated();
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorGeneric');
      showToast(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSaving(false);
    }
  };


  // Show helpful slow-loading hint only after 1.5s so fast boots stay clean
  const isAuthBootLoading = !authReady || (Boolean(authUser) && !userProfile && !authError);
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
        pwaUpdateAvailable={pwaUpdateAvailable}
        onApplyPwaUpdate={handleApplyPwaUpdate}
        onDismissPwaUpdate={handleDismissPwaUpdate}
      />
    );
  }

  // Always show Login screen on open/refresh; if Remember Login is active, offer one-button unlock
  if (!authUser || !userProfile || !sessionUnlocked) {
    const rememberedSession =
      authUser && userProfile && userProfile.active
        ? { email: userProfile.email, displayName: userProfile.displayName }
        : null;
    return (
      <AuthScreen
        t={t}
        language={language}
        onChangeLanguage={handleChangeLanguage}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        signingIn={signingIn}
        error={authError}
        rememberedSession={rememberedSession}
        onContinueRemembered={handleContinueRemembered}
        onForgetRemembered={() => void handleForgetRemembered()}
        onSignIn={handleEmailPasswordSignIn}
        onRegisterStore={handleRegisterStore}
        onGoogleSignIn={handleGoogleSignIn}
        onForgotPassword={handleForgotPassword}
        pwaUpdateAvailable={pwaUpdateAvailable}
        onApplyPwaUpdate={handleApplyPwaUpdate}
        onDismissPwaUpdate={handleDismissPwaUpdate}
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
        pwaUpdateAvailable={pwaUpdateAvailable}
        onApplyPwaUpdate={handleApplyPwaUpdate}
        onDismissPwaUpdate={handleDismissPwaUpdate}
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
        pwaUpdateAvailable={pwaUpdateAvailable}
        onApplyPwaUpdate={handleApplyPwaUpdate}
        onDismissPwaUpdate={handleDismissPwaUpdate}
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
        activeSection={activeSection}
        onSelectSection={navigateToSection}
        user={userProfile}
        organizationName={
          settings?.organizationName ?? currentOrganization?.storeName ?? t('appName')
        }
        isOnline={isOnline}
        pendingCount={pendingOps.length}
        pendingApprovalsCount={pendingApprovalsCount}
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
        pwaUpdateAvailable={pwaUpdateAvailable}
        onApplyPwaUpdate={handleApplyPwaUpdate}
        onDismissPwaUpdate={handleDismissPwaUpdate}
        quotaExceeded={quotaExceeded && !quotaBannerDismissed}
        onDismissQuotaNotice={() => setQuotaBannerDismissed(true)}
      >
        <Suspense
          fallback={
            <div className="w-full py-16 flex items-center justify-center">
              <div className="w-6 h-6 border-2 border-blue-700 border-t-transparent rounded-full animate-spin" />
            </div>
          }
        >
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
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            onNavigate={navigateToSection}
            onNavigateToInventoryParts={() => {
              setInventorySubTab('parts');
              setActiveSection('inventory');
            }}
            onNavigateToFsn={(mode) => {
              setFsnFilterRequest(mode);
              setActiveSection('fsnAgeing');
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

        {activeSection === 'operations' && (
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
                movements={movements}
                canOperate={effectiveCanOperate}
                saving={saving}
                onSaveEntries={handleSaveVehicleEntries}
                onUpdateEntry={handleUpdateVehicleEntry}
                onDeleteEntry={handleDeleteVehicleEntry}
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
            balances={activeBalances}
            movements={movements}
            vehicleEntries={vehicleEntries}
            companyProfile={effectiveCompanyProfile}
            canOperate={effectiveCanOperate}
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
            saving={saving}
            onExecuteStockOperation={async (payload, summaryLabel) => {
              await handleExecuteStockOperation(
                {
                  idempotencyKey: payload.idempotencyKey,
                  operation: 'ADJUSTMENT',
                  partId: payload.partId,
                  rackId: payload.rackId,
                  quantity: payload.quantity,
                  referenceNo: 'PHYSICAL_AUDIT',
                  remarks: payload.notes,
                },
                summaryLabel
              );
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
            canOperate={effectiveCanOperate}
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
            onExportBackupLogged={handleExportBackupLogged}
            onRestoreBackup={handleRestoreBackup}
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
          setPinModalOpen(false);
          setIsPinLocked(false);
          setSessionUnlocked(false);
        }}
      />

      {/* Camera & Handheld Barcode Scanner Modal */}
      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
        language={language}
        requireDescription={false}
        onClose={() => setScannerOpen(false)}
        onScanSuccess={handleBarcodeDetected}
      />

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
            className="fixed bottom-20 lg:bottom-6 right-4 left-4 sm:left-auto sm:w-96 z-50"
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
    </>
  );
}
