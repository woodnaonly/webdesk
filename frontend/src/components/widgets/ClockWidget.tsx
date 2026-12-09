import type React from 'react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { toast } from '@/components/desktop/ToastContainer';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { WeatherResponse } from '@/types';
import { formatClockTime, formatLunarShort, formatMonthDay, formatWeekday } from '@/utils/lunar';
import {
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  parseTimeMinutes,
  persistSunTimesFromWeather,
} from './weatherCache';

const CalendarTodoPopover = lazyWithRetry(() =>
  import('./CalendarTodoPopover').then((m) => ({ default: m.CalendarTodoPopover })),
);

function computeHumanisticGreeting(
  hour: number,
  greetingName: string | undefined,
  lateNightEasterEgg: boolean,
): string {
  const cleanName = greetingName?.trim();
  const suffix = cleanName ? `，${cleanName}` : '';

  // 03:00 ~ 05:00 20% probability warm dream Easter egg
  if (hour >= 3 && hour < 5 && lateNightEasterEgg) {
    return '夜深了，好梦 🌙';
  }

  if (hour >= 5 && hour < 9) {
    return `早安${suffix}，愿今天元气满满`;
  }
  if (hour >= 9 && hour < 12) {
    return `上午好${suffix}，保持专注与热爱`;
  }
  if (hour >= 12 && hour < 18) {
    return `下午好${suffix}，喝杯茶舒展一下吧`;
  }
  if (hour >= 18 && hour < 23) {
    return `晚上好${suffix}，享受属于你的静谧时光`;
  }
  return `夜深了${suffix}，早点休息`;
}

function buildNaturalWeatherBrief(weather: WeatherResponse, now: Date): string {
  const currentTemp = Math.round(weather.temperature);
  const currentCond = weather.conditionText || '晴';
  const today = weather.daily?.[0];
  const tomorrow = weather.daily?.[1];

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const sunsetMinutes = parseTimeMinutes(today?.sunset, 18 * 60 + 30);
  const isAfterSunset = nowMinutes >= sunsetMinutes;

  if (isAfterSunset && tomorrow) {
    const tomorrowMax = Math.round(tomorrow.tempMax);
    const tomorrowCond = tomorrow.conditionText || currentCond;
    return `当前${currentCond} ${currentTemp}°C，明日最高 ${tomorrowMax}°C · ${tomorrowCond}`;
  }

  if (today) {
    const todayMax = Math.round(today.tempMax);
    return `当前${currentCond} ${currentTemp}°C，今日最高 ${todayMax}°C`;
  }

  return `${weather.city} · 当前${currentCond} ${currentTemp}°C`;
}

export function computeResponsiveClockFontSize(fontSize: number, showSeconds: boolean): string {
  const safePx = Number.isFinite(fontSize) ? Math.max(24, Math.round(fontSize)) : 64;
  return showSeconds ? `min(${safePx}px, 13.5vw)` : `min(${safePx}px, 18vw)`;
}

export const ClockWidget: React.FC = () => {
  const clock = useDesktopStore((s) => s.settings.clock);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const weatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const isPageVisible = usePageVisibility();

  const [now, setNow] = useState<Date>(() => new Date());
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [weather, setWeather] = useState<WeatherResponse | null>(() =>
    getCachedWeather(weatherCity, weatherCoords),
  );

  const rootRef = useRef<HTMLDivElement | null>(null);

  // Stable 20% probability roll per hour for the 03:00-05:00 "好梦" Easter egg
  const currentHour = now.getHours();
  const lateNightEasterEgg = useMemo(() => {
    if (currentHour < 3 || currentHour >= 5) return false;
    return Math.random() < 0.2;
  }, [currentHour]);

  useEffect(() => {
    if (!clock.visible || !isPageVisible) return;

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
      const delayMs = clock.showSeconds
        ? 1000 - (current.getTime() % 1000) + 10
        : (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 20;
      timerId = window.setTimeout(scheduleNext, Math.max(200, delayMs));
    };

    scheduleNext();
    return clearTimer;
  }, [clock.visible, clock.showSeconds, isPageVisible]);

  // Fetch weather when natural weather is enabled OR theme is 'sunset' so sun times stay fresh
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const showNaturalWeather = Boolean(clock.showNaturalWeather);
  const shouldSyncWeather = clock.visible && (showNaturalWeather || theme === 'sunset');

  useEffect(() => {
    if (!shouldSyncWeather) return;
    let cancelled = false;
    const coords =
      weatherCoords?.lat !== undefined && weatherCoords?.lon !== undefined
        ? { lat: weatherCoords.lat, lon: weatherCoords.lon }
        : undefined;

    fetchSharedWeather(weatherCity, coords, false)
      .then((data) => {
        if (cancelled) return;
        persistSunTimesFromWeather(data);
        setWeather(data);
      })
      .catch(() => {
        if (cancelled) return;
        setWeather((prev) => prev ?? createFallbackWeather(weatherCity, coords));
      });

    return () => {
      cancelled = true;
    };
  }, [shouldSyncWeather, weatherCity, weatherCoords?.lat, weatherCoords?.lon]);

  if (!clock.visible) {
    return <div className={layoutMode === 'minimal' ? 'h-4' : 'h-8'} />;
  }

  const { time, period } = formatClockTime(now, clock.format24h, clock.showSeconds);
  const dateParts: string[] = [];
  if (clock.showDate) dateParts.push(formatMonthDay(now));
  if (clock.showWeekday) dateParts.push(formatWeekday(now));
  if (clock.showLunar) dateParts.push(formatLunarShort(now));

  const showGreeting = clock.showGreeting ?? true;
  const greetingText = showGreeting
    ? computeHumanisticGreeting(currentHour, clock.greetingName, lateNightEasterEgg)
    : '';
  const naturalWeatherText =
    showNaturalWeather && weather ? buildNaturalWeatherBrief(weather, now) : '';

  const switchMinimalMode = () => {
    setCalendarOpen(false);
    const nextMinimal = layoutMode === 'widget';
    toggleLayoutMode();
    toast.info(nextMinimal ? '已进入极简模式' : '已返回组件模式');
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.altKey) {
      e.preventDefault();
      switchMinimalMode();
      return;
    }
    if (e.detail > 1) return;
    setCalendarOpen((prev) => !prev);
  };

  const handleDoubleClick = () => {
    switchMinimalMode();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.altKey) {
        switchMinimalMode();
        return;
      }
      setCalendarOpen((prev) => !prev);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // Allow Alt/Ctrl + Right-Click to escape to browser native context menu
    if (e.altKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, { type: 'clock' });
  };

  return (
    <>
      <div
        ref={rootRef}
        role="button"
        tabIndex={0}
        aria-expanded={calendarOpen}
        aria-haspopup="dialog"
        aria-label="桌面时钟，按回车或空格展开万年历与今日待办"
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        title="单击展开万年历与今日待办 · Alt+单击或双击切换极简模式 · 右键时钟设置"
        className="group flex max-w-full cursor-pointer flex-col items-center justify-center rounded-2xl px-3 py-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#1890ff]"
        style={{ color: clock.color || '#ffffff' }}
      >
        <div className="flex max-w-full items-baseline justify-center gap-1.5">
          <time
            className="clock-tabular transition-transform duration-200 group-hover:scale-[1.015]"
            style={{
              fontSize: computeResponsiveClockFontSize(clock.fontSize, clock.showSeconds),
              fontWeight: clock.fontWeight || 500,
            }}
          >
            {time}
          </time>
          {!clock.format24h && period && (
            <span
              className="font-medium tracking-wider opacity-85"
              style={{
                fontSize: `min(${Math.max(14, Math.round(clock.fontSize * 0.28))}px, 4.8vw)`,
                textShadow: '0 2px 8px rgba(0,0,0,0.28)',
              }}
            >
              {period}
            </span>
          )}
        </div>

        {dateParts.length > 0 && (
          <div
            className="mt-1 flex flex-wrap items-center justify-center gap-2.5 text-[14px] font-normal tracking-wide opacity-88"
            style={{ textShadow: '0 1px 6px rgba(0,0,0,0.35)' }}
          >
            {dateParts.map((part, idx) => (
              <span key={`${part}-${idx}`}>{part}</span>
            ))}
          </div>
        )}

        {(greetingText || naturalWeatherText) && (
          <div
            className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 px-3 py-0.5 rounded-full bg-black/15 backdrop-blur-[2px] text-[12.5px] font-normal tracking-wide opacity-90 transition-opacity group-hover:opacity-100"
            style={{ textShadow: '0 1px 5px rgba(0,0,0,0.38)' }}
          >
            {greetingText && <span>{greetingText}</span>}
            {greetingText && naturalWeatherText && <span className="opacity-55">·</span>}
            {naturalWeatherText && <span>{naturalWeatherText}</span>}
          </div>
        )}
      </div>

      {calendarOpen && (
        <ModalErrorBoundary
          modalKey="calendarTodoPopover"
          modalName="万年历与待办浮层"
          onClose={() => setCalendarOpen(false)}
        >
          <Suspense fallback={null}>
            <CalendarTodoPopover
              open={calendarOpen}
              onClose={() => setCalendarOpen(false)}
              anchorEl={rootRef.current}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}
    </>
  );
};
