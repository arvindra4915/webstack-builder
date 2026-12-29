import type { Part, StockBalance } from '../types/rackstock.ts';
import { sanitizePartNumber, sanitizeTextInput } from './inputSanitizer.ts';

export const MAX_ALTERNATE_PART_NOS = 25;

export function normalizePartCode(raw: unknown): string {
  return sanitizePartNumber(raw).toUpperCase();
}

export function parseAlternatePartNosInput(
  raw: unknown,
  excludePartNumber?: string
): string[] {
  const excluded = excludePartNumber ? normalizePartCode(excludePartNumber) : '';
  const rawItems: unknown[] = Array.isArray(raw)
    ? raw
    : String(raw ?? '').split(/[,;\n|]+/);

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawItems) {
    const code = normalizePartCode(item);
    if (!code || code === excluded || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
    if (result.length >= MAX_ALTERNATE_PART_NOS) break;
  }

  return result;
}

export function formatAlternatePartNos(alternates?: string[] | null): string {
  if (!Array.isArray(alternates) || alternates.length === 0) return '';
  return parseAlternatePartNosInput(alternates).join(', ');
}

export function sanitizeCompatibleModels(raw: unknown): string {
  return sanitizeTextInput(raw, { maxLength: 300, multiline: false });
}

export interface PartRackStockItem {
  rackId: string;
  rackCode: string;
  balance: number;
}

export interface PartStockSummary {
  totalStock: number;
  rackItems: PartRackStockItem[];
  bestRackId?: string;
  bestRackCode?: string;
  rackSummaryText: string;
}

export function getPartStockSummary(
  partId: string,
  balances: StockBalance[]
): PartStockSummary {
  const rackItems = balances
    .filter((b) => b.partId === partId)
    .map((b) => ({
      rackId: b.rackId,
      rackCode: b.rackCode,
      balance: Math.max(0, Number(b.currentBalance) || 0),
    }))
    .sort(
      (a, b) =>
        b.balance - a.balance ||
        a.rackCode.localeCompare(b.rackCode, undefined, { numeric: true, sensitivity: 'base' })
    );

  const totalStock = rackItems.reduce((sum, item) => sum + item.balance, 0);
  const stocked = rackItems.filter((item) => item.balance > 0);
  const primary = stocked[0] ?? rackItems[0];
  const displayItems = stocked.length > 0 ? stocked : rackItems;

  return {
    totalStock,
    rackItems,
    bestRackId: primary?.rackId,
    bestRackCode: primary?.rackCode,
    rackSummaryText: displayItems
      .map((item) => `${item.rackCode} (${item.balance})`)
      .join(', '),
  };
}

export function partMatchesSearchQuery(
  part: Part,
  query: string,
  partBalances?: StockBalance[]
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  if (
    part.partNumber.toLowerCase().includes(q) ||
    part.description.toLowerCase().includes(q) ||
    part.barcode.toLowerCase().includes(q) ||
    part.category.toLowerCase().includes(q) ||
    (part.supersededBy ?? '').toLowerCase().includes(q) ||
    (part.replacesPartNo ?? '').toLowerCase().includes(q) ||
    (part.compatibleModels ?? '').toLowerCase().includes(q)
  ) {
    return true;
  }

  if (
    Array.isArray(part.alternatePartNos) &&
    part.alternatePartNos.some((alt) => alt.toLowerCase().includes(q))
  ) {
    return true;
  }

  if (
    partBalances &&
    partBalances.some((b) => b.rackCode.toLowerCase().includes(q))
  ) {
    return true;
  }

  return false;
}

export type PartMatchSource =
  | 'partNumber'
  | 'barcode'
  | 'replacesPartNo'
  | 'alternatePartNo'
  | 'supersededBy';

export interface CrossReferenceLookupResult {
  matchedPart: Part | null;
  matchedVia: PartMatchSource | null;
}

/**
 * Resolves an exact part code or barcode against catalog partNumber, barcode,
 * replacesPartNo (reverse supersession), alternatePartNos, or supersededBy.
 */
export function resolvePartByCodeOrCrossRef(
  rawQuery: string,
  parts: Part[]
): CrossReferenceLookupResult {
  const needle = normalizePartCode(rawQuery);
  if (!needle) {
    return { matchedPart: null, matchedVia: null };
  }

  const byNumber = parts.find((p) => normalizePartCode(p.partNumber) === needle);
  if (byNumber) return { matchedPart: byNumber, matchedVia: 'partNumber' };

  const byBarcode = parts.find(
    (p) => p.barcode && normalizePartCode(p.barcode) === needle
  );
  if (byBarcode) return { matchedPart: byBarcode, matchedVia: 'barcode' };

  const byReplaces = parts.find(
    (p) => p.replacesPartNo && normalizePartCode(p.replacesPartNo) === needle
  );
  if (byReplaces) return { matchedPart: byReplaces, matchedVia: 'replacesPartNo' };

  const byAlt = parts.find(
    (p) =>
      Array.isArray(p.alternatePartNos) &&
      p.alternatePartNos.some((alt) => normalizePartCode(alt) === needle)
  );
  if (byAlt) return { matchedPart: byAlt, matchedVia: 'alternatePartNo' };

  const bySuperseded = parts.find(
    (p) => p.supersededBy && normalizePartCode(p.supersededBy) === needle
  );
  if (bySuperseded) return { matchedPart: bySuperseded, matchedVia: 'supersededBy' };

  return { matchedPart: null, matchedVia: null };
}

export interface LinkedPartCandidate {
  part: Part;
  totalStock: number;
  rackItems: PartRackStockItem[];
  bestRackId?: string;
  bestRackCode?: string;
  rackSummaryText: string;
}

export interface SupersessionResolution {
  sourcePart: Part | null;
  sourceCode: string;
  sourceStock: number;
  isSuperseded: boolean;
  replacementPart: Part | null;
  replacementPartNumber: string;
  replacementStock: number;
  replacementRackText: string;
  replacementBestRackId?: string;
  replacementBestRackCode?: string;
  alternateParts: LinkedPartCandidate[];
  unlinkedAlternateCodes: string[];
  hasInStockAlternate: boolean;
}

/**
 * Resolves full supersession (forward `supersededBy` chain with cycle protection +
 * reverse `replacesPartNo` lookup) and interchangeable alternate parts with live rack stock.
 */
export function resolveSupersessionInfo(
  target: { part?: Part | null; query?: string },
  parts: Part[],
  balances: StockBalance[]
): SupersessionResolution {
  const queryCode = normalizePartCode(target.query ?? '');
  const partByCode = new Map<string, Part>();
  for (const p of parts) {
    const code = normalizePartCode(p.partNumber);
    if (code && !partByCode.has(code)) {
      partByCode.set(code, p);
    }
  }

  let sourcePart: Part | null = target.part ?? null;
  if (!sourcePart && queryCode) {
    sourcePart =
      partByCode.get(queryCode) ??
      parts.find((p) => p.barcode && normalizePartCode(p.barcode) === queryCode) ??
      null;
  }

  const sourceCode = sourcePart
    ? normalizePartCode(sourcePart.partNumber)
    : queryCode;

  const sourceSummary = sourcePart
    ? getPartStockSummary(sourcePart.id, balances)
    : { totalStock: 0, rackItems: [], rackSummaryText: '' };

  // 1. Follow forward `supersededBy` chain (up to 6 hops, cycle-guarded)
  let replacementPart: Part | null = null;
  let replacementPartNumber = '';

  if (sourcePart?.supersededBy) {
    const visited = new Set<string>([sourceCode]);
    let cursor: Part | null = sourcePart;
    let hop = 0;

    while (cursor?.supersededBy && hop < 6) {
      const nextCode = normalizePartCode(cursor.supersededBy);
      if (!nextCode || visited.has(nextCode)) break;
      visited.add(nextCode);
      replacementPartNumber = nextCode;

      const nextPart = partByCode.get(nextCode) ?? null;
      if (!nextPart) {
        replacementPart = null;
        break;
      }
      replacementPart = nextPart;
      cursor = nextPart;
      hop += 1;
    }
  }

  // 2. Reverse `replacesPartNo` lookup if forward chain did not yield a replacement part
  if (!replacementPart && !replacementPartNumber && sourceCode) {
    const reverseMatch = parts.find(
      (p) =>
        p.id !== sourcePart?.id &&
        p.replacesPartNo &&
        normalizePartCode(p.replacesPartNo) === sourceCode
    );
    if (reverseMatch) {
      replacementPart = reverseMatch;
      replacementPartNumber = normalizePartCode(reverseMatch.partNumber);
    }
  }

  const repSummary = replacementPart
    ? getPartStockSummary(replacementPart.id, balances)
    : { totalStock: 0, rackItems: [], rackSummaryText: '' };

  // 3. Collect interchangeable / alternate parts (direct + reciprocal + query-matched)
  const alternateCandidates = new Map<string, Part>();
  const unlinkedAltSet = new Set<string>();

  const registerAltCode = (codeRaw: string) => {
    const code = normalizePartCode(codeRaw);
    if (!code || code === sourceCode || code === replacementPartNumber) return;
    const hit = partByCode.get(code);
    if (hit) {
      if (hit.id !== sourcePart?.id && hit.id !== replacementPart?.id) {
        alternateCandidates.set(hit.id, hit);
      }
    } else {
      unlinkedAltSet.add(code);
    }
  };

  if (sourcePart?.alternatePartNos) {
    for (const alt of sourcePart.alternatePartNos) {
      registerAltCode(alt);
    }
  }

  if (sourceCode) {
    for (const p of parts) {
      if (p.id === sourcePart?.id || p.id === replacementPart?.id) continue;
      if (
        Array.isArray(p.alternatePartNos) &&
        p.alternatePartNos.some((alt) => normalizePartCode(alt) === sourceCode)
      ) {
        alternateCandidates.set(p.id, p);
      }
    }
  }

  const alternateParts: LinkedPartCandidate[] = Array.from(
    alternateCandidates.values()
  )
    .map((part) => {
      const summary = getPartStockSummary(part.id, balances);
      return {
        part,
        ...summary,
      };
    })
    .sort(
      (a, b) =>
        b.totalStock - a.totalStock ||
        a.part.partNumber.localeCompare(b.part.partNumber, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
    );

  const isSuperseded = Boolean(replacementPart || replacementPartNumber);
  const hasInStockAlternate = alternateParts.some((a) => a.totalStock > 0);

  return {
    sourcePart,
    sourceCode,
    sourceStock: sourceSummary.totalStock,
    isSuperseded,
    replacementPart,
    replacementPartNumber,
    replacementStock: repSummary.totalStock,
    replacementRackText: repSummary.rackSummaryText,
    replacementBestRackId: repSummary.bestRackId,
    replacementBestRackCode: repSummary.bestRackCode,
    alternateParts,
    unlinkedAlternateCodes: Array.from(unlinkedAltSet),
    hasInStockAlternate,
  };
}
