import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGrnPrintableHtml,
  buildGrnReferenceNote,
  generateGrnNumber,
  validateGrnItems,
} from './purchaseReceiptStorage.ts';
import type { PurchaseReceiptItem, PurchaseReceiptRecord } from './purchaseReceiptStorage.ts';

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

test('buildGrnReferenceNote combines GRN, Bill, PO, and supplier safely', () => {
  const note = buildGrnReferenceNote({
    grnNumber: 'GRN-20261229-0001',
    billNumber: 'INV-42',
    poNumber: 'PO-2026-0003',
    supplierName: 'Global Spares Ltd',
  });
  assert.equal(note, 'GRN-20261229-0001 · Bill #INV-42 · PO PO-2026-0003 · Global Spares Ltd');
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
