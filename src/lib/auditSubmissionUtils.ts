// Pure helper for building Physical Audit stock adjustment payloads.
// Ensures targetBalance, rackCode, blank/negative guards, and decimal precision stay consistent.

export interface AuditRowDraft {
  balanceId: string;
  partId: string;
  partNumber: string;
  rackId: string;
  rackCode: string;
  systemBalance: number;
  countedQty: string;
}

export interface AuditAdjustmentItem {
  balanceId: string;
  partId: string;
  partNumber: string;
  rackId: string;
  rackCode: string;
  targetBalance: number;
  quantity: number;
  diff: number;
  notes: string;
}

export function roundStockQty(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function buildDailyAuditAdjustments(rows: readonly AuditRowDraft[]): AuditAdjustmentItem[] {
  const adjustments: AuditAdjustmentItem[] = [];
  for (const row of rows) {
    const raw = row.countedQty.trim();
    if (raw === '') continue;
    const counted = roundStockQty(Number(raw));
    if (!Number.isFinite(counted) || counted < 0) continue;
    const diff = roundStockQty(counted - row.systemBalance);
    if (diff === 0) continue;
    adjustments.push({
      balanceId: row.balanceId,
      partId: row.partId,
      partNumber: row.partNumber,
      rackId: row.rackId,
      rackCode: row.rackCode,
      targetBalance: counted,
      quantity: Math.abs(diff),
      diff,
      notes: `Physical Audit Adjustment (${diff > 0 ? '+' : ''}${diff})`,
    });
  }
  return adjustments;
}
