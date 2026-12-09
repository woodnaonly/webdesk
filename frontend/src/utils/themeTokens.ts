import { WEB_STORAGE_KEYS } from '@webdesk/shared';
import type { DockSettings, ThemeMode, UserSettings, WallpaperSettings } from '../types/index.ts';

export const SUN_TIMES_STORAGE_KEY = WEB_STORAGE_KEYS.SUN_TIMES;

export interface CachedSunTimes {
  sunrise: string;
  sunset: string;
  date: string;
  city: string;
  updatedAt: number;
}

export interface DomThemeTokenInput {
  wallpaper: Pick<WallpaperSettings, 'blur' | 'maskOpacity'>;
  dock: Pick<DockSettings, 'visible' | 'autoHide' | 'iconSize'>;
  layout: Pick<UserSettings['layout'], 'theme'>;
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

/**
 * Seasonal local sunrise/sunset fallback (in minutes since midnight) when offline or no cached weather exists,
 * refined seamlessly by real astronomical `sunrise`/`sunset` in `localStorage['webdesk_sun_times_v1']`.
 */
export function getSeasonalSunWindowMinutes(date: Date): { sunriseMin: number; sunsetMin: number } {
  const month = date.getMonth() + 1;
  if (month >= 5 && month <= 8) {
    // Summer: ~05:45 - 19:15
    return { sunriseMin: 5 * 60 + 45, sunsetMin: 19 * 60 + 15 };
  }
  if (month === 11 || month === 12 || month === 1 || month === 2) {
    // Winter: ~06:50 - 17:45
    return { sunriseMin: 6 * 60 + 50, sunsetMin: 17 * 60 + 45 };
  }
  // Spring / Autumn: 06:30 - 18:30
  return { sunriseMin: 6 * 60 + 30, sunsetMin: 18 * 60 + 30 };
}

export function resolveSunsetIsDark(now = new Date()): boolean {
  const seasonal = getSeasonalSunWindowMinutes(now);
  let sunriseMin = seasonal.sunriseMin;
  let sunsetMin = seasonal.sunsetMin;

  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(SUN_TIMES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CachedSunTimes>;
        if (parsed.sunrise) {
          sunriseMin = parseTimeMinutes(parsed.sunrise, seasonal.sunriseMin);
        }
        if (parsed.sunset) {
          sunsetMin = parseTimeMinutes(parsed.sunset, seasonal.sunsetMin);
        }
      }
    } catch {
      // Fall back to seasonal sun window
    }
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes < sunriseMin || nowMinutes >= sunsetMin;
}

export function computeDotsBottomOffset(
  dock: Pick<DockSettings, 'visible' | 'autoHide' | 'iconSize'>,
): number {
  return dock.visible && !dock.autoHide ? dock.iconSize + 36 : 24;
}

export function resolveIsDarkTheme(
  theme: ThemeMode,
  systemPrefersDark = false,
  now = new Date(),
): boolean {
  if (theme === 'sunset') {
    return resolveSunsetIsDark(now);
  }
  return theme === 'dark' || (theme === 'auto' && systemPrefersDark);
}

export interface ResolvedDomThemeAttributes {
  isDark: boolean;
  dataTheme: 'light' | 'dark' | 'sunset';
}

export const THEME_META_COLORS = {
  light: '#f1f5f9',
  dark: '#0f172a',
  sunsetDay: '#faf3ea',
  sunsetNight: '#1e1612',
} as const;

export function resolveThemeMetaColor(
  dataTheme: 'light' | 'dark' | 'sunset',
  isDark: boolean,
): string {
  if (dataTheme === 'sunset') {
    return isDark ? THEME_META_COLORS.sunsetNight : THEME_META_COLORS.sunsetDay;
  }
  return isDark ? THEME_META_COLORS.dark : THEME_META_COLORS.light;
}

export function applyThemeColorMeta(color: string): void {
  if (typeof document === 'undefined') return;
  const existing =
    typeof document.querySelector === 'function'
      ? document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      : null;
  if (existing && typeof existing.setAttribute === 'function') {
    existing.setAttribute('content', color);
    return;
  }
  if (
    document.head &&
    typeof document.createElement === 'function' &&
    typeof document.head.appendChild === 'function'
  ) {
    const meta = document.createElement('meta');
    if (meta && typeof meta.setAttribute === 'function') {
      meta.setAttribute('name', 'theme-color');
      meta.setAttribute('content', color);
      document.head.appendChild(meta);
    }
  }
}

export function resolveDomThemeAttributes(
  theme: ThemeMode,
  systemPrefersDark = false,
  now = new Date(),
): ResolvedDomThemeAttributes {
  const isDark = resolveIsDarkTheme(theme, systemPrefersDark, now);
  const dataTheme = theme === 'sunset' ? 'sunset' : isDark ? 'dark' : 'light';
  return { isDark, dataTheme };
}

export function applyWallpaperCssTokens(
  wallpaper: Pick<WallpaperSettings, 'blur' | 'maskOpacity'>,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--bg-filter', `${wallpaper.blur}px`);
  root.style.setProperty('--bg-mask', String(wallpaper.maskOpacity));
}

export function applyDomThemeTokens(input: DomThemeTokenInput, now = new Date()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  applyWallpaperCssTokens(input.wallpaper);
  root.style.setProperty('--dots-bottom', `${computeDotsBottomOffset(input.dock)}px`);

  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const { isDark, dataTheme } = resolveDomThemeAttributes(input.layout.theme, prefersDark, now);

  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', dataTheme);
  if (root.style) {
    root.style.colorScheme = isDark ? 'dark' : 'light';
  }
  applyThemeColorMeta(resolveThemeMetaColor(dataTheme, isDark));
}

export function subscribeSystemColorScheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
