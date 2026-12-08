import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatClockTime,
  formatLunarShort,
  formatMonthDay,
  formatWeekday,
  getLunarDate,
} from '../src/utils/lunar.ts';

describe('lunar calendar & clock utilities', () => {
  it('converts base epoch 1900-01-31 to Lunar 1900 正月初一 (庚子鼠年)', () => {
    const info = getLunarDate(new Date(1900, 0, 31));
    assert.equal(info.year, 1900);
    assert.equal(info.month, 1);
    assert.equal(info.day, 1);
    assert.equal(info.isLeap, false);
    assert.equal(info.ganZhiYear, '庚子');
    assert.equal(info.zodiac, '鼠');
    assert.equal(info.shortText, '正月初一');
  });

  it('gracefully falls back for pre-1900 dates', () => {
    const info = getLunarDate(new Date(1899, 11, 31));
    assert.equal(info.year, 1900);
    assert.equal(info.shortText, '正月初一');
  });

  it('handles Chinese New Year cross-year boundaries accurately', () => {
    // 2024-02-09: 2023 癸卯兔年 腊月三十 (除夕)
    const eve2024 = getLunarDate(new Date(2024, 1, 9));
    assert.equal(eve2024.year, 2023);
    assert.equal(eve2024.ganZhiYear, '癸卯');
    assert.equal(eve2024.zodiac, '兔');
    assert.equal(eve2024.shortText, '腊月三十');

    // 2024-02-10: 2024 甲辰龙年 正月初一 (春节)
    const cny2024 = getLunarDate(new Date(2024, 1, 10));
    assert.equal(cny2024.year, 2024);
    assert.equal(cny2024.ganZhiYear, '甲辰');
    assert.equal(cny2024.zodiac, '龙');
    assert.equal(cny2024.shortText, '正月初一');

    // 2025-01-28 (腊月廿九) -> 2025-01-29 (乙巳蛇年 正月初一)
    const eve2025 = getLunarDate(new Date(2025, 0, 28));
    assert.equal(eve2025.year, 2024);
    assert.equal(eve2025.shortText, '腊月廿九');

    const cny2025 = getLunarDate(new Date(2025, 0, 29));
    assert.equal(cny2025.year, 2025);
    assert.equal(cny2025.ganZhiYear, '乙巳');
    assert.equal(cny2025.zodiac, '蛇');
    assert.equal(cny2025.shortText, '正月初一');
  });

  it('formats 初一 / 初十 / 十五 / 二十 / 普通月 accurately', () => {
    // 2024-02-19 -> 正月初十
    assert.equal(formatLunarShort(new Date(2024, 1, 19)), '正月初十');
    // 2024-02-24 -> 正月十五 (元宵)
    assert.equal(formatLunarShort(new Date(2024, 1, 24)), '正月十五');
    // 2024-02-29 -> 正月二十
    assert.equal(formatLunarShort(new Date(2024, 1, 29)), '正月二十');
    // 2024-09-17 -> 八月十五 (中秋)
    const midAutumn = getLunarDate(new Date(2024, 8, 17));
    assert.equal(midAutumn.month, 8);
    assert.equal(midAutumn.day, 15);
    assert.equal(midAutumn.isLeap, false);
    assert.equal(midAutumn.shortText, '八月十五');
  });

  it('identifies leap lunar months (闰月) properly', () => {
    // 2025 has a leap 6th lunar month: 2025-06-25 is 六月初一, 2025-07-25 is 闰六月初一
    const regularSixth = getLunarDate(new Date(2025, 5, 25));
    assert.equal(regularSixth.month, 6);
    assert.equal(regularSixth.isLeap, false);
    assert.equal(regularSixth.shortText, '六月初一');

    const leapSixth = getLunarDate(new Date(2025, 6, 25));
    assert.equal(leapSixth.month, 6);
    assert.equal(leapSixth.isLeap, true);
    assert.equal(leapSixth.monthText, '闰六月');
    assert.equal(leapSixth.shortText, '闰六月初一');

    // Dates after the leap month in the same lunar year (2025-10-06 -> 八月十五 中秋节)
    const midAutumn2025 = getLunarDate(new Date(2025, 9, 6));
    assert.equal(midAutumn2025.month, 8);
    assert.equal(midAutumn2025.day, 15);
    assert.equal(midAutumn2025.isLeap, false);
    assert.equal(midAutumn2025.shortText, '八月十五');
  });

  it('formats weekday, month/day, and 12h/24h clock strings', () => {
    const sample = new Date(2026, 11, 8, 15, 4, 9); // 2026-12-08 (Tuesday) 15:04:09
    assert.equal(formatWeekday(sample), '星期二');
    assert.equal(formatMonthDay(sample), '12月8日');

    assert.deepEqual(formatClockTime(sample, true, false), { time: '15:04', period: '' });
    assert.deepEqual(formatClockTime(sample, true, true), { time: '15:04:09', period: '' });
    assert.deepEqual(formatClockTime(sample, false, true), { time: '03:04:09', period: 'PM' });

    const midnight = new Date(2026, 0, 1, 0, 5, 0);
    assert.deepEqual(formatClockTime(midnight, false, false), { time: '12:05', period: 'AM' });
  });
});
