import { getIstDateIso } from './dateUtils.ts';

export type SeasonalEffectStyle = 'new_year' | 'tricolor' | 'snow' | 'confetti';

export interface SeasonalEventDefinition {
  id: string;
  /** Inclusive start MM-DD in IST (supports wrapping across year-end, e.g. 12-29 to 01-01) */
  startMonthDay: string;
  /** Inclusive end MM-DD in IST */
  endMonthDay: string;
  style: SeasonalEffectStyle;
  colors: string[];
  accentColor: string;
  emoji: string;
  titleTemplate: string;
}

export interface ActiveSeasonalEvent {
  id: string;
  /** Stable key per event occurrence (e.g. `new_year-2027`, `republic_day-2027`) */
  occurrenceKey: string;
  style: SeasonalEffectStyle;
  colors: string[];
  accentColor: string;
  emoji: string;
  title: string;
  /** Inclusive start/end IST YYYY-MM-DD strings for this occurrence */
  startDateIst: string;
  endDateIst: string;
}

/**
 * Automatic annual event calendar evaluated in IST (Asia/Kolkata).
 * Every event turns on at 00:00 IST on startMonthDay and auto-removes
 * at 00:00 IST the day after endMonthDay.
 */
export const SEASONAL_EVENTS: readonly SeasonalEventDefinition[] = [
  {
    id: 'new_year',
    startMonthDay: '12-29',
    endMonthDay: '01-01',
    style: 'new_year',
    colors: ['#f59e0b', '#fbbf24', '#fde68a', '#38bdf8', '#e2e8f0', '#fb7185'],
    accentColor: '#f59e0b',
    emoji: '🎉',
    titleTemplate: 'Happy New Year {year}',
  },
  {
    id: 'makar_sankranti',
    startMonthDay: '01-14',
    endMonthDay: '01-14',
    style: 'confetti',
    colors: ['#f97316', '#fb923c', '#facc15', '#ef4444', '#fde047'],
    accentColor: '#f97316',
    emoji: '🪁',
    titleTemplate: 'Happy Makar Sankranti',
  },
  {
    id: 'republic_day',
    startMonthDay: '01-26',
    endMonthDay: '01-26',
    style: 'tricolor',
    colors: ['#ff9933', '#ffffff', '#138808', '#1d4ed8'],
    accentColor: '#ff9933',
    emoji: '🇮🇳',
    titleTemplate: 'Happy Republic Day',
  },
  {
    id: 'independence_day',
    startMonthDay: '08-15',
    endMonthDay: '08-15',
    style: 'tricolor',
    colors: ['#ff9933', '#ffffff', '#138808', '#1d4ed8'],
    accentColor: '#138808',
    emoji: '🇮🇳',
    titleTemplate: 'Happy Independence Day',
  },
  {
    id: 'gandhi_jayanti',
    startMonthDay: '10-02',
    endMonthDay: '10-02',
    style: 'tricolor',
    colors: ['#ff9933', '#ffffff', '#138808'],
    accentColor: '#138808',
    emoji: '🕊️',
    titleTemplate: 'Gandhi Jayanti',
  },
  {
    id: 'christmas',
    startMonthDay: '12-25',
    endMonthDay: '12-25',
    style: 'snow',
    colors: ['#e2e8f0', '#ffffff', '#bae6fd', '#ef4444', '#16a34a', '#fbbf24'],
    accentColor: '#ef4444',
    emoji: '🎄',
    titleTemplate: 'Merry Christmas',
  },
];

function isMonthDayInRange(mmdd: string, start: string, end: string): boolean {
  if (start <= end) {
    return mmdd >= start && mmdd <= end;
  }
  // Wraps across Dec -> Jan (e.g. 12-29 .. 01-01)
  return mmdd >= start || mmdd <= end;
}

export function getActiveSeasonalEvent(date: Date = new Date()): ActiveSeasonalEvent | null {
  const istIso = getIstDateIso(date);
  const year = Number(istIso.slice(0, 4));
  const mmdd = istIso.slice(5, 10);

  for (const event of SEASONAL_EVENTS) {
    if (!isMonthDayInRange(mmdd, event.startMonthDay, event.endMonthDay)) {
      continue;
    }

    const wrapsYear = event.startMonthDay > event.endMonthDay;
    const isInDecemberTail = wrapsYear && mmdd >= event.startMonthDay;
    const displayYear = isInDecemberTail ? year + 1 : year;
    const startYear = wrapsYear ? displayYear - 1 : year;
    const endYear = wrapsYear ? displayYear : year;

    return {
      id: event.id,
      occurrenceKey: `${event.id}-${displayYear}`,
      style: event.style,
      colors: event.colors,
      accentColor: event.accentColor,
      emoji: event.emoji,
      title: event.titleTemplate.replace('{year}', String(displayYear)),
      startDateIst: `${startYear}-${event.startMonthDay}`,
      endDateIst: `${endYear}-${event.endMonthDay}`,
    };
  }

  return null;
}

/**
 * Returns milliseconds until the next 00:00:01 IST so an open tab
 * automatically activates or removes an event right after midnight IST.
 */
export function getMsUntilNextIstMidnight(date: Date = new Date()): number {
  const safeMs = Number.isNaN(date.getTime()) ? Date.now() : date.getTime();
  const istOffsetMs = 330 * 60_000;
  const dayMs = 86_400_000;
  const istNowMs = safeMs + istOffsetMs;
  const elapsedTodayMs = ((istNowMs % dayMs) + dayMs) % dayMs;
  const remainingMs = dayMs - elapsedTodayMs;
  // Add a 1s buffer past midnight so getIstDateIso cleanly flips to the new day
  return Math.max(1_000, remainingMs + 1_000);
}
