// Lightweight bounded in-memory fixed-window rate limiter for Cloudflare Worker isolates.
// Pair with a Cloudflare WAF rate-limiting rule for global multi-region enforcement.

export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_IP = 180;
export const RATE_LIMIT_MAX_USER = 120;
const RATE_LIMIT_MAX_BUCKETS = 1000;

const rateLimitBuckets = new Map();

/**
 * @param {string} key
 * @param {number} limit
 * @param {number} [now]
 * @returns {{ allowed: boolean, retryAfterSec: number }}
 */
export function checkRateLimit(key, limit, now = Date.now()) {
  if (rateLimitBuckets.size > RATE_LIMIT_MAX_BUCKETS) {
    for (const [k, entry] of rateLimitBuckets) {
      if (now >= entry.resetAt) rateLimitBuckets.delete(k);
    }
    if (rateLimitBuckets.size > RATE_LIMIT_MAX_BUCKETS) {
      rateLimitBuckets.clear();
    }
  }
  const existing = rateLimitBuckets.get(key);
  if (!existing || now >= existing.resetAt) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }
  existing.count += 1;
  if (existing.count > limit) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * @param {Request} request
 * @returns {string}
 */
export function getClientIp(request) {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded && forwarded.trim()) return forwarded.split(',')[0].trim().slice(0, 64);
  return 'unknown';
}

export function resetRateLimitBuckets() {
  rateLimitBuckets.clear();
}
