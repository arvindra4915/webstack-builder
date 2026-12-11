import assert from 'node:assert/strict';
import test from 'node:test';
import { filterRackSuggestions, resolveRackSelection } from './rackSelectionUtils.ts';
import type { Rack } from '../types/rackstock.ts';

function makeRack(overrides: Partial<Rack> & { id: string; code: string }): Rack {
  return {
    id: overrides.id,
    workspaceId: overrides.workspaceId ?? 'rackstock-main',
    code: overrides.code,
    name: overrides.name ?? overrides.code,
    zone: overrides.zone ?? '',
    notes: overrides.notes ?? '',
    active: overrides.active ?? true,
    createdBy: overrides.createdBy ?? 'tester',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

test('resolveRackSelection matches existing racks case-insensitively and prefers active racks', () => {
  const inactiveH1 = makeRack({ id: 'rack_h1_old', code: 'H1', active: false });
  const activeH1 = makeRack({ id: 'rack_h1_active', code: 'H1', active: true });
  const rackA1 = makeRack({ id: 'rack_a1', code: 'A1', active: true });

  const matched = resolveRackSelection({
    inputText: '  h1 ',
    racks: [inactiveH1, rackA1, activeH1],
    allowCreate: true,
  });

  assert.ok(matched);
  assert.equal(matched.rackId, 'rack_h1_active');
  assert.equal(matched.rackCode, 'H1');
  assert.equal(matched.isNewRack, false);
  assert.equal(matched.matchedRack?.id, 'rack_h1_active');
});

test('resolveRackSelection allows creating a new sanitized uppercase rack when allowCreate is true', () => {
  const racks = [makeRack({ id: 'rack_a1', code: 'A1' })];

  const created = resolveRackSelection({
    inputText: ' h1 ',
    racks,
    allowCreate: true,
  });

  assert.ok(created);
  assert.equal(created.rackId, '');
  assert.equal(created.rackCode, 'H1');
  assert.equal(created.matchedRack, null);
  assert.equal(created.isNewRack, true);
});

test('resolveRackSelection rejects unknown racks when allowCreate is false (OUT / Transfer Source / Adjustment)', () => {
  const racks = [makeRack({ id: 'rack_a1', code: 'A1' })];

  const unknown = resolveRackSelection({
    inputText: 'H1',
    racks,
    allowCreate: false,
  });

  assert.equal(unknown, null);
});

test('resolveRackSelection returns null for blank/whitespace input', () => {
  const racks = [makeRack({ id: 'rack_a1', code: 'A1' })];

  assert.equal(
    resolveRackSelection({
      inputText: '   ',
      selectedRackId: 'rack_a1',
      racks,
      allowCreate: true,
    }),
    null
  );
});

test('filterRackSuggestions filters by code or name and shows full list on exact match', () => {
  const racks = [
    makeRack({ id: 'r1', code: 'A1', name: 'Engine Bay' }),
    makeRack({ id: 'r2', code: 'B2', name: 'Filters Tray' }),
    makeRack({ id: 'r3', code: 'H1', name: 'Heavy Hub' }),
  ];

  const byCode = filterRackSuggestions(racks, 'h', false);
  assert.deepEqual(
    byCode.map((r) => r.code),
    ['H1']
  );

  const byName = filterRackSuggestions(racks, 'filter', false);
  assert.deepEqual(
    byName.map((r) => r.code),
    ['B2']
  );

  const fullOnExact = filterRackSuggestions(racks, 'A1', true);
  assert.equal(fullOnExact.length, 3);
});
