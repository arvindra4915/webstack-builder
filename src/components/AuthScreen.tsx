/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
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
  RefreshCw,
  ShieldAlert,
  Sun,
  UserCheck,
  XCircle,
} from 'lucide-react';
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
  onForgotPassword?: (email: string) => Promise<void>;
  onSignOut?: () => void;
  pwaUpdateAvailable?: boolean;
  onApplyPwaUpdate?: () => void;
  onDismissPwaUpdate?: () => void;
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
  onForgotPassword,
  onSignOut,
  pwaUpdateAvailable = false,
  onApplyPwaUpdate,
  onDismissPwaUpdate,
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
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNotice, setResetNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [rememberLogin, setRememberLogin] = useState(() => {
    try {
      return window.localStorage.getItem('rackstock_remember_login') !== 'false';
    } catch {
      return true;
    }
  });

  const handleForgotPasswordClick = async () => {
    if (!onForgotPassword || resetBusy) return;
    const email = emailInput.trim();
    if (!email || !email.includes('@')) {
      setResetNotice({
        tone: 'error',
        text:
          language === 'hi'
            ? 'पासवर्ड रीसेट लिंक पाने के लिए कृपया पहले अपना ईमेल दर्ज करें।'
            : 'Please enter your email address above to receive a password reset link.',
      });
      return;
    }
    setResetBusy(true);
    setResetNotice(null);
    try {
      await onForgotPassword(email);
      setResetNotice({
        tone: 'success',
        text:
          language === 'hi'
            ? `${email} पर पासवर्ड रीसेट ईमेल भेज दिया गया है। इनबॉक्स या स्पैम फ़ोल्डर देखें।`
            : `Password reset email sent to ${email}. Check your inbox or spam folder.`,
      });
    } catch (err) {
      setResetNotice({
        tone: 'error',
        text:
          err instanceof Error
            ? err.message
            : language === 'hi'
              ? 'पासवर्ड रीसेट ईमेल भेजने में समस्या हुई।'
              : 'Could not send password reset email.',
      });
    } finally {
      setResetBusy(false);
    }
  };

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
      <header className="w-full max-w-5xl mx-auto px-5 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg rs-btn-primary text-white flex items-center justify-center shrink-0">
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
            className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
          >
            <button
              type="button"
              onClick={() => onChangeLanguage('en')}
              className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-150 ${
                language === 'en'
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onChangeLanguage('hi')}
              className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-150 ${
                language === 'hi'
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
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
            className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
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
                  className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-md transition-colors duration-150 ${
                    theme === opt.id
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {pwaUpdateAvailable && (
        <div className="w-full max-w-5xl mx-auto px-5">
          <div className="bg-blue-50/95 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-900 rounded-xl px-4 py-2.5 text-xs text-blue-950 dark:text-blue-100 flex flex-wrap items-center justify-between gap-2.5">
            <span className="inline-flex items-center gap-2 font-medium">
              <RefreshCw className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>
                {language === 'hi'
                  ? 'RackStock का नया अपडेट तैयार है। कृपया रीलोड करें।'
                  : 'A newer version of RackStock is ready to load.'}
              </span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {onApplyPwaUpdate && (
                <button
                  type="button"
                  onClick={onApplyPwaUpdate}
                  className="px-3 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                >
                  {language === 'hi' ? 'रीलोड करें' : 'Reload Now'}
                </button>
              )}
              {onDismissPwaUpdate && (
                <button
                  type="button"
                  onClick={onDismissPwaUpdate}
                  className="px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-xs font-medium transition-colors"
                >
                  {language === 'hi' ? 'बाद में' : 'Later'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Centered Panel */}
      <main className="flex-1 flex items-center justify-center px-5 py-8">
        <div
          className={`w-full ${
            mode === 'registerStore' && !isStatusGate ? 'max-w-lg' : 'max-w-md'
          } rs-surface rounded-xl p-6 sm:p-8 space-y-6`}
        >
          {approvalStatus === 'pending' ? (
            <div className="space-y-4 text-center">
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
            </div>
          ) : approvalStatus === 'rejected' ? (
            <div className="space-y-4 text-center">
              <XCircle className="w-10 h-10 text-rose-600 dark:text-rose-400 mx-auto" />
              <div className="space-y-1.5">
                <h1 className="text-xl font-display font-bold tracking-tight">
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
                <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-300 text-left">
                  <span className="font-semibold">{t('reasonLabel')} </span>
                  {registrationRequest.rejectionReason}
                </div>
              )}
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </div>
          ) : storeSuspended ? (
            <div className="space-y-4 text-center">
              <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
                <Ban className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-display font-bold tracking-tight">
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
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </div>
          ) : deactivated ? (
            <div className="space-y-4 text-center">
              <ShieldAlert className="w-10 h-10 text-rose-600 dark:text-rose-400 mx-auto" />
              <h1 className="text-xl font-display font-bold tracking-tight">
                {t('accountDisabledTitle')}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t('accountDisabledBody')}
              </p>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rs-btn-secondary w-full min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{t('signOut')}</span>
                </button>
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Mode Switcher Tabs */}
              <div
                role="tablist"
                className="grid grid-cols-2 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => setMode('login')}
                  className={`min-h-[40px] rounded-md text-xs font-semibold transition-colors duration-150 ${
                    mode === 'login'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t('loginTab')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'registerStore'}
                  onClick={() => setMode('registerStore')}
                  className={`min-h-[40px] rounded-md text-xs font-semibold transition-colors duration-150 ${
                    mode === 'registerStore'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t('registerStoreTab')}
                </button>
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                  {t('appSubtitle')}
                </p>
                <h1 className="text-2xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {mode === 'registerStore' ? t('registerStoreTitle') : t('signInTitle')}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {mode === 'registerStore' ? t('registerStoreSubtitle') : t('signInSubtitle')}
                </p>
              </div>

              {error && (
                <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-300">
                  {t('authErrorPrefix')}: {error}
                </div>
              )}

              {mode === 'login' && rememberedSession && onContinueRemembered && (
                <div className="p-4 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/60 dark:bg-blue-950/30 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <UserCheck className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-blue-900 dark:text-blue-200">
                        {t('rememberedSessionReady')}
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
                    <span>
                      {t('continueAsUser')} {rememberedSession.displayName}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  {onForgetRemembered && (
                    <button
                      type="button"
                      onClick={onForgetRemembered}
                      className="w-full text-center text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      {t('switchAccountSignOut')}
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-4">
                {mode === 'registerStore' && (
                  <div className="space-y-4">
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
                        className="rs-input w-full min-h-[44px] px-3.5 py-2 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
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
                          className="rs-input w-full min-h-[44px] px-3.5 py-2 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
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
                          className="rs-input w-full min-h-[44px] px-3.5 py-2 rounded-lg text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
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
                        className="rs-input w-full min-h-[44px] px-3.5 py-2 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('emailUserIdLabel')}
                  </label>
                  <input
                    type="email"
                    required
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder={t('emailUserIdPlaceholder')}
                    className="rs-input w-full min-h-[44px] px-3.5 py-2 rounded-lg text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    {t('passwordLabel')}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="••••••••"
                      className="rs-input w-full min-h-[44px] px-3.5 py-2 pr-10 rounded-lg text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors duration-150"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {mode === 'login' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-slate-300 select-none">
                        <input
                          type="checkbox"
                          checked={rememberLogin}
                          onChange={(e) => setRememberLogin(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>{t('rememberLoginLabel')}</span>
                      </label>
                      {onForgotPassword && (
                        <button
                          type="button"
                          onClick={handleForgotPasswordClick}
                          disabled={resetBusy}
                          className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                        >
                          {resetBusy
                            ? language === 'hi'
                              ? 'भेजा जा रहा है...'
                              : 'Sending...'
                            : language === 'hi'
                              ? 'पासवर्ड भूल गए?'
                              : 'Forgot password?'}
                        </button>
                      )}
                    </div>
                    {resetNotice && (
                      <div
                        className={`text-xs rounded-lg px-3 py-2 border ${
                          resetNotice.tone === 'success'
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {resetNotice.text}
                      </div>
                    )}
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
                      ? t('alreadyHaveAccountSignIn')
                      : t('newBusinessRegisterStore')}
                  </button>

                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => onGoogleSignIn(rememberLogin)}
                      className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:underline transition-colors"
                    >
                      {t('orUseGoogle')}
                    </button>
                  )}
                </div>

                <div className="flex justify-center pt-1">
                  <PWAInstallButton t={t} compact />
                </div>
              </div>
            </form>
          )}
        </div>
      </main>

      <footer className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
        {t('appName')} · {t('appSubtitle')}
      </footer>
    </div>
  );
}
