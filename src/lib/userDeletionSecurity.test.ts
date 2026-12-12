import assert from 'node:assert/strict';
import test from 'node:test';
import {
  executeServerUserDeletion,
  type DecodedCallerToken,
  type DeleteUserAdminDeps,
  type ServerAuthUserRecord,
  type ServerOrganizationRecord,
  type ServerUserProfileRecord,
} from '../../functions/src/deleteUserHandler.ts';
import { deleteUserAccount } from './inventoryService.ts';
import type { UserProfile } from '../types/rackstock.ts';

function makeClientUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'user_default',
    email: 'user@example.com',
    displayName: 'Test User',
    role: 'STORE_STAFF',
    organizationId: 'org_store_a',
    active: true,
    accountStatus: 'ACTIVE',
    approvalStatus: 'approved',
    language: 'en',
    theme: 'light',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function createHarness() {
  const tokens = new Map<string, DecodedCallerToken>([
    ['tok_owner', { uid: 'owner_1', email: 'arvindrasolanki4915@gmail.com', email_verified: true }],
    ['tok_admin_a', { uid: 'admin_a', email: 'admin.a@example.com', email_verified: true }],
    ['tok_manager_a', { uid: 'manager_a', email: 'mgr.a@example.com', email_verified: true }],
    ['tok_staff_a', { uid: 'staff_a', email: 'staff.a@example.com', email_verified: true }],
    ['tok_admin_b', { uid: 'admin_b', email: 'admin.b@example.com', email_verified: true }],
    ['tok_inactive', { uid: 'inactive_a', email: 'inactive.a@example.com', email_verified: true }],
    ['tok_unverified_owner', { uid: 'spoof_uid', email: 'arvindrasolanki4915@gmail.com', email_verified: false }],
  ]);

  const orgs = new Map<string, ServerOrganizationRecord>([
    ['rackstock-main', { organizationId: 'rackstock-main', storeName: 'Main Store', status: 'ACTIVE' }],
    ['org_store_a', { organizationId: 'org_store_a', storeName: 'Alpha Motors', status: 'ACTIVE' }],
    ['org_store_b', { organizationId: 'org_store_b', storeName: 'Beta Motors', status: 'ACTIVE' }],
    ['org_suspended', { organizationId: 'org_suspended', storeName: 'Suspended Store', status: 'SUSPENDED' }],
  ]);

  const profiles = new Map<string, ServerUserProfileRecord>([
    ['owner_1', { uid: 'owner_1', email: 'arvindrasolanki4915@gmail.com', displayName: 'Platform Owner', role: 'PLATFORM_OWNER', organizationId: 'rackstock-main', active: true, accountStatus: 'ACTIVE' }],
    ['admin_a', { uid: 'admin_a', email: 'admin.a@example.com', displayName: 'Admin A', role: 'STORE_ADMIN', organizationId: 'org_store_a', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['admin_a2', { uid: 'admin_a2', email: 'admin.a2@example.com', displayName: 'Admin A2', role: 'STORE_ADMIN', organizationId: 'org_store_a', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['manager_a', { uid: 'manager_a', email: 'mgr.a@example.com', displayName: 'Manager A', role: 'STORE_MANAGER', organizationId: 'org_store_a', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['staff_a', { uid: 'staff_a', email: 'staff.a@example.com', displayName: 'Staff A', role: 'STORE_STAFF', organizationId: 'org_store_a', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['admin_b', { uid: 'admin_b', email: 'admin.b@example.com', displayName: 'Admin B', role: 'STORE_ADMIN', organizationId: 'org_store_b', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['staff_b', { uid: 'staff_b', email: 'staff.b@example.com', displayName: 'Staff B', role: 'STORE_STAFF', organizationId: 'org_store_b', active: true, accountStatus: 'ACTIVE', approvalStatus: 'approved' }],
    ['inactive_a', { uid: 'inactive_a', email: 'inactive.a@example.com', displayName: 'Inactive Admin', role: 'STORE_ADMIN', organizationId: 'org_store_a', active: false, accountStatus: 'DEACTIVATED' }],
    ['admin_susp', { uid: 'admin_susp', email: 'susp@example.com', displayName: 'Suspended Store Admin', role: 'STORE_ADMIN', organizationId: 'org_suspended', active: true, accountStatus: 'ACTIVE' }],
  ]);

  const authUsers = new Map<string, ServerAuthUserRecord>([
    ['owner_1', { uid: 'owner_1', email: 'arvindrasolanki4915@gmail.com', disabled: false }],
    ['admin_a', { uid: 'admin_a', email: 'admin.a@example.com', disabled: false }],
    ['admin_a2', { uid: 'admin_a2', email: 'admin.a2@example.com', disabled: false }],
    ['manager_a', { uid: 'manager_a', email: 'mgr.a@example.com', disabled: false }],
    ['staff_a', { uid: 'staff_a', email: 'staff.a@example.com', disabled: false }],
    ['staff_b', { uid: 'staff_b', email: 'staff.b@example.com', disabled: false }],
  ]);

  const auditEntries: Array<Record<string, unknown>> = [];
  const behavior = {
    failDisable: false,
    failDeleteAuth: false,
    failDeleteProfile: false,
  };

  const deps: DeleteUserAdminDeps = {
    verifyIdToken: async (tok) => {
      const decoded = tokens.get(tok);
      if (!decoded) throw new Error('auth/id-token-revoked');
      return decoded;
    },
    getUserProfileDoc: async (uid) => profiles.get(uid) ?? null,
    getOrganizationDoc: async (orgId) => orgs.get(orgId) ?? null,
    getAuthUser: async (uid) => authUsers.get(uid) ?? null,
    disableAuthUserAndRevokeTokens: async (uid) => {
      if (behavior.failDisable) throw new Error('transient disable error');
      const existing = authUsers.get(uid);
      if (!existing) return { alreadyMissing: true };
      authUsers.set(uid, { ...existing, disabled: true });
      return { alreadyMissing: false };
    },
    deleteAuthUser: async (uid) => {
      if (behavior.failDeleteAuth) throw new Error('transient auth delete error');
      if (!authUsers.has(uid)) return { alreadyMissing: true };
      authUsers.delete(uid);
      return { alreadyMissing: false };
    },
    deleteUserProfileDoc: async (uid) => {
      if (behavior.failDeleteProfile) throw new Error('transient firestore delete error');
      profiles.delete(uid);
    },
    writeAuditLog: async (entry) => {
      auditEntries.push(entry);
    },
  };

  return { deps, tokens, orgs, profiles, authUsers, auditEntries, behavior };
}

test('Server user deletion rejects unauthenticated, revoked, non-POST, and unauthorized role requests', async () => {
  const { deps, profiles, authUsers } = createHarness();

  const getRes = await executeServerUserDeletion({ method: 'GET', body: { targetUid: 'staff_a' } }, deps);
  assert.equal(getRes.status, 405);

  const noAuth = await executeServerUserDeletion({ method: 'POST', body: { targetUid: 'staff_a' } }, deps);
  assert.equal(noAuth.status, 401);

  const badTok = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer revoked_or_bad', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(badTok.status, 401);

  // Unverified bootstrap email without matching provisioned UID must NOT gain Platform Owner privilege
  const unverifiedOwner = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_unverified_owner', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(unverifiedOwner.status, 403);

  // STORE_MANAGER and STORE_STAFF denied
  const mgrRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_manager_a', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(mgrRes.status, 403);

  const staffRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_staff_a', body: { targetUid: 'manager_a' } },
    deps
  );
  assert.equal(staffRes.status, 403);

  // Inactive STORE_ADMIN denied
  const inactiveRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_inactive', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(inactiveRes.status, 403);

  assert.equal(profiles.has('staff_a'), true);
  assert.equal(authUsers.has('staff_a'), true);
});

test('Server user deletion enforces self-deletion, Platform Owner, peer STORE_ADMIN, and cross-store isolation', async () => {
  const { deps, tokens, profiles, authUsers } = createHarness();

  // Self deletion blocked
  const selfRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'admin_a' } },
    deps
  );
  assert.equal(selfRes.status, 400);
  assert.equal(selfRes.payload.code, 'SELF_DELETION_FORBIDDEN');

  // Platform Owner deletion blocked (both by target role & provisioned UID)
  const ownerRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'owner_1' } },
    deps
  );
  assert.equal(ownerRes.status, 403);
  assert.equal(ownerRes.payload.code, 'PLATFORM_OWNER_PROTECTED');

  const provisionedOwnerRes = await executeServerUserDeletion(
    {
      method: 'POST',
      authorizationHeader: 'Bearer tok_owner',
      body: { targetUid: 'yad72F0KCCUY0RFhbDlSAbo10In2' },
    },
    deps
  );
  assert.equal(provisionedOwnerRes.status, 403);

  // STORE_ADMIN cannot delete another STORE_ADMIN inside own store
  const peerAdminRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'admin_a2' } },
    deps
  );
  assert.equal(peerAdminRes.status, 403);
  assert.equal(peerAdminRes.payload.code, 'TARGET_ROLE_FORBIDDEN');

  // Cross-store STORE_ADMIN cannot delete staff of another store
  const crossStoreRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'staff_b' } },
    deps
  );
  assert.equal(crossStoreRes.status, 403);
  assert.equal(crossStoreRes.payload.code, 'CROSS_STORE_DELETION_FORBIDDEN');

  // Suspended store admin denied
  tokens.set('tok_susp', { uid: 'admin_susp', email: 'susp@example.com', email_verified: true });
  const suspRes = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_susp', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(suspRes.status, 403);

  assert.equal(profiles.has('staff_b'), true);
  assert.equal(authUsers.has('staff_b'), true);
});

test('Server user deletion removes both Auth and Firestore cleanly for authorized Store Admin and safely recovers from partial failures on retry', async () => {
  const { deps, profiles, authUsers, auditEntries, behavior } = createHarness();

  // Failure during Auth delete -> Auth MUST already be disabled, Firestore profile preserved for retry
  behavior.failDeleteAuth = true;
  const failAuthStep = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(failAuthStep.status, 503);
  assert.equal(failAuthStep.payload.ok, false);
  assert.equal(failAuthStep.payload.authDisabled, true);
  assert.equal(failAuthStep.payload.authDeleted, false);
  assert.equal(failAuthStep.payload.retryable, true);
  assert.equal(authUsers.get('staff_a')?.disabled, true);
  assert.equal(profiles.has('staff_a'), true);

  // Next retry succeeds Auth delete, fails Firestore delete -> Auth is gone, retry stays safe
  behavior.failDeleteAuth = false;
  behavior.failDeleteProfile = true;
  const failFirestoreStep = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(failFirestoreStep.status, 503);
  assert.equal(failFirestoreStep.payload.authDeleted, true);
  assert.equal(failFirestoreStep.payload.firestoreDeleted, false);
  assert.equal(authUsers.has('staff_a'), false);
  assert.equal(profiles.has('staff_a'), true);

  // Final idempotent retry sees missing Auth user cleanly and finishes removing Firestore profile + audit log
  behavior.failDeleteProfile = false;
  const finalRetry = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(finalRetry.status, 200);
  assert.equal(finalRetry.payload.ok, true);
  assert.equal(finalRetry.payload.authDeleted, true);
  assert.equal(finalRetry.payload.firestoreDeleted, true);
  assert.equal(authUsers.has('staff_a'), false);
  assert.equal(profiles.has('staff_a'), false);
  assert.equal(auditEntries.length, 1);

  // Repeating after complete deletion returns 404 safely
  const alreadyGone = await executeServerUserDeletion(
    { method: 'POST', authorizationHeader: 'Bearer tok_admin_a', body: { targetUid: 'staff_a' } },
    deps
  );
  assert.equal(alreadyGone.status, 404);
});

test('Client deleteUserAccount calls configured server endpoint with Bearer token and blocks unauthorized scopes before network call', async () => {
  const adminA = makeClientUser({ uid: 'admin_a', role: 'STORE_ADMIN', organizationId: 'org_store_a' });
  const staffA = makeClientUser({ uid: 'staff_a', role: 'STORE_STAFF', organizationId: 'org_store_a' });
  const staffB = makeClientUser({ uid: 'staff_b', role: 'STORE_STAFF', organizationId: 'org_store_b' });

  let fetchCount = 0;
  await assert.rejects(
    () =>
      deleteUserAccount(adminA, staffB, {
        endpointUrl: 'https://asia-south1-instant-badge-94cnq.cloudfunctions.net/deleteStoreUser',
        getIdToken: async () => 'tok_admin_a',
        fetchFn: (async () => {
          fetchCount += 1;
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      }),
    /own store/i
  );
  assert.equal(fetchCount, 0);

  const okRes = await deleteUserAccount(adminA, staffA, {
    endpointUrl: 'https://asia-south1-instant-badge-94cnq.cloudfunctions.net/deleteStoreUser',
    getIdToken: async () => 'tok_admin_a',
    fetchFn: (async (_url, init) => {
      fetchCount += 1;
      assert.equal(
        (init?.headers as Record<string, string>)?.Authorization,
        'Bearer tok_admin_a'
      );
      return new Response(
        JSON.stringify({ ok: true, authDeleted: true, firestoreDeleted: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  assert.equal(fetchCount, 1);
  assert.deepEqual(okRes, { authRemovalRequired: false, serverManaged: true });
});
