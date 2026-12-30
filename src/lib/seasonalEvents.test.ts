import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveSeasonalEvent,
  getMsUntilNextIstMidnight,
} from './seasonalEvents.ts';

test('New Year effect activates Dec 29 through Jan 1 IST and auto-removes on Jan 2 IST', () => {
  // Dec 29, 2026 10:00 IST (04:30 UTC)
  const dec29 = getActiveSeasonalEvent(new Date('2026-12-29T04:30:00Z'));
  assert.ok(dec29);
  assert.equal(dec29.id, 'new_year');
  assert.equal(dec29.title, 'Happy New Year 2027');
  assert.equal(dec29.occurrenceKey, 'new_year-2027');

  // Dec 31, 2026 23:59 IST (18:29 UTC)
  const dec31 = getActiveSeasonalEvent(new Date('2026-12-31T18:29:00Z'));
  assert.equal(dec31?.id, 'new_year');
  assert.equal(dec31?.title, 'Happy New Year 2027');

  // Jan 1, 2027 00:01 IST (Dec 31 18:31 UTC)
  const jan1Start = getActiveSeasonalEvent(new Date('2026-12-31T18:31:00Z'));
  assert.equal(jan1Start?.id, 'new_year');
  assert.equal(jan1Start?.title, 'Happy New Year 2027');

  // Jan 1, 2027 23:59:59 IST (Jan 1 18:29:59 UTC)
  const jan1End = getActiveSeasonalEvent(new Date('2027-01-01T18:29:59Z'));
  assert.equal(jan1End?.id, 'new_year');

  // Jan 2, 2027 00:00:01 IST (Jan 1 18:30:01 UTC) -> automatically gone!
  const jan2Start = getActiveSeasonalEvent(new Date('2027-01-01T18:30:01Z'));
  assert.equal(jan2Start, null);
});

test('Republic Day activates only on Jan 26 IST and vanishes on Jan 27 IST', () => {
  assert.equal(getActiveSeasonalEvent(new Date('2027-01-25T18:29:59Z')), null);
  const jan26 = getActiveSeasonalEvent(new Date('2027-01-25T18:30:01Z'));
  assert.ok(jan26);
  assert.equal(jan26.id, 'republic_day');
  assert.equal(jan26.posterTone, 'light');
  assert.equal(jan26.titleHi, 'गणतंत्र दिवस की शुभकामनाएं');
  assert.equal(getActiveSeasonalEvent(new Date('2027-01-26T18:30:01Z')), null);
});

test('Independence Day, Gandhi Jayanti, Makar Sankranti, and Christmas trigger strictly on their IST dates', () => {
  assert.equal(getActiveSeasonalEvent(new Date('2027-01-14T06:00:00Z'))?.id, 'makar_sankranti');
  assert.equal(getActiveSeasonalEvent(new Date('2027-01-15T06:00:00Z')), null);

  assert.equal(getActiveSeasonalEvent(new Date('2027-08-15T06:00:00Z'))?.id, 'independence_day');
  assert.equal(getActiveSeasonalEvent(new Date('2027-08-16T06:00:00Z')), null);

  assert.equal(getActiveSeasonalEvent(new Date('2027-10-02T06:00:00Z'))?.id, 'gandhi_jayanti');
  assert.equal(getActiveSeasonalEvent(new Date('2027-10-03T06:00:00Z')), null);

  assert.equal(getActiveSeasonalEvent(new Date('2027-12-25T06:00:00Z'))?.id, 'christmas');
  assert.equal(getActiveSeasonalEvent(new Date('2027-12-26T06:00:00Z')), null);
});

test('Normal days return null and getMsUntilNextIstMidnight stays within one day', () => {
  assert.equal(getActiveSeasonalEvent(new Date('2027-03-10T06:00:00Z')), null);
  assert.equal(getActiveSeasonalEvent(new Date('2027-07-04T06:00:00Z')), null);

  const ms = getMsUntilNextIstMidnight(new Date('2027-01-01T18:29:00Z')); // 23:59:00 IST
  assert.ok(ms >= 59_000 && ms <= 65_000);
});
