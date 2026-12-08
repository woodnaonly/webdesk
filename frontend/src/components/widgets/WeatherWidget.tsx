import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Crosshair,
  Droplets,
  Globe2,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Sun,
  Sunrise,
  Sunset,
  Thermometer,
  Wind,
  X,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { widgetApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  DesktopItem,
  WeatherCityCandidate,
  WeatherCoords,
  WeatherResponse,
} from '@/types';
import { ActionPopover } from './ActionPopover';
import {
  convertTemp,
  createFallbackWeather,
  fetchSharedWeather,
  getCachedWeather,
  normalizeTempUnit,
  setCachedWeather,
  type TempUnit,
} from './weatherCache';

export interface WeatherWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const POPULAR_CITIES: WeatherCityCandidate[] = [
  { name: '北京', admin1: '北京市', country: '中国', lat: 39.9042, lon: 116.4074 },
  { name: '上海', admin1: '上海市', country: '中国', lat: 31.2304, lon: 121.4737 },
  { name: '广州', admin1: '广东省', country: '中国', lat: 23.1291, lon: 113.2644 },
  { name: '深圳', admin1: '广东省', country: '中国', lat: 22.5431, lon: 114.0579 },
  { name: '杭州', admin1: '浙江省', country: '中国', lat: 30.2741, lon: 120.1551 },
  { name: '成都', admin1: '四川省', country: '中国', lat: 30.5728, lon: 104.0668 },
  { name: '武汉', admin1: '湖北省', country: '中国', lat: 30.5928, lon: 114.3055 },
  { name: '南京', admin1: '江苏省', country: '中国', lat: 32.0603, lon: 118.7969 },
  { name: '西安', admin1: '陕西省', country: '中国', lat: 34.3416, lon: 108.9398 },
  { name: '东京', admin1: 'Tokyo', country: '日本', lat: 35.6895, lon: 139.6917 },
  { name: '伦敦', admin1: 'London', country: '英国', lat: 51.5074, lon: -0.1278 },
  { name: '纽约', admin1: 'New York', country: '美国', lat: 40.7128, lon: -74.006 },
];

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

function formatSunClock(raw?: string): string | null {
  if (!raw) return null;
  const part = raw.includes('T') ? raw.split('T')[1] : raw;
  return part ? part.slice(0, 5) : null;
}

function formatCandidateSubtext(cand: WeatherCityCandidate): string {
  const parts: string[] = [];
  if (cand.admin1 && cand.admin1 !== cand.name) {
    parts.push(cand.admin1);
  }
  if (cand.country && cand.country !== cand.name && cand.country !== cand.admin1) {
    parts.push(cand.country);
  }
  return parts.join(' · ');
}

function matchLocalPopularCities(query: string): WeatherCityCandidate[] {
  const clean = query.trim().replace(/市$/, '').toLowerCase();
  if (!clean) return [];
  return POPULAR_CITIES.filter(
    (c) =>
      c.name.toLowerCase().includes(clean) ||
      (c.admin1?.toLowerCase().includes(clean) ?? false),
  );
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const WeatherWidget: React.FC<WeatherWidgetProps> = ({ item }) => {
  const globalCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const globalCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);
  const updateItem = useDesktopStore((s) => s.updateItem);

  const instanceCityRaw =
    typeof item.config?.city === 'string' ? item.config.city.trim() : '';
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
  const [cityInput, setCityInput] = useState('');
  const [searchResults, setSearchResults] = useState<WeatherCityCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [cityError, setCityError] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const weatherReqSeqRef = useRef(0);
  const searchReqSeqRef = useRef(0);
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

  const fetchWeather = useCallback(
    async (city: string, coords?: WeatherCoords, force = false) => {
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
    },
    [],
  );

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

  useEffect(() => {
    if (!popoverOpen) {
      setCityInput('');
      setSearchResults([]);
      setSearching(false);
      setCityError(null);
    }
  }, [popoverOpen]);

  // Debounced live city candidate search
  useEffect(() => {
    if (!popoverOpen) return;
    const trimmed = cityInput.trim();
    setCityError(null);

    if (!trimmed) {
      searchReqSeqRef.current += 1;
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const seq = ++searchReqSeqRef.current;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await widgetApi.searchWeatherCities(trimmed);
        if (seq !== searchReqSeqRef.current) return;
        setSearchResults(res.items ?? []);
      } catch {
        if (seq !== searchReqSeqRef.current) return;
        setSearchResults(matchLocalPopularCities(trimmed));
      } finally {
        if (seq === searchReqSeqRef.current) {
          setSearching(false);
        }
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [cityInput, popoverOpen]);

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
      // Check how many weather widgets exist across pages; if only 1 unbound, keep global in sync too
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

  const applyCandidate = (cand: WeatherCityCandidate) => {
    const coords: WeatherCoords = { lat: cand.lat, lon: cand.lon };
    bindCityToCard(cand.name, coords);
    setCityInput('');
    setCityError(null);
    toast.success(`已将此卡片城市设为「${cand.name}」`);
  };

  const handleSubmitCitySearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cityInput.trim();
    if (!trimmed || submitting) return;

    setSubmitting(true);
    setCityError(null);

    try {
      try {
        const res = await widgetApi.searchWeatherCities(trimmed);
        const best = res.items?.[0];
        if (best) {
          applyCandidate(best);
          return;
        }
        setCityError(`未找到城市「${trimmed}」，请检查拼写或换个城市名`);
        return;
      } catch (searchErr) {
        if (searchErr instanceof ApiError && searchErr.status === 404) {
          try {
            const direct = await widgetApi.getWeather({ city: trimmed });
            const coords = { lat: direct.lat, lon: direct.lon };
            setCachedWeather(direct.city, coords, direct);
            setWeather(direct);
            bindCityToCard(direct.city, coords);
            setCityInput('');
            toast.success(`已切换卡片城市为「${direct.city}」`);
            return;
          } catch (directErr) {
            if (directErr instanceof ApiError && directErr.status === 404) {
              setCityError(directErr.message || `未找到城市「${trimmed}」`);
              return;
            }
          }
        }

        const localHit = matchLocalPopularCities(trimmed)[0];
        if (localHit) {
          applyCandidate(localHit);
          return;
        }
        setCityError('无法连接天气服务，请检查网络或后端服务后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAutoLocate = () => {
    if (locating) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCityError('当前浏览器不支持地理定位，请手动搜索城市');
      return;
    }

    setLocating(true);
    setCityError(null);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = Number(position.coords.latitude.toFixed(4));
        const lon = Number(position.coords.longitude.toFixed(4));
        try {
          const data = await widgetApi.getWeather({ lat, lon, refresh: true });
          const resolvedName = data.city?.trim() || '当前位置';
          const coords: WeatherCoords = { lat, lon };
          setCachedWeather(resolvedName, coords, data);
          setWeather(data);
          bindCityToCard(resolvedName, coords, true);
          toast.success(`已定位至「${resolvedName}」`);
        } catch {
          setCityError('已获取经纬度，但拉取天气失败，请稍后重试');
        } finally {
          setLocating(false);
        }
      },
      (geoErr) => {
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setCityError('定位权限被拒绝，请在浏览器中允许位置权限或手动搜索城市');
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setCityError('获取位置超时，请重试或手动搜索城市');
        } else {
          setCityError('暂时无法获取当前位置，请手动搜索城市');
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 },
    );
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
  const hasSearchQuery = cityInput.trim().length > 0;
  const fmtT = (c: number) => `${convertTemp(c, unit)}°`;
  const fmtUnitT = (c: number) => `${convertTemp(c, unit)}°${unit}`;

  const sunriseStr = formatSunClock(todayForecast?.sunrise);
  const sunsetStr = formatSunClock(todayForecast?.sunset);

  const renderDetailPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={408}
      maxHeight={540}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-1.5 text-sm font-semibold min-w-0">
          <MapPin className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="truncate">{data.city} 天气详情</span>
          {isInstanceBound && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-200 border border-sky-400/25 shrink-0">
              独立城市卡
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* °C / °F Unit Switch */}
          <div className="flex items-center bg-white/10 rounded-lg p-0.5 text-[10px]">
            {(['C', 'F'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => setUnit(u)}
                className={`px-1.5 py-0.5 rounded-md transition cursor-pointer ${
                  unit === u ? 'bg-sky-500 text-white font-semibold' : 'text-white/65 hover:text-white'
                }`}
              >
                °{u}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
            title="强制刷新天气"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPopoverOpen(false)}
            className="mac-traffic-close ml-0.5"
            aria-label="关闭天气详情"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-3.5 overflow-y-auto mac-scrollbar">
        {/* Current + Multi-day Forecast Card */}
        <div className={`rounded-2xl bg-gradient-to-br ${gradient} p-3.5 text-white shadow-inner`}>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-3xl font-bold tabular-nums leading-none">
                {fmtUnitT(data.temperature)}
              </div>
              <div className="text-xs text-white/90 mt-1 flex items-center gap-2">
                <span>{data.conditionText}</span>
                {todayForecast && (
                  <span className="text-white/75 tabular-nums">
                    {fmtT(todayForecast.tempMin)} ~ {fmtT(todayForecast.tempMax)}
                  </span>
                )}
              </div>
            </div>
            <WeatherIcon className="w-11 h-11 drop-shadow" />
          </div>

          <div className="mt-3 pt-2.5 border-t border-white/15 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/85">
            <span className="flex items-center gap-1">
              <Thermometer className="w-3.5 h-3.5" />
              体感 {fmtT(data.feelsLike)}
            </span>
            <span className="flex items-center gap-1">
              <Droplets className="w-3.5 h-3.5" />
              湿度 {data.humidity}%
            </span>
            <span className="flex items-center gap-1">
              <Wind className="w-3.5 h-3.5" />
              {Math.round(data.windSpeed)} km/h
            </span>
            {(sunriseStr || sunsetStr) && (
              <span className="flex items-center gap-1.5 text-amber-100">
                {sunriseStr && (
                  <span className="inline-flex items-center gap-0.5">
                    <Sunrise className="w-3.5 h-3.5" />
                    {sunriseStr}
                  </span>
                )}
                {sunsetStr && (
                  <span className="inline-flex items-center gap-0.5">
                    <Sunset className="w-3.5 h-3.5" />
                    {sunsetStr}
                  </span>
                )}
              </span>
            )}
          </div>

          {data.daily.length > 0 && (
            <div className="mt-3 grid grid-cols-4 gap-1.5">
              {data.daily.slice(0, 4).map((day, idx) => {
                const DayIcon = getWeatherVisual(day.weatherCode).Icon;
                return (
                  <div
                    key={day.date}
                    className="flex flex-col items-center rounded-xl bg-black/18 py-1.5 px-1 gap-0.5"
                  >
                    <span className="text-[10px] text-white/85">{formatDayLabel(day.date, idx)}</span>
                    <DayIcon className="w-4 h-4 my-0.5" />
                    <span className="text-[10px] font-semibold tabular-nums">
                      {fmtT(day.tempMax)}
                    </span>
                    <span className="text-[9px] text-white/70 tabular-nums">
                      {fmtT(day.tempMin)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* City Switcher (Per-instance independent city binding) */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-[11px] text-white/65">
            <span>切换当前卡片城市（支持同屏多城市并存）</span>
            <div className="flex items-center gap-1.5">
              {isInstanceBound && (
                <button
                  type="button"
                  onClick={resetToGlobalCity}
                  className="flex items-center gap-0.5 text-white/65 hover:text-sky-300 transition cursor-pointer"
                  title="解除独立绑定，跟随全局默认城市"
                >
                  <Globe2 className="w-3 h-3" />
                  <span>跟随全局</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleAutoLocate}
                disabled={locating}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-60 text-sky-200 transition cursor-pointer"
              >
                {locating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Crosshair className="w-3 h-3" />
                )}
                <span>{locating ? '定位中' : '定位'}</span>
              </button>
            </div>
          </div>

          <form onSubmit={(e) => void handleSubmitCitySearch(e)} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-white/45 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={cityInput}
                onChange={(e) => setCityInput(e.target.value)}
                placeholder="输入城市名（如 北京 / 东京 / London）"
                className="w-full bg-white/10 border border-white/15 rounded-lg pl-8 pr-7 py-1.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400"
              />
              {searching && (
                <Loader2 className="w-3.5 h-3.5 text-sky-300 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
              )}
            </div>
            <button
              type="submit"
              disabled={submitting || !hasSearchQuery}
              className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-xs font-medium transition cursor-pointer shrink-0"
            >
              {submitting ? '查找中' : '绑定'}
            </button>
          </form>

          {cityError && (
            <div className="flex items-start gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 py-2 text-[11px] text-rose-200 leading-snug">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-300" />
              <span>{cityError}</span>
            </div>
          )}

          {hasSearchQuery && (
            <div className="space-y-1">
              {searching && searchResults.length === 0 ? (
                <div className="rounded-lg bg-white/5 px-3 py-2 text-[11px] text-white/55">
                  正在搜索「{cityInput.trim()}」...
                </div>
              ) : searchResults.length > 0 ? (
                <div className="max-h-36 overflow-y-auto mac-scrollbar divide-y divide-white/8 rounded-xl border border-white/12 bg-white/6">
                  {searchResults.map((cand) => {
                    const subtext = formatCandidateSubtext(cand);
                    return (
                      <button
                        key={`${cand.name}-${cand.lat.toFixed(3)}-${cand.lon.toFixed(3)}`}
                        type="button"
                        onClick={() => applyCandidate(cand)}
                        className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-white/12 transition cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">{cand.name}</div>
                          {subtext && (
                            <div className="text-[10px] text-white/55 truncate">{subtext}</div>
                          )}
                        </div>
                        <span className="text-[10px] text-sky-300 shrink-0">选择</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg bg-white/5 px-3 py-2 text-[11px] text-white/55">
                  未找到匹配「{cityInput.trim()}」的城市
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-4 gap-1.5">
            {POPULAR_CITIES.map((city) => (
              <button
                key={city.name}
                type="button"
                onClick={() => applyCandidate(city)}
                className={`px-2 py-1 rounded-lg text-xs transition cursor-pointer ${
                  city.name === activeCity
                    ? 'bg-sky-500 text-white font-medium'
                    : 'bg-white/10 hover:bg-white/20 text-white/85'
                }`}
              >
                {city.name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </ActionPopover>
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
            <div className="text-xl font-bold tabular-nums mt-0.5">
              {fmtT(data.temperature)}
            </div>
            <div className="text-[10px] text-white/85 text-center leading-tight">
              {data.conditionText}
            </div>
            {data.isFallback && (
              <span className="mt-0.5 rounded bg-black/25 px-1 text-[8px] text-white/80">
                离线
              </span>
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

            <div className="flex items-center gap-3 text-[10px] text-white/85">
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
