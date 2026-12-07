import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, updateProfile } from 'firebase/auth';
import type { User as FirebaseUser } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AppShell } from './components/AppShell.tsx';
import { PageStage, RS_EASE } from './components/MotionPrimitives.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import type { RegisterStorePayload } from './components/AuthScreen.tsx';
import { BackupRestoreView } from './components/BackupRestoreView.tsx';
import { BarcodeScannerModal } from './components/BarcodeScannerModal.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { ExcelView } from './components/ExcelView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { MovementHistoryView } from './components/MovementHistoryView.tsx';
import { PlatformOwnerView } from './components/PlatformOwnerView.tsx';
import { RacksView } from './components/RacksView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { StockOperationsView } from './components/StockOperationsView.tsx';
import { UsersView } from './components/UsersView.tsx';
import { VehicleRegisterView } from './components/VehicleRegisterView.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { createTranslator } from './i18n/translations.ts';
import {
  OperationType,
  auth,
  db,
  formatFirebaseAuthError,
  googleProvider,
  handleFirestoreError,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
} from './lib/firebase.ts';
import {
  BusinessRuleError,
  applyExcelReconciliation,
  approveUserAccount,
  clearAllInventoryData,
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
  enqueueOfflineOperation,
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
  normalizeUserRole,
} from './types/rackstock.ts';
import type {
  AuditLog,
  BackupSnapshot,
  ExcelReconciliationItem,
  Language,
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
  return window.localStorage.getItem('rackstock_lang') === 'hi' ? 'hi' : 'en';
}

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  const stored = window.localStorage.getItem('rackstock_theme');
  return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
}

export default function App() {
  const isOnline = useOnlineStatus();

  // Preferences
  const [language, setLanguage] = useState<Language>(readInitialLanguage);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const t = useMemo(() => createTranslator(language), [language]);

  // Auth state (sessionUnlocked always starts false on open/refresh so Login screen is always shown)
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [sessionUnlocked, setSessionUnlocked] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<Error | null>(null);
  const hydratedPrefsForUidRef = useRef<string | null>(null);

  // Navigation & UI state
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [inventorySearch, setInventorySearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [operationPreset, setOperationPreset] = useState<{
    operation: 'IN' | 'OUT' | 'TRANSFER';
    partId: string;
    rackId?: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Handle mobile hardware back button (popstate)
  useEffect(() => {
    if (!sessionUnlocked) return;

    window.history.pushState({ section: activeSection, scanner: scannerOpen }, '');

    const handlePopState = () => {
      if (!sessionUnlocked) return;

      if (scannerOpen) {
        setScannerOpen(false);
        window.history.pushState({ section: activeSection, scanner: false }, '');
        return;
      }

      if (activeSection !== 'dashboard') {
        setActiveSection('dashboard');
        window.history.pushState({ section: 'dashboard', scanner: false }, '');
        return;
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [sessionUnlocked, scannerOpen, activeSection]);

  // Shared Firestore data (strictly scoped to caller's organizationId)
  const [parts, setParts] = useState<Part[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [balances, setBalances] = useState<StockBalance[]>([]);
  const [partsLoaded, setPartsLoaded] = useState(false);
  const [racksLoaded, setRacksLoaded] = useState(false);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [vehicleEntries, setVehicleEntries] = useState<VehicleRegisterEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);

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

  // Helper that logs structured Firestore error and forwards to ErrorBoundary
  const reportListenerError = useCallback(
    (error: unknown, operationType: OperationType, path: string) => {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
      if (code === 'unavailable' || code === 'deadline-exceeded') {
        return;
      }
      try {
        handleFirestoreError(error, operationType, path);
      } catch (wrapped) {
        setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
    []
  );

  // Firebase Auth listener + live UserProfile subscription
  useEffect(() => {
    let profileUnsub: (() => void) | null = null;
    let timeoutId: any = null;

    const authUnsub = onAuthStateChanged(auth, (fbUser) => {
      if (profileUnsub) {
        profileUnsub();
        profileUnsub = null;
      }
      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      setAuthUser(fbUser);
      setAuthError(null);

      if (!fbUser) {
        hydratedPrefsForUidRef.current = null;
        ranOwnerMigrationForUidRef.current = null;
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
        setAuditLogs([]);
        setUsers([]);
        setSettings(null);
        setPendingOps([]);
        setAuthReady(true);
        return;
      }

      const attachProfileListener = () => {
        profileUnsub = onSnapshot(
          doc(db, 'users', fbUser.uid),
          (snap) => {
            if (!snap.exists()) return;
            const d = snap.data();
            const email = String(d.email ?? fbUser.email ?? '');
            const isOwner = isPlatformOwnerEmail(email);
            const rawStatus = String(d.approvalStatus ?? '');
            const approvalStatus: UserApprovalStatus =
              rawStatus === 'pending' || rawStatus === 'approved' || rawStatus === 'rejected'
                ? rawStatus
                : 'approved';
            const active = isOwner ? true : Boolean(d.active);
            const role = normalizeUserRole(d.role, email);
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
              uid: String(d.uid ?? fbUser.uid),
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
          (err) => reportListenerError(err, OperationType.GET, `users/${fbUser.uid}`)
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
        const email = fbUser.email ?? 'user@rackstock.local';
        const isOwner = isPlatformOwnerEmail(email);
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
          if (timeoutId) clearTimeout(timeoutId);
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
          if (timeoutId) clearTimeout(timeoutId);
          const email = fbUser.email ?? 'user@rackstock.local';
          const isOwner = isPlatformOwnerEmail(email);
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
          setAuthError(err instanceof Error ? err.message : String(err));
        });
    });

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (profileUnsub) profileUnsub();
      authUnsub();
    };
  }, [reportListenerError]);

  // 10-Minute Idle Session Timeout
  useEffect(() => {
    if (!authUser) return;

    let idleTimer: any = null;
    const IDLE_LIMIT = 10 * 60 * 1000; // 10 minutes

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        void signOut(auth).then(() => {
          showToast('Session expired due to 10 minutes of inactivity.', 'info');
        }).catch(() => {});
      }, IDLE_LIMIT);
    };

    const events = ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer));

    resetIdleTimer();

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
    };
  }, [authUser, showToast]);

  // Live subscription to caller's own Store Registration Request when awaiting approval or rejected
  useEffect(() => {
    if (!authReady || !authUser || !userProfile || userProfile.active) {
      setMyRegistration(null);
      return;
    }

    const unsub = onSnapshot(
      doc(db, 'storeRegistrations', authUser.uid),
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
  }, [authReady, authUser, userProfile]);

  const activeOrgId = (userProfile?.organizationId ?? '').trim();
  const isPlatformOwner = isPlatformOwnerRole(userProfile?.role);
  const canOperate = isStoreOperatorRole(userProfile?.role);
  const isAdmin = isAdminRole(userProfile?.role);

  // Live subscription to caller's own Organization doc (enforces immediate SUSPENDED gate)
  useEffect(() => {
    if (!authReady || !authUser || !userProfile || !userProfile.active || activeOrgId.length < 3) {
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
  }, [authReady, authUser, userProfile, activeOrgId]);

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

  // Reload org-scoped offline queue whenever activeOrgId changes
  useEffect(() => {
    if (activeOrgId.length >= 3) {
      setPendingOps(readOfflineQueue(activeOrgId));
    } else {
      setPendingOps([]);
    }
  }, [activeOrgId]);

  // Firestore real-time subscriptions (strictly gated on active unlocked session & active organization)
  const canSubscribe = Boolean(
    authReady &&
      authUser &&
      userProfile &&
      userProfile.active &&
      sessionUnlocked &&
      activeOrgId.length >= 3 &&
      !isStoreSuspended
  );

  // Auto-run safe idempotent owner organization creation & legacy staff migration once per owner session
  useEffect(() => {
    if (!canSubscribe || !isPlatformOwner || !userProfile) return;
    if (ranOwnerMigrationForUidRef.current === userProfile.uid) return;
    ranOwnerMigrationForUidRef.current = userProfile.uid;

    void ensureOwnerOrganizationAndMigrate(userProfile, settings?.organizationName)
      .then((report) => {
        setMigrationReport(report);
      })
      .catch(() => {
        // Non-fatal; Owner can also re-run manually in Platform Owner Dashboard
      });
  }, [canSubscribe, isPlatformOwner, userProfile, settings?.organizationName]);

  useEffect(() => {
    if (!canSubscribe || !authUser || activeOrgId.length < 3) return;

    const uid = authUser.uid;
    const orgId = activeOrgId;
    const unsubs: Array<() => void> = [];
    setPartsLoaded(false);
    setRacksLoaded(false);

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
                createdBy: String(data.createdBy ?? ''),
                createdAt: timestampToIso(data.createdAt),
                updatedAt: timestampToIso(data.updatedAt),
              };
            })
            .sort((a, b) => a.partNumber.localeCompare(b.partNumber));
          setParts(list);
          setPartsLoaded(true);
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
            updatedBy: String(data.updatedBy ?? ''),
            createdAt: timestampToIso(data.createdAt),
            updatedAt: timestampToIso(data.updatedAt),
          });
        },
        (err) => reportListenerError(err, OperationType.LIST, 'settings')
      )
    );

    // 6. Vehicle Register (Strictly scoped to activeOrgId)
    const vehicleQuery = canOperate
      ? query(collection(db, 'vehicleRegisters'), where('workspaceId', '==', orgId))
      : query(
          collection(db, 'vehicleRegisters'),
          where('workspaceId', '==', orgId),
          where('createdByUid', '==', uid)
        );
    unsubs.push(
      onSnapshot(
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
        },
        (err) => reportListenerError(err, OperationType.LIST, 'vehicleRegisters')
      )
    );

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [canSubscribe, canOperate, authUser, activeOrgId, reportListenerError]);

  // Role-gated subscriptions: Audit Logs (Store Operators & Admins, strictly scoped to activeOrgId)
  useEffect(() => {
    if (!canSubscribe || !canOperate || activeOrgId.length < 3) {
      setAuditLogs([]);
      return;
    }

    const orgId = activeOrgId;
    const unsub = onSnapshot(
      query(collection(db, 'auditLogs'), where('workspaceId', '==', orgId)),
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
  }, [canSubscribe, canOperate, activeOrgId, reportListenerError]);

  // Role-gated subscriptions: Users list
  // - PLATFORM_OWNER: lists all users (to compute per-store user counts & manage owner store)
  // - STORE_ADMIN: strictly lists only users inside their own organizationId
  useEffect(() => {
    if (!canSubscribe || !isAdmin || activeOrgId.length < 3) {
      setUsers([]);
      return;
    }

    const usersQuery = isPlatformOwner
      ? collection(db, 'users')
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
  }, [canSubscribe, isAdmin, isPlatformOwner, activeOrgId, reportListenerError]);

  // Platform Owner exclusive subscriptions: organizations, storeRegistrations, platformAuditLogs
  // (Never queries customer inventory collections!)
  useEffect(() => {
    if (!canSubscribe || !isPlatformOwner) {
      setOrganizations([]);
      setStoreRegistrations([]);
      setPlatformAuditLogs([]);
      return;
    }

    const unsubs: Array<() => void> = [];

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
        collection(db, 'storeRegistrations'),
        (snap) => {
          const list = snap.docs
            .map((d) => mapStoreRegistrationDoc(d.id, d.data() as Record<string, unknown>))
            .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
          setStoreRegistrations(list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'storeRegistrations')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'platformAuditLogs'),
        (snap) => {
          const list = snap.docs
            .map((d) => mapPlatformAuditLogDoc(d.id, d.data() as Record<string, unknown>))
            .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
          setPlatformAuditLogs(list);
        },
        (err) => reportListenerError(err, OperationType.LIST, 'platformAuditLogs')
      )
    );

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [canSubscribe, isPlatformOwner, reportListenerError]);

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
    try {
      await signInWithEmailAndPassword(auth, email.trim(), pass);
      setSessionUnlocked(true);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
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
      setSessionUnlocked(true);
      showToast(t('storeRegisteredToast'), 'info');
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        setAuthError(err.message);
      } else {
        setAuthError(formatFirebaseAuthError(err));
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
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user.email) {
        try {
          window.localStorage.setItem('rackstock_last_userid', cred.user.email);
        } catch {
          // ignore
        }
      }
      setSessionUnlocked(true);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setSigningIn(false);
    }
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
      setSessionUnlocked(true);
    }
  };

  const handleForgetRemembered = async () => {
    try {
      window.localStorage.setItem('rackstock_remember_login', 'false');
    } catch {
      // ignore
    }
    setSessionUnlocked(false);
    await signOut(auth);
  };

  const handleSignOut = async () => {
    try {
      window.localStorage.setItem('rackstock_remember_login', 'false');
    } catch {
      // ignore
    }
    setSessionUnlocked(false);
    await signOut(auth);
  };

  // Automatically close global scanner if the user navigates to another section
  useEffect(() => {
    setScannerOpen(false);
  }, [activeSection]);

  // Global topbar barcode scan handler -> fills Smart Part Locator with extracted Part Number
  const handleBarcodeDetected = useCallback(
    (result: { partNumber: string; description: string; raw: string }) => {
      setInventorySearch(result.partNumber);
      setActiveSection('inventory');
    },
    []
  );

  const handleQuickSearchInventory = useCallback((q: string) => {
    setInventorySearch(q);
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
    rackId?: string;
    openingQuantity?: number;
    rackMinStock?: number;
    idempotencyKey?: string;
  }) => {
    if (!userProfile) return;
    setSaving(true);
    try {
      await savePart(userProfile, {
        ...input,
        existingBalances: activeBalances,
      });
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
    setSaving(true);
    try {
      await updateRackMinStock(userProfile, balance, minStock);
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
    setSaving(true);
    try {
      await saveRack(userProfile, {
        ...input,
        existingRacks: racks,
        existingBalances: activeBalances,
      });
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
    if (deleteTarget.type === 'rack') {
      const hasStock = activeBalances.some(
        (b) => b.rackId === deleteTarget.item.id && b.currentBalance > 0
      );
      if (hasStock) {
        showToast(t('confirmDeleteRackBody'), 'error');
        setDeleteTarget(null);
        return;
      }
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
          showToast(t('deletedSuccessfully'), 'success');
        }
      } else if (deleteTarget.type === 'rack') {
        await deleteRackRecord(userProfile, deleteTarget.item);
        showToast(t('deletedSuccessfully'), 'success');
      } else if (deleteTarget.type === 'user') {
        await deleteUserAccount(userProfile, deleteTarget.item);
        showToast('User profile deleted from Firestore.', 'success');
      } else if (deleteTarget.type === 'vehicleEntry') {
        await deleteVehicleRegisterEntry(userProfile, deleteTarget.item);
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
      showToast(t('queuedOfflineToast'), 'info');
      return;
    }

    setSaving(true);
    try {
      const res = await executeAtomicStockOperation(userProfile, payload);
      if (res.skippedDuplicate) {
        showToast(t('errDuplicateTx'), 'info');
      } else {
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
    setSaving(true);
    try {
      const { appliedCount } = await applyExcelReconciliation(
        userProfile,
        items,
        parts,
        racks,
        activeBalances
      );
      showToast(`${t('importCompleteToast')} (${appliedCount})`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleClearInventoryData = async () => {
    if (!userProfile) return;
    setSaving(true);
    try {
      await clearAllInventoryData(userProfile);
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
    setSaving(true);
    try {
      await createUserAccount(userProfile, input);
      showToast('Staff account created successfully.', 'success');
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
    setSaving(true);
    try {
      const res = await resetUserAccount(userProfile, target);
      showToast(
        res.resetEmailSent
          ? `Account reset & password reset email sent to ${target.email}.`
          : 'User account settings reset successfully.',
        'success'
      );
    } catch {
      showToast(t('errorGeneric'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (target: UserProfile) => {
    if (!userProfile) return;
    setDeleteTarget({ type: 'user', item: target });
  };

  const handleExportBackupLogged = async () => {
    if (!userProfile) return;
    try {
      await writeAuditLog(
        userProfile,
        'BACKUP_EXPORTED',
        'workspace',
        activeOrgId || OWNER_ORGANIZATION_ID,
        `Exported JSON backup (${parts.length} parts, ${balances.length} balances)`
      );
    } catch {
      // Download still proceeds
    }
  };

  const handleRestoreBackup = async (snapshot: BackupSnapshot) => {
    if (!userProfile) return;
    setSaving(true);
    try {
      await restoreFromBackupSnapshot(userProfile, snapshot, {
        parts: new Set(parts.map((p) => p.id)),
        racks: new Set(racks.map((r) => r.id)),
        balances: new Set(balances.map((b) => b.id)),
        hasSettings: settings !== null,
      });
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
    }>
  ) => {
    if (!userProfile) return;
    setSaving(true);
    try {
      const res = await saveVehicleRegisterEntries(userProfile, items, activeBalances);
      if (res.savedCount === 0 && res.skippedDuplicates > 0) {
        showToast(t('errDuplicateTx'), 'info');
      } else {
        showToast(t('savedSuccessfully'), 'success');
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
    setSaving(true);
    try {
      await updateVehicleRegisterEntry(userProfile, entry, updates, idempotencyKey);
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
    const entry = typeof entryOrId === 'string'
      ? vehicleEntries.find((e) => e.id === entryOrId)
      : entryOrId;
    if (!entry) return;
    setDeleteTarget({ type: 'vehicleEntry', item: entry });
  };

  // Surface fatal Firestore rule/connection errors to ErrorBoundary
  if (fatalError) {
    throw fatalError;
  }

  // Initial auth loading screen
  if (!authReady || (authUser && !userProfile && !authError)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 p-5">
        <div className="text-center space-y-4 max-w-sm">
          <div className="w-8 h-8 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-medium">{t('loading')}</p>
          <p className="text-xs text-slate-400">Taking longer than expected? Click below to continue.</p>
          <button
            type="button"
            onClick={() => {
              if (authUser) {
                const email = authUser.email ?? 'user@rackstock.local';
                const isOwner = isPlatformOwnerEmail(email);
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
            Retry / Continue
          </button>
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

  const rackHasStock =
    deleteTarget?.type === 'rack' &&
    activeBalances.some((b) => b.rackId === deleteTarget.item.id && b.currentBalance > 0);

  const lowStockCount = parts.filter((part) => {
    const partBalances = activeBalances.filter((b) => b.partId === part.id);
    const totalQty = partBalances.reduce((sum, b) => sum + b.currentBalance, 0);
    const minStock = part.partMinStock || settings?.defaultMinStock || 5;
    return totalQty <= minStock;
  }).length;

  return (
    <>
      <AppShell
        t={t}
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        user={userProfile}
        organizationName={
          settings?.organizationName ?? currentOrganization?.storeName ?? t('appName')
        }
        isOnline={isOnline}
        pendingCount={pendingOps.length}
        pendingApprovalsCount={pendingApprovalsCount}
        pendingStoresCount={pendingStoresCount}
        lowStockCount={lowStockCount}
        syncing={syncing}
        onSyncNow={handleSyncNow}
        onOpenScanner={() => setScannerOpen(true)}
        onSignOut={handleSignOut}
      >
        <AnimatePresence mode="wait">
          <PageStage key={activeSection}>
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
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            onNavigate={setActiveSection}
            onQuickSearchInventory={handleQuickSearchInventory}
            onOpenScanner={() => setScannerOpen(true)}
            onJumpOperation={handleJumpOperation}
            canOperate={canOperate}
          />
        )}

        {activeSection === 'inventory' && (
          <InventoryView
            t={t}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            searchQuery={inventorySearch}
            onSearchQueryChange={setInventorySearch}
            canOperate={canOperate}
            isAdmin={isAdmin}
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
          />
        )}

        {activeSection === 'racks' && (
          <RacksView
            t={t}
            racks={racks}
            balances={activeBalances}
            canOperate={canOperate}
            isAdmin={isAdmin}
            saving={saving}
            onSaveRack={handleSaveRack}
            onDeleteRack={(rack) => setDeleteTarget({ type: 'rack', item: rack })}
          />
        )}

        {activeSection === 'operations' && (
          <StockOperationsView
            t={t}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            canOperate={canOperate}
            isOnline={isOnline}
            saving={saving}
            syncing={syncing}
            pendingOps={pendingOps}
            preset={operationPreset}
            onExecute={handleExecuteStockOperation}
            onSyncNow={handleSyncNow}
            onDiscardPending={handleDiscardPending}
          />
        )}

        {activeSection === 'vehicleRegister' && (
          <VehicleRegisterView
            t={t}
            currentUser={userProfile}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            entries={vehicleEntries}
            movements={movements}
            canOperate={canOperate}
            saving={saving}
            onSaveEntries={handleSaveVehicleEntries}
            onUpdateEntry={handleUpdateVehicleEntry}
            onDeleteEntry={handleDeleteVehicleEntry}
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
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
          />
        )}

        {activeSection === 'excel' && (
          <ExcelView
            t={t}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            canOperate={canOperate}
            saving={saving}
            onApplyReconciliation={handleApplyExcelReconciliation}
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
            currentUser={userProfile}
            parts={parts}
            racks={racks}
            balances={activeBalances}
            movements={movements}
            settings={settings}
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
            onSaveSettings={handleSaveSettings}
            onToggleSupportAccess={handleToggleSupportAccess}
            onClearInventoryData={handleClearInventoryData}
          />
        )}
          </PageStage>
        </AnimatePresence>
      </AppShell>

      {/* Camera & Handheld Barcode Scanner Modal */}
      <BarcodeScannerModal
        isOpen={scannerOpen}
        t={t}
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
            transition={{ duration: 0.18, ease: RS_EASE }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !saving) setDeleteTarget(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.93, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 6 }}
              transition={{ duration: 0.24, ease: RS_EASE }}
              className="w-full max-w-md rs-surface rounded-2xl p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200/70 dark:border-red-900/60 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400" />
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
                            ? 'Are you sure you want to permanently delete this user profile from RackStock?'
                            : 'Are you sure you want to cancel this Job Card part issue and reverse its stock deduction?'}
                  </p>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 pt-1.5 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/70">
                    {deleteTarget.type === 'balance'
                      ? `${deleteTarget.item.partNumber} · ${t('rack')} ${deleteTarget.item.rackCode} (Qty ${deleteTarget.item.currentBalance} → 0)`
                      : deleteTarget.type === 'part'
                        ? `${deleteTarget.item.partNumber} · ${deleteTarget.item.description}`
                        : deleteTarget.type === 'rack'
                          ? `${deleteTarget.item.code} · ${deleteTarget.item.name}`
                          : deleteTarget.type === 'user'
                            ? `${deleteTarget.item.displayName} · ${deleteTarget.item.email}`
                            : `${deleteTarget.item.vehicleNumber} · JC ${deleteTarget.item.jobCardNumber} · ${deleteTarget.item.partNumber} (Qty ${deleteTarget.item.quantity})`}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setDeleteTarget(null)}
                  className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={saving || rackHasStock}
                  onClick={handleConfirmDelete}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-b from-red-600 to-red-700 hover:from-red-500 hover:to-red-700 text-white text-sm font-semibold shadow-sm transition-all active:scale-[0.985] disabled:opacity-50"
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
            initial={{ opacity: 0, y: 18, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ duration: 0.22, ease: RS_EASE }}
            role="status"
            aria-live="polite"
            className="fixed bottom-20 lg:bottom-6 right-4 left-4 sm:left-auto sm:w-96 z-50"
          >
            <div
              className={`px-4 py-3.5 rounded-2xl border backdrop-blur-md flex items-center justify-between gap-3 text-sm font-medium shadow-xl ${
                toast.tone === 'error'
                  ? 'bg-red-50/95 dark:bg-red-950/95 border-red-200 dark:border-red-800/80 text-red-900 dark:text-red-200'
                  : toast.tone === 'info'
                    ? 'bg-slate-900/95 dark:bg-slate-800/95 border-slate-700/80 text-white'
                    : 'bg-emerald-50/95 dark:bg-emerald-950/95 border-emerald-200 dark:border-emerald-800/80 text-emerald-900 dark:text-emerald-200'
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
