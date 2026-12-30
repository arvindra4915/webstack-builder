import {
  OWNER_ORGANIZATION_ID,
} from '../types/rackstock.ts';
import type {
  BackupSnapshot,
  CompanyProfile,
  ExcelReconciliationItem,
  Language,
  Organization,
  Part,
  Rack,
  StockBalance,
  StockAdjustmentRequest,
  StockOperationPayload,
  StockStatus,
  ThemeMode,
  UserApprovalStatus,
  UserProfile,
  UserRole,
  WorkspaceSettings,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';
import {
  sanitizeCompanyAddress,
  sanitizeCompanyLogoDataUrl,
  sanitizeCompanyName,
  writeStoreCompanyProfile,
} from './companyProfile.ts';
import {
  BusinessRuleError,
  d1AuthPost,
  d1Rpc,
} from './d1Client.ts';
import { parseFlexibleDateToIso } from './fsnAgeingUtils.ts';
import {
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
} from './inputSanitizer.ts';
import {
  normalizePartCode,
  parseAlternatePartNosInput,
  sanitizeCompatibleModels,
} from './partLinkingUtils.ts';
import {
  roundLubricantQty,
} from './lubricantUtils.ts';
import {
  auth,
  formatFirebaseAuthError,
  provisionEmailPasswordAuthUser,
  sendPasswordResetEmail,
} from './firebase.ts';

export { BusinessRuleError };

export function sanitizeId(raw: string, prefix: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  const base = cleaned || Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${prefix}_${base}`.slice(0, 120);
}

function shortDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6);
}

export function makeOrgScopedId(orgId: string, prefix: string, raw: string): string {
  const cleanOrg = orgId.trim();
  const normalizedRaw = raw.trim().toUpperCase();
  const hasPunctuation = /[^A-Z0-9]/.test(normalizedRaw);
  const cleanedFull = normalizedRaw
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleanOrg || cleanOrg === OWNER_ORGANIZATION_ID) {
    if (!hasPunctuation && cleanedFull.length > 0 && cleanedFull.length <= 72) {
      return `${prefix}_${cleanedFull}`.slice(0, 120);
    }
    if (!cleanedFull) {
      return sanitizeId(raw, prefix);
    }
    const suffix = shortDeterministicHash(normalizedRaw);
    return `${prefix}_${cleanedFull.slice(0, 64)}_${suffix}`.slice(0, 120);
  }

  const orgPrefix = cleanOrg
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 20);
  const needsHash = hasPunctuation || cleanedFull.length > 26;
  const basePart = cleanedFull
    ? needsHash
      ? `${cleanedFull.slice(0, 19)}_${shortDeterministicHash(normalizedRaw)}`
      : cleanedFull.slice(0, 26)
    : Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${orgPrefix}_${prefix}_${basePart}`.slice(0, 56);
}

export function getSettingsDocId(orgId: string): string {
  const cleanOrg = orgId.trim();
  return !cleanOrg || cleanOrg === OWNER_ORGANIZATION_ID ? 'general' : cleanOrg;
}

export function resolveActorOrgId(actor: UserProfile): string {
  const orgId = (actor.organizationId ?? '').trim();
  if (orgId.length >= 3) return orgId;
  if (actor.role === 'PLATFORM_OWNER') return OWNER_ORGANIZATION_ID;
  throw new BusinessRuleError(
    'INVALID_INPUT',
    'Your account is not assigned to an active store organization.'
  );
}

export function makeBalanceId(partId: string, rackId: string): string {
  const combined = `${partId}__${rackId}`;
  if (combined.length <= 120) return combined;
  return `${partId.slice(0, 56)}__${rackId.slice(0, 56)}`;
}

export function makeIdempotencyKey(prefix = 'tx'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, 100);
}

export function timestampToIso(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return null;
}

export function computeStockStatus(
  currentBalance: number,
  minStock: number
): StockStatus {
  if (currentBalance <= 0) return 'out_of_stock';
  const safeMin = Number.isFinite(minStock) ? Math.max(0, minStock) : 0;
  if (safeMin > 0 && currentBalance <= safeMin) return 'low_stock';
  return 'in_stock';
}

export interface InventoryHealthSummary {
  totalUnits: number;
  outOfStockCount: number;
  lowStockCount: number;
  totalAlertCount: number;
  qtyByPartId: Map<string, number>;
  partStatusById: Map<string, StockStatus>;
}

/**
 * Single source of truth for distinct-part stock health counts used by Dashboard,
 * Reorder/PO, Inventory, Reports, Sidebar, and Notification Center.
 */
export function computeInventoryHealthSummary(
  parts: readonly Part[],
  balances: readonly StockBalance[]
): InventoryHealthSummary {
  const qtyByPartId = new Map<string, number>();
  let totalUnits = 0;

  for (const b of balances) {
    const qty = Math.max(0, Number(b.currentBalance) || 0);
    totalUnits += qty;
    qtyByPartId.set(b.partId, (qtyByPartId.get(b.partId) ?? 0) + qty);
  }

  const partStatusById = new Map<string, StockStatus>();
  let outOfStockCount = 0;
  let lowStockCount = 0;

  for (const part of parts) {
    const totalQty = qtyByPartId.get(part.id) ?? 0;
    const status = computeStockStatus(totalQty, Number(part.partMinStock) || 0);
    partStatusById.set(part.id, status);
    if (status === 'out_of_stock') outOfStockCount += 1;
    else if (status === 'low_stock') lowStockCount += 1;
  }

  return {
    totalUnits,
    outOfStockCount,
    lowStockCount,
    totalAlertCount: outOfStockCount + lowStockCount,
    qtyByPartId,
    partStatusById,
  };
}

export function isPlatformOwnerRole(role: UserRole | undefined): boolean {
  return role === 'PLATFORM_OWNER';
}

export function isStoreOperatorRole(role: UserRole | undefined): boolean {
  return role === 'PLATFORM_OWNER' || role === 'STORE_ADMIN' || role === 'STORE_MANAGER';
}

export function isAdminRole(role: UserRole | undefined): boolean {
  return role === 'PLATFORM_OWNER' || role === 'STORE_ADMIN';
}

export function findBalanceForPartAndRack(
  balances: StockBalance[],
  partId: string,
  rackId: string
): StockBalance | null {
  const canonicalId = makeBalanceId(partId, rackId);
  return (
    balances.find((b) => b.id === canonicalId) ??
    balances.find((b) => b.partId === partId && b.rackId === rackId) ??
    null
  );
}

export async function ensureUserProfile(authUser: {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified?: boolean;
}): Promise<UserProfile> {
  let savedLang: 'en' | 'hi' = 'en';
  let savedThemeRaw: string | null = 'system';
  try {
    if (typeof window !== 'undefined') {
      savedLang = window.localStorage.getItem('rackstock_lang') === 'hi' ? 'hi' : 'en';
      savedThemeRaw = window.localStorage.getItem('rackstock_theme');
    }
  } catch {
    savedLang = 'en';
    savedThemeRaw = 'system';
  }
  const savedTheme: ThemeMode =
    savedThemeRaw === 'light' || savedThemeRaw === 'dark' ? savedThemeRaw : 'system';
  const displayName = (authUser.displayName ?? (authUser.email ?? '').split('@')[0] ?? 'User')
    .trim()
    .slice(0, 120);

  const res = await d1AuthPost<{ ok: boolean; profile: UserProfile }>(
    '/api/auth/ensure-profile',
    {
      displayName,
      language: savedLang,
      theme: savedTheme,
    }
  );
  return res.profile;
}

export async function updateOwnPreferences(
  _uid: string,
  updates: { displayName?: string; language?: Language; theme?: ThemeMode }
): Promise<void> {
  await d1AuthPost('/api/profile/preferences', {
    ...(updates.displayName !== undefined ? { displayName: updates.displayName } : {}),
    ...(updates.language !== undefined ? { language: updates.language } : {}),
    ...(updates.theme !== undefined ? { theme: updates.theme } : {}),
  });
}

export async function writeAuditLog(
  actor: UserProfile,
  action: string,
  entityType: string,
  entityId: string,
  summary: string
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) return;
  resolveActorOrgId(actor);
  await d1Rpc('writeAuditLog', {
    action: action.slice(0, 60),
    entityType: entityType.slice(0, 40),
    entityId: entityId.slice(0, 128),
    summary: summary.slice(0, 300),
  });
}

export async function savePart(
  actor: UserProfile,
  input: {
    id?: string;
    partNumber: string;
    description: string;
    barcode: string;
    category: string;
    unit: string;
    partMinStock: number;
    unitPrice?: number;
    lastIssuedDate?: string;
    supersededBy?: string;
    replacesPartNo?: string;
    alternatePartNos?: string[] | string;
    compatibleModels?: string;
    rackId?: string;
    rackCode?: string;
    openingQuantity?: number;
    stockAdjustDirection?: 'IN' | 'OUT';
    rackMinStock?: number;
    existingBalances?: StockBalance[];
    idempotencyKey?: string;
  }
): Promise<string> {
  resolveActorOrgId(actor);
  const partNumber = sanitizePartNumber(input.partNumber);
  const description = sanitizeTextInput(input.description, { maxLength: 300 });
  const barcode = sanitizeTextInput(input.barcode, { maxLength: 120 });
  const category = sanitizeTextInput(input.category, { maxLength: 80 });
  const unit = sanitizeTextInput(input.unit, { maxLength: 30 }) || 'PCS';
  if (!partNumber) {
    throw new BusinessRuleError('INVALID_INPUT', 'Part Number is required.');
  }
  if (!description) {
    throw new BusinessRuleError('INVALID_INPUT', 'Part Description is required.');
  }
  const normalizedOwnCode = normalizePartCode(partNumber);
  const rawSuperseded = normalizePartCode(input.supersededBy ?? '');
  const supersededBy = rawSuperseded && rawSuperseded !== normalizedOwnCode ? rawSuperseded : '';
  const rawReplaces = normalizePartCode(input.replacesPartNo ?? '');
  const replacesPartNo = rawReplaces && rawReplaces !== normalizedOwnCode ? rawReplaces : '';
  const alternatePartNos = parseAlternatePartNosInput(input.alternatePartNos, partNumber);
  const compatibleModels = sanitizeCompatibleModels(input.compatibleModels ?? '');
  const unitPrice = Math.min(100000000, Math.max(0, Number(input.unitPrice) || 0));
  const lastIssuedDate = parseFlexibleDateToIso(input.lastIssuedDate) ?? '';
  const partMinStock = Math.max(0, Number(input.partMinStock) || 0);
  const openingQuantity = Math.max(0, Number(input.openingQuantity) || 0);
  const stockAdjustDirection: 'IN' | 'OUT' =
    input.stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
  const rackMinStock =
    input.rackMinStock !== undefined ? Math.max(0, Number(input.rackMinStock) || 0) : undefined;
  const rackCode = sanitizeRackCode(input.rackCode ?? '');
  const rackId = (input.rackId ?? '').trim();

  const res = await d1Rpc<{ partId: string }>('savePart', {
    ...(input.id ? { id: input.id } : {}),
    partNumber,
    description,
    barcode,
    category,
    unit,
    partMinStock,
    unitPrice,
    lastIssuedDate,
    supersededBy,
    replacesPartNo,
    alternatePartNos,
    compatibleModels,
    ...(rackId ? { rackId } : {}),
    ...(rackCode ? { rackCode } : {}),
    openingQuantity,
    stockAdjustDirection,
    ...(rackMinStock !== undefined ? { rackMinStock } : {}),
    idempotencyKey: input.idempotencyKey ?? makeIdempotencyKey('open'),
  });

  return res.partId;
}

export async function deleteStockBalanceRecord(
  actor: UserProfile,
  balance: StockBalance,
  idempotencyKey?: string
): Promise<{ skippedDuplicate: boolean; deletedQuantity: number }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Store Admin or Store Manager permission required to delete stock entries.'
    );
  }
  resolveActorOrgId(actor);
  const res = await d1Rpc<{ skippedDuplicate: boolean; deletedQuantity: number }>(
    'deleteStockBalance',
    {
      balanceId: balance.id,
      idempotencyKey: idempotencyKey ?? makeIdempotencyKey('delbal'),
    }
  );
  return {
    skippedDuplicate: Boolean(res.skippedDuplicate),
    deletedQuantity: Number(res.deletedQuantity) || 0,
  };
}

export async function deletePartRecord(
  actor: UserProfile,
  part: Part,
  idempotencyKey?: string
): Promise<{ skippedDuplicate: boolean; clearedRacks: number; totalRemoved: number }> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required to delete parts.');
  }
  resolveActorOrgId(actor);
  const res = await d1Rpc<{
    skippedDuplicate: boolean;
    clearedRacks: number;
    totalRemoved: number;
  }>('deletePart', {
    partId: part.id,
    partNumber: part.partNumber,
    description: part.description,
    idempotencyKey: idempotencyKey ?? makeIdempotencyKey('delpart'),
  });
  return {
    skippedDuplicate: Boolean(res.skippedDuplicate),
    clearedRacks: Number(res.clearedRacks) || 0,
    totalRemoved: Number(res.totalRemoved) || 0,
  };
}

export async function saveRack(
  actor: UserProfile,
  input: {
    id?: string;
    code: string;
    name: string;
    zone: string;
    notes: string;
    active: boolean;
    existingRacks?: Rack[];
    existingBalances?: StockBalance[];
  }
): Promise<string> {
  resolveActorOrgId(actor);
  const code = sanitizeRackCode(input.code);
  const name = sanitizeTextInput(input.name, { maxLength: 100 }) || code;
  const zone = sanitizeTextInput(input.zone, { maxLength: 80 });
  const notes = sanitizeTextInput(input.notes, { maxLength: 300, multiline: true });

  if (!code) {
    throw new BusinessRuleError('INVALID_INPUT', 'Rack Number is required.');
  }

  if (input.existingRacks) {
    const conflict = input.existingRacks.find(
      (r) => r.code.trim().toUpperCase() === code && r.id !== input.id
    );
    if (conflict) {
      throw new BusinessRuleError('DUPLICATE_RACK', `Rack Number ${code} already exists.`);
    }
  }

  const res = await d1Rpc<{ rackId: string }>('saveRack', {
    ...(input.id ? { id: input.id } : {}),
    code,
    name,
    zone,
    notes,
    active: Boolean(input.active),
  });
  return res.rackId;
}

export async function deleteRackRecord(actor: UserProfile, rack: Rack): Promise<void> {
  resolveActorOrgId(actor);
  await d1Rpc('deleteRack', { rackId: rack.id });
}

export async function updateRackMinStock(
  actor: UserProfile,
  balance: StockBalance,
  newMinStock: number
): Promise<void> {
  resolveActorOrgId(actor);
  const safeMin = Math.max(0, Number(newMinStock) || 0);
  await d1Rpc('updateRackMinStock', {
    balanceId: balance.id,
    newMinStock: safeMin,
  });
}

export async function executeAtomicStockOperation(
  actor: UserProfile,
  payload: StockOperationPayload
): Promise<{ skippedDuplicate: boolean }> {
  resolveActorOrgId(actor);
  const cleanSrcRackCode = sanitizeRackCode(payload.rackCode ?? '');
  const cleanDstRackCode = sanitizeRackCode(payload.destinationRackCode ?? '');

  if (!payload.partId || (!payload.rackId && !cleanSrcRackCode)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Part and Rack Number are required.');
  }

  const effectiveRackId = (payload.rackId ?? '').trim();
  const effectiveDestRackId = (payload.destinationRackId ?? '').trim();

  if (payload.operation === 'TRANSFER') {
    if (!effectiveDestRackId && !cleanDstRackCode) {
      throw new BusinessRuleError('INVALID_INPUT', 'Destination Rack Number is required.');
    }
    if (
      (effectiveRackId && effectiveDestRackId && effectiveRackId === effectiveDestRackId) ||
      (cleanSrcRackCode && cleanDstRackCode && cleanSrcRackCode === cleanDstRackCode)
    ) {
      throw new BusinessRuleError(
        'SAME_RACK',
        'Source and destination Rack Numbers must be different.'
      );
    }
    if (!(payload.quantity > 0)) {
      throw new BusinessRuleError('INVALID_INPUT', 'Transfer quantity must be positive.');
    }
  } else if (payload.operation === 'IN' || payload.operation === 'OUT') {
    if (!(payload.quantity > 0)) {
      throw new BusinessRuleError('INVALID_INPUT', 'Quantity must be positive.');
    }
  } else if (payload.operation === 'ADJUSTMENT') {
    if (payload.targetBalance === undefined || payload.targetBalance < 0) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'Target balance must be zero or greater.'
      );
    }
  }

  const res = await d1Rpc<{ skippedDuplicate: boolean }>('executeStockOperation', {
    ...payload,
    referenceNo: sanitizeTextInput(payload.referenceNo, { maxLength: 80 }),
    remarks: sanitizeTextInput(payload.remarks, { maxLength: 300 }),
    rackCode: cleanSrcRackCode,
    destinationRackCode: cleanDstRackCode,
  });

  return { skippedDuplicate: Boolean(res.skippedDuplicate) };
}

export async function applyExcelReconciliation(
  actor: UserProfile,
  items: ExcelReconciliationItem[],
  _existingParts: Part[],
  _existingRacks: Rack[],
  _existingBalances: StockBalance[]
): Promise<{ appliedCount: number }> {
  resolveActorOrgId(actor);
  const actionable = items.filter(
    (item) => item.action !== 'invalid' && item.action !== 'unchanged'
  );
  if (actionable.length === 0) {
    return { appliedCount: 0 };
  }

  const res = await d1Rpc<{ appliedCount: number }>('applyExcelReconciliation', {
    items: actionable,
  });
  return { appliedCount: Number(res.appliedCount) || 0 };
}

export async function updateUserRoleOrStatus(
  actor: UserProfile,
  targetUser: UserProfile,
  updates: {
    displayName?: string;
    mobile?: string;
    role?: UserRole;
    active?: boolean;
    approvalStatus?: UserApprovalStatus;
  }
): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  const isSelfEdit = targetUser.uid === actor.uid;

  if (actor.role !== 'PLATFORM_OWNER') {
    if (targetUser.organizationId !== actorOrgId) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'You can only manage staff accounts inside your own store.'
      );
    }
    if (!isSelfEdit && (targetUser.role === 'PLATFORM_OWNER' || targetUser.role === 'STORE_ADMIN')) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'Store Admins can only manage STORE_MANAGER and STORE_STAFF accounts.'
      );
    }
    if (
      updates.role !== undefined &&
      updates.role !== 'STORE_MANAGER' &&
      updates.role !== 'STORE_STAFF'
    ) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'Store Admins can only assign STORE_MANAGER or STORE_STAFF roles.'
      );
    }
    if (isSelfEdit && (updates.role !== undefined || updates.active !== undefined)) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'You cannot modify your own role or active status.'
      );
    }
  } else if (updates.role === 'PLATFORM_OWNER' && !isSelfEdit) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Cannot assign PLATFORM_OWNER to another user.'
    );
  }

  if (updates.displayName !== undefined && !updates.displayName.trim()) {
    throw new BusinessRuleError('INVALID_INPUT', 'Display Name cannot be empty.');
  }

  await d1Rpc('updateUserRoleOrStatus', {
    uid: targetUser.uid,
    ...(updates.displayName !== undefined ? { displayName: updates.displayName.trim().slice(0, 120) } : {}),
    ...(updates.mobile !== undefined ? { mobile: updates.mobile.trim().slice(0, 30) } : {}),
    ...(updates.role !== undefined ? { role: updates.role } : {}),
    ...(updates.active !== undefined ? { active: updates.active } : {}),
    ...(updates.approvalStatus !== undefined ? { approvalStatus: updates.approvalStatus } : {}),
  });
}

export async function approveUserAccount(
  actor: UserProfile,
  targetUser: UserProfile,
  role: UserRole
): Promise<void> {
  if (!isPlatformOwnerRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can approve pending accounts.');
  }
  if (role === 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Cannot approve a user as PLATFORM_OWNER.');
  }
  await d1Rpc('approveUserAccount', { uid: targetUser.uid, role });
}

export async function rejectUserAccount(
  actor: UserProfile,
  targetUser: UserProfile
): Promise<void> {
  if (!isPlatformOwnerRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can reject pending accounts.');
  }
  await d1Rpc('rejectUserAccount', { uid: targetUser.uid });
}

export async function createUserAccount(
  actor: UserProfile,
  input: {
    email: string;
    displayName: string;
    mobile?: string;
    role: UserRole;
    password?: string;
  }
): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  resolveActorOrgId(actor);
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.trim().slice(0, 120);
  const mobile = (input.mobile ?? '').trim().slice(0, 30);
  const password = (input.password ?? '').trim();

  if (!email || !displayName) {
    throw new BusinessRuleError('INVALID_INPUT', 'Email and display name are required.');
  }
  if (password.length < 6) {
    throw new BusinessRuleError('INVALID_INPUT', 'Password must be at least 6 characters.');
  }
  if (input.role === 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Cannot create another Platform Owner account.');
  }
  if (
    actor.role !== 'PLATFORM_OWNER' &&
    input.role !== 'STORE_MANAGER' &&
    input.role !== 'STORE_STAFF'
  ) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Store Admins can only create STORE_MANAGER or STORE_STAFF accounts.'
    );
  }

  let provisionedUid = '';
  try {
    const authRes = await provisionEmailPasswordAuthUser(email, password, displayName);
    provisionedUid = authRes.uid;
  } catch (authError) {
    throw new BusinessRuleError('INVALID_INPUT', formatFirebaseAuthError(authError));
  }

  await d1Rpc('createUserProfile', {
    uid: provisionedUid,
    email,
    displayName,
    mobile,
    role: input.role,
  });
}

export async function resetUserAccount(
  actor: UserProfile,
  targetUser: UserProfile
): Promise<{ resetEmailSent: boolean; resetEmailError?: string }> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  if (actor.role !== 'PLATFORM_OWNER' && targetUser.organizationId !== actorOrgId) {
    throw new BusinessRuleError('INVALID_INPUT', 'You can only reset users inside your own store.');
  }

  await d1Rpc('resetUserAccount', { uid: targetUser.uid });

  let resetEmailSent = false;
  let resetEmailError: string | undefined;
  if (targetUser.email && targetUser.email.includes('@')) {
    try {
      await sendPasswordResetEmail(auth, targetUser.email.trim());
      resetEmailSent = true;
    } catch (emailErr) {
      resetEmailError = formatFirebaseAuthError(emailErr);
    }
  } else {
    resetEmailError = 'User has no valid email address for password reset.';
  }

  return { resetEmailSent, resetEmailError };
}

export interface DeleteUserAccountOptions {
  endpointUrl?: string;
  getIdToken?: () => Promise<string | null>;
  fetchFn?: typeof fetch;
}

function getConfiguredUserDeleteEndpoint(explicitEndpoint?: string): string {
  if (explicitEndpoint !== undefined) {
    return explicitEndpoint.trim();
  }
  const metaEnv = (import.meta as { env?: Record<string, unknown> }).env;
  return String(metaEnv?.VITE_USER_DELETE_ENDPOINT ?? '').trim();
}

export async function deleteUserAccount(
  actor: UserProfile,
  targetUser: UserProfile,
  options: DeleteUserAccountOptions = {}
): Promise<{ authRemovalRequired: boolean; serverManaged?: boolean }> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  if (targetUser.uid === actor.uid) {
    throw new BusinessRuleError('INVALID_INPUT', 'You cannot delete your own account.');
  }
  if (targetUser.role === 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Cannot delete the Platform Owner account.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  if (actor.role !== 'PLATFORM_OWNER') {
    if (targetUser.organizationId !== actorOrgId) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'You can only delete staff accounts inside your own store.'
      );
    }
    if (targetUser.role === 'STORE_ADMIN') {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'Store Admins can only delete STORE_MANAGER or STORE_STAFF accounts.'
      );
    }
  }

  const endpointUrl = getConfiguredUserDeleteEndpoint(options.endpointUrl);
  if (endpointUrl) {
    const token = options.getIdToken
      ? await options.getIdToken()
      : await auth.currentUser?.getIdToken();
    if (!token) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'Active authenticated session is required to delete a user account.'
      );
    }
    const fetchImpl = options.fetchFn ?? fetch;
    const response = await fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetUid: targetUser.uid }),
    });

    let body: { ok?: boolean; message?: string; authDeleted?: boolean; firestoreDeleted?: boolean } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      body = {};
    }

    if (!response.ok || !body.ok || !body.authDeleted || !body.firestoreDeleted) {
      throw new Error(
        body.message ||
          `Server user deletion failed with HTTP ${response.status}. Please retry.`
      );
    }

    return { authRemovalRequired: false, serverManaged: true };
  }

  const res = await d1Rpc<{ authRemovalRequired?: boolean; serverManaged?: boolean }>(
    'deleteUserAccount',
    { uid: targetUser.uid }
  );
  return {
    authRemovalRequired: res.authRemovalRequired !== false,
    serverManaged: Boolean(res.serverManaged),
  };
}

export async function saveWorkspaceSettings(
  actor: UserProfile,
  _existing: WorkspaceSettings | null,
  input: {
    organizationName: string;
    warehouseCode: string;
    defaultMinStock: number;
    lowStockAlertPercent: number;
  }
): Promise<void> {
  resolveActorOrgId(actor);
  const organizationName = sanitizeTextInput(input.organizationName, { maxLength: 120 }) || 'RackStock Store';
  const warehouseCode = sanitizeRackCode(input.warehouseCode) || 'WH-01';
  const defaultMinStock = Math.max(0, Math.min(1000000, Number(input.defaultMinStock) || 0));
  const lowStockAlertPercent = Math.max(
    0,
    Math.min(500, Number(input.lowStockAlertPercent) || 0)
  );

  await d1Rpc('saveSettings', {
    organizationName,
    warehouseCode,
    defaultMinStock,
    lowStockAlertPercent,
  });
}

export async function saveCompanyProfile(
  actor: UserProfile,
  _organization: Organization | null,
  _settings: WorkspaceSettings | null,
  input: Omit<CompanyProfile, 'updatedAt'>
): Promise<CompanyProfile> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Only Store Admins can update the Company / Workshop Profile.'
    );
  }

  const orgId = resolveActorOrgId(actor);
  const cleanName = sanitizeCompanyName(input.companyName);
  const cleanAddress = sanitizeCompanyAddress(input.address);
  const cleanPhone = String(input.phone ?? '').trim().slice(0, 30);
  const cleanGstin = String(input.gstin ?? '').trim().toUpperCase().slice(0, 30);
  const cleanLogo = sanitizeCompanyLogoDataUrl(input.logoDataUrl);
  const cleanTerms = String(input.termsAndConditions ?? '').trim().slice(0, 1000);

  const saved = writeStoreCompanyProfile(orgId, {
    companyName: cleanName,
    logoDataUrl: cleanLogo,
    address: cleanAddress,
    phone: cleanPhone,
    gstin: cleanGstin,
    termsAndConditions: cleanTerms,
  });

  const res = await d1Rpc<{ profile?: CompanyProfile }>('saveCompanyProfile', {
    companyName: cleanName,
    address: cleanAddress,
    phone: cleanPhone,
    gstin: cleanGstin,
    logoDataUrl: cleanLogo,
    termsAndConditions: cleanTerms,
  });

  return res.profile ?? saved;
}

export async function restoreFromBackupSnapshot(
  actor: UserProfile,
  snapshot: BackupSnapshot,
  _existingIds?: {
    parts?: Set<string>;
    racks?: Set<string>;
    balances?: Set<string>;
    hasSettings?: boolean;
    lubricantDrums?: Set<string>;
    vehicleEntries?: Set<string>;
    estimates?: Set<string>;
  }
): Promise<void> {
  const orgId = resolveActorOrgId(actor);
  await d1Rpc('restoreBackup', { snapshot });

  if (snapshot.companyProfile) {
    writeStoreCompanyProfile(orgId, {
      companyName: snapshot.companyProfile.companyName,
      logoDataUrl: snapshot.companyProfile.logoDataUrl,
      address: snapshot.companyProfile.address,
      phone: snapshot.companyProfile.phone,
      gstin: snapshot.companyProfile.gstin,
      termsAndConditions: snapshot.companyProfile.termsAndConditions,
    });
  }
}

export async function saveVehicleRegisterEntries(
  actor: UserProfile,
  entries: Array<{
    idempotencyKey?: string;
    date: string;
    vehicleNumber: string;
    partId: string;
    partNumber: string;
    description: string;
    quantity: number;
    jobCardNumber: string;
    issueType?: 'FLOOR' | 'OTC';
    paidPrice: number;
    warrantyPrice: number;
    amcPrice: number;
    fmsPrice: number;
    rackId?: string;
    drumId?: string;
  }>,
  _balances: StockBalance[],
  options?: {
    linkedEstimateId?: string;
    linkedEstimateNumber?: string;
    linkedDraftId?: string;
  }
): Promise<{
  savedCount: number;
  skippedDuplicates: number;
  estimateConverted?: boolean;
  draftClosed?: boolean;
}> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }
  if (entries.length === 0) {
    return { savedCount: 0, skippedDuplicates: 0 };
  }

  resolveActorOrgId(actor);
  for (const item of entries) {
    const rawQty = Number(item.quantity);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        `Quantity must be greater than zero for part ${item.partNumber}.`
      );
    }
  }

  const res = await d1Rpc<{
    savedCount: number;
    skippedDuplicates: number;
    estimateConverted?: boolean;
    draftClosed?: boolean;
  }>('saveVehicleEntries', {
    entries,
    options: options ?? {},
  });

  return {
    savedCount: Number(res.savedCount) || 0,
    skippedDuplicates: Number(res.skippedDuplicates) || 0,
    estimateConverted: Boolean(res.estimateConverted),
    draftClosed: Boolean(res.draftClosed),
  };
}

export async function updateVehicleRegisterEntry(
  actor: UserProfile,
  entry: VehicleRegisterEntry,
  updates: {
    date: string;
    vehicleNumber: string;
    jobCardNumber: string;
    issueType?: 'FLOOR' | 'OTC';
    partId?: string;
    partNumber?: string;
    description?: string;
    rackId?: string;
    quantity: number;
    paidPrice: number;
    warrantyPrice: number;
    amcPrice: number;
    fmsPrice: number;
    remarks?: string;
  },
  idempotencyKey: string,
  _balances?: StockBalance[]
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }
  resolveActorOrgId(actor);
  const rawNextQty = Number(updates.quantity);
  if (!Number.isFinite(rawNextQty) || rawNextQty <= 0) {
    throw new BusinessRuleError('INVALID_INPUT', 'Quantity must be greater than zero.');
  }

  await d1Rpc('updateVehicleEntry', {
    entryId: entry.id,
    updates: {
      ...updates,
      quantity: roundLubricantQty(rawNextQty),
    },
    idempotencyKey: idempotencyKey || makeIdempotencyKey('jcedit'),
  });
}

export async function deleteVehicleRegisterEntry(
  actor: UserProfile,
  entry: VehicleRegisterEntry,
  _balances?: StockBalance[]
): Promise<void> {
  if (!isAdminRole(actor.role) && !isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Permission denied.');
  }
  resolveActorOrgId(actor);
  await d1Rpc('deleteVehicleEntry', { entryId: entry.id });
}

export async function saveJobCardDraft(
  actor: UserProfile,
  draft: {
    id?: string;
    date: string;
    vehicleNumber: string;
    jobCardNumber: string;
    notes?: string;
    items: Array<{
      id: string;
      partNumberInput: string;
      partId: string;
      description: string;
      quantity: string;
      issueType: 'FLOOR' | 'OTC';
      category: 'paid' | 'warranty' | 'amc' | 'fms';
      unitPrice: string;
      rackId: string;
      customDescription?: string;
      customRackCode?: string;
    }>;
    linkedEstimateId?: string;
    linkedEstimateNumber?: string;
  }
): Promise<{ id: string }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }
  resolveActorOrgId(actor);
  const res = await d1Rpc<{ id: string }>('saveJobCardDraft', { draft });
  return { id: String(res.id) };
}

export async function deleteJobCardDraft(
  actor: UserProfile,
  draftId: string
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }
  resolveActorOrgId(actor);
  await d1Rpc('deleteJobCardDraft', { draftId });
}

export async function clearAllInventoryData(actor: UserProfile): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  resolveActorOrgId(actor);
  await d1Rpc('clearAllInventory', {});
}

export interface SubmitStockAdjustmentRequestInput {
  partNumber: string;
  description: string;
  unit?: string;
  rackId?: string;
  rackCode: string;
  requestedQty: number;
  adjustmentDirection?: 'IN' | 'OUT';
  reason?: string;
}

export async function submitStockAdjustmentRequest(
  actor: UserProfile,
  input: SubmitStockAdjustmentRequestInput
): Promise<StockAdjustmentRequest> {
  resolveActorOrgId(actor);
  const partNumber = sanitizePartNumber(input.partNumber);
  const rackCode = sanitizeRackCode(input.rackCode);
  const requestedQty = Number(input.requestedQty);
  const adjustmentDirection: 'IN' | 'OUT' =
    input.adjustmentDirection === 'OUT' ? 'OUT' : 'IN';
  if (!partNumber) {
    throw new BusinessRuleError('INVALID_INPUT', 'Part Number is required.');
  }
  if (!rackCode) {
    throw new BusinessRuleError('INVALID_INPUT', 'Rack / Location is required.');
  }
  if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
    throw new BusinessRuleError('INVALID_INPUT', 'Requested quantity must be greater than 0.');
  }
  const res = await d1Rpc<{ ok: boolean; id: string; request: StockAdjustmentRequest }>(
    'submitStockAdjustmentRequest',
    {
      partNumber,
      description: sanitizeTextInput(input.description, { maxLength: 300 }),
      unit: sanitizeTextInput(input.unit ?? 'PCS', { maxLength: 30 }) || 'PCS',
      rackId: input.rackId ? String(input.rackId).trim() : '',
      rackCode,
      requestedQty,
      adjustmentDirection,
      reason: sanitizeTextInput(input.reason ?? '', { maxLength: 300 }),
    }
  );
  return res.request;
}

export async function approveStockAdjustmentRequest(
  actor: UserProfile,
  requestId: string,
  options?: { approvedQty?: number; adminNote?: string }
): Promise<StockAdjustmentRequest> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  resolveActorOrgId(actor);
  const res = await d1Rpc<{ ok: boolean; id: string; request: StockAdjustmentRequest }>(
    'approveStockAdjustmentRequest',
    {
      requestId,
      approvedQty: options?.approvedQty,
      adminNote: options?.adminNote ? sanitizeTextInput(options.adminNote, { maxLength: 300 }) : '',
    }
  );
  return res.request;
}

export async function rejectStockAdjustmentRequest(
  actor: UserProfile,
  requestId: string,
  adminNote?: string
): Promise<StockAdjustmentRequest> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  resolveActorOrgId(actor);
  const res = await d1Rpc<{ ok: boolean; id: string; request: StockAdjustmentRequest }>(
    'rejectStockAdjustmentRequest',
    {
      requestId,
      adminNote: adminNote ? sanitizeTextInput(adminNote, { maxLength: 300 }) : '',
    }
  );
  return res.request;
}

