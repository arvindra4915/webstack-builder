import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TranslationKey } from '../i18n/translations.ts';
import type { Rack, StockBalance } from '../types/rackstock.ts';
import { RS_EASE, StaggerGroup, StaggerItem } from './MotionPrimitives.tsx';

interface RacksViewProps {
  t: (key: TranslationKey) => string;
  racks: Rack[];
  balances: StockBalance[];
  canOperate: boolean;
  isAdmin: boolean;
  saving: boolean;
  openAddRequest?: number;
  onSaveRack: (input: {
    id?: string;
    code: string;
    name: string;
    zone: string;
    notes: string;
    active: boolean;
  }) => Promise<void>;
  onDeleteRack: (rack: Rack) => void;
}

export function RacksView({
  t,
  racks,
  balances,
  canOperate,
  isAdmin,
  saving,
  openAddRequest = 0,
  onSaveRack,
  onDeleteRack,
}: RacksViewProps) {
  const [rackModalOpen, setRackModalOpen] = useState(false);
  const [editingRack, setEditingRack] = useState<Rack | null>(null);
  const [rackCode, setRackCode] = useState('');
  const [rackName, setRackName] = useState('');
  const [rackZone, setRackZone] = useState('');
  const [rackNotes, setRackNotes] = useState('');
  const [rackActive, setRackActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!canOperate || openAddRequest <= 0) return;
    setEditingRack(null);
    setRackCode('');
    setRackName('');
    setRackZone('');
    setRackNotes('');
    setRackActive(true);
    setFormError(null);
    setRackModalOpen(true);
  }, [openAddRequest, canOperate]);

  const openNewRack = () => {
    setEditingRack(null);
    setRackCode('');
    setRackName('');
    setRackZone('');
    setRackNotes('');
    setRackActive(true);
    setFormError(null);
    setRackModalOpen(true);
  };

  const openEditRack = (r: Rack) => {
    setEditingRack(r);
    setRackCode(r.code);
    setRackName(r.name === r.code ? '' : r.name);
    setRackZone(r.zone);
    setRackNotes(r.notes);
    setRackActive(r.active);
    setFormError(null);
    setRackModalOpen(true);
  };

  const submitRack = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanedCode = rackCode.trim().toUpperCase();
    if (!cleanedCode) return;

    try {
      await onSaveRack({
        id: editingRack?.id,
        code: cleanedCode,
        name: rackName.trim() || cleanedCode,
        zone: rackZone,
        notes: rackNotes,
        active: rackActive,
      });
      setRackModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errorGeneric'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('racksTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('racksSubtitle')}
          </p>
        </div>

        {canOperate && (
          <button
            type="button"
            onClick={openNewRack}
            className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{t('addRack')}</span>
          </button>
        )}
      </div>

      {racks.length === 0 ? (
        <div className="rs-reveal rs-stagger-1 rs-surface rounded-2xl p-10 text-center space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('noRacksYet')}</p>
          {canOperate && (
            <button
              type="button"
              onClick={openNewRack}
              className="rs-btn-primary px-4 py-2.5 rounded-xl text-sm font-semibold"
            >
              {t('addRack')}
            </button>
          )}
        </div>
      ) : (
        <StaggerGroup className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {racks.map((rack) => {
            const rackBalances = balances.filter((b) => b.rackId === rack.id);
            const totalUnits = rackBalances.reduce((s, b) => s + b.currentBalance, 0);

            return (
              <StaggerItem key={rack.id}>
                <section className="rs-card-interactive rounded-2xl overflow-hidden flex flex-col h-full">
                  <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5">
                        <h2 className="font-mono text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                          {rack.code}
                        </h2>
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-semibold ${
                            rack.active
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-400'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              rack.active ? 'bg-emerald-500' : 'bg-slate-400'
                            }`}
                            aria-hidden="true"
                          />
                          {rack.active ? t('active') : t('inactive')}
                        </span>
                      </div>
                      {(rack.name && rack.name !== rack.code) || rack.zone ? (
                        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 truncate">
                          {[rack.name !== rack.code ? rack.name : '', rack.zone]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                      <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {rackBalances.length} {t('distinctParts')} · {totalUnits.toLocaleString()}{' '}
                        {t('unitsStored')}
                      </p>
                    </div>

                    {canOperate && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditRack(rack)}
                          aria-label={t('editRack')}
                          title={t('editRack')}
                          className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => onDeleteRack(rack)}
                            aria-label={t('delete')}
                            title={t('delete')}
                            className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {rack.notes && (
                    <p className="px-5 py-2.5 text-xs text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-800/25">
                      {rack.notes}
                    </p>
                  )}

                  {rackBalances.length === 0 ? (
                    <p className="px-5 py-4 text-xs text-slate-500 dark:text-slate-400">
                      {t('noPartsInRack')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {rackBalances.slice(0, 6).map((b) => (
                        <li
                          key={b.id}
                          className="rs-table-row px-5 py-2.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {b.partNumber}
                            </span>
                            <span className="ml-2 text-slate-500 dark:text-slate-400 truncate">
                              {b.partDescription}
                            </span>
                          </div>
                          <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                            {b.currentBalance}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </StaggerItem>
            );
          })}
        </StaggerGroup>
      )}

      {/* Add / Rename Rack Modal */}
      <AnimatePresence>
        {rackModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setRackModalOpen(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.15, ease: RS_EASE }}
              className="rs-surface w-full sm:max-w-md rounded-t-xl sm:rounded-xl"
            >
              <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
                <h2 className="text-base font-display font-semibold">
                  {editingRack ? t('editRack') : t('addRack')}
                </h2>
                <button
                  type="button"
                  onClick={() => setRackModalOpen(false)}
                  aria-label={t('close')}
                  className="min-h-[38px] min-w-[38px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={submitRack} className="p-5 space-y-4 pb-safe">
                {formError && (
                  <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                    {formError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1.5">{t('rackCode')}</label>
                    <input
                      type="text"
                      required
                      maxLength={40}
                      value={rackCode}
                      onChange={(e) => setRackCode(e.target.value.toUpperCase())}
                      placeholder="A1"
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1.5">{t('zone')}</label>
                    <input
                      type="text"
                      maxLength={80}
                      value={rackZone}
                      onChange={(e) => setRackZone(e.target.value)}
                      className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">{t('rackName')}</label>
                  <input
                    type="text"
                    maxLength={100}
                    value={rackName}
                    onChange={(e) => setRackName(e.target.value)}
                    placeholder="A1"
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">{t('notes')}</label>
                  <input
                    type="text"
                    maxLength={300}
                    value={rackNotes}
                    onChange={(e) => setRackNotes(e.target.value)}
                    className="rs-input w-full min-h-[42px] px-3 py-2 rounded-xl text-sm"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rackActive}
                    onChange={(e) => setRackActive(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>{t('active')}</span>
                </label>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRackModalOpen(false)}
                    className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50"
                  >
                    {saving ? t('saving') : t('save')}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
