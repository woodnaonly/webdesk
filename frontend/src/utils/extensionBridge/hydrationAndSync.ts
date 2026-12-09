import {
  type AppLocale,
  chromeStorageLocalGetDetailed,
  chromeStorageSessionGetDetailed,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  type ExtensionAuthStorageMode,
  isChromeStorageSessionAvailable,
  normalizeAppLocale,
  normalizeExtensionAuthStorageMode,
} from '@webdesk/shared';
import { setLocale } from '../../i18n/core.ts';
import {
  clearLocalAccountPrivacyCaches,
  extractCleanToken,
  getAuthStorageMode,
  getAuthToken,
  getInternalAuthToken,
  onAuthStorageModeChange,
  purgePlaintextLocalStorageToken,
  readPersistedAuthStorageMode,
  setInternalAuthStorageMode,
  setInternalAuthToken,
} from './authState.ts';
import {
  type ChromeStorageChange,
  chromeStorageSet,
  extractOriginForComparison,
  getChromeApi,
  isChromeExtension,
  normalizeServerBaseUrl,
  setLastMirroredUser,
  type WebDeskPreloadGlobal,
  type WebDeskPreloadPayload,
} from './chromeRuntime.ts';
import { getServerBaseUrl } from './serverEndpoint.ts';

let hydrationPromise: Promise<{
  serverUrl: string;
  token: string | null;
}> | null = null;

/**
 * Hydrate server URL and auth token from `globalThis.__WEBDESK_PRELOAD__` (or `chrome.storage.local`)
 * so changes made in the Extension Options or Popup take effect immediately on New Tab boot.
 */
export function hydrateExtensionStorage(): Promise<{
  serverUrl: string;
  token: string | null;
}> {
  if (!isChromeExtension()) {
    purgePlaintextLocalStorageToken();
    return Promise.resolve({ serverUrl: getServerBaseUrl(), token: getAuthToken() });
  }

  if (hydrationPromise !== null) {
    return hydrationPromise;
  }

  hydrationPromise = (async () => {
    const preloadGlobal = globalThis as unknown as WebDeskPreloadGlobal;
    const preloadPromise = preloadGlobal.__WEBDESK_PRELOAD__;
    let preloadedObj: WebDeskPreloadPayload | null = null;
    let data: Record<string, unknown> = {};
    let readFailed = false;

    const localHydrateKeys = [
      EXTENSION_STORAGE_KEYS.SERVER_URL,
      EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
      EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
      EXTENSION_STORAGE_KEYS.LOCALE,
    ];

    try {
      if (preloadPromise && typeof preloadPromise.then === 'function') {
        try {
          const preloaded = await preloadPromise;
          if (preloaded && typeof preloaded === 'object') {
            preloadedObj = preloaded;
            if (preloaded.__preloadError === true) {
              const fallback = await chromeStorageLocalGetDetailed(localHydrateKeys);
              if (
                !fallback.hasError &&
                (EXTENSION_STORAGE_KEYS.SERVER_URL in fallback.data ||
                  EXTENSION_STORAGE_KEYS.AUTH_TOKEN in fallback.data ||
                  EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in fallback.data)
              ) {
                data = fallback.data;
                readFailed = false;
              } else {
                readFailed = true;
              }
            } else {
              data = preloaded;
              readFailed = false;
            }
          } else {
            readFailed = true;
          }
        } catch {
          const fallback = await chromeStorageLocalGetDetailed(localHydrateKeys);
          data = fallback.data;
          readFailed = fallback.hasError;
        }
      } else {
        const direct = await chromeStorageLocalGetDetailed(localHydrateKeys);
        data = direct.data;
        readFailed = direct.hasError;
      }

      const rawServerUrl = data[EXTENSION_STORAGE_KEYS.SERVER_URL];
      if (typeof rawServerUrl === 'string' && rawServerUrl.trim()) {
        const normalized = normalizeServerBaseUrl(rawServerUrl);
        if (normalized && typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, normalized);
          } catch {
            // ignore
          }
        }
      } else if (!readFailed && !(EXTENSION_STORAGE_KEYS.SERVER_URL in data)) {
        // Genuine fresh install (no read error and SERVER_URL key truly absent):
        // seed default server URL into chrome.storage.local for Popup/Background.
        chromeStorageSet({ [EXTENSION_STORAGE_KEYS.SERVER_URL]: getServerBaseUrl() });
      }

      purgePlaintextLocalStorageToken();

      let rawLocale = data[EXTENSION_STORAGE_KEYS.LOCALE];
      if (!(EXTENSION_STORAGE_KEYS.LOCALE in data) && !readFailed) {
        const localeRes = await chromeStorageLocalGetDetailed([EXTENSION_STORAGE_KEYS.LOCALE]);
        if (!localeRes.hasError && EXTENSION_STORAGE_KEYS.LOCALE in localeRes.data) {
          rawLocale = localeRes.data[EXTENSION_STORAGE_KEYS.LOCALE];
        }
      }
      if (typeof rawLocale === 'string' && rawLocale.trim()) {
        setLocale(normalizeAppLocale(rawLocale), { persist: true, syncExtension: false });
      }

      const hasModeInData = EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in data;
      const resolvedMode =
        !readFailed || hasModeInData
          ? normalizeExtensionAuthStorageMode(data[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE])
          : readPersistedAuthStorageMode();
      if (!readFailed || hasModeInData) {
        setInternalAuthStorageMode(resolvedMode);
      }

      let sessionReadFailed = false;
      if (resolvedMode === 'session') {
        if (preloadedObj?.__preloadSessionResolved === true) {
          setInternalAuthToken(extractCleanToken(data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]));
        } else if (isChromeStorageSessionAvailable()) {
          const sessionRes = await chromeStorageSessionGetDetailed([
            EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
          ]);
          if (!sessionRes.hasError) {
            setInternalAuthToken(
              extractCleanToken(sessionRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]),
            );
          } else {
            sessionReadFailed = true;
          }
        } else {
          setInternalAuthToken(null);
        }
      } else if (!readFailed || EXTENSION_STORAGE_KEYS.AUTH_TOKEN in data) {
        setInternalAuthToken(extractCleanToken(data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]));
      }

      if (!readFailed && !sessionReadFailed && !getInternalAuthToken()) {
        clearLocalAccountPrivacyCaches({
          clearUserScopedCaches: resolvedMode === 'session',
        });
      }

      return { serverUrl: getServerBaseUrl(), token: getInternalAuthToken() };
    } finally {
      // Purge sensitive references from __WEBDESK_PRELOAD__ only AFTER hydration completes
      if (preloadedObj) {
        if (typeof preloadedObj.clearSensitive === 'function') {
          try {
            preloadedObj.clearSensitive();
          } catch {
            // ignore
          }
        }
        if (typeof preloadedObj.__clearSensitive === 'function') {
          try {
            preloadedObj.__clearSensitive();
          } catch {
            // ignore
          }
        }
        try {
          delete preloadedObj[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
        } catch {
          // ignore if object is frozen
        }
      }
      if (preloadGlobal.__WEBDESK_PRELOAD__ === preloadPromise) {
        if (typeof preloadGlobal.__WEBDESK_CLEAR_PRELOAD__ === 'function') {
          try {
            preloadGlobal.__WEBDESK_CLEAR_PRELOAD__();
          } catch {
            // ignore
          }
        }
        preloadGlobal.__WEBDESK_PRELOAD__ = undefined;
      }
    }
  })().finally(() => {
    hydrationPromise = null;
  });

  return hydrationPromise;
}

export function subscribeExtensionStorageChanges(handlers: {
  onServerUrlChange?: (url: string) => void;
  onAuthTokenChange?: (token: string | null) => void;
  onAuthStorageModeChange?: (mode: ExtensionAuthStorageMode) => void;
  onLocaleChange?: (locale: AppLocale) => void;
}): () => void {
  const unsubLocalMode = handlers.onAuthStorageModeChange
    ? onAuthStorageModeChange(handlers.onAuthStorageModeChange)
    : null;

  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!isChromeExtension() || !onChanged) {
    return () => {
      unsubLocalMode?.();
    };
  }

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local' && areaName !== 'session') return;

    if (areaName === 'local' && EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in changes) {
      const nextMode = normalizeExtensionAuthStorageMode(
        changes[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]?.newValue,
      );
      setInternalAuthStorageMode(nextMode);
      handlers.onAuthStorageModeChange?.(nextMode);
    }

    if (areaName === 'local' && EXTENSION_STORAGE_KEYS.LOCALE in changes) {
      const rawLocale = changes[EXTENSION_STORAGE_KEYS.LOCALE]?.newValue;
      if (typeof rawLocale === 'string' && rawLocale.trim()) {
        const nextLocale = normalizeAppLocale(rawLocale);
        setLocale(nextLocale, { persist: true, syncExtension: false });
        handlers.onLocaleChange?.(nextLocale);
      }
    }

    if (areaName === 'local' && EXTENSION_STORAGE_KEYS.SERVER_URL in changes) {
      const prevRaw = changes[EXTENSION_STORAGE_KEYS.SERVER_URL]?.oldValue;
      const prevUrl =
        typeof prevRaw === 'string' && prevRaw.trim()
          ? normalizeServerBaseUrl(prevRaw)
          : getServerBaseUrl();
      const next = changes[EXTENSION_STORAGE_KEYS.SERVER_URL]?.newValue;
      const normalized =
        typeof next === 'string' && next.trim()
          ? normalizeServerBaseUrl(next)
          : DEFAULT_OFFICIAL_SERVER_URL;

      // Bystander tabs only clear their own in-memory token and localStorage copy;
      // the initiating `switchServerEndpointWithCleanup` is the single chrome.storage writer.
      if (extractOriginForComparison(prevUrl) !== extractOriginForComparison(normalized)) {
        setInternalAuthToken(null);
        purgePlaintextLocalStorageToken();
      }

      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, normalized);
        } catch {
          // ignore
        }
      }
      handlers.onServerUrlChange?.(normalized);
    }

    if (areaName === 'local' && EXTENSION_STORAGE_KEYS.META in changes) {
      const nextMeta = changes[EXTENSION_STORAGE_KEYS.META]?.newValue;
      if (nextMeta && typeof nextMeta === 'object' && !Array.isArray(nextMeta)) {
        const rawUser = (nextMeta as Record<string, unknown>).user;
        if (
          rawUser &&
          typeof rawUser === 'object' &&
          !Array.isArray(rawUser) &&
          typeof (rawUser as Record<string, unknown>).id === 'string' &&
          typeof (rawUser as Record<string, unknown>).username === 'string'
        ) {
          const u = rawUser as Record<string, unknown>;
          setLastMirroredUser({
            id: u.id as string,
            username: u.username as string,
            nickname: typeof u.nickname === 'string' ? u.nickname : (u.username as string),
            avatar: typeof u.avatar === 'string' ? u.avatar : null,
          });
        } else {
          setLastMirroredUser(null);
        }
      } else {
        setLastMirroredUser(null);
      }
    }

    if (EXTENSION_STORAGE_KEYS.AUTH_TOKEN in changes) {
      const currentMode = getAuthStorageMode();
      const ownsTokenArea =
        (currentMode === 'session' && areaName === 'session') ||
        (currentMode === 'local' && areaName === 'local');
      if (!ownsTokenArea) return;

      const clean = extractCleanToken(changes[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]?.newValue);
      setInternalAuthToken(clean);
      if (!clean) {
        setLastMirroredUser(null);
      }
      purgePlaintextLocalStorageToken();
      handlers.onAuthTokenChange?.(clean);
    }
  };

  onChanged.addListener(listener);
  return () => {
    unsubLocalMode?.();
    onChanged.removeListener(listener);
  };
}
