/**
 * WebDesk MV3 New Tab Early Preload Core (compiled to standalone zero-dependency IIFE `dist/preload.js`).
 * Starts reading lightweight boot keys from `chrome.storage.local` / `chrome.storage.session`
 * in `<head>` in parallel with module graph evaluation, synchronously primes first-paint theme
 * & verified tiny wallpaper poster to prevent black flash, and purges session-mode privacy caches
 * (localStorage prefixes, exact keys, and IndexedDB assets).
 */
import {
  buildAccountScopedStorageKey,
  chromeStorageLocalGetDetailed,
  chromeStorageSessionGetDetailed,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  getChromeGlobal,
  IDB_ASSETS_DB_NAME,
  normalizeExtensionAuthStorageMode,
  normalizeServerBaseUrl,
  SAFE_DATA_IMAGE_RE,
  SESSION_PRIVACY_EXACT_KEYS,
  SESSION_PRIVACY_PREFIXES,
  UPLOADS_BASE_PATH,
  WEB_STORAGE_KEYS,
  type WebDeskPreloadGlobal,
  type WebDeskPreloadPayload,
} from '@webdesk/shared';

export { IDB_ASSETS_DB_NAME, SESSION_PRIVACY_EXACT_KEYS, SESSION_PRIVACY_PREFIXES };

export const PRELOAD_LOCAL_KEYS = [
  EXTENSION_STORAGE_KEYS.SERVER_URL,
  EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
  EXTENSION_STORAGE_KEYS.LOCALE,
] as const;

export const PRELOAD_SESSION_KEYS = [EXTENSION_STORAGE_KEYS.AUTH_TOKEN] as const;
export const BOUND_USER_ID_KEY = WEB_STORAGE_KEYS.BOUND_USER_ID;

const MAX_TINY_POSTER_CHARS = 32_768;
const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\(\s*[\d.%+\-,\s/]+\s*\))$/;
const SAFE_CSS_GRADIENT_PREFIX_RE = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i;
const UNSAFE_CSS_VALUE_RE = /[;{}<>\\]|url\s*\(|expression\s*\(|@import|\/\*/i;

export type PreloadPayload = WebDeskPreloadPayload;

type PreloadGlobalScope = WebDeskPreloadGlobal;
type EarlyThemeMode = 'light' | 'dark' | 'sunset' | 'auto';

interface BootThemePalette {
  bg: string;
  fg: string;
}

const BOOT_THEME_PALETTES: Record<
  'light' | 'dark' | 'sunsetDay' | 'sunsetNight',
  BootThemePalette
> = {
  light: { bg: '#f1f5f9', fg: '#0f172a' },
  dark: { bg: '#0f172a', fg: '#f8fafc' },
  sunsetDay: { bg: '#faf3ea', fg: '#3b2416' },
  sunsetNight: { bg: '#1e1612', fg: '#f8fafc' },
};

function getWindowLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage security errors
  }
  return null;
}

function deleteAssetsIndexedDbBestEffort(): void {
  try {
    const idb = (
      globalThis as unknown as {
        indexedDB?: { deleteDatabase?: (name: string) => unknown };
      }
    ).indexedDB;
    if (idb && typeof idb.deleteDatabase === 'function') {
      idb.deleteDatabase(IDB_ASSETS_DB_NAME);
    }
  } catch {
    // Ignore IndexedDB access/privacy mode errors
  }
}

export function clearBoundUserAndSessionCaches(clearUserScopedCaches: boolean): void {
  try {
    const ls = getWindowLocalStorage();
    if (!ls) {
      if (clearUserScopedCaches) {
        deleteAssetsIndexedDbBestEffort();
      }
      return;
    }

    const boundUserId = typeof ls.getItem === 'function' ? ls.getItem(BOUND_USER_ID_KEY) : null;
    const hadBoundUser = typeof boundUserId === 'string' && boundUserId.trim().length > 0;
    ls.removeItem(BOUND_USER_ID_KEY);

    if (!clearUserScopedCaches) {
      // Even in persistent 'local' mode, once a previously bound user is logged out,
      // remove shared exact-key visual caches (e.g. tiny wallpaper poster) so the logged-out
      // user's wallpaper never leaks onto the guest boot screen.
      if (hadBoundUser) {
        for (const exactKey of SESSION_PRIVACY_EXACT_KEYS) {
          ls.removeItem(exactKey);
        }
      }
      return;
    }

    const keysToDelete = new Set<string>();
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (typeof key !== 'string') continue;
        for (const prefix of SESSION_PRIVACY_PREFIXES) {
          if (key.startsWith(prefix)) {
            keysToDelete.add(key);
            break;
          }
        }
      }
    } else if (hadBoundUser && boundUserId) {
      const cleanId = boundUserId.trim();
      for (const prefix of SESSION_PRIVACY_PREFIXES) {
        keysToDelete.add(`${prefix}${cleanId}`);
      }
    }

    for (const exactKey of SESSION_PRIVACY_EXACT_KEYS) {
      keysToDelete.add(exactKey);
    }

    for (const key of keysToDelete) {
      ls.removeItem(key);
    }

    deleteAssetsIndexedDbBestEffort();
  } catch {
    // Ignore storage quota or security errors
  }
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

function resolveEarlySunsetIsDark(ls: Storage | null, now: Date): boolean {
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

function sanitizeBootCssColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : null;
}

function sanitizeBootCssGradient(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!SAFE_CSS_GRADIENT_PREFIX_RE.test(trimmed)) return null;
  if (UNSAFE_CSS_VALUE_RE.test(trimmed)) return null;
  return trimmed;
}

function readVerifiedTinyPoster(ls: Storage | null, expectedWallpaperUrl: string): string | null {
  const targetUrl = expectedWallpaperUrl.trim();
  if (!ls || !targetUrl) return null;
  try {
    const raw = ls.getItem(WEB_STORAGE_KEYS.WP_TINY_POSTER);
    if (!raw?.startsWith('{')) return null;
    const parsed = JSON.parse(raw) as { url?: unknown; poster?: unknown };
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.url !== 'string' || parsed.url.trim() !== targetUrl) {
      return null;
    }
    const poster = typeof parsed.poster === 'string' ? parsed.poster.trim() : '';
    if (
      !poster ||
      poster.length > MAX_TINY_POSTER_CHARS ||
      !SAFE_DATA_IMAGE_RE.test(poster) ||
      /["'()\\\r\n<>]/.test(poster)
    ) {
      return null;
    }
    return poster;
  } catch {
    return null;
  }
}

function readVerifiedTinyPosterForWallpaper(
  ls: Storage | null,
  rawWallpaperValue: string,
): string | null {
  const trimmed = rawWallpaperValue.trim();
  if (!ls || !trimmed) return null;

  if (trimmed.startsWith(`${UPLOADS_BASE_PATH}/`) || trimmed.startsWith('/api/')) {
    let baseUrl: string = DEFAULT_OFFICIAL_SERVER_URL;
    try {
      const rawServer = ls.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      if (typeof rawServer === 'string' && rawServer.trim()) {
        baseUrl = normalizeServerBaseUrl(rawServer) || DEFAULT_OFFICIAL_SERVER_URL;
      }
    } catch {
      // Fall back to default official server URL
    }
    const matchedResolved = readVerifiedTinyPoster(ls, `${baseUrl}${trimmed}`);
    if (matchedResolved) {
      return matchedResolved;
    }
  }

  return readVerifiedTinyPoster(ls, trimmed);
}

function readEarlyBootConfig(
  ls: Storage | null,
  boundUserId: string | null,
): Record<string, unknown> | null {
  if (!ls) return null;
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed cached JSON
    }
  }
  return null;
}

export interface EarlyBootAppearanceResult {
  dataTheme: 'light' | 'dark' | 'sunset';
  isDark: boolean;
  bootBg: string;
  appliedGradient: boolean;
  appliedPoster: boolean;
  skippedPrivateUserCache: boolean;
}

/**
 * Synchronously prime `document.documentElement` theme class, `data-theme`, background color,
 * and strictly URL-verified safe tiny wallpaper poster before first paint to eliminate
 * black-screen flashes without leaking logged-out or session-mode user wallpapers.
 */
export function applyEarlyBootAppearance(options?: {
  allowBoundUser?: boolean;
  now?: Date;
}): EarlyBootAppearanceResult | null {
  if (typeof document === 'undefined' || !document.documentElement) {
    return null;
  }

  const root = document.documentElement;
  const ls = getWindowLocalStorage();
  const now = options?.now ?? new Date();
  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches);

  const storedMode = ls
    ? normalizeExtensionAuthStorageMode(ls.getItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE))
    : 'local';
  const rawBoundUserId = ls?.getItem(BOUND_USER_ID_KEY)?.trim() || null;

  // Fail-closed privacy guard: in 'session' mode with a previously bound user, do NOT read
  // user config or tiny poster until chrome.storage.session verifies an active token.
  const waitingSessionCheck =
    options?.allowBoundUser === undefined && storedMode === 'session' && Boolean(rawBoundUserId);

  let themeMode: EarlyThemeMode = 'auto';
  let customBootBg: string | null = null;
  let customBootBgImage: string | null = null;
  let safeTinyPoster: string | null = null;

  if (!waitingSessionCheck) {
    const activeBoundUserId = options?.allowBoundUser === false ? null : rawBoundUserId;
    const config = readEarlyBootConfig(ls, activeBoundUserId);
    const settings =
      config?.settings && typeof config.settings === 'object'
        ? (config.settings as Record<string, unknown>)
        : null;
    const layout =
      settings?.layout && typeof settings.layout === 'object'
        ? (settings.layout as Record<string, unknown>)
        : null;
    const rawTheme = layout?.theme;
    if (
      rawTheme === 'light' ||
      rawTheme === 'dark' ||
      rawTheme === 'sunset' ||
      rawTheme === 'auto'
    ) {
      themeMode = rawTheme;
    }

    const wallpaper =
      settings?.wallpaper && typeof settings.wallpaper === 'object'
        ? (settings.wallpaper as Record<string, unknown>)
        : null;
    const wpType = wallpaper?.type;
    const wpValue = typeof wallpaper?.value === 'string' ? wallpaper.value.trim() : '';
    if (wpType === 'solid') {
      customBootBg = sanitizeBootCssColor(wpValue);
    } else if (wpType === 'gradient') {
      customBootBgImage = sanitizeBootCssGradient(wpValue);
    } else if ((wpType === 'image' || wpType === 'bing') && wpValue) {
      safeTinyPoster = readVerifiedTinyPosterForWallpaper(ls, wpValue);
    }
  }

  let isDark: boolean;
  let dataTheme: 'light' | 'dark' | 'sunset';
  if (themeMode === 'sunset') {
    isDark = resolveEarlySunsetIsDark(ls, now);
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

  const palette =
    dataTheme === 'sunset'
      ? isDark
        ? BOOT_THEME_PALETTES.sunsetNight
        : BOOT_THEME_PALETTES.sunsetDay
      : isDark
        ? BOOT_THEME_PALETTES.dark
        : BOOT_THEME_PALETTES.light;
  const bootBg = customBootBg ?? palette.bg;

  try {
    root.classList?.toggle?.('dark', isDark);
    root.setAttribute?.('data-theme', dataTheme);
    if (root.style) {
      root.style.setProperty?.('--webdesk-boot-bg', bootBg);
      root.style.setProperty?.('--webdesk-boot-fg', palette.fg);
      if (customBootBgImage) {
        root.style.setProperty?.('--webdesk-boot-bg-image', customBootBgImage);
      } else {
        root.style.removeProperty?.('--webdesk-boot-bg-image');
      }
      if (safeTinyPoster) {
        root.style.setProperty?.('--webdesk-boot-poster', `url("${safeTinyPoster}")`);
      } else {
        root.style.removeProperty?.('--webdesk-boot-poster');
      }
    }
  } catch {
    // Ignore DOM styling errors in restricted test environments
  }

  return {
    dataTheme,
    isDark,
    bootBg,
    appliedGradient: Boolean(customBootBgImage),
    appliedPoster: Boolean(safeTinyPoster),
    skippedPrivateUserCache: waitingSessionCheck,
  };
}

function preHydrateLocalStorage(items: Record<string, unknown>): { serverUrlUpdated: boolean } {
  let serverUrlUpdated = false;
  try {
    const ls = getWindowLocalStorage();
    if (!ls) return { serverUrlUpdated };
    const prevUrl = ls.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
    const rawUrl = items[EXTENSION_STORAGE_KEYS.SERVER_URL];
    const normalizedUrl = typeof rawUrl === 'string' ? normalizeServerBaseUrl(rawUrl) : '';
    if (normalizedUrl) {
      if (prevUrl !== normalizedUrl) {
        serverUrlUpdated = true;
      }
      ls.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, normalizedUrl);
    }
    const mode = normalizeExtensionAuthStorageMode(items[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]);
    ls.setItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE, mode);
    // Never write plaintext JWT into localStorage; keep it solely in __WEBDESK_PRELOAD__ memory
    // for extensionBridge hydration and actively remove any legacy plaintext entry.
    ls.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore storage quota or security errors
  }
  return { serverUrlUpdated };
}

export function installWebDeskPreload(): Promise<PreloadPayload> {
  let cachedPayloadRef: PreloadPayload | null = null;

  const clearPreloadSensitiveRefs = (): void => {
    if (cachedPayloadRef && typeof cachedPayloadRef === 'object') {
      delete cachedPayloadRef[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
    }
    cachedPayloadRef = null;
  };

  const attachCleanupHelper = <T extends object>(target: T): T => {
    try {
      Object.defineProperty(target, 'clearSensitive', {
        value: clearPreloadSensitiveRefs,
        configurable: true,
        writable: true,
        enumerable: false,
      });
    } catch {
      // Ignore if non-extensible
    }
    return target;
  };

  const buildErrorPayload = (reason: string): PreloadPayload => {
    const payload: PreloadPayload = { __preloadError: true };
    if (reason.length > 0) {
      Object.defineProperty(payload, '__preloadErrorMessage', {
        value: reason,
        configurable: true,
        enumerable: false,
      });
    }
    return attachCleanupHelper(payload);
  };

  const startChromeStoragePreload = async (): Promise<PreloadPayload> => {
    const chromeApi = getChromeGlobal();
    const localArea = chromeApi?.storage?.local;
    const sessionArea = chromeApi?.storage?.session;
    if (!localArea || typeof localArea.get !== 'function') {
      return buildErrorPayload('chrome.storage.local unavailable');
    }

    const sessionReadable = Boolean(sessionArea && typeof sessionArea.get === 'function');
    const [localResult, sessionResult] = await Promise.all([
      chromeStorageLocalGetDetailed([...PRELOAD_LOCAL_KEYS]),
      sessionReadable
        ? chromeStorageSessionGetDetailed([...PRELOAD_SESSION_KEYS])
        : Promise.resolve({ data: {} as Record<string, unknown>, hasError: true }),
    ]);

    if (localResult.hasError) {
      return buildErrorPayload('chrome.storage.local.get failed');
    }

    const safeData: PreloadPayload = {
      [EXTENSION_STORAGE_KEYS.LOCALE]: undefined,
      ...localResult.data,
    };
    const storageMode = normalizeExtensionAuthStorageMode(
      safeData[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
    );
    safeData[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE] = storageMode;

    let hasActiveToken = false;
    let preloadSessionResolved = true;

    if (storageMode === 'session') {
      if (!sessionReadable || sessionResult.hasError) {
        delete safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
        hasActiveToken = false;
        preloadSessionResolved = false;
      } else {
        const rawSessionToken = sessionResult.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
        if (typeof rawSessionToken === 'string' && rawSessionToken.trim()) {
          safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN] = rawSessionToken.trim();
          hasActiveToken = true;
          preloadSessionResolved = true;
        } else {
          delete safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
          hasActiveToken = false;
          preloadSessionResolved = true;
        }
      }
    } else {
      const rawLocalToken = safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
      if (typeof rawLocalToken === 'string' && rawLocalToken.trim()) {
        safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN] = rawLocalToken.trim();
        hasActiveToken = true;
      } else {
        delete safeData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
        hasActiveToken = false;
      }
    }

    if (storageMode === 'session') {
      if (sessionReadable && !sessionResult.hasError && !hasActiveToken) {
        clearBoundUserAndSessionCaches(true);
      }
    } else if (!hasActiveToken) {
      clearBoundUserAndSessionCaches(false);
    }

    Object.defineProperty(safeData, '__preloadSessionResolved', {
      value: preloadSessionResolved,
      configurable: true,
      enumerable: false,
    });

    cachedPayloadRef = safeData;
    attachCleanupHelper(safeData);
    const { serverUrlUpdated } = preHydrateLocalStorage(safeData);

    // Refine first-paint appearance once authoritative storage mode & session status resolve.
    if (storageMode === 'session') {
      if (preloadSessionResolved) {
        applyEarlyBootAppearance({ allowBoundUser: hasActiveToken });
      }
    } else if (!hasActiveToken) {
      applyEarlyBootAppearance({ allowBoundUser: false });
    } else if (
      initialBoot?.skippedPrivateUserCache ||
      (serverUrlUpdated && !initialBoot?.appliedPoster)
    ) {
      applyEarlyBootAppearance({ allowBoundUser: true });
    }

    return safeData;
  };

  // Purge any historical plaintext JWT from localStorage immediately.
  try {
    getWindowLocalStorage()?.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore
  }

  // Synchronously prime first-paint theme & safe poster before any module evaluates.
  const initialBoot = applyEarlyBootAppearance();

  const preloadPromise = attachCleanupHelper(startChromeStoragePreload());
  const scope = globalThis as unknown as PreloadGlobalScope;
  scope.__WEBDESK_PRELOAD__ = preloadPromise;
  scope.__WEBDESK_CLEAR_PRELOAD__ = () => {
    clearPreloadSensitiveRefs();
    scope.__WEBDESK_PRELOAD__ = undefined;
  };

  return preloadPromise;
}
