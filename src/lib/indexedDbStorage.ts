import type {
  Estimate,
  LubricantDrum,
  Movement,
  Part,
  PendingOfflineOp,
  PoDraftSnapshot,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

export const RACKSTOCK_IDB_NAME = 'rackstock_inventory_idb_v1';
export const RACKSTOCK_IDB_VERSION = 3;
export const LOCAL_STORAGE_QUOTA_BYTES = 5 * 1024 * 1024; // Standard 5 MB browser LocalStorage ceiling

export type BulkStoreName =
  | 'parts'
  | 'racks'
  | 'stockBalances'
  | 'movements'
  | 'vehicleEntries'
  | 'estimates'
  | 'offlineQueue'
  | 'poDrafts'
  | 'lubricantDrums';

export const BULK_STORE_NAMES: readonly BulkStoreName[] = [
  'parts',
  'racks',
  'stockBalances',
  'movements',
  'vehicleEntries',
  'estimates',
  'offlineQueue',
  'poDrafts',
  'lubricantDrums',
] as const;

const CACHE_ONLY_STORE_NAMES: readonly BulkStoreName[] = [
  'parts',
  'racks',
  'stockBalances',
  'movements',
  'vehicleEntries',
  'estimates',
  'offlineQueue',
] as const;

interface StoredOrgRecord<T = unknown> {
  storageKey: string;
  organizationId: string;
  id: string;
  payload: T;
  updatedAtMs: number;
}

interface StoreMetaRecord {
  key: string;
  organizationId: string;
  storeName: BulkStoreName;
  count: number;
  bytes: number;
  updatedAtIso: string;
}

export interface OrgBulkInventorySnapshot {
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  movements: Movement[];
  vehicleEntries: VehicleRegisterEntry[];
  estimates: Estimate[];
}

export interface StorageCollectionStat {
  storeName: BulkStoreName;
  label: string;
  count: number;
  bytes: number;
}

export interface StorageUsageReport {
  supported: boolean;
  persisted: boolean;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
  browserUsagePercent: number | null;
  indexedDbBytes: number;
  localStorageBytes: number;
  localStoragePercentOf5MB: number;
  totalRecords: number;
  collections: StorageCollectionStat[];
  lastUpdatedIso: string | null;
}

const STORE_LABELS: Record<BulkStoreName, string> = {
  parts: 'Spare Parts',
  racks: 'Racks',
  stockBalances: 'Rack Mappings',
  movements: 'Stock Movements',
  vehicleEntries: 'Vehicle Register Logs',
  estimates: 'Estimates',
  offlineQueue: 'Offline Sync Queue',
  poDrafts: 'PO Drafts',
  lubricantDrums: 'Lubricants & Drums',
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function estimateJsonBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    if (!json) return 0;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(json).byteLength;
    }
    return json.length * 2;
  } catch {
    return 0;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function measureLocalStorageBytes(): number {
  if (typeof window === 'undefined') return 0;
  try {
    let total = 0;
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      const val = window.localStorage.getItem(key) ?? '';
      // UTF-16 code units occupy 2 bytes in browser LocalStorage accounting
      total += (key.length + val.length) * 2;
    }
    return total;
  } catch {
    return 0;
  }
}

function openRackStockDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(db);
    };

    const timer = setTimeout(() => {
      dbPromise = null;
      finish(null);
    }, 2500);

    try {
      const request = indexedDB.open(RACKSTOCK_IDB_NAME, RACKSTOCK_IDB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        for (const storeName of BULK_STORE_NAMES) {
          if (!db.objectStoreNames.contains(storeName)) {
            const store = db.createObjectStore(storeName, { keyPath: 'storageKey' });
            store.createIndex('organizationId', 'organizationId', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains('meta')) {
          const metaStore = db.createObjectStore('meta', { keyPath: 'key' });
          metaStore.createIndex('organizationId', 'organizationId', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        finish(db);
      };

      request.onerror = () => {
        dbPromise = null;
        finish(null);
      };

      request.onblocked = () => {
        dbPromise = null;
        finish(null);
      };
    } catch {
      dbPromise = null;
      finish(null);
    }
  });

  return dbPromise;
}

function makeRecordStorageKey(orgId: string, itemId: string): string {
  return `${orgId}::${itemId}`;
}

function makeMetaKey(orgId: string, storeName: BulkStoreName): string {
  return `${orgId}::${storeName}`;
}

/**
 * Atomically replaces all cached records for a single organization inside the target IndexedDB store.
 * Never touches LocalStorage, allowing tens of thousands of parts & logs without hitting the 5 MB quota.
 */
export async function saveOrgCollectionToIdb<T extends { id: string }>(
  organizationId: string,
  storeName: BulkStoreName,
  items: readonly T[]
): Promise<{ count: number; bytes: number }> {
  const cleanOrg = organizationId.trim();
  if (!cleanOrg) return { count: 0, bytes: 0 };

  const bytes = estimateJsonBytes(items);
  const db = await openRackStockDb();
  if (!db) return { count: items.length, bytes };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([storeName, 'meta'], 'readwrite');
      const store = tx.objectStore(storeName);
      const metaStore = tx.objectStore('meta');
      const orgIndex = store.index('organizationId');

      const keysReq = orgIndex.getAllKeys(IDBKeyRange.only(cleanOrg));
      keysReq.onsuccess = () => {
        const existingKeys = keysReq.result ?? [];
        for (const key of existingKeys) {
          store.delete(key);
        }

        const nowMs = Date.now();
        for (const item of items) {
          if (!item || typeof item.id !== 'string' || !item.id) continue;
          const record: StoredOrgRecord<T> = {
            storageKey: makeRecordStorageKey(cleanOrg, item.id),
            organizationId: cleanOrg,
            id: item.id,
            payload: item,
            updatedAtMs: nowMs,
          };
          store.put(record);
        }

        const meta: StoreMetaRecord = {
          key: makeMetaKey(cleanOrg, storeName),
          organizationId: cleanOrg,
          storeName,
          count: items.length,
          bytes,
          updatedAtIso: new Date().toISOString(),
        };
        metaStore.put(meta);
      };

      tx.oncomplete = () => resolve({ count: items.length, bytes });
      tx.onerror = () => resolve({ count: items.length, bytes });
      tx.onabort = () => resolve({ count: items.length, bytes });
    } catch {
      resolve({ count: items.length, bytes });
    }
  });
}

export async function readOrgCollectionFromIdb<T>(
  organizationId: string,
  storeName: BulkStoreName
): Promise<T[]> {
  const cleanOrg = organizationId.trim();
  if (!cleanOrg) return [];

  const db = await openRackStockDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const orgIndex = store.index('organizationId');
      const req = orgIndex.getAll(IDBKeyRange.only(cleanOrg));

      req.onsuccess = () => {
        const rows = (req.result ?? []) as StoredOrgRecord<T>[];
        resolve(rows.map((r) => r.payload));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function loadOrgBulkDataFromIdb(
  organizationId: string
): Promise<OrgBulkInventorySnapshot | null> {
  const cleanOrg = organizationId.trim();
  if (!cleanOrg || !isIndexedDbAvailable()) return null;

  const [parts, racks, balances, movements, vehicleEntries, estimates] = await Promise.all([
    readOrgCollectionFromIdb<Part>(cleanOrg, 'parts'),
    readOrgCollectionFromIdb<Rack>(cleanOrg, 'racks'),
    readOrgCollectionFromIdb<StockBalance>(cleanOrg, 'stockBalances'),
    readOrgCollectionFromIdb<Movement>(cleanOrg, 'movements'),
    readOrgCollectionFromIdb<VehicleRegisterEntry>(cleanOrg, 'vehicleEntries'),
    readOrgCollectionFromIdb<Estimate>(cleanOrg, 'estimates'),
  ]);

  if (
    parts.length === 0 &&
    racks.length === 0 &&
    balances.length === 0 &&
    movements.length === 0 &&
    vehicleEntries.length === 0 &&
    estimates.length === 0
  ) {
    return null;
  }

  return {
    parts: parts.sort((a, b) =>
      a.partNumber.localeCompare(b.partNumber, undefined, { numeric: true, sensitivity: 'base' })
    ),
    racks: racks.sort((a, b) =>
      a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' })
    ),
    balances: balances.sort((a, b) => {
      const p = a.partNumber.localeCompare(b.partNumber, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      return p !== 0
        ? p
        : a.rackCode.localeCompare(b.rackCode, undefined, { numeric: true, sensitivity: 'base' });
    }),
    movements: movements.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
    vehicleEntries: vehicleEntries.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
    estimates: estimates.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
  };
}

export async function saveOfflineQueueToIdb(
  organizationId: string,
  items: readonly PendingOfflineOp[]
): Promise<void> {
  await saveOrgCollectionToIdb(organizationId, 'offlineQueue', items);
}

export async function readOfflineQueueFromIdb(
  organizationId: string
): Promise<PendingOfflineOp[]> {
  return readOrgCollectionFromIdb<PendingOfflineOp>(organizationId, 'offlineQueue');
}

export async function readPoDraftsFromIdb(
  organizationId: string
): Promise<PoDraftSnapshot[]> {
  const list = await readOrgCollectionFromIdb<PoDraftSnapshot>(organizationId, 'poDrafts');
  return list.sort((a, b) => (b.createdAtIso ?? '').localeCompare(a.createdAtIso ?? ''));
}

export async function savePoDraftToIdb(
  organizationId: string,
  draft: PoDraftSnapshot
): Promise<PoDraftSnapshot[]> {
  const existing = await readPoDraftsFromIdb(organizationId);
  const filtered = existing.filter((d) => d.id !== draft.id);
  const next = [draft, ...filtered].sort((a, b) =>
    (b.createdAtIso ?? '').localeCompare(a.createdAtIso ?? '')
  );
  await saveOrgCollectionToIdb(organizationId, 'poDrafts', next);
  return next;
}

export async function deletePoDraftFromIdb(
  organizationId: string,
  draftId: string
): Promise<PoDraftSnapshot[]> {
  const existing = await readPoDraftsFromIdb(organizationId);
  const next = existing.filter((d) => d.id !== draftId);
  await saveOrgCollectionToIdb(organizationId, 'poDrafts', next);
  return next;
}

export async function readLubricantDrumsFromIdb(
  organizationId: string
): Promise<LubricantDrum[]> {
  const list = await readOrgCollectionFromIdb<LubricantDrum>(organizationId, 'lubricantDrums');
  return list.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
    return (b.updatedAtIso ?? b.createdAtIso ?? '').localeCompare(
      a.updatedAtIso ?? a.createdAtIso ?? ''
    );
  });
}

export async function saveLubricantDrumToIdb(
  organizationId: string,
  drum: LubricantDrum
): Promise<LubricantDrum[]> {
  const existing = await readLubricantDrumsFromIdb(organizationId);
  const filtered = existing.filter((d) => d.id !== drum.id);
  const next = [drum, ...filtered].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
    return (b.updatedAtIso ?? b.createdAtIso ?? '').localeCompare(
      a.updatedAtIso ?? a.createdAtIso ?? ''
    );
  });
  await saveOrgCollectionToIdb(organizationId, 'lubricantDrums', next);
  return next;
}

export async function saveLubricantDrumsToIdb(
  organizationId: string,
  drums: readonly LubricantDrum[]
): Promise<void> {
  await saveOrgCollectionToIdb(organizationId, 'lubricantDrums', drums);
}

export async function deleteLubricantDrumFromIdb(
  organizationId: string,
  drumId: string
): Promise<LubricantDrum[]> {
  const existing = await readLubricantDrumsFromIdb(organizationId);
  const next = existing.filter((d) => d.id !== drumId);
  await saveOrgCollectionToIdb(organizationId, 'lubricantDrums', next);
  return next;
}

export async function clearOrgIdbCache(organizationId: string): Promise<void> {
  const cleanOrg = organizationId.trim();
  if (!cleanOrg) return;

  const db = await openRackStockDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([...CACHE_ONLY_STORE_NAMES, 'meta'], 'readwrite');
      for (const storeName of CACHE_ONLY_STORE_NAMES) {
        const store = tx.objectStore(storeName);
        const orgIndex = store.index('organizationId');
        const keysReq = orgIndex.getAllKeys(IDBKeyRange.only(cleanOrg));
        keysReq.onsuccess = () => {
          for (const key of keysReq.result ?? []) {
            store.delete(key);
          }
        };
      }
      const metaStore = tx.objectStore('meta');
      for (const storeName of CACHE_ONLY_STORE_NAMES) {
        metaStore.delete(makeMetaKey(cleanOrg, storeName));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function readOrgMetaRecords(organizationId: string): Promise<StoreMetaRecord[]> {
  const cleanOrg = organizationId.trim();
  if (!cleanOrg) return [];

  const db = await openRackStockDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction('meta', 'readonly');
      const metaStore = tx.objectStore('meta');
      const index = metaStore.index('organizationId');
      const req = index.getAll(IDBKeyRange.only(cleanOrg));
      req.onsuccess = () => resolve((req.result ?? []) as StoreMetaRecord[]);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function getStorageUsageReport(
  organizationId: string,
  liveCounts?: Partial<Record<BulkStoreName, number>>
): Promise<StorageUsageReport> {
  const supported = isIndexedDbAvailable();
  const localStorageBytes = measureLocalStorageBytes();
  const localStoragePercentOf5MB = Math.min(
    100,
    Math.round((localStorageBytes / LOCAL_STORAGE_QUOTA_BYTES) * 1000) / 10
  );

  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;
  let browserUsagePercent: number | null = null;
  let persisted = false;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (typeof navigator.storage.estimate === 'function') {
        const estimate = await navigator.storage.estimate();
        if (typeof estimate.usage === 'number') browserUsageBytes = estimate.usage;
        if (typeof estimate.quota === 'number' && estimate.quota > 0) {
          browserQuotaBytes = estimate.quota;
        }
        if (browserUsageBytes !== null && browserQuotaBytes !== null && browserQuotaBytes > 0) {
          browserUsagePercent = Math.min(
            100,
            Math.round((browserUsageBytes / browserQuotaBytes) * 1000) / 10
          );
        }
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    } catch {
      // Some private browsing contexts restrict storage.estimate()
    }
  }

  const metaRecords = organizationId.trim() ? await readOrgMetaRecords(organizationId) : [];
  const metaByStore = new Map<BulkStoreName, StoreMetaRecord>(
    metaRecords.map((m) => [m.storeName, m])
  );

  let indexedDbBytes = 0;
  let totalRecords = 0;
  let lastUpdatedIso: string | null = null;

  const collections: StorageCollectionStat[] = BULK_STORE_NAMES.map((storeName) => {
    const meta = metaByStore.get(storeName);
    const count = meta?.count ?? liveCounts?.[storeName] ?? 0;
    const bytes = meta?.bytes ?? 0;
    indexedDbBytes += bytes;
    totalRecords += count;
    if (meta?.updatedAtIso && (!lastUpdatedIso || meta.updatedAtIso > lastUpdatedIso)) {
      lastUpdatedIso = meta.updatedAtIso;
    }
    return {
      storeName,
      label: STORE_LABELS[storeName],
      count,
      bytes,
    };
  });

  return {
    supported,
    persisted,
    browserUsageBytes,
    browserQuotaBytes,
    browserUsagePercent,
    indexedDbBytes,
    localStorageBytes,
    localStoragePercentOf5MB,
    totalRecords,
    collections,
    lastUpdatedIso,
  };
}
