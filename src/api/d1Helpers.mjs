import { API_SECURITY_HEADERS } from './securityHeaders.mjs';

export const OWNER_ORGANIZATION_ID = 'rackstock-main';
export const PLATFORM_OWNER_EMAILS = [
  'arvindrasolanki4915@gmail.com',
  'arvindsolanki7746@gmail.com',
];
export const PROVISIONED_PLATFORM_OWNER_ACCOUNTS = {
  yad72F0KCCUY0RFhbDlSAbo10In2: 'arvindsolanki7746@gmail.com',
};

export class ApiRuleError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS d1_records (
    col TEXT NOT NULL,
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    owner_uid TEXT NOT NULL DEFAULT '',
    key_a TEXT NOT NULL DEFAULT '',
    key_b TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    rev INTEGER NOT NULL DEFAULT 1,
    ver INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0,
    data_json TEXT NOT NULL,
    created_at_iso TEXT NOT NULL,
    updated_at_iso TEXT NOT NULL,
    PRIMARY KEY (col, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_d1_ws_only_rev ON d1_records (workspace_id, rev)`,
  `CREATE INDEX IF NOT EXISTS idx_d1_ws_col_del ON d1_records (col, workspace_id, deleted)`,
  `CREATE INDEX IF NOT EXISTS idx_d1_ws_ka ON d1_records (col, workspace_id, key_a)`,
  `CREATE INDEX IF NOT EXISTS idx_d1_ws_kab ON d1_records (col, workspace_id, key_a, key_b)`,
  `CREATE INDEX IF NOT EXISTS idx_d1_status ON d1_records (col, status, active)`,
  `CREATE TABLE IF NOT EXISTS d1_org_revisions (
    workspace_id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL DEFAULT 0,
    updated_at_iso TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS d1_counters (
    counter_key TEXT PRIMARY KEY,
    seq INTEGER NOT NULL DEFAULT 0,
    updated_at_iso TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS d1_tx_assert (
    id INTEGER PRIMARY KEY,
    must_be_one INTEGER NOT NULL
  )`,
];

const initializedDbs = new WeakSet();
const initializingPromises = new WeakMap();

export async function ensureD1Schema(db) {
  if (initializedDbs.has(db)) return;
  let pending = initializingPromises.get(db);
  if (!pending) {
    pending = (async () => {
      await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
      initializedDbs.add(db);
    })().finally(() => {
      initializingPromises.delete(db);
    });
    initializingPromises.set(db, pending);
  }
  await pending;
}

export function isPlatformOwnerEmail(email) {
  if (!email) return false;
  const cleaned = String(email).trim().toLowerCase();
  return PLATFORM_OWNER_EMAILS.some((e) => e.toLowerCase() === cleaned);
}

export function isVerifiedBootstrapOwnerIdentity(uid, email, emailVerified) {
  if (!email) return false;
  const cleanedEmail = String(email).trim().toLowerCase();
  if (isPlatformOwnerEmail(cleanedEmail) && emailVerified === true) {
    return true;
  }
  const cleanedUid = String(uid ?? '').trim();
  if (cleanedUid && PROVISIONED_PLATFORM_OWNER_ACCOUNTS[cleanedUid] === cleanedEmail) {
    return true;
  }
  return false;
}

export function normalizeUserRole(rawRole, email) {
  if (isPlatformOwnerEmail(email)) return 'PLATFORM_OWNER';
  const value = String(rawRole ?? '').trim();
  if (value === 'PLATFORM_OWNER') return 'PLATFORM_OWNER';
  if (value === 'STORE_ADMIN' || value === 'admin') return 'STORE_ADMIN';
  if (value === 'STORE_MANAGER' || value === 'store_executive') return 'STORE_MANAGER';
  return 'STORE_STAFF';
}

export function deriveAccountStatus(rawAccountStatus, active, approvalStatus) {
  const s = String(rawAccountStatus ?? '').trim().toUpperCase();
  if (
    s === 'ACTIVE' ||
    s === 'PENDING' ||
    s === 'REJECTED' ||
    s === 'SUSPENDED' ||
    s === 'DEACTIVATED'
  ) {
    return s;
  }
  if (approvalStatus === 'pending') return 'PENDING';
  if (approvalStatus === 'rejected') return 'REJECTED';
  return active ? 'ACTIVE' : 'DEACTIVATED';
}

export function isPlatformOwnerRole(role) {
  return role === 'PLATFORM_OWNER';
}

export function isStoreOperatorRole(role) {
  return role === 'PLATFORM_OWNER' || role === 'STORE_ADMIN' || role === 'STORE_MANAGER';
}

export function isAdminRole(role) {
  return role === 'PLATFORM_OWNER' || role === 'STORE_ADMIN';
}

export function sanitizeId(raw, prefix) {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  const base = cleaned || Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${prefix}_${base}`.slice(0, 120);
}

function shortDeterministicHash(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6);
}

export function makeOrgScopedId(orgId, prefix, raw) {
  const cleanOrg = String(orgId ?? '').trim();
  const normalizedRaw = String(raw ?? '').trim().toUpperCase();
  const hasPunctuation = /[^A-Z0-9]/.test(normalizedRaw);
  const cleanedFull = normalizedRaw
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleanOrg || cleanOrg === OWNER_ORGANIZATION_ID) {
    if (!hasPunctuation && cleanedFull.length > 0 && cleanedFull.length <= 72) {
      return `${prefix}_${cleanedFull}`.slice(0, 120);
    }
    if (!cleanedFull) return sanitizeId(raw, prefix);
    const suffix = shortDeterministicHash(normalizedRaw);
    return `${prefix}_${cleanedFull.slice(0, 64)}_${suffix}`.slice(0, 120);
  }

  const orgPrefix = cleanOrg.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
  const needsHash = hasPunctuation || cleanedFull.length > 26;
  const basePart = cleanedFull
    ? needsHash
      ? `${cleanedFull.slice(0, 19)}_${shortDeterministicHash(normalizedRaw)}`
      : cleanedFull.slice(0, 26)
    : Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${orgPrefix}_${prefix}_${basePart}`.slice(0, 56);
}

export function makeBalanceId(partId, rackId) {
  const combined = `${partId}__${rackId}`;
  if (combined.length <= 120) return combined;
  return `${partId.slice(0, 56)}__${rackId.slice(0, 56)}`;
}

export function getSettingsDocId(orgId) {
  const cleanOrg = String(orgId ?? '').trim();
  return !cleanOrg || cleanOrg === OWNER_ORGANIZATION_ID ? 'general' : cleanOrg;
}

export function makeIdempotencyKey(prefix = 'tx') {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, 100);
}

export function sanitizeText(value, { maxLength = 300, multiline = false, uppercase = false } = {}) {
  let str = String(value ?? '');
  if (multiline) {
    str = str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  } else {
    str = str.replace(/[\u0000-\u001F\u007F]/g, ' ');
  }
  str = str.trim();
  if (uppercase) str = str.toUpperCase();
  return str.slice(0, maxLength);
}

export function sanitizePartNumber(raw) {
  return sanitizeText(raw, { maxLength: 80, uppercase: true });
}

export function sanitizeRackCode(raw) {
  return sanitizeText(raw, { maxLength: 40, uppercase: true });
}

export function sanitizeVehicleNumber(raw) {
  return sanitizeText(raw, { maxLength: 40, uppercase: true });
}

export function normalizePartCode(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function parseAlternatePartNos(input, ownPartNumber = '') {
  const ownNorm = normalizePartCode(ownPartNumber);
  const rawList = Array.isArray(input)
    ? input.map((v) => String(v ?? ''))
    : String(input ?? '').split(/[,;\n]+/);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = normalizePartCode(item).slice(0, 60);
    if (!clean || clean === ownNorm || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

export function sanitizeCompatibleModels(raw) {
  return sanitizeText(raw, { maxLength: 240, uppercase: true });
}

export function roundStockQty(value) {
  return Math.round(value * 1000) / 1000;
}

export function roundLubricantQty(value) {
  return Math.round(value * 100) / 100;
}

export function extractDrumIdFromRackId(rackId) {
  const s = String(rackId ?? '').trim();
  if (!s.startsWith('oil_drum__')) return '';
  return s.slice('oil_drum__'.length).trim();
}

export function makeOilDrumRackId(drumId) {
  return `oil_drum__${String(drumId ?? '').trim()}`;
}

export function makeOilDispenseMovementId(dispenseId) {
  return `oil_disp__${String(dispenseId ?? '').trim()}`.slice(0, 120);
}

export function extractDispenseIdFromMovementId(movementId) {
  const s = String(movementId ?? '').trim();
  if (!s.startsWith('oil_disp__')) return '';
  return s.slice('oil_disp__'.length).trim();
}

export function isOilDrumRackId(rackId) {
  return String(rackId ?? '').trim().startsWith('oil_drum__');
}

export function getIstDateIso() {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function parseRowJson(row) {
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.data_json);
    return {
      ...parsed,
      id: row.id,
      createdAt: parsed.createdAt ?? row.created_at_iso,
      updatedAt: parsed.updatedAt ?? row.updated_at_iso,
    };
  } catch {
    return null;
  }
}

export async function getRecord(db, col, id) {
  const row = await db
    .prepare('SELECT col, id, workspace_id, owner_uid, key_a, key_b, status, active, rev, ver, deleted, data_json, created_at_iso, updated_at_iso FROM d1_records WHERE col = ? AND id = ? AND deleted = 0')
    .bind(col, id)
    .first();
  if (!row) return null;
  return { row, data: parseRowJson(row) };
}

export async function listRecordsByWorkspace(db, col, workspaceId, extraWhere = '', extraParams = []) {
  const sql = `SELECT col, id, workspace_id, owner_uid, key_a, key_b, status, active, rev, ver, deleted, data_json, created_at_iso, updated_at_iso FROM d1_records WHERE col = ? AND workspace_id = ? AND deleted = 0 ${extraWhere}`;
  const res = await db.prepare(sql).bind(col, workspaceId, ...extraParams).all();
  return (res.results ?? []).map((row) => ({ row, data: parseRowJson(row) })).filter((x) => x.data !== null);
}

export async function getOrgRev(db, workspaceId) {
  const row = await db
    .prepare('SELECT rev FROM d1_org_revisions WHERE workspace_id = ?')
    .bind(workspaceId)
    .first();
  return Number(row?.rev) || 0;
}

export function buildBumpOrgRevStmt(workspaceId, nextRev, nowIso = new Date().toISOString()) {
  return (db) =>
    db
      .prepare(
        `INSERT INTO d1_org_revisions (workspace_id, rev, updated_at_iso) VALUES (?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET rev = MAX(d1_org_revisions.rev, excluded.rev), updated_at_iso = excluded.updated_at_iso`
      )
      .bind(workspaceId, nextRev, nowIso);
}

export function buildUpsertRecordStmt(db, {
  col,
  id,
  workspaceId = '',
  ownerUid = '',
  keyA = '',
  keyB = '',
  status = '',
  active = 1,
  rev,
  data,
  createdAtIso,
  updatedAtIso,
}) {
  const payload = {
    ...data,
    id,
    ...(workspaceId ? { workspaceId, organizationId: data.organizationId ?? workspaceId } : {}),
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
  };
  return db
    .prepare(
      `INSERT INTO d1_records (col, id, workspace_id, owner_uid, key_a, key_b, status, active, rev, ver, deleted, data_json, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)
       ON CONFLICT(col, id) DO UPDATE SET
         workspace_id = excluded.workspace_id,
         owner_uid = excluded.owner_uid,
         key_a = excluded.key_a,
         key_b = excluded.key_b,
         status = excluded.status,
         active = excluded.active,
         rev = excluded.rev,
         ver = d1_records.ver + 1,
         deleted = 0,
         data_json = excluded.data_json,
         updated_at_iso = excluded.updated_at_iso`
    )
    .bind(
      col,
      id,
      workspaceId,
      ownerUid,
      keyA,
      keyB,
      status,
      active ? 1 : 0,
      rev,
      JSON.stringify(payload),
      createdAtIso,
      updatedAtIso
    );
}

export function buildOptimisticUpdateRecordStmts(db, {
  col,
  id,
  expectedVer,
  workspaceId = '',
  ownerUid = '',
  keyA = '',
  keyB = '',
  status = '',
  active = 1,
  rev,
  data,
  createdAtIso,
  updatedAtIso,
}) {
  const payload = {
    ...data,
    id,
    ...(workspaceId ? { workspaceId, organizationId: data.organizationId ?? workspaceId } : {}),
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
  };
  return [
    db
      .prepare(
        `UPDATE d1_records
         SET workspace_id = ?, owner_uid = ?, key_a = ?, key_b = ?, status = ?, active = ?, rev = ?, ver = ver + 1, deleted = 0, data_json = ?, updated_at_iso = ?
         WHERE col = ? AND id = ? AND deleted = 0 AND ver = ?`
      )
      .bind(
        workspaceId,
        ownerUid,
        keyA,
        keyB,
        status,
        active ? 1 : 0,
        rev,
        JSON.stringify(payload),
        updatedAtIso,
        col,
        id,
        expectedVer
      ),
    db
      .prepare(
        `INSERT OR REPLACE INTO d1_tx_assert (id, must_be_one)
         VALUES (1, CASE WHEN changes() = 1 THEN 1 ELSE NULL END)`
      ),
  ];
}

export function buildSoftDeleteRecordStmt(db, { col, id, rev, nowIso }) {
  return db
    .prepare(
      `UPDATE d1_records
       SET deleted = 1, rev = ?, ver = ver + 1, updated_at_iso = ?
       WHERE col = ? AND id = ? AND deleted = 0`
    )
    .bind(rev, nowIso, col, id);
}

export function buildAuditLogStmt(db, { actor, orgId, action, entityType, entityId, summary, rev, nowIso }) {
  const logId = makeIdempotencyKey('audit');
  const data = {
    id: logId,
    workspaceId: orgId,
    organizationId: orgId,
    action: String(action ?? '').slice(0, 60),
    entityType: String(entityType ?? '').slice(0, 40),
    entityId: String(entityId ?? '').slice(0, 128),
    summary: String(summary ?? '').slice(0, 300),
    actorUid: actor.uid,
    actorName: String(actor.displayName || actor.email || 'User').trim().slice(0, 120),
    actorRole: actor.role,
    createdAt: nowIso,
  };
  return buildUpsertRecordStmt(db, {
    col: 'auditLogs',
    id: logId,
    workspaceId: orgId,
    ownerUid: actor.uid,
    keyA: action.slice(0, 60),
    keyB: entityType.slice(0, 40),
    rev,
    data,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  });
}

export async function runWithOptimisticRetry(fn, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const isConflict = /NOT NULL constraint failed: d1_tx_assert\.must_be_one|SQLITE_BUSY/i.test(msg);
      if (isConflict && attempt < maxAttempts) {
        continue;
      }
      if (isConflict) {
        throw new ApiRuleError(409, 'CONCURRENT_MODIFICATION', 'Concurrent update detected. Please retry.');
      }
      throw err;
    }
  }
}

export async function executeBatchedStatements(db, stmts, chunkSize = 80) {
  for (let i = 0; i < stmts.length; i += chunkSize) {
    const chunk = stmts.slice(i, i + chunkSize);
    if (chunk.length > 0) {
      await db.batch(chunk);
    }
  }
}

export function resolveActorOrgId(actor) {
  const orgId = String(actor.organizationId ?? '').trim();
  if (orgId.length >= 3) return orgId;
  if (actor.role === 'PLATFORM_OWNER') return OWNER_ORGANIZATION_ID;
  throw new ApiRuleError(403, 'INVALID_INPUT', 'Your account is not assigned to an active store organization.');
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...API_SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}
