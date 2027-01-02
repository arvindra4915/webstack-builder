import { useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  BarChart3,
  Bell,
  Camera,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Clock,
  DatabaseBackup,
  ExternalLink,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Lock,
  LogOut,
  MapPin,
  Menu,
  Moon,
  Package,
  RefreshCw,
  Rows3,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  Sun,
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
import { formatBadgeCount } from '../lib/sortUtils.ts';
import {
  isAdminRole,
  isPlatformOwnerRole,
} from '../lib/inventoryService.ts';
import type {
  Language,
  NavSection,
  ThemeMode,
  UserProfile,
  UserRole,
} from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { NotificationCenter } from './NotificationCenter.tsx';
import { AdsterraBanner } from './AdsterraBanner.tsx';

interface AppShellProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  theme?: ThemeMode;
  onChangeTheme?: (nextTheme: ThemeMode) => void;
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

type NavCategoryId = 'dashboard' | 'inventory' | 'sales' | 'data' | 'admin';

interface NavCategoryDef {
  id: NavCategoryId;
  labelEn: string;
  labelHi: string;
  icon: typeof LayoutDashboard;
}

const NAV_CATEGORIES: NavCategoryDef[] = [
  { id: 'dashboard', labelEn: 'Dashboard', labelHi: 'डैशबोर्ड', icon: LayoutDashboard },
  { id: 'inventory', labelEn: 'Inventory', labelHi: 'इन्वेंट्री', icon: Package },
  { id: 'sales', labelEn: 'Sales & Vehicles', labelHi: 'बिक्री और वाहन', icon: Truck },
  { id: 'data', labelEn: 'Data & Files', labelHi: 'डेटा और फ़ाइलें', icon: FileSpreadsheet },
  { id: 'admin', labelEn: 'Admin & Settings', labelHi: 'एडमिन और सेटिंग्स', icon: Settings },
];

interface NavItemDef {
  id: NavSection;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  category: NavCategoryId;
  access?: 'platform_owner' | 'store_admin';
}

const ALL_NAV_ITEMS: NavItemDef[] = [
  // Dashboard category
  { id: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard, category: 'dashboard' },
  { id: 'reports', labelKey: 'navReports', icon: BarChart3, category: 'dashboard' },
  { id: 'movements', labelKey: 'navMovements', icon: History, category: 'dashboard' },

  // Inventory category
  { id: 'inventory', labelKey: 'navInventory', icon: Package, category: 'inventory' },
  { id: 'reorderPo', labelKey: 'navReorderPo', icon: ClipboardList, category: 'inventory' },
  { id: 'fsnAgeing', labelKey: 'navFsnAgeing', icon: Clock, category: 'inventory' },
  { id: 'audit', labelKey: 'navAuditTasks', icon: ClipboardCheck, category: 'inventory' },
  {
    id: 'adjustmentRequests',
    labelKey: 'navAdjustmentRequests',
    icon: ClipboardCheck,
    category: 'inventory',
  },
  {
    id: 'operations',
    labelKey: 'navOperations',
    icon: ArrowLeftRight,
    category: 'inventory',
    access: 'store_admin',
  },

  // Sales & Vehicles category
  { id: 'vehicleRegister', labelKey: 'navVehicleRegister', icon: Truck, category: 'sales' },

  // Data & Files category
  { id: 'excel', labelKey: 'navExcel', icon: FileSpreadsheet, category: 'data' },
  {
    id: 'backup',
    labelKey: 'navBackup',
    icon: DatabaseBackup,
    category: 'data',
    access: 'store_admin',
  },

  // Admin & Settings category
  {
    id: 'platform',
    labelKey: 'navPlatform',
    icon: ShieldCheck,
    category: 'admin',
    access: 'platform_owner',
  },
  { id: 'users', labelKey: 'navUsers', icon: Users, category: 'admin', access: 'store_admin' },
  { id: 'settings', labelKey: 'navSettings', icon: Settings, category: 'admin' },
];

const MOBILE_PRIMARY_IDS: NavSection[] = [
  'dashboard',
  'inventory',
  'reorderPo',
  'vehicleRegister',
];

function RackStockLogoMark({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="3" width="3" height="18" rx="1" fill="currentColor" />
      <rect x="18" y="3" width="3" height="18" rx="1" fill="currentColor" />
      <rect x="5" y="7" width="14" height="2.4" rx="0.8" fill="currentColor" />
      <rect x="5" y="13" width="14" height="2.4" rx="0.8" fill="currentColor" />
      <rect x="5" y="18.6" width="14" height="2.4" rx="0.8" fill="currentColor" opacity="0.85" />
      <rect x="7.5" y="3.5" width="4" height="3.5" rx="0.8" fill="#ffffff" opacity="0.9" />
      <rect x="12.5" y="9.4" width="4" height="3.6" rx="0.8" fill="#ffffff" opacity="0.82" />
    </svg>
  );
}

function roleLabel(role: UserRole, t: (key: TranslationKey) => string): string {
  if (role === 'PLATFORM_OWNER') return t('rolePlatformOwner');
  if (role === 'STORE_ADMIN') return t('roleStoreAdmin');
  if (role === 'STORE_MANAGER') return t('roleStoreManager');
  return t('roleStoreStaff');
}

function isEffectiveDark(theme: ThemeMode): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

export function AppShell({
  t,
  language = 'en',
  theme = 'system',
  onChangeTheme,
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
  onOpenScanner,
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
  const [toggledCategories, setToggledCategories] = useState<
    Partial<Record<NavCategoryId, boolean>>
  >({});

  const darkActive = isEffectiveDark(theme);

  const handleToggleTheme = () => {
    if (!onChangeTheme) return;
    onChangeTheme(darkActive ? 'light' : 'dark');
  };

  const visibleNav = ALL_NAV_ITEMS.filter((item) => {
    if (!item.access) return true;
    if (item.access === 'platform_owner') return isPlatformOwnerRole(user.role);
    if (item.access === 'store_admin') return isAdminRole(user.role);
    return true;
  });

  const activeNavDef =
    ALL_NAV_ITEMS.find((n) => n.id === activeSection) ?? ALL_NAV_ITEMS[0];

  const activeCategoryId = activeNavDef.category;

  const isCategoryOpen = (id: NavCategoryId): boolean =>
    toggledCategories[id] ?? id === activeCategoryId;

  const toggleCategory = (id: NavCategoryId) => {
    setToggledCategories((prev) => {
      const current = prev[id] ?? id === activeCategoryId;
      return { ...prev, [id]: !current };
    });
  };

  const getItemBadge = (id: NavSection): { count: number; danger?: boolean } | null => {
    if (id === 'platform' && pendingStoresCount > 0) return { count: pendingStoresCount };
    if (id === 'users' && pendingApprovalsCount > 0) return { count: pendingApprovalsCount };
    if (
      id === 'adjustmentRequests' &&
      isAdminRole(user.role) &&
      pendingAdjustmentRequestsCount > 0
    ) {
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
    <div className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip flex flex-col lg:flex-row rs-canvas-bg text-slate-900 dark:text-white">
      {/* Desktop Left Sidebar */}
      {desktopSidebarOpen && (
        <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen rs-glass-panel border-y-0 border-l-0 border-r border-slate-200 dark:border-white/[0.08] print:hidden">
          {/* Brand Logo */}
          <div className="h-16 px-4 flex items-center gap-3 border-b border-slate-200/80 dark:border-white/[0.07] shrink-0">
            {organizationLogoUrl ? (
              <img
                src={organizationLogoUrl}
                alt=""
                className="w-9 h-9 rounded-xl object-contain bg-white border border-slate-200 dark:border-white/10 shrink-0 shadow-sm"
              />
            ) : (
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-orange-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-orange-500/25">
                <RackStockLogoMark className="w-5 h-5" />
              </div>
            )}
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              className="min-w-0 text-left group"
            >
              <span className="block font-display text-[17px] font-bold tracking-tight text-slate-900 dark:text-white group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors duration-300 leading-tight truncate">
                {t('appName')}
              </span>
              <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate leading-tight">
                {organizationName || (language === 'hi' ? 'स्पेयर पार्ट्स सिस्टम' : 'Spare Parts Inventory')}
              </span>
            </button>
          </div>

          {/* Collapsible Category Dropdowns */}
          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5">
            {NAV_CATEGORIES.map((cat) => {
              const items = visibleNav.filter((n) => n.category === cat.id);
              if (items.length === 0) return null;
              const CatIcon = cat.icon;
              const hasActiveChild = items.some((n) => n.id === activeSection);
              const open = isCategoryOpen(cat.id);
              const catBadgeCount = items.reduce(
                (sum, n) => sum + (getItemBadge(n.id)?.count ?? 0),
                0
              );
              const catHasDanger = items.some((n) => getItemBadge(n.id)?.danger);

              return (
                <div key={cat.id} className="rounded-xl">
                  <button
                    type="button"
                    onClick={() => toggleCategory(cat.id)}
                    aria-expanded={open}
                    className={`group w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 text-[13px] transition-all duration-200 cursor-pointer ${
                      hasActiveChild
                        ? 'bg-orange-500/[0.08] dark:bg-orange-500/[0.12] text-orange-600 dark:text-orange-400 font-bold'
                        : 'text-slate-700 hover:text-slate-900 hover:bg-slate-100/90 dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.05] font-semibold'
                    }`}
                  >
                    <CatIcon
                      className={`w-[18px] h-[18px] shrink-0 ${
                        hasActiveChild
                          ? 'text-orange-500 dark:text-orange-400'
                          : 'text-slate-400 group-hover:text-slate-700 dark:text-slate-500 dark:group-hover:text-slate-200'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate flex-1 text-left">
                      {language === 'hi' ? cat.labelHi : cat.labelEn}
                    </span>
                    {!open && catBadgeCount > 0 && (
                      <span
                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums font-bold leading-none shrink-0 text-white ${
                          catHasDanger ? 'bg-rose-500' : 'bg-orange-500'
                        }`}
                      >
                        {formatBadgeCount(catBadgeCount)}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-4 h-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                        open ? 'rotate-180 text-orange-500 dark:text-orange-400' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  <AnimatePresence initial={false}>
                    {open && (
                      <motion.nav
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: RS_EASE }}
                        className="overflow-hidden"
                      >
                        <div className="ml-5 pl-2.5 my-1 border-l-2 border-slate-200/80 dark:border-white/[0.09] space-y-0.5">
                          {items.map((item) => {
                            const Icon = item.icon;
                            const active = activeSection === item.id;
                            const badge = getItemBadge(item.id);
                            return (
                              <a
                                key={item.id}
                                href={getSectionHref(item.id)}
                                onClick={(e) => handleNavLinkClick(e, item.id)}
                                className={`group relative w-full min-h-[34px] px-2.5 py-1.5 rounded-lg flex items-center gap-2.5 text-[12.5px] transition-all duration-200 whitespace-nowrap no-underline ${
                                  active
                                    ? 'bg-orange-500/12 dark:bg-orange-500/18 text-orange-600 dark:text-orange-300 font-semibold'
                                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.05] font-medium'
                                }`}
                              >
                                <Icon
                                  className={`w-4 h-4 shrink-0 ${
                                    active
                                      ? 'text-orange-500 dark:text-orange-400'
                                      : 'text-slate-400 group-hover:text-slate-700 dark:text-slate-500 dark:group-hover:text-slate-200'
                                  }`}
                                  aria-hidden="true"
                                />
                                <span className="truncate flex-1 text-left">
                                  {t(item.labelKey)}
                                </span>
                                {badge && (
                                  <span
                                    title={String(badge.count)}
                                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums font-bold leading-none shrink-0 text-white ${
                                      badge.danger ? 'bg-rose-500' : 'bg-orange-500'
                                    }`}
                                  >
                                    {formatBadgeCount(badge.count)}
                                  </span>
                                )}
                              </a>
                            );
                          })}
                        </div>
                      </motion.nav>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}

            {/* Hardware Scanner Connection Badge + Sync Status */}
            <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.07] space-y-2.5">
              <button
                type="button"
                onClick={onOpenScanner}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/90 dark:bg-slate-900/55 hover:border-orange-500/40 dark:hover:border-blue-500/40 transition-all duration-300 ease-in-out flex items-center gap-2.5 text-left group"
              >
                <div className="w-8 h-8 rounded-lg bg-emerald-500/12 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <ScanLine className="w-4 h-4 group-hover:scale-105 transition-transform duration-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {language === 'hi' ? 'स्कैनर तैयार [USB/BT]' : 'Scanner Ready [USB/BT]'}
                  </p>
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    <span>{language === 'hi' ? 'कैमरा / बारकोड खोलें' : 'Tap to scan barcode'}</span>
                  </p>
                </div>
              </button>

              {pendingCount > 0 && isOnline && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={onSyncNow}
                  className="rs-btn-primary w-full h-8 px-2.5 rounded-lg text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>
                    {syncing ? t('syncing') : `${t('syncNow')} (${pendingCount})`}
                  </span>
                </button>
              )}

              {backupStatus && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectSection(isAdminRole(user.role) ? 'backup' : 'excel')
                  }
                  className="w-full px-3 py-1.5 rounded-lg flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-white/[0.04] transition-colors duration-300"
                  title={t('viewBackupStatus')}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      backupStatus.hasUnsavedChanges
                        ? 'bg-orange-500'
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

              <PWAInstallButton t={t} compact />
            </div>
          </div>

          {/* User Footer */}
          <div className="p-3 border-t border-slate-200/80 dark:border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                aria-hidden="true"
                className="w-9 h-9 rounded-lg bg-gradient-to-br from-blue-600 to-purple-600 text-xs font-display font-bold text-white flex items-center justify-center shrink-0 shadow-sm"
              >
                {userInitials}
              </div>
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-slate-900 dark:text-white truncate">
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
              className="rs-btn-secondary h-8 w-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col">
        {/* Mobile Sticky Header (52px) */}
        <header className="lg:hidden rs-navbar rs-glass-panel sticky top-0 z-30 w-full max-w-full h-[52px] px-3 sm:px-4 flex flex-nowrap items-center justify-between gap-2 border-x-0 border-t-0 print:hidden">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {activeSection !== 'dashboard' ? (
              <button
                type="button"
                onClick={() => onSelectSection('dashboard')}
                aria-label={t('navDashboard')}
                className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0"
                title={t('navDashboard')}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : organizationLogoUrl ? (
              <img
                src={organizationLogoUrl}
                alt=""
                className="w-8 h-8 rounded-lg object-contain bg-white border border-slate-200 dark:border-white/10 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-orange-500 to-orange-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-orange-500/25">
                <RackStockLogoMark className="w-4 h-4" />
              </div>
            )}
            <span className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {activeSection === 'dashboard' ? t('appName') : t(activeNavDef.labelKey)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!isOnline && (
              <span
                className="text-xs font-medium text-amber-600 dark:text-amber-400 inline-flex items-center"
                title={t('offlineLabel')}
              >
                <WifiOff className="w-4 h-4" />
              </span>
            )}
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label={language === 'hi' ? 'पार्ट्स खोजें' : 'Search parts'}
                title={language === 'hi' ? 'पार्ट्स खोजें' : 'Search parts'}
                className="rs-btn-secondary w-8 h-8 rounded-lg flex items-center justify-center text-slate-600 hover:text-orange-600 dark:text-slate-300 dark:hover:text-blue-400 shrink-0 transition-colors"
              >
                <Search className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenScanner}
              aria-label={language === 'hi' ? 'कैमरा से स्कैन करें' : 'Scan with camera'}
              title={language === 'hi' ? 'कैमरा से स्कैन करें' : 'Scan barcode with camera'}
              className="rs-btn-secondary w-8 h-8 rounded-lg flex items-center justify-center text-slate-600 hover:text-emerald-600 dark:text-slate-300 dark:hover:text-emerald-400 shrink-0 transition-colors"
            >
              <Camera className="w-4 h-4" aria-hidden="true" />
            </button>
            {onChangeTheme && (
              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label={darkActive ? 'Switch to light mode' : 'Switch to dark mode'}
                title={darkActive ? 'Light Mode' : 'Dark Mode'}
                className="relative h-8 w-[52px] p-0.5 rounded-full bg-slate-200/90 dark:bg-slate-800/90 border border-slate-300/80 dark:border-white/15 flex items-center shrink-0 transition-all duration-300 ease-in-out shadow-inner"
              >
                <span
                  className={`absolute top-0.5 left-0.5 z-10 w-6 h-6 rounded-full shadow-sm transition-transform duration-300 ease-in-out flex items-center justify-center ${
                    darkActive
                      ? 'translate-x-[22px] bg-gradient-to-br from-blue-500 to-purple-600 text-white shadow-blue-500/40'
                      : 'translate-x-0 bg-gradient-to-br from-orange-400 to-orange-500 text-white shadow-orange-500/40'
                  }`}
                >
                  {darkActive ? (
                    <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </span>
                <span className="w-full flex items-center justify-between px-1.5 text-slate-400 dark:text-slate-500 pointer-events-none">
                  <Sun
                    className={`w-3 h-3 transition-opacity duration-200 ${
                      !darkActive ? 'opacity-0' : 'opacity-60'
                    }`}
                    aria-hidden="true"
                  />
                  <Moon
                    className={`w-3 h-3 transition-opacity duration-200 ${
                      darkActive ? 'opacity-0' : 'opacity-60'
                    }`}
                    aria-hidden="true"
                  />
                </span>
              </button>
            )}
            {isPinLocked && onOpenUnlockModal && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                aria-label={t('unlockBtn')}
                className="rs-btn-primary w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              >
                <Unlock className="w-4 h-4" />
              </button>
            )}
            <NotificationCenter
              t={t}
              user={user}
              pendingStoresCount={pendingStoresCount}
              pendingApprovalsCount={pendingApprovalsCount}
              pendingAdjustmentRequestsCount={
                isAdminRole(user.role) ? pendingAdjustmentRequestsCount : 0
              }
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />
          </div>
        </header>

        {/* Desktop Top Navigation Bar (64px) — zero overflow-x-auto so badges/dropdowns never clip */}
        <header className="hidden lg:flex rs-navbar rs-glass-panel w-full max-w-full h-16 px-5 flex-nowrap items-center justify-between gap-4 border-x-0 border-t-0 sticky top-0 z-20 print:hidden">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((prev) => !prev)}
              aria-label={t('toggleSidebar')}
              className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white shrink-0"
              title={t('toggleSidebar')}
            >
              <Menu className="w-4 h-4" />
            </button>

            {onOpenCommandPalette ? (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title={language === 'hi' ? 'क्विक सर्च (Ctrl+K)' : 'Quick Search (Ctrl+K)'}
                className="rs-input h-10 w-full max-w-md px-3.5 rounded-xl text-[13px] text-slate-500 dark:text-slate-400 flex items-center gap-2.5 text-left hover:border-orange-400/50 dark:hover:border-blue-500/40 transition-all duration-300 min-w-0"
              >
                <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" aria-hidden="true" />
                <span className="truncate flex-1">
                  {language === 'hi'
                    ? 'पार्ट्स, SKU, रैक लोकेशन खोजें...'
                    : 'Search parts, SKUs, rack locations...'}
                </span>
                <kbd className="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-100/80 dark:bg-slate-800/80 text-[10px] font-mono text-slate-500 dark:text-slate-400 leading-none shrink-0">
                  Ctrl + K
                </kbd>
              </button>
            ) : (
              <span className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                {t(activeNavDef.labelKey)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Location indicator */}
            <div className="hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
              <MapPin className="w-3.5 h-3.5 text-orange-500 shrink-0" aria-hidden="true" />
              <span className="max-w-[160px] truncate">{organizationName || t('appName')}</span>
            </div>

            {/* Live Connection Status */}
            <div
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 border ${
                isOnline
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-400'
              }`}
              title={isOnline ? t('onlineLabel') : t('offlineLabel')}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isOnline ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>
                {isOnline
                  ? language === 'hi'
                    ? 'कनेक्टेड'
                    : 'Connected'
                  : t('offlineLabel')}
              </span>
            </div>

            {/* Quick Search & Camera Barcode Scan icons right beside Light/Dark toggle */}
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label={language === 'hi' ? 'पार्ट्स खोजें' : 'Search parts'}
                title={language === 'hi' ? 'पार्ट्स खोजें (Ctrl+K)' : 'Search parts (Ctrl+K)'}
                className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 hover:text-orange-600 dark:text-slate-300 dark:hover:text-blue-400 shrink-0 transition-colors"
              >
                <Search className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenScanner}
              aria-label={language === 'hi' ? 'कैमरा से स्कैन करें' : 'Scan with camera'}
              title={language === 'hi' ? 'कैमरा से बारकोड स्कैन करें' : 'Scan barcode with camera'}
              className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 hover:text-emerald-600 dark:text-slate-300 dark:hover:text-emerald-400 shrink-0 transition-colors"
            >
              <Camera className="w-4 h-4" aria-hidden="true" />
            </button>

            {/* Prominent Light / Dark Mode Switch */}
            {onChangeTheme && (
              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label={darkActive ? 'Switch to light mode' : 'Switch to dark mode'}
                title={darkActive ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                className="relative h-9 px-1 rounded-full bg-slate-200/90 dark:bg-slate-800/90 border border-slate-300/90 dark:border-white/15 inline-flex items-center gap-1 shrink-0 transition-all duration-300 ease-in-out shadow-inner hover:border-orange-400/60 dark:hover:border-blue-400/50"
              >
                <span
                  className={`inline-flex items-center gap-1 px-2.5 h-7 rounded-full text-[11px] font-semibold transition-all duration-300 ease-in-out ${
                    !darkActive
                      ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-sm shadow-orange-500/35'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden xl:inline">{language === 'hi' ? 'लाइट' : 'Light'}</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 h-7 rounded-full text-[11px] font-semibold transition-all duration-300 ease-in-out ${
                    darkActive
                      ? 'bg-gradient-to-r from-blue-500 to-purple-600 text-white shadow-sm shadow-blue-500/35'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden xl:inline">{language === 'hi' ? 'डार्क' : 'Dark'}</span>
                </span>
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
                className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 transition-all duration-300 ${
                  tableDensity === 'compact'
                    ? 'bg-orange-500/12 border border-orange-500/30 text-orange-600 dark:text-orange-400'
                    : 'rs-btn-secondary text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                <Rows3 className="w-4 h-4" />
              </button>
            )}

            {isPlatformOwnerRole(user.role) && pendingStoresCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectSection('platform')}
                className="h-9 px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 border border-amber-300 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span>{formatBadgeCount(pendingStoresCount)}</span>
              </button>
            )}

            {pendingApprovalsCount > 0 && (
              <button
                type="button"
                title={t('pendingApprovalsAlert')}
                onClick={() => onSelectSection('users')}
                className="h-9 px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 border border-amber-300 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Bell className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span>{formatBadgeCount(pendingApprovalsCount)}</span>
              </button>
            )}

            {isPinLocked ? (
              onOpenUnlockModal && (
                <button
                  type="button"
                  onClick={onOpenUnlockModal}
                  className="rs-btn-primary h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
                  className="rs-btn-secondary w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white shrink-0"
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
              pendingAdjustmentRequestsCount={
                isAdminRole(user.role) ? pendingAdjustmentRequestsCount : 0
              }
              lowStockCount={lowStockCount ?? 0}
              onNavigate={onSelectSection}
            />

            {/* User Profile Pill */}
            <div className="hidden xl:flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-white/10 shrink-0">
              <div
                aria-hidden="true"
                className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-600 to-purple-600 text-[11px] font-display font-bold text-white flex items-center justify-center shrink-0"
              >
                {userInitials}
              </div>
              <div className="min-w-0 leading-tight">
                <p className="text-xs font-semibold text-slate-900 dark:text-white max-w-[120px] truncate">
                  {user.displayName}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 max-w-[120px] truncate">
                  {roleLabel(user.role, t)}
                </p>
              </div>
            </div>
          </div>
        </header>

        {/* Live Status Banners */}
        {!isOnline && (
          <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 px-4 sm:px-6 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 print:hidden">
            <span>{t('offlineBanner')}</span>
            {pendingCount > 0 && (
              <span className="font-mono tabular-nums font-semibold whitespace-nowrap shrink-0">
                {t('pendingSyncCount')}: {pendingCount}
              </span>
            )}
          </div>
        )}

        {quotaExceeded && (
          <div className="bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 px-4 sm:px-6 py-2 text-xs text-rose-950 dark:text-rose-100 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {language === 'hi'
                  ? 'आज की क्लाउड रीड सीमा पूरी हो गई है। सहेजा गया डेटा दिख रहा है।'
                  : 'Daily cloud limit reached. Showing saved data.'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={FIRESTORE_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-md bg-rose-700 hover:bg-rose-800 text-white font-semibold transition-colors inline-flex items-center gap-1"
              >
                <span>{language === 'hi' ? 'अपग्रेड' : 'Upgrade'}</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
              <a
                href={FIRESTORE_PRICING_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-md border border-rose-300 dark:border-rose-800 hover:bg-rose-100/70 dark:hover:bg-rose-900/40 font-medium transition-colors"
              >
                {language === 'hi' ? 'विवरण' : 'Details'}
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

        {isPinLocked && (
          <div className="bg-blue-50 dark:bg-blue-950/50 border-b border-blue-200 dark:border-blue-800/60 px-4 sm:px-6 py-2 text-xs text-blue-950 dark:text-blue-200 flex items-center justify-between gap-3 print:hidden">
            <span className="inline-flex items-center gap-2 font-medium">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{t('sessionLockedBanner')}</span>
            </span>
            {onOpenUnlockModal && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                className="rs-btn-primary px-3 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0"
              >
                {t('unlockBtn')}
              </button>
            )}
          </div>
        )}

        {activeSection !== 'dashboard' &&
          backupStatus?.hasUnsavedChanges &&
          !backupBannerDismissed &&
          !isPinLocked && (
          <div className="bg-orange-50/90 dark:bg-orange-950/25 border-b border-orange-200 dark:border-orange-500/25 px-4 sm:px-6 py-1.5 text-xs text-orange-950 dark:text-orange-200 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <DatabaseBackup className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
              <span>
                {t('backupBannerPrefix')} ({formatRelativeBackupTime(backupStatus.lastBackupAt, language)}).
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isAdminRole(user.role) && (
                <button
                  type="button"
                  onClick={() => onSelectSection('backup')}
                  className="px-2 py-0.5 rounded-md bg-orange-500/15 hover:bg-orange-500/25 text-orange-900 dark:text-orange-200 font-semibold transition-colors"
                >
                  {t('jsonBackupBtn')}
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelectSection('excel')}
                className="px-2 py-0.5 rounded-md border border-orange-300 dark:border-orange-500/40 hover:bg-orange-100/70 dark:hover:bg-orange-900/30 font-medium transition-colors"
              >
                {t('excelExportBtn')}
              </button>
              <button
                type="button"
                onClick={() => setBackupBannerDismissed(true)}
                aria-label={t('dismissBackupReminder')}
                className="p-0.5 rounded-md text-orange-700 dark:text-orange-400 hover:bg-orange-200/50 dark:hover:bg-orange-900/40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {user.role === 'STORE_STAFF' && !isPinLocked && (
          <div className="bg-slate-100/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-white/[0.06] px-4 sm:px-6 py-1.5 text-xs text-slate-600 dark:text-slate-400 print:hidden">
            {t('readOnlyBanner')}
          </div>
        )}

        {/* Content Viewport */}
        <main className="flex-1 w-full max-w-full min-w-0 px-3.5 sm:px-6 py-5 lg:py-6 pb-[calc(126px+env(safe-area-inset-bottom,0px))] lg:pb-8 print:p-0">
          {children}
        </main>

        <AdsterraBanner />
      </div>

      {/* Mobile Fixed Bottom Navigation (56px, 5 slots) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 rs-glass-panel border-x-0 border-b-0 pb-safe print:hidden"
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
                className={`relative min-w-0 min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors duration-200 active:scale-95 no-underline ${
                  active
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="rs-mobile-nav-indicator"
                    transition={{ duration: 0.2, ease: RS_EASE }}
                    className="pointer-events-none absolute top-0 left-3.5 right-3.5 h-0.5 rounded-full bg-orange-500"
                  />
                )}
                <span className="pointer-events-none relative inline-flex">
                  <Icon className="w-5 h-5" aria-hidden="true" />
                  {tab.id === 'inventory' && lowLubricantCount > 0 && (
                    <span
                      title={String(lowLubricantCount)}
                      className="absolute -top-1 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-orange-500 text-white text-[9px] font-mono font-bold flex items-center justify-center tabular-nums"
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
            className={`relative min-w-0 min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors duration-200 active:scale-95 ${
              mobileMoreOpen || !MOBILE_PRIMARY_IDS.includes(activeSection)
                ? 'text-orange-600 dark:text-orange-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {(mobileMoreOpen || !MOBILE_PRIMARY_IDS.includes(activeSection)) && (
              <motion.span
                layoutId="rs-mobile-nav-indicator"
                transition={{ duration: 0.2, ease: RS_EASE }}
                className="absolute top-0 left-3.5 right-3.5 h-0.5 rounded-full bg-orange-500"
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
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/60 backdrop-blur-sm"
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
              transition={{ duration: 0.22, ease: RS_EASE }}
              className="w-full rs-glass-panel rounded-t-2xl border-b-0 border-x-0 max-h-[82vh] flex flex-col"
            >
              <div className="pt-2.5 pb-1 flex justify-center">
                <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600" />
              </div>

              <div className="px-4 py-3 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    aria-hidden="true"
                    className="w-9 h-9 rounded-lg bg-gradient-to-br from-blue-600 to-purple-600 text-xs font-display font-bold text-white flex items-center justify-center shrink-0"
                  >
                    {userInitials}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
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
                  className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/[0.08] transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="overflow-y-auto p-3 space-y-1.5 pb-safe">
                {NAV_CATEGORIES.map((cat) => {
                  const items = visibleNav.filter((n) => n.category === cat.id);
                  if (items.length === 0) return null;
                  const CatIcon = cat.icon;
                  const hasActiveChild = items.some((n) => n.id === activeSection);
                  const open = isCategoryOpen(cat.id);
                  const catBadgeCount = items.reduce(
                    (sum, n) => sum + (getItemBadge(n.id)?.count ?? 0),
                    0
                  );
                  const catHasDanger = items.some((n) => getItemBadge(n.id)?.danger);

                  return (
                    <div
                      key={cat.id}
                      className="rounded-xl border border-slate-200/70 dark:border-white/[0.08] bg-slate-50/60 dark:bg-white/[0.02] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCategory(cat.id)}
                        aria-expanded={open}
                        className={`w-full min-h-[46px] px-3.5 py-2.5 flex items-center gap-3 text-sm transition-colors ${
                          hasActiveChild
                            ? 'text-orange-600 dark:text-orange-400 font-bold'
                            : 'text-slate-800 dark:text-slate-100 font-semibold'
                        }`}
                      >
                        <CatIcon
                          className={`w-4 h-4 shrink-0 ${
                            hasActiveChild
                              ? 'text-orange-500 dark:text-orange-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="flex-1 text-left">
                          {language === 'hi' ? cat.labelHi : cat.labelEn}
                        </span>
                        {!open && catBadgeCount > 0 && (
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-white text-[11px] font-mono tabular-nums font-bold ${
                              catHasDanger ? 'bg-rose-500' : 'bg-orange-500'
                            }`}
                          >
                            {formatBadgeCount(catBadgeCount)}
                          </span>
                        )}
                        <ChevronDown
                          className={`w-4 h-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                            open ? 'rotate-180 text-orange-500' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      <AnimatePresence initial={false}>
                        {open && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.18, ease: RS_EASE }}
                            className="overflow-hidden border-t border-slate-200/70 dark:border-white/[0.07]"
                          >
                            <div className="p-1.5 space-y-0.5">
                              {items.map((item) => {
                                const Icon = item.icon;
                                const active = activeSection === item.id;
                                const badge = getItemBadge(item.id);
                                return (
                                  <a
                                    key={item.id}
                                    href={getSectionHref(item.id)}
                                    onClick={(e) => handleNavLinkClick(e, item.id, true)}
                                    className={`w-full min-h-[42px] px-3 py-2 rounded-lg flex items-center gap-3 text-sm font-medium transition-all duration-150 no-underline ${
                                      active
                                        ? 'bg-orange-500/12 text-orange-600 dark:text-orange-400 border border-orange-500/25 font-semibold'
                                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06]'
                                    }`}
                                  >
                                    <Icon
                                      className="pointer-events-none w-4 h-4 shrink-0 opacity-80"
                                      aria-hidden="true"
                                    />
                                    <span className="pointer-events-none flex-1 text-left">
                                      {t(item.labelKey)}
                                    </span>
                                    {badge && (
                                      <span
                                        title={String(badge.count)}
                                        className={`pointer-events-none px-1.5 py-0.5 rounded-md text-white text-xs font-mono tabular-nums font-bold ${
                                          badge.danger ? 'bg-rose-500' : 'bg-orange-500'
                                        }`}
                                      >
                                        {formatBadgeCount(badge.count)}
                                      </span>
                                    )}
                                  </a>
                                );
                              })}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}

                <div className="pt-3 border-t border-slate-200 dark:border-white/[0.08] space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenScanner();
                      setMobileMoreOpen(false);
                    }}
                    className="rs-btn-secondary w-full min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2"
                  >
                    <ScanLine className="w-4 h-4 text-emerald-500" aria-hidden="true" />
                    <span>{language === 'hi' ? 'बारकोड स्कैनर खोलें' : 'Scanner Ready [USB/BT]'}</span>
                  </button>

                  {pendingCount > 0 && isOnline && (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => {
                        onSyncNow();
                        setMobileMoreOpen(false);
                      }}
                      className="rs-btn-primary w-full min-h-[44px] px-4 py-2 rounded-lg text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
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
                    className="rs-btn-secondary w-full min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center justify-center gap-2"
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
