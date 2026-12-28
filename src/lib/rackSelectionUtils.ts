import type { Rack, StockBalance } from '../types/rackstock.ts';
import { sanitizeRackCode } from './inputSanitizer.ts';

export interface ResolvedRackSelection {
  rackId: string;
  rackCode: string;
  matchedRack: Rack | null;
  isNewRack: boolean;
}

export interface RackStockBalanceSummary {
  rackId: string;
  rackCode: string;
  currentBalance: number;
  rackMinStock: number;
}

export interface BestStockedRackResult extends RackStockBalanceSummary {
  allRacks: RackStockBalanceSummary[];
}

/**
 * Resolves a manually typed Rack Number or selected rackId against existing racks.
 * - Matches case-insensitively by rack code (preferring active racks first).
 * - When `allowCreate` is true and no rack matches the non-empty typed code,
 *   returns `isNewRack: true` with sanitized uppercase `rackCode` so the caller
 *   can auto-create the rack atomically.
 * - When `allowCreate` is false and no rack matches, returns `null`.
 */
export function resolveRackSelection(params: {
  inputText: string;
  selectedRackId?: string;
  racks: readonly Rack[];
  allowCreate: boolean;
}): ResolvedRackSelection | null {
  const { inputText, selectedRackId, racks, allowCreate } = params;
  const cleanCode = sanitizeRackCode(inputText);

  if (!cleanCode) {
    return null;
  }

  // Prefer active rack match by code first, then any rack with matching code
  const activeMatch =
    racks.find(
      (r) => r.active && r.code.trim().toUpperCase() === cleanCode
    ) ?? null;
  const anyMatch =
    activeMatch ??
    racks.find((r) => r.code.trim().toUpperCase() === cleanCode) ??
    null;

  if (anyMatch) {
    return {
      rackId: anyMatch.id,
      rackCode: anyMatch.code.trim().toUpperCase(),
      matchedRack: anyMatch,
      isNewRack: false,
    };
  }

  // Fallback: if selectedRackId matches a rack whose code equals cleanCode
  if (selectedRackId) {
    const byId = racks.find((r) => r.id === selectedRackId);
    if (byId && byId.code.trim().toUpperCase() === cleanCode) {
      return {
        rackId: byId.id,
        rackCode: byId.code.trim().toUpperCase(),
        matchedRack: byId,
        isNewRack: false,
      };
    }
  }

  if (!allowCreate) {
    return null;
  }

  return {
    rackId: '',
    rackCode: cleanCode,
    matchedRack: null,
    isNewRack: true,
  };
}

export function filterRackSuggestions(
  racks: readonly Rack[],
  inputText: string,
  exactMatched: boolean
): Rack[] {
  const q = inputText.trim().toUpperCase();
  if (!q || exactMatched) {
    return [...racks];
  }
  return racks.filter(
    (r) =>
      r.code.trim().toUpperCase().includes(q) ||
      (r.name && r.name.trim().toUpperCase().includes(q))
  );
}

/**
 * Picks the primary stocked rack for an existing part so Add Part / barcode scan
 * auto-selects the rack where the part currently resides.
 */
export function findBestStockedRackForPart(
  partId: string,
  balances: readonly StockBalance[],
  racks: readonly Rack[]
): BestStockedRackResult | null {
  if (!partId) return null;
  const partBalances = balances.filter((b) => b.partId === partId);
  if (partBalances.length === 0) return null;

  const rackById = new Map(racks.map((r) => [r.id, r]));
  const sorted = [...partBalances].sort((a, b) => {
    const rackA = rackById.get(a.rackId);
    const rackB = rackById.get(b.rackId);
    const activeA = rackA ? (rackA.active ? 1 : 0) : 1;
    const activeB = rackB ? (rackB.active ? 1 : 0) : 1;
    if (activeA !== activeB) return activeB - activeA;

    const posA = a.currentBalance > 0 ? 1 : 0;
    const posB = b.currentBalance > 0 ? 1 : 0;
    if (posA !== posB) return posB - posA;

    if (b.currentBalance !== a.currentBalance) {
      return b.currentBalance - a.currentBalance;
    }

    return a.rackCode.localeCompare(b.rackCode, undefined, { numeric: true, sensitivity: 'base' });
  });

  const allRacks: RackStockBalanceSummary[] = sorted.map((b) => ({
    rackId: b.rackId,
    rackCode: (rackById.get(b.rackId)?.code ?? b.rackCode).trim().toUpperCase(),
    currentBalance: b.currentBalance,
    rackMinStock: b.rackMinStock,
  }));

  const best = allRacks[0];
  return {
    ...best,
    allRacks,
  };
}

export function findPartBalanceForRackSelection(
  partBalances: readonly StockBalance[],
  rackId: string,
  rackText: string
): StockBalance | null {
  if (rackId) {
    const byId = partBalances.find((b) => b.rackId === rackId);
    if (byId) return byId;
  }
  const cleanCode = sanitizeRackCode(rackText);
  if (!cleanCode) return null;
  return (
    partBalances.find((b) => b.rackCode.trim().toUpperCase() === cleanCode) ?? null
  );
}

