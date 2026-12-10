import { WEB_STORAGE_KEYS } from '@webdesk/shared';
import type {
  ColorSettings,
  DockSettings,
  ThemeMode,
  UserSettings,
  WallpaperSettings,
} from '../types/index.ts';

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

interface ParsedRgbColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export function parseCssRgbColor(raw?: string | null): ParsedRgbColor | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      const a =
        hex.length === 4
          ? Math.round((Number.parseInt(hex[3] + hex[3], 16) / 255) * 100) / 100
          : undefined;
      return { r, g, b, a };
    }
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const a =
      hex.length === 8
        ? Math.round((Number.parseInt(hex.slice(6, 8), 16) / 255) * 100) / 100
        : undefined;
    return { r, g, b, a };
  }

  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
      trimmed,
    );
  if (rgbMatch) {
    const r = Math.min(255, Math.max(0, Number(rgbMatch[1])));
    const g = Math.min(255, Math.max(0, Number(rgbMatch[2])));
    const b = Math.min(255, Math.max(0, Number(rgbMatch[3])));
    let a: number | undefined;
    if (rgbMatch[4] !== undefined) {
      const rawAlpha = rgbMatch[4];
      const parsed = rawAlpha.endsWith('%')
        ? Number(rawAlpha.slice(0, -1)) / 100
        : Number(rawAlpha);
      if (Number.isFinite(parsed)) {
        a = Math.round(Math.min(1, Math.max(0, parsed)) * 100) / 100;
      }
    }
    return { r, g, b, a };
  }

  return null;
}

export function isDarkCssColor(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'black') return true;
  if (trimmed === 'white') return false;
  const rgb = parseCssRgbColor(trimmed);
  if (!rgb) return false;
  const luma = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luma < 0.55;
}

export function normalizeTextScalePercent(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 100;
  return Math.min(150, Math.max(75, Math.round(raw)));
}

export function resolveTextScaleFactor(raw?: number | null): number {
  return normalizeTextScalePercent(raw) / 100;
}

export interface ResolvedFolderBgCss {
  customFolderBg: string | null;
  customFolderBgOpacity: string | null;
}

export function resolveFolderBackgroundStyle(
  folderBgColor?: string,
  folderBgOpacity?: number,
): ResolvedFolderBgCss {
  const color = typeof folderBgColor === 'string' ? folderBgColor.trim() : '';
  const hasOpacity = typeof folderBgOpacity === 'number' && Number.isFinite(folderBgOpacity);
  const clampedOpacity = hasOpacity
    ? Math.round(Math.min(1, Math.max(0, folderBgOpacity)) * 100) / 100
    : undefined;

  if (!color) {
    return {
      customFolderBg: null,
      customFolderBgOpacity: clampedOpacity !== undefined ? String(clampedOpacity) : null,
    };
  }

  if (color.toLowerCase() === 'transparent') {
    return {
      customFolderBg: 'transparent',
      customFolderBgOpacity: null,
    };
  }

  const rgb = parseCssRgbColor(color);
  if (rgb) {
    const alpha = clampedOpacity !== undefined ? clampedOpacity : (rgb.a ?? 0.55);
    return {
      customFolderBg: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`,
      customFolderBgOpacity: null,
    };
  }

  if (/gradient\s*\(/i.test(color)) {
    return {
      customFolderBg: color,
      customFolderBgOpacity: null,
    };
  }

  if (clampedOpacity !== undefined) {
    return {
      customFolderBg: `color-mix(in srgb, ${color} ${Math.round(clampedOpacity * 100)}%, transparent)`,
      customFolderBgOpacity: null,
    };
  }

  return {
    customFolderBg: color,
    customFolderBgOpacity: null,
  };
}

export function applyColorAppearanceCssTokens(color?: ColorSettings): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  const style = root.style;
  const setProp = (name: string, value: string | null) => {
    if (!style) return;
    if (value !== null) {
      style.setProperty?.(name, value);
    } else {
      style.removeProperty?.(name);
    }
  };
  const setAttr = (name: string, enabled: boolean) => {
    if (enabled) {
      root.setAttribute?.(name, '1');
    } else {
      root.removeAttribute?.(name);
    }
  };

  // 1. Folder background color & opacity
  const { customFolderBg, customFolderBgOpacity } = resolveFolderBackgroundStyle(
    color?.folderBgColor,
    color?.folderBgOpacity,
  );
  setProp('--custom-folder-bg', customFolderBg);
  setProp('--custom-folder-bg-opacity', customFolderBgOpacity);

  // 2. Global desktop text color & adaptive label shadow
  const desktopTextColor = color?.textColor?.trim() || '';
  if (desktopTextColor) {
    const darkDesktopText = isDarkCssColor(desktopTextColor);
    setAttr('data-custom-desktop-text', true);
    setAttr('data-desktop-dark-text', darkDesktopText);
    setProp('--desktop-text-color', desktopTextColor);
    setProp(
      '--desktop-text-shadow',
      darkDesktopText ? '0 1px 2px rgba(255, 255, 255, 0.45)' : '0 1px 3px rgba(0, 0, 0, 0.52)',
    );
  } else {
    setAttr('data-custom-desktop-text', false);
    setAttr('data-desktop-dark-text', false);
    setProp('--desktop-text-color', null);
    setProp('--desktop-text-shadow', null);
  }

  // 3. Folder panel text color & adaptive shadow/chrome polarity
  const folderTextColor = color?.folderTextColor?.trim() || desktopTextColor;
  if (folderTextColor) {
    const darkFolderText = isDarkCssColor(folderTextColor);
    setProp('--folder-text-color', folderTextColor);
    setAttr('data-folder-dark-text', darkFolderText);
    setProp(
      '--folder-text-shadow',
      darkFolderText ? '0 1px 2px rgba(255, 255, 255, 0.45)' : '0 1px 3px rgba(0, 0, 0, 0.52)',
    );
  } else {
    setProp('--folder-text-color', null);
    setAttr('data-folder-dark-text', false);
    setProp('--folder-text-shadow', null);
  }

  // 4. Global text size scale
  const scalePercent = normalizeTextScalePercent(color?.textScale);
  if (scalePercent !== 100) {
    const ratio = (scalePercent / 100).toFixed(4).replace(/\.?0+$/, '');
    setAttr('data-text-scale', true);
    setProp('--text-scale', ratio);
  } else {
    setAttr('data-text-scale', false);
    setProp('--text-scale', null);
  }

  // 5. Search bar text color override
  const searchTextColor = color?.searchTextColor?.trim() || '';
  if (searchTextColor) {
    setProp('--search-text-primary', searchTextColor);
    setProp('--search-text-secondary', `color-mix(in srgb, ${searchTextColor} 78%, transparent)`);
    setProp('--search-text-muted', `color-mix(in srgb, ${searchTextColor} 58%, transparent)`);
  } else {
    setProp('--search-text-primary', null);
    setProp('--search-text-secondary', null);
    setProp('--search-text-muted', null);
  }

  // 6. Interface / modal / settings text color override
  const uiTextColor = color?.uiTextColor?.trim() || '';
  if (uiTextColor) {
    setProp('--mac-text-primary', uiTextColor);
    setProp('--mac-text-secondary', `color-mix(in srgb, ${uiTextColor} 72%, transparent)`);
  } else {
    setProp('--mac-text-primary', null);
    setProp('--mac-text-secondary', null);
  }
}
