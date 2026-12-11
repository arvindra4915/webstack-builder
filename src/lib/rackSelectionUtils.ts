import type { Rack } from '../types/rackstock.ts';
import { sanitizeRackCode } from './inputSanitizer.ts';

export interface ResolvedRackSelection {
  rackId: string;
  rackCode: string;
  matchedRack: Rack | null;
  isNewRack: boolean;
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
