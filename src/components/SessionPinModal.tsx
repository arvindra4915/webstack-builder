import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Clock, KeyRound, Lock, ShieldAlert, Unlock, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { createTranslator } from '../i18n/translations.ts';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  getPinLockoutRemainingSeconds,
  readPinAttemptState,
  verifyStoredPin,
} from '../lib/sessionSecurity.ts';
import type { Language } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';

interface SessionPinModalProps {
  t?: (key: TranslationKey) => string;
  language?: Language;
  isOpen: boolean;
  scopeId: string;
  hasPinConfigured: boolean;
  lockReason: 'manual' | 'inactivity';
  userName: string;
  onUnlocked: () => void;
  onContinueReadOnly: () => void;
  onReauthenticate: () => void;
}

export function SessionPinModal({
  t: tProp,
  language = 'en',
  isOpen,
  scopeId,
  hasPinConfigured,
  lockReason,
  userName,
  onUnlocked,
  onContinueReadOnly,
  onReauthenticate,
}: SessionPinModalProps) {
  const t = tProp ?? createTranslator(language);
  const [pin, setPin] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  // Sync lockout timer whenever modal opens or ticks
  useEffect(() => {
    if (!isOpen || !hasPinConfigured) return;

    const refreshCountdown = () => {
      const state = readPinAttemptState(scopeId);
      const sec = getPinLockoutRemainingSeconds(state);
      setLockoutSeconds(sec);
      if (sec === 0) {
        setError((prev) =>
          prev &&
          (prev.toLowerCase().includes('locked for') || prev.includes('सेकंड'))
            ? null
            : prev
        );
      }
    };

    refreshCountdown();
    const timer = window.setInterval(refreshCountdown, 500);
    return () => window.clearInterval(timer);
  }, [isOpen, hasPinConfigured, scopeId]);

  useEffect(() => {
    if (!isOpen) {
      setPin('');
      setError(null);
    }
  }, [isOpen]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!hasPinConfigured || lockoutSeconds > 0) return;
    if (!pin.trim()) {
      setError(t('enterFourToEightPinErr'));
      return;
    }

    setVerifying(true);
    setError(null);
    try {
      const res = await verifyStoredPin(scopeId, pin, language);
      if (res.ok) {
        setPin('');
        setLockoutSeconds(0);
        onUnlocked();
        return;
      }
      setPin('');
      setLockoutSeconds(res.remainingLockoutSeconds);
      setError(res.error ?? t('incorrectPinErr'));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15, ease: RS_EASE }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-pin-modal-title"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            className="w-full max-w-md rs-surface rounded-xl p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200/70 dark:border-blue-800/60 flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5 text-blue-700 dark:text-blue-400" />
                </div>
                <div>
                  <h2
                    id="session-pin-modal-title"
                    className="text-base font-display font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {lockReason === 'inactivity' ? t('pinInactivityTitle') : t('pinManualTitle')}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {lockReason === 'inactivity'
                      ? t('pinAutoLockDesc')
                      : `${t('lockedByPrefix')} ${userName}${t('lockedBySuffix')}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onContinueReadOnly}
                aria-label={t('browseReadOnlyAria')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {hasPinConfigured ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="session-unlock-pin"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    {t('enterSecurityPinLabel')}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="session-unlock-pin"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      disabled={verifying || lockoutSeconds > 0}
                      placeholder={t('pinInputPlaceholder')}
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      className="rs-input w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl text-base font-mono tracking-[0.2em] disabled:opacity-60"
                      autoFocus
                    />
                  </div>
                </div>

                {lockoutSeconds > 0 && (
                  <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 flex items-center gap-2.5 text-xs text-rose-800 dark:text-rose-300">
                    <Clock className="w-4 h-4 shrink-0" />
                    <span>
                      {t('pinLockedForLabel')}{' '}
                      <strong className="font-mono tabular-nums">
                        {lockoutSeconds}
                        {t('secondsShort')}
                      </strong>
                      .
                    </span>
                  </div>
                )}

                {error && lockoutSeconds === 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex items-center gap-2 text-xs text-amber-900 dark:text-amber-300">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={onContinueReadOnly}
                    className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-xs font-medium"
                  >
                    {t('stayReadOnlyBtn')}
                  </button>
                  <button
                    type="submit"
                    disabled={verifying || lockoutSeconds > 0 || pin.length < 4}
                    className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>{verifying ? t('verifyingPin') : t('unlockFullAccessBtn')}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t('noPinConfiguredNotice')}
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={onContinueReadOnly}
                    className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-xs font-medium"
                  >
                    {t('stayReadOnlyBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={onReauthenticate}
                    className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>{t('signInToUnlockBtn')}</span>
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
