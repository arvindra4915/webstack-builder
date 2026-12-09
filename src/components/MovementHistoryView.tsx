import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type { AuditLog, Movement, MovementType, Rack } from '../types/rackstock.ts';

interface MovementHistoryViewProps {
  t: (key: TranslationKey) => string;
  movements: Movement[];
  auditLogs: AuditLog[];
  racks: Rack[];
  canViewAudit: boolean;
}

export function MovementHistoryView({
  t,
  movements,
  auditLogs,
  racks,
  canViewAudit,
}: MovementHistoryViewProps) {
  const [tab, setTab] = useState<'movements' | 'audit'>('movements');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | MovementType>('all');
  const [rackFilter, setRackFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const typeLabel = (type: MovementType): string => {
    switch (type) {
      case 'IN':
        return t('moveIn');
      case 'OUT':
        return t('moveOut');
      case 'TRANSFER_OUT':
        return t('moveTransferOut');
      case 'TRANSFER_IN':
        return t('moveTransferIn');
      case 'ADJUSTMENT':
        return t('moveAdjustment');
      case 'IMPORT':
        return t('moveImport');
      case 'DELETE':
        return t('moveDelete');
    }
  };

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (typeFilter !== 'all' && m.type !== typeFilter) return false;
      if (rackFilter && m.rackId !== rackFilter) return false;
      if (fromDate && m.createdAt && m.createdAt.slice(0, 10) < fromDate) return false;
      if (toDate && m.createdAt && m.createdAt.slice(0, 10) > toDate) return false;
      if (q) {
        const hit =
          m.partNumber.toLowerCase().includes(q) ||
          m.partDescription.toLowerCase().includes(q) ||
          m.rackCode.toLowerCase().includes(q) ||
          m.counterpartRackCode.toLowerCase().includes(q) ||
          m.referenceNo.toLowerCase().includes(q) ||
          m.remarks.toLowerCase().includes(q) ||
          m.performedByName.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [movements, typeFilter, rackFilter, fromDate, toDate, search]);

  const filteredAudit = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (!q) return true;
      return (
        log.action.toLowerCase().includes(q) ||
        log.entityType.toLowerCase().includes(q) ||
        log.summary.toLowerCase().includes(q) ||
        log.actorName.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, search]);

  return (
    <div className="space-y-6">
      <div className="rs-reveal">
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('movementsTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('movementsSubtitle')}
        </p>
      </div>

      {/* Tabs + Filters */}
      <div className="rs-reveal rs-stagger-1 space-y-3">
        {canViewAudit && (
          <div
            role="tablist"
            className="inline-flex p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'movements'}
              onClick={() => setTab('movements')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
                tab === 'movements'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t('tabMovements')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'audit'}
              onClick={() => setTab('audit')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-out active:scale-[0.98] ${
                tab === 'audit'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t('tabAuditLogs')}
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('search')}
              className="rs-input w-full min-h-[40px] pl-10 pr-3 py-2 rounded-xl text-sm"
            />
          </div>

          {tab === 'movements' && (
            <>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | MovementType)}
                className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-sm"
              >
                <option value="all">{t('filterByType')}</option>
                <option value="IN">{t('moveIn')}</option>
                <option value="OUT">{t('moveOut')}</option>
                <option value="TRANSFER_OUT">{t('moveTransferOut')}</option>
                <option value="TRANSFER_IN">{t('moveTransferIn')}</option>
                <option value="ADJUSTMENT">{t('moveAdjustment')}</option>
                <option value="IMPORT">{t('moveImport')}</option>
                <option value="DELETE">{t('moveDelete')}</option>
              </select>

              <select
                value={rackFilter}
                onChange={(e) => setRackFilter(e.target.value)}
                className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-sm"
              >
                <option value="">{t('filterByRack')}</option>
                {racks.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}
                  </option>
                ))}
              </select>

              <input
                type="date"
                aria-label={t('fromDate')}
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-xs font-mono tabular-nums"
              />
              <input
                type="date"
                aria-label={t('toDate')}
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-xs font-mono tabular-nums"
              />
            </>
          )}
        </div>
      </div>

      {/* Table Surface */}
      <div className="rs-reveal rs-stagger-2 rs-surface rounded-2xl overflow-hidden">
        {tab === 'movements' ? (
          filteredMovements.length === 0 ? (
            <p className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {t('noData')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-3.5 pl-5 pr-3 whitespace-nowrap">{t('date')}</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('status')}</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('partNumber')}</th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('rackNumber')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">{t('quantity')}</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap">
                      {t('previousBalance')} → {t('newBalance')}
                    </th>
                    <th className="py-3.5 px-3 whitespace-nowrap">{t('referenceNo')}</th>
                    <th className="py-3.5 pl-3 pr-5 whitespace-nowrap">{t('performedBy')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredMovements.map((m) => {
                    const isPositive =
                      m.type === 'IN' ||
                      m.type === 'TRANSFER_IN' ||
                      ((m.type === 'ADJUSTMENT' || m.type === 'IMPORT') && m.quantity > 0);
                    return (
                      <tr
                        key={m.id}
                        className="rs-table-row"
                      >
                        <td className="py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {m.createdAt ? new Date(m.createdAt).toLocaleString() : '—'}
                        </td>
                        <td className="py-3 px-3 text-xs font-semibold whitespace-nowrap">
                          {m.type === 'DELETE' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300 font-semibold">
                              {typeLabel(m.type)}
                            </span>
                          ) : (
                            <span
                              className={
                                isPositive
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }
                            >
                              {typeLabel(m.type)}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {m.partNumber}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                            {m.partDescription}
                          </p>
                        </td>
                        <td className="py-3 px-3 font-mono text-xs whitespace-nowrap">
                          <span>{m.rackCode}</span>
                          {m.counterpartRackCode && (
                            <span className="block text-[11px] text-slate-500">
                              ↔ {m.counterpartRackCode}
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                            isPositive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {m.quantity === 0 ? '0' : `${isPositive ? '+' : '-'}${Math.abs(m.quantity)}`}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {m.previousBalance} → {m.newBalance}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400 max-w-[180px] truncate">
                          {m.referenceNo || m.remarks || '—'}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {m.performedByName}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : filteredAudit.length === 0 ? (
          <p className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('noData')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3.5 pl-5 pr-3 whitespace-nowrap">{t('date')}</th>
                  <th className="py-3.5 px-3 whitespace-nowrap">{t('auditAction')}</th>
                  <th className="py-3.5 px-3 whitespace-nowrap">{t('auditEntity')}</th>
                  <th className="py-3.5 px-3">{t('auditSummary')}</th>
                  <th className="py-3.5 pl-3 pr-5 whitespace-nowrap">{t('performedBy')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredAudit.map((log) => (
                  <tr
                    key={log.id}
                    className="rs-table-row"
                  >
                    <td className="py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                      {log.createdAt ? new Date(log.createdAt).toLocaleString() : '—'}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs font-semibold whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-500 whitespace-nowrap">
                      {log.entityType}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300">
                      {log.summary}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {log.actorName}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
