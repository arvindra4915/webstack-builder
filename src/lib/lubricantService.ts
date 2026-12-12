import {
  deleteDoc,
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import type {
  LubricantDispenseLog,
  LubricantDrum,
  LubricantTopUpLog,
  LubricantUnitLabel,
  LubricantVarianceStatus,
  UserProfile,
} from '../types/rackstock.ts';
import { OperationType, auth, db, handleFirestoreError } from './firebase.ts';
import {
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
} from './inputSanitizer.ts';
import {
  BusinessRuleError,
  isStoreOperatorRole,
  resolveActorOrgId,
  writeAuditLog,
} from './inventoryService.ts';
import { roundLubricantQty } from './lubricantUtils.ts';

function sanitizeDrumDocId(rawId: string): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  if (cleaned) return cleaned;
  return `drum_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function sanitizeDispenseLogs(
  logs: readonly LubricantDispenseLog[] | undefined,
  fallbackDrumId: string,
  fallbackContainerId: string,
  fallbackOilGrade: string,
  fallbackUnitLabel: LubricantUnitLabel
): LubricantDispenseLog[] {
  if (!Array.isArray(logs)) return [];
  const cleaned: LubricantDispenseLog[] = [];
  for (const raw of logs) {
    if (!raw || typeof raw !== 'object') continue;
    const qty = roundLubricantQty(Number(raw.quantityLitres) || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const rate = Math.max(0, roundLubricantQty(Number(raw.unitRate) || 0));
    const totalValue = Math.max(0, roundLubricantQty(Number(raw.totalValue) || qty * rate));
    const nowIso = new Date().toISOString();
    cleaned.push({
      id: clampString(raw.id, 80, `disp_${Date.now()}_${cleaned.length}`),
      drumId: clampString(raw.drumId, 128, fallbackDrumId),
      containerId: clampString(raw.containerId, 80, fallbackContainerId),
      oilGrade: clampString(raw.oilGrade, 100, fallbackOilGrade),
      date: clampString(raw.date, 20, nowIso.slice(0, 10)),
      quantityLitres: qty,
      unitLabel: raw.unitLabel === 'Kg' ? 'Kg' : fallbackUnitLabel,
      unitRate: rate,
      totalValue,
      vehicleOrJobCard:
        sanitizeTextInput(String(raw.vehicleOrJobCard ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'UNSPECIFIED',
      technicianRemarks: sanitizeTextInput(String(raw.technicianRemarks ?? ''), {
        maxLength: 200,
        multiline: false,
      }),
      issuedBy:
        sanitizeTextInput(String(raw.issuedBy ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'Operator',
      createdAtIso: clampString(raw.createdAtIso, 40, nowIso),
    });
    if (cleaned.length >= 500) break;
  }
  return cleaned;
}

function sanitizeTopUpLogs(
  logs: readonly LubricantTopUpLog[] | undefined,
  fallbackDrumId: string,
  fallbackContainerId: string,
  fallbackUnitLabel: LubricantUnitLabel
): LubricantTopUpLog[] {
  if (!Array.isArray(logs)) return [];
  const cleaned: LubricantTopUpLog[] = [];
  for (const raw of logs) {
    if (!raw || typeof raw !== 'object') continue;
    const added = roundLubricantQty(Number(raw.addedLitres) || 0);
    if (!Number.isFinite(added) || added <= 0) continue;
    const rate = Math.max(0, roundLubricantQty(Number(raw.unitRate) || 0));
    const nowIso = new Date().toISOString();
    cleaned.push({
      id: clampString(raw.id, 80, `topup_${Date.now()}_${cleaned.length}`),
      drumId: clampString(raw.drumId, 128, fallbackDrumId),
      containerId: clampString(raw.containerId, 80, fallbackContainerId),
      date: clampString(raw.date, 20, nowIso.slice(0, 10)),
      addedLitres: added,
      unitLabel: raw.unitLabel === 'Kg' ? 'Kg' : fallbackUnitLabel,
      unitRate: rate,
      remarks: sanitizeTextInput(String(raw.remarks ?? ''), {
        maxLength: 200,
        multiline: false,
      }),
      addedBy:
        sanitizeTextInput(String(raw.addedBy ?? ''), {
          maxLength: 80,
          multiline: false,
        }) || 'Operator',
      createdAtIso: clampString(raw.createdAtIso, 40, nowIso),
    });
    if (cleaned.length >= 200) break;
  }
  return cleaned;
}

export function buildLubricantFirestorePayload(
  orgId: string,
  actor: UserProfile,
  drum: LubricantDrum,
  docId: string
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const oilGrade =
    sanitizeTextInput(drum.oilGrade, { maxLength: 100, multiline: false }) || 'Engine Oil';
  const containerId = (
    sanitizePartNumber(drum.containerId || docId).toUpperCase() || docId.toUpperCase()
  ).slice(0, 80);
  const partNumber = drum.partNumber
    ? sanitizePartNumber(drum.partNumber).toUpperCase().slice(0, 80)
    : '';
  const unitLabel: LubricantUnitLabel = drum.unitLabel === 'Kg' ? 'Kg' : 'L';
  const rackLocation = (sanitizeRackCode(drum.rackLocation || 'OIL-BAY-1') || 'OIL-BAY-1').slice(
    0,
    40
  );
  const openedDate = clampString(drum.openedDate, 20, nowIso.slice(0, 10));
  const capacityLitres = Math.max(
    0.01,
    Math.min(1_000_000, roundLubricantQty(Number(drum.capacityLitres) || 0) || 1)
  );
  const unitRate = Math.max(0, Math.min(100_000_000, roundLubricantQty(Number(drum.unitRate) || 0)));

  const dispenseLogs = sanitizeDispenseLogs(
    drum.dispenseLogs,
    docId,
    containerId,
    oilGrade,
    unitLabel
  );
  const topUpLogs = sanitizeTopUpLogs(drum.topUpLogs, docId, containerId, unitLabel);

  const computedIssued = roundLubricantQty(
    dispenseLogs.reduce((sum, l) => sum + l.quantityLitres, 0)
  );
  const totalIssuedLitres = Math.max(
    0,
    Math.min(10_000_000, Number.isFinite(computedIssued) ? computedIssued : 0)
  );

  const status = drum.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';
  const rawRemaining =
    status === 'CLOSED'
      ? Math.max(0, roundLubricantQty(Number(drum.actualLeftoverLitres ?? drum.remainingLitres ?? 0)))
      : Math.max(0, roundLubricantQty(capacityLitres - totalIssuedLitres));
  const remainingLitres = Math.max(0, Math.min(10_000_000, rawRemaining));

  const createdBy =
    sanitizeTextInput(drum.createdBy || actor.displayName || actor.email, {
      maxLength: 120,
      multiline: false,
    }) || 'Operator';
  const createdAtIso = clampString(drum.createdAtIso, 40, nowIso);
  const updatedAtIso = clampString(drum.updatedAtIso, 40, nowIso);

  const payload: Record<string, unknown> = {
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade,
    partNumber,
    containerId,
    capacityLitres,
    unitLabel,
    rackLocation,
    openedDate: openedDate.length >= 4 ? openedDate : nowIso.slice(0, 10),
    unitRate,
    totalIssuedLitres,
    remainingLitres,
    status,
    dispenseLogs,
    createdByUid: drum.createdByUid && /^[a-zA-Z0-9_-]{1,128}$/.test(drum.createdByUid)
      ? drum.createdByUid
      : actor.uid,
    createdBy,
    createdAtIso: createdAtIso.length >= 4 ? createdAtIso : nowIso,
    updatedAtIso: updatedAtIso.length >= 4 ? updatedAtIso : nowIso,
  };

  if (drum.partId && String(drum.partId).trim()) {
    payload.partId = String(drum.partId).trim().slice(0, 128);
  }
  if (topUpLogs.length > 0) {
    payload.topUpLogs = topUpLogs;
  }

  if (status === 'CLOSED') {
    const leftover = Math.max(
      0,
      Math.min(10_000_000, roundLubricantQty(Number(drum.actualLeftoverLitres ?? 0)))
    );
    const theoretical = Math.max(
      -10_000_000,
      Math.min(
        10_000_000,
        roundLubricantQty(
          drum.theoreticalRemainingLitres ?? roundLubricantQty(capacityLitres - totalIssuedLitres)
        )
      )
    );
    const variance = Math.max(
      -10_000_000,
      Math.min(10_000_000, roundLubricantQty(drum.varianceLitres ?? leftover - theoretical))
    );
    const varianceStatus: LubricantVarianceStatus =
      drum.varianceStatus === 'SHORT' || drum.varianceStatus === 'EXCESS'
        ? drum.varianceStatus
        : variance === 0
          ? 'MATCHED'
          : variance < 0
            ? 'SHORT'
            : 'EXCESS';

    payload.actualLeftoverLitres = leftover;
    payload.theoreticalRemainingLitres = theoretical;
    payload.varianceLitres = variance;
    payload.varianceStatus = varianceStatus;
    if (drum.closedAtIso) payload.closedAtIso = clampString(drum.closedAtIso, 40, nowIso);
    if (drum.closedDate) payload.closedDate = clampString(drum.closedDate, 20, nowIso.slice(0, 10));
    if (drum.closedBy) {
      payload.closedBy =
        sanitizeTextInput(drum.closedBy, { maxLength: 120, multiline: false }) || createdBy;
    }
    if (drum.closingRemarks !== undefined) {
      payload.closingRemarks = sanitizeTextInput(drum.closingRemarks, {
        maxLength: 240,
        multiline: false,
      });
    }
  }

  return payload;
}

export function mapLubricantDrumDoc(
  docId: string,
  orgId: string,
  data: Record<string, unknown>
): LubricantDrum {
  const unitLabel: LubricantUnitLabel = data.unitLabel === 'Kg' ? 'Kg' : 'L';
  const status = data.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';
  const rawVarianceStatus = String(data.varianceStatus ?? '');
  const varianceStatus: LubricantVarianceStatus | undefined =
    rawVarianceStatus === 'MATCHED' ||
    rawVarianceStatus === 'SHORT' ||
    rawVarianceStatus === 'EXCESS'
      ? rawVarianceStatus
      : undefined;

  return {
    id: docId,
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade: String(data.oilGrade ?? ''),
    partNumber: String(data.partNumber ?? ''),
    partId: data.partId ? String(data.partId) : undefined,
    containerId: String(data.containerId ?? ''),
    capacityLitres: Number(data.capacityLitres) || 0,
    unitLabel,
    rackLocation: String(data.rackLocation ?? 'OIL-BAY-1'),
    openedDate: String(data.openedDate ?? ''),
    unitRate: Number(data.unitRate) || 0,
    totalIssuedLitres: Number(data.totalIssuedLitres) || 0,
    remainingLitres: Number(data.remainingLitres) || 0,
    status,
    dispenseLogs: Array.isArray(data.dispenseLogs)
      ? (data.dispenseLogs as LubricantDispenseLog[])
      : [],
    topUpLogs: Array.isArray(data.topUpLogs) ? (data.topUpLogs as LubricantTopUpLog[]) : undefined,
    actualLeftoverLitres:
      typeof data.actualLeftoverLitres === 'number' ? data.actualLeftoverLitres : undefined,
    theoreticalRemainingLitres:
      typeof data.theoreticalRemainingLitres === 'number'
        ? data.theoreticalRemainingLitres
        : undefined,
    varianceLitres: typeof data.varianceLitres === 'number' ? data.varianceLitres : undefined,
    varianceStatus,
    closedAtIso: data.closedAtIso ? String(data.closedAtIso) : undefined,
    closedDate: data.closedDate ? String(data.closedDate) : undefined,
    closedBy: data.closedBy ? String(data.closedBy) : undefined,
    closingRemarks: typeof data.closingRemarks === 'string' ? data.closingRemarks : undefined,
    createdByUid: data.createdByUid ? String(data.createdByUid) : undefined,
    createdBy: String(data.createdBy ?? ''),
    createdAtIso: String(data.createdAtIso ?? ''),
    updatedAtIso: String(data.updatedAtIso ?? ''),
  };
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
