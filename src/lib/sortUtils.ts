// Shared natural numeric sorting and badge display helpers.

const NATURAL_SORT_OPTIONS: Intl.CollatorOptions = {
  numeric: true,
  sensitivity: 'base',
};

export function compareNatural(a: string, b: string): number {
  return a.localeCompare(b, undefined, NATURAL_SORT_OPTIONS);
}

export function compareRackCodes(a: { code: string }, b: { code: string }): number {
  return compareNatural(a.code, b.code);
}

export function comparePartNumbers(a: { partNumber: string }, b: { partNumber: string }): number {
  return compareNatural(a.partNumber, b.partNumber);
}

export function formatBadgeCount(count: number, cap = 99): string {
  return count > cap ? `${cap}+` : String(count);
}
