import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CalendarHeart, MoonStar, Repeat, Sparkles, X } from 'lucide-react';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import { formatLunarShort, formatWeekday, getLunarDate } from '@/utils/lunar';
import { ActionPopover } from './ActionPopover';

export interface CountdownWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const ACCENT_SWATCHES = [
  '#0ea5e9',
  '#f43f5e',
  '#f97316',
  '#10b981',
  '#8b5cf6',
  '#eab308',
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function sanitizeAccentColor(raw: unknown): string {
  if (typeof raw === 'string' && HEX_COLOR_RE.test(raw.trim())) {
    return raw.trim();
  }
  return '#0ea5e9';
}

function getDefaultNextNewYear(): string {
  const y = new Date().getFullYear() + 1;
  return `${y}-01-01`;
}

function parseYmd(raw: unknown): { year: number; month: number; day: number } {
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
function resolveLunarTargetToSolar(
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
    // Fallback if lunar month in that year only had 29 days and day=30
    if (lunarDay === 30) {
      return resolveLunarTargetToSolar(lunarYear, lunarMonth, 29, false, todayMidnight);
    }
    return new Date(lunarYear, lunarMonth - 1, lunarDay);
  }

  // Repeat yearly: scan 400 days starting from todayMidnight to find the next upcoming lunar birthday/festival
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

interface ComputedCountdown {
  targetSolarDate: Date;
  diffDays: number; // >0 future countdown, 0 today, <0 past elapsed
  absDays: number;
  hoursPart: number;
  minutesPart: number;
  isPast: boolean;
  isToday: boolean;
  formattedDateText: string;
  lunarHint: string;
  yearProgressPct: number;
}

function computeCountdownDetails(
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

  // Precise hours & minutes until target midnight (when in future)
  const exactMs = targetSolarDate.getTime() - now.getTime();
  const totalFutureMinutes = exactMs > 0 ? Math.floor(exactMs / 60_000) : 0;
  const hoursPart = Math.floor((totalFutureMinutes % (24 * 60)) / 60);
  const minutesPart = totalFutureMinutes % 60;

  const sy = targetSolarDate.getFullYear();
  const sm = String(targetSolarDate.getMonth() + 1).padStart(2, '0');
  const sd = String(targetSolarDate.getDate()).padStart(2, '0');
  const formattedDateText = `${sy}-${sm}-${sd} ${formatWeekday(targetSolarDate)}`;
  const lunarHint = `农历${formatLunarShort(targetSolarDate)}`;

  // Progress bar ratio (365-day window for countdowns)
  const yearProgressPct = isToday
    ? 100
    : isPast
      ? 100
      : Math.max(4, Math.min(99, Math.round((1 - Math.min(365, absDays) / 365) * 100)));

  return {
    targetSolarDate,
    diffDays,
    absDays,
    hoursPart,
    minutesPart,
    isPast,
    isToday,
    formattedDateText,
    lunarHint,
    yearProgressPct,
  };
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const CountdownWidget: React.FC<CountdownWidgetProps> = ({ item }) => {
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const title =
    typeof item.config?.title === 'string' && item.config.title.trim()
      ? item.config.title.trim()
      : '新年倒计时';
  const targetDateStr =
    typeof item.config?.targetDate === 'string' && item.config.targetDate.trim()
      ? item.config.targetDate.trim()
      : getDefaultNextNewYear();
  const repeatYearly = Boolean(item.config?.repeatYearly);
  const isLunar = Boolean(item.config?.isLunar || item.config?.calendarType === 'lunar');
  const isAnniversaryMode =
    item.config?.mode === 'anniversary' || item.config?.countUp === true;
  const accentColor = sanitizeAccentColor(item.config?.accentColor);

  const [now, setNow] = useState(() => new Date());
  const [popoverOpen, setPopoverOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const details = useMemo(
    () =>
      computeCountdownDetails(
        now,
        targetDateStr,
        isLunar,
        repeatYearly,
        isAnniversaryMode,
      ),
    [now, targetDateStr, isLunar, repeatYearly, isAnniversaryMode],
  );

  // Adaptive low-power timer: 60s when within 48h, 15min otherwise; 0 wakeups when tab is hidden
  const isNearTarget = !details.isPast && details.absDays <= 2;
  useEffect(() => {
    if (!isPageVisible) return;
    setNow(new Date());
    const intervalMs = isNearTarget ? 60_000 : 15 * 60_000;
    const id = window.setInterval(() => {
      setNow(new Date());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [isPageVisible, isNearTarget]);

  const patchConfig = (patch: Record<string, unknown>) => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        ...patch,
      },
    });
  };

  const badgeText = details.isToday
    ? '就是今天'
    : details.isPast || isAnniversaryMode
      ? '已起始'
      : '还有';

  const renderEditPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={368}
      maxHeight={490}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <CalendarClock className="w-4 h-4" style={{ color: accentColor }} />
          <span>倒数与纪念日设置</span>
        </div>
        <button
          type="button"
          onClick={() => setPopoverOpen(false)}
          className="mac-traffic-close"
          aria-label="关闭倒数日面板"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="p-4 space-y-3.5 overflow-y-auto mac-scrollbar">
        {/* Hero Preview */}
        <div
          className="rounded-2xl p-3.5 text-white border border-white/15"
          style={{
            background: `linear-gradient(135deg, ${accentColor}cc 0%, rgba(15,23,42,0.92) 100%)`,
          }}
        >
          <div className="flex items-center justify-between text-xs text-white/85">
            <span className="font-medium truncate">{title}</span>
            <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px]">
              {isLunar ? '农历换算' : '公历'}
              {repeatYearly ? ' · 每年循环' : ''}
            </span>
          </div>
          <div className="my-2 flex items-baseline gap-1.5">
            <span className="text-xs text-white/80">{badgeText}</span>
            <span className="text-3xl font-extrabold tabular-nums">
              {details.isToday ? '今天' : details.absDays}
            </span>
            {!details.isToday && <span className="text-xs text-white/85">天</span>}
            {!details.isPast && !details.isToday && details.absDays <= 2 && (
              <span className="text-xs text-white/80 tabular-nums ml-1">
                {details.hoursPart}小时 {details.minutesPart}分
              </span>
            )}
          </div>
          <div className="text-[11px] text-white/75 flex items-center justify-between">
            <span>{details.formattedDateText}</span>
            <span>{details.lunarHint}</span>
          </div>
        </div>

        {/* Form Controls */}
        <div className="space-y-2.5 text-xs">
          <label className="block space-y-1">
            <span className="text-[11px] text-white/65">事件标题</span>
            <input
              type="text"
              value={title}
              onChange={(e) => patchConfig({ title: e.target.value })}
              placeholder="例如：考研 / 发版日 / 恋爱纪念日 / 妈妈生日"
              className="w-full bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none focus:border-sky-400"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] text-white/65">
              {isLunar ? '目标农历年月日（按数字输入如 2026-08-15 代表八月十五）' : '目标公历日期'}
            </span>
            <input
              type="date"
              value={targetDateStr}
              onChange={(e) => patchConfig({ targetDate: e.target.value })}
              className="w-full bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400"
            />
          </label>

          {/* Calendar Type & Mode */}
          <div className="grid grid-cols-2 gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => patchConfig({ isLunar: !isLunar })}
              className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-xs transition cursor-pointer ${
                isLunar
                  ? 'bg-amber-500/25 border-amber-400/40 text-amber-200 font-medium'
                  : 'bg-white/8 border-white/12 text-white/75 hover:bg-white/14'
              }`}
            >
              <MoonStar className="w-3.5 h-3.5" />
              <span>{isLunar ? '农历模式' : '公历模式'}</span>
            </button>

            <button
              type="button"
              onClick={() => patchConfig({ repeatYearly: !repeatYearly })}
              className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-xs transition cursor-pointer ${
                repeatYearly
                  ? 'bg-sky-500/25 border-sky-400/40 text-sky-200 font-medium'
                  : 'bg-white/8 border-white/12 text-white/75 hover:bg-white/14'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>{repeatYearly ? '每年自动循环' : '单次目标日'}</span>
            </button>
          </div>

          {/* Swatches */}
          <div className="pt-1">
            <span className="text-[11px] text-white/65 block mb-1.5">卡片主题色</span>
            <div className="flex items-center gap-2">
              {ACCENT_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => patchConfig({ accentColor: swatch })}
                  className={`w-6 h-6 rounded-full border-2 transition cursor-pointer ${
                    accentColor.toLowerCase() === swatch.toLowerCase()
                      ? 'border-white scale-110'
                      : 'border-white/25 opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: swatch }}
                  aria-label={`主题色 ${swatch}`}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </ActionPopover>
  );

  const cardStyle: React.CSSProperties = {
    background: `linear-gradient(135deg, ${accentColor}bf 0%, rgba(15, 23, 42, 0.88) 100%)`,
  };

  // 1x1: Compact Day Badge
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className="w-full h-full flex flex-col items-center justify-between p-1.5 text-white select-none hover:brightness-110 transition cursor-pointer"
          style={cardStyle}
          title={`${title} · ${badgeText} ${details.absDays} 天`}
        >
          <span className="text-[9px] text-white/85 truncate max-w-full leading-tight font-medium">
            {title}
          </span>
          <div className="flex items-baseline gap-0.5">
            {details.isToday ? (
              <span className="text-xs font-extrabold">今天🎉</span>
            ) : (
              <>
                <span className="text-lg font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[8px] text-white/80">天</span>
              </>
            )}
          </div>
          <span className="text-[8px] px-1 rounded bg-black/25 text-white/80 leading-tight">
            {badgeText}
          </span>
        </div>
        {renderEditPopover()}
      </>
    );
  }

  // 2x1: Sleek Horizontal Milestone Banner
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className="relative w-full h-full flex items-center justify-between gap-2 px-3 py-2 text-white select-none hover:brightness-108 transition cursor-pointer overflow-hidden"
          style={cardStyle}
          title="点击编辑倒数纪念日"
        >
          <div className="min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[11px] font-semibold truncate">
              {details.isPast ? (
                <CalendarHeart className="w-3.5 h-3.5 shrink-0 text-white/90" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5 shrink-0 text-white/90" />
              )}
              <span className="truncate">{title}</span>
            </div>
            <div className="text-[10px] text-white/75 truncate mt-0.5">
              {isLunar ? details.lunarHint : details.formattedDateText.slice(0, 10)}
            </div>
          </div>

          <div className="flex flex-col items-end justify-center shrink-0">
            <span className="text-[9px] text-white/80 leading-none mb-0.5">{badgeText}</span>
            {details.isToday ? (
              <span className="text-base font-extrabold flex items-center gap-0.5">
                <Sparkles className="w-3.5 h-3.5" /> 今天
              </span>
            ) : (
              <div className="flex items-baseline gap-0.5">
                <span className="text-2xl font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[10px] text-white/85 font-medium">天</span>
              </div>
            )}
          </div>
        </div>
        {renderEditPopover()}
      </>
    );
  }

  // 1x2: Vertical Milestone Poster
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className="w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 text-white select-none hover:brightness-108 transition cursor-pointer"
          style={cardStyle}
          title="点击编辑倒数纪念日"
        >
          <span className="text-[10px] font-semibold text-center line-clamp-2 leading-tight px-0.5">
            {title}
          </span>
          <div className="flex flex-col items-center">
            <span className="text-[9px] text-white/75 mb-0.5">{badgeText}</span>
            {details.isToday ? (
              <span className="text-sm font-extrabold">今天🎉</span>
            ) : (
              <>
                <span className="text-2xl font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[10px] text-white/80 mt-0.5">DAYS</span>
              </>
            )}
          </div>
          <span className="text-[9px] text-white/75 truncate max-w-full">
            {details.formattedDateText.slice(5, 10)}
          </span>
        </div>
        {renderEditPopover()}
      </>
    );
  }

  // 2x2 & 4x2: Rich Milestone Card
  const isWide = item.size === '4x2';
  return (
    <>
      <div
        ref={cardRef}
        role="button"
        tabIndex={0}
        onPointerDown={stopPointer}
        onClick={() => setPopoverOpen(true)}
        className={`w-full h-full flex ${
          isWide ? 'flex-row items-center justify-between px-5 py-3.5' : 'flex-col justify-between p-3'
        } text-white select-none hover:brightness-106 transition cursor-pointer`}
        style={cardStyle}
        title="点击配置倒数日 / 纪念日"
      >
        <div className={isWide ? 'space-y-1.5 max-w-[55%]' : 'flex items-center justify-between gap-1'}>
          <div className="flex items-center gap-1.5 min-w-0">
            {details.isPast ? (
              <CalendarHeart className="w-4 h-4 shrink-0" />
            ) : (
              <CalendarClock className="w-4 h-4 shrink-0" />
            )}
            <span className={`${isWide ? 'text-base' : 'text-xs'} font-semibold truncate`}>
              {title}
            </span>
          </div>
          {isWide ? (
            <div className="text-xs text-white/80 space-y-0.5">
              <div>目标日：{details.formattedDateText}</div>
              <div className="text-white/65">
                {details.lunarHint}
                {repeatYearly ? ' · 每年循环' : ''}
              </div>
            </div>
          ) : (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/25 text-white/85 shrink-0">
              {badgeText}
            </span>
          )}
        </div>

        <div className={isWide ? 'text-right' : 'my-1'}>
          {isWide && <div className="text-xs text-white/80 mb-0.5">{badgeText}</div>}
          {details.isToday ? (
            <div className="text-2xl font-extrabold flex items-center gap-1.5">
              <Sparkles className="w-5 h-5" />
              <span>就是今天！</span>
            </div>
          ) : (
            <div className="flex items-baseline gap-1">
              <span
                className={`${
                  isWide ? 'text-5xl' : 'text-3xl'
                } font-extrabold tabular-nums leading-none tracking-tight`}
              >
                {details.absDays}
              </span>
              <span className="text-xs text-white/85 font-medium">天</span>
              {!details.isPast && details.absDays <= 2 && (
                <span className="text-[11px] text-white/80 tabular-nums ml-1">
                  {details.hoursPart}h {details.minutesPart}m
                </span>
              )}
            </div>
          )}
        </div>

        {!isWide && (
          <div className="space-y-1.5">
            <div className="h-1 w-full rounded-full bg-black/25 overflow-hidden">
              <div
                className="h-full rounded-full bg-white/85 transition-all duration-500"
                style={{ width: `${details.yearProgressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-white/80">
              <span className="truncate">{details.formattedDateText.slice(0, 10)}</span>
              <span className="truncate text-white/70">{details.lunarHint}</span>
            </div>
          </div>
        )}
      </div>
      {renderEditPopover()}
    </>
  );
};

export default CountdownWidget;
