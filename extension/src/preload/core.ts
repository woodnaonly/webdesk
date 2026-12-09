/**
 * WebDesk MV3 New Tab Early Preload Core (compiled to standalone zero-dependency IIFE `dist/preload.js`).
 * Starts reading lightweight boot keys from `chrome.storage.local` / `chrome.storage.session`
 * in `<head>` in parallel with module graph evaluation; pending bookmark items
 * (`webdesk_pending_add:*`) are drained asynchronously under a cross-tab Web Lock by
 * `consumePendingExtensionAdds`.
 */
import {
  chromeStorageLocalGetDetailed,
  chromeStorageSessionGetDetailed,
  EXTENSION_STORAGE_KEYS,
  getChromeGlobal,
  normalizeExtensionAuthStorageMode,
  normalizeServerBaseUrl,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';

export const PRELOAD_LOCAL_KEYS = [
  EXTENSION_STORAGE_KEYS.SERVER_URL,
  EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
] as const;

export const PRELOAD_SESSION_KEYS = [EXTENSION_STORAGE_KEYS.AUTH_TOKEN] as const;
export const BOUND_USER_ID_KEY = WEB_STORAGE_KEYS.BOUND_USER_ID;
export const SESSION_PRIVACY_PREFIXES = [
  WEB_STORAGE_KEYS.USER_CONFIG_PREFIX,
  WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX,
  WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX,
] as const;

export interface PreloadPayload extends Record<string, unknown> {
  __preloadError?: boolean;
  __preloadErrorMessage?: string;
  __preloadSessionResolved?: boolean;
  clearSensitive?: () => void;
}

interface PreloadGlobalScope {
  __WEBDESK_PRELOAD__?: Promise<PreloadPayload>;
  __WEBDESK_CLEAR_PRELOAD__?: () => void;
}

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

function clearBoundUserAndSessionCaches(clearUserScopedCaches: boolean): void {
  try {
    const ls = getWindowLocalStorage();
    if (!ls) return;
    const boundUserId = typeof ls.getItem === 'function' ? ls.getItem(BOUND_USER_ID_KEY) : null;
    ls.removeItem(BOUND_USER_ID_KEY);
    if (!clearUserScopedCaches) return;

    const keysToDelete: string[] = [];
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (typeof key !== 'string') continue;
        for (const prefix of SESSION_PRIVACY_PREFIXES) {
          if (key.startsWith(prefix)) {
            keysToDelete.push(key);
            break;
          }
        }
      }
    } else if (typeof boundUserId === 'string' && boundUserId.trim()) {
      const cleanId = boundUserId.trim();
      for (const prefix of SESSION_PRIVACY_PREFIXES) {
        keysToDelete.push(`${prefix}${cleanId}`);
      }
    }

    for (const key of keysToDelete) {
      ls.removeItem(key);
    }
  } catch {
    // Ignore storage quota or security errors
  }
}

function preHydrateLocalStorage(items: Record<string, unknown>): void {
  try {
    const ls = getWindowLocalStorage();
    if (!ls) return;
    const rawUrl = items[EXTENSION_STORAGE_KEYS.SERVER_URL];
    const normalizedUrl = typeof rawUrl === 'string' ? normalizeServerBaseUrl(rawUrl) : '';
    if (normalizedUrl) {
      ls.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, normalizedUrl);
    }
    // Never write plaintext JWT into localStorage; keep it solely in __WEBDESK_PRELOAD__ memory
    // for extensionBridge hydration and actively remove any legacy plaintext entry.
    ls.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore storage quota or security errors
  }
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

    const safeData: PreloadPayload = { ...localResult.data };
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
    preHydrateLocalStorage(safeData);
    return safeData;
  };

  // Purge any historical plaintext JWT from localStorage immediately.
  try {
    getWindowLocalStorage()?.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore
  }

  const preloadPromise = attachCleanupHelper(startChromeStoragePreload());
  const scope = globalThis as unknown as PreloadGlobalScope;
  scope.__WEBDESK_PRELOAD__ = preloadPromise;
  scope.__WEBDESK_CLEAR_PRELOAD__ = () => {
    clearPreloadSensitiveRefs();
    scope.__WEBDESK_PRELOAD__ = undefined;
  };

  return preloadPromise;
}
