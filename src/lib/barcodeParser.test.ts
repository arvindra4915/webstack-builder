import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractCleanPartAndDesc,
  isUnmappedTataDeliveryCode,
  looksLikeStructuredBarcode,
  lookupMasterPartDescription,
  parseTataBarcode,
  selectBestBarcodeCandidate,
} from './barcodeParser.ts';

test('extracts ONLY partNumber and description from full Tata # barcode', () => {
  const result = parseTataBarcode(
    '571009770112#FUEL FILTER ASSY BS6#1250.00#5#RACK-A1#JC-9988'
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '571009770112');
    assert.equal(result.description, 'FUEL FILTER ASSY BS6');
    assert.deepEqual(Object.keys(result).sort(), ['description', 'ok', 'partNumber', 'raw']);
  }
});

test('extracts partNumber and description from 2-segment Tata # barcode', () => {
  const result = parseTataBarcode('571009770112#FUEL FILTER ASSY BS6');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '571009770112');
    assert.equal(result.description, 'FUEL FILTER ASSY BS6');
  }
});

test('normalizes extra whitespace and lowercase part number while preserving description', () => {
  const result = parseTataBarcode('  571009770112a  #  FUEL   FILTER  ASSY BS6  #99  ');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '571009770112A');
    assert.equal(result.description, 'FUEL FILTER ASSY BS6');
  }
});

test('handles optional leading # prefix when fields 1 and 2 contain part number and description', () => {
  const result = parseTataBarcode('#571009770112#FUEL FILTER ASSY BS6#1250');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '571009770112');
    assert.equal(result.description, 'FUEL FILTER ASSY BS6');
  }
});

test('accepts any standard 1D/2D barcode immediately by default (EAN, Code128, QR, DataMatrix)', () => {
  const ean = parseTataBarcode('8901234567890');
  assert.equal(ean.ok, true);
  if (ean.ok) {
    assert.equal(ean.partNumber, '8901234567890');
    assert.equal(ean.description, '');
  }

  const plainPart = parseTataBarcode('571009770112');
  assert.equal(plainPart.ok, true);
  if (plainPart.ok) {
    assert.equal(plainPart.partNumber, '571009770112');
    assert.equal(plainPart.description, '');
  }

  const multilineQr = parseTataBarcode('571009770112\nFUEL FILTER ASSY BS6\n1250');
  assert.equal(multilineQr.ok, true);
  if (multilineQr.ok) {
    assert.equal(multilineQr.partNumber, '571009770112');
    assert.equal(multilineQr.description, 'FUEL FILTER ASSY BS6');
  }
});

test('accepts Tata # barcode with numeric-only second segment by returning partNumber only', () => {
  const result = parseTataBarcode('571009770112#1250');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '571009770112');
    assert.equal(result.description, '');
  }
});

test('rejects empty, whitespace-only, or punctuation-only barcodes', () => {
  assert.equal(parseTataBarcode('').ok, false);
  assert.equal(parseTataBarcode('    ').ok, false);
  assert.equal(parseTataBarcode('###').ok, false);
  assert.equal(parseTataBarcode('---').ok, false);
});

test('strict requireDescription mode rejects missing # or numeric-only description', () => {
  assert.equal(parseTataBarcode('571009770112', { requireDescription: true }).ok, false);
  assert.equal(parseTataBarcode('571009770112#1250', { requireDescription: true }).ok, false);
  assert.equal(parseTataBarcode('571009770112#', { requireDescription: true }).ok, false);
});

test('extracts partNumber from index 0 and description from index 1 from multi-segment Tata barcode with trailing delivery/CC fields', () => {
  const result = parseTataBarcode(
    '570909120180#WATER SENSOR ASSEMBLY BS6 - PH2#913.00#1#07/2026#8126397633#208726'
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '570909120180');
    assert.equal(result.description, 'WATER SENSOR ASSEMBLY BS6 - PH2');
  }
});

test('maps delivery code 8126397633 correctly to water sensor part number and description', () => {
  const result = parseTataBarcode('8126397633');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.partNumber, '570909120180');
    assert.equal(result.description, 'WATER SENSOR ASSEMBLY BS6 - PH2');
  }
});

test('identifies unmapped 10-digit Tata SAP delivery codes and ranks # QR code ahead of 1D delivery barcode in same frame', () => {
  assert.equal(isUnmappedTataDeliveryCode('8126041650'), true);
  assert.equal(isUnmappedTataDeliveryCode('8126397633'), false);
  assert.equal(isUnmappedTataDeliveryCode('571009770112'), false);
  assert.equal(isUnmappedTataDeliveryCode('8901234567890'), false);

  // Even if the 1D delivery barcode appears FIRST in detections, the # Tata QR wins cleanly
  const multi = selectBestBarcodeCandidate([
    '8126041650',
    '252509120239#FUEL FILTER ASSY BS4#845.00#1#09/2026#8126041650#208726',
  ]);
  assert.ok(multi.best);
  assert.equal(multi.best.rank, 4);
  assert.equal(multi.best.parsed.partNumber, '252509120239');
  assert.equal(multi.best.parsed.description, 'FUEL FILTER ASSY BS4');

  // Standalone unmapped 10-digit Tata delivery barcode gets rank 1 (held back from overwriting Part No)
  const deliveryOnly = selectBestBarcodeCandidate(['8126041650']);
  assert.ok(deliveryOnly.best);
  assert.equal(deliveryOnly.best.rank, 1);

  // Standard 1D part/EAN barcode gets rank 2
  const standard1d = selectBestBarcodeCandidate(['8901234567890']);
  assert.ok(standard1d.best);
  assert.equal(standard1d.best.rank, 2);
});

test('extracts #7 part number and #8 description from extended Tata # barcodes (both 0-based and 1-based)', () => {
  // 0-based / leading-# format: index 7 = Part No, index 8 = Description
  const zeroBased = parseTataBarcode(
    '#8126041650#208726#07/2026#1#PCS#913.00#252509120239#FUEL FILTER ASSY BS4'
  );
  assert.equal(zeroBased.ok, true);
  if (zeroBased.ok) {
    assert.equal(zeroBased.partNumber, '252509120239');
    assert.equal(zeroBased.description, 'FUEL FILTER ASSY BS4');
  }

  // 9+ segments without leading #: index 7 = Part No, index 8 = Description
  const ninePlus = parseTataBarcode(
    '01#8126041650#208726#07/2026#1#PCS#913.00#252509120239#FUEL FILTER ASSY BS4#EXTRA'
  );
  assert.equal(ninePlus.ok, true);
  if (ninePlus.ok) {
    assert.equal(ninePlus.partNumber, '252509120239');
    assert.equal(ninePlus.description, 'FUEL FILTER ASSY BS4');
  }

  // 1-based format (8+ segments): segment 6 (#7) = Part No, segment 7 (#8) = Description
  const oneBased = parseTataBarcode(
    '8126041650#208726#07/2026#1#PCS#913.00#252509120239#FUEL FILTER ASSY BS4#EXTRA'
  );
  assert.equal(oneBased.ok, true);
  if (oneBased.ok) {
    assert.equal(oneBased.partNumber, '252509120239');
    assert.equal(oneBased.description, 'FUEL FILTER ASSY BS4');
  }
});

test('strips embedded control characters and keeps #7/#8 accurate on hyphenated or short descriptions', () => {
  const gsStripped = parseTataBarcode(
    '\u001d8126041650#208726#07/2026#1#PCS#913.00#\u001d573709139917#SENSOR BS6\u001d'
  );
  assert.equal(gsStripped.ok, true);
  if (gsStripped.ok) {
    assert.equal(gsStripped.partNumber, '573709139917');
    assert.equal(gsStripped.description, 'SENSOR BS6');
  }

  const hyphenatedDesc = parseTataBarcode(
    '8126041650#208726#07/2026#1#PCS#480.00#14280598225#HOSE-CLAMP-TB-146#PUNE'
  );
  assert.equal(hyphenatedDesc.ok, true);
  if (hyphenatedDesc.ok) {
    assert.equal(hyphenatedDesc.partNumber, '14280598225');
    assert.equal(hyphenatedDesc.description, 'HOSE-CLAMP-TB-146');
  }

  const shortAlphaNumeric = parseTataBarcode(
    '8126041650#208726#07/2026#1#PCS#120.00#270254409901#H4 24V'
  );
  assert.equal(shortAlphaNumeric.ok, true);
  if (shortAlphaNumeric.ok) {
    assert.equal(shortAlphaNumeric.partNumber, '270254409901');
    assert.equal(shortAlphaNumeric.description, 'H4 24V');
  }
});

test('extracts clean partNumber and description from laptop USB HID Tata barcode (single, dropped #, and double-scanned)', () => {
  // Normal full Tata QR payload with lowercase description
  const singleScan = parseTataBarcode(
    '504333900140#assy. lift axle control valve bs3/4/6#8124462370#2087260####14 608.00#1#05/2026#'
  );
  assert.equal(singleScan.ok, true);
  if (singleScan.ok) {
    assert.equal(singleScan.partNumber, '504333900140');
    assert.equal(singleScan.description, 'assy. lift axle control valve bs3/4/6');
  }

  // Exact payload from laptop screenshot: missing leading 504, dropped '#' before 8124462370, repeated scan after 05/2026#
  const doubleScanFromLaptop = parseTataBarcode(
    '333900140#assy. lift axle control valve bs3/4/68124462370#2087260####14 608.00#1#05/2026#504333900140#assy. lift axle control v'
  );
  assert.equal(doubleScanFromLaptop.ok, true);
  if (doubleScanFromLaptop.ok) {
    assert.equal(doubleScanFromLaptop.partNumber, '504333900140');
    assert.equal(doubleScanFromLaptop.description, 'assy. lift axle control valve bs3/4/6');
  }
});

test('looksLikeStructuredBarcode distinguishes USB barcode payloads from manual typing', () => {
  assert.equal(
    looksLikeStructuredBarcode(
      '504333900140#assy. lift axle control valve bs3/4/6#8124462370#2087260####14 608.00#1#05/2026#'
    ),
    true
  );
  assert.equal(looksLikeStructuredBarcode('571009770112#FUEL FILTER ASSY BS6'), true);
  assert.equal(looksLikeStructuredBarcode('8126397633'), true);
  assert.equal(looksLikeStructuredBarcode('571009770112\nFUEL FILTER ASSY BS6'), true);
  assert.equal(looksLikeStructuredBarcode('BOLT #12'), false);
  assert.equal(looksLikeStructuredBarcode('504333900140'), false);
  assert.equal(looksLikeStructuredBarcode('504333900140#'), false);
  assert.equal(
    looksLikeStructuredBarcode('EICHER MOTORS LTD | IA123456 | BRAKE SHOE SET | MRP 1450.00'),
    true
  );
  assert.equal(
    looksLikeStructuredBarcode('P/N: 04511-01020, DESC: OIL FILTER ELEMENT'),
    true
  );
  assert.equal(looksLikeStructuredBarcode('BOLT, NUT'), false);
});

test('extractCleanPartAndDesc parses all major automobile brands and strips junk noise', () => {
  // Eicher / VECV
  const eicher = extractCleanPartAndDesc(
    'EICHER MOTORS LTD | IA123456 | BRAKE SHOE SET | MRP RS 1450.00 | QTY 2 | 12/2026 | PITHAMPUR'
  );
  assert.equal(eicher.partNumber, 'IA123456');
  assert.equal(eicher.description, 'BRAKE SHOE SET');

  // Explicit prefixes + URL + date + ₹ price
  const prefixed = parseTataBarcode(
    'P/N: 04511-01020, DESC: OIL FILTER ELEMENT, MRP: ₹450.00, MFD: 2026-12-29, https://example.com/part?id=9'
  );
  assert.equal(prefixed.ok, true);
  if (prefixed.ok) {
    assert.equal(prefixed.partNumber, '04511-01020');
    assert.equal(prefixed.description, 'OIL FILTER ELEMENT');
  }

  // BharatBenz (A/N + 10 digits) space-separated fallback without delimiters
  const bharatBenz = extractCleanPartAndDesc(
    'A4001234567 FUEL FILTER CARTRIDGE QTY 1 NOS PUNE 12-26'
  );
  assert.equal(bharatBenz.partNumber, 'A4001234567');
  assert.equal(bharatBenz.description, 'FUEL FILTER CARTRIDGE');

  // Maruti Suzuki
  const maruti = parseTataBarcode(
    'Maruti Suzuki Genuine Parts; 13780M79G00; AIR CLEANER ELEMENT; INR 320.00; MANESAR'
  );
  assert.equal(maruti.ok, true);
  if (maruti.ok) {
    assert.equal(maruti.partNumber, '13780M79G00');
    assert.equal(maruti.description, 'AIR CLEANER ELEMENT');
  }

  // Bajaj (2 letters + 6 digits)
  const bajaj = parseTataBarcode(
    'Bajaj Auto Pvt Ltd\nJD581022\nCLUTCH PLATE ASSY\nBATCH 9981\nGURGAON'
  );
  assert.equal(bajaj.ok, true);
  if (bajaj.ok) {
    assert.equal(bajaj.partNumber, 'JD581022');
    assert.equal(bajaj.description, 'CLUTCH PLATE ASSY');
  }

  // Honda / Hero hyphenated format with PART NO / PART NAME prefixes
  const honda = parseTataBarcode('PART NO: 12345-KWP-900\nPART NAME: DRIVE BELT KIT\nPKD: 12/2026');
  assert.equal(honda.ok, true);
  if (honda.ok) {
    assert.equal(honda.partNumber, '12345-KWP-900');
    assert.equal(honda.description, 'DRIVE BELT KIT');
  }

  // Mahindra 12-char alphanumeric with only noise/URL around it -> empty description for master lookup
  const mahindraOnly = parseTataBarcode('www.mahindra.com\n0305AB12345N\nMRP 999.00\nPUNE\n12/2026');
  assert.equal(mahindraOnly.ok, true);
  if (mahindraOnly.ok) {
    assert.equal(mahindraOnly.partNumber, '0305AB12345N');
    assert.equal(mahindraOnly.description, '');
  }

  // Ashok Leyland & Hyundai/Kia candidate ranking beats plain 10-digit Tata delivery code
  const ranked = selectBestBarcodeCandidate([
    '8126041650',
    'HYUNDAI | 26300-35505 | OIL FILTER ASSY | MRP 450.00',
  ]);
  assert.ok(ranked.best);
  assert.equal(ranked.best.rank, 3);
  assert.equal(ranked.best.parsed.partNumber, '26300-35505');
  assert.equal(ranked.best.parsed.description, 'OIL FILTER ASSY');
});

test('lookupMasterPartDescription falls back to exact, barcode, alternate, and compact matches', () => {
  const catalog = [
    {
      partNumber: '04511-01020',
      description: 'OIL FILTER ELEMENT',
      barcode: '8901111222233',
      alternatePartNos: ['ALT-9988'],
    },
    { partNumber: 'IA123456', description: 'BRAKE SHOE SET' },
  ];

  assert.equal(lookupMasterPartDescription('ia123456', catalog), 'BRAKE SHOE SET');
  assert.equal(lookupMasterPartDescription('8901111222233', catalog), 'OIL FILTER ELEMENT');
  assert.equal(lookupMasterPartDescription('ALT-9988', catalog), 'OIL FILTER ELEMENT');
  assert.equal(lookupMasterPartDescription('0451101020', catalog), 'OIL FILTER ELEMENT');
  assert.equal(lookupMasterPartDescription('UNKNOWN999', catalog), '');
});





