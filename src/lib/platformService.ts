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
import { d1AuthPost, d1Rpc } from './d1Client.ts';
import { BusinessRuleError, timestampToIso } from './inventoryService.ts';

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
  _actor: UserProfile,
  _action: string,
  _entityType: string,
  _entityId: string,
  _targetOrgId: string,
  _summary: string
): Promise<void> {
  // Server-side RPC handlers write immutable platform audit logs atomically in D1.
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
 * Submits a new customer store registration request in PENDING state via Cloudflare D1 API.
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

  await d1AuthPost('/api/auth/register-store', {
    storeName,
    adminName,
    mobile,
    email,
    address,
    language: input.language,
    theme: input.theme,
  });
}

/**
 * PLATFORM_OWNER-only atomic approval of a PENDING customer store registration.
 */
export async function approveStoreRegistration(
  owner: UserProfile,
  request: StoreRegistrationRequest
): Promise<{ organizationId: string }> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can approve stores.');
  }

  const res = await d1Rpc<{ organizationId: string }>('approveStoreRegistration', {
    uid: request.uid,
    storeName: request.storeName,
    adminName: request.adminName,
    email: request.email,
    mobile: request.mobile,
    address: request.address,
  });
  return { organizationId: res.organizationId };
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

  await d1Rpc('rejectStoreRegistration', {
    uid: request.uid,
    rejectionReason: rejectionReason.trim().slice(0, 300),
  });
}

/**
 * PLATFORM_OWNER-only Suspend / Reactivate control for a customer store.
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

  await d1Rpc('setOrganizationStatus', {
    organizationId: org.organizationId,
    status: nextStatus,
  });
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
  if (storeAdmin.role !== 'STORE_ADMIN' && storeAdmin.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Store Admin permission required.');
  }
  if (storeAdmin.organizationId !== org.organizationId) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'You can only configure support access for your own store.'
    );
  }

  await d1Rpc('setStoreSupportAccess', {
    organizationId: org.organizationId,
    grant: Boolean(grant),
    durationMinutes: Math.max(15, Math.min(240, durationMinutes)),
  });
}

/**
 * Safe, idempotent, non-destructive migration & integrity verification for the
 * Platform Owner's own existing store (`rackstock-main`).
 */
export async function ensureOwnerOrganizationAndMigrate(
  owner: UserProfile,
  existingStoreName?: string
): Promise<OwnerMigrationReport> {
  if (owner.role !== 'PLATFORM_OWNER') {
    throw new BusinessRuleError('INVALID_INPUT', 'Only Platform Owner can run owner migration.');
  }

  return await d1Rpc<OwnerMigrationReport>('ensureOwnerOrganizationAndMigrate', {
    existingStoreName: existingStoreName?.trim() || '',
  });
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
