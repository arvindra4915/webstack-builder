/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  Ban,
  Building2,
  Clock,
  Eye,
  EyeOff,
  Layers,
  LogOut,
  Monitor,
  Moon,
  ShieldAlert,
  Sun,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { RS_EASE } from './MotionPrimitives.tsx';
import type { TranslationKey } from '../i18n/translations.ts';
import type {
  Language,
  StoreRegistrationRequest,
  ThemeMode,
} from '../types/rackstock.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export interface RegisterStorePayload {
  storeName: string;
  adminName: string;
  mobile: string;
  email: string;
  password: string;
  address: string;
}

interface AuthScreenProps {
  t: (key: TranslationKey) => string;
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  signingIn: boolean;
  error: string | null;
  deactivated?: boolean;
  storeSuspended?: boolean;
  suspendedStoreName?: string | null;
  approvalStatus?: 'pending' | 'rejected' | null;
  pendingUserInfo?: { email: string; displayName: string } | null;
  registrationRequest?: StoreRegistrationRequest | null;
  rememberedSession?: { email: string; displayName: string } | null;
  onContinueRemembered?: () => void;
  onForgetRemembered?: () => void;
  onSignIn: (email: string, pass: string, remember: boolean) => void;
  onRegisterStore: (payload: RegisterStorePayload) => void;
  onGoogleSignIn: (remember: boolean) => void;
  onSignOut?: () => void;
}

export function AuthScreen({
  t,
  language,
  onChangeLanguage,
  theme,
  onChangeTheme,
  signingIn,
  error,
  deactivated = false,
  storeSuspended = false,
  suspendedStoreName = null,
  approvalStatus = null,
  pendingUserInfo = null,
  registrationRequest = null,
  rememberedSession = null,
  onContinueRemembered,
  onForgetRemembered,
  onSignIn,
  onRegisterStore,
  onGoogleSignIn,
  onSignOut,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'registerStore'>('login');
  const [storeNameInput, setStoreNameInput] = useState('');
  const [adminNameInput, setAdminNameInput] = useState('');
  const [mobileInput, setMobileInput] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [emailInput, setEmailInput] = useState(() => {
    try {
      return window.localStorage.getItem('rackstock_last_userid') || '';
    } catch {
      return '';
    }
  });
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberLogin, setRememberLogin] = useState(() => {
    try {
      return window.localStorage.getItem('rackstock_remember_login') === 'true';
    } catch {
      return false;
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const email = emailInput.trim();
    const pass = passwordInput.trim();
    if (!email || !pass) return;

    try {
      window.localStorage.setItem('rackstock_last_userid', email);
      window.localStorage.setItem('rackstock_remember_login', rememberLogin ? 'true' : 'false');
    } catch {
      // ignore
    }

    if (mode === 'registerStore') {
      onRegisterStore({
        storeName: storeNameInput.trim(),
        adminName: adminNameInput.trim(),
        mobile: mobileInput.trim(),
        email,
        password: pass,
        address: addressInput.trim(),
      });
    } else {
      onSignIn(email, pass, rememberLogin);
    }
  };

  const isStatusGate =
    approvalStatus === 'pending' ||
    approvalStatus === 'rejected' ||
    storeSuspended ||
    deactivated;

  return (
    <div className="min-h-screen flex flex-col justify-between rs-auth-bg text-slate-900 dark:text-slate-100">
      {/* Top Utility Bar */}
      <motion.header
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: RS_EASE }}
        className="w-full max-w-5xl mx-auto px-5 py-4 flex items-center justify-between gap-4"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl rs-btn-primary text-white flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" aria-hidden="true" />
          </div>
          <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap">
            {t('appName')}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Language Switcher */}
          <div
            role="group"
            aria-label={t('languageSettingTitle')}
            className="inline-flex p-0.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 backdrop-blur-md shadow-xs"
          >
            <button
              type="button"
              onClick={() => onChangeLanguage('en')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-all duration-150 ${
                language === 'en'
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onChangeLanguage('hi')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-all duration-150 ${
                language === 'hi'
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              हिन्दी
            </button>
          </div>

          {/* Theme Switcher */}
          <div
            role="group"
            aria-label={t('themeSettingTitle')}
            className="inline-flex p-0.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 backdrop-blur-md shadow-xs"
          >
            {(
              [
                { id: 'light', icon: Sun, label: t('themeLight') },
                { id: 'dark', icon: Moon, label: t('themeDark') },
                { id: 'system', icon: Monitor, label: t('themeSystem') },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeTheme(opt.id)}
                  aria-label={opt.label}
                  title={opt.label}
                  className={`p-1.5 rounded-lg transition-all duration-150 ${
                    theme === opt.id
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>
        </div>
      </motion.header>

      {/* Main Centered Panel */}
      <main className="flex-1 flex items-center justify-center px-5 py-8">
        <motion.div
          layout
          initial={{ opacity: 0, scale: 0.945, y: 16 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.38, ease: RS_EASE }}
          className={`w-full ${
            mode === 'registerStore' && !isStatusGate ? 'max-w-lg' : 'max-w-md'
          } rs-surface rounded-2xl p-6 sm:p-8 space-y-6 backdrop-blur-xl`}
        >
          {approvalStatus === 'pending' ? (
            <motion.div
              key="gate-pending"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.25, ease: RS_EASE }}
              className="space-y-4 text-center"
            >
              <div className="w-12 h-12 rounded-2xl bg-amber-100/90 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center mx-auto">
                <Clock className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {t('approvalPendingTitle')}
                </h1>
                {registrationRequest?.storeName && (
                  <p className="text-sm font-semibold text-blue-700 dark:text-blue-400 inline-flex items-center gap-1.5 justify-center">
                    <Building2 className="w-4 h-4" />
                    <span>{registrationRequest.storeName}</span>
                  </p>
                )}
                {pendingUserInfo && (
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                    {pendingUserInfo.displayName} · {pendingUserInfo.email}
                  </p>
                )}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t('approvalPendingBody')}
              </p>
              <div className="p-3.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-300">
                {t('approvalPendingHint')}
              </div>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </motion.div>
          ) : approvalStatus === 'rejected' ? (
            <motion.div
              key="gate-rejected"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.25, ease: RS_EASE }}
              className="space-y-4 text-center"
            >
              <XCircle className="w-10 h-10 text-red-600 dark:text-red-400 mx-auto" />
              <div className="space-y-1.5">
                <h1 className="text-xl font-bold tracking-tight">
                  {t('approvalRejectedTitle')}
                </h1>
                {registrationRequest?.storeName && (
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    {registrationRequest.storeName}
                  </p>
                )}
                {pendingUserInfo && (
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                    {pendingUserInfo.email}
                  </p>
                )}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t('approvalRejectedBody')}
              </p>
              {registrationRequest?.rejectionReason && (
                <div className="p-3.5 rounded-xl bg-red-50/90 dark:bg-red-950/40 border border-red-200/80 dark:border-red-900 text-xs text-red-800 dark:text-red-300 text-left">
                  <span className="font-semibold">Reason: </span>
                  {registrationRequest.rejectionReason}
                </div>
              )}
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </motion.div>
          ) : storeSuspended ? (
            <motion.div
              key="gate-suspended"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.25, ease: RS_EASE }}
              className="space-y-4 text-center"
            >
              <div className="w-12 h-12 rounded-2xl bg-red-100/90 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
                <Ban className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">
                  {t('storeSuspendedTitle')}
                </h1>
                {suspendedStoreName && (
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                    {suspendedStoreName}
                  </p>
                )}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t('storeSuspendedBody')}
              </p>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </motion.div>
          ) : deactivated ? (
            <motion.div
              key="gate-deactivated"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.25, ease: RS_EASE }}
              className="space-y-4 text-center"
            >
              <ShieldAlert className="w-10 h-10 text-red-600 dark:text-red-400 mx-auto" />
              <h1 className="text-xl font-bold tracking-tight">
                {t('accountDisabledTitle')}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t('accountDisabledBody')}
              </p>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </motion.div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Mode Switcher Tabs with Smooth Sliding Pill */}
              <div
                role="tablist"
                className="relative grid grid-cols-2 p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => setMode('login')}
                  className={`relative z-10 min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                    mode === 'login'
                      ? 'text-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {mode === 'login' && (
                    <motion.span
                      layoutId="rs-auth-tab-pill"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                      className="absolute inset-0 -z-10 rounded-lg bg-white dark:bg-slate-900 shadow-xs border border-slate-200/70 dark:border-slate-700/70"
                    />
                  )}
                  {t('loginTab')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'registerStore'}
                  onClick={() => setMode('registerStore')}
                  className={`relative z-10 min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                    mode === 'registerStore'
                      ? 'text-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {mode === 'registerStore' && (
                    <motion.span
                      layoutId="rs-auth-tab-pill"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                      className="absolute inset-0 -z-10 rounded-lg bg-white dark:bg-slate-900 shadow-xs border border-slate-200/70 dark:border-slate-700/70"
                    />
                  )}
                  {t('registerStoreTab')}
                </button>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={mode}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.2, ease: RS_EASE }}
                  className="space-y-1.5"
                >
                  <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                    {t('appSubtitle')}
                  </p>
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                    {mode === 'registerStore' ? t('registerStoreTitle') : t('signInTitle')}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {mode === 'registerStore' ? t('registerStoreSubtitle') : t('signInSubtitle')}
                  </p>
                </motion.div>
              </AnimatePresence>

              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.2, ease: RS_EASE }}
                  className="p-3.5 rounded-xl bg-red-50/90 dark:bg-red-950/40 border border-red-200/80 dark:border-red-900 text-xs text-red-800 dark:text-red-300"
                >
                  {t('authErrorPrefix')}: {error}
                </motion.div>
              )}

              {mode === 'login' && rememberedSession && onContinueRemembered && (
                <div className="p-4 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/60 dark:bg-blue-950/30 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <UserCheck className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-blue-900 dark:text-blue-200">
                        Remembered Session Ready
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                        {rememberedSession.displayName} ({rememberedSession.email})
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={signingIn}
                    onClick={onContinueRemembered}
                    className="rs-btn-primary w-full min-h-[42px] px-4 py-2 rounded-xl text-white text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <span>Continue as {rememberedSession.displayName}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  {onForgetRemembered && (
                    <button
                      type="button"
                      onClick={onForgetRemembered}
                      className="w-full text-center text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      Switch account / Sign out remembered session
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-4">
                {mode === 'registerStore' && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.24, ease: RS_EASE }}
                    className="space-y-4"
                  >
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('storeNameLabel')}
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={120}
                        value={storeNameInput}
                        onChange={(e) => setStoreNameInput(e.target.value)}
                        placeholder={t('storeNamePlaceholder')}
                        className="rs-input w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('adminNameLabel')}
                        </label>
                        <input
                          type="text"
                          required
                          maxLength={120}
                          value={adminNameInput}
                          onChange={(e) => setAdminNameInput(e.target.value)}
                          placeholder={t('adminNamePlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          {t('mobileLabel')}
                        </label>
                        <input
                          type="tel"
                          required
                          minLength={6}
                          maxLength={30}
                          value={mobileInput}
                          onChange={(e) => setMobileInput(e.target.value)}
                          placeholder={t('mobilePlaceholder')}
                          className="rs-input w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('storeAddressLabel')}
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={300}
                        value={addressInput}
                        onChange={(e) => setAddressInput(e.target.value)}
                        placeholder={t('storeAddressPlaceholder')}
                        className="rs-input w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>
                  </motion.div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Email ID / User ID
                  </label>
                  <input
                    type="email"
                    required
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="user@example.com"
                    className="rs-input w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="••••••••"
                      className="rs-input w-full min-h-[42px] px-3.5 py-2 pr-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/80 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {mode === 'login' && (
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-slate-300 select-none">
                      <input
                        type="checkbox"
                        checked={rememberLogin}
                        onChange={(e) => setRememberLogin(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>Remember Login</span>
                    </label>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={signingIn}
                  className="rs-btn-primary w-full min-h-[46px] px-4 py-2.5 rounded-xl text-white text-sm font-semibold inline-flex items-center justify-center gap-2.5 disabled:opacity-60"
                >
                  <span>
                    {signingIn
                      ? t('signingIn')
                      : mode === 'registerStore'
                        ? t('submitRegistrationBtn')
                        : t('loginTab')}
                  </span>
                </button>

                <div className="flex items-center justify-between pt-3 border-t border-slate-200/80 dark:border-slate-800 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      setMode(mode === 'registerStore' ? 'login' : 'registerStore')
                    }
                    className="text-blue-700 dark:text-blue-400 font-medium hover:underline"
                  >
                    {mode === 'registerStore'
                      ? 'Already have an account? Sign In'
                      : 'New business? Register your store'}
                  </button>

                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => onGoogleSignIn(rememberLogin)}
                      className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:underline transition-colors"
                    >
                      Or use Google
                    </button>
                  )}
                </div>

                <div className="flex justify-center pt-1">
                  <PWAInstallButton t={t} compact />
                </div>
              </div>
            </form>
          )}
        </motion.div>
      </main>

      <footer className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
        {t('appName')} · {t('appSubtitle')}
      </footer>
    </div>
  );
}
