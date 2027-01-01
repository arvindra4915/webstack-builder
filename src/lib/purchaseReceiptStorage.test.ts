import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGrnPrintableHtml,
  buildGrnReferenceNote,
  findExactPartForGrn,
  generateGrnNumber,
  getReceiptAttachments,
  resolveGrnPartAutofill,
  validateGrnItems,
} from './purchaseReceiptStorage.ts';
import type { PurchaseReceiptItem, PurchaseReceiptRecord } from './purchaseReceiptStorage.ts';
import type { Part, Rack, StockBalance } from '../types/rackstock.ts';

test('generateGrnNumber increments sequence per IST date', () => {
  const first = generateGrnNumber([], '2026-12-29');
  assert.equal(first, 'GRN-20261229-0001');

  const next = generateGrnNumber(
    [
      { grnNumber: 'GRN-20261229-0001' },
      { grnNumber: 'GRN-20261229-0007' },
      { grnNumber: 'GRN-20261228-0099' },
    ],
    '2026-12-29'
  );
  assert.equal(next, 'GRN-20261229-0008');
});

test('buildGrnReferenceNote combines GRN, Bill, PO, Order, and supplier safely', () => {
  const note = buildGrnReferenceNote({
    grnNumber: 'GRN-20261229-0001',
    billNumber: 'INV-42',
    poNumber: 'PO-2026-0003',
    supplierName: 'Global Spares Ltd',
  });
  assert.equal(note, 'GRN-20261229-0001 · Bill #INV-42 · PO PO-2026-0003 · Global Spares Ltd');

  const noteWithOrder = buildGrnReferenceNote({
    grnNumber: 'GRN-20261229-0001',
    billNumber: 'INV-42',
    poNumber: 'PO-2026-0003',
    orderNumber: 'ORD-7788',
    supplierName: 'Global Spares Ltd',
  });
  assert.equal(
    noteWithOrder,
    'GRN-20261229-0001 · Bill #INV-42 · PO PO-2026-0003 · Order ORD-7788 · Global Spares Ltd'
  );
});

test('validateGrnItems enforces rack, new-part description, and calculates decimal totals', () => {
  const base: PurchaseReceiptItem = {
    id: '1',
    isNewPart: false,
    partId: 'p1',
    partNumber: 'abc-123',
    description: 'Oil Seal',
    unit: 'PCS',
    rackCode: 'a1',
    receivedQty: 2.5,
    unitRate: 120.4,
    lineTotal: 0,
  };

  const valid = validateGrnItems([base]);
  assert.equal(valid.error, null);
  assert.equal(valid.validItems.length, 1);
  assert.equal(valid.validItems[0].partNumber, 'ABC-123');
  assert.equal(valid.validItems[0].rackCode, 'A1');
  assert.equal(valid.validItems[0].lineTotal, 301);

  const missingRack = validateGrnItems([{ ...base, rackCode: '  ' }]);
  assert.match(missingRack.error ?? '', /rack/i);

  const missingNewDesc = validateGrnItems([
    { ...base, isNewPart: true, description: '' },
  ]);
  assert.match(missingNewDesc.error ?? '', /description/i);

  const allZero = validateGrnItems([{ ...base, receivedQty: 0 }]);
  assert.match(allZero.error ?? '', /greater than 0/i);
});

test('buildGrnPrintableHtml escapes user-supplied HTML strings', () => {
  const receipt: PurchaseReceiptRecord = {
    id: 'grn1',
    organizationId: 'org1',
    grnNumber: 'GRN-20261229-0001',
    poNumber: 'PO-1',
    supplierName: '<script>alert(1)</script>',
    billNumber: 'INV"99',
    billDate: '2026-12-29',
    receivedDate: '2026-12-29',
    notes: '<b>Note</b>',
    totalItems: 1,
    totalQty: 2,
    totalAmount: 200,
    items: [
      {
        id: 'r1',
        isNewPart: false,
        partNumber: 'PN<1>',
        description: 'Bolt & Nut',
        unit: 'PCS',
        rackCode: 'A1',
        receivedQty: 2,
        unitRate: 100,
        lineTotal: 200,
      },
    ],
    receivedBy: 'Admin',
    createdAtIso: '2026-12-29T00:00:00.000Z',
  };

  const html = buildGrnPrintableHtml(receipt, {
    companyName: 'Acme <Parts>',
    logoDataUrl: '',
    address: 'Main Road',
    phone: '9999999999',
    gstin: '',
    termsAndConditions: '',
    updatedAt: null,
  });
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Acme &lt;Parts&gt;'));
  assert.ok(html.includes('Bolt &amp; Nut'));
});

test('findExactPartForGrn and resolveGrnPartAutofill fill description and best active rack from part no, barcode, or alt code', () => {
  const parts: Part[] = [
    {
      id: 'p1',
      workspaceId: 'w1',
      partNumber: '252518130101',
      description: 'OIL FILTER ELEMENT',
      barcode: '8901234567890',
      category: 'Filters',
      unit: 'NOS',
      partMinStock: 2,
      unitPrice: 450,
      replacesPartNo: 'OLD-2525',
      alternatePartNos: ['ALT-999'],
      createdBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
  ];
  const racks: Rack[] = [
    {
      id: 'r_inactive',
      workspaceId: 'w1',
      code: 'Z9',
      name: 'Old Rack',
      zone: '',
      notes: '',
      active: false,
      createdBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'r_b2',
      workspaceId: 'w1',
      code: 'B2',
      name: 'Main Rack',
      zone: '',
      notes: '',
      active: true,
      createdBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
  ];
  const balances: StockBalance[] = [
    {
      id: 'b1',
      workspaceId: 'w1',
      partId: 'p1',
      partNumber: '252518130101',
      partDescription: 'OIL FILTER ELEMENT',
      barcode: '8901234567890',
      rackId: 'r_inactive',
      rackCode: 'Z9',
      totalIn: 100,
      totalOut: 0,
      currentBalance: 100,
      rackMinStock: 0,
      updatedBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'b2',
      workspaceId: 'w1',
      partId: 'p1',
      partNumber: '252518130101',
      partDescription: 'OIL FILTER ELEMENT',
      barcode: '8901234567890',
      rackId: 'r_b2',
      rackCode: 'B2',
      totalIn: 5,
      totalOut: 0,
      currentBalance: 5,
      rackMinStock: 0,
      updatedBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
  ];

  assert.equal(findExactPartForGrn('252518130101', parts)?.id, 'p1');
  assert.equal(findExactPartForGrn('8901234567890', parts)?.id, 'p1');
  assert.equal(findExactPartForGrn('alt-999', parts)?.id, 'p1');
  assert.equal(findExactPartForGrn('old-2525', parts)?.id, 'p1');
  assert.equal(findExactPartForGrn('UNKNOWN-1', parts), null);

  const autofill = resolveGrnPartAutofill('alt-999', parts, balances, racks);
  assert.ok(autofill);
  assert.equal(autofill.description, 'OIL FILTER ELEMENT');
  assert.equal(autofill.rackId, 'r_b2');
  assert.equal(autofill.rackCode, 'B2');
  assert.equal(autofill.unit, 'NOS');
  assert.equal(autofill.unitPrice, 450);

  // Unknown part returns null
  assert.equal(resolveGrnPartAutofill('UNKNOWN-1', parts, balances, racks), null);
});

test('getReceiptAttachments supports multiple bills and legacy single-bill fallback', () => {
  assert.deepEqual(getReceiptAttachments({}), []);

  const legacy = getReceiptAttachments({
    billDataUrl: 'data:application/pdf;base64,AAAA',
    billFileName: 'inv1.pdf',
    billFileType: 'pdf',
  });
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].fileName, 'inv1.pdf');
  assert.equal(legacy[0].fileType, 'pdf');

  const multi = getReceiptAttachments({
    billAttachments: [
      { id: 'b1', fileName: 'page1.jpg', fileType: 'image', dataUrl: 'data:image/jpeg;base64,AA' },
      { id: 'b2', fileName: 'page2.jpg', fileType: 'image', dataUrl: 'data:image/jpeg;base64,BB' },
      { id: 'b3', fileName: 'invoice.pdf', fileType: 'pdf', dataUrl: 'data:application/pdf;base64,CC' },
    ],
    billDataUrl: 'data:image/jpeg;base64,AA',
  });
  assert.equal(multi.length, 3);
  assert.equal(multi[2].fileName, 'invoice.pdf');
});

