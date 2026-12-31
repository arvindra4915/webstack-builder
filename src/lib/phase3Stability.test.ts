import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  RATE_LIMIT_MAX_IP,
  checkRateLimit,
  getClientIp,
  resetRateLimitBuckets,
} from '../api/d1RateLimiter.mjs';
import { handleD1ApiRequest } from '../api/d1Router.mjs';
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from '../api/securityHeaders.mjs';
import { buildDailyAuditAdjustments } from './auditSubmissionUtils.ts';
import {
  compareNatural,
  comparePartNumbers,
  compareRackCodes,
  formatBadgeCount,
} from './sortUtils.ts';
import worker from '../worker.ts';

const ROOT = process.cwd();

test('Physical audit adjustment builder always includes targetBalance, rackCode, and guards blanks/negatives/floats', () => {
  const adjustments = buildDailyAuditAdjustments([
    {
      balanceId: 'b1',
      partId: 'p1',
      partNumber: 'PART-1',
      rackId: 'r1',
      rackCode: 'A1',
      systemBalance: 10,
      countedQty: '7',
    },
    {
      balanceId: 'b2',
      partId: 'p2',
      partNumber: 'PART-2',
      rackId: 'r1',
      rackCode: 'A1',
      systemBalance: 5,
      countedQty: '   ',
    },
    {
      balanceId: 'b3',
      partId: 'p3',
      partNumber: 'PART-3',
      rackId: 'r1',
      rackCode: 'A1',
      systemBalance: 5,
      countedQty: '-2',
    },
    {
      balanceId: 'b4',
      partId: 'p4',
      partNumber: 'PART-4',
      rackId: 'r1',
      rackCode: 'A1',
      systemBalance: 5,
      countedQty: '5',
    },
    {
      balanceId: 'b5',
      partId: 'p5',
      partNumber: 'PART-5',
      rackId: 'r2',
      rackCode: 'A2',
      systemBalance: 0.1,
      countedQty: '0.3',
    },
    {
      balanceId: 'b6',
      partId: 'p6',
      partNumber: 'PART-6',
      rackId: 'r2',
      rackCode: 'A2',
      systemBalance: 3,
      countedQty: '0',
    },
  ]);

  assert.equal(adjustments.length, 3);

  assert.equal(adjustments[0].rackCode, 'A1');
  assert.equal(adjustments[0].targetBalance, 7);
  assert.equal(adjustments[0].quantity, 3);
  assert.equal(adjustments[0].diff, -3);

  assert.equal(adjustments[1].rackCode, 'A2');
  assert.equal(adjustments[1].targetBalance, 0.3);
  assert.equal(adjustments[1].diff, 0.2);

  assert.equal(adjustments[2].rackCode, 'A2');
  assert.equal(adjustments[2].targetBalance, 0);
  assert.equal(adjustments[2].quantity, 3);
  assert.equal(adjustments[2].diff, -3);
});

test('Natural numeric sorting orders racks and part numbers intuitively and caps badges at 99+', () => {
  const racks = [{ code: 'A10' }, { code: 'A2' }, { code: 'A1' }, { code: 'A11' }];
  racks.sort(compareRackCodes);
  assert.deepEqual(
    racks.map((r) => r.code),
    ['A1', 'A2', 'A10', 'A11']
  );

  const parts = [
    { partNumber: 'P10' },
    { partNumber: 'P2' },
    { partNumber: 'P1' },
    { partNumber: 'P20' },
  ];
  parts.sort(comparePartNumbers);
  assert.deepEqual(
    parts.map((p) => p.partNumber),
    ['P1', 'P2', 'P10', 'P20']
  );

  assert.ok(compareNatural('B2', 'B10') < 0);
  assert.equal(formatBadgeCount(0), '0');
  assert.equal(formatBadgeCount(99), '99');
  assert.equal(formatBadgeCount(100), '99+');
  assert.equal(formatBadgeCount(514), '99+');
});

test('Shared security headers match public/_headers with no wildcard https: in script/frame/connect CSP', () => {
  const headersFile = fs.readFileSync(path.join(ROOT, 'public/_headers'), 'utf-8');
  assert.ok(headersFile.includes(`Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`));

  for (const directive of ['script-src', 'frame-src', 'connect-src']) {
    const match = CONTENT_SECURITY_POLICY.match(new RegExp(`${directive}\\s+([^;]+)`));
    assert.ok(match, `Missing ${directive}`);
    assert.equal(
      /\shttps:(?:\s|$)/.test(match[1]),
      false,
      `${directive} must not include wildcard https:`
    );
  }

  assert.equal(SECURITY_HEADERS['X-Frame-Options'], 'DENY');
  assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
});

test('Rate limiter enforces window cap, resets after expiry, and returns 429 with Retry-After in D1 router', async () => {
  resetRateLimitBuckets();
  const baseTime = 1_700_000_000_000;
  assert.equal(checkRateLimit('test:key', 2, baseTime).allowed, true);
  assert.equal(checkRateLimit('test:key', 2, baseTime + 1000).allowed, true);
  const blocked = checkRateLimit('test:key', 2, baseTime + 2000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  assert.equal(checkRateLimit('test:key', 2, baseTime + 61_000).allowed, true);

  const req = new Request('https://example.com/api/health', {
    headers: { 'cf-connecting-ip': '203.0.113.10' },
  });
  assert.equal(getClientIp(req), '203.0.113.10');

  resetRateLimitBuckets();
  let lastRes: Response | null = null;
  for (let i = 0; i < RATE_LIMIT_MAX_IP + 1; i += 1) {
    lastRes = await handleD1ApiRequest(
      new Request('https://example.com/api/health', {
        headers: { 'cf-connecting-ip': '203.0.113.42' },
      }),
      null
    );
  }
  assert.ok(lastRes);
  assert.equal(lastRes.status, 429);
  assert.ok(Number(lastRes.headers.get('Retry-After')) >= 1);
  assert.equal(lastRes.headers.get('X-Content-Type-Options'), 'nosniff');
  resetRateLimitBuckets();
});

test('Worker serves sitemap.xml, robots.txt, and llms.txt from ASSETS with security headers (no hardcoded duplicates)', async () => {
  const workerSource = fs.readFileSync(path.join(ROOT, 'src/worker.ts'), 'utf-8');
  assert.equal(workerSource.includes('const SITEMAP_XML ='), false);
  assert.equal(workerSource.includes('const ROBOTS_TXT ='), false);
  assert.equal(workerSource.includes('const LLMS_TXT ='), false);

  const fetchedPaths: string[] = [];
  const fakeEnv = {
    ASSETS: {
      async fetch(req: Request) {
        const u = new URL(req.url);
        fetchedPaths.push(u.pathname);
        const filePath = path.join(ROOT, 'public', u.pathname.slice(1));
        const body = fs.readFileSync(filePath, 'utf-8');
        return new Response(body, { status: 200 });
      },
    },
  };

  for (const [route, expectedType] of [
    ['/sitemap.xml', 'application/xml; charset=utf-8'],
    ['/robots.txt', 'text/plain; charset=utf-8'],
    ['/llms.txt', 'text/plain; charset=utf-8'],
  ] as const) {
    const res = await worker.fetch(new Request(`https://example.com${route}`), fakeEnv);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), expectedType);
    assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.ok((res.headers.get('Content-Security-Policy') || '').includes("default-src 'self'"));
    const body = await res.text();
    assert.equal(body, fs.readFileSync(path.join(ROOT, 'public', route.slice(1)), 'utf-8'));
  }

  assert.deepEqual(fetchedPaths, ['/sitemap.xml', '/robots.txt', '/llms.txt']);
});

test('Missing static assets never return immutable HTML fallback and external ad scripts load async', async () => {
  const wrangler = JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf-8')) as {
    assets?: { not_found_handling?: string };
  };
  assert.equal(wrangler.assets?.not_found_handling, 'none');

  const htmlFallbackEnv = {
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html></html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      },
    },
  };

  const res = await worker.fetch(
    new Request('https://example.com/assets/index-OLDHASH.js'),
    htmlFallbackEnv
  );
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('Cache-Control'), 'no-cache, no-store, must-revalidate');

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
  assert.match(indexHtml, /<script\s+async\s+data-cfasync="false"\s+src="https:\/\/abscloud\.org\//);
  assert.match(indexHtml, /<script\s+async\s+data-cfasync="false"\s+src="https:\/\/bauval\.org\//);
});

