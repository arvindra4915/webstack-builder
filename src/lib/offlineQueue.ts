import type { PendingOfflineOp, UserProfile } from '../types/rackstock.ts';
import {
  readOfflineQueueFromIdb,
  saveOfflineQueueToIdb,
} from './indexedDbStorage.ts';
import {
  BusinessRuleError,
  executeAtomicStockOperation,
} from './inventoryService.ts';

const queueCacheByOrg = new Map<string, PendingOfflineOp[]>();

function normalizeOrgKey(organizationId?: string): string {
  return (organizationId ?? '').trim() || '__default__';
}

function getLegacyStorageKey(organizationId?: string): string {
  const cleanOrg = (organizationId ?? '').trim();
  return cleanOrg
    ? `rackstock_offline_queue_v2_${cleanOrg}`
    : 'rackstock_offline_queue_v1';
}

function readLegacyLocalStorageQueue(organizationId?: string): PendingOfflineOp[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getLegacyStorageKey(organizationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingOfflineOp[]) : [];
  } catch {
    return [];
  }
}

function removeLegacyLocalStorageQueue(organizationId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getLegacyStorageKey(organizationId));
  } catch {
    // ignore
  }
}

/**
 * Hydrates the store's offline queue from IndexedDB and automatically migrates any
 * legacy LocalStorage entries into IndexedDB (then clears LocalStorage).
 */
export async function hydrateOfflineQueueFromIdb(
  organizationId?: string
): Promise<PendingOfflineOp[]> {
  const cleanOrg = (organizationId ?? '').trim();
  const key = normalizeOrgKey(cleanOrg);
  const idbItems = cleanOrg ? await readOfflineQueueFromIdb(cleanOrg) : [];
  const legacyItems = readLegacyLocalStorageQueue(cleanOrg);

  const mergedByKey = new Map<string, PendingOfflineOp>();
  for (const item of [...idbItems, ...legacyItems]) {
    const dedupeKey = item.payload?.idempotencyKey || item.id;
    if (dedupeKey && !mergedByKey.has(dedupeKey)) {
      mergedByKey.set(dedupeKey, item);
    }
  }

  const merged = Array.from(mergedByKey.values());
  queueCacheByOrg.set(key, merged);

  if (legacyItems.length > 0 && cleanOrg) {
    await saveOfflineQueueToIdb(cleanOrg, merged);
    removeLegacyLocalStorageQueue(cleanOrg);
  }

  return merged;
}

export function readOfflineQueue(organizationId?: string): PendingOfflineOp[] {
  const key = normalizeOrgKey(organizationId);
  const cached = queueCacheByOrg.get(key);
  if (cached) return cached;
  const legacy = readLegacyLocalStorageQueue(organizationId);
  queueCacheByOrg.set(key, legacy);
  return legacy;
}

export function writeOfflineQueue(
  items: PendingOfflineOp[],
  organizationId?: string
): void {
  const cleanOrg = (organizationId ?? '').trim();
  const key = normalizeOrgKey(cleanOrg);
  queueCacheByOrg.set(key, items);
  if (cleanOrg) {
    void saveOfflineQueueToIdb(cleanOrg, items);
  }
  // Ensure legacy LocalStorage copy is cleared so bulk queues never eat into the 5 MB quota
  removeLegacyLocalStorageQueue(cleanOrg);
}

export function enqueueOfflineOperation(
  op: PendingOfflineOp,
  organizationId?: string
): PendingOfflineOp[] {
  const orgKey = organizationId ?? op.organizationId;
  const current = readOfflineQueue(orgKey);
  if (current.some((item) => item.payload.idempotencyKey === op.payload.idempotencyKey)) {
    return current;
  }
  const next = [...current, { ...op, organizationId: orgKey }];
  writeOfflineQueue(next, orgKey);
  return next;
}

export function removeOfflineOperation(
  id: string,
  organizationId?: string
): PendingOfflineOp[] {
  const next = readOfflineQueue(organizationId).filter((item) => item.id !== id);
  writeOfflineQueue(next, organizationId);
  return next;
}

export async function syncOfflineQueue(
  actor: UserProfile
): Promise<{ synced: number; failed: number; remaining: PendingOfflineOp[] }> {
  const orgId = actor.organizationId;
  const queue = await hydrateOfflineQueueFromIdb(orgId);
  if (queue.length === 0) {
    return { synced: 0, failed: 0, remaining: [] };
  }

  let synced = 0;
  let failed = 0;
  const remaining: PendingOfflineOp[] = [];

  for (const item of queue) {
    if (item.organizationId && item.organizationId !== orgId) {
      continue;
    }
    try {
      await executeAtomicStockOperation(actor, item.payload);
      synced += 1;
    } catch (err) {
      if (err instanceof BusinessRuleError) {
        failed += 1;
        remaining.push({ ...item, error: err.message });
      } else {
        failed += 1;
        remaining.push({
          ...item,
          error: err instanceof Error ? err.message : 'Sync failed',
        });
      }
    }
  }

  writeOfflineQueue(remaining, orgId);
  return { synced, failed, remaining };
}
