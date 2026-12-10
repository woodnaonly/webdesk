import { type AppLocale, getLocale, t } from '@/i18n';
import type { ClockZoneItem, WeatherCoords } from '@/types';

export type DialStyle = 'digital' | 'analog';

export interface TimezonePresetItem {
  label: string;
  enLabel: string;
  tz: string;
  region?: string;
  keywords?: string;
}

export const PRESET_TIMEZONES: ReadonlyArray<TimezonePresetItem> = [
  { label: '本地时间', enLabel: 'Local Time', tz: 'local', region: '本地', keywords: 'local 本地' },
  { label: 'UTC 标准', enLabel: 'UTC', tz: 'UTC', region: '全球', keywords: 'gmt utc 格林威治' },
  {
    label: '北京 / 上海',
    enLabel: 'Beijing / Shanghai',
    tz: 'Asia/Shanghai',
    region: '亚洲',
    keywords: 'china 中国 北京 上海 深圳 杭州',
  },
  {
    label: '东京',
    enLabel: 'Tokyo',
    tz: 'Asia/Tokyo',
    region: '亚洲',
    keywords: 'japan 日本 东京 大阪',
  },
  {
    label: '新加坡',
    enLabel: 'Singapore',
    tz: 'Asia/Singapore',
    region: '亚洲',
    keywords: 'singapore 新加坡',
  },
  {
    label: '伦敦',
    enLabel: 'London',
    tz: 'Europe/London',
    region: '欧洲',
    keywords: 'uk 英国 伦敦',
  },
  {
    label: '巴黎 / 柏林',
    enLabel: 'Paris / Berlin',
    tz: 'Europe/Paris',
    region: '欧洲',
    keywords: 'france 法国 巴黎 欧洲',
  },
  {
    label: '纽约',
    enLabel: 'New York',
    tz: 'America/New_York',
    region: '美洲',
    keywords: 'usa 美国 纽约 美东',
  },
  {
    label: '硅谷 / 洛杉矶',
    enLabel: 'Los Angeles',
    tz: 'America/Los_Angeles',
    region: '美洲',
    keywords: 'usa 美国 洛杉矶 旧金山 硅谷 美西',
  },
  {
    label: '悉尼',
    enLabel: 'Sydney',
    tz: 'Australia/Sydney',
    region: '大洋洲',
    keywords: 'australia 澳洲 澳大利亚 悉尼',
  },
];

export const GLOBAL_TIMEZONES: ReadonlyArray<TimezonePresetItem> = [
  ...PRESET_TIMEZONES,
  {
    label: '中国香港',
    enLabel: 'Hong Kong',
    tz: 'Asia/Hong_Kong',
    region: '亚洲',
    keywords: 'hk 香港',
  },
  {
    label: '中国台北',
    enLabel: 'Taipei',
    tz: 'Asia/Taipei',
    region: '亚洲',
    keywords: 'tw 台北 台湾',
  },
  {
    label: '首尔',
    enLabel: 'Seoul',
    tz: 'Asia/Seoul',
    region: '亚洲',
    keywords: 'korea 韩国 首尔',
  },
  {
    label: '曼谷',
    enLabel: 'Bangkok',
    tz: 'Asia/Bangkok',
    region: '亚洲',
    keywords: 'thailand 泰国 曼谷',
  },
  {
    label: '吉隆坡',
    enLabel: 'Kuala Lumpur',
    tz: 'Asia/Kuala_Lumpur',
    region: '亚洲',
    keywords: 'malaysia 马来西亚 吉隆坡',
  },
  {
    label: '雅加达',
    enLabel: 'Jakarta',
    tz: 'Asia/Jakarta',
    region: '亚洲',
    keywords: 'indonesia 印尼 雅加达',
  },
  {
    label: '马尼拉',
    enLabel: 'Manila',
    tz: 'Asia/Manila',
    region: '亚洲',
    keywords: 'philippines 菲律宾 马尼拉',
  },
  {
    label: '胡志明市',
    enLabel: 'Ho Chi Minh',
    tz: 'Asia/Ho_Chi_Minh',
    region: '亚洲',
    keywords: 'vietnam 越南 胡志明',
  },
  {
    label: '新德里 / 孟买',
    enLabel: 'Kolkata / Delhi',
    tz: 'Asia/Kolkata',
    region: '亚洲',
    keywords: 'india 印度 新德里 孟买 班加罗尔',
  },
  {
    label: '迪拜',
    enLabel: 'Dubai',
    tz: 'Asia/Dubai',
    region: '中东',
    keywords: 'uae 阿联酋 迪拜',
  },
  {
    label: '利雅得',
    enLabel: 'Riyadh',
    tz: 'Asia/Riyadh',
    region: '中东',
    keywords: 'saudi 沙特 利雅得',
  },
  {
    label: '伊斯坦布尔',
    enLabel: 'Istanbul',
    tz: 'Europe/Istanbul',
    region: '欧洲',
    keywords: 'turkey 土耳其 伊斯坦布尔',
  },
  {
    label: '莫斯科',
    enLabel: 'Moscow',
    tz: 'Europe/Moscow',
    region: '欧洲',
    keywords: 'russia 俄罗斯 莫斯科',
  },
  {
    label: '柏林',
    enLabel: 'Berlin',
    tz: 'Europe/Berlin',
    region: '欧洲',
    keywords: 'germany 德国 柏林 法兰克福',
  },
  {
    label: '阿姆斯特丹',
    enLabel: 'Amsterdam',
    tz: 'Europe/Amsterdam',
    region: '欧洲',
    keywords: 'netherlands 荷兰 阿姆斯特丹',
  },
  {
    label: '苏黎世',
    enLabel: 'Zurich',
    tz: 'Europe/Zurich',
    region: '欧洲',
    keywords: 'switzerland 瑞士 苏黎世',
  },
  {
    label: '马德里',
    enLabel: 'Madrid',
    tz: 'Europe/Madrid',
    region: '欧洲',
    keywords: 'spain 西班牙 马德里',
  },
  {
    label: '罗马',
    enLabel: 'Rome',
    tz: 'Europe/Rome',
    region: '欧洲',
    keywords: 'italy 意大利 罗马 米兰',
  },
  {
    label: '斯德哥尔摩',
    enLabel: 'Stockholm',
    tz: 'Europe/Stockholm',
    region: '欧洲',
    keywords: 'sweden 瑞典 斯德哥尔摩',
  },
  {
    label: '华沙',
    enLabel: 'Warsaw',
    tz: 'Europe/Warsaw',
    region: '欧洲',
    keywords: 'poland 波兰 华沙',
  },
  {
    label: '多伦多',
    enLabel: 'Toronto',
    tz: 'America/Toronto',
    region: '美洲',
    keywords: 'canada 加拿大 多伦多',
  },
  {
    label: '芝加哥',
    enLabel: 'Chicago',
    tz: 'America/Chicago',
    region: '美洲',
    keywords: 'usa 美国 芝加哥 美中',
  },
  {
    label: '丹佛',
    enLabel: 'Denver',
    tz: 'America/Denver',
    region: '美洲',
    keywords: 'usa 美国 丹佛',
  },
  {
    label: '温哥华',
    enLabel: 'Vancouver',
    tz: 'America/Vancouver',
    region: '美洲',
    keywords: 'canada 加拿大 温哥华',
  },
  {
    label: '西雅图',
    enLabel: 'Seattle',
    tz: 'America/Los_Angeles',
    region: '美洲',
    keywords: 'usa 美国 西雅图',
  },
  {
    label: '墨西哥城',
    enLabel: 'Mexico City',
    tz: 'America/Mexico_City',
    region: '美洲',
    keywords: 'mexico 墨西哥 墨西哥城',
  },
  {
    label: '圣保罗',
    enLabel: 'Sao Paulo',
    tz: 'America/Sao_Paulo',
    region: '美洲',
    keywords: 'brazil 巴西 圣保罗',
  },
  {
    label: '布宜诺斯艾利斯',
    enLabel: 'Buenos Aires',
    tz: 'America/Argentina/Buenos_Aires',
    region: '美洲',
    keywords: 'argentina 阿根廷',
  },
  {
    label: '墨尔本',
    enLabel: 'Melbourne',
    tz: 'Australia/Melbourne',
    region: '大洋洲',
    keywords: 'australia 澳洲 墨尔本',
  },
  {
    label: '奥克兰',
    enLabel: 'Auckland',
    tz: 'Pacific/Auckland',
    region: '大洋洲',
    keywords: 'new zealand 新西兰 奥克兰',
  },
  {
    label: '檀香山',
    enLabel: 'Honolulu',
    tz: 'Pacific/Honolulu',
    region: '大洋洲',
    keywords: 'hawaii 夏威夷 檀香山',
  },
  {
    label: '开罗',
    enLabel: 'Cairo',
    tz: 'Africa/Cairo',
    region: '非洲',
    keywords: 'egypt 埃及 开罗',
  },
  {
    label: '约翰内斯堡',
    enLabel: 'Johannesburg',
    tz: 'Africa/Johannesburg',
    region: '非洲',
    keywords: 'south africa 南非 约翰内斯堡',
  },
];

export interface ResolvedZonedTime {
  year: number;
  month: number;
  day: number;
  weekdayIndex: number;
  hour24: number;
  minute: number;
  second: number;
  timeText: string;
  period: string;
  monthDayLabel: string;
  weekdayLongLabel: string;
  dateLabel: string;
  dayDiffLabel: string;
  offsetDiffLabel: string;
  diffMinutes: number;
  isSameOffsetAsLocal: boolean;
  resolvedTimeZone: string;
  isDaytime: boolean;
}

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;
const WEEKDAYS_EN = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const REGION_LABELS_ZH: Record<string, string> = {
  Asia: '亚洲',
  Europe: '欧洲',
  America: '美洲',
  Australia: '大洋洲',
  Pacific: '太平洋',
  Africa: '非洲',
  Atlantic: '大西洋',
  Indian: '印度洋',
  Antarctica: '南极洲',
  Arctic: '北极',
  Etc: 'UTC / 偏移',
};

let cachedAllTimezones: ReadonlyArray<TimezonePresetItem> | null = null;

export function getAllSearchableTimezones(): ReadonlyArray<TimezonePresetItem> {
  if (cachedAllTimezones) return cachedAllTimezones;

  const list: TimezonePresetItem[] = [...GLOBAL_TIMEZONES];
  const seenTz = new Set<string>(GLOBAL_TIMEZONES.map((item) => item.tz));

  try {
    const supported =
      typeof Intl !== 'undefined' &&
      'supportedValuesOf' in Intl &&
      typeof Intl.supportedValuesOf === 'function'
        ? Intl.supportedValuesOf('timeZone')
        : [];
    for (const tz of supported) {
      if (!tz || seenTz.has(tz)) continue;
      seenTz.add(tz);
      const segments = tz.split('/');
      const regionKey = segments[0] ?? '';
      const cityPart = (segments[segments.length - 1] ?? tz).replace(/_/g, ' ');
      list.push({
        label: cityPart,
        enLabel: cityPart,
        tz,
        region: REGION_LABELS_ZH[regionKey] ?? regionKey,
        keywords: tz.replace(/[_/]/g, ' ').toLowerCase(),
      });
    }
  } catch {
    // Fallback cleanly to GLOBAL_TIMEZONES if Intl.supportedValuesOf is unavailable
  }

  cachedAllTimezones = list;
  return cachedAllTimezones;
}

export function isValidIanaTimeZone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed) return false;
  if (trimmed === 'local') return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function resolveClockZoneDisplayLabel(
  zone: Pick<ClockZoneItem, 'timezone' | 'label'>,
  locale: AppLocale = getLocale(),
): string {
  const custom = zone.label?.trim();
  if (custom) return custom;
  const tz = zone.timezone?.trim() || 'local';
  const preset = GLOBAL_TIMEZONES.find((p) => p.tz === tz);
  if (preset) {
    return locale === 'en-US' ? preset.enLabel : preset.label;
  }
  if (tz === 'local') {
    return locale === 'en-US' ? 'Local Time' : '本地时间';
  }
  return tz.split('/').pop()?.replace(/_/g, ' ') || tz;
}

export function resolveEffectiveClockZones(
  zones: readonly ClockZoneItem[] | undefined,
  options?: {
    showNaturalWeather?: boolean;
    legacyWeatherCity?: string;
    legacyWeatherCoords?: WeatherCoords;
  },
): ClockZoneItem[] {
  if (Array.isArray(zones) && zones.length > 0) {
    return [...zones];
  }
  const legacyCity = options?.showNaturalWeather ? options.legacyWeatherCity?.trim() : '';
  const legacyCoords = legacyCity ? options?.legacyWeatherCoords : undefined;
  return [
    {
      id: 'local',
      timezone: 'local',
      ...(legacyCity ? { weatherCity: legacyCity } : {}),
      ...(legacyCoords ? { weatherCoords: legacyCoords } : {}),
    },
  ];
}

export function isSingleLocalDefaultZone(zones: readonly ClockZoneItem[]): boolean {
  return zones.length === 1 && zones[0].timezone === 'local' && !zones[0].label?.trim();
}

const ZONED_DTF_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_CACHED_TIMEZONE_FORMATTERS = 64;

function getCachedZonedDateTimeFormat(timeZone: string, locale: AppLocale): Intl.DateTimeFormat {
  const cacheKey = `${locale}:${timeZone}`;
  const existing = ZONED_DTF_CACHE.get(cacheKey);
  if (existing) return existing;
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: locale === 'en-US' ? 'short' : 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hour12: false,
  });
  if (ZONED_DTF_CACHE.size >= MAX_CACHED_TIMEZONE_FORMATTERS) {
    const oldestKey = ZONED_DTF_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      ZONED_DTF_CACHE.delete(oldestKey);
    }
  }
  ZONED_DTF_CACHE.set(cacheKey, formatter);
  return formatter;
}

const MONTH_NAME_TO_NUMBER: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function formatOffsetHoursDiff(diffMinutes: number, locale: AppLocale = 'zh-CN'): string {
  if (Math.abs(diffMinutes) < 1) return locale === 'en-US' ? 'Local' : '同城';
  const sign = diffMinutes > 0 ? '+' : '-';
  const absHours = Math.abs(diffMinutes) / 60;
  const formatted = Number.isInteger(absHours) ? String(absHours) : absHours.toFixed(1);
  return `${sign}${formatted}h`;
}

export function resolveZonedTime(
  now: Date,
  timezone: string,
  format24h: boolean,
  showSeconds: boolean,
  locale: AppLocale = getLocale(),
): ResolvedZonedTime {
  const safeTz =
    !timezone || timezone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : timezone;

  let year = now.getFullYear();
  let month = now.getMonth() + 1;
  let monthText = '';
  let day = now.getDate();
  let hour24 = now.getHours();
  let minute = now.getMinutes();
  let second = now.getSeconds();
  let weekdayShort = '';

  try {
    const dtf = getCachedZonedDateTimeFormat(safeTz, locale);
    const parts = dtf.formatToParts(now);
    for (const p of parts) {
      if (p.type === 'year') year = Number(p.value) || year;
      else if (p.type === 'month') {
        monthText = p.value;
        const numericMonth = Number(p.value);
        if (Number.isFinite(numericMonth) && numericMonth >= 1 && numericMonth <= 12) {
          month = numericMonth;
        } else {
          const mapped = MONTH_NAME_TO_NUMBER[p.value.slice(0, 3).toLowerCase()];
          if (mapped) month = mapped;
        }
      } else if (p.type === 'day') day = Number(p.value) || day;
      else if (p.type === 'hour') {
        const h = Number(p.value);
        hour24 = h === 24 ? 0 : Number.isFinite(h) ? h : hour24;
      } else if (p.type === 'minute') minute = Number(p.value) || 0;
      else if (p.type === 'second') second = Number(p.value) || 0;
      else if (p.type === 'weekday') weekdayShort = p.value;
    }
  } catch {
    // Fallback to local machine date if an invalid IANA string was entered
  }

  const displayHours = format24h ? hour24 : hour24 % 12 || 12;
  const hh = String(displayHours).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  const timeText = showSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  const period = format24h ? '' : hour24 >= 12 ? 'PM' : 'AM';

  const localDayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetDayUtc = Date.UTC(year, month - 1, day);
  const diffDays = Math.round((targetDayUtc - localDayUtc) / 86_400_000);
  const dayDiffLabel =
    diffDays === 0
      ? t('worldClock.today', undefined, locale)
      : diffDays === 1
        ? t('worldClock.tomorrow', undefined, locale)
        : diffDays === -1
          ? t('worldClock.yesterday', undefined, locale)
          : `${month}/${day}`;

  const localWallUtc = Date.UTC(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
  );
  const targetWallUtc = Date.UTC(year, month - 1, day, hour24, minute);
  const diffMinutes = Math.round((targetWallUtc - localWallUtc) / 60_000);
  const isSameOffsetAsLocal = Math.abs(diffMinutes) < 1;
  const offsetDiffLabel = formatOffsetHoursDiff(diffMinutes, locale);

  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const monthDayLabel =
    locale === 'en-US'
      ? `${MONTHS_EN[Math.max(0, Math.min(11, month - 1))]} ${day}`
      : `${month}月${day}日`;
  const weekdayLongLabel =
    locale === 'en-US' ? WEEKDAYS_EN[weekdayIndex] : WEEKDAYS_ZH[weekdayIndex];

  const dateLabel =
    locale === 'en-US'
      ? `${weekdayShort ? `${weekdayShort}, ` : ''}${monthText || month} ${day}`.trim()
      : `${month}月${day}日 ${weekdayShort}`.trim();
  const isDaytime = hour24 >= 6 && hour24 < 18;

  return {
    year,
    month,
    day,
    weekdayIndex,
    hour24,
    minute,
    second,
    timeText,
    period,
    monthDayLabel,
    weekdayLongLabel,
    dateLabel,
    dayDiffLabel,
    offsetDiffLabel,
    diffMinutes,
    isSameOffsetAsLocal,
    resolvedTimeZone: safeTz,
    isDaytime,
  };
}
