import { useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, Lock, Upload } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import {
  EXCEL_EXPORT_COLUMNS,
  buildReconciliationPreview,
  downloadCsvImportTemplate,
  downloadExcelImportTemplate,
  exportInventoryToCsv,
  exportInventoryToExcel,
  parseExcelFile,
} from '../lib/excelUtils.ts';
import type {
  ExcelReconciliationItem,
  Language,
  LubricantDrum,
  Part,
  Rack,
  StockBalance,
} from '../types/rackstock.ts';

interface ExcelViewProps {
  t: (key: TranslationKey) => string;
  language?: Language;
  parts: Part[];
  racks: Rack[];
  balances: StockBalance[];
  lubricantDrums?: LubricantDrum[];
  canOperate: boolean;
  isAdmin?: boolean;
  saving: boolean;
  onApplyReconciliation: (items: ExcelReconciliationItem[]) => Promise<void>;
  onExcelExported?: () => void;
}

export function ExcelView({
  t,
  language = 'en',
  parts,
  racks,
  balances,
  lubricantDrums = [],
  canOperate,
  isAdmin = true,
  saving,
  onApplyReconciliation,
  onExcelExported,
}: ExcelViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<ExcelReconciliationItem[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);

  const summary = useMemo(() => {
    if (!preview) return null;
    return {
      createNew: preview.filter((i) => i.action === 'create_new').length,
      increase: preview.filter((i) => i.action === 'increase').length,
      decrease: preview.filter((i) => i.action === 'decrease').length,
      minOnly: preview.filter((i) => i.action === 'min_only').length,
      unchanged: preview.filter((i) => i.action === 'unchanged').length,
      invalid: preview.filter((i) => i.action === 'invalid').length,
      actionable: preview.filter(
        (i) => i.action !== 'invalid' && i.action !== 'unchanged'
      ).length,
    };
  }, [preview]);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setParseError(null);
    setFileName(file.name);
    try {
      const rows = await parseExcelFile(file, language);
      const items = buildReconciliationPreview(rows, parts, racks, balances, language);
      setPreview(items);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : t('errorGeneric'));
      setPreview(null);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    await onApplyReconciliation(preview);
    setPreview(null);
    setFileName('');
  };

  const actionLabel = (action: ExcelReconciliationItem['action']) => {
    switch (action) {
      case 'create_new':
        return t('reconcileActionCreate');
      case 'increase':
        return t('reconcileActionIncrease');
      case 'decrease':
        return t('reconcileActionDecrease');
      case 'min_only':
        return t('reconcileActionMinOnly');
      case 'unchanged':
        return t('reconcileActionUnchanged');
      case 'invalid':
        return t('reconcileActionInvalid');
    }
  };

  const actionColor = (action: ExcelReconciliationItem['action']) => {
    switch (action) {
      case 'create_new':
        return 'text-blue-700 dark:text-blue-400';
      case 'increase':
        return 'text-emerald-700 dark:text-emerald-400';
      case 'decrease':
        return 'text-amber-700 dark:text-amber-400';
      case 'min_only':
        return 'text-slate-700 dark:text-slate-300';
      case 'unchanged':
        return 'text-slate-400';
      case 'invalid':
        return 'text-red-700 dark:text-red-400';
    }
  };

  return (
    <div className="space-y-6">
      <div className="rs-reveal">
        <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {t('excelTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('excelSubtitle')}
        </p>
      </div>

      {/* Export & Import Cards */}
      <div className="rs-reveal rs-stagger-1 grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Export */}
        <section className="rs-card-interactive rounded-md p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5 text-blue-700 dark:text-blue-400">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200/60 dark:border-blue-800/50 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('exportCardTitle')}
              </h2>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('exportCardDesc')}
            </p>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400 pt-1">
              {EXCEL_EXPORT_COLUMNS.join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                exportInventoryToExcel(balances, parts, 'rackstock-inventory.xlsx', lubricantDrums);
                onExcelExported?.();
              }}
              className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>{t('downloadExcelBtn')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                exportInventoryToCsv(balances, parts, 'rackstock-inventory.csv', lubricantDrums);
                onExcelExported?.();
              }}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/40 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>{t('downloadCsvBtn')}</span>
            </button>
            <button
              type="button"
              onClick={downloadExcelImportTemplate}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
            >
              {t('downloadTemplateBtn')}
            </button>
            <button
              type="button"
              onClick={() => downloadCsvImportTemplate()}
              className="rs-btn-secondary min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
            >
              {t('downloadCsvTemplateBtn')}
            </button>
          </div>
        </section>

        {/* Import */}
        <section className="rs-card-interactive rounded-md p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5 text-blue-700 dark:text-blue-400">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200/60 dark:border-blue-800/50 flex items-center justify-center shrink-0">
                <Upload className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('importCardTitle')}
              </h2>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('importCardDesc')}
            </p>
          </div>

          {!canOperate || !isAdmin ? (
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Lock className="w-4 h-4 shrink-0" />
              <span>
                {!canOperate
                  ? t('operatorOnlyBody')
                  : language === 'hi'
                    ? 'Excel से डायरेक्ट स्टॉक एडजस्ट करने के लिए Admin अनुमति आवश्यक है।'
                    : 'Only Store Admin can import Excel files to directly adjust stock.'}
              </span>
            </div>
          ) : (
            <div className="space-y-3">
              {parseError && (
                <p className="text-xs text-red-700 dark:text-red-400">{parseError}</p>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain,application/octet-stream"
                onChange={(e) => void handleFileChange(e.target.files?.[0])}
                className="block w-full text-xs text-slate-500 dark:text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 dark:file:bg-blue-950/60 dark:file:text-blue-300 hover:file:bg-blue-100 dark:hover:file:bg-blue-900/60 file:transition-colors cursor-pointer"
              />
              {fileName && (
                <p className="text-xs font-mono text-slate-600 dark:text-slate-400">
                  {t('selectedLabel')} {fileName}
                </p>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Reconciliation Preview Table */}
      {preview && summary && (
        <section className="rs-reveal rs-surface rounded-md overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {t('reconciliationTitle')} · {fileName}
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {t('reconcileNew')}: {summary.createNew} · {t('reconcileIncrease')}:{' '}
                {summary.increase} · {t('reconcileDecrease')}: {summary.decrease} ·{' '}
                {t('reconcileMinOnly')}: {summary.minOnly} · {t('reconcileUnchanged')}:{' '}
                {summary.unchanged} · {t('reconcileErrors')}: {summary.invalid}
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setFileName('');
                }}
                className="rs-btn-secondary min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap"
              >
                {t('clearPreview')}
              </button>
              <button
                type="button"
                disabled={saving || !isAdmin || summary.actionable === 0}
                onClick={() => void handleApply()}
                className="rs-btn-primary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap disabled:opacity-50"
              >
                {saving
                  ? t('applyingChanges')
                  : `${t('applyReconciliation')} (${summary.actionable})`}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 pl-5 pr-3">{t('status')}</th>
                  <th className="py-3 px-3">{t('partNumber')}</th>
                  <th className="py-3 px-3">{t('partDescription')}</th>
                  <th className="py-3 px-3">{t('rackNumber')}</th>
                  <th className="py-3 px-3 text-right">{t('previousBalance')}</th>
                  <th className="py-3 px-3 text-right">{t('newBalance')}</th>
                  <th className="py-3 pl-3 pr-5 text-right">{t('minimumStock')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {preview.map((item) => (
                  <tr key={`${item.row.rowIndex}-${item.row.partNumber}`} className="rs-table-row">
                    <td className="py-3 pl-5 pr-3 text-xs font-semibold whitespace-nowrap">
                      <span className={actionColor(item.action)}>
                        {actionLabel(item.action)}
                      </span>
                      {item.errorReason && (
                        <span className="block text-[11px] text-red-600 dark:text-red-400">
                          {item.errorReason}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs font-semibold">
                      {item.row.partNumber || '—'}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300">
                      {item.row.partDescription || '—'}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs">
                      {item.row.rackCode || '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-500">
                      {item.existingBalance ?? '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums">
                      {Number.isNaN(item.row.targetBalance) ? '—' : item.row.targetBalance}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono text-xs tabular-nums">
                      {Number.isNaN(item.row.minStock) ? '—' : item.row.minStock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
