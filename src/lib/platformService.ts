import {
  Timestamp,
  collection,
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
import {
  OWNER_ORGANIZATION_ID,
  isPlatformOwnerEmail,
  normalizeUserRole,
} from '../types/rackstock.ts';
import type {
  Language,
  Organization,
  OwnerMigrationReport,
  PlatformAuditLog,
  StoreRegistrationRequest,
  StoreStatus,
  ThemeMode,
  UserProfile,
} from '../types/rackstock.ts';
import { OperationType, db, handleFirestoreError } from './firebase.ts';
import {
  BusinessRuleError,
  getSettingsDocId,
  makeIdempotencyKey,
  timestampToIso,
  writeAuditLog,
} from './inventoryService.ts';

/**
 * Generates a compact, URL-safe, globally unique organizationId (e.g. `org_sharma_k7p9m2`)
 * kept short (<= 22 chars) so org-scoped Part/Rack/Balance document IDs always fit within 128 chars.
 */
export function generateOrganizationId(storeName: string): string {
  const slug = storeName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 6);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
  return `org_${slug || 'store'}_${rand}`.slice(0, 28);
}

export async function writePlatformAuditLog(
  actor: UserProfile,
  action: string,
  entityType: string,
  entityId: string,
  targetOrgId: string,
  summary: string
): Promise<void> {
  if (actor.role !== 'PLATFORM_OWNER' && actor.role !== 'STORE_ADMIN') return;
  const logId = makeIdempotencyKey('paudit');
  const path = `platformAuditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'platformAuditLogs', logId), {
      action: action.slice(0, 60),
      entityType: entityType.slice(0, 40),
      entityId: entityId.slice(0, 128),
      targetOrgId: targetOrgId.slice(0, 80),
      summary: summary.slice(0, 300),
      actorUid: actor.uid,
      actorName: actor.displayName.slice(0, 120),
      actorRole: actor.role,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface StoreRegistrationInput {
  uid: string;
  storeName: string;
  adminName: string;
  mobile: string;
  email: string;
  address: string;
  language: Language;
  theme: ThemeMode;
}

/**
 * Submits a new customer store registration request in PENDING state.
 * Atomically creates `/storeRegistrations/{uid}` (status: PENDING) and `/users/{uid}`
 * (inactive, accountStatus: PENDING, organizationId: '').
 * Prevents duplicate registrations for the same Firebase Auth account.
 */
export async function submitStoreRegistrationRequest(
  input: StoreRegistrationInput
): Promise<void> {
  const storeName = input.storeName.trim().slice(0, 120);
  const adminName = input.adminName.trim().slice(0, 120);
  const mobile = input.mobile.trim().slice(0, 30);
  const email = input.email.trim().toLowerCase().slice(0, 200);
  const address = input.address.trim().slice(0, 300);

  if (storeName.length < 2) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Name must be at least 2 characters.');
  }
  if (adminName.length < 1) {
    throw new BusinessRuleError('INVALID_INPUT', 'Admin Name is required.');
  }
  if (mobile.length < 6) {
    throw new BusinessRuleError('INVALID_INPUT', 'A valid Mobile Number is required.');
  }
  if (!email.includes('@')) {
    throw new BusinessRuleError('INVALID_INPUT', 'A valid Email address is required.');
  }
  if (address.length < 2) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Address is required.');
  }
  if (isPlatformOwnerEmail(email)) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'This email is reserved for the Platform Owner account.'
    );
  }

  const regRef = doc(db, 'storeRegistrations', input.uid);
  const userRef = doc(db, 'users', input.uid);

  try {
    const existingReg = await getDoc(regRef);
    if (existingReg.exists()) {
      throw new BusinessRuleError(
        'INVALID_INPUT',
        'A store registration request already exists for this account.'
      );
    }

    const batch = writeBatch(db);
    batch.set(regRef, {
      uid: input.uid,
      storeName,
      adminName,
      mobile,
      email,
      address,
      status: 'PENDING',
      organizationId: '',
      reviewedByUid: '',
      reviewedByName: '',
      rejectionReason: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(userRef, {
      uid: input.uid,
      email,
      displayName: adminName,
      mobile,
      role: 'STORE_STAFF',
      organizationId: '',
      active: false,
      accountStatus: 'PENDING',
      approvalStatus: 'pending',
      language: input.language,
      theme: input.theme,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.CREATE, `storeRegistrations/${input.uid}`);
  }
}

/**
 * PLATFORM_OWNER-only atomic approval of a PENDING customer store registration.
 * Creates exactly one unique `organizationId`, `/organizations/{orgId}`, `/settings/{orgId}`,
 * activates `/users/{uid}` as `STORE_ADMIN` bound to that `organizationId`, marks the
 * registration `APPROVED`, and writes an immutable `/platformAuditLogs` entry.
 */
export async function approveStoreRegistration(
  owner: UserProfile,
  request: StoreRegistrationRequest
): Promise<{ organizationId: string }> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can approve stores.');
  }

  const orgId = generateOrganizationId(request.storeName);
  const auditId = makeIdempotencyKey('paudit');
  const regRef = doc(db, 'storeRegistrations', request.uid);
  const userRef = doc(db, 'users', request.uid);
  const orgRef = doc(db, 'organizations', orgId);
  const settingsRef = doc(db, 'settings', getSettingsDocId(orgId));
  const auditRef = doc(db, 'platformAuditLogs', auditId);

  try {
    let resolvedOrgId = orgId;

    await runTransaction(db, async (tx) => {
      const [regSnap, userSnap, existingOrgSnap] = await Promise.all([
        tx.get(regRef),
        tx.get(userRef),
        tx.get(orgRef),
      ]);

      if (!regSnap.exists()) {
        throw new BusinessRuleError('INVALID_INPUT', 'Registration request was not found.');
      }
      const regData = regSnap.data();
      if (regData.status === 'APPROVED') {
        throw new BusinessRuleError(
          'INVALID_INPUT',
          `This store registration was already approved (Org ID: ${String(regData.organizationId)}).`
        );
      }
      if (existingOrgSnap.exists()) {
        throw new BusinessRuleError(
          'INVALID_INPUT',
          'Organization ID collision detected. Please retry approval.'
        );
      }

      const storeName = String(regData.storeName ?? request.storeName).slice(0, 120);
      const adminName = String(regData.adminName ?? request.adminName).slice(0, 120);
      const adminEmail = String(regData.email ?? request.email).slice(0, 200);
      const mobile = String(regData.mobile ?? request.mobile).slice(0, 30);
      const address = String(regData.address ?? request.address).slice(0, 300);

      // 1. Create independent Store Organization
      tx.set(orgRef, {
        organizationId: resolvedOrgId,
        storeName,
        adminUid: request.uid,
        adminName,
        adminEmail,
        mobile,
        address,
        status: 'ACTIVE',
        isOwnerStore: false,
        supportAccessGranted: false,
        supportAccessExpiresAt: null,
        approvedByUid: owner.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 2. Initialize isolated Store Settings document
      tx.set(settingsRef, {
        workspaceId: resolvedOrgId,
        organizationId: resolvedOrgId,
        organizationName: storeName,
        warehouseCode: 'WH-01',
        defaultMinStock: 5,
        lowStockAlertPercent: 20,
        updatedBy: owner.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 3. Activate customer account as STORE_ADMIN of the new organizationId
      if (userSnap.exists()) {
        tx.update(userRef, {
          displayName: adminName,
          mobile,
          role: 'STORE_ADMIN',
          organizationId: resolvedOrgId,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(userRef, {
          uid: request.uid,
          email: adminEmail,
          displayName: adminName,
          mobile,
          role: 'STORE_ADMIN',
          organizationId: resolvedOrgId,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          language: 'en',
          theme: 'system',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // 4. Mark Store Registration APPROVED (terminal state locked in Firestore rules)
      tx.update(regRef, {
        status: 'APPROVED',
        organizationId: resolvedOrgId,
        reviewedByUid: owner.uid,
        reviewedByName: owner.displayName.slice(0, 120),
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });

      // 5. Append immutable platform audit entry
      tx.set(auditRef, {
        action: 'STORE_APPROVED',
        entityType: 'organization',
        entityId: resolvedOrgId,
        targetOrgId: resolvedOrgId,
        summary: `Approved store "${storeName}" (${adminEmail}) with orgId ${resolvedOrgId}`.slice(
          0,
          300
        ),
        actorUid: owner.uid,
        actorName: owner.displayName.slice(0, 120),
        actorRole: 'PLATFORM_OWNER',
        createdAt: serverTimestamp(),
      });
    });

    return { organizationId: resolvedOrgId };
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `storeRegistrations/${request.uid}`);
  }
}

/**
 * PLATFORM_OWNER-only rejection of a PENDING store registration request.
 */
export async function rejectStoreRegistration(
  owner: UserProfile,
  request: StoreRegistrationRequest,
  rejectionReason = ''
): Promise<void> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can reject stores.');
  }

  const cleanedReason = rejectionReason.trim().slice(0, 300);
  const auditId = makeIdempotencyKey('paudit');
  const regRef = doc(db, 'storeRegistrations', request.uid);
  const userRef = doc(db, 'users', request.uid);
  const auditRef = doc(db, 'platformAuditLogs', auditId);

  try {
    await runTransaction(db, async (tx) => {
      const [regSnap, userSnap] = await Promise.all([tx.get(regRef), tx.get(userRef)]);
      if (!regSnap.exists()) {
        throw new BusinessRuleError('INVALID_INPUT', 'Registration request not found.');
      }
      if (regSnap.data().status === 'APPROVED') {
        throw new BusinessRuleError(
          'INVALID_INPUT',
          'Cannot reject an already approved store. Suspend the store instead.'
        );
      }

      tx.update(regRef, {
        status: 'REJECTED',
        organizationId: '',
        reviewedByUid: owner.uid,
        reviewedByName: owner.displayName.slice(0, 120),
        rejectionReason: cleanedReason,
        updatedAt: serverTimestamp(),
      });

      if (userSnap.exists()) {
        tx.update(userRef, {
          active: false,
          accountStatus: 'REJECTED',
          approvalStatus: 'rejected',
          organizationId: '',
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(auditRef, {
        action: 'STORE_REJECTED',
        entityType: 'storeRegistration',
        entityId: request.uid,
        targetOrgId: '',
        summary: `Rejected store registration "${request.storeName}" (${request.email})${cleanedReason ? `: ${cleanedReason}` : ''}`.slice(
          0,
          300
        ),
        actorUid: owner.uid,
        actorName: owner.displayName.slice(0, 120),
        actorRole: 'PLATFORM_OWNER',
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof BusinessRuleError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `storeRegistrations/${request.uid}`);
  }
}

/**
 * PLATFORM_OWNER-only Suspend / Reactivate control for a customer store.
 * Suspending immediately blocks every member of that store at Firestore Rules level.
 */
export async function setOrganizationStatus(
  owner: UserProfile,
  org: Organization,
  nextStatus: StoreStatus
): Promise<void> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can change store status.');
  }
  if (org.isOwnerStore || org.organizationId === OWNER_ORGANIZATION_ID) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Cannot suspend the Platform Owner master store.'
    );
  }

  const orgRef = doc(db, 'organizations', org.organizationId);
  const auditId = makeIdempotencyKey('paudit');
  const auditRef = doc(db, 'platformAuditLogs', auditId);

  try {
    const batch = writeBatch(db);
    batch.update(orgRef, {
      status: nextStatus,
      ...(nextStatus === 'SUSPENDED'
        ? { supportAccessGranted: false, supportAccessExpiresAt: null }
        : {}),
      updatedAt: serverTimestamp(),
    });
    batch.set(auditRef, {
      action: nextStatus === 'SUSPENDED' ? 'STORE_SUSPENDED' : 'STORE_REACTIVATED',
      entityType: 'organization',
      entityId: org.organizationId,
      targetOrgId: org.organizationId,
      summary: `${nextStatus === 'SUSPENDED' ? 'Suspended' : 'Reactivated'} store "${org.storeName}" (${org.organizationId})`.slice(
        0,
        300
      ),
      actorUid: owner.uid,
      actorName: owner.displayName.slice(0, 120),
      actorRole: 'PLATFORM_OWNER',
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `organizations/${org.organizationId}`);
  }
}

/**
 * Allows a customer's own STORE_ADMIN to explicitly grant or revoke temporary,
 * audited read-only support access for the Platform Owner (disabled by default).
 */
export async function setStoreSupportAccess(
  storeAdmin: UserProfile,
  org: Organization,
  grant: boolean,
  durationMinutes = 60
): Promise<void> {
  if (
    storeAdmin.role !== 'STORE_ADMIN' &&
    storeAdmin.role !== 'PLATFORM_OWNER'
  ) {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  if (storeAdmin.organizationId !== org.organizationId) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'You can only configure support access for your own store.'
    );
  }

  const expiresAt = grant
    ? Timestamp.fromMillis(Date.now() + Math.max(15, Math.min(240, durationMinutes)) * 60_000)
    : null;
  const orgRef = doc(db, 'organizations', org.organizationId);

  try {
    await updateDoc(orgRef, {
      supportAccessGranted: grant,
      supportAccessExpiresAt: expiresAt,
      updatedAt: serverTimestamp(),
    });

    const summary = grant
      ? `Store Admin granted temporary ${durationMinutes}-minute read-only support access for "${org.storeName}"`
      : `Store Admin revoked support access for "${org.storeName}"`;

    await Promise.all([
      writePlatformAuditLog(
        storeAdmin,
        grant ? 'SUPPORT_ACCESS_GRANTED' : 'SUPPORT_ACCESS_REVOKED',
        'organization',
        org.organizationId,
        org.organizationId,
        summary
      ),
      writeAuditLog(
        storeAdmin,
        grant ? 'SUPPORT_ACCESS_GRANTED' : 'SUPPORT_ACCESS_REVOKED',
        'organization',
        org.organizationId,
        summary
      ),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `organizations/${org.organizationId}`);
  }
}

/**
 * Safe, idempotent, non-destructive migration & integrity verification for the
 * Platform Owner's own existing store (`rackstock-main`).
 *
 * - Creates `/organizations/rackstock-main` if missing (`isOwnerStore: true, status: ACTIVE`).
 * - Upgrades legacy staff profiles (`admin` / `store_executive` / `normal_user` without
 *   an `organizationId`) into `rackstock-main` with canonical roles (`STORE_ADMIN` /
 *   `STORE_MANAGER` / `STORE_STAFF`) without touching pending/rejected registrations.
 * - Never alters any stock balances, racks, parts, movements, or vehicle register rows.
 */
export async function ensureOwnerOrganizationAndMigrate(
  owner: UserProfile,
  existingStoreName?: string
): Promise<OwnerMigrationReport> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can run owner migration.');
  }

  const ownerOrgRef = doc(db, 'organizations', OWNER_ORGANIZATION_ID);
  let ownerOrgCreated = false;
  let migratedUsersCount = 0;

  try {
    const ownerOrgSnap = await getDoc(ownerOrgRef);
    if (!ownerOrgSnap.exists()) {
      await setDoc(ownerOrgRef, {
        organizationId: OWNER_ORGANIZATION_ID,
        storeName: (existingStoreName?.trim() || 'RackStock Main Store').slice(0, 120),
        adminUid: owner.uid,
        adminName: owner.displayName.slice(0, 120),
        adminEmail: owner.email.slice(0, 200),
        mobile: (owner.mobile ?? '').slice(0, 30),
        address: 'Primary Owner Warehouse',
        status: 'ACTIVE',
        isOwnerStore: true,
        supportAccessGranted: false,
        supportAccessExpiresAt: null,
        approvedByUid: owner.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      ownerOrgCreated = true;
    }

    // Migrate legacy user profiles belonging to the owner's original workspace
    const usersSnap = await getDocs(collection(db, 'users'));
    let batch = writeBatch(db);
    let batchOps = 0;

    for (const d of usersSnap.docs) {
      const data = d.data();
      const rawRole = String(data.role ?? '');
      const rawOrgId = String(data.organizationId ?? '').trim();
      const rawApproval = String(data.approvalStatus ?? '');
      const email = String(data.email ?? '');
      const isPendingOrRejected = rawApproval === 'pending' || rawApproval === 'rejected';

      // Skip accounts that already belong to a customer store or are pending/rejected customer applicants
      if (rawOrgId && rawOrgId !== OWNER_ORGANIZATION_ID) continue;
      if (!rawOrgId && isPendingOrRejected && !isPlatformOwnerEmail(email)) continue;

      const canonicalRole = normalizeUserRole(rawRole, email);
      const isActive = data.active !== false;
      const canonicalAccountStatus = isActive ? 'ACTIVE' : 'DEACTIVATED';
      const needsUpdate =
        rawOrgId !== OWNER_ORGANIZATION_ID ||
        rawRole !== canonicalRole ||
        String(data.accountStatus ?? '') !== canonicalAccountStatus;

      if (needsUpdate) {
        batch.update(d.ref, {
          role: canonicalRole,
          organizationId: OWNER_ORGANIZATION_ID,
          accountStatus: canonicalAccountStatus,
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
        migratedUsersCount += 1;
        batchOps += 1;
        if (batchOps >= 350) {
          await batch.commit();
          batch = writeBatch(db);
          batchOps = 0;
        }
      }
    }

    if (batchOps > 0) {
      await batch.commit();
    }

    // Verify existing owner store inventory counts & total balance checksum (read-only)
    const [partsSnap, racksSnap, balancesSnap, movementsSnap, vehicleSnap] = await Promise.all([
      getDocs(query(collection(db, 'parts'), where('workspaceId', '==', OWNER_ORGANIZATION_ID))),
      getDocs(query(collection(db, 'racks'), where('workspaceId', '==', OWNER_ORGANIZATION_ID))),
      getDocs(
        query(collection(db, 'stockBalances'), where('workspaceId', '==', OWNER_ORGANIZATION_ID))
      ),
      getDocs(
        query(collection(db, 'movements'), where('workspaceId', '==', OWNER_ORGANIZATION_ID))
      ),
      getDocs(
        query(collection(db, 'vehicleRegisters'), where('workspaceId', '==', OWNER_ORGANIZATION_ID))
      ),
    ]);

    const totalUnitsInStock = balancesSnap.docs.reduce(
      (sum, docSnap) => sum + (Number(docSnap.data().currentBalance) || 0),
      0
    );

    const report: OwnerMigrationReport = {
      ownerOrganizationId: OWNER_ORGANIZATION_ID,
      ownerOrgCreated,
      migratedUsersCount,
      verifiedCounts: {
        parts: partsSnap.size,
        racks: racksSnap.size,
        stockBalances: balancesSnap.size,
        totalUnitsInStock,
        movements: movementsSnap.size,
        vehicleRegisters: vehicleSnap.size,
      },
      completedAt: new Date().toISOString(),
    };

    if (ownerOrgCreated || migratedUsersCount > 0) {
      await writePlatformAuditLog(
        owner,
        'OWNER_ORG_MIGRATED',
        'organization',
        OWNER_ORGANIZATION_ID,
        OWNER_ORGANIZATION_ID,
        `Migrated owner org (${migratedUsersCount} user(s)); verified ${partsSnap.size} parts, ${balancesSnap.size} balances (${totalUnitsInStock} units)`
      );
    }

    return report;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `organizations/${OWNER_ORGANIZATION_ID}`);
  }
}

export function mapOrganizationDoc(id: string, data: Record<string, unknown>): Organization {
  return {
    id,
    organizationId: String(data.organizationId ?? id),
    storeName: String(data.storeName ?? ''),
    adminUid: String(data.adminUid ?? ''),
    adminName: String(data.adminName ?? ''),
    adminEmail: String(data.adminEmail ?? ''),
    mobile: String(data.mobile ?? ''),
    address: String(data.address ?? ''),
    status: data.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
    isOwnerStore: Boolean(data.isOwnerStore),
    supportAccessGranted: Boolean(data.supportAccessGranted),
    supportAccessExpiresAt: timestampToIso(data.supportAccessExpiresAt),
    approvedByUid: String(data.approvedByUid ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export function mapStoreRegistrationDoc(
  id: string,
  data: Record<string, unknown>
): StoreRegistrationRequest {
  const rawStatus = String(data.status ?? 'PENDING');
  return {
    id,
    uid: String(data.uid ?? id),
    storeName: String(data.storeName ?? ''),
    adminName: String(data.adminName ?? ''),
    mobile: String(data.mobile ?? ''),
    email: String(data.email ?? ''),
    address: String(data.address ?? ''),
    status:
      rawStatus === 'APPROVED'
        ? 'APPROVED'
        : rawStatus === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING',
    organizationId: String(data.organizationId ?? ''),
    reviewedByUid: String(data.reviewedByUid ?? ''),
    reviewedByName: String(data.reviewedByName ?? ''),
    rejectionReason: String(data.rejectionReason ?? ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export function mapPlatformAuditLogDoc(
  id: string,
  data: Record<string, unknown>
): PlatformAuditLog {
  return {
    id,
    action: String(data.action ?? ''),
    entityType: String(data.entityType ?? ''),
    entityId: String(data.entityId ?? ''),
    targetOrgId: String(data.targetOrgId ?? ''),
    summary: String(data.summary ?? ''),
    actorUid: String(data.actorUid ?? ''),
    actorName: String(data.actorName ?? ''),
    actorRole: normalizeUserRole(data.actorRole),
    createdAt: timestampToIso(data.createdAt),
  };
}
