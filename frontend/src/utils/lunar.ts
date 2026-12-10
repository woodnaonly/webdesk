/**
 * Accurate Chinese Lunar Calendar converter (1900–2100) & date/clock formatters.
 * Base epoch: 1900-01-31 (Lunar 1900-01-01).
 */
import { type AppLocale, getLocale } from '../i18n/core.ts';

const LUNAR_INFO: readonly number[] = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, 0x04ae0,
  0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977, 0x04970, 0x0a4b0,
  0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, 0x06566, 0x0d4a0, 0x0ea50,
  0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, 0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0,
  0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, 0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0,
  0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, 0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260,
  0x0f263, 0x0d950, 0x05b57, 0x056a0, 0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558,
  0x0b540, 0x0b6a0, 0x195a6, 0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46,
  0x0ab60, 0x09570, 0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5,
  0x092e0, 0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930, 0x07954,
  0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530, 0x05aa0, 0x076a3,
  0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, 0x0b5a0, 0x056d0, 0x055b2,
  0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, 0x14b63, 0x09370, 0x049f8, 0x04970,
  0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, 0x0a2e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0,
  0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, 0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50,
  0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, 0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60,
  0x0a570, 0x054e4, 0x0d160, 0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0,
  0x0d150, 0x0f252, 0x0d520,
];

const LUNAR_MONTHS = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
const LUNAR_DAY_PREFIX = ['初', '十', '廿', '三'];
const LUNAR_DIGITS = ['日', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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
];
const GAN = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const ZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
const ZODIAC = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];

function leapMonth(year: number): number {
  return LUNAR_INFO[year - 1900] & 0xf;
}

function leapMonthDays(year: number): number {
  if (leapMonth(year) === 0) return 0;
  return LUNAR_INFO[year - 1900] & 0x10000 ? 30 : 29;
}

function monthDays(year: number, month: number): number {
  return LUNAR_INFO[year - 1900] & (0x10000 >> month) ? 30 : 29;
}

function lunarYearDays(year: number): number {
  let sum = 348;
  for (let mask = 0x8000; mask > 0x8; mask >>= 1) {
    if (LUNAR_INFO[year - 1900] & mask) {
      sum += 1;
    }
  }
  return sum + leapMonthDays(year);
}

function formatLunarDay(day: number): string {
  if (day === 10) return '初十';
  if (day === 20) return '二十';
  if (day === 30) return '三十';
  const tens = Math.floor(day / 10);
  const ones = day % 10;
  return `${LUNAR_DAY_PREFIX[tens]}${LUNAR_DIGITS[ones]}`;
}

export interface LunarDateInfo {
  year: number;
  month: number;
  day: number;
  isLeap: boolean;
  ganZhiYear: string;
  zodiac: string;
  monthText: string;
  dayText: string;
  shortText: string;
}

export function getLunarDateFromYmd(
  solarYear: number,
  solarMonth1To12: number,
  solarDay: number,
): LunarDateInfo {
  const baseUtc = Date.UTC(1900, 0, 31);
  const targetUtc = Date.UTC(solarYear, solarMonth1To12 - 1, solarDay);
  let offset = Math.floor((targetUtc - baseUtc) / 86_400_000);

  if (offset < 0) {
    return {
      year: 1900,
      month: 1,
      day: 1,
      isLeap: false,
      ganZhiYear: '庚子',
      zodiac: '鼠',
      monthText: '正月',
      dayText: '初一',
      shortText: '正月初一',
    };
  }

  let year = 1900;
  let daysInYear = 0;
  for (; year < 2101 && offset > 0; year += 1) {
    daysInYear = lunarYearDays(year);
    if (offset < daysInYear) break;
    offset -= daysInYear;
  }

  const leap = leapMonth(year);
  let isLeap = false;
  let month = 1;

  for (let m = 1; m <= 12; m += 1) {
    const regularDays = monthDays(year, m);
    if (offset < regularDays) {
      month = m;
      isLeap = false;
      break;
    }
    offset -= regularDays;

    if (leap > 0 && m === leap) {
      const leapDays = leapMonthDays(year);
      if (offset < leapDays) {
        month = m;
        isLeap = true;
        break;
      }
      offset -= leapDays;
    }
  }

  const day = offset + 1;
  const gzIndex = year - 1900 + 36;
  const ganZhiYear = `${GAN[gzIndex % 10]}${ZHI[gzIndex % 12]}`;
  const zodiac = ZODIAC[(year - 4) % 12];
  const monthText = `${isLeap ? '闰' : ''}${LUNAR_MONTHS[month - 1]}月`;
  const dayText = formatLunarDay(day);

  return {
    year,
    month,
    day,
    isLeap,
    ganZhiYear,
    zodiac,
    monthText,
    dayText,
    shortText: `${monthText}${dayText}`,
  };
}

export function getLunarDate(date: Date = new Date()): LunarDateInfo {
  return getLunarDateFromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function formatLunarShortFromYmd(
  solarYear: number,
  solarMonth1To12: number,
  solarDay: number,
): string {
  return getLunarDateFromYmd(solarYear, solarMonth1To12, solarDay).shortText;
}

export function formatLunarShort(date: Date = new Date()): string {
  return getLunarDate(date).shortText;
}

export function formatWeekday(date: Date = new Date(), locale: AppLocale = getLocale()): string {
  return locale === 'en-US' ? WEEKDAYS_EN[date.getDay()] : WEEKDAYS[date.getDay()];
}

export function formatMonthDay(date: Date = new Date(), locale: AppLocale = getLocale()): string {
  if (locale === 'en-US') {
    return `${MONTHS_EN[date.getMonth()]} ${date.getDate()}`;
  }
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatClockTime(
  date: Date = new Date(),
  format24h = true,
  showSeconds = false,
): { time: string; period: string } {
  const rawHours = date.getHours();
  const hours = format24h ? rawHours : rawHours % 12 || 12;
  const hh = String(hours).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const time = showSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  const period = format24h ? '' : rawHours >= 12 ? 'PM' : 'AM';
  return { time, period };
}
