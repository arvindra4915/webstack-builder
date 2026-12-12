import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { signBackupSnapshot, validateAndParseBackupJson } from './backupValidation.ts';
import { parseTataBarcode, selectBestBarcodeCandidate } from './barcodeParser.ts';
import {
  resolveEffectiveCompanyProfile,
  sanitizeCompanyAddress,
  sanitizeCompanyLogoDataUrl,
  sanitizeCompanyName,
} from './companyProfile.ts';
import { getIstDateIso, getIstDateOffsetIso, getIstMonthIso } from './dateUtils.ts';
import { buildJobCardTransferDraft, calculateEstimateTotals } from './estimateCalculations.ts';
import {
  containsDevanagari,
  createEstimatePdfDocument,
  estimateNeedsDevanagariFont,
  resolveEstimateBranding,
} from './estimatePrint.ts';
import { computeStockStatus, makeOrgScopedId } from './inventoryService.ts';
import { parseExcelFile } from './excelUtils.ts';
import {
  hasDangerousPrototypeKeys,
  sanitizeSpreadsheetInputCell,
} from './inputSanitizer.ts';
import {
  buildWorkbookArrayBuffer,
  readSpreadsheetMatrixFromBuffer,
} from './spreadsheetWorkbook.ts';
import { isVerifiedBootstrapOwnerIdentity } from '../types/rackstock.ts';
import type {
  BackupSnapshot,
  CompanyProfile,
  Estimate,
  LubricantDrum,
  Organization,
  Part,
  StockBalance,
  VehicleRegisterEntry,
  WorkspaceSettings,
} from '../types/rackstock.ts';

function makeSampleEstimate(overrides: Partial<Estimate> = {}): Estimate {
  return {
    id: 'est_reg_1',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    estimateNumber: 'EST-20261212-001',
    revisionNumber: 1,
    sourceEstimateNumber: '',
    estimateDate: '2026-12-12',
    vehicleNumber: 'RJ14TA1234',
    customerName: 'राजेश शर्मा (Rajesh Sharma)',
    customerMobile: '9829012345',
    status: 'FINALIZED',
    items: [
      {
        id: 'item_1',
        partId: 'org_test_1_part_571009770112',
        partNumber: '571009770112',
        description: 'ब्रेक पैड सेट (Brake Pad Kit)',
        quantity: 2.5,
        rate: 400,
        amount: 1000,
        isManualPart: false,
        referenceStockAtCreation: 10,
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
    labourCharges: 500,
    labourGstEnabled: true,
    labourGstRate: 0,
    otherCharges: 0,
    otherChargesLabel: '',
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
    gstin: '08AAAAA0000A1Z5',
    partsSubtotal: 1000,
    additionalChargesTotal: 500,
    nonTaxableAmount: 500,
    taxableAmount: 1000,
    cgstAmount: 90,
    sgstAmount: 90,
    igstAmount: 0,
    gstAmount: 180,
    grandTotal: 1680,
    notes: 'अनुमानित राशि — अंतिम बिल कार्य पूर्ण होने पर।',
    termsAndConditions: 'वैधता 7 दिन।',
    convertedJobCardNumber: '',
    convertedAt: '',
    createdByUid: 'uid_admin',
    createdBy: 'Admin',
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
    ...overrides,
  };
}

test('RS-02: computeStockStatus handles zero minimum stock and exact boundaries consistently', () => {
  assert.equal(computeStockStatus(0, 0), 'out_of_stock');
  assert.equal(computeStockStatus(-1, 5), 'out_of_stock');
  assert.equal(computeStockStatus(1, 0), 'in_stock');
  assert.equal(computeStockStatus(5, 0), 'in_stock');
  assert.equal(computeStockStatus(5, 5), 'low_stock');
  assert.equal(computeStockStatus(4, 5), 'low_stock');
  assert.equal(computeStockStatus(6, 5), 'in_stock');
  assert.equal(computeStockStatus(0.5, 1), 'low_stock');
  assert.equal(computeStockStatus(1.5, 1), 'in_stock');
});

test('RS-07: makeOrgScopedId preserves clean legacy IDs while preventing punctuation/truncation collisions', () => {
  assert.equal(
    makeOrgScopedId('org_owner_1', 'part', '571009770112'),
    'org_owner_1_part_571009770112'
  );
  assert.equal(makeOrgScopedId('org_owner_1', 'rack', 'A1'), 'org_owner_1_rack_A1');

  const dashId = makeOrgScopedId('org_owner_1', 'part', 'AB-1');
  const slashId = makeOrgScopedId('org_owner_1', 'part', 'AB/1');
  const spaceId = makeOrgScopedId('org_owner_1', 'part', 'AB 1');
  assert.notEqual(dashId, slashId);
  assert.notEqual(dashId, spaceId);
  assert.notEqual(slashId, spaceId);
  assert.equal(dashId, makeOrgScopedId('org_owner_1', 'part', 'AB-1'));

  const longA = makeOrgScopedId('org_1', 'part', 'PREFIX_'.repeat(8) + 'ALPHA');
  const longB = makeOrgScopedId('org_1', 'part', 'PREFIX_'.repeat(8) + 'BETA');
  assert.notEqual(longA, longB);
});

test('RS-10: Devanagari PDF embeds NotoSansDevanagari fonts and emits valid PDF bytes for mixed Hindi/English estimates', () => {
  const est = makeSampleEstimate();
  const profile: CompanyProfile = {
    companyName: 'सोलंकी ऑटोमोबाइल्स (Solanki Automobiles)',
    address: 'जयपुर रोड, राजस्थान',
    phone: '9829000001',
    gstin: '08AAAAA0000A1Z5',
    termsAndConditions: 'रेट परिवर्तन के अधीन हैं।',
    logoDataUrl: '',
    updatedAt: '2026-12-12T06:00:00.000Z',
  };
  const branding = resolveEstimateBranding(null, null, profile);

  assert.equal(containsDevanagari('राजेश शर्मा'), true);
  assert.equal(containsDevanagari('RJ14TA1234'), false);
  assert.equal(estimateNeedsDevanagariFont(est, branding, 'en'), true);
  assert.equal(
    estimateNeedsDevanagariFont(
      makeSampleEstimate({
        customerName: 'ABC',
        notes: '',
        termsAndConditions: '',
        items: [{ ...est.items[0], description: 'Filter' }],
      }),
      resolveEstimateBranding(null, null),
      'hi'
    ),
    true
  );

  const regularBase64 = fs
    .readFileSync(path.resolve(process.cwd(), 'public/fonts/NotoSansDevanagari-Regular.ttf'))
    .toString('base64');
  const boldBase64 = fs
    .readFileSync(path.resolve(process.cwd(), 'public/fonts/NotoSansDevanagari-Bold.ttf'))
    .toString('base64');

  const doc = createEstimatePdfDocument(est, branding, {
    language: 'hi',
    devanagariFonts: { regularBase64, boldBase64 },
  });

  const fontList = doc.getFontList();
  assert.ok(fontList.NotoSansDevanagari, 'NotoSansDevanagari font must be registered in jsPDF');
  const pdfBytes = doc.output('arraybuffer');
  assert.ok(pdfBytes.byteLength > 20_000, 'Embedded Devanagari PDF must emit valid non-empty bytes');
  const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
  assert.equal(header, '%PDF-');
});

test('RS-16: 0% GST component is treated as non-taxable and Job Card draft preserves positive decimal quantities', () => {
  const calc = calculateEstimateTotals({
    items: [
      {
        quantity: 3.5,
        rate: 200,
        gstEnabled: true,
        gstRate: 0,
      },
      {
        quantity: 1,
        rate: 500,
        gstEnabled: true,
        gstRate: 18,
      },
    ],
    computerCharges: 0,
    labourCharges: 300,
    labourGstEnabled: true,
    labourGstRate: 0,
    otherCharges: 0,
    discountAmount: 0,
    gstMode: 'COMPONENT',
    gstEnabled: true,
    gstType: 'INTRA_STATE',
    gstRate: 18,
  });

  assert.equal(calc.itemCalculations[0].taxableAmount, 0);
  assert.equal(calc.itemCalculations[0].gstAmount, 0);
  assert.equal(calc.labourTaxableAmount, 0);
  assert.equal(calc.taxableAmount, 500);
  assert.equal(calc.nonTaxableAmount, 1000);
  assert.equal(calc.gstAmount, 90);
  assert.equal(calc.grandTotal, 1590);

  const parts: Part[] = [
    {
      id: 'p1',
      workspaceId: 'org1',
      organizationId: 'org1',
      partNumber: 'OIL-15W40',
      description: 'Engine Oil 15W40',
      barcode: '',
      category: 'Lubricants',
      unit: 'L',
      partMinStock: 5,
      createdBy: 'admin',
      createdAt: null,
      updatedAt: null,
    },
  ];
  const balances: StockBalance[] = [
    {
      id: 'b1',
      workspaceId: 'org1',
      organizationId: 'org1',
      partId: 'p1',
      partNumber: 'OIL-15W40',
      partDescription: 'Engine Oil 15W40',
      barcode: '',
      rackId: 'r1',
      rackCode: 'OIL-1',
      totalIn: 20,
      totalOut: 0,
      currentBalance: 20,
      rackMinStock: 5,
      updatedBy: 'admin',
      createdAt: null,
      updatedAt: null,
    },
  ];
  const est = makeSampleEstimate({
    items: [
      {
        id: 'i1',
        partId: 'p1',
        partNumber: 'OIL-15W40',
        description: 'Engine Oil 15W40',
        quantity: 3.5,
        rate: 200,
        amount: 700,
        isManualPart: false,
        referenceStockAtCreation: 20,
      },
    ],
  });
  const { draft } = buildJobCardTransferDraft(est, ['i1'], parts, balances);
  assert.equal(draft.items.length, 1);
  assert.equal(draft.items[0].quantity, 3.5);
});

test('RS-17: Signed extended backup validates all collections AND preserves legacy v2.0 SHA-256 compatibility', async () => {
  const legacySnapshot: BackupSnapshot = {
    app: 'RackStock',
    version: '2.0',
    exportedAt: '2026-12-12T06:00:00.000Z',
    exportedBy: 'Admin',
    organizationId: 'org_test_1',
    counts: {
      parts: 0,
      racks: 0,
      stockBalances: 0,
      movements: 0,
    },
    parts: [],
    racks: [],
    stockBalances: [],
    movements: [],
    settings: null,
  };
  const signedLegacy = await signBackupSnapshot(legacySnapshot);
  const parsedLegacy = await validateAndParseBackupJson(JSON.stringify(signedLegacy));
  assert.equal(parsedLegacy.checksumVerified, true);

  const sampleDrum: LubricantDrum = {
    id: 'drum_1',
    organizationId: 'org_test_1',
    containerId: 'DRM-15W40-01',
    oilGrade: '15W-40 CI4+',
    partNumber: 'OIL-15W40',
    capacityLitres: 210,
    unitLabel: 'L',
    rackLocation: 'OIL-ROOM',
    openedDate: '2026-12-11',
    unitRate: 350,
    totalIssuedLitres: 7.5,
    remainingLitres: 202.5,
    status: 'ACTIVE',
    dispenseLogs: [
      {
        id: 'iss_1',
        drumId: 'drum_1',
        containerId: 'DRM-15W40-01',
        oilGrade: '15W-40 CI4+',
        date: '2026-12-12',
        quantityLitres: 7.5,
        unitLabel: 'L',
        unitRate: 350,
        totalValue: 2625,
        vehicleOrJobCard: 'RJ14TA1234 / JC-101',
        technicianRemarks: 'Service oil top-up',
        issuedBy: 'Admin',
        createdAtIso: '2026-12-12T06:10:00.000Z',
      },
    ],
    createdBy: 'Admin',
    createdAtIso: '2026-12-11T06:00:00.000Z',
    updatedAtIso: '2026-12-12T06:00:00.000Z',
  };
  const sampleVehicle: VehicleRegisterEntry = {
    id: 'veh_1',
    workspaceId: 'org_test_1',
    organizationId: 'org_test_1',
    date: '2026-12-12',
    vehicleNumber: 'RJ14TA1234',
    partId: 'p1',
    partNumber: '571009770112',
    description: 'Brake Pad',
    quantity: 1,
    jobCardNumber: 'JC-101',
    paidPrice: 500,
    warrantyPrice: 0,
    amcPrice: 0,
    fmsPrice: 0,
    createdByUid: 'uid_admin',
    createdBy: 'Admin',
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
  };
  const extendedSnapshot: BackupSnapshot = {
    ...legacySnapshot,
    lubricantDrums: [sampleDrum],
    estimates: [makeSampleEstimate()],
    vehicleEntries: [sampleVehicle],
    companyProfile: {
      companyName: 'Solanki Auto',
      address: 'Jaipur',
      phone: '9829000001',
      gstin: '08AAAAA0000A1Z5',
      termsAndConditions: 'Valid 7 days',
      logoDataUrl: '',
      updatedAt: '2026-12-12T06:00:00.000Z',
    },
  };
  const signedExtended = await signBackupSnapshot(extendedSnapshot);
  const parsedExtended = await validateAndParseBackupJson(JSON.stringify(signedExtended));
  assert.equal(parsedExtended.checksumVerified, true);
  assert.equal(parsedExtended.snapshot.lubricantDrums?.length, 1);
  assert.equal(parsedExtended.snapshot.estimates?.length, 1);
  assert.equal(parsedExtended.snapshot.vehicleEntries?.length, 1);
  assert.equal(parsedExtended.snapshot.companyProfile?.companyName, 'Solanki Auto');

  // Tampering with lubricantDrums must fail checksum verification
  const tampered = JSON.parse(JSON.stringify(signedExtended));
  tampered.lubricantDrums[0].capacityLitres = 999;
  await assert.rejects(() => validateAndParseBackupJson(JSON.stringify(tampered)));
});

test('RS-18: Barcode parser extracts #7/#8 fields, prioritizes full QR over SAP code, and preserves 8126397633 mapping', () => {
  const fullQr = '#0001#2026#INV#B#X#Y#571009770112#SENSOR BS6#1200';
  const parsed = parseTataBarcode(fullQr);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.partNumber, '571009770112');
    assert.equal(parsed.description, 'SENSOR BS6');
  }

  const mapped = parseTataBarcode('8126397633');
  assert.equal(mapped.ok, true);
  if (mapped.ok) {
    assert.equal(mapped.partNumber, '570909120180');
  }

  const selection = selectBestBarcodeCandidate(['8126399999', fullQr]);
  assert.ok(selection.best);
  assert.equal(selection.best.parsed.raw, fullQr);
  assert.equal(selection.best.rank, 4);
});

test('RS-19: resolveEffectiveCompanyProfile prefers newer cloud WorkspaceSettings profile for cross-device sync', () => {
  const localOlder: CompanyProfile = {
    companyName: 'Old Local Name',
    address: 'Old Address',
    phone: '1111111111',
    gstin: '',
    termsAndConditions: '',
    logoDataUrl: '',
    updatedAt: '2026-12-10T10:00:00.000Z',
  };
  const cloudNewerSettings: WorkspaceSettings = {
    id: 'org_1__workspace',
    workspaceId: 'org_1',
    organizationId: 'org_1',
    organizationName: 'Cloud Store Name',
    warehouseCode: 'WH-01',
    defaultMinStock: 5,
    lowStockAlertPercent: 20,
    companyName: 'New Cloud Company Name',
    companyAddress: 'Jaipur Highway',
    companyPhone: '9829098290',
    companyGstin: '08AAAAA0000A1Z5',
    companyTermsAndConditions: 'Valid 7 days',
    companyProfileUpdatedAt: '2026-12-12T08:00:00.000Z',
    updatedBy: 'Admin',
    createdAt: null,
    updatedAt: '2026-12-12T08:00:00.000Z',
  };
  const org: Organization = {
    id: 'org_1',
    organizationId: 'org_1',
    storeName: 'Org Fallback Name',
    adminUid: 'uid_admin',
    adminName: 'Admin',
    adminEmail: 'admin@store.in',
    mobile: '9999999999',
    address: 'Org Address',
    status: 'ACTIVE',
    isOwnerStore: false,
    supportAccessGranted: false,
    supportAccessExpiresAt: null,
    approvedByUid: 'uid_owner',
    createdAt: null,
    updatedAt: null,
  };

  const resolved = resolveEffectiveCompanyProfile(localOlder, cloudNewerSettings, org);
  assert.equal(resolved.companyName, 'New Cloud Company Name');
  assert.equal(resolved.address, 'Jaipur Highway');
  assert.equal(resolved.phone, '9829098290');
  assert.equal(resolved.gstin, '08AAAAA0000A1Z5');
});

test('RS-22: IST date utilities never drift to previous UTC day after midnight IST', () => {
  const justAfterMidnightIst = new Date('2026-12-11T19:00:00.000Z');
  assert.equal(getIstDateIso(justAfterMidnightIst), '2026-12-12');
  assert.equal(getIstMonthIso(justAfterMidnightIst), '2026-12');
  assert.equal(getIstDateOffsetIso(-1, justAfterMidnightIst), '2026-12-11');
  assert.equal(getIstDateOffsetIso(-7, justAfterMidnightIst), '2026-12-05');
});

test('RS-01, RS-08, RS-13, RS-15: Static security invariants in firestore.rules and public/_headers', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.match(rules, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(rules, /function isValidEstimateItem\(item\)/);
  assert.match(rules, /function isValidEstimate\(data\)/);
  assert.match(rules, /match \/estimateCounters\/\{counterId\}/);
  assert.match(rules, /companyLogoDataUrl/);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'DRAFT_firestore.rules')), false);

  const headers = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf8');
  assert.match(headers, /apis\.google\.com/);
  assert.match(headers, /accounts\.google\.com/);
  assert.match(headers, /frame-ancestors 'none'/);
});

test('RS-01: isVerifiedBootstrapOwnerIdentity allows verified owner emails and provisioned owner UID while blocking spoofed unverified UIDs', () => {
  // Verified owner emails pass regardless of UID
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('any_uid', 'arvindrasolanki4915@gmail.com', true),
    true
  );
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('any_uid', 'arvindsolanki7746@gmail.com', true),
    true
  );
  // Provisioned password-auth owner UID passes ONLY with its bound email
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('yad72F0KCCUY0RFhbDlSAbo10In2', 'arvindsolanki7746@gmail.com', false),
    true
  );
  // Unknown / spoofed UID with unverified owner email MUST be rejected
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('attacker_uid_123', 'arvindsolanki7746@gmail.com', false),
    false
  );
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('attacker_uid_123', 'arvindrasolanki4915@gmail.com', false),
    false
  );
  // Provisioned UID with wrong email MUST be rejected
  assert.equal(
    isVerifiedBootstrapOwnerIdentity('yad72F0KCCUY0RFhbDlSAbo10In2', 'other@example.com', false),
    false
  );
});

function biffRecord(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, type, true);
  view.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

function biffLabel(row: number, col: number, text: string): Uint8Array {
  const chars = Buffer.from(text, 'latin1');
  const payload = new Uint8Array(9 + chars.length);
  const view = new DataView(payload.buffer);
  view.setUint16(0, row, true);
  view.setUint16(2, col, true);
  view.setUint16(4, 0, true); // xfIndex
  view.setUint16(6, chars.length, true);
  payload[8] = 0; // compressed 8-bit chars
  payload.set(chars, 9);
  return biffRecord(0x0204, payload);
}

function biffNumber(row: number, col: number, value: number): Uint8Array {
  const payload = new Uint8Array(14);
  const view = new DataView(payload.buffer);
  view.setUint16(0, row, true);
  view.setUint16(2, col, true);
  view.setUint16(4, 0, true);
  view.setFloat64(6, value, true);
  return biffRecord(0x0203, payload);
}

function buildSyntheticOle2Spreadsheet(options: {
  streamName?: string;
  sheetRows?: Array<Array<string | number>>;
} = {}): ArrayBuffer {
  const streamName = options.streamName ?? 'Workbook';
  const rows = options.sheetRows ?? [];

  const bofGlobalsPayload = new Uint8Array(16);
  new DataView(bofGlobalsPayload.buffer).setUint16(0, 0x0600, true);
  new DataView(bofGlobalsPayload.buffer).setUint16(2, 0x0005, true);
  const bofGlobals = biffRecord(0x0809, bofGlobalsPayload);

  const sheetNameBytes = Buffer.from('Inventory', 'latin1');
  const boundsheetPayload = new Uint8Array(8 + sheetNameBytes.length);
  boundsheetPayload[4] = 0; // visible
  boundsheetPayload[5] = 0; // worksheet
  boundsheetPayload[6] = sheetNameBytes.length;
  boundsheetPayload[7] = 0; // 8-bit chars
  boundsheetPayload.set(sheetNameBytes, 8);
  const boundsheetPlaceholder = biffRecord(0x0085, boundsheetPayload);
  const eofRecord = biffRecord(0x000a, new Uint8Array(0));

  const sheetAbsOffset =
    bofGlobals.length + boundsheetPlaceholder.length + eofRecord.length;
  new DataView(boundsheetPayload.buffer).setUint32(0, sheetAbsOffset, true);
  const boundsheetRecord = biffRecord(0x0085, boundsheetPayload);

  const bofSheetPayload = new Uint8Array(16);
  new DataView(bofSheetPayload.buffer).setUint16(0, 0x0600, true);
  new DataView(bofSheetPayload.buffer).setUint16(2, 0x0010, true);
  const bofSheet = biffRecord(0x0809, bofSheetPayload);

  const cellRecords: Uint8Array[] = [];
  rows.forEach((r, rowIdx) => {
    r.forEach((val, colIdx) => {
      if (typeof val === 'number') {
        cellRecords.push(biffNumber(rowIdx, colIdx, val));
      } else {
        cellRecords.push(biffLabel(rowIdx, colIdx, val));
      }
    });
  });

  const streamChunks = [
    bofGlobals,
    boundsheetRecord,
    eofRecord,
    bofSheet,
    ...cellRecords,
    eofRecord,
  ];
  const rawStreamLen = streamChunks.reduce((acc, c) => acc + c.length, 0);
  const paddedStreamLen = Math.max(4096, Math.ceil(rawStreamLen / 512) * 512);
  const streamBytes = new Uint8Array(paddedStreamLen);
  let cursor = 0;
  for (const chunk of streamChunks) {
    streamBytes.set(chunk, cursor);
    cursor += chunk.length;
  }

  const numStreamSectors = paddedStreamLen / 512;
  const totalSectors = 2 + numStreamSectors; // sector 0 FAT + sector 1 DIR + stream sectors
  const ole2 = new Uint8Array((1 + totalSectors) * 512);
  const view = new DataView(ole2.buffer);

  // Header (bytes 0..511)
  ole2.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 0x0003, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true); // 512-byte sector
  view.setUint16(32, 6, true); // 64-byte mini sector
  view.setUint32(44, 1, true); // 1 FAT sector
  view.setUint32(48, 1, true); // first Dir sector = 1
  view.setUint32(56, 4096, true);
  view.setUint32(60, 0xfffffffe, true);
  view.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) {
    view.setUint32(76 + i * 4, 0xffffffff, true);
  }
  view.setUint32(76, 0, true); // DIFAT[0] = FAT sector 0

  // Sector 0 (FAT) starts at byte 512
  const fatBase = 512;
  for (let i = 0; i < 128; i++) {
    view.setUint32(fatBase + i * 4, 0xffffffff, true);
  }
  view.setUint32(fatBase + 0 * 4, 0xfffffffd, true); // FATSECT
  view.setUint32(fatBase + 1 * 4, 0xfffffffe, true); // DIR end
  for (let s = 0; s < numStreamSectors; s++) {
    const sectorId = 2 + s;
    const nextSector = s + 1 < numStreamSectors ? sectorId + 1 : 0xfffffffe;
    view.setUint32(fatBase + sectorId * 4, nextSector, true);
  }

  // Sector 1 (Directory) starts at byte 1024
  const dirBase = 1024;
  const writeDirEntry = (
    index: number,
    name: string,
    objType: number,
    childDid: number,
    startSect: number,
    size: number
  ) => {
    const off = dirBase + index * 128;
    for (let i = 0; i < name.length; i++) {
      view.setUint16(off + i * 2, name.charCodeAt(i), true);
    }
    view.setUint16(off + 64, (name.length + 1) * 2, true);
    ole2[off + 66] = objType;
    ole2[off + 67] = 1; // black
    view.setUint32(off + 68, 0xffffffff, true);
    view.setUint32(off + 72, 0xffffffff, true);
    view.setUint32(off + 76, childDid >>> 0, true);
    view.setUint32(off + 116, startSect >>> 0, true);
    view.setUint32(off + 120, size, true);
  };
  writeDirEntry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
  writeDirEntry(1, streamName, 2, 0xffffffff, 2, paddedStreamLen);

  // Stream sectors start at byte 1536
  ole2.set(streamBytes, 1536);
  return ole2.buffer;
}

test('Item E & H + Req 2: Zero-CVE spreadsheetWorkbook imports .xls (BIFF8), multi-sheet .xlsx, and RFC 4180 CSV with formula/prototype/corruption safety', async () => {
  const xlsxBuf = await buildWorkbookArrayBuffer([
    {
      name: 'Parts Inventory',
      headers: ['Part Number', 'Description', 'Rack', 'Qty', 'Price'],
      rows: [
        {
          'Part Number': sanitizeSpreadsheetInputCell('571009770112'),
          Description: sanitizeSpreadsheetInputCell('Brake Pad Kit'),
          Rack: 'G2',
          Qty: 12.5,
          Price: 450,
        },
        {
          'Part Number': sanitizeSpreadsheetInputCell('=CMD|"/C calc"!A0'),
          Description: sanitizeSpreadsheetInputCell('Formula Test'),
          Rack: 'A1',
          Qty: 3,
          Price: 100,
        },
      ],
    },
    {
      name: 'Summary',
      headers: ['Metric', 'Value'],
      rows: [{ Metric: 'Total SKUs', Value: 2 }],
    },
  ]);

  assert.ok(xlsxBuf.byteLength > 500, 'Generated .xlsx workbook must be non-empty');
  // ZIP magic bytes PK\x03\x04
  const magic = new Uint8Array(xlsxBuf.slice(0, 4));
  assert.deepEqual(Array.from(magic), [0x50, 0x4b, 0x03, 0x04]);

  const parsedXlsx = await readSpreadsheetMatrixFromBuffer(xlsxBuf, 'inventory.xlsx');
  assert.equal(parsedXlsx[0][0], 'Part Number');
  assert.equal(parsedXlsx.length, 3); // header + 2 rows
  assert.equal(parsedXlsx[1][0], '571009770112');
  assert.equal(parsedXlsx[1][3], 12.5);
  // Formula starter must be stripped before writing/importing
  assert.equal(String(parsedXlsx[2][0]).startsWith('='), false);

  // RFC 4180 CSV with quoted comma, escaped quote, and __proto__ header safety
  const csvText = 'Part Number,Description,__proto__,Qty\n"P-001","Filter, ""Heavy Duty""",ignored,4.5\n';
  const csvBuf = new TextEncoder().encode(csvText).buffer;
  const parsedCsv = await readSpreadsheetMatrixFromBuffer(csvBuf, 'parts.csv');
  assert.equal(parsedCsv.length, 2);
  assert.equal(parsedCsv[1][0], 'P-001');
  assert.equal(parsedCsv[1][1], 'Filter, "Heavy Duty"');
  assert.equal(parsedCsv[1][3], '4.5');
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);

  // Real binary BIFF8 .xls (OLE2 compound file) end-to-end via readSpreadsheetMatrixFromBuffer & parseExcelFile
  const realXlsBuf = buildSyntheticOle2Spreadsheet({
    streamName: 'Workbook',
    sheetRows: [
      ['Part Number', 'Part Description', 'Rack Number', 'Current Balance', 'Minimum Stock', '__proto__'],
      ['=CMD|"/C calc"', 'Clutch Plate', 'b2', 7.5, 2, 'ignored'],
      ['+=HYPERLINK("http://evil")', 'Air Filter', 'A1', 12, 4, 'ignored'],
    ],
  });
  const parsedXls = await readSpreadsheetMatrixFromBuffer(realXlsBuf, 'legacy-stock.xls');
  assert.equal(parsedXls.length, 3);
  assert.equal(parsedXls[0][0], 'Part Number');
  assert.equal(parsedXls[1][3], 7.5);

  const xlsFile = new File([realXlsBuf], 'legacy-stock.xls', {
    type: 'application/vnd.ms-excel',
  });
  const importedRows = await parseExcelFile(xlsFile, 'en');
  assert.equal(importedRows.length, 2);
  assert.equal(importedRows[0].partNumber.startsWith('='), false);
  assert.equal(importedRows[0].partDescription, 'Clutch Plate');
  assert.equal(importedRows[0].rackCode, 'B2');
  assert.equal(importedRows[0].targetBalance, 7.5);
  assert.equal(importedRows[0].minStock, 2);
  assert.equal(importedRows[1].partNumber.startsWith('+'), false);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);

  // Non-.xls OLE2 document (e.g., Word .doc) and corrupted .xls header must reject cleanly
  const fakeDocOle2 = buildSyntheticOle2Spreadsheet({ streamName: 'WordDocument', sheetRows: [] });
  await assert.rejects(
    () => readSpreadsheetMatrixFromBuffer(fakeDocOle2, 'not-an-excel.xls'),
    /Invalid \.xls file/i
  );
  const truncatedOle2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).buffer;
  await assert.rejects(
    () => readSpreadsheetMatrixFromBuffer(truncatedOle2, 'broken.xls'),
    /Invalid \.xls file|Could not parse \.xls/i
  );
  await assert.rejects(
    () => readSpreadsheetMatrixFromBuffer(new ArrayBuffer(0), 'empty.xls'),
    /empty/i
  );

  // Direct formula sanitizer & prototype pollution key detection
  assert.equal(sanitizeSpreadsheetInputCell('=SUM(A1:A5)'), 'SUM(A1:A5)');
  assert.equal(sanitizeSpreadsheetInputCell('+=CMD'), 'CMD');
  assert.equal(sanitizeSpreadsheetInputCell('-=1+1'), '1+1');
  assert.equal(sanitizeSpreadsheetInputCell('@cmd'), 'cmd');
  assert.equal(hasDangerousPrototypeKeys(JSON.parse('{"__proto__":{"polluted":true}}')), true);
});

test('Item F: Company Profile strips internal placeholders, validates logo MIME/size, and isolates stores cleanly', () => {
  assert.equal(sanitizeCompanyName('RackStock Store'), '');
  assert.equal(sanitizeCompanyName('RackStock Main Store'), '');
  assert.equal(sanitizeCompanyName('Solanki Commercial Motors'), 'Solanki Commercial Motors');

  assert.equal(sanitizeCompanyAddress('Primary Owner Warehouse'), '');
  assert.equal(sanitizeCompanyAddress('AB Road, Indore'), 'AB Road, Indore');

  assert.equal(sanitizeCompanyLogoDataUrl('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(sanitizeCompanyLogoDataUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(sanitizeCompanyLogoDataUrl('javascript:alert(1)'), '');

  const storeASettings: WorkspaceSettings = {
    id: 'org_a',
    workspaceId: 'org_a',
    organizationId: 'org_a',
    organizationName: 'Alpha Motors',
    warehouseCode: 'WH-A',
    defaultMinStock: 5,
    lowStockAlertPercent: 20,
    companyName: 'Alpha Tata Workshop',
    companyAddress: 'Indore',
    companyPhone: '9999999991',
    companyGstin: '23AAAAA0000A1Z5',
    companyProfileUpdatedAt: '2026-12-12T08:00:00.000Z',
    updatedBy: 'admin_a',
    createdAt: null,
    updatedAt: null,
  };
  const storeBSettings: WorkspaceSettings = {
    ...storeASettings,
    id: 'org_b',
    workspaceId: 'org_b',
    organizationId: 'org_b',
    organizationName: 'Beta Spares',
    companyName: 'Beta Commercial Garage',
    companyAddress: 'Bhopal',
    companyPhone: '9999999992',
    companyGstin: '23BBBBB0000B1Z5',
  };

  const resolvedA = resolveEffectiveCompanyProfile(null, storeASettings, null);
  const resolvedB = resolveEffectiveCompanyProfile(null, storeBSettings, null);
  assert.equal(resolvedA.companyName, 'Alpha Tata Workshop');
  assert.equal(resolvedB.companyName, 'Beta Commercial Garage');
  assert.notEqual(resolvedA.gstin, resolvedB.gstin);
});

test('Item H: Legacy unsigned v2.0 backup remains readable with checksumVerified=false while signed backups enforce integrity', async () => {
  const unsignedBackup = {
    app: 'RackStock',
    version: '2.0',
    exportedAt: '2026-12-12T06:00:00.000Z',
    exportedBy: 'Admin',
    organizationId: 'org_test_1',
    counts: { parts: 0, racks: 0, stockBalances: 0, movements: 0 },
    parts: [],
    racks: [],
    stockBalances: [],
    movements: [],
    settings: null,
  };
  const parsedUnsigned = await validateAndParseBackupJson(JSON.stringify(unsignedBackup));
  assert.equal(parsedUnsigned.checksumVerified, false);
  assert.equal(parsedUnsigned.snapshot.organizationId, 'org_test_1');
});

test('RS-05: User deletion confirmation copy in EN and HI honestly discloses Firestore-only removal vs Firebase Auth', () => {
  const translationsSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/i18n/translations.ts'),
    'utf8'
  );
  const matches = translationsSource.match(/confirmDeleteUserBody:\s*'[^']*'/g) ?? [];
  assert.equal(matches.length, 2, 'Expected both EN and HI confirmDeleteUserBody entries');
  for (const entry of matches) {
    assert.match(entry, /Firebase Auth/i);
    assert.match(entry, /Firebase Console|Admin SDK/i);
  }
});

test('RS-21: NotificationCenter never auto-requests permission on mount and guards Notification API safely', () => {
  const notifSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/NotificationCenter.tsx'),
    'utf8'
  );
  // Must check 'Notification' in window before reading/calling Notification
  assert.match(notifSource, /'Notification'\s+in\s+window/);
  // Must guard against firing browser notifications on initial mount via initialized ref
  assert.match(notifSource, /if\s*\(!prev\.initialized\)/);
  // Notification.requestPermission() must only appear inside explicit user click handler, not useEffect
  const useEffectBlock = notifSource.slice(notifSource.indexOf('useEffect('));
  assert.equal(useEffectBlock.includes('requestPermission'), false);
  assert.match(notifSource, /handleEnableBrowserAlerts[\s\S]*?Notification\.requestPermission\(\)/);
});

test('RS-01, RS-08, RS-15, RS-19, RS-23: PROPOSED_firestore.rules preserves every security invariant and zero broad wildcards', () => {
  const proposed = fs.readFileSync(path.resolve(process.cwd(), 'PROPOSED_firestore.rules'), 'utf8');
  assert.match(proposed, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(proposed, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(proposed, /request\.auth\.uid\s*==\s*'yad72F0KCCUY0RFhbDlSAbo10In2'/);
  assert.match(proposed, /function isValidEstimateItem\(item\)/);
  assert.match(proposed, /function isValidEstimate\(data\)/);
  assert.match(proposed, /function isValidLubricantDrum\(data\)/);
  assert.match(proposed, /match \/estimateCounters\/\{counterId\}/);
  assert.match(proposed, /item\.keys\(\)\.hasOnly\(/);
  assert.match(proposed, /companyLogoDataUrl/);
  assert.match(proposed, /hasAuthorizedSupportAccess/);
  const pkgJson = fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8');
  assert.equal(pkgJson.includes('"xlsx"'), false);
  const pkgLock = fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8');
  assert.equal(pkgLock.includes('"node_modules/xlsx"'), false);
});


