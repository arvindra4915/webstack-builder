import { useRef, useState } from 'react';
import { Download, ShieldAlert, Upload } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import type {
  BackupSnapshot,
  Movement,
  Part,
  Rack,
  StockBalance,
  UserProfile,
  WorkspaceSettings,
} from '../types/rackstock.ts';

interface BackupRestoreViewProps {
  t: (key: TranslationKey) => string;
  currentUser: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  settings: WorkspaceSettings | null;
  saving: boolean;
  onExportBackupLogged: () => Promise<void>;
  onRestoreBackup: (snapshot: BackupSnapshot) => Promise<void>;
}

export function BackupRestoreView({
  t,
  currentUser,
  parts,
  racks,
  balances,
  movements,
  settings,
  saving,
  onExportBackupLogged,
  onRestoreBackup,
}: BackupRestoreViewProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [parsedSnapshot, setParsedSnapshot] = useState<BackupSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const orgId = currentUser.organizationId || 'store';
    const snapshot: BackupSnapshot = {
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
      parts: parts.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
      racks: racks.map(({ createdAt: _c, updatedAt: _u, createdBy: _cb, ...rest }) => rest),
      stockBalances: balances.map(
        ({ createdAt: _c, updatedAt: _u, updatedBy: _ub, ...rest }) => rest
      ),
      movements: movements.map(({ createdAt: _c, ...rest }) => rest),
    };

    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rackstock-backup-${orgId}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    await onExportBackupLogged();
  };

  const handleSelectFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<BackupSnapshot>;
      if (
        parsed.app !== 'RackStock' ||
        !Array.isArray(parsed.parts) ||
        !Array.isArray(parsed.racks) ||
        !Array.isArray(parsed.stockBalances)
      ) {
        setError(t('invalidBackupError'));
        setParsedSnapshot(null);
        return;
      }
      setParsedSnapshot(parsed as BackupSnapshot);
    } catch {
      setError(t('invalidBackupError'));
      setParsedSnapshot(null);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!parsedSnapshot) return;
    await onRestoreBackup(parsedSnapshot);
    setParsedSnapshot(null);
  };

  return (
    <div className="space-y-6">
      <div className="rs-reveal">
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('backupTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('backupSubtitle')}
        </p>
      </div>

      <div className="rs-reveal rs-stagger-1 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rs-card-interactive rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <h2 className="text-base font-display font-semibold">{t('backupExportTitle')}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('backupExportDesc')}
            </p>
            <p className="text-xs font-mono tabular-nums text-slate-500 pt-1">
              {parts.length} {t('distinctParts')} · {racks.length} {t('kpiRacks')} ·{' '}
              {movements.length} {t('tabMovements')}
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() => void handleDownloadBackup()}
              className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>{t('downloadBackupBtn')}</span>
            </button>
          </div>
        </section>

        <section className="rs-card-interactive rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <h2 className="text-base font-display font-semibold">{t('backupRestoreTitle')}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('backupRestoreDesc')}
            </p>
            {error && <p className="text-xs text-red-700 dark:text-red-400">{error}</p>}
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

      {parsedSnapshot && (
        <section className="rs-reveal rs-surface border-blue-200/80 dark:border-blue-800/80 rounded-2xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-display font-semibold">{t('restorePreviewTitle')}</h2>
            <p className="mt-1 text-xs font-mono text-slate-500">
              {parsedSnapshot.exportedAt} · {parsedSnapshot.exportedBy}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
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
              onClick={() => setParsedSnapshot(null)}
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
