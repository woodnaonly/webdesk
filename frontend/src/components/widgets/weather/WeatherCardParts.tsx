import type React from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Clock,
  CloudRain,
  Compass,
  Droplets,
  Eye,
  Gauge,
  Sun,
  Sunrise,
  Thermometer,
  Wind,
} from 'lucide-react';
import type { WeatherMetricKey, WeatherResponse } from '@/types';
import { convertTemp } from '../weatherCache';
import {
  formatClockLabel,
  formatHourlyTimeLabel,
  formatSunClock,
  formatTemperature,
  formatUpdatedAtLabel,
  formatWindDirection,
  formatWindSpeed,
  getWeatherVisual,
  type ResolvedWeatherConfig,
  type WeatherAlertBadge,
  type WeatherEffectKind,
} from './weatherHelpers';

export interface RenderedWeatherMetric {
  key: WeatherMetricKey;
  icon: React.ComponentType<{ className?: string }>;
  text: string;
  compactText: string;
  isBadge?: boolean;
}

export function buildWeatherMetricItems(
  data: WeatherResponse,
  cfg: ResolvedWeatherConfig,
  globalFormat24h: boolean,
): RenderedWeatherMetric[] {
  const out: RenderedWeatherMetric[] = [];
  const today = data.daily?.[0];

  for (const key of cfg.metrics) {
    switch (key) {
      case 'feelsLike': {
        const val = formatTemperature(data.feelsLike, cfg.unit, cfg.showDecimalTemp);
        out.push({
          key,
          icon: Thermometer,
          text: `体感 ${val}`,
          compactText: `体感${val}`,
        });
        break;
      }
      case 'humidity':
        out.push({
          key,
          icon: Droplets,
          text: `${data.humidity}%`,
          compactText: `${data.humidity}%`,
        });
        break;
      case 'wind': {
        const val = formatWindSpeed(data.windSpeed, cfg.windUnit);
        out.push({
          key,
          icon: Wind,
          text: val,
          compactText: val,
        });
        break;
      }
      case 'windDirection': {
        const dir = formatWindDirection(data.windDirection);
        if (dir) {
          out.push({
            key,
            icon: Compass,
            text: dir,
            compactText: dir,
          });
        }
        break;
      }
      case 'aqi':
        if (typeof data.aqi === 'number' && Number.isFinite(data.aqi)) {
          const rounded = Math.round(data.aqi);
          out.push({
            key,
            icon: Gauge,
            text: `AQI ${rounded}${data.aqiLabel ? ` ${data.aqiLabel}` : ''}`,
            compactText: `AQI ${rounded}`,
            isBadge: true,
          });
        }
        break;
      case 'uv':
        if (typeof data.uvIndex === 'number' && Number.isFinite(data.uvIndex)) {
          const uvText = Number.isInteger(data.uvIndex)
            ? String(data.uvIndex)
            : data.uvIndex.toFixed(1);
          out.push({
            key,
            icon: Sun,
            text: `UV ${uvText}`,
            compactText: `UV ${uvText}`,
          });
        }
        break;
      case 'sun': {
        const rise = formatClockLabel(
          formatSunClock(today?.sunrise),
          cfg.timeFormat,
          globalFormat24h,
        );
        const set = formatClockLabel(
          formatSunClock(today?.sunset),
          cfg.timeFormat,
          globalFormat24h,
        );
        if (rise || set) {
          out.push({
            key,
            icon: Sunrise,
            text: `${rise ?? '--'} / ${set ?? '--'}`,
            compactText: rise ?? set ?? '--',
          });
        }
        break;
      }
      case 'pressure':
        if (typeof data.pressure === 'number' && Number.isFinite(data.pressure)) {
          const hpa = `${Math.round(data.pressure)}hPa`;
          out.push({
            key,
            icon: Gauge,
            text: hpa,
            compactText: hpa,
          });
        }
        break;
      case 'visibility':
        if (typeof data.visibility === 'number' && Number.isFinite(data.visibility)) {
          const vis =
            data.visibility >= 10
              ? `${Math.round(data.visibility)}km`
              : `${data.visibility.toFixed(1)}km`;
          out.push({
            key,
            icon: Eye,
            text: `能见度 ${vis}`,
            compactText: vis,
          });
        }
        break;
      case 'precipitation':
        if (typeof data.precipitation === 'number' && Number.isFinite(data.precipitation)) {
          const mm = `${data.precipitation.toFixed(1)}mm`;
          out.push({
            key,
            icon: CloudRain,
            text: `降水 ${mm}`,
            compactText: mm,
          });
        }
        break;
      case 'tempRange':
        if (today) {
          const range = `${formatTemperature(today.tempMin, cfg.unit, false)}~${formatTemperature(today.tempMax, cfg.unit, false)}`;
          out.push({
            key,
            icon: ArrowUpDown,
            text: range,
            compactText: range,
          });
        }
        break;
      case 'updatedAt': {
        const upd = formatUpdatedAtLabel(data.updatedAt, cfg.timeFormat, globalFormat24h);
        if (upd) {
          out.push({
            key,
            icon: Clock,
            text: upd,
            compactText: upd.replace(' 更新', ''),
          });
        }
        break;
      }
    }
  }

  return out;
}

export const WeatherAmbientLayer: React.FC<{
  enabled: boolean;
  kind: WeatherEffectKind;
}> = ({ enabled, kind }) => {
  if (!enabled || kind === 'none') return null;
  return <div aria-hidden="true" className={`weather-fx-layer weather-fx-${kind}`} />;
};

export const WeatherAlertPill: React.FC<{
  alert: WeatherAlertBadge;
  compact?: boolean;
}> = ({ alert, compact = false }) => (
  <span
    className={`inline-flex items-center gap-0.5 rounded-full border font-medium shrink-0 ${
      compact ? 'px-1 py-0 text-[8px] leading-tight' : 'px-1.5 py-0.5 text-[9px] leading-none'
    } ${
      alert.severity === 'danger'
        ? 'bg-rose-500/35 border-rose-300/45 text-rose-50'
        : 'bg-amber-500/35 border-amber-200/45 text-amber-50'
    }`}
    title={alert.label}
  >
    <AlertTriangle className={compact ? 'w-2 h-2' : 'w-2.5 h-2.5'} />
    <span className="truncate max-w-[68px]">{alert.label}</span>
  </span>
);

export const WeatherHourlyMiniPanel: React.FC<{
  data: WeatherResponse;
  cfg: ResolvedWeatherConfig;
  globalFormat24h: boolean;
  dense?: boolean;
}> = ({ data, cfg, globalFormat24h, dense = false }) => {
  const hourly = Array.isArray(data.hourly) ? data.hourly : [];
  if (hourly.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-[10px] text-white/65">
        暂无逐时预报数据
      </div>
    );
  }

  const slotCount = dense ? 4 : 5;
  const slots = hourly.slice(0, slotCount);
  const chartSource = hourly.slice(0, 8);

  const chart = (() => {
    if (dense || chartSource.length < 2) return null;
    const width = 180;
    const height = 30;
    const padX = 8;
    const padY = 5;
    const temps = chartSource.map((h) => convertTemp(h.temperature, cfg.unit, cfg.showDecimalTemp));
    const minT = Math.min(...temps);
    const maxT = Math.max(...temps);
    const span = Math.max(1, maxT - minT);
    const pts = temps.map((t, idx) => {
      const x = padX + (idx / (temps.length - 1)) * (width - padX * 2);
      const y = height - padY - ((t - minT) / span) * (height - padY * 2);
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
    });
    const polyline = pts.map((p) => `${p.x},${p.y}`).join(' ');
    const area = `${pts[0].x},${height} ${polyline} ${pts[pts.length - 1].x},${height}`;
    return { width, height, pts, polyline, area };
  })();

  if (dense) {
    return (
      <div className="grid grid-cols-4 gap-1 pt-1">
        {slots.map((hour) => {
          const HourIcon = getWeatherVisual(hour.weatherCode).Icon;
          const timeLabel =
            formatClockLabel(formatHourlyTimeLabel(hour.time), cfg.timeFormat, globalFormat24h) ??
            formatHourlyTimeLabel(hour.time);
          return (
            <div key={hour.time} className="flex flex-col items-center text-[8.5px]">
              <span className="text-white/75 tabular-nums truncate max-w-full">
                {timeLabel.replace(':00', 'h').replace(' ', '')}
              </span>
              <HourIcon className="w-3 h-3 my-0.5" />
              <span className="tabular-nums text-white/95 font-medium">
                {formatTemperature(hour.temperature, cfg.unit, false)}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col justify-between gap-1 min-h-0 mt-1">
      {chart && (
        <svg
          viewBox={`0 0 ${chart.width} ${chart.height}`}
          className="w-full h-7 overflow-visible shrink-0"
          role="img"
          aria-label="未来逐时温度趋势"
        >
          <title>未来逐时温度趋势</title>
          <polygon points={chart.area} fill="rgba(255,255,255,0.16)" />
          <polyline
            points={chart.polyline}
            fill="none"
            stroke="rgba(255,255,255,0.92)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {chart.pts.map((pt, idx) => (
            <circle
              key={`${chartSource[idx]?.time ?? idx}`}
              cx={pt.x}
              cy={pt.y}
              r="1.9"
              fill="#ffffff"
            />
          ))}
        </svg>
      )}
      <div className="grid grid-cols-5 gap-1 items-center">
        {slots.map((hour) => {
          const HourIcon = getWeatherVisual(hour.weatherCode).Icon;
          const timeLabel =
            formatClockLabel(formatHourlyTimeLabel(hour.time), cfg.timeFormat, globalFormat24h) ??
            formatHourlyTimeLabel(hour.time);
          const precip =
            cfg.showPrecipProb &&
            typeof hour.precipProb === 'number' &&
            Number.isFinite(hour.precipProb)
              ? Math.round(hour.precipProb)
              : null;
          return (
            <div
              key={hour.time}
              className="flex flex-col items-center justify-center rounded-lg bg-white/10 py-1 px-0.5 gap-0.5"
            >
              <span className="text-[8.5px] text-white/80 tabular-nums truncate max-w-full">
                {timeLabel.replace(' AM', 'a').replace(' PM', 'p')}
              </span>
              <HourIcon className="w-3.5 h-3.5" />
              <span className="text-[9.5px] font-medium tabular-nums">
                {formatTemperature(hour.temperature, cfg.unit, false)}
              </span>
              {precip !== null && (
                <span className="text-[8px] text-sky-200/90 tabular-nums">{precip}%</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
