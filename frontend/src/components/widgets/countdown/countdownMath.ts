import { formatLunarShort, formatWeekday, getLunarDate } from '@/utils/lunar';

export const ACCENT_SWATCHES = [
  '#0ea5e9',
  '#f43f5e',
  '#f97316',
  '#10b981',
  '#8b5cf6',
  '#eab308',
] as const;

export interface HolidayPreset {
  id: string;
  label: string;
  title: string;
  month: number;
  day: number;
  isLunar: boolean;
  repeatYearly: boolean;
  accentColor: string;
}

export const HOLIDAY_PRESETS: readonly HolidayPreset[] = [
  {
    id: 'new-year',
    label: '元旦',
    title: '元旦',
    month: 1,
    day: 1,
    isLunar: false,
    repeatYearly: true,
    accentColor: '#0ea5e9',
  },
  {
    id: 'spring-festival',
    label: '春节',
    title: '春节',
    month: 1,
    day: 1,
    isLunar: true,
    repeatYearly: true,
    accentColor: '#f43f5e',
  },
  {
    id: 'qingming',
    label: '清明',
    title: '清明节',
    month: 4,
    day: 4,
    isLunar: false,
    repeatYearly: true,
    accentColor: '#10b981',
  },
  {
    id: 'labor-day',
    label: '劳动节',
    title: '劳动节',
    month: 5,
    day: 1,
    isLunar: false,
    repeatYearly: true,
    accentColor: '#f97316',
  },
  {
    id: 'dragon-boat',
    label: '端午',
    title: '端午节',
    month: 5,
    day: 5,
    isLunar: true,
    repeatYearly: true,
    accentColor: '#10b981',
  },
  {
    id: 'mid-autumn',
    label: '中秋',
    title: '中秋节',
    month: 8,
    day: 15,
    isLunar: true,
    repeatYearly: true,
    accentColor: '#eab308',
  },
  {
    id: 'national-day',
    label: '国庆',
    title: '国庆节',
    month: 10,
    day: 1,
    isLunar: false,
    repeatYearly: true,
    accentColor: '#f43f5e',
  },
  {
    id: 'christmas',
    label: '圣诞',
    title: '圣诞节',
    month: 12,
    day: 25,
    isLunar: false,
    repeatYearly: true,
    accentColor: '#8b5cf6',
  },
];

export function buildHolidayPresetConfig(
  preset: HolidayPreset,
  now: Date = new Date(),
): Record<string, unknown> {
  const year = now.getFullYear();
  const mm = String(preset.month).padStart(2, '0');
  const dd = String(preset.day).padStart(2, '0');
  let targetYear = year;
  if (!preset.isLunar) {
    const todayMidnight = new Date(year, now.getMonth(), now.getDate());
    const thisYearDate = new Date(year, preset.month - 1, preset.day);
    if (thisYearDate.getTime() < todayMidnight.getTime()) {
      targetYear = year + 1;
    }
  }
  return {
    title: preset.title,
    targetDate: `${targetYear}-${mm}-${dd}`,
    isLunar: preset.isLunar,
    repeatYearly: preset.repeatYearly,
    mode: 'countdown',
    accentColor: preset.accentColor,
  };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export function sanitizeAccentColor(raw: unknown): string {
  if (typeof raw === 'string' && HEX_COLOR_RE.test(raw.trim())) {
    return raw.trim();
  }
  return '#0ea5e9';
}

export function getDefaultNextNewYear(): string {
  const y = new Date().getFullYear() + 1;
  return `${y}-01-01`;
}

export function parseYmd(raw: unknown): { year: number; month: number; day: number } {
  const fallbackY = new Date().getFullYear() + 1;
  if (typeof raw !== 'string') {
    return { year: fallbackY, month: 1, day: 1 };
  }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw.trim());
  if (!m) {
    return { year: fallbackY, month: 1, day: 1 };
  }
  const year = Math.min(2099, Math.max(1901, Number(m[1])));
  const month = Math.min(12, Math.max(1, Number(m[2])));
  const day = Math.min(31, Math.max(1, Number(m[3])));
  return { year, month, day };
}

/**
 * Find next (or exact year) Solar Date matching a Lunar (month, day).
 * Scans day-by-day using `getLunarDate` (fast O(385) arithmetic, < 0.2ms).
 */
export function resolveLunarTargetToSolar(
  lunarYear: number,
  lunarMonth: number,
  lunarDay: number,
  repeatYearly: boolean,
  todayMidnight: Date,
): Date {
  if (!repeatYearly) {
    const searchStart = new Date(lunarYear, 0, 1);
    for (let i = 0; i < 420; i += 1) {
      const candidate = new Date(
        searchStart.getFullYear(),
        searchStart.getMonth(),
        searchStart.getDate() + i,
      );
      const info = getLunarDate(candidate);
      if (
        !info.isLeap &&
        info.year === lunarYear &&
        info.month === lunarMonth &&
        info.day === lunarDay
      ) {
        return candidate;
      }
    }
    if (lunarDay === 30) {
      return resolveLunarTargetToSolar(lunarYear, lunarMonth, 29, false, todayMidnight);
    }
    return new Date(lunarYear, lunarMonth - 1, lunarDay);
  }

  for (let i = 0; i <= 400; i += 1) {
    const candidate = new Date(
      todayMidnight.getFullYear(),
      todayMidnight.getMonth(),
      todayMidnight.getDate() + i,
    );
    const info = getLunarDate(candidate);
    if (!info.isLeap && info.month === lunarMonth && info.day === lunarDay) {
      return candidate;
    }
  }
  if (lunarDay === 30) {
    return resolveLunarTargetToSolar(lunarYear, lunarMonth, 29, true, todayMidnight);
  }
  return todayMidnight;
}

export interface ComputedCountdown {
  targetSolarDate: Date;
  diffDays: number; // >0 future countdown, 0 today, <0 past elapsed
  absDays: number;
  hoursPart: number;
  minutesPart: number;
  isPast: boolean;
  isToday: boolean;
  anniversaryYears: number;
  formattedDateText: string;
  lunarHint: string;
  yearProgressPct: number;
}

export function computeCountdownDetails(
  now: Date,
  rawTargetDate: unknown,
  isLunar: boolean,
  repeatYearly: boolean,
  forceAnniversary: boolean,
): ComputedCountdown {
  const { year, month, day } = parseYmd(rawTargetDate);
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const effectiveRepeat = repeatYearly && !forceAnniversary;

  let targetSolarDate: Date;
  if (isLunar) {
    targetSolarDate = resolveLunarTargetToSolar(
      year,
      month,
      Math.min(30, day),
      effectiveRepeat,
      todayMidnight,
    );
  } else {
    targetSolarDate = new Date(year, month - 1, day);
    if (effectiveRepeat && targetSolarDate.getTime() < todayMidnight.getTime()) {
      targetSolarDate = new Date(todayMidnight.getFullYear(), month - 1, day);
      if (targetSolarDate.getTime() < todayMidnight.getTime()) {
        targetSolarDate = new Date(todayMidnight.getFullYear() + 1, month - 1, day);
      }
    }
  }

  const diffDayMs = targetSolarDate.getTime() - todayMidnight.getTime();
  const diffDays = Math.round(diffDayMs / 86_400_000);
  const isToday = diffDays === 0;
  const isPast = diffDays < 0;
  const absDays = Math.abs(diffDays);

  const exactMs = targetSolarDate.getTime() - now.getTime();
  const totalFutureMinutes = exactMs > 0 ? Math.floor(exactMs / 60_000) : 0;
  const hoursPart = Math.floor((totalFutureMinutes % (24 * 60)) / 60);
  const minutesPart = totalFutureMinutes % 60;

  const sy = targetSolarDate.getFullYear();
  const sm = String(targetSolarDate.getMonth() + 1).padStart(2, '0');
  const sd = String(targetSolarDate.getDate()).padStart(2, '0');
  const formattedDateText = `${sy}-${sm}-${sd} ${formatWeekday(targetSolarDate)}`;
  const lunarHint = `农历${formatLunarShort(targetSolarDate)}`;

  const yearProgressPct = isToday
    ? 100
    : isPast
      ? 100
      : Math.max(4, Math.min(99, Math.round((1 - Math.min(365, absDays) / 365) * 100)));

  let anniversaryYears = 0;
  if (isPast) {
    let years = todayMidnight.getFullYear() - targetSolarDate.getFullYear();
    const beforeAnniversaryInYear =
      todayMidnight.getMonth() < targetSolarDate.getMonth() ||
      (todayMidnight.getMonth() === targetSolarDate.getMonth() &&
        todayMidnight.getDate() < targetSolarDate.getDate());
    if (beforeAnniversaryInYear) {
      years -= 1;
    }
    anniversaryYears = Math.max(0, years);
  }

  return {
    targetSolarDate,
    diffDays,
    absDays,
    hoursPart,
    minutesPart,
    isPast,
    isToday,
    anniversaryYears,
    formattedDateText,
    lunarHint,
    yearProgressPct,
  };
}
