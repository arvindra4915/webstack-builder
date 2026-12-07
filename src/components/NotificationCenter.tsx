import { useState, useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bell, ShieldCheck, Users, Package, X } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type { NavSection, UserProfile } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';

interface NotificationCenterProps {
  t: (key: TranslationKey) => string;
  user: UserProfile;
  pendingStoresCount: number;
  pendingApprovalsCount: number;
  lowStockCount: number;
  onNavigate: (section: NavSection) => void;
}

export function NotificationCenter({
  t,
  user,
  pendingStoresCount,
  pendingApprovalsCount,
  lowStockCount,
  onNavigate,
}: NotificationCenterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(false);

  const totalAlerts = pendingStoresCount + pendingApprovalsCount + lowStockCount;

  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        setPermissionGranted(true);
      } else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then((perm) => {
          if (perm === 'granted') setPermissionGranted(true);
        }).catch(() => {});
      }
    }
  }, []);

  // Trigger browser push notification when new items arrive
  useEffect(() => {
    if (!permissionGranted || totalAlerts === 0) return;
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      if (pendingStoresCount > 0) {
        try {
          new Notification('RackStock Platform Alert', {
            body: `${pendingStoresCount} new store registration(s) waiting for your approval.`,
            icon: '/icon.svg',
          });
        } catch {
          // Ignore
        }
      } else if (pendingApprovalsCount > 0) {
        try {
          new Notification('RackStock Store Alert', {
            body: `${pendingApprovalsCount} new staff account(s) waiting for approval.`,
            icon: '/icon.svg',
          });
        } catch {
          // Ignore
        }
      }
    }
  }, [pendingStoresCount, pendingApprovalsCount, permissionGranted]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-label="Notifications"
        aria-expanded={isOpen}
        className="rs-btn-secondary relative min-h-[38px] min-w-[38px] rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/90 dark:bg-slate-900/90 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-300 shadow-xs"
      >
        <Bell className="w-4 h-4" />
        {totalAlerts > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-600 text-white text-[10px] font-mono font-bold flex items-center justify-center tabular-nums shadow-xs ring-2 ring-white dark:ring-slate-900">
            {totalAlerts}
          </span>
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, scale: 0.93, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: -6 }}
            transition={{ duration: 0.2, ease: RS_EASE }}
            style={{ transformOrigin: 'top right' }}
            className="absolute right-0 mt-2.5 w-80 sm:w-96 bg-white/98 dark:bg-slate-900/98 backdrop-blur-xl border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-2xl z-50 overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/40">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-xs font-semibold tracking-tight text-slate-800 dark:text-slate-100">
                  Notifications &amp; Alerts
                </h3>
                {totalAlerts > 0 && (
                  <span className="text-xs font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                    · {totalAlerts}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {totalAlerts === 0 ? (
                <div className="p-7 text-center text-slate-500 dark:text-slate-400">
                  <Bell className="w-8 h-8 mx-auto mb-2 text-slate-300 dark:text-slate-700 stroke-1" />
                  <p>No new notifications or pending approvals.</p>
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
                          {pendingStoresCount} Store Registration Request(s)
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          New workshop stores are waiting for Platform Owner approval.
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
                          {pendingApprovalsCount} Staff Account Approval(s)
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          New staff members are waiting for your role assignment and activation.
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
                          {lowStockCount} Low Stock Alert(s)
                        </p>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                          Certain spare parts have fallen below minimum stock thresholds.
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
