import assert from 'node:assert/strict';
import {
  calculatePartTotalStock,
  calculateWorkspaceTotalStock,
  computeDailyVehicleReport,
  computeSmartStockMonitoring,
  filterActiveStockBalances,
  reconcileRackBalanceFromMovements,
} from './stockLedger.ts';
import { WORKSPACE_ID } from '../types/rackstock.ts';
import type {
  Movement,
  Part,
  Rack,
  StockBalance,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

function makePart(id: string, partNumber: string): Part {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    partNumber,
    description: `Test Part ${partNumber}`,
    barcode: '',
    category: 'Spares',
    unit: 'PCS',
    partMinStock: 1,
    createdBy: 'admin_1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function makeRack(id: string, code: string): Rack {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    code,
    name: code,
    zone: 'A',
    notes: '',
    active: true,
    createdBy: 'admin_1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

/**
 * In-memory atomic store mirroring our Firestore transaction semantics in inventoryService.ts:
 * - savePart (cleans orphans if !partExists, creates/updates part & rack balance, logs IN)
 * - deleteStockBalanceRecord (deletes ONLY Part+Rack balance, logs DELETE with idempotency key)
 * - deletePartRecord (deletes Part + ALL its balances atomically, logs DELETE per rack)
 */
class AtomicInventoryHarness {
  parts = new Map<string, Part>();
  racks = new Map<string, Rack>();
  balances = new Map<string, StockBalance>();
  movements = new Map<string, Movement>();
  private tick = 0;

  private nextIso(): string {
    this.tick += 1;
    return `2026-12-01T00:00:${String(this.tick).padStart(2, '0')}.000Z`;
  }

  seedRack(code: string): Rack {
    const id = `rack_${code}`;
    const rack = makeRack(id, code);
    this.racks.set(id, rack);
    return rack;
  }

  addPartToRack(partNumber: string, rackCode: string, qty: number, idempotencyKey: string): void {
    const partId = `part_${partNumber}`;
    const rackId = `rack_${rackCode}`;
    const balId = `${partId}__${rackId}`;
    if (this.movements.has(idempotencyKey)) return;

    const partExisted = this.parts.has(partId);
    if (!partExisted) {
      this.parts.set(partId, makePart(partId, partNumber));
      // Mirror savePart orphan cleanup for other racks
      for (const [id, b] of Array.from(this.balances.entries())) {
        if (b.partId === partId && id !== balId) {
          this.balances.delete(id);
        }
      }
    }

    const existingBal = this.balances.get(balId);
    const prevBal = partExisted && existingBal ? existingBal.currentBalance : 0;
    const prevIn = partExisted && existingBal ? existingBal.totalIn : 0;
    const prevOut = partExisted && existingBal ? existingBal.totalOut : 0;
    const nextBal = prevBal + qty;
    const now = this.nextIso();

    this.balances.set(balId, {
      id: balId,
      workspaceId: WORKSPACE_ID,
      partId,
      partNumber,
      partDescription: `Test Part ${partNumber}`,
      barcode: '',
      rackId,
      rackCode,
      totalIn: prevIn + qty,
      totalOut: prevOut,
      currentBalance: nextBal,
      rackMinStock: 0,
      updatedBy: 'admin_1',
      createdAt: existingBal?.createdAt ?? now,
      updatedAt: now,
    });

    if (qty > 0) {
      this.movements.set(idempotencyKey, {
        id: idempotencyKey,
        workspaceId: WORKSPACE_ID,
        idempotencyKey,
        type: 'IN',
        transferGroupId: '',
        partId,
        partNumber,
        partDescription: `Test Part ${partNumber}`,
        rackId,
        rackCode,
        counterpartRackCode: '',
        quantity: qty,
        previousBalance: prevBal,
        newBalance: nextBal,
        referenceNo: 'OPENING-STOCK',
        remarks: `Opening stock in Rack ${rackCode}`,
        performedByUid: 'admin_1',
        performedByName: 'Admin',
        createdAt: now,
      });
    }
  }

  deleteRackStock(partNumber: string, rackCode: string, idempotencyKey: string): { skipped: boolean } {
    if (this.movements.has(idempotencyKey)) return { skipped: true };
    const partId = `part_${partNumber}`;
    const rackId = `rack_${rackCode}`;
    const balId = `${partId}__${rackId}`;
    const existing = this.balances.get(balId);
    if (!existing) throw new Error('Stock entry already deleted');

    const now = this.nextIso();
    this.balances.delete(balId);
    this.movements.set(idempotencyKey, {
      id: idempotencyKey,
      workspaceId: WORKSPACE_ID,
      idempotencyKey,
      type: 'DELETE',
      transferGroupId: '',
      partId,
      partNumber,
      partDescription: existing.partDescription,
      rackId,
      rackCode,
      counterpartRackCode: '',
      quantity: -existing.currentBalance,
      previousBalance: existing.currentBalance,
      newBalance: 0,
      referenceNo: 'STOCK-DELETE',
      remarks: `Deleted from Rack ${rackCode}`,
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: now,
    });
    return { skipped: false };
  }

  deleteWholePart(partNumber: string, baseKey: string): { skipped: boolean } {
    const partId = `part_${partNumber}`;
    const firstMoveId = `${baseKey}_0`;
    if (!this.parts.has(partId) && this.movements.has(firstMoveId)) {
      return { skipped: true };
    }

    const matching = Array.from(this.balances.values()).filter((b) => b.partId === partId);
    const now = this.nextIso();
    matching.forEach((b, idx) => {
      this.balances.delete(b.id);
      const moveId = `${baseKey}_${idx}`;
      if (!this.movements.has(moveId)) {
        this.movements.set(moveId, {
          id: moveId,
          workspaceId: WORKSPACE_ID,
          idempotencyKey: moveId,
          type: 'DELETE',
          transferGroupId: '',
          partId,
          partNumber: b.partNumber,
          partDescription: b.partDescription,
          rackId: b.rackId,
          rackCode: b.rackCode,
          counterpartRackCode: '',
          quantity: -b.currentBalance,
          previousBalance: b.currentBalance,
          newBalance: 0,
          referenceNo: 'PART-DELETE',
          remarks: `Deleted part ${partNumber}`,
          performedByUid: 'admin_1',
          performedByName: 'Admin',
          createdAt: now,
        });
      }
    });
    this.parts.delete(partId);
    return { skipped: false };
  }

  getActiveBalances(): StockBalance[] {
    return filterActiveStockBalances(
      Array.from(this.parts.values()),
      Array.from(this.racks.values()),
      Array.from(this.balances.values())
    );
  }

  getMovements(): Movement[] {
    return Array.from(this.movements.values());
  }
}

// =========================================================================
// TEST 1: MANDATORY INVENTORY TEST (Per-Rack Delete Path)
// Add A3 qty 4 -> Delete A3 -> Verify DELETE tx & A3=0 -> Add A1 qty 4 ->
// Total = 4 (not 8) -> Delete A1 -> Verify DELETE tx & total=0 ->
// Add A1 qty 4 again -> Total = 4 (not 12)
// =========================================================================
{
  const h = new AtomicInventoryHarness();
  h.seedRack('A3');
  h.seedRack('A1');

  h.addPartToRack('P100', 'A3', 4, 'open_1');
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P100'), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P100', 'rack_A3'), 4);

  // Delete A3
  h.deleteRackStock('P100', 'A3', 'del_a3');
  const delMoves1 = h.getMovements().filter((m) => m.type === 'DELETE');
  assert.equal(delMoves1.length, 1);
  assert.equal(delMoves1[0].rackCode, 'A3');
  assert.equal(delMoves1[0].quantity, -4);
  assert.equal(delMoves1[0].previousBalance, 4);
  assert.equal(delMoves1[0].newBalance, 0);
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P100'), 0);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P100', 'rack_A3'), 0);

  // Retry delete A3 with same idempotency key -> must NOT create duplicate DELETE movement
  const retryRes = h.deleteRackStock('P100', 'A3', 'del_a3');
  assert.equal(retryRes.skipped, true);
  assert.equal(h.getMovements().filter((m) => m.type === 'DELETE').length, 1);

  // Add A1 qty 4 -> Total must be 4, NOT 8
  h.addPartToRack('P100', 'A1', 4, 'open_2');
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P100'), 4);
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P100', 'rack_A1'), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P100', 'rack_A3'), 0);

  // Delete A1 -> Another DELETE tx, total becomes 0
  h.deleteRackStock('P100', 'A1', 'del_a1');
  const delMoves2 = h.getMovements().filter((m) => m.type === 'DELETE');
  assert.equal(delMoves2.length, 2);
  assert.equal(delMoves2[1].rackCode, 'A1');
  assert.equal(delMoves2[1].quantity, -4);
  assert.equal(delMoves2[1].previousBalance, 4);
  assert.equal(delMoves2[1].newBalance, 0);
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P100'), 0);
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 0);

  // Add A1 qty 4 again -> Total must remain 4, NOT 12
  h.addPartToRack('P100', 'A1', 4, 'open_3');
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P100'), 4);
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P100', 'rack_A1'), 4);

  console.log('PASS: Test 1 — Mandatory A3/A1 sequence (Per-Rack Delete Path)');
}

// =========================================================================
// TEST 2: MANDATORY INVENTORY TEST (Whole-Part Delete Path)
// =========================================================================
{
  const h = new AtomicInventoryHarness();
  h.seedRack('A3');
  h.seedRack('A1');

  h.addPartToRack('P200', 'A3', 4, 'open_p1');
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);

  h.deleteWholePart('P200', 'delpart_1');
  assert.equal(h.balances.size, 0, 'Deleting part must delete all its stockBalances');
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 0);
  assert.equal(h.getMovements().filter((m) => m.type === 'DELETE').length, 1);

  h.addPartToRack('P200', 'A1', 4, 'open_p2');
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);

  h.deleteWholePart('P200', 'delpart_2');
  assert.equal(h.balances.size, 0);
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 0);
  assert.equal(h.getMovements().filter((m) => m.type === 'DELETE').length, 2);

  h.addPartToRack('P200', 'A1', 4, 'open_p3');
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P200', 'rack_A1'), 4);

  console.log('PASS: Test 2 — Mandatory A3/A1 sequence (Whole-Part Delete Path)');
}

// =========================================================================
// TEST 3: MULTI-RACK ISOLATION
// Deleting Part from Rack A3 must NEVER delete or hide the same Part in Rack A1
// =========================================================================
{
  const h = new AtomicInventoryHarness();
  h.seedRack('A1');
  h.seedRack('A3');

  h.addPartToRack('P300', 'A1', 4, 'open_m1');
  h.addPartToRack('P300', 'A3', 6, 'open_m2');
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P300'), 10);

  h.deleteRackStock('P300', 'A3', 'del_m_a3');
  const active = h.getActiveBalances();
  assert.equal(active.length, 1);
  assert.equal(active[0].rackCode, 'A1');
  assert.equal(active[0].currentBalance, 4);
  assert.equal(calculatePartTotalStock(active, 'part_P300'), 4);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P300', 'rack_A3'), 0);
  assert.equal(reconcileRackBalanceFromMovements(h.getMovements(), 'part_P300', 'rack_A1'), 4);

  console.log('PASS: Test 3 — Multi-rack isolation (Delete A3 keeps A1 intact)');
}

// =========================================================================
// TEST 4: LEGACY ORPHANED STOCK RECOVERY
// Pre-existing orphaned A3 balance (qty 4) from old buggy delete must be
// excluded from totals and cleaned up when re-adding part in A1 (qty 4)
// =========================================================================
{
  const h = new AtomicInventoryHarness();
  h.seedRack('A1');
  h.seedRack('A3');

  // Inject pre-existing orphaned A3 balance with no parent Part doc
  h.balances.set('part_P400__rack_A3', {
    id: 'part_P400__rack_A3',
    workspaceId: WORKSPACE_ID,
    partId: 'part_P400',
    partNumber: 'P400',
    partDescription: 'Orphaned Part',
    barcode: '',
    rackId: 'rack_A3',
    rackCode: 'A3',
    totalIn: 4,
    totalOut: 0,
    currentBalance: 4,
    rackMinStock: 0,
    updatedBy: 'admin_1',
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  });

  // Active total excludes orphaned balance immediately
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 0);

  // Re-adding P400 in A1 qty 4 cleans orphaned A3 and produces exact total 4 (not 8)
  h.addPartToRack('P400', 'A1', 4, 'open_orphan_fix');
  assert.equal(h.balances.has('part_P400__rack_A3'), false);
  assert.equal(calculatePartTotalStock(h.getActiveBalances(), 'part_P400'), 4);
  assert.equal(calculateWorkspaceTotalStock(h.getActiveBalances()), 4);

  console.log('PASS: Test 4 — Legacy orphaned stock recovery');
}

// =========================================================================
// TEST 5: JOB CARD DEDUCTION, IDEMPOTENCY, EDIT BY DIFFERENCE, MULTI-RACK & CANCELLATION REVERSAL
// =========================================================================
{
  const h = new AtomicInventoryHarness();
  h.seedRack('R1');
  h.seedRack('R2');
  h.addPartToRack('BRK01', 'R1', 10, 'jc_open_r1');
  h.addPartToRack('BRK01', 'R2', 5, 'jc_open_r2');

  const jcEntries = new Map<string, VehicleRegisterEntry>();

  const issueJobCard = (
    idempotencyKey: string,
    rackCode: string,
    qty: number,
    vehicleNumber: string,
    jobCardNumber: string
  ) => {
    if (jcEntries.has(idempotencyKey) || h.movements.has(idempotencyKey)) {
      return { skipped: true };
    }
    const partId = 'part_BRK01';
    const rackId = `rack_${rackCode}`;
    const balId = `${partId}__${rackId}`;
    const bal = h.balances.get(balId);
    if (!bal || bal.currentBalance < qty) {
      throw new Error('INSUFFICIENT_STOCK');
    }
    const prev = bal.currentBalance;
    const next = prev - qty;
    bal.currentBalance = next;
    bal.totalOut += qty;

    const now = '2026-12-01T10:00:00.000Z';
    h.movements.set(idempotencyKey, {
      id: idempotencyKey,
      workspaceId: WORKSPACE_ID,
      idempotencyKey,
      type: 'OUT',
      transferGroupId: '',
      partId,
      partNumber: 'BRK01',
      partDescription: 'Test Part BRK01',
      rackId,
      rackCode,
      counterpartRackCode: '',
      quantity: -qty,
      previousBalance: prev,
      newBalance: next,
      referenceNo: jobCardNumber,
      remarks: `Issued to ${vehicleNumber}`,
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: now,
    });
    jcEntries.set(idempotencyKey, {
      id: idempotencyKey,
      workspaceId: WORKSPACE_ID,
      date: '2026-12-01',
      vehicleNumber,
      partId,
      partNumber: 'BRK01',
      description: 'Test Part BRK01',
      quantity: qty,
      jobCardNumber,
      paidPrice: 500,
      warrantyPrice: 0,
      amcPrice: 0,
      fmsPrice: 0,
      rackId,
      rackCode,
      movementId: idempotencyKey,
      createdByUid: 'admin_1',
      createdBy: 'Admin',
      createdAt: now,
      updatedAt: now,
    });
    return { skipped: false };
  };

  const editJobCardQty = (entryId: string, newQty: number, editKey: string) => {
    const entry = jcEntries.get(entryId);
    if (!entry) throw new Error('NOT_FOUND');
    if (h.movements.has(editKey)) return;
    const delta = newQty - entry.quantity;
    if (delta === 0) return;

    const balId = `${entry.partId}__${entry.rackId}`;
    const bal = h.balances.get(balId)!;
    if (delta > 0 && bal.currentBalance < delta) {
      throw new Error('INSUFFICIENT_STOCK');
    }
    const prev = bal.currentBalance;
    const next = prev - delta;
    bal.currentBalance = next;
    if (delta > 0) bal.totalOut += delta;
    else bal.totalIn += Math.abs(delta);

    h.movements.set(editKey, {
      id: editKey,
      workspaceId: WORKSPACE_ID,
      idempotencyKey: editKey,
      type: delta > 0 ? 'OUT' : 'IN',
      transferGroupId: '',
      partId: entry.partId,
      partNumber: entry.partNumber,
      partDescription: entry.description,
      rackId: entry.rackId!,
      rackCode: entry.rackCode!,
      counterpartRackCode: '',
      quantity: delta > 0 ? -delta : Math.abs(delta),
      previousBalance: prev,
      newBalance: next,
      referenceNo: delta > 0 ? entry.jobCardNumber : `JC-REV-${entry.jobCardNumber}`,
      remarks: delta > 0 ? 'Qty increased' : '[REVERSAL] Qty decreased',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T11:00:00.000Z',
    });
    entry.quantity = newQty;
  };

  const cancelJobCard = (entryId: string) => {
    const entry = jcEntries.get(entryId);
    const revKey = `rev_${entryId}`;
    if (!entry && h.movements.has(revKey)) return { skipped: true };
    if (!entry) throw new Error('NOT_FOUND');

    const balId = `${entry.partId}__${entry.rackId}`;
    const bal = h.balances.get(balId)!;
    const prev = bal.currentBalance;
    const next = prev + entry.quantity;
    bal.currentBalance = next;
    bal.totalIn += entry.quantity;

    h.movements.set(revKey, {
      id: revKey,
      workspaceId: WORKSPACE_ID,
      idempotencyKey: revKey,
      type: 'IN',
      transferGroupId: '',
      partId: entry.partId,
      partNumber: entry.partNumber,
      partDescription: entry.description,
      rackId: entry.rackId!,
      rackCode: entry.rackCode!,
      counterpartRackCode: '',
      quantity: entry.quantity,
      previousBalance: prev,
      newBalance: next,
      referenceNo: `JC-CANCEL-${entry.jobCardNumber}`,
      remarks: '[REVERSAL] Job Card cancelled',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T12:00:00.000Z',
    });
    jcEntries.delete(entryId);
    return { skipped: false };
  };

  // Issue 4 from R1 & 3 from R2 (multi-rack)
  issueJobCard('jc_row_1', 'R1', 4, 'MP09AB1234', 'JC101');
  issueJobCard('jc_row_2', 'R2', 3, 'MP09AB1234', 'JC101');
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 6);
  assert.equal(h.balances.get('part_BRK01__rack_R2')!.currentBalance, 2);

  // Duplicate retry must be ignored (no double deduction)
  const dup = issueJobCard('jc_row_1', 'R1', 4, 'MP09AB1234', 'JC101');
  assert.equal(dup.skipped, true);
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 6);

  // Edit quantity increase beyond available stock in R2 (avail=2, trying +3 -> qty 6) must block
  assert.throws(() => editJobCardQty('jc_row_2', 6, 'edit_fail'), /INSUFFICIENT_STOCK/);
  assert.equal(h.balances.get('part_BRK01__rack_R2')!.currentBalance, 2);

  // Edit quantity increase by +2 on R1 (4 -> 6): R1 drops from 6 to 4
  editJobCardQty('jc_row_1', 6, 'edit_inc_1');
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 4);

  // Edit quantity decrease by -3 on R1 (6 -> 3): R1 rises from 4 to 7
  editJobCardQty('jc_row_1', 3, 'edit_dec_1');
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 7);

  // Cancel jc_row_1 (qty 3): R1 returns to 10; retry cancel is idempotent
  cancelJobCard('jc_row_1');
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 10);
  const retryCancel = cancelJobCard('jc_row_1');
  assert.equal(retryCancel.skipped, true);
  assert.equal(h.balances.get('part_BRK01__rack_R1')!.currentBalance, 10);

  // R2 remains at 2 (completely isolated)
  assert.equal(h.balances.get('part_BRK01__rack_R2')!.currentBalance, 2);

  console.log('PASS: Test 5 — Job Card deduction, idempotency, edit-by-difference, multi-rack & cancellation reversal');
}

// =========================================================================
// TEST 6: SMART STOCK MONITORING (Excludes Transfers/Deletes/Reversals/Duplicates & Order-Independent)
// =========================================================================
{
  const fastPart = { ...makePart('p_fast', 'FAST-01'), partMinStock: 5 };
  const slowPart = { ...makePart('p_slow', 'SLOW-01'), partMinStock: 2 };
  const nonMovingPart = { ...makePart('p_non', 'NON-01'), partMinStock: 3 };
  const cancelledPart = { ...makePart('p_canc', 'CANC-01'), partMinStock: 1 };

  const balances: StockBalance[] = [
    {
      id: 'p_fast__r1',
      workspaceId: WORKSPACE_ID,
      partId: 'p_fast',
      partNumber: 'FAST-01',
      partDescription: fastPart.description,
      barcode: '',
      rackId: 'r1',
      rackCode: 'A1',
      totalIn: 20,
      totalOut: 16,
      currentBalance: 4, // <= minStock (5) -> low stock + fast moving
      rackMinStock: 0,
      updatedBy: 'admin_1',
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'p_slow__r1',
      workspaceId: WORKSPACE_ID,
      partId: 'p_slow',
      partNumber: 'SLOW-01',
      partDescription: slowPart.description,
      barcode: '',
      rackId: 'r1',
      rackCode: 'A1',
      totalIn: 10,
      totalOut: 2,
      currentBalance: 8,
      rackMinStock: 0,
      updatedBy: 'admin_1',
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'p_canc__r1',
      workspaceId: WORKSPACE_ID,
      partId: 'p_canc',
      partNumber: 'CANC-01',
      partDescription: cancelledPart.description,
      barcode: '',
      rackId: 'r1',
      rackCode: 'A1',
      totalIn: 5,
      totalOut: 0,
      currentBalance: 5,
      rackMinStock: 0,
      updatedBy: 'admin_1',
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    // p_non has 0 balance -> Out of Stock + Non-Moving
  ];

  // Intentionally DESC sorted (newest first, matching Firestore orderBy('createdAt', 'desc'))
  const movements: Movement[] = [
    // Reversal for p_canc arrives BEFORE the original OUT in DESC order
    {
      id: 'rev_canc_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'rev_canc_1',
      type: 'IN',
      transferGroupId: '',
      partId: 'p_canc',
      partNumber: 'CANC-01',
      partDescription: cancelledPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: '',
      quantity: 5,
      previousBalance: 0,
      newBalance: 5,
      referenceNo: 'JC-CANCEL-JC999',
      remarks: '[REVERSAL] Cancelled',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T12:00:00.000Z',
    },
    {
      id: 'out_canc_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'out_canc_1',
      type: 'OUT',
      transferGroupId: '',
      partId: 'p_canc',
      partNumber: 'CANC-01',
      partDescription: cancelledPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: '',
      quantity: -5,
      previousBalance: 5,
      newBalance: 0,
      referenceNo: 'JC999',
      remarks: 'Issued',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T11:00:00.000Z',
    },
    // Duplicate idempotencyKey for p_fast -> must only count ONCE (15, not 30)
    {
      id: 'out_fast_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'dup_key_fast',
      type: 'OUT',
      transferGroupId: '',
      partId: 'p_fast',
      partNumber: 'FAST-01',
      partDescription: fastPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: '',
      quantity: -15,
      previousBalance: 19,
      newBalance: 4,
      referenceNo: 'JC200',
      remarks: 'Issued',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'out_fast_1_dup',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'dup_key_fast',
      type: 'OUT',
      transferGroupId: '',
      partId: 'p_fast',
      partNumber: 'FAST-01',
      partDescription: fastPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: '',
      quantity: -15,
      previousBalance: 19,
      newBalance: 4,
      referenceNo: 'JC200',
      remarks: 'Duplicate retry',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-12-01T10:00:01.000Z',
    },
    // Slow-moving valid OUT of 2
    {
      id: 'out_slow_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'out_slow_1',
      type: 'OUT',
      transferGroupId: '',
      partId: 'p_slow',
      partNumber: 'SLOW-01',
      partDescription: slowPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: '',
      quantity: -2,
      previousBalance: 10,
      newBalance: 8,
      referenceNo: 'JC201',
      remarks: 'Issued',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-11-28T10:00:00.000Z',
    },
    // TRANSFER_OUT and DELETE on p_non must NOT count as usage!
    {
      id: 'tr_non_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'tr_non_1',
      type: 'TRANSFER_OUT',
      transferGroupId: 'tg_1',
      partId: 'p_non',
      partNumber: 'NON-01',
      partDescription: nonMovingPart.description,
      rackId: 'r1',
      rackCode: 'A1',
      counterpartRackCode: 'A2',
      quantity: -10,
      previousBalance: 10,
      newBalance: 0,
      referenceNo: 'TRF',
      remarks: 'Rack transfer',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-11-29T10:00:00.000Z',
    },
    {
      id: 'del_non_1',
      workspaceId: WORKSPACE_ID,
      idempotencyKey: 'del_non_1',
      type: 'DELETE',
      transferGroupId: '',
      partId: 'p_non',
      partNumber: 'NON-01',
      partDescription: nonMovingPart.description,
      rackId: 'r2',
      rackCode: 'A2',
      counterpartRackCode: '',
      quantity: -10,
      previousBalance: 10,
      newBalance: 0,
      referenceNo: 'STOCK-DELETE',
      remarks: 'Deleted',
      performedByUid: 'admin_1',
      performedByName: 'Admin',
      createdAt: '2026-11-30T10:00:00.000Z',
    },
  ];

  const res = computeSmartStockMonitoring({
    parts: [fastPart, slowPart, nonMovingPart, cancelledPart],
    balances,
    movements,
    cutoffDate: '2026-11-01',
    daysWindow: 30,
    leadTimeDays: 10,
  });

  const byId = new Map(res.items.map((i) => [i.part.id, i]));

  // Fast part: 15 issued (deduped), avg 0.5/day, reorder = ceil(0.5*10 + 5 - 4) = 6, low stock + fast moving
  assert.equal(byId.get('p_fast')!.totalIssued, 15);
  assert.equal(byId.get('p_fast')!.movementClass, 'fast_moving');
  assert.equal(byId.get('p_fast')!.isLowStock, true);
  assert.equal(byId.get('p_fast')!.suggestedReorder, 6);

  // Slow part: 2 issued -> slow_moving
  assert.equal(byId.get('p_slow')!.totalIssued, 2);
  assert.equal(byId.get('p_slow')!.movementClass, 'slow_moving');
  assert.equal(byId.get('p_slow')!.isLowStock, false);

  // Non-moving part: TRANSFER_OUT & DELETE excluded -> 0 issued, out_of_stock
  assert.equal(byId.get('p_non')!.totalIssued, 0);
  assert.equal(byId.get('p_non')!.movementClass, 'non_moving');
  assert.equal(byId.get('p_non')!.isOutOfStock, true);

  // Cancelled part: OUT 5 netted against DESC-ordered JC-CANCEL IN 5 -> 0 issued, non_moving
  assert.equal(byId.get('p_canc')!.totalIssued, 0);
  assert.equal(byId.get('p_canc')!.movementClass, 'non_moving');

  assert.equal(res.counts.fastCount, 1);
  assert.equal(res.counts.slowCount, 1);
  assert.equal(res.counts.nonMovingCount, 2);
  assert.equal(res.counts.lowStockCount, 1);
  assert.equal(res.counts.outOfStockCount, 1);

  console.log('PASS: Test 6 — Smart Stock Monitoring exclusions, reversal netting & reorder math');
}

// =========================================================================
// TEST 7: DAILY VEHICLE REPORT (1 row per Vehicle+JobCard, 4 categories + Grand Total + TOTAL row)
// =========================================================================
{
  const entries: VehicleRegisterEntry[] = [
    {
      id: 'e1',
      workspaceId: WORKSPACE_ID,
      date: '2026-12-01',
      vehicleNumber: 'MP09AB1234',
      partId: 'p1',
      partNumber: 'P1',
      description: 'Filter',
      quantity: 2,
      jobCardNumber: 'JC101',
      paidPrice: 500, // 1000
      warrantyPrice: 0,
      amcPrice: 0,
      fmsPrice: 0,
      createdByUid: 'u1',
      createdBy: 'Admin',
      createdAt: '2026-12-01T09:00:00Z',
      updatedAt: '2026-12-01T09:00:00Z',
    },
    {
      id: 'e2',
      workspaceId: WORKSPACE_ID,
      date: '2026-12-01',
      vehicleNumber: 'MP09AB1234',
      partId: 'p2',
      partNumber: 'P2',
      description: 'Belt',
      quantity: 1,
      jobCardNumber: 'JC101', // Same vehicle + JC -> combines into row 1
      paidPrice: 0,
      warrantyPrice: 750, // 750
      amcPrice: 0,
      fmsPrice: 0,
      createdByUid: 'u1',
      createdBy: 'Admin',
      createdAt: '2026-12-01T09:05:00Z',
      updatedAt: '2026-12-01T09:05:00Z',
    },
    {
      id: 'e3',
      workspaceId: WORKSPACE_ID,
      date: '2026-12-01',
      vehicleNumber: 'MH12CD5678',
      partId: 'p3',
      partNumber: 'P3',
      description: 'Oil',
      quantity: 3,
      jobCardNumber: 'JC102',
      paidPrice: 0,
      warrantyPrice: 0,
      amcPrice: 400, // 1200
      fmsPrice: 0,
      createdByUid: 'u1',
      createdBy: 'Admin',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'e4',
      workspaceId: WORKSPACE_ID,
      date: '2026-12-01',
      vehicleNumber: 'MH12CD5678',
      partId: 'p4',
      partNumber: 'P4',
      description: 'Coolant',
      quantity: 2,
      jobCardNumber: 'JC102',
      paidPrice: 0,
      warrantyPrice: 0,
      amcPrice: 0,
      fmsPrice: 250, // 500
      createdByUid: 'u1',
      createdBy: 'Admin',
      createdAt: '2026-12-01T10:05:00Z',
      updatedAt: '2026-12-01T10:05:00Z',
    },
    {
      id: 'e_other_day',
      workspaceId: WORKSPACE_ID,
      date: '2026-11-30', // Must NOT appear in 2026-12-01 report
      vehicleNumber: 'RJ14XY0001',
      partId: 'p1',
      partNumber: 'P1',
      description: 'Filter',
      quantity: 5,
      jobCardNumber: 'JC099',
      paidPrice: 999,
      warrantyPrice: 0,
      amcPrice: 0,
      fmsPrice: 0,
      createdByUid: 'u1',
      createdBy: 'Admin',
      createdAt: '2026-11-30T10:00:00Z',
      updatedAt: '2026-11-30T10:00:00Z',
    },
  ];

  const report = computeDailyVehicleReport(entries, '2026-12-01');
  assert.equal(report.rows.length, 2, 'Multiple parts per Vehicle+JobCard must combine into 1 row');

  const row1 = report.rows.find((r) => r.jobCardNumber === 'JC101')!;
  assert.equal(row1.paid, 1000);
  assert.equal(row1.warranty, 750);
  assert.equal(row1.amc, 0);
  assert.equal(row1.fms, 0);
  assert.equal(row1.grandTotal, 1750);

  const row2 = report.rows.find((r) => r.jobCardNumber === 'JC102')!;
  assert.equal(row2.paid, 0);
  assert.equal(row2.warranty, 0);
  assert.equal(row2.amc, 1200);
  assert.equal(row2.fms, 500);
  assert.equal(row2.grandTotal, 1700);

  assert.equal(report.totals.paid, 1000);
  assert.equal(report.totals.warranty, 750);
  assert.equal(report.totals.amc, 1200);
  assert.equal(report.totals.fms, 500);
  assert.equal(report.totals.grandTotal, 3450);

  console.log('PASS: Test 7 — Daily Vehicle Report category totals & Grand Total');
}
