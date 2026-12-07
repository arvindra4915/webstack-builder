import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Lock, Monitor, Moon, RefreshCw, ShieldCheck, Sun, Wifi, WifiOff } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import type {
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
  onSaveSettings: (input: {
    organizationName: string;
    warehouseCode: string;
    defaultMinStock: number;
    lowStockAlertPercent: number;
  }) => Promise<void>;
  onToggleSupportAccess?: (grant: boolean) => Promise<void>;
  onClearInventoryData: () => Promise<void>;
}

export function SettingsView({
  t,
  user,
  organization = null,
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
  onSaveSettings,
  onToggleSupportAccess,
  onClearInventoryData,
}: SettingsViewProps) {
  const [orgName, setOrgName] = useState(settings?.organizationName ?? 'RackStock Store');
  const [warehouseCode, setWarehouseCode] = useState(settings?.warehouseCode ?? 'WH-01');
  const [defaultMinStock, setDefaultMinStock] = useState(
    String(settings?.defaultMinStock ?? 5)
  );
  const [lowStockPercent, setLowStockPercent] = useState(
    String(settings?.lowStockAlertPercent ?? 20)
  );
  const [confirmingReset, setConfirmingReset] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setOrgName(settings.organizationName);
    setWarehouseCode(settings.warehouseCode);
    setDefaultMinStock(String(settings.defaultMinStock));
    setLowStockPercent(String(settings.lowStockAlertPercent));
  }, [settings]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onSaveSettings({
      organizationName: orgName,
      warehouseCode,
      defaultMinStock: Number(defaultMinStock) || 0,
      lowStockAlertPercent: Number(lowStockPercent) || 0,
    });
  };

  return (
    <div className="space-y-6 max-w-4xl">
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
              className={`min-h-[40px] rounded-lg text-sm font-semibold transition-all duration-200 ${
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
              className={`min-h-[40px] rounded-lg text-sm font-semibold transition-all duration-200 ${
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
                  className={`min-h-[40px] px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all duration-200 ${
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

      {/* Admin Warehouse Configuration */}
      {isAdminRole(user.role) && (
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
                        className={`min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all active:scale-[0.985] disabled:opacity-50 ${
                          activeSupport
                            ? 'bg-gradient-to-b from-red-600 to-red-700 hover:from-red-500 hover:to-red-700 text-white shadow-sm'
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
          <section className="bg-red-50/60 dark:bg-red-950/20 border border-red-200/80 dark:border-red-900/60 rounded-2xl p-6 space-y-3">
            <h2 className="text-base font-display font-semibold text-red-800 dark:text-red-300">
              {t('clearInventoryData')}
            </h2>
            <p className="text-xs text-red-600 dark:text-red-400">
              {t('clearInventoryDataDesc')}
            </p>
            {confirmingReset ? (
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    setConfirmingReset(false);
                    await onClearInventoryData();
                  }}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-b from-red-600 to-red-700 hover:from-red-500 hover:to-red-700 text-white text-sm font-bold shadow-md transition-all active:scale-[0.985] disabled:opacity-50"
                >
                  {saving ? t('saving') : '⚠️ Yes, Wipe All Data Now'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingReset(false)}
                  className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-slate-700 dark:text-slate-300 text-sm font-medium"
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
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-b from-red-600 to-red-700 hover:from-red-500 hover:to-red-700 text-white text-sm font-semibold shadow-sm transition-all active:scale-[0.985] disabled:opacity-50"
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
