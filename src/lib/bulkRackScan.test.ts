import assert from 'node:assert/strict';
import test from 'node:test';
import { upsertBulkScanRow, type BulkScanRow } from './bulkRackScan.ts';
import type { Part, StockBalance } from '../types/rackstock.ts';

function makePart(overrides: Partial<Part>): Part {
  return {
    id: 'p1',
    orgId: 'org1',
    partNumber: '504333900140',
    description: 'ASSY. LIFT AXLE CONTROL VALVE BS3/4/6',
    barcode: '',
    category: 'Brakes',
    unit: 'PCS',
    partMinStock: 2,
    unitPrice: 1000,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  } as Part;
}

function makeBalance(overrides: Partial<StockBalance>): StockBalance {
  return {
    id: 'b1',
    orgId: 'org1',
    partId: 'p1',
    partNumber: '504333900140',
    partDescription: 'ASSY. LIFT AXLE CONTROL VALVE BS3/4/6',
    barcode: '',
    rackId: 'rack-a1',
    rackCode: 'A1',
    currentBalance: 4,
    rackMinStock: 3,
    updatedAt: '',
    ...overrides,
  } as StockBalance;
}

test('bulk rack scan adds new row with qty 1 and merges duplicate scans by incrementing qty', () => {
  let seq = 0;
  const makeKey = () => `k-${++seq}`;
  const parts = [makePart({ id: 'p1', partNumber: '504333900140', description: 'VALVE BS3/4/6' })];
  const balances = [makeBalance({ partId: 'p1', rackId: 'rack-a1', currentBalance: 4, rackMinStock: 3 })];

  // Scan 1: existing catalog part (matches even if barcode omits description)
  const r1 = upsertBulkScanRow(
    [],
    { partNumber: '504333900140', description: '' },
    parts,
    balances,
    'rack-a1',
    makeKey
  );
  assert.equal(r1.merged, false);
  assert.equal(r1.rows.length, 1);
  assert.equal(r1.rows[0].qty, 1);
  assert.equal(r1.rows[0].description, 'VALVE BS3/4/6');
  assert.equal(r1.rows[0].existingPartId, 'p1');
  assert.equal(r1.rows[0].existingRackQty, 4);
  assert.equal(r1.rows[0].existingRackMinStock, 3);

  // Scan 2: different brand-new part with description
  const r2 = upsertBulkScanRow(
    r1.rows,
    { partNumber: '571009770112', description: 'FUEL FILTER ASSY BS6' },
    parts,
    balances,
    'rack-a1',
    makeKey
  );
  assert.equal(r2.merged, false);
  assert.equal(r2.rows.length, 2);
  assert.equal(r2.rows[0].partNumber, '571009770112'); // newest row on top
  assert.equal(r2.rows[0].qty, 1);
  assert.equal(r2.rows[0].isExistingCatalogPart, false);

  // Scan 3: repeat first part (lowercase) -> merges and qty becomes 2
  const r3 = upsertBulkScanRow(
    r2.rows,
    { partNumber: '504333900140', description: 'VALVE BS3/4/6' },
    parts,
    balances,
    'rack-a1',
    makeKey
  );
  assert.equal(r3.merged, true);
  assert.equal(r3.rows.length, 2);
  const valveRow = r3.rows.find((r) => r.partNumber === '504333900140') as BulkScanRow;
  assert.equal(valveRow.qty, 2);

  // Scan 4: repeat second part -> merges and qty becomes 2
  const r4 = upsertBulkScanRow(
    r3.rows,
    { partNumber: '571009770112', description: '' },
    parts,
    balances,
    'rack-a1',
    makeKey
  );
  assert.equal(r4.merged, true);
  assert.equal(r4.rows.length, 2);
  const filterRow = r4.rows.find((r) => r.partNumber === '571009770112') as BulkScanRow;
  assert.equal(filterRow.qty, 2);
  assert.equal(filterRow.description, 'FUEL FILTER ASSY BS6');
});

test('bulk rack scan fills missing description if a subsequent scan of the same part includes it', () => {
  let seq = 0;
  const makeKey = () => `k-${++seq}`;
  const r1 = upsertBulkScanRow(
    [],
    { partNumber: 'NEW-123', description: '' },
    [],
    [],
    'rack-b1',
    makeKey
  );
  assert.equal(r1.rows[0].description, '');
  assert.equal(r1.rows[0].qty, 1);

  const r2 = upsertBulkScanRow(
    r1.rows,
    { partNumber: 'new-123', description: 'OIL SEAL REAR HUB' },
    [],
    [],
    'rack-b1',
    makeKey
  );
  assert.equal(r2.merged, true);
  assert.equal(r2.rows.length, 1);
  assert.equal(r2.rows[0].qty, 2);
  assert.equal(r2.rows[0].description, 'OIL SEAL REAR HUB');
});
