import type { PendingOfflineOp, UserProfile } from '../types/rackstock.ts';
import {
  BusinessRuleError,
  executeAtomicStockOperation,
} from './inventoryService.ts';

function getStorageKey(organizationId?: string): string {
  const cleanOrg = (organizationId ?? '').trim();
  return cleanOrg
    ? `rackstock_offline_queue_v2_${cleanOrg}`
    : 'rackstock_offline_queue_v1';
}

export function readOfflineQueue(organizationId?: string): PendingOfflineOp[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getStorageKey(organizationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingOfflineOp[]) : [];
  } catch {
    return [];
  }
}

export function writeOfflineQueue(
  items: PendingOfflineOp[],
  organizationId?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStorageKey(organizationId), JSON.stringify(items));
  } catch {
    // ignore quota issues gracefully
  }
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
  const queue = readOfflineQueue(orgId);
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
