import { widgetApi } from '@/api/endpoints';
import type { WeatherCoords, WeatherResponse } from '@/types';

export const SUN_TIMES_STORAGE_KEY = 'webdesk_sun_times_v1';

export interface CachedSunTimes {
  sunrise: string;
  sunset: string;
  date: string;
  city: string;
  updatedAt: number;
}

const WEATHER_MEM_CACHE = new Map<string, { data: WeatherResponse; fetchedAt: number }>();
const IN_FLIGHT_REQUESTS = new Map<string, Promise<WeatherResponse>>();
export const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;

export function makeWeatherCacheKey(city: string, coords?: WeatherCoords): string {
  const cleanCity = city.trim().toLowerCase();
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lon)) {
    return `${cleanCity}|${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}`;
  }
  return cleanCity;
}

export function getCachedWeather(city: string, coords?: WeatherCoords): WeatherResponse | null {
  const entry = WEATHER_MEM_CACHE.get(makeWeatherCacheKey(city, coords));
  return entry ? entry.data : null;
}

export function setCachedWeather(
  city: string,
  coords: WeatherCoords | undefined,
  data: WeatherResponse,
): void {
  if (!data.isFallback) {
    WEATHER_MEM_CACHE.set(makeWeatherCacheKey(city, coords), {
      data,
      fetchedAt: Date.now(),
    });
    persistSunTimesFromWeather(data);
  }
}

export function persistSunTimesFromWeather(data: WeatherResponse): void {
  if (typeof window === 'undefined') return;
  const today = data.daily?.[0];
  if (!today?.sunrise && !today?.sunset) return;
  try {
    const payload: CachedSunTimes = {
      sunrise: today.sunrise || '06:30',
      sunset: today.sunset || '18:30',
      date: today.date,
      city: data.city,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(SUN_TIMES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore localStorage quota/privacy errors
  }
}

export function createFallbackWeather(city: string, coords?: WeatherCoords): WeatherResponse {
  const today = new Date();
  const makeDate = (offset: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  return {
    city: city || '北京',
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
      {
        date: makeDate(0),
        tempMax: 25,
        tempMin: 15,
        weatherCode: 1,
        conditionText: '晴间多云',
        sunrise: '06:30',
        sunset: '18:30',
      },
      {
        date: makeDate(1),
        tempMax: 26,
        tempMin: 16,
        weatherCode: 0,
        conditionText: '晴朗',
        sunrise: '06:30',
        sunset: '18:30',
      },
      {
        date: makeDate(2),
        tempMax: 23,
        tempMin: 14,
        weatherCode: 3,
        conditionText: '多云',
      },
      {
        date: makeDate(3),
        tempMax: 21,
        tempMin: 13,
        weatherCode: 61,
        conditionText: '小雨',
      },
    ],
    updatedAt: new Date().toISOString(),
    isFallback: true,
  };
}

/**
 * Shared weather fetcher with request deduplication so ClockWidget & WeatherWidget
 * on the same city never send duplicate HTTP requests.
 */
export async function fetchSharedWeather(
  city: string,
  coords?: WeatherCoords,
  force = false,
): Promise<WeatherResponse> {
  const cacheKey = makeWeatherCacheKey(city, coords);
  const cached = WEATHER_MEM_CACHE.get(cacheKey);
  if (!force && cached && Date.now() - cached.fetchedAt < WEATHER_CACHE_TTL_MS) {
    return cached.data;
  }

  if (!force) {
    const inFlight = IN_FLIGHT_REQUESTS.get(cacheKey);
    if (inFlight) return inFlight;
  }

  const reqPromise = widgetApi
    .getWeather({
      city,
      lat: coords?.lat,
      lon: coords?.lon,
      refresh: force,
    })
    .then((data) => {
      setCachedWeather(city, coords, data);
      return data;
    })
    .finally(() => {
      IN_FLIGHT_REQUESTS.delete(cacheKey);
    });

  IN_FLIGHT_REQUESTS.set(cacheKey, reqPromise);
  return reqPromise;
}

export type TempUnit = 'C' | 'F';

export function normalizeTempUnit(raw: unknown): TempUnit {
  if (typeof raw === 'string' && raw.trim().toUpperCase() === 'F') {
    return 'F';
  }
  return 'C';
}

export function convertTemp(celsius: number, unit: TempUnit): number {
  if (unit === 'F') {
    return Math.round((celsius * 9) / 5 + 32);
  }
  return Math.round(celsius);
}

/**
 * Parse an ISO datetime (`2026-12-08T17:18`) or `HH:MM` string into minutes since midnight.
 */
export function parseTimeMinutes(rawTime?: string | null, fallbackMinutes = 18 * 60 + 30): number {
  if (!rawTime || typeof rawTime !== 'string') return fallbackMinutes;
  const trimmed = rawTime.trim();
  const timePart = trimmed.includes('T') ? trimmed.split('T')[1] : trimmed;
  const match = /^(\d{1,2}):(\d{2})/.exec(timePart ?? '');
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}
