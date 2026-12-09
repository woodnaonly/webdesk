/**
 * Lightweight WebDesk theme synchronization for Extension Popup & Options pages.
 * Reads the active WebDesk desktop theme (`light` | `dark` | `sunset` | `auto`) from
 * same-origin `localStorage` (respecting `session` privacy mode) and applies `data-theme`
 * + `.dark` on `document.documentElement`, reacting live to OS scheme and cross-tab updates.
 */
import { type ChromeApiLike, getChromeGlobal } from '@webdesk/shared/chrome';
import {
  buildAccountScopedStorageKey,
  EXTENSION_STORAGE_KEYS,
  normalizeExtensionAuthStorageMode,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared/contracts';
import { useEffect } from 'react';
import { readExtensionAuthTokenAndMode } from './extensionRuntime.ts';

export type ExtensionThemeMode = 'light' | 'dark' | 'sunset' | 'auto';

export interface ResolvedExtensionTheme {
  themeMode: ExtensionThemeMode;
  dataTheme: 'light' | 'dark' | 'sunset';
  isDark: boolean;
  waitingSessionCheck: boolean;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage security errors
  }
  return null;
}

function parseTimeMinutes(rawTime: unknown, fallbackMinutes: number): number {
  if (typeof rawTime !== 'string') return fallbackMinutes;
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

function resolveSunsetIsDark(ls: Storage | null, now: Date): boolean {
  const month = now.getMonth() + 1;
  let sunriseMin = 6 * 60 + 30;
  let sunsetMin = 18 * 60 + 30;
  if (month >= 5 && month <= 8) {
    sunriseMin = 5 * 60 + 45;
    sunsetMin = 19 * 60 + 15;
  } else if (month === 11 || month === 12 || month === 1 || month === 2) {
    sunriseMin = 6 * 60 + 50;
    sunsetMin = 17 * 60 + 45;
  }

  if (ls) {
    try {
      const raw = ls.getItem(WEB_STORAGE_KEYS.SUN_TIMES);
      if (raw) {
        const parsed = JSON.parse(raw) as { sunrise?: unknown; sunset?: unknown };
        if (parsed && typeof parsed === 'object') {
          sunriseMin = parseTimeMinutes(parsed.sunrise, sunriseMin);
          sunsetMin = parseTimeMinutes(parsed.sunset, sunsetMin);
        }
      }
    } catch {
      // Fall back to seasonal defaults
    }
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes < sunriseMin || nowMinutes >= sunsetMin;
}

function readStoredThemeMode(ls: Storage | null, boundUserId: string | null): ExtensionThemeMode {
  if (!ls) return 'auto';
  const candidateKeys: string[] = [];
  if (boundUserId) {
    candidateKeys.push(buildAccountScopedStorageKey(WEB_STORAGE_KEYS.GUEST_CONFIG, boundUserId));
    candidateKeys.push(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}${boundUserId}`);
  } else {
    candidateKeys.push(WEB_STORAGE_KEYS.GUEST_CONFIG);
  }

  for (const key of candidateKeys) {
    try {
      const raw = ls.getItem(key);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const settings = (parsed as { settings?: unknown }).settings;
      if (!settings || typeof settings !== 'object') continue;
      const layout = (settings as { layout?: unknown }).layout;
      if (!layout || typeof layout !== 'object') continue;
      const rawTheme = (layout as { theme?: unknown }).theme;
      if (
        rawTheme === 'light' ||
        rawTheme === 'dark' ||
        rawTheme === 'sunset' ||
        rawTheme === 'auto'
      ) {
        return rawTheme;
      }
    } catch {
      // Ignore malformed JSON
    }
  }
  return 'auto';
}

export function resolveExtensionDocumentTheme(options?: {
  allowBoundUser?: boolean;
  now?: Date;
}): ResolvedExtensionTheme {
  const ls = getSafeLocalStorage();
  const now = options?.now ?? new Date();
  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches);

  const storedMode = ls
    ? normalizeExtensionAuthStorageMode(ls.getItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE))
    : 'local';
  const rawBoundUserId = ls?.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID)?.trim() || null;

  const waitingSessionCheck =
    options?.allowBoundUser === undefined && storedMode === 'session' && Boolean(rawBoundUserId);

  let themeMode: ExtensionThemeMode = 'auto';
  if (!waitingSessionCheck) {
    const activeBoundUserId = options?.allowBoundUser === false ? null : rawBoundUserId;
    themeMode = readStoredThemeMode(ls, activeBoundUserId);
  }

  let isDark: boolean;
  let dataTheme: 'light' | 'dark' | 'sunset';
  if (themeMode === 'sunset') {
    isDark = resolveSunsetIsDark(ls, now);
    dataTheme = 'sunset';
  } else if (themeMode === 'dark') {
    isDark = true;
    dataTheme = 'dark';
  } else if (themeMode === 'light') {
    isDark = false;
    dataTheme = 'light';
  } else {
    isDark = prefersDark;
    dataTheme = isDark ? 'dark' : 'light';
  }

  return {
    themeMode,
    dataTheme,
    isDark,
    waitingSessionCheck,
  };
}

export function applyExtensionDocumentTheme(options?: {
  allowBoundUser?: boolean;
  now?: Date;
}): ResolvedExtensionTheme | null {
  if (typeof document === 'undefined' || !document.documentElement) {
    return null;
  }
  const resolved = resolveExtensionDocumentTheme(options);
  try {
    const root = document.documentElement;
    root.classList?.toggle?.('dark', resolved.isDark);
    root.setAttribute?.('data-theme', resolved.dataTheme);
  } catch {
    // Ignore DOM errors in restricted test environments
  }
  return resolved;
}

function isThemeRelevantStorageKey(key: string | null): boolean {
  if (key === null) return true;
  return (
    key === WEB_STORAGE_KEYS.GUEST_CONFIG ||
    key === WEB_STORAGE_KEYS.BOUND_USER_ID ||
    key === WEB_STORAGE_KEYS.SUN_TIMES ||
    key === EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE ||
    key.startsWith(WEB_STORAGE_KEYS.GUEST_CONFIG_USER_PREFIX) ||
    key.startsWith(WEB_STORAGE_KEYS.USER_CONFIG_PREFIX)
  );
}

export function useExtensionTheme(): void {
  useEffect(() => {
    let active = true;
    let verifiedAllowBoundUser: boolean | undefined;

    const refreshTheme = () => {
      const initial = applyExtensionDocumentTheme({ allowBoundUser: verifiedAllowBoundUser });
      if (initial?.waitingSessionCheck) {
        void readExtensionAuthTokenAndMode()
          .then((snapshot) => {
            if (!active) return;
            verifiedAllowBoundUser = snapshot.mode !== 'session' || Boolean(snapshot.token);
            applyExtensionDocumentTheme({ allowBoundUser: verifiedAllowBoundUser });
          })
          .catch(() => {});
      }
    };

    refreshTheme();

    const handleStorage = (e: StorageEvent) => {
      if (isThemeRelevantStorageKey(e.key)) {
        refreshTheme();
      }
    };

    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const handleMediaChange = () => {
      refreshTheme();
    };

    const api = getChromeGlobal<ChromeApiLike>();
    const handleChromeStorageChange = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local' && areaName !== 'session') return;
      if (
        EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in changes ||
        EXTENSION_STORAGE_KEYS.AUTH_TOKEN in changes
      ) {
        verifiedAllowBoundUser = undefined;
        refreshTheme();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', handleStorage);
    }
    media?.addEventListener?.('change', handleMediaChange);
    api?.storage?.onChanged?.addListener(handleChromeStorageChange);

    return () => {
      active = false;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', handleStorage);
      }
      media?.removeEventListener?.('change', handleMediaChange);
      api?.storage?.onChanged?.removeListener(handleChromeStorageChange);
    };
  }, []);
}
