import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  MapPin,
  RefreshCw,
  Search,
  Sun,
  Thermometer,
  Wind,
  X,
} from 'lucide-react';
import { widgetApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, WeatherResponse } from '@/types';

export interface WeatherWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const POPULAR_CITIES = [
  '北京',
  '上海',
  '广州',
  '深圳',
  '杭州',
  '成都',
  '武汉',
  '西安',
  '南京',
  '苏州',
  '东京',
  '新加坡',
];

const WEATHER_CACHE = new Map<string, { data: WeatherResponse; fetchedAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

function createFallbackWeather(city: string): WeatherResponse {
  const today = new Date();
  const makeDate = (offset: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  return {
    city,
    country: 'CN',
    lat: 39.9,
    lon: 116.4,
    temperature: 22,
    feelsLike: 21,
    humidity: 48,
    windSpeed: 11,
    weatherCode: 1,
    conditionText: '晴间多云',
    icon: 'partly-cloudy',
    daily: [
      { date: makeDate(0), tempMax: 25, tempMin: 15, weatherCode: 1, conditionText: '晴间多云' },
      { date: makeDate(1), tempMax: 26, tempMin: 16, weatherCode: 0, conditionText: '晴朗' },
      { date: makeDate(2), tempMax: 23, tempMin: 14, weatherCode: 3, conditionText: '多云' },
      { date: makeDate(3), tempMax: 21, tempMin: 13, weatherCode: 61, conditionText: '小雨' },
    ],
    updatedAt: new Date().toISOString(),
    isFallback: true,
  };
}

function getWeatherVisual(code: number): {
  Icon: React.ComponentType<{ className?: string }>;
  gradient: string;
} {
  if (code === 0) {
    return {
      Icon: Sun,
      gradient: 'from-sky-400/80 via-blue-500/78 to-indigo-600/82',
    };
  }
  if (code <= 2) {
    return {
      Icon: CloudSun,
      gradient: 'from-sky-500/80 via-blue-600/78 to-indigo-700/82',
    };
  }
  if (code === 3) {
    return {
      Icon: Cloud,
      gradient: 'from-slate-500/80 via-slate-600/78 to-slate-800/84',
    };
  }
  if (code === 45 || code === 48) {
    return {
      Icon: CloudFog,
      gradient: 'from-slate-400/78 via-slate-600/78 to-slate-700/84',
    };
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return {
      Icon: CloudRain,
      gradient: 'from-blue-600/82 via-indigo-700/80 to-slate-900/86',
    };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return {
      Icon: CloudSnow,
      gradient: 'from-cyan-500/78 via-sky-600/78 to-slate-700/82',
    };
  }
  if (code >= 95) {
    return {
      Icon: CloudLightning,
      gradient: 'from-indigo-700/85 via-purple-800/82 to-slate-950/88',
    };
  }
  return {
    Icon: CloudSun,
    gradient: 'from-sky-500/80 via-blue-600/78 to-indigo-700/82',
  };
}

function formatDayLabel(dateStr: string, index: number): string {
  if (index === 0) return '今天';
  if (index === 1) return '明天';
  try {
    const d = new Date(`${dateStr}T00:00:00`);
    const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return names[d.getDay()] ?? dateStr.slice(5);
  } catch {
    return dateStr.slice(5);
  }
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const WeatherWidget: React.FC<WeatherWidgetProps> = ({ item }) => {
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);

  const [weather, setWeather] = useState<WeatherResponse | null>(() => {
    const cached = WEATHER_CACHE.get(weatherCity);
    return cached ? cached.data : null;
  });
  const [loading, setLoading] = useState<boolean>(!weather);
  const [cityModalOpen, setCityModalOpen] = useState(false);
  const [cityInput, setCityInput] = useState('');

  const fetchWeather = useCallback(async (city: string, force = false) => {
    const cached = WEATHER_CACHE.get(city);
    if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      setWeather(cached.data);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const data = await widgetApi.getWeather({ city });
      WEATHER_CACHE.set(city, { data, fetchedAt: Date.now() });
      setWeather(data);
    } catch {
      const fallback = createFallbackWeather(city);
      setWeather(fallback);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchWeather(weatherCity);
  }, [weatherCity, fetchWeather]);

  useEffect(() => {
    if (!cityModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCityModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cityModalOpen]);

  const handleSelectCity = (city: string) => {
    const trimmed = city.trim();
    if (!trimmed) return;
    setWeatherCity(trimmed);
    setCityInput('');
    setCityModalOpen(false);
  };

  const data = weather ?? createFallbackWeather(weatherCity);
  const { Icon: WeatherIcon, gradient } = getWeatherVisual(data.weatherCode);
  const todayForecast = data.daily[0];

  const renderCityPopover = () => {
    if (!cityModalOpen || typeof document === 'undefined') return null;
    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4"
        onClick={() => setCityModalOpen(false)}
        onPointerDown={stopPointer}
      >
        <div
          className="w-[360px] max-w-[92vw] rounded-2xl bg-slate-900/90 backdrop-blur-2xl border border-white/20 text-white shadow-2xl overflow-hidden animate-modal-in"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <MapPin className="w-4 h-4 text-sky-400" />
              <span>切换天气城市</span>
            </div>
            <button
              type="button"
              onClick={() => setCityModalOpen(false)}
              className="mac-traffic-close"
              aria-label="关闭城市选择"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>

          <div className="p-4 space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSelectCity(cityInput);
              }}
              className="flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-white/45 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                  placeholder="输入城市名（如 北京 / Tokyo）"
                  autoFocus
                  className="w-full bg-white/10 border border-white/15 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400"
                />
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-xs font-medium transition cursor-pointer"
              >
                确定
              </button>
            </form>

            <div>
              <div className="text-[11px] text-white/55 mb-2">热门城市</div>
              <div className="grid grid-cols-4 gap-1.5">
                {POPULAR_CITIES.map((city) => (
                  <button
                    key={city}
                    type="button"
                    onClick={() => handleSelectCity(city)}
                    className={`px-2 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                      city === weatherCity
                        ? 'bg-sky-500 text-white font-medium'
                        : 'bg-white/10 hover:bg-white/20 text-white/85'
                    }`}
                  >
                    {city}
                  </button>
                ))}
              </div>
            </div>

            {weather && (
              <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] text-white/60">
                <span>
                  当前：{data.city} {Math.round(data.temperature)}°C · {data.conditionText}
                  {data.isFallback ? '（离线示例）' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void fetchWeather(weatherCity, true);
                    setCityModalOpen(false);
                  }}
                  className="flex items-center gap-1 text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  刷新
                </button>
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body,
    );
  };

  // Loading shimmer
  if (loading && !weather) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-sky-500/60 to-indigo-700/70 p-2.5 flex flex-col justify-between animate-pulse text-white">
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
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => setCityModalOpen(true)}
          className={`w-full h-full flex flex-col items-center justify-center bg-gradient-to-br ${gradient} text-white p-1 hover:brightness-110 transition cursor-pointer`}
          title={`${data.city} ${Math.round(data.temperature)}°C ${data.conditionText}（点击切换城市）`}
        >
          <WeatherIcon className="w-5 h-5 drop-shadow-sm" />
          <span className="text-sm font-bold leading-tight tabular-nums">
            {Math.round(data.temperature)}°
          </span>
          <span className="text-[9px] text-white/85 truncate max-w-full leading-none">
            {data.city}
          </span>
        </button>
        {renderCityPopover()}
      </>
    );
  }

  // 2x1: Sleek horizontal weather pill
  if (item.size === '2x1') {
    return (
      <>
        <div
          className={`w-full h-full flex items-center justify-between gap-2 px-3 py-2 bg-gradient-to-br ${gradient} text-white select-none`}
        >
          <div className="min-w-0 flex flex-col justify-center">
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => setCityModalOpen(true)}
              className="flex items-center gap-0.5 text-[11px] font-medium text-white/90 hover:text-white cursor-pointer w-fit"
              title="切换城市"
            >
              <MapPin className="w-3 h-3 shrink-0" />
              <span className="truncate">{data.city}</span>
            </button>
            <div className="text-xl font-bold leading-tight tabular-nums">
              {Math.round(data.temperature)}°
            </div>
          </div>

          <div className="flex flex-col items-end justify-center shrink-0">
            <WeatherIcon className="w-6 h-6 drop-shadow-sm" />
            <span className="text-[10px] text-white/90 mt-0.5">{data.conditionText}</span>
            {todayForecast && (
              <span className="text-[9px] text-white/75 tabular-nums">
                {Math.round(todayForecast.tempMin)}°~{Math.round(todayForecast.tempMax)}°
              </span>
            )}
          </div>
        </div>
        {renderCityPopover()}
      </>
    );
  }

  // 1x2: Vertical weather card
  if (item.size === '1x2') {
    return (
      <>
        <div
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 bg-gradient-to-b ${gradient} text-white select-none`}
        >
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => setCityModalOpen(true)}
            className="text-[11px] font-medium flex items-center gap-0.5 hover:underline cursor-pointer max-w-full"
          >
            <MapPin className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate">{data.city}</span>
          </button>

          <div className="flex flex-col items-center">
            <WeatherIcon className="w-7 h-7 drop-shadow-sm" />
            <div className="text-xl font-bold tabular-nums mt-0.5">
              {Math.round(data.temperature)}°
            </div>
            <div className="text-[10px] text-white/85 text-center leading-tight">
              {data.conditionText}
            </div>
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
        {renderCityPopover()}
      </>
    );
  }

  // 4x2: Wide weather dashboard with 4-day forecast
  if (item.size === '4x2') {
    return (
      <>
        <div
          className={`w-full h-full flex bg-gradient-to-br ${gradient} text-white p-3 gap-3 select-none`}
        >
          {/* Left Current Weather */}
          <div className="w-[46%] flex flex-col justify-between pr-2 border-r border-white/15">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onPointerDown={stopPointer}
                onClick={() => setCityModalOpen(true)}
                className="flex items-center gap-1 text-xs font-semibold hover:underline cursor-pointer"
                title="点击切换城市"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span className="truncate">{data.city}</span>
              </button>
              <button
                type="button"
                onPointerDown={stopPointer}
                onClick={() => void fetchWeather(weatherCity, true)}
                className="p-1 rounded-full hover:bg-white/15 transition cursor-pointer"
                title="刷新天气"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="flex items-center gap-2.5 my-1">
              <WeatherIcon className="w-10 h-10 drop-shadow" />
              <div>
                <div className="text-3xl font-bold leading-none tabular-nums">
                  {Math.round(data.temperature)}°
                </div>
                <div className="text-xs text-white/90 mt-1">{data.conditionText}</div>
              </div>
            </div>

            <div className="flex items-center gap-3 text-[10px] text-white/85">
              <span className="flex items-center gap-0.5">
                <Thermometer className="w-3 h-3" />
                体感 {Math.round(data.feelsLike)}°
              </span>
              <span className="flex items-center gap-0.5">
                <Droplets className="w-3 h-3" />
                {data.humidity}%
              </span>
              <span className="flex items-center gap-0.5">
                <Wind className="w-3 h-3" />
                {Math.round(data.windSpeed)}km/h
              </span>
            </div>
          </div>

          {/* Right Multi-day Forecast */}
          <div className="flex-1 flex flex-col justify-between min-w-0">
            <div className="flex items-center justify-between text-[11px] text-white/80">
              <span>未来预报</span>
              {data.isFallback && <span className="text-[9px] opacity-75">示例数据</span>}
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
                      {Math.round(day.tempMax)}°
                    </span>
                    <span className="text-[9px] text-white/70 tabular-nums">
                      {Math.round(day.tempMin)}°
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {renderCityPopover()}
      </>
    );
  }

  // 2x2: Standard full weather card
  return (
    <>
      <div
        className={`w-full h-full flex flex-col justify-between bg-gradient-to-br ${gradient} text-white p-2.5 select-none`}
      >
        <div className="flex items-center justify-between">
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => setCityModalOpen(true)}
            className="flex items-center gap-1 text-xs font-semibold hover:underline cursor-pointer min-w-0"
            title="点击切换城市"
          >
            <MapPin className="w-3 h-3 shrink-0" />
            <span className="truncate">{data.city}</span>
          </button>
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => void fetchWeather(weatherCity, true)}
            className="p-0.5 rounded hover:bg-white/15 transition cursor-pointer"
            title="刷新天气"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex items-center justify-between my-1">
          <div>
            <div className="text-2xl font-bold leading-none tabular-nums">
              {Math.round(data.temperature)}°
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

        {data.daily.length > 0 && (
          <div className="grid grid-cols-3 gap-1 pt-1">
            {data.daily.slice(0, 3).map((day, idx) => {
              const DayIcon = getWeatherVisual(day.weatherCode).Icon;
              return (
                <div key={day.date} className="flex flex-col items-center text-[9px]">
                  <span className="text-white/75">{formatDayLabel(day.date, idx)}</span>
                  <DayIcon className="w-3 h-3 my-0.5" />
                  <span className="tabular-nums text-white/90">
                    {Math.round(day.tempMin)}°/{Math.round(day.tempMax)}°
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {renderCityPopover()}
    </>
  );
};
