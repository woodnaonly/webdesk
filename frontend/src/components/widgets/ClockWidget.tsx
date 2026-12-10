import type React from 'react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Globe2, SlidersHorizontal } from 'lucide-react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { toast } from '@/components/desktop/ToastContainer';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { type AppLocale, type I18nKey, type TranslationParams, useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { ClockZoneItem, WeatherCoords, WeatherResponse } from '@/types';
import { formatLunarShortFromYmd } from '@/utils/lunar';
import { isDarkCssColor, resolveTextScaleFactor } from '@/utils/themeTokens';
import {
  buildExternalWeatherUrl,
  getWeatherExternalProviderLabel,
  normalizeWeatherExternalProvider,
} from './weather/weatherHelpers';
import {
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  makeWeatherCacheKey,
  parseTimeMinutes,
  persistSunTimesFromWeather,
} from './weatherCache';
import {
  isSingleLocalDefaultZone,
  resolveClockZoneDisplayLabel,
  resolveEffectiveClockZones,
  resolveZonedTime,
} from './world-clock/worldClockUtils';

const loadCalendarTodoPopover = () =>
  import('./CalendarTodoPopover').then((m) => ({ default: m.CalendarTodoPopover }));
const loadClockZonesPopover = () =>
  import('./clock/ClockZonesPopover').then((m) => ({ default: m.ClockZonesPopover }));

const CalendarTodoPopover = lazyWithRetry(loadCalendarTodoPopover);
const ClockZonesPopover = lazyWithRetry(loadClockZonesPopover);

/** Delay single-click popover open briefly so double-click isn't intercepted by ActionPopover's backdrop */
export const CLOCK_CLICK_DISTINGUISH_MS = 250;
/** Standard OS double-click window for recovering slightly slower 2nd clicks that hit the newly mounted backdrop */
export const CLOCK_DOUBLE_CLICK_RECOVERY_MS = 500;
const CLOCK_DOUBLE_CLICK_MAX_DISTANCE_PX = 24;

export const OPEN_CLOCK_ZONES_POPOVER_EVENT = 'webdesk:open-clock-zones-popover';

type TranslateFn = (key: I18nKey, params?: TranslationParams) => string;

function normalizePlaceName(raw: string): string {
  return raw.trim().replace(/市$/, '').toLowerCase();
}

function shouldPrefixWeatherCity(cityName: string, shownRegionTitle: string): boolean {
  const cleanCity = normalizePlaceName(cityName);
  if (!cleanCity) return false;
  const cleanRegion = normalizePlaceName(shownRegionTitle);
  if (!cleanRegion) return true;
  return !cleanRegion.includes(cleanCity);
}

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

function buildNaturalWeatherBrief(
  weather: WeatherResponse,
  localHour24: number,
  localMinute: number,
  t: TranslateFn,
  cityPrefix?: string,
): string {
  const currentTemp = Math.round(weather.temperature);
  const currentCond = weather.conditionText || t('clock.weather.defaultCond');
  const today = weather.daily?.[0];
  const tomorrow = weather.daily?.[1];

  const nowMinutes = localHour24 * 60 + localMinute;
  const sunsetMinutes = parseTimeMinutes(today?.sunset, 18 * 60 + 30);
  const isAfterSunset = nowMinutes >= sunsetMinutes;
  const cleanPrefix = cityPrefix?.trim();

  if (isAfterSunset && tomorrow) {
    const tomorrowMax = Math.round(tomorrow.tempMax);
    const tomorrowCond = tomorrow.conditionText || currentCond;
    if (cleanPrefix) {
      return t('clock.weather.afterSunsetWithCity', {
        city: cleanPrefix,
        cond: currentCond,
        temp: currentTemp,
        tomorrowMax,
        tomorrowCond,
      });
    }
    return t('clock.weather.afterSunset', {
      cond: currentCond,
      temp: currentTemp,
      tomorrowMax,
      tomorrowCond,
    });
  }

  if (today) {
    const todayMax = Math.round(today.tempMax);
    if (cleanPrefix) {
      return t('clock.weather.todayWithCity', {
        city: cleanPrefix,
        cond: currentCond,
        temp: currentTemp,
        todayMax,
      });
    }
    return t('clock.weather.today', {
      cond: currentCond,
      temp: currentTemp,
      todayMax,
    });
  }

  return t('clock.weather.fallback', {
    city: cleanPrefix || weather.city,
    cond: currentCond,
    temp: currentTemp,
  });
}

export function computeResponsiveClockFontSize(fontSize: number, showSeconds: boolean): string {
  const safePx = Number.isFinite(fontSize) ? Math.max(24, Math.round(fontSize)) : 64;
  return showSeconds ? `min(${safePx}px, 13.5vw)` : `min(${safePx}px, 18vw)`;
}

export function computeMultiZoneCardFontSize(
  scaledFontSize: number,
  zoneCount: number,
  isMinimal: boolean,
): number {
  const ratio = zoneCount <= 2 ? 0.66 : zoneCount === 3 ? 0.58 : 0.54;
  const maxPx = zoneCount <= 2 ? 50 : zoneCount === 3 ? 44 : 40;
  const minimalBonus = isMinimal ? 4 : 0;
  return Math.max(
    24,
    Math.min(maxPx + minimalBonus, Math.round(scaledFontSize * ratio) + minimalBonus),
  );
}

interface CalendarTargetState {
  zoneId: string;
  timezone: string;
  label?: string;
}

interface LastClickRecord {
  at: number;
  x: number;
  y: number;
  anchorEl: HTMLElement | null;
}

export const ClockWidget: React.FC = () => {
  const { t, locale } = useI18n();
  const clock = useDesktopStore((s) => s.settings.clock);
  const textScale = useDesktopStore((s) => s.settings.color?.textScale);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const legacyWeatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const legacyWeatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const isPageVisible = usePageVisibility();

  const zones = useMemo(
    () =>
      resolveEffectiveClockZones(clock.zones, {
        showNaturalWeather: clock.showNaturalWeather,
        legacyWeatherCity,
        legacyWeatherCoords,
      }),
    [clock.zones, clock.showNaturalWeather, legacyWeatherCity, legacyWeatherCoords],
  );
  const isMultiZone = zones.length > 1;
  const singleLocalDefault = isSingleLocalDefaultZone(zones);

  const [now, setNow] = useState<Date>(() => new Date());
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarTarget, setCalendarTarget] = useState<CalendarTargetState | null>(null);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const [zonesPopoverOpen, setZonesPopoverOpen] = useState(false);
  const [zonesAnchorEl, setZonesAnchorEl] = useState<HTMLElement | null>(null);
  const [weatherByKey, setWeatherByKey] = useState<Record<string, WeatherResponse>>(() => {
    const initial: Record<string, WeatherResponse> = {};
    for (const zone of zones) {
      if (!zone.weatherCity) continue;
      const key = makeWeatherCacheKey(zone.weatherCity, zone.weatherCoords);
      const cached = getCachedWeather(zone.weatherCity, zone.weatherCoords);
      if (cached) {
        initial[key] = cached;
      }
    }
    return initial;
  });

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stripScrollRef = useRef<HTMLDivElement | null>(null);
  const manageBtnRef = useRef<HTMLButtonElement | null>(null);
  const singleClickTimerRef = useRef<number | null>(null);
  const suppressDoubleClickTimerRef = useRef<number | null>(null);
  const suppressNextDoubleClickRef = useRef(false);
  const lastSingleClickRef = useRef<LastClickRecord | null>(null);
  const easterEggCacheRef = useRef<Map<string, { hour: number; roll: boolean }>>(new Map());

  const [scrollState, setScrollState] = useState({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  const clearSingleClickTimer = useCallback(() => {
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
  }, []);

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

  // Listen to context menu '管理多时区 / 地区' event to open the quick popover right next to the clock
  useEffect(() => {
    if (!clock.visible) return;
    const onOpenZonesPopover = () => {
      clearSingleClickTimer();
      setCalendarOpen(false);
      void loadClockZonesPopover();
      setZonesAnchorEl(manageBtnRef.current ?? rootRef.current);
      setZonesPopoverOpen(true);
    };
    window.addEventListener(OPEN_CLOCK_ZONES_POPOVER_EVENT, onOpenZonesPopover);
    return () => window.removeEventListener(OPEN_CLOCK_ZONES_POPOVER_EVENT, onOpenZonesPopover);
  }, [clock.visible, clearSingleClickTimer]);

  // Accurate clock tick timer (per-second when showSeconds is on, per-minute otherwise)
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

  // Deduplicated weather specs for all clock zones that have an independent weather city bound
  const showNaturalWeather = Boolean(clock.showNaturalWeather);
  const weatherFetchTargets = useMemo(() => {
    if (!clock.visible || !showNaturalWeather) return [];
    const seen = new Map<string, { key: string; city: string; coords?: WeatherCoords }>();
    for (const zone of zones) {
      const city = zone.weatherCity?.trim();
      if (!city) continue;
      const coords =
        zone.weatherCoords?.lat !== undefined && zone.weatherCoords?.lon !== undefined
          ? { lat: zone.weatherCoords.lat, lon: zone.weatherCoords.lon }
          : undefined;
      const key = makeWeatherCacheKey(city, coords);
      if (!seen.has(key)) {
        seen.set(key, { key, city, coords });
      }
    }
    return Array.from(seen.values());
  }, [clock.visible, showNaturalWeather, zones]);

  // Fetch independent zone weather WITHOUT overwriting global sunset theme sun times
  useEffect(() => {
    if (weatherFetchTargets.length === 0) return;
    let cancelled = false;

    for (const target of weatherFetchTargets) {
      const cached = getCachedWeather(target.city, target.coords);
      if (cached) {
        setWeatherByKey((prev) =>
          prev[target.key] === cached ? prev : { ...prev, [target.key]: cached },
        );
      }
      fetchSharedWeather(target.city, target.coords, false, { persistSunTimes: false })
        .then((data) => {
          if (cancelled) return;
          setWeatherByKey((prev) => ({ ...prev, [target.key]: data }));
        })
        .catch(() => {
          if (cancelled) return;
          setWeatherByKey((prev) =>
            prev[target.key]
              ? prev
              : { ...prev, [target.key]: createFallbackWeather(target.city, target.coords) },
          );
        });
    }

    return () => {
      cancelled = true;
    };
  }, [weatherFetchTargets]);

  // Dedicated sunset-theme sun-times sync strictly bound to global widgetData weather city
  useEffect(() => {
    if (!clock.visible || theme !== 'sunset') return;
    let cancelled = false;
    const coords =
      legacyWeatherCoords?.lat !== undefined && legacyWeatherCoords?.lon !== undefined
        ? { lat: legacyWeatherCoords.lat, lon: legacyWeatherCoords.lon }
        : undefined;

    fetchSharedWeather(legacyWeatherCity, coords, false, { persistSunTimes: true })
      .then((data) => {
        if (!cancelled) {
          persistSunTimesFromWeather(data);
        }
      })
      .catch(() => {
        // Ignore; seasonal fallback handles sunset theme when offline
      });

    return () => {
      cancelled = true;
    };
  }, [clock.visible, theme, legacyWeatherCity, legacyWeatherCoords?.lat, legacyWeatherCoords?.lon]);

  // Measure horizontal overflow for multi-zone card strip & attach horizontal wheel support
  const updateScrollState = useCallback(() => {
    const el = stripScrollRef.current;
    if (!el) {
      setScrollState((prev) =>
        prev.isOverflowing || prev.canScrollLeft || prev.canScrollRight
          ? { isOverflowing: false, canScrollLeft: false, canScrollRight: false }
          : prev,
      );
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    const isOverflowing = maxScroll > 6;
    const canScrollLeft = isOverflowing && el.scrollLeft > 4;
    const canScrollRight = isOverflowing && el.scrollLeft < maxScroll - 4;
    setScrollState((prev) =>
      prev.isOverflowing === isOverflowing &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { isOverflowing, canScrollLeft, canScrollRight },
    );
  }, []);

  useEffect(() => {
    if (zones.length <= 1 || !clock.visible) return;
    const el = stripScrollRef.current;
    if (!el) return;

    updateScrollState();
    const rafId = window.requestAnimationFrame(updateScrollState);
    const onResize = () => updateScrollState();
    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateScrollState);
      observer.observe(el);
    }

    const onWheel = (e: WheelEvent) => {
      const maxScrollLeft = el.scrollWidth - el.clientWidth;
      if (maxScrollLeft <= 6) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return;

      const atLeft = el.scrollLeft <= 0;
      const atRight = el.scrollLeft >= maxScrollLeft - 1;
      if ((e.deltaY < 0 && atLeft) || (e.deltaY > 0 && atRight)) {
        return;
      }

      const unitScale = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? el.clientWidth : 1;
      const delta = e.deltaY * unitScale;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft = Math.max(0, Math.min(maxScrollLeft, el.scrollLeft + delta));
      updateScrollState();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [clock.visible, zones.length, updateScrollState]);

  if (!clock.visible) {
    return <div className={layoutMode === 'minimal' ? 'h-4' : 'h-8'} />;
  }

  const getLateNightEasterEgg = (zoneId: string, hour24: number): boolean => {
    if (hour24 < 3 || hour24 >= 5) return false;
    const cached = easterEggCacheRef.current.get(zoneId);
    if (cached && cached.hour === hour24) {
      return cached.roll;
    }
    const roll = Math.random() < 0.2;
    easterEggCacheRef.current.set(zoneId, { hour: hour24, roll });
    return roll;
  };

  const toggleCalendarForZone = (
    zone: ClockZoneItem,
    displayLabel: string,
    anchorEl: HTMLElement | null,
    showTimezoneBadge: boolean,
  ) => {
    setZonesPopoverOpen(false);
    setPopoverAnchorEl(anchorEl ?? rootRef.current);
    setCalendarOpen((prev) => {
      const isSameTarget = prev && calendarTarget?.zoneId === zone.id;
      if (isSameTarget) {
        lastSingleClickRef.current = null;
        return false;
      }
      setCalendarTarget({
        zoneId: zone.id,
        timezone: zone.timezone,
        label: showTimezoneBadge ? displayLabel : undefined,
      });
      return true;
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
    setZonesPopoverOpen(false);
    const nextMinimal = useDesktopStore.getState().settings.layout.mode === 'widget';
    toggleLayoutMode();
    toast.info(nextMinimal ? t('clock.toastMinimal') : t('clock.toastWidget'));
  };

  const createCardHandlers = (
    zone: ClockZoneItem,
    displayLabel: string,
    showTimezoneBadge: boolean,
  ) => {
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

      const targetEl = e.currentTarget;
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
        anchorEl: targetEl,
      };
      singleClickTimerRef.current = window.setTimeout(() => {
        singleClickTimerRef.current = null;
        toggleCalendarForZone(zone, displayLabel, targetEl, showTimezoneBadge);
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

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        clearSingleClickTimer();
        if (e.altKey) {
          switchMinimalMode();
          return;
        }
        toggleCalendarForZone(zone, displayLabel, e.currentTarget, showTimezoneBadge);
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

    return {
      onClick: handleClick,
      onDoubleClick: handleDoubleClick,
      onKeyDown: handleKeyDown,
      onContextMenu: handleContextMenu,
    };
  };

  const handleCalendarBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const lastClick = lastSingleClickRef.current;
    const anchor = lastClick?.anchorEl ?? rootRef.current;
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

  const handleScrollStrip = (direction: -1 | 1) => {
    const el = stripScrollRef.current;
    if (!el) return;
    const step = Math.max(260, Math.round(el.clientWidth * 0.65));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  const handleOpenZonesManager = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    clearSingleClickTimer();
    setCalendarOpen(false);
    void loadClockZonesPopover();
    setZonesAnchorEl(e.currentTarget);
    setZonesPopoverOpen((prev) => !prev);
  };

  const scaledClockFontSize = Math.max(
    24,
    Math.min(180, Math.round(clock.fontSize * resolveTextScaleFactor(textScale))),
  );
  const clockTextShadow = isDarkCssColor(clock.color)
    ? '0 1px 4px rgba(255,255,255,0.42)'
    : undefined;
  const showGreeting = clock.showGreeting ?? true;

  const clockExternalProvider = normalizeWeatherExternalProvider(clock.weatherExternalProvider);
  const clockExternalUrl =
    typeof clock.weatherExternalUrl === 'string' ? clock.weatherExternalUrl.trim() : '';

  const openClockZoneExternalWeather = (zone: ClockZoneItem, zoneWeather: WeatherResponse) => {
    const city = (zoneWeather.city || zone.weatherCity || '北京').trim() || '北京';
    const lat = Number.isFinite(zoneWeather.lat)
      ? zoneWeather.lat
      : (zone.weatherCoords?.lat ?? 39.9042);
    const lon = Number.isFinite(zoneWeather.lon)
      ? zoneWeather.lon
      : (zone.weatherCoords?.lon ?? 116.4074);
    const targetUrl = buildExternalWeatherUrl(
      { city, lat, lon },
      {
        externalProvider: clockExternalProvider,
        externalUrl: clockExternalUrl,
      },
    );
    if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    } else {
      toast.error(t('clock.weather.invalidExternalUrl'));
    }
  };

  const renderNaturalWeatherTrigger = (
    zone: ClockZoneItem,
    zoneWeather: WeatherResponse | null,
    text: string,
    extraClassName = '',
  ) => {
    if (!text) return null;
    if (!zoneWeather) {
      return <span className={extraClassName}>{text}</span>;
    }
    const targetCity = (zoneWeather.city || zone.weatherCity || '北京').trim() || '北京';
    const providerLabel = getWeatherExternalProviderLabel(clockExternalProvider);
    const hint =
      clockExternalProvider === 'custom'
        ? t('clock.weather.openCustomExternalHint', { city: targetCity })
        : t('clock.weather.openExternalHint', { provider: providerLabel, city: targetCity });

    return (
      <button
        type="button"
        data-clock-weather-link="1"
        onClick={(e) => {
          e.stopPropagation();
          clearSingleClickTimer();
          lastSingleClickRef.current = null;
          openClockZoneExternalWeather(zone, zoneWeather);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          clearSingleClickTimer();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.stopPropagation();
          }
        }}
        title={hint}
        aria-label={hint}
        className={`group/clock-weather inline-flex items-center justify-center gap-1 rounded px-1 -mx-0.5 cursor-pointer hover:bg-white/12 hover:underline underline-offset-2 transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/80 ${extraClassName}`}
      >
        <span>{text}</span>
        <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-65 group-hover/clock-weather:opacity-100 transition-opacity" />
      </button>
    );
  };

  const computeZoneDisplayModel = (zone: ClockZoneItem, shownRegionTitle: string) => {
    const displayLabel = resolveClockZoneDisplayLabel(zone, locale);
    const zoned = resolveZonedTime(now, zone.timezone, clock.format24h, clock.showSeconds, locale);

    const dateParts: string[] = [];
    if (clock.showDate) dateParts.push(zoned.monthDayLabel);
    if (clock.showWeekday) dateParts.push(zoned.weekdayLongLabel);
    if (clock.showLunar && locale === 'zh-CN') {
      dateParts.push(formatLunarShortFromYmd(zoned.year, zoned.month, zoned.day));
    }

    const easterEgg = getLateNightEasterEgg(zone.id, zoned.hour24);
    const greetingText = showGreeting
      ? computeHumanisticGreeting(zoned.hour24, clock.greetingName, easterEgg, locale, t)
      : '';

    const weatherCity = zone.weatherCity?.trim();
    const weatherKey = weatherCity ? makeWeatherCacheKey(weatherCity, zone.weatherCoords) : '';
    const zoneWeather =
      showNaturalWeather && weatherCity && weatherKey
        ? (weatherByKey[weatherKey] ?? getCachedWeather(weatherCity, zone.weatherCoords))
        : null;
    const effectiveCityName = weatherCity || zoneWeather?.city || '';
    const cityPrefix =
      zoneWeather && shouldPrefixWeatherCity(effectiveCityName, shownRegionTitle)
        ? effectiveCityName
        : undefined;
    const naturalWeatherText = zoneWeather
      ? buildNaturalWeatherBrief(zoneWeather, zoned.hour24, zoned.minute, t, cityPrefix)
      : '';

    return {
      displayLabel,
      zoned,
      dateParts,
      greetingText,
      naturalWeatherText,
      zoneWeather,
    };
  };

  // Single-zone classic frameless layout
  const renderSingleClock = () => {
    const zone = zones[0];
    const displayLabel = resolveClockZoneDisplayLabel(zone, locale);
    const showRegionBadge = !singleLocalDefault;
    const model = computeZoneDisplayModel(zone, showRegionBadge ? displayLabel : '');
    const handlers = createCardHandlers(zone, displayLabel, showRegionBadge);

    return (
      <div
        ref={rootRef}
        data-system-keepout="clock"
        role="button"
        tabIndex={0}
        aria-expanded={calendarOpen}
        aria-haspopup="dialog"
        aria-label={t('clock.ariaLabel')}
        {...handlers}
        title={t('clock.titleHint')}
        className="group relative z-20 flex max-w-full cursor-pointer flex-col items-center justify-center rounded-2xl px-3 py-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        style={{ color: clock.color || '#ffffff' }}
      >
        {showRegionBadge && (
          <div
            data-testid="clock-single-region-badge"
            className="mb-0.5 inline-flex items-center gap-1.5 rounded-full bg-black/18 backdrop-blur-[2px] px-2.5 py-0.5 text-[11.5px] font-medium tracking-wide opacity-90"
            style={{ textShadow: clockTextShadow ?? '0 1px 4px rgba(0,0,0,0.35)' }}
          >
            <Globe2 className="w-3 h-3 opacity-80 shrink-0" />
            <span>{model.displayLabel}</span>
            {!model.zoned.isSameOffsetAsLocal && (
              <span className="opacity-75 tabular-nums">
                · {model.zoned.dayDiffLabel} {model.zoned.offsetDiffLabel}
              </span>
            )}
          </div>
        )}

        <div className="flex max-w-full items-baseline justify-center gap-1.5">
          <time
            className="clock-tabular transition-transform duration-200 group-hover:scale-[1.015]"
            style={{
              fontSize: computeResponsiveClockFontSize(scaledClockFontSize, clock.showSeconds),
              fontWeight: clock.fontWeight || 500,
              ...(clockTextShadow ? { textShadow: clockTextShadow } : {}),
            }}
          >
            {model.zoned.timeText}
          </time>
          {!clock.format24h && model.zoned.period && (
            <span
              className="font-medium tracking-wider opacity-85"
              style={{
                fontSize: `min(${Math.max(14, Math.round(scaledClockFontSize * 0.28))}px, 4.8vw)`,
                textShadow: clockTextShadow ?? '0 2px 8px rgba(0,0,0,0.28)',
              }}
            >
              {model.zoned.period}
            </span>
          )}
        </div>

        {model.dateParts.length > 0 && (
          <div
            className="mt-1 flex flex-wrap items-center justify-center gap-2.5 text-[14px] font-normal tracking-wide opacity-88"
            style={{ textShadow: clockTextShadow ?? '0 1px 6px rgba(0,0,0,0.35)' }}
          >
            {model.dateParts.map((part, idx) => (
              <span key={`${part}-${idx}`}>{part}</span>
            ))}
          </div>
        )}

        {(model.greetingText || model.naturalWeatherText) && (
          <div
            className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 px-3 py-0.5 rounded-full bg-black/15 backdrop-blur-[2px] text-[12.5px] font-normal tracking-wide opacity-90 transition-opacity group-hover:opacity-100"
            style={{ textShadow: clockTextShadow ?? '0 1px 5px rgba(0,0,0,0.38)' }}
          >
            {model.greetingText && <span>{model.greetingText}</span>}
            {model.greetingText && model.naturalWeatherText && (
              <span className="opacity-55">·</span>
            )}
            {model.naturalWeatherText &&
              renderNaturalWeatherTrigger(zone, model.zoneWeather, model.naturalWeatherText)}
          </div>
        )}
      </div>
    );
  };

  // Multi-zone side-by-side glass cards layout (2..8 zones, single row with horizontal scroll & paging buttons)
  const renderMultiZoneCards = () => {
    const cardFontPx = computeMultiZoneCardFontSize(
      scaledClockFontSize,
      zones.length,
      layoutMode === 'minimal',
    );
    const cardWidthClass =
      zones.length === 2
        ? 'shrink-0 w-[min(340px,calc(100vw-48px))] sm:shrink sm:flex-1 sm:min-w-[260px] sm:max-w-[390px]'
        : zones.length === 3
          ? 'shrink-0 w-[min(310px,calc(100vw-48px))] sm:shrink sm:flex-1 sm:min-w-[248px] sm:max-w-[350px]'
          : zones.length === 4
            ? 'shrink-0 w-[min(290px,calc(100vw-48px))] lg:shrink lg:flex-1 lg:min-w-[240px] lg:max-w-[315px]'
            : 'shrink-0 w-[min(290px,calc(100vw-56px))] sm:w-[280px] lg:w-[296px]';

    return (
      <div
        ref={rootRef}
        data-system-keepout="clock"
        data-testid="clock-multi-zone-strip"
        className="group/clock-strip relative z-20 flex w-full max-w-[min(1360px,calc(100vw-20px))] items-center justify-center px-2 sm:px-5 select-none"
        style={{ color: clock.color || '#ffffff' }}
      >
        {/* Left paging arrow when horizontally scrollable */}
        {scrollState.canScrollLeft && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleScrollStrip(-1);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            aria-label={t('clock.zones.prevPage')}
            className="absolute left-0 sm:left-1 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/18 text-white/90 shadow-md transition cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        )}

        {/* Single-row horizontal scrollable glass cards */}
        <div
          ref={stripScrollRef}
          onScroll={updateScrollState}
          className={`flex w-full items-stretch gap-3 overflow-x-auto desktop-scrollbar scroll-smooth snap-x snap-mandatory py-1 px-1 ${
            scrollState.isOverflowing ? 'justify-start' : 'justify-center'
          }`}
        >
          {zones.map((zone) => {
            const displayLabel = resolveClockZoneDisplayLabel(zone, locale);
            const model = computeZoneDisplayModel(zone, displayLabel);
            const handlers = createCardHandlers(zone, displayLabel, true);
            const isActiveCalendarCard = calendarOpen && calendarTarget?.zoneId === zone.id;

            return (
              <div
                key={zone.id}
                role="button"
                tabIndex={0}
                data-testid={`clock-zone-card-${zone.id}`}
                data-clock-timezone={zone.timezone}
                aria-expanded={isActiveCalendarCard}
                aria-haspopup="dialog"
                aria-label={`${model.displayLabel} ${model.zoned.timeText}，${t('clock.ariaLabel')}`}
                {...handlers}
                title={t('clock.titleHint')}
                className={`${cardWidthClass} snap-center group flex cursor-pointer flex-col items-center justify-between rounded-2xl bg-black/22 hover:bg-black/30 backdrop-blur-md border border-white/15 hover:border-white/25 px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.18)] transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]`}
              >
                {/* Header: Region Name + Offset/Day Diff Badge */}
                <div className="flex w-full items-center justify-center gap-1.5 min-w-0">
                  <Globe2 className="w-3.5 h-3.5 opacity-75 shrink-0" />
                  <span
                    className="text-xs font-semibold tracking-wide truncate"
                    style={{ textShadow: clockTextShadow ?? '0 1px 4px rgba(0,0,0,0.35)' }}
                  >
                    {model.displayLabel}
                  </span>
                  {!model.zoned.isSameOffsetAsLocal && (
                    <span className="shrink-0 rounded-full bg-white/12 px-1.5 py-0.5 text-[10px] font-medium leading-none opacity-85 tabular-nums">
                      {model.zoned.dayDiffLabel} · {model.zoned.offsetDiffLabel}
                    </span>
                  )}
                </div>

                {/* Main Time */}
                <div className="mt-1 flex max-w-full items-baseline justify-center gap-1">
                  <time
                    className="clock-tabular leading-tight transition-transform duration-200 group-hover:scale-[1.02]"
                    style={{
                      fontSize: `${cardFontPx}px`,
                      fontWeight: clock.fontWeight || 500,
                      ...(clockTextShadow ? { textShadow: clockTextShadow } : {}),
                    }}
                  >
                    {model.zoned.timeText}
                  </time>
                  {!clock.format24h && model.zoned.period && (
                    <span
                      className="font-medium tracking-wider opacity-85"
                      style={{
                        fontSize: `${Math.max(11, Math.round(cardFontPx * 0.3))}px`,
                        textShadow: clockTextShadow ?? '0 1px 6px rgba(0,0,0,0.3)',
                      }}
                    >
                      {model.zoned.period}
                    </span>
                  )}
                </div>

                {/* Date / Weekday / Lunar */}
                {model.dateParts.length > 0 && (
                  <div
                    className="mt-0.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[12px] font-normal tracking-wide opacity-88"
                    style={{ textShadow: clockTextShadow ?? '0 1px 5px rgba(0,0,0,0.35)' }}
                  >
                    {model.dateParts.map((part, idx) => (
                      <span key={`${part}-${idx}`}>{part}</span>
                    ))}
                  </div>
                )}

                {/* Per-zone Greeting & Complete Natural Weather Brief */}
                {(model.greetingText || model.naturalWeatherText) && (
                  <div
                    className="mt-1.5 w-full rounded-xl bg-black/18 px-2.5 py-1 text-center text-[11.5px] leading-snug font-normal tracking-wide opacity-90 transition-opacity group-hover:opacity-100 space-y-0.5"
                    style={{ textShadow: clockTextShadow ?? '0 1px 4px rgba(0,0,0,0.38)' }}
                  >
                    {model.greetingText && <div>{model.greetingText}</div>}
                    {model.naturalWeatherText && (
                      <div className="opacity-92">
                        {renderNaturalWeatherTrigger(
                          zone,
                          model.zoneWeather,
                          model.naturalWeatherText,
                          'max-w-full',
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Right paging arrow when horizontally scrollable */}
        {scrollState.canScrollRight && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleScrollStrip(1);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            aria-label={t('clock.zones.nextPage')}
            className="absolute right-0 sm:right-1 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/18 text-white/90 shadow-md transition cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        )}

        {/* Subtle hover quick-manage button (multi-zone mode only) */}
        <button
          ref={manageBtnRef}
          type="button"
          data-testid="clock-zones-manage-btn"
          onClick={handleOpenZonesManager}
          onDoubleClick={(e) => e.stopPropagation()}
          title={t('clock.zones.manage')}
          aria-label={t('clock.zones.manage')}
          aria-expanded={zonesPopoverOpen}
          aria-haspopup="dialog"
          className={`absolute -top-1 right-1 sm:right-2 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/18 text-white/85 hover:text-white shadow-sm transition-opacity duration-200 cursor-pointer ${
            zonesPopoverOpen
              ? 'opacity-100'
              : 'opacity-0 group-hover/clock-strip:opacity-100 focus-visible:opacity-100'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  return (
    <>
      {isMultiZone ? renderMultiZoneCards() : renderSingleClock()}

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
              timezone={calendarTarget?.timezone}
              timezoneLabel={calendarTarget?.label}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {zonesPopoverOpen && (
        <ModalErrorBoundary
          modalKey="clockZonesPopover"
          modalName={t('clock.zones.managePopoverName')}
          onClose={() => setZonesPopoverOpen(false)}
        >
          <Suspense fallback={null}>
            <ClockZonesPopover
              open={zonesPopoverOpen}
              onClose={() => setZonesPopoverOpen(false)}
              anchorEl={zonesAnchorEl}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}
    </>
  );
};
