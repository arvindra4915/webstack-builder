import { useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  BarChart3,
  Bell,
  ClipboardCheck,
  ClipboardList,
  Clock,
  DatabaseBackup,
  ExternalLink,
  FileSpreadsheet,
  History,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Package,
  RefreshCw,
  Settings,
  ShieldCheck,
  Truck,
  Unlock,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { FIRESTORE_PRICING_URL, FIRESTORE_UPGRADE_URL } from '../lib/firebase.ts';
import type { TranslationKey } from '../i18n/translations.ts';
import type { BackupTrackerState } from '../lib/backupTracker.ts';
import { formatRelativeBackupTime } from '../lib/backupTracker.ts';
import {
  isAdminRole,
  isPlatformOwnerRole,
  isStoreOperatorRole,
} from '../lib/inventoryService.ts';
import type { Language, NavSection, UserProfile, UserRole } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { NotificationCenter } from './NotificationCenter.tsx';

interface AppShellProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  user: UserProfile;
  organizationName: string;
  isOnline: boolean;
  pendingCount: number;
  pendingApprovalsCount?: number;
  pendingStoresCount?: number;
  lowStockCount?: number;
  lowLubricantCount?: number;
  deadStockCount?: number;
  syncing: boolean;
  onSyncNow: () => void;
  onOpenScanner: () => void;
  onSignOut: () => void;
  backupStatus?: BackupTrackerState;
  isPinLocked?: boolean;
  onLockSession?: () => void;
  onOpenUnlockModal?: () => void;
  pwaUpdateAvailable?: boolean;
  onApplyPwaUpdate?: () => void;
  onDismissPwaUpdate?: () => void;
  quotaExceeded?: boolean;
  onDismissQuotaNotice?: () => void;
  children: ReactNode;
}

interface NavItemDef {
  id: NavSection;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  group: 'platform' | 'core' | 'tools' | 'admin';
  access?: 'platform_owner' | 'store_admin';
}

const ALL_NAV_ITEMS: NavItemDef[] = [
  {
    id: 'platform',
    labelKey: 'navPlatform',
    icon: ShieldCheck,
    group: 'platform',
    access: 'platform_owner',
  },
  { id: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard, group: 'core' },
  { id: 'inventory', labelKey: 'navInventory', icon: Package, group: 'core' },
  { id: 'operations', labelKey: 'navOperations', icon: ArrowLeftRight, group: 'core' },
  { id: 'vehicleRegister', labelKey: 'navVehicleRegister', icon: Truck, group: 'core' },
  { id: 'reorderPo', labelKey: 'navReorderPo', icon: ClipboardList, group: 'core' },
  { id: 'fsnAgeing', labelKey: 'navFsnAgeing', icon: Clock, group: 'core' },
  { id: 'audit', labelKey: 'navAuditTasks', icon: ClipboardCheck, group: 'core' },
  { id: 'movements', labelKey: 'navMovements', icon: History, group: 'tools' },
  { id: 'reports', labelKey: 'navReports', icon: BarChart3, group: 'tools' },
  { id: 'excel', labelKey: 'navExcel', icon: FileSpreadsheet, group: 'tools' },
  { id: 'users', labelKey: 'navUsers', icon: Users, group: 'admin', access: 'store_admin' },
  {
    id: 'backup',
    labelKey: 'navBackup',
    icon: DatabaseBackup,
    group: 'admin',
    access: 'store_admin',
  },
  { id: 'settings', labelKey: 'navSettings', icon: Settings, group: 'admin' },
];

function roleLabel(role: UserRole, t: (key: TranslationKey) => string): string {
  if (role === 'PLATFORM_OWNER') return t('rolePlatformOwner');
  if (role === 'STORE_ADMIN') return t('roleStoreAdmin');
  if (role === 'STORE_MANAGER') return t('roleStoreManager');
  return t('roleStoreStaff');
}

export function AppShell({
  t,
  language = 'en',
  activeSection,
  onSelectSection,
  user,
  organizationName,
  isOnline,
  pendingCount,
  pendingApprovalsCount = 0,
  pendingStoresCount = 0,
  lowStockCount = 0,
  lowLubricantCount = 0,
  deadStockCount = 0,
  syncing,
  onSyncNow,
  onOpenScanner: _onOpenScanner,
  onSignOut,
  backupStatus,
  isPinLocked = false,
  onLockSession,
  onOpenUnlockModal,
  pwaUpdateAvailable = false,
  onApplyPwaUpdate,
  onDismissPwaUpdate,
  quotaExceeded = false,
  onDismissQuotaNotice,
  children,
}: AppShellProps) {
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [backupBannerDismissed, setBackupBannerDismissed] = useState(false);

  const visibleNav = ALL_NAV_ITEMS.filter((item) => {
    if (!item.access) return true;
    if (item.access === 'platform_owner') return isPlatformOwnerRole(user.role);
    if (item.access === 'store_admin') return isAdminRole(user.role);
    return true;
  });

  const activeNavDef =
    ALL_NAV_ITEMS.find((n) => n.id === activeSection) ?? ALL_NAV_ITEMS[1];

  const groups: Array<{
    id: 'platform' | 'core' | 'tools' | 'admin';
    titleKey: TranslationKey;
  }> = [
    { id: 'platform', titleKey: 'navGroupPlatform' },
    { id: 'core', titleKey: 'navGroupCore' },
    { id: 'tools', titleKey: 'navGroupTools' },
    { id: 'admin', titleKey: 'navGroupAdmin' },
  ];

  const getSectionHref = (section: NavSection): string => {
    if (typeof window === 'undefined') return `#${section}`;
    try {
      const url = new URL(window.location.href);
      url.hash = `#${section}`;
      return url.toString();
    } catch {
      return `#${section}`;
    }
  };

  const handleNavLinkClick = (
    e: ReactMouseEvent<HTMLAnchorElement>,
    section: NavSection,
    closeMobileMore = false
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onSelectSection(section);
    if (closeMobileMore) {
      setMobileMoreOpen(false);
    }
  };

  const userInitials = (user.displayName || 'U')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="min-h-screen flex flex-col lg:flex-row rs-canvas-bg text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      {desktopSidebarOpen && (
        <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 print:hidden">
          {/* Brand Wordmark */}
          <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="w-8 h-8 rounded-lg rs-btn-primary text-white flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" aria-hidden="true" />
            </div>
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate text-left hover:text-blue-700 dark:hover:text-blue-400 transition-colors duration-150"
            >
              {t('appName')}
            </button>
          </div>

          {/* Navigation Groups */}
          <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
            {groups.map((grp) => {
              const items = visibleNav.filter((n) => n.group === grp.id);
              if (items.length === 0) return null;
              return (
                <div key={grp.id}>
                  <p className="px-3 mb-1.5 text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500">
                    {t(grp.titleKey)}
                  </p>
                  <nav className="space-y-1">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const active = activeSection === item.id;
                      return (
                        <div key={item.id} className="flex items-center gap-1 w-full">
                          <a
                            href={getSectionHref(item.id)}
                            onClick={(e) => handleNavLinkClick(e, item.id)}
                            className={`flex-1 min-h-[40px] px-3 py-2 rounded-lg flex items-center gap-3 text-sm font-medium transition-all duration-150 ease-out active:scale-[0.985] whitespace-nowrap border ${
                              active
                                ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
                                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800/70'
                            }`}
                          >
                            <Icon
                              className={`w-4 h-4 shrink-0 ${
                                active ? 'text-blue-700 dark:text-blue-400' : ''
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate flex-1 text-left">
                              {t(item.labelKey)}
                            </span>
                            {item.id === 'platform' && pendingStoresCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[11px] font-mono tabular-nums font-semibold shrink-0">
                                {pendingStoresCount}
                              </span>
                            )}
                            {item.id === 'users' && pendingApprovalsCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[11px] font-mono tabular-nums font-semibold shrink-0">
                                {pendingApprovalsCount}
                              </span>
                            )}
                            {item.id === 'reorderPo' && lowStockCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[11px] font-mono tabular-nums font-semibold shrink-0">
                                {lowStockCount}
                              </span>
                            )}
                            {item.id === 'inventory' && lowLubricantCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[11px] font-mono tabular-nums font-semibold shrink-0">
                                {lowLubricantCount}
                              </span>
                            )}
                            {item.id === 'fsnAgeing' && deadStockCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[11px] font-mono tabular-nums font-semibold shrink-0">
                                {deadStockCount}
                              </span>
                            )}
                          </a>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const targetUrl = `${window.location.origin}${window.location.pathname}#${item.id}`;
                              window.open(targetUrl, '_blank');
                            }}
                            title="Open in new tab"
                            aria-label="Open in new tab"
                            className="p-2 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors shrink-0"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </nav>
                </div>
              );
            })}

            {/* Offline & Sync Status Card (real live connectivity) */}
            <div className="px-1 space-y-2">
              <div className="px-3 py-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    {isOnline ? (
                      <>
                        <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {t('onlineLabel')}
                        </span>
                      </>
                    ) : (
                      <>
                        <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        <span className="text-amber-700 dark:text-amber-400">
                          {t('offlineLabel')}
                        </span>
                      </>
                    )}
                  </span>
                  {pendingCount > 0 && (
                    <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400 font-medium">
                      {t('pendingSyncCount')}: {pendingCount}
                    </span>
                  )}
                </div>

                {pendingCount > 0 && isOnline && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={onSyncNow}
                    className="rs-btn-primary w-full min-h-[32px] px-2.5 py-1 rounded-lg text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    <span>{syncing ? t('syncing') : t('syncNow')}</span>
                  </button>
                )}

                {backupStatus && (
                  <button
                    type="button"
                    onClick={() =>
                      onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel')
                    }
                    className="w-full pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
                    title={t('viewBackupStatus')}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          backupStatus.hasUnsavedChanges
                            ? 'bg-amber-500'
                            : backupStatus.lastBackupAt
                              ? 'bg-emerald-500'
                              : 'bg-slate-400'
                        }`}
                      />
                      <span className="truncate">
                        {t('lastBackupLabel')}{' '}
                        {formatRelativeBackupTime(backupStatus.lastBackupAt, language)}
                      </span>
                    </span>
                  </button>
                )}
              </div>

              <PWAInstallButton t={t} compact />
            </div>
          </div>

          {/* User Footer */}
          <div className="p-3.5 border-t border-slate-200/75 dark:border-slate-800/80 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                aria-hidden="true"
                className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-xs font-display font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0"
              >
                {userInitials}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                  {user.displayName}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {roleLabel(user.role, t)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              aria-label={t('signOut')}
              title={t('signOut')}
              className="rs-btn-secondary min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:text-rose-700 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Mobile Sticky Header (48px) */}
        <header className="lg:hidden sticky top-0 z-30 h-12 px-3 sm:px-5 flex items-center justify-between gap-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            {activeSection !== 'dashboard' && (
              <button
                type="button"
                onClick={() => onSelectSection('dashboard')}
                className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-700 dark:text-slate-300 shrink-0"
                title={t('navDashboard')}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {t(activeNavDef.labelKey)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <NotificationCenter
              t={t}
              user={user}
              pendingStoresCount={pendingStoresCount}
              pendingApprovalsCount={pendingApprovalsCount}
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />
            {!isOnline && (
              <span
                className="text-xs font-medium text-amber-700 dark:text-amber-400 inline-flex items-center gap-1 mr-1"
                title={t('offlineLabel')}
              >
                <WifiOff className="w-3.5 h-3.5" />
                <span>{t('offlineLabel')}</span>
              </span>
            )}
          </div>
        </header>

        {/* Desktop Contextual Top Bar */}
        <header className="hidden lg:flex h-16 px-3 sm:px-5 items-center justify-between gap-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-20 print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((prev) => !prev)}
              aria-label={t('toggleSidebar')}
              className="rs-btn-secondary w-10 h-10 rounded-lg flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 shrink-0"
              title={t('toggleSidebar')}
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
              <button
                type="button"
                onClick={() => onSelectSection('dashboard')}
                className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 whitespace-nowrap shrink-0 transition-colors"
              >
                {organizationName || t('appName')}
              </button>
              {user.organizationId && (
                <span className="text-xs font-mono text-slate-400 dark:text-slate-500 shrink-0">
                  · {user.organizationId}
                </span>
              )}
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {t(activeNavDef.labelKey)}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isPlatformOwnerRole(user.role) && pendingStoresCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectSection('platform')}
                className="rs-btn-secondary min-h-[38px] px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/70 dark:hover:bg-amber-900/70 border border-amber-300/80 dark:border-amber-800 text-amber-950 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>
                  {pendingStoresCount} {t('pendingStoresAlert')}
                </span>
              </button>
            )}

            {pendingApprovalsCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectSection('users')}
                className="rs-btn-secondary min-h-[38px] px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/70 dark:hover:bg-amber-900/70 border border-amber-300/80 dark:border-amber-800 text-amber-950 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Bell className="w-4 h-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>
                  {pendingApprovalsCount} {t('pendingApprovalsAlert')}
                </span>
              </button>
            )}

            {backupStatus && (
              <button
                type="button"
                onClick={() => onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel')}
                className="rs-btn-secondary min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                title={
                  backupStatus.lastBackupAt
                    ? `${t('lastBackupPrefix')} ${new Date(backupStatus.lastBackupAt).toLocaleString(
                        language === 'hi' ? 'hi-IN' : undefined
                      )}`
                    : t('noBackupDownloaded')
                }
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    backupStatus.hasUnsavedChanges
                      ? 'bg-amber-500'
                      : backupStatus.lastBackupAt
                        ? 'bg-emerald-500'
                        : 'bg-slate-400'
                  }`}
                />
                <span>
                  {t('backupShortPrefix')}{' '}
                  {formatRelativeBackupTime(backupStatus.lastBackupAt, language)}
                </span>
              </button>
            )}

            {isPinLocked ? (
              onOpenUnlockModal && (
                <button
                  type="button"
                  onClick={onOpenUnlockModal}
                  className="rs-btn-primary min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('unlockBtn')}</span>
                </button>
              )
            ) : (
              onLockSession && (
                <button
                  type="button"
                  onClick={onLockSession}
                  aria-label={t('lockSession')}
                  title={t('lockSessionReadOnly')}
                  className="rs-btn-secondary w-9 h-9 rounded-xl flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 shrink-0"
                >
                  <Lock className="w-4 h-4" />
                </button>
              )
            )}

            {isStoreOperatorRole(user.role) && !isPinLocked && (
              <button
                type="button"
                onClick={() => onSelectSection('operations')}
                className="rs-btn-primary min-h-[38px] px-4 py-2 rounded-xl text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
                <span>{t('navOperations')}</span>
              </button>
            )}

            <NotificationCenter
              t={t}
              user={user}
              pendingStoresCount={pendingStoresCount}
              pendingApprovalsCount={pendingApprovalsCount}
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />
          </div>
        </header>

        {/* Non-destructive PWA Update Prompt Banner (RS-11) */}
        {pwaUpdateAvailable && (
          <div className="bg-blue-50/95 dark:bg-blue-950/60 border-b border-blue-200/80 dark:border-blue-900 px-3 sm:px-5 py-2.5 text-xs text-blue-950 dark:text-blue-100 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <span className="inline-flex items-center gap-2 font-medium">
              <RefreshCw className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>A newer version of RackStock is ready. Save any open form before reloading.</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {onApplyPwaUpdate && (
                <button
                  type="button"
                  onClick={onApplyPwaUpdate}
                  className="px-3 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                >
                  Reload Now
                </button>
              )}
              {onDismissPwaUpdate && (
                <button
                  type="button"
                  onClick={onDismissPwaUpdate}
                  className="px-2.5 py-1 rounded-lg border border-blue-300/80 dark:border-blue-800 hover:bg-blue-100/70 dark:hover:bg-blue-900/40 text-xs font-medium transition-colors"
                >
                  Later
                </button>
              )}
            </div>
          </div>
        )}

        {/* Live Offline Banner */}
        {!isOnline && (
          <div className="bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200/80 dark:border-amber-900 px-3 sm:px-5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 print:hidden">
            <span>{t('offlineBanner')}</span>
            {pendingCount > 0 && (
              <span className="font-mono tabular-nums font-medium whitespace-nowrap shrink-0">
                {t('pendingSyncCount')}: {pendingCount}
              </span>
            )}
          </div>
        )}

        {/* Firestore Daily Free Quota Exceeded Banner (Non-Blocking Cached Mode) */}
        {quotaExceeded && (
          <div className="bg-rose-50/95 dark:bg-rose-950/50 border-b border-rose-200/80 dark:border-rose-900 px-3 sm:px-5 py-2.5 text-xs text-rose-950 dark:text-rose-100 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {language === 'hi'
                  ? 'Firestore की दैनिक फ्री-टियर सीमा (50,000 रीड/दिन) आज के लिए पूरी हो गई है। अभी स्थानीय कैश से डेटा दिखाया जा रहा है। कोटा Midnight Pacific (~दोपहर 12:30–1:30 IST) पर अपने आप रीसेट होगा।'
                  : 'Firestore daily free-tier read quota (50,000 reads/day) has been reached. Showing locally cached data; quota resets daily at Midnight Pacific.'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={FIRESTORE_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-semibold transition-colors inline-flex items-center gap-1"
              >
                <span>{language === 'hi' ? 'डेटाबेस देखें / अपग्रेड' : 'Database / Upgrade'}</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
              <a
                href={FIRESTORE_PRICING_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800 hover:bg-rose-100/70 dark:hover:bg-rose-900/40 font-medium transition-colors"
              >
                {language === 'hi' ? 'कोटा नियम' : 'Quota Info'}
              </a>
              {onDismissQuotaNotice && (
                <button
                  type="button"
                  onClick={onDismissQuotaNotice}
                  aria-label={t('close')}
                  className="p-1 rounded-md text-rose-700 dark:text-rose-300 hover:bg-rose-200/50 dark:hover:bg-rose-900/40"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Session Locked (Read-Only) Banner */}
        {isPinLocked && (
          <div className="bg-blue-50/95 dark:bg-blue-950/60 border-b border-blue-200/80 dark:border-blue-900 px-3 sm:px-5 py-2.5 text-xs text-blue-950 dark:text-blue-200 flex items-center justify-between gap-3 print:hidden">
            <span className="inline-flex items-center gap-2 font-medium">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{t('sessionLockedBanner')}</span>
            </span>
            {onOpenUnlockModal && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                className="px-3 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-all duration-150 ease-out active:scale-[0.985]"
              >
                {t('unlockBtn')}
              </button>
            )}
          </div>
        )}

        {/* Non-intrusive Unsaved Changes Backup Reminder Banner */}
        {backupStatus?.hasUnsavedChanges && !backupBannerDismissed && !isPinLocked && (
          <div className="bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200/70 dark:border-amber-900/60 px-3 sm:px-5 py-2 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <DatabaseBackup className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>
                {t('backupBannerPrefix')} ({formatRelativeBackupTime(backupStatus.lastBackupAt, language)}).
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isAdminRole(user.role) && (
                <button
                  type="button"
                  onClick={() => onSelectSection('backup')}
                  className="px-2.5 py-1 rounded-lg bg-amber-600/15 hover:bg-amber-600/25 text-amber-950 dark:text-amber-100 font-semibold transition-colors"
                >
                  {t('jsonBackupBtn')}
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelectSection('excel')}
                className="px-2.5 py-1 rounded-lg border border-amber-300/80 dark:border-amber-800 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 font-medium transition-colors"
              >
                {t('excelExportBtn')}
              </button>
              <button
                type="button"
                onClick={() => setBackupBannerDismissed(true)}
                aria-label={t('dismissBackupReminder')}
                className="p-1 rounded-md text-amber-700 dark:text-amber-400 hover:bg-amber-200/50 dark:hover:bg-amber-900/40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Store Staff Read-Only Notice */}
        {user.role === 'STORE_STAFF' && !isPinLocked && (
          <div className="bg-slate-100/80 dark:bg-slate-900/80 border-b border-slate-200/80 dark:border-slate-800 px-3 sm:px-5 py-2 text-xs text-slate-600 dark:text-slate-400 print:hidden">
            {t('readOnlyBanner')}
          </div>
        )}

        {/* Content Viewport */}
        <main className="flex-1 w-full px-3 sm:px-5 py-6 lg:py-8 pb-24 lg:pb-10 print:p-0">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation (56px, 4 destinations) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 pb-safe print:hidden"
      >
        <div className="grid grid-cols-5 h-14">
          {(
            [
              { id: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard },
              { id: 'inventory', labelKey: 'navInventory', icon: Package },
              { id: 'operations', labelKey: 'navOperations', icon: ArrowLeftRight },
              { id: 'vehicleRegister', labelKey: 'navVehicleRegister', icon: Truck },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeSection === tab.id && !mobileMoreOpen;
            return (
              <a
                key={tab.id}
                href={getSectionHref(tab.id)}
                onClick={(e) => handleNavLinkClick(e, tab.id, true)}
                className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-all duration-150 ease-out active:scale-95 no-underline ${
                  active
                    ? 'text-blue-700 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="rs-mobile-nav-indicator"
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="pointer-events-none absolute top-0 left-3 right-3 h-0.5 bg-blue-700 dark:bg-blue-400 rounded-full"
                  />
                )}
                <span className="pointer-events-none relative inline-flex">
                  <Icon className="w-5 h-5" aria-hidden="true" />
                  {tab.id === 'inventory' && lowLubricantCount > 0 && (
                    <span className="absolute -top-1 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-600 text-white text-[9px] font-mono font-bold flex items-center justify-center tabular-nums">
                      {lowLubricantCount}
                    </span>
                  )}
                </span>
                <span className="pointer-events-none text-[10px] font-medium truncate max-w-full px-0.5">
                  {t(tab.labelKey)}
                </span>
              </a>
            );
          })}

          <button
            type="button"
            onClick={() => setMobileMoreOpen((prev) => !prev)}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-all duration-150 ease-out active:scale-95 ${
              mobileMoreOpen ||
              !['dashboard', 'inventory', 'operations', 'vehicleRegister'].includes(activeSection)
                ? 'text-blue-700 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {(mobileMoreOpen ||
              !['dashboard', 'inventory', 'operations', 'vehicleRegister'].includes(
                activeSection
              )) && (
              <motion.span
                layoutId="rs-mobile-nav-indicator"
                transition={{ duration: 0.15, ease: 'easeOut' }}
                className="absolute top-0 left-3 right-3 h-0.5 bg-blue-700 dark:bg-blue-400 rounded-full"
              />
            )}
            <Menu className="w-5 h-5" aria-hidden="true" />
            <span className="text-[10px] font-medium">{t('navMore')}</span>
          </button>
        </div>
      </nav>

      {/* Mobile More Bottom Sheet */}
      <AnimatePresence>
        {mobileMoreOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/50"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMobileMoreOpen(false);
            }}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.15, ease: RS_EASE }}
              className="w-full bg-white dark:bg-slate-900 rounded-t-2xl border-t border-slate-200 dark:border-slate-800 max-h-[82vh] flex flex-col"
            >
              <div className="pt-3 pb-1 flex justify-center">
                <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
              </div>

              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    aria-hidden="true"
                    className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-display font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0"
                  >
                    {userInitials}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {user.displayName}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {roleLabel(user.role, t)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMoreOpen(false)}
                  aria-label={t('close')}
                  className="min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors duration-150"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="overflow-y-auto p-4 space-y-1.5 pb-safe">
                {visibleNav
                  .filter(
                    (n) =>
                      !['dashboard', 'inventory', 'operations', 'vehicleRegister'].includes(n.id)
                  )
                  .map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <a
                        key={item.id}
                        href={getSectionHref(item.id)}
                        onClick={(e) => handleNavLinkClick(e, item.id, true)}
                        className={`w-full min-h-[46px] px-4 py-2.5 rounded-xl flex items-center gap-3 text-sm font-medium transition-colors active:scale-[0.99] no-underline ${
                          active
                            ? 'bg-blue-600/10 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300 border border-blue-600/15 dark:border-blue-400/20'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Icon className="pointer-events-none w-5 h-5 shrink-0" aria-hidden="true" />
                        <span className="pointer-events-none flex-1 text-left">{t(item.labelKey)}</span>
                        {item.id === 'platform' && pendingStoresCount > 0 && (
                          <span className="pointer-events-none px-2 py-0.5 rounded-md bg-amber-600 text-white text-xs font-mono tabular-nums font-bold">
                            {pendingStoresCount}
                          </span>
                        )}
                        {item.id === 'users' && pendingApprovalsCount > 0 && (
                          <span className="pointer-events-none px-2 py-0.5 rounded-md bg-amber-600 text-white text-xs font-mono tabular-nums font-bold">
                            {pendingApprovalsCount}
                          </span>
                        )}
                        {item.id === 'reorderPo' && lowStockCount > 0 && (
                          <span className="pointer-events-none px-2 py-0.5 rounded-md bg-amber-600 text-white text-xs font-mono tabular-nums font-bold">
                            {lowStockCount}
                          </span>
                        )}

                        {item.id === 'fsnAgeing' && deadStockCount > 0 && (
                          <span className="pointer-events-none px-2 py-0.5 rounded-md bg-rose-600 text-white text-xs font-mono tabular-nums font-bold">
                            {deadStockCount}
                          </span>
                        )}
                      </a>
                    );
                  })}

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
                  {pendingCount > 0 && isOnline && (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => {
                        onSyncNow();
                        setMobileMoreOpen(false);
                      }}
                      className="rs-btn-primary w-full min-h-[44px] px-4 py-2.5 rounded-xl text-white text-sm font-medium inline-flex items-center justify-center gap-2"
                    >
                      <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                      <span>
                        {t('syncNow')} ({pendingCount})
                      </span>
                    </button>
                  )}

                  <PWAInstallButton t={t} compact />

                  <button
                    type="button"
                    onClick={onSignOut}
                    className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center justify-center gap-2"
                  >
                    <LogOut className="w-4 h-4" aria-hidden="true" />
                    <span>{t('signOut')}</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
