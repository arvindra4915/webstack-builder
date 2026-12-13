import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { Timestamp } from 'firebase/firestore';
import {
  OWNER_ORGANIZATION_ID,
  deriveAccountStatus,
  isVerifiedBootstrapOwnerIdentity,
  normalizeUserRole,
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
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
  sanitizeVehicleNumber,
} from './inputSanitizer.ts';
import {
  normalizePartCode,
  parseAlternatePartNosInput,
  sanitizeCompatibleModels,
} from './partLinkingUtils.ts';
import { parseFlexibleDateToIso } from './fsnAgeingUtils.ts';
import {
  buildLubricantFirestorePayload,
  computeDrumMetrics,
  deleteDispenseLogEntry,
  dispenseFromDrum,
  extractDispenseIdFromMovementId,
  extractDrumIdFromRackId,
  isOilDrumRackId,
  makeOilDispenseMovementId,
  makeOilDrumRackId,
  mapLubricantDrumDoc,
  roundLubricantQty,
  updateDispenseLogEntry,
} from './lubricantUtils.ts';
import {
  OperationType,
  auth,
  db,
  formatFirebaseAuthError,
  handleFirestoreError,
  provisionEmailPasswordAuthUser,
  sendPasswordResetEmail,
} from './firebase.ts';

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

/**
 * Deterministic 32-bit FNV-1a base36 short hash (6 chars) used only when raw identifiers
 * contain non-alphanumeric punctuation that would otherwise collapse (e.g. `AB-1` vs `AB/1`)
 * or exceed safe document ID truncation lengths.
 */
function shortDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6);
}

/**
 * Generates a deterministic document ID scoped to the store's organizationId.
 * - For the owner's legacy store (`rackstock-main`), preserves the exact legacy ID format
 *   (`part_...`, `rack_...`) for clean alphanumeric codes so 100% of existing documents stay intact.
 * - Appends a deterministic hash suffix whenever punctuation collapses (e.g. `AB-1` vs `AB/1`)
 *   or truncation occurs so two distinct Part Numbers or Rack Codes can never collide.
 */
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
  if (typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate().toISOString();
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
  const path = `users/${authUser.uid}`;
  const ref = doc(db, 'users', authUser.uid);
  try {
    const email = (authUser.email ?? '').trim().slice(0, 200);
    // RS-01: Require verified email token (or exact provisioned owner UID + email) for bootstrap Platform Owner elevation;
    // already-provisioned active /users/{uid} docs with role == 'PLATFORM_OWNER' remain supported.
    const isVerifiedBootstrapOwner = isVerifiedBootstrapOwnerIdentity(
      authUser.uid,
      email,
      authUser.emailVerified
    );
    const displayName = (authUser.displayName ?? email.split('@')[0] ?? 'User')
      .trim()
      .slice(0, 120);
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

    let existingData: Record<string, unknown> | null = null;
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        existingData = snap.data();
      }
    } catch {
      // Ignore offline read failure and proceed to upsert
    }

    if (existingData) {
      const rawApproval = String(existingData.approvalStatus ?? '');
      const approvalStatus: UserApprovalStatus =
        rawApproval === 'pending' || rawApproval === 'approved' || rawApproval === 'rejected'
          ? rawApproval
          : 'approved';
      const active = existingData.active !== false;
      const isExistingOwnerDoc =
        existingData.role === 'PLATFORM_OWNER' && active && approvalStatus === 'approved';
      const isOwner = isVerifiedBootstrapOwner || isExistingOwnerDoc;
      const role = isOwner
        ? 'PLATFORM_OWNER'
        : normalizeUserRole(existingData.role, isVerifiedBootstrapOwner ? email : undefined);
      const rawOrgId = String(existingData.organizationId ?? '').trim();
      const isLegacyActiveOwnerStaff =
        !rawOrgId && active && approvalStatus === 'approved';
      const organizationId = rawOrgId
        ? rawOrgId
        : isOwner || isLegacyActiveOwnerStaff
          ? OWNER_ORGANIZATION_ID
          : '';
      const accountStatus = deriveAccountStatus(
        existingData.accountStatus,
        active,
        approvalStatus
      );

      // Silently upgrade verified owner's own legacy `admin` doc to `PLATFORM_OWNER` + `rackstock-main`
      if (
        isVerifiedBootstrapOwner &&
        (existingData.role !== 'PLATFORM_OWNER' ||
          existingData.organizationId !== OWNER_ORGANIZATION_ID ||
          existingData.accountStatus !== 'ACTIVE')
      ) {
        void updateDoc(ref, {
          role: 'PLATFORM_OWNER',
          organizationId: OWNER_ORGANIZATION_ID,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Non-fatal; local profile is already normalized
        });
      }

      return {
        uid: authUser.uid,
        email: String(existingData.email ?? email),
        displayName: String(existingData.displayName ?? displayName),
        mobile: existingData.mobile ? String(existingData.mobile) : undefined,
        role,
        organizationId,
        active: isOwner ? true : active,
        accountStatus: isOwner ? 'ACTIVE' : accountStatus,
        approvalStatus: isOwner ? 'approved' : approvalStatus,
        language: (existingData.language === 'hi' ? 'hi' : 'en') as Language,
        theme: (['light', 'dark', 'system'].includes(String(existingData.theme))
          ? existingData.theme
          : savedTheme) as ThemeMode,
        createdAt: timestampToIso(existingData.createdAt),
        updatedAt: timestampToIso(existingData.updatedAt),
      };
    }

    const isOwner = isVerifiedBootstrapOwner;
    const role: UserRole = isOwner ? 'PLATFORM_OWNER' : 'STORE_STAFF';
    const active = isOwner;
    const approvalStatus: UserApprovalStatus = isOwner ? 'approved' : 'pending';
    const accountStatus = isOwner ? 'ACTIVE' : 'PENDING';
    const organizationId = isOwner ? OWNER_ORGANIZATION_ID : '';

    const payload = {
      uid: authUser.uid,
      email,
      displayName,
      mobile: '',
      role,
      organizationId,
      active,
      accountStatus,
      approvalStatus,
      language: savedLang,
      theme: savedTheme,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(ref, payload);

    return {
      uid: authUser.uid,
      email,
      displayName,
      mobile: '',
      role,
      organizationId,
      active,
      accountStatus,
      approvalStatus,
      language: savedLang,
      theme: savedTheme,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateOwnPreferences(
  uid: string,
  updates: { displayName?: string; language?: Language; theme?: ThemeMode }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (updates.displayName !== undefined) {
      const cleaned = updates.displayName.trim().slice(0, 120);
      if (cleaned) payload.displayName = cleaned;
    }
    if (updates.language !== undefined) payload.language = updates.language;
    if (updates.theme !== undefined) payload.theme = updates.theme;

    await updateDoc(doc(db, 'users', uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function writeAuditLog(
  actor: UserProfile,
  action: string,
  entityType: string,
  entityId: string,
  summary: string
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) return;
  const orgId = resolveActorOrgId(actor);
  const logId = makeIdempotencyKey('audit');
  const path = `auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      workspaceId: orgId,
      organizationId: orgId,
      action: action.slice(0, 60),
      entityType: entityType.slice(0, 40),
      entityId: entityId.slice(0, 128),
      summary: summary.slice(0, 300),
      actorUid: actor.uid,
      actorName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
      actorRole: actor.role,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export class BusinessRuleError extends Error {
  code:
    | 'DUPLICATE_TX'
    | 'INSUFFICIENT_STOCK'
    | 'SAME_RACK'
    | 'INVALID_INPUT'
    | 'DUPLICATE_RACK'
    | 'DUPLICATE_PART';
  constructor(
    code:
      | 'DUPLICATE_TX'
      | 'INSUFFICIENT_STOCK'
      | 'SAME_RACK'
      | 'INVALID_INPUT'
      | 'DUPLICATE_RACK'
      | 'DUPLICATE_PART',
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

/**
 * Creates or updates a Part and optionally initializes or adds Opening Quantity
 * into a selected Rack Number inside a single atomic Firestore transaction.
 * Supports adding the same Part Number to multiple Racks with independent stock balances.
 */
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
  const orgId = resolveActorOrgId(actor);
  const actorUid = auth.currentUser?.uid ?? actor.uid;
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
  const openingQty = Math.max(0, Number(input.openingQuantity) || 0);
  const stockAdjustDirection: 'IN' | 'OUT' =
    input.stockAdjustDirection === 'OUT' ? 'OUT' : 'IN';
  const rackMin =
    input.rackMinStock !== undefined ? Math.max(0, Number(input.rackMinStock) || 0) : 0;

  const inputRackCode = sanitizeRackCode(input.rackCode ?? '');
  let resolvedRackId = (input.rackId ?? '').trim();

  const partId = input.id ?? makeOrgScopedId(orgId, 'part', partNumber);
  const path = `parts/${partId}`;

  try {
    let createdPart = false;
    let addedRackCode = '';

    // RS-07: Enforce Part Number uniqueness within the store when editing or creating a part
    const duplicatePartSnap = await getDocs(
      query(
        collection(db, 'parts'),
        where('workspaceId', '==', orgId),
        where('partNumber', '==', partNumber)
      )
    );
    const conflictingPart = duplicatePartSnap.docs.find((d) => d.id !== partId);
    if (conflictingPart) {
      throw new BusinessRuleError(
        'DUPLICATE_PART',
        `Part Number "${partNumber}" already exists in this store.`
      );
    }

    if (!resolvedRackId && inputRackCode) {
      const matchedRacksSnap = await getDocs(
        query(
          collection(db, 'racks'),
          where('workspaceId', '==', orgId),
          where('code', '==', inputRackCode)
        )
      );
      resolvedRackId =
        matchedRacksSnap.docs[0]?.id ?? makeOrgScopedId(orgId, 'rack', inputRackCode);
    }

    // Pre-fetch any leftover orphaned stockBalances for this deterministic partId inside caller's store
    const existingPartBalancesSnap = await getDocs(
      query(
        collection(db, 'stockBalances'),
        where('workspaceId', '==', orgId),
        where('partId', '==', partId)
      )
    );
    const existingBalanceIds = existingPartBalancesSnap.docs.map((d) => d.id);

    const openMoveId = (input.idempotencyKey ?? makeIdempotencyKey('open')).slice(0, 120);

    await runTransaction(db, async (tx) => {
      const partRef = doc(db, 'parts', partId);
      const moveRef = doc(db, 'movements', openMoveId);

      let rackRef = null;
      let balRef = null;
      let targetBalId = '';

      if (resolvedRackId) {
        rackRef = doc(db, 'racks', resolvedRackId);
        const existingMatch = input.existingBalances
          ? findBalanceForPartAndRack(input.existingBalances, partId, resolvedRackId)
          : null;
        targetBalId = existingMatch?.id ?? makeBalanceId(partId, resolvedRackId);
        balRef = doc(db, 'stockBalances', targetBalId);
      }

      // All reads MUST happen before any writes in a Firestore transaction
      const [partSnap, moveSnap, rackSnap, balSnap] = await Promise.all([
        tx.get(partRef),
        input.idempotencyKey && openingQty > 0 ? tx.get(moveRef) : Promise.resolve(null),
        rackRef ? tx.get(rackRef) : Promise.resolve(null),
        balRef ? tx.get(balRef) : Promise.resolve(null),
      ]);

      if (moveSnap && moveSnap.exists()) {
        // Idempotent retry protection: this opening stock transaction already committed
        return;
      }

      if (partSnap.exists() && String(partSnap.data().workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Cross-store part access denied.');
      }

      if (resolvedRackId && (!rackSnap || !rackSnap.exists()) && !inputRackCode) {
        throw new BusinessRuleError('INVALID_INPUT', 'Selected Rack Number does not exist.');
      }
      if (rackSnap && rackSnap.exists() && String(rackSnap.data().workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Selected Rack belongs to another store.');
      }

      const orphanRefsToDelete: Array<ReturnType<typeof doc>> = [];
      if (!partSnap.exists() && existingBalanceIds.length > 0) {
        const otherBalIds = existingBalanceIds.filter((id) => id !== targetBalId);
        const otherSnaps = await Promise.all(
          otherBalIds.map((id) => tx.get(doc(db, 'stockBalances', id)))
        );
        for (let i = 0; i < otherSnaps.length; i++) {
          if (otherSnaps[i].exists()) {
            orphanRefsToDelete.push(doc(db, 'stockBalances', otherBalIds[i]));
          }
        }
      }

      // 1. Create or update Part catalog record
      if (partSnap.exists()) {
        tx.update(partRef, {
          organizationId: orgId,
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
          sellingRate: deleteField(),
          minStock: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        createdPart = true;
        tx.set(partRef, {
          workspaceId: orgId,
          organizationId: orgId,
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
          createdBy: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Clean any pre-existing orphaned balances from other racks for this newly created part
        for (const orphanRef of orphanRefsToDelete) {
          tx.delete(orphanRef);
        }
      }

      // 2. Initialize or add Opening Quantity into selected Rack Number (auto-creating Rack if new)
      if (resolvedRackId && balRef) {
        let rackCode = inputRackCode;
        if (rackSnap && rackSnap.exists()) {
          const rackData = rackSnap.data();
          rackCode = String(rackData.code ?? inputRackCode).slice(0, 40);
        } else if (inputRackCode && rackRef) {
          rackCode = inputRackCode;
          tx.set(rackRef, {
            workspaceId: orgId,
            organizationId: orgId,
            code: inputRackCode,
            name: inputRackCode,
            zone: '',
            notes: 'Auto-created during part entry',
            active: true,
            createdBy: actorUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          throw new BusinessRuleError('INVALID_INPUT', 'Selected Rack Number does not exist.');
        }
        addedRackCode = rackCode;

        if (balSnap && balSnap.exists()) {
          const prevData = balSnap.data();
          const isOrphanReset = !partSnap.exists();
          const prevBal = isOrphanReset ? 0 : Number(prevData.currentBalance) || 0;
          const prevIn = isOrphanReset ? 0 : Number(prevData.totalIn) || 0;
          const prevOut = isOrphanReset ? 0 : Number(prevData.totalOut) || 0;
          const prevMin = Number(prevData.rackMinStock ?? prevData.locationMinStock) || 0;
          const isDeduct = stockAdjustDirection === 'OUT' && openingQty > 0;
          if (isDeduct && openingQty > prevBal) {
            throw new BusinessRuleError(
              'INSUFFICIENT_STOCK',
              `Insufficient stock in Rack ${rackCode}. Available: ${prevBal}`
            );
          }
          const nextBal = isDeduct ? prevBal - openingQty : prevBal + openingQty;
          const nextIn = isDeduct ? prevIn : prevIn + openingQty;
          const nextOut = isDeduct ? prevOut + openingQty : prevOut;
          const nextMin = input.rackMinStock !== undefined ? rackMin : prevMin;

          tx.update(balRef, {
            organizationId: orgId,
            partNumber,
            partDescription: description,
            barcode,
            rackCode,
            totalIn: nextIn,
            totalOut: nextOut,
            currentBalance: nextBal,
            rackMinStock: nextMin,
            locationId: deleteField(),
            locationCode: deleteField(),
            locationMinStock: deleteField(),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });

          if (openingQty > 0) {
            tx.set(moveRef, {
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: openMoveId,
              type: isDeduct ? 'OUT' : 'IN',
              transferGroupId: '',
              partId,
              partNumber,
              partDescription: description,
              rackId: resolvedRackId,
              rackCode,
              counterpartRackCode: '',
              quantity: openingQty,
              previousBalance: prevBal,
              newBalance: nextBal,
              referenceNo: isDeduct ? 'PART-STOCK-OUT' : 'OPENING-STOCK',
              remarks: (isDeduct
                ? `Deducted stock from Rack ${rackCode}`
                : `Added stock to Rack ${rackCode}`
              ).slice(0, 300),
              performedByUid: actorUid,
              performedByName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
              createdAt: serverTimestamp(),
            });
          }
        } else {
          if (stockAdjustDirection === 'OUT' && openingQty > 0) {
            throw new BusinessRuleError(
              'INSUFFICIENT_STOCK',
              `Insufficient stock in Rack ${rackCode}. Available: 0`
            );
          }
          tx.set(balRef, {
            workspaceId: orgId,
            organizationId: orgId,
            partId,
            partNumber,
            partDescription: description,
            barcode,
            rackId: resolvedRackId,
            rackCode,
            totalIn: openingQty,
            totalOut: 0,
            currentBalance: openingQty,
            rackMinStock: rackMin,
            updatedBy: actorUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          if (openingQty > 0) {
            tx.set(moveRef, {
              workspaceId: orgId,
              organizationId: orgId,
              idempotencyKey: openMoveId,
              type: 'IN',
              transferGroupId: '',
              partId,
              partNumber,
              partDescription: description,
              rackId: resolvedRackId,
              rackCode,
              counterpartRackCode: '',
              quantity: openingQty,
              previousBalance: 0,
              newBalance: openingQty,
              referenceNo: 'OPENING-STOCK',
              remarks: `Opening stock in Rack ${rackCode}`.slice(0, 300),
              performedByUid: actorUid,
              performedByName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
              createdAt: serverTimestamp(),
            });
          }
        }
      }
    });

    // Propagate part metadata updates to other existing rack balances when editing/updating a part
    if (input.id && input.existingBalances) {
      const partBals = input.existingBalances.filter(
        (b) =>
          b.partId === partId &&
          b.workspaceId === orgId &&
          (!resolvedRackId || b.rackId !== resolvedRackId)
      );
      if (partBals.length > 0) {
        const metaBatch = writeBatch(db);
        for (const b of partBals) {
          metaBatch.update(doc(db, 'stockBalances', b.id), {
            organizationId: orgId,
            partNumber,
            partDescription: description,
            barcode,
            rackMinStock: b.rackMinStock,
            locationId: deleteField(),
            locationCode: deleteField(),
            locationMinStock: deleteField(),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });
        }
        await metaBatch.commit();
      }
    }

    await writeAuditLog(
      actor,
      createdPart ? 'PART_CREATED' : 'PART_UPDATED',
      'part',
      partId,
      addedRackCode
        ? `${createdPart ? 'Created' : 'Updated'} part ${partNumber} in Rack ${addedRackCode} (${stockAdjustDirection === 'OUT' ? 'deducted qty' : 'opening qty'}: ${openingQty})`
        : `${createdPart ? 'Created' : 'Updated'} part ${partNumber} (${description})`
    );

    return partId;
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

/**
 * Atomically deletes a single Part + Rack stock balance entry (never affecting other racks
 * for the same part) and records a permanent DELETE movement + audit trail entry with
 * idempotency protection against retries.
 */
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

  const orgId = resolveActorOrgId(actor);
  const path = `stockBalances/${balance.id}`;
  const moveId = (idempotencyKey ?? makeIdempotencyKey('delbal')).slice(0, 120);
  const auditId = makeIdempotencyKey('audit');

  let skippedDuplicate = false;
  let deletedQuantity = 0;

  try {
    await runTransaction(db, async (tx) => {
      const balRef = doc(db, 'stockBalances', balance.id);
      const moveRef = doc(db, 'movements', moveId);

      const [moveSnap, balSnap] = await Promise.all([tx.get(moveRef), tx.get(balRef)]);

      if (moveSnap.exists()) {
        skippedDuplicate = true;
        return;
      }

      if (!balSnap.exists()) {
        throw new BusinessRuleError(
          'INVALID_INPUT',
          `Stock entry for ${balance.partNumber} in Rack ${balance.rackCode} was already deleted.`
        );
      }

      const balData = balSnap.data();
      if (String(balData.workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Cross-store stock delete denied.');
      }

      const prevBal = Math.max(0, Number(balData.currentBalance) || 0);
      const partId = String(balData.partId ?? balance.partId);
      const partNumber = String(balData.partNumber ?? balance.partNumber).slice(0, 80);
      const partDescription = String(
        balData.partDescription ?? balance.partDescription
      ).slice(0, 300);
      const rackId = String(balData.rackId ?? balance.rackId);
      const rackCode = String(balData.rackCode ?? balance.rackCode).slice(0, 40);

      deletedQuantity = prevBal;

      // 1. Permanently remove ONLY this Part + Rack stock balance
      tx.delete(balRef);

      // 2. Record permanent DELETE transaction in immutable movement history
      tx.set(moveRef, {
        workspaceId: orgId,
        organizationId: orgId,
        idempotencyKey: moveId,
        type: 'DELETE',
        transferGroupId: '',
        partId,
        partNumber,
        partDescription,
        rackId,
        rackCode,
        counterpartRackCode: '',
        quantity: prevBal === 0 ? 0 : -prevBal,
        previousBalance: prevBal,
        newBalance: 0,
        referenceNo: 'STOCK-DELETE',
        remarks: `Stock deleted from Rack ${rackCode} (Qty removed: ${prevBal}, Balance: ${prevBal} → 0)`.slice(
          0,
          300
        ),
        performedByUid: actor.uid,
        performedByName: actor.displayName.slice(0, 120),
        createdAt: serverTimestamp(),
      });

      // 3. Record permanent audit log inside the same atomic transaction
      tx.set(doc(db, 'auditLogs', auditId), {
        workspaceId: orgId,
        organizationId: orgId,
        action: 'STOCK_DELETED',
        entityType: 'stockBalance',
        entityId: balance.id.slice(0, 128),
        summary: `Deleted ${partNumber} (${partDescription}) from Rack ${rackCode}: removed ${prevBal} (${prevBal} → 0)`.slice(
          0,
          300
        ),
        actorUid: actor.uid,
        actorName: actor.displayName.slice(0, 120),
        actorRole: actor.role,
        createdAt: serverTimestamp(),
      });
    });

    return { skippedDuplicate, deletedQuantity };
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Atomically deletes a Part catalog record AND all of its associated rack stockBalances,
 * recording a permanent DELETE movement for every removed rack balance + an audit log entry.
 * Prevents orphaned stockBalances from inflating future stock additions.
 */
export async function deletePartRecord(
  actor: UserProfile,
  part: Part,
  idempotencyKey?: string
): Promise<{ skippedDuplicate: boolean; clearedRacks: number; totalRemoved: number }> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required to delete parts.');
  }

  const orgId = resolveActorOrgId(actor);
  const path = `parts/${part.id}`;
  const baseKey = (idempotencyKey ?? makeIdempotencyKey('delpart')).slice(0, 96);
  const auditId = makeIdempotencyKey('audit');

  let skippedDuplicate = false;
  let clearedRacks = 0;
  let totalRemoved = 0;

  try {
    // Query Firestore directly inside caller's organization so we never miss any rack stock balance
    const balancesSnap = await getDocs(
      query(
        collection(db, 'stockBalances'),
        where('workspaceId', '==', orgId),
        where('partId', '==', part.id)
      )
    );
    const balanceIds = balancesSnap.docs.map((d) => d.id);

    await runTransaction(db, async (tx) => {
      const partRef = doc(db, 'parts', part.id);
      const firstMoveRef = doc(db, 'movements', `${baseKey}_0`.slice(0, 120));

      // All reads MUST happen before writes
      const [partSnap, firstMoveSnap, ...balAndMoveSnaps] = await Promise.all([
        tx.get(partRef),
        balanceIds.length > 0 ? tx.get(firstMoveRef) : Promise.resolve(null),
        ...balanceIds.flatMap((balId, idx) => [
          tx.get(doc(db, 'stockBalances', balId)),
          tx.get(doc(db, 'movements', `${baseKey}_${idx}`.slice(0, 120))),
        ]),
      ]);

      if (partSnap.exists() && String(partSnap.data().workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Cross-store part delete denied.');
      }

      if (!partSnap.exists()) {
        if (firstMoveSnap && firstMoveSnap.exists()) {
          skippedDuplicate = true;
          return;
        }
        const remainingOrphans = balanceIds.filter((_, idx) => balAndMoveSnaps[idx * 2]?.exists());
        if (remainingOrphans.length === 0) {
          throw new BusinessRuleError(
            'INVALID_INPUT',
            `Part ${part.partNumber} was already deleted.`
          );
        }
      }

      const rackSummaries: string[] = [];

      for (let i = 0; i < balanceIds.length; i++) {
        const balId = balanceIds[i];
        const balSnap = balAndMoveSnaps[i * 2];
        const moveSnap = balAndMoveSnaps[i * 2 + 1];
        if (!balSnap || !balSnap.exists()) continue;

        const balData = balSnap.data();
        const prevBal = Math.max(0, Number(balData.currentBalance) || 0);
        const rackId = String(balData.rackId ?? '');
        const rackCode = String(balData.rackCode ?? '').slice(0, 40);
        const partNumber = String(balData.partNumber ?? part.partNumber).slice(0, 80);
        const partDescription = String(
          balData.partDescription ?? part.description
        ).slice(0, 300);

        tx.delete(doc(db, 'stockBalances', balId));
        clearedRacks += 1;
        totalRemoved += prevBal;
        rackSummaries.push(`${rackCode}:${prevBal}`);

        const moveId = `${baseKey}_${i}`.slice(0, 120);
        if (partSnap.exists() && (!moveSnap || !moveSnap.exists()) && rackId && rackCode) {
          tx.set(doc(db, 'movements', moveId), {
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: moveId,
            type: 'DELETE',
            transferGroupId: '',
            partId: part.id,
            partNumber,
            partDescription,
            rackId,
            rackCode,
            counterpartRackCode: '',
            quantity: prevBal === 0 ? 0 : -prevBal,
            previousBalance: prevBal,
            newBalance: 0,
            referenceNo: 'PART-DELETE',
            remarks: `Part ${partNumber} deleted; removed Rack ${rackCode} stock (${prevBal} → 0)`.slice(
              0,
              300
            ),
            performedByUid: actor.uid,
            performedByName: actor.displayName.slice(0, 120),
            createdAt: serverTimestamp(),
          });
        }
      }

      if (partSnap.exists()) {
        tx.delete(partRef);
      }

      tx.set(doc(db, 'auditLogs', auditId), {
        workspaceId: orgId,
        organizationId: orgId,
        action: 'PART_DELETED',
        entityType: 'part',
        entityId: part.id.slice(0, 128),
        summary:
          rackSummaries.length > 0
            ? `Deleted part ${part.partNumber} (${part.description}) and cleared ${clearedRacks} rack(s) [${rackSummaries.join(', ')}], total removed: ${totalRemoved}`.slice(
                0,
                300
              )
            : `Deleted part ${part.partNumber} (${part.description}) with 0 stocked racks`.slice(
                0,
                300
              ),
        actorUid: actor.uid,
        actorName: actor.displayName.slice(0, 120),
        actorRole: actor.role,
        createdAt: serverTimestamp(),
      });
    });

    return { skippedDuplicate, clearedRacks, totalRemoved };
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Creates or renames/updates a Rack Number (e.g., A1, A2, B1, B2).
 * When renamed, atomically cascades the new Rack Number (code) to all stockBalances in that rack.
 */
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
  const orgId = resolveActorOrgId(actor);
  const code = sanitizeRackCode(input.code);
  const name = sanitizeTextInput(input.name, { maxLength: 100 }) || code;
  const zone = sanitizeTextInput(input.zone, { maxLength: 80 });
  const notes = sanitizeTextInput(input.notes, { maxLength: 300, multiline: true });

  if (!code) {
    throw new BusinessRuleError('INVALID_INPUT', 'Rack Number is required.');
  }

  // Prevent duplicate Rack Numbers inside the same store
  if (input.existingRacks) {
    const conflict = input.existingRacks.find(
      (r) => r.code.trim().toUpperCase() === code && r.id !== input.id
    );
    if (conflict) {
      throw new BusinessRuleError('DUPLICATE_RACK', `Rack Number ${code} already exists.`);
    }
  }

  const rackId = input.id ?? makeOrgScopedId(orgId, 'rack', code);
  const path = `racks/${rackId}`;

  try {
    if (input.id) {
      const batch = writeBatch(db);
      batch.update(doc(db, 'racks', rackId), {
        organizationId: orgId,
        code,
        name,
        zone,
        notes,
        active: Boolean(input.active),
        updatedAt: serverTimestamp(),
      });

      // Cascade renamed Rack Number to all stock balances referencing this rack in this store
      const affected = (input.existingBalances ?? []).filter(
        (b) => b.rackId === rackId && b.rackCode !== code && b.workspaceId === orgId
      );
      for (const b of affected) {
        batch.update(doc(db, 'stockBalances', b.id), {
          organizationId: orgId,
          rackCode: code,
          rackMinStock: b.rackMinStock,
          locationId: deleteField(),
          locationCode: deleteField(),
          locationMinStock: deleteField(),
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      await writeAuditLog(
        actor,
        'RACK_UPDATED',
        'rack',
        rackId,
        `Updated rack ${code} (${name})`
      );
    } else {
      await setDoc(doc(db, 'racks', rackId), {
        workspaceId: orgId,
        organizationId: orgId,
        code,
        name,
        zone,
        notes,
        active: Boolean(input.active),
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAuditLog(
        actor,
        'RACK_CREATED',
        'rack',
        rackId,
        `Created rack ${code} (${name})`
      );
    }
    return rackId;
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteRackRecord(actor: UserProfile, rack: Rack): Promise<void> {
  const orgId = resolveActorOrgId(actor);
  const path = `racks/${rack.id}`;
  try {
    // Check Firestore directly inside caller's store for any balances in this rack
    const balSnap = await getDocs(
      query(
        collection(db, 'stockBalances'),
        where('workspaceId', '==', orgId),
        where('rackId', '==', rack.id)
      )
    );
    const hasPositiveStock = balSnap.docs.some(
      (d) => (Number(d.data().currentBalance) || 0) > 0
    );
    if (hasPositiveStock) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        `Cannot delete Rack ${rack.code} while parts still have stock in it. Transfer or delete those stock entries first.`
      );
    }

    const batch = writeBatch(db);
    for (const d of balSnap.docs) {
      batch.delete(d.ref);
    }
    batch.delete(doc(db, 'racks', rack.id));
    await batch.commit();

    await writeAuditLog(actor, 'RACK_DELETED', 'rack', rack.id, `Deleted rack ${rack.code}`);
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function updateRackMinStock(
  actor: UserProfile,
  balance: StockBalance,
  newMinStock: number
): Promise<void> {
  const orgId = resolveActorOrgId(actor);
  const safeMin = Math.max(0, Number(newMinStock) || 0);
  const path = `stockBalances/${balance.id}`;
  try {
    await updateDoc(doc(db, 'stockBalances', balance.id), {
      organizationId: orgId,
      rackMinStock: safeMin,
      locationId: deleteField(),
      locationCode: deleteField(),
      locationMinStock: deleteField(),
      updatedBy: actor.uid,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(
      actor,
      'MIN_STOCK_UPDATED',
      'stockBalance',
      balance.id,
      `Set rack min stock for ${balance.partNumber} in Rack ${balance.rackCode} to ${safeMin}`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Executes Stock IN, Stock OUT, Atomic Rack-to-Rack Transfer, or Adjustment inside a single
 * Firestore transaction with deterministic idempotency keys to prevent duplicate transactions.
 */
export async function executeAtomicStockOperation(
  actor: UserProfile,
  payload: StockOperationPayload
): Promise<{ skippedDuplicate: boolean }> {
  const orgId = resolveActorOrgId(actor);
  const referenceNo = sanitizeTextInput(payload.referenceNo, { maxLength: 80 });
  const remarks = sanitizeTextInput(payload.remarks, { maxLength: 300 });
  const cleanSrcRackCode = sanitizeRackCode(payload.rackCode ?? '');
  const cleanDstRackCode = sanitizeRackCode(payload.destinationRackCode ?? '');

  if (!payload.partId || (!payload.rackId && !cleanSrcRackCode)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Part and Rack Number are required.');
  }

  let effectiveRackId = (payload.rackId ?? '').trim();
  let effectiveDestRackId = (payload.destinationRackId ?? '').trim();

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

  let skippedDuplicate = false;

  try {
    if (!effectiveRackId && cleanSrcRackCode) {
      const matchedSrcSnap = await getDocs(
        query(
          collection(db, 'racks'),
          where('workspaceId', '==', orgId),
          where('code', '==', cleanSrcRackCode)
        )
      );
      effectiveRackId =
        matchedSrcSnap.docs[0]?.id ?? makeOrgScopedId(orgId, 'rack', cleanSrcRackCode);
    }

    if (payload.operation === 'TRANSFER' && !effectiveDestRackId && cleanDstRackCode) {
      const matchedDstSnap = await getDocs(
        query(
          collection(db, 'racks'),
          where('workspaceId', '==', orgId),
          where('code', '==', cleanDstRackCode)
        )
      );
      effectiveDestRackId =
        matchedDstSnap.docs[0]?.id ?? makeOrgScopedId(orgId, 'rack', cleanDstRackCode);
    }

    if (payload.operation === 'TRANSFER' && effectiveRackId === effectiveDestRackId) {
      throw new BusinessRuleError(
        'SAME_RACK',
        'Source and destination Rack Numbers must be different.'
      );
    }

    await runTransaction(db, async (tx) => {
      const partRef = doc(db, 'parts', payload.partId);
      const srcRackRef = doc(db, 'racks', effectiveRackId);
      const srcBalId = payload.balanceId ?? makeBalanceId(payload.partId, effectiveRackId);
      const srcBalRef = doc(db, 'stockBalances', srcBalId);

      const primaryMoveId =
        payload.operation === 'TRANSFER'
          ? `${payload.idempotencyKey}_out`.slice(0, 120)
          : payload.idempotencyKey.slice(0, 120);
      const primaryMoveRef = doc(db, 'movements', primaryMoveId);

      // Duplicate transaction prevention check inside transaction
      const existingMove = await tx.get(primaryMoveRef);
      if (existingMove.exists()) {
        skippedDuplicate = true;
        return;
      }

      const [partSnap, srcRackSnap, srcBalSnap] = await Promise.all([
        tx.get(partRef),
        tx.get(srcRackRef),
        tx.get(srcBalRef),
      ]);

      if (!partSnap.exists()) {
        throw new BusinessRuleError('INVALID_INPUT', 'Part or Rack Number does not exist.');
      }

      const canAutoCreateSrcRack = payload.operation === 'IN' && Boolean(cleanSrcRackCode);
      if (!srcRackSnap.exists() && !canAutoCreateSrcRack) {
        throw new BusinessRuleError('INVALID_INPUT', 'Part or Rack Number does not exist.');
      }

      const partData = partSnap.data();
      if (String(partData.workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Cross-store stock operation denied.');
      }
      if (srcRackSnap.exists() && String(srcRackSnap.data().workspaceId ?? '') !== orgId) {
        throw new BusinessRuleError('INVALID_INPUT', 'Cross-store stock operation denied.');
      }

      const srcRackCode = srcRackSnap.exists()
        ? String(srcRackSnap.data().code ?? cleanSrcRackCode).slice(0, 40)
        : cleanSrcRackCode;
      const prevSrcBal = srcBalSnap.exists() ? Number(srcBalSnap.data().currentBalance) || 0 : 0;
      const prevSrcIn = srcBalSnap.exists() ? Number(srcBalSnap.data().totalIn) || 0 : 0;
      const prevSrcOut = srcBalSnap.exists() ? Number(srcBalSnap.data().totalOut) || 0 : 0;
      const prevSrcMin = srcBalSnap.exists()
        ? Number(srcBalSnap.data().rackMinStock ?? srcBalSnap.data().locationMinStock) || 0
        : Math.max(0, Number(payload.rackMinStock) || 0);

      if (payload.operation === 'TRANSFER') {
        const dstRackRef = doc(db, 'racks', effectiveDestRackId);
        const dstBalId =
          payload.destinationBalanceId ??
          makeBalanceId(payload.partId, effectiveDestRackId);
        const dstBalRef = doc(db, 'stockBalances', dstBalId);
        const dstMoveId = `${payload.idempotencyKey}_in`.slice(0, 120);
        const dstMoveRef = doc(db, 'movements', dstMoveId);

        const [dstRackSnap, dstBalSnap, dstMoveSnap] = await Promise.all([
          tx.get(dstRackRef),
          tx.get(dstBalRef),
          tx.get(dstMoveRef),
        ]);

        if (dstMoveSnap.exists()) {
          skippedDuplicate = true;
          return;
        }

        if (!dstRackSnap.exists() && !cleanDstRackCode) {
          throw new BusinessRuleError('INVALID_INPUT', 'Destination Rack Number does not exist.');
        }

        if (dstRackSnap.exists() && String(dstRackSnap.data().workspaceId ?? '') !== orgId) {
          throw new BusinessRuleError('INVALID_INPUT', 'Cross-store transfer denied.');
        }

        if (prevSrcBal < payload.quantity) {
          throw new BusinessRuleError(
            'INSUFFICIENT_STOCK',
            `Insufficient stock. Available: ${prevSrcBal}`
          );
        }

        const dstRackCode = dstRackSnap.exists()
          ? String(dstRackSnap.data().code ?? cleanDstRackCode).slice(0, 40)
          : cleanDstRackCode;
        const prevDstBal = dstBalSnap.exists() ? Number(dstBalSnap.data().currentBalance) || 0 : 0;
        const prevDstIn = dstBalSnap.exists() ? Number(dstBalSnap.data().totalIn) || 0 : 0;
        const prevDstOut = dstBalSnap.exists() ? Number(dstBalSnap.data().totalOut) || 0 : 0;
        const prevDstMin = dstBalSnap.exists()
          ? Number(dstBalSnap.data().rackMinStock ?? dstBalSnap.data().locationMinStock) || 0
          : 0;

        const nextSrcBal = prevSrcBal - payload.quantity;
        const nextDstBal = prevDstBal + payload.quantity;
        const transferGroupId = payload.idempotencyKey.slice(0, 120);

        if (!dstRackSnap.exists() && cleanDstRackCode) {
          tx.set(dstRackRef, {
            workspaceId: orgId,
            organizationId: orgId,
            code: cleanDstRackCode,
            name: cleanDstRackCode,
            zone: '',
            notes: 'Auto-created during Stock Transfer',
            active: true,
            createdBy: actor.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // Update source balance
        tx.update(srcBalRef, {
          organizationId: orgId,
          partNumber: String(partData.partNumber).slice(0, 80),
          partDescription: String(partData.description).slice(0, 300),
          barcode: String(partData.barcode ?? '').slice(0, 120),
          rackCode: srcRackCode,
          totalIn: prevSrcIn,
          totalOut: prevSrcOut + payload.quantity,
          currentBalance: nextSrcBal,
          rackMinStock: prevSrcMin,
          locationId: deleteField(),
          locationCode: deleteField(),
          locationMinStock: deleteField(),
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });

        // Create or update destination balance
        if (dstBalSnap.exists()) {
          tx.update(dstBalRef, {
            organizationId: orgId,
            partNumber: String(partData.partNumber).slice(0, 80),
            partDescription: String(partData.description).slice(0, 300),
            barcode: String(partData.barcode ?? '').slice(0, 120),
            rackCode: dstRackCode,
            totalIn: prevDstIn + payload.quantity,
            totalOut: prevDstOut,
            currentBalance: nextDstBal,
            rackMinStock: prevDstMin,
            locationId: deleteField(),
            locationCode: deleteField(),
            locationMinStock: deleteField(),
            updatedBy: actor.uid,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(dstBalRef, {
            workspaceId: orgId,
            organizationId: orgId,
            partId: payload.partId,
            partNumber: String(partData.partNumber).slice(0, 80),
            partDescription: String(partData.description).slice(0, 300),
            barcode: String(partData.barcode ?? '').slice(0, 120),
            rackId: effectiveDestRackId,
            rackCode: dstRackCode,
            totalIn: payload.quantity,
            totalOut: 0,
            currentBalance: nextDstBal,
            rackMinStock: prevDstMin,
            updatedBy: actor.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // Write paired TRANSFER_OUT & TRANSFER_IN ledger entries atomically
        tx.set(primaryMoveRef, {
          workspaceId: orgId,
          organizationId: orgId,
          idempotencyKey: primaryMoveId,
          type: 'TRANSFER_OUT',
          transferGroupId,
          partId: payload.partId,
          partNumber: String(partData.partNumber).slice(0, 80),
          partDescription: String(partData.description).slice(0, 300),
          rackId: effectiveRackId,
          rackCode: srcRackCode,
          counterpartRackCode: dstRackCode,
          quantity: payload.quantity,
          previousBalance: prevSrcBal,
          newBalance: nextSrcBal,
          referenceNo,
          remarks,
          performedByUid: actor.uid,
          performedByName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
          createdAt: serverTimestamp(),
        });

        tx.set(dstMoveRef, {
          workspaceId: orgId,
          organizationId: orgId,
          idempotencyKey: dstMoveId,
          type: 'TRANSFER_IN',
          transferGroupId,
          partId: payload.partId,
          partNumber: String(partData.partNumber).slice(0, 80),
          partDescription: String(partData.description).slice(0, 300),
          rackId: effectiveDestRackId,
          rackCode: dstRackCode,
          counterpartRackCode: srcRackCode,
          quantity: payload.quantity,
          previousBalance: prevDstBal,
          newBalance: nextDstBal,
          referenceNo,
          remarks,
          performedByUid: actor.uid,
          performedByName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
          createdAt: serverTimestamp(),
        });
        return;
      }

      // Single-rack IN, OUT, or ADJUSTMENT
      let nextBal = prevSrcBal;
      let nextIn = prevSrcIn;
      let nextOut = prevSrcOut;
      let moveQty = payload.quantity;
      const moveType = payload.operation;

      if (payload.operation === 'IN') {
        nextBal = prevSrcBal + payload.quantity;
        nextIn = prevSrcIn + payload.quantity;
      } else if (payload.operation === 'OUT') {
        if (prevSrcBal < payload.quantity) {
          throw new BusinessRuleError(
            'INSUFFICIENT_STOCK',
            `Insufficient stock. Available: ${prevSrcBal}`
          );
        }
        nextBal = prevSrcBal - payload.quantity;
        nextOut = prevSrcOut + payload.quantity;
      } else if (payload.operation === 'ADJUSTMENT') {
        const target = Math.max(0, Number(payload.targetBalance) || 0);
        const diff = target - prevSrcBal;
        if (diff === 0) {
          throw new BusinessRuleError('INVALID_INPUT', 'Adjusted balance equals current balance.');
        }
        nextBal = target;
        moveQty = diff;
        if (diff > 0) nextIn = prevSrcIn + diff;
        if (diff < 0) nextOut = prevSrcOut + Math.abs(diff);
      }

      const nextMinStock =
        payload.rackMinStock !== undefined
          ? Math.max(0, Number(payload.rackMinStock) || 0)
          : prevSrcMin;

      if (!srcRackSnap.exists() && canAutoCreateSrcRack) {
        tx.set(srcRackRef, {
          workspaceId: orgId,
          organizationId: orgId,
          code: cleanSrcRackCode,
          name: cleanSrcRackCode,
          zone: '',
          notes: 'Auto-created during Stock IN',
          active: true,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (srcBalSnap.exists()) {
        tx.update(srcBalRef, {
          organizationId: orgId,
          partNumber: String(partData.partNumber).slice(0, 80),
          partDescription: String(partData.description).slice(0, 300),
          barcode: String(partData.barcode ?? '').slice(0, 120),
          rackCode: srcRackCode,
          totalIn: nextIn,
          totalOut: nextOut,
          currentBalance: nextBal,
          rackMinStock: nextMinStock,
          locationId: deleteField(),
          locationCode: deleteField(),
          locationMinStock: deleteField(),
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(srcBalRef, {
          workspaceId: orgId,
          organizationId: orgId,
          partId: payload.partId,
          partNumber: String(partData.partNumber).slice(0, 80),
          partDescription: String(partData.description).slice(0, 300),
          barcode: String(partData.barcode ?? '').slice(0, 120),
          rackId: effectiveRackId,
          rackCode: srcRackCode,
          totalIn: nextIn,
          totalOut: nextOut,
          currentBalance: nextBal,
          rackMinStock: nextMinStock,
          updatedBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(primaryMoveRef, {
        workspaceId: orgId,
        organizationId: orgId,
        idempotencyKey: primaryMoveId,
        type: moveType,
        transferGroupId: '',
        partId: payload.partId,
        partNumber: String(partData.partNumber).slice(0, 80),
        partDescription: String(partData.description).slice(0, 300),
        rackId: effectiveRackId,
        rackCode: srcRackCode,
        counterpartRackCode: '',
        quantity: moveQty,
        previousBalance: prevSrcBal,
        newBalance: nextBal,
        referenceNo,
        remarks,
        performedByUid: actor.uid,
        performedByName: (actor.displayName.trim() || actor.email || 'User').slice(0, 120),
        createdAt: serverTimestamp(),
      });
    });

    if (!skippedDuplicate) {
      await writeAuditLog(
        actor,
        `STOCK_${payload.operation}`,
        'movement',
        payload.idempotencyKey,
        `${payload.operation} operation for part ${payload.partId} (qty: ${payload.quantity})`
      );
    }

    return { skippedDuplicate };
  } catch (error) {
    if (error instanceof BusinessRuleError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `movements/${payload.idempotencyKey}`);
  }
}

export async function applyExcelReconciliation(
  actor: UserProfile,
  items: ExcelReconciliationItem[],
  existingParts: Part[],
  existingRacks: Rack[],
  existingBalances: StockBalance[]
): Promise<{ appliedCount: number }> {
  const actionable = items.filter(
    (item) => item.action !== 'invalid' && item.action !== 'unchanged'
  );
  if (actionable.length === 0) {
    return { appliedCount: 0 };
  }

  const orgId = resolveActorOrgId(actor);
  const partByNumber = new Map(
    existingParts.map((p) => [p.partNumber.trim().toUpperCase(), p])
  );
  const rackByCode = new Map(
    existingRacks.map((r) => [r.code.trim().toUpperCase(), r])
  );

  const createdParts = new Set<string>();
  const updatedPartIds = new Set<string>();
  const createdRacks = new Set<string>();

  let batch = writeBatch(db);
  let opCount = 0;
  let committedRows = 0;
  let pendingBatchRows = 0;

  const flushIfNeeded = async () => {
    if (opCount >= 350) {
      await batch.commit();
      committedRows += pendingBatchRows;
      pendingBatchRows = 0;
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  try {
    // RS-17: Refresh live Firestore balances for this store before batch reconciliation
    // so concurrent edits since preview aren't silently clobbered.
    const liveBalancesSnap = await getDocs(
      query(collection(db, 'stockBalances'), where('workspaceId', '==', orgId))
    );
    const liveBalanceById = new Map<string, StockBalance>(
      existingBalances.map((b) => [b.id, b])
    );
    for (const snapDoc of liveBalancesSnap.docs) {
      const d = snapDoc.data();
      liveBalanceById.set(snapDoc.id, {
        id: snapDoc.id,
        workspaceId: orgId,
        organizationId: orgId,
        partId: String(d.partId ?? ''),
        partNumber: String(d.partNumber ?? ''),
        partDescription: String(d.partDescription ?? ''),
        barcode: String(d.barcode ?? ''),
        rackId: String(d.rackId ?? ''),
        rackCode: String(d.rackCode ?? ''),
        totalIn: Number(d.totalIn) || 0,
        totalOut: Number(d.totalOut) || 0,
        currentBalance: Number(d.currentBalance) || 0,
        rackMinStock: Number(d.rackMinStock ?? d.locationMinStock) || 0,
        updatedBy: String(d.updatedBy ?? ''),
        createdAt: timestampToIso(d.createdAt),
        updatedAt: timestampToIso(d.updatedAt),
      });
    }
    const mergedBalances = Array.from(liveBalanceById.values());

    for (const item of actionable) {
      const { row } = item;
      const partKey = row.partNumber.trim().toUpperCase();
      const rackKey = row.rackCode.trim().toUpperCase();
      const rowSupersededBy = normalizePartCode(row.supersededBy ?? '');
      const rowReplacesPartNo = normalizePartCode(row.replacesPartNo ?? '');
      const rowAlternatePartNos = parseAlternatePartNosInput(row.alternatePartNos, row.partNumber);
      const rowCompatibleModels = sanitizeCompatibleModels(row.compatibleModels ?? '');
      const rowUnitPrice = Math.min(100000000, Math.max(0, Number(row.unitPrice) || 0));
      const rowLastIssuedDate = parseFlexibleDateToIso(row.lastIssuedDate) ?? '';

      let part = partByNumber.get(partKey);
      if (!part) {
        const partId = makeOrgScopedId(orgId, 'part', row.partNumber);
        if (!createdParts.has(partId)) {
          batch.set(doc(db, 'parts', partId), {
            workspaceId: orgId,
            organizationId: orgId,
            partNumber: row.partNumber.trim().slice(0, 80),
            description: (row.partDescription.trim() || row.partNumber.trim()).slice(0, 300),
            barcode: row.barcode.trim().slice(0, 120),
            category: row.category.trim().slice(0, 80),
            unit: (row.unit.trim() || 'PCS').slice(0, 30),
            partMinStock: Math.max(0, row.minStock),
            unitPrice: rowUnitPrice,
            lastIssuedDate: rowLastIssuedDate,
            supersededBy: rowSupersededBy !== partKey ? rowSupersededBy : '',
            replacesPartNo: rowReplacesPartNo !== partKey ? rowReplacesPartNo : '',
            alternatePartNos: rowAlternatePartNos,
            compatibleModels: rowCompatibleModels,
            createdBy: actor.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          createdParts.add(partId);
          opCount += 1;
        }
        part = {
          id: partId,
          workspaceId: orgId,
          organizationId: orgId,
          partNumber: row.partNumber.trim().slice(0, 80),
          description: (row.partDescription.trim() || row.partNumber.trim()).slice(0, 300),
          barcode: row.barcode.trim().slice(0, 120),
          category: row.category.trim().slice(0, 80),
          unit: (row.unit.trim() || 'PCS').slice(0, 30),
          partMinStock: Math.max(0, row.minStock),
          unitPrice: rowUnitPrice,
          lastIssuedDate: rowLastIssuedDate,
          supersededBy: rowSupersededBy !== partKey ? rowSupersededBy : '',
          replacesPartNo: rowReplacesPartNo !== partKey ? rowReplacesPartNo : '',
          alternatePartNos: rowAlternatePartNos,
          compatibleModels: rowCompatibleModels,
          createdBy: actor.uid,
          createdAt: null,
          updatedAt: null,
        };
        partByNumber.set(partKey, part);
      } else if (
        !createdParts.has(part.id) &&
        !updatedPartIds.has(part.id) &&
        (rowSupersededBy ||
          rowReplacesPartNo ||
          rowAlternatePartNos.length > 0 ||
          rowCompatibleModels ||
          rowUnitPrice > 0 ||
          rowLastIssuedDate)
      ) {
        const nextSup =
          rowSupersededBy && rowSupersededBy !== partKey
            ? rowSupersededBy
            : normalizePartCode(part.supersededBy ?? '');
        const nextRep =
          rowReplacesPartNo && rowReplacesPartNo !== partKey
            ? rowReplacesPartNo
            : normalizePartCode(part.replacesPartNo ?? '');
        const nextAlt =
          rowAlternatePartNos.length > 0
            ? rowAlternatePartNos
            : parseAlternatePartNosInput(part.alternatePartNos, part.partNumber);
        const nextModels = rowCompatibleModels || sanitizeCompatibleModels(part.compatibleModels ?? '');
        const nextUnitPrice = rowUnitPrice > 0 ? rowUnitPrice : Math.max(0, Number(part.unitPrice) || 0);
        const nextLastIssued = rowLastIssuedDate || (part.lastIssuedDate ?? '');

        batch.update(doc(db, 'parts', part.id), {
          organizationId: orgId,
          unitPrice: nextUnitPrice,
          lastIssuedDate: nextLastIssued,
          supersededBy: nextSup,
          replacesPartNo: nextRep,
          alternatePartNos: nextAlt,
          compatibleModels: nextModels,
          updatedAt: serverTimestamp(),
        });
        updatedPartIds.add(part.id);
        opCount += 1;
      }

      let rack = rackByCode.get(rackKey);
      if (!rack) {
        const rackId = makeOrgScopedId(orgId, 'rack', rackKey);
        if (!createdRacks.has(rackId)) {
          batch.set(doc(db, 'racks', rackId), {
            workspaceId: orgId,
            organizationId: orgId,
            code: rackKey.slice(0, 40),
            name: rackKey.slice(0, 100),
            zone: '',
            notes: 'Created via Excel import',
            active: true,
            createdBy: actor.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          createdRacks.add(rackId);
          opCount += 1;
        }
        rack = {
          id: rackId,
          workspaceId: orgId,
          organizationId: orgId,
          code: rackKey.slice(0, 40),
          name: rackKey.slice(0, 100),
          zone: '',
          notes: 'Created via Excel import',
          active: true,
          createdBy: actor.uid,
          createdAt: null,
          updatedAt: null,
        };
        rackByCode.set(rackKey, rack);
      }

      const existingBal = findBalanceForPartAndRack(mergedBalances, part.id, rack.id);
      const balId = existingBal?.id ?? makeBalanceId(part.id, rack.id);
      const prevBal = existingBal ? existingBal.currentBalance : 0;
      const diff = row.targetBalance - prevBal;
      const nextIn = (existingBal?.totalIn ?? 0) + (diff > 0 ? diff : 0);
      const nextOut = (existingBal?.totalOut ?? 0) + (diff < 0 ? Math.abs(diff) : 0);

      if (existingBal) {
        batch.update(doc(db, 'stockBalances', balId), {
          organizationId: orgId,
          partNumber: part.partNumber,
          partDescription: part.description,
          barcode: part.barcode,
          rackCode: rack.code,
          totalIn: nextIn,
          totalOut: nextOut,
          currentBalance: row.targetBalance,
          rackMinStock: Math.max(0, row.minStock),
          locationId: deleteField(),
          locationCode: deleteField(),
          locationMinStock: deleteField(),
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(doc(db, 'stockBalances', balId), {
          workspaceId: orgId,
          organizationId: orgId,
          partId: part.id,
          partNumber: part.partNumber,
          partDescription: part.description,
          barcode: part.barcode,
          rackId: rack.id,
          rackCode: rack.code,
          totalIn: row.targetBalance,
          totalOut: 0,
          currentBalance: row.targetBalance,
          rackMinStock: Math.max(0, row.minStock),
          updatedBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;

      if (diff !== 0) {
        const moveId = makeIdempotencyKey('imp');
        batch.set(doc(db, 'movements', moveId), {
          workspaceId: orgId,
          organizationId: orgId,
          idempotencyKey: moveId,
          type: 'IMPORT',
          transferGroupId: '',
          partId: part.id,
          partNumber: part.partNumber,
          partDescription: part.description,
          rackId: rack.id,
          rackCode: rack.code,
          counterpartRackCode: '',
          quantity: diff,
          previousBalance: prevBal,
          newBalance: row.targetBalance,
          referenceNo: 'EXCEL-IMPORT',
          remarks: `Excel reconciliation row ${row.rowIndex}`,
          performedByUid: actor.uid,
          performedByName: actor.displayName.slice(0, 120),
          createdAt: serverTimestamp(),
        });
        opCount += 1;
      }

      pendingBatchRows += 1;
      await flushIfNeeded();
    }

    if (opCount > 0) {
      await batch.commit();
      committedRows += pendingBatchRows;
      pendingBatchRows = 0;
    }

    await writeAuditLog(
      actor,
      'EXCEL_IMPORT',
      'stockBalance',
      'batch',
      `Applied Excel reconciliation for ${actionable.length} rows`
    );

    return { appliedCount: actionable.length };
  } catch (error) {
    if (committedRows > 0) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Excel import partially committed (${committedRows} of ${actionable.length} rows saved before failure: ${reason}). Re-upload the same file to reconcile only the remaining rows safely.`
      );
    }
    handleFirestoreError(error, OperationType.WRITE, 'stockBalances');
  }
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
  const targetOrgId = (targetUser.organizationId || actorOrgId).trim();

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

  const path = `users/${targetUser.uid}`;
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (!isSelfEdit) {
      payload.organizationId = targetOrgId;
    }
    if (updates.displayName !== undefined) {
      const cleaned = updates.displayName.trim().slice(0, 120);
      if (!cleaned) {
        throw new BusinessRuleError('INVALID_INPUT', 'Display Name cannot be empty.');
      }
      payload.displayName = cleaned;
    }
    if (updates.mobile !== undefined) {
      payload.mobile = updates.mobile.trim().slice(0, 30);
    }
    if (updates.role !== undefined) payload.role = updates.role;
    if (updates.active !== undefined) {
      payload.active = updates.active;
      payload.accountStatus = updates.active ? 'ACTIVE' : 'DEACTIVATED';
      if (updates.active && updates.approvalStatus === undefined) {
        payload.approvalStatus = 'approved';
      }
    }
    if (updates.approvalStatus !== undefined) {
      payload.approvalStatus = updates.approvalStatus;
      if (updates.approvalStatus === 'rejected') {
        payload.accountStatus = 'REJECTED';
      } else if (updates.approvalStatus === 'pending') {
        payload.accountStatus = 'PENDING';
      }
    }

    await updateDoc(doc(db, 'users', targetUser.uid), payload);
    await writeAuditLog(
      actor,
      'USER_ROLE_UPDATED',
      'user',
      targetUser.uid,
      `Updated ${updates.displayName ?? targetUser.displayName}: role=${updates.role ?? targetUser.role}, active=${updates.active ?? targetUser.active}`
    );
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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
  const targetOrgId = (targetUser.organizationId || resolveActorOrgId(actor)).trim();
  const path = `users/${targetUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', targetUser.uid), {
      role,
      organizationId: targetOrgId,
      active: true,
      accountStatus: 'ACTIVE',
      approvalStatus: 'approved',
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(
      actor,
      'USER_APPROVED',
      'user',
      targetUser.uid,
      `Approved user ${targetUser.email} (${targetUser.displayName}) as ${role}`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function rejectUserAccount(
  actor: UserProfile,
  targetUser: UserProfile
): Promise<void> {
  if (!isPlatformOwnerRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can reject pending accounts.');
  }
  const path = `users/${targetUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', targetUser.uid), {
      active: false,
      accountStatus: 'REJECTED',
      approvalStatus: 'rejected',
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(
      actor,
      'USER_REJECTED',
      'user',
      targetUser.uid,
      `Rejected account request for ${targetUser.email} (${targetUser.displayName})`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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
  const orgId = resolveActorOrgId(actor);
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

  // 1. Create a REAL Firebase Authentication Email/Password account using an isolated
  // secondary Firebase App instance so the Admin stays logged in. Never fake Firestore-only users.
  let provisionedUid = '';
  try {
    const authRes = await provisionEmailPasswordAuthUser(email, password, displayName);
    provisionedUid = authRes.uid;
  } catch (authError) {
    throw new BusinessRuleError('INVALID_INPUT', formatFirebaseAuthError(authError));
  }

  // 2. Write the Firestore profile keyed by the real Firebase Auth UID and bound to actor's organizationId
  const path = `users/${provisionedUid}`;
  try {
    await setDoc(doc(db, 'users', provisionedUid), {
      uid: provisionedUid,
      email,
      displayName,
      mobile,
      role: input.role,
      organizationId: orgId,
      active: true,
      accountStatus: 'ACTIVE',
      approvalStatus: 'approved',
      language: 'en',
      theme: 'system',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(
      actor,
      'USER_ACCOUNT_CREATED',
      'user',
      provisionedUid,
      `Created Firebase Auth & profile account for ${email} (${input.role}) in store ${orgId}`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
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
  const path = `users/${targetUser.uid}`;
  try {
    // RS-05: Reset preferences ONLY — never force-reactivate a deactivated, rejected, or suspended account!
    await updateDoc(doc(db, 'users', targetUser.uid), {
      organizationId: targetUser.organizationId || actorOrgId,
      language: 'en',
      theme: 'system',
      updatedAt: serverTimestamp(),
    });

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

    await writeAuditLog(
      actor,
      'USER_ACCOUNT_RESET',
      'user',
      targetUser.uid,
      `Reset account preferences for ${targetUser.email}${resetEmailSent ? ' and sent password reset email' : ` (reset email failed: ${resetEmailError ?? 'unknown'})`}`
    );
    return { resetEmailSent, resetEmailError };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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

  try {
    await deleteDoc(doc(db, 'users', targetUser.uid));
    await writeAuditLog(
      actor,
      'USER_ACCOUNT_DELETED',
      'user',
      targetUser.uid,
      `Removed Firestore store profile for ${targetUser.email} (store access revoked immediately; Firebase Auth login deletion requires Cloud Functions Blaze deployment or Firebase Console)`
    ).catch(() => {});
    return { authRemovalRequired: true, serverManaged: false };
  } catch (error) {
    console.error('Delete user account error:', error);
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export async function saveWorkspaceSettings(
  actor: UserProfile,
  existing: WorkspaceSettings | null,
  input: {
    organizationName: string;
    warehouseCode: string;
    defaultMinStock: number;
    lowStockAlertPercent: number;
  }
): Promise<void> {
  const orgId = resolveActorOrgId(actor);
  const settingDocId = getSettingsDocId(orgId);
  const path = `settings/${settingDocId}`;
  const organizationName = sanitizeTextInput(input.organizationName, { maxLength: 120 }) || 'RackStock Store';
  const warehouseCode = sanitizeRackCode(input.warehouseCode) || 'WH-01';
  const defaultMinStock = Math.max(0, Math.min(1000000, Number(input.defaultMinStock) || 0));
  const lowStockAlertPercent = Math.max(
    0,
    Math.min(500, Number(input.lowStockAlertPercent) || 0)
  );

  try {
    if (existing) {
      await updateDoc(doc(db, 'settings', settingDocId), {
        organizationId: orgId,
        organizationName,
        warehouseCode,
        defaultMinStock,
        lowStockAlertPercent,
        updatedBy: actor.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'settings', settingDocId), {
        workspaceId: orgId,
        organizationId: orgId,
        organizationName,
        warehouseCode,
        defaultMinStock,
        lowStockAlertPercent,
        updatedBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await writeAuditLog(
      actor,
      'SETTINGS_UPDATED',
      'settings',
      settingDocId,
      `Updated warehouse settings (${organizationName}, ${warehouseCode})`
    );
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

/**
 * Persists the Store's independent Company / Workshop Profile for Estimate PDFs.
 * - Strictly isolated per `organizationId` (no cross-store branding leakage).
 * - Syncs workshop name, address, and contact number to existing allowed Firestore
 *   `/organizations/{orgId}` and `/settings/{settingDocId}` fields without altering
 *   any Firestore Security Rules.
 */
export async function saveCompanyProfile(
  actor: UserProfile,
  organization: Organization | null,
  settings: WorkspaceSettings | null,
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

  // Sync allowed store identity fields to existing Firestore organization doc if present
  if (organization && organization.organizationId === orgId) {
    const orgRef = doc(db, 'organizations', orgId);
    const nextStoreName =
      cleanName.length >= 2 ? cleanName : organization.storeName;
    try {
      await updateDoc(orgRef, {
        storeName: nextStoreName.slice(0, 120),
        mobile: cleanPhone,
        address: cleanAddress,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}`);
    }
  }

  // RS-19: Persist FULL Company Profile (name, logo, address, phone, GSTIN, terms) into
  // tenant-isolated `/settings/{settingDocId}` so all devices for this store stay in sync.
  const settingDocId = getSettingsDocId(orgId);
  const settingsRef = doc(db, 'settings', settingDocId);
  const profileUpdatedAt = saved.updatedAt ?? new Date().toISOString();
  try {
    if (settings) {
      await updateDoc(settingsRef, {
        organizationId: orgId,
        ...(cleanName.length >= 1 ? { organizationName: cleanName.slice(0, 120) } : {}),
        companyName: cleanName,
        companyLogoDataUrl: cleanLogo,
        companyAddress: cleanAddress,
        companyPhone: cleanPhone,
        companyGstin: cleanGstin,
        companyTermsAndConditions: cleanTerms,
        companyProfileUpdatedAt: profileUpdatedAt,
        updatedBy: actor.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(settingsRef, {
        workspaceId: orgId,
        organizationId: orgId,
        organizationName: (cleanName || organization?.storeName || 'RackStock Store').slice(0, 120),
        warehouseCode: 'WH-01',
        defaultMinStock: 5,
        lowStockAlertPercent: 20,
        companyName: cleanName,
        companyLogoDataUrl: cleanLogo,
        companyAddress: cleanAddress,
        companyPhone: cleanPhone,
        companyGstin: cleanGstin,
        companyTermsAndConditions: cleanTerms,
        companyProfileUpdatedAt: profileUpdatedAt,
        updatedBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, settings ? OperationType.UPDATE : OperationType.CREATE, `settings/${settingDocId}`);
  }

  await writeAuditLog(
    actor,
    'COMPANY_PROFILE_UPDATED',
    'organization',
    orgId,
    `Updated Company / Workshop Profile${cleanName ? ` (${cleanName})` : ''}`
  );

  return saved;
}

export async function restoreFromBackupSnapshot(
  actor: UserProfile,
  snapshot: BackupSnapshot,
  existingIds: {
    parts: Set<string>;
    racks: Set<string>;
    balances: Set<string>;
    hasSettings: boolean;
    lubricantDrums?: Set<string>;
    vehicleEntries?: Set<string>;
    estimates?: Set<string>;
  }
): Promise<void> {
  const orgId = resolveActorOrgId(actor);
  const settingDocId = getSettingsDocId(orgId);
  const isSameOrgLegacyRestore =
    orgId === OWNER_ORGANIZATION_ID &&
    (!snapshot.organizationId || snapshot.organizationId === OWNER_ORGANIZATION_ID);
  const isSameOrgRestore =
    isSameOrgLegacyRestore || snapshot.organizationId === orgId;

  let batch = writeBatch(db);
  let opCount = 0;

  const commitIfFull = async () => {
    if (opCount >= 350) {
      await batch.commit();
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  try {
    const rackIdMap = new Map<string, string>();
    const partIdMap = new Map<string, string>();

    // 1. Restore Racks (scoped deterministically to actor's own organizationId)
    for (const r of snapshot.racks) {
      const targetRackId = isSameOrgRestore ? r.id : makeOrgScopedId(orgId, 'rack', r.code);
      rackIdMap.set(r.id, targetRackId);
      const ref = doc(db, 'racks', targetRackId);
      if (existingIds.racks.has(targetRackId)) {
        batch.update(ref, {
          organizationId: orgId,
          code: r.code.slice(0, 40),
          name: (r.name || r.code).slice(0, 100),
          zone: (r.zone ?? '').slice(0, 80),
          notes: (r.notes ?? '').slice(0, 300),
          active: Boolean(r.active),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          workspaceId: orgId,
          organizationId: orgId,
          code: r.code.slice(0, 40),
          name: (r.name || r.code).slice(0, 100),
          zone: (r.zone ?? '').slice(0, 80),
          notes: (r.notes ?? '').slice(0, 300),
          active: Boolean(r.active),
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;
      await commitIfFull();
    }

    // 2. Restore Parts (scoped deterministically to actor's own organizationId)
    for (const p of snapshot.parts) {
      const targetPartId = isSameOrgRestore ? p.id : makeOrgScopedId(orgId, 'part', p.partNumber);
      partIdMap.set(p.id, targetPartId);
      const ref = doc(db, 'parts', targetPartId);
      const cleanPartNo = p.partNumber.slice(0, 80);
      const sup = normalizePartCode(p.supersededBy ?? '');
      const rep = normalizePartCode(p.replacesPartNo ?? '');
      const alts = parseAlternatePartNosInput(p.alternatePartNos, cleanPartNo);
      const models = sanitizeCompatibleModels(p.compatibleModels ?? '');
      const restoredUnitPrice = Math.min(100000000, Math.max(0, Number(p.unitPrice ?? p.sellingRate) || 0));
      const restoredLastIssued = parseFlexibleDateToIso(p.lastIssuedDate) ?? '';

      if (existingIds.parts.has(targetPartId)) {
        batch.update(ref, {
          organizationId: orgId,
          partNumber: cleanPartNo,
          description: p.description.slice(0, 300),
          barcode: (p.barcode ?? '').slice(0, 120),
          category: (p.category ?? '').slice(0, 80),
          unit: (p.unit || 'PCS').slice(0, 30),
          partMinStock: Math.max(0, Number(p.partMinStock) || 0),
          unitPrice: restoredUnitPrice,
          lastIssuedDate: restoredLastIssued,
          supersededBy: sup,
          replacesPartNo: rep,
          alternatePartNos: alts,
          compatibleModels: models,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          workspaceId: orgId,
          organizationId: orgId,
          partNumber: cleanPartNo,
          description: p.description.slice(0, 300),
          barcode: (p.barcode ?? '').slice(0, 120),
          category: (p.category ?? '').slice(0, 80),
          unit: (p.unit || 'PCS').slice(0, 30),
          partMinStock: Math.max(0, Number(p.partMinStock) || 0),
          unitPrice: restoredUnitPrice,
          lastIssuedDate: restoredLastIssued,
          supersededBy: sup,
          replacesPartNo: rep,
          alternatePartNos: alts,
          compatibleModels: models,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;
      await commitIfFull();
    }

    // 3. Restore Stock Balances (clean Rack-only shape, remapped safely to current store)
    for (const b of snapshot.stockBalances) {
      const mappedPartId = partIdMap.get(b.partId) ?? (isSameOrgRestore ? b.partId : makeOrgScopedId(orgId, 'part', b.partNumber));
      const mappedRackId = rackIdMap.get(b.rackId) ?? (isSameOrgRestore ? b.rackId : makeOrgScopedId(orgId, 'rack', b.rackCode));
      const targetBalId = isSameOrgRestore ? b.id : makeBalanceId(mappedPartId, mappedRackId);
      const ref = doc(db, 'stockBalances', targetBalId);
      const minVal = Math.max(0, Number(b.rackMinStock ?? b.locationMinStock) || 0);
      if (existingIds.balances.has(targetBalId)) {
        batch.update(ref, {
          organizationId: orgId,
          partNumber: b.partNumber.slice(0, 80),
          partDescription: b.partDescription.slice(0, 300),
          barcode: (b.barcode ?? '').slice(0, 120),
          rackCode: b.rackCode.slice(0, 40),
          totalIn: Math.max(0, Number(b.totalIn) || 0),
          totalOut: Math.max(0, Number(b.totalOut) || 0),
          currentBalance: Math.max(0, Number(b.currentBalance) || 0),
          rackMinStock: minVal,
          locationId: deleteField(),
          locationCode: deleteField(),
          locationMinStock: deleteField(),
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          workspaceId: orgId,
          organizationId: orgId,
          partId: mappedPartId,
          partNumber: b.partNumber.slice(0, 80),
          partDescription: b.partDescription.slice(0, 300),
          barcode: (b.barcode ?? '').slice(0, 120),
          rackId: mappedRackId,
          rackCode: b.rackCode.slice(0, 40),
          totalIn: Math.max(0, Number(b.totalIn) || 0),
          totalOut: Math.max(0, Number(b.totalOut) || 0),
          currentBalance: Math.max(0, Number(b.currentBalance) || 0),
          rackMinStock: minVal,
          updatedBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;
      await commitIfFull();
    }

    // 4. Restore Settings (strictly into caller's own settings doc)
    if (snapshot.settings) {
      const settingsRef = doc(db, 'settings', settingDocId);
      const cp = snapshot.companyProfile;
      const profileFields = cp
        ? {
            companyName: sanitizeCompanyName(cp.companyName),
            companyLogoDataUrl: sanitizeCompanyLogoDataUrl(cp.logoDataUrl),
            companyAddress: sanitizeCompanyAddress(cp.address),
            companyPhone: String(cp.phone ?? '').trim().slice(0, 30),
            companyGstin: String(cp.gstin ?? '').trim().toUpperCase().slice(0, 30),
            companyTermsAndConditions: String(cp.termsAndConditions ?? '').trim().slice(0, 1000),
            companyProfileUpdatedAt: new Date().toISOString(),
          }
        : {};
      if (existingIds.hasSettings) {
        batch.update(settingsRef, {
          organizationId: orgId,
          organizationName: snapshot.settings.organizationName.slice(0, 120),
          warehouseCode: snapshot.settings.warehouseCode.slice(0, 40),
          defaultMinStock: Math.max(0, Number(snapshot.settings.defaultMinStock) || 0),
          lowStockAlertPercent: Math.max(
            0,
            Math.min(500, Number(snapshot.settings.lowStockAlertPercent) || 0)
          ),
          ...profileFields,
          updatedBy: actor.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(settingsRef, {
          workspaceId: orgId,
          organizationId: orgId,
          organizationName: snapshot.settings.organizationName.slice(0, 120),
          warehouseCode: snapshot.settings.warehouseCode.slice(0, 40),
          defaultMinStock: Math.max(0, Number(snapshot.settings.defaultMinStock) || 0),
          lowStockAlertPercent: Math.max(
            0,
            Math.min(500, Number(snapshot.settings.lowStockAlertPercent) || 0)
          ),
          ...profileFields,
          updatedBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;
      await commitIfFull();
    }

    // 5. RS-17: Restore optional Lubricant Drums (tenant-isolated, preserving createdAt/createdByUid on existing docs)
    if (Array.isArray(snapshot.lubricantDrums) && snapshot.lubricantDrums.length > 0) {
      for (const drum of snapshot.lubricantDrums) {
        const targetDrumId = isSameOrgRestore
          ? sanitizeId(drum.id, 'drum')
          : makeOrgScopedId(orgId, 'drum', drum.containerId || drum.id);
        const drumRef = doc(db, 'lubricantDrums', targetDrumId);
        const nowIso = new Date().toISOString();
        const commonDrumFields = {
          workspaceId: orgId,
          organizationId: orgId,
          oilGrade: String(drum.oilGrade ?? 'Other').slice(0, 100),
          partNumber: String(drum.partNumber ?? '').slice(0, 80),
          partId: drum.partId ? (partIdMap.get(drum.partId) ?? drum.partId).slice(0, 128) : '',
          containerId: String(drum.containerId ?? targetDrumId).slice(0, 80),
          capacityLitres: Math.max(0.01, Number(drum.capacityLitres) || 1),
          unitLabel: drum.unitLabel === 'Kg' ? 'Kg' : 'L',
          rackLocation: String(drum.rackLocation ?? 'OIL-BAY').slice(0, 40),
          openedDate: String(drum.openedDate ?? nowIso.slice(0, 10)).slice(0, 20),
          unitRate: Math.max(0, Number(drum.unitRate) || 0),
          totalIssuedLitres: Math.max(0, Number(drum.totalIssuedLitres) || 0),
          remainingLitres: Math.max(0, Number(drum.remainingLitres) || 0),
          status: drum.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE',
          dispenseLogs: Array.isArray(drum.dispenseLogs) ? drum.dispenseLogs.slice(0, 500) : [],
          ...(Array.isArray(drum.topUpLogs) ? { topUpLogs: drum.topUpLogs.slice(0, 200) } : {}),
          ...(drum.actualLeftoverLitres !== undefined
            ? { actualLeftoverLitres: Math.max(0, Number(drum.actualLeftoverLitres) || 0) }
            : {}),
          ...(drum.theoreticalRemainingLitres !== undefined
            ? { theoreticalRemainingLitres: Number(drum.theoreticalRemainingLitres) || 0 }
            : {}),
          ...(drum.varianceLitres !== undefined
            ? { varianceLitres: Number(drum.varianceLitres) || 0 }
            : {}),
          ...(drum.varianceStatus ? { varianceStatus: drum.varianceStatus } : {}),
          ...(drum.closedAtIso ? { closedAtIso: String(drum.closedAtIso).slice(0, 40) } : {}),
          ...(drum.closedDate ? { closedDate: String(drum.closedDate).slice(0, 20) } : {}),
          ...(drum.closedBy ? { closedBy: String(drum.closedBy).slice(0, 120) } : {}),
          ...(drum.closingRemarks ? { closingRemarks: String(drum.closingRemarks).slice(0, 240) } : {}),
          createdBy: (actor.displayName || 'Admin').slice(0, 120),
          createdAtIso: String(drum.createdAtIso ?? nowIso).slice(0, 40),
          updatedAtIso: nowIso,
          updatedAt: serverTimestamp(),
        };

        if (existingIds.lubricantDrums?.has(targetDrumId)) {
          batch.update(drumRef, commonDrumFields);
        } else {
          batch.set(drumRef, {
            ...commonDrumFields,
            createdByUid: actor.uid,
            createdAt: serverTimestamp(),
          });
        }
        opCount += 1;
        await commitIfFull();
      }
    }

    // 6. RS-17: Restore optional Vehicle Register entries (tenant-isolated, preserving createdAt/createdByUid on existing docs)
    if (Array.isArray(snapshot.vehicleEntries) && snapshot.vehicleEntries.length > 0) {
      for (const entry of snapshot.vehicleEntries) {
        const targetEntryId = isSameOrgRestore
          ? sanitizeId(entry.id, 'veh')
          : makeOrgScopedId(orgId, 'veh', entry.id);
        const mappedPartId = partIdMap.get(entry.partId) ?? entry.partId;
        const mappedRackId = entry.rackId ? (rackIdMap.get(entry.rackId) ?? entry.rackId) : '';
        const vehRef = doc(db, 'vehicleRegisters', targetEntryId);
        const commonVehFields = {
          workspaceId: orgId,
          organizationId: orgId,
          date: String(entry.date ?? '').slice(0, 20) || '2026-01-01',
          vehicleNumber: String(entry.vehicleNumber ?? 'UNKNOWN').slice(0, 40),
          partId: mappedPartId.slice(0, 128),
          partNumber: String(entry.partNumber ?? 'PART').slice(0, 80),
          description: String(entry.description ?? 'Part').slice(0, 300),
          quantity: Math.max(0.001, Number(entry.quantity) || 1),
          jobCardNumber: String(entry.jobCardNumber ?? 'JC').slice(0, 50),
          issueType: entry.issueType === 'OTC' ? 'OTC' : 'FLOOR',
          paidPrice: Math.max(0, Number(entry.paidPrice) || 0),
          warrantyPrice: Math.max(0, Number(entry.warrantyPrice) || 0),
          amcPrice: Math.max(0, Number(entry.amcPrice) || 0),
          fmsPrice: Math.max(0, Number(entry.fmsPrice) || 0),
          rackId: mappedRackId.slice(0, 128),
          rackCode: String(entry.rackCode ?? '').slice(0, 50),
          movementId: String(entry.movementId ?? '').slice(0, 128),
          createdBy: (actor.displayName || 'Admin').slice(0, 120),
          updatedAt: serverTimestamp(),
        };

        if (existingIds.vehicleEntries?.has(targetEntryId)) {
          batch.update(vehRef, commonVehFields);
        } else {
          batch.set(vehRef, {
            ...commonVehFields,
            createdByUid: actor.uid,
            createdAt: serverTimestamp(),
          });
        }
        opCount += 1;
        await commitIfFull();
      }
    }

    // 7. RS-17: Restore optional Estimates as DRAFT/FINALIZED snapshots (tenant-isolated).
    // Already-existing estimates are preserved untouched to respect finalized/converted snapshot immutability rules.
    if (Array.isArray(snapshot.estimates) && snapshot.estimates.length > 0) {
      for (const est of snapshot.estimates) {
        if (!Array.isArray(est.items) || est.items.length === 0) continue;
        const targetEstId = isSameOrgRestore
          ? sanitizeId(est.id, 'est')
          : makeOrgScopedId(orgId, 'est', est.estimateNumber || est.id);
        if (existingIds.estimates?.has(targetEstId)) {
          continue;
        }
        const restoredStatus = est.status === 'DRAFT' ? 'DRAFT' : 'FINALIZED';
        batch.set(doc(db, 'estimates', targetEstId), {
          workspaceId: orgId,
          organizationId: orgId,
          estimateNumber: String(est.estimateNumber ?? targetEstId).slice(0, 50),
          revisionNumber: Math.max(1, Number(est.revisionNumber) || 1),
          sourceEstimateNumber: String(est.sourceEstimateNumber ?? '').slice(0, 50),
          estimateDate: String(est.estimateDate ?? '2026-01-01').slice(0, 20),
          vehicleNumber: String(est.vehicleNumber ?? 'UNKNOWN').slice(0, 40),
          customerName: String(est.customerName ?? 'Customer').slice(0, 120),
          customerMobile: String(est.customerMobile ?? '').slice(0, 30),
          status: restoredStatus,
          items: est.items.slice(0, 100),
          computerCharges: Math.max(0, Number(est.computerCharges) || 0),
          labourCharges: Math.max(0, Number(est.labourCharges) || 0),
          otherCharges: Math.max(0, Number(est.otherCharges) || 0),
          otherChargesLabel: String(est.otherChargesLabel ?? '').slice(0, 80),
          discountAmount: Math.max(0, Number(est.discountAmount) || 0),
          gstMode: est.gstMode === 'COMPONENT' ? 'COMPONENT' : 'LEGACY_GLOBAL',
          gstEnabled: Boolean(est.gstEnabled),
          gstType: est.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE',
          gstRate: Math.min(100, Math.max(0, Number(est.gstRate) || 0)),
          gstin: String(est.gstin ?? '').slice(0, 30),
          partsSubtotal: Math.max(0, Number(est.partsSubtotal) || 0),
          additionalChargesTotal: Math.max(0, Number(est.additionalChargesTotal) || 0),
          nonTaxableAmount: Math.max(0, Number(est.nonTaxableAmount) || 0),
          taxableAmount: Math.max(0, Number(est.taxableAmount) || 0),
          cgstAmount: Math.max(0, Number(est.cgstAmount) || 0),
          sgstAmount: Math.max(0, Number(est.sgstAmount) || 0),
          igstAmount: Math.max(0, Number(est.igstAmount) || 0),
          gstAmount: Math.max(0, Number(est.gstAmount) || 0),
          grandTotal: Math.max(0, Number(est.grandTotal) || 0),
          notes: String(est.notes ?? '').slice(0, 500),
          termsAndConditions: String(est.termsAndConditions ?? '').slice(0, 1000),
          convertedJobCardNumber: '',
          convertedAt: '',
          createdByUid: actor.uid,
          createdBy: (actor.displayName || 'Admin').slice(0, 120),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        opCount += 1;
        await commitIfFull();
      }
    }

    if (opCount > 0) {
      await batch.commit();
    }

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

    await writeAuditLog(
      actor,
      'BACKUP_RESTORED',
      'workspace',
      orgId,
      `Restored backup (${snapshot.parts.length} parts, ${snapshot.racks.length} racks, ${snapshot.stockBalances.length} balances${snapshot.lubricantDrums?.length ? `, ${snapshot.lubricantDrums.length} drums` : ''}${snapshot.estimates?.length ? `, ${snapshot.estimates.length} estimates` : ''}${snapshot.vehicleEntries?.length ? `, ${snapshot.vehicleEntries.length} job cards` : ''})`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'backup/restore');
  }
}

function roundStockQty(value: number): number {
  return Math.round(value * 1000) / 1000;
}

async function resolveBalanceDocIdWithLegacyFallback(
  orgId: string,
  partId: string,
  rackId: string,
  balances?: StockBalance[]
): Promise<string> {
  if (balances && balances.length > 0) {
    const localMatch = findBalanceForPartAndRack(balances, partId, rackId);
    if (localMatch) return localMatch.id;
  }
  const canonicalId = makeBalanceId(partId, rackId);
  try {
    const legacySnap = await getDocs(
      query(
        collection(db, 'stockBalances'),
        where('workspaceId', '==', orgId),
        where('partId', '==', partId),
        where('rackId', '==', rackId)
      )
    );
    const exactCanonical = legacySnap.docs.find((d) => d.id === canonicalId);
    if (exactCanonical) return exactCanonical.id;
    if (legacySnap.docs[0]) return legacySnap.docs[0].id;
  } catch {
    // Fallback cleanly to canonical ID if offline
  }
  return canonicalId;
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
  balances: StockBalance[],
  options?: {
    linkedEstimateId?: string;
    linkedEstimateNumber?: string;
  }
): Promise<{ savedCount: number; skippedDuplicates: number; estimateConverted?: boolean }> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }
  if (entries.length === 0) {
    return { savedCount: 0, skippedDuplicates: 0 };
  }

  const actorUid = auth.currentUser?.uid || actor.uid;
  const orgId = resolveActorOrgId(actor);

  // RS-03: Validate quantities (allowing positive decimals like 0.5 or 1.5 without clamping to >= 1)
  // and pre-resolve every target balance doc OR oil drum doc.
  const cumulativeByBal = new Map<string, { requested: number; balance: StockBalance }>();

  type PreparedPartRow = {
    kind: 'PART';
    item: (typeof entries)[number];
    qty: number;
    targetBalance: StockBalance;
    entryId: string;
    moveId: string;
  };
  type PreparedOilRow = {
    kind: 'OIL_DRUM';
    item: (typeof entries)[number];
    qty: number;
    drumId: string;
    entryId: string;
    dispenseLogId: string;
    moveId: string;
  };
  type PreparedRow = PreparedPartRow | PreparedOilRow;

  const preparedRows: PreparedRow[] = [];

  for (const item of entries) {
    const rawQty = Number(item.quantity);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        `Quantity must be greater than zero for part ${item.partNumber}.`
      );
    }

    const resolvedDrumId = (item.drumId ?? '').trim() || extractDrumIdFromRackId(item.rackId);
    const safeKey = item.idempotencyKey
      ? sanitizeId(item.idempotencyKey, 'veh').slice(0, 80)
      : makeIdempotencyKey('veh');
    const entryId = safeKey;

    if (resolvedDrumId) {
      const qty = roundLubricantQty(rawQty);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new BusinessRuleError(
          'INVALID_INPUT',
          `Quantity must be greater than zero for oil/part ${item.partNumber}.`
        );
      }
      const dispenseLogId = sanitizeId(`disp_${safeKey}`, 'disp').slice(0, 80);
      const moveId = makeOilDispenseMovementId(dispenseLogId);
      preparedRows.push({
        kind: 'OIL_DRUM',
        item,
        qty,
        drumId: resolvedDrumId,
        entryId,
        dispenseLogId,
        moveId,
      });
      continue;
    }

    const qty = roundStockQty(rawQty);
    let resolvedPartId = item.partId?.trim() || '';
    if (!resolvedPartId) {
      resolvedPartId = makeOrgScopedId(orgId, 'part', item.partNumber);
    }
    const matchingBalances = balances.filter((b) => b.partId === resolvedPartId);
    let targetBalance = item.rackId
      ? findBalanceForPartAndRack(matchingBalances, resolvedPartId, item.rackId)
      : [...matchingBalances].sort((a, b) => b.currentBalance - a.currentBalance)[0];

    if (!targetBalance) {
      const rackCode = sanitizeRackCode(item.rackId || 'OTC');
      const resolvedRackId = makeOrgScopedId(orgId, 'rack', rackCode);
      targetBalance = {
        id: makeBalanceId(resolvedPartId, resolvedRackId),
        workspaceId: orgId,
        partId: resolvedPartId,
        partNumber: item.partNumber.trim().toUpperCase(),
        partDescription: item.description.trim() || item.partNumber,
        barcode: '',
        rackId: resolvedRackId,
        rackCode: rackCode || 'OTC',
        currentBalance: 0,
        rackMinStock: 1,
        totalIn: 0,
        totalOut: 0,
        updatedBy: actorUid,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    const isCustomUnlisted = !item.partId;
    if (!isCustomUnlisted && (!targetBalance || targetBalance.currentBalance <= 0)) {
      throw new BusinessRuleError(
        'INSUFFICIENT_STOCK',
        `Insufficient stock for part ${item.partNumber}. Requested: ${qty}, Available: ${targetBalance?.currentBalance ?? 0}`
      );
    }

    if (!isCustomUnlisted) {
      const prevReq = cumulativeByBal.get(targetBalance.id)?.requested ?? 0;
      const nextReq = roundStockQty(prevReq + qty);
      if (targetBalance.currentBalance + 1e-9 < nextReq) {
        throw new BusinessRuleError(
          'INSUFFICIENT_STOCK',
          `Insufficient stock for part ${item.partNumber} in Rack ${targetBalance.rackCode}. Total requested: ${nextReq}, Available: ${targetBalance.currentBalance}`
        );
      }
      cumulativeByBal.set(targetBalance.id, { requested: nextReq, balance: targetBalance });
    }

    const moveId = sanitizeId(`out_${safeKey}`, 'out').slice(0, 80);
    preparedRows.push({ kind: 'PART', item, qty, targetBalance, entryId, moveId });
  }

  const linkedEstimateId = options?.linkedEstimateId?.trim() || '';
  const primaryJobCardNumber = sanitizeTextInput(entries[0]?.jobCardNumber ?? '', {
    maxLength: 50,
    uppercase: true,
  });

  // RS-03 & RS-15: Execute ALL Job Card items (parts + bulk oil drums) + optional Estimate conversion
  // inside a SINGLE atomic Firestore transaction so partial stock deductions never occur.
  const txResult = await runTransaction(db, async (tx) => {
    const partRows = preparedRows.filter((r): r is PreparedPartRow => r.kind === 'PART');
    const oilRows = preparedRows.filter((r): r is PreparedOilRow => r.kind === 'OIL_DRUM');

    const uniqueBalIds = Array.from(new Set(partRows.map((r) => r.targetBalance.id)));
    const uniqueDrumIds = Array.from(new Set(oilRows.map((r) => r.drumId)));

    const entryRefs = preparedRows.map((r) => doc(db, 'vehicleRegisters', r.entryId));
    const partMoveRefs = partRows.map((r) => doc(db, 'movements', r.moveId));
    const balRefs = uniqueBalIds.map((id) => doc(db, 'stockBalances', id));
    const drumRefs = uniqueDrumIds.map((id) => doc(db, 'lubricantDrums', id));
    const estRef = linkedEstimateId ? doc(db, 'estimates', linkedEstimateId) : null;

    // ALL transaction reads MUST execute before ANY writes
    const [entrySnaps, partMoveSnaps, balSnaps, drumSnaps, estSnap] = await Promise.all([
      Promise.all(entryRefs.map((ref) => tx.get(ref))),
      Promise.all(partMoveRefs.map((ref) => tx.get(ref))),
      Promise.all(balRefs.map((ref) => tx.get(ref))),
      Promise.all(drumRefs.map((ref) => tx.get(ref))),
      estRef ? tx.get(estRef) : Promise.resolve(null),
    ]);

    const partMoveSnapByEntryId = new Map<string, (typeof partMoveSnaps)[number]>();
    partRows.forEach((row, idx) => partMoveSnapByEntryId.set(row.entryId, partMoveSnaps[idx]));

    const balSnapMap = new Map<string, (typeof balSnaps)[number]>();
    uniqueBalIds.forEach((id, idx) => balSnapMap.set(id, balSnaps[idx]));

    const drumSnapMap = new Map<string, (typeof drumSnaps)[number]>();
    uniqueDrumIds.forEach((id, idx) => drumSnapMap.set(id, drumSnaps[idx]));

    let savedCount = 0;
    let skippedDuplicates = 0;
    const nonDupRows: Array<PreparedRow & { index: number }> = [];

    for (let i = 0; i < preparedRows.length; i++) {
      const row = preparedRows[i];
      const partMoveExists =
        row.kind === 'PART' && Boolean(partMoveSnapByEntryId.get(row.entryId)?.exists());
      if (entrySnaps[i].exists() || partMoveExists) {
        skippedDuplicates += 1;
      } else {
        nonDupRows.push({ ...row, index: i });
      }
    }

    // Aggregate total deduction per unique stockBalance doc & validate against live Firestore balances
    const liveBalanceState = new Map<
      string,
      {
        ref: ReturnType<typeof doc>;
        currentBal: number;
        runningBal: number;
        totalOut: number;
        rackMinStock: number;
        totalDeducted: number;
      }
    >();

    // Aggregate dispense actions per unique oil drum doc & validate against live Firestore drums
    const liveDrumState = new Map<
      string,
      {
        ref: ReturnType<typeof doc>;
        existingCreatedByUid: string;
        existingCreatedAt: unknown;
        drum: ReturnType<typeof mapLubricantDrumDoc>;
        changed: boolean;
      }
    >();

    const activeOilRowsToWrite: Array<
      PreparedOilRow & { index: number; drumRackLocation: string }
    > = [];

    for (const row of nonDupRows) {
      if (row.kind === 'PART') {
        const balId = row.targetBalance.id;
        let state = liveBalanceState.get(balId);
        if (!state) {
          const snap = balSnapMap.get(balId);
          if (!snap || !snap.exists()) {
            const partRef = doc(db, 'parts', row.targetBalance.partId);
            const partSnap = await tx.get(partRef);
            if (!partSnap.exists()) {
              tx.set(partRef, {
                workspaceId: orgId,
                partNumber: row.item.partNumber.trim().toUpperCase(),
                description: row.item.description.trim() || row.item.partNumber,
                barcode: '',
                category: 'General',
                unit: 'PCS',
                partMinStock: 1,
                createdBy: actorUid,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              });
            }
            const balRef = doc(db, 'stockBalances', balId);
            tx.set(balRef, row.targetBalance);
            state = {
              ref: balRef,
              currentBal: 0,
              runningBal: 0,
              totalOut: 0,
              rackMinStock: 1,
              totalDeducted: 0,
            };
            liveBalanceState.set(balId, state);
          } else {
            const bData = snap.data();
            const liveBal = roundStockQty(Number(bData.currentBalance) || 0);
            state = {
              ref: doc(db, 'stockBalances', balId),
              currentBal: liveBal,
              runningBal: liveBal,
              totalOut: roundStockQty(Number(bData.totalOut) || 0),
              rackMinStock: Number(bData.rackMinStock ?? bData.locationMinStock) || 0,
              totalDeducted: 0,
            };
            liveBalanceState.set(balId, state);
          }
        }
        const nextTotalDeducted = roundStockQty(state.totalDeducted + row.qty);
        if (row.item.partId && state.currentBal + 1e-9 < nextTotalDeducted) {
          throw new BusinessRuleError(
            'INSUFFICIENT_STOCK',
            `Insufficient stock for part ${row.item.partNumber} in Rack ${row.targetBalance.rackCode}. Requested: ${nextTotalDeducted}, Available: ${state.currentBal}`
          );
        }
        state.totalDeducted = nextTotalDeducted;
      } else {
        let dState = liveDrumState.get(row.drumId);
        if (!dState) {
          const snap = drumSnapMap.get(row.drumId);
          if (!snap || !snap.exists()) {
            throw new BusinessRuleError(
              'INSUFFICIENT_STOCK',
              `Oil drum record missing for ${row.item.partNumber}`
            );
          }
          const dData = snap.data() as Record<string, unknown>;
          const drumOrg = String(dData.organizationId ?? dData.workspaceId ?? '');
          if (drumOrg !== orgId) {
            throw new BusinessRuleError(
              'INVALID_INPUT',
              `Oil drum ${row.item.partNumber} does not belong to this store.`
            );
          }
          const mapped = mapLubricantDrumDoc(row.drumId, orgId, dData);
          dState = {
            ref: doc(db, 'lubricantDrums', row.drumId),
            existingCreatedByUid:
              typeof dData.createdByUid === 'string' && dData.createdByUid
                ? dData.createdByUid
                : actorUid,
            existingCreatedAt: dData.createdAt ?? serverTimestamp(),
            drum: mapped,
            changed: false,
          };
          liveDrumState.set(row.drumId, dState);
        }

        if ((dState.drum.dispenseLogs ?? []).some((l) => l.id === row.dispenseLogId)) {
          skippedDuplicates += 1;
          continue;
        }

        if (dState.drum.status !== 'ACTIVE') {
          throw new BusinessRuleError(
            'INSUFFICIENT_STOCK',
            `Oil drum ${dState.drum.containerId} (${dState.drum.oilGrade}) is closed.`
          );
        }

        const metrics = computeDrumMetrics(dState.drum);
        if (row.qty > metrics.displayRemainingLitres + 0.001) {
          throw new BusinessRuleError(
            'INSUFFICIENT_STOCK',
            `Insufficient stock in ${dState.drum.containerId} (${dState.drum.oilGrade}). Requested: ${row.qty} ${dState.drum.unitLabel}, Available: ${metrics.displayRemainingLitres} ${dState.drum.unitLabel}`
          );
        }

        const cleanVehicleNo = sanitizeVehicleNumber(row.item.vehicleNumber);
        const cleanJobCardNo = sanitizeTextInput(row.item.jobCardNumber, {
          maxLength: 50,
          uppercase: true,
        });
        const resolvedIssueType: 'FLOOR' | 'OTC' =
          row.item.issueType === 'OTC' ? 'OTC' : 'FLOOR';
        const lineRate = Math.max(
          0,
          Number(row.item.paidPrice) ||
            Number(row.item.warrantyPrice) ||
            Number(row.item.amcPrice) ||
            Number(row.item.fmsPrice) ||
            0
        );
        const drumForDispense =
          dState.drum.unitRate <= 0 && lineRate > 0
            ? { ...dState.drum, unitRate: lineRate }
            : dState.drum;
        const nextDrumAfterDispense = dispenseFromDrum(drumForDispense, {
          id: row.dispenseLogId,
          quantityLitres: row.qty,
          date: sanitizeTextInput(row.item.date, { maxLength: 20 }),
          vehicleOrJobCard: `${cleanVehicleNo} / ${cleanJobCardNo}`,
          technicianRemarks: `Job Card [${resolvedIssueType}]`,
          issuedBy: actor.displayName || actor.email || 'Operator',
        });
        // Preserve canonical drum unitRate when drum already had one configured
        dState.drum = {
          ...nextDrumAfterDispense,
          unitRate: dState.drum.unitRate,
        };
        dState.changed = true;

        activeOilRowsToWrite.push({
          ...row,
          drumRackLocation: dState.drum.rackLocation,
        });
      }
    }

    // 1a. Update every affected stockBalance once with its cumulative atomic deduction
    for (const [, state] of liveBalanceState.entries()) {
      const finalBal = Math.max(0, roundStockQty(state.currentBal - state.totalDeducted));
      tx.update(state.ref, {
        organizationId: orgId,
        currentBalance: finalBal,
        totalOut: roundStockQty(state.totalOut + state.totalDeducted),
        rackMinStock: state.rackMinStock,
        locationId: deleteField(),
        locationCode: deleteField(),
        locationMinStock: deleteField(),
        updatedBy: actorUid,
        updatedAt: serverTimestamp(),
      });
    }

    // 1b. Update every affected lubricantDrum once with its cumulative atomic dispense logs
    for (const [drumId, dState] of liveDrumState.entries()) {
      if (!dState.changed) continue;
      const basePayload = buildLubricantFirestorePayload(
        orgId,
        { ...actor, uid: actorUid },
        dState.drum,
        drumId
      );
      tx.set(dState.ref, {
        ...basePayload,
        createdByUid: dState.existingCreatedByUid,
        createdAt: dState.existingCreatedAt,
        updatedAt: serverTimestamp(),
      });
    }

    // 2a. Write each Spare Part OUT movement & Vehicle Register entry atomically
    for (const row of nonDupRows) {
      if (row.kind !== 'PART') continue;
      const state = liveBalanceState.get(row.targetBalance.id)!;
      const prevBalForRow = state.runningBal;
      const nextBalForRow = Math.max(0, roundStockQty(prevBalForRow - row.qty));
      state.runningBal = nextBalForRow;

      const resolvedIssueType: 'FLOOR' | 'OTC' = row.item.issueType === 'OTC' ? 'OTC' : 'FLOOR';
      const cleanVehicleNo = sanitizeVehicleNumber(row.item.vehicleNumber);
      const cleanJobCardNo = sanitizeTextInput(row.item.jobCardNumber, {
        maxLength: 50,
        uppercase: true,
      });
      const cleanPartNo = sanitizePartNumber(row.item.partNumber);
      const cleanDesc = sanitizeTextInput(row.item.description, { maxLength: 300 });

      tx.set(doc(db, 'movements', row.moveId), {
        workspaceId: orgId,
        organizationId: orgId,
        idempotencyKey: row.moveId,
        type: 'OUT',
        transferGroupId: '',
        partId: row.item.partId,
        partNumber: cleanPartNo,
        partDescription: cleanDesc,
        rackId: row.targetBalance.rackId,
        rackCode: row.targetBalance.rackCode.slice(0, 40),
        counterpartRackCode: '',
        quantity: -row.qty,
        previousBalance: prevBalForRow,
        newBalance: nextBalForRow,
        referenceNo: cleanVehicleNo.slice(0, 80),
        remarks: sanitizeTextInput(
          `Vehicle Issue [${resolvedIssueType}]: ${cleanVehicleNo} (JC: ${cleanJobCardNo})`,
          { maxLength: 300 }
        ),
        performedByUid: actorUid,
        performedByName: actor.displayName.slice(0, 120),
        createdAt: serverTimestamp(),
      });

      tx.set(entryRefs[row.index], {
        workspaceId: orgId,
        organizationId: orgId,
        date: sanitizeTextInput(row.item.date, { maxLength: 20 }),
        vehicleNumber: cleanVehicleNo,
        partId: row.item.partId,
        partNumber: cleanPartNo,
        description: cleanDesc,
        quantity: row.qty,
        jobCardNumber: cleanJobCardNo,
        issueType: resolvedIssueType,
        paidPrice: Math.max(0, Number(row.item.paidPrice) || 0),
        warrantyPrice: Math.max(0, Number(row.item.warrantyPrice) || 0),
        amcPrice: Math.max(0, Number(row.item.amcPrice) || 0),
        fmsPrice: Math.max(0, Number(row.item.fmsPrice) || 0),
        rackId: row.targetBalance.rackId,
        rackCode: row.targetBalance.rackCode.slice(0, 40),
        movementId: row.moveId,
        createdByUid: actorUid,
        createdBy: actor.displayName.slice(0, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      savedCount += 1;
    }

    // 2b. Write each Oil Drum Vehicle Register entry atomically (linked via oil_drum__ & oil_disp__)
    for (const row of activeOilRowsToWrite) {
      const resolvedIssueType: 'FLOOR' | 'OTC' = row.item.issueType === 'OTC' ? 'OTC' : 'FLOOR';
      const cleanVehicleNo = sanitizeVehicleNumber(row.item.vehicleNumber);
      const cleanJobCardNo = sanitizeTextInput(row.item.jobCardNumber, {
        maxLength: 50,
        uppercase: true,
      });
      const cleanPartNo = sanitizePartNumber(row.item.partNumber) || row.drumId.slice(0, 80).toUpperCase();
      const cleanDesc = sanitizeTextInput(row.item.description, { maxLength: 300 }) || cleanPartNo;
      const safePartId =
        row.item.partId && /^[a-zA-Z0-9_-]{1,128}$/.test(row.item.partId)
          ? row.item.partId
          : /^[a-zA-Z0-9_-]{1,128}$/.test(row.drumId)
            ? row.drumId
            : sanitizeId(row.drumId, 'oil');

      tx.set(entryRefs[row.index], {
        workspaceId: orgId,
        organizationId: orgId,
        date: sanitizeTextInput(row.item.date, { maxLength: 20 }),
        vehicleNumber: cleanVehicleNo,
        partId: safePartId,
        partNumber: cleanPartNo,
        description: cleanDesc,
        quantity: row.qty,
        jobCardNumber: cleanJobCardNo,
        issueType: resolvedIssueType,
        paidPrice: Math.max(0, Number(row.item.paidPrice) || 0),
        warrantyPrice: Math.max(0, Number(row.item.warrantyPrice) || 0),
        amcPrice: Math.max(0, Number(row.item.amcPrice) || 0),
        fmsPrice: Math.max(0, Number(row.item.fmsPrice) || 0),
        rackId: makeOilDrumRackId(row.drumId),
        rackCode: (row.drumRackLocation || 'OIL-BAY-1').slice(0, 40),
        movementId: row.moveId,
        createdByUid: actorUid,
        createdBy: actor.displayName.slice(0, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      savedCount += 1;
    }

    // 3. RS-15: Atomically mark linked Estimate as CONVERTED in the exact same transaction
    let estimateConverted = false;
    if (estRef && estSnap && estSnap.exists() && savedCount > 0 && primaryJobCardNumber) {
      const estData = estSnap.data();
      const estOrg = String(estData.organizationId ?? estData.workspaceId ?? '');
      const estStatus = String(estData.status ?? '');
      if (estOrg === orgId && (estStatus === 'FINALIZED' || estStatus === 'ACCEPTED')) {
        tx.update(estRef, {
          status: 'CONVERTED',
          convertedJobCardNumber: primaryJobCardNumber,
          convertedAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        });
        estimateConverted = true;
      }
    }

    return { savedCount, skippedDuplicates, estimateConverted };
  });

  if (txResult.savedCount > 0) {
    await writeAuditLog(
      { ...actor, uid: actorUid },
      'VEHICLE_REGISTER_SAVED_WITH_STOCK_OUT',
      'vehicleRegister',
      'batch',
      `Atomically issued ${txResult.savedCount} item(s) for Job Card ${primaryJobCardNumber || 'batch'} with Stock OUT${txResult.estimateConverted && options?.linkedEstimateNumber ? ` (converted ${options.linkedEstimateNumber})` : ''}`
    );
  }

  return txResult;
}

export async function updateVehicleRegisterEntry(
  actor: UserProfile,
  entry: VehicleRegisterEntry,
  updates: {
    date: string;
    vehicleNumber: string;
    jobCardNumber: string;
    issueType?: 'FLOOR' | 'OTC';
    quantity: number;
    paidPrice: number;
    warrantyPrice: number;
    amcPrice: number;
    fmsPrice: number;
  },
  idempotencyKey: string,
  balances?: StockBalance[]
): Promise<void> {
  if (!isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Operator permission required.');
  }

  const actorUid = auth.currentUser?.uid || actor.uid;
  const orgId = resolveActorOrgId(actor);
  const rawNextQty = Number(updates.quantity);
  if (!Number.isFinite(rawNextQty) || rawNextQty <= 0) {
    throw new BusinessRuleError('INVALID_INPUT', 'Quantity must be greater than zero.');
  }
  const isOilEntry = isOilDrumRackId(entry.rackId);
  const nextQty = isOilEntry ? roundLubricantQty(rawNextQty) : roundStockQty(rawNextQty);

  const moveId = sanitizeId(idempotencyKey || makeIdempotencyKey('jcedit'), 'jcedit').slice(0, 80);
  const cleanedVehicle = sanitizeVehicleNumber(updates.vehicleNumber);
  const cleanedJobCard = sanitizeTextInput(updates.jobCardNumber, { maxLength: 50, uppercase: true });

  // RS-04: Pre-resolve legacy balance document ID so edits never fail with false INSUFFICIENT_STOCK
  const preResolvedBalId =
    !isOilEntry && entry.partId && entry.rackId
      ? await resolveBalanceDocIdWithLegacyFallback(orgId, entry.partId, entry.rackId, balances)
      : '';
  const hintDrumId = extractDrumIdFromRackId(entry.rackId);

  try {
    await runTransaction(db, async (tx) => {
      const entryRef = doc(db, 'vehicleRegisters', entry.id);
      const moveRef = doc(db, 'movements', moveId);
      const hintDrumRef = hintDrumId ? doc(db, 'lubricantDrums', hintDrumId) : null;
      const [entrySnap, moveSnap, hintDrumSnap] = await Promise.all([
        tx.get(entryRef),
        tx.get(moveRef),
        hintDrumRef ? tx.get(hintDrumRef) : Promise.resolve(null),
      ]);

      if (!entrySnap.exists()) {
        throw new BusinessRuleError('INVALID_INPUT', 'Job Card entry no longer exists.');
      }

      const data = entrySnap.data();
      const oldQty = roundStockQty(Number(data.quantity) || 0);
      const delta = roundStockQty(nextQty - oldQty);
      const partId = String(data.partId ?? entry.partId ?? '');
      const partNumber = String(data.partNumber ?? entry.partNumber ?? '');
      const partDescription = String(data.description ?? entry.description ?? '');
      const rackId = String(data.rackId ?? entry.rackId ?? '');
      const rackCode = String(data.rackCode ?? entry.rackCode ?? '');
      const resolvedIssueType: 'FLOOR' | 'OTC' =
        updates.issueType === 'OTC'
          ? 'OTC'
          : updates.issueType === 'FLOOR'
            ? 'FLOOR'
            : entry.issueType === 'OTC'
              ? 'OTC'
              : 'FLOOR';

      const docDrumId = extractDrumIdFromRackId(rackId);
      if (docDrumId) {
        const drumRef = doc(db, 'lubricantDrums', docDrumId);
        const drumSnap =
          docDrumId === hintDrumId && hintDrumSnap ? hintDrumSnap : await tx.get(drumRef);
        const dispId = extractDispenseIdFromMovementId(
          String(data.movementId ?? entry.movementId ?? '')
        );

        if (drumSnap.exists()) {
          const dData = drumSnap.data() as Record<string, unknown>;
          const mappedDrum = mapLubricantDrumDoc(docDrumId, orgId, dData);
          const hasDispLog = Boolean(
            dispId && (mappedDrum.dispenseLogs ?? []).some((l) => l.id === dispId)
          );

          if (hasDispLog) {
            const metrics = computeDrumMetrics(mappedDrum);
            if (delta > 0 && mappedDrum.status !== 'ACTIVE') {
              throw new BusinessRuleError(
                'INSUFFICIENT_STOCK',
                `Oil drum ${mappedDrum.containerId} is closed and cannot issue additional stock.`
              );
            }
            if (delta > 0 && delta > metrics.displayRemainingLitres + 0.001) {
              throw new BusinessRuleError(
                'INSUFFICIENT_STOCK',
                `Insufficient stock in ${mappedDrum.containerId} (${mappedDrum.oilGrade}) to add +${delta} ${mappedDrum.unitLabel}. Available: ${metrics.displayRemainingLitres} ${mappedDrum.unitLabel}`
              );
            }
            const updatedDrum = updateDispenseLogEntry(mappedDrum, dispId, {
              quantityLitres: nextQty,
              date: updates.date.trim().slice(0, 20),
              vehicleOrJobCard: `${cleanedVehicle} / ${cleanedJobCard}`,
              technicianRemarks: `Job Card [${resolvedIssueType}]`,
            });
            const basePayload = buildLubricantFirestorePayload(
              orgId,
              { ...actor, uid: actorUid },
              updatedDrum,
              docDrumId
            );
            tx.set(drumRef, {
              ...basePayload,
              createdByUid:
                typeof dData.createdByUid === 'string' && dData.createdByUid
                  ? dData.createdByUid
                  : actorUid,
              createdAt: dData.createdAt ?? serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else if (delta > 0) {
            const metrics = computeDrumMetrics(mappedDrum);
            if (mappedDrum.status !== 'ACTIVE' || delta > metrics.displayRemainingLitres + 0.001) {
              throw new BusinessRuleError(
                'INSUFFICIENT_STOCK',
                `Insufficient stock in ${mappedDrum.containerId} (${mappedDrum.oilGrade}). Available: ${metrics.displayRemainingLitres} ${mappedDrum.unitLabel}`
              );
            }
            const nextDispId = dispId || sanitizeId(`disp_${entry.id}_${moveId}`, 'disp').slice(0, 80);
            const updatedDrum = dispenseFromDrum(mappedDrum, {
              id: nextDispId,
              quantityLitres: delta,
              date: updates.date.trim().slice(0, 20),
              vehicleOrJobCard: `${cleanedVehicle} / ${cleanedJobCard}`,
              technicianRemarks: `Job Card qty increased [${resolvedIssueType}]`,
              issuedBy: actor.displayName || actor.email || 'Operator',
            });
            const basePayload = buildLubricantFirestorePayload(
              orgId,
              { ...actor, uid: actorUid },
              updatedDrum,
              docDrumId
            );
            tx.set(drumRef, {
              ...basePayload,
              createdByUid:
                typeof dData.createdByUid === 'string' && dData.createdByUid
                  ? dData.createdByUid
                  : actorUid,
              createdAt: dData.createdAt ?? serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } else if (delta !== 0 && !moveSnap.exists() && partId && rackId) {
        const canonicalBalId = makeBalanceId(partId, rackId);
        const balId =
          preResolvedBalId && partId === entry.partId && rackId === entry.rackId
            ? preResolvedBalId
            : canonicalBalId;
        const balRef = doc(db, 'stockBalances', balId);
        const balSnap = await tx.get(balRef);

        if (delta > 0) {
          if (!balSnap.exists()) {
            throw new BusinessRuleError(
              'INSUFFICIENT_STOCK',
              `No stock balance available in Rack ${rackCode || rackId} for part ${partNumber}.`
            );
          }
          const bData = balSnap.data();
          const currentBal = roundStockQty(Number(bData.currentBalance) || 0);
          if (currentBal + 1e-9 < delta) {
            throw new BusinessRuleError(
              'INSUFFICIENT_STOCK',
              `Insufficient stock in Rack ${rackCode || rackId} to add +${delta} for ${partNumber}. Available: ${currentBal}`
            );
          }
          const nextBal = Math.max(0, roundStockQty(currentBal - delta));
          tx.update(balRef, {
            organizationId: orgId,
            currentBalance: nextBal,
            totalOut: roundStockQty((Number(bData.totalOut) || 0) + delta),
            rackMinStock: Number(bData.rackMinStock ?? bData.locationMinStock) || 0,
            locationId: deleteField(),
            locationCode: deleteField(),
            locationMinStock: deleteField(),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });
          tx.set(moveRef, {
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: moveId,
            type: 'OUT',
            transferGroupId: '',
            partId,
            partNumber: partNumber.slice(0, 80),
            partDescription: partDescription.slice(0, 300),
            rackId,
            rackCode: (rackCode || String(bData.rackCode ?? '')).slice(0, 40),
            counterpartRackCode: '',
            quantity: -delta,
            previousBalance: currentBal,
            newBalance: nextBal,
            referenceNo: cleanedVehicle.slice(0, 80),
            remarks: `Job Card qty increased (${oldQty} -> ${nextQty}) for ${cleanedVehicle}`.slice(0, 300),
            performedByUid: actorUid,
            performedByName: actor.displayName.slice(0, 120),
            createdAt: serverTimestamp(),
          });
        } else {
          const returnQty = roundStockQty(Math.abs(delta));
          let prevBal = 0;
          let resolvedRackCode = rackCode;
          if (balSnap.exists()) {
            const bData = balSnap.data();
            prevBal = roundStockQty(Number(bData.currentBalance) || 0);
            resolvedRackCode = String(bData.rackCode ?? rackCode);
            tx.update(balRef, {
              organizationId: orgId,
              currentBalance: roundStockQty(prevBal + returnQty),
              totalOut: Math.max(0, roundStockQty((Number(bData.totalOut) || 0) - returnQty)),
              rackMinStock: Number(bData.rackMinStock ?? bData.locationMinStock) || 0,
              locationId: deleteField(),
              locationCode: deleteField(),
              locationMinStock: deleteField(),
              updatedBy: actorUid,
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(balRef, {
              workspaceId: orgId,
              organizationId: orgId,
              partId,
              partNumber: partNumber.slice(0, 80),
              partDescription: partDescription.slice(0, 300),
              barcode: '',
              rackId,
              rackCode: resolvedRackCode.slice(0, 40),
              totalIn: returnQty,
              totalOut: 0,
              currentBalance: returnQty,
              rackMinStock: 0,
              updatedBy: actorUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          tx.set(moveRef, {
            workspaceId: orgId,
            organizationId: orgId,
            idempotencyKey: moveId,
            type: 'IN',
            transferGroupId: '',
            partId,
            partNumber: partNumber.slice(0, 80),
            partDescription: partDescription.slice(0, 300),
            rackId,
            rackCode: resolvedRackCode.slice(0, 40),
            counterpartRackCode: '',
            quantity: returnQty,
            previousBalance: prevBal,
            newBalance: roundStockQty(prevBal + returnQty),
            referenceNo: `REV-${cleanedVehicle}`.slice(0, 80),
            remarks: `[REVERSAL] Job Card qty reduced (${oldQty} -> ${nextQty}) for ${cleanedVehicle}`.slice(0, 300),
            performedByUid: actorUid,
            performedByName: actor.displayName.slice(0, 120),
            createdAt: serverTimestamp(),
          });
        }
      }

      tx.update(entryRef, {
        organizationId: orgId,
        date: updates.date.trim().slice(0, 20),
        vehicleNumber: cleanedVehicle,
        jobCardNumber: cleanedJobCard,
        issueType: resolvedIssueType,
        quantity: nextQty,
        paidPrice: Math.max(0, Number(updates.paidPrice) || 0),
        warrantyPrice: Math.max(0, Number(updates.warrantyPrice) || 0),
        amcPrice: Math.max(0, Number(updates.amcPrice) || 0),
        fmsPrice: Math.max(0, Number(updates.fmsPrice) || 0),
        updatedAt: serverTimestamp(),
      });
    });

    await writeAuditLog(
      { ...actor, uid: actorUid },
      'VEHICLE_REGISTER_UPDATED',
      'vehicleRegister',
      entry.id,
      `Updated Job Card ${cleanedJobCard} (${cleanedVehicle}) part ${entry.partNumber}: qty ${entry.quantity} -> ${nextQty}`
    );
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `vehicleRegisters/${entry.id}`);
  }
}

export async function deleteVehicleRegisterEntry(
  actor: UserProfile,
  entry: VehicleRegisterEntry,
  balances?: StockBalance[]
): Promise<void> {
  if (!isAdminRole(actor.role) && !isStoreOperatorRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Permission denied.');
  }

  const actorUid = auth.currentUser?.uid || actor.uid;
  const orgId = resolveActorOrgId(actor);
  const revMoveId = sanitizeId(`rev_${entry.id}`, 'rev').slice(0, 80);
  const isOilEntry = isOilDrumRackId(entry.rackId);
  const preResolvedBalId =
    !isOilEntry && entry.partId && entry.rackId
      ? await resolveBalanceDocIdWithLegacyFallback(orgId, entry.partId, entry.rackId, balances)
      : '';
  const hintDrumId = extractDrumIdFromRackId(entry.rackId);

  try {
    await runTransaction(db, async (tx) => {
      const entryRef = doc(db, 'vehicleRegisters', entry.id);
      const revMoveRef = doc(db, 'movements', revMoveId);
      const hintDrumRef = hintDrumId ? doc(db, 'lubricantDrums', hintDrumId) : null;
      const [entrySnap, revMoveSnap, hintDrumSnap] = await Promise.all([
        tx.get(entryRef),
        tx.get(revMoveRef),
        hintDrumRef ? tx.get(hintDrumRef) : Promise.resolve(null),
      ]);

      if (!entrySnap.exists()) return;

      const data = entrySnap.data();
      const partId = String(data.partId ?? entry.partId ?? '');
      const partNumber = String(data.partNumber ?? entry.partNumber ?? '');
      const partDescription = String(data.description ?? entry.description ?? '');
      const rackId = String(data.rackId ?? entry.rackId ?? '');
      const rackCode = String(data.rackCode ?? entry.rackCode ?? '');
      const vehicleNumber = String(data.vehicleNumber ?? entry.vehicleNumber ?? '');
      const jobCardNumber = String(data.jobCardNumber ?? entry.jobCardNumber ?? '');
      const qty = roundStockQty(Number(data.quantity) || 0);

      const docDrumId = extractDrumIdFromRackId(rackId);
      if (docDrumId) {
        const drumRef = doc(db, 'lubricantDrums', docDrumId);
        const drumSnap =
          docDrumId === hintDrumId && hintDrumSnap ? hintDrumSnap : await tx.get(drumRef);
        const dispId = extractDispenseIdFromMovementId(
          String(data.movementId ?? entry.movementId ?? '')
        );
        if (drumSnap.exists() && dispId) {
          const dData = drumSnap.data() as Record<string, unknown>;
          const mappedDrum = mapLubricantDrumDoc(docDrumId, orgId, dData);
          if ((mappedDrum.dispenseLogs ?? []).some((l) => l.id === dispId)) {
            const restoredDrum = deleteDispenseLogEntry(mappedDrum, dispId);
            const basePayload = buildLubricantFirestorePayload(
              orgId,
              { ...actor, uid: actorUid },
              restoredDrum,
              docDrumId
            );
            tx.set(drumRef, {
              ...basePayload,
              createdByUid:
                typeof dData.createdByUid === 'string' && dData.createdByUid
                  ? dData.createdByUid
                  : actorUid,
              createdAt: dData.createdAt ?? serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } else if (partId && rackId && qty > 0 && !revMoveSnap.exists()) {
        // Reverse stock deduction & record permanent IN reversal movement (idempotent)
        const balId =
          preResolvedBalId && partId === entry.partId && rackId === entry.rackId
            ? preResolvedBalId
            : makeBalanceId(partId, rackId);
        const balRef = doc(db, 'stockBalances', balId);
        const balSnap = await tx.get(balRef);
        let prevBal = 0;
        let resolvedRackCode = rackCode;

        if (balSnap.exists()) {
          const bData = balSnap.data();
          prevBal = roundStockQty(Number(bData.currentBalance) || 0);
          resolvedRackCode = String(bData.rackCode ?? rackCode);
          const totalOut = roundStockQty(Number(bData.totalOut) || 0);
          tx.update(balRef, {
            organizationId: orgId,
            currentBalance: roundStockQty(prevBal + qty),
            totalOut: Math.max(0, roundStockQty(totalOut - qty)),
            rackMinStock: Number(bData.rackMinStock ?? bData.locationMinStock) || 0,
            locationId: deleteField(),
            locationCode: deleteField(),
            locationMinStock: deleteField(),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(balRef, {
            workspaceId: orgId,
            organizationId: orgId,
            partId,
            partNumber: partNumber.slice(0, 80),
            partDescription: partDescription.slice(0, 300),
            barcode: '',
            rackId,
            rackCode: resolvedRackCode.slice(0, 40),
            totalIn: qty,
            totalOut: 0,
            currentBalance: qty,
            rackMinStock: 0,
            updatedBy: actorUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        tx.set(revMoveRef, {
          workspaceId: orgId,
          organizationId: orgId,
          idempotencyKey: revMoveId,
          type: 'IN',
          transferGroupId: '',
          partId,
          partNumber: partNumber.slice(0, 80),
          partDescription: partDescription.slice(0, 300),
          rackId,
          rackCode: resolvedRackCode.slice(0, 40),
          counterpartRackCode: '',
          quantity: qty,
          previousBalance: prevBal,
          newBalance: prevBal + qty,
          referenceNo: `CANCEL-${vehicleNumber}`.slice(0, 80),
          remarks: `[REVERSAL] Cancelled Job Card ${jobCardNumber} for ${vehicleNumber}`.slice(0, 300),
          performedByUid: actorUid,
          performedByName: actor.displayName.slice(0, 120),
          createdAt: serverTimestamp(),
        });
      }

      tx.delete(entryRef);
    });

    await writeAuditLog(
      { ...actor, uid: actorUid },
      'VEHICLE_REGISTER_REVERSED',
      'vehicleRegister',
      entry.id,
      `Cancelled Job Card ${entry.jobCardNumber} for vehicle ${entry.vehicleNumber} and reversed ${entry.quantity} unit(s) of ${entry.partNumber}`
    );
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.DELETE, `vehicleRegisters/${entry.id}`);
  }
}

export async function clearAllInventoryData(actor: UserProfile): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  try {
    const collectionsToClear = ['stockBalances', 'parts', 'racks', 'movements', 'vehicleRegisters'];
    for (const colName of collectionsToClear) {
      try {
        const snap = await getDocs(query(collection(db, colName), where('workspaceId', '==', orgId)));
        for (const d of snap.docs) {
          await deleteDoc(d.ref).catch(() => {});
        }
      } catch {
        // ignore collection errors and proceed
      }
    }

    await writeAuditLog(
      actor,
      'CLEAR_ALL_INVENTORY',
      'warehouse',
      orgId,
      `Cleared all parts, racks, balances, movements, and vehicle register records for store ${orgId}`
    ).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'warehouse');
  }
}



