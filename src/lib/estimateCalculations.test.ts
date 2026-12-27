import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildJobCardTransferDraft,
  calculateEstimateLineAmount,
  calculateEstimateTotals,
  detectPartFromInventory,
  formatInrCurrency,
  formatPdfInr,
  generateEstimateNumber,
  getEstimateDisplaySummary,
  numberToIndianRupeesWords,
  sanitizeDiscountPercent,
  sanitizeGstRate,
  sanitizeNonNegativeNumber,
  sanitizePositiveQuantity,
} from './estimateCalculations.ts';
import {
  buildEstimatePdfBreakdown,
  buildEstimatePrintableHtml,
  createEstimatePdfDocument,
  resolveEstimateBranding,
} from './estimatePrint.ts';
import { createLubricantDrumRecord } from './lubricantUtils.ts';
import {
  createEstimate,
  deleteEstimateRecord,
  duplicateEstimate,
  markEstimateConverted,
  updateDraftEstimate,
  updateEstimateStatus,
} from './estimateService.ts';
import type {
  Estimate,
  EstimateInputPayload,
  Part,
  StockBalance,
  UserProfile,
  VehicleRegisterEntry,
} from '../types/rackstock.ts';

function makePart(overrides: Partial<Part> = {}): Part {
  return {
    id: 'part_FILTER01',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    partNumber: 'FILTER-01',
    description: 'Oil Filter Cartridge',
    barcode: '8901234567890',
    category: 'Filters',
    unit: 'PCS',
    partMinStock: 5,
    createdBy: 'Admin',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBalance(overrides: Partial<StockBalance> = {}): StockBalance {
  return {
    id: 'bal_1',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    partId: 'part_FILTER01',
    partNumber: 'FILTER-01',
    partDescription: 'Oil Filter Cartridge',
    barcode: '8901234567890',
    rackId: 'rack_A1',
    rackCode: 'A1',
    totalIn: 12,
    totalOut: 0,
    currentBalance: 12,
    rackMinStock: 2,
    updatedBy: 'Admin',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeVehicleEntry(overrides: Partial<VehicleRegisterEntry>): VehicleRegisterEntry {
  return {
    id: 'veh_1',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    date: '2026-12-05',
    vehicleNumber: 'MP09AB1234',
    partId: 'part_FILTER01',
    partNumber: 'FILTER-01',
    description: 'Oil Filter Cartridge',
    quantity: 1,
    jobCardNumber: 'JC-1001',
    issueType: 'FLOOR',
    paidPrice: 450,
    warrantyPrice: 0,
    amcPrice: 0,
    fmsPrice: 0,
    createdByUid: 'u1',
    createdBy: 'Admin',
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

function makeEstimate(overrides: Partial<Estimate> = {}): Estimate {
  return {
    id: 'est_1',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    estimateNumber: 'EST-20261208-0001',
    revisionNumber: 1,
    sourceEstimateNumber: '',
    estimateDate: '2026-12-08',
    vehicleNumber: 'MP09AB1234',
    customerName: 'Ramesh Sharma',
    customerMobile: '9876543210',
    status: 'ACCEPTED',
    items: [
      {
        id: 'item_1',
        partId: 'part_FILTER01',
        partNumber: 'FILTER-01',
        description: 'Oil Filter Cartridge',
        quantity: 2,
        rate: 450,
        amount: 900,
        isManualPart: false,
        referenceStockAtCreation: 12,
      },
      {
        id: 'item_2',
        partId: '',
        partNumber: 'CUSTOM-SEAL',
        description: 'Custom Rubber Seal (External)',
        quantity: 1,
        rate: 250,
        amount: 250,
        isManualPart: true,
        referenceStockAtCreation: 0,
      },
    ],
    computerCharges: 500,
    labourCharges: 1200,
    otherCharges: 150,
    otherChargesLabel: 'Consumables',
    discountAmount: 100,
    gstEnabled: false,
    gstType: 'INTRA_STATE',
    gstRate: 0,
    gstin: '',
    partsSubtotal: 1150,
    additionalChargesTotal: 1850,
    taxableAmount: 2900,
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount: 0,
    gstAmount: 0,
    grandTotal: 2900,
    notes: 'Approximate quotation',
    termsAndConditions: 'Valid for 15 days.',
    convertedJobCardNumber: '',
    convertedAt: '',
    createdByUid: 'u1',
    createdBy: 'Admin',
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    ...overrides,
  };
}

test('1. All GST switches OFF: taxable amount is 0, non-taxable equals net subtotal, GST is 0', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'P-1', description: 'Part 1', quantity: 2, rate: 450, gstEnabled: false, gstRate: 18 },
      { id: 'p2', partNumber: 'P-2', description: 'Part 2', quantity: 3, rate: 125.5, gstEnabled: false, gstRate: 28 },
    ],
    computerCharges: 500,
    computerGstEnabled: false,
    computerGstRate: 18,
    labourCharges: 1200,
    labourGstEnabled: false,
    labourGstRate: 18,
    otherCharges: 150,
    otherGstEnabled: false,
    otherGstRate: 12,
    discountAmount: 100,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.partsSubtotal, 1276.5);
  assert.equal(totals.additionalChargesTotal, 1850);
  assert.equal(totals.discountAmount, 100);
  assert.equal(totals.netSubtotal, 3026.5);
  assert.equal(totals.nonTaxableAmount, 3026.5);
  assert.equal(totals.taxableAmount, 0);
  assert.equal(totals.cgstAmount, 0);
  assert.equal(totals.sgstAmount, 0);
  assert.equal(totals.igstAmount, 0);
  assert.equal(totals.gstAmount, 0);
  assert.equal(totals.grandTotal, 3026.5);
  assert.equal(totals.anyGstEnabled, false);
  assert.equal(totals.rateBreakdown.length, 0);
  assert.equal(totals.itemCalculations[0].taxableAmount, 0);
  assert.equal(totals.itemCalculations[1].taxableAmount, 0);
});

test('2. Only Parts GST ON: Computer, Labour, and Other charges remain non-taxable', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'PART-A', description: 'Brake Pad', quantity: 1, rate: 1000, gstEnabled: true, gstRate: 18 },
      { id: 'p2', partNumber: 'PART-B', description: 'Washer', quantity: 2, rate: 250, gstEnabled: false, gstRate: 18 },
    ],
    computerCharges: 400,
    computerGstEnabled: false,
    computerGstRate: 18,
    labourCharges: 600,
    labourGstEnabled: false,
    labourGstRate: 18,
    otherCharges: 200,
    otherGstEnabled: false,
    otherGstRate: 18,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.taxableAmount, 1000);
  assert.equal(totals.nonTaxableAmount, 1700);
  assert.equal(totals.cgstAmount, 90);
  assert.equal(totals.sgstAmount, 90);
  assert.equal(totals.gstAmount, 180);
  assert.equal(totals.computerTaxableAmount, 0);
  assert.equal(totals.computerGstAmount, 0);
  assert.equal(totals.labourTaxableAmount, 0);
  assert.equal(totals.labourGstAmount, 0);
  assert.equal(totals.otherTaxableAmount, 0);
  assert.equal(totals.otherGstAmount, 0);
  assert.equal(totals.grandTotal, 2880);
});

test('3. Only Computer Charges GST ON: Parts and Labour remain non-taxable', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'PART-A', description: 'Oil Filter', quantity: 1, rate: 1000, gstEnabled: false, gstRate: 18 },
    ],
    computerCharges: 300,
    computerGstEnabled: true,
    computerGstRate: 18,
    labourCharges: 500,
    labourGstEnabled: false,
    labourGstRate: 18,
    otherCharges: 0,
    otherGstEnabled: false,
    otherGstRate: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.taxableAmount, 300);
  assert.equal(totals.nonTaxableAmount, 1500);
  assert.equal(totals.computerTaxableAmount, 300);
  assert.equal(totals.computerGstAmount, 54);
  assert.equal(totals.labourTaxableAmount, 0);
  assert.equal(totals.labourGstAmount, 0);
  assert.equal(totals.itemCalculations[0].gstAmount, 0);
  assert.equal(totals.cgstAmount, 27);
  assert.equal(totals.sgstAmount, 27);
  assert.equal(totals.gstAmount, 54);
  assert.equal(totals.grandTotal, 1854);
});

test('4. Only Labour Charges GST ON: Parts and Computer remain non-taxable', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'PART-A', description: 'Oil Filter', quantity: 1, rate: 1000, gstEnabled: false, gstRate: 0 },
    ],
    computerCharges: 300,
    computerGstEnabled: false,
    computerGstRate: 0,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    otherCharges: 0,
    otherGstEnabled: false,
    otherGstRate: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.taxableAmount, 500);
  assert.equal(totals.nonTaxableAmount, 1300);
  assert.equal(totals.labourTaxableAmount, 500);
  assert.equal(totals.labourGstAmount, 90);
  assert.equal(totals.computerGstAmount, 0);
  assert.equal(totals.cgstAmount, 45);
  assert.equal(totals.sgstAmount, 45);
  assert.equal(totals.gstAmount, 90);
  assert.equal(totals.grandTotal, 1890);
});

test('5. Different GST rates for different Parts in the same Estimate (5%, 12%, 28%, and OFF)', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'P-5', description: 'Gasket 5%', quantity: 1, rate: 1000, gstEnabled: true, gstRate: 5 },
      { id: 'p2', partNumber: 'P-12', description: 'Filter 12%', quantity: 1, rate: 1000, gstEnabled: true, gstRate: 12 },
      { id: 'p3', partNumber: 'P-28', description: 'Alternator 28%', quantity: 1, rate: 1000, gstEnabled: true, gstRate: 28 },
      { id: 'p4', partNumber: 'P-OFF', description: 'Used Core OFF', quantity: 1, rate: 1000, gstEnabled: false, gstRate: 18 },
    ],
    computerCharges: 0,
    computerGstEnabled: false,
    labourCharges: 0,
    labourGstEnabled: false,
    otherCharges: 0,
    otherGstEnabled: false,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.itemCalculations[0].gstAmount, 50);
  assert.equal(totals.itemCalculations[1].gstAmount, 120);
  assert.equal(totals.itemCalculations[2].gstAmount, 280);
  assert.equal(totals.itemCalculations[3].taxableAmount, 0);
  assert.equal(totals.itemCalculations[3].gstAmount, 0);
  assert.equal(totals.nonTaxableAmount, 1000);
  assert.equal(totals.taxableAmount, 3000);
  assert.equal(totals.gstAmount, 450);
  assert.equal(totals.cgstAmount, 225);
  assert.equal(totals.sgstAmount, 225);
  assert.equal(totals.grandTotal, 4450);
  assert.equal(totals.effectiveUniformGstRate, 0); // mixed rates
  assert.deepEqual(
    totals.rateBreakdown.map((s) => ({ rate: s.gstRate, gst: s.gstAmount })),
    [
      { rate: 5, gst: 50 },
      { rate: 12, gst: 120 },
      { rate: 28, gst: 280 },
    ]
  );
});

test('6 & 7. Mixed taxable & non-taxable components with Intra-State (CGST+SGST) and Inter-State (IGST)', () => {
  // Exact scenario verification:
  // Parts A: ₹1,000 (OFF) -> ₹0
  // Parts B: ₹2,000 (18% ON) -> ₹360
  // Computer Charges: ₹300 (18% ON) -> ₹54
  // Labour Charges: ₹500 (18% ON) -> ₹90
  // Total GST = ₹504, Net Subtotal = ₹3,800, Grand Total = ₹4,304
  const baseInput = {
    items: [
      { id: 'partA', partNumber: 'PART-A', description: 'Parts A', quantity: 1, rate: 1000, gstEnabled: false, gstRate: 0 },
      { id: 'partB', partNumber: 'PART-B', description: 'Parts B', quantity: 1, rate: 2000, gstEnabled: true, gstRate: 18 },
    ],
    computerCharges: 300,
    computerGstEnabled: true,
    computerGstRate: 18,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    otherCharges: 0,
    otherGstEnabled: false,
    otherGstRate: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT' as const,
  };

  const intra = calculateEstimateTotals({ ...baseInput, gstType: 'INTRA_STATE' });
  assert.equal(intra.partsSubtotal, 3000);
  assert.equal(intra.additionalChargesTotal, 800);
  assert.equal(intra.netSubtotal, 3800);
  assert.equal(intra.nonTaxableAmount, 1000);
  assert.equal(intra.taxableAmount, 2800);
  assert.equal(intra.itemCalculations[0].gstAmount, 0);
  assert.equal(intra.itemCalculations[1].gstAmount, 360);
  assert.equal(intra.computerGstAmount, 54);
  assert.equal(intra.labourGstAmount, 90);
  assert.equal(intra.cgstAmount, 252);
  assert.equal(intra.sgstAmount, 252);
  assert.equal(intra.igstAmount, 0);
  assert.equal(intra.gstAmount, 504);
  assert.equal(intra.grandTotal, 4304);

  const inter = calculateEstimateTotals({ ...baseInput, gstType: 'INTER_STATE' });
  assert.equal(inter.nonTaxableAmount, 1000);
  assert.equal(inter.taxableAmount, 2800);
  assert.equal(inter.cgstAmount, 0);
  assert.equal(inter.sgstAmount, 0);
  assert.equal(inter.igstAmount, 504);
  assert.equal(inter.gstAmount, 504);
  assert.equal(inter.grandTotal, 4304);
});

test('8. Discounts with mixed GST settings allocate proportionally before GST with zero double taxation', () => {
  // Gross: Part A ₹1,000 (OFF) + Part B ₹2,000 (18%) + Labour ₹1,000 (12%) = ₹4,000
  // Flat Discount: ₹400 (10% across each component)
  // Net bases: Part A ₹900 (OFF -> GST ₹0), Part B ₹1,800 (18% -> GST ₹324), Labour ₹900 (12% -> GST ₹108)
  // Expected: Net Subtotal ₹3,600, Non-Taxable ₹900, Taxable ₹2,700, Total GST ₹432, Grand Total ₹4,032
  const totals = calculateEstimateTotals({
    items: [
      { id: 'a', partNumber: 'A', description: 'Part A', quantity: 1, rate: 1000, gstEnabled: false, gstRate: 0 },
      { id: 'b', partNumber: 'B', description: 'Part B', quantity: 1, rate: 2000, gstEnabled: true, gstRate: 18 },
    ],
    computerCharges: 0,
    computerGstEnabled: false,
    labourCharges: 1000,
    labourGstEnabled: true,
    labourGstRate: 12,
    otherCharges: 0,
    otherGstEnabled: false,
    discountAmount: 400,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  assert.equal(totals.grossSubtotal, 4000);
  assert.equal(totals.discountAmount, 400);
  assert.equal(totals.netSubtotal, 3600);
  assert.equal(totals.nonTaxableAmount, 900);
  assert.equal(totals.taxableAmount, 2700);
  assert.equal(totals.nonTaxableAmount + totals.taxableAmount, totals.netSubtotal);
  assert.equal(totals.itemCalculations[0].gstAmount, 0);
  assert.equal(totals.itemCalculations[1].taxableAmount, 1800);
  assert.equal(totals.itemCalculations[1].gstAmount, 324);
  assert.equal(totals.labourTaxableAmount, 900);
  assert.equal(totals.labourGstAmount, 108);
  assert.equal(totals.cgstAmount, 216);
  assert.equal(totals.sgstAmount, 216);
  assert.equal(totals.gstAmount, 432);
  assert.equal(totals.grandTotal, 4032);
});

test('Legacy global GST calculation remains intact when explicitly invoked for backward compatibility', () => {
  const intra = calculateEstimateTotals({
    items: [{ quantity: 4, rate: 250 }],
    computerCharges: 0,
    labourCharges: 500,
    otherCharges: 0,
    discountAmount: 0,
    gstMode: 'LEGACY_GLOBAL',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
  });

  assert.equal(intra.taxableAmount, 1500);
  assert.equal(intra.cgstAmount, 135);
  assert.equal(intra.sgstAmount, 135);
  assert.equal(intra.igstAmount, 0);
  assert.equal(intra.gstAmount, 270);
  assert.equal(intra.grandTotal, 1770);

  const inter = calculateEstimateTotals({
    items: [{ quantity: 2, rate: 1000 }],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    discountAmount: 0,
    gstMode: 'LEGACY_GLOBAL',
    gstEnabled: true,
    gstType: 'INTER_STATE',
    gstRate: 28,
  });

  assert.equal(inter.taxableAmount, 2000);
  assert.equal(inter.igstAmount, 560);
  assert.equal(inter.gstAmount, 560);
  assert.equal(inter.grandTotal, 2560);
});

test('sanitizers block negative, NaN, Infinity, and non-numeric inputs cleanly', () => {
  assert.equal(sanitizeNonNegativeNumber(-50), 0);
  assert.equal(sanitizeNonNegativeNumber('abc'), 0);
  assert.equal(sanitizeNonNegativeNumber(Number.NaN), 0);
  assert.equal(sanitizeNonNegativeNumber(Number.POSITIVE_INFINITY), 0);
  assert.equal(sanitizeNonNegativeNumber('123.456'), 123.46);

  assert.equal(sanitizePositiveQuantity(0), 0);
  assert.equal(sanitizePositiveQuantity(-3), 0);
  assert.equal(sanitizePositiveQuantity('xyz'), 0);
  assert.equal(sanitizePositiveQuantity('2.5'), 2.5);

  assert.equal(sanitizeGstRate(-5), 0);
  assert.equal(sanitizeGstRate(150), 100);
  assert.equal(sanitizeGstRate(12.5), 12.5);

  assert.equal(calculateEstimateLineAmount(-2, 500), 0);
  assert.equal(calculateEstimateLineAmount(3, -100), 0);

  // Discount larger than gross amount must clamp to gross (never produce negative grandTotal)
  const clamped = calculateEstimateTotals({
    items: [{ quantity: 1, rate: 500 }],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    discountAmount: 9999,
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
  });
  assert.equal(clamped.discountAmount, 500);
  assert.equal(clamped.taxableAmount, 0);
  assert.equal(clamped.grandTotal, 0);
});

test('Indian Rupees currency formatters and amount-in-words work accurately', () => {
  assert.equal(formatInrCurrency(125450.5), '₹1,25,450.50');
  assert.equal(formatPdfInr(125450.5), 'Rs. 1,25,450.50');

  assert.equal(numberToIndianRupeesWords(0), 'Indian Rupees Zero Only');
  assert.equal(
    numberToIndianRupeesWords(12450),
    'Indian Rupees Twelve Thousand Four Hundred Fifty Only'
  );
  assert.equal(
    numberToIndianRupeesWords(125450.5),
    'Indian Rupees One Lakh Twenty Five Thousand Four Hundred Fifty and Fifty Paise Only'
  );
  assert.equal(
    numberToIndianRupeesWords(10000000),
    'Indian Rupees One Crore Only'
  );
});

test('generateEstimateNumber creates unique sequential EST-YYYYMMDD-0001 identifiers', () => {
  const first = generateEstimateNumber([], '2026-12-08');
  assert.equal(first, 'EST-20261208-0001');

  const second = generateEstimateNumber(['EST-20261208-0001', 'EST-20261207-0009'], '2026-12-08');
  assert.equal(second, 'EST-20261208-0002');

  const third = generateEstimateNumber(
    ['EST-20261208-0001', 'EST-20261208-0005'],
    '2026-12-08'
  );
  assert.equal(third, 'EST-20261208-0006');
});

test('detectPartFromInventory auto-fills description, reference stock, and latest rate without mutating inventory', () => {
  const parts = [
    makePart({ id: 'part_FILTER01', partNumber: 'FILTER-01', description: 'Oil Filter Cartridge' }),
    makePart({
      id: 'part_BELT02',
      partNumber: 'BELT-02',
      description: 'Fan Belt',
      sellingRate: 890,
    }),
  ];
  const balances = [
    makeBalance({ id: 'b1', partId: 'part_FILTER01', rackId: 'rack_A1', rackCode: 'A1', currentBalance: 7 }),
    makeBalance({ id: 'b2', partId: 'part_FILTER01', rackId: 'rack_B2', rackCode: 'B2', currentBalance: 5 }),
  ];
  const vehicleEntries = [
    makeVehicleEntry({ id: 'v1', date: '2026-12-01', partId: 'part_FILTER01', paidPrice: 400 }),
    makeVehicleEntry({ id: 'v2', date: '2026-12-06', partId: 'part_FILTER01', paidPrice: 485 }),
  ];

  const snapshotPartsBefore = JSON.stringify(parts);
  const snapshotBalancesBefore = JSON.stringify(balances);

  // Inventory match using latest Vehicle Register rate
  const detected = detectPartFromInventory('filter-01', parts, balances, vehicleEntries);
  assert.equal(detected.matchedPart?.id, 'part_FILTER01');
  assert.equal(detected.availableStock, 12);
  assert.equal(detected.suggestedRate, 485);
  assert.equal(detected.rackSummary.length, 2);

  // Inventory match using part.sellingRate when present
  const detectedWithRate = detectPartFromInventory('BELT-02', parts, balances, vehicleEntries);
  assert.equal(detectedWithRate.matchedPart?.id, 'part_BELT02');
  assert.equal(detectedWithRate.suggestedRate, 890);

  // Unknown part returns null cleanly for manual entry (never creates an inventory part)
  const unknown = detectPartFromInventory('NON-EXISTENT-999', parts, balances, vehicleEntries);
  assert.equal(unknown.matchedPart, null);
  assert.equal(unknown.availableStock, 0);
  assert.equal(unknown.suggestedRate, 0);

  // Confirm ZERO mutation to inventory arrays
  assert.equal(JSON.stringify(parts), snapshotPartsBefore);
  assert.equal(JSON.stringify(balances), snapshotBalancesBefore);
});

test('buildJobCardTransferDraft pre-fills inventory parts, flags manual parts, and never deducts stock', () => {
  const parts = [makePart()];
  const balances = [makeBalance({ currentBalance: 12 })];
  const estimate = makeEstimate();

  const beforeBalance = balances[0].currentBalance;
  const { draft, skippedManualParts } = buildJobCardTransferDraft(
    estimate,
    ['item_1', 'item_2'],
    parts,
    balances
  );

  assert.equal(draft.estimateId, 'est_1');
  assert.equal(draft.estimateNumber, 'EST-20261208-0001');
  assert.equal(draft.vehicleNumber, 'MP09AB1234');
  assert.equal(draft.items.length, 1);
  assert.equal(draft.items[0].partId, 'part_FILTER01');
  assert.equal(draft.items[0].quantity, 2);
  assert.equal(draft.items[0].rackId, 'rack_A1');

  // Manual non-inventory item is safely separated instead of creating phantom inventory
  assert.equal(skippedManualParts.length, 1);
  assert.equal(skippedManualParts[0].partNumber, 'CUSTOM-SEAL');

  // CRITICAL STOCK SAFETY: Balance is 100% untouched
  assert.equal(balances[0].currentBalance, beforeBalance);
});

test('detectPartFromInventory & buildJobCardTransferDraft detect active Oil Room drums even when no regular rack exists', () => {
  const oilDrum = createLubricantDrumRecord({
    organizationId: 'org_test_1',
    oilGrade: 'TMGOCI4P15W40',
    partNumber: 'TMGOCI4P15W40',
    containerId: 'DRM-15W40-01',
    capacityLitres: 210,
    openingStockLitres: 84,
    unitLabel: 'L',
    rackLocation: 'OIL-ROOM',
    openedDate: '2026-12-12',
    unitRate: 345,
    createdBy: 'Admin',
  });

  // 1. Oil-only item (no Part doc, no StockBalance doc) is auto-detected from Oil Room drum
  const detected = detectPartFromInventory('TMGOCI4P15W40', [], [], [], [oilDrum]);
  assert.equal(detected.matchedPart, null);
  assert.equal(detected.matchedDrum?.id, oilDrum.id);
  assert.equal(detected.matchedVia, 'oilDrum');
  assert.equal(detected.availableStock, 84);
  assert.equal(detected.suggestedRate, 345);
  assert.equal(detected.rackSummary.length, 1);
  assert.equal(detected.rackSummary[0]?.rackId, `oil_drum__${oilDrum.id}`);

  // 2. Estimate-to-Job-Card transfer prepares oil_drum__<id> item cleanly without skipping as manual part
  const oilEstimate = makeEstimate({
    items: [
      {
        id: 'oil_line_1',
        partId: oilDrum.id,
        partNumber: 'TMGOCI4P15W40',
        description: 'TMGOCI4P15W40 (OIL-ROOM)',
        quantity: 7.5,
        rate: 345,
        amount: 2587.5,
        isManualPart: false,
        referenceStockAtCreation: 84,
      },
    ],
  });

  const { draft, skippedManualParts } = buildJobCardTransferDraft(
    oilEstimate,
    ['oil_line_1'],
    [],
    [],
    [oilDrum]
  );

  assert.equal(skippedManualParts.length, 0);
  assert.equal(draft.items.length, 1);
  assert.equal(draft.items[0]?.partNumber, 'TMGOCI4P15W40');
  assert.equal(draft.items[0]?.quantity, 7.5);
  assert.equal(draft.items[0]?.rackId, `oil_drum__${oilDrum.id}`);
});

test('buildEstimatePrintableHtml renders valid A4 quotation document with branding, items, and words', () => {
  const branding = resolveEstimateBranding(null, {
    id: 'org_test_1',
    organizationId: 'org_test_1',
    storeName: 'Sharma Motors',
    adminUid: 'u1',
    adminName: 'Ramesh Sharma',
    adminEmail: 'admin@sharmamotors.in',
    mobile: '9876543210',
    address: 'Indore, MP',
    status: 'ACTIVE',
    isOwnerStore: false,
    supportAccessGranted: false,
    supportAccessExpiresAt: null,
    approvedByUid: 'owner_1',
    createdAt: null,
    updatedAt: null,
  });
  const html = buildEstimatePrintableHtml(makeEstimate(), branding);
  assert.match(html, />ESTIMATE</);
  assert.match(html, /Sharma Motors/);
  assert.match(html, /EST-20261208-0001/);
  assert.match(html, /MP09AB1234/);
  assert.match(html, /Oil Filter Cartridge/);
  assert.match(html, /Customer Signature/);
  assert.match(html, /Authorized Signature/);
  // Must NOT contain internal platform/warehouse labels or Amount in Words
  assert.doesNotMatch(html, /Amount in Words/i);
  assert.doesNotMatch(html, /RackStock Store/i);
  assert.doesNotMatch(html, /Primary Owner Warehouse/i);
  assert.doesNotMatch(html, /WH-01/i);
  assert.doesNotMatch(html, /Powered by RackStock/i);
  assert.doesNotMatch(html, /Generated via RackStock/i);

  // Verify placeholder sanitizer strips internal seed names & addresses cleanly
  const sanitized = resolveEstimateBranding(
    {
      id: 'general',
      workspaceId: 'rackstock-main',
      organizationName: 'RackStock Store',
      warehouseCode: 'WH-01',
      defaultMinStock: 5,
      lowStockAlertPercent: 20,
      updatedBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'rackstock-main',
      organizationId: 'rackstock-main',
      storeName: 'RackStock Main Store',
      adminUid: 'u1',
      adminName: 'Owner',
      adminEmail: 'owner@example.com',
      mobile: '',
      address: 'Primary Owner Warehouse',
      status: 'ACTIVE',
      isOwnerStore: true,
      supportAccessGranted: false,
      supportAccessExpiresAt: null,
      approvedByUid: 'u1',
      createdAt: null,
      updatedAt: null,
    }
  );
  assert.equal(sanitized.companyName, '');
  assert.equal(sanitized.address, '');
});

test('9. Print HTML and A4 PDF render exact per-component GST totals, non-taxable & taxable split, and Grand Total', () => {
  const branding = resolveEstimateBranding(null, {
    id: 'org_test_1',
    organizationId: 'org_test_1',
    storeName: 'Sharma Motors',
    adminUid: 'u1',
    adminName: 'Ramesh Sharma',
    adminEmail: 'admin@sharmamotors.in',
    mobile: '9876543210',
    address: 'Indore, MP',
    status: 'ACTIVE',
    isOwnerStore: false,
    supportAccessGranted: false,
    supportAccessExpiresAt: null,
    approvedByUid: 'owner_1',
    createdAt: null,
    updatedAt: null,
  });

  const componentEst = makeEstimate({
    estimateNumber: 'EST-20261208-0099',
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    items: [
      {
        id: 'partA',
        partId: 'p1',
        partNumber: 'PART-A',
        description: 'Parts A (Non-Taxable)',
        quantity: 1,
        rate: 1000,
        amount: 1000,
        isManualPart: false,
        referenceStockAtCreation: 5,
        gstEnabled: false,
        gstRate: 0,
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
        lineTotal: 1000,
      },
      {
        id: 'partB',
        partId: 'p2',
        partNumber: 'PART-B',
        description: 'Parts B (18% GST)',
        quantity: 1,
        rate: 2000,
        amount: 2000,
        isManualPart: false,
        referenceStockAtCreation: 8,
        gstEnabled: true,
        gstRate: 18,
        taxableAmount: 2000,
        cgstAmount: 180,
        sgstAmount: 180,
        igstAmount: 0,
        gstAmount: 360,
        lineTotal: 2360,
      },
    ],
    computerCharges: 300,
    computerGstEnabled: true,
    computerGstRate: 18,
    computerTaxableAmount: 300,
    computerGstAmount: 54,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    labourTaxableAmount: 500,
    labourGstAmount: 90,
    otherCharges: 0,
    otherChargesLabel: '',
    otherGstEnabled: false,
    otherGstRate: 0,
    otherTaxableAmount: 0,
    otherGstAmount: 0,
    discountAmount: 0,
    partsSubtotal: 3000,
    additionalChargesTotal: 800,
    nonTaxableAmount: 1000,
    taxableAmount: 2800,
    cgstAmount: 252,
    sgstAmount: 252,
    igstAmount: 0,
    gstAmount: 504,
    grandTotal: 4304,
  });

  // Print HTML verification (unified 7-column parts table, 4-column charges summary with GRAND TOTAL, no redundant Tax Summary box, no Amount in Words)
  const html = buildEstimatePrintableHtml(componentEst, branding);
  assert.match(html, /Parts Total/i);
  assert.match(html, /Laptop Charges \(GST 18%\)/);
  assert.match(html, /Labour Charges \(GST 18%\)/);
  assert.match(html, /GST Amount/);
  assert.match(html, /₹3,800\.00/);
  assert.match(html, /₹504\.00/);
  assert.match(html, /₹4,304\.00/);
  assert.match(html, /class="full-panels"/);
  assert.doesNotMatch(html, /Tax Summary &amp; Total/i);
  assert.doesNotMatch(html, /Amount in Words/i);
  assert.doesNotMatch(html, /RackStock/i);

  // PDF Breakdown & jsPDF document verification
  const pdfBreakdown = buildEstimatePdfBreakdown(componentEst);
  assert.equal(pdfBreakdown.isComponentMode, true);
  assert.equal(pdfBreakdown.nonTaxableAmount, 1000);
  assert.equal(pdfBreakdown.taxableAmount, 2800);
  assert.equal(pdfBreakdown.cgstAmount, 252);
  assert.equal(pdfBreakdown.sgstAmount, 252);
  assert.equal(pdfBreakdown.gstAmount, 504);
  assert.equal(pdfBreakdown.grandTotal, 4304);
  assert.equal(pdfBreakdown.items[0].gstRateLabel, '0%');
  assert.equal(pdfBreakdown.items[1].gstLabel, '18% (360.00)');
  assert.ok(
    pdfBreakdown.summaryRows.some((r) => r.label === 'GRAND TOTAL' && r.value === 'Rs. 4,304.00')
  );
  assert.ok(
    pdfBreakdown.summaryRows.some((r) => r.label === 'Total GST' && r.value === 'Rs. 504.00')
  );

  // Verify jsPDF produces a real PDF binary cleanly without throwing and supports multi-page numbering
  const pdfDoc = createEstimatePdfDocument(componentEst, branding);
  const pdfOutput = pdfDoc.output('datauristring');
  assert.ok(pdfOutput.startsWith('data:application/pdf'), 'Expected valid PDF data URI output');
  assert.equal(pdfDoc.getNumberOfPages(), 1);
});

test('10. Existing previously saved legacy Estimates remain completely unchanged without silent recalculation', () => {
  // Simulate an old Firestore Estimate created BEFORE independent component GST existed
  const legacyEst = makeEstimate({
    gstMode: undefined,
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    items: [
      {
        id: 'old_1',
        partId: 'part_FILTER01',
        partNumber: 'FILTER-01',
        description: 'Oil Filter Cartridge',
        quantity: 2,
        rate: 500,
        amount: 1000,
        isManualPart: false,
        referenceStockAtCreation: 10,
        // Note: NO per-item gstEnabled / gstRate fields
      },
    ],
    computerCharges: 200,
    labourCharges: 300,
    otherCharges: 0,
    discountAmount: 0,
    partsSubtotal: 1000,
    additionalChargesTotal: 500,
    taxableAmount: 1500,
    cgstAmount: 135,
    sgstAmount: 135,
    igstAmount: 0,
    gstAmount: 270,
    grandTotal: 1770,
  });

  const beforeSnapshot = JSON.stringify(legacyEst);
  const summary = getEstimateDisplaySummary(legacyEst);
  assert.equal(summary.isComponentMode, false);
  assert.equal(summary.taxableAmount, 1500);
  assert.equal(summary.cgstAmount, 135);
  assert.equal(summary.sgstAmount, 135);
  assert.equal(summary.gstAmount, 270);
  assert.equal(summary.grandTotal, 1770);

  const pdfBreakdown = buildEstimatePdfBreakdown(legacyEst);
  assert.equal(pdfBreakdown.isComponentMode, false);
  assert.equal(pdfBreakdown.taxableAmount, 1500);
  assert.equal(pdfBreakdown.gstAmount, 270);
  assert.equal(pdfBreakdown.grandTotal, 1770);

  const html = buildEstimatePrintableHtml(legacyEst, resolveEstimateBranding(null, null));
  assert.match(html, /₹1,770\.00/);
  assert.doesNotMatch(html, /Component-Wise GST Breakdown/i);

  // Original object untouched
  assert.equal(JSON.stringify(legacyEst), beforeSnapshot);
});

test('STOCK SAFETY & SECURITY INVARIANTS: estimateService has zero inventory writes and firestore.rules locks finalized snapshots', () => {
  const serviceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/estimateService.ts'),
    'utf8'
  );

  // Estimate service must NEVER touch stockBalances, movements, parts, racks, or vehicleRegisters collections
  assert.doesNotMatch(
    serviceSrc,
    /collection\([^)]*['"`](stockBalances|movements|parts|racks|vehicleRegisters)['"`]\)/
  );
  assert.doesNotMatch(
    serviceSrc,
    /doc\([^)]*['"`](stockBalances|movements|parts|racks|vehicleRegisters)['"`]/
  );
  // RS-15: Atomic daily estimate numbering uses server-side D1 RPC strictly on estimates/counters
  assert.match(serviceSrc, /d1Rpc/);
  assert.match(serviceSrc, /'createEstimate'/);

  // Firestore rules must enforce multi-tenant isolation & finalized snapshot immutability on /estimates
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const estimateRuleBlock = rules.match(/match \/estimates\/\{estimateId\}[\s\S]*?\n    \}/);
  const createFnBlock = rules.match(/function canCreateEstimate\(estimateId\)[\s\S]*?\n    \}/);
  const updateDraftFnBlock = rules.match(/function canUpdateDraftEstimate\(estimateId\)[\s\S]*?\n    \}/);
  const transitionFnBlock = rules.match(/function canTransitionLockedEstimate\(estimateId\)[\s\S]*?\n    \}/);
  assert.ok(estimateRuleBlock, 'Missing /estimates/{estimateId} block in firestore.rules');
  assert.ok(createFnBlock, 'Missing canCreateEstimate helper in firestore.rules');
  assert.ok(updateDraftFnBlock, 'Missing canUpdateDraftEstimate helper in firestore.rules');
  assert.ok(transitionFnBlock, 'Missing canTransitionLockedEstimate helper in firestore.rules');
  assert.match(createFnBlock[0], /data\.workspaceId == orgId/);
  assert.match(updateDraftFnBlock[0], /prev\.status == 'DRAFT'/);
  assert.match(transitionFnBlock[0], /prev\.status in \['FINALIZED', 'ACCEPTED', 'REJECTED'\]/);
  assert.doesNotMatch(transitionFnBlock[0], /prev\.status in \[[^\]]*'CONVERTED'/);
  assert.match(
    transitionFnBlock[0],
    /affectedKeys\(\)\.hasOnly\(\[\s*'status',\s*'convertedJobCardNumber',\s*'convertedAt',\s*'updatedAt'\s*\]\)/
  );
  assert.match(estimateRuleBlock[0], /hasAuthorizedSupportAccess/);
});

test('STORE_STAFF RBAC: Store Staff is strictly blocked from all Estimate mutations in service & firestore.rules, while allowed same-store read/print/PDF', async () => {
  const storeStaff: UserProfile = {
    uid: 'uid_staff_1',
    email: 'staff@sharmamotors.in',
    displayName: 'Counter Staff',
    role: 'STORE_STAFF',
    organizationId: 'org_test_1',
    active: true,
    accountStatus: 'ACTIVE',
    approvalStatus: 'approved',
    language: 'en',
    theme: 'system',
    createdAt: null,
    updatedAt: null,
  };

  const draftEst = makeEstimate({ status: 'DRAFT' });
  const finalizedEst = makeEstimate({ status: 'FINALIZED' });
  const samplePayload: EstimateInputPayload = {
    estimateDate: '2026-12-08',
    vehicleNumber: 'MP09AB1234',
    customerName: 'Ramesh Sharma',
    customerMobile: '9876543210',
    status: 'DRAFT',
    items: draftEst.items,
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    otherChargesLabel: '',
    discountAmount: 0,
    gstEnabled: false,
    gstType: 'INTRA_STATE',
    gstRate: 0,
    gstin: '',
    notes: '',
    termsAndConditions: '',
  };

  // Service-layer hard denials before any Firestore write
  await assert.rejects(() => createEstimate(storeStaff, samplePayload, []), /permission/i);
  await assert.rejects(() => updateDraftEstimate(storeStaff, draftEst, samplePayload), /permission/i);
  await assert.rejects(() => updateEstimateStatus(storeStaff, draftEst, 'FINALIZED'), /permission/i);
  await assert.rejects(() => updateEstimateStatus(storeStaff, finalizedEst, 'ACCEPTED'), /permission/i);
  await assert.rejects(() => updateEstimateStatus(storeStaff, finalizedEst, 'REJECTED'), /permission/i);
  await assert.rejects(() => duplicateEstimate(storeStaff, finalizedEst, []), /permission/i);
  await assert.rejects(() => markEstimateConverted(storeStaff, finalizedEst, 'JC-2001'), /permission/i);
  await assert.rejects(() => deleteEstimateRecord(storeStaff, draftEst), /permission/i);
  await assert.rejects(() => deleteEstimateRecord(storeStaff, finalizedEst), /Store Admins/i);

  // Read-only print generation does not mutate the Estimate snapshot
  const estSnapshotBefore = JSON.stringify(finalizedEst);
  const html = buildEstimatePrintableHtml(finalizedEst, resolveEstimateBranding(null, null));
  assert.ok(html.includes(finalizedEst.estimateNumber));
  assert.equal(JSON.stringify(finalizedEst), estSnapshotBefore);

  // Firestore rules verify Store Staff same-store read ONLY, operator/admin ONLY for create/update/delete
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const estimateBlock = rules.match(/match \/estimates\/\{estimateId\}[\s\S]*?\n    \}/)?.[0] ?? '';
  assert.ok(estimateBlock.length > 0);

  const getClause = estimateBlock.match(/allow get:[\s\S]*?;/)?.[0] ?? '';
  const listClause = estimateBlock.match(/allow list:[\s\S]*?;/)?.[0] ?? '';
  const createClause = estimateBlock.match(/allow create:[\s\S]*?;/)?.[0] ?? '';
  const updateClause = estimateBlock.match(/allow update:[\s\S]*?;/)?.[0] ?? '';
  const deleteClause = estimateBlock.match(/allow delete:[\s\S]*?;/)?.[0] ?? '';

  // Read allows active store members (including STORE_STAFF) within their own org + authorized support access
  assert.match(getClause, /isActiveOrgMember\(docOrgId\(existing\(\)\)\)/);
  assert.match(listClause, /isActiveOrgMember\(existing\(\)\.workspaceId\)/);

  const createFn = rules.match(/function canCreateEstimate\(estimateId\)[\s\S]*?\n    \}/)?.[0] ?? '';
  const updateDraftFn = rules.match(/function canUpdateDraftEstimate\(estimateId\)[\s\S]*?\n    \}/)?.[0] ?? '';
  const transitionFn = rules.match(/function canTransitionLockedEstimate\(estimateId\)[\s\S]*?\n    \}/)?.[0] ?? '';

  // Writes strictly require operator/admin (never isActiveOrgMember)
  assert.match(createClause, /canCreateEstimate\(estimateId\)|isOrgOperator\(docOrgId\(request\.resource\.data\)\)/);
  assert.doesNotMatch(createClause, /isActiveOrgMember/);
  assert.match(createFn, /isOrgOperator\(orgId\)/);
  assert.doesNotMatch(createFn, /isActiveOrgMember/);
  assert.match(updateClause, /canUpdateDraftEstimate\(estimateId\)|isOrgOperator\(docOrgId\(existing\(\)\)\)/);
  assert.doesNotMatch(updateClause, /isActiveOrgMember/);
  assert.match(updateDraftFn, /isOrgOperator\(orgId\)/);
  assert.doesNotMatch(updateDraftFn, /isActiveOrgMember/);
  assert.match(transitionFn, /isOrgOperator\(orgId\)/);
  assert.doesNotMatch(transitionFn, /isActiveOrgMember/);
  assert.match(deleteClause, /isOrgOperator\(docOrgId\(existing\(\)\)\)/);
  assert.match(deleteClause, /isOrgAdmin\(docOrgId\(existing\(\)\)\)/);
  assert.doesNotMatch(deleteClause, /isActiveOrgMember/);
});

test('11. Multi-row manualCharges support independent per-row GST ON/OFF, mixed GST rates, discount allocation, Print HTML, and PDF', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'P-1', description: 'Oil Filter', quantity: 1, rate: 1000, gstEnabled: true, gstRate: 18 },
    ],
    computerCharges: 0,
    computerGstEnabled: false,
    computerGstRate: 18,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    otherCharges: 0,
    manualCharges: [
      { id: 'mc_1', label: 'Up-down Charges', amount: 800, gstEnabled: true, gstRate: 18 },
      { id: 'mc_2', label: 'Engine Opening & Fitting Charges', amount: 2500, gstEnabled: true, gstRate: 18 },
      { id: 'mc_3', label: 'Transportation Charges', amount: 1200, gstEnabled: false, gstRate: 18 },
      { id: 'mc_4', label: 'Lathe Work Charges', amount: 600, gstEnabled: true, gstRate: 12 },
      { id: 'mc_5', label: 'Diesel', amount: 400, gstEnabled: false, gstRate: 0 },
      { id: 'mc_6', label: 'Cleaning', amount: 300, gstEnabled: true, gstRate: 5 },
    ],
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  // Sum of manual charges = 800 + 2500 + 1200 + 600 + 400 + 300 = 5800
  // Plus labour 500 => additionalChargesTotal = 6300
  assert.equal(totals.partsSubtotal, 1000);
  assert.equal(totals.additionalChargesTotal, 6300);
  assert.equal(totals.netSubtotal, 7300);

  // Non-taxable: Transportation (1200) + Diesel (400) = 1600
  assert.equal(totals.nonTaxableAmount, 1600);
  // Taxable: Part (1000) + Labour (500) + Up-down (800) + Engine Opening (2500) + Lathe (600) + Cleaning (300) = 5700
  assert.equal(totals.taxableAmount, 5700);
  assert.equal(totals.otherTaxableAmount, 4200);

  // Per-row GST:
  // Up-down: 800 * 18% = 144
  // Engine Opening: 2500 * 18% = 450
  // Transportation: 0
  // Lathe Work: 600 * 12% = 72
  // Diesel: 0
  // Cleaning: 300 * 5% = 15
  // Manual charges GST sum = 144 + 450 + 0 + 72 + 0 + 15 = 681
  assert.equal(totals.manualChargeCalculations?.length, 6);
  assert.equal(totals.manualChargeCalculations?.[0]?.gstAmount, 144);
  assert.equal(totals.manualChargeCalculations?.[1]?.gstAmount, 450);
  assert.equal(totals.manualChargeCalculations?.[2]?.taxableAmount, 0);
  assert.equal(totals.manualChargeCalculations?.[2]?.gstAmount, 0);
  assert.equal(totals.manualChargeCalculations?.[3]?.gstAmount, 72);
  assert.equal(totals.manualChargeCalculations?.[4]?.taxableAmount, 0);
  assert.equal(totals.manualChargeCalculations?.[5]?.gstAmount, 15);
  assert.equal(totals.otherGstAmount, 681);

  // Total GST = Part (180) + Labour (90) + Manual (681) = 951
  assert.equal(totals.gstAmount, 951);
  assert.equal(totals.grandTotal, 8251);

  // Proportional 10% discount across empty/populated manual charges
  const discounted = calculateEstimateTotals({
    items: [],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    manualCharges: [
      { id: 'mc_a', label: 'Lathe Work Charges', amount: 1000, gstEnabled: true, gstRate: 18 },
      { id: 'mc_b', label: 'Diesel', amount: 1000, gstEnabled: false, gstRate: 18 },
    ],
    discountAmount: 200,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });
  assert.equal(discounted.netSubtotal, 1800);
  assert.equal(discounted.nonTaxableAmount, 900);
  assert.equal(discounted.taxableAmount, 900);
  assert.equal(discounted.otherGstAmount, 162);
  assert.equal(discounted.grandTotal, 1962);

  // Print HTML & PDF breakdown emit individual manual charge lines with GST tags
  const estWithManualRows = makeEstimate({
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    items: [
      {
        id: 'p1',
        partId: 'part_FILTER01',
        partNumber: 'FILTER-01',
        description: 'Oil Filter',
        quantity: 1,
        rate: 1000,
        amount: 1000,
        isManualPart: false,
        referenceStockAtCreation: 5,
        gstEnabled: true,
        gstRate: 18,
        taxableAmount: 1000,
        cgstAmount: 90,
        sgstAmount: 90,
        igstAmount: 0,
        gstAmount: 180,
        lineTotal: 1180,
      },
    ],
    computerCharges: 0,
    computerGstEnabled: false,
    computerGstRate: 18,
    computerTaxableAmount: 0,
    computerGstAmount: 0,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    labourTaxableAmount: 500,
    labourGstAmount: 90,
    otherCharges: 5800,
    otherChargesLabel: 'Up-down Charges, Engine Opening & Fitting Charges +4 more',
    manualCharges: [
      { id: 'mc_1', label: 'Up-down Charges', amount: 800, gstEnabled: true, gstRate: 18, taxableAmount: 800, cgstAmount: 72, sgstAmount: 72, igstAmount: 0, gstAmount: 144, lineTotal: 944 },
      { id: 'mc_2', label: 'Engine Opening & Fitting Charges', amount: 2500, gstEnabled: true, gstRate: 18, taxableAmount: 2500, cgstAmount: 225, sgstAmount: 225, igstAmount: 0, gstAmount: 450, lineTotal: 2950 },
      { id: 'mc_3', label: 'Transportation Charges', amount: 1200, gstEnabled: false, gstRate: 0, taxableAmount: 0, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, gstAmount: 0, lineTotal: 1200 },
      { id: 'mc_4', label: 'Lathe Work Charges', amount: 600, gstEnabled: true, gstRate: 12, taxableAmount: 600, cgstAmount: 36, sgstAmount: 36, igstAmount: 0, gstAmount: 72, lineTotal: 672 },
      { id: 'mc_5', label: 'Diesel', amount: 400, gstEnabled: false, gstRate: 0, taxableAmount: 0, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, gstAmount: 0, lineTotal: 400 },
      { id: 'mc_6', label: 'Cleaning', amount: 300, gstEnabled: true, gstRate: 5, taxableAmount: 300, cgstAmount: 7.5, sgstAmount: 7.5, igstAmount: 0, gstAmount: 15, lineTotal: 315 },
    ],
    discountAmount: 0,
    partsSubtotal: 1000,
    additionalChargesTotal: 6300,
    nonTaxableAmount: 1600,
    taxableAmount: 5700,
    cgstAmount: 475.5,
    sgstAmount: 475.5,
    igstAmount: 0,
    gstAmount: 951,
    grandTotal: 8251,
  });

  const display = getEstimateDisplaySummary(estWithManualRows);
  assert.equal(display.isComponentMode, true);
  assert.equal(display.gstAmount, 951);
  assert.equal(display.grandTotal, 8251);

  const html = buildEstimatePrintableHtml(estWithManualRows, resolveEstimateBranding(null, null));
  assert.match(html, /Up-down Charges/);
  assert.match(html, /Engine Opening &amp; Fitting Charges/);
  assert.match(html, /Transportation Charges/);
  assert.match(html, /Lathe Work Charges/);
  assert.match(html, /Diesel/);
  assert.match(html, /Cleaning/);
  assert.match(html, /₹8,251\.00/);

  const pdfBreakdown = buildEstimatePdfBreakdown(estWithManualRows);
  assert.ok(pdfBreakdown.summaryRows.some((r) => r.label === 'Up-down Charges (GST 18%)' && r.value === 'Rs. 800.00'));
  assert.ok(pdfBreakdown.summaryRows.some((r) => r.label === 'Transportation Charges' && r.value === 'Rs. 1,200.00'));
  assert.ok(pdfBreakdown.summaryRows.some((r) => r.label === 'Lathe Work Charges (GST 12%)' && r.value === 'Rs. 600.00'));
  assert.ok(pdfBreakdown.summaryRows.some((r) => r.label === 'Cleaning (GST 5%)' && r.value === 'Rs. 300.00'));
  assert.ok(pdfBreakdown.summaryRows.some((r) => r.label === 'GRAND TOTAL' && r.value === 'Rs. 8,251.00'));
});

test('per-part discount %: applies per row and calculates GST on post-discount taxable base', () => {
  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'A1', description: 'Oil Filter', quantity: 2, rate: 500, discountPercent: 0, gstEnabled: false, gstRate: 0 },
      { id: 'p2', partNumber: 'B2', description: 'Control Valve', quantity: 1, rate: 2000, discountPercent: 10, gstEnabled: true, gstRate: 18 },
      { id: 'p3', partNumber: 'C3', description: 'Brake Shoe', quantity: 1, rate: 1000, discountPercent: 5, gstEnabled: false, gstRate: 0 },
    ],
    computerCharges: 0,
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 18,
    otherCharges: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstType: 'INTRA_STATE',
  });

  // Gross parts: 1000 + 2000 + 1000 = 4000
  assert.equal(totals.partsSubtotal, 4000);
  // Item discounts: 0 + 200 + 50 = 250
  assert.equal(totals.partsDiscountTotal, 250);
  assert.equal(totals.additionalChargesTotal, 500);
  assert.equal(totals.grossSubtotal, 4500);
  assert.equal(totals.netSubtotal, 4250);

  // Taxable: p2 post-discount (1800) + labour (500) = 2300
  assert.equal(totals.taxableAmount, 2300);
  // Non-taxable: p1 (1000) + p3 post-discount (950) = 1950
  assert.equal(totals.nonTaxableAmount, 1950);
  // GST @18% on 2300 = 414 (CGST 207 + SGST 207)
  assert.equal(totals.cgstAmount, 207);
  assert.equal(totals.sgstAmount, 207);
  assert.equal(totals.gstAmount, 414);
  assert.equal(totals.grandTotal, 4664);

  assert.equal(totals.itemCalculations[0].itemDiscountAmount, 0);
  assert.equal(totals.itemCalculations[0].lineTotal, 1000);
  assert.equal(totals.itemCalculations[1].discountPercent, 10);
  assert.equal(totals.itemCalculations[1].itemDiscountAmount, 200);
  assert.equal(totals.itemCalculations[1].taxableAmount, 1800);
  assert.equal(totals.itemCalculations[1].gstAmount, 324);
  assert.equal(totals.itemCalculations[1].lineTotal, 2124);
  assert.equal(totals.itemCalculations[2].discountPercent, 5);
  assert.equal(totals.itemCalculations[2].itemDiscountAmount, 50);
  assert.equal(totals.itemCalculations[2].lineTotal, 950);
});

test('per-part discount %: combines cleanly with flat estimate discount and clamps invalid values', () => {
  assert.equal(sanitizeDiscountPercent(-10), 0);
  assert.equal(sanitizeDiscountPercent(150), 100);
  assert.equal(sanitizeDiscountPercent('not-a-num'), 0);
  assert.equal(sanitizeDiscountPercent(7.5), 7.5);

  const totals = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'X1', description: 'Free Item', quantity: 1, rate: 500, discountPercent: 120, gstEnabled: true, gstRate: 18 },
      { id: 'p2', partNumber: 'X2', description: 'Paid Item', quantity: 1, rate: 1000, discountPercent: 10, gstEnabled: true, gstRate: 18 },
    ],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    discountAmount: 2000, // exceeds remaining 900 -> must clamp cleanly to 900
    gstMode: 'COMPONENT',
    gstType: 'INTER_STATE',
  });

  // p1 clamped to 100% discount => 500 off; p2 10% off => 100 off => total partsDiscount = 600
  assert.equal(totals.partsDiscountTotal, 600);
  assert.equal(totals.discountAmount, 900);
  assert.equal(totals.netSubtotal, 0);
  assert.equal(totals.taxableAmount, 0);
  assert.equal(totals.gstAmount, 0);
  assert.equal(totals.grandTotal, 0);

  // Also test partial flat discount allocated strictly across post-item-discount bases
  const partial = calculateEstimateTotals({
    items: [
      { id: 'p1', partNumber: 'X1', description: 'Free Item', quantity: 1, rate: 500, discountPercent: 100, gstEnabled: true, gstRate: 18 },
      { id: 'p2', partNumber: 'X2', description: 'Paid Item', quantity: 1, rate: 1000, discountPercent: 10, gstEnabled: true, gstRate: 18 },
    ],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    discountAmount: 100,
    gstMode: 'COMPONENT',
    gstType: 'INTER_STATE',
  });
  assert.equal(partial.itemCalculations[0].discountShare, 0);
  assert.equal(partial.itemCalculations[1].discountShare, 100);
  assert.equal(partial.taxableAmount, 800);
  assert.equal(partial.igstAmount, 144);
  assert.equal(partial.grandTotal, 944);
});

test('per-part discount %: print HTML, PDF breakdown, and jsPDF render DISC. column dynamically', () => {
  const estWithPartDisc = makeEstimate({
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    items: [
      {
        id: 'p1',
        partId: 'part_1',
        partNumber: 'PART-DISC',
        description: 'Lift Axle Valve',
        quantity: 1,
        rate: 2000,
        amount: 2000,
        discountPercent: 10,
        discountAmount: 200,
        isManualPart: false,
        referenceStockAtCreation: 2,
        gstEnabled: true,
        gstRate: 18,
        taxableAmount: 1800,
        cgstAmount: 162,
        sgstAmount: 162,
        igstAmount: 0,
        gstAmount: 324,
        lineTotal: 2124,
      },
      {
        id: 'p2',
        partId: 'part_2',
        partNumber: 'PART-NODISC',
        description: 'Engine Oil',
        quantity: 1,
        rate: 1000,
        amount: 1000,
        discountPercent: 0,
        discountAmount: 0,
        isManualPart: false,
        referenceStockAtCreation: 5,
        gstEnabled: false,
        gstRate: 0,
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
        lineTotal: 1000,
      },
    ],
    computerCharges: 0,
    labourCharges: 0,
    otherCharges: 0,
    discountAmount: 0,
    partsSubtotal: 3000,
    partsDiscountTotal: 200,
    additionalChargesTotal: 0,
    nonTaxableAmount: 1000,
    taxableAmount: 1800,
    cgstAmount: 162,
    sgstAmount: 162,
    igstAmount: 0,
    gstAmount: 324,
    grandTotal: 3124,
  });

  const breakdown = buildEstimatePdfBreakdown(estWithPartDisc);
  assert.equal(breakdown.hasAnyPartDiscount, true);
  assert.equal(breakdown.partsDiscountTotal, 200);
  assert.equal(breakdown.items[0].discountRateLabel, '10%');
  assert.equal(breakdown.items[0].discountAmount, 200);
  assert.ok(breakdown.summaryRows.some((r) => r.label === 'Parts Discount' && r.value === '- Rs. 200.00'));
  assert.ok(breakdown.summaryRows.some((r) => r.label === 'Net Subtotal' && r.value === 'Rs. 2,800.00'));
  assert.ok(breakdown.summaryRows.some((r) => r.label === 'GRAND TOTAL' && r.value === 'Rs. 3,124.00'));

  const htmlEn = buildEstimatePrintableHtml(estWithPartDisc, resolveEstimateBranding(null, null));
  assert.match(htmlEn, />Disc\.</);
  assert.match(htmlEn, /Parts Discount/);
  assert.match(htmlEn, /10%/);
  assert.match(htmlEn, /-₹200\.00/);

  const htmlHi = buildEstimatePrintableHtml(estWithPartDisc, resolveEstimateBranding(null, null), 'hi');
  assert.match(htmlHi, />छूट</);
  assert.match(htmlHi, /पार्ट्स छूट/);

  const pdfDoc = createEstimatePdfDocument(estWithPartDisc, resolveEstimateBranding(null, null));
  assert.equal(pdfDoc.getNumberOfPages(), 1);

  // Zero-discount estimates stay on the original clean 7-column layout without a Disc. column
  const estNoDisc = makeEstimate({
    gstMode: 'COMPONENT',
    items: [
      {
        id: 'p1',
        partId: 'part_1',
        partNumber: 'PART-A',
        description: 'Oil Filter',
        quantity: 1,
        rate: 500,
        amount: 500,
        isManualPart: false,
        referenceStockAtCreation: 2,
        gstEnabled: false,
        gstRate: 0,
      },
    ],
    partsSubtotal: 500,
    discountAmount: 0,
    grandTotal: 500,
  });
  const noDiscBreakdown = buildEstimatePdfBreakdown(estNoDisc);
  assert.equal(noDiscBreakdown.hasAnyPartDiscount, false);
  const noDiscHtml = buildEstimatePrintableHtml(estNoDisc, resolveEstimateBranding(null, null));
  assert.doesNotMatch(noDiscHtml, />Disc\.</);
});


