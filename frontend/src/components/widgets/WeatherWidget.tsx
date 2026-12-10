import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Loader2, MapPin, RefreshCw } from 'lucide-react';
import { ApiError } from '@/api/client';
import { toast } from '@/components/desktop/ToastContainer';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, WeatherCoords, WeatherResponse } from '@/types';
import {
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  getCachedWeatherFetchedAt,
  type TempUnit,
} from './weatherCache';
import {
  WeatherAlertPill,
  WeatherAmbientLayer,
  WeatherHourlyMiniPanel,
  buildWeatherMetricItems,
} from './weather/WeatherCardParts';
import { WeatherDetailPopover } from './weather/WeatherDetailPopover';
import {
  buildExternalWeatherUrl,
  evaluateWeatherAlerts,
  formatDayLabel,
  formatTemperature,
  getWeatherExternalProviderLabel,
  getWeatherVisual,
  resolveIsDaytime,
  resolveWeatherConfig,
} from './weather/weatherHelpers';
import { stopPointer } from './widgetShared';

export interface WeatherWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
  /** Disable popover/external clicks and auto-refresh polling (used inside EditItemModal live preview) */
  previewMode?: boolean;
}

export const WeatherWidget: React.FC<WeatherWidgetProps> = ({ item, previewMode = false }) => {
  const globalCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const globalCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const globalFormat24h = useDesktopStore((s) => s.settings.clock.format24h);
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const openEditItem = useModalStore((s) => s.openEditItem);
  const isPageVisible = usePageVisibility();

  const cfg = useMemo(() => resolveWeatherConfig(item.config), [item.config]);

  const isInstanceBound = cfg.city.length > 0 || (cfg.lat !== undefined && cfg.lon !== undefined);
  const activeCity = cfg.city || (cfg.lat !== undefined ? '自定义坐标' : globalCity);

  const activeCoords: WeatherCoords | undefined = isInstanceBound
    ? cfg.lat !== undefined && cfg.lon !== undefined
      ? { lat: cfg.lat, lon: cfg.lon }
      : undefined
    : globalCoords;

  const [weather, setWeather] = useState<WeatherResponse | null>(() =>
    getCachedWeather(activeCity, activeCoords),
  );
  const [loading, setLoading] = useState<boolean>(!weather);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [forecastTab, setForecastTab] = useState<'daily' | 'hourly'>(() =>
    cfg.forecastMode === 'hourly' ? 'hourly' : 'daily',
  );

  const cardRef = useRef<HTMLDivElement | null>(null);
  const weatherReqSeqRef = useRef(0);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const cityPointerStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (cfg.forecastMode === 'daily' || cfg.forecastMode === 'hourly') {
      setForecastTab(cfg.forecastMode);
    }
  }, [cfg.forecastMode]);

  const fetchWeather = useCallback(async (city: string, coords?: WeatherCoords, force = false) => {
    const seq = ++weatherReqSeqRef.current;
    setLoading(true);
    try {
      const data = await fetchSharedWeather(city, coords, force);
      if (seq !== weatherReqSeqRef.current) return;
      setWeather(data);
    } catch (err) {
      if (seq !== weatherReqSeqRef.current) return;
      if (err instanceof ApiError && err.status === 404) {
        toast.error(err.message || `未找到城市「${city}」`);
      } else {
        setWeather((prev) => prev ?? createFallbackWeather(city, coords));
      }
    } finally {
      if (seq === weatherReqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const activeLat = activeCoords?.lat;
  const activeLon = activeCoords?.lon;

  useEffect(() => {
    const coords =
      activeLat !== undefined && activeLon !== undefined
        ? { lat: activeLat, lon: activeLon }
        : undefined;
    const cached = getCachedWeather(activeCity, coords);
    if (cached) {
      setWeather(cached);
    }
    void fetchWeather(activeCity, coords);
  }, [activeCity, activeLat, activeLon, fetchWeather]);

  // Smart visibility-aware auto-refresh timer
  useEffect(() => {
    if (previewMode || !isPageVisible || cfg.refreshIntervalMinutes <= 0) return;
    const intervalMs = cfg.refreshIntervalMinutes * 60_000;
    const coords =
      activeLat !== undefined && activeLon !== undefined
        ? { lat: activeLat, lon: activeLon }
        : undefined;

    const fetchedAt = getCachedWeatherFetchedAt(activeCity, coords);
    if (fetchedAt !== null && Date.now() - fetchedAt >= intervalMs) {
      void fetchWeather(activeCity, coords, false);
    }

    const timer = window.setInterval(() => {
      void fetchWeather(activeCity, coords, false);
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    activeCity,
    activeLat,
    activeLon,
    cfg.refreshIntervalMinutes,
    fetchWeather,
    isPageVisible,
    previewMode,
  ]);

  // Listen to ContextMenu '刷新组件数据' event
  useEffect(() => {
    if (previewMode) return;
    const onRefreshWidget = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; widgetType?: string }>).detail;
      if (detail?.id !== item.id) return;
      const coords =
        activeLat !== undefined && activeLon !== undefined
          ? { lat: activeLat, lon: activeLon }
          : undefined;
      void fetchWeather(activeCity, coords, true);
    };
    window.addEventListener('webdesk:refresh-widget', onRefreshWidget);
    return () => window.removeEventListener('webdesk:refresh-widget', onRefreshWidget);
  }, [item.id, activeCity, activeLat, activeLon, fetchWeather, previewMode]);

  const bindCityToCard = (name: string, coords?: WeatherCoords, alsoSetGlobal = false) => {
    if (previewMode) return;
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        city: name,
        lat: coords?.lat,
        lon: coords?.lon,
      },
    });
    if (alsoSetGlobal || !isInstanceBound) {
      const allWeatherTiles = useDesktopStore
        .getState()
        .pages.flatMap((p) => p.items)
        .filter((i) => i.type === 'widget' && i.widgetType === 'weather');
      if (alsoSetGlobal || allWeatherTiles.length <= 1) {
        setWeatherCity(name, coords);
      }
    }
  };

  const resetToGlobalCity = () => {
    if (previewMode) return;
    const nextConfig = { ...(item.config ?? {}) };
    nextConfig.city = '';
    delete nextConfig.lat;
    delete nextConfig.lon;
    updateItem(item.id, { config: nextConfig });
    toast.info(`当前天气卡已恢复跟随全局城市「${globalCity}」`);
  };

  const setUnit = (nextUnit: TempUnit) => {
    if (previewMode) return;
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        unit: nextUnit,
      },
    });
  };

  const triggerManualRefresh = useCallback(() => {
    const coords =
      activeLat !== undefined && activeLon !== undefined
        ? { lat: activeLat, lon: activeLon }
        : undefined;
    void fetchWeather(activeCity, coords, true);
  }, [activeCity, activeLat, activeLon, fetchWeather]);

  const handleRefreshClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (previewMode) return;
    triggerManualRefresh();
  };

  const handleOpenConfigModal = useCallback(() => {
    if (previewMode) return;
    setPopoverOpen(false);
    const pages = useDesktopStore.getState().pages;
    const foundPageIndex = pages.findIndex((p) =>
      p.items.some(
        (it) => it.id === item.id || Boolean(it.children?.some((child) => child.id === item.id)),
      ),
    );
    openEditItem({
      item,
      pageIndex: foundPageIndex >= 0 ? foundPageIndex : useDesktopStore.getState().currentPage,
    });
  }, [item, openEditItem, previewMode]);

  const data = weather ?? createFallbackWeather(activeCity, activeCoords);
  const displayCity = cfg.cityAlias || data.city;
  const isDay = resolveIsDaytime(data, cfg.dayNightAware);
  const visual = getWeatherVisual(data.weatherCode, {
    isDay,
    visualTheme: cfg.visualTheme,
  });
  const WeatherIcon = visual.Icon;
  const todayForecast = data.daily[0];
  const alerts = useMemo(() => evaluateWeatherAlerts(data, cfg), [cfg, data]);
  const primaryAlert = alerts[0];
  const metricItems = useMemo(
    () => buildWeatherMetricItems(data, cfg, globalFormat24h),
    [cfg, data, globalFormat24h],
  );

  const fmtT = (c: number) => formatTemperature(c, cfg.unit, cfg.showDecimalTemp, false);
  const fmtUnitT = (c: number) => formatTemperature(c, cfg.unit, cfg.showDecimalTemp, true);
  const fmtForecastT = (c: number) => formatTemperature(c, cfg.unit, false, false);

  const isInteractive = !previewMode && cfg.clickAction !== 'none';
  const externalProviderLabel = getWeatherExternalProviderLabel(cfg.externalProvider);
  const cityExternalHint =
    cfg.externalProvider === 'custom'
      ? `点击前往自定义天气网站查看「${displayCity}」天气`
      : `点击前往${externalProviderLabel}查看「${displayCity}」天气`;

  const openExternalWeather = useCallback(
    (fallbackToPopover = false) => {
      const targetUrl = buildExternalWeatherUrl(data, cfg);
      if (targetUrl) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      } else if (fallbackToPopover) {
        toast.error('自定义外部天气链接未配置或格式无效，已打开详情弹窗');
        setPopoverOpen(true);
      } else {
        toast.error('自定义外部天气链接未配置或格式无效，请在组件配置中检查');
      }
    },
    [cfg, data],
  );

  const triggerCardAction = () => {
    if (!isInteractive) return;
    if (cfg.clickAction === 'popover') {
      setPopoverOpen(true);
    } else if (cfg.clickAction === 'refresh') {
      triggerManualRefresh();
      toast.info(`正在刷新「${displayCity}」天气`);
    } else if (cfg.clickAction === 'external') {
      openExternalWeather(true);
    }
  };

  const handleCityPointerDown = (e: React.PointerEvent) => {
    if (!isInteractive) return;
    cityPointerStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleCityExternalClick = (e: React.MouseEvent) => {
    if (!isInteractive) return;
    e.stopPropagation();
    pointerStartRef.current = null;
    if (useDesktopStore.getState().isEditMode) {
      cityPointerStartRef.current = null;
      return;
    }
    if (cityPointerStartRef.current) {
      const dx = Math.abs(e.clientX - cityPointerStartRef.current.x);
      const dy = Math.abs(e.clientY - cityPointerStartRef.current.y);
      cityPointerStartRef.current = null;
      if (dx > 5 || dy > 5) return;
    }
    openExternalWeather(cfg.clickAction === 'external');
  };

  const handleCityKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.stopPropagation();
    }
  };

  const handleCardPointerDown = (e: React.PointerEvent) => {
    if (!isInteractive) return;
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleCardClick = (e: React.MouseEvent) => {
    if (!isInteractive) return;
    if (useDesktopStore.getState().isEditMode) {
      pointerStartRef.current = null;
      return;
    }
    if (pointerStartRef.current) {
      const dx = Math.abs(e.clientX - pointerStartRef.current.x);
      const dy = Math.abs(e.clientY - pointerStartRef.current.y);
      pointerStartRef.current = null;
      if (dx > 5 || dy > 5) return;
    }
    triggerCardAction();
  };

  const handleCardKeyDown = (e: React.KeyboardEvent) => {
    if (!isInteractive) return;
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerCardAction();
    }
  };

  const cardActionHint =
    cfg.clickAction === 'popover'
      ? '点击展开天气详情与城市切换（点击城市名跳转外部天气网站）'
      : cfg.clickAction === 'refresh'
        ? '点击刷新实时天气（点击城市名跳转外部天气网站）'
        : cfg.clickAction === 'external'
          ? cityExternalHint
          : `${displayCity} ${fmtUnitT(data.temperature)} ${data.conditionText}`;

  const renderCityTrigger = (options?: {
    iconClassName?: string;
    showPin?: boolean;
    showExternalCue?: boolean;
    className?: string;
    textClassName?: string;
  }) => {
    const showPin = options?.showPin ?? true;
    const showExternalCue = options?.showExternalCue ?? false;
    const content = (
      <>
        {showPin && <MapPin className={options?.iconClassName ?? 'w-3 h-3 shrink-0'} />}
        <span className={options?.textClassName ?? 'truncate'}>{displayCity}</span>
        {isInteractive && showExternalCue && (
          <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-0 group-hover/city:opacity-85 group-focus-visible/city:opacity-85 transition-opacity" />
        )}
      </>
    );

    if (!isInteractive) {
      return <span className={options?.className}>{content}</span>;
    }

    return (
      <button
        type="button"
        data-weather-city-link="1"
        onPointerDown={handleCityPointerDown}
        onClick={handleCityExternalClick}
        onKeyDown={handleCityKeyDown}
        title={cityExternalHint}
        aria-label={cityExternalHint}
        className={`group/city cursor-pointer rounded transition hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/80 ${
          options?.className ?? ''
        }`}
      >
        {content}
      </button>
    );
  };

  const interactiveProps = isInteractive
    ? {
        role: 'button' as const,
        tabIndex: 0,
        onPointerDown: handleCardPointerDown,
        onClick: handleCardClick,
        onKeyDown: handleCardKeyDown,
      }
    : {};

  const renderDetailPopover = () => {
    if (previewMode) return null;
    return (
      <WeatherDetailPopover
        open={popoverOpen}
        anchorEl={cardRef.current}
        data={data}
        activeCity={activeCity}
        displayCity={displayCity}
        isInstanceBound={isInstanceBound}
        unit={cfg.unit}
        resolvedConfig={cfg}
        globalFormat24h={globalFormat24h}
        alerts={alerts}
        loading={loading}
        onClose={() => setPopoverOpen(false)}
        onRefresh={handleRefreshClick}
        onSetUnit={setUnit}
        onBindCityToCard={bindCityToCard}
        onResetToGlobalCity={resetToGlobalCity}
        onWeatherFetched={setWeather}
        onOpenConfig={handleOpenConfigModal}
      />
    );
  };

  // Initial loading shimmer
  if (loading && !weather) {
    return (
      <div
        ref={cardRef}
        className="w-full h-full bg-gradient-to-br from-sky-500/60 to-indigo-700/70 p-2.5 flex flex-col justify-between animate-pulse text-white"
      >
        <div className="h-3 w-12 rounded bg-white/25" />
        <div className="h-6 w-16 rounded bg-white/30" />
        <div className="h-2.5 w-20 rounded bg-white/20" />
      </div>
    );
  }

  const showForecast = cfg.forecastMode !== 'off';
  const showDailyOn2x2 = cfg.forecastMode === 'daily';
  const dailyCount4x2 = cfg.forecastDays;
  const dailyGrid4x2Class =
    dailyCount4x2 === 3 ? 'grid-cols-3' : dailyCount4x2 === 5 ? 'grid-cols-5' : 'grid-cols-4';
  const dailyCount2x2 = Math.min(cfg.forecastDays, 4);
  const dailyGrid2x2Class = dailyCount2x2 === 3 ? 'grid-cols-3' : 'grid-cols-4';

  const interactiveHoverClass = isInteractive ? 'hover:brightness-108 cursor-pointer' : '';

  // 1x1: Compact icon + temp + city (+ alert dot)
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          {...interactiveProps}
          className={`relative overflow-hidden w-full h-full flex flex-col items-center justify-center ${visual.surfaceClass} text-white p-1 transition select-none ${interactiveHoverClass} ${
            loading ? 'opacity-85' : ''
          }`}
          title={`${displayCity} ${fmtUnitT(data.temperature)} ${data.conditionText}（${cardActionHint}）`}
        >
          <WeatherAmbientLayer enabled={cfg.animatedEffects} kind={visual.effectKind} />
          {primaryAlert && (
            <span
              className={`absolute top-1.5 right-1.5 z-10 w-2 h-2 rounded-full ring-2 ring-white/40 ${
                primaryAlert.severity === 'danger' ? 'bg-rose-400' : 'bg-amber-300'
              }`}
              title={primaryAlert.label}
            />
          )}
          <div className="relative z-10 flex flex-col items-center justify-center max-w-full">
            <WeatherIcon className="w-5 h-5 drop-shadow-sm" />
            <span className="text-sm font-bold leading-tight tabular-nums">
              {fmtT(data.temperature)}
            </span>
            {renderCityTrigger({
              showPin: false,
              className:
                'inline-flex items-center justify-center max-w-full px-1 py-0.5 text-[9px] text-white/90 leading-none hover:underline underline-offset-2',
              textClassName: 'truncate max-w-full',
            })}
          </div>
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 2x1: Sleek horizontal weather pill
  if (item.size === '2x1') {
    const firstSubMetric = metricItems.find((m) => m.key !== 'tempRange');
    return (
      <>
        <div
          ref={cardRef}
          {...interactiveProps}
          className={`relative overflow-hidden w-full h-full flex items-center justify-between gap-2 px-3 py-2 ${visual.surfaceClass} text-white select-none transition ${interactiveHoverClass} ${
            loading ? 'opacity-85' : ''
          }`}
          title={cardActionHint}
        >
          <WeatherAmbientLayer enabled={cfg.animatedEffects} kind={visual.effectKind} />
          <div className="relative z-10 min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[11px] font-medium text-white/90 w-fit max-w-full">
              {renderCityTrigger({
                iconClassName: 'w-3 h-3 shrink-0',
                showExternalCue: true,
                className:
                  'inline-flex items-center gap-1 min-w-0 max-w-full px-1 -mx-1 py-0.5 hover:underline underline-offset-2',
              })}
              {loading && <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0 opacity-80" />}
              {!loading && primaryAlert && <WeatherAlertPill alert={primaryAlert} compact />}
              {!loading && !primaryAlert && data.isFallback && (
                <span className="rounded bg-black/25 px-1 text-[8px] leading-tight text-white/80 shrink-0">
                  离线
                </span>
              )}
            </div>
            <div className="text-xl font-bold leading-tight tabular-nums">
              {fmtUnitT(data.temperature)}
            </div>
          </div>

          <div className="relative z-10 flex flex-col items-end justify-center shrink-0">
            <WeatherIcon className="w-6 h-6 drop-shadow-sm" />
            <span className="text-[10px] text-white/90 mt-0.5">{data.conditionText}</span>
            {todayForecast ? (
              <span className="text-[9px] text-white/75 tabular-nums">
                {fmtForecastT(todayForecast.tempMin)}~{fmtForecastT(todayForecast.tempMax)}
              </span>
            ) : firstSubMetric ? (
              <span className="text-[9px] text-white/75 tabular-nums">
                {firstSubMetric.compactText}
              </span>
            ) : null}
          </div>
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 1x2: Vertical weather card
  if (item.size === '1x2') {
    const verticalMetrics = metricItems.slice(0, 2);
    return (
      <>
        <div
          ref={cardRef}
          {...interactiveProps}
          className={`relative overflow-hidden w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 ${visual.surfaceClass} text-white select-none transition ${interactiveHoverClass} ${
            loading ? 'opacity-85' : ''
          }`}
          title={cardActionHint}
        >
          <WeatherAmbientLayer enabled={cfg.animatedEffects} kind={visual.effectKind} />
          <div className="relative z-10 text-[11px] font-medium flex items-center justify-center max-w-full">
            {renderCityTrigger({
              iconClassName: 'w-2.5 h-2.5 shrink-0',
              className:
                'inline-flex items-center gap-0.5 min-w-0 max-w-full px-1 py-0.5 hover:underline underline-offset-2',
            })}
          </div>

          <div className="relative z-10 flex flex-col items-center">
            <WeatherIcon className="w-7 h-7 drop-shadow-sm" />
            <div className="text-xl font-bold tabular-nums mt-0.5">{fmtT(data.temperature)}</div>
            <div className="text-[10px] text-white/85 text-center leading-tight">
              {data.conditionText}
            </div>
            {primaryAlert ? (
              <div className="mt-1">
                <WeatherAlertPill alert={primaryAlert} compact />
              </div>
            ) : data.isFallback ? (
              <span className="mt-0.5 rounded bg-black/25 px-1 text-[8px] text-white/80">离线</span>
            ) : null}
          </div>

          {verticalMetrics.length > 0 && (
            <div className="relative z-10 w-full pt-1.5 border-t border-white/15 flex flex-col items-center gap-0.5 text-[9px] text-white/85">
              {verticalMetrics.map((m) => {
                const MetricIcon = m.icon;
                return (
                  <span key={m.key} className="flex items-center gap-0.5 max-w-full truncate">
                    <MetricIcon className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate tabular-nums">{m.compactText}</span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 4x2: Wide weather dashboard with configurable multi-day / 24h hourly forecast & inline switcher
  if (item.size === '4x2') {
    const visibleMetrics = showForecast ? metricItems.slice(0, 6) : metricItems.slice(0, 10);
    return (
      <>
        <div
          ref={cardRef}
          {...interactiveProps}
          className={`relative overflow-hidden w-full h-full flex ${visual.surfaceClass} text-white p-3 gap-3 select-none transition ${interactiveHoverClass} ${
            loading ? 'opacity-85' : ''
          }`}
          title={cardActionHint}
        >
          <WeatherAmbientLayer enabled={cfg.animatedEffects} kind={visual.effectKind} />
          <div
            className={`relative z-10 ${
              showForecast ? 'w-[46%] pr-2.5 border-r border-white/15' : 'w-full'
            } flex flex-col justify-between min-w-0`}
          >
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold min-w-0">
                {renderCityTrigger({
                  iconClassName: 'w-3.5 h-3.5 shrink-0',
                  showExternalCue: true,
                  className:
                    'inline-flex items-center gap-1.5 min-w-0 max-w-full px-1 -mx-1 py-0.5 hover:underline underline-offset-2',
                })}
                {primaryAlert && <WeatherAlertPill alert={primaryAlert} compact />}
              </div>
              {cfg.showRefreshButton && (
                <button
                  type="button"
                  onPointerDown={stopPointer}
                  onClick={handleRefreshClick}
                  className="p-1 rounded-full hover:bg-white/15 transition cursor-pointer shrink-0"
                  title="强制刷新天气"
                  aria-label="强制刷新天气"
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5 my-1">
              <WeatherIcon className="w-10 h-10 drop-shadow shrink-0" />
              <div className="min-w-0">
                <div className="text-3xl font-bold leading-none tabular-nums">
                  {fmtUnitT(data.temperature)}
                </div>
                <div className="text-xs text-white/90 mt-1 flex items-center gap-1.5 truncate">
                  <span>{data.conditionText}</span>
                  {!showForecast && todayForecast && (
                    <span className="text-[11px] text-white/75 tabular-nums">
                      {fmtForecastT(todayForecast.tempMin)}~{fmtForecastT(todayForecast.tempMax)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {visibleMetrics.length > 0 && (
              <div
                className={`flex flex-wrap items-center ${
                  showForecast ? 'gap-x-2 gap-y-1 text-[10px]' : 'gap-1.5 text-[10.5px]'
                } text-white/88`}
              >
                {visibleMetrics.map((m) => {
                  const MetricIcon = m.icon;
                  if (m.isBadge || !showForecast) {
                    return (
                      <span
                        key={m.key}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/20 text-[9.5px] tabular-nums"
                      >
                        <MetricIcon className="w-2.5 h-2.5 shrink-0" />
                        <span>{m.text}</span>
                      </span>
                    );
                  }
                  return (
                    <span key={m.key} className="inline-flex items-center gap-0.5 tabular-nums">
                      <MetricIcon className="w-3 h-3 shrink-0" />
                      <span>{m.text}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          {showForecast && (
            <div className="relative z-10 flex-1 flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between gap-1 text-[10px] text-white/85">
                <span className="truncate">
                  {forecastTab === 'hourly' ? '未来逐时趋势' : `未来 ${dailyCount4x2} 日预报`}
                  {data.isFallback && <span className="ml-1 text-[9px] opacity-75">离线</span>}
                </span>
                <div
                  className="inline-flex items-center rounded-md bg-black/20 p-0.5 shrink-0"
                  onPointerDown={stopPointer}
                >
                  {(
                    [
                      { id: 'daily', label: '多日' },
                      { id: 'hourly', label: '逐时' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setForecastTab(tab.id);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[9px] font-medium transition cursor-pointer ${
                        forecastTab === tab.id
                          ? 'bg-white/25 text-white'
                          : 'text-white/65 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {forecastTab === 'hourly' ? (
                <WeatherHourlyMiniPanel data={data} cfg={cfg} globalFormat24h={globalFormat24h} />
              ) : (
                <div className={`grid ${dailyGrid4x2Class} gap-1.5 flex-1 items-center mt-1`}>
                  {data.daily.slice(0, dailyCount4x2).map((day, idx) => {
                    const DayIcon = getWeatherVisual(day.weatherCode).Icon;
                    const precip =
                      cfg.showPrecipProb &&
                      typeof day.precipProb === 'number' &&
                      Number.isFinite(day.precipProb)
                        ? Math.round(day.precipProb)
                        : null;
                    return (
                      <div
                        key={day.date}
                        className="flex flex-col items-center justify-center rounded-xl bg-white/10 py-1.5 px-1 gap-0.5"
                      >
                        <span className="text-[9.5px] text-white/85 truncate max-w-full">
                          {formatDayLabel(day.date, idx)}
                        </span>
                        <DayIcon className="w-4 h-4 my-0.5" />
                        <span className="text-[10px] font-medium tabular-nums">
                          {fmtForecastT(day.tempMax)}
                        </span>
                        <span className="text-[9px] text-white/70 tabular-nums">
                          {fmtForecastT(day.tempMin)}
                        </span>
                        {precip !== null && (
                          <span className="text-[8px] text-sky-200/90 tabular-nums">{precip}%</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 2x2: Standard full weather card
  const metrics2x2 = showForecast ? metricItems.slice(0, 3) : metricItems.slice(0, 6);
  return (
    <>
      <div
        ref={cardRef}
        {...interactiveProps}
        className={`relative overflow-hidden w-full h-full flex flex-col justify-between ${visual.surfaceClass} text-white p-2.5 select-none transition ${interactiveHoverClass} ${
          loading ? 'opacity-85' : ''
        }`}
        title={cardActionHint}
      >
        <WeatherAmbientLayer enabled={cfg.animatedEffects} kind={visual.effectKind} />
        <div className="relative z-10 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 text-xs font-semibold min-w-0">
            {renderCityTrigger({
              iconClassName: 'w-3 h-3 shrink-0',
              showExternalCue: true,
              className:
                'inline-flex items-center gap-1 min-w-0 max-w-full px-1 -mx-1 py-0.5 hover:underline underline-offset-2',
            })}
            {primaryAlert ? (
              <WeatherAlertPill alert={primaryAlert} compact />
            ) : data.isFallback ? (
              <span className="rounded bg-black/25 px-1 text-[8px] font-normal text-white/80 shrink-0">
                离线
              </span>
            ) : null}
          </div>
          {cfg.showRefreshButton && (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={handleRefreshClick}
              className="p-0.5 rounded hover:bg-white/15 transition cursor-pointer shrink-0"
              title="强制刷新天气"
              aria-label="强制刷新天气"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        <div className="relative z-10 flex items-center justify-between my-0.5">
          <div className="min-w-0">
            <div className="text-2xl font-bold leading-none tabular-nums">
              {fmtUnitT(data.temperature)}
            </div>
            <div className="text-[11px] text-white/90 mt-0.5 truncate">{data.conditionText}</div>
          </div>
          <WeatherIcon className="w-8 h-8 drop-shadow-sm shrink-0" />
        </div>

        {metrics2x2.length > 0 && (
          <div
            className={`relative z-10 flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 text-[9.5px] text-white/85 ${
              showForecast ? 'pb-1 border-b border-white/15' : ''
            }`}
          >
            {metrics2x2.map((m) => {
              const MetricIcon = m.icon;
              return (
                <span key={m.key} className="inline-flex items-center gap-0.5 tabular-nums">
                  <MetricIcon className="w-2.5 h-2.5 shrink-0" />
                  <span>{m.compactText}</span>
                </span>
              );
            })}
          </div>
        )}

        {showForecast &&
          (showDailyOn2x2 && data.daily.length > 0 ? (
            <div className={`relative z-10 grid ${dailyGrid2x2Class} gap-1 pt-1`}>
              {data.daily.slice(0, dailyCount2x2).map((day, idx) => {
                const DayIcon = getWeatherVisual(day.weatherCode).Icon;
                return (
                  <div key={day.date} className="flex flex-col items-center text-[9px]">
                    <span className="text-white/75 truncate max-w-full">
                      {formatDayLabel(day.date, idx)}
                    </span>
                    <DayIcon className="w-3 h-3 my-0.5" />
                    <span className="tabular-nums text-white/90">
                      {fmtForecastT(day.tempMin)}/{fmtForecastT(day.tempMax)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : !showDailyOn2x2 ? (
            <div className="relative z-10">
              <WeatherHourlyMiniPanel
                data={data}
                cfg={cfg}
                globalFormat24h={globalFormat24h}
                dense
              />
            </div>
          ) : null)}
      </div>
      {renderDetailPopover()}
    </>
  );
};

export default WeatherWidget;
