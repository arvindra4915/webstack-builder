const GOOGLE_SECURETOKEN_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks = null;
let cachedJwksExpiresAtMs = 0;

function base64UrlToUint8Array(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonSegment(segment) {
  const bytes = base64UrlToUint8Array(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text);
}

function parseMaxAgeSeconds(cacheControl) {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 60 ? parsed : 3600;
}

async function fetchGoogleSecureTokenKeys(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && now < cachedJwksExpiresAtMs) {
    return cachedJwks;
  }

  const res = await fetch(GOOGLE_SECURETOKEN_JWKS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public keys (HTTP ${res.status}).`);
  }
  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  if (keys.length === 0) {
    throw new Error('Firebase public JWK set is empty.');
  }

  const keyMap = new Map();
  for (const jwk of keys) {
    if (jwk && typeof jwk.kid === 'string') {
      keyMap.set(jwk.kid, jwk);
    }
  }

  const maxAgeSec = parseMaxAgeSeconds(res.headers.get('cache-control'));
  cachedJwks = keyMap;
  cachedJwksExpiresAtMs = now + maxAgeSec * 1000;
  return keyMap;
}

/**
 * Verifies a Firebase Auth ID Token (RS256) using Web Crypto API (works in Cloudflare Workers & Node 22).
 */
export async function verifyFirebaseIdToken(token, projectId) {
  const expectedProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  if (!expectedProjectId) {
    throw new Error('Firebase project ID configuration is invalid.');
  }
  const raw = String(token ?? '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Firebase ID token format.');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header;
  let payload;
  try {
    header = decodeJsonSegment(headerSeg);
    payload = decodeJsonSegment(payloadSeg);
  } catch {
    throw new Error('Malformed Firebase ID token encoding.');
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported Firebase ID token header.');
  }

  let keys = await fetchGoogleSecureTokenKeys(false);
  let jwk = keys.get(header.kid);
  if (!jwk) {
    keys = await fetchGoogleSecureTokenKeys(true);
    jwk = keys.get(header.kid);
  }
  if (!jwk) {
    throw new Error('Firebase ID token signing key not recognized.');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  const signatureBytes = base64UrlToUint8Array(sigSeg);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signatureBytes,
    signingInput
  );

  if (!valid) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (payload?.aud !== expectedProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload?.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof payload?.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
    throw new Error('Firebase ID token subject missing.');
  }
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload?.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp invalid.');
  }

  return {
    uid: payload.sub.trim(),
    email: typeof payload.email === 'string' ? payload.email.trim() : '',
    emailVerified: payload.email_verified === true,
    displayName: typeof payload.name === 'string' ? payload.name.trim() : '',
  };
}
