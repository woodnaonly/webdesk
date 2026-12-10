import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CloudRain,
  Compass,
  Crosshair,
  Droplets,
  Eye,
  Gauge,
  Globe2,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Settings,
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
import { ActionPopover } from '@/components/widgets/ActionPopover';
import { convertTemp, setCachedWeather, type TempUnit } from '@/components/widgets/weatherCache';
import type { WeatherCityCandidate, WeatherCoords, WeatherResponse } from '@/types';
import { WeatherAlertPill } from './WeatherCardParts';
import {
  DEFAULT_RESOLVED_WEATHER_CONFIG,
  POPULAR_CITIES,
  evaluateWeatherAlerts,
  formatCandidateSubtext,
  formatClockLabel,
  formatDayLabel,
  formatHourlyTimeLabel,
  formatSunClock,
  formatTemperature,
  formatWindDirection,
  formatWindSpeed,
  getAqiLevelMeta,
  getUvLevelMeta,
  getWeatherVisual,
  matchLocalPopularCities,
  resolveIsDaytime,
  type ResolvedWeatherConfig,
  type WeatherAlertBadge,
} from './weatherHelpers';

export interface WeatherDetailPopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  data: WeatherResponse;
  activeCity: string;
  displayCity?: string;
  isInstanceBound: boolean;
  unit: TempUnit;
  resolvedConfig?: ResolvedWeatherConfig;
  globalFormat24h?: boolean;
  alerts?: WeatherAlertBadge[];
  loading: boolean;
  onClose: () => void;
  onRefresh: (e: React.MouseEvent) => void;
  onSetUnit: (unit: TempUnit) => void;
  onBindCityToCard: (name: string, coords?: WeatherCoords, alsoSetGlobal?: boolean) => void;
  onResetToGlobalCity: () => void;
  onWeatherFetched: (data: WeatherResponse) => void;
  onOpenConfig?: () => void;
}

export const WeatherDetailPopover: React.FC<WeatherDetailPopoverProps> = ({
  open,
  anchorEl,
  data,
  activeCity,
  displayCity,
  isInstanceBound,
  unit,
  resolvedConfig,
  globalFormat24h = true,
  alerts,
  loading,
  onClose,
  onRefresh,
  onSetUnit,
  onBindCityToCard,
  onResetToGlobalCity,
  onWeatherFetched,
  onOpenConfig,
}) => {
  const [cityInput, setCityInput] = useState('');
  const [searchResults, setSearchResults] = useState<WeatherCityCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [cityError, setCityError] = useState<string | null>(null);

  const searchReqSeqRef = useRef(0);
  const hourlyStripRef = useRef<HTMLDivElement | null>(null);
  const hourlyCount = Array.isArray(data.hourly) ? Math.min(data.hourly.length, 12) : 0;

  const cfg: ResolvedWeatherConfig = resolvedConfig
    ? { ...resolvedConfig, unit }
    : { ...DEFAULT_RESOLVED_WEATHER_CONFIG, unit };

  // Convert vertical mouse wheel into horizontal scroll on the 24h strip,
  // seamlessly yielding back to vertical popover scrolling once reaching either edge.
  useEffect(() => {
    if (!open || hourlyCount === 0) return;
    const el = hourlyStripRef.current;
    if (!el) return;

    const handleHourlyWheel = (e: WheelEvent) => {
      const maxScrollLeft = el.scrollWidth - el.clientWidth;
      if (maxScrollLeft <= 1) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return;

      const atLeft = el.scrollLeft <= 0;
      const atRight = el.scrollLeft >= maxScrollLeft - 1;
      if ((e.deltaY < 0 && atLeft) || (e.deltaY > 0 && atRight)) {
        return;
      }

      const unitScale = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? el.clientWidth : 1;
      const delta = e.deltaY * unitScale;
      e.preventDefault();
      el.scrollLeft = Math.max(0, Math.min(maxScrollLeft, el.scrollLeft + delta));
    };

    el.addEventListener('wheel', handleHourlyWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleHourlyWheel);
  }, [open, hourlyCount]);

  useEffect(() => {
    if (!open) {
      setCityInput('');
      setSearchResults([]);
      setSearching(false);
      setCityError(null);
    }
  }, [open]);

  // Debounced live city candidate search
  useEffect(() => {
    if (!open) return;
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
  }, [cityInput, open]);

  const applyCandidate = (cand: WeatherCityCandidate) => {
    const coords: WeatherCoords = { lat: cand.lat, lon: cand.lon };
    onBindCityToCard(cand.name, coords);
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
            onWeatherFetched(direct);
            onBindCityToCard(direct.city, coords);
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
          const fetched = await widgetApi.getWeather({ lat, lon, refresh: true });
          const resolvedName = fetched.city?.trim() || '当前位置';
          const coords: WeatherCoords = { lat, lon };
          setCachedWeather(resolvedName, coords, fetched);
          onWeatherFetched(fetched);
          onBindCityToCard(resolvedName, coords, true);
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

  const isDay = resolveIsDaytime(data, cfg.dayNightAware);
  const { Icon: WeatherIcon, gradient } = getWeatherVisual(data.weatherCode, {
    isDay,
    visualTheme: 'dynamic',
  });
  const todayForecast = data.daily[0];
  const hasSearchQuery = cityInput.trim().length > 0;
  const fmtT = (c: number) => formatTemperature(c, unit, cfg.showDecimalTemp, false);
  const fmtUnitT = (c: number) => formatTemperature(c, unit, cfg.showDecimalTemp, true);
  const fmtForecastT = (c: number) => formatTemperature(c, unit, false, false);
  const sunriseStr = formatClockLabel(
    formatSunClock(todayForecast?.sunrise),
    cfg.timeFormat,
    globalFormat24h,
  );
  const sunsetStr = formatClockLabel(
    formatSunClock(todayForecast?.sunset),
    cfg.timeFormat,
    globalFormat24h,
  );
  const windDisplay = formatWindSpeed(data.windSpeed, cfg.windUnit);
  const windDirLabel = formatWindDirection(data.windDirection);
  const effectiveAlerts = alerts ?? evaluateWeatherAlerts(data, cfg);

  const uvMeta =
    typeof data.uvIndex === 'number' && Number.isFinite(data.uvIndex)
      ? getUvLevelMeta(data.uvIndex)
      : null;
  const aqiMeta =
    typeof data.aqi === 'number' && Number.isFinite(data.aqi)
      ? getAqiLevelMeta(data.aqi, data.aqiLabel)
      : null;

  const hasExtendedDetails =
    windDirLabel !== null ||
    (typeof data.pressure === 'number' && Number.isFinite(data.pressure)) ||
    (typeof data.visibility === 'number' && Number.isFinite(data.visibility)) ||
    (typeof data.precipitation === 'number' && Number.isFinite(data.precipitation));

  const titleCity = displayCity?.trim() || data.city;
  const showOriginalCityHint = Boolean(displayCity?.trim() && displayCity.trim() !== data.city);

  const hourlyList = Array.isArray(data.hourly) ? data.hourly.slice(0, 12) : [];
  const hourlyChart = (() => {
    if (hourlyList.length < 2) return null;
    const width = 340;
    const height = 56;
    const padX = 14;
    const padY = 12;
    const temps = hourlyList.map((h) => convertTemp(h.temperature, unit, cfg.showDecimalTemp));
    const minT = Math.min(...temps);
    const maxT = Math.max(...temps);
    const span = Math.max(1, maxT - minT);
    const points = temps.map((temp, idx) => {
      const x = padX + (idx / (temps.length - 1)) * (width - padX * 2);
      const y = height - padY - ((temp - minT) / span) * (height - padY * 2);
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), temp };
    });
    const polylinePoints = points.map((pt) => `${pt.x},${pt.y}`).join(' ');
    const areaPoints = `${points[0].x},${height} ${polylinePoints} ${points[points.length - 1].x},${height}`;
    return { width, height, points, polylinePoints, areaPoints };
  })();

  const dailyList = data.daily.slice(0, 5);
  const dailyGridClass = dailyList.length >= 5 ? 'grid-cols-5' : 'grid-cols-4';

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={440} maxHeight={620}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-1.5 text-sm font-semibold min-w-0">
          <MapPin className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="truncate">{titleCity} 天气详情</span>
          {showOriginalCityHint && (
            <span className="text-[11px] font-normal text-white/60 truncate">({data.city})</span>
          )}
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
                onClick={() => onSetUnit(u)}
                className={`px-1.5 py-0.5 rounded-md transition cursor-pointer ${
                  unit === u
                    ? 'bg-sky-500 text-white font-semibold'
                    : 'text-white/65 hover:text-white'
                }`}
              >
                °{u}
              </button>
            ))}
          </div>
          {onOpenConfig && (
            <button
              type="button"
              onClick={onOpenConfig}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
              title="打开天气小组件完整配置"
              aria-label="打开天气小组件完整配置"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer"
            title="强制刷新天气"
            aria-label="强制刷新天气"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mac-traffic-close ml-0.5"
            aria-label="关闭天气详情"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 p-4 space-y-3.5 overflow-y-auto overscroll-contain mac-scrollbar">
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
                    {fmtForecastT(todayForecast.tempMin)} ~ {fmtForecastT(todayForecast.tempMax)}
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
              {windDisplay}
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

          {/* Extended Meteorology Strip (Wind Direction / Pressure / Visibility / Precipitation) */}
          {hasExtendedDetails && (
            <div className="mt-2 pt-2 border-t border-white/10 grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] text-white/85">
              {windDirLabel && (
                <div className="flex items-center gap-1 rounded-lg bg-black/15 px-2 py-1">
                  <Compass className="w-3 h-3 text-sky-200 shrink-0" />
                  <span className="truncate">{windDirLabel}</span>
                </div>
              )}
              {typeof data.pressure === 'number' && Number.isFinite(data.pressure) && (
                <div className="flex items-center gap-1 rounded-lg bg-black/15 px-2 py-1 tabular-nums">
                  <Gauge className="w-3 h-3 text-sky-200 shrink-0" />
                  <span className="truncate">{Math.round(data.pressure)} hPa</span>
                </div>
              )}
              {typeof data.visibility === 'number' && Number.isFinite(data.visibility) && (
                <div className="flex items-center gap-1 rounded-lg bg-black/15 px-2 py-1 tabular-nums">
                  <Eye className="w-3 h-3 text-sky-200 shrink-0" />
                  <span className="truncate">
                    能见度{' '}
                    {data.visibility >= 10
                      ? Math.round(data.visibility)
                      : data.visibility.toFixed(1)}
                    km
                  </span>
                </div>
              )}
              {typeof data.precipitation === 'number' && Number.isFinite(data.precipitation) && (
                <div className="flex items-center gap-1 rounded-lg bg-black/15 px-2 py-1 tabular-nums">
                  <CloudRain className="w-3 h-3 text-sky-200 shrink-0" />
                  <span className="truncate">降水 {data.precipitation.toFixed(1)}mm</span>
                </div>
              )}
            </div>
          )}

          {/* UV, AQI & Active Weather Alert Badges */}
          {(uvMeta || aqiMeta || effectiveAlerts.length > 0) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {effectiveAlerts.map((alert) => (
                <WeatherAlertPill key={alert.key} alert={alert} />
              ))}
              {uvMeta && typeof data.uvIndex === 'number' && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${uvMeta.badgeClass}`}
                >
                  <Sun className="w-3 h-3" />
                  <span>
                    UV {Number.isInteger(data.uvIndex) ? data.uvIndex : data.uvIndex.toFixed(1)} ·{' '}
                    {uvMeta.label}
                  </span>
                </span>
              )}
              {aqiMeta && typeof data.aqi === 'number' && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${aqiMeta.badgeClass}`}
                >
                  <Wind className="w-3 h-3" />
                  <span>
                    AQI {Math.round(data.aqi)} · {aqiMeta.label}
                  </span>
                </span>
              )}
            </div>
          )}

          {/* 24-Hour Temperature Mini Trend Chart */}
          {hourlyList.length > 0 && (
            <div className="mt-3 rounded-xl bg-black/18 p-2.5 space-y-2">
              <div className="flex items-center justify-between text-[10px] text-white/80">
                <span>未来 24 小时温度趋势</span>
                <span className="text-white/60">含降水概率</span>
              </div>

              {hourlyChart && (
                <svg
                  viewBox={`0 0 ${hourlyChart.width} ${hourlyChart.height}`}
                  className="w-full h-12 overflow-visible"
                  role="img"
                  aria-label="未来 24 小时温度折线趋势"
                >
                  <title>未来 24 小时温度折线趋势</title>
                  <polygon points={hourlyChart.areaPoints} fill="rgba(255,255,255,0.14)" />
                  <polyline
                    points={hourlyChart.polylinePoints}
                    fill="none"
                    stroke="rgba(255,255,255,0.92)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {hourlyChart.points.map((pt, idx) => (
                    <circle
                      key={`${hourlyList[idx]?.time ?? idx}`}
                      cx={pt.x}
                      cy={pt.y}
                      r="2.4"
                      fill="#ffffff"
                    />
                  ))}
                </svg>
              )}

              <div
                ref={hourlyStripRef}
                data-weather-hourly-strip="1"
                className="flex items-center gap-1.5 overflow-x-auto mac-scrollbar pb-1"
              >
                {hourlyList.map((hour) => {
                  const HourIcon = getWeatherVisual(hour.weatherCode).Icon;
                  const precip =
                    typeof hour.precipProb === 'number' && Number.isFinite(hour.precipProb)
                      ? Math.round(hour.precipProb)
                      : null;
                  const hourClock =
                    formatClockLabel(
                      formatHourlyTimeLabel(hour.time),
                      cfg.timeFormat,
                      globalFormat24h,
                    ) ?? formatHourlyTimeLabel(hour.time);
                  return (
                    <div
                      key={hour.time}
                      className="shrink-0 min-w-[46px] flex flex-col items-center rounded-lg bg-white/10 px-1.5 py-1 gap-0.5"
                    >
                      <span className="text-[9px] text-white/75 tabular-nums whitespace-nowrap">
                        {hourClock}
                      </span>
                      <HourIcon className="w-3.5 h-3.5" />
                      <span className="text-[10px] font-semibold tabular-nums">
                        {fmtForecastT(hour.temperature)}
                      </span>
                      {precip !== null && (
                        <span className="inline-flex items-center gap-0.5 text-[9px] text-sky-200 tabular-nums">
                          <CloudRain className="w-2.5 h-2.5" />
                          {precip}%
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {dailyList.length > 0 && (
            <div className={`mt-3 grid ${dailyGridClass} gap-1.5`}>
              {dailyList.map((day, idx) => {
                const DayIcon = getWeatherVisual(day.weatherCode).Icon;
                const precip =
                  typeof day.precipProb === 'number' && Number.isFinite(day.precipProb)
                    ? Math.round(day.precipProb)
                    : null;
                return (
                  <div
                    key={day.date}
                    className="flex flex-col items-center rounded-xl bg-black/18 py-1.5 px-1 gap-0.5"
                    title={
                      typeof day.uvIndexMax === 'number'
                        ? `${day.conditionText} · 最高 UV ${day.uvIndexMax}`
                        : day.conditionText
                    }
                  >
                    <span className="text-[10px] text-white/85">
                      {formatDayLabel(day.date, idx)}
                    </span>
                    <DayIcon className="w-4 h-4 my-0.5" />
                    <span className="text-[10px] font-semibold tabular-nums">
                      {fmtForecastT(day.tempMax)}
                    </span>
                    <span className="text-[9px] text-white/70 tabular-nums">
                      {fmtForecastT(day.tempMin)}
                    </span>
                    {precip !== null && (
                      <span className="inline-flex items-center gap-0.5 text-[9px] text-sky-200 tabular-nums">
                        <Droplets className="w-2.5 h-2.5" />
                        {precip}%
                      </span>
                    )}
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
                  onClick={onResetToGlobalCity}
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

          <form
            onSubmit={(e) => void handleSubmitCitySearch(e)}
            className="flex items-center gap-2"
          >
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
};
