import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPartFromInventory } from './estimateCalculations.ts';
import {
  EXCEL_EXPORT_COLUMNS,
  buildReconciliationPreview,
  validateExcelHeaders,
} from './excelUtils.ts';
import {
  MAX_ALTERNATE_PART_NOS,
  formatAlternatePartNos,
  getPartStockSummary,
  normalizePartCode,
  parseAlternatePartNosInput,
  partMatchesSearchQuery,
  resolvePartByCodeOrCrossRef,
  resolveSupersessionInfo,
  sanitizeCompatibleModels,
} from './partLinkingUtils.ts';
import type { Part, Rack, StockBalance } from '../types/rackstock.ts';

function makePart(overrides: Partial<Part> & { id: string; partNumber: string }): Part {
  return {
    id: overrides.id,
    workspaceId: overrides.workspaceId ?? 'rackstock-main',
    partNumber: overrides.partNumber,
    description: overrides.description ?? `Part ${overrides.partNumber}`,
    barcode: overrides.barcode ?? '',
    category: overrides.category ?? 'General',
    unit: overrides.unit ?? 'PCS',
    partMinStock: overrides.partMinStock ?? 2,
    sellingRate: overrides.sellingRate,
    supersededBy: overrides.supersededBy,
    replacesPartNo: overrides.replacesPartNo,
    alternatePartNos: overrides.alternatePartNos,
    compatibleModels: overrides.compatibleModels,
    createdBy: overrides.createdBy ?? 'tester',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeBalance(
  part: Part,
  rackCode: string,
  currentBalance: number
): StockBalance {
  const rackId = `rack_${rackCode}`;
  return {
    id: `${part.id}__${rackId}`,
    workspaceId: part.workspaceId,
    partId: part.id,
    partNumber: part.partNumber,
    partDescription: part.description,
    barcode: part.barcode,
    rackId,
    rackCode,
    totalIn: currentBalance,
    totalOut: 0,
    currentBalance,
    rackMinStock: part.partMinStock,
    updatedBy: 'tester',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

test('parseAlternatePartNosInput normalizes, deduplicates, excludes self, and caps at 25', () => {
  const parsed = parseAlternatePartNosInput(
    ' skf-6205 ; SKF-6205, fag-6205\nnsk-6205 | brg-6205-2rs ',
    'BRG-6205-2RS'
  );
  assert.deepEqual(parsed, ['SKF-6205', 'FAG-6205', 'NSK-6205']);
  assert.equal(formatAlternatePartNos(parsed), 'SKF-6205, FAG-6205, NSK-6205');

  const thirty = Array.from({ length: 30 }, (_, idx) => `ALT-${idx + 1}`);
  const capped = parseAlternatePartNosInput(thirty);
  assert.equal(capped.length, MAX_ALTERNATE_PART_NOS);
  assert.equal(capped[0], 'ALT-1');
  assert.equal(capped[24], 'ALT-25');
});

test('sanitizeCompatibleModels trims and enforces 300-char limit cleanly', () => {
  const longText = 'Ace Gold, Intra V30, '.repeat(30);
  const sanitized = sanitizeCompatibleModels(`  ${longText}  `);
  assert.ok(sanitized.length <= 300);
  assert.equal(normalizePartCode(' ab-123  '), 'AB-123');
});

test('partMatchesSearchQuery matches supersededBy, replacesPartNo, alternatePartNos, compatibleModels, and racks', () => {
  const part = makePart({
    id: 'p1',
    partNumber: '270215400101',
    description: 'Fuel Filter Element',
    supersededBy: '270215400199',
    replacesPartNo: '270215400001',
    alternatePartNos: ['BOSCH-F002H', 'MAHLE-KX1'],
    compatibleModels: 'Ace Gold, Intra V30, Yodha',
  });
  const balances = [makeBalance(part, 'R-A1', 6)];

  assert.equal(partMatchesSearchQuery(part, '270215400199', balances), true);
  assert.equal(partMatchesSearchQuery(part, '270215400001', balances), true);
  assert.equal(partMatchesSearchQuery(part, 'bosch-f002', balances), true);
  assert.equal(partMatchesSearchQuery(part, 'Intra V30', balances), true);
  assert.equal(partMatchesSearchQuery(part, 'r-a1', balances), true);
  assert.equal(partMatchesSearchQuery(part, 'NON-EXISTENT-999', balances), false);
});

test('resolveSupersessionInfo follows forward supersededBy chain, picks best stocked rack, and protects against cycles', () => {
  const oldPart = makePart({
    id: 'p_old',
    partNumber: 'OLD-100',
    supersededBy: 'MID-200',
    alternatePartNos: ['ALT-300'],
  });
  const midPart = makePart({
    id: 'p_mid',
    partNumber: 'MID-200',
    supersededBy: 'NEW-300',
  });
  const newPart = makePart({
    id: 'p_new',
    partNumber: 'NEW-300',
  });
  const altPart = makePart({
    id: 'p_alt',
    partNumber: 'ALT-300',
  });

  const parts = [oldPart, midPart, newPart, altPart];
  const balances = [
    makeBalance(oldPart, 'A1', 0),
    makeBalance(newPart, 'B2', 3),
    makeBalance(newPart, 'C4', 11),
    makeBalance(altPart, 'D1', 5),
  ];

  const info = resolveSupersessionInfo({ part: oldPart }, parts, balances);
  assert.equal(info.isSuperseded, true);
  assert.equal(info.sourceStock, 0);
  assert.equal(info.replacementPart?.id, 'p_new');
  assert.equal(info.replacementPartNumber, 'NEW-300');
  assert.equal(info.replacementStock, 14);
  assert.equal(info.replacementBestRackId, 'rack_C4');
  assert.equal(info.replacementBestRackCode, 'C4');
  assert.equal(info.replacementRackText, 'C4 (11), B2 (3)');
  assert.equal(info.hasInStockAlternate, true);
  assert.equal(info.alternateParts[0].part.partNumber, 'ALT-300');

  // Cycle protection: A -> B -> A must terminate cleanly
  const cycA = makePart({ id: 'ca', partNumber: 'CYC-A', supersededBy: 'CYC-B' });
  const cycB = makePart({ id: 'cb', partNumber: 'CYC-B', supersededBy: 'CYC-A' });
  const cycRes = resolveSupersessionInfo({ part: cycA }, [cycA, cycB], []);
  assert.equal(cycRes.isSuperseded, true);
  assert.equal(cycRes.replacementPart?.id, 'cb');
  assert.equal(cycRes.replacementPartNumber, 'CYC-B');
});

test('resolveSupersessionInfo reverse-matches searched old part number via replacesPartNo & reciprocal alternates', () => {
  const newPart = makePart({
    id: 'p_rep',
    partNumber: '2786-NEW',
    replacesPartNo: '2786-OLD',
  });
  const altPart = makePart({
    id: 'p_alt2',
    partNumber: 'OEM-ALT-2',
    alternatePartNos: ['2786-OLD'],
  });
  const balances = [
    makeBalance(newPart, 'R1', 7),
    makeBalance(altPart, 'R9', 2),
  ];

  // User searches old part code that does NOT exist as its own catalog record
  const info = resolveSupersessionInfo({ query: '2786-old' }, [newPart, altPart], balances);
  assert.equal(info.sourcePart, null);
  assert.equal(info.isSuperseded, true);
  assert.equal(info.replacementPartNumber, '2786-NEW');
  assert.equal(info.replacementStock, 7);
  assert.equal(info.replacementBestRackCode, 'R1');
  assert.equal(info.hasInStockAlternate, true);
  assert.equal(info.alternateParts[0].part.partNumber, 'OEM-ALT-2');

  const crossLookup = resolvePartByCodeOrCrossRef('2786-OLD', [newPart, altPart]);
  assert.equal(crossLookup.matchedPart?.id, 'p_rep');
  assert.equal(crossLookup.matchedVia, 'replacesPartNo');
});

test('detectPartFromInventory keeps backward-compatibility while attaching supersession metadata', () => {
  const oldPart = makePart({
    id: 'p1',
    partNumber: 'FILTER-OLD',
    supersededBy: 'FILTER-NEW',
    sellingRate: 450,
  });
  const newPart = makePart({
    id: 'p2',
    partNumber: 'FILTER-NEW',
  });
  const balances = [
    makeBalance(oldPart, 'A1', 0),
    makeBalance(newPart, 'A2', 9),
  ];

  const detected = detectPartFromInventory('FILTER-OLD', [oldPart, newPart], balances, []);
  assert.equal(detected.matchedPart?.id, 'p1');
  assert.equal(detected.matchedVia, 'partNumber');
  assert.equal(detected.availableStock, 0);
  assert.equal(detected.suggestedRate, 450);
  assert.equal(detected.supersession?.isSuperseded, true);
  assert.equal(detected.supersession?.replacementPartNumber, 'FILTER-NEW');
  assert.equal(detected.supersession?.replacementStock, 9);

  const summary = getPartStockSummary('p2', balances);
  assert.equal(summary.totalStock, 9);
  assert.equal(summary.bestRackCode, 'A2');
});

test('Excel linking columns are exported and trigger min_only metadata updates during reconciliation', () => {
  assert.ok(EXCEL_EXPORT_COLUMNS.includes('Superseded By'));
  assert.ok(EXCEL_EXPORT_COLUMNS.includes('Replaces Part No'));
  assert.ok(EXCEL_EXPORT_COLUMNS.includes('Alternate Parts'));
  assert.ok(EXCEL_EXPORT_COLUMNS.includes('Compatible Models'));

  const headerCheck = validateExcelHeaders([...EXCEL_EXPORT_COLUMNS]);
  assert.equal(headerCheck.valid, true);

  const existingPart = makePart({
    id: 'p1',
    partNumber: 'BRG-6205',
    partMinStock: 5,
  });
  const racks: Rack[] = [
    {
      id: 'rack_A1',
      workspaceId: 'rackstock-main',
      code: 'A1',
      name: 'Rack A1',
      zone: 'Zone A',
      notes: '',
      active: true,
      createdBy: 'tester',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const balances = [makeBalance(existingPart, 'A1', 10)];

  const preview = buildReconciliationPreview(
    [
      {
        rowIndex: 2,
        partNumber: 'BRG-6205',
        partDescription: existingPart.description,
        barcode: '',
        category: 'Bearings',
        unit: 'PCS',
        rackCode: 'A1',
        targetBalance: 10,
        minStock: 5,
        supersededBy: 'BRG-6205-HD',
        replacesPartNo: 'BRG-6205-OLD',
        alternatePartNos: ['SKF-6205'],
        compatibleModels: 'Ace Gold, Intra V30',
      },
    ],
    [existingPart],
    racks,
    balances
  );

  assert.equal(preview.length, 1);
  assert.equal(preview[0].action, 'min_only');
});
