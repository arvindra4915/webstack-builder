import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  Building2,
  Database,
  HardDrive,
  ImagePlus,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { compressLogoImageFile } from '../lib/companyProfile.ts';
import {
  LOCAL_STORAGE_QUOTA_BYTES,
  formatBytes,
  getStorageUsageReport,
} from '../lib/indexedDbStorage.ts';
import type { BulkStoreName, StorageUsageReport } from '../lib/indexedDbStorage.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import {
  clearHashedPin,
  saveHashedPin,
  validatePinFormat,
  verifyStoredPin,
} from '../lib/sessionSecurity.ts';
import type {
  CompanyProfile,
  Language,
  Organization,
  ThemeMode,
  UserProfile,
  WorkspaceSettings,
} from '../types/rackstock.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsViewProps {
  t: (key: TranslationKey) => string;
  user: UserProfile;
  organization?: Organization | null;
  companyProfile: CompanyProfile;
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  settings: WorkspaceSettings | null;
  saving: boolean;
  isOnline: boolean;
  pendingCount: number;
  syncing: boolean;
  onSyncNow: () => void;
  onSaveCompanyProfile: (input: Omit<CompanyProfile, 'updatedAt'>) => Promise<void>;
  onSaveSettings: (input: {
    organizationName: string;
    warehouseCode: string;
    defaultMinStock: number;
    lowStockAlertPercent: number;
  }) => Promise<void>;
  onToggleSupportAccess?: (grant: boolean) => Promise<void>;
  onClearInventoryData: () => Promise<void>;
  pinScopeId?: string;
  hasPinConfigured?: boolean;
  isPinLocked?: boolean;
  onPinConfigChanged?: () => void;
  onLockSessionNow?: () => void;
  storageOrgId?: string;
  storageLiveCounts?: Partial<Record<BulkStoreName, number>>;
  onClearLocalCache?: () => Promise<void>;
}

export function SettingsView({
  t,
  user,
  organization = null,
  companyProfile,
  language,
  onChangeLanguage,
  theme,
  onChangeTheme,
  settings,
  saving,
  isOnline,
  pendingCount,
  syncing,
  onSyncNow,
  onSaveCompanyProfile,
  onSaveSettings,
  onToggleSupportAccess,
  onClearInventoryData,
  pinScopeId = '',
  hasPinConfigured = false,
  isPinLocked = false,
  onPinConfigChanged,
  onLockSessionNow,
  storageOrgId = '',
  storageLiveCounts,
  onClearLocalCache,
}: SettingsViewProps) {
  const [orgName, setOrgName] = useState(settings?.organizationName ?? '');
  const [warehouseCode, setWarehouseCode] = useState(settings?.warehouseCode ?? 'WH-01');
  const [defaultMinStock, setDefaultMinStock] = useState(
    String(settings?.defaultMinStock ?? 5)
  );
  const [lowStockPercent, setLowStockPercent] = useState(
    String(settings?.lowStockAlertPercent ?? 20)
  );
  const [confirmingReset, setConfirmingReset] = useState(false);

  // Company / Workshop Profile state (Estimate PDF branding)
  const [profileName, setProfileName] = useState(companyProfile.companyName);
  const [profileLogo, setProfileLogo] = useState(companyProfile.logoDataUrl);
  const [profileAddress, setProfileAddress] = useState(companyProfile.address);
  const [profilePhone, setProfilePhone] = useState(companyProfile.phone);
  const [profileGstin, setProfileGstin] = useState(companyProfile.gstin);
  const [profileTerms, setProfileTerms] = useState(companyProfile.termsAndConditions);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  // Session PIN security state (stored strictly as salted SHA-256 hash)
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);

  // IndexedDB Storage Usage & Free-Tier Safety state
  const [storageReport, setStorageReport] = useState<StorageUsageReport | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [compactingCache, setCompactingCache] = useState(false);

  const refreshStorageReport = async () => {
    setLoadingStorage(true);
    try {
      const report = await getStorageUsageReport(
        storageOrgId || user.organizationId,
        storageLiveCounts
      );
      setStorageReport(report);
    } finally {
      setLoadingStorage(false);
    }
  };

  useEffect(() => {
    void refreshStorageReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    storageOrgId,
    user.organizationId,
    storageLiveCounts?.parts,
    storageLiveCounts?.racks,
    storageLiveCounts?.stockBalances,
    storageLiveCounts?.movements,
    storageLiveCounts?.vehicleEntries,
    storageLiveCounts?.estimates,
    storageLiveCounts?.offlineQueue,
  ]);

  useEffect(() => {
    if (!settings) return;
    setOrgName(settings.organizationName);
    setWarehouseCode(settings.warehouseCode);
    setDefaultMinStock(String(settings.defaultMinStock));
    setLowStockPercent(String(settings.lowStockAlertPercent));
  }, [settings]);

  useEffect(() => {
    setProfileName(companyProfile.companyName);
    setProfileLogo(companyProfile.logoDataUrl);
    setProfileAddress(companyProfile.address);
    setProfilePhone(companyProfile.phone);
    setProfileGstin(companyProfile.gstin);
    setProfileTerms(companyProfile.termsAndConditions);
  }, [companyProfile]);

  const handleLogoFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoError(null);
    setUploadingLogo(true);
    try {
      const dataUrl = await compressLogoImageFile(file);
      setProfileLogo(dataUrl);
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : 'Failed to process logo image.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLogoError(null);
    await onSaveCompanyProfile({
      companyName: profileName,
      logoDataUrl: profileLogo,
      address: profileAddress,
      phone: profilePhone,
      gstin: profileGstin,
      termsAndConditions: profileTerms,
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onSaveSettings({
      organizationName: orgName,
      warehouseCode,
      defaultMinStock: Number(defaultMinStock) || 0,
      lowStockAlertPercent: Number(lowStockPercent) || 0,
    });
  };

  const handleSavePin = async (e: FormEvent) => {
    e.preventDefault();
    if (!pinScopeId) return;
    setPinError(null);
    setPinSuccess(null);

    if (hasPinConfigured) {
      const check = await verifyStoredPin(pinScopeId, currentPinInput);
      if (!check.ok) {
        setPinError(check.error ?? 'Current PIN is incorrect.');
        return;
      }
    }

    const formatErr = validatePinFormat(newPinInput);
    if (formatErr) {
      setPinError(formatErr);
      return;
    }
    if (newPinInput !== confirmPinInput) {
      setPinError('New PIN and Confirm PIN do not match.');
      return;
    }

    setPinBusy(true);
    try {
      await saveHashedPin(pinScopeId, newPinInput);
      setCurrentPinInput('');
      setNewPinInput('');
      setConfirmPinInput('');
      setPinSuccess('Session PIN saved securely using SHA-256 hashing.');
      onPinConfigChanged?.();
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Could not save session PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleRemovePin = async () => {
    if (!pinScopeId || !hasPinConfigured) return;
    setPinError(null);
    setPinSuccess(null);
    const check = await verifyStoredPin(pinScopeId, currentPinInput);
    if (!check.ok) {
      setPinError(check.error ?? 'Enter your current PIN to remove it.');
      return;
    }
    clearHashedPin(pinScopeId);
    setCurrentPinInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    setPinSuccess('Session PIN removed.');
    onPinConfigChanged?.();
  };

  return (
    <div className="w-full space-y-6">
      <div className="rs-reveal">
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('settingsTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('settingsSubtitle')}
        </p>
      </div>

      {/* Language & Theme */}
      <div className="rs-reveal rs-stagger-1 grid grid-cols-1 md:grid-cols-2 gap-5">
        <section className="rs-surface rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-display font-semibold">{t('languageSettingTitle')}</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {t('languageSettingDesc')}
            </p>
          </div>

          <div
            role="radiogroup"
            className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
          >
            <button
              type="button"
              onClick={() => onChangeLanguage('en')}
              className={`min-h-[40px] rounded-lg text-sm font-semibold transition-all duration-150 ease-out active:scale-[0.98] ${
                language === 'en'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t('languageEnglish')}
            </button>
            <button
              type="button"
              onClick={() => onChangeLanguage('hi')}
              className={`min-h-[40px] rounded-lg text-sm font-semibold transition-all duration-150 ease-out active:scale-[0.98] ${
                language === 'hi'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t('languageHindi')}
            </button>
          </div>
        </section>

        <section className="rs-surface rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-display font-semibold">{t('themeSettingTitle')}</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {t('themeSettingDesc')}
            </p>
          </div>

          <div
            role="radiogroup"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
          >
            {(
              [
                { id: 'light', label: t('themeLight'), icon: Sun },
                { id: 'dark', label: t('themeDark'), icon: Moon },
                { id: 'system', label: t('themeSystem'), icon: Monitor },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeTheme(opt.id)}
                  className={`min-h-[40px] px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all duration-150 ease-out active:scale-[0.98] ${
                    theme === opt.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* PWA Install & Offline Sync Panel */}
      <section className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-display font-semibold">{t('pwaCardTitle')}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('pwaCardDesc')}</p>
          <div className="flex items-center gap-3 text-xs pt-1">
            <span className="inline-flex items-center gap-1.5 font-medium">
              {isOnline ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {t('onlineLabel')}
                  </span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-amber-600" />
                  <span className="text-amber-700 dark:text-amber-400">
                    {t('offlineLabel')}
                  </span>
                </>
              )}
            </span>
            <span className="text-slate-400">·</span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {t('pendingSyncCount')}: {pendingCount}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {pendingCount > 0 && isOnline && (
            <button
              type="button"
              disabled={syncing}
              onClick={onSyncNow}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? t('syncing') : t('syncNow')}</span>
            </button>
          )}
          <PWAInstallButton t={t} />
        </div>
      </section>

      {/* Session Security & Quick-Lock PIN (Web Crypto SHA-256 + 15-min Auto-Lock) */}
      {pinScopeId && (
        <section className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <h2 className="text-base font-display font-semibold">
                  Session PIN &amp; Auto-Lock Security
                </h2>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                PINs are hashed with Web Crypto SHA-256 before saving (never stored in plain text).
                5 consecutive wrong attempts lock entry for 30 seconds, and 15 minutes of inactivity
                automatically switches the app to read-only mode.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                  hasPinConfigured
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/70'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {hasPinConfigured ? 'SHA-256 PIN Active' : 'No PIN Set'}
              </span>
              {onLockSessionNow && !isPinLocked && (
                <button
                  type="button"
                  onClick={onLockSessionNow}
                  className="rs-btn-secondary min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Lock Now</span>
                </button>
              )}
            </div>
          </div>

          {!isPinLocked ? (
            <form onSubmit={handleSavePin} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                {hasPinConfigured && (
                  <div>
                    <label className="block text-xs font-medium mb-1.5">Current PIN</label>
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      placeholder="••••"
                      value={currentPinInput}
                      onChange={(e) => setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono tracking-widest"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    {hasPinConfigured ? 'New PIN (4–8 digits)' : 'Set Workshop PIN (4–8 digits)'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={8}
                    placeholder="4–8 digits"
                    value={newPinInput}
                    onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono tracking-widest"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">Confirm PIN</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={8}
                    placeholder="Re-enter PIN"
                    value={confirmPinInput}
                    onChange={(e) => setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    className="rs-input w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-mono tracking-widest"
                  />
                </div>
              </div>

              {pinError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{pinError}</p>
              )}
              {pinSuccess && (
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  {pinSuccess}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={pinBusy || newPinInput.length < 4}
                  className="rs-btn-primary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  {pinBusy ? 'Hashing...' : hasPinConfigured ? 'Update PIN' : 'Save Hashed PIN'}
                </button>
                {hasPinConfigured && (
                  <button
                    type="button"
                    disabled={pinBusy || currentPinInput.length < 4}
                    onClick={() => void handleRemovePin()}
                    className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-xs font-medium text-red-700 dark:text-red-400 disabled:opacity-50"
                  >
                    Remove PIN
                  </button>
                )}
              </div>
            </form>
          ) : (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Session is currently locked in read-only mode. Unlock your session to change PIN settings.
            </p>
          )}
        </section>
      )}

      {/* Local Storage (IndexedDB) & Free-Tier Safety */}
      <section className="rs-reveal rs-stagger-2 rs-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <h2 className="text-base font-display font-semibold">
                Local Storage (IndexedDB) &amp; Free-Tier Safety
              </h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Bulk spare-parts inventory, rack mappings, and transaction logs are cached in
              IndexedDB rather than 5 MB LocalStorage. Zero external paid APIs, trackers, or
              third-party analytics scripts are bundled.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/70">
              <ShieldCheck className="w-3.5 h-3.5" />
              Zero Paid APIs &amp; Trackers
            </span>
            <button
              type="button"
              disabled={loadingStorage}
              onClick={() => void refreshStorageReport()}
              className="rs-btn-secondary min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStorage ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            {onClearLocalCache && (
              <button
                type="button"
                disabled={compactingCache}
                onClick={async () => {
                  setCompactingCache(true);
                  try {
                    await onClearLocalCache();
                    await refreshStorageReport();
                  } finally {
                    setCompactingCache(false);
                  }
                }}
                className="rs-btn-secondary min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{compactingCache ? 'Refreshing...' : 'Compact Cache'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Storage Quota & LocalStorage Safety Bars */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                IndexedDB Browser Quota
              </span>
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {storageReport?.browserUsageBytes !== null &&
                storageReport?.browserQuotaBytes !== null &&
                storageReport
                  ? `${formatBytes(storageReport.browserUsageBytes)} / ${formatBytes(storageReport.browserQuotaBytes)}`
                  : `${formatBytes(storageReport?.indexedDbBytes ?? 0)} cached`}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className="h-full rounded-full bg-blue-600 dark:bg-blue-500 transition-all duration-300"
                style={{
                  width: `${Math.max(
                    storageReport && storageReport.totalRecords > 0 ? 3 : 0,
                    Math.min(100, storageReport?.browserUsagePercent ?? 2)
                  )}%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Store IndexedDB data:{' '}
                <strong className="font-mono text-slate-700 dark:text-slate-200">
                  {formatBytes(storageReport?.indexedDbBytes ?? 0)}
                </strong>{' '}
                ({storageReport?.totalRecords ?? 0} records)
              </span>
              <span>
                {storageReport?.supported ? 'IndexedDB Active' : 'Unavailable'}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                LocalStorage Usage (Preferences Only)
              </span>
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {formatBytes(storageReport?.localStorageBytes ?? 0)} /{' '}
                {formatBytes(LOCAL_STORAGE_QUOTA_BYTES)}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  (storageReport?.localStoragePercentOf5MB ?? 0) > 70
                    ? 'bg-amber-500'
                    : 'bg-emerald-600 dark:bg-emerald-500'
                }`}
                style={{
                  width: `${Math.max(
                    (storageReport?.localStorageBytes ?? 0) > 0 ? 2 : 0,
                    Math.min(100, storageReport?.localStoragePercentOf5MB ?? 0)
                  )}%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Safe margin from 5 MB quota</span>
              <span className="font-mono tabular-nums">
                {(storageReport?.localStoragePercentOf5MB ?? 0).toFixed(1)}% used
              </span>
            </div>
          </div>
        </div>

        {/* Per-Collection IndexedDB Breakdown */}
        {storageReport && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {storageReport.collections.map((col) => (
              <div
                key={col.storeName}
                className="rounded-xl border border-slate-200/70 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 px-3 py-2.5"
              >
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {col.label}
                </p>
                <div className="mt-0.5 flex items-baseline justify-between gap-2">
                  <span className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {col.count.toLocaleString('en-IN')}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {formatBytes(col.bytes)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Data Privacy & Local-Only Notice */}
      <section className="rs-reveal rs-stagger-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            Data Privacy &amp; Local-Only Notice
          </h2>
        </div>

        <ul className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
          <li className="px-4 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Local-Only Storage:{' '}
            </span>
            All spare parts, rack mappings, estimates, and vehicle register entries are stored
            locally in this browser&apos;s IndexedDB/LocalStorage. No data is transmitted to or
            stored on any external cloud server.
          </li>
          <li className="px-4 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Dealership Best Practice:{' '}
            </span>
            Avoid storing sensitive customer personal information (such as personal phone numbers
            or IDs) in remarks or vehicle logs; record only vehicle registration numbers, part
            numbers, rack codes, and quantities.
          </li>
          <li className="px-4 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              User Responsibility:{' '}
            </span>
            Always export periodic JSON/Excel backups before clearing browser cache or switching
            devices.
          </li>
        </ul>
      </section>

      {/* Admin Warehouse Configuration */}
      {isAdminRole(user.role) && !isPinLocked && (
        <div className="rs-reveal rs-stagger-3 space-y-6">
          {/* Store Identity & Data Privacy / Opt-In Support Access */}
          <section className="rs-surface rounded-2xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                  <h2 className="text-base font-display font-semibold">{t('supportAccessTitle')}</h2>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t('supportAccessDesc')}
                </p>
              </div>
              <div className="shrink-0 text-right space-y-1">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-mono text-slate-700 dark:text-slate-300">
                  {user.organizationId}
                </span>
                {organization && (
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    {organization.status}
                  </p>
                )}
              </div>
            </div>

            {organization && !organization.isOwnerStore && onToggleSupportAccess && (
              <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                {(() => {
                  const expiresMs = organization.supportAccessExpiresAt
                    ? Date.parse(organization.supportAccessExpiresAt)
                    : 0;
                  const activeSupport =
                    organization.supportAccessGranted && expiresMs > Date.now();
                  return (
                    <>
                      <div className="flex items-center gap-2 text-xs">
                        <ShieldCheck
                          className={`w-4 h-4 shrink-0 ${
                            activeSupport
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        />
                        {activeSupport ? (
                          <span className="text-amber-800 dark:text-amber-300 font-medium">
                            {t('supportAccessActiveUntil')}{' '}
                            <span className="font-mono">
                              {new Date(expiresMs).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-600 dark:text-slate-400">
                            {t('supportAccessPrivate')}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void onToggleSupportAccess(!activeSupport)}
                        className={`min-h-[44px] px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-50 ${
                          activeSupport
                            ? 'bg-rose-600 hover:bg-rose-700 text-white'
                            : 'border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                        }`}
                      >
                        {activeSupport ? t('revokeSupportBtn') : t('grantSupportBtn')}
                      </button>
                    </>
                  );
                })()}
              </div>
            )}
          </section>

          {/* Company / Workshop Profile (One-Time Setup for Estimate PDFs) */}
          <section className="rs-surface rounded-2xl p-6 space-y-5">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <h2 className="text-base font-display font-semibold">
                  Company / Workshop Profile
                </h2>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Save your workshop details once. They automatically appear on every Estimate PDF and
                printout for your store without showing internal software or warehouse labels.
              </p>
            </div>

            <form onSubmit={handleProfileSubmit} className="space-y-4">
              {/* Logo Upload Row */}
              <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-24 h-16 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden shrink-0 p-1.5">
                    {profileLogo ? (
                      <img
                        src={profileLogo}
                        alt="Workshop logo preview"
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : (
                      <span className="text-[10px] font-medium text-slate-400 text-center leading-tight">
                        No Logo
                      </span>
                    )}
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Company / Workshop Logo
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      PNG or JPG (auto-sized for crisp A4 printing on the top-left of Estimates).
                    </p>
                    {logoError && (
                      <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                        {logoError}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleLogoFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={saving || uploadingLogo}
                    onClick={() => logoInputRef.current?.click()}
                    className="rs-btn-secondary min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>
                      {uploadingLogo
                        ? 'Processing...'
                        : profileLogo
                          ? 'Change Logo'
                          : 'Upload Logo'}
                    </span>
                  </button>
                  {profileLogo && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setProfileLogo('')}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/70 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    Company / Workshop Name
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    placeholder="e.g. Lata Motors Commercial Workshop"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    Contact Number
                  </label>
                  <input
                    type="text"
                    maxLength={30}
                    placeholder="e.g. +91 98765 43210"
                    value={profilePhone}
                    onChange={(e) => setProfilePhone(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    Complete Workshop Address
                  </label>
                  <textarea
                    rows={3}
                    maxLength={300}
                    placeholder="Shop / Plot No., Area, City, State, PIN Code"
                    value={profileAddress}
                    onChange={(e) => setProfileAddress(e.target.value)}
                    className="rs-input w-full px-3 py-2 rounded-xl text-sm resize-y"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    GSTIN (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={30}
                    placeholder="e.g. 23AABCU9603R1ZM"
                    value={profileGstin}
                    onChange={(e) => setProfileGstin(e.target.value.toUpperCase())}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Leave blank if your workshop is not GST-registered — GSTIN will be omitted cleanly
                    from PDFs.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">
                  Default Estimate Terms &amp; Conditions
                </label>
                <textarea
                  rows={4}
                  maxLength={1000}
                  placeholder="Enter one point per line (e.g. Estimate valid for 15 days. Prices subject to change at billing...)"
                  value={profileTerms}
                  onChange={(e) => setProfileTerms(e.target.value)}
                  className="rs-input w-full px-3 py-2 rounded-xl text-sm resize-y"
                />
              </div>

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={saving || uploadingLogo}
                  className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {saving ? t('saving') : 'Save Company Profile'}
                </button>
              </div>
            </form>
          </section>

          <section className="rs-surface rounded-2xl p-6 space-y-4">
            <h2 className="text-base font-display font-semibold">{t('warehouseSettingsTitle')}</h2>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    {t('orgNameLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    {t('warehouseCodeLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={40}
                    value={warehouseCode}
                    onChange={(e) => setWarehouseCode(e.target.value.toUpperCase())}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    {t('defaultMinStockLabel')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={defaultMinStock}
                    onChange={(e) => setDefaultMinStock(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">
                    {t('lowStockPercentLabel')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={lowStockPercent}
                    onChange={(e) => setLowStockPercent(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {saving ? t('saving') : t('saveSettingsBtn')}
                </button>
              </div>
            </form>
          </section>

          {/* Clear All Inventory Data */}
          <section className="bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/70 rounded-xl p-6 space-y-3">
            <h2 className="text-base font-display font-semibold text-rose-800 dark:text-rose-300">
              {t('clearInventoryData')}
            </h2>
            <p className="text-xs text-rose-700 dark:text-rose-400">
              {t('clearInventoryDataDesc')}
            </p>
            {confirmingReset ? (
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    setConfirmingReset(false);
                    await onClearInventoryData();
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold transition-colors duration-150 disabled:opacity-50"
                >
                  {saving ? t('saving') : 'Yes, Wipe All Data Now'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingReset(false)}
                  className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-slate-700 dark:text-slate-300 text-sm font-medium"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingReset(true)}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold transition-colors duration-150 disabled:opacity-50"
                >
                  {saving ? t('saving') : t('clearInventoryData')}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
