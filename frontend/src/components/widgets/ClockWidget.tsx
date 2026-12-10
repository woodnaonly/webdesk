import type React from 'react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { toast } from '@/components/desktop/ToastContainer';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { type AppLocale, type I18nKey, type TranslationParams, useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { WeatherResponse } from '@/types';
import { formatClockTime, formatLunarShort, formatMonthDay, formatWeekday } from '@/utils/lunar';
import { isDarkCssColor, resolveTextScaleFactor } from '@/utils/themeTokens';
import {
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  parseTimeMinutes,
  persistSunTimesFromWeather,
} from './weatherCache';

const loadCalendarTodoPopover = () =>
  import('./CalendarTodoPopover').then((m) => ({ default: m.CalendarTodoPopover }));

const CalendarTodoPopover = lazyWithRetry(loadCalendarTodoPopover);

/** Delay single-click popover open briefly so double-click isn't intercepted by ActionPopover's backdrop */
export const CLOCK_CLICK_DISTINGUISH_MS = 250;
/** Standard OS double-click window for recovering slightly slower 2nd clicks that hit the newly mounted backdrop */
export const CLOCK_DOUBLE_CLICK_RECOVERY_MS = 500;
const CLOCK_DOUBLE_CLICK_MAX_DISTANCE_PX = 24;

type TranslateFn = (key: I18nKey, params?: TranslationParams) => string;

function computeHumanisticGreeting(
  hour: number,
  greetingName: string | undefined,
  lateNightEasterEgg: boolean,
  locale: AppLocale,
  t: TranslateFn,
): string {
  const cleanName = greetingName?.trim();
  const suffix = cleanName ? (locale === 'en-US' ? `, ${cleanName}` : `，${cleanName}`) : '';

  // 03:00 ~ 05:00 20% probability warm dream Easter egg
  if (hour >= 3 && hour < 5 && lateNightEasterEgg) {
    return t('clock.greeting.dream');
  }

  if (hour >= 5 && hour < 9) {
    return t('clock.greeting.earlyMorning', { name: suffix });
  }
  if (hour >= 9 && hour < 12) {
    return t('clock.greeting.morning', { name: suffix });
  }
  if (hour >= 12 && hour < 18) {
    return t('clock.greeting.afternoon', { name: suffix });
  }
  if (hour >= 18 && hour < 23) {
    return t('clock.greeting.evening', { name: suffix });
  }
  return t('clock.greeting.lateNight', { name: suffix });
}

function buildNaturalWeatherBrief(weather: WeatherResponse, now: Date, t: TranslateFn): string {
  const currentTemp = Math.round(weather.temperature);
  const currentCond = weather.conditionText || t('clock.weather.defaultCond');
  const today = weather.daily?.[0];
  const tomorrow = weather.daily?.[1];

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const sunsetMinutes = parseTimeMinutes(today?.sunset, 18 * 60 + 30);
  const isAfterSunset = nowMinutes >= sunsetMinutes;

  if (isAfterSunset && tomorrow) {
    const tomorrowMax = Math.round(tomorrow.tempMax);
    const tomorrowCond = tomorrow.conditionText || currentCond;
    return t('clock.weather.afterSunset', {
      cond: currentCond,
      temp: currentTemp,
      tomorrowMax,
      tomorrowCond,
    });
  }

  if (today) {
    const todayMax = Math.round(today.tempMax);
    return t('clock.weather.today', {
      cond: currentCond,
      temp: currentTemp,
      todayMax,
    });
  }

  return t('clock.weather.fallback', {
    city: weather.city,
    cond: currentCond,
    temp: currentTemp,
  });
}

function formatLocalizedMonthDay(date: Date, locale: AppLocale): string {
  if (locale === 'en-US') {
    try {
      return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date);
    } catch {
      return `${date.getMonth() + 1}/${date.getDate()}`;
    }
  }
  return formatMonthDay(date);
}

function formatLocalizedWeekday(date: Date, locale: AppLocale): string {
  if (locale === 'en-US') {
    try {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(date);
    } catch {
      return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
        date.getDay()
      ];
    }
  }
  return formatWeekday(date);
}

export function computeResponsiveClockFontSize(fontSize: number, showSeconds: boolean): string {
  const safePx = Number.isFinite(fontSize) ? Math.max(24, Math.round(fontSize)) : 64;
  return showSeconds ? `min(${safePx}px, 13.5vw)` : `min(${safePx}px, 18vw)`;
}

export const ClockWidget: React.FC = () => {
  const { t, locale } = useI18n();
  const clock = useDesktopStore((s) => s.settings.clock);
  const textScale = useDesktopStore((s) => s.settings.color?.textScale);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const weatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const isPageVisible = usePageVisibility();

  const [now, setNow] = useState<Date>(() => new Date());
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const [weather, setWeather] = useState<WeatherResponse | null>(() =>
    getCachedWeather(weatherCity, weatherCoords),
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  const singleClickTimerRef = useRef<number | null>(null);
  const suppressDoubleClickTimerRef = useRef<number | null>(null);
  const suppressNextDoubleClickRef = useRef(false);
  const lastSingleClickRef = useRef<{ at: number; x: number; y: number } | null>(null);

  const clearSingleClickTimer = () => {
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (singleClickTimerRef.current !== null) {
        window.clearTimeout(singleClickTimerRef.current);
        singleClickTimerRef.current = null;
      }
      if (suppressDoubleClickTimerRef.current !== null) {
        window.clearTimeout(suppressDoubleClickTimerRef.current);
        suppressDoubleClickTimerRef.current = null;
      }
    };
  }, []);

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
  if (clock.showDate) dateParts.push(formatLocalizedMonthDay(now, locale));
  if (clock.showWeekday) dateParts.push(formatLocalizedWeekday(now, locale));
  if (clock.showLunar && locale === 'zh-CN') dateParts.push(formatLunarShort(now));

  const showGreeting = clock.showGreeting ?? true;
  const greetingText = showGreeting
    ? computeHumanisticGreeting(currentHour, clock.greetingName, lateNightEasterEgg, locale, t)
    : '';
  const naturalWeatherText =
    showNaturalWeather && weather ? buildNaturalWeatherBrief(weather, now, t) : '';

  const toggleCalendarPopover = () => {
    setPopoverAnchorEl(rootRef.current);
    setCalendarOpen((prev) => {
      const next = !prev;
      if (!next) {
        lastSingleClickRef.current = null;
      }
      return next;
    });
  };

  const closeCalendarPopover = () => {
    lastSingleClickRef.current = null;
    setCalendarOpen(false);
  };

  const switchMinimalMode = () => {
    clearSingleClickTimer();
    lastSingleClickRef.current = null;
    setCalendarOpen(false);
    const nextMinimal = useDesktopStore.getState().settings.layout.mode === 'widget';
    toggleLayoutMode();
    toast.info(nextMinimal ? t('clock.toastMinimal') : t('clock.toastWidget'));
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.altKey) {
      e.preventDefault();
      switchMinimalMode();
      return;
    }
    if (e.detail > 1) {
      clearSingleClickTimer();
      return;
    }

    const nowMs = Date.now();
    const prevClick = lastSingleClickRef.current;
    // Recover double-click / double-tap when the 2nd click arrives within the disambiguation
    // window with e.detail <= 1 (e.g. slight mouse drift > Windows' 4px metric or mobile double-tap).
    if (singleClickTimerRef.current !== null && prevClick) {
      const dx = e.clientX - prevClick.x;
      const dy = e.clientY - prevClick.y;
      if (
        nowMs - prevClick.at <= CLOCK_DOUBLE_CLICK_RECOVERY_MS &&
        dx * dx + dy * dy <= CLOCK_DOUBLE_CLICK_MAX_DISTANCE_PX ** 2
      ) {
        suppressNextDoubleClickRef.current = true;
        if (suppressDoubleClickTimerRef.current !== null) {
          window.clearTimeout(suppressDoubleClickTimerRef.current);
        }
        suppressDoubleClickTimerRef.current = window.setTimeout(() => {
          suppressNextDoubleClickRef.current = false;
          suppressDoubleClickTimerRef.current = null;
        }, 0);
        switchMinimalMode();
        return;
      }
    }

    clearSingleClickTimer();
    void loadCalendarTodoPopover();
    lastSingleClickRef.current = {
      at: nowMs,
      x: e.clientX,
      y: e.clientY,
    };
    singleClickTimerRef.current = window.setTimeout(() => {
      singleClickTimerRef.current = null;
      toggleCalendarPopover();
    }, CLOCK_CLICK_DISTINGUISH_MS);
  };

  const handleDoubleClick = () => {
    if (suppressNextDoubleClickRef.current) {
      suppressNextDoubleClickRef.current = false;
      if (suppressDoubleClickTimerRef.current !== null) {
        window.clearTimeout(suppressDoubleClickTimerRef.current);
        suppressDoubleClickTimerRef.current = null;
      }
      return;
    }
    switchMinimalMode();
  };

  const handleCalendarBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const lastClick = lastSingleClickRef.current;
    const anchor = rootRef.current;
    if (lastClick && anchor) {
      const elapsed = Date.now() - lastClick.at;
      const dx = e.clientX - lastClick.x;
      const dy = e.clientY - lastClick.y;
      const withinDistance = dx * dx + dy * dy <= CLOCK_DOUBLE_CLICK_MAX_DISTANCE_PX ** 2;
      const rect = anchor.getBoundingClientRect();
      const insideClock =
        rect.width > 0 &&
        rect.height > 0 &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;

      if (
        elapsed >= 0 &&
        elapsed <= CLOCK_DOUBLE_CLICK_RECOVERY_MS &&
        withinDistance &&
        insideClock
      ) {
        switchMinimalMode();
        return;
      }
    }
    closeCalendarPopover();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      clearSingleClickTimer();
      if (e.altKey) {
        switchMinimalMode();
        return;
      }
      toggleCalendarPopover();
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // Allow Alt/Ctrl + Right-Click to escape to browser native context menu
    if (e.altKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    clearSingleClickTimer();
    lastSingleClickRef.current = null;
    openContextMenu(e.clientX, e.clientY, { type: 'clock' });
  };

  const scaledClockFontSize = Math.max(
    24,
    Math.min(180, Math.round(clock.fontSize * resolveTextScaleFactor(textScale))),
  );
  const clockTextShadow = isDarkCssColor(clock.color)
    ? '0 1px 4px rgba(255,255,255,0.42)'
    : undefined;

  return (
    <>
      <div
        ref={rootRef}
        role="button"
        tabIndex={0}
        aria-expanded={calendarOpen}
        aria-haspopup="dialog"
        aria-label={t('clock.ariaLabel')}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        title={t('clock.titleHint')}
        className="group flex max-w-full cursor-pointer flex-col items-center justify-center rounded-2xl px-3 py-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        style={{ color: clock.color || '#ffffff' }}
      >
        <div className="flex max-w-full items-baseline justify-center gap-1.5">
          <time
            className="clock-tabular transition-transform duration-200 group-hover:scale-[1.015]"
            style={{
              fontSize: computeResponsiveClockFontSize(scaledClockFontSize, clock.showSeconds),
              fontWeight: clock.fontWeight || 500,
              ...(clockTextShadow ? { textShadow: clockTextShadow } : {}),
            }}
          >
            {time}
          </time>
          {!clock.format24h && period && (
            <span
              className="font-medium tracking-wider opacity-85"
              style={{
                fontSize: `min(${Math.max(14, Math.round(scaledClockFontSize * 0.28))}px, 4.8vw)`,
                textShadow: clockTextShadow ?? '0 2px 8px rgba(0,0,0,0.28)',
              }}
            >
              {period}
            </span>
          )}
        </div>

        {dateParts.length > 0 && (
          <div
            className="mt-1 flex flex-wrap items-center justify-center gap-2.5 text-[14px] font-normal tracking-wide opacity-88"
            style={{ textShadow: clockTextShadow ?? '0 1px 6px rgba(0,0,0,0.35)' }}
          >
            {dateParts.map((part, idx) => (
              <span key={`${part}-${idx}`}>{part}</span>
            ))}
          </div>
        )}

        {(greetingText || naturalWeatherText) && (
          <div
            className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 px-3 py-0.5 rounded-full bg-black/15 backdrop-blur-[2px] text-[12.5px] font-normal tracking-wide opacity-90 transition-opacity group-hover:opacity-100"
            style={{ textShadow: clockTextShadow ?? '0 1px 5px rgba(0,0,0,0.38)' }}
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
          modalName={t('clock.calendarPopoverName')}
          onClose={closeCalendarPopover}
        >
          <Suspense fallback={null}>
            <CalendarTodoPopover
              open={calendarOpen}
              onClose={closeCalendarPopover}
              onBackdropClick={handleCalendarBackdropClick}
              anchorEl={popoverAnchorEl}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}
    </>
  );
};
