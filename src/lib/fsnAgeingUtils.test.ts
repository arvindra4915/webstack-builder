import assert from 'node:assert/strict';
import test from 'node:test';
import type { Movement, Part, StockBalance, VehicleRegisterEntry } from '../types/rackstock.ts';
import {
  DEAD_STOCK_EXCEL_COLUMNS_EN,
  DEAD_STOCK_EXCEL_COLUMNS_HI,
  buildDeadStockExcelRows,
  buildFsnSummaryMetrics,
  classifyDaysIdle,
  computePartFsnAgeing,
  diffDaysUtc,
  parseFlexibleDateToIso,
} from './fsnAgeingUtils.ts';
import { computeReorderCandidates } from './reorderPoUtils.ts';

function makePart(overrides: Partial<Part> & { id: string; partNumber: string }): Part {
  return {
    workspaceId: 'org-1',
    organizationId: 'org-1',
    description: 'Spare Part',
    barcode: '',
    category: 'Filters',
    unit: 'PCS',
    partMinStock: 5,
    createdBy: 'admin',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBalance(
  partId: string,
  rackCode: string,
  currentBalance: number
): StockBalance {
  return {
    id: `${partId}_${rackCode}`,
    workspaceId: 'org-1',
    organizationId: 'org-1',
    partId,
    partNumber: partId,
    partDescription: 'Spare Part',
    barcode: '',
    rackId: rackCode,
    rackCode,
    totalIn: currentBalance,
    totalOut: 0,
    currentBalance,
    rackMinStock: 5,
    updatedBy: 'uid-1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function makeMovement(
  partId: string,
  type: Movement['type'],
  createdAt: string
): Movement {
  return {
    id: `mov_${partId}_${type}_${createdAt}`,
    workspaceId: 'org-1',
    organizationId: 'org-1',
    idempotencyKey: `idem_${partId}_${type}_${createdAt}`,
    type,
    transferGroupId: '',
    partId,
    partNumber: partId,
    partDescription: 'Part',
    quantity: 2,
    previousBalance: 10,
    newBalance: 8,
    rackId: 'R-01',
    rackCode: 'R-01',
    counterpartRackCode: '',
    referenceNo: '',
    remarks: '',
    performedByUid: 'uid-1',
    performedByName: 'Manager',
    createdAt,
  };
}

test('parseFlexibleDateToIso normalizes ISO, DD/MM/YYYY, DD-MM-YYYY, Date, and Excel serials', () => {
  assert.equal(parseFlexibleDateToIso('2026-11-15T14:30:00.000Z'), '2026-11-15');
  assert.equal(parseFlexibleDateToIso('15/11/2026'), '2026-11-15');
  assert.equal(parseFlexibleDateToIso('05-03-2026'), '2026-03-05');
  assert.equal(parseFlexibleDateToIso(new Date(Date.UTC(2026, 0, 9))), '2026-01-09');
  // Excel serial 46023 = 2026-01-01
  assert.equal(parseFlexibleDateToIso(46023), '2026-01-01');
  assert.equal(parseFlexibleDateToIso('invalid-date'), null);
});

test('classifyDaysIdle enforces exact FSN bucket boundaries and 365+ critical dead flag', () => {
  assert.deepEqual(classifyDaysIdle(0), { category: 'FAST', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(30), { category: 'FAST', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(31), { category: 'NORMAL', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(90), { category: 'NORMAL', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(91), { category: 'SLOW', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(180), { category: 'SLOW', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(181), { category: 'DEAD', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(365), { category: 'DEAD', isCriticalDead: false });
  assert.deepEqual(classifyDaysIdle(366), { category: 'DEAD', isCriticalDead: true });
});

test('computePartFsnAgeing resolves outward dates, DMS lastIssuedDate, vehicle fallback pricing, and blocked capital', () => {
  const refDate = '2026-12-01';

  const parts: Part[] = [
    // 1) Fast-moving via recent OUT movement (10 days ago -> 2026-11-21) even though imported lastIssuedDate is older
    makePart({
      id: 'p-fast',
      partNumber: 'FAST-001',
      description: 'Oil Filter Ace',
      unitPrice: 250,
      lastIssuedDate: '2026-01-01',
      partMinStock: 10,
    }),
    // 2) Normal-moving via imported DMS lastIssuedDate (60 days ago -> 2026-10-02)
    makePart({
      id: 'p-norm',
      partNumber: 'NORM-002',
      description: 'Fuel Filter Intra',
      unitPrice: 400,
      lastIssuedDate: '02/10/2026',
    }),
    // 3) Slow-moving via VehicleRegisterEntry outward + fallback unit price (120 days ago -> 2026-08-03)
    makePart({
      id: 'p-slow',
      partNumber: 'SLOW-003',
      description: 'Brake Shoe Set',
      partMinStock: 10,
    }),
    // 4) Critical Dead (never issued, fallback to Stock IN date > 365 days ago -> 2025-10-01)
    makePart({
      id: 'p-dead',
      partNumber: '=DEAD-004',
      description: '+Headlamp Assembly',
      unitPrice: 1200,
      partMinStock: 5,
      createdAt: '2025-05-01T00:00:00.000Z',
    }),
  ];

  const balances: StockBalance[] = [
    makeBalance('p-fast', 'A1', 4),
    makeBalance('p-norm', 'B2', 3),
    makeBalance('p-slow', 'C1', 5),
    makeBalance('p-dead', 'D4', 2),
  ];

  const movements: Movement[] = [
    makeMovement('p-fast', 'OUT', '2026-11-21T09:00:00.000Z'),
    makeMovement('p-dead', 'IN', '2025-10-01T10:00:00.000Z'),
  ];

  const vehicleEntries: VehicleRegisterEntry[] = [
    {
      id: 've-1',
      workspaceId: 'org-1',
      organizationId: 'org-1',
      date: '2026-08-03',
      vehicleNumber: 'GJ01AB1234',
      partId: 'p-slow',
      partNumber: 'SLOW-003',
      description: 'Brake Shoe Set',
      quantity: 2,
      jobCardNumber: 'JC-1001',
      paidPrice: 1600, // 800 per unit
      warrantyPrice: 0,
      amcPrice: 0,
      fmsPrice: 0,
      rackId: 'C1',
      rackCode: 'C1',
      movementId: 'm-ve-1',
      createdByUid: 'uid-1',
      createdBy: 'Exec',
      createdAt: '2026-08-03T12:00:00.000Z',
      updatedAt: '2026-08-03T12:00:00.000Z',
    },
  ];

  const records = computePartFsnAgeing({
    parts,
    balances,
    movements,
    vehicleEntries,
    referenceDate: refDate,
  });

  assert.equal(records.length, 4);
  // Sorted descending by daysIdle -> p-dead first, then p-slow, p-norm, p-fast
  assert.equal(records[0].partId, 'p-dead');
  assert.equal(records[0].fsnCategory, 'DEAD');
  assert.equal(records[0].isCriticalDead, true);
  assert.equal(records[0].neverIssued, true);
  assert.equal(records[0].dateSource, 'FALLBACK_IN');
  assert.equal(records[0].daysIdle, diffDaysUtc('2025-10-01', refDate));
  assert.equal(records[0].blockedValue, 2400);

  const slowRec = records.find((r) => r.partId === 'p-slow');
  assert.ok(slowRec);
  assert.equal(slowRec.fsnCategory, 'SLOW');
  assert.equal(slowRec.unitPrice, 800);
  assert.equal(slowRec.blockedValue, 4000);
  assert.equal(slowRec.neverIssued, false);

  const normRec = records.find((r) => r.partId === 'p-norm');
  assert.ok(normRec);
  assert.equal(normRec.fsnCategory, 'NORMAL');
  assert.equal(normRec.dateSource, 'IMPORTED_DATE');
  assert.equal(normRec.daysIdle, 60);

  const fastRec = records.find((r) => r.partId === 'p-fast');
  assert.ok(fastRec);
  assert.equal(fastRec.fsnCategory, 'FAST');
  assert.equal(fastRec.dateSource, 'OUT_MOVEMENT');
  assert.equal(fastRec.daysIdle, 10);
  assert.equal(fastRec.blockedValue, 1000);

  const summary = buildFsnSummaryMetrics(records);
  assert.equal(summary.fastCount, 1);
  assert.equal(summary.fastBlockedValue, 1000);
  assert.equal(summary.normalCount, 1);
  assert.equal(summary.slowCount, 1);
  assert.equal(summary.slowBlockedValue, 4000);
  assert.equal(summary.deadCount, 1);
  assert.equal(summary.deadBlockedValue, 2400);
  assert.equal(summary.criticalDeadCount, 1);
  assert.equal(summary.slowAndDeadCount, 2);

  // Smart PO Guardrail integration check: low-stock SLOW and DEAD candidates receive FSN flags
  const poCandidates = computeReorderCandidates({
    parts,
    balances,
    movements,
    vehicleEntries,
    referenceDate: refDate,
  });
  const poSlow = poCandidates.find((c) => c.partId === 'p-slow');
  const poDead = poCandidates.find((c) => c.partId === 'p-dead');
  const poFast = poCandidates.find((c) => c.partId === 'p-fast');

  assert.equal(poSlow?.fsnCategory, 'SLOW');
  assert.equal(poDead?.fsnCategory, 'DEAD');
  assert.equal(poDead?.isCriticalDead, true);
  assert.equal(poFast?.fsnCategory, 'FAST');

  // Excel export rows (EN & HI) + spreadsheet formula neutralization
  const enPayload = buildDeadStockExcelRows({ records, language: 'en' });
  assert.deepEqual(enPayload.headers, DEAD_STOCK_EXCEL_COLUMNS_EN);
  assert.equal(enPayload.rows[0]['Part Number'], "'=DEAD-004");
  assert.equal(enPayload.rows[0]['Description'], "'+Headlamp Assembly");
  assert.equal(enPayload.rows[0]['Blocked Value'], 2400);

  const hiPayload = buildDeadStockExcelRows({ records, language: 'hi' });
  assert.deepEqual(hiPayload.headers, DEAD_STOCK_EXCEL_COLUMNS_HI);
  assert.equal(hiPayload.rows[0]['अवरुद्ध मूल्य (₹)'], 2400);
  assert.ok(String(hiPayload.rows[0]['अंतिम जारी तिथि']).includes('कभी जारी नहीं'));
});
