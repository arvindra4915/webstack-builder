// Single source of truth for HTTP security headers shared between Cloudflare Worker
// and D1 API responses (aligned with public/_headers).

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://apis.google.com https://cdn.jsdelivr.net https://abscloud.org https://bauval.org; worker-src 'self' blob: https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; frame-src 'self' blob: https://accounts.google.com https://*.firebaseapp.com https://*.web.app https://abscloud.org https://bauval.org; connect-src 'self' https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://apis.google.com https://accounts.google.com https://*.firebaseio.com https://*.firebaseapp.com https://cdn.jsdelivr.net https://abscloud.org https://bauval.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";

export const API_SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
};

export const SECURITY_HEADERS = {
  ...API_SECURITY_HEADERS,
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};

/**
 * Applies all standard security headers onto a Headers instance.
 * @param {Headers} headers
 * @returns {Headers}
 */
export function applySecurityHeaders(headers) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  return headers;
}
