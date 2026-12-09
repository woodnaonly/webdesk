import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Droplets, Loader2, MapPin, RefreshCw, Thermometer, Wind } from 'lucide-react';
import { ApiError } from '@/api/client';
import { toast } from '@/components/desktop/ToastContainer';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, WeatherCoords, WeatherResponse } from '@/types';
import {
  convertTemp,
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  normalizeTempUnit,
  type TempUnit,
} from './weatherCache';
import { WeatherDetailPopover } from './weather/WeatherDetailPopover';
import { formatDayLabel, getWeatherVisual } from './weather/weatherHelpers';
import { stopPointer } from './widgetShared';

export interface WeatherWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const WeatherWidget: React.FC<WeatherWidgetProps> = ({ item }) => {
  const globalCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const globalCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);
  const updateItem = useDesktopStore((s) => s.updateItem);

  const instanceCityRaw = typeof item.config?.city === 'string' ? item.config.city.trim() : '';
  const isInstanceBound = instanceCityRaw.length > 0;
  const activeCity = isInstanceBound ? instanceCityRaw : globalCity;

  const instanceLat =
    typeof item.config?.lat === 'number' && Number.isFinite(item.config.lat)
      ? item.config.lat
      : undefined;
  const instanceLon =
    typeof item.config?.lon === 'number' && Number.isFinite(item.config.lon)
      ? item.config.lon
      : undefined;

  const activeCoords: WeatherCoords | undefined = isInstanceBound
    ? instanceLat !== undefined && instanceLon !== undefined
      ? { lat: instanceLat, lon: instanceLon }
      : undefined
    : globalCoords;

  const unit: TempUnit = normalizeTempUnit(item.config?.unit);
  const showForecast = item.config?.showForecast !== false;

  const [weather, setWeather] = useState<WeatherResponse | null>(() =>
    getCachedWeather(activeCity, activeCoords),
  );
  const [loading, setLoading] = useState<boolean>(!weather);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const weatherReqSeqRef = useRef(0);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleCardPointerDown = (e: React.PointerEvent) => {
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleCardClick = (e: React.MouseEvent) => {
    if (pointerStartRef.current) {
      const dx = Math.abs(e.clientX - pointerStartRef.current.x);
      const dy = Math.abs(e.clientY - pointerStartRef.current.y);
      pointerStartRef.current = null;
      if (dx > 5 || dy > 5) return;
    }
    setPopoverOpen(true);
  };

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
    void fetchWeather(activeCity, coords);
  }, [activeCity, activeLat, activeLon, fetchWeather]);

  // Listen to ContextMenu '刷新组件数据' event
  useEffect(() => {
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
  }, [item.id, activeCity, activeLat, activeLon, fetchWeather]);

  const bindCityToCard = (name: string, coords?: WeatherCoords, alsoSetGlobal = false) => {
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
    const nextConfig = { ...(item.config ?? {}) };
    nextConfig.city = '';
    delete nextConfig.lat;
    delete nextConfig.lon;
    updateItem(item.id, { config: nextConfig });
    toast.info(`当前天气卡已恢复跟随全局城市「${globalCity}」`);
  };

  const setUnit = (nextUnit: TempUnit) => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        unit: nextUnit,
      },
    });
  };

  const handleRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    const coords =
      activeLat !== undefined && activeLon !== undefined
        ? { lat: activeLat, lon: activeLon }
        : undefined;
    void fetchWeather(activeCity, coords, true);
  };

  const data = weather ?? createFallbackWeather(activeCity, activeCoords);
  const { Icon: WeatherIcon, gradient } = getWeatherVisual(data.weatherCode);
  const todayForecast = data.daily[0];
  const fmtT = (c: number) => `${convertTemp(c, unit)}°`;
  const fmtUnitT = (c: number) => `${convertTemp(c, unit)}°${unit}`;

  const renderDetailPopover = () => (
    <WeatherDetailPopover
      open={popoverOpen}
      anchorEl={cardRef.current}
      data={data}
      activeCity={activeCity}
      isInstanceBound={isInstanceBound}
      unit={unit}
      loading={loading}
      onClose={() => setPopoverOpen(false)}
      onRefresh={handleRefresh}
      onSetUnit={setUnit}
      onBindCityToCard={bindCityToCard}
      onResetToGlobalCity={resetToGlobalCity}
      onWeatherFetched={setWeather}
    />
  );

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

  // 1x1: Compact icon + temp + city
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className={`w-full h-full flex flex-col items-center justify-center bg-gradient-to-br ${gradient} text-white p-1 hover:brightness-110 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title={`${data.city} ${fmtUnitT(data.temperature)} ${data.conditionText}（点击展开多日预报与切换城市）`}
        >
          <WeatherIcon className="w-5 h-5 drop-shadow-sm" />
          <span className="text-sm font-bold leading-tight tabular-nums">
            {fmtT(data.temperature)}
          </span>
          <span className="text-[9px] text-white/85 truncate max-w-full leading-none">
            {data.city}
          </span>
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 2x1: Sleek horizontal weather pill
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className={`w-full h-full flex items-center justify-between gap-2 px-3 py-2 bg-gradient-to-br ${gradient} text-white select-none hover:brightness-108 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击展开多日预报与切换城市"
        >
          <div className="min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[11px] font-medium text-white/90 w-fit max-w-full">
              <MapPin className="w-3 h-3 shrink-0" />
              <span className="truncate">{data.city}</span>
              {loading && <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0 opacity-80" />}
              {!loading && data.isFallback && (
                <span className="rounded bg-black/25 px-1 text-[8px] leading-tight text-white/80 shrink-0">
                  离线
                </span>
              )}
            </div>
            <div className="text-xl font-bold leading-tight tabular-nums">
              {fmtUnitT(data.temperature)}
            </div>
          </div>

          <div className="flex flex-col items-end justify-center shrink-0">
            <WeatherIcon className="w-6 h-6 drop-shadow-sm" />
            <span className="text-[10px] text-white/90 mt-0.5">{data.conditionText}</span>
            {todayForecast && (
              <span className="text-[9px] text-white/75 tabular-nums">
                {fmtT(todayForecast.tempMin)}~{fmtT(todayForecast.tempMax)}
              </span>
            )}
          </div>
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 1x2: Vertical weather card
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 bg-gradient-to-b ${gradient} text-white select-none hover:brightness-108 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击展开多日预报与切换城市"
        >
          <div className="text-[11px] font-medium flex items-center gap-0.5 max-w-full">
            <MapPin className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate">{data.city}</span>
          </div>

          <div className="flex flex-col items-center">
            <WeatherIcon className="w-7 h-7 drop-shadow-sm" />
            <div className="text-xl font-bold tabular-nums mt-0.5">{fmtT(data.temperature)}</div>
            <div className="text-[10px] text-white/85 text-center leading-tight">
              {data.conditionText}
            </div>
            {data.isFallback && (
              <span className="mt-0.5 rounded bg-black/25 px-1 text-[8px] text-white/80">离线</span>
            )}
          </div>

          <div className="w-full pt-1.5 border-t border-white/15 flex flex-col items-center gap-0.5 text-[9px] text-white/80">
            <span className="flex items-center gap-0.5">
              <Droplets className="w-2.5 h-2.5" />
              {data.humidity}%
            </span>
            <span className="flex items-center gap-0.5">
              <Wind className="w-2.5 h-2.5" />
              {Math.round(data.windSpeed)}km/h
            </span>
          </div>
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 4x2: Wide weather dashboard with 4-day forecast
  if (item.size === '4x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className={`w-full h-full flex bg-gradient-to-br ${gradient} text-white p-3 gap-3 select-none hover:brightness-106 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击切换城市与单位"
        >
          <div
            className={`${
              showForecast ? 'w-[46%] pr-2 border-r border-white/15' : 'w-full'
            } flex flex-col justify-between`}
          >
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1 text-xs font-semibold min-w-0">
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{data.city}</span>
              </div>
              <button
                type="button"
                onPointerDown={stopPointer}
                onClick={handleRefresh}
                className="p-1 rounded-full hover:bg-white/15 transition cursor-pointer shrink-0"
                title="强制刷新天气"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="flex items-center gap-2.5 my-1">
              <WeatherIcon className="w-10 h-10 drop-shadow" />
              <div>
                <div className="text-3xl font-bold leading-none tabular-nums">
                  {fmtUnitT(data.temperature)}
                </div>
                <div className="text-xs text-white/90 mt-1">{data.conditionText}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-[10px] text-white/85">
              <span className="flex items-center gap-0.5">
                <Thermometer className="w-3 h-3" />
                体感 {fmtT(data.feelsLike)}
              </span>
              <span className="flex items-center gap-0.5">
                <Droplets className="w-3 h-3" />
                {data.humidity}%
              </span>
              <span className="flex items-center gap-0.5">
                <Wind className="w-3 h-3" />
                {Math.round(data.windSpeed)}km/h
              </span>
              {typeof data.aqi === 'number' && Number.isFinite(data.aqi) && (
                <span className="px-1.5 py-0.2 rounded bg-black/20 text-[9px]">
                  AQI {Math.round(data.aqi)}
                  {data.aqiLabel ? ` ${data.aqiLabel}` : ''}
                </span>
              )}
            </div>
          </div>

          {showForecast && (
            <div className="flex-1 flex flex-col justify-between min-w-0">
              <div className="flex items-center justify-between text-[11px] text-white/80">
                <span>未来预报</span>
                {data.isFallback && <span className="text-[9px] opacity-80">离线示例</span>}
              </div>
              <div className="grid grid-cols-4 gap-1.5 flex-1 items-center mt-1">
                {data.daily.slice(0, 4).map((day, idx) => {
                  const DayIcon = getWeatherVisual(day.weatherCode).Icon;
                  return (
                    <div
                      key={day.date}
                      className="flex flex-col items-center justify-center rounded-xl bg-white/10 py-2 px-1 gap-1"
                    >
                      <span className="text-[10px] text-white/85">
                        {formatDayLabel(day.date, idx)}
                      </span>
                      <DayIcon className="w-4 h-4" />
                      <span className="text-[10px] font-medium tabular-nums">
                        {fmtT(day.tempMax)}
                      </span>
                      <span className="text-[9px] text-white/70 tabular-nums">
                        {fmtT(day.tempMin)}
                      </span>
                      {typeof day.precipProb === 'number' && Number.isFinite(day.precipProb) && (
                        <span className="text-[8px] text-sky-200/90 tabular-nums">
                          {Math.round(day.precipProb)}%
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        {renderDetailPopover()}
      </>
    );
  }

  // 2x2: Standard full weather card
  return (
    <>
      <div
        ref={cardRef}
        role="button"
        tabIndex={0}
        onPointerDown={handleCardPointerDown}
        onClick={handleCardClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setPopoverOpen(true);
          }
        }}
        className={`w-full h-full flex flex-col justify-between bg-gradient-to-br ${gradient} text-white p-2.5 select-none hover:brightness-106 transition cursor-pointer ${
          loading ? 'opacity-85' : ''
        }`}
        title="点击切换城市与单位"
      >
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 text-xs font-semibold min-w-0">
            <MapPin className="w-3 h-3 shrink-0" />
            <span className="truncate">{data.city}</span>
            {data.isFallback && (
              <span className="rounded bg-black/25 px-1 text-[8px] font-normal text-white/80 shrink-0">
                离线
              </span>
            )}
          </div>
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={handleRefresh}
            className="p-0.5 rounded hover:bg-white/15 transition cursor-pointer shrink-0"
            title="强制刷新天气"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex items-center justify-between my-1">
          <div>
            <div className="text-2xl font-bold leading-none tabular-nums">
              {fmtUnitT(data.temperature)}
            </div>
            <div className="text-[11px] text-white/90 mt-0.5">{data.conditionText}</div>
          </div>
          <WeatherIcon className="w-8 h-8 drop-shadow-sm" />
        </div>

        <div className="flex items-center justify-between text-[10px] text-white/80 pb-1 border-b border-white/15">
          <span className="flex items-center gap-0.5">
            <Droplets className="w-2.5 h-2.5" />
            {data.humidity}%
          </span>
          <span className="flex items-center gap-0.5">
            <Wind className="w-2.5 h-2.5" />
            {Math.round(data.windSpeed)}km/h
          </span>
        </div>

        {showForecast && data.daily.length > 0 && (
          <div className="grid grid-cols-3 gap-1 pt-1">
            {data.daily.slice(0, 3).map((day, idx) => {
              const DayIcon = getWeatherVisual(day.weatherCode).Icon;
              return (
                <div key={day.date} className="flex flex-col items-center text-[9px]">
                  <span className="text-white/75">{formatDayLabel(day.date, idx)}</span>
                  <DayIcon className="w-3 h-3 my-0.5" />
                  <span className="tabular-nums text-white/90">
                    {fmtT(day.tempMin)}/{fmtT(day.tempMax)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {renderDetailPopover()}
    </>
  );
};

export default WeatherWidget;
