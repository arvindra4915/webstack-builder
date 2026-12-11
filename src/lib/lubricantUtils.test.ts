import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addStockToDrum,
  buildLubricantExcelSheets,
  closeDrumWithReconciliation,
  collectMonthlyDispenseLogs,
  computeDrumMetrics,
  createLubricantDrumRecord,
  deleteDispenseLogEntry,
  dispenseFromDrum,
  getDisplayOilGrade,
  previewDrumClosingVariance,
  reopenLubricantDrum,
  roundLubricantQty,
  suggestContainerId,
  updateDispenseLogEntry,
  updateLubricantDrumDetails,
} from './lubricantUtils.ts';

test('roundLubricantQty normalizes binary float drift cleanly', () => {
  assert.equal(roundLubricantQty(20 - 3.5 - 7.5 - 0.5), 8.5);
  assert.equal(roundLubricantQty(0.1 + 0.2), 0.3);
  assert.equal(roundLubricantQty(-0.0001), 0);
});

test('createLubricantDrumRecord creates an active drum with sequential container suggestion', () => {
  const firstId = suggestContainerId('15W40 CI4+ Engine Oil', []);
  assert.equal(firstId, 'DRM-15W40-01');

  const drum1 = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: '15W40 CI4+ Engine Oil',
    partNumber: 'OIL-15W40-210',
    containerId: firstId,
    capacityLitres: 210,
    unitLabel: 'L',
    rackLocation: 'oil-bay-1',
    openedDate: '2026-12-01',
    unitRate: 285.5,
    createdBy: 'Store Manager',
  });

  assert.equal(drum1.status, 'ACTIVE');
  assert.equal(drum1.containerId, 'DRM-15W40-01');
  assert.equal(drum1.rackLocation, 'OIL-BAY-1');
  assert.equal(drum1.remainingLitres, 210);
  assert.equal(drum1.totalIssuedLitres, 0);

  const secondId = suggestContainerId('15W40 CI4+ Engine Oil', [drum1]);
  assert.equal(secondId, 'DRM-15W40-02');

  const greaseId = suggestContainerId('Grease', [drum1]);
  assert.equal(greaseId, 'DRM-GRS-01');
});

test('dispenseFromDrum supports decimal loose-litre issues and triggers <15% low-level warning', () => {
  let drum = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: '80W90 Gear Oil',
    containerId: 'DRM-80W90-01',
    capacityLitres: 20,
    unitLabel: 'L',
    rackLocation: 'OIL-BAY-2',
    openedDate: '2026-12-02',
    unitRate: 300,
    createdBy: 'Arvind',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 3.5,
    date: '2026-12-03',
    vehicleOrJobCard: 'RJ14GC1024',
    technicianRemarks: 'Ramesh - Differential top-up',
    issuedBy: 'Arvind',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 12.0,
    date: '2026-12-04',
    vehicleOrJobCard: 'JC-8841',
    technicianRemarks: 'Gearbox full refill',
    issuedBy: 'Arvind',
  });

  // 20 - (3.5 + 12.0) = 4.5 L (22.5% remaining -> not yet low-level)
  let metrics = computeDrumMetrics(drum);
  assert.equal(metrics.totalIssuedLitres, 15.5);
  assert.equal(metrics.displayRemainingLitres, 4.5);
  assert.equal(metrics.remainingPercent, 22.5);
  assert.equal(metrics.isLowLevel, false);

  // Dispense 2.0 L more -> 2.5 L left (12.5% < 15% -> low-level warning)
  drum = dispenseFromDrum(drum, {
    quantityLitres: 2.0,
    date: '2026-12-05',
    vehicleOrJobCard: 'RJ14TD4401',
    issuedBy: 'Arvind',
  });

  metrics = computeDrumMetrics(drum);
  assert.equal(metrics.totalIssuedLitres, 17.5);
  assert.equal(metrics.displayRemainingLitres, 2.5);
  assert.equal(metrics.remainingPercent, 12.5);
  assert.equal(metrics.isLowLevel, true);
  assert.equal(metrics.totalIssuedValue, 5250);

  // Attempting to dispense more than remaining 2.5 L throws
  assert.throws(() => {
    dispenseFromDrum(drum, {
      quantityLitres: 3.0,
      date: '2026-12-05',
      vehicleOrJobCard: 'RJ14TD4402',
      issuedBy: 'Arvind',
    });
  }, /exceeds remaining/);
});

test('closeDrumWithReconciliation calculates SHORT, MATCHED, and EXCESS evaporation/handling variance', () => {
  let drum = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: 'Coolant',
    containerId: 'DRM-COOL-01',
    capacityLitres: 50,
    unitLabel: 'L',
    rackLocation: 'OIL-BAY-1',
    openedDate: '2026-12-01',
    unitRate: 180,
    createdBy: 'Operator',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 47.5,
    date: '2026-12-06',
    vehicleOrJobCard: 'JC-5501',
    issuedBy: 'Operator',
  });

  // Theoretical remaining = 2.5 L; Actual leftover = 1.0 L -> SHORT by -1.5 L
  const shortPreview = previewDrumClosingVariance(drum, 1.0);
  assert.equal(shortPreview.theoreticalRemainingLitres, 2.5);
  assert.equal(shortPreview.varianceLitres, -1.5);
  assert.equal(shortPreview.varianceStatus, 'SHORT');

  // Theoretical remaining = 2.5 L; Actual leftover = 2.5 L -> MATCHED
  const matchedPreview = previewDrumClosingVariance(drum, 2.5);
  assert.equal(matchedPreview.varianceLitres, 0);
  assert.equal(matchedPreview.varianceStatus, 'MATCHED');

  // Theoretical remaining = 2.5 L; Actual leftover = 3.25 L -> EXCESS by +0.75 L
  const excessPreview = previewDrumClosingVariance(drum, 3.25);
  assert.equal(excessPreview.varianceLitres, 0.75);
  assert.equal(excessPreview.varianceStatus, 'EXCESS');

  const closed = closeDrumWithReconciliation(drum, {
    actualLeftoverLitres: 1.0,
    closingRemarks: 'Normal spillage & pump dregs',
    closedBy: 'Store Admin',
    closedDate: '2026-12-08',
  });

  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.varianceLitres, -1.5);
  assert.equal(closed.varianceStatus, 'SHORT');
  assert.equal(closed.remainingLitres, 1.0);
  assert.equal(computeDrumMetrics(closed).isLowLevel, false);

  assert.throws(() => {
    dispenseFromDrum(closed, {
      quantityLitres: 0.5,
      date: '2026-12-09',
      vehicleOrJobCard: 'JC-5509',
      issuedBy: 'Operator',
    });
  }, /closed drum/);
});

test('collectMonthlyDispenseLogs and buildLubricantExcelSheets localize strictly and sanitize formulas', () => {
  let drum = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: '15W40 CI4+ Engine Oil',
    containerId: 'DRM-15W40-01',
    capacityLitres: 210,
    unitLabel: 'L',
    rackLocation: 'OIL-BAY-1',
    openedDate: '2026-11-15',
    unitRate: 250,
    createdBy: 'Admin',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 7.5,
    date: '2026-11-28',
    vehicleOrJobCard: 'RJ14-NOV',
    issuedBy: 'Admin',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 10.5,
    date: '2026-12-07',
    vehicleOrJobCard: '=HYPERLINK("http://bad")',
    technicianRemarks: '+MaliciousNote',
    issuedBy: 'Admin',
  });

  const decLogs = collectMonthlyDispenseLogs([drum], '2026-12');
  assert.equal(decLogs.length, 1);
  assert.equal(decLogs[0]?.quantityLitres, 10.5);

  const enPayload = buildLubricantExcelSheets({
    drums: [drum],
    monthFilter: '2026-12',
    language: 'en',
  });
  assert.equal(enPayload.dispenseSheetName, 'Dispensing Log');
  assert.equal(enPayload.drumSheetName, 'Drum Reconciliation');
  assert.equal(enPayload.dispenseRows.length, 1);
  assert.equal(
    enPayload.dispenseRows[0]?.['Vehicle / Job Card No'],
    '\'=HYPERLINK("http://bad")'
  );
  assert.equal(enPayload.dispenseRows[0]?.['Technician / Remarks'], '\'+MaliciousNote');

  const hiPayload = buildLubricantExcelSheets({
    drums: [drum],
    monthFilter: '2026-12',
    language: 'hi',
  });
  assert.equal(hiPayload.dispenseSheetName, 'डिस्पेंसिंग लॉग');
  assert.equal(hiPayload.drumSheetName, 'ड्रम मिलान सारांश');
  assert.equal(
    hiPayload.dispenseRows[0]?.['ऑयल / फ्लूइड ग्रेड'],
    getDisplayOilGrade('15W40 CI4+ Engine Oil', 'hi')
  );
  assert.equal(hiPayload.drumRows[0]?.['ड्रम स्थिति'], 'सक्रिय ड्रम');
});

test('addStockToDrum and updateLubricantDrumDetails support full drum editing and top-ups', () => {
  let drum = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: 'TMGOPROFE80W90LL',
    partNumber: 'CROWN OIL BS6 PH2',
    containerId: 'DRM-PROFE80W90LL',
    capacityLitres: 210,
    unitLabel: 'L',
    rackLocation: 'OIL-ROOM',
    openedDate: '2026-12-11',
    unitRate: 778,
    createdBy: 'Arvind',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 10.5,
    date: '2026-12-11',
    vehicleOrJobCard: 'RJ14-GC-1122',
    issuedBy: 'Arvind',
  });

  // Top-up 20 L and update rate to 790
  drum = addStockToDrum(drum, {
    addedLitres: 20,
    date: '2026-12-12',
    unitRate: 790,
    remarks: 'Fresh top-up from bulk tank',
    addedBy: 'Arvind',
  });

  assert.equal(drum.capacityLitres, 230);
  assert.equal(drum.remainingLitres, 219.5);
  assert.equal(drum.unitRate, 790);
  assert.equal(drum.topUpLogs?.length, 1);

  // Full edit: rename containerId, grade, rack, partNumber, unit, rate, capacity
  drum = updateLubricantDrumDetails(drum, {
    oilGrade: '80W90 Gear Oil Pro',
    containerId: 'DRM-GEAR-99',
    partNumber: '570291000101',
    capacityLitres: 250,
    unitLabel: 'Kg',
    rackLocation: 'h1',
    openedDate: '2026-12-10',
    unitRate: 800,
  });

  assert.equal(drum.containerId, 'DRM-GEAR-99');
  assert.equal(drum.oilGrade, '80W90 Gear Oil Pro');
  assert.equal(drum.partNumber, '570291000101');
  assert.equal(drum.rackLocation, 'H1');
  assert.equal(drum.unitLabel, 'Kg');
  assert.equal(drum.capacityLitres, 250);
  assert.equal(drum.remainingLitres, 239.5);
  assert.equal(drum.dispenseLogs[0]?.containerId, 'DRM-GEAR-99');
  assert.equal(drum.dispenseLogs[0]?.unitLabel, 'Kg');

  // Cannot reduce capacity below already issued quantity
  assert.throws(() => {
    updateLubricantDrumDetails(drum, {
      oilGrade: drum.oilGrade,
      containerId: drum.containerId,
      capacityLitres: 5,
      unitLabel: 'Kg',
      rackLocation: 'H1',
      openedDate: '2026-12-10',
      unitRate: 800,
    });
  }, /cannot be less than total issued/);
});

test('updateDispenseLogEntry, deleteDispenseLogEntry, and reopenLubricantDrum recalculate balances accurately', () => {
  let drum = createLubricantDrumRecord({
    organizationId: 'org-1',
    oilGrade: 'Coolant',
    containerId: 'DRM-COOL-02',
    capacityLitres: 50,
    unitLabel: 'L',
    rackLocation: 'OIL-BAY-1',
    openedDate: '2026-12-01',
    unitRate: 200,
    createdBy: 'Admin',
  });

  drum = dispenseFromDrum(drum, {
    quantityLitres: 10,
    date: '2026-12-02',
    vehicleOrJobCard: 'JC-101',
    issuedBy: 'Admin',
  });

  const logId = drum.dispenseLogs[0]!.id;
  drum = updateDispenseLogEntry(drum, logId, {
    quantityLitres: 12.5,
    date: '2026-12-03',
    unitRate: 220,
    vehicleOrJobCard: 'JC-102-REV',
    technicianRemarks: 'Corrected meter reading',
  });

  assert.equal(drum.totalIssuedLitres, 12.5);
  assert.equal(drum.remainingLitres, 37.5);
  assert.equal(drum.dispenseLogs[0]?.totalValue, 2750);
  assert.equal(drum.dispenseLogs[0]?.vehicleOrJobCard, 'JC-102-REV');

  // Close & reopen
  drum = closeDrumWithReconciliation(drum, {
    actualLeftoverLitres: 36,
    closedBy: 'Admin',
    closedDate: '2026-12-05',
  });
  assert.equal(drum.status, 'CLOSED');
  assert.equal(drum.varianceLitres, -1.5);

  drum = reopenLubricantDrum(drum);
  assert.equal(drum.status, 'ACTIVE');
  assert.equal(drum.remainingLitres, 37.5);
  assert.equal(drum.varianceLitres, undefined);

  // Delete pour log
  drum = deleteDispenseLogEntry(drum, logId);
  assert.equal(drum.totalIssuedLitres, 0);
  assert.equal(drum.remainingLitres, 50);
  assert.equal(drum.dispenseLogs.length, 0);
});
