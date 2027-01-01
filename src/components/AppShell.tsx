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
  Rows3,
  Search,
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
import { formatBadgeCount } from '../lib/sortUtils.ts';
import {
  isAdminRole,
  isPlatformOwnerRole,
} from '../lib/inventoryService.ts';
import type { Language, NavSection, UserProfile, UserRole } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { NotificationCenter } from './NotificationCenter.tsx';
import { AdsterraBanner } from './AdsterraBanner.tsx';

interface AppShellProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  user: UserProfile;
  organizationName: string;
  organizationLogoUrl?: string;
  onOpenCommandPalette?: () => void;
  tableDensity?: 'comfortable' | 'compact';
  onToggleTableDensity?: () => void;
  isOnline: boolean;
  pendingCount: number;
  pendingApprovalsCount?: number;
  pendingAdjustmentRequestsCount?: number;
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
  {
    id: 'adjustmentRequests',
    labelKey: 'navAdjustmentRequests',
    icon: ClipboardCheck,
    group: 'core',
  },
  { id: 'vehicleRegister', labelKey: 'navVehicleRegister', icon: Truck, group: 'core' },
  { id: 'reorderPo', labelKey: 'navReorderPo', icon: ClipboardList, group: 'core' },
  { id: 'fsnAgeing', labelKey: 'navFsnAgeing', icon: Clock, group: 'core' },
  { id: 'audit', labelKey: 'navAuditTasks', icon: ClipboardCheck, group: 'core' },
  { id: 'movements', labelKey: 'navMovements', icon: History, group: 'tools' },
  { id: 'reports', labelKey: 'navReports', icon: BarChart3, group: 'tools' },
  { id: 'excel', labelKey: 'navExcel', icon: FileSpreadsheet, group: 'tools' },
  {
    id: 'operations',
    labelKey: 'navOperations',
    icon: ArrowLeftRight,
    group: 'admin',
    access: 'store_admin',
  },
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

const MOBILE_PRIMARY_IDS: NavSection[] = [
  'dashboard',
  'inventory',
  'reorderPo',
  'vehicleRegister',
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
  organizationLogoUrl,
  onOpenCommandPalette,
  tableDensity = 'comfortable',
  onToggleTableDensity,
  isOnline,
  pendingCount,
  pendingApprovalsCount = 0,
  pendingAdjustmentRequestsCount = 0,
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

  const getItemBadge = (id: NavSection): { count: number; danger?: boolean } | null => {
    if (id === 'platform' && pendingStoresCount > 0) return { count: pendingStoresCount };
    if (id === 'users' && pendingApprovalsCount > 0) return { count: pendingApprovalsCount };
    if (id === 'adjustmentRequests' && isAdminRole(user.role) && pendingAdjustmentRequestsCount > 0) {
      return { count: pendingAdjustmentRequestsCount };
    }
    if (id === 'reorderPo' && lowStockCount > 0) return { count: lowStockCount };
    if (id === 'inventory' && lowLubricantCount > 0) return { count: lowLubricantCount };
    if (id === 'fsnAgeing' && deadStockCount > 0) return { count: deadStockCount, danger: true };
    return null;
  };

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
    <div className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip flex flex-col lg:flex-row rs-canvas-bg text-slate-900 dark:text-slate-100">
      {/* Desktop Left Sidebar — Option 2 OEM DMS steel-blue styling */}
      {desktopSidebarOpen && (
        <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-white dark:bg-[#111827] border-r border-slate-300 dark:border-slate-800 print:hidden">
          {/* Brand Wordmark & Uploaded Workshop Logo */}
          <div className="h-14 px-4 flex items-center gap-2.5 border-b border-slate-300 dark:border-slate-800 shrink-0">
            {organizationLogoUrl ? (
              <img
                src={organizationLogoUrl}
                alt=""
                className="w-7 h-7 rounded object-contain bg-white border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-7 h-7 rounded bg-blue-700 dark:bg-blue-600 text-white flex items-center justify-center shrink-0">
                <Layers className="w-4 h-4" aria-hidden="true" />
              </div>
            )}
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate text-left hover:text-blue-700 dark:hover:text-blue-400 transition-colors"
            >
              {organizationName || t('appName')}
            </button>
          </div>

          {/* Navigation Groups */}
          <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
            {groups.map((grp) => {
              const items = visibleNav.filter((n) => n.group === grp.id);
              if (items.length === 0) return null;
              return (
                <div key={grp.id}>
                  <p className="px-2.5 mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {t(grp.titleKey)}
                  </p>
                  <nav className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const active = activeSection === item.id;
                      const badge = getItemBadge(item.id);
                      return (
                        <a
                          key={item.id}
                          href={getSectionHref(item.id)}
                          onClick={(e) => handleNavLinkClick(e, item.id)}
                          className={`relative w-full min-h-[36px] px-2.5 py-1.5 rounded-md flex items-center gap-2.5 text-[13px] transition-colors whitespace-nowrap no-underline ${
                            active
                              ? 'text-blue-700 dark:text-blue-300 font-semibold'
                              : 'text-slate-700 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-slate-100 dark:hover:bg-slate-800/70 font-medium'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="rs-sidebar-active"
                              transition={{ duration: 0.18, ease: 'easeOut' }}
                              className="absolute inset-0 rounded-md bg-blue-50 dark:bg-blue-950/60 border-l-2 border-blue-700 dark:border-blue-400 -z-0"
                            />
                          )}
                          <Icon
                            className={`relative z-10 w-4 h-4 shrink-0 ${
                              active ? 'text-blue-700 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="relative z-10 truncate flex-1 text-left">
                            {t(item.labelKey)}
                          </span>
                          {badge && (
                            <span
                              title={String(badge.count)}
                              className={`relative z-10 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums font-bold leading-none shrink-0 ${
                                badge.danger
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-amber-600 text-white'
                              }`}
                            >
                              {formatBadgeCount(badge.count)}
                            </span>
                          )}
                        </a>
                      );
                    })}
                  </nav>
                </div>
              );
            })}

            {/* Connectivity & Sync Status */}
            <div className="px-1 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="px-2.5 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-xs space-y-1.5">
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
                    <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400 font-semibold">
                      {pendingCount}
                    </span>
                  )}
                </div>

                {pendingCount > 0 && isOnline && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={onSyncNow}
                    className="rs-btn-primary w-full h-7 px-2 rounded-md text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
                    <span>{syncing ? t('syncing') : t('syncNow')}</span>
                  </button>
                )}

                {backupStatus && (
                  <button
                    type="button"
                    onClick={() =>
                      onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel')
                    }
                    className="w-full pt-1.5 border-t border-slate-200 dark:border-slate-800 flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
                    title={t('viewBackupStatus')}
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
                    <span className="truncate">
                      {t('lastBackupLabel')}{' '}
                      {formatRelativeBackupTime(backupStatus.lastBackupAt, language)}
                    </span>
                  </button>
                )}
              </div>

              <PWAInstallButton t={t} compact />
            </div>
          </div>

          {/* User Footer */}
          <div className="p-3 border-t border-slate-300 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div
                aria-hidden="true"
                className="w-8 h-8 rounded bg-blue-700/10 dark:bg-blue-500/20 text-xs font-display font-bold text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0"
              >
                {userInitials}
              </div>
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {user.displayName}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {roleLabel(user.role, t)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              aria-label={t('signOut')}
              title={t('signOut')}
              className="rs-btn-secondary h-8 w-8 rounded-md flex items-center justify-center text-slate-500 hover:text-rose-700 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col">
        {/* Compact Mobile Sticky Header (48px) */}
        <header className="lg:hidden rs-navbar sticky top-0 z-30 w-full max-w-full h-12 px-3 sm:px-5 gap-3 bg-white dark:bg-[#111827] border-b border-slate-300 dark:border-slate-800 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            {activeSection !== 'dashboard' ? (
              <button
                type="button"
                onClick={() => onSelectSection('dashboard')}
                className="rs-btn-secondary w-8 h-8 rounded-md flex items-center justify-center text-slate-700 dark:text-slate-300 shrink-0"
                title={t('navDashboard')}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : organizationLogoUrl ? (
              <img
                src={organizationLogoUrl}
                alt=""
                className="w-7 h-7 rounded object-contain bg-white border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : null}
            <span className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {t(activeNavDef.labelKey)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!isOnline && (
              <span
                className="text-xs font-medium text-amber-700 dark:text-amber-400 inline-flex items-center gap-1 mr-1"
                title={t('offlineLabel')}
              >
                <WifiOff className="w-3.5 h-3.5" />
              </span>
            )}
            {isPinLocked && onOpenUnlockModal && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                aria-label={t('unlockBtn')}
                className="rs-btn-primary w-8 h-8 rounded-md flex items-center justify-center shrink-0"
              >
                <Unlock className="w-4 h-4" />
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

        {/* Desktop Compact Contextual Top Bar (56px) */}
        <header className="hidden lg:flex rs-navbar w-full max-w-full overflow-x-auto h-14 px-4 sm:px-5 gap-4 bg-white dark:bg-[#111827] border-b border-slate-300 dark:border-slate-800 sticky top-0 z-20 print:hidden">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((prev) => !prev)}
              aria-label={t('toggleSidebar')}
              className="rs-btn-secondary w-8 h-8 rounded-md flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 shrink-0"
              title={t('toggleSidebar')}
            >
              <Menu className="w-4 h-4" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
              <button
                type="button"
                onClick={() => onSelectSection('dashboard')}
                className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 whitespace-nowrap shrink-0 transition-colors"
              >
                {organizationName || t('appName')}
              </button>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {t(activeNavDef.labelKey)}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title={language === 'hi' ? 'क्विक सर्च (Ctrl+K)' : 'Quick Jump (Ctrl+K)'}
                className="rs-btn-secondary h-8 px-2.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Search className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span>{language === 'hi' ? 'खोजें...' : 'Search...'}</span>
                <kbd className="hidden xl:inline-block px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[10px] font-mono leading-none">
                  Ctrl+K
                </kbd>
              </button>
            )}

            {onToggleTableDensity && (
              <button
                type="button"
                onClick={onToggleTableDensity}
                title={
                  tableDensity === 'compact'
                    ? language === 'hi'
                      ? 'सामान्य टेबल आकार'
                      : 'Switch to Comfortable rows'
                    : language === 'hi'
                      ? 'कॉम्पैक्ट टेबल आकार'
                      : 'Switch to Compact rows'
                }
                aria-label={tableDensity === 'compact' ? 'Comfortable rows' : 'Compact rows'}
                className={`h-8 w-8 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                  tableDensity === 'compact'
                    ? 'bg-blue-50 dark:bg-blue-950/60 border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                    : 'rs-btn-secondary text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Rows3 className="w-4 h-4" />
              </button>
            )}

            {isPlatformOwnerRole(user.role) && pendingStoresCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectSection('platform')}
                className="h-8 px-2.5 rounded-md bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/70 dark:hover:bg-amber-900/70 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>
                  {pendingStoresCount} {t('pendingStoresAlert')}
                </span>
              </button>
            )}

            {pendingApprovalsCount > 0 && (
              <button
                type="button"
                title={String(pendingApprovalsCount)}
                onClick={() => onSelectSection('users')}
                className="h-8 px-2.5 rounded-md bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/70 dark:hover:bg-amber-900/70 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Bell className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>
                  {formatBadgeCount(pendingApprovalsCount)} {t('pendingApprovalsAlert')}
                </span>
              </button>
            )}

            {backupStatus && (
              <button
                type="button"
                onClick={() => onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel')}
                className="rs-btn-secondary h-8 px-2.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
                  className="rs-btn-primary h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
                  className="rs-btn-secondary w-8 h-8 rounded-md flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 shrink-0"
                >
                  <Lock className="w-4 h-4" />
                </button>
              )
            )}

            {!isPinLocked && (
              <button
                type="button"
                onClick={() => onSelectSection('adjustmentRequests')}
                className="rs-btn-primary h-8 px-3 rounded-md text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('navAdjustmentRequests')}</span>
                {isAdminRole(user.role) && pendingAdjustmentRequestsCount > 0 && (
                  <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[10px] font-mono font-bold inline-flex items-center justify-center tabular-nums">
                    {formatBadgeCount(pendingAdjustmentRequestsCount)}
                  </span>
                )}
              </button>
            )}

            <NotificationCenter
              t={t}
              user={user}
              pendingStoresCount={pendingStoresCount}
              pendingApprovalsCount={pendingApprovalsCount}
              pendingAdjustmentRequestsCount={isAdminRole(user.role) ? pendingAdjustmentRequestsCount : 0}
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />
          </div>
        </header>

        {/* Live Status Banners */}
        {!isOnline && (
          <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 px-4 sm:px-5 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 print:hidden">
            <span>{t('offlineBanner')}</span>
            {pendingCount > 0 && (
              <span className="font-mono tabular-nums font-medium whitespace-nowrap shrink-0">
                {t('pendingSyncCount')}: {pendingCount}
              </span>
            )}
          </div>
        )}

        {quotaExceeded && (
          <div className="bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 px-4 sm:px-5 py-2 text-xs text-rose-950 dark:text-rose-100 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {language === 'hi'
                  ? 'Firestore दैनिक रीड कोटा (50,000/दिन) पूरा हो गया है। कैश्ड डेटा दिख रहा है।'
                  : 'Firestore daily read quota (50,000/day) reached. Showing cached data.'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={FIRESTORE_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white font-semibold transition-colors inline-flex items-center gap-1"
              >
                <span>{language === 'hi' ? 'अपग्रेड' : 'Upgrade'}</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
              <a
                href={FIRESTORE_PRICING_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded border border-rose-300 dark:border-rose-800 hover:bg-rose-100/70 dark:hover:bg-rose-900/40 font-medium transition-colors"
              >
                {language === 'hi' ? 'विवरण' : 'Details'}
              </a>
              {onDismissQuotaNotice && (
                <button
                  type="button"
                  onClick={onDismissQuotaNotice}
                  aria-label={t('close')}
                  className="p-1 rounded text-rose-700 dark:text-rose-300 hover:bg-rose-200/50 dark:hover:bg-rose-900/40"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {isPinLocked && (
          <div className="bg-blue-50 dark:bg-blue-950/60 border-b border-blue-200 dark:border-blue-900 px-4 sm:px-5 py-2 text-xs text-blue-950 dark:text-blue-200 flex items-center justify-between gap-3 print:hidden">
            <span className="inline-flex items-center gap-2 font-medium">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{t('sessionLockedBanner')}</span>
            </span>
            {onOpenUnlockModal && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                className="px-3 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                {t('unlockBtn')}
              </button>
            )}
          </div>
        )}

        {backupStatus?.hasUnsavedChanges && !backupBannerDismissed && !isPinLocked && (
          <div className="bg-amber-50/90 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 px-4 sm:px-5 py-1.5 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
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
                  className="px-2 py-0.5 rounded bg-amber-600/15 hover:bg-amber-600/25 text-amber-950 dark:text-amber-100 font-semibold transition-colors"
                >
                  {t('jsonBackupBtn')}
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelectSection('excel')}
                className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 font-medium transition-colors"
              >
                {t('excelExportBtn')}
              </button>
              <button
                type="button"
                onClick={() => setBackupBannerDismissed(true)}
                aria-label={t('dismissBackupReminder')}
                className="p-0.5 rounded text-amber-700 dark:text-amber-400 hover:bg-amber-200/50 dark:hover:bg-amber-900/40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {user.role === 'STORE_STAFF' && !isPinLocked && (
          <div className="bg-slate-200/60 dark:bg-slate-900 border-b border-slate-300 dark:border-slate-800 px-4 sm:px-5 py-1.5 text-xs text-slate-700 dark:text-slate-400 print:hidden">
            {t('readOnlyBanner')}
          </div>
        )}

        {/* Content Viewport */}
        <main className="flex-1 w-full max-w-full min-w-0 px-3.5 sm:px-5 py-5 lg:py-6 pb-[calc(126px+env(safe-area-inset-bottom,0px))] lg:pb-8 print:p-0">
          {children}
        </main>

        <AdsterraBanner />
      </div>

      {/* Mobile Fixed Bottom Navigation (56px, 5 slots) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-[#111827] border-t border-slate-300 dark:border-slate-800 pb-safe print:hidden"
      >
        <div className="grid grid-cols-5 h-14">
          {(
            [
              { id: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard },
              { id: 'inventory', labelKey: 'navInventory', icon: Package },
              { id: 'reorderPo', labelKey: 'navReorderPo', icon: ClipboardList },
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
                className={`relative min-w-0 min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors active:scale-95 no-underline ${
                  active
                    ? 'text-blue-700 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="rs-mobile-nav-indicator"
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="pointer-events-none absolute top-0 left-3 right-3 h-0.5 bg-blue-700 dark:bg-blue-400"
                  />
                )}
                <span className="pointer-events-none relative inline-flex">
                  <Icon className="w-5 h-5" aria-hidden="true" />
                  {tab.id === 'inventory' && lowLubricantCount > 0 && (
                    <span
                      title={String(lowLubricantCount)}
                      className="absolute -top-1 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-600 text-white text-[9px] font-mono font-bold flex items-center justify-center tabular-nums"
                    >
                      {formatBadgeCount(lowLubricantCount)}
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
            className={`relative min-w-0 min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors active:scale-95 ${
              mobileMoreOpen || !MOBILE_PRIMARY_IDS.includes(activeSection)
                ? 'text-blue-700 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {(mobileMoreOpen || !MOBILE_PRIMARY_IDS.includes(activeSection)) && (
              <motion.span
                layoutId="rs-mobile-nav-indicator"
                transition={{ duration: 0.15, ease: 'easeOut' }}
                className="absolute top-0 left-3 right-3 h-0.5 bg-blue-700 dark:bg-blue-400"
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
              className="w-full bg-white dark:bg-[#111827] rounded-t-lg border-t border-slate-300 dark:border-slate-700 max-h-[82vh] flex flex-col"
            >
              <div className="pt-2.5 pb-1 flex justify-center">
                <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
              </div>

              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    aria-hidden="true"
                    className="w-8 h-8 rounded bg-blue-700/10 dark:bg-blue-500/20 text-xs font-display font-bold text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0"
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
                  className="min-h-[40px] min-w-[40px] rounded-md flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="overflow-y-auto p-3 space-y-1 pb-safe">
                {visibleNav
                  .filter((n) => !MOBILE_PRIMARY_IDS.includes(n.id))
                  .map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    const badge = getItemBadge(item.id);
                    return (
                      <a
                        key={item.id}
                        href={getSectionHref(item.id)}
                        onClick={(e) => handleNavLinkClick(e, item.id, true)}
                        className={`w-full min-h-[44px] px-3.5 py-2 rounded-md flex items-center gap-3 text-sm font-medium transition-colors no-underline ${
                          active
                            ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Icon className="pointer-events-none w-4 h-4 shrink-0" aria-hidden="true" />
                        <span className="pointer-events-none flex-1 text-left">
                          {t(item.labelKey)}
                        </span>
                        {badge && (
                          <span
                            title={String(badge.count)}
                            className={`pointer-events-none px-1.5 py-0.5 rounded text-white text-xs font-mono tabular-nums font-bold ${
                              badge.danger ? 'bg-rose-600' : 'bg-amber-600'
                            }`}
                          >
                            {formatBadgeCount(badge.count)}
                          </span>
                        )}
                      </a>
                    );
                  })}

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  {pendingCount > 0 && isOnline && (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => {
                        onSyncNow();
                        setMobileMoreOpen(false);
                      }}
                      className="rs-btn-primary w-full min-h-[44px] px-4 py-2 rounded-md text-white text-sm font-medium inline-flex items-center justify-center gap-2"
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
                    className="rs-btn-secondary w-full min-h-[44px] px-4 py-2 rounded-md text-sm font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center justify-center gap-2"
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
