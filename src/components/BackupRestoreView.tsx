import { useRef, useState } from 'react';
import { CheckCircle2, Download, ShieldAlert, ShieldCheck, Upload } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type { BackupTrackerState } from '../lib/backupTracker.ts';
import { formatRelativeBackupTime } from '../lib/backupTracker.ts';
import {
  signBackupSnapshot,
  validateAndParseBackupJson,
} from '../lib/backupValidation.ts';
import type { ValidatedBackupResult } from '../lib/backupValidation.ts';
import { getIstDateIso } from '../lib/dateUtils.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import type {
  BackupSnapshot,
  CompanyProfile,
  Estimate,
  Language,
  LubricantDrum,
  Movement,
  Part,
  Rack,
  StockBalance,
  UserProfile,
  VehicleRegisterEntry,
  WorkspaceSettings,
} from '../types/rackstock.ts';

interface BackupRestoreViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  lubricantDrums?: LubricantDrum[];
  estimates?: Estimate[];
  vehicleEntries?: VehicleRegisterEntry[];
  companyProfile?: CompanyProfile | null;
  settings: WorkspaceSettings | null;
  backupStatus?: BackupTrackerState;
  saving: boolean;
  hasRecoverableLocalCache?: boolean;
  onSyncCachedDataToCloud?: () => Promise<void>;
  onExportBackupLogged: () => Promise<void>;
  onRestoreBackup: (snapshot: BackupSnapshot) => Promise<void>;
}

export function BackupRestoreView({
  t,
  language = 'en',
  currentUser,
  parts,
  racks,
  balances,
  movements,
  lubricantDrums = [],
  estimates = [],
  vehicleEntries = [],
  companyProfile = null,
  settings,
  backupStatus,
  saving,
  hasRecoverableLocalCache = false,
  onSyncCachedDataToCloud,
  onExportBackupLogged,
  onRestoreBackup,
}: BackupRestoreViewProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [validatedBackup, setValidatedBackup] = useState<ValidatedBackupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  if (!isAdminRole(currentUser.role)) {
    return (
      <div className="rs-reveal rs-surface rounded-2xl p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <ShieldAlert className="w-8 h-8 text-slate-400 mx-auto" />
        <h1 className="text-lg font-display font-semibold">{t('adminOnlyTitle')}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">{t('adminOnlyBody')}</p>
      </div>
    );
  }

  const handleDownloadBackup = async () => {
    setExporting(true);
    setError(null);
    try {
      const orgId = currentUser.organizationId || 'store';
      const baseSnapshot: BackupSnapshot = {
        app: 'RackStock',
        version: '2.0',
        organizationId: orgId,
        exportedAt: new Date().toISOString(),
        exportedBy: currentUser.displayName,
        counts: {
          parts: parts.length,
          racks: racks.length,
          stockBalances: balances.length,
          movements: movements.length,
          lubricantDrums: lubricantDrums.length,
          estimates: estimates.length,
          vehicleEntries: vehicleEntries.length,
        },
        settings: settings
          ? {
              workspaceId: settings.workspaceId,
              organizationId: orgId,
              organizationName: settings.organizationName,
              warehouseCode: settings.warehouseCode,
              defaultMinStock: settings.defaultMinStock,
              lowStockAlertPercent: settings.lowStockAlertPercent,
            }
          : null,
        companyProfile,
        parts: parts.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
        racks: racks.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
        stockBalances: balances.map(
          ({ createdAt: _c, updatedAt: _u, updatedBy: _ub, ...rest }) => rest
        ),
        movements: movements.map(({ createdAt: _c, ...rest }) => rest),
        lubricantDrums,
        estimates,
        vehicleEntries,
      };

      const signedSnapshot = await signBackupSnapshot(baseSnapshot);

      const blob = new Blob([JSON.stringify(signedSnapshot, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rackstock-backup-${orgId}-${getIstDateIso()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      await onExportBackupLogged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errorGeneric'));
    } finally {
      setExporting(false);
    }
  };

  const handleSelectFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const result = await validateAndParseBackupJson(text);
      setValidatedBackup(result);
    } catch (err) {
      if (language === 'hi') {
        setError(t('invalidBackupError'));
      } else {
        setError(err instanceof Error ? err.message : t('invalidBackupError'));
      }
      setValidatedBackup(null);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!validatedBackup) return;
    await onRestoreBackup(validatedBackup.snapshot);
    setValidatedBackup(null);
  };

  const parsedSnapshot = validatedBackup?.snapshot ?? null;

  return (
    <div className="space-y-6">
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('backupTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('backupSubtitle')}
          </p>
        </div>
        {backupStatus && (
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 text-xs self-start sm:self-auto">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                backupStatus.hasUnsavedChanges
                  ? 'bg-amber-500'
                  : backupStatus.lastBackupAt
                    ? 'bg-emerald-500'
                    : 'bg-slate-400'
              }`}
            />
            <span className="text-slate-600 dark:text-slate-300">
              {t('lastBackupLabel')}{' '}
              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                {formatRelativeBackupTime(backupStatus.lastBackupAt, language)}
              </strong>
            </span>
          </div>
        )}
      </div>

      {hasRecoverableLocalCache && onSyncCachedDataToCloud && (
        <section className="rs-reveal rs-surface border-amber-300 dark:border-amber-700 bg-amber-50/90 dark:bg-amber-950/40 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm sm:text-base font-display font-semibold text-amber-950 dark:text-amber-200">
              {language === 'hi'
                ? 'इस डिवाइस पर लोकल कैश डेटा मिला (क्लाउड डेटाबेस खाली है)'
                : 'Recoverable Local Device Data Found (Cloud Database Is Empty)'}
            </h2>
            <p className="text-xs sm:text-sm text-amber-900/90 dark:text-amber-300 leading-relaxed">
              {language === 'hi'
                ? `${parts.length} पार्ट्स, ${racks.length} रैक, ${balances.length} स्टॉक बैलेंस और ${vehicleEntries.length} जॉब कार्ड इस डिवाइस पर सुरक्षित हैं। इन्हें एक क्लिक में नए Cloudflare D1 क्लाउड पर अपलोड करें।`
                : `Found ${parts.length} parts, ${racks.length} racks, ${balances.length} stock balances, and ${vehicleEntries.length} job cards cached on this device. Upload them directly to your new Cloudflare D1 cloud database.`}
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onSyncCachedDataToCloud()}
            className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>
              {saving
                ? language === 'hi'
                  ? 'अपलोड हो रहा है...'
                  : 'Syncing to Cloud...'
                : language === 'hi'
                  ? 'लोकल डेटा क्लाउड पर सिंक करें'
                  : 'Sync Cached Data to Cloud'}
            </span>
          </button>
        </section>
      )}

      <div className="rs-reveal rs-stagger-1 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rs-card-interactive rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-display font-semibold">{t('backupExportTitle')}</h2>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                {t('sha256SignedBadge')}
              </span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('backupExportDesc')}
            </p>
            <p className="text-xs font-mono tabular-nums text-slate-500 pt-1">
              {parts.length} {t('distinctParts')} · {racks.length} {t('kpiRacks')} ·{' '}
              {movements.length} {t('tabMovements')} · {lubricantDrums.length} Oil Drums ·{' '}
              {estimates.length} Estimates · {vehicleEntries.length} Job Cards
            </p>
          </div>
          <div>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleDownloadBackup()}
              className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>{exporting ? t('signingBackupText') : t('downloadBackupBtn')}</span>
            </button>
          </div>
        </section>

        <section className="rs-card-interactive rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <h2 className="text-base font-display font-semibold">{t('backupRestoreTitle')}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('backupRestoreDesc')}
            </p>
            {error && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200/80 dark:border-red-900/70 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}
          </div>
          <div>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleSelectFile(e.target.files?.[0])}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Upload className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>{t('selectBackupFile')}</span>
            </button>
          </div>
        </section>
      </div>

      {parsedSnapshot && validatedBackup && (
        <section className="rs-reveal rs-surface border-blue-200/80 dark:border-blue-800/80 rounded-2xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-display font-semibold">{t('restorePreviewTitle')}</h2>
              <p className="mt-1 text-xs font-mono text-slate-500">
                {parsedSnapshot.exportedAt} · {parsedSnapshot.exportedBy}
              </p>
            </div>
            {validatedBackup.checksumVerified ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t('sha256VerifiedBadge')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-medium">
                <ShieldAlert className="w-3.5 h-3.5" />
                {t('legacyBackupBadge')}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-sm">
            <div>
              <p className="text-xs text-slate-500">{t('distinctParts')}</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.parts.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{t('kpiRacks')}</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.racks.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{t('currentBalance')}</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.stockBalances.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Oil Drums</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.lubricantDrums?.length ?? 0}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Estimates</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.estimates?.length ?? 0}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Job Cards</p>
              <p className="font-mono font-semibold tabular-nums">
                {parsedSnapshot.vehicleEntries?.length ?? 0}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleConfirmRestore()}
              className="rs-btn-primary min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {saving ? t('restoringText') : t('confirmRestoreBtn')}
            </button>
            <button
              type="button"
              onClick={() => setValidatedBackup(null)}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium"
            >
              {t('cancel')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

