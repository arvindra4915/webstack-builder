import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Clock,
  DatabaseBackup,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Package,
  Search,
  Settings,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TranslationKey } from '../i18n/translations.ts';
import { isAdminRole } from '../lib/inventoryService.ts';
import { partMatchesSearchQuery } from '../lib/partLinkingUtils.ts';
import { compareNatural } from '../lib/sortUtils.ts';
import type { Language, NavSection, Part, Rack, UserProfile } from '../types/rackstock.ts';
import { RS_EASE } from './MotionPrimitives.tsx';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  t: (key: TranslationKey) => string;
  language: Language;
  user: UserProfile;
  parts: Part[];
  racks: Rack[];
  onNavigate: (section: NavSection) => void;
  onSelectRack: (rackId: string) => void;
  onQuickSearchPart: (partNumber: string) => void;
  onJumpOperation: (op: 'IN' | 'OUT' | 'TRANSFER', partId: string) => void;
  canOperate: boolean;
}

interface CommandItem {
  id: string;
  group: 'nav' | 'rack' | 'part';
  title: string;
  subtitle?: string;
  icon: typeof Search;
  onSelect: () => void;
}

export function CommandPalette({
  isOpen,
  onClose,
  t,
  language,
  user,
  parts,
  racks,
  onNavigate,
  onSelectRack,
  onQuickSearchPart,
  onJumpOperation,
  canOperate,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const admin = isAdminRole(user.role);

    const navDefs: Array<{ id: NavSection; label: string; icon: typeof Search; kw: string }> = [
      { id: 'dashboard', label: t('navDashboard'), icon: LayoutDashboard, kw: 'home overview' },
      { id: 'inventory', label: t('navInventory'), icon: Package, kw: 'parts catalog stock' },
      { id: 'adjustmentRequests', label: t('navAdjustmentRequests'), icon: ClipboardCheck, kw: 'physical request approve adjust stock' },
      { id: 'vehicleRegister', label: t('navVehicleRegister'), icon: Truck, kw: 'job card estimate vehicle' },
      { id: 'reorderPo', label: t('navReorderPo'), icon: ClipboardList, kw: 'po low stock order' },
      { id: 'fsnAgeing', label: t('navFsnAgeing'), icon: Clock, kw: 'dead slow fast ageing' },
      { id: 'audit', label: t('navAuditTasks'), icon: ClipboardCheck, kw: 'physical audit oil check' },
      { id: 'movements', label: t('navMovements'), icon: History, kw: 'ledger history' },
      { id: 'reports', label: t('navReports'), icon: BarChart3, kw: 'analytics report' },
      { id: 'excel', label: t('navExcel'), icon: FileSpreadsheet, kw: 'import export sheet' },
      ...(admin
        ? [
            { id: 'operations' as NavSection, label: t('navOperations'), icon: ArrowLeftRight, kw: 'in out transfer adjust' },
            { id: 'users' as NavSection, label: t('navUsers'), icon: Users, kw: 'staff approvals roles' },
            { id: 'backup' as NavSection, label: t('navBackup'), icon: DatabaseBackup, kw: 'restore json backup' },
          ]
        : []),
      { id: 'settings', label: t('navSettings'), icon: Settings, kw: 'company logo profile theme' },
    ];

    const out: CommandItem[] = [];

    for (const nav of navDefs) {
      if (!q || nav.label.toLowerCase().includes(q) || nav.kw.includes(q)) {
        out.push({
          id: `nav:${nav.id}`,
          group: 'nav',
          title: nav.label,
          subtitle: language === 'hi' ? 'पेज खोलें' : 'Go to page',
          icon: nav.icon,
          onSelect: () => {
            onNavigate(nav.id);
            onClose();
          },
        });
      }
    }

    const sortedRacks = racks
      .slice()
      .sort((a, b) => compareNatural(a.code, b.code))
      .filter(
        (r) =>
          !q ||
          r.code.toLowerCase().includes(q) ||
          (r.name && r.name.toLowerCase().includes(q)) ||
          (r.zone && r.zone.toLowerCase().includes(q))
      )
      .slice(0, q ? 8 : 4);

    for (const r of sortedRacks) {
      out.push({
        id: `rack:${r.id}`,
        group: 'rack',
        title: `${t('rack')} ${r.code}`,
        subtitle: [r.name !== r.code ? r.name : '', r.zone].filter(Boolean).join(' · ') || undefined,
        icon: Boxes,
        onSelect: () => {
          onSelectRack(r.id);
          onClose();
        },
      });
    }

    if (q.length >= 2) {
      const matchedParts = parts
        .filter((p) => partMatchesSearchQuery(p, q))
        .slice(0, 8);
      for (const p of matchedParts) {
        out.push({
          id: `part:${p.id}`,
          group: 'part',
          title: p.partNumber,
          subtitle: p.description,
          icon: Package,
          onSelect: () => {
            if (canOperate && q.startsWith('in ')) {
              onJumpOperation('IN', p.id);
            } else {
              onQuickSearchPart(p.partNumber);
            }
            onClose();
          },
        });
      }
    }

    return out;
  }, [
    canOperate,
    language,
    onClose,
    onJumpOperation,
    onNavigate,
    onQuickSearchPart,
    onSelectRack,
    parts,
    query,
    racks,
    t,
    user.role,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (items.length === 0 ? 0 : (prev + 1) % items.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        items.length === 0 ? 0 : (prev - 1 + items.length) % items.length
      );
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      items[activeIndex].onSelect();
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
          className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4 bg-slate-950/45 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={language === 'hi' ? 'क्विक सर्च' : 'Quick Jump'}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.99 }}
            transition={{ duration: 0.14, ease: RS_EASE }}
            className="w-full max-w-xl bg-white dark:bg-[#111827] border border-slate-300 dark:border-slate-700 rounded-md shadow-xl overflow-hidden"
          >
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800">
              <Search className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  language === 'hi'
                    ? 'पार्ट नंबर, रैक (A1), या पेज खोजें...'
                    : 'Jump to part number, rack (A1), or page...'
                }
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                aria-label={t('close')}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[340px] overflow-y-auto p-1.5">
              {items.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t('noData')}
                </div>
              ) : (
                items.map((item, idx) => {
                  const Icon = item.icon;
                  const active = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.onSelect}
                      className={`w-full px-3 py-2 rounded-md flex items-center gap-3 text-left transition-colors ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold truncate">{item.title}</div>
                        {item.subtitle && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                      <span className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 shrink-0">
                        {item.group === 'rack'
                          ? t('rack')
                          : item.group === 'part'
                            ? language === 'hi'
                              ? 'पार्ट'
                              : 'Part'
                            : ''}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-3.5 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>↑↓ Navigate · Enter Open · Esc Close</span>
              <span className="font-mono">Ctrl + K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
