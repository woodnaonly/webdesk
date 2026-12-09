import type React from 'react';
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun } from 'lucide-react';
import type { WeatherCityCandidate } from '@/types';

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

export function getWeatherVisual(code: number): {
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
