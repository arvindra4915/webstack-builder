import { useState, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bell, ClipboardCheck, ShieldCheck, Users, Package, X } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type { NavSection, UserProfile } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';

interface NotificationCenterProps {
  t: (key: TranslationKey) => string;
  user: UserProfile;
  pendingStoresCount: number;
  pendingApprovalsCount: number;
  pendingAdjustmentRequestsCount?: number;
  lowStockCount: number;
  onNavigate: (section: NavSection) => void;
}

export function NotificationCenter({
  t,
  pendingStoresCount,
  pendingApprovalsCount,
  pendingAdjustmentRequestsCount = 0,
  lowStockCount,
  onNavigate,
}: NotificationCenterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    () =>
      typeof window !== 'undefined' && 'Notification' in window
        ? Notification.permission
        : 'unsupported'
  );
  const prevCountsRef = useRef<{
    initialized: boolean;
    pendingStoresCount: number;
    pendingApprovalsCount: number;
    pendingAdjustmentRequestsCount: number;
    lowStockCount: number;
  }>({
    initialized: false,
    pendingStoresCount: 0,
    pendingApprovalsCount: 0,
    pendingAdjustmentRequestsCount: 0,
    lowStockCount: 0,
  });

  const totalAlerts =
    pendingStoresCount +
    pendingApprovalsCount +
    pendingAdjustmentRequestsCount +
    lowStockCount;

  const handleEnableBrowserAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
    } catch {
      // Ignore permission prompt failures
    }
  };

  // Trigger deduplicated browser notification ONLY when alert counts genuinely increase (never on initial mount)
  useEffect(() => {
    const prev = prevCountsRef.current;
    if (!prev.initialized) {
      prevCountsRef.current = {
        initialized: true,
        pendingStoresCount,
        pendingApprovalsCount,
        pendingAdjustmentRequestsCount,
        lowStockCount,
      };
      return;
    }

    const storesIncreased = pendingStoresCount > prev.pendingStoresCount;
    const approvalsIncreased = pendingApprovalsCount > prev.pendingApprovalsCount;
    const adjustIncreased =
      pendingAdjustmentRequestsCount > prev.pendingAdjustmentRequestsCount;
    const lowStockIncreased = lowStockCount > prev.lowStockCount;

    prevCountsRef.current = {
      initialized: true,
      pendingStoresCount,
      pendingApprovalsCount,
      pendingAdjustmentRequestsCount,
      lowStockCount,
    };

    if (
      notifPermission !== 'granted' ||
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }

    if (storesIncreased) {
      try {
        new Notification(t('browserNotifPlatformTitle'), {
          body: `${pendingStoresCount} ${t('notifPendingStoresMsg')}`,
          icon: '/icon.svg',
          tag: 'rackstock-pending-stores',
        });
      } catch {
        // Ignore
      }
    } else if (adjustIncreased) {
      try {
        new Notification(t('browserNotifStoreTitle'), {
          body: `${pendingAdjustmentRequestsCount} pending stock adjustment request(s)`,
          icon: '/icon.svg',
          tag: 'rackstock-pending-adjustments',
        });
      } catch {
        // Ignore
      }
    } else if (approvalsIncreased) {
      try {
        new Notification(t('browserNotifStoreTitle'), {
          body: `${pendingApprovalsCount} ${t('notifPendingApprovalsMsg')}`,
          icon: '/icon.svg',
          tag: 'rackstock-pending-approvals',
        });
      } catch {
        // Ignore
      }
    } else if (lowStockIncreased) {
      try {
        new Notification(t('notificationsAndAlertsTitle'), {
          body: `${lowStockCount} ${t('notifLowStockAlertTitle')}`,
          icon: '/icon.svg',
          tag: 'rackstock-low-stock',
        });
      } catch {
        // Ignore
      }
    }
  }, [
    pendingStoresCount,
    pendingApprovalsCount,
    pendingAdjustmentRequestsCount,
    lowStockCount,
    notifPermission,
    t,
  ]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-label={t('notificationsTitle')}
        aria-expanded={isOpen}
        className="rs-btn-secondary relative h-9 w-9 rounded-lg flex items-center justify-center text-slate-700 dark:text-slate-200 transition-all duration-300 ease-in-out"
      >
        <Bell className="w-4 h-4" />
        {totalAlerts > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-orange-500 text-white text-[10px] font-mono font-bold flex items-center justify-center tabular-nums ring-2 ring-white dark:ring-[#0d1321] shadow-sm shadow-orange-500/40">
            {totalAlerts > 99 ? '99+' : totalAlerts}
          </span>
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: RS_EASE }}
            style={{ transformOrigin: 'top right' }}
            className="rs-glass-panel absolute right-0 mt-2 w-80 sm:w-96 rounded-xl z-50 overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between bg-slate-50/80 dark:bg-slate-900/60">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-orange-500 dark:text-orange-400" />
                <h3 className="text-xs font-semibold tracking-tight text-slate-800 dark:text-slate-100">
                  {t('notificationsAndAlertsTitle')}
                </h3>
                {totalAlerts > 0 && (
                  <span className="text-xs font-mono font-semibold tabular-nums text-orange-600 dark:text-orange-400">
                    · {totalAlerts}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label={t('close')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {notifPermission === 'default' && (
              <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-blue-50/60 dark:bg-blue-950/30 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-600 dark:text-slate-300">
                  Enable desktop alert popups for new requests
                </span>
                <button
                  type="button"
                  onClick={() => void handleEnableBrowserAlerts()}
                  className="px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-semibold shrink-0"
                >
                  Enable
                </button>
              </div>
            )}

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {totalAlerts === 0 ? (
                <div className="p-7 text-center text-slate-500 dark:text-slate-400">
                  <Bell className="w-8 h-8 mx-auto mb-2 text-slate-300 dark:text-slate-700 stroke-1" />
                  <p>{t('noNewNotificationsMsg')}</p>
                </div>
              ) : (
                <>
                  {pendingStoresCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('platform');
                        setIsOpen(false);
                      }}
                      className="w-full text-left p-3.5 hover:bg-amber-50/70 dark:hover:bg-amber-950/25 flex items-start gap-3 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-xl bg-amber-100/90 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                        <ShieldCheck className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {pendingStoresCount} {t('notifPlatformReqTitle')}
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          {t('notifPlatformReqBody')}
                        </p>
                      </div>
                    </button>
                  )}

                  {pendingAdjustmentRequestsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('adjustmentRequests');
                        setIsOpen(false);
                      }}
                      className="w-full text-left p-3.5 hover:bg-amber-50/70 dark:hover:bg-amber-950/25 flex items-start gap-3 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-xl bg-amber-100/90 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                        <ClipboardCheck className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {pendingAdjustmentRequestsCount} {t('navAdjustmentRequests')}
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          Pending physical stock adjustment requests awaiting approval.
                        </p>
                      </div>
                    </button>
                  )}

                  {pendingApprovalsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('users');
                        setIsOpen(false);
                      }}
                      className="w-full text-left p-3.5 hover:bg-amber-50/70 dark:hover:bg-amber-950/25 flex items-start gap-3 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-xl bg-amber-100/90 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                        <Users className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {pendingApprovalsCount} {t('notifStaffApprovalTitle')}
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          {t('notifStaffApprovalBody')}
                        </p>
                      </div>
                    </button>
                  )}

                  {lowStockCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('inventory');
                        setIsOpen(false);
                      }}
                      className="w-full text-left p-3.5 hover:bg-blue-50/70 dark:hover:bg-blue-950/25 flex items-start gap-3 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-xl bg-blue-100/90 dark:bg-blue-900/50 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0 mt-0.5">
                        <Package className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {lowStockCount} {t('notifLowStockAlertTitle')}
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          {t('notifLowStockAlertBody')}
                        </p>
                      </div>
                    </button>
                  )}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
