import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock as ClockIcon, Globe2, Watch, X } from 'lucide-react';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import { ActionPopover } from './ActionPopover';
import { stopPointer } from './widgetShared';

export interface WorldClockWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

type DialStyle = 'digital' | 'analog';

const PRESET_TIMEZONES: ReadonlyArray<{ label: string; tz: string }> = [
  { label: '本地时间', tz: 'local' },
  { label: 'UTC 标准', tz: 'UTC' },
  { label: '北京 / 上海', tz: 'Asia/Shanghai' },
  { label: '东京', tz: 'Asia/Tokyo' },
  { label: '新加坡', tz: 'Asia/Singapore' },
  { label: '伦敦', tz: 'Europe/London' },
  { label: '巴黎 / 柏林', tz: 'Europe/Paris' },
  { label: '纽约', tz: 'America/New_York' },
  { label: '硅谷 / 洛杉矶', tz: 'America/Los_Angeles' },
  { label: '悉尼', tz: 'Australia/Sydney' },
];

interface ResolvedZonedTime {
  hour24: number;
  minute: number;
  second: number;
  timeText: string;
  period: string;
  dateLabel: string;
  dayDiffLabel: string;
  isDaytime: boolean;
}

const ZONED_DTF_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_CACHED_TIMEZONE_FORMATTERS = 64;

function getCachedZonedDateTimeFormat(timeZone: string): Intl.DateTimeFormat {
  const existing = ZONED_DTF_CACHE.get(timeZone);
  if (existing) return existing;
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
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
  ZONED_DTF_CACHE.set(timeZone, formatter);
  return formatter;
}

function resolveZonedTime(
  now: Date,
  timezone: string,
  format24h: boolean,
  showSeconds: boolean,
): ResolvedZonedTime {
  const safeTz =
    !timezone || timezone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : timezone;

  let year = now.getFullYear();
  let month = now.getMonth() + 1;
  let day = now.getDate();
  let hour24 = now.getHours();
  let minute = now.getMinutes();
  let second = now.getSeconds();
  let weekdayShort = '';

  try {
    const dtf = getCachedZonedDateTimeFormat(safeTz);
    const parts = dtf.formatToParts(now);
    for (const p of parts) {
      if (p.type === 'year') year = Number(p.value) || year;
      else if (p.type === 'month') month = Number(p.value) || month;
      else if (p.type === 'day') day = Number(p.value) || day;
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
      ? '今天'
      : diffDays === 1
        ? '明天'
        : diffDays === -1
          ? '昨天'
          : `${month}/${day}`;

  const dateLabel = `${month}月${day}日 ${weekdayShort}`.trim();
  const isDaytime = hour24 >= 6 && hour24 < 18;

  return {
    hour24,
    minute,
    second,
    timeText,
    period,
    dateLabel,
    dayDiffLabel,
    isDaytime,
  };
}

const AnalogClockDial: React.FC<{
  sizePx: number;
  hour24: number;
  minute: number;
  second: number;
  showSeconds: boolean;
  isDaytime: boolean;
}> = ({ sizePx, hour24, minute, second, showSeconds, isDaytime }) => {
  const cx = sizePx / 2;
  const cy = sizePx / 2;
  const r = sizePx / 2 - 2;

  const hourAngle = ((hour24 % 12) + minute / 60) * 30;
  const minuteAngle = (minute + second / 60) * 6;
  const secondAngle = second * 6;

  const dialBg = isDaytime ? 'rgba(248, 250, 252, 0.94)' : 'rgba(15, 23, 42, 0.92)';
  const tickColor = isDaytime ? '#334155' : '#cbd5e1';
  const handColor = isDaytime ? '#0f172a' : '#f8fafc';

  return (
    <svg
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${sizePx} ${sizePx}`}
      className="shrink-0 drop-shadow-sm"
      role="img"
      aria-label={`时钟表盘 ${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`}
    >
      <title>{`时钟表盘 ${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`}</title>
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill={dialBg}
        stroke={isDaytime ? 'rgba(148,163,184,0.45)' : 'rgba(255,255,255,0.2)'}
        strokeWidth={1.5}
      />
      {/* 12 Hour ticks */}
      {Array.from({ length: 12 }).map((_, idx) => {
        const angleRad = ((idx * 30 - 90) * Math.PI) / 180;
        const isQuarter = idx % 3 === 0;
        const innerR = r - (isQuarter ? 5.5 : 3.5);
        const outerR = r - 1.8;
        return (
          <line
            key={idx}
            x1={cx + innerR * Math.cos(angleRad)}
            y1={cy + innerR * Math.sin(angleRad)}
            x2={cx + outerR * Math.cos(angleRad)}
            y2={cy + outerR * Math.sin(angleRad)}
            stroke={tickColor}
            strokeWidth={isQuarter ? 1.6 : 1}
            strokeLinecap="round"
            opacity={isQuarter ? 0.9 : 0.45}
          />
        );
      })}
      {/* Hour Hand */}
      <line
        x1={cx}
        y1={cy}
        x2={cx}
        y2={cy - r * 0.48}
        stroke={handColor}
        strokeWidth={2.4}
        strokeLinecap="round"
        transform={`rotate(${hourAngle} ${cx} ${cy})`}
      />
      {/* Minute Hand */}
      <line
        x1={cx}
        y1={cy}
        x2={cx}
        y2={cy - r * 0.72}
        stroke={handColor}
        strokeWidth={1.8}
        strokeLinecap="round"
        transform={`rotate(${minuteAngle} ${cx} ${cy})`}
      />
      {/* Optional Coral-Orange Second Hand */}
      {showSeconds && (
        <line
          x1={cx}
          y1={cy + r * 0.16}
          x2={cx}
          y2={cy - r * 0.78}
          stroke="#f97316"
          strokeWidth={1.1}
          strokeLinecap="round"
          transform={`rotate(${secondAngle} ${cx} ${cy})`}
        />
      )}
      <circle cx={cx} cy={cy} r={2.2} fill={showSeconds ? '#f97316' : handColor} />
    </svg>
  );
};

export const WorldClockWidget: React.FC<WorldClockWidgetProps> = ({ item }) => {
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const timezone =
    typeof item.config?.timezone === 'string' && item.config.timezone.trim()
      ? item.config.timezone.trim()
      : 'local';
  const rawLabel =
    typeof item.config?.label === 'string' && item.config.label.trim()
      ? item.config.label.trim()
      : '';
  const defaultPresetLabel =
    PRESET_TIMEZONES.find((p) => p.tz === timezone)?.label ??
    (timezone === 'local' ? '本地时间' : timezone.split('/').pop()?.replace(/_/g, ' ') || '时钟');
  const displayLabel =
    rawLabel && !(rawLabel === '本地时间' && timezone !== 'local') ? rawLabel : defaultPresetLabel;

  const format24h = item.config?.format24h !== false;
  const dialStyle: DialStyle =
    item.config?.dialStyle === 'analog' || item.config?.style === 'analog' ? 'analog' : 'digital';
  const showSeconds =
    typeof item.config?.showSeconds === 'boolean'
      ? item.config.showSeconds
      : dialStyle === 'analog' || item.size === '2x2' || item.size === '4x2';

  const [now, setNow] = useState(() => new Date());
  const [popoverOpen, setPopoverOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isPageVisible) return;

    let timerId: number | null = null;
    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      const current = new Date();
      setNow(current);
      const delayMs = showSeconds
        ? 1000 - (current.getTime() % 1000) + 10
        : (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 20;
      timerId = window.setTimeout(scheduleNext, Math.max(200, delayMs));
    };

    scheduleNext();
    return clearTimer;
  }, [showSeconds, isPageVisible]);

  const zoned = useMemo(
    () => resolveZonedTime(now, timezone, format24h, showSeconds),
    [now, timezone, format24h, showSeconds],
  );

  const patchConfig = (patch: Record<string, unknown>) => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        ...patch,
      },
    });
  };

  const renderConfigPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={340}
      maxHeight={460}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <Globe2 className="w-4 h-4 text-sky-400" />
          <span>世界时钟 · {displayLabel}</span>
        </div>
        <button
          type="button"
          onClick={() => setPopoverOpen(false)}
          className="mac-traffic-close"
          aria-label="关闭世界时钟配置"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="p-4 space-y-3 overflow-y-auto mac-scrollbar">
        {/* Dial Style Switcher: Digital vs Analog */}
        <div className="grid grid-cols-2 gap-2 bg-white/8 p-1 rounded-xl border border-white/10">
          <button
            type="button"
            onClick={() => patchConfig({ dialStyle: 'digital' })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              dialStyle === 'digital' ? 'bg-sky-500 text-white' : 'text-white/70 hover:text-white'
            }`}
          >
            <ClockIcon className="w-3.5 h-3.5" />
            <span>数字时钟</span>
          </button>
          <button
            type="button"
            onClick={() => patchConfig({ dialStyle: 'analog' })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              dialStyle === 'analog' ? 'bg-sky-500 text-white' : 'text-white/70 hover:text-white'
            }`}
          >
            <Watch className="w-3.5 h-3.5" />
            <span>石英表盘</span>
          </button>
        </div>

        {/* Timezone Quick Grid */}
        <div>
          <div className="text-[11px] text-white/60 mb-1.5">选择城市与时区（支持多实例并排）</div>
          <div className="grid grid-cols-2 gap-1.5">
            {PRESET_TIMEZONES.map((preset) => (
              <button
                key={preset.tz}
                type="button"
                onClick={() =>
                  patchConfig({
                    timezone: preset.tz,
                    label: preset.label,
                  })
                }
                className={`px-2.5 py-1.5 rounded-lg text-xs text-left truncate transition cursor-pointer ${
                  timezone === preset.tz
                    ? 'bg-sky-500 text-white font-medium'
                    : 'bg-white/8 hover:bg-white/16 text-white/85'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Format toggles */}
        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-xs text-white/80">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={format24h}
              onChange={() => patchConfig({ format24h: !format24h })}
              className="accent-sky-500 cursor-pointer"
            />
            <span>24 小时制</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showSeconds}
              onChange={() => patchConfig({ showSeconds: !showSeconds })}
              className="accent-sky-500 cursor-pointer"
            />
            <span>显示秒针/秒数</span>
          </label>
        </div>
      </div>
    </ActionPopover>
  );

  const bgGradient = zoned.isDaytime
    ? 'bg-gradient-to-br from-slate-800/75 via-slate-900/78 to-indigo-950/82'
    : 'bg-gradient-to-br from-slate-950/86 via-slate-900/84 to-indigo-950/88';

  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className={`w-full h-full flex flex-col items-center justify-center ${bgGradient} text-white p-1 select-none hover:brightness-110 transition cursor-pointer`}
          title={`${displayLabel} ${zoned.timeText}（点击切换时区与表盘样式）`}
        >
          {dialStyle === 'analog' ? (
            <AnalogClockDial
              sizePx={46}
              hour24={zoned.hour24}
              minute={zoned.minute}
              second={zoned.second}
              showSeconds={showSeconds}
              isDaytime={zoned.isDaytime}
            />
          ) : (
            <>
              <span className="text-[9px] text-sky-300 truncate max-w-full leading-none mb-0.5">
                {displayLabel}
              </span>
              <span className="text-sm font-bold clock-tabular leading-tight">
                {zoned.timeText.slice(0, 5)}
              </span>
              <span className="text-[8px] text-white/60 leading-none mt-0.5">
                {zoned.dayDiffLabel}
              </span>
            </>
          )}
        </div>
        {renderConfigPopover()}
      </>
    );
  }

  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className={`w-full h-full flex items-center justify-between gap-2 px-3 py-2 ${bgGradient} text-white select-none hover:brightness-110 transition cursor-pointer`}
          title="点击切换时区或表盘/数字样式"
        >
          <div className="min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[10px] text-sky-300 font-medium">
              <span className="truncate">{displayLabel}</span>
              <span className="text-white/50 shrink-0">· {zoned.dayDiffLabel}</span>
            </div>
            <div className="flex items-baseline gap-1 mt-0.5">
              <span className="text-xl font-bold clock-tabular leading-none">{zoned.timeText}</span>
              {zoned.period && (
                <span className="text-[10px] text-white/70 font-medium">{zoned.period}</span>
              )}
            </div>
            <span className="text-[9px] text-white/60 truncate mt-0.5">{zoned.dateLabel}</span>
          </div>

          <AnalogClockDial
            sizePx={46}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
        </div>
        {renderConfigPopover()}
      </>
    );
  }

  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 ${bgGradient} text-white select-none hover:brightness-110 transition cursor-pointer`}
          title="点击切换时区或表盘样式"
        >
          <span className="text-[10px] font-medium text-sky-300 truncate max-w-full">
            {displayLabel}
          </span>
          <AnalogClockDial
            sizePx={52}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
          <div className="flex flex-col items-center">
            <span className="text-xs font-bold clock-tabular">{zoned.timeText}</span>
            <span className="text-[9px] text-white/60">{zoned.dayDiffLabel}</span>
          </div>
        </div>
        {renderConfigPopover()}
      </>
    );
  }

  // 2x2 and 4x2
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
          isWide
            ? 'flex-row items-center justify-around px-5'
            : 'flex-col items-center justify-between p-3'
        } ${bgGradient} text-white select-none hover:brightness-108 transition cursor-pointer`}
        title="点击切换世界时钟城市与表盘样式"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
          <Globe2 className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{displayLabel}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/75">
            {zoned.dayDiffLabel}
          </span>
        </div>

        {dialStyle === 'analog' ? (
          <AnalogClockDial
            sizePx={isWide ? 96 : 78}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
        ) : (
          <div className="flex items-baseline gap-1.5">
            <span
              className={`font-bold clock-tabular leading-none ${isWide ? 'text-4xl' : 'text-2xl'}`}
            >
              {zoned.timeText}
            </span>
            {zoned.period && (
              <span className="text-xs text-white/70 font-medium">{zoned.period}</span>
            )}
          </div>
        )}

        <div className="text-[11px] text-white/75 flex items-center gap-1.5">
          {dialStyle === 'analog' && (
            <span className="font-semibold clock-tabular text-white">{zoned.timeText} ·</span>
          )}
          <span>{zoned.dateLabel}</span>
        </div>
      </div>
      {renderConfigPopover()}
    </>
  );
};

export default WorldClockWidget;
