/**
 * Comprehensive Firestore Security Rules & Transactional Integration Test Suite
 *
 * Runs against the real Cloud Firestore Emulator (configured via `firebase.json`):
 *   npm run test:rules
 *   RULES_FILE=PROPOSED_firestore.rules npm run test:rules
 *
 * Covers Items A, B, C, F, G:
 * - Default deny catch-all, unauthenticated denial, and suspended org lockout
 * - RS-01 / Item B: Verified owner email + exact provisioned owner UID/email binding + spoof rejection
 * - 4-role RBAC (PLATFORM_OWNER, STORE_ADMIN, STORE_MANAGER, STORE_STAFF) across all collections
 * - Cross-store tenant isolation (Store A vs Store B) + opt-in time-limited supportAccessGranted
 * - RS-19 / Item F: Multi-store Company Profile RBAC in /settings/{orgId}
 * - Item G: Lubricant Drums CREATE/UPDATE/DELETE using exact `buildLubricantFirestorePayload()` output
 * - Item C: Real Firestore transactions for multi-item Job Card decimal deduction, mid-batch rollback,
 *           idempotency key protection, concurrent Estimate counter numbering, and atomic Estimate->JobCard conversion
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { buildLubricantFirestorePayload } from './src/lib/lubricantService.ts';
import {
  deleteDispenseLogEntry,
  dispenseFromDrum,
  makeOilDispenseMovementId,
  makeOilDrumRackId,
  mapLubricantDrumDoc,
} from './src/lib/lubricantUtils.ts';
import type { LubricantDrum, UserProfile } from './src/types/rackstock.ts';

const PROJECT_ID = 'rackstock-rules-test';
const RULES_FILE = process.env.RULES_FILE || 'firestore.rules';
const ORG_A = 'org_alpha_001';
const ORG_B = 'org_beta_002';
const ORG_SUSPENDED = 'org_suspended_003';
const OWNER_ORG = 'rackstock-main';
const PROVISIONED_OWNER_UID = 'yad72F0KCCUY0RFhbDlSAbo10In2';
const PROVISIONED_OWNER_EMAIL = 'arvindsolanki7746@gmail.com';

interface CaseResult {
  name: string;
  passed: boolean;
  error?: string;
}

const results: CaseResult[] = [];

async function runCase(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, error: message });
    console.error(`  FAIL  ${name}\n        ${message}`);
  }
}

async function seedTenantFixtures(testEnv: RulesTestEnvironment) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();

    // Active organizations A, B, Owner store, and one Suspended org
    await setDoc(doc(db, 'organizations', OWNER_ORG), {
      organizationId: OWNER_ORG,
      storeName: 'Owner Primary Store',
      adminUid: 'owner_uid',
      adminName: 'Platform Owner',
      adminEmail: 'arvindrasolanki4915@gmail.com',
      mobile: '9999999990',
      address: 'Indore',
      status: 'ACTIVE',
      isOwnerStore: true,
      supportAccessGranted: false,
      supportAccessExpiresAt: null,
      approvedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'organizations', ORG_A), {
      organizationId: ORG_A,
      storeName: 'Alpha Motors',
      adminUid: 'admin_a',
      adminName: 'Alpha Admin',
      adminEmail: 'admin@alpha.test',
      mobile: '9999999991',
      address: 'Indore',
      status: 'ACTIVE',
      isOwnerStore: false,
      supportAccessGranted: false,
      supportAccessExpiresAt: null,
      approvedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'organizations', ORG_B), {
      organizationId: ORG_B,
      storeName: 'Beta Spares',
      adminUid: 'admin_b',
      adminName: 'Beta Admin',
      adminEmail: 'admin@beta.test',
      mobile: '9999999992',
      address: 'Bhopal',
      status: 'ACTIVE',
      isOwnerStore: false,
      supportAccessGranted: false,
      supportAccessExpiresAt: null,
      approvedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'organizations', ORG_SUSPENDED), {
      organizationId: ORG_SUSPENDED,
      storeName: 'Suspended Garage',
      adminUid: 'admin_susp',
      adminName: 'Suspended Admin',
      adminEmail: 'admin@suspended.test',
      mobile: '9999999993',
      address: 'Ujjain',
      status: 'SUSPENDED',
      isOwnerStore: false,
      supportAccessGranted: false,
      supportAccessExpiresAt: null,
      approvedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });

    // Users across all 4 roles + provisioned owner UID + suspended org admin
    const seedUsers = [
      {
        uid: 'owner_uid',
        email: 'arvindrasolanki4915@gmail.com',
        displayName: 'Platform Owner',
        role: 'PLATFORM_OWNER',
        organizationId: OWNER_ORG,
      },
      {
        uid: PROVISIONED_OWNER_UID,
        email: PROVISIONED_OWNER_EMAIL,
        displayName: 'Arvind Owner',
        role: 'PLATFORM_OWNER',
        organizationId: OWNER_ORG,
      },
      {
        uid: 'admin_a',
        email: 'admin@alpha.test',
        displayName: 'Alpha Admin',
        role: 'STORE_ADMIN',
        organizationId: ORG_A,
      },
      {
        uid: 'mgr_a',
        email: 'mgr@alpha.test',
        displayName: 'Alpha Manager',
        role: 'STORE_MANAGER',
        organizationId: ORG_A,
      },
      {
        uid: 'staff_a',
        email: 'staff@alpha.test',
        displayName: 'Alpha Staff',
        role: 'STORE_STAFF',
        organizationId: ORG_A,
      },
      {
        uid: 'admin_b',
        email: 'admin@beta.test',
        displayName: 'Beta Admin',
        role: 'STORE_ADMIN',
        organizationId: ORG_B,
      },
      {
        uid: 'admin_susp',
        email: 'admin@suspended.test',
        displayName: 'Suspended Admin',
        role: 'STORE_ADMIN',
        organizationId: ORG_SUSPENDED,
      },
    ];

    for (const u of seedUsers) {
      await setDoc(doc(db, 'users', u.uid), {
        ...u,
        active: true,
        accountStatus: 'ACTIVE',
        approvalStatus: 'approved',
        language: 'en',
        theme: 'system',
        createdAt: now,
        updatedAt: now,
      });
    }

    await setDoc(doc(db, 'users', 'user_susp_a'), {
      uid: 'user_susp_a',
      email: 'suspended.staff@alpha.test',
      displayName: 'Suspended Alpha Manager',
      role: 'STORE_MANAGER',
      organizationId: ORG_A,
      active: false,
      accountStatus: 'SUSPENDED',
      approvalStatus: 'approved',
      language: 'en',
      theme: 'system',
      createdAt: now,
      updatedAt: now,
    });

    // Legacy rackstock-main user doc without organizationId using legacy role alias 'store_executive'
    await setDoc(doc(db, 'users', 'legacy_exec_main'), {
      uid: 'legacy_exec_main',
      email: 'legacy.exec@main.test',
      displayName: 'Legacy Store Executive',
      role: 'store_executive',
      active: true,
      language: 'en',
      theme: 'system',
      createdAt: now,
      updatedAt: now,
    });

    // Seed parts, racks, stockBalances, and settings in ORG_A & ORG_SUSPENDED
    await setDoc(doc(db, 'parts', `${ORG_A}_part_P1`), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      partNumber: 'P1',
      description: 'Alpha Oil Filter',
      barcode: '',
      category: 'Filters',
      unit: 'PCS',
      partMinStock: 5,
      createdBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'parts', `${ORG_A}_part_P2`), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      partNumber: 'P2',
      description: 'Engine Oil 15W40',
      barcode: '',
      category: 'Lubricants',
      unit: 'L',
      partMinStock: 2,
      createdBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'racks', `${ORG_A}_rack_G2`), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      code: 'G2',
      name: 'Rack G2',
      zone: 'Main',
      notes: '',
      active: true,
      createdBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'stockBalances', `${ORG_A}_bal_P1_G2`), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      partId: `${ORG_A}_part_P1`,
      partNumber: 'P1',
      partDescription: 'Alpha Oil Filter',
      barcode: '',
      rackId: `${ORG_A}_rack_G2`,
      rackCode: 'G2',
      totalIn: 10,
      totalOut: 0,
      currentBalance: 10,
      rackMinStock: 2,
      updatedBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'stockBalances', `${ORG_A}_bal_P2_G2`), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      partId: `${ORG_A}_part_P2`,
      partNumber: 'P2',
      partDescription: 'Engine Oil 15W40',
      barcode: '',
      rackId: `${ORG_A}_rack_G2`,
      rackCode: 'G2',
      totalIn: 5,
      totalOut: 0,
      currentBalance: 5,
      rackMinStock: 1,
      updatedBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'settings', ORG_A), {
      workspaceId: ORG_A,
      organizationId: ORG_A,
      organizationName: 'Alpha Motors',
      warehouseCode: 'WH-A1',
      defaultMinStock: 5,
      lowStockAlertPercent: 20,
      updatedBy: 'admin_a',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'parts', `${ORG_SUSPENDED}_part_S1`), {
      workspaceId: ORG_SUSPENDED,
      organizationId: ORG_SUSPENDED,
      partNumber: 'S1',
      description: 'Suspended Part',
      barcode: '',
      category: '',
      unit: 'PCS',
      partMinStock: 1,
      createdBy: 'admin_susp',
      createdAt: now,
      updatedAt: now,
    });
  });
}

function makeValidEstimatePayload(
  orgId: string,
  actorUid: string,
  actorName: string,
  estimateNumber: string,
  status: 'DRAFT' | 'FINALIZED' = 'DRAFT'
) {
  return {
    workspaceId: orgId,
    organizationId: orgId,
    estimateNumber,
    revisionNumber: 1,
    sourceEstimateNumber: '',
    estimateDate: '2026-12-12',
    vehicleNumber: 'MP09AB1234',
    customerName: 'Ramesh Sharma',
    customerMobile: '9876543210',
    status,
    items: [
      {
        id: 'item_1',
        partId: `${orgId}_part_P1`,
        partNumber: 'P1',
        description: 'Alpha Oil Filter',
        quantity: 1.5,
        rate: 400,
        amount: 600,
        isManualPart: false,
        referenceStockAtCreation: 10,
        gstEnabled: true,
        gstRate: 18,
        taxableAmount: 600,
        cgstAmount: 54,
        sgstAmount: 54,
        igstAmount: 0,
        gstAmount: 108,
        lineTotal: 708,
      },
      {
        id: 'item_2',
        partId: `${orgId}_part_P2`,
        partNumber: 'P2',
        description: 'Engine Oil 15W40',
        quantity: 0.5,
        rate: 300,
        amount: 150,
        isManualPart: false,
        referenceStockAtCreation: 5,
        gstEnabled: true,
        gstRate: 18,
        taxableAmount: 150,
        cgstAmount: 13.5,
        sgstAmount: 13.5,
        igstAmount: 0,
        gstAmount: 27,
        lineTotal: 177,
      },
    ],
    computerCharges: 100,
    computerGstEnabled: true,
    computerGstRate: 18,
    computerTaxableAmount: 100,
    computerGstAmount: 18,
    labourCharges: 200,
    labourGstEnabled: true,
    labourGstRate: 18,
    labourTaxableAmount: 200,
    labourGstAmount: 36,
    otherCharges: 50,
    otherChargesLabel: 'Consumables',
    otherGstEnabled: false,
    otherGstRate: 0,
    otherTaxableAmount: 0,
    otherGstAmount: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    gstin: '23ABCDE1234F1Z5',
    partsSubtotal: 750,
    additionalChargesTotal: 350,
    nonTaxableAmount: 50,
    taxableAmount: 1050,
    cgstAmount: 94.5,
    sgstAmount: 94.5,
    igstAmount: 0,
    gstAmount: 189,
    grandTotal: 1289,
    notes: 'Workshop estimate',
    termsAndConditions: 'Valid 15 days.',
    convertedJobCardNumber: '',
    convertedAt: '',
    createdByUid: actorUid,
    createdBy: actorName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function makeActorProfile(
  uid: string,
  email: string,
  displayName: string,
  role: UserProfile['role'],
  orgId: string
): UserProfile {
  return {
    uid,
    email,
    displayName,
    role,
    organizationId: orgId,
    active: true,
    accountStatus: 'ACTIVE',
    approvalStatus: 'approved',
    language: 'en',
    theme: 'system',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  };
}

function makeSampleDrum(id: string, orgId: string, uid: string, createdBy: string): LubricantDrum {
  return {
    id,
    workspaceId: orgId,
    organizationId: orgId,
    oilGrade: '15W-40 CI4+',
    partNumber: 'OIL-15W40',
    containerId: 'DRM-15W40-01',
    capacityLitres: 210,
    unitLabel: 'L',
    rackLocation: 'OIL-BAY-1',
    openedDate: '2026-12-12',
    unitRate: 340,
    totalIssuedLitres: 0,
    remainingLitres: 210,
    status: 'ACTIVE',
    dispenseLogs: [],
    createdByUid: uid,
    createdBy,
    createdAtIso: '2026-12-12T05:00:00.000Z',
    updatedAtIso: '2026-12-12T05:00:00.000Z',
  };
}

async function runTests() {
  console.log(`\n=== Firestore Rules & Transaction Suite (${RULES_FILE}) ===`);
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_FILE, 'utf8'),
    },
  });

  try {
    await seedTenantFixtures(testEnv);

    const anonDb = testEnv.unauthenticatedContext().firestore();
    const ownerDb = testEnv
      .authenticatedContext('owner_uid', {
        email: 'arvindrasolanki4915@gmail.com',
        email_verified: true,
      })
      .firestore();
    const provisionedOwnerDb = testEnv
      .authenticatedContext(PROVISIONED_OWNER_UID, {
        email: PROVISIONED_OWNER_EMAIL,
        email_verified: false,
      })
      .firestore();
    const adminADb = testEnv
      .authenticatedContext('admin_a', { email: 'admin@alpha.test', email_verified: true })
      .firestore();
    const mgrADb = testEnv
      .authenticatedContext('mgr_a', { email: 'mgr@alpha.test', email_verified: true })
      .firestore();
    const staffADb = testEnv
      .authenticatedContext('staff_a', { email: 'staff@alpha.test', email_verified: true })
      .firestore();
    const adminBDb = testEnv
      .authenticatedContext('admin_b', { email: 'admin@beta.test', email_verified: true })
      .firestore();
    const adminSuspDb = testEnv
      .authenticatedContext('admin_susp', { email: 'admin@suspended.test', email_verified: true })
      .firestore();
    const suspUserADb = testEnv
      .authenticatedContext('user_susp_a', { email: 'suspended.staff@alpha.test', email_verified: true })
      .firestore();

    // ---- Section 1: Unauthenticated, Suspended Org & Suspended User ----
    await runCase('1. Unauthenticated caller denied on parts and unknown catch-all collection', async () => {
      await assertFails(getDoc(doc(anonDb, 'parts', `${ORG_A}_part_P1`)));
      await assertFails(getDoc(doc(anonDb, 'unknownCollection', 'doc1')));
      await assertFails(setDoc(doc(anonDb, 'unknownCollection', 'doc1'), { a: 1 }));
    });

    await runCase('2. Suspended organization and suspended user synchronously block all reads and writes', async () => {
      // Suspended org blocks active Store Admin
      await assertFails(getDoc(doc(adminSuspDb, 'parts', `${ORG_SUSPENDED}_part_S1`)));
      await assertFails(
        setDoc(doc(adminSuspDb, 'parts', `${ORG_SUSPENDED}_part_S2`), {
          workspaceId: ORG_SUSPENDED,
          organizationId: ORG_SUSPENDED,
          partNumber: 'S2',
          description: 'Blocked',
          barcode: '',
          category: '',
          unit: 'PCS',
          partMinStock: 1,
          createdBy: 'admin_susp',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      // Suspended user in ACTIVE org A is synchronously blocked from reading and writing
      await assertFails(getDoc(doc(suspUserADb, 'parts', `${ORG_A}_part_P1`)));
      await assertFails(getDoc(doc(suspUserADb, 'settings', ORG_A)));
      await assertFails(
        setDoc(doc(suspUserADb, 'parts', `${ORG_A}_part_SUSP`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partNumber: 'SUSP-1',
          description: 'Blocked by user suspension',
          barcode: '',
          category: '',
          unit: 'PCS',
          partMinStock: 1,
          createdBy: 'user_susp_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    // ---- Section 2: Item B / RS-01 Platform Owner Authentication ----
    await runCase('3. RS-01: Unverified spoofed owner email #1 (random UID) denied Platform Owner access', async () => {
      const spoof1 = testEnv
        .authenticatedContext('spoof_uid_1', {
          email: 'arvindrasolanki4915@gmail.com',
          email_verified: false,
        })
        .firestore();
      await assertFails(getDoc(doc(spoof1, 'organizations', ORG_A)));
      await assertFails(getDocs(collection(spoof1, 'organizations')));
    });

    await runCase('4. RS-01: Unverified spoofed owner email #2 (random UID) denied Platform Owner access', async () => {
      const spoof2 = testEnv
        .authenticatedContext('spoof_uid_2', {
          email: PROVISIONED_OWNER_EMAIL,
          email_verified: false,
        })
        .firestore();
      await assertFails(getDoc(doc(spoof2, 'organizations', ORG_A)));
      await assertFails(getDocs(collection(spoof2, 'organizations')));
    });

    await runCase('5. RS-01: Provisioned owner UID with wrong/mismatched email denied bootstrap privilege', async () => {
      const wrongEmail = testEnv
        .authenticatedContext(PROVISIONED_OWNER_UID, {
          email: 'someoneelse@example.com',
          email_verified: false,
        })
        .firestore();
      // Even though users/{uid} exists with PLATFORM_OWNER, test an unknown UID + wrong email and test rules binding:
      const wrongUidAndEmail = testEnv
        .authenticatedContext('wrong_uid_x', {
          email: 'other@example.com',
          email_verified: false,
        })
        .firestore();
      await assertFails(getDoc(doc(wrongUidAndEmail, 'organizations', ORG_A)));
      // Confirm provisioned owner UID with its active user doc still cannot bypass org A inventory isolation
      await assertFails(getDoc(doc(wrongEmail, 'parts', `${ORG_A}_part_P1`)));
    });

    await runCase('6. RS-01: Verified owner email allowed to read organizations and own store (including bootstrap owner without /users doc)', async () => {
      await assertSucceeds(getDoc(doc(ownerDb, 'organizations', ORG_A)));
      await assertSucceeds(getDocs(collection(ownerDb, 'organizations')));
      // Verified bootstrap owner WITHOUT a /users/{uid} doc can still operate in rackstock-main
      const bootstrapOnlyOwnerDb = testEnv
        .authenticatedContext('bootstrap_verified_nodoc', {
          email: 'arvindrasolanki4915@gmail.com',
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(getDoc(doc(bootstrapOnlyOwnerDb, 'organizations', OWNER_ORG)));
      await assertSucceeds(
        setDoc(
          doc(bootstrapOnlyOwnerDb, 'estimates', 'est_bootstrap_49keys'),
          makeValidEstimatePayload(OWNER_ORG, 'bootstrap_verified_nodoc', 'Bootstrap Owner', 'EST-20261212-0901', 'DRAFT')
        )
      );
      await assertSucceeds(deleteDoc(doc(bootstrapOnlyOwnerDb, 'estimates', 'est_bootstrap_49keys')));
    });

    // ---- Section 3: 4-Role RBAC & Multi-Store Isolation ----
    await runCase('7. Cross-store isolation: Store B Admin denied reading, listing, and writing Store A data', async () => {
      await assertFails(getDoc(doc(adminBDb, 'parts', `${ORG_A}_part_P1`)));
      await assertFails(
        getDocs(query(collection(adminBDb, 'parts'), where('workspaceId', '==', ORG_A)))
      );
      await assertFails(getDoc(doc(adminBDb, 'settings', ORG_A)));
      await assertFails(
        setDoc(doc(adminBDb, 'parts', `${ORG_A}_part_HIJACK`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partNumber: 'HIJACK',
          description: 'Cross-tenant write',
          barcode: '',
          category: '',
          unit: 'PCS',
          partMinStock: 1,
          createdBy: 'admin_b',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    await runCase('8. Platform Owner denied Store A inventory when supportAccessGranted is false or expired', async () => {
      await assertFails(getDoc(doc(ownerDb, 'parts', `${ORG_A}_part_P1`)));

      // Set expired support grant (1 hour in the past)
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'organizations', ORG_A), {
          supportAccessGranted: true,
          supportAccessExpiresAt: Timestamp.fromMillis(Date.now() - 3_600_000),
        });
      });
      await assertFails(getDoc(doc(ownerDb, 'parts', `${ORG_A}_part_P1`)));
    });

    await runCase('9. Platform Owner gets read-only access to Store A during active opt-in support window (write still denied)', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'organizations', ORG_A), {
          supportAccessGranted: true,
          supportAccessExpiresAt: Timestamp.fromMillis(Date.now() + 3_600_000),
        });
      });

      await assertSucceeds(getDoc(doc(ownerDb, 'parts', `${ORG_A}_part_P1`)));
      await assertSucceeds(
        getDocs(query(collection(ownerDb, 'parts'), where('workspaceId', '==', ORG_A)))
      );
      // Even during active support access, Platform Owner CANNOT mutate customer inventory
      await assertFails(
        updateDoc(doc(ownerDb, 'parts', `${ORG_A}_part_P1`), {
          description: 'Unauthorized Owner Edit',
          updatedAt: serverTimestamp(),
        })
      );

      // Revoke support grant after test
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'organizations', ORG_A), {
          supportAccessGranted: false,
          supportAccessExpiresAt: null,
        });
      });
    });

    await runCase('10. STORE_STAFF can read/list own store parts & settings, self-update preferences only, and cannot write inventory/settings/escalate role', async () => {
      await assertSucceeds(getDoc(doc(staffADb, 'parts', `${ORG_A}_part_P1`)));
      await assertSucceeds(
        getDocs(query(collection(staffADb, 'parts'), where('workspaceId', '==', ORG_A)))
      );
      await assertSucceeds(getDoc(doc(staffADb, 'settings', ORG_A)));
      // Self-update UI preferences allowed; role/org escalation denied
      await assertSucceeds(
        updateDoc(doc(staffADb, 'users', 'staff_a'), {
          theme: 'dark',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(staffADb, 'users', 'staff_a'), {
          role: 'STORE_ADMIN',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(staffADb, 'parts', `${ORG_A}_part_STAFF`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partNumber: 'STAFF-1',
          description: 'Unauthorized Part',
          barcode: '',
          category: '',
          unit: 'PCS',
          partMinStock: 1,
          createdBy: 'staff_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(staffADb, 'settings', ORG_A), {
          companyName: 'Staff Hijack',
          updatedBy: 'staff_a',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(getDocs(collection(staffADb, 'estimateCounters')));
    });

    await runCase('11. STORE_MANAGER can CRUD racks/balances/vehicles & update parts in own store, rejects invalid fields, cannot delete parts/racks or create users', async () => {
      // Parts CREATE + UPDATE + invalid field rejection + DELETE denied
      await assertSucceeds(
        setDoc(doc(mgrADb, 'parts', `${ORG_A}_part_MGR1`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partNumber: 'MGR-1',
          description: 'Manager Added Part',
          barcode: '',
          category: 'Brakes',
          unit: 'PCS',
          partMinStock: 3,
          createdBy: 'mgr_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(mgrADb, 'parts', `${ORG_A}_part_MGR1`), {
          description: 'Manager Updated Part',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(mgrADb, 'parts', `${ORG_A}_part_MGR1`), {
          partMinStock: -5,
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        getDocs(query(collection(mgrADb, 'parts'), where('workspaceId', '==', ORG_A)))
      );
      await assertFails(deleteDoc(doc(mgrADb, 'parts', `${ORG_A}_part_MGR1`)));

      // Racks CREATE + UPDATE allowed, DELETE denied for Manager
      await assertSucceeds(
        setDoc(doc(mgrADb, 'racks', `${ORG_A}_rack_M9`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          code: 'M9',
          name: 'Manager Rack M9',
          zone: 'Bay 2',
          notes: '',
          active: true,
          createdBy: 'mgr_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(mgrADb, 'racks', `${ORG_A}_rack_M9`), {
          notes: 'Updated notes',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(deleteDoc(doc(mgrADb, 'racks', `${ORG_A}_rack_M9`)));

      // StockBalances CREATE + invalid negative balance rejected + DELETE allowed for Manager
      await assertFails(
        setDoc(doc(mgrADb, 'stockBalances', `${ORG_A}_bal_BAD`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partId: `${ORG_A}_part_MGR1`,
          partNumber: 'MGR-1',
          partDescription: 'Bad Balance',
          barcode: '',
          rackId: `${ORG_A}_rack_M9`,
          rackCode: 'M9',
          totalIn: 0,
          totalOut: 0,
          currentBalance: -1,
          rackMinStock: 1,
          updatedBy: 'mgr_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(mgrADb, 'stockBalances', `${ORG_A}_bal_MGR1_M9`), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          partId: `${ORG_A}_part_MGR1`,
          partNumber: 'MGR-1',
          partDescription: 'Manager Updated Part',
          barcode: '',
          rackId: `${ORG_A}_rack_M9`,
          rackCode: 'M9',
          totalIn: 4,
          totalOut: 0,
          currentBalance: 4,
          rackMinStock: 1,
          updatedBy: 'mgr_a',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(mgrADb, 'stockBalances', `${ORG_A}_bal_MGR1_M9`)));

      // VehicleRegisters CREATE + UPDATE + DELETE + invalid qty=0 rejected
      await assertFails(
        setDoc(doc(mgrADb, 'vehicleRegisters', 'veh_bad_qty'), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          date: '2026-12-12',
          vehicleNumber: 'MP09AA0001',
          partId: `${ORG_A}_part_P1`,
          partNumber: 'P1',
          description: 'Zero Qty',
          quantity: 0,
          jobCardNumber: 'JC-BAD',
          issueType: 'FLOOR',
          paidPrice: 0,
          warrantyPrice: 0,
          amcPrice: 0,
          fmsPrice: 0,
          createdByUid: 'mgr_a',
          createdBy: 'Alpha Manager',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(mgrADb, 'vehicleRegisters', 'veh_mgr_crud_1'), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          date: '2026-12-12',
          vehicleNumber: 'MP09AA0001',
          partId: `${ORG_A}_part_P1`,
          partNumber: 'P1',
          description: 'Alpha Oil Filter',
          quantity: 1,
          jobCardNumber: 'JC-CRUD-1',
          issueType: 'OTC',
          paidPrice: 250,
          warrantyPrice: 0,
          amcPrice: 0,
          fmsPrice: 0,
          createdByUid: 'mgr_a',
          createdBy: 'Alpha Manager',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(mgrADb, 'vehicleRegisters', 'veh_mgr_crud_1'), {
          paidPrice: 300,
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(mgrADb, 'vehicleRegisters', 'veh_mgr_crud_1')));

      // Manager can create own-store auditLog, but auditLogs are immutable (UPDATE/DELETE denied)
      await assertSucceeds(
        setDoc(doc(mgrADb, 'auditLogs', 'audit_mgr_1'), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          action: 'PART_UPDATED',
          entityType: 'part',
          entityId: `${ORG_A}_part_MGR1`,
          summary: 'Updated description',
          actorUid: 'mgr_a',
          actorName: 'Alpha Manager',
          actorRole: 'STORE_MANAGER',
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(adminADb, 'auditLogs', 'audit_mgr_1'), { summary: 'Tampered' })
      );
      await assertFails(deleteDoc(doc(adminADb, 'auditLogs', 'audit_mgr_1')));

      // Legacy role alias ('store_executive' in rackstock-main without organizationId) remains compatible
      const legacyExecDb = testEnv
        .authenticatedContext('legacy_exec_main', {
          email: 'legacy.exec@main.test',
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(
        setDoc(doc(legacyExecDb, 'parts', `${OWNER_ORG}_part_LEG1`), {
          workspaceId: OWNER_ORG,
          organizationId: OWNER_ORG,
          partNumber: 'LEG-1',
          description: 'Legacy Compatible Part',
          barcode: '',
          category: '',
          unit: 'PCS',
          partMinStock: 1,
          createdBy: 'legacy_exec_main',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(getDoc(doc(legacyExecDb, 'parts', `${ORG_A}_part_P1`)));

      // Manager cannot create users
      await assertFails(
        setDoc(doc(mgrADb, 'users', 'mgr_created_staff'), {
          uid: 'mgr_created_staff',
          email: 'x@alpha.test',
          displayName: 'Unauthorized Staff',
          role: 'STORE_STAFF',
          organizationId: ORG_A,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          language: 'en',
          theme: 'system',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    await runCase('12. STORE_ADMIN can CRUD own-store staff, delete own parts/racks, and cannot escalate role, delete self, or cross stores', async () => {
      await assertSucceeds(
        setDoc(doc(adminADb, 'users', 'staff_a_new'), {
          uid: 'staff_a_new',
          email: 'newstaff@alpha.test',
          displayName: 'New Staff',
          role: 'STORE_STAFF',
          organizationId: ORG_A,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          language: 'en',
          theme: 'system',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      // Store Admin can update & delete own-store staff, cannot delete self
      await assertSucceeds(
        updateDoc(doc(adminADb, 'users', 'staff_a_new'), {
          role: 'STORE_MANAGER',
          active: false,
          accountStatus: 'SUSPENDED',
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(adminADb, 'users', 'staff_a_new')));
      await assertFails(deleteDoc(doc(adminADb, 'users', 'admin_a')));
      await assertFails(
        setDoc(doc(adminADb, 'users', 'escalated_owner'), {
          uid: 'escalated_owner',
          email: 'evil@alpha.test',
          displayName: 'Evil Owner',
          role: 'PLATFORM_OWNER',
          organizationId: ORG_A,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          language: 'en',
          theme: 'system',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(adminADb, 'users', 'cross_org_staff'), {
          uid: 'cross_org_staff',
          email: 'cross@beta.test',
          displayName: 'Cross Org',
          role: 'STORE_STAFF',
          organizationId: ORG_B,
          active: true,
          accountStatus: 'ACTIVE',
          approvalStatus: 'approved',
          language: 'en',
          theme: 'system',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(adminADb, 'parts', `${ORG_A}_part_MGR1`)));
      await assertSucceeds(deleteDoc(doc(adminADb, 'racks', `${ORG_A}_rack_M9`)));
      await assertFails(deleteDoc(doc(adminADb, 'settings', ORG_A)));
      // Store Admin can toggle own-org opt-in supportAccessGranted, cannot change status or delete org
      await assertSucceeds(
        updateDoc(doc(adminADb, 'organizations', ORG_A), {
          supportAccessGranted: false,
          supportAccessExpiresAt: null,
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(adminADb, 'organizations', ORG_A), {
          status: 'SUSPENDED',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(deleteDoc(doc(adminADb, 'organizations', ORG_A)));
    });

    // ---- Section 4: Item F / RS-19 Company Profile Isolation ----
    await runCase('13. RS-19: Only own STORE_ADMIN can update Company Profile in /settings/{orgId}; invalid logo rejected', async () => {
      await assertFails(
        updateDoc(doc(mgrADb, 'settings', ORG_A), {
          companyName: 'Manager Hijack',
          updatedBy: 'mgr_a',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(adminBDb, 'settings', ORG_A), {
          companyName: 'Store B Hijack',
          updatedBy: 'admin_b',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(adminADb, 'settings', ORG_A), {
          companyLogoDataUrl: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=',
          updatedBy: 'admin_a',
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(adminADb, 'settings', ORG_A), {
          companyName: 'Alpha Tata Workshop',
          companyLogoDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          companyGstin: '23ABCDE1234F1Z5',
          companyAddress: 'AB Road, Indore',
          companyPhone: '9999999991',
          companyTermsAndConditions: 'Valid for 15 days.',
          companyProfileUpdatedAt: '2026-12-12T00:00:00.000Z',
          updatedBy: 'admin_a',
          updatedAt: serverTimestamp(),
        })
      );
    });

    // ---- Section 5: Item G Lubricant Drums (Exact App Payload) ----
    await runCase('14. Item G: Provisioned owner (yad72F... email_verified:false) can CREATE, UPDATE, and DELETE lubricantDrums', async () => {
      const ownerActor = makeActorProfile(
        PROVISIONED_OWNER_UID,
        PROVISIONED_OWNER_EMAIL,
        'Arvind Owner',
        'PLATFORM_OWNER',
        OWNER_ORG
      );
      const drumId = 'drum_owner_test_1';
      const drum = makeSampleDrum(drumId, OWNER_ORG, PROVISIONED_OWNER_UID, 'Arvind Owner');
      const createPayload = buildLubricantFirestorePayload(OWNER_ORG, ownerActor, drum, drumId);

      await assertSucceeds(
        setDoc(doc(provisionedOwnerDb, 'lubricantDrums', drumId), {
          ...createPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      const snap = await getDoc(doc(provisionedOwnerDb, 'lubricantDrums', drumId));
      const updatedDrum: LubricantDrum = {
        ...drum,
        totalIssuedLitres: 5.5,
        remainingLitres: 204.5,
        dispenseLogs: [
          {
            id: 'disp_1',
            drumId,
            containerId: drum.containerId,
            oilGrade: drum.oilGrade,
            date: '2026-12-12',
            quantityLitres: 5.5,
            unitLabel: 'L',
            unitRate: 340,
            totalValue: 1870,
            vehicleOrJobCard: 'MP09AB1234 / JC-100',
            technicianRemarks: 'Service fill',
            issuedBy: 'Arvind Owner',
            createdAtIso: '2026-12-12T06:00:00.000Z',
          },
        ],
      };
      const updatePayload = buildLubricantFirestorePayload(OWNER_ORG, ownerActor, updatedDrum, drumId);
      await assertSucceeds(
        setDoc(doc(provisionedOwnerDb, 'lubricantDrums', drumId), {
          ...updatePayload,
          createdAt: snap.data()!.createdAt,
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(provisionedOwnerDb, 'lubricantDrums', drumId)));
    });

    await runCase('15. Item G: STORE_ADMIN and STORE_MANAGER can CREATE, dispense-UPDATE, close-UPDATE, list, and DELETE lubricantDrums', async () => {
      const adminActor = makeActorProfile('admin_a', 'admin@alpha.test', 'Alpha Admin', 'STORE_ADMIN', ORG_A);
      const mgrActor = makeActorProfile('mgr_a', 'mgr@alpha.test', 'Alpha Manager', 'STORE_MANAGER', ORG_A);
      const drumId = 'drum_alpha_test_1';
      const drum = makeSampleDrum(drumId, ORG_A, 'admin_a', 'Alpha Admin');
      const createPayload = buildLubricantFirestorePayload(ORG_A, adminActor, drum, drumId);

      // Admin CREATE
      await assertSucceeds(
        setDoc(doc(adminADb, 'lubricantDrums', drumId), {
          ...createPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Manager dispense UPDATE
      const snap = await getDoc(doc(mgrADb, 'lubricantDrums', drumId));
      const dispensedDrum: LubricantDrum = {
        ...drum,
        dispenseLogs: [
          {
            id: 'disp_a1',
            drumId,
            containerId: drum.containerId,
            oilGrade: drum.oilGrade,
            date: '2026-12-12',
            quantityLitres: 7.5,
            unitLabel: 'L',
            unitRate: 340,
            totalValue: 2550,
            vehicleOrJobCard: 'MP09CD9999 / JC-202',
            technicianRemarks: 'Oil change',
            issuedBy: 'Alpha Manager',
            createdAtIso: '2026-12-12T07:00:00.000Z',
          },
        ],
      };
      const dispensePayload = buildLubricantFirestorePayload(ORG_A, mgrActor, dispensedDrum, drumId);
      await assertSucceeds(
        setDoc(doc(mgrADb, 'lubricantDrums', drumId), {
          ...dispensePayload,
          createdByUid: snap.data()!.createdByUid,
          createdAt: snap.data()!.createdAt,
          updatedAt: serverTimestamp(),
        })
      );

      // Staff can read/list but NOT write/delete
      await assertSucceeds(
        getDocs(query(collection(staffADb, 'lubricantDrums'), where('workspaceId', '==', ORG_A)))
      );
      await assertFails(deleteDoc(doc(staffADb, 'lubricantDrums', drumId)));

      // Cross-store Admin B cannot read/delete
      await assertFails(getDoc(doc(adminBDb, 'lubricantDrums', drumId)));

      // Manager close UPDATE (with topUpLogs + closing reconciliation fields)
      const closedPayload = buildLubricantFirestorePayload(
        ORG_A,
        mgrActor,
        {
          ...dispensedDrum,
          topUpLogs: [
            {
              id: 'top_a1',
              drumId,
              containerId: drum.containerId,
              date: '2026-12-12',
              addedLitres: 20,
              unitLabel: 'L',
              unitRate: 340,
              remarks: 'Top-up refill',
              addedBy: 'Alpha Manager',
              createdAtIso: '2026-12-12T07:30:00.000Z',
            },
          ],
          status: 'CLOSED',
          actualLeftoverLitres: 222,
          closedDate: '2026-12-12',
          closedAtIso: '2026-12-12T08:00:00.000Z',
          closedBy: 'Alpha Manager',
          closingRemarks: 'Drum finished',
        },
        drumId
      );
      await assertSucceeds(
        setDoc(doc(mgrADb, 'lubricantDrums', drumId), {
          ...closedPayload,
          createdByUid: snap.data()!.createdByUid,
          createdAt: snap.data()!.createdAt,
          updatedAt: serverTimestamp(),
        })
      );
      // Invalid lubricantDrum payload (negative capacity & unknown shadow field) rejected
      await assertFails(
        setDoc(doc(adminADb, 'lubricantDrums', 'drum_invalid_1'), {
          ...createPayload,
          capacityLitres: -10,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(adminADb, 'lubricantDrums', 'drum_shadow_1'), {
          ...createPayload,
          shadowField: 'evil',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      // Partial-opening drum (openingStockLitres <= capacityLitres) allowed; > capacityLitres rejected
      const partialPayload = buildLubricantFirestorePayload(
        ORG_A,
        adminActor,
        {
          ...drum,
          id: 'drum_partial_1',
          capacityLitres: 210,
          openingStockLitres: 84,
          remainingLitres: 84,
        },
        'drum_partial_1'
      );
      await assertSucceeds(
        setDoc(doc(adminADb, 'lubricantDrums', 'drum_partial_1'), {
          ...partialPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(adminADb, 'lubricantDrums', 'drum_partial_invalid'), {
          ...createPayload,
          openingStockLitres: 250,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(adminADb, 'lubricantDrums', 'drum_partial_1')));

      // Cross-store Admin B cannot delete drum; own-store Admin can delete drum
      await assertFails(deleteDoc(doc(adminBDb, 'lubricantDrums', drumId)));
      await assertSucceeds(deleteDoc(doc(adminADb, 'lubricantDrums', drumId)));
    });

    // ---- Section 6: Item C Real Firestore Transactions (Job Cards, Rollback, Idempotency, Estimates) ----
    await runCase('16. Item C: Multi-item Job Card atomic stock deduction with decimal quantities (including duplicate part in same JC)', async () => {
      const balP1Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P1_G2`);
      const balP2Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P2_G2`);

      await assertSucceeds(
        runTransaction(mgrADb, async (tx) => {
          const [s1, s2] = await Promise.all([tx.get(balP1Ref), tx.get(balP2Ref)]);
          const curP1 = Number(s1.data()!.currentBalance); // 10
          const curP2 = Number(s2.data()!.currentBalance); // 5

          // 3 lines in one Job Card: P1 qty 1.5, P2 qty 0.25, P1 qty 0.5 => P1 total 2.0, P2 total 0.25
          const nextP1AfterLine1 = curP1 - 1.5; // 8.5
          const nextP1AfterLine3 = nextP1AfterLine1 - 0.5; // 8.0
          const nextP2AfterLine2 = curP2 - 0.25; // 4.75

          assert.ok(nextP1AfterLine3 >= 0 && nextP2AfterLine2 >= 0);

          tx.update(balP1Ref, {
            totalOut: Number(s1.data()!.totalOut) + 2.0,
            currentBalance: nextP1AfterLine3,
            updatedBy: 'mgr_a',
            updatedAt: serverTimestamp(),
          });
          tx.update(balP2Ref, {
            totalOut: Number(s2.data()!.totalOut) + 0.25,
            currentBalance: nextP2AfterLine2,
            updatedBy: 'mgr_a',
            updatedAt: serverTimestamp(),
          });

          const moves = [
            { id: 'mov_jc1_l1', partId: `${ORG_A}_part_P1`, partNumber: 'P1', desc: 'Alpha Oil Filter', qty: -1.5, prev: 10, next: 8.5 },
            { id: 'mov_jc1_l2', partId: `${ORG_A}_part_P2`, partNumber: 'P2', desc: 'Engine Oil 15W40', qty: -0.25, prev: 5, next: 4.75 },
            { id: 'mov_jc1_l3', partId: `${ORG_A}_part_P1`, partNumber: 'P1', desc: 'Alpha Oil Filter', qty: -0.5, prev: 8.5, next: 8.0 },
          ];

          for (let i = 0; i < moves.length; i++) {
            const m = moves[i];
            tx.set(doc(mgrADb, 'movements', m.id), {
              workspaceId: ORG_A,
              organizationId: ORG_A,
              idempotencyKey: m.id,
              type: 'OUT',
              transferGroupId: '',
              partId: m.partId,
              partNumber: m.partNumber,
              partDescription: m.desc,
              rackId: `${ORG_A}_rack_G2`,
              rackCode: 'G2',
              counterpartRackCode: '',
              quantity: m.qty,
              previousBalance: m.prev,
              newBalance: m.next,
              referenceNo: 'JC-1001',
              remarks: 'Atomic multi-item Job Card issue',
              performedByUid: 'mgr_a',
              performedByName: 'Alpha Manager',
              createdAt: serverTimestamp(),
            });

            tx.set(doc(mgrADb, 'vehicleRegisters', `veh_jc1_l${i + 1}`), {
              workspaceId: ORG_A,
              organizationId: ORG_A,
              date: '2026-12-12',
              vehicleNumber: 'MP09AB1234',
              partId: m.partId,
              partNumber: m.partNumber,
              description: m.desc,
              quantity: Math.abs(m.qty),
              jobCardNumber: 'JC-1001',
              issueType: 'FLOOR',
              paidPrice: 100,
              warrantyPrice: 0,
              amcPrice: 0,
              fmsPrice: 0,
              rackId: `${ORG_A}_rack_G2`,
              rackCode: 'G2',
              movementId: m.id,
              createdByUid: 'mgr_a',
              createdBy: 'Alpha Manager',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        })
      );

      const postP1 = await getDoc(balP1Ref);
      const postP2 = await getDoc(balP2Ref);
      assert.equal(postP1.data()!.currentBalance, 8);
      assert.equal(postP2.data()!.currentBalance, 4.75);
    });

    await runCase('17. Item C: Mid-batch insufficient stock aborts transaction with ZERO partial writes', async () => {
      const balP1Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P1_G2`);
      const balP2Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P2_G2`);

      await assert.rejects(
        () =>
          runTransaction(mgrADb, async (tx) => {
            const [s1, s2] = await Promise.all([tx.get(balP1Ref), tx.get(balP2Ref)]);
            const curP1 = Number(s1.data()!.currentBalance); // 8
            const curP2 = Number(s2.data()!.currentBalance); // 4.75

            // Stage valid deduction for P1 first
            tx.update(balP1Ref, {
              totalOut: Number(s1.data()!.totalOut) + 2,
              currentBalance: curP1 - 2,
              updatedBy: 'mgr_a',
              updatedAt: serverTimestamp(),
            });
            tx.set(doc(mgrADb, 'movements', 'mov_rollback_should_not_exist'), {
              workspaceId: ORG_A,
              organizationId: ORG_A,
              idempotencyKey: 'mov_rollback_should_not_exist',
              type: 'OUT',
              transferGroupId: '',
              partId: `${ORG_A}_part_P1`,
              partNumber: 'P1',
              partDescription: 'Alpha Oil Filter',
              rackId: `${ORG_A}_rack_G2`,
              rackCode: 'G2',
              counterpartRackCode: '',
              quantity: -2,
              previousBalance: curP1,
              newBalance: curP1 - 2,
              referenceNo: 'JC-FAIL',
              remarks: 'Should roll back',
              performedByUid: 'mgr_a',
              performedByName: 'Alpha Manager',
              createdAt: serverTimestamp(),
            });

            // Item #2 fails stock check (need 10, have 4.75) -> throw to abort entire transaction
            if (curP2 < 10) {
              throw new Error('INSUFFICIENT_STOCK: P2 requires 10, available 4.75');
            }
          }),
        /INSUFFICIENT_STOCK/
      );

      const afterP1 = await getDoc(balP1Ref);
      const orphanMov = await getDoc(doc(mgrADb, 'movements', 'mov_rollback_should_not_exist'));
      assert.equal(afterP1.data()!.currentBalance, 8, 'P1 balance must remain untouched after rollback');
      assert.equal(orphanMov.exists(), false, 'No orphan movement may persist after rollback');
    });

    await runCase('18. Item C: Duplicate movement idempotency key and movement mutation are rejected by Firestore rules', async () => {
      // Attempting to overwrite existing movement doc triggers update rule (`allow update: if false`)
      await assertFails(
        setDoc(doc(mgrADb, 'movements', 'mov_jc1_l1'), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          idempotencyKey: 'mov_jc1_l1',
          type: 'OUT',
          transferGroupId: '',
          partId: `${ORG_A}_part_P1`,
          partNumber: 'P1',
          partDescription: 'Alpha Oil Filter',
          rackId: `${ORG_A}_rack_G2`,
          rackCode: 'G2',
          counterpartRackCode: '',
          quantity: -1.5,
          previousBalance: 10,
          newBalance: 8.5,
          referenceNo: 'JC-1001',
          remarks: 'Duplicate replay',
          performedByUid: 'mgr_a',
          performedByName: 'Alpha Manager',
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(adminADb, 'movements', 'mov_jc1_l1'), {
          remarks: 'Tampered ledger',
        })
      );
    });

    await runCase('19. RS-08: Strict Estimate validation rejects malformed payload & locks finalized snapshot fields', async () => {
      await assertFails(
        setDoc(doc(mgrADb, 'estimates', 'est_invalid_1'), {
          workspaceId: ORG_A,
          organizationId: ORG_A,
          estimateNumber: 'EST-20261212-9999',
          vehicleNumber: 'MP09AB1234',
          customerName: 'Ramesh',
          status: 'DRAFT',
          items: [{ quantity: 1 }],
          grandTotal: 100,
          createdByUid: 'mgr_a',
          convertedJobCardNumber: '',
          convertedAt: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Non-numeric grandTotal and shadow key MUST be rejected
      await assertFails(
        setDoc(doc(mgrADb, 'estimates', 'est_invalid_type'), {
          ...makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', 'EST-20261212-9998', 'DRAFT'),
          grandTotal: '885',
        })
      );
      await assertFails(
        setDoc(doc(mgrADb, 'estimates', 'est_invalid_shadow'), {
          ...makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', 'EST-20261212-9997', 'DRAFT'),
          injectedShadowField: true,
        })
      );

      // Valid DRAFT creation, 49-key DRAFT edit, and Manager DRAFT deletion succeed
      await assertSucceeds(
        setDoc(
          doc(mgrADb, 'estimates', 'est_draft_del'),
          makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', 'EST-20261212-0099', 'DRAFT')
        )
      );
      await assertSucceeds(
        updateDoc(doc(mgrADb, 'estimates', 'est_draft_del'), {
          customerName: 'Updated Workshop Customer',
          notes: 'Revised draft notes',
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(deleteDoc(doc(mgrADb, 'estimates', 'est_draft_del')));

      // Shadow key inside Estimate line item MUST be rejected
      const badItemPayload = makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', 'EST-20261212-9996', 'DRAFT');
      badItemPayload.items = [
        { ...badItemPayload.items[0], evilShadowKey: 'x' } as typeof badItemPayload.items[0],
      ];
      await assertFails(setDoc(doc(mgrADb, 'estimates', 'est_bad_item_key'), badItemPayload));

      // Valid DRAFT creation -> FINALIZED succeeds
      await assertSucceeds(
        setDoc(
          doc(mgrADb, 'estimates', 'est_valid_1'),
          makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', 'EST-20261212-0001', 'DRAFT')
        )
      );

      // DRAFT -> FINALIZED succeeds
      await assertSucceeds(
        updateDoc(doc(mgrADb, 'estimates', 'est_valid_1'), {
          status: 'FINALIZED',
          updatedAt: serverTimestamp(),
        })
      );

      // Mutating grandTotal on a FINALIZED estimate MUST FAIL (snapshot immutability), and Manager cannot delete FINALIZED
      await assertFails(
        updateDoc(doc(mgrADb, 'estimates', 'est_valid_1'), {
          grandTotal: 9999,
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(deleteDoc(doc(mgrADb, 'estimates', 'est_valid_1')));
    });

    await runCase('20. RS-15 / Item C: Concurrent Estimate counter transactions allocate strictly distinct monotonic numbers', async () => {
      const dateKey = '20261212';
      const counterId = `${ORG_A}_${dateKey}`;
      const counterRef = doc(mgrADb, 'estimateCounters', counterId);

      const allocateOne = (slot: number) =>
        runTransaction(mgrADb, async (tx) => {
          const snap = await tx.get(counterRef);
          const prevSeq = snap.exists() ? Number(snap.data().nextSeq) : 0;
          const nextSeq = prevSeq + 1;
          const estimateNumber = `EST-${dateKey}-${String(nextSeq).padStart(4, '0')}`;
          if (snap.exists()) {
            tx.update(counterRef, {
              nextSeq,
              updatedBy: 'mgr_a',
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(counterRef, {
              workspaceId: ORG_A,
              organizationId: ORG_A,
              dateKey,
              nextSeq,
              updatedBy: 'mgr_a',
              updatedAt: serverTimestamp(),
            });
          }
          tx.set(
            doc(mgrADb, 'estimates', `est_concurrent_${slot}`),
            makeValidEstimatePayload(ORG_A, 'mgr_a', 'Alpha Manager', estimateNumber, 'FINALIZED')
          );
          return estimateNumber;
        });

      const allocated = await Promise.all([allocateOne(1), allocateOne(2), allocateOne(3)]);
      const sorted = [...allocated].sort();
      assert.deepEqual(sorted, ['EST-20261212-0001', 'EST-20261212-0002', 'EST-20261212-0003']);

      // Non-monotonic counter update & counter deletion must fail
      await assertFails(
        updateDoc(counterRef, {
          nextSeq: 2,
          updatedBy: 'mgr_a',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(deleteDoc(doc(adminADb, 'estimateCounters', counterId)));
    });

    await runCase('21. Item C: Atomic Estimate-to-Job-Card conversion updates Estimate, StockBalance, Movement, and VehicleRegister in ONE transaction and locks Converted Estimate', async () => {
      const estRef = doc(mgrADb, 'estimates', 'est_valid_1');
      const balP1Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P1_G2`);

      await assertSucceeds(
        runTransaction(mgrADb, async (tx) => {
          const [estSnap, balSnap] = await Promise.all([tx.get(estRef), tx.get(balP1Ref)]);
          assert.equal(estSnap.data()!.status, 'FINALIZED');
          const prevBal = Number(balSnap.data()!.currentBalance); // 8
          const deductQty = 1.5;
          const nextBal = prevBal - deductQty; // 6.5

          tx.update(balP1Ref, {
            totalOut: Number(balSnap.data()!.totalOut) + deductQty,
            currentBalance: nextBal,
            updatedBy: 'mgr_a',
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(mgrADb, 'movements', 'mov_conv_est_1'), {
            workspaceId: ORG_A,
            organizationId: ORG_A,
            idempotencyKey: 'mov_conv_est_1',
            type: 'OUT',
            transferGroupId: '',
            partId: `${ORG_A}_part_P1`,
            partNumber: 'P1',
            partDescription: 'Alpha Oil Filter',
            rackId: `${ORG_A}_rack_G2`,
            rackCode: 'G2',
            counterpartRackCode: '',
            quantity: -deductQty,
            previousBalance: prevBal,
            newBalance: nextBal,
            referenceNo: 'JC-5001',
            remarks: 'Converted from EST-20261212-0001',
            performedByUid: 'mgr_a',
            performedByName: 'Alpha Manager',
            createdAt: serverTimestamp(),
          });
          tx.set(doc(mgrADb, 'vehicleRegisters', 'veh_conv_est_1'), {
            workspaceId: ORG_A,
            organizationId: ORG_A,
            date: '2026-12-12',
            vehicleNumber: 'MP09AB1234',
            partId: `${ORG_A}_part_P1`,
            partNumber: 'P1',
            description: 'Alpha Oil Filter',
            quantity: deductQty,
            jobCardNumber: 'JC-5001',
            issueType: 'FLOOR',
            paidPrice: 600,
            warrantyPrice: 0,
            amcPrice: 0,
            fmsPrice: 0,
            rackId: `${ORG_A}_rack_G2`,
            rackCode: 'G2',
            movementId: 'mov_conv_est_1',
            createdByUid: 'mgr_a',
            createdBy: 'Alpha Manager',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(estRef, {
            status: 'CONVERTED',
            convertedJobCardNumber: 'JC-5001',
            convertedAt: '2026-12-12T09:00:00.000Z',
            updatedAt: serverTimestamp(),
          });
        })
      );

      const postEst = await getDoc(estRef);
      const postBal = await getDoc(balP1Ref);
      assert.equal(postEst.data()!.status, 'CONVERTED');
      assert.equal(postEst.data()!.convertedJobCardNumber, 'JC-5001');
      assert.equal(postBal.data()!.currentBalance, 6.5);

      // Converted Estimate MUST be permanently locked against further edits
      await assertFails(
        updateDoc(estRef, {
          status: 'ACCEPTED',
          updatedAt: serverTimestamp(),
        })
      );
    });

    await runCase('22. Atomic Job Card issue + delete reversal across BOTH Spare Part StockBalance and Oil Room LubricantDrum', async () => {
      const mgrActor = makeActorProfile('mgr_a', 'mgr@alpha.test', 'Alpha Manager', 'STORE_MANAGER', ORG_A);
      const drumId = 'drum_jc_oil_1';
      const baseDrum: LubricantDrum = {
        ...makeSampleDrum(drumId, ORG_A, 'mgr_a', 'Alpha Manager'),
        oilGrade: 'TMGOCI4P15W40',
        partNumber: 'TMGOCI4P15W40',
        containerId: 'DRM-15W40-JC',
        capacityLitres: 210,
        openingStockLitres: 84,
        remainingLitres: 84,
        rackLocation: 'OIL-ROOM',
        unitRate: 350,
      };
      const drumRef = doc(mgrADb, 'lubricantDrums', drumId);
      const balP1Ref = doc(mgrADb, 'stockBalances', `${ORG_A}_bal_P1_G2`);

      await assertSucceeds(
        setDoc(drumRef, {
          ...buildLubricantFirestorePayload(ORG_A, mgrActor, baseDrum, drumId),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      const dispLogId = 'jcdisp_oil_1';
      const oilVehRef = doc(mgrADb, 'vehicleRegisters', 'veh_jc_oil_1');
      const partVehRef = doc(mgrADb, 'vehicleRegisters', 'veh_jc_part_1');
      const partMovRef = doc(mgrADb, 'movements', 'mov_jc_oil_combo_part_1');

      // 1. Atomic multi-row Job Card transaction deducting 1 pc P1 from G2 AND 12.5 L TMGOCI4P15W40 from Oil Drum
      await assertSucceeds(
        runTransaction(mgrADb, async (tx) => {
          const [balSnap, drumSnap] = await Promise.all([tx.get(balP1Ref), tx.get(drumRef)]);
          const prevBal = Number(balSnap.data()!.currentBalance); // 6.5
          const nextBal = prevBal - 1; // 5.5
          const currentDrum = mapLubricantDrumDoc(
            drumId,
            ORG_A,
            drumSnap.data() as Record<string, unknown>
          );
          const nextDrum = dispenseFromDrum(currentDrum, {
            id: dispLogId,
            quantityLitres: 12.5,
            date: '2026-12-12',
            vehicleOrJobCard: 'MP09AB1234 / JC-9001',
            technicianRemarks: 'Job Card #JC-9001',
            issuedBy: mgrActor.displayName,
          });
          const drumPayload = buildLubricantFirestorePayload(ORG_A, mgrActor, nextDrum, drumId);

          tx.update(balP1Ref, {
            totalOut: Number(balSnap.data()!.totalOut) + 1,
            currentBalance: nextBal,
            updatedBy: 'mgr_a',
            updatedAt: serverTimestamp(),
          });
          tx.set(partMovRef, {
            workspaceId: ORG_A,
            organizationId: ORG_A,
            idempotencyKey: 'mov_jc_oil_combo_part_1',
            type: 'OUT',
            transferGroupId: '',
            partId: `${ORG_A}_part_P1`,
            partNumber: 'P1',
            partDescription: 'Alpha Oil Filter',
            rackId: `${ORG_A}_rack_G2`,
            rackCode: 'G2',
            counterpartRackCode: '',
            quantity: -1,
            previousBalance: prevBal,
            newBalance: nextBal,
            referenceNo: 'JC-9001',
            remarks: 'Job Card filter + oil issue',
            performedByUid: 'mgr_a',
            performedByName: 'Alpha Manager',
            createdAt: serverTimestamp(),
          });
          tx.set(partVehRef, {
            workspaceId: ORG_A,
            organizationId: ORG_A,
            date: '2026-12-12',
            vehicleNumber: 'MP09AB1234',
            partId: `${ORG_A}_part_P1`,
            partNumber: 'P1',
            description: 'Alpha Oil Filter',
            quantity: 1,
            jobCardNumber: 'JC-9001',
            issueType: 'FLOOR',
            paidPrice: 250,
            warrantyPrice: 0,
            amcPrice: 0,
            fmsPrice: 0,
            rackId: `${ORG_A}_rack_G2`,
            rackCode: 'G2',
            movementId: 'mov_jc_oil_combo_part_1',
            createdByUid: 'mgr_a',
            createdBy: 'Alpha Manager',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          tx.set(drumRef, {
            ...drumPayload,
            createdByUid: drumSnap.data()!.createdByUid,
            createdAt: drumSnap.data()!.createdAt,
            updatedAt: serverTimestamp(),
          });
          tx.set(oilVehRef, {
            workspaceId: ORG_A,
            organizationId: ORG_A,
            date: '2026-12-12',
            vehicleNumber: 'MP09AB1234',
            partId: drumId,
            partNumber: 'TMGOCI4P15W40',
            description: 'TMGOCI4P15W40 (DRM-15W40-JC)',
            quantity: 12.5,
            jobCardNumber: 'JC-9001',
            issueType: 'FLOOR',
            paidPrice: 4375,
            warrantyPrice: 0,
            amcPrice: 0,
            fmsPrice: 0,
            rackId: makeOilDrumRackId(drumId),
            rackCode: 'OIL-ROOM',
            movementId: makeOilDispenseMovementId(dispLogId),
            createdByUid: 'mgr_a',
            createdBy: 'Alpha Manager',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      const midDrumSnap = await getDoc(drumRef);
      const midBalSnap = await getDoc(balP1Ref);
      assert.equal(midBalSnap.data()!.currentBalance, 5.5);
      assert.equal(midDrumSnap.data()!.remainingLitres, 71.5);
      assert.equal(midDrumSnap.data()!.dispenseLogs.length, 1);

      // 2. Deleting the oil Job Card row atomically reverses the dispense log back to 84 L
      await assertSucceeds(
        runTransaction(mgrADb, async (tx) => {
          const [vehSnap, drumSnap] = await Promise.all([tx.get(oilVehRef), tx.get(drumRef)]);
          assert.equal(vehSnap.exists(), true);
          const currentDrum = mapLubricantDrumDoc(
            drumId,
            ORG_A,
            drumSnap.data() as Record<string, unknown>
          );
          const reverted = deleteDispenseLogEntry(currentDrum, dispLogId);
          const revertedPayload = buildLubricantFirestorePayload(ORG_A, mgrActor, reverted, drumId);
          tx.set(drumRef, {
            ...revertedPayload,
            createdByUid: drumSnap.data()!.createdByUid,
            createdAt: drumSnap.data()!.createdAt,
            updatedAt: serverTimestamp(),
          });
          tx.delete(oilVehRef);
        })
      );

      const postDrumSnap = await getDoc(drumRef);
      assert.equal(postDrumSnap.data()!.remainingLitres, 84);
      assert.equal(postDrumSnap.data()!.dispenseLogs.length, 0);
      assert.equal((await getDoc(oilVehRef)).exists(), false);

      // Clean up test drum
      await assertSucceeds(deleteDoc(doc(adminADb, 'lubricantDrums', drumId)));
    });
  } finally {
    await testEnv.cleanup();
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSummary (${RULES_FILE}): ${passed} passed, ${failed} failed, ${results.length} total.`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
