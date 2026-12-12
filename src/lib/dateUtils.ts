/**
 * Centralized India Standard Time (IST / Asia/Kolkata) date utilities.
 *
 * Eliminates UTC midnight-to-05:29 AM date drift where `new Date().toISOString().slice(0, 10)`
 * returns yesterday's date for Indian workshops operating between 00:00 and 05:29 IST.
 */

const IST_TIMEZONE = 'Asia/Kolkata';

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Returns `YYYY-MM-DD` in Asia/Kolkata (IST) timezone.
 */
export function getIstDateIso(date: Date = new Date()): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const formatted = istDateFormatter.format(safeDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
    return formatted;
  }
  // Defensive fallback using UTC+05:30 offset if Intl locale output differs
  const istMs = safeDate.getTime() + 330 * 60_000;
  return new Date(istMs).toISOString().slice(0, 10);
}

/**
 * Returns `YYYY-MM` in Asia/Kolkata (IST) timezone.
 */
export function getIstMonthIso(date: Date = new Date()): string {
  return getIstDateIso(date).slice(0, 7);
}

/**
 * Returns `YYYY-MM-DD` in IST shifted by `offsetDays` (e.g., -30 for 30 days ago).
 */
export function getIstDateOffsetIso(offsetDays: number, baseDate: Date = new Date()): string {
  const shifted = new Date(baseDate.getTime() + offsetDays * 86_400_000);
  return getIstDateIso(shifted);
}
