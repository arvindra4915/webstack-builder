import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import {
  executeServerUserDeletion,
  isUserNotFoundAuthError,
  type ServerOrganizationRecord,
  type ServerUserProfileRecord,
} from './deleteUserHandler.js';

const PROJECT_ID = 'instant-badge-94cnq';
const FIRESTORE_DATABASE_ID = 'ai-studio-webstackbuilder-4c69dccb-b293-4914-9875-24f97a059d0f';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://webstack-builder.arvindrasolanki4915.workers.dev',
  'http://localhost:3000',
  'https://localhost:3000',
];

function getAllowedOrigins(): Set<string> {
  const envOrigins = String(process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...envOrigins]);
}

function getAdminServices() {
  const app = getApps().length > 0 ? getApp() : initializeApp({ projectId: PROJECT_ID });
  const auth = getAuth(app);
  const db = getFirestore(app, FIRESTORE_DATABASE_ID);
  return { auth, db };
}

export const deleteStoreUser = onRequest(
  {
    region: 'asia-south1',
    cors: false,
    maxInstances: 10,
  },
  async (req, res) => {
    const origin = String(req.headers.origin ?? '').trim();
    const allowed = getAllowedOrigins();

    if (origin) {
      if (!allowed.has(origin)) {
        res.status(403).json({
          ok: false,
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Origin not permitted.',
        });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '3600');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }

    const { auth, db } = getAdminServices();

    const result = await executeServerUserDeletion(
      {
        method: req.method,
        authorizationHeader:
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization
            : null,
        body: req.body,
      },
      {
        verifyIdToken: async (idToken) => {
          const decoded = await auth.verifyIdToken(idToken, true);
          return {
            uid: decoded.uid,
            email: decoded.email,
            email_verified: decoded.email_verified,
          };
        },
        getUserProfileDoc: async (uid) => {
          const snap = await db.collection('users').doc(uid).get();
          if (!snap.exists) return null;
          return (snap.data() ?? null) as ServerUserProfileRecord | null;
        },
        getOrganizationDoc: async (orgId) => {
          const snap = await db.collection('organizations').doc(orgId).get();
          if (!snap.exists) return null;
          return (snap.data() ?? null) as ServerOrganizationRecord | null;
        },
        getAuthUser: async (uid) => {
          try {
            const user = await auth.getUser(uid);
            return {
              uid: user.uid,
              email: user.email,
              disabled: user.disabled,
            };
          } catch (err) {
            if (isUserNotFoundAuthError(err)) return null;
            throw err;
          }
        },
        disableAuthUserAndRevokeTokens: async (uid) => {
          try {
            await auth.updateUser(uid, { disabled: true });
            await auth.revokeRefreshTokens(uid);
            return { alreadyMissing: false };
          } catch (err) {
            if (isUserNotFoundAuthError(err)) {
              return { alreadyMissing: true };
            }
            throw err;
          }
        },
        deleteAuthUser: async (uid) => {
          try {
            await auth.deleteUser(uid);
            return { alreadyMissing: false };
          } catch (err) {
            if (isUserNotFoundAuthError(err)) {
              return { alreadyMissing: true };
            }
            throw err;
          }
        },
        deleteUserProfileDoc: async (uid) => {
          await db.collection('users').doc(uid).delete();
        },
        writeAuditLog: async (entry) => {
          await db.collection('auditLogs').add({
            action: 'USER_ACCOUNT_DELETED_SERVER',
            entityType: 'user',
            entityId: entry.targetUid,
            targetOrgId: entry.targetOrgId,
            summary: entry.summary,
            actorUid: entry.actorUid,
            actorEmail: entry.actorEmail,
            actorName: entry.actorName,
            actorRole: entry.actorRole,
            createdAt: FieldValue.serverTimestamp(),
          });
        },
      }
    );

    res.status(result.status).json(result.payload);
  }
);
