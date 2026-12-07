import { useState } from 'react';
import { Check, Download, Share } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import type { TranslationKey } from '../i18n/translations.ts';

interface PWAInstallButtonProps {
  t: (key: TranslationKey) => string;
  compact?: boolean;
}

export function PWAInstallButton({ t, compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    if (compact) return null;
    return (
      <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <Check className="w-4 h-4" aria-hidden="true" />
        <span>{t('appInstalledLabel')}</span>
      </div>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'w-full min-h-[40px] px-3 py-2 rounded-xl border border-blue-200/80 dark:border-blue-800/80 bg-blue-50/80 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 text-xs font-semibold inline-flex items-center justify-center gap-2 hover:bg-blue-100/80 dark:hover:bg-blue-950/70 transition-all active:scale-[0.985] whitespace-nowrap'
            : 'rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap'
        }
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{t('installApp')}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'rs-btn-secondary w-full min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-2 whitespace-nowrap'
              : 'rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap'
          }
        >
          <Share className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{t('installOnIOS')}</span>
        </button>

        {showIOSGuide && (
          <div
            className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowIOSGuide(false);
            }}
          >
            <div className="rs-modal-zoom rs-surface w-full max-w-sm rounded-2xl p-6 space-y-4 shadow-2xl">
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('iosInstallTitle')}
              </h3>
              <ol className="list-decimal list-inside space-y-2 text-sm text-slate-600 dark:text-slate-300">
                <li>{t('iosInstallStep1')}</li>
                <li>{t('iosInstallStep2')}</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="rs-btn-secondary w-full min-h-[42px] rounded-xl text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                {t('close')}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
