import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  OWNER_ORGANIZATION_ID,
  deriveAccountStatus,
  isPlatformOwnerEmail,
  normalizeUserRole,
} from '../types/rackstock.ts';
import {
  getSettingsDocId,
  isAdminRole,
  isPlatformOwnerRole,
  isStoreOperatorRole,
  makeBalanceId,
  makeOrgScopedId,
  resolveActorOrgId,
} from './inventoryService.ts';
import { generateOrganizationId } from './platformService.ts';
import type { UserProfile } from '../types/rackstock.ts';

function makeProfile(overrides: Partial<UserProfile>): UserProfile {
  return {
    uid: 'uid_test',
    email: 'staff@store.com',
    displayName: 'Test User',
    role: 'STORE_STAFF',
    organizationId: 'org_demo_1234',
    active: true,
    accountStatus: 'ACTIVE',
    approvalStatus: 'approved',
    language: 'en',
    theme: 'system',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

test('4-role normalization preserves legacy roles and enforces Platform Owner emails', () => {
  assert.equal(normalizeUserRole('admin', 'arvindrasolanki4915@gmail.com'), 'PLATFORM_OWNER');
  assert.equal(normalizeUserRole('normal_user', 'arvindsolanki7746@gmail.com'), 'PLATFORM_OWNER');
  assert.equal(isPlatformOwnerEmail('arvindrasolanki4915@gmail.com'), true);
  assert.equal(isPlatformOwnerEmail('attacker@example.com'), false);

  assert.equal(normalizeUserRole('admin', 'store@example.com'), 'STORE_ADMIN');
  assert.equal(normalizeUserRole('store_executive', 'mgr@example.com'), 'STORE_MANAGER');
  assert.equal(normalizeUserRole('normal_user', 'staff@example.com'), 'STORE_STAFF');

  assert.equal(normalizeUserRole('STORE_ADMIN', 'a@b.com'), 'STORE_ADMIN');
  assert.equal(normalizeUserRole('STORE_MANAGER', 'a@b.com'), 'STORE_MANAGER');
  assert.equal(normalizeUserRole('STORE_STAFF', 'a@b.com'), 'STORE_STAFF');
  assert.equal(normalizeUserRole('unknown_role', 'a@b.com'), 'STORE_STAFF');
});

test('Role capability helpers strictly enforce 4-role boundaries', () => {
  assert.equal(isPlatformOwnerRole('PLATFORM_OWNER'), true);
  assert.equal(isPlatformOwnerRole('STORE_ADMIN'), false);
  assert.equal(isPlatformOwnerRole('STORE_MANAGER'), false);
  assert.equal(isPlatformOwnerRole('STORE_STAFF'), false);

  assert.equal(isAdminRole('PLATFORM_OWNER'), true);
  assert.equal(isAdminRole('STORE_ADMIN'), true);
  assert.equal(isAdminRole('STORE_MANAGER'), false);
  assert.equal(isAdminRole('STORE_STAFF'), false);

  assert.equal(isStoreOperatorRole('PLATFORM_OWNER'), true);
  assert.equal(isStoreOperatorRole('STORE_ADMIN'), true);
  assert.equal(isStoreOperatorRole('STORE_MANAGER'), true);
  assert.equal(isStoreOperatorRole('STORE_STAFF'), false);
});

test('deriveAccountStatus handles pending, rejected, suspended, deactivated, and active states', () => {
  assert.equal(deriveAccountStatus('SUSPENDED', false, 'approved'), 'SUSPENDED');
  assert.equal(deriveAccountStatus('', false, 'pending'), 'PENDING');
  assert.equal(deriveAccountStatus('', false, 'rejected'), 'REJECTED');
  assert.equal(deriveAccountStatus('', false, 'approved'), 'DEACTIVATED');
  assert.equal(deriveAccountStatus('', true, 'approved'), 'ACTIVE');
});

test('generateOrganizationId produces valid unique URL-safe org IDs', () => {
  const idA = generateOrganizationId('Sharma Tata Spares Pvt Ltd');
  const idB = generateOrganizationId('Sharma Tata Spares Pvt Ltd');
  assert.notEqual(idA, idB);
  assert.match(idA, /^org_[a-z0-9]+_[a-z0-9]+$/);
  assert.ok(idA.length >= 8 && idA.length <= 28);
});

test('makeOrgScopedId preserves legacy IDs for owner store and isolates identical parts/racks across stores', () => {
  // Legacy owner store keeps exact existing IDs so 0 existing documents break
  assert.equal(
    makeOrgScopedId(OWNER_ORGANIZATION_ID, 'part', '571009770112'),
    'part_571009770112'
  );
  assert.equal(makeOrgScopedId(OWNER_ORGANIZATION_ID, 'rack', 'A1'), 'rack_A1');

  // Customer Store A and Customer Store B get completely isolated IDs for the same Part Number & Rack
  const partStoreA = makeOrgScopedId('org_alpha_1111', 'part', '571009770112');
  const partStoreB = makeOrgScopedId('org_beta_2222', 'part', '571009770112');
  const rackStoreA = makeOrgScopedId('org_alpha_1111', 'rack', 'A1');
  const rackStoreB = makeOrgScopedId('org_beta_2222', 'rack', 'A1');

  assert.notEqual(partStoreA, partStoreB);
  assert.notEqual(partStoreA, 'part_571009770112');
  assert.notEqual(rackStoreA, rackStoreB);
  assert.notEqual(rackStoreA, 'rack_A1');

  // Balance IDs stay safely within 120 chars
  const balA = makeBalanceId(partStoreA, rackStoreA);
  const balB = makeBalanceId(partStoreB, rackStoreB);
  assert.notEqual(balA, balB);
  assert.ok(balA.length <= 120);
  assert.ok(balB.length <= 120);
});

test('getSettingsDocId preserves legacy general doc for owner and isolates customer stores', () => {
  assert.equal(getSettingsDocId(OWNER_ORGANIZATION_ID), 'general');
  assert.equal(getSettingsDocId('org_sharma_99ab'), 'org_sharma_99ab');
});

test('resolveActorOrgId blocks unassigned users and defaults Platform Owner to rackstock-main', () => {
  const owner = makeProfile({ role: 'PLATFORM_OWNER', organizationId: '' });
  assert.equal(resolveActorOrgId(owner), OWNER_ORGANIZATION_ID);

  const storeAdmin = makeProfile({ role: 'STORE_ADMIN', organizationId: 'org_acme_1234' });
  assert.equal(resolveActorOrgId(storeAdmin), 'org_acme_1234');

  const pendingUser = makeProfile({ role: 'STORE_STAFF', organizationId: '', active: false });
  assert.throws(() => resolveActorOrgId(pendingUser), /not assigned to an active store/i);
});

test('firestore.rules enforces multi-tenant isolation, suspension gate, and customer privacy invariants', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  // Default deny catch-all
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);

  // Server-derived organizationId helper
  assert.match(rules, /function callerOrgId\(\)/);

  // Master organization ACTIVE status gate
  assert.match(rules, /function isOrgActive\(orgId\)/);
  assert.match(rules, /get\(orgDocPath\(orgId\)\)\.data\.status == 'ACTIVE'/);

  // Explicit opt-in temporary read-only support access for Platform Owner
  assert.match(rules, /function hasAuthorizedSupportAccess\(orgId\)/);
  assert.match(rules, /supportAccessGranted == true/);
  assert.match(rules, /supportAccessExpiresAt > request\.time/);

  // Self-registration cannot self-assign PLATFORM_OWNER or STORE_ADMIN or active: true
  assert.match(rules, /incoming\(\)\.role == 'STORE_STAFF'/);
  assert.match(rules, /incoming\(\)\.active == false/);
  assert.match(rules, /incoming\(\)\.accountStatus == 'PENDING'/);

  // Store registrations cannot be modified after approval and cannot be deleted
  assert.match(rules, /existing\(\)\.status != 'APPROVED'/);

  // Platform audit logs are strictly append-only
  assert.match(
    rules,
    /match \/platformAuditLogs\/\{logId\}[\s\S]*allow update: if false;\s*allow delete: if false;/
  );

  // Customer inventory collections never grant unconditional isPlatformOwner() read access
  for (const col of [
    'parts',
    'racks',
    'stockBalances',
    'movements',
    'auditLogs',
    'vehicleRegisters',
    'estimates',
    'lubricantDrums',
  ]) {
    const sectionMatch = rules.match(new RegExp(`match \\/${col}\\/\\{[^}]+\\}[\\s\\S]*?\\n    \\}`));
    assert.ok(sectionMatch, `Missing rules block for /${col}`);
    assert.doesNotMatch(
      sectionMatch[0],
      /allow (get|list):[\s\S]*?isPlatformOwner\(\)/,
      `/${col} must not grant unconditional Platform Owner read access`
    );
    assert.match(
      sectionMatch[0],
      /hasAuthorizedSupportAccess/,
      `/${col} must gate Platform Owner support reads via hasAuthorizedSupportAccess`
    );
    assert.match(
      sectionMatch[0],
      /allow get:[\s\S]*?resource\s*==\s*null/,
      `/${col} allow get must guard resource == null for transaction existence checks`
    );
  }
});
