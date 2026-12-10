import { widgetApi } from '@/api/endpoints';
import type { WeatherCoords, WeatherResponse } from '@/types';
import { SUN_TIMES_STORAGE_KEY, parseTimeMinutes, type CachedSunTimes } from '@/utils/themeTokens';

export { SUN_TIMES_STORAGE_KEY, parseTimeMinutes, type CachedSunTimes };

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

export function getCachedWeatherFetchedAt(city: string, coords?: WeatherCoords): number | null {
  const entry = WEATHER_MEM_CACHE.get(makeWeatherCacheKey(city, coords));
  return entry ? entry.fetchedAt : null;
}

export interface WeatherCacheWriteOptions {
  /** Whether to update localStorage global sunrise/sunset cache (used by `sunset` theme). Defaults to true. */
  persistSunTimes?: boolean;
}

export function setCachedWeather(
  city: string,
  coords: WeatherCoords | undefined,
  data: WeatherResponse,
  options?: WeatherCacheWriteOptions,
): void {
  if (!data.isFallback) {
    WEATHER_MEM_CACHE.set(makeWeatherCacheKey(city, coords), {
      data,
      fetchedAt: Date.now(),
    });
    if (options?.persistSunTimes !== false) {
      persistSunTimesFromWeather(data);
    }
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
  const makeHourIso = (offsetHours: number) => {
    const d = new Date(today.getTime() + offsetHours * 3_600_000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    return `${y}-${m}-${day}T${hh}:00`;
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
    windDirection: 135,
    pressure: 1013.2,
    visibility: 18.0,
    precipitation: 0,
    isDay: true,
    weatherCode: 1,
    conditionText: '晴间多云',
    icon: 'partly-cloudy',
    uvIndex: 4,
    aqi: 42,
    aqiLabel: '优',
    hourly: [
      { time: makeHourIso(0), temperature: 22, weatherCode: 1, precipProb: 10 },
      { time: makeHourIso(2), temperature: 24, weatherCode: 0, precipProb: 5 },
      { time: makeHourIso(4), temperature: 25, weatherCode: 1, precipProb: 10 },
      { time: makeHourIso(6), temperature: 23, weatherCode: 2, precipProb: 15 },
      { time: makeHourIso(8), temperature: 19, weatherCode: 2, precipProb: 20 },
      { time: makeHourIso(10), temperature: 17, weatherCode: 3, precipProb: 20 },
      { time: makeHourIso(12), temperature: 16, weatherCode: 1, precipProb: 10 },
      { time: makeHourIso(14), temperature: 18, weatherCode: 0, precipProb: 5 },
    ],
    daily: [
      {
        date: makeDate(0),
        tempMax: 25,
        tempMin: 15,
        weatherCode: 1,
        conditionText: '晴间多云',
        sunrise: '06:30',
        sunset: '18:30',
        precipProb: 15,
        uvIndexMax: 6,
      },
      {
        date: makeDate(1),
        tempMax: 26,
        tempMin: 16,
        weatherCode: 0,
        conditionText: '晴朗',
        sunrise: '06:30',
        sunset: '18:30',
        precipProb: 5,
        uvIndexMax: 7,
      },
      {
        date: makeDate(2),
        tempMax: 23,
        tempMin: 14,
        weatherCode: 3,
        conditionText: '多云',
        precipProb: 30,
        uvIndexMax: 4,
      },
      {
        date: makeDate(3),
        tempMax: 21,
        tempMin: 13,
        weatherCode: 61,
        conditionText: '小雨',
        precipProb: 75,
        uvIndexMax: 2,
      },
      {
        date: makeDate(4),
        tempMax: 24,
        tempMin: 15,
        weatherCode: 2,
        conditionText: '多云',
        precipProb: 20,
        uvIndexMax: 5,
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
  options?: WeatherCacheWriteOptions,
): Promise<WeatherResponse> {
  const persistSunTimes = options?.persistSunTimes !== false;
  const cacheKey = makeWeatherCacheKey(city, coords);
  const cached = WEATHER_MEM_CACHE.get(cacheKey);
  if (!force && cached && Date.now() - cached.fetchedAt < WEATHER_CACHE_TTL_MS) {
    if (persistSunTimes) {
      persistSunTimesFromWeather(cached.data);
    }
    return cached.data;
  }

  if (!force) {
    const inFlight = IN_FLIGHT_REQUESTS.get(cacheKey);
    if (inFlight) {
      return persistSunTimes
        ? inFlight.then((data) => {
            if (!data.isFallback) persistSunTimesFromWeather(data);
            return data;
          })
        : inFlight;
    }
  }

  const reqPromise = widgetApi
    .getWeather({
      city,
      lat: coords?.lat,
      lon: coords?.lon,
      refresh: force,
    })
    .then((data) => {
      setCachedWeather(city, coords, data, { persistSunTimes });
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

export function convertTemp(celsius: number, unit: TempUnit, showDecimal = false): number {
  const raw = unit === 'F' ? (celsius * 9) / 5 + 32 : celsius;
  if (showDecimal) {
    return Math.round(raw * 10) / 10;
  }
  return Math.round(raw);
}

export function formatTempNumber(celsius: number, unit: TempUnit, showDecimal = false): string {
  const val = convertTemp(celsius, unit, showDecimal);
  return showDecimal ? val.toFixed(1) : String(Math.round(val));
}
