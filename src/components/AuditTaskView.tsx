import { useState, useMemo } from 'react';
import type { FormEvent } from 'react';
import {
  ClipboardCheck,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  Droplets,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type {
  Language,
  Part,
  Rack,
  StockBalance,
  LubricantDrum,
} from '../types/rackstock.ts';
import { makeIdempotencyKey } from '../lib/inventoryService.ts';

interface AuditTaskViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  lubricantDrums: LubricantDrum[];
  canOperate: boolean;
  saving: boolean;
  onExecuteStockOperation: (
    payload: {
      idempotencyKey: string;
      type: 'ADJUSTMENT';
      partId: string;
      rackId: string;
      quantity: number;
      notes: string;
    },
    summaryLabel: string
  ) => Promise<void>;
  onSaveDrum: (drum: LubricantDrum, actionLabel?: string) => Promise<void>;
}

export function AuditTaskView({
  t,
  language: _language = 'en',
  parts: _parts,
  racks,
  balances,
  lubricantDrums,
  canOperate,
  saving,
  onExecuteStockOperation,
  onSaveDrum,
}: AuditTaskViewProps) {
  const [activeTab, setActiveTab] = useState<'daily' | 'oil'>('daily');
  const [selectedAuditRackId, setSelectedAuditRackId] = useState<string>('');
  const [auditRows, setAuditRows] = useState<Array<{
    balanceId: string;
    partId: string;
    partNumber: string;
    partDescription: string;
    rackId: string;
    rackCode: string;
    systemBalance: number;
    countedQty: string;
  }>>([]);
  const [auditSuccessMsg, setAuditSuccessMsg] = useState<string | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Oil audit state
  const [oilAuditCounts, setOilAuditCounts] = useState<Record<string, string>>({});
  const [oilSuccessMsg, setOilSuccessMsg] = useState<string | null>(null);

  const activeRacks = useMemo(() => racks.filter((r) => r.active), [racks]);

  const generateDailyAudit = () => {
    setAuditSuccessMsg(null);
    setAuditError(null);
    if (activeRacks.length === 0 && balances.length === 0) {
      setAuditError(t('noActiveRacksForAudit'));
      return;
    }

    const candidateRacks = activeRacks.length > 0 ? activeRacks : [{ id: 'default', code: 'GENERAL' }];
    const randomRack = candidateRacks[Math.floor(Math.random() * candidateRacks.length)];
    setSelectedAuditRackId(randomRack.id);

    const rackBalances = balances.filter(
      (b) => randomRack.id === 'default' || b.rackId === randomRack.id
    );

    const shuffled = [...rackBalances].sort(() => 0.5 - Math.random());
    const selected = shuffled.slice(0, 15);

    if (selected.length === 0) {
      const fallbackSelected = [...balances].sort(() => 0.5 - Math.random()).slice(0, 15);
      setAuditRows(
        fallbackSelected.map((b) => ({
          balanceId: b.id,
          partId: b.partId,
          partNumber: b.partNumber,
          partDescription: b.partDescription,
          rackId: b.rackId,
          rackCode: b.rackCode,
          systemBalance: b.currentBalance,
          countedQty: String(b.currentBalance),
        }))
      );
      return;
    }

    setAuditRows(
      selected.map((b) => ({
        balanceId: b.id,
        partId: b.partId,
        partNumber: b.partNumber,
        partDescription: b.partDescription,
        rackId: b.rackId,
        rackCode: b.rackCode,
        systemBalance: b.currentBalance,
        countedQty: String(b.currentBalance),
      }))
    );
  };

  const handleSubmitDailyAudit = async (e: FormEvent) => {
    e.preventDefault();
    setAuditError(null);
    setAuditSuccessMsg(null);

    try {
      for (const row of auditRows) {
        const counted = Number(row.countedQty);
        if (Number.isNaN(counted) || counted < 0) continue;
        const diff = counted - row.systemBalance;
        if (diff !== 0) {
          await onExecuteStockOperation(
            {
              idempotencyKey: makeIdempotencyKey(`audit_${row.balanceId}`),
              type: 'ADJUSTMENT',
              partId: row.partId,
              rackId: row.rackId,
              quantity: Math.abs(diff),
              notes: `Physical Audit Adjustment (${diff > 0 ? '+' : ''}${diff})`,
            },
            `Audit Adjustment ${row.partNumber}`
          );
        }
      }
      setAuditSuccessMsg(t('auditSuccessNotice'));
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const handleSubmitOilAudit = async (e: FormEvent) => {
    e.preventDefault();
    setOilSuccessMsg(null);
    try {
      for (const drum of lubricantDrums) {
        const valStr = oilAuditCounts[drum.id];
        if (valStr === undefined || valStr === '') continue;
        const countedLitres = Number(valStr);
        if (Number.isNaN(countedLitres) || countedLitres < 0) continue;
        if (countedLitres !== drum.remainingLitres) {
          const updated: LubricantDrum = {
            ...drum,
            remainingLitres: countedLitres,
            updatedAtIso: new Date().toISOString(),
          };
          await onSaveDrum(updated, 'DRUM_AUDIT_ADJUSTMENT');
        }
      }
      setOilSuccessMsg(t('auditSuccessNotice'));
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  const selectedRackObj = racks.find((r) => r.id === selectedAuditRackId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
            <ClipboardCheck className="w-7 h-7 text-blue-700 dark:text-blue-400" />
            <span>{t('auditCenterTitle')}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('auditCenterSubtitle')}
          </p>
        </div>

        <div
          role="tablist"
          className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'daily'}
            onClick={() => setActiveTab('daily')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'daily'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('dailyRackAuditTab')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'oil'}
            onClick={() => setActiveTab('oil')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'oil'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('weeklyOilAuditTab')}
          </button>
        </div>
      </div>

      {auditError && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{auditError}</span>
        </div>
      )}

      {activeTab === 'daily' && (
        <div className="space-y-4">
          <div className="rs-surface rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('dailyRackAuditTab')}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Randomly selects 15 parts from a random rack for physical count verification and stock alignment.
              </p>
              {selectedRackObj && (
                <div className="pt-2 flex items-center gap-2 text-xs font-mono">
                  <span className="text-slate-500">{t('auditRandomRackLabel')}</span>
                  <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-bold border border-blue-200 dark:border-blue-800">
                    {selectedRackObj.code} {selectedRackObj.name ? `— ${selectedRackObj.name}` : ''}
                  </span>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={generateDailyAudit}
              className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm shrink-0"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{t('startDailyAuditBtn')}</span>
            </button>
          </div>

          {auditSuccessMsg && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{auditSuccessMsg}</span>
            </div>
          )}

          {auditRows.length > 0 && (
            <form onSubmit={handleSubmitDailyAudit} className="space-y-4">
              <div className="rs-surface rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-sm">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                        <th className="py-3 px-3 w-12 text-center">#</th>
                        <th className="py-3 px-3">{t('partNumber')}</th>
                        <th className="py-3 px-3">{t('partDescription')}</th>
                        <th className="py-3 px-3">{t('rack')}</th>
                        <th className="py-3 px-3 text-right">{t('currentBalance')}</th>
                        <th className="py-3 px-3 text-right min-w-[160px]">{t('physicalCountedCol')}</th>
                        <th className="py-3 px-3 text-right">{t('varianceCol')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {auditRows.map((row, idx) => {
                        const counted = Number(row.countedQty);
                        const hasCounted = !Number.isNaN(counted);
                        const diff = hasCounted ? counted - row.systemBalance : 0;
                        return (
                          <tr key={row.balanceId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-3 px-3 text-center font-mono text-slate-400">
                              {idx + 1}
                            </td>
                            <td className="py-3 px-3 font-mono font-bold text-slate-900 dark:text-slate-100">
                              {row.partNumber}
                            </td>
                            <td className="py-3 px-3 text-slate-600 dark:text-slate-400 max-w-[260px] truncate">
                              {row.partDescription}
                            </td>
                            <td className="py-3 px-3 font-mono text-xs">
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold">
                                {row.rackCode}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums">
                              {row.systemBalance}
                            </td>
                            <td className="py-3 px-3 text-right">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={row.countedQty}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setAuditRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, countedQty: val } : r))
                                  );
                                }}
                                className="w-28 min-h-[36px] px-2.5 py-1 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono font-bold tabular-nums"
                              />
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold tabular-nums">
                              {diff === 0 ? (
                                <span className="text-emerald-600 dark:text-emerald-400">0 (Match)</span>
                              ) : diff > 0 ? (
                                <span className="text-blue-600 dark:text-blue-400">+{diff}</span>
                              ) : (
                                <span className="text-rose-600 dark:text-rose-400">{diff}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {canOperate && (
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="rs-btn-primary min-h-[44px] px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 shadow-sm"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{t('submitAuditBtn')}</span>
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      )}

      {activeTab === 'oil' && (
        <div className="space-y-4">
          <div className="rs-surface rounded-2xl p-5 space-y-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Droplets className="w-5 h-5 text-amber-500" />
              <span>{t('weeklyOilAuditTab')}</span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {t('oilAuditInstructions')}
            </p>
          </div>

          {oilSuccessMsg && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{oilSuccessMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmitOilAudit} className="space-y-4">
            <div className="rs-surface rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                      <th className="py-3 px-3 w-12 text-center">#</th>
                      <th className="py-3 px-3">Drum ID / Code</th>
                      <th className="py-3 px-3">Oil Grade</th>
                      <th className="py-3 px-3">Location</th>
                      <th className="py-3 px-3 text-right">System Litres</th>
                      <th className="py-3 px-3 text-right min-w-[160px]">Physical Counted Litres</th>
                      <th className="py-3 px-3 text-right">Variance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {lubricantDrums.map((drum, idx) => {
                      const valStr = oilAuditCounts[drum.id] ?? String(drum.remainingLitres);
                      const counted = Number(valStr);
                      const hasCounted = !Number.isNaN(counted);
                      const diff = hasCounted ? counted - drum.remainingLitres : 0;
                      return (
                        <tr key={drum.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-3 px-3 text-center font-mono text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="py-3 px-3 font-mono font-bold text-slate-900 dark:text-slate-100">
                            {drum.containerId}
                          </td>
                          <td className="py-3 px-3 font-medium text-slate-800 dark:text-slate-200">
                            {drum.oilGrade}
                          </td>
                          <td className="py-3 px-3 font-mono text-xs">
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold">
                              {drum.rackLocation}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums">
                            {drum.remainingLitres} L
                          </td>
                          <td className="py-3 px-3 text-right">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={valStr}
                              onChange={(e) => {
                                const val = e.target.value;
                                setOilAuditCounts((prev) => ({ ...prev, [drum.id]: val }));
                              }}
                              className="w-28 min-h-[36px] px-2.5 py-1 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono font-bold tabular-nums"
                            />
                          </td>
                          <td className="py-3 px-3 text-right font-mono font-bold tabular-nums">
                            {diff === 0 ? (
                              <span className="text-emerald-600 dark:text-emerald-400">0 L</span>
                            ) : diff > 0 ? (
                              <span className="text-blue-600 dark:text-blue-400">+{diff} L</span>
                            ) : (
                              <span className="text-rose-600 dark:text-rose-400">{diff} L</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {canOperate && lubricantDrums.length > 0 && (
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[44px] px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 shadow-sm"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{t('submitOilAuditBtn')}</span>
                </button>
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
