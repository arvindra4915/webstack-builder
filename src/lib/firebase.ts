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

const app = initializeApp(firebaseConfig);
const storageAccessible = canUseBrowserStorage();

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
  if (code === 'auth/popup-blocked') {
    return isHi
      ? 'ब्राउज़र ने साइन-इन पॉपअप ब्लॉक कर दिया। कृपया इस साइट के लिए पॉपअप अनुमति (Allow pop-ups) चालू करें और पुनः प्रयास करें।'
      : 'Your browser blocked the sign-in popup. Please allow pop-ups for this site and try again.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return isHi
      ? 'पिछला साइन-इन पॉपअप रद्द हो गया। कृपया Google साइन-इन बटन दोबारा दबाएं।'
      : 'Previous sign-in popup was cancelled. Please click Google Sign-In once again.';
  }
  if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return isHi
      ? `यह डोमेन (${host || 'current domain'}) Google साइन-इन के लिए अधिकृत नहीं है। कृपया Firebase Console → Authentication → Settings → Authorized domains में इसे जोड़ें।`
      : `This domain (${host || 'current domain'}) is not authorized for Google Sign-In. Add it under Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return isHi
      ? 'यह ईमेल पहले से किसी अन्य साइन-इन तरीके (जैसे ईमेल/पासवर्ड) से जुड़ा है। कृपया पहले उसी तरीके से लॉगिन करें।'
      : 'An account already exists with this email using a different sign-in method (such as Email/Password). Sign in with that method first.';
  }
  if (code === 'auth/network-request-failed') {
    return isHi
      ? 'इंटरनेट कनेक्शन समस्या के कारण साइन-इन पूरा नहीं हो सका। कृपया कनेक्शन जांचें और पुनः प्रयास करें।'
      : 'Network error while signing in. Please check your internet connection and try again.';
  }
  if (code === 'auth/user-disabled') {
    return isHi
      ? 'यह खाता बंद (Disabled) कर दिया गया है।'
      : 'This user account has been disabled.';
  }
  if (code === 'auth/web-storage-unsupported') {
    return isHi
      ? 'इस ब्राउज़र में कुकीज़/स्टोरेज बंद है। कृपया प्राइवेट मोड से बाहर निकलें या कुकीज़ चालू करें।'
      : 'Browser storage/cookies are blocked. Please disable strict tracking block or exit incognito mode and try again.';
  }
  if (code === 'auth/internal-error') {
    return isHi
      ? 'Google साइन-इन के दौरान अस्थायी त्रुटि आई। कृपया पेज रीलोड करके पुनः प्रयास करें।'
      : 'Temporary error during Google Sign-In. Please reload the page and try again.';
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
