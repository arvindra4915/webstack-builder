import { getIstDateIso } from './dateUtils.ts';

export type SeasonalEventId =
  | 'new_year'
  | 'makar_sankranti'
  | 'republic_day'
  | 'independence_day'
  | 'gandhi_jayanti'
  | 'christmas';

export type SeasonalPosterTone = 'dark' | 'light';

export interface SeasonalEventDefinition {
  id: SeasonalEventId;
  /** Inclusive start MM-DD in IST (supports wrapping across year-end, e.g. 12-29 to 01-01) */
  startMonthDay: string;
  /** Inclusive end MM-DD in IST */
  endMonthDay: string;
  posterTone: SeasonalPosterTone;
  accentColor: string;
  kickerEn: string;
  kickerHi: string;
  titleTemplateEn: string;
  titleTemplateHi: string;
}

export interface ActiveSeasonalEvent {
  id: SeasonalEventId;
  /** Stable key per event occurrence (e.g. `new_year-2027`, `republic_day-2027`) */
  occurrenceKey: string;
  posterTone: SeasonalPosterTone;
  accentColor: string;
  kickerEn: string;
  kickerHi: string;
  title: string;
  titleHi: string;
  /** Inclusive start/end IST YYYY-MM-DD strings for this occurrence */
  startDateIst: string;
  endDateIst: string;
}

/**
 * Automatic annual event calendar evaluated in IST (Asia/Kolkata).
 * Each poster activates at 00:00 IST on startMonthDay and auto-removes
 * at 00:00 IST the day after endMonthDay.
 */
export const SEASONAL_EVENTS: readonly SeasonalEventDefinition[] = [
  {
    id: 'new_year',
    startMonthDay: '12-29',
    endMonthDay: '01-01',
    posterTone: 'dark',
    accentColor: '#fbbf24',
    kickerEn: 'New Year Celebration',
    kickerHi: 'नव वर्ष शुभकामनाएं',
    titleTemplateEn: 'Happy New Year {year}',
    titleTemplateHi: 'नया साल मुबारक {year}',
  },
  {
    id: 'makar_sankranti',
    startMonthDay: '01-14',
    endMonthDay: '01-14',
    posterTone: 'light',
    accentColor: '#ea580c',
    kickerEn: 'Festival of Harvest & Sky',
    kickerHi: 'उत्तरायण पर्व',
    titleTemplateEn: 'Happy Makar Sankranti',
    titleTemplateHi: 'मकर संक्रांति की शुभकामनाएं',
  },
  {
    id: 'republic_day',
    startMonthDay: '01-26',
    endMonthDay: '01-26',
    posterTone: 'light',
    accentColor: '#ff9933',
    kickerEn: '26 January · India',
    kickerHi: '26 जनवरी · भारत',
    titleTemplateEn: 'Happy Republic Day',
    titleTemplateHi: 'गणतंत्र दिवस की शुभकामनाएं',
  },
  {
    id: 'independence_day',
    startMonthDay: '08-15',
    endMonthDay: '08-15',
    posterTone: 'light',
    accentColor: '#138808',
    kickerEn: '15 August · India',
    kickerHi: '15 अगस्त · भारत',
    titleTemplateEn: 'Happy Independence Day',
    titleTemplateHi: 'स्वतंत्रता दिवस की शुभकामनाएं',
  },
  {
    id: 'gandhi_jayanti',
    startMonthDay: '10-02',
    endMonthDay: '10-02',
    posterTone: 'light',
    accentColor: '#15803d',
    kickerEn: '2 October',
    kickerHi: '2 अक्टूबर',
    titleTemplateEn: 'Gandhi Jayanti',
    titleTemplateHi: 'गांधी जयंती',
  },
  {
    id: 'christmas',
    startMonthDay: '12-25',
    endMonthDay: '12-25',
    posterTone: 'dark',
    accentColor: '#fbbf24',
    kickerEn: '25 December',
    kickerHi: '25 दिसंबर',
    titleTemplateEn: 'Merry Christmas',
    titleTemplateHi: 'क्रिसमस की शुभकामनाएं',
  },
];

function isMonthDayInRange(mmdd: string, start: string, end: string): boolean {
  if (start <= end) {
    return mmdd >= start && mmdd <= end;
  }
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
      posterTone: event.posterTone,
      accentColor: event.accentColor,
      kickerEn: event.kickerEn,
      kickerHi: event.kickerHi,
      title: event.titleTemplateEn.replace('{year}', String(displayYear)),
      titleHi: event.titleTemplateHi.replace('{year}', String(displayYear)),
      startDateIst: `${startYear}-${event.startMonthDay}`,
      endDateIst: `${endYear}-${event.endMonthDay}`,
    };
  }

  return null;
}

/**
 * Returns milliseconds until the next 00:00:01 IST so an open login page
 * automatically switches or clears its event poster right after midnight IST.
 */
export function getMsUntilNextIstMidnight(date: Date = new Date()): number {
  const safeMs = Number.isNaN(date.getTime()) ? Date.now() : date.getTime();
  const istOffsetMs = 330 * 60_000;
  const dayMs = 86_400_000;
  const istNowMs = safeMs + istOffsetMs;
  const elapsedTodayMs = ((istNowMs % dayMs) + dayMs) % dayMs;
  const remainingMs = dayMs - elapsedTodayMs;
  return Math.max(1_000, remainingMs + 1_000);
}
