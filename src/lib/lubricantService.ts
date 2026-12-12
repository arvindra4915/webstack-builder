import {
  deleteDoc,
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import type { LubricantDrum, UserProfile } from '../types/rackstock.ts';
import { OperationType, auth, db, handleFirestoreError } from './firebase.ts';
import {
  BusinessRuleError,
  isStoreOperatorRole,
  resolveActorOrgId,
  writeAuditLog,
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

  const actorUid = auth.currentUser?.uid || actor.uid;
  const orgId = resolveActorOrgId(actor);
  const docId = sanitizeDrumDocId(drum.id);
  const drumRef = doc(db, 'lubricantDrums', docId);
  const basePayload = buildLubricantFirestorePayload(orgId, { ...actor, uid: actorUid }, drum, docId);

  let isNew = false;
  let preservedCreatedByUid = actorUid;

  try {
    await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(drumRef);
      if (!existingSnap.exists()) {
        isNew = true;
        preservedCreatedByUid = actorUid;
        tx.set(drumRef, {
          ...basePayload,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        isNew = false;
        const existingData = existingSnap.data() as Record<string, unknown>;
        preservedCreatedByUid =
          typeof existingData.createdByUid === 'string' && existingData.createdByUid
            ? existingData.createdByUid
            : actorUid;
        tx.set(drumRef, {
          ...basePayload,
          createdByUid: preservedCreatedByUid,
          createdAt: existingData.createdAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    if (!options?.skipAuditLog) {
      const action = options?.actionLabel || (isNew ? 'DRUM_CREATED' : 'DRUM_UPDATED');
      await writeAuditLog(
        { ...actor, uid: actorUid },
        action,
        'lubricantDrum',
        docId,
        `${isNew ? 'Opened' : 'Updated'} ${String(basePayload.containerId)} (${String(basePayload.oilGrade)}, ${String(basePayload.remainingLitres)}/${String(basePayload.capacityLitres)} ${String(basePayload.unitLabel)})`
      ).catch(() => {});
    }

    return {
      ...drum,
      id: docId,
      workspaceId: orgId,
      organizationId: orgId,
      createdByUid: preservedCreatedByUid,
    };
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    console.error(
      'LubricantDrum save diagnostic:',
      JSON.stringify({
        docId,
        orgId,
        actorRole: actor.role,
        isNew,
        status: basePayload.status,
        unitLabel: basePayload.unitLabel,
        capacityLitres: basePayload.capacityLitres,
        unitRate: basePayload.unitRate,
        openedDate: basePayload.openedDate,
        rackLocation: basePayload.rackLocation,
        keyCount: Object.keys(basePayload).length + 2,
      })
    );
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      `lubricantDrums/${docId}`
    );
  }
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
  try {
    await deleteDoc(doc(db, 'lubricantDrums', docId));
    await writeAuditLog(
      actor,
      'DRUM_DELETED',
      'lubricantDrum',
      docId,
      `Deleted drum ${drum.containerId} (${drum.oilGrade})`
    ).catch(() => {});
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.DELETE, `lubricantDrums/${docId}`);
  }
}

export async function migrateLocalLubricantDrumsToCloud(
  actor: UserProfile,
  cloudDrums: readonly LubricantDrum[],
  localDrums: readonly LubricantDrum[]
): Promise<{ migratedCount: number; skippedCount: number }> {
  if (!isStoreOperatorRole(actor.role) || localDrums.length === 0) {
    return { migratedCount: 0, skippedCount: localDrums.length };
  }

  const orgId = resolveActorOrgId(actor);
  const existingIds = new Set(cloudDrums.map((d) => d.id));
  const activeContainerIds = new Set(
    cloudDrums
      .filter((d) => d.status === 'ACTIVE')
      .map((d) => d.containerId.trim().toUpperCase())
  );

  let migratedCount = 0;
  let skippedCount = 0;

  for (const localDrum of localDrums) {
    const safeId = sanitizeDrumDocId(localDrum.id);
    const upperContainer = localDrum.containerId.trim().toUpperCase();
    if (
      existingIds.has(localDrum.id) ||
      existingIds.has(safeId) ||
      (localDrum.status === 'ACTIVE' && activeContainerIds.has(upperContainer))
    ) {
      skippedCount += 1;
      continue;
    }

    await saveLubricantDrumRecord(
      actor,
      {
        ...localDrum,
        id: safeId,
        workspaceId: orgId,
        organizationId: orgId,
      },
      { skipAuditLog: true }
    );
    existingIds.add(safeId);
    if (localDrum.status === 'ACTIVE') {
      activeContainerIds.add(upperContainer);
    }
    migratedCount += 1;
  }

  if (migratedCount > 0) {
    await writeAuditLog(
      actor,
      'DRUMS_CLOUD_MIGRATED',
      'lubricantDrum',
      orgId,
      `Synced ${migratedCount} locally saved oil/lubricant drum(s) to cloud`
    ).catch(() => {});
  }

  return { migratedCount, skippedCount };
}
