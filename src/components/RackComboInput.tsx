import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { sanitizeRackCode } from '../lib/inputSanitizer.ts';
import {
  filterRackSuggestions,
  resolveRackSelection,
} from '../lib/rackSelectionUtils.ts';
import type { Rack } from '../types/rackstock.ts';

interface RackComboInputProps {
  t: (key: TranslationKey) => string;
  racks: readonly Rack[];
  selectedRackId: string;
  rackText: string;
  onChange: (next: { rackId: string; rackText: string }) => void;
  allowCreate?: boolean;
  allowEmpty?: boolean;
  required?: boolean;
  placeholder?: string;
  balanceByRackId?: ReadonlyMap<string, number>;
  unitLabel?: string;
  minHeightClass?: string;
  ariaLabel?: string;
}

export function RackComboInput({
  t,
  racks,
  selectedRackId,
  rackText,
  onChange,
  allowCreate = true,
  allowEmpty = false,
  required = false,
  placeholder,
  balanceByRackId,
  unitLabel = '',
  minHeightClass = 'min-h-[42px]',
  ariaLabel,
}: RackComboInputProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  const cleanCode = useMemo(() => sanitizeRackCode(rackText), [rackText]);

  const resolved = useMemo(
    () =>
      resolveRackSelection({
        inputText: rackText,
        selectedRackId,
        racks,
        allowCreate,
      }),
    [rackText, selectedRackId, racks, allowCreate]
  );

  const exactMatched = Boolean(resolved?.matchedRack);

  const suggestions = useMemo(() => {
    const list = filterRackSuggestions(racks, rackText, exactMatched);
    if (!balanceByRackId) return list;
    return [...list].sort((a, b) => {
      const balA = balanceByRackId.get(a.id) ?? 0;
      const balB = balanceByRackId.get(b.id) ?? 0;
      if (balA > 0 && balB <= 0) return -1;
      if (balB > 0 && balA <= 0) return 1;
      return a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [racks, rackText, exactMatched, balanceByRackId]);

  const handleTextChange = (raw: string) => {
    const match = resolveRackSelection({
      inputText: raw,
      racks,
      allowCreate,
    });
    onChange({
      rackId: match?.matchedRack?.id ?? '',
      rackText: raw.toUpperCase(),
    });
    setOpen(true);
  };

  const handlePickRack = (rack: Rack) => {
    onChange({
      rackId: rack.id,
      rackText: rack.code,
    });
    setOpen(false);
  };

  const handleConfirmNewRack = () => {
    if (!cleanCode) return;
    onChange({
      rackId: '',
      rackText: cleanCode,
    });
    setOpen(false);
  };

  const handleClear = () => {
    onChange({ rackId: '', rackText: '' });
    setOpen(false);
  };

  const showCreateBanner =
    allowCreate && Boolean(cleanCode) && !exactMatched;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          required={required}
          maxLength={40}
          value={rackText}
          onFocus={() => setOpen(true)}
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder={
            placeholder ??
            (allowCreate
              ? t('rackTypeOrSelectPlaceholder')
              : t('rackSearchPlaceholder'))
          }
          className={`rs-input w-full ${minHeightClass} pl-3 pr-14 py-2 rounded-xl text-sm font-mono uppercase`}
        />
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {allowEmpty && rackText.trim() !== '' && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClear}
              aria-label={t('cancel')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((prev) => !prev)}
            aria-label={t('selectRack')}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 transition-colors"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {showCreateBanner && (
        <p className="mt-1 text-[11px] font-medium text-blue-700 dark:text-blue-400">
          + {t('newRackWillAutoCreateHint')}:{' '}
          <span className="font-mono font-semibold">{cleanCode}</span>
        </p>
      )}

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 mt-1.5 z-30 rs-surface border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80"
        >
          {allowEmpty && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClear}
              className="w-full min-h-[40px] px-3 py-2 text-left text-xs text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
            >
              {t('noRackSelectedOption')}
            </button>
          )}

          {showCreateBanner && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleConfirmNewRack}
              className="w-full min-h-[42px] px-3 py-2 text-left text-xs font-semibold text-blue-700 dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/35 hover:bg-blue-100/80 dark:hover:bg-blue-900/50 flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {t('createAndUseRackPrefix')}{' '}
                <span className="font-mono font-bold">{cleanCode}</span>
              </span>
            </button>
          )}

          {suggestions.map((r) => {
            const isSelected = r.id === selectedRackId;
            const bal = balanceByRackId?.get(r.id);
            return (
              <button
                key={r.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handlePickRack(r)}
                className={`w-full min-h-[42px] px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                  isSelected
                    ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 font-semibold'
                    : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="font-mono truncate">
                  {r.code}
                  {r.name && r.name !== r.code ? (
                    <span className="font-sans text-slate-500 dark:text-slate-400">
                      {' '}
                      — {r.name}
                    </span>
                  ) : null}
                </span>
                {bal !== undefined && (
                  <span
                    className={`font-mono tabular-nums text-[11px] shrink-0 px-1.5 py-0.5 rounded ${
                      bal > 0
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {bal}
                    {unitLabel ? ` ${unitLabel}` : ''}
                  </span>
                )}
              </button>
            );
          })}

          {suggestions.length === 0 && !showCreateBanner && (
            <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
              {t('noMatchingRackFound')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
