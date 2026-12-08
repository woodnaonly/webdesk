import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Sun,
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
  { name: '西安', admin1: '陕西省', country: '中国', lat: 34.3416, lon: 108.9398 },
  { name: '南京', admin1: '江苏省', country: '中国', lat: 32.0603, lon: 118.7969 },
  { name: '苏州', admin1: '江苏省', country: '中国', lat: 31.2989, lon: 120.5853 },
  { name: '长沙', admin1: '湖南省', country: '中国', lat: 28.2282, lon: 112.9388 },
  { name: '东京', admin1: '东京都', country: '日本', lat: 35.6895, lon: 139.6917 },
];

const WEATHER_CACHE = new Map<string, { data: WeatherResponse; fetchedAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

function makeCacheKey(city: string, coords?: WeatherCoords): string {
  const cleanCity = city.trim().toLowerCase();
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lon)) {
    return `${cleanCity}|${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}`;
  }
  return cleanCity;
}

function createFallbackWeather(city: string, coords?: WeatherCoords): WeatherResponse {
  const today = new Date();
  const makeDate = (offset: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  return {
    city,
    country: '中国',
    lat: coords?.lat ?? 39.9042,
    lon: coords?.lon ?? 116.4074,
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
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const weatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);

  const weatherLat = weatherCoords?.lat;
  const weatherLon = weatherCoords?.lon;

  const [weather, setWeather] = useState<WeatherResponse | null>(() => {
    const cached = WEATHER_CACHE.get(makeCacheKey(weatherCity, weatherCoords));
    return cached ? cached.data : null;
  });
  const [loading, setLoading] = useState<boolean>(!weather);
  const [cityModalOpen, setCityModalOpen] = useState(false);
  const [cityInput, setCityInput] = useState('');
  const [searchResults, setSearchResults] = useState<WeatherCityCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [cityError, setCityError] = useState<string | null>(null);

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
    setCityModalOpen(true);
  };

  const fetchWeather = useCallback(
    async (city: string, coords?: WeatherCoords, force = false) => {
      const cacheKey = makeCacheKey(city, coords);
      const cached = WEATHER_CACHE.get(cacheKey);
      if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        setWeather(cached.data);
        setLoading(false);
        return;
      }

      const seq = ++weatherReqSeqRef.current;
      setLoading(true);
      try {
        const data = await widgetApi.getWeather({
          city,
          lat: coords?.lat,
          lon: coords?.lon,
          refresh: force,
        });
        if (seq !== weatherReqSeqRef.current) return;
        if (!data.isFallback) {
          WEATHER_CACHE.set(cacheKey, { data, fetchedAt: Date.now() });
        }
        setWeather(data);
      } catch (err) {
        if (seq !== weatherReqSeqRef.current) return;
        if (err instanceof ApiError && err.status === 404) {
          toast.error(err.message || `未找到城市「${city}」`);
        } else {
          setWeather(createFallbackWeather(city, coords));
        }
      } finally {
        if (seq === weatherReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const coords =
      weatherLat !== undefined && weatherLon !== undefined
        ? { lat: weatherLat, lon: weatherLon }
        : undefined;
    void fetchWeather(weatherCity, coords);
  }, [weatherCity, weatherLat, weatherLon, fetchWeather]);

  useEffect(() => {
    if (!cityModalOpen) {
      setCityInput('');
      setSearchResults([]);
      setSearching(false);
      setCityError(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCityModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cityModalOpen]);

  // Debounced live city candidate search
  useEffect(() => {
    if (!cityModalOpen) return;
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
        // Graceful fallback to local popular city matching when search endpoint is unreachable
        setSearchResults(matchLocalPopularCities(trimmed));
      } finally {
        if (seq === searchReqSeqRef.current) {
          setSearching(false);
        }
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [cityInput, cityModalOpen]);

  const applyCandidate = (cand: WeatherCityCandidate) => {
    const coords: WeatherCoords = { lat: cand.lat, lon: cand.lon };
    setWeatherCity(cand.name, coords);
    setCityInput('');
    setCityError(null);
    setCityModalOpen(false);
    toast.success(`已切换天气城市为「${cand.name}」`);
  };

  const handleSubmitCitySearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cityInput.trim();
    if (!trimmed || submitting) return;

    setSubmitting(true);
    setCityError(null);

    try {
      // 1. Try ranked city search endpoint first for accurate coordinates & disambiguation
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
        // If backend doesn't have /cities yet (HTTP 404), fall back to direct /weather validation
        if (searchErr instanceof ApiError && searchErr.status === 404) {
          try {
            const direct = await widgetApi.getWeather({ city: trimmed });
            WEATHER_CACHE.set(
              makeCacheKey(direct.city, { lat: direct.lat, lon: direct.lon }),
              { data: direct, fetchedAt: Date.now() },
            );
            setWeather(direct);
            setWeatherCity(direct.city, { lat: direct.lat, lon: direct.lon });
            setCityInput('');
            setCityModalOpen(false);
            toast.success(`已切换天气城市为「${direct.city}」`);
            return;
          } catch (directErr) {
            if (directErr instanceof ApiError && directErr.status === 404) {
              setCityError(directErr.message || `未找到城市「${trimmed}」`);
              return;
            }
          }
        }

        // Network offline fallback: allow exact popular city selection or report error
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
          if (!data.isFallback) {
            WEATHER_CACHE.set(makeCacheKey(resolvedName, coords), {
              data,
              fetchedAt: Date.now(),
            });
          }
          setWeather(data);
          setWeatherCity(resolvedName, coords);
          setCityModalOpen(false);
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
      weatherLat !== undefined && weatherLon !== undefined
        ? { lat: weatherLat, lon: weatherLon }
        : undefined;
    void fetchWeather(weatherCity, coords, true);
  };

  const data = weather ?? createFallbackWeather(weatherCity, weatherCoords);
  const { Icon: WeatherIcon, gradient } = getWeatherVisual(data.weatherCode);
  const todayForecast = data.daily[0];
  const hasSearchQuery = cityInput.trim().length > 0;

  const renderCityPopover = () => {
    if (!cityModalOpen || typeof document === 'undefined') return null;
    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4"
        onClick={(e) => {
          e.stopPropagation();
          setCityModalOpen(false);
        }}
        onPointerDown={stopPointer}
      >
        <div
          className="w-[380px] max-w-[92vw] rounded-2xl bg-slate-900/92 backdrop-blur-2xl border border-white/20 text-white shadow-2xl overflow-hidden animate-modal-in"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <MapPin className="w-4 h-4 text-sky-400" />
              <span>切换天气城市</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAutoLocate}
                disabled={locating}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-60 text-[11px] text-sky-200 transition cursor-pointer"
                title="使用浏览器定位当前城市"
              >
                {locating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Crosshair className="w-3 h-3" />
                )}
                <span>{locating ? '定位中...' : '定位当前位置'}</span>
              </button>
              <button
                type="button"
                onClick={() => setCityModalOpen(false)}
                className="mac-traffic-close"
                aria-label="关闭城市选择"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>

          <div className="p-4 space-y-3">
            <form onSubmit={(e) => void handleSubmitCitySearch(e)} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-white/45 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                  placeholder="输入城市名（如 杭州 / 长沙 / Tokyo）"
                  autoFocus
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
                {submitting ? '查找中' : '确定'}
              </button>
            </form>

            {cityError && (
              <div className="flex items-start gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 py-2 text-[11px] text-rose-200 leading-snug">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-300" />
                <span>{cityError}</span>
              </div>
            )}

            {/* Live Search Candidates */}
            {hasSearchQuery && (
              <div className="space-y-1">
                <div className="text-[11px] text-white/55">匹配城市</div>
                {searching && searchResults.length === 0 ? (
                  <div className="rounded-lg bg-white/5 px-3 py-2.5 text-[11px] text-white/55">
                    正在搜索「{cityInput.trim()}」...
                  </div>
                ) : searchResults.length > 0 ? (
                  <div className="max-h-44 overflow-y-auto mac-scrollbar divide-y divide-white/8 rounded-xl border border-white/12 bg-white/6">
                    {searchResults.map((cand) => {
                      const subtext = formatCandidateSubtext(cand);
                      return (
                        <button
                          key={`${cand.name}-${cand.lat.toFixed(3)}-${cand.lon.toFixed(3)}`}
                          type="button"
                          onClick={() => applyCandidate(cand)}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-white/12 transition cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white truncate">
                              {cand.name}
                            </div>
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
                  <div className="rounded-lg bg-white/5 px-3 py-2.5 text-[11px] text-white/55">
                    未找到匹配「{cityInput.trim()}」的城市，可尝试去掉后缀或输入拼音
                  </div>
                )}
              </div>
            )}

            <div>
              <div className="text-[11px] text-white/55 mb-2">热门城市</div>
              <div className="grid grid-cols-4 gap-1.5">
                {POPULAR_CITIES.map((city) => (
                  <button
                    key={city.name}
                    type="button"
                    onClick={() => applyCandidate(city)}
                    className={`px-2 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                      city.name === weatherCity
                        ? 'bg-sky-500 text-white font-medium'
                        : 'bg-white/10 hover:bg-white/20 text-white/85'
                    }`}
                  >
                    {city.name}
                  </button>
                ))}
              </div>
            </div>

            {weather && (
              <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] text-white/65">
                <span className="truncate">
                  当前：{data.city} {Math.round(data.temperature)}°C · {data.conditionText}
                  {data.isFallback ? '（离线示例）' : ''}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    handleRefresh(e);
                    setCityModalOpen(false);
                  }}
                  className="flex items-center gap-1 text-sky-300 hover:text-sky-200 cursor-pointer shrink-0 ml-2"
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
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

  // Initial loading shimmer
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
        <div
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setCityModalOpen(true);
            }
          }}
          className={`w-full h-full flex flex-col items-center justify-center bg-gradient-to-br ${gradient} text-white p-1 hover:brightness-110 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title={`${data.city} ${Math.round(data.temperature)}°C ${data.conditionText}${
            data.isFallback ? '（离线示例）' : ''
          }（点击切换城市）`}
        >
          <WeatherIcon className="w-5 h-5 drop-shadow-sm" />
          <span className="text-sm font-bold leading-tight tabular-nums">
            {Math.round(data.temperature)}°
          </span>
          <span className="text-[9px] text-white/85 truncate max-w-full leading-none">
            {data.city}
          </span>
        </div>
        {renderCityPopover()}
      </>
    );
  }

  // 2x1: Sleek horizontal weather pill (whole card clickable to switch city)
  if (item.size === '2x1') {
    return (
      <>
        <div
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setCityModalOpen(true);
            }
          }}
          className={`w-full h-full flex items-center justify-between gap-2 px-3 py-2 bg-gradient-to-br ${gradient} text-white select-none hover:brightness-108 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击切换城市或刷新天气"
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
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setCityModalOpen(true);
            }
          }}
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 bg-gradient-to-b ${gradient} text-white select-none hover:brightness-108 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击切换城市或刷新天气"
        >
          <div className="text-[11px] font-medium flex items-center gap-0.5 max-w-full">
            <MapPin className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate">{data.city}</span>
          </div>

          <div className="flex flex-col items-center">
            <WeatherIcon className="w-7 h-7 drop-shadow-sm" />
            <div className="text-xl font-bold tabular-nums mt-0.5">
              {Math.round(data.temperature)}°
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
        {renderCityPopover()}
      </>
    );
  }

  // 4x2: Wide weather dashboard with 4-day forecast
  if (item.size === '4x2') {
    return (
      <>
        <div
          role="button"
          tabIndex={0}
          onPointerDown={handleCardPointerDown}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setCityModalOpen(true);
            }
          }}
          className={`w-full h-full flex bg-gradient-to-br ${gradient} text-white p-3 gap-3 select-none hover:brightness-106 transition cursor-pointer ${
            loading ? 'opacity-85' : ''
          }`}
          title="点击切换城市"
        >
          {/* Left Current Weather */}
          <div className="w-[46%] flex flex-col justify-between pr-2 border-r border-white/15">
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
        role="button"
        tabIndex={0}
        onClick={() => setCityModalOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setCityModalOpen(true);
          }
        }}
        className={`w-full h-full flex flex-col justify-between bg-gradient-to-br ${gradient} text-white p-2.5 select-none hover:brightness-106 transition cursor-pointer ${
          loading ? 'opacity-85' : ''
        }`}
        title="点击切换城市"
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
