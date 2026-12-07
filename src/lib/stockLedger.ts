import type { Movement, Part, Rack, StockBalance, VehicleRegisterEntry } from '../types/rackstock.ts';

/**
 * Filters out any orphaned StockBalance records whose parent Part or Rack no longer exists,
 * and deduplicates entries per (partId, rackId) so total and rack-wise calculations remain exact.
 */
export function filterActiveStockBalances(
  parts: Part[],
  racks: Rack[],
  balances: StockBalance[]
): StockBalance[] {
  const partIds = new Set(parts.map((p) => p.id));
  const rackIds = new Set(racks.map((r) => r.id));
  const seen = new Set<string>();
  const active: StockBalance[] = [];

  for (const b of balances) {
    if (!partIds.has(b.partId)) continue;
    if (!rackIds.has(b.rackId)) continue;
    const key = `${b.partId}__${b.rackId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    active.push(b);
  }

  return active;
}

/**
 * Calculates total active stock across all racks for a single Part ID.
 */
export function calculatePartTotalStock(
  activeBalances: StockBalance[],
  partId: string
): number {
  let total = 0;
  for (const b of activeBalances) {
    if (b.partId === partId) {
      total += Math.max(0, Number(b.currentBalance) || 0);
    }
  }
  return total;
}

/**
 * Calculates total active stock across all parts and racks in the workspace.
 */
export function calculateWorkspaceTotalStock(
  activeBalances: StockBalance[]
): number {
  let total = 0;
  for (const b of activeBalances) {
    total += Math.max(0, Number(b.currentBalance) || 0);
  }
  return total;
}

/**
 * Reconciles the expected active balance for a specific (partId, rackId) location
 * chronologically from immutable movement history, explicitly resetting balance to 0
 * whenever a DELETE transaction occurs.
 */
export function reconcileRackBalanceFromMovements(
  movements: Movement[],
  partId: string,
  rackId: string
): number {
  const relevant = movements
    .filter((m) => m.partId === partId && m.rackId === rackId)
    .slice()
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));

  let balance = 0;
  for (const m of relevant) {
    switch (m.type) {
      case 'IN':
      case 'TRANSFER_IN':
        balance += Math.abs(Number(m.quantity) || 0);
        break;
      case 'OUT':
      case 'TRANSFER_OUT':
        balance = Math.max(0, balance - Math.abs(Number(m.quantity) || 0));
        break;
      case 'ADJUSTMENT':
      case 'IMPORT':
        balance = Math.max(0, Number(m.newBalance) || 0);
        break;
      case 'DELETE':
        balance = 0;
        break;
    }
  }

  return balance;
}

export type SmartMovementClass = 'fast_moving' | 'slow_moving' | 'non_moving';
export type SmartCombinedStatus =
  | 'out_of_stock'
  | 'low_stock'
  | 'fast_moving'
  | 'slow_moving'
  | 'non_moving';

export interface SmartStockMonitoringItem {
  part: Part;
  currentStock: number;
  totalIssued: number;
  lastIssueDate: string;
  avgDailyUsage: number;
  suggestedReorder: number;
  movementClass: SmartMovementClass;
  status: SmartCombinedStatus;
  isLowStock: boolean;
  isOutOfStock: boolean;
}

export interface SmartStockMonitoringResult {
  items: SmartStockMonitoringItem[];
  counts: {
    total: number;
    fastCount: number;
    slowCount: number;
    nonMovingCount: number;
    lowStockCount: number;
    outOfStockCount: number;
  };
  daysWindow: number;
}

function isJobCardReversalMovement(m: Movement): boolean {
  if (m.type !== 'IN') return false;
  const ref = (m.referenceNo ?? '').toUpperCase();
  const rem = (m.remarks ?? '').toUpperCase();
  return (
    ref.startsWith('CANCEL-') ||
    ref.startsWith('REV-') ||
    ref.startsWith('JC-CANCEL-') ||
    ref.startsWith('JC-REV-') ||
    rem.includes('[REVERSAL]')
  );
}

/**
 * Computes Smart Stock Monitoring metrics strictly from valid Stock OUT and Job Card
 * usage history:
 * - Excludes transfers (TRANSFER_OUT / TRANSFER_IN), DELETE, ADJUSTMENT, and IMPORT.
 * - Subtracts Job Card cancellations and quantity-reduction reversals ([REVERSAL])
 *   in an order-independent manner (works for both ASC and DESC sorted movement logs).
 * - Deduplicates movements by idempotencyKey so duplicate records never inflate usage.
 */
export function computeSmartStockMonitoring(params: {
  parts: Part[];
  balances: StockBalance[];
  movements: Movement[];
  cutoffDate: string;
  endDate?: string;
  daysWindow: number;
  leadTimeDays: number;
}): SmartStockMonitoringResult {
  const { parts, balances, movements, cutoffDate, endDate, leadTimeDays } = params;
  const safeDaysWindow = Math.max(1, Number(params.daysWindow) || 1);
  const safeLeadTime = Math.max(1, Number(leadTimeDays) || 1);

  const seenKeys = new Set<string>();
  const issuedByPart = new Map<string, { rawIssued: number; rawReversed: number; lastDate: string }>();

  for (const m of movements) {
    const dedupKey = (m.idempotencyKey || m.id || '').trim();
    if (dedupKey) {
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
    }

    const mDate = (m.createdAt ?? '').slice(0, 10);
    if (mDate && cutoffDate && mDate < cutoffDate) continue;
    if (mDate && endDate && mDate > endDate) continue;

    if (m.type === 'OUT') {
      const qty = Math.abs(Number(m.quantity) || 0);
      if (qty <= 0) continue;
      const existing = issuedByPart.get(m.partId) ?? { rawIssued: 0, rawReversed: 0, lastDate: '' };
      existing.rawIssued += qty;
      if (mDate > existing.lastDate) existing.lastDate = mDate;
      issuedByPart.set(m.partId, existing);
    } else if (isJobCardReversalMovement(m)) {
      const revQty = Math.abs(Number(m.quantity) || 0);
      if (revQty <= 0) continue;
      const existing = issuedByPart.get(m.partId) ?? { rawIssued: 0, rawReversed: 0, lastDate: '' };
      existing.rawReversed += revQty;
      issuedByPart.set(m.partId, existing);
    }
  }

  const stockByPart = new Map<string, number>();
  for (const b of balances) {
    stockByPart.set(
      b.partId,
      (stockByPart.get(b.partId) ?? 0) + Math.max(0, Number(b.currentBalance) || 0)
    );
  }

  let fastCount = 0;
  let slowCount = 0;
  let nonMovingCount = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;

  const fastThreshold = Math.max(3, safeDaysWindow / 10);

  const items: SmartStockMonitoringItem[] = parts.map((part) => {
    const currentStock = stockByPart.get(part.id) ?? 0;
    const stats = issuedByPart.get(part.id) ?? { rawIssued: 0, rawReversed: 0, lastDate: '' };
    const totalIssued = Math.max(0, stats.rawIssued - stats.rawReversed);
    const avgDailyUsage = totalIssued / safeDaysWindow;
    const minStock = Math.max(0, Number(part.partMinStock) || 0);
    const suggestedReorder = Math.max(
      0,
      Math.ceil(avgDailyUsage * safeLeadTime + minStock - currentStock)
    );

    const isOutOfStock = currentStock <= 0;
    const isLowStock = !isOutOfStock && minStock > 0 && currentStock <= minStock;

    let movementClass: SmartMovementClass = 'non_moving';
    if (totalIssued >= fastThreshold) {
      movementClass = 'fast_moving';
      fastCount += 1;
    } else if (totalIssued > 0) {
      movementClass = 'slow_moving';
      slowCount += 1;
    } else {
      nonMovingCount += 1;
    }

    if (isOutOfStock) outOfStockCount += 1;
    if (isLowStock) lowStockCount += 1;

    const status: SmartCombinedStatus = isOutOfStock
      ? 'out_of_stock'
      : isLowStock
      ? 'low_stock'
      : movementClass;

    return {
      part,
      currentStock,
      totalIssued,
      lastIssueDate: totalIssued > 0 && stats.lastDate ? stats.lastDate : '—',
      avgDailyUsage: Number(avgDailyUsage.toFixed(2)),
      suggestedReorder,
      movementClass,
      status,
      isLowStock,
      isOutOfStock,
    };
  });

  return {
    items,
    counts: {
      total: parts.length,
      fastCount,
      slowCount,
      nonMovingCount,
      lowStockCount,
      outOfStockCount,
    },
    daysWindow: safeDaysWindow,
  };
}

export interface DailyVehicleReportRow {
  date: string;
  vehicleNumber: string;
  jobCardNumber: string;
  paid: number;
  warranty: number;
  amc: number;
  fms: number;
  grandTotal: number;
}

export interface DailyVehicleReportResult {
  rows: DailyVehicleReportRow[];
  totals: {
    paid: number;
    warranty: number;
    amc: number;
    fms: number;
    grandTotal: number;
  };
}

/**
 * Aggregates all vehicle part entries for a given date into one row per
 * (Vehicle Number + Job Card Number), summing Paid, Warranty, AMC, FMS and Grand Total,
 * plus one overall TOTAL footer row.
 */
export function computeDailyVehicleReport(
  entries: VehicleRegisterEntry[],
  targetDate: string
): DailyVehicleReportResult {
  const dayEntries = entries.filter((e) => e.date === targetDate);
  const map = new Map<
    string,
    {
      date: string;
      vehicleNumber: string;
      jobCardNumber: string;
      paid: number;
      warranty: number;
      amc: number;
      fms: number;
    }
  >();

  for (const e of dayEntries) {
    const key = `${e.vehicleNumber}__${e.jobCardNumber}`;
    const existing = map.get(key) ?? {
      date: e.date,
      vehicleNumber: e.vehicleNumber,
      jobCardNumber: e.jobCardNumber,
      paid: 0,
      warranty: 0,
      amc: 0,
      fms: 0,
    };

    const qty = Math.max(0, Number(e.quantity) || 0);
    if (e.paidPrice > 0) existing.paid += qty * e.paidPrice;
    if (e.warrantyPrice > 0) existing.warranty += qty * e.warrantyPrice;
    if (e.amcPrice > 0) existing.amc += qty * e.amcPrice;
    if (e.fmsPrice > 0) existing.fms += qty * e.fmsPrice;

    map.set(key, existing);
  }

  const rows: DailyVehicleReportRow[] = Array.from(map.values()).map((r) => ({
    ...r,
    grandTotal: r.paid + r.warranty + r.amc + r.fms,
  }));

  let paid = 0;
  let warranty = 0;
  let amc = 0;
  let fms = 0;
  let grandTotal = 0;
  for (const r of rows) {
    paid += r.paid;
    warranty += r.warranty;
    amc += r.amc;
    fms += r.fms;
    grandTotal += r.grandTotal;
  }

  return {
    rows,
    totals: { paid, warranty, amc, fms, grandTotal },
  };
}
