import { deleteApp, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
} from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

function canUseBrowserStorage(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const probeKey = '__rackstock_storage_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

function canUseIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

const app = initializeApp(firebaseConfig);
const storageAccessible = canUseBrowserStorage();
const idbAccessible = canUseIndexedDb();

function createFirestoreInstance(): Firestore {
  const isBrowser = typeof window !== 'undefined';
  const transportSettings = isBrowser
    ? {
        experimentalForceLongPolling: true,
      }
    : {};

  if (isBrowser && storageAccessible && idbAccessible) {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
          ...transportSettings,
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      // Fall back cleanly to in-memory Firestore cache when persistent cache is unsupported
    }
  }

  try {
    return initializeFirestore(
      app,
      {
        ...transportSettings,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();

function createAuthInstance() {
  if (typeof window !== 'undefined') {
    try {
      return initializeAuth(app, {
        persistence: storageAccessible
          ? [browserLocalPersistence, indexedDBLocalPersistence]
          : [indexedDBLocalPersistence, browserLocalPersistence],
        popupRedirectResolver: browserPopupRedirectResolver,
      });
    } catch {
      // Fallback if already initialized (e.g. HMR)
    }
  }
  return getAuth(app);
}

export const auth = createAuthInstance();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
};

export function formatFirebaseAuthError(
  error: unknown,
  language: 'en' | 'hi' = 'en'
): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const message = error instanceof Error ? error.message : String(error);
  const isHi = language === 'hi';

  if (code === 'auth/operation-not-allowed' || message.includes('auth/operation-not-allowed')) {
    return isHi
      ? 'इस प्रोजेक्ट में ईमेल/पासवर्ड साइन-इन बंद है (auth/operation-not-allowed)। कृपया Firebase कंसोल → Authentication → Sign-in method में इसे सक्षम करें, या Google से साइन इन करें।'
      : 'Email/Password sign-in is disabled in Firebase Authentication for this project (auth/operation-not-allowed). Enable the Email/Password provider in Firebase Console → Authentication → Sign-in method, or sign in with Google.';
  }
  if (code === 'auth/email-already-in-use') {
    return isHi
      ? 'इस ईमेल पते से पहले से एक खाता मौजूद है।'
      : 'An account with this email already exists.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return isHi
      ? 'गलत ईमेल या पासवर्ड। कृपया अपनी जानकारी जांचें और पुनः प्रयास करें।'
      : 'Invalid email or password. Please check your credentials and try again.';
  }
  if (code === 'auth/weak-password') {
    return isHi
      ? 'पासवर्ड बहुत कमजोर है। कृपया कम से कम 6 अक्षर दर्ज करें।'
      : 'Password is too weak. Please enter at least 6 characters.';
  }
  if (code === 'auth/invalid-email') {
    return isHi
      ? 'कृपया एक मान्य ईमेल पता दर्ज करें।'
      : 'Please enter a valid email address.';
  }
  if (code === 'auth/too-many-requests') {
    return isHi
      ? 'बहुत अधिक असफल प्रयास। कृपया कुछ देर प्रतीक्षा करें और पुनः प्रयास करें।'
      : 'Too many failed attempts. Please wait a moment and try again.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return isHi
      ? 'साइन-इन पूरा होने से पहले पॉपअप बंद कर दिया गया।'
      : 'Sign-in popup was closed before completing.';
  }
  return message;
}

/**
 * Provisions a real Firebase Authentication Email/Password account using an isolated
 * secondary Firebase App instance so the currently signed-in Admin retains their session.
 */
export async function provisionEmailPasswordAuthUser(
  email: string,
  password: string,
  displayName: string
): Promise<{ uid: string; email: string }> {
  const secondaryAppName = `provision_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryAppName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    if (displayName.trim()) {
      try {
        await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 120) });
      } catch {
        // Non-fatal if displayName update fails
      }
    }
    const uid = cred.user.uid;
    const createdEmail = cred.user.email ?? email;
    await firebaseSignOut(secondaryAuth).catch(() => {});
    return { uid, email: createdEmail };
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
export const FIRESTORE_PRICING_URL = 'https://firebase.google.com/pricing#cloud-firestore';

export function isFirestoreQuotaExceededError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (code === 'resource-exhausted') return true;
  return /quota\s*(limit\s*)?exceeded|free daily .* units|free tier database/i.test(message);
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

async function testConnection(): Promise<void> {
  if (connectionTested) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return;
  }
  try {
    await auth.authStateReady().catch(() => {});
    if (!auth.currentUser) {
      return;
    }
    connectionTested = true;
    await getDocFromServer(doc(db, 'test', 'connection')).catch(() => {});
  } catch {
    // Non-fatal background connectivity check
  }
}

if (typeof window !== 'undefined') {
  let sawOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;

  window.addEventListener('offline', () => {
    sawOffline = true;
  });

  window.addEventListener('online', () => {
    sawOffline = false;
    void enableNetwork(db)
      .then(() => testConnection())
      .catch(() => {});
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        if (sawOffline) {
          sawOffline = false;
          void enableNetwork(db).catch(() => {});
        }
        if (!connectionTested) {
          void testConnection();
        }
      }
    });
  }
}

void testConnection();
