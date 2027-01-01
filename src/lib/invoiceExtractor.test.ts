import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseInvoiceDataUrl,
  sanitizeExtractedInvoice,
} from '../api/invoiceExtractor.mjs';
import { buildGrnItemsFromExtraction } from './invoiceExtractionHelpers.ts';
import {
  extractItemsFromPositionedPdfRows,
  looksLikeHsnCode,
  normalizeInvoiceDateString,
  parseInvoiceOcrText,
} from './invoiceOcrParser.ts';
import type { Part, Rack, StockBalance } from '../types/rackstock.ts';

test('parseInvoiceDataUrl accepts image and PDF base64 data URLs and rejects invalid ones', () => {
  const img = parseInvoiceDataUrl('data:image/jpg;base64,aGVsbG8=');
  assert.equal(img.mimeType, 'image/jpeg');
  assert.equal(img.isPdf, false);
  assert.equal(img.base64Data, 'aGVsbG8=');

  const pdf = parseInvoiceDataUrl('data:application/pdf;base64,JVBERi0xLjQK');
  assert.equal(pdf.mimeType, 'application/pdf');
  assert.equal(pdf.isPdf, true);

  assert.throws(() => parseInvoiceDataUrl('https://example.com/a.jpg'));
  assert.throws(() => parseInvoiceDataUrl('data:text/plain;base64,AAAA'));
  assert.throws(() => parseInvoiceDataUrl('data:image/png,notbase64'));
});

test('sanitizeExtractedInvoice normalizes Indian DD/MM/YYYY dates and filters invalid rows', () => {
  const cleaned = sanitizeExtractedInvoice({
    supplierName: '  Bharat\nAuto   Spares ',
    billNumber: 'INV/2026/099',
    billDate: '19/12/2026',
    poNumber: 'PO-44',
    orderNumber: 'ORD-88',
    items: [
      {
        partNumber: ' 252518130101 ',
        description: 'Oil Filter',
        quantity: 3.5,
        unit: 'nos',
        unitRate: 420.567,
      },
      {
        partNumber: '',
        description: '',
        quantity: 2,
        unit: 'PCS',
        unitRate: 100,
      },
      {
        partNumber: 'NEW-PART-1',
        description: '',
        quantity: -4,
        unit: '',
        unitRate: 0,
      },
    ],
  });

  assert.equal(cleaned.supplierName, 'Bharat Auto Spares');
  assert.equal(cleaned.billNumber, 'INV/2026/099');
  assert.equal(cleaned.billDate, '2026-12-19');
  assert.equal(cleaned.poNumber, 'PO-44');
  assert.equal(cleaned.orderNumber, 'ORD-88');
  assert.equal(cleaned.items.length, 2);
  assert.equal(cleaned.items[0].partNumber, '252518130101');
  assert.equal(cleaned.items[0].unit, 'NOS');
  assert.equal(cleaned.items[0].unitRate, 420.57);
  assert.equal(cleaned.items[1].description, 'NEW-PART-1');
  assert.equal(cleaned.items[1].quantity, 1);
  assert.equal(cleaned.items[1].unit, 'PCS');
  assert.equal(cleaned.items[1].unitRate, undefined);
});

test('buildGrnItemsFromExtraction matches existing catalog parts and flags unknown rows for edit', () => {
  const parts: Part[] = [
    {
      id: 'p_filter',
      workspaceId: 'w1',
      partNumber: 'OF-100',
      description: 'OIL FILTER ELEMENT',
      barcode: '',
      category: 'Filters',
      unit: 'NOS',
      partMinStock: 2,
      unitPrice: 350,
      alternatePartNos: ['ALT-OF-100'],
      createdBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
  ];
  const racks: Rack[] = [
    {
      id: 'r_a1',
      workspaceId: 'w1',
      code: 'A1',
      name: 'Rack A1',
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
      partId: 'p_filter',
      partNumber: 'OF-100',
      partDescription: 'OIL FILTER ELEMENT',
      barcode: '',
      rackId: 'r_a1',
      rackCode: 'A1',
      totalIn: 10,
      totalOut: 2,
      currentBalance: 8,
      rackMinStock: 1,
      updatedBy: 'u1',
      createdAt: null,
      updatedAt: null,
    },
  ];

  const result = buildGrnItemsFromExtraction(
    [
      {
        partNumber: 'alt-of-100',
        description: 'OCR Oil Fltr',
        quantity: 4,
        unit: 'PCS',
        unitRate: 300,
      },
      {
        partNumber: 'TYPO-999',
        description: 'Brake Shoe Set',
        quantity: 2,
        unit: 'SET',
        unitRate: 500,
      },
    ],
    parts,
    balances,
    racks,
    'test'
  );

  assert.equal(result.matchedCount, 1);
  assert.equal(result.unmatchedCount, 1);

  assert.equal(result.rows[0].isNewPart, false);
  assert.equal(result.rows[0].partId, 'p_filter');
  assert.equal(result.rows[0].partNumber, 'OF-100');
  assert.equal(result.rows[0].description, 'OIL FILTER ELEMENT');
  assert.equal(result.rows[0].rackCode, 'A1');
  assert.equal(result.rows[0].unitRate, 300);
  assert.equal(result.rows[0].lineTotal, 1200);

  assert.equal(result.rows[1].isNewPart, true);
  assert.equal(result.rows[1].partId, undefined);
  assert.equal(result.rows[1].partNumber, 'TYPO-999');
  assert.equal(result.rows[1].description, 'Brake Shoe Set');
  assert.equal(result.rows[1].rackCode, 'A1');
  assert.equal(result.rows[1].lineTotal, 1000);
});

test('normalizeInvoiceDateString handles DD/MM/YYYY, DD-MMM-YYYY, and ISO formats', () => {
  assert.equal(normalizeInvoiceDateString('19/12/2026'), '2026-12-19');
  assert.equal(normalizeInvoiceDateString('01-Jan-2027'), '2027-01-01');
  assert.equal(normalizeInvoiceDateString('5.3.26'), '2026-03-05');
  assert.equal(normalizeInvoiceDateString('2026-12-29'), '2026-12-29');
  assert.equal(normalizeInvoiceDateString('invalid text'), '');
});

test('looksLikeHsnCode detects HSN/SAC codes without falsely rejecting OEM part codes', () => {
  assert.equal(looksLikeHsnCode('8708'), true);
  assert.equal(looksLikeHsnCode('842123'), true);
  assert.equal(looksLikeHsnCode('87089900'), true);
  assert.equal(looksLikeHsnCode('252518130101'), false);
  assert.equal(looksLikeHsnCode('OF-100'), false);
});

test('parseInvoiceOcrText extracts supplier, invoice no., date, PO, order no., and catalog + new parts', () => {
  const sampleInvoice = `
    TAX INVOICE
    ORIGINAL FOR RECIPIENT
    Shree Ram Auto Spares Pvt. Ltd.
    GSTIN: 24ABCDE1234F1Z5
    Invoice No: INV-2027-045
    Invoice Date: 01-Jan-2027
    PO No: PO-9001
    Buyer's Order No: ORD-7788
    Part No Description HSN/SAC Qty Rate Amount
    1. 252518130101 OIL FILTER ELEMENT 8421 4 NOS 350.00 1400.00
    2. BRK-442 FRONT BRAKE PAD 8708 2 SET 620.00 1240.00
    Total Amount 2640.00
  `;

  const parsed = parseInvoiceOcrText(sampleInvoice, [
    {
      partNumber: '252518130101',
      description: 'OIL FILTER ELEMENT',
      unit: 'NOS',
      unitPrice: 340,
    },
  ]);

  assert.equal(parsed.supplierName, 'Shree Ram Auto Spares Pvt. Ltd.');
  assert.equal(parsed.billNumber, 'INV-2027-045');
  assert.equal(parsed.billDate, '2027-01-01');
  assert.equal(parsed.poNumber, 'PO-9001');
  assert.equal(parsed.orderNumber, 'ORD-7788');
  assert.equal(parsed.items.length, 2);

  assert.equal(parsed.items[0].partNumber, '252518130101');
  assert.equal(parsed.items[0].quantity, 4);
  assert.equal(parsed.items[0].unit, 'NOS');
  assert.equal(parsed.items[0].unitRate, 350);

  assert.equal(parsed.items[1].partNumber, 'BRK-442');
  assert.equal(parsed.items[1].quantity, 2);
  assert.equal(parsed.items[1].unit, 'SET');
  assert.equal(parsed.items[1].unitRate, 620);
});

test('parseInvoiceOcrText extracts exact fields from Tata Motors DMS tax invoice + gate pass layout', () => {
  const dmsInvoice = `
    TAX INVOICE
    Issued under GST Invoice Rules Original :For Recipient
    Duplicate :For Supplier
    IRN: 55c3b762f657b6ba5f0731b01be59c5049acfd9ebe7715e28a0be31af8248eb3
    Customer Name : 2089603-Sv&Pa-Thikri-LtaMtr Invoice No : IINDIN2627007308
    Place of Supply : Madhya Pradesh Invoice Date : 01/01/2027
    Customer GSTIN : 23AAKFL1333P1Z6 Job Card/Sales Order No : CPOTC-IndMot-IN-2627-000540
    Job Card/Sales Order Date : 01/01/2027
    Service Request Type : CPOTC
    Tender Number : Customer P.O. No : CPPUR-LtaMtr-AA1-2627-001098
    HSN/SAC Part/Job Particulars Type UoM Float Qty Rate Total Amt
    1 8708.99.00 271526200182 PLANET CARRIER ASSY BS6-PH2 AC Paid N 1 27,924.00 27,924.00 0.00 1,116.96 4 22,717.84 9 2,044.60 9 2,044.60 26,807.04
    2 8708.40.00 271526204632 ENGAGING GEAR RANGE 63T/45T G1150 Paid N 1 4,413.00 4,413.00 0.00 441.30 10 3,365.84 9 302.93 9 302.93 3,971.70
    Grand Total : 30,779.00
    For 2089354-Sv&Pa-Indore-IndMot
    * GATE PASS *
    Customer Name : 2089603-Sv&Pa-Thikri-LtaMtr Invoice Ref. : IINDIN2627007308 Dated 01/01/2027
    Account Name : 2089354-Sv&Pa-Indore-IndMot Invoice Amount : Rs.30,779.00
    Job Card / Order ref : CPOTC-IndMot-IN-2627-000540 Dated 01/01/2027
  `;

  const parsed = parseInvoiceOcrText(dmsInvoice, []);
  assert.equal(parsed.supplierName, '2089354-Sv&Pa-Indore-IndMot');
  assert.equal(parsed.billNumber, 'IINDIN2627007308');
  assert.equal(parsed.billDate, '2027-01-01');
  assert.equal(parsed.poNumber, 'CPPUR-LtaMtr-AA1-2627-001098');
  assert.equal(parsed.orderNumber, 'CPOTC-IndMot-IN-2627-000540');
  assert.equal(parsed.items.length, 2);

  assert.equal(parsed.items[0].partNumber, '271526200182');
  assert.equal(parsed.items[0].description, 'PLANET CARRIER ASSY BS6-PH2 AC');
  assert.equal(parsed.items[0].quantity, 1);
  assert.equal(parsed.items[0].unitRate, 27924);

  assert.equal(parsed.items[1].partNumber, '271526204632');
  assert.equal(parsed.items[1].description, 'ENGAGING GEAR RANGE 63T/45T G1150');
  assert.equal(parsed.items[1].quantity, 1);
  assert.equal(parsed.items[1].unitRate, 4413);
});

test('extractItemsFromPositionedPdfRows reads Part#, Particulars, Qty, Rate accurately including 10-digit part numbers and ignores tax Rate%', () => {
  const rows = [
    {
      y: 500,
      items: [
        { x: 18, y: 500, w: 20, str: 'S.No' },
        { x: 45, y: 500, w: 30, str: 'HSN/SAC' },
        { x: 90, y: 500, w: 28, str: 'Part#' },
        { x: 160, y: 500, w: 45, str: 'Particulars' },
        { x: 280, y: 500, w: 18, str: 'Qty' },
        { x: 320, y: 500, w: 20, str: 'Rate' },
        { x: 380, y: 500, w: 20, str: 'Disc' },
        { x: 440, y: 500, w: 20, str: 'Rate' }, // CGST Rate % (must be ignored!)
        { x: 495, y: 500, w: 20, str: 'Rate' }, // SGST Rate % (must be ignored!)
      ],
    },
    {
      y: 480,
      items: [
        { x: 20, y: 480, w: 6, str: '1' },
        { x: 44, y: 480, w: 36, str: '8708.99.00' },
        { x: 86, y: 480, w: 45, str: '2715262001' }, // 10-digit OEM part number
        { x: 155, y: 480, w: 70, str: 'PLANET CARRIER ASSY' },
        { x: 285, y: 480, w: 8, str: '2' },
        { x: 315, y: 480, w: 35, str: '27,924.00' },
        { x: 385, y: 480, w: 8, str: '4' },
        { x: 445, y: 480, w: 6, str: '9' },
        { x: 500, y: 480, w: 6, str: '9' },
      ],
    },
    {
      y: 470,
      items: [
        { x: 155, y: 470, w: 40, str: 'BS6-PH2 AC' }, // Wrapped description line
      ],
    },
    {
      y: 450,
      items: [
        { x: 20, y: 450, w: 6, str: 'Grand Total :' },
        { x: 315, y: 450, w: 35, str: '55,848.00' },
      ],
    },
  ];

  const items = extractItemsFromPositionedPdfRows([rows], []);
  assert.equal(items.length, 1);
  assert.equal(items[0].partNumber, '2715262001');
  assert.equal(items[0].description, 'PLANET CARRIER ASSY BS6-PH2 AC');
  assert.equal(items[0].quantity, 2);
  assert.equal(items[0].unitRate, 27924);
});

test('parseInvoiceOcrText reads supplier directly above Authorized Signature even without For prefix', () => {
  const sample = `
    TAX INVOICE
    Invoice No: INV-8899
    Invoice Date: 02/01/2027
    Part# Particulars Qty Rate
    1 2715262001 CLUTCH PLATE 2 1450.00
    Total 2900.00
    Indore Diesel & Auto Parts
    Authorized Signature
  `;
  const parsed = parseInvoiceOcrText(sample, []);
  assert.equal(parsed.supplierName, 'Indore Diesel & Auto Parts');
  assert.equal(parsed.billNumber, 'INV-8899');
  assert.equal(parsed.billDate, '2027-01-02');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].partNumber, '2715262001');
  assert.equal(parsed.items[0].quantity, 2);
  assert.equal(parsed.items[0].unitRate, 1450);
});
