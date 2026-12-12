/**
 * Server-side user deletion handler for RackStock.
 *
 * Designed around dependency-injected Firebase Admin Auth and Firestore clients so:
 * - Zero Admin SDK credentials or service-account secrets exist in client code.
 * - All caller identity, revocation, role, organization, self-deletion, Platform Owner,
 *   cross-store, and two-phase failure/retry invariants are deterministically unit-testable.
 */

export const PROVISIONED_OWNER_UID_EMAIL_MAP: Readonly<Record<string, string>> = {
  yad72F0KCCUY0RFhbDlSAbo10In2: 'arvindsolanki7746@gmail.com',
};

export const PLATFORM_OWNER_EMAIL_LIST = [
  'arvindrasolanki4915@gmail.com',
  'arvindsolanki7746@gmail.com',
] as const;

export const DEFAULT_OWNER_ORG_ID = 'rackstock-main';

export interface DecodedCallerToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export interface ServerUserProfileRecord {
  uid?: string;
  email?: string;
  displayName?: string;
  role?: string;
  organizationId?: string;
  active?: boolean;
  accountStatus?: string;
  approvalStatus?: string;
}

export interface ServerOrganizationRecord {
  organizationId?: string;
  storeName?: string;
  status?: string;
}

export interface ServerAuthUserRecord {
  uid: string;
  email?: string;
  disabled?: boolean;
}

export interface DeleteUserRequestLike {
  method: string;
  authorizationHeader?: string | null;
  body: unknown;
}

export interface DeleteUserResponsePayload {
  ok: boolean;
  code: string;
  message: string;
  targetUid?: string;
  authDisabled?: boolean;
  authDeleted?: boolean;
  firestoreDeleted?: boolean;
  retryable?: boolean;
}

export interface DeleteUserHttpResult {
  status: number;
  payload: DeleteUserResponsePayload;
}

export interface DeleteUserAdminDeps {
  verifyIdToken: (idToken: string) => Promise<DecodedCallerToken>;
  getUserProfileDoc: (uid: string) => Promise<ServerUserProfileRecord | null>;
  getOrganizationDoc: (orgId: string) => Promise<ServerOrganizationRecord | null>;
  getAuthUser: (uid: string) => Promise<ServerAuthUserRecord | null>;
  disableAuthUserAndRevokeTokens: (uid: string) => Promise<{ alreadyMissing: boolean }>;
  deleteAuthUser: (uid: string) => Promise<{ alreadyMissing: boolean }>;
  deleteUserProfileDoc: (uid: string) => Promise<void>;
  writeAuditLog?: (entry: {
    actorUid: string;
    actorEmail: string;
    actorName: string;
    actorRole: string;
    targetOrgId: string;
    targetUid: string;
    summary: string;
  }) => Promise<void>;
}

function cleanEmail(email: string | null | undefined): string {
  return String(email ?? '').trim().toLowerCase();
}

export function isPlatformOwnerEmailAddress(email: string | null | undefined): boolean {
  const normalized = cleanEmail(email);
  if (!normalized) return false;
  return PLATFORM_OWNER_EMAIL_LIST.some((candidate) => candidate.toLowerCase() === normalized);
}

export function isVerifiedBootstrapOwner(token: DecodedCallerToken): boolean {
  const email = cleanEmail(token.email);
  if (!email) return false;
  if (isPlatformOwnerEmailAddress(email) && token.email_verified === true) {
    return true;
  }
  const uid = String(token.uid ?? '').trim();
  return Boolean(uid && PROVISIONED_OWNER_UID_EMAIL_MAP[uid] === email);
}

export function isUserNotFoundAuthError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = String((err as { code?: unknown }).code ?? '');
    if (code === 'auth/user-not-found') return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.includes('auth/user-not-found');
}

function isCallerAccountActive(profile: ServerUserProfileRecord): boolean {
  if (profile.active !== true) return false;
  const status = String(profile.accountStatus ?? '').trim().toUpperCase();
  if (
    status === 'SUSPENDED' ||
    status === 'DEACTIVATED' ||
    status === 'REJECTED' ||
    status === 'PENDING'
  ) {
    return false;
  }
  const approval = String(profile.approvalStatus ?? '').trim().toLowerCase();
  if (approval === 'pending' || approval === 'rejected') {
    return false;
  }
  return true;
}

function isValidTargetUid(uid: unknown): uid is string {
  if (typeof uid !== 'string') return false;
  const trimmed = uid.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !trimmed.includes('/');
}

export async function executeServerUserDeletion(
  req: DeleteUserRequestLike,
  deps: DeleteUserAdminDeps
): Promise<DeleteUserHttpResult> {
  if (String(req.method || '').toUpperCase() !== 'POST') {
    return {
      status: 405,
      payload: {
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        message: 'Only POST requests are supported.',
      },
    };
  }

  const authHeader = String(req.authorizationHeader ?? '').trim();
  if (!authHeader.startsWith('Bearer ')) {
    return {
      status: 401,
      payload: {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: 'Missing Firebase ID Bearer token.',
      },
    };
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return {
      status: 401,
      payload: {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: 'Empty Firebase ID Bearer token.',
      },
    };
  }

  let callerToken: DecodedCallerToken;
  try {
    callerToken = await deps.verifyIdToken(idToken);
  } catch {
    return {
      status: 401,
      payload: {
        ok: false,
        code: 'INVALID_OR_REVOKED_TOKEN',
        message: 'Caller session could not be verified or has been revoked.',
      },
    };
  }

  const callerUid = String(callerToken.uid ?? '').trim();
  if (!callerUid) {
    return {
      status: 401,
      payload: {
        ok: false,
        code: 'INVALID_TOKEN_UID',
        message: 'Verified caller token has no UID.',
      },
    };
  }

  const rawBody =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : null;
  const rawTargetUid = rawBody?.targetUid;
  if (!isValidTargetUid(rawTargetUid)) {
    return {
      status: 400,
      payload: {
        ok: false,
        code: 'INVALID_TARGET_UID',
        message: 'A valid targetUid string is required.',
      },
    };
  }
  const targetUid = rawTargetUid.trim();

  if (targetUid === callerUid) {
    return {
      status: 400,
      payload: {
        ok: false,
        code: 'SELF_DELETION_FORBIDDEN',
        message: 'You cannot delete your own account.',
      },
    };
  }

  // Verify caller authorization from server-side Firestore profile & token claims
  const bootstrapOwner = isVerifiedBootstrapOwner(callerToken);
  const callerProfile = await deps.getUserProfileDoc(callerUid);

  if (!bootstrapOwner) {
    if (!callerProfile) {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'CALLER_PROFILE_MISSING',
          message: 'Caller account is not provisioned for RackStock user management.',
        },
      };
    }
    if (!isCallerAccountActive(callerProfile)) {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'CALLER_INACTIVE',
          message: 'Inactive or suspended accounts cannot delete users.',
        },
      };
    }
  }

  const normalizedCallerRole = bootstrapOwner
    ? 'PLATFORM_OWNER'
    : String(callerProfile?.role ?? '').trim();

  if (normalizedCallerRole !== 'PLATFORM_OWNER' && normalizedCallerRole !== 'STORE_ADMIN') {
    return {
      status: 403,
      payload: {
        ok: false,
        code: 'FORBIDDEN_ROLE',
        message: 'Store Admin or Platform Owner permission is required.',
      },
    };
  }

  const callerOrgId = String(
    callerProfile?.organizationId ?? (bootstrapOwner ? DEFAULT_OWNER_ORG_ID : '')
  ).trim();

  if (normalizedCallerRole === 'STORE_ADMIN') {
    if (!callerOrgId) {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'CALLER_ORG_MISSING',
          message: 'Store Admin account is missing an organizationId.',
        },
      };
    }
    const orgDoc = await deps.getOrganizationDoc(callerOrgId);
    if (!orgDoc || String(orgDoc.status ?? '').toUpperCase() !== 'ACTIVE') {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'STORE_SUSPENDED_OR_MISSING',
          message: 'Suspended or unprovisioned stores cannot manage users.',
        },
      };
    }
  }

  // Hard block deleting any provisioned bootstrap owner UID
  if (Object.prototype.hasOwnProperty.call(PROVISIONED_OWNER_UID_EMAIL_MAP, targetUid)) {
    return {
      status: 403,
      payload: {
        ok: false,
        code: 'PLATFORM_OWNER_PROTECTED',
        message: 'Cannot delete the Platform Owner account.',
      },
    };
  }

  const [targetProfile, targetAuthUser] = await Promise.all([
    deps.getUserProfileDoc(targetUid),
    deps.getAuthUser(targetUid).catch((err) => {
      if (isUserNotFoundAuthError(err)) return null;
      throw err;
    }),
  ]);

  if (!targetProfile) {
    return {
      status: 404,
      payload: {
        ok: false,
        code: 'TARGET_USER_NOT_FOUND',
        message: 'Target user profile does not exist or has already been deleted.',
      },
    };
  }

  const targetRole = String(targetProfile.role ?? '').trim();
  if (
    targetRole === 'PLATFORM_OWNER' ||
    isPlatformOwnerEmailAddress(targetProfile.email) ||
    isPlatformOwnerEmailAddress(targetAuthUser?.email)
  ) {
    return {
      status: 403,
      payload: {
        ok: false,
        code: 'PLATFORM_OWNER_PROTECTED',
        message: 'Cannot delete the Platform Owner account.',
      },
    };
  }

  const targetOrgId = String(targetProfile.organizationId ?? '').trim();
  if (normalizedCallerRole !== 'PLATFORM_OWNER') {
    if (!targetOrgId || targetOrgId !== callerOrgId) {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'CROSS_STORE_DELETION_FORBIDDEN',
          message: 'You can only delete staff accounts inside your own store.',
        },
      };
    }
    if (targetRole !== 'STORE_MANAGER' && targetRole !== 'STORE_STAFF') {
      return {
        status: 403,
        payload: {
          ok: false,
          code: 'TARGET_ROLE_FORBIDDEN',
          message: 'Store Admins can only delete STORE_MANAGER or STORE_STAFF accounts.',
        },
      };
    }
  }

  // Phase 1: Disable Firebase Auth account and revoke refresh tokens first so the user
  // loses login capability immediately while /users/{targetUid} remains intact for retries.
  let authDisabled = false;
  try {
    await deps.disableAuthUserAndRevokeTokens(targetUid);
    authDisabled = true;
  } catch (err) {
    if (isUserNotFoundAuthError(err)) {
      authDisabled = true;
    } else {
      return {
        status: 503,
        payload: {
          ok: false,
          code: 'PARTIAL_FAILURE_AUTH_DISABLE_RETRYABLE',
          message:
            'Could not disable the Firebase Auth account cleanly. No profile data was removed; please retry.',
          targetUid,
          authDisabled: false,
          authDeleted: false,
          firestoreDeleted: false,
          retryable: true,
        },
      };
    }
  }

  // Phase 2: Delete Firebase Auth user (idempotent if user was already deleted).
  try {
    await deps.deleteAuthUser(targetUid);
  } catch (err) {
    if (!isUserNotFoundAuthError(err)) {
      return {
        status: 503,
        payload: {
          ok: false,
          code: 'PARTIAL_FAILURE_AUTH_DISABLED_RETRYABLE',
          message:
            'Login was disabled and active sessions revoked, but permanent Firebase Auth deletion failed. Retry to finish removal.',
          targetUid,
          authDisabled,
          authDeleted: false,
          firestoreDeleted: false,
          retryable: true,
        },
      };
    }
  }

  // Phase 3: Delete Firestore /users/{targetUid} only after Auth deletion succeeds (or user-not-found),
  // so retrying after any failure preserves full store/role authorization context.
  try {
    await deps.deleteUserProfileDoc(targetUid);
  } catch {
    return {
      status: 503,
      payload: {
        ok: false,
        code: 'PARTIAL_FAILURE_AUTH_DELETED_FIRESTORE_RETRYABLE',
        message:
          'Firebase Auth account was deleted, but removing the Firestore profile failed. Retry to clean up the profile document.',
        targetUid,
        authDisabled: true,
        authDeleted: true,
        firestoreDeleted: false,
        retryable: true,
      },
    };
  }

  if (deps.writeAuditLog) {
    const actorEmail = cleanEmail(callerToken.email) || cleanEmail(callerProfile?.email);
    const actorName = String(callerProfile?.displayName ?? actorEmail) || callerUid;
    await deps
      .writeAuditLog({
        actorUid: callerUid,
        actorEmail,
        actorName,
        actorRole: normalizedCallerRole,
        targetOrgId: targetOrgId || callerOrgId,
        targetUid,
        summary: `Deleted Firebase Auth account and Firestore profile for ${targetProfile.email || targetUid}`,
      })
      .catch(() => {});
  }

  return {
    status: 200,
    payload: {
      ok: true,
      code: 'USER_DELETED',
      message: 'Firebase Authentication account and Firestore user profile deleted.',
      targetUid,
      authDisabled: true,
      authDeleted: true,
      firestoreDeleted: true,
      retryable: false,
    },
  };
}
