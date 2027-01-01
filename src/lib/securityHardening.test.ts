import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  EMPTY_BACKUP_TRACKER,
  markBackupCompleted,
  markInventoryChanged,
} from './backupTracker.ts';
import {
  signBackupSnapshot,
  validateAndParseBackupJson,
} from './backupValidation.ts';
import { validateExcelHeaders } from './excelUtils.ts';
import {
  BULK_STORE_NAMES,
  LOCAL_STORAGE_QUOTA_BYTES,
  estimateJsonBytes,
  formatBytes,
  getStorageUsageReport,
} from './indexedDbStorage.ts';
import {
  hasDangerousPrototypeKeys,
  parseStrictNonNegativeNumber,
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeSpreadsheetInputCell,
  sanitizeTextInput,
} from './inputSanitizer.ts';
import {
  INACTIVITY_LOCK_MS,
  PIN_LOCKOUT_MS,
  PIN_MAX_FAILED_ATTEMPTS,
  hashPinSha256,
  isSessionInactiveExpired,
  validatePinFormat,
  verifyPinAgainstRecord,
} from './sessionSecurity.ts';
import type { BackupSnapshot } from '../types/rackstock.ts';

const ROOT = process.cwd();

test('1. index.html preserves Google site verification, canonical URL, OG URL, title, and manifest link', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
  assert.match(html, /name="google-site-verification"[\s\S]*content="qV6y58jSDXdqoYYvwroFHYkROh7cQWGrqEdPwaM-Db4"/);
  assert.match(html, /<link\s+rel="canonical"\s+href="https:\/\/webstack-builder\.arvindrasolanki4915\.workers\.dev\/"\s*\/>/);
  assert.match(html, /<meta\s+property="og:url"\s+content="https:\/\/webstack-builder\.arvindrasolanki4915\.workers\.dev\/"\s*\/>/);
  assert.match(html, /<title>RackStock — Spare Parts Inventory Management<\/title>/);
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.json"\s*\/>/);
});

test('2. public/_headers, public/robots.txt, and public/manifest.json match strict production specs', () => {
  const headers = fs.readFileSync(path.join(ROOT, 'public/_headers'), 'utf-8');
  assert.match(headers, /^\/\*/m);
  assert.match(headers, /X-Frame-Options:\s*DENY/);
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headers, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
  assert.match(headers, /Permissions-Policy:\s*camera=\(self\), microphone=\(\), geolocation=\(\)/);
  assert.match(headers, /Strict-Transport-Security:\s*max-age=31536000; includeSubDomains; preload/);
  assert.match(
    headers,
    /Content-Security-Policy:\s*default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https:\/\/apis\.google\.com https:\/\/cdn\.jsdelivr\.net https:\/\/abscloud\.org https:\/\/bauval\.org; worker-src 'self' blob: https:\/\/cdn\.jsdelivr\.net; style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com; font-src 'self' https:\/\/fonts\.gstatic\.com; img-src 'self' data: blob: https:; frame-src 'self' blob: https:\/\/accounts\.google\.com https:\/\/\*\.firebaseapp\.com https:\/\/\*\.web\.app https:\/\/abscloud\.org https:\/\/bauval\.org; connect-src 'self' https:\/\/firestore\.googleapis\.com https:\/\/identitytoolkit\.googleapis\.com https:\/\/securetoken\.googleapis\.com https:\/\/www\.googleapis\.com https:\/\/apis\.google\.com https:\/\/accounts\.google\.com https:\/\/\*\.firebaseio\.com https:\/\/\*\.firebaseapp\.com https:\/\/cdn\.jsdelivr\.net https:\/\/abscloud\.org https:\/\/bauval\.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self';/
  );

  assert.match(headers, /\/sitemap\.xml[\s\S]*Content-Type:\s*application\/xml; charset=utf-8/);
  assert.match(headers, /\/robots\.txt[\s\S]*Content-Type:\s*text\/plain; charset=utf-8/);
  assert.match(headers, /\/llms\.txt[\s\S]*Content-Type:\s*text\/plain; charset=utf-8/);

  const robots = fs.readFileSync(path.join(ROOT, 'public/robots.txt'), 'utf-8').trim();
  assert.equal(
    robots,
    'User-agent: *\nAllow: /\nSitemap: https://webstack-builder.arvindrasolanki4915.workers.dev/sitemap.xml'
  );

  const sitemap = fs.readFileSync(path.join(ROOT, 'public/sitemap.xml'), 'utf-8');
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(sitemap, /<loc>https:\/\/webstack-builder\.arvindrasolanki4915\.workers\.dev\/<\/loc>/);
  assert.match(sitemap, /<lastmod>2026-12-10<\/lastmod>/);

  const llms = fs.readFileSync(path.join(ROOT, 'public/llms.txt'), 'utf-8');
  assert.match(llms, /https:\/\/webstack-builder\.arvindrasolanki4915\.workers\.dev\//);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/manifest.json'), 'utf-8'));
  assert.equal(manifest.short_name, 'RackStock');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#1d4ed8');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  assert.ok(manifest.icons.some((i: { sizes: string }) => i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i: { sizes: string }) => i.sizes === '512x512'));
});

test('3. PIN hashing uses SHA-256, enforces 5-attempt 30s brute-force lockout, and detects 15-min inactivity', async () => {
  assert.equal(validatePinFormat('1234'), null);
  assert.notEqual(validatePinFormat('12'), null);
  assert.notEqual(validatePinFormat('abcd'), null);

  const saltHex = '00112233445566778899aabbccddeeff';
  const hashHex = await hashPinSha256('4829', saltHex);
  assert.match(hashHex, /^[0-9a-f]{64}$/);
  assert.notEqual(hashHex, '4829');

  const record = {
    algorithm: 'SHA-256' as const,
    saltHex,
    hashHex,
    updatedAt: new Date().toISOString(),
  };

  let attempts = { failedAttempts: 0, lockoutUntilMs: 0 };
  const t0 = 1_700_000_000_000;

  // 4 wrong attempts -> not locked yet
  for (let i = 1; i < PIN_MAX_FAILED_ATTEMPTS; i += 1) {
    const step = await verifyPinAgainstRecord('9999', record, attempts, t0 + i * 100);
    assert.equal(step.result.ok, false);
    assert.equal(step.result.lockedOut, false);
    assert.equal(step.result.remainingAttempts, PIN_MAX_FAILED_ATTEMPTS - i);
    attempts = step.nextAttemptState;
  }

  // 5th consecutive wrong attempt -> locked for 30 seconds
  const fifth = await verifyPinAgainstRecord('9999', record, attempts, t0 + 1000);
  assert.equal(fifth.result.ok, false);
  assert.equal(fifth.result.lockedOut, true);
  assert.equal(fifth.result.remainingLockoutSeconds, 30);
  attempts = fifth.nextAttemptState;

  // Even the correct PIN is rejected during the 30-second lockout window
  const duringLock = await verifyPinAgainstRecord('4829', record, attempts, t0 + 10_000);
  assert.equal(duringLock.result.ok, false);
  assert.equal(duringLock.result.lockedOut, true);

  // After 30 seconds, valid PIN succeeds and resets attempt counter
  const afterLock = await verifyPinAgainstRecord(
    '4829',
    record,
    attempts,
    t0 + 1000 + PIN_LOCKOUT_MS + 100
  );
  assert.equal(afterLock.result.ok, true);
  assert.equal(afterLock.nextAttemptState.failedAttempts, 0);
  assert.equal(afterLock.nextAttemptState.lockoutUntilMs, 0);

  // 15-minute inactivity auto-lock check
  assert.equal(isSessionInactiveExpired(t0, t0 + INACTIVITY_LOCK_MS - 1000), false);
  assert.equal(isSessionInactiveExpired(t0, t0 + INACTIVITY_LOCK_MS), true);
});

test('4. Input sanitization blocks XSS/scripts/formulas and Excel header validation catches malformed sheets', () => {
  assert.equal(
    sanitizeTextInput('<script>alert(1)</script>Oil Seal <img src=x onerror=alert(2)>'),
    'Oil Seal'
  );
  assert.equal(sanitizePartNumber('  2786-0912 <svg onload=x> '), '2786-0912');
  assert.equal(sanitizeRackCode('a1<b>'), 'A1');
  assert.equal(sanitizeSpreadsheetInputCell('=CMD("calc")'), 'CMD("calc")');
  assert.equal(sanitizeSpreadsheetInputCell("'=SUM(A1:A5)"), 'SUM(A1:A5)');

  assert.equal(parseStrictNonNegativeNumber('42'), 42);
  assert.equal(parseStrictNonNegativeNumber('-5'), null);
  assert.equal(parseStrictNonNegativeNumber('12abc'), null);
  assert.equal(parseStrictNonNegativeNumber('', { allowEmptyAsZero: true }), 0);

  assert.equal(
    validateExcelHeaders(['Part Number', 'Rack Number', 'Current Balance']).valid,
    true
  );
  const bad = validateExcelHeaders(['Name', 'Price', 'Notes']);
  assert.equal(bad.valid, false);
  assert.equal(bad.missingColumns.length, 3);
});

test('5. JSON backup validation verifies SHA-256 checksums and rejects tampered or corrupted backups', async () => {
  const sample: BackupSnapshot = {
    app: 'RackStock',
    version: '2.0',
    organizationId: 'rackstock-main',
    exportedAt: '2026-12-08T12:00:00.000Z',
    exportedBy: 'Admin',
    counts: { parts: 1, racks: 1, stockBalances: 1, movements: 0 },
    settings: null,
    parts: [
      {
        id: 'part_1',
        workspaceId: 'rackstock-main',
        partNumber: '571009770112',
        description: 'Oil Seal',
        barcode: '',
        category: 'Seals',
        unit: 'PCS',
        partMinStock: 2,
      },
    ],
    racks: [
      {
        id: 'rack_a1',
        workspaceId: 'rackstock-main',
        code: 'A1',
        name: 'Rack A1',
        zone: 'Zone A',
        notes: '',
        active: true,
      },
    ],
    stockBalances: [
      {
        id: 'part_1__rack_a1',
        workspaceId: 'rackstock-main',
        partId: 'part_1',
        partNumber: '571009770112',
        partDescription: 'Oil Seal',
        barcode: '',
        rackId: 'rack_a1',
        rackCode: 'A1',
        totalIn: 10,
        totalOut: 2,
        currentBalance: 8,
        rackMinStock: 2,
      },
    ],
    movements: [],
  };

  const signed = await signBackupSnapshot(sample);
  const validResult = await validateAndParseBackupJson(JSON.stringify(signed));
  assert.equal(validResult.checksumVerified, true);
  assert.equal(validResult.snapshot.stockBalances[0].currentBalance, 8);

  // Tamper with a single balance quantity -> must fail SHA-256 checksum check
  const tampered = JSON.parse(JSON.stringify(signed));
  tampered.stockBalances[0].currentBalance = 9999;
  await assert.rejects(
    () => validateAndParseBackupJson(JSON.stringify(tampered)),
    /SHA-256 checksum mismatch/i
  );

  // Negative balance in unsigned backup -> must fail schema validation
  const negUnsigned = JSON.parse(JSON.stringify(sample));
  negUnsigned.stockBalances[0].currentBalance = -3;
  await assert.rejects(
    () => validateAndParseBackupJson(JSON.stringify(negUnsigned)),
    /non-negative/i
  );

  // Prototype pollution check
  assert.equal(
    hasDangerousPrototypeKeys(JSON.parse('{"__proto__":{"polluted":true}}')),
    true
  );
});

test('6. Backup tracker marks unsaved changes on mutation and clears on JSON/Excel backup', () => {
  const dirty = markInventoryChanged('rackstock-main', EMPTY_BACKUP_TRACKER);
  assert.equal(dirty.hasUnsavedChanges, true);
  assert.equal(dirty.changesSinceBackup, 1);

  const clean = markBackupCompleted('rackstock-main', 'json', dirty);
  assert.equal(clean.hasUnsavedChanges, false);
  assert.equal(clean.changesSinceBackup, 0);
  assert.ok(clean.lastBackupAt);
});

test('7. Free-tier & storage safety: zero unwanted paid APIs/trackers, server-only Gemini SDK, and IndexedDB bulk storage reporting', async () => {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const allDeps = { ...(pkgJson.dependencies ?? {}), ...(pkgJson.devDependencies ?? {}) };
  for (const forbidden of [
    'openai',
    '@anthropic-ai/sdk',
    'stripe',
    '@sentry/browser',
    'posthog-js',
    'mixpanel-browser',
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(allDeps, forbidden),
      false,
      `Forbidden paid API or tracker package found in package.json: ${forbidden}`
    );
  }

  // Ensure @google/genai stays strictly server-side (never imported in React client components)
  const componentsDir = path.join(ROOT, 'src', 'components');
  for (const entry of fs.readdirSync(componentsDir)) {
    if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue;
    const src = fs.readFileSync(path.join(componentsDir, entry), 'utf8');
    assert.equal(
      src.includes('@google/genai'),
      false,
      `Server-only @google/genai must not be imported in client component: ${entry}`
    );
  }
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'App.tsx'), 'utf8');
  assert.equal(
    appSrc.includes('@google/genai'),
    false,
    'Server-only @google/genai must not be imported in src/App.tsx'
  );

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').toLowerCase();
  for (const tracker of [
    'googletagmanager',
    'google-analytics',
    'gtag(',
    'mixpanel',
    'posthog',
    'hotjar',
    'clarity.ms',
    'doubleclick',
    'facebook.net',
  ]) {
    assert.equal(
      html.includes(tracker),
      false,
      `Forbidden third-party tracker found in index.html: ${tracker}`
    );
  }

  // IndexedDB bulk stores cover parts, racks, rack mappings, movements, vehicle logs, estimates, and offline queue
  for (const store of ['parts', 'racks', 'stockBalances', 'movements', 'vehicleEntries', 'estimates', 'offlineQueue'] as const) {
    assert.ok(BULK_STORE_NAMES.includes(store), `Missing IndexedDB store: ${store}`);
  }

  assert.equal(LOCAL_STORAGE_QUOTA_BYTES, 5 * 1024 * 1024);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  assert.ok(estimateJsonBytes([{ id: '1', partNumber: '571009770112' }]) > 20);

  const report = await getStorageUsageReport('rackstock-main', {
    parts: 1200,
    racks: 85,
    stockBalances: 1450,
    movements: 4200,
  });
  assert.equal(report.totalRecords, 1200 + 85 + 1450 + 4200);
  assert.equal(report.localStorageBytes, 0);
  assert.equal(report.collections.length, BULK_STORE_NAMES.length);
});

