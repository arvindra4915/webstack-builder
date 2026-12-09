/**
 * Store-scoped offline backup safety tracker.
 *
 * Tracks `lastBackupAt` and `hasUnsavedChanges` per organization whenever stock,
 * parts, racks, transfers, or imports modify live data, and resets cleanly upon
 * JSON backup download or Excel inventory export.
 */

const STORAGE_PREFIX = 'rackstock_backup_tracker_v1::';

export interface BackupTrackerState {
  lastBackupAt: string | null;
  lastBackupType: 'json' | 'excel' | null;
  hasUnsavedChanges: boolean;
  changesSinceBackup: number;
  lastModifiedAt: string | null;
}

export const EMPTY_BACKUP_TRACKER: BackupTrackerState = {
  lastBackupAt: null,
  lastBackupType: null,
  hasUnsavedChanges: false,
  changesSinceBackup: 0,
  lastModifiedAt: null,
};

function getKey(organizationId: string): string {
  const safeOrg = organizationId.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
  return `${STORAGE_PREFIX}${safeOrg}`;
}

export function readBackupTracker(organizationId: string): BackupTrackerState {
  if (typeof window === 'undefined' || !organizationId) {
    return { ...EMPTY_BACKUP_TRACKER };
  }
  try {
    const raw = window.localStorage.getItem(getKey(organizationId));
    if (!raw) return { ...EMPTY_BACKUP_TRACKER };
    const parsed = JSON.parse(raw) as Partial<BackupTrackerState>;
    return {
      lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null,
      lastBackupType:
        parsed.lastBackupType === 'json' || parsed.lastBackupType === 'excel'
          ? parsed.lastBackupType
          : null,
      hasUnsavedChanges: Boolean(parsed.hasUnsavedChanges),
      changesSinceBackup:
        typeof parsed.changesSinceBackup === 'number' && parsed.changesSinceBackup >= 0
          ? Math.floor(parsed.changesSinceBackup)
          : 0,
      lastModifiedAt: typeof parsed.lastModifiedAt === 'string' ? parsed.lastModifiedAt : null,
    };
  } catch {
    return { ...EMPTY_BACKUP_TRACKER };
  }
}

export function writeBackupTracker(
  organizationId: string,
  state: BackupTrackerState
): BackupTrackerState {
  if (typeof window !== 'undefined' && organizationId) {
    try {
      window.localStorage.setItem(getKey(organizationId), JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }
  return state;
}

export function markInventoryChanged(
  organizationId: string,
  current?: BackupTrackerState
): BackupTrackerState {
  const base = current ?? readBackupTracker(organizationId);
  const next: BackupTrackerState = {
    ...base,
    hasUnsavedChanges: true,
    changesSinceBackup: base.changesSinceBackup + 1,
    lastModifiedAt: new Date().toISOString(),
  };
  return writeBackupTracker(organizationId, next);
}

export function markBackupCompleted(
  organizationId: string,
  backupType: 'json' | 'excel',
  current?: BackupTrackerState
): BackupTrackerState {
  const base = current ?? readBackupTracker(organizationId);
  const now = new Date().toISOString();
  const next: BackupTrackerState = {
    ...base,
    lastBackupAt: now,
    lastBackupType: backupType,
    hasUnsavedChanges: false,
    changesSinceBackup: 0,
  };
  return writeBackupTracker(organizationId, next);
}

import type { Language } from '../types/rackstock.ts';

export function formatRelativeBackupTime(
  iso: string | null,
  language: Language = 'en'
): string {
  const isHi = language === 'hi';
  if (!iso) return isHi ? 'अभी तक बैकअप नहीं हुआ' : 'Not backed up yet';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return isHi ? 'अभी तक बैकअप नहीं हुआ' : 'Not backed up yet';
  const diffMs = Math.max(0, Date.now() - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return isHi ? 'अभी-अभी' : 'Just now';
  if (diffMin < 60) return isHi ? `${diffMin} मिनट पहले` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return isHi ? `${diffHr} घंटे पहले` : `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return isHi ? `${diffDays} दिन पहले` : `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(isHi ? 'hi-IN' : undefined);
}
