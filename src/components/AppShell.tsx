import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  BarChart3,
  ChevronDown,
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
  quotaExceeded?: boolean;
  onDismissQuotaNotice?: () => void;
  children: ReactNode;
}

interface NavItemDef {
  id: NavSection;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  primary?: boolean;
  access?: 'platform_owner' | 'store_admin';
}

const ALL_NAV_ITEMS: NavItemDef[] = [
  {
    id: 'platform',
    labelKey: 'navPlatform',
    icon: ShieldCheck,
    access: 'platform_owner',
  },
  { id: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard, primary: true },
  { id: 'inventory', labelKey: 'navInventory', icon: Package, primary: true },
  { id: 'operations', labelKey: 'navOperations', icon: ArrowLeftRight, primary: true },
  { id: 'vehicleRegister', labelKey: 'navVehicleRegister', icon: Truck, primary: true },
  { id: 'reorderPo', labelKey: 'navReorderPo', icon: ClipboardList, primary: true },
  { id: 'reports', labelKey: 'navReports', icon: BarChart3, primary: true },
  { id: 'fsnAgeing', labelKey: 'navFsnAgeing', icon: Clock },
  { id: 'audit', labelKey: 'navAuditTasks', icon: ClipboardCheck },
  { id: 'movements', labelKey: 'navMovements', icon: History },
  { id: 'excel', labelKey: 'navExcel', icon: FileSpreadsheet },
  { id: 'users', labelKey: 'navUsers', icon: Users, access: 'store_admin' },
  {
    id: 'backup',
    labelKey: 'navBackup',
    icon: DatabaseBackup,
    access: 'store_admin',
  },
  { id: 'settings', labelKey: 'navSettings', icon: Settings },
];

const MOBILE_PRIMARY_IDS: NavSection[] = [
  'dashboard',
  'inventory',
  'operations',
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
  quotaExceeded = false,
  onDismissQuotaNotice,
  children,
}: AppShellProps) {
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [backupBannerDismissed, setBackupBannerDismissed] = useState(false);

  const moreRef = useRef<HTMLDivElement | null>(null);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setDesktopMoreOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDesktopMoreOpen(false);
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  const visibleNav = ALL_NAV_ITEMS.filter((item) => {
    if (!item.access) return true;
    if (item.access === 'platform_owner') return isPlatformOwnerRole(user.role);
    if (item.access === 'store_admin') return isAdminRole(user.role);
    return true;
  });

  const primaryDesktopNav = visibleNav.filter((item) => item.primary);
  const overflowDesktopNav = visibleNav.filter((item) => !item.primary);
  const activeInOverflow = overflowDesktopNav.some((item) => item.id === activeSection);
  const activeNavDef =
    ALL_NAV_ITEMS.find((n) => n.id === activeSection) ?? ALL_NAV_ITEMS[1];

  const getItemBadge = (id: NavSection): { count: number; danger?: boolean } | null => {
    if (id === 'platform' && pendingStoresCount > 0) return { count: pendingStoresCount };
    if (id === 'users' && pendingApprovalsCount > 0) return { count: pendingApprovalsCount };
    if (id === 'reorderPo' && lowStockCount > 0) return { count: lowStockCount };
    if (id === 'inventory' && lowLubricantCount > 0) return { count: lowLubricantCount };
    if (id === 'fsnAgeing' && deadStockCount > 0) return { count: deadStockCount, danger: true };
    return null;
  };

  const overflowAlertCount = overflowDesktopNav.reduce((sum, item) => {
    const b = getItemBadge(item.id);
    return sum + (b ? b.count : 0);
  }, 0);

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
    closeOverlays = false
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onSelectSection(section);
    if (closeOverlays) {
      setMobileMoreOpen(false);
      setDesktopMoreOpen(false);
    }
  };

  const userInitials = (user.displayName || 'U')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="min-h-screen flex flex-col rs-canvas-bg text-slate-900 dark:text-slate-100">
      {/* Compact Mobile Sticky Header (48px) */}
      <header className="lg:hidden sticky top-0 z-30 h-12 px-3 sm:px-5 flex items-center justify-between gap-3 bg-white dark:bg-[#111827] border-b border-slate-300 dark:border-slate-800 print:hidden">
        <div className="flex items-center gap-2 min-w-0">
          {activeSection !== 'dashboard' && (
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              className="rs-btn-secondary w-8 h-8 rounded-md flex items-center justify-center text-slate-700 dark:text-slate-300 shrink-0"
              title={t('navDashboard')}
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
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

      {/* Desktop Option 2 OEM DMS Top Navigation Bar */}
      <header className="hidden lg:block sticky top-0 z-30 bg-white dark:bg-[#111827] border-b border-slate-300 dark:border-slate-800 print:hidden">
        <div className="max-w-[1440px] mx-auto h-14 px-5 flex items-center justify-between gap-4">
          {/* Left: Wordmark */}
          <button
            type="button"
            onClick={() => onSelectSection('dashboard')}
            className="flex items-center gap-2 shrink-0 whitespace-nowrap group"
          >
            <span className="w-7 h-7 rounded bg-blue-700 dark:bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors">
              {organizationName || t('appName')}
            </span>
          </button>

          {/* Center: Single-Line Horizontal Underline Tabs */}
          <nav
            aria-label="Primary navigation"
            className="flex items-stretch h-full gap-1 min-w-0"
          >
            {primaryDesktopNav.map((item) => {
              const active = activeSection === item.id;
              const badge = getItemBadge(item.id);
              return (
                <a
                  key={item.id}
                  href={getSectionHref(item.id)}
                  onClick={(e) => handleNavLinkClick(e, item.id)}
                  className={`relative px-3 flex items-center gap-1.5 text-[13px] whitespace-nowrap shrink-0 transition-colors no-underline border-b-2 ${
                    active
                      ? 'border-blue-700 dark:border-blue-400 text-blue-700 dark:text-blue-400 font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 font-medium'
                  }`}
                >
                  <span>{t(item.labelKey)}</span>
                  {badge && (
                    <span
                      className={`font-mono text-[10px] font-bold tabular-nums px-1 py-0.5 rounded leading-none ${
                        badge.danger
                          ? 'bg-rose-600 text-white'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                      }`}
                    >
                      {badge.count}
                    </span>
                  )}
                </a>
              );
            })}

            {/* Overflow "More" Dropdown */}
            <div ref={moreRef} className="relative flex items-stretch">
              <button
                type="button"
                onClick={() => {
                  setDesktopMoreOpen((prev) => !prev);
                  setUserMenuOpen(false);
                }}
                aria-expanded={desktopMoreOpen}
                className={`px-3 flex items-center gap-1 text-[13px] whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  activeInOverflow || desktopMoreOpen
                    ? 'border-blue-700 dark:border-blue-400 text-blue-700 dark:text-blue-400 font-semibold'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 font-medium'
                }`}
              >
                <span>{activeInOverflow ? t(activeNavDef.labelKey) : t('navMore')}</span>
                {overflowAlertCount > 0 && (
                  <span className="font-mono text-[10px] font-bold tabular-nums px-1 py-0.5 rounded leading-none bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                    {overflowAlertCount}
                  </span>
                )}
                <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
              </button>

              <AnimatePresence>
                {desktopMoreOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 4 }}
                    transition={{ duration: 0.12, ease: RS_EASE }}
                    className="absolute right-0 top-full mt-px w-56 bg-white dark:bg-[#111827] border border-slate-300 dark:border-slate-700 rounded-b-md shadow-sm py-1.5 z-50"
                  >
                    {overflowDesktopNav.map((item) => {
                      const Icon = item.icon;
                      const active = activeSection === item.id;
                      const badge = getItemBadge(item.id);
                      return (
                        <a
                          key={item.id}
                          href={getSectionHref(item.id)}
                          onClick={(e) => handleNavLinkClick(e, item.id, true)}
                          className={`px-3.5 py-2 flex items-center gap-2.5 text-[13px] no-underline transition-colors ${
                            active
                              ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0 opacity-80" aria-hidden="true" />
                          <span className="flex-1 truncate">{t(item.labelKey)}</span>
                          {badge && (
                            <span
                              className={`font-mono text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded leading-none ${
                                badge.danger
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-amber-600 text-white'
                              }`}
                            >
                              {badge.count}
                            </span>
                          )}
                        </a>
                      );
                    })}
                    <div className="mt-1.5 pt-1.5 px-2.5 border-t border-slate-200 dark:border-slate-800">
                      <PWAInstallButton t={t} compact />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </nav>

          {/* Right: Minimal Utility Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            {(!isOnline || pendingCount > 0) && (
              <button
                type="button"
                disabled={!isOnline || syncing || pendingCount === 0}
                onClick={onSyncNow}
                title={isOnline ? `${t('syncNow')} (${pendingCount})` : t('offlineLabel')}
                className="min-h-[32px] px-2.5 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-80"
              >
                {!isOnline ? (
                  <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                )}
                {pendingCount > 0 && <span className="font-mono tabular-nums">{pendingCount}</span>}
              </button>
            )}

            {isPinLocked ? (
              onOpenUnlockModal && (
                <button
                  type="button"
                  onClick={onOpenUnlockModal}
                  className="rs-btn-primary h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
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
                  className="w-8 h-8 rounded-md flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Lock className="w-4 h-4" />
                </button>
              )
            )}

            <NotificationCenter
              t={t}
              user={user}
              pendingStoresCount={pendingStoresCount}
              pendingApprovalsCount={pendingApprovalsCount}
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />

            {/* User Avatar Menu */}
            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setUserMenuOpen((prev) => !prev);
                  setDesktopMoreOpen(false);
                }}
                aria-expanded={userMenuOpen}
                aria-label={user.displayName}
                className="h-8 pl-1 pr-2 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center gap-1.5 transition-colors"
              >
                <span className="w-6 h-6 rounded bg-blue-700/10 dark:bg-blue-500/20 text-[11px] font-display font-bold text-blue-700 dark:text-blue-300 flex items-center justify-center">
                  {userInitials}
                </span>
                <ChevronDown className="w-3 h-3 text-slate-500" aria-hidden="true" />
              </button>

              <AnimatePresence>
                {userMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 4 }}
                    transition={{ duration: 0.12, ease: RS_EASE }}
                    className="absolute right-0 top-full mt-1.5 w-60 bg-white dark:bg-[#111827] border border-slate-300 dark:border-slate-700 rounded-md shadow-sm py-2 z-50"
                  >
                    <div className="px-3.5 pb-2 border-b border-slate-200 dark:border-slate-800">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {user.displayName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {roleLabel(user.role, t)}
                        {user.organizationId ? ` · ${user.organizationId}` : ''}
                      </p>
                    </div>
                    {backupStatus && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel');
                          setUserMenuOpen(false);
                        }}
                        className="w-full px-3.5 py-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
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
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSection('settings');
                        setUserMenuOpen(false);
                      }}
                      className="w-full px-3.5 py-2 flex items-center gap-2 text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Settings className="w-4 h-4 opacity-75" aria-hidden="true" />
                      <span>{t('navSettings')}</span>
                    </button>
                    <div className="mt-1 pt-1 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={onSignOut}
                        className="w-full px-3.5 py-2 flex items-center gap-2 text-[13px] text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                      >
                        <LogOut className="w-4 h-4" aria-hidden="true" />
                        <span>{t('signOut')}</span>
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </header>

      {/* Live Status Banners */}
      {!isOnline && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 px-4 sm:px-6 py-2 text-xs text-amber-900 dark:text-amber-200 print:hidden">
          <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3">
            <span>{t('offlineBanner')}</span>
            {pendingCount > 0 && (
              <span className="font-mono tabular-nums font-medium whitespace-nowrap shrink-0">
                {t('pendingSyncCount')}: {pendingCount}
              </span>
            )}
          </div>
        </div>
      )}

      {quotaExceeded && (
        <div className="bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 px-4 sm:px-6 py-2 text-xs text-rose-950 dark:text-rose-100 print:hidden">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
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
        </div>
      )}

      {isPinLocked && (
        <div className="bg-blue-50 dark:bg-blue-950/60 border-b border-blue-200 dark:border-blue-900 px-4 sm:px-6 py-2 text-xs text-blue-950 dark:text-blue-200 print:hidden">
          <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3">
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
        </div>
      )}

      {backupStatus?.hasUnsavedChanges && !backupBannerDismissed && !isPinLocked && (
        <div className="bg-amber-50/90 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 px-4 sm:px-6 py-1.5 text-xs text-amber-950 dark:text-amber-200 print:hidden">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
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
        </div>
      )}

      {user.role === 'STORE_STAFF' && !isPinLocked && (
        <div className="bg-slate-200/60 dark:bg-slate-900 border-b border-slate-300 dark:border-slate-800 px-4 sm:px-6 py-1.5 text-xs text-slate-700 dark:text-slate-400 print:hidden">
          <div className="max-w-[1440px] mx-auto">{t('readOnlyBanner')}</div>
        </div>
      )}

      {/* Main Content Viewport (preserves Adsterra bottom banner clearance) */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-3.5 sm:px-5 lg:px-6 py-5 lg:py-6 pb-[calc(128px+env(safe-area-inset-bottom,0px))] lg:pb-[84px] print:p-0 print:max-w-none">
        {children}
      </main>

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
                className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors active:scale-95 no-underline ${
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
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors active:scale-95 ${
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
                            className={`pointer-events-none px-1.5 py-0.5 rounded text-white text-xs font-mono tabular-nums font-bold ${
                              badge.danger ? 'bg-rose-600' : 'bg-amber-600'
                            }`}
                          >
                            {badge.count}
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
