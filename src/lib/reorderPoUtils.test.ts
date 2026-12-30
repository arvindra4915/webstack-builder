import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PO_EXCEL_COLUMNS,
  buildPoDraftPrintableHtml,
  buildPoExcelRows,
  calculateSuggestedOrderQty,
  computeReorderCandidates,
  generatePoNumber,
} from './reorderPoUtils.ts';
import { computeInventoryHealthSummary } from './inventoryService.ts';
import type { Part, PoDraftSnapshot, StockBalance } from '../types/rackstock.ts';

function makePart(overrides: Partial<Part> = {}): Part {
  return {
    id: 'p1',
    workspaceId: 'org-1',
    organizationId: 'org-1',
    partNumber: 'PART-001',
    description: 'Oil Filter Cartridge',
    barcode: 'BAR-001',
    category: 'Filters',
    unit: 'PCS',
    partMinStock: 5,
    createdBy: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBalance(overrides: Partial<StockBalance> = {}): StockBalance {
  return {
    id: 'b1',
    workspaceId: 'org-1',
    organizationId: 'org-1',
    partId: 'p1',
    partNumber: 'PART-001',
    partDescription: 'Oil Filter Cartridge',
    barcode: 'BAR-001',
    rackId: 'r1',
    rackCode: 'A1',
    totalIn: 10,
    totalOut: 8,
    currentBalance: 2,
    rackMinStock: 2,
    updatedBy: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('calculateSuggestedOrderQty follows max(minStock * 2 - currentStock, 1)', () => {
  assert.equal(calculateSuggestedOrderQty(0, 5), 10);
  assert.equal(calculateSuggestedOrderQty(2, 5), 8);
  assert.equal(calculateSuggestedOrderQty(5, 5), 5);
  assert.equal(calculateSuggestedOrderQty(0, 0), 1);
  assert.equal(calculateSuggestedOrderQty(12, 5), 1);
});

test('computeReorderCandidates detects out-of-stock and <= minStock parts, aggregates racks, and excludes healthy parts', () => {
  const parts: Part[] = [
    makePart({ id: 'p-out', partNumber: 'P-OUT', description: 'Brake Pad Set', partMinStock: 4 }),
    makePart({ id: 'p-low', partNumber: 'P-LOW', description: 'Air Filter', partMinStock: 5 }),
    makePart({ id: 'p-ok', partNumber: 'P-OK', description: 'Wiper Blade', partMinStock: 3 }),
  ];

  const balances: StockBalance[] = [
    makeBalance({ id: 'b-low-1', partId: 'p-low', rackId: 'r1', rackCode: 'R-02', currentBalance: 2 }),
    makeBalance({ id: 'b-low-2', partId: 'p-low', rackId: 'r2', rackCode: 'R-01', currentBalance: 3 }),
    makeBalance({ id: 'b-ok-1', partId: 'p-ok', rackId: 'r1', rackCode: 'R-03', currentBalance: 10 }),
  ];

  const candidates = computeReorderCandidates({ parts, balances });
  assert.equal(candidates.length, 2);

  // Out of stock comes first and defaults to VOR Urgent
  assert.equal(candidates[0].partId, 'p-out');
  assert.equal(candidates[0].status, 'out_of_stock');
  assert.equal(candidates[0].currentStock, 0);
  assert.equal(candidates[0].suggestedOrderQty, 8);
  assert.equal(candidates[0].orderType, 'VOR');
  assert.equal(candidates[0].rackLocations, '—');

  // At minStock (2 + 3 === 5 <= 5) is included as low_stock + REGULAR + sorted racks
  assert.equal(candidates[1].partId, 'p-low');
  assert.equal(candidates[1].status, 'low_stock');
  assert.equal(candidates[1].currentStock, 5);
  assert.equal(candidates[1].suggestedOrderQty, 5);
  assert.equal(candidates[1].orderType, 'REGULAR');
  assert.equal(candidates[1].rackLocations, 'R-01 (3), R-02 (2)');
});

test('generatePoNumber increments sequential suffix per date', () => {
  const existing: PoDraftSnapshot[] = [
    {
      id: 'd1',
      organizationId: 'org-1',
      poNumber: 'PO-20261209-0001',
      createdAtIso: '2026-12-09T00:00:00.000Z',
      draftDate: '2026-12-09',
      createdBy: 'Admin',
      supplierNote: '',
      totalItems: 0,
      totalUnits: 0,
      vorCount: 0,
      items: [],
    },
    {
      id: 'd2',
      organizationId: 'org-1',
      poNumber: 'PO-20261209-0003',
      createdAtIso: '2026-12-09T01:00:00.000Z',
      draftDate: '2026-12-09',
      createdBy: 'Admin',
      supplierNote: '',
      totalItems: 0,
      totalUnits: 0,
      vorCount: 0,
      items: [],
    },
  ];

  assert.equal(generatePoNumber(existing, '2026-12-09'), 'PO-20261209-0004');
  assert.equal(generatePoNumber(existing, '2026-12-10'), 'PO-20261210-0001');
});

test('buildPoExcelRows exports clean PO columns without Unit Price or Estimated Value and sanitizes cells', () => {
  const rows = buildPoExcelRows([
    {
      partId: 'p1',
      partNumber: '=CMD()',
      description: '+Malicious Desc',
      unit: 'PCS',
      currentStock: 1,
      minStock: 4,
      suggestedOrderQty: 7,
      orderQty: 7,
      orderType: 'VOR',
      rackLocations: 'A1 (1)',
    },
  ]);

  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), [...PO_EXCEL_COLUMNS]);
  assert.equal('Unit Price' in rows[0], false);
  assert.equal('Estimated Value' in rows[0], false);
  assert.equal(rows[0]['Sr No'], 1);
  assert.equal(rows[0]['Part Number'], "'=CMD()");
  assert.equal(rows[0]['Part Description'], "'+Malicious Desc");
  assert.equal(rows[0]['Order Type (Regular/VOR)'], 'VOR Urgent');
});

test('buildPoDraftPrintableHtml renders localized English and Hindi PO documents without price/value columns', () => {
  const baseParams = {
    poNumber: 'PO-20261209-0001',
    draftDate: '2026-12-09',
    supplierNote: 'TATA Genuine Hub <Main>',
    items: [
      {
        partId: 'p1',
        partNumber: 'PART-99',
        description: 'Clutch Plate',
        unit: 'PCS',
        currentStock: 0,
        minStock: 2,
        suggestedOrderQty: 4,
        orderQty: 4,
        orderType: 'VOR' as const,
        rackLocations: '—',
      },
    ],
  };

  const enHtml = buildPoDraftPrintableHtml({ ...baseParams, language: 'en' });
  assert.match(enHtml, /PURCHASE ORDER DRAFT/);
  assert.match(enHtml, /TATA Genuine Hub &lt;Main&gt;/);
  assert.match(enHtml, /VOR Urgent/);
  assert.doesNotMatch(enHtml, /Unit Price/);
  assert.doesNotMatch(enHtml, /Estimated Value/);

  const hiHtml = buildPoDraftPrintableHtml({ ...baseParams, language: 'hi' });
  assert.match(hiHtml, /क्रय आदेश \(PO\) ड्राफ्ट/);
  assert.match(hiHtml, /VOR अत्यावश्यक/);
  assert.doesNotMatch(hiHtml, /इकाई मूल्य/);
  assert.doesNotMatch(hiHtml, /अनुमानित मूल्य/);
});

test('computeInventoryHealthSummary matches computeReorderCandidates exactly (zero-rack parts, multi-rack parts, negative balances)', () => {
  const parts: Part[] = [
    makePart({ id: 'p-no-rack', partNumber: 'P-NR', partMinStock: 0 }),
    makePart({ id: 'p-zero-bal', partNumber: 'P-ZB', partMinStock: 3 }),
    makePart({ id: 'p-low-multi', partNumber: 'P-LM', partMinStock: 5 }),
    makePart({ id: 'p-healthy', partNumber: 'P-OK', partMinStock: 4 }),
  ];

  const balances: StockBalance[] = [
    makeBalance({ id: 'b1', partId: 'p-zero-bal', rackId: 'r1', rackCode: 'A1', currentBalance: 0 }),
    makeBalance({ id: 'b2', partId: 'p-low-multi', rackId: 'r1', rackCode: 'A1', currentBalance: 2 }),
    makeBalance({ id: 'b3', partId: 'p-low-multi', rackId: 'r2', rackCode: 'B2', currentBalance: 2 }),
    makeBalance({ id: 'b4', partId: 'p-healthy', rackId: 'r1', rackCode: 'C1', currentBalance: 10 }),
  ];

  const health = computeInventoryHealthSummary(parts, balances);
  const candidates = computeReorderCandidates({ parts, balances });
  const poOutOfStock = candidates.filter((c) => c.status === 'out_of_stock').length;
  const poLowStock = candidates.filter((c) => c.status === 'low_stock').length;

  assert.equal(health.outOfStockCount, poOutOfStock);
  assert.equal(health.lowStockCount, poLowStock);
  assert.equal(health.totalAlertCount, candidates.length);
  assert.equal(health.outOfStockCount, 2);
  assert.equal(health.lowStockCount, 1);
  assert.equal(health.totalAlertCount, 3);
  assert.equal(health.totalUnits, 14);
});

