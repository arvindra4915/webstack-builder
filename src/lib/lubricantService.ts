import type { LubricantDrum, UserProfile } from '../types/rackstock.ts';
import { d1Rpc } from './d1Client.ts';
import {
  BusinessRuleError,
  isStoreOperatorRole,
  resolveActorOrgId,
} from './inventoryService.ts';
import {
  buildLubricantFirestorePayload,
  mapLubricantDrumDoc,
} from './lubricantUtils.ts';

export { buildLubricantFirestorePayload, mapLubricantDrumDoc };

function sanitizeDrumDocId(rawId: string): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  if (cleaned) return cleaned;
  return `drum_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export async function saveLubricantDrumRecord(
  actor: UserProfile,
  drum: LubricantDrum,
  options?: { skipAuditLog?: boolean; actionLabel?: string }
): Promise<LubricantDrum> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Only Store Admin or Store Manager can modify lubricant drums.'
    );
  }

  const orgId = resolveActorOrgId(actor);
  const docId = sanitizeDrumDocId(drum.id);
  const res = await d1Rpc<{ drum: LubricantDrum }>('saveLubricantDrum', {
    drum: {
      ...drum,
      id: docId,
      workspaceId: orgId,
      organizationId: orgId,
    },
    skipAuditLog: Boolean(options?.skipAuditLog),
    actionLabel: options?.actionLabel,
  });

  return res.drum;
}

export async function deleteLubricantDrumRecord(
  actor: UserProfile,
  drum: LubricantDrum
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Only Store Admin or Store Manager can delete lubricant drums.'
    );
  }

  resolveActorOrgId(actor);
  const docId = sanitizeDrumDocId(drum.id);
  await d1Rpc('deleteLubricantDrum', { drumId: docId });
}

export async function migrateLocalLubricantDrumsToCloud(
  actor: UserProfile,
  _cloudDrums: readonly LubricantDrum[],
  localDrums: readonly LubricantDrum[]
): Promise<{ migratedCount: number; skippedCount: number }> {
  if (!isStoreOperatorRole(actor.role) || localDrums.length === 0) {
    return { migratedCount: 0, skippedCount: localDrums.length };
  }

  resolveActorOrgId(actor);
  const res = await d1Rpc<{ migratedCount: number; skippedCount: number }>(
    'migrateLubricantDrums',
    { localDrums }
  );
  return {
    migratedCount: Number(res.migratedCount) || 0,
    skippedCount: Number(res.skippedCount) || 0,
  };
}
