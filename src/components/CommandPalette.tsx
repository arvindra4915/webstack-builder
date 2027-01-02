import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Package, RefreshCw, Search, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TranslationKey } from '../i18n/translations.ts';
import { useBarcodeInputHandlers } from '../lib/hidBarcode.ts';
import {
  partMatchesSearchQuery,
  resolveSupersessionInfo,
} from '../lib/partLinkingUtils.ts';
import type {
  Language,
  NavSection,
  Part,
  Rack,
  StockBalance,
  UserProfile,
} from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  t: (key: TranslationKey) => string;
  language: Language;
  user: UserProfile;
  parts: Part[];
  racks: Rack[];
  balances?: StockBalance[];
  onNavigate: (section: NavSection) => void;
  onSelectRack: (rackId: string) => void;
  onQuickSearchPart: (partNumber: string) => void;
  onJumpOperation: (op: 'IN' | 'OUT' | 'TRANSFER', partId: string, rackId?: string) => void;
  onOpenScanner?: () => void;
  canOperate: boolean;
}

export function CommandPalette({
  isOpen,
  onClose,
  t,
  language,
  parts,
  balances = [],
  onQuickSearchPart,
  onJumpOperation,
  onOpenScanner,
  canOperate,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 25);
    }
  }, [isOpen]);

  const barcodeHandlers = useBarcodeInputHandlers({
    value: query,
    onValueChange: setQuery,
    onParsed: (parsed) => setQuery(parsed.partNumber),
    mode: 'search',
    language,
  });

  const balByPart = useMemo(() => {
    const map = new Map<string, StockBalance[]>();
    for (const b of balances) {
      const arr = map.get(b.partId);
      if (arr) arr.push(b);
      else map.set(b.partId, [b]);
    }
    return map;
  }, [balances]);

  const matches = useMemo(() => {
    const q = query.trim();
    if (!q || q.includes('#')) return [];
    const found = parts.filter((p) => partMatchesSearchQuery(p, q, balByPart.get(p.id)));
    return found.slice(0, 20).map((part) => {
      const rackBals = (balByPart.get(part.id) ?? []).filter((b) => b.currentBalance > 0);
      const allRackBals = balByPart.get(part.id) ?? [];
      const total = allRackBals.reduce((acc, b) => acc + (Number(b.currentBalance) || 0), 0);
      const supersession = resolveSupersessionInfo({ part }, parts, balances);
      return { part, rackBals, allRackBals, total, supersession };
    });
  }, [balByPart, balances, parts, query]);

  const querySupersession = useMemo(() => {
    const q = query.trim();
    if (!q || q.includes('#')) return null;
    const info = resolveSupersessionInfo({ query: q }, parts, balances);
    return info.isSuperseded && !info.sourcePart ? info : null;
  }, [balances, parts, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    barcodeHandlers.onKeyDown(e);
    if (e.defaultPrevented) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (matches.length === 0 ? 0 : (prev + 1) % matches.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        matches.length === 0 ? 0 : (prev - 1 + matches.length) % matches.length
      );
    } else if (e.key === 'Enter' && matches[activeIndex]) {
      e.preventDefault();
      onQuickSearchPart(matches[activeIndex].part.partNumber);
      onClose();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: RS_EASE }}
          className="fixed inset-0 z-[70] flex items-start justify-center pt-[8vh] sm:pt-[11vh] px-3 sm:px-4 bg-slate-950/55 backdrop-blur-xs print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={language === 'hi' ? 'पार्ट्स खोजें' : 'Search Parts'}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.985 }}
            transition={{ duration: 0.15, ease: RS_EASE }}
            className="w-full max-w-2xl bg-white dark:bg-[#0f172a]/95 dark:backdrop-blur-xl border border-slate-200 dark:border-white/12 rounded-2xl shadow-2xl overflow-hidden"
          >
            {/* Dedicated Parts Search Input */}
            <div className="flex items-center gap-2 px-3.5 py-3 border-b border-slate-200 dark:border-white/10">
              <Search className="w-4 h-4 text-orange-500 shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                inputMode="search"
                autoComplete="off"
                value={query}
                onChange={barcodeHandlers.onChange}
                onPaste={barcodeHandlers.onPaste}
                onKeyDown={handleKeyDown}
                placeholder={
                  language === 'hi'
                    ? 'पार्ट नंबर, नाम, बारकोड या रैक (A1) खोजें...'
                    : 'Search part number, name, barcode, or rack (A1)...'
                }
                className="flex-1 min-w-0 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/10 transition-colors"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
              {onOpenScanner && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenScanner();
                  }}
                  title={language === 'hi' ? 'कैमरा से बारकोड स्कैन करें' : 'Scan barcode with camera'}
                  aria-label={language === 'hi' ? 'कैमरा से बारकोड स्कैन करें' : 'Scan barcode with camera'}
                  className="p-1.5 rounded-lg text-emerald-600 bg-emerald-500/10 hover:bg-emerald-500/20 dark:text-emerald-400 border border-emerald-500/20 transition-colors shrink-0"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label={t('close')}
                className="px-2 py-1 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors shrink-0"
              >
                {language === 'hi' ? 'बंद' : 'Close'}
              </button>
            </div>

            {/* Results Body — Pure Parts Lookup (No Page Navigation Links) */}
            <div className="max-h-[60vh] overflow-y-auto">
              {query.trim().length === 0 ? (
                <div className="px-5 py-10 text-center">
                  <div className="w-11 h-11 mx-auto rounded-2xl bg-orange-500/10 text-orange-500 flex items-center justify-center mb-3">
                    <Package className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {language === 'hi'
                      ? 'पार्ट नंबर या नाम टाइप करें'
                      : 'Find any spare part & rack instantly'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                    {language === 'hi'
                      ? 'पार्ट नंबर, विवरण, बारकोड, वैकल्पिक नंबर या रैक कोड लिखें — तुरंत स्टॉक और रैक लोकेशन दिखेगा।'
                      : 'Type a part number, description, barcode, alternate code, or rack location to see live stock and racks.'}
                  </p>
                  <p className="mt-3 text-[11px] font-mono text-slate-400 dark:text-slate-500">
                    {parts.length.toLocaleString()}{' '}
                    {language === 'hi' ? 'पार्ट्स उपलब्ध' : 'parts in catalog'}
                  </p>
                </div>
              ) : (
                <div className="p-2 space-y-1.5">
                  {querySupersession && (
                    <div className="rounded-xl border border-amber-300/70 dark:border-amber-500/35 bg-amber-50 dark:bg-amber-950/35 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 min-w-0">
                        <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          <strong className="font-mono">{query.trim()}</strong>{' '}
                          {t('supersededByPrefix')}{' '}
                          <strong className="font-mono">
                            {querySupersession.replacementPartNumber}
                          </strong>
                          {querySupersession.replacementPart
                            ? ` — ${querySupersession.replacementStock} ${
                                querySupersession.replacementRackText
                                  ? `(${querySupersession.replacementRackText})`
                                  : ''
                              }`
                            : ''}
                        </span>
                      </div>
                      {querySupersession.replacementPart && (
                        <button
                          type="button"
                          onClick={() => setQuery(querySupersession.replacementPartNumber)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-semibold shrink-0"
                        >
                          {t('switchToReplacementBtn')}
                        </button>
                      )}
                    </div>
                  )}

                  {matches.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                      {language === 'hi'
                        ? `"${query.trim()}" से कोई पार्ट नहीं मिला`
                        : `No parts found matching "${query.trim()}"`}
                    </div>
                  ) : (
                    matches.map(({ part, rackBals, total, supersession }, idx) => {
                      const active = idx === activeIndex;
                      return (
                        <div
                          key={part.id}
                          onMouseEnter={() => setActiveIndex(idx)}
                          className={`rounded-xl px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border transition-colors ${
                            active
                              ? 'bg-orange-50/80 dark:bg-blue-500/12 border-orange-200 dark:border-blue-400/35'
                              : 'bg-slate-50/60 dark:bg-white/[0.02] border-transparent hover:border-slate-200 dark:hover:border-white/10'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onQuickSearchPart(part.partNumber);
                              onClose();
                            }}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                                {part.partNumber}
                              </span>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-bold tabular-nums ${
                                  total > 0
                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20'
                                    : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/20'
                                }`}
                              >
                                {total} {part.unit || 'NOS'}
                              </span>
                              {supersession.isSuperseded && (
                                <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                  {t('badgeSuperseded')}
                                </span>
                              )}
                              {supersession.hasInStockAlternate && (
                                <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                                  {t('badgeAltAvailable')}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-0.5">
                              {part.description}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {rackBals.length === 0 ? (
                                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                  {t('noRacksStocked')}
                                </span>
                              ) : (
                                rackBals.map((b) => (
                                  <span
                                    key={b.id}
                                    className="inline-flex items-center px-2 py-0.5 rounded-md bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10 text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-200"
                                  >
                                    {b.rackCode}: {b.currentBalance}
                                  </span>
                                ))
                              )}
                            </div>
                          </button>

                          {canOperate && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  onJumpOperation('IN', part.id, rackBals[0]?.rackId);
                                  onClose();
                                }}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                {t('quickIn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onJumpOperation('OUT', part.id, rackBals[0]?.rackId);
                                  onClose();
                                }}
                                className="px-3 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 dark:bg-white/10 dark:hover:bg-white/20 text-slate-800 dark:text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                {t('quickOut')}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
