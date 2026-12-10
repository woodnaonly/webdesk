import type React from 'react';
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
} from 'lucide-react';
import type {
  WeatherCityCandidate,
  WeatherClickAction,
  WeatherExternalProvider,
  WeatherForecastMode,
  WeatherMetricKey,
  WeatherResponse,
  WeatherTimeFormat,
  WeatherVisualTheme,
  WeatherWidgetConfig,
  WeatherWindUnit,
} from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { formatTempNumber, normalizeTempUnit, type TempUnit } from '../weatherCache';

export const POPULAR_CITIES: readonly WeatherCityCandidate[] = [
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

export const DEFAULT_WEATHER_METRICS: readonly WeatherMetricKey[] = [
  'feelsLike',
  'humidity',
  'wind',
  'aqi',
];

export const WEATHER_METRIC_OPTIONS: ReadonlyArray<{
  key: WeatherMetricKey;
  label: string;
  shortLabel: string;
}> = [
  { key: 'feelsLike', label: '体感温度', shortLabel: '体感' },
  { key: 'humidity', label: '相对湿度', shortLabel: '湿度' },
  { key: 'wind', label: '风速', shortLabel: '风速' },
  { key: 'windDirection', label: '风向', shortLabel: '风向' },
  { key: 'aqi', label: '空气质量 AQI', shortLabel: 'AQI' },
  { key: 'uv', label: '紫外线 UV', shortLabel: 'UV' },
  { key: 'sun', label: '日出日落', shortLabel: '日出落' },
  { key: 'pressure', label: '气压 (hPa)', shortLabel: '气压' },
  { key: 'visibility', label: '能见度', shortLabel: '能见度' },
  { key: 'precipitation', label: '当前降水', shortLabel: '降水' },
  { key: 'tempRange', label: '今日高低温', shortLabel: '温差' },
  { key: 'updatedAt', label: '更新时间', shortLabel: '更新' },
];

export const WEATHER_METRIC_PRESETS: Record<
  'compact' | 'standard' | 'full',
  { label: string; metrics: readonly WeatherMetricKey[] }
> = {
  compact: {
    label: '精简',
    metrics: ['humidity', 'wind'],
  },
  standard: {
    label: '标准',
    metrics: ['feelsLike', 'humidity', 'wind', 'aqi'],
  },
  full: {
    label: '完整',
    metrics: [
      'feelsLike',
      'humidity',
      'wind',
      'windDirection',
      'aqi',
      'uv',
      'sun',
      'pressure',
      'visibility',
      'precipitation',
    ],
  },
};

export const WEATHER_EXTERNAL_PROVIDER_OPTIONS: ReadonlyArray<{
  value: WeatherExternalProvider;
  label: string;
  description: string;
}> = [
  { value: 'bing', label: '必应天气', description: '国内外城市均按城市名精准直达' },
  { value: 'baidu', label: '百度天气', description: '按城市名直达百度天气卡片' },
  { value: 'cma', label: '中国气象局', description: '中国气象局官方天气频道' },
  { value: 'windy', label: 'Windy 雷达图', description: '按精确经纬度直达实时气象雷达' },
  { value: 'msn', label: 'MSN 天气', description: '微软天气中文门户' },
  { value: 'accuweather', label: 'AccuWeather', description: '按城市检索国际详尽预报' },
  { value: 'custom', label: '自定义链接模板', description: '支持 {city} / {lat} / {lon} 占位符' },
];

export function normalizeWeatherExternalProvider(raw: unknown): WeatherExternalProvider {
  if (
    raw === 'bing' ||
    raw === 'baidu' ||
    raw === 'cma' ||
    raw === 'windy' ||
    raw === 'msn' ||
    raw === 'accuweather' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'bing';
}

export function getWeatherExternalProviderLabel(provider: WeatherExternalProvider): string {
  return (
    WEATHER_EXTERNAL_PROVIDER_OPTIONS.find((opt) => opt.value === provider)?.label ?? '外部天气网站'
  );
}

export function isWeatherExternalTemplateValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const probe = trimmed
    .replace(/\{city\}/g, 'Shanghai')
    .replace(/\{lat\}/g, '31.23')
    .replace(/\{lon\}/g, '121.47');
  return Boolean(sanitizeHttpUrl(probe, false));
}

export interface ResolvedWeatherConfig {
  city: string;
  cityAlias: string;
  lat?: number;
  lon?: number;
  unit: TempUnit;
  windUnit: WeatherWindUnit;
  showDecimalTemp: boolean;
  timeFormat: WeatherTimeFormat;
  forecastMode: WeatherForecastMode;
  forecastDays: 3 | 4 | 5;
  showPrecipProb: boolean;
  metrics: WeatherMetricKey[];
  visualTheme: WeatherVisualTheme;
  dayNightAware: boolean;
  animatedEffects: boolean;
  showRefreshButton: boolean;
  refreshIntervalMinutes: 0 | 15 | 30 | 60;
  clickAction: WeatherClickAction;
  externalProvider: WeatherExternalProvider;
  externalUrl: string;
  alertEnabled: boolean;
  alertPrecipThreshold: number;
  alertAqiThreshold: number;
  alertHighTemp: number;
  alertLowTemp: number;
}

export const DEFAULT_RESOLVED_WEATHER_CONFIG: ResolvedWeatherConfig = {
  city: '',
  cityAlias: '',
  unit: 'C',
  windUnit: 'kmh',
  showDecimalTemp: false,
  timeFormat: 'auto',
  forecastMode: 'daily',
  forecastDays: 4,
  showPrecipProb: true,
  metrics: [...DEFAULT_WEATHER_METRICS],
  visualTheme: 'dynamic',
  dayNightAware: true,
  animatedEffects: true,
  showRefreshButton: true,
  refreshIntervalMinutes: 30,
  clickAction: 'popover',
  externalProvider: 'bing',
  externalUrl: '',
  alertEnabled: true,
  alertPrecipThreshold: 60,
  alertAqiThreshold: 100,
  alertHighTemp: 35,
  alertLowTemp: 0,
};

const VALID_METRIC_SET = new Set<WeatherMetricKey>(WEATHER_METRIC_OPTIONS.map((m) => m.key));

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function resolveWeatherConfig(
  raw?: WeatherWidgetConfig | Record<string, unknown>,
): ResolvedWeatherConfig {
  const cfg = (raw ?? {}) as Record<string, unknown>;
  const city = typeof cfg.city === 'string' ? cfg.city.trim() : '';
  const cityAlias = typeof cfg.cityAlias === 'string' ? cfg.cityAlias.trim().slice(0, 64) : '';
  const rawLat = typeof cfg.lat === 'number' && Number.isFinite(cfg.lat) ? cfg.lat : undefined;
  const rawLon = typeof cfg.lon === 'number' && Number.isFinite(cfg.lon) ? cfg.lon : undefined;
  const hasValidCoords =
    rawLat !== undefined &&
    rawLon !== undefined &&
    rawLat >= -90 &&
    rawLat <= 90 &&
    rawLon >= -180 &&
    rawLon <= 180;

  const unit = normalizeTempUnit(cfg.unit);
  const windUnit: WeatherWindUnit =
    cfg.windUnit === 'ms' || cfg.windUnit === 'mph' || cfg.windUnit === 'beaufort'
      ? cfg.windUnit
      : 'kmh';
  const showDecimalTemp = cfg.showDecimalTemp === true;
  const timeFormat: WeatherTimeFormat =
    cfg.timeFormat === '24h' || cfg.timeFormat === '12h' ? cfg.timeFormat : 'auto';

  let forecastMode: WeatherForecastMode;
  if (cfg.forecastMode === 'daily' || cfg.forecastMode === 'hourly' || cfg.forecastMode === 'off') {
    forecastMode = cfg.forecastMode;
  } else if (cfg.showForecast === false) {
    forecastMode = 'off';
  } else {
    forecastMode = 'daily';
  }

  const rawDays = Number(cfg.forecastDays);
  const forecastDays: 3 | 4 | 5 = rawDays === 3 || rawDays === 5 ? rawDays : 4;
  const showPrecipProb = cfg.showPrecipProb !== false;

  let metrics: WeatherMetricKey[];
  if (Array.isArray(cfg.metrics)) {
    const seen = new Set<WeatherMetricKey>();
    const list: WeatherMetricKey[] = [];
    for (const item of cfg.metrics) {
      if (
        typeof item === 'string' &&
        VALID_METRIC_SET.has(item as WeatherMetricKey) &&
        !seen.has(item as WeatherMetricKey)
      ) {
        seen.add(item as WeatherMetricKey);
        list.push(item as WeatherMetricKey);
      }
    }
    metrics = list;
  } else {
    metrics = [...DEFAULT_WEATHER_METRICS];
  }

  const visualTheme: WeatherVisualTheme =
    cfg.visualTheme === 'glass' || cfg.visualTheme === 'dark' ? cfg.visualTheme : 'dynamic';
  const dayNightAware = cfg.dayNightAware !== false;
  const animatedEffects = cfg.animatedEffects !== false;
  const showRefreshButton = cfg.showRefreshButton !== false;

  const rawInterval = Number(cfg.refreshIntervalMinutes);
  const refreshIntervalMinutes: 0 | 15 | 30 | 60 =
    rawInterval === 0 || rawInterval === 15 || rawInterval === 60 ? rawInterval : 30;

  const clickAction: WeatherClickAction =
    cfg.clickAction === 'refresh' || cfg.clickAction === 'external' || cfg.clickAction === 'none'
      ? cfg.clickAction
      : 'popover';

  const externalProvider = normalizeWeatherExternalProvider(cfg.externalProvider);
  const externalUrl = typeof cfg.externalUrl === 'string' ? cfg.externalUrl.trim() : '';

  const alertEnabled = cfg.alertEnabled !== false;
  const alertPrecipThreshold = clampNumber(cfg.alertPrecipThreshold, 10, 100, 60);
  const alertAqiThreshold = clampNumber(cfg.alertAqiThreshold, 50, 300, 100);
  const alertHighTemp = clampNumber(cfg.alertHighTemp, 20, 50, 35);
  const alertLowTemp = clampNumber(cfg.alertLowTemp, -30, 15, 0);

  return {
    city,
    cityAlias,
    ...(hasValidCoords ? { lat: rawLat, lon: rawLon } : {}),
    unit,
    windUnit,
    showDecimalTemp,
    timeFormat,
    forecastMode,
    forecastDays,
    showPrecipProb,
    metrics,
    visualTheme,
    dayNightAware,
    animatedEffects,
    showRefreshButton,
    refreshIntervalMinutes,
    clickAction,
    externalProvider,
    externalUrl,
    alertEnabled,
    alertPrecipThreshold,
    alertAqiThreshold,
    alertHighTemp,
    alertLowTemp,
  };
}

export type WeatherEffectKind = 'sun' | 'moon' | 'rain' | 'snow' | 'fog' | 'storm' | 'none';

export interface WeatherVisualMeta {
  Icon: React.ComponentType<{ className?: string }>;
  gradient: string;
  surfaceClass: string;
  effectKind: WeatherEffectKind;
}

export function resolveIsDaytime(data: WeatherResponse, dayNightAware: boolean): boolean {
  if (!dayNightAware) return true;
  if (typeof data.isDay === 'boolean') return data.isDay;

  const today = data.daily?.[0];
  const sunriseStr = formatSunClock(today?.sunrise);
  const sunsetStr = formatSunClock(today?.sunset);
  if (sunriseStr && sunsetStr) {
    const parseHm = (hm: string) => {
      const [h, m] = hm.split(':').map(Number);
      return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
    };
    const riseMin = parseHm(sunriseStr);
    const setMin = parseHm(sunsetStr);
    if (riseMin !== null && setMin !== null) {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      return nowMin >= riseMin && nowMin < setMin;
    }
  }
  const hour = new Date().getHours();
  return hour >= 6 && hour < 19;
}

export function getWeatherVisual(
  code: number,
  options?: { isDay?: boolean; visualTheme?: WeatherVisualTheme },
): WeatherVisualMeta {
  const isDay = options?.isDay !== false;
  const visualTheme = options?.visualTheme ?? 'dynamic';

  let Icon: React.ComponentType<{ className?: string }> = CloudSun;
  let gradient = 'from-sky-500/80 via-blue-600/78 to-indigo-700/82';
  let effectKind: WeatherEffectKind = 'none';

  if (code === 0) {
    if (isDay) {
      Icon = Sun;
      gradient = 'from-sky-400/82 via-blue-500/80 to-indigo-600/84';
      effectKind = 'sun';
    } else {
      Icon = Moon;
      gradient = 'from-indigo-950/92 via-slate-900/90 to-blue-950/92';
      effectKind = 'moon';
    }
  } else if (code <= 2) {
    if (isDay) {
      Icon = CloudSun;
      gradient = 'from-sky-500/80 via-blue-600/78 to-indigo-700/82';
      effectKind = 'sun';
    } else {
      Icon = CloudMoon;
      gradient = 'from-slate-900/90 via-indigo-950/88 to-slate-950/92';
      effectKind = 'moon';
    }
  } else if (code === 3) {
    Icon = Cloud;
    gradient = isDay
      ? 'from-slate-500/80 via-slate-600/78 to-slate-800/84'
      : 'from-slate-800/90 via-slate-900/90 to-slate-950/92';
    effectKind = 'none';
  } else if (code === 45 || code === 48) {
    Icon = CloudFog;
    gradient = isDay
      ? 'from-slate-400/78 via-slate-600/78 to-slate-700/84'
      : 'from-slate-700/88 via-slate-800/88 to-slate-950/92';
    effectKind = 'fog';
  } else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    Icon = CloudRain;
    gradient = isDay
      ? 'from-blue-600/82 via-indigo-700/80 to-slate-900/86'
      : 'from-slate-900/92 via-blue-950/90 to-slate-950/94';
    effectKind = 'rain';
  } else if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    Icon = CloudSnow;
    gradient = isDay
      ? 'from-cyan-500/78 via-sky-600/78 to-slate-700/82'
      : 'from-slate-800/90 via-sky-950/88 to-slate-950/92';
    effectKind = 'snow';
  } else if (code >= 95) {
    Icon = CloudLightning;
    gradient = 'from-indigo-700/88 via-purple-900/86 to-slate-950/92';
    effectKind = 'storm';
  }

  let surfaceClass: string;
  if (visualTheme === 'glass') {
    surfaceClass =
      'bg-slate-900/24 dark:bg-slate-950/38 backdrop-blur-md [text-shadow:0_1px_4px_rgba(0,0,0,0.4)]';
  } else if (visualTheme === 'dark') {
    surfaceClass = 'bg-gradient-to-br from-slate-900/92 via-slate-900/88 to-slate-950/95';
  } else {
    surfaceClass = `bg-gradient-to-br ${gradient}`;
  }

  return { Icon, gradient, surfaceClass, effectKind };
}

export function formatTemperature(
  celsius: number,
  unit: TempUnit,
  showDecimal = false,
  withUnit = false,
): string {
  const num = formatTempNumber(celsius, unit, showDecimal);
  return withUnit ? `${num}°${unit}` : `${num}°`;
}

export function getBeaufortScale(kmh: number): number {
  if (!Number.isFinite(kmh) || kmh < 1) return 0;
  const thresholds = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  for (let i = 0; i < thresholds.length; i += 1) {
    if (kmh < thresholds[i]) return i;
  }
  return 12;
}

export function formatWindSpeed(kmh: number, windUnit: WeatherWindUnit): string {
  const safe = Number.isFinite(kmh) ? Math.max(0, kmh) : 0;
  switch (windUnit) {
    case 'ms':
      return `${(safe / 3.6).toFixed(1)}m/s`;
    case 'mph':
      return `${Math.round(safe * 0.621371)}mph`;
    case 'beaufort':
      return `${getBeaufortScale(safe)}级`;
    default:
      return `${Math.round(safe)}km/h`;
  }
}

export function formatWindDirection(deg?: number): string | null {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return null;
  const normalized = ((deg % 360) + 360) % 360;
  const labels = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'];
  const idx = Math.round(normalized / 45) % 8;
  return labels[idx] ?? '北风';
}

export function formatDayLabel(dateStr: string, index: number): string {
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

export function formatSunClock(raw?: string): string | null {
  if (!raw) return null;
  const part = raw.includes('T') ? raw.split('T')[1] : raw;
  return part ? part.slice(0, 5) : null;
}

export function formatHourlyTimeLabel(raw: string): string {
  const part = raw.includes('T') ? raw.split('T')[1] : raw;
  return part ? part.slice(0, 5) : raw;
}

export function formatClockLabel(
  hhmm: string | null | undefined,
  timeFormat: WeatherTimeFormat,
  globalFormat24h: boolean,
): string | null {
  if (!hhmm) return null;
  const use24h = timeFormat === '24h' ? true : timeFormat === '12h' ? false : globalFormat24h;
  if (use24h) return hhmm;
  const [hRaw, mRaw] = hhmm.split(':');
  const h = Number(hRaw);
  if (!Number.isFinite(h)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mRaw ?? '00'} ${suffix}`;
}

export function formatUpdatedAtLabel(
  iso: string | undefined,
  timeFormat: WeatherTimeFormat,
  globalFormat24h: boolean,
): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const formatted = formatClockLabel(`${hh}:${mm}`, timeFormat, globalFormat24h);
  return formatted ? `${formatted} 更新` : null;
}

export interface WeatherIndexBadgeMeta {
  label: string;
  badgeClass: string;
}

export function getUvLevelMeta(uvIndex: number): WeatherIndexBadgeMeta {
  if (uvIndex <= 2) {
    return {
      label: '低',
      badgeClass: 'bg-emerald-500/25 text-emerald-100 border-emerald-300/35',
    };
  }
  if (uvIndex <= 5) {
    return {
      label: '中等',
      badgeClass: 'bg-amber-500/25 text-amber-100 border-amber-300/35',
    };
  }
  if (uvIndex <= 7) {
    return {
      label: '强',
      badgeClass: 'bg-orange-500/25 text-orange-100 border-orange-300/35',
    };
  }
  if (uvIndex <= 10) {
    return {
      label: '很强',
      badgeClass: 'bg-rose-500/25 text-rose-100 border-rose-300/35',
    };
  }
  return {
    label: '极强',
    badgeClass: 'bg-purple-500/30 text-purple-100 border-purple-300/40',
  };
}

export function getAqiLevelMeta(aqi: number, serverLabel?: string): WeatherIndexBadgeMeta {
  const trimmedLabel = serverLabel?.trim();
  if (aqi <= 50) {
    return {
      label: trimmedLabel || '优',
      badgeClass: 'bg-emerald-500/25 text-emerald-100 border-emerald-300/35',
    };
  }
  if (aqi <= 100) {
    return {
      label: trimmedLabel || '良',
      badgeClass: 'bg-amber-500/25 text-amber-100 border-amber-300/35',
    };
  }
  if (aqi <= 150) {
    return {
      label: trimmedLabel || '轻度污染',
      badgeClass: 'bg-orange-500/25 text-orange-100 border-orange-300/35',
    };
  }
  if (aqi <= 200) {
    return {
      label: trimmedLabel || '中度污染',
      badgeClass: 'bg-rose-500/25 text-rose-100 border-rose-300/35',
    };
  }
  return {
    label: trimmedLabel || '重度污染',
    badgeClass: 'bg-purple-500/30 text-purple-100 border-purple-300/40',
  };
}

export interface WeatherAlertBadge {
  key: string;
  label: string;
  severity: 'warn' | 'danger';
}

export function evaluateWeatherAlerts(
  data: WeatherResponse,
  config: ResolvedWeatherConfig,
): WeatherAlertBadge[] {
  if (!config.alertEnabled) return [];
  const alerts: WeatherAlertBadge[] = [];

  if (data.weatherCode >= 95) {
    alerts.push({ key: 'storm', label: '雷暴预警', severity: 'danger' });
  } else if (
    data.weatherCode === 65 ||
    data.weatherCode === 82 ||
    data.weatherCode === 66 ||
    data.weatherCode === 67 ||
    data.weatherCode === 56 ||
    data.weatherCode === 57
  ) {
    alerts.push({ key: 'heavy-rain', label: data.conditionText || '强降水', severity: 'danger' });
  } else if (data.weatherCode === 75 || data.weatherCode === 86) {
    alerts.push({ key: 'heavy-snow', label: '强降雪', severity: 'danger' });
  }

  const todayPrecip =
    typeof data.daily?.[0]?.precipProb === 'number' && Number.isFinite(data.daily[0].precipProb)
      ? data.daily[0].precipProb
      : 0;
  const nearHourlyPrecip = Array.isArray(data.hourly)
    ? Math.max(
        0,
        ...data.hourly
          .slice(0, 4)
          .map((h) =>
            typeof h.precipProb === 'number' && Number.isFinite(h.precipProb) ? h.precipProb : 0,
          ),
      )
    : 0;
  const peakPrecip = Math.max(todayPrecip, nearHourlyPrecip);
  if (peakPrecip >= config.alertPrecipThreshold) {
    alerts.push({
      key: 'precip',
      label: `降雨 ${Math.round(peakPrecip)}%`,
      severity: peakPrecip >= 80 ? 'danger' : 'warn',
    });
  }

  if (
    typeof data.aqi === 'number' &&
    Number.isFinite(data.aqi) &&
    data.aqi >= config.alertAqiThreshold
  ) {
    alerts.push({
      key: 'aqi',
      label: `空气 ${Math.round(data.aqi)}`,
      severity: data.aqi >= 150 ? 'danger' : 'warn',
    });
  }

  if (data.temperature >= config.alertHighTemp) {
    alerts.push({
      key: 'high-temp',
      label: `高温 ${formatTemperature(data.temperature, config.unit, false)}`,
      severity: 'danger',
    });
  } else if (data.temperature <= config.alertLowTemp) {
    alerts.push({
      key: 'low-temp',
      label: `低温 ${formatTemperature(data.temperature, config.unit, false)}`,
      severity: 'warn',
    });
  }

  return alerts;
}

export function buildExternalWeatherUrl(
  data: Pick<WeatherResponse, 'city' | 'lat' | 'lon'>,
  config: Pick<ResolvedWeatherConfig, 'externalProvider' | 'externalUrl'>,
): string | null {
  const cityName = (data.city || '北京').trim() || '北京';
  const latStr = Number.isFinite(data.lat) ? data.lat.toFixed(4) : '39.9042';
  const lonStr = Number.isFinite(data.lon) ? data.lon.toFixed(4) : '116.4074';
  const encodedCity = encodeURIComponent(cityName);
  const encodedCityWeatherQuery = encodeURIComponent(`${cityName}天气`);

  let rawUrl: string;
  switch (config.externalProvider) {
    case 'baidu':
      rawUrl = `https://www.baidu.com/s?wd=${encodedCityWeatherQuery}`;
      break;
    case 'windy':
      rawUrl = `https://www.windy.com/${latStr}/${lonStr}?${latStr},${lonStr},10`;
      break;
    case 'msn':
      rawUrl = 'https://www.msn.com/zh-cn/weather';
      break;
    case 'accuweather':
      rawUrl = `https://www.accuweather.com/zh/search-locations?query=${encodedCity}`;
      break;
    case 'cma':
      rawUrl = 'https://weather.cma.cn/';
      break;
    case 'custom':
      if (!config.externalUrl) return null;
      rawUrl = config.externalUrl
        .replace(/\{city\}/g, encodedCity)
        .replace(/\{lat\}/g, latStr)
        .replace(/\{lon\}/g, lonStr);
      break;
    default:
      rawUrl = `https://cn.bing.com/search?q=${encodedCityWeatherQuery}`;
      break;
  }

  const safe = sanitizeHttpUrl(rawUrl, false);
  return safe || null;
}

export function formatCandidateSubtext(cand: WeatherCityCandidate): string {
  const parts: string[] = [];
  if (cand.admin1 && cand.admin1 !== cand.name) {
    parts.push(cand.admin1);
  }
  if (cand.country && cand.country !== cand.name && cand.country !== cand.admin1) {
    parts.push(cand.country);
  }
  return parts.join(' · ');
}

export function matchLocalPopularCities(query: string): WeatherCityCandidate[] {
  const clean = query.trim().replace(/市$/, '').toLowerCase();
  if (!clean) return [];
  return POPULAR_CITIES.filter(
    (c) =>
      c.name.toLowerCase().includes(clean) || (c.admin1?.toLowerCase().includes(clean) ?? false),
  );
}
