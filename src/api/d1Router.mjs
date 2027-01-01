import {
  ApiRuleError,
  OWNER_ORGANIZATION_ID,
  buildAuditLogStmt,
  buildBumpOrgRevStmt,
  buildSoftDeleteRecordStmt,
  buildUpsertRecordStmt,
  deriveAccountStatus,
  ensureD1Schema,
  executeBatchedStatements,
  getOrgRev,
  getRecord,
  getSettingsDocId,
  isAdminRole,
  isPlatformOwnerEmail,
  isPlatformOwnerRole,
  isStoreOperatorRole,
  isVerifiedBootstrapOwnerIdentity,
  jsonResponse,
  listRecordsByWorkspace,
  makeIdempotencyKey,
  normalizeUserRole,
  parseRowJson,
  resolveActorOrgId,
  sanitizeText,
} from './d1Helpers.mjs';
import {
  RATE_LIMIT_MAX_IP,
  RATE_LIMIT_MAX_USER,
  checkRateLimit,
  getClientIp,
} from './d1RateLimiter.mjs';
import { verifyFirebaseIdToken } from './firebaseJwt.mjs';
import { extractInvoiceFromDataUrl } from './invoiceExtractor.mjs';
import {
  handleApproveStockAdjustmentRequestRpc,
  handleClearAllInventoryRpc,
  handleCreateEstimateRpc,
  handleDeleteEstimateRpc,
  handleDeleteLubricantDrumRpc,
  handleDeletePartRpc,
  handleDeleteRackRpc,
  handleDeleteStockBalanceRpc,
  handleDeleteVehicleEntryRpc,
  handleDuplicateEstimateRpc,
  handleExcelReconciliationRpc,
  handleExecuteStockOperationRpc,
  handleMarkEstimateConvertedRpc,
  handleMigrateLubricantDrumsRpc,
  handleRejectStockAdjustmentRequestRpc,
  handleRestoreBackupRpc,
  handleSaveCompanyProfileRpc,
  handleSaveJobCardDraftRpc,
  handleDeleteJobCardDraftRpc,
  handleSaveLubricantDrumRpc,
  handleSavePartRpc,
  handleSaveRackRpc,
  handleSaveSettingsRpc,
  handleSaveVehicleEntriesRpc,
  handleSubmitStockAdjustmentRequestRpc,
  handleUpdateDraftEstimateRpc,
  handleUpdateEstimateStatusRpc,
  handleUpdateRackMinStockRpc,
  handleUpdateVehicleEntryRpc,
  handleWriteAuditLogRpc,
} from './d1InventoryHandlers.mjs';

function buildNormalizedUserProfile(uid, raw, fallbackToken = null) {
  const email = String(raw?.email ?? fallbackToken?.email ?? '').trim().slice(0, 200);
  const emailVerified = fallbackToken ? Boolean(fallbackToken.emailVerified) : undefined;
  const isBootstrapOwner =
    fallbackToken !== null
      ? isVerifiedBootstrapOwnerIdentity(uid, email, emailVerified)
      : isPlatformOwnerEmail(email);

  const rawApproval = String(raw?.approvalStatus ?? '');
  const approvalStatus =
    rawApproval === 'pending' || rawApproval === 'approved' || rawApproval === 'rejected'
      ? rawApproval
      : 'approved';
  const active = raw ? raw.active !== false : isBootstrapOwner;
  const isExistingOwnerDoc =
    raw?.role === 'PLATFORM_OWNER' && active && approvalStatus === 'approved';
  const isOwner = isBootstrapOwner || isExistingOwnerDoc;
  const role = isOwner
    ? 'PLATFORM_OWNER'
    : normalizeUserRole(raw?.role, isBootstrapOwner ? email : undefined);
  const rawOrgId = String(raw?.organizationId ?? '').trim();
  const isLegacyActiveOwnerStaff = !rawOrgId && active && approvalStatus === 'approved';
  const organizationId = rawOrgId
    ? rawOrgId
    : isOwner || isLegacyActiveOwnerStaff
      ? OWNER_ORGANIZATION_ID
      : '';
  const accountStatus = isOwner
    ? 'ACTIVE'
    : deriveAccountStatus(raw?.accountStatus, active, approvalStatus);

  const displayNameFallback =
    fallbackToken?.displayName ||
    fallbackToken?.name ||
    (email.includes('@') ? email.split('@')[0] : 'User');

  return {
    uid,
    email,
    displayName: String(raw?.displayName ?? displayNameFallback).trim().slice(0, 120) || 'User',
    mobile: raw?.mobile ? String(raw.mobile) : undefined,
    role,
    organizationId,
    active: isOwner ? true : active,
    accountStatus,
    approvalStatus: isOwner ? 'approved' : approvalStatus,
    language: raw?.language === 'hi' ? 'hi' : 'en',
    theme:
      raw?.theme === 'light' || raw?.theme === 'dark' || raw?.theme === 'system'
        ? raw.theme
        : 'system',
    createdAt: raw?.createdAt ?? null,
    updatedAt: raw?.updatedAt ?? null,
  };
}

function generateOrganizationId(storeName) {
  const slug = String(storeName ?? '')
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

function buildPlatformAuditStmt(db, { actor, action, entityType, entityId, targetOrgId = '', summary, rev, nowIso }) {
  const auditId = makeIdempotencyKey('paudit');
  return buildUpsertRecordStmt(db, {
    col: 'platformAuditLogs',
    id: auditId,
    workspaceId: '__platform__',
    ownerUid: actor.uid,
    keyA: String(action ?? '').slice(0, 60),
    keyB: String(targetOrgId ?? '').slice(0, 80),
    rev,
    data: {
      id: auditId,
      action: String(action ?? '').slice(0, 60),
      entityType: String(entityType ?? '').slice(0, 40),
      entityId: String(entityId ?? '').slice(0, 128),
      targetOrgId: String(targetOrgId ?? '').slice(0, 80),
      summary: String(summary ?? '').slice(0, 300),
      actorUid: actor.uid,
      actorName: String(actor.displayName || actor.email || 'Owner').slice(0, 120),
      actorRole: actor.role,
      createdAt: nowIso,
    },
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  });
}

async function ensureOwnerBaseRecords(db, ownerProfile, nowIso) {
  const ownerOrgRec = await getRecord(db, 'organizations', OWNER_ORGANIZATION_ID);
  if (ownerOrgRec) return;
  const orgRev = (await getOrgRev(db, OWNER_ORGANIZATION_ID)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const stmts = [
    buildUpsertRecordStmt(db, {
      col: 'organizations',
      id: OWNER_ORGANIZATION_ID,
      workspaceId: OWNER_ORGANIZATION_ID,
      ownerUid: ownerProfile.uid,
      status: 'ACTIVE',
      rev: platRev,
      data: {
        id: OWNER_ORGANIZATION_ID,
        organizationId: OWNER_ORGANIZATION_ID,
        storeName: 'RackStock Main Store',
        adminUid: ownerProfile.uid,
        adminName: ownerProfile.displayName.slice(0, 120),
        adminEmail: ownerProfile.email.slice(0, 200),
        mobile: String(ownerProfile.mobile ?? '').slice(0, 30),
        address: 'Primary Owner Warehouse',
        status: 'ACTIVE',
        isOwnerStore: true,
        supportAccessGranted: false,
        supportAccessExpiresAt: null,
        approvedByUid: ownerProfile.uid,
      },
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ];

  const settingRec = await getRecord(db, 'settings', getSettingsDocId(OWNER_ORGANIZATION_ID));
  if (!settingRec) {
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'settings',
        id: getSettingsDocId(OWNER_ORGANIZATION_ID),
        workspaceId: OWNER_ORGANIZATION_ID,
        ownerUid: ownerProfile.uid,
        rev: orgRev,
        data: {
          id: getSettingsDocId(OWNER_ORGANIZATION_ID),
          workspaceId: OWNER_ORGANIZATION_ID,
          organizationId: OWNER_ORGANIZATION_ID,
          organizationName: 'RackStock Main Store',
          warehouseCode: 'WH-01',
          defaultMinStock: 5,
          lowStockAlertPercent: 20,
          updatedBy: ownerProfile.uid,
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      }),
      buildBumpOrgRevStmt(OWNER_ORGANIZATION_ID, orgRev, nowIso)(db)
    );
  }
  await executeBatchedStatements(db, stmts);
}

async function ensureUserProfileRecord(db, token, body = {}) {
  const nowIso = new Date().toISOString();
  const email = String(token.email ?? '').trim().slice(0, 200);
  const isOwner = isVerifiedBootstrapOwnerIdentity(token.uid, email, token.emailVerified);
  const requestedName = sanitizeText(
    body.displayName ?? token.displayName ?? token.name ?? '',
    { maxLength: 120 }
  );
  const displayName = requestedName || (email.includes('@') ? email.split('@')[0] : 'User');
  const savedLang = body.language === 'hi' ? 'hi' : 'en';
  const savedTheme =
    body.theme === 'light' || body.theme === 'dark' || body.theme === 'system'
      ? body.theme
      : 'system';

  const existing = await getRecord(db, 'users', token.uid);
  if (existing) {
    const normalized = buildNormalizedUserProfile(token.uid, existing.data, token);
    const needsOwnerRepair =
      isOwner &&
      (existing.data.role !== 'PLATFORM_OWNER' ||
        existing.data.organizationId !== OWNER_ORGANIZATION_ID ||
        existing.data.accountStatus !== 'ACTIVE' ||
        existing.data.active !== true);

    if (needsOwnerRepair) {
      const orgRev = (await getOrgRev(db, OWNER_ORGANIZATION_ID)) + 1;
      const platRev = (await getOrgRev(db, '__platform__')) + 1;
      await db.batch([
        buildUpsertRecordStmt(db, {
          col: 'users',
          id: token.uid,
          workspaceId: OWNER_ORGANIZATION_ID,
          ownerUid: token.uid,
          keyA: email.toLowerCase(),
          status: 'ACTIVE',
          active: 1,
          rev: platRev,
          data: {
            ...existing.data,
            uid: token.uid,
            email: normalized.email,
            displayName: normalized.displayName,
            role: 'PLATFORM_OWNER',
            organizationId: OWNER_ORGANIZATION_ID,
            active: true,
            accountStatus: 'ACTIVE',
            approvalStatus: 'approved',
          },
          createdAtIso: existing.row.created_at_iso,
          updatedAtIso: nowIso,
        }),
        buildBumpOrgRevStmt(OWNER_ORGANIZATION_ID, orgRev, nowIso)(db),
        buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
      ]);
    }
    if (normalized.role === 'PLATFORM_OWNER') {
      await ensureOwnerBaseRecords(db, normalized, nowIso);
    }
    return normalized;
  }

  const role = isOwner ? 'PLATFORM_OWNER' : 'STORE_STAFF';
  const active = isOwner;
  const approvalStatus = isOwner ? 'approved' : 'pending';
  const accountStatus = isOwner ? 'ACTIVE' : 'PENDING';
  const organizationId = isOwner ? OWNER_ORGANIZATION_ID : '';
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const userData = {
    uid: token.uid,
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
  };

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: token.uid,
      workspaceId: organizationId || '__pending__',
      ownerUid: token.uid,
      keyA: email.toLowerCase(),
      status: accountStatus,
      active: active ? 1 : 0,
      rev: platRev,
      data: userData,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);

  const createdProfile = { ...userData, createdAt: nowIso, updatedAt: nowIso };
  if (isOwner) {
    await ensureOwnerBaseRecords(db, createdProfile, nowIso);
  }
  return createdProfile;
}

async function handleRegisterStore(db, token, body) {
  const storeName = sanitizeText(body.storeName, { maxLength: 120 });
  const adminName = sanitizeText(body.adminName, { maxLength: 120 });
  const mobile = sanitizeText(body.mobile, { maxLength: 30 });
  const email = String(token.email || body.email || '').trim().toLowerCase().slice(0, 200);
  const address = sanitizeText(body.address, { maxLength: 300 });
  const language = body.language === 'hi' ? 'hi' : 'en';
  const theme =
    body.theme === 'light' || body.theme === 'dark' || body.theme === 'system'
      ? body.theme
      : 'system';

  if (storeName.length < 2) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Store Name must be at least 2 characters.');
  }
  if (adminName.length < 1) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Admin Name is required.');
  }
  if (mobile.length < 6) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'A valid Mobile Number is required.');
  }
  if (!email.includes('@')) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'A valid Email address is required.');
  }
  if (address.length < 2) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Store Address is required.');
  }
  if (isPlatformOwnerEmail(email)) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'This email is reserved for the Platform Owner account.');
  }

  const existingReg = await getRecord(db, 'storeRegistrations', token.uid);
  if (existingReg) {
    throw new ApiRuleError(409, 'INVALID_INPUT', 'A store registration request already exists for this account.');
  }

  const nowIso = new Date().toISOString();
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const regData = {
    id: token.uid,
    uid: token.uid,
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
  };
  const userData = {
    uid: token.uid,
    email,
    displayName: adminName,
    mobile,
    role: 'STORE_STAFF',
    organizationId: '',
    active: false,
    accountStatus: 'PENDING',
    approvalStatus: 'pending',
    language,
    theme,
  };

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'storeRegistrations',
      id: token.uid,
      workspaceId: '__platform__',
      ownerUid: token.uid,
      keyA: email,
      status: 'PENDING',
      active: 1,
      rev: platRev,
      data: regData,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: token.uid,
      workspaceId: '__pending__',
      ownerUid: token.uid,
      keyA: email,
      status: 'PENDING',
      active: 0,
      rev: platRev,
      data: userData,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);

  return {
    ok: true,
    profile: { ...userData, createdAt: nowIso, updatedAt: nowIso },
    registration: { ...regData, createdAt: nowIso, updatedAt: nowIso },
  };
}

async function loadActorProfile(db, token) {
  const existing = await getRecord(db, 'users', token.uid);
  if (!existing) {
    if (isVerifiedBootstrapOwnerIdentity(token.uid, token.email, token.emailVerified)) {
      return ensureUserProfileRecord(db, token);
    }
    throw new ApiRuleError(403, 'PROFILE_NOT_FOUND', 'User account profile was not found. Please sign in again.');
  }
  return buildNormalizedUserProfile(token.uid, existing.data, token);
}

async function handleUpdatePreferences(db, token, body) {
  const existing = await getRecord(db, 'users', token.uid);
  if (!existing) {
    throw new ApiRuleError(404, 'PROFILE_NOT_FOUND', 'User profile not found.');
  }
  const nowIso = new Date().toISOString();
  const nextData = { ...existing.data };
  if (body.displayName !== undefined) {
    const cleaned = sanitizeText(body.displayName, { maxLength: 120 });
    if (cleaned) nextData.displayName = cleaned;
  }
  if (body.language === 'en' || body.language === 'hi') {
    nextData.language = body.language;
  }
  if (body.theme === 'light' || body.theme === 'dark' || body.theme === 'system') {
    nextData.theme = body.theme;
  }
  const orgId = String(existing.row.workspace_id || nextData.organizationId || '__pending__');
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: token.uid,
      workspaceId: orgId,
      ownerUid: token.uid,
      keyA: existing.row.key_a,
      status: existing.row.status,
      active: existing.row.active,
      rev: platRev,
      data: nextData,
      createdAtIso: existing.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true, profile: buildNormalizedUserProfile(token.uid, nextData, token) };
}

// ============================================================================
// Platform & User Management RPC Handlers
// ============================================================================

async function handleApproveStoreRegistrationRpc(db, owner, input) {
  if (!isPlatformOwnerRole(owner.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can approve stores.');
  }
  const targetUid = String(input.uid ?? '').trim();
  if (!targetUid) throw new ApiRuleError(400, 'INVALID_INPUT', 'Registration UID is required.');

  const regRec = await getRecord(db, 'storeRegistrations', targetUid);
  if (!regRec) {
    throw new ApiRuleError(404, 'INVALID_INPUT', 'Registration request was not found.');
  }
  if (regRec.data.status === 'APPROVED') {
    throw new ApiRuleError(409, 'INVALID_INPUT', `This store registration was already approved (Org ID: ${String(regRec.data.organizationId)}).`);
  }

  const storeName = String(regRec.data.storeName ?? input.storeName ?? '').slice(0, 120);
  const adminName = String(regRec.data.adminName ?? input.adminName ?? '').slice(0, 120);
  const adminEmail = String(regRec.data.email ?? input.email ?? '').slice(0, 200);
  const mobile = String(regRec.data.mobile ?? input.mobile ?? '').slice(0, 30);
  const address = String(regRec.data.address ?? input.address ?? '').slice(0, 300);

  let orgId = generateOrganizationId(storeName);
  const existingOrg = await getRecord(db, 'organizations', orgId);
  if (existingOrg) {
    orgId = generateOrganizationId(`${storeName}${Date.now().toString(36).slice(-3)}`);
  }

  const userRec = await getRecord(db, 'users', targetUid);
  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, orgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const settingId = getSettingsDocId(orgId);

  const stmts = [
    buildUpsertRecordStmt(db, {
      col: 'organizations',
      id: orgId,
      workspaceId: orgId,
      ownerUid: targetUid,
      status: 'ACTIVE',
      rev: platRev,
      data: {
        id: orgId,
        organizationId: orgId,
        storeName,
        adminUid: targetUid,
        adminName,
        adminEmail,
        mobile,
        address,
        status: 'ACTIVE',
        isOwnerStore: false,
        supportAccessGranted: false,
        supportAccessExpiresAt: null,
        approvedByUid: owner.uid,
      },
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildUpsertRecordStmt(db, {
      col: 'settings',
      id: settingId,
      workspaceId: orgId,
      ownerUid: owner.uid,
      rev: orgRev,
      data: {
        id: settingId,
        workspaceId: orgId,
        organizationId: orgId,
        organizationName: storeName,
        warehouseCode: 'WH-01',
        defaultMinStock: 5,
        lowStockAlertPercent: 20,
        updatedBy: owner.uid,
      },
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: targetUid,
      workspaceId: orgId,
      ownerUid: targetUid,
      keyA: adminEmail.toLowerCase(),
      status: 'ACTIVE',
      active: 1,
      rev: platRev,
      data: {
        ...(userRec?.data ?? { language: 'en', theme: 'system' }),
        uid: targetUid,
        email: adminEmail,
        displayName: adminName,
        mobile,
        role: 'STORE_ADMIN',
        organizationId: orgId,
        active: true,
        accountStatus: 'ACTIVE',
        approvalStatus: 'approved',
      },
      createdAtIso: userRec?.row.created_at_iso ?? nowIso,
      updatedAtIso: nowIso,
    }),
    buildUpsertRecordStmt(db, {
      col: 'storeRegistrations',
      id: targetUid,
      workspaceId: '__platform__',
      ownerUid: targetUid,
      keyA: adminEmail.toLowerCase(),
      status: 'APPROVED',
      active: 1,
      rev: platRev,
      data: {
        ...regRec.data,
        status: 'APPROVED',
        organizationId: orgId,
        reviewedByUid: owner.uid,
        reviewedByName: owner.displayName.slice(0, 120),
        rejectionReason: '',
      },
      createdAtIso: regRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildPlatformAuditStmt(db, {
      actor: owner,
      action: 'STORE_APPROVED',
      entityType: 'organization',
      entityId: orgId,
      targetOrgId: orgId,
      summary: `Approved store "${storeName}" (${adminEmail}) with orgId ${orgId}`,
      rev: platRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ];

  await executeBatchedStatements(db, stmts);
  return { organizationId: orgId };
}

async function handleRejectStoreRegistrationRpc(db, owner, input) {
  if (!isPlatformOwnerRole(owner.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can reject stores.');
  }
  const targetUid = String(input.uid ?? '').trim();
  const reason = sanitizeText(input.rejectionReason ?? '', { maxLength: 300 });
  const regRec = await getRecord(db, 'storeRegistrations', targetUid);
  if (!regRec) {
    throw new ApiRuleError(404, 'INVALID_INPUT', 'Registration request not found.');
  }
  if (regRec.data.status === 'APPROVED') {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Cannot reject an already approved store. Suspend the store instead.');
  }
  const userRec = await getRecord(db, 'users', targetUid);
  const nowIso = new Date().toISOString();
  const platRev = (await getOrgRev(db, '__platform__')) + 1;

  const stmts = [
    buildUpsertRecordStmt(db, {
      col: 'storeRegistrations',
      id: targetUid,
      workspaceId: '__platform__',
      ownerUid: targetUid,
      keyA: regRec.row.key_a,
      status: 'REJECTED',
      active: 1,
      rev: platRev,
      data: {
        ...regRec.data,
        status: 'REJECTED',
        organizationId: '',
        reviewedByUid: owner.uid,
        reviewedByName: owner.displayName.slice(0, 120),
        rejectionReason: reason,
      },
      createdAtIso: regRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildPlatformAuditStmt(db, {
      actor: owner,
      action: 'STORE_REJECTED',
      entityType: 'storeRegistration',
      entityId: targetUid,
      targetOrgId: '',
      summary: `Rejected store registration "${regRec.data.storeName}" (${regRec.data.email})${reason ? `: ${reason}` : ''}`,
      rev: platRev,
      nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ];

  if (userRec) {
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'users',
        id: targetUid,
        workspaceId: '__pending__',
        ownerUid: targetUid,
        keyA: userRec.row.key_a,
        status: 'REJECTED',
        active: 0,
        rev: platRev,
        data: {
          ...userRec.data,
          active: false,
          accountStatus: 'REJECTED',
          approvalStatus: 'rejected',
          organizationId: '',
        },
        createdAtIso: userRec.row.created_at_iso,
        updatedAtIso: nowIso,
      })
    );
  }

  await executeBatchedStatements(db, stmts);
  return { ok: true };
}

async function handleSetOrganizationStatusRpc(db, owner, input) {
  if (!isPlatformOwnerRole(owner.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can change store status.');
  }
  const orgId = String(input.organizationId ?? '').trim();
  const nextStatus = input.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
  if (!orgId) throw new ApiRuleError(400, 'INVALID_INPUT', 'Organization ID is required.');
  if (orgId === OWNER_ORGANIZATION_ID) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Cannot suspend the Platform Owner master store.');
  }

  const orgRec = await getRecord(db, 'organizations', orgId);
  if (!orgRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Organization not found.');
  if (orgRec.data.isOwnerStore) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Cannot suspend the Platform Owner master store.');
  }

  const nowIso = new Date().toISOString();
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const orgRev = (await getOrgRev(db, orgId)) + 1;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'organizations',
      id: orgId,
      workspaceId: orgId,
      ownerUid: orgRec.row.owner_uid,
      status: nextStatus,
      rev: platRev,
      data: {
        ...orgRec.data,
        status: nextStatus,
        ...(nextStatus === 'SUSPENDED' ? { supportAccessGranted: false, supportAccessExpiresAt: null } : {}),
      },
      createdAtIso: orgRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildPlatformAuditStmt(db, {
      actor: owner,
      action: nextStatus === 'SUSPENDED' ? 'STORE_SUSPENDED' : 'STORE_REACTIVATED',
      entityType: 'organization',
      entityId: orgId,
      targetOrgId: orgId,
      summary: `${nextStatus === 'SUSPENDED' ? 'Suspended' : 'Reactivated'} store "${orgRec.data.storeName}" (${orgId})`,
      rev: platRev,
      nowIso,
    }),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
    buildBumpOrgRevStmt(orgId, orgRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleSetStoreSupportAccessRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  const orgId = String(input.organizationId ?? actorOrgId).trim();
  if (orgId !== actorOrgId) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You can only configure support access for your own store.');
  }
  const grant = Boolean(input.grant);
  const durationMinutes = Math.max(15, Math.min(240, Number(input.durationMinutes) || 60));
  const orgRec = await getRecord(db, 'organizations', orgId);
  if (!orgRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Organization not found.');

  const nowIso = new Date().toISOString();
  const expiresAt = grant ? new Date(Date.now() + durationMinutes * 60_000).toISOString() : null;
  const orgRev = (await getOrgRev(db, orgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const summary = grant
    ? `Store Admin granted temporary ${durationMinutes}-minute read-only support access for "${orgRec.data.storeName}"`
    : `Store Admin revoked support access for "${orgRec.data.storeName}"`;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'organizations',
      id: orgId,
      workspaceId: orgId,
      ownerUid: orgRec.row.owner_uid,
      status: orgRec.data.status || 'ACTIVE',
      rev: platRev,
      data: {
        ...orgRec.data,
        supportAccessGranted: grant,
        supportAccessExpiresAt: expiresAt,
      },
      createdAtIso: orgRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildPlatformAuditStmt(db, {
      actor,
      action: grant ? 'SUPPORT_ACCESS_GRANTED' : 'SUPPORT_ACCESS_REVOKED',
      entityType: 'organization',
      entityId: orgId,
      targetOrgId: orgId,
      summary,
      rev: platRev,
      nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: grant ? 'SUPPORT_ACCESS_GRANTED' : 'SUPPORT_ACCESS_REVOKED',
      entityType: 'organization',
      entityId: orgId,
      summary,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleEnsureOwnerOrgAndMigrateRpc(db, owner, input) {
  if (!isPlatformOwnerRole(owner.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can run owner migration.');
  }
  const nowIso = new Date().toISOString();
  const orgRec = await getRecord(db, 'organizations', OWNER_ORGANIZATION_ID);
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const stmts = [];
  let ownerOrgCreated = false;
  let migratedUsersCount = 0;

  if (!orgRec) {
    ownerOrgCreated = true;
    stmts.push(
      buildUpsertRecordStmt(db, {
        col: 'organizations',
        id: OWNER_ORGANIZATION_ID,
        workspaceId: OWNER_ORGANIZATION_ID,
        ownerUid: owner.uid,
        status: 'ACTIVE',
        rev: platRev,
        data: {
          id: OWNER_ORGANIZATION_ID,
          organizationId: OWNER_ORGANIZATION_ID,
          storeName: String(input.existingStoreName ?? '').trim().slice(0, 120) || 'RackStock Main Store',
          adminUid: owner.uid,
          adminName: owner.displayName.slice(0, 120),
          adminEmail: owner.email.slice(0, 200),
          mobile: String(owner.mobile ?? '').slice(0, 30),
          address: 'Primary Owner Warehouse',
          status: 'ACTIVE',
          isOwnerStore: true,
          supportAccessGranted: false,
          supportAccessExpiresAt: null,
          approvedByUid: owner.uid,
        },
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      })
    );
  }

  const allUsersRes = await db
    .prepare('SELECT col, id, workspace_id, owner_uid, key_a, key_b, status, active, rev, ver, deleted, data_json, created_at_iso, updated_at_iso FROM d1_records WHERE col = ? AND deleted = 0')
    .bind('users')
    .all();

  for (const row of allUsersRes.results ?? []) {
    const data = parseRowJson(row);
    if (!data) continue;
    const rawRole = String(data.role ?? '');
    const rawOrgId = String(data.organizationId ?? '').trim();
    const rawApproval = String(data.approvalStatus ?? '');
    const email = String(data.email ?? '');
    const isPendingOrRejected = rawApproval === 'pending' || rawApproval === 'rejected';
    if (rawOrgId && rawOrgId !== OWNER_ORGANIZATION_ID) continue;
    if (!rawOrgId && isPendingOrRejected && !isPlatformOwnerEmail(email)) continue;

    const canonicalRole = normalizeUserRole(rawRole, email);
    const isActive = data.active !== false;
    const canonicalStatus = isActive ? 'ACTIVE' : 'DEACTIVATED';
    if (
      rawOrgId !== OWNER_ORGANIZATION_ID ||
      rawRole !== canonicalRole ||
      String(data.accountStatus ?? '') !== canonicalStatus
    ) {
      migratedUsersCount += 1;
      stmts.push(
        buildUpsertRecordStmt(db, {
          col: 'users',
          id: row.id,
          workspaceId: OWNER_ORGANIZATION_ID,
          ownerUid: row.owner_uid || row.id,
          keyA: email.toLowerCase(),
          status: canonicalStatus,
          active: isActive ? 1 : 0,
          rev: platRev,
          data: {
            ...data,
            role: canonicalRole,
            organizationId: OWNER_ORGANIZATION_ID,
            accountStatus: canonicalStatus,
            approvalStatus: 'approved',
          },
          createdAtIso: row.created_at_iso,
          updatedAtIso: nowIso,
        })
      );
    }
  }

  const [parts, racks, balances, movements, vehicleRegisters] = await Promise.all([
    listRecordsByWorkspace(db, 'parts', OWNER_ORGANIZATION_ID),
    listRecordsByWorkspace(db, 'racks', OWNER_ORGANIZATION_ID),
    listRecordsByWorkspace(db, 'stockBalances', OWNER_ORGANIZATION_ID),
    listRecordsByWorkspace(db, 'movements', OWNER_ORGANIZATION_ID),
    listRecordsByWorkspace(db, 'vehicleRegisters', OWNER_ORGANIZATION_ID),
  ]);
  const totalUnitsInStock = balances.reduce((s, b) => s + (Number(b.data.currentBalance) || 0), 0);

  if (ownerOrgCreated || migratedUsersCount > 0) {
    const orgRev = (await getOrgRev(db, OWNER_ORGANIZATION_ID)) + 1;
    stmts.push(
      buildPlatformAuditStmt(db, {
        actor: owner,
        action: 'OWNER_ORG_MIGRATED',
        entityType: 'organization',
        entityId: OWNER_ORGANIZATION_ID,
        targetOrgId: OWNER_ORGANIZATION_ID,
        summary: `Migrated owner org (${migratedUsersCount} user(s)); verified ${parts.length} parts, ${balances.length} balances (${totalUnitsInStock} units)`,
        rev: platRev,
        nowIso,
      }),
      buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
      buildBumpOrgRevStmt(OWNER_ORGANIZATION_ID, orgRev, nowIso)(db)
    );
    await executeBatchedStatements(db, stmts);
  }

  return {
    ownerOrganizationId: OWNER_ORGANIZATION_ID,
    ownerOrgCreated,
    migratedUsersCount,
    verifiedCounts: {
      parts: parts.length,
      racks: racks.length,
      stockBalances: balances.length,
      totalUnitsInStock,
      movements: movements.length,
      vehicleRegisters: vehicleRegisters.length,
    },
    completedAt: nowIso,
  };
}

async function handleUpdateUserRoleOrStatusRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const targetUid = String(input.uid ?? '').trim();
  if (!targetUid) throw new ApiRuleError(400, 'INVALID_INPUT', 'User UID is required.');
  const targetRec = await getRecord(db, 'users', targetUid);
  if (!targetRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'Target user not found.');
  const target = buildNormalizedUserProfile(targetUid, targetRec.data);

  const actorOrgId = resolveActorOrgId(actor);
  const targetOrgId = (target.organizationId || actorOrgId).trim();
  const isSelfEdit = target.uid === actor.uid;

  if (actor.role !== 'PLATFORM_OWNER') {
    if (target.organizationId !== actorOrgId) {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'You can only manage staff accounts inside your own store.');
    }
    if (!isSelfEdit && (target.role === 'PLATFORM_OWNER' || target.role === 'STORE_ADMIN')) {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admins can only manage STORE_MANAGER and STORE_STAFF accounts.');
    }
    if (input.role !== undefined && input.role !== 'STORE_MANAGER' && input.role !== 'STORE_STAFF') {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admins can only assign STORE_MANAGER or STORE_STAFF roles.');
    }
    if (isSelfEdit && (input.role !== undefined || input.active !== undefined)) {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'You cannot modify your own role or active status.');
    }
  } else if (input.role === 'PLATFORM_OWNER' && !isSelfEdit) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Cannot assign PLATFORM_OWNER to another user.');
  }

  const nextData = { ...targetRec.data };
  if (!isSelfEdit) nextData.organizationId = targetOrgId;
  if (input.displayName !== undefined) {
    const cleaned = sanitizeText(input.displayName, { maxLength: 120 });
    if (!cleaned) throw new ApiRuleError(400, 'INVALID_INPUT', 'Display Name cannot be empty.');
    nextData.displayName = cleaned;
  }
  if (input.mobile !== undefined) {
    nextData.mobile = sanitizeText(input.mobile, { maxLength: 30 });
  }
  if (input.role !== undefined) nextData.role = input.role;
  if (input.active !== undefined) {
    nextData.active = Boolean(input.active);
    nextData.accountStatus = nextData.active ? 'ACTIVE' : 'DEACTIVATED';
    if (nextData.active && input.approvalStatus === undefined) {
      nextData.approvalStatus = 'approved';
    }
  }
  if (input.approvalStatus !== undefined) {
    nextData.approvalStatus = input.approvalStatus;
    if (input.approvalStatus === 'rejected') nextData.accountStatus = 'REJECTED';
    else if (input.approvalStatus === 'pending') nextData.accountStatus = 'PENDING';
  }

  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, actorOrgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  const stmts = [
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: targetUid,
      workspaceId: String(nextData.organizationId || targetOrgId || '__pending__'),
      ownerUid: targetUid,
      keyA: String(nextData.email ?? '').toLowerCase(),
      status: String(nextData.accountStatus ?? 'ACTIVE'),
      active: nextData.active !== false ? 1 : 0,
      rev: platRev,
      data: nextData,
      createdAtIso: targetRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId: actorOrgId,
      action: 'USER_ROLE_UPDATED',
      entityType: 'user',
      entityId: targetUid,
      summary: `Updated ${nextData.displayName ?? target.displayName}: role=${nextData.role ?? target.role}, active=${nextData.active ?? target.active}`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(actorOrgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ];
  await db.batch(stmts);
  return { ok: true };
}

async function handleApproveUserAccountRpc(db, actor, input) {
  if (!isPlatformOwnerRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can approve pending accounts.');
  }
  const targetUid = String(input.uid ?? '').trim();
  const role = String(input.role ?? 'STORE_STAFF');
  if (role === 'PLATFORM_OWNER') {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Cannot approve a user as PLATFORM_OWNER.');
  }
  const targetRec = await getRecord(db, 'users', targetUid);
  if (!targetRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'User not found.');
  const targetOrgId = String(targetRec.data.organizationId || resolveActorOrgId(actor)).trim();
  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, targetOrgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: targetUid,
      workspaceId: targetOrgId,
      ownerUid: targetUid,
      keyA: targetRec.row.key_a,
      status: 'ACTIVE',
      active: 1,
      rev: platRev,
      data: {
        ...targetRec.data,
        role,
        organizationId: targetOrgId,
        active: true,
        accountStatus: 'ACTIVE',
        approvalStatus: 'approved',
      },
      createdAtIso: targetRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId: resolveActorOrgId(actor),
      action: 'USER_APPROVED',
      entityType: 'user',
      entityId: targetUid,
      summary: `Approved user ${targetRec.data.email} (${targetRec.data.displayName}) as ${role}`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(targetOrgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleRejectUserAccountRpc(db, actor, input) {
  if (!isPlatformOwnerRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Only Platform Owner can reject pending accounts.');
  }
  const targetUid = String(input.uid ?? '').trim();
  const targetRec = await getRecord(db, 'users', targetUid);
  if (!targetRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'User not found.');
  const nowIso = new Date().toISOString();
  const actorOrgId = resolveActorOrgId(actor);
  const orgRev = (await getOrgRev(db, actorOrgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;

  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: targetUid,
      workspaceId: String(targetRec.data.organizationId || '__pending__'),
      ownerUid: targetUid,
      keyA: targetRec.row.key_a,
      status: 'REJECTED',
      active: 0,
      rev: platRev,
      data: {
        ...targetRec.data,
        active: false,
        accountStatus: 'REJECTED',
        approvalStatus: 'rejected',
      },
      createdAtIso: targetRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId: actorOrgId,
      action: 'USER_REJECTED',
      entityType: 'user',
      entityId: targetUid,
      summary: `Rejected account request for ${targetRec.data.email} (${targetRec.data.displayName})`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(actorOrgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleCreateUserProfileRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const orgId = resolveActorOrgId(actor);
  const uid = String(input.uid ?? '').trim();
  const email = String(input.email ?? '').trim().toLowerCase().slice(0, 200);
  const displayName = sanitizeText(input.displayName, { maxLength: 120 });
  const mobile = sanitizeText(input.mobile ?? '', { maxLength: 30 });
  const role = String(input.role ?? 'STORE_STAFF');

  if (!uid || !email || !displayName) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'UID, email, and display name are required.');
  }
  if (role === 'PLATFORM_OWNER') {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Cannot create another Platform Owner account.');
  }
  if (actor.role !== 'PLATFORM_OWNER' && role !== 'STORE_MANAGER' && role !== 'STORE_STAFF') {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admins can only create STORE_MANAGER or STORE_STAFF accounts.');
  }

  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, orgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: uid,
      workspaceId: orgId,
      ownerUid: uid,
      keyA: email,
      status: 'ACTIVE',
      active: 1,
      rev: platRev,
      data: {
        uid,
        email,
        displayName,
        mobile,
        role,
        organizationId: orgId,
        active: true,
        accountStatus: 'ACTIVE',
        approvalStatus: 'approved',
        language: 'en',
        theme: 'system',
      },
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId,
      action: 'USER_ACCOUNT_CREATED',
      entityType: 'user',
      entityId: uid,
      summary: `Created Firebase Auth & profile account for ${email} (${role}) in store ${orgId}`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(orgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleResetUserAccountRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  const targetUid = String(input.uid ?? '').trim();
  const targetRec = await getRecord(db, 'users', targetUid);
  if (!targetRec) throw new ApiRuleError(404, 'INVALID_INPUT', 'User not found.');
  const targetOrgId = String(targetRec.data.organizationId ?? '').trim();
  if (actor.role !== 'PLATFORM_OWNER' && targetOrgId !== actorOrgId) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'You can only reset users inside your own store.');
  }
  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, actorOrgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  await db.batch([
    buildUpsertRecordStmt(db, {
      col: 'users',
      id: targetUid,
      workspaceId: targetOrgId || actorOrgId,
      ownerUid: targetUid,
      keyA: targetRec.row.key_a,
      status: targetRec.row.status,
      active: targetRec.row.active,
      rev: platRev,
      data: {
        ...targetRec.data,
        organizationId: targetOrgId || actorOrgId,
        language: 'en',
        theme: 'system',
      },
      createdAtIso: targetRec.row.created_at_iso,
      updatedAtIso: nowIso,
    }),
    buildAuditLogStmt(db, {
      actor,
      orgId: actorOrgId,
      action: 'USER_ACCOUNT_RESET',
      entityType: 'user',
      entityId: targetUid,
      summary: `Reset account preferences for ${targetRec.data.email}`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(actorOrgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { ok: true };
}

async function handleDeleteUserAccountRpc(db, actor, input) {
  if (!isAdminRole(actor.role)) {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admin permission required.');
  }
  const targetUid = String(input.uid ?? '').trim();
  if (!targetUid) throw new ApiRuleError(400, 'INVALID_INPUT', 'User UID is required.');
  if (targetUid === actor.uid) {
    throw new ApiRuleError(400, 'INVALID_INPUT', 'You cannot delete your own account.');
  }
  const targetRec = await getRecord(db, 'users', targetUid);
  if (!targetRec) return { authRemovalRequired: true, serverManaged: false };
  const target = buildNormalizedUserProfile(targetUid, targetRec.data);
  if (target.role === 'PLATFORM_OWNER') {
    throw new ApiRuleError(403, 'INVALID_INPUT', 'Cannot delete the Platform Owner account.');
  }
  const actorOrgId = resolveActorOrgId(actor);
  if (actor.role !== 'PLATFORM_OWNER') {
    if (target.organizationId !== actorOrgId) {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'You can only delete staff accounts inside your own store.');
    }
    if (target.role === 'STORE_ADMIN') {
      throw new ApiRuleError(403, 'INVALID_INPUT', 'Store Admins can only delete STORE_MANAGER or STORE_STAFF accounts.');
    }
  }
  const nowIso = new Date().toISOString();
  const orgRev = (await getOrgRev(db, actorOrgId)) + 1;
  const platRev = (await getOrgRev(db, '__platform__')) + 1;
  await db.batch([
    buildSoftDeleteRecordStmt(db, { col: 'users', id: targetUid, rev: platRev, nowIso }),
    buildAuditLogStmt(db, {
      actor,
      orgId: actorOrgId,
      action: 'USER_ACCOUNT_DELETED',
      entityType: 'user',
      entityId: targetUid,
      summary: `Removed store profile for ${target.email} (store access revoked immediately)`,
      rev: orgRev,
      nowIso,
    }),
    buildBumpOrgRevStmt(actorOrgId, orgRev, nowIso)(db),
    buildBumpOrgRevStmt('__platform__', platRev, nowIso)(db),
  ]);
  return { authRemovalRequired: true, serverManaged: false };
}

// ============================================================================
// Sync Endpoint (1-row revision check + incremental delta / deferred scope fetch)
// ============================================================================

async function handleSync(db, url, token) {
  const profile = await loadActorProfile(db, token);
  let myRegistration = null;
  if (!profile.active) {
    const regRec = await getRecord(db, 'storeRegistrations', profile.uid);
    if (regRec) myRegistration = regRec.data;
    return jsonResponse({
      ok: true,
      unchanged: false,
      suspended: false,
      orgRev: 0,
      platformRev: 0,
      profile,
      organization: null,
      myRegistration,
      scopesIncluded: [],
      fullScopes: [],
      deltaScopes: [],
      collections: {},
      deletedIds: {},
    });
  }

  const orgId = String(profile.organizationId ?? '').trim();
  const orgRec = orgId.length >= 3 ? await getRecord(db, 'organizations', orgId) : null;
  const organization = orgRec ? orgRec.data : null;

  if (!isPlatformOwnerRole(profile.role) && organization && organization.status === 'SUSPENDED') {
    return jsonResponse({
      ok: true,
      unchanged: false,
      suspended: true,
      orgRev: 0,
      platformRev: 0,
      profile,
      organization,
      myRegistration: null,
      scopesIncluded: [],
      fullScopes: [],
      deltaScopes: [],
      collections: {},
      deletedIds: {},
    });
  }

  const sinceRev = Math.max(0, Number.parseInt(url.searchParams.get('sinceRev') || '0', 10) || 0);
  const sincePlatRev = Math.max(0, Number.parseInt(url.searchParams.get('platformRev') || '0', 10) || 0);
  const requestedRaw = (url.searchParams.get('scopes') || 'core')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const knownSet = new Set(
    (url.searchParams.get('knownScopes') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const isOwner = isPlatformOwnerRole(profile.role);
  const isAdmin = isAdminRole(profile.role);
  const isOperator = isStoreOperatorRole(profile.role);

  const allowedScopes = requestedRaw.filter((s) => {
    if (s === 'core' || s === 'vehicle' || s === 'estimates') return orgId.length >= 3;
    if (s === 'audit') return orgId.length >= 3 && isOperator;
    if (s === 'users') return orgId.length >= 3 && isAdmin;
    if (s === 'platform') return isOwner;
    return false;
  });

  const [orgRev, platRev] = await Promise.all([
    orgId.length >= 3 ? getOrgRev(db, orgId) : Promise.resolve(0),
    isOwner || allowedScopes.includes('users') ? getOrgRev(db, '__platform__') : Promise.resolve(0),
  ]);

  const orgDeltaActive = sinceRev > 0;
  const orgRevChanged = orgRev !== sinceRev;
  const platRevChanged = platRev !== sincePlatRev;

  const fullScopes = [];
  const deltaScopes = [];

  for (const scope of allowedScopes) {
    if (scope === 'platform') {
      if (!knownSet.has('platform') || sincePlatRev === 0 || platRevChanged) {
        fullScopes.push('platform');
      }
      continue;
    }
    if (scope === 'users') {
      if (!knownSet.has('users') || sinceRev === 0 || orgRevChanged || platRevChanged) {
        fullScopes.push('users');
      }
      continue;
    }
    if (!knownSet.has(scope) || !orgDeltaActive) {
      fullScopes.push(scope);
    } else if (orgRevChanged) {
      deltaScopes.push(scope);
    }
  }

  if (fullScopes.length === 0 && deltaScopes.length === 0) {
    return jsonResponse({
      ok: true,
      unchanged: true,
      suspended: false,
      orgRev,
      platformRev: platRev,
      profile,
      organization,
      myRegistration: null,
      scopesIncluded: allowedScopes,
      fullScopes: [],
      deltaScopes: [],
      collections: {},
      deletedIds: {},
    });
  }

  const collections = {};
  const deletedIds = {};

  const SCOPE_TO_ORG_COLS = {
    core: ['parts', 'racks', 'stockBalances', 'movements', 'settings', 'lubricantDrums', 'stockAdjustmentRequests'],
    vehicle: ['vehicleRegisters', 'jobCardDrafts'],
    estimates: ['estimates'],
    audit: ['auditLogs'],
  };

  const fullOrgCols = [];
  const deltaOrgCols = [];
  for (const s of fullScopes) {
    if (SCOPE_TO_ORG_COLS[s]) fullOrgCols.push(...SCOPE_TO_ORG_COLS[s]);
  }
  for (const s of deltaScopes) {
    if (SCOPE_TO_ORG_COLS[s]) deltaOrgCols.push(...SCOPE_TO_ORG_COLS[s]);
  }

  const selectCols =
    'SELECT col, id, workspace_id, owner_uid, deleted, rev, data_json, created_at_iso, updated_at_iso FROM d1_records';

  const queries = [];

  if (fullOrgCols.length > 0) {
    const placeholders = fullOrgCols.map(() => '?').join(', ');
    queries.push(
      db
        .prepare(`${selectCols} WHERE workspace_id = ? AND deleted = 0 AND col IN (${placeholders})`)
        .bind(orgId, ...fullOrgCols)
        .all()
        .then((res) => ({ kind: 'full', rows: res.results ?? [] }))
    );
  }

  if (deltaOrgCols.length > 0) {
    const placeholders = deltaOrgCols.map(() => '?').join(', ');
    queries.push(
      db
        .prepare(`${selectCols} WHERE workspace_id = ? AND rev > ? AND col IN (${placeholders})`)
        .bind(orgId, sinceRev, ...deltaOrgCols)
        .all()
        .then((res) => ({ kind: 'delta', rows: res.results ?? [] }))
    );
  }

  if (fullScopes.includes('users')) {
    if (isOwner) {
      queries.push(
        db
          .prepare(`${selectCols} WHERE col = 'users' AND deleted = 0`)
          .all()
          .then((res) => ({ kind: 'full', rows: res.results ?? [] }))
      );
    } else {
      queries.push(
        db
          .prepare(`${selectCols} WHERE col = 'users' AND workspace_id = ? AND deleted = 0`)
          .bind(orgId)
          .all()
          .then((res) => ({ kind: 'full', rows: res.results ?? [] }))
      );
    }
  }

  if (fullScopes.includes('platform')) {
    queries.push(
      db
        .prepare(`${selectCols} WHERE col IN ('organizations', 'storeRegistrations') AND deleted = 0`)
        .all()
        .then((res) => ({ kind: 'full', rows: res.results ?? [] })),
      db
        .prepare(`${selectCols} WHERE col = 'platformAuditLogs' AND deleted = 0 ORDER BY created_at_iso DESC LIMIT 300`)
        .all()
        .then((res) => ({ kind: 'full', rows: res.results ?? [] }))
    );
  }

  const results = await Promise.all(queries);

  for (const batchResult of results) {
    for (const row of batchResult.rows) {
      const col = row.col;
      if (row.deleted) {
        if (!deletedIds[col]) deletedIds[col] = [];
        deletedIds[col].push(row.id);
        continue;
      }
      const parsed = parseRowJson(row);
      if (!parsed) continue;
      if (col === 'users') {
        const normalizedUser = buildNormalizedUserProfile(row.id, parsed);
        if (!collections.users) collections.users = [];
        collections.users.push(normalizedUser);
      } else {
        if (!collections[col]) collections[col] = [];
        collections[col].push(parsed);
      }
    }
  }

  // Enforce auditLogs cap (500 most recent) when returned full
  if (fullScopes.includes('audit') && Array.isArray(collections.auditLogs) && collections.auditLogs.length > 500) {
    collections.auditLogs.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    collections.auditLogs = collections.auditLogs.slice(0, 500);
  }

  return jsonResponse({
    ok: true,
    unchanged: false,
    suspended: false,
    orgRev,
    platformRev: platRev,
    profile,
    organization,
    myRegistration: null,
    scopesIncluded: allowedScopes,
    fullScopes,
    deltaScopes,
    collections,
    deletedIds,
  });
}

// ============================================================================
// Main Request Dispatcher
// ============================================================================

const MAX_JSON_BODY_BYTES = 6 * 1024 * 1024;

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > MAX_JSON_BODY_BYTES) {
    throw new ApiRuleError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds 5 MB limit.');
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw new ApiRuleError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds 5 MB limit.');
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new ApiRuleError(400, 'INVALID_INPUT', 'JSON object body is required.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof ApiRuleError) throw err;
    throw new ApiRuleError(400, 'INVALID_INPUT', 'Invalid JSON request body.');
  }
}

export async function handleD1ApiRequest(request, db, options = {}) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const projectId = String(options.projectId || 'instant-badge-94cnq').trim();

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      },
    });
  }

  const ipCheck = checkRateLimit(`ip:${getClientIp(request)}`, RATE_LIMIT_MAX_IP);
  if (!ipCheck.allowed) {
    return jsonResponse(
      {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please wait a moment and retry.',
      },
      429,
      { 'Retry-After': String(ipCheck.retryAfterSec) }
    );
  }

  if (request.method === 'POST' && pathname === '/api/extract-invoice') {
    try {
      const authHeader = request.headers.get('authorization') || '';
      const tokenString = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!tokenString) {
        throw new ApiRuleError(401, 'UNAUTHENTICATED', 'Authentication Bearer token is required.');
      }
      let verifiedToken;
      try {
        verifiedToken = await verifyFirebaseIdToken(tokenString, projectId);
      } catch (authErr) {
        const msg =
          authErr instanceof Error ? authErr.message : 'Invalid or expired authentication token.';
        throw new ApiRuleError(401, 'UNAUTHENTICATED', msg);
      }

      const extractUid = String(verifiedToken?.uid ?? '').trim();
      if (extractUid) {
        const extractLimit = checkRateLimit(`extract:${extractUid}`, 20);
        if (!extractLimit.allowed) {
          return jsonResponse(
            {
              ok: false,
              code: 'RATE_LIMITED',
              message: 'Too many invoice scans in a short time. Please wait a moment and retry.',
            },
            429,
            { 'Retry-After': String(extractLimit.retryAfterSec) }
          );
        }
      }

      const body = await readJsonBody(request);
      const apiKey =
        options.geminiApiKey ||
        (typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : '');
      const data = await extractInvoiceFromDataUrl({
        dataUrl: body.dataUrl,
        apiKey,
      });
      return jsonResponse({ ok: true, data });
    } catch (err) {
      if (err instanceof ApiRuleError) {
        return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status);
      }
      const status =
        typeof err?.status === 'number' && err.status >= 400 && err.status < 600
          ? err.status
          : 400;
      const code = typeof err?.code === 'string' ? err.code : 'INVOICE_EXTRACTION_FAILED';
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Could not extract invoice details automatically. You can enter them manually.';
      if (status >= 500) {
        console.error('[Invoice Extract Error]', err);
      }
      return jsonResponse({ ok: false, code, message }, status);
    }
  }

  if (!db) {
    return jsonResponse(
      {
        ok: false,
        code: 'D1_NOT_BOUND',
        message: 'Cloudflare D1 database binding (DB) is not configured yet. Create a D1 database and bind it as DB in wrangler.jsonc.',
      },
      503
    );
  }

  try {
    await ensureD1Schema(db);

    if (request.method === 'GET' && pathname === '/api/health') {
      await db.prepare('SELECT 1 AS ok').first();
      return jsonResponse({ ok: true, backend: 'd1' });
    }

    const authHeader = request.headers.get('authorization') || '';
    const tokenString = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!tokenString) {
      throw new ApiRuleError(401, 'UNAUTHENTICATED', 'Authentication Bearer token is required.');
    }
    let verifiedToken;
    try {
      verifiedToken = await verifyFirebaseIdToken(tokenString, projectId);
    } catch (authErr) {
      const msg = authErr instanceof Error ? authErr.message : 'Invalid or expired authentication token.';
      throw new ApiRuleError(401, 'UNAUTHENTICATED', msg);
    }

    const userUid = String(verifiedToken?.uid ?? '').trim();
    if (userUid) {
      const userCheck = checkRateLimit(`uid:${userUid}`, RATE_LIMIT_MAX_USER);
      if (!userCheck.allowed) {
        return jsonResponse(
          {
            ok: false,
            code: 'RATE_LIMITED',
            message: 'Too many requests from your account. Please slow down and retry.',
          },
          429,
          { 'Retry-After': String(userCheck.retryAfterSec) }
        );
      }
    }

    if (request.method === 'POST' && pathname === '/api/auth/ensure-profile') {
      const body = await readJsonBody(request);
      const profile = await ensureUserProfileRecord(db, verifiedToken, body);
      return jsonResponse({ ok: true, profile });
    }

    if (request.method === 'POST' && pathname === '/api/auth/register-store') {
      const body = await readJsonBody(request);
      const res = await handleRegisterStore(db, verifiedToken, body);
      return jsonResponse(res);
    }

    if (request.method === 'POST' && pathname === '/api/profile/preferences') {
      const body = await readJsonBody(request);
      const res = await handleUpdatePreferences(db, verifiedToken, body);
      return jsonResponse(res);
    }

    if (request.method === 'GET' && pathname === '/api/sync') {
      return await handleSync(db, url, verifiedToken);
    }

    if (request.method === 'POST' && pathname === '/api/rpc') {
      const body = await readJsonBody(request);
      const action = String(body.action ?? '').trim();
      const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};

      const actor = await loadActorProfile(db, verifiedToken);
      if (!actor.active) {
        throw new ApiRuleError(403, 'ACCOUNT_INACTIVE', 'Your account is not active.');
      }
      const actorOrgId = String(actor.organizationId ?? '').trim();
      if (!isPlatformOwnerRole(actor.role) && actorOrgId.length >= 3) {
        const orgRec = await getRecord(db, 'organizations', actorOrgId);
        if (orgRec && orgRec.data.status === 'SUSPENDED') {
          throw new ApiRuleError(403, 'STORE_SUSPENDED', 'Your store organization is currently suspended.');
        }
      }

      const RPC_MAP = {
        savePart: handleSavePartRpc,
        deleteStockBalance: handleDeleteStockBalanceRpc,
        deletePart: handleDeletePartRpc,
        saveRack: handleSaveRackRpc,
        deleteRack: handleDeleteRackRpc,
        updateRackMinStock: handleUpdateRackMinStockRpc,
        executeStockOperation: handleExecuteStockOperationRpc,
        submitStockAdjustmentRequest: handleSubmitStockAdjustmentRequestRpc,
        approveStockAdjustmentRequest: handleApproveStockAdjustmentRequestRpc,
        rejectStockAdjustmentRequest: handleRejectStockAdjustmentRequestRpc,
        applyExcelReconciliation: handleExcelReconciliationRpc,
        saveLubricantDrum: handleSaveLubricantDrumRpc,
        deleteLubricantDrum: handleDeleteLubricantDrumRpc,
        migrateLubricantDrums: handleMigrateLubricantDrumsRpc,
        saveVehicleEntries: handleSaveVehicleEntriesRpc,
        updateVehicleEntry: handleUpdateVehicleEntryRpc,
        deleteVehicleEntry: handleDeleteVehicleEntryRpc,
        saveJobCardDraft: handleSaveJobCardDraftRpc,
        deleteJobCardDraft: handleDeleteJobCardDraftRpc,
        createEstimate: handleCreateEstimateRpc,
        updateDraftEstimate: handleUpdateDraftEstimateRpc,
        updateEstimateStatus: handleUpdateEstimateStatusRpc,
        duplicateEstimate: handleDuplicateEstimateRpc,
        markEstimateConverted: handleMarkEstimateConvertedRpc,
        deleteEstimate: handleDeleteEstimateRpc,
        saveSettings: handleSaveSettingsRpc,
        saveCompanyProfile: handleSaveCompanyProfileRpc,
        restoreBackup: handleRestoreBackupRpc,
        clearAllInventory: handleClearAllInventoryRpc,
        writeAuditLog: handleWriteAuditLogRpc,
        approveStoreRegistration: handleApproveStoreRegistrationRpc,
        rejectStoreRegistration: handleRejectStoreRegistrationRpc,
        setOrganizationStatus: handleSetOrganizationStatusRpc,
        setStoreSupportAccess: handleSetStoreSupportAccessRpc,
        ensureOwnerOrganizationAndMigrate: handleEnsureOwnerOrgAndMigrateRpc,
        updateUserRoleOrStatus: handleUpdateUserRoleOrStatusRpc,
        approveUserAccount: handleApproveUserAccountRpc,
        rejectUserAccount: handleRejectUserAccountRpc,
        createUserProfile: handleCreateUserProfileRpc,
        resetUserAccount: handleResetUserAccountRpc,
        deleteUserAccount: handleDeleteUserAccountRpc,
      };

      const handler = RPC_MAP[action];
      if (!handler) {
        throw new ApiRuleError(404, 'UNKNOWN_RPC_ACTION', `Unsupported action: ${action}`);
      }

      const data = await handler(db, actor, payload);
      return jsonResponse({ ok: true, data });
    }

    return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'API route not found.' }, 404);
  } catch (err) {
    if (err instanceof ApiRuleError) {
      return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status);
    }
    const status = typeof err?.status === 'number' ? err.status : 500;
    const code = typeof err?.code === 'string' ? err.code : 'INTERNAL_ERROR';
    const message = status >= 500 ? 'Internal database error. Please retry.' : (err?.message || 'Request failed.');
    if (status >= 500) {
      console.error('[D1 API Error]', err);
    }
    return jsonResponse({ ok: false, code, message }, status);
  }
}
