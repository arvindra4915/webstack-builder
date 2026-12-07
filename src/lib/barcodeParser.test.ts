import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTataBarcode } from './barcodeParser.ts';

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


