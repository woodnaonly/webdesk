import {
  API_BASE_PATH,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  UPLOADS_BASE_PATH,
  WEB_STORAGE_KEYS,
  chromeStorageLocalGet,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  chromeStorageSessionGet,
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  isChromeStorageSessionAvailable,
  normalizeExtensionAuthStorageMode,
  type ExtensionAuthStorageMode,
} from '@webdesk/shared';
import {
  chromeStorageRemove,
  chromeStorageSet,
  extractOriginForComparison,
  getChromeApi,
  isChromeExtension,
  normalizeServerBaseUrl,
  setLastMirroredUser,
  type ChromeStorageChange,
  type ExtensionMetadata,
  type WebDeskPreloadGlobal,
  type WebDeskPreloadPayload,
} from './chromeRuntime.ts';
import { removeExtensionHostPermission } from './hostPermissions.ts';

let inMemoryAuthToken: string | null = null;
let currentAuthStorageMode: ExtensionAuthStorageMode = 'local';
let hydrationPromise: Promise<{
  serverUrl: string;
  token: string | null;
}> | null = null;

function extractCleanToken(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function purgePlaintextLocalStorageToken(): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore storage errors
  }
}

const SESSION_PRIVACY_LOCAL_PREFIXES: readonly string[] = [
  WEB_STORAGE_KEYS.USER_CONFIG_PREFIX,
  WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX,
  WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX,
];

/**
 * Synchronously clear `window.localStorage['webdesk_bound_user_id_v1']` so logged-out sessions
 * never flash a previous user's cached desktop, and optionally sweep all account-scoped local
 * caches (`webdesk_user_config_v1:*`, `webdesk_ai_sessions_v1:*`, `webdesk_ai_config_v1:*`)
 * in `'session'` privacy mode (public/shared computers).
 */
export function clearLocalAccountPrivacyCaches(options?: {
  clearUserScopedCaches?: boolean;
}): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const ls = window.localStorage;
    const boundUserId =
      typeof ls.getItem === 'function' ? ls.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID) : null;
    ls.removeItem(WEB_STORAGE_KEYS.BOUND_USER_ID);

    if (!options?.clearUserScopedCaches) {
      return;
    }

    const keysToDelete: string[] = [];
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (
          typeof key === 'string' &&
          SESSION_PRIVACY_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix))
        ) {
          keysToDelete.push(key);
        }
      }
    } else if (typeof boundUserId === 'string' && boundUserId.trim()) {
      const cleanId = boundUserId.trim();
      for (const prefix of SESSION_PRIVACY_LOCAL_PREFIXES) {
        keysToDelete.push(`${prefix}${cleanId}`);
      }
    }

    for (const key of keysToDelete) {
      ls.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }
}

// Immediately purge any historical plaintext JWT in localStorage on module evaluation
purgePlaintextLocalStorageToken();

export function getAuthStorageMode(): ExtensionAuthStorageMode {
  return currentAuthStorageMode;
}

export function isSessionAuthStorageSupported(): boolean {
  return isChromeStorageSessionAvailable();
}

/**
 * Read the authoritative extension auth storage mode and active JWT token across
 * `chrome.storage.local` and `chrome.storage.session`, ensuring Popup, Options, and New Tab
 * always observe identical session state.
 */
export async function readExtensionAuthTokenAndMode(): Promise<{
  mode: ExtensionAuthStorageMode;
  token: string | null;
  hasError: boolean;
}> {
  if (!isChromeExtension()) {
    return {
      mode: currentAuthStorageMode,
      token: inMemoryAuthToken,
      hasError: false,
    };
  }

  const localRes = await chromeStorageLocalGetDetailed([
    EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
    EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  ]);
  const mode = normalizeExtensionAuthStorageMode(
    localRes.data[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
  );
  if (!localRes.hasError) {
    currentAuthStorageMode = mode;
  }

  if (mode === 'session') {
    if (!isChromeStorageSessionAvailable()) {
      return { mode, token: null, hasError: localRes.hasError };
    }
    const sessionRes = await chromeStorageSessionGetDetailed([
      EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
    ]);
    return {
      mode,
      token: sessionRes.hasError
        ? null
        : extractCleanToken(sessionRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]),
      hasError: localRes.hasError || sessionRes.hasError,
    };
  }

  return {
    mode,
    token: localRes.hasError
      ? null
      : extractCleanToken(localRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]),
    hasError: localRes.hasError,
  };
}

/**
 * Switch JWT persistence between `'local'` (`chrome.storage.local`, default) and
 * `'session'` (`chrome.storage.session`, auto-logout when browser closes), safely
 * migrating any active JWT to the target storage area and wiping the old area.
 */
export async function setAuthStorageMode(
  nextMode: ExtensionAuthStorageMode,
): Promise<{
  mode: ExtensionAuthStorageMode;
  token: string | null;
}> {
  const mode = normalizeExtensionAuthStorageMode(nextMode);

  if (!isChromeExtension()) {
    currentAuthStorageMode = mode;
    return { mode, token: inMemoryAuthToken };
  }

  if (mode === 'session' && !isChromeStorageSessionAvailable()) {
    throw new Error('当前浏览器环境不支持 chrome.storage.session，无法开启关闭浏览器后自动退出');
  }

  const localData = await chromeStorageLocalGet([
    EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
    EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  ]);
  const prevMode = normalizeExtensionAuthStorageMode(
    localData[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE] ?? currentAuthStorageMode,
  );
  const localToken = extractCleanToken(localData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
  const sessionData = isChromeStorageSessionAvailable()
    ? await chromeStorageSessionGet([EXTENSION_STORAGE_KEYS.AUTH_TOKEN])
    : {};
  const sessionToken = extractCleanToken(sessionData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);

  const activeToken =
    prevMode === 'session'
      ? (sessionToken ?? inMemoryAuthToken)
      : (localToken ?? inMemoryAuthToken);

  if (mode === 'session') {
    // Persist mode first so storage.onChanged listeners know session is authoritative
    // before old local token is removed.
    await chromeStorageLocalSetAsync({
      [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session',
    });
    if (activeToken) {
      await chromeStorageSessionSetAsync({
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: activeToken,
      });
    } else {
      await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
    }
    await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } else {
    if (activeToken) {
      await chromeStorageLocalSetAsync({
        [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'local',
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: activeToken,
      });
    } else {
      await chromeStorageLocalSetAsync({
        [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'local',
      });
      await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
    }
    if (isChromeStorageSessionAvailable()) {
      await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
    }
  }

  purgePlaintextLocalStorageToken();
  currentAuthStorageMode = mode;
  inMemoryAuthToken = activeToken;
  return { mode, token: activeToken };
}

export async function clearExtensionAuthTokenEverywhere(): Promise<void> {
  inMemoryAuthToken = null;
  setLastMirroredUser(null);
  purgePlaintextLocalStorageToken();
  if (!isChromeExtension()) return;
  await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
  if (isChromeStorageSessionAvailable()) {
    await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
  }
}

export function getAuthToken(): string | null {
  purgePlaintextLocalStorageToken();
  return inMemoryAuthToken;
}

export function setAuthToken(token: string | null): void {
  const clean = token?.trim() || null;
  inMemoryAuthToken = clean;

  // Never store plaintext JWT in window.localStorage in either Web or Extension mode;
  // actively purge any legacy plaintext entry.
  purgePlaintextLocalStorageToken();

  if (!isChromeExtension()) {
    // Web mode relies on HttpOnly session cookies across reloads
    return;
  }

  if (clean) {
    if (currentAuthStorageMode === 'session' && isChromeStorageSessionAvailable()) {
      void chromeStorageSessionSetAsync({
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: clean,
      }).catch(() => {});
      chromeStorageRemove(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
    } else {
      chromeStorageSet({ [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: clean });
      if (isChromeStorageSessionAvailable()) {
        void chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
      }
    }
  } else {
    setLastMirroredUser(null);
    chromeStorageRemove(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
    if (isChromeStorageSessionAvailable()) {
      void chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
    }
  }
}

export const getStoredAuthToken = getAuthToken;
export const setStoredAuthToken = setAuthToken;

export function getServerBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      if (stored !== null) {
        const normalized = normalizeServerBaseUrl(stored);
        if (normalized) return normalized;
        if (!isChromeExtension()) return '';
      }
    } catch {
      // Ignore storage read errors
    }
  }

  return isChromeExtension() ? DEFAULT_OFFICIAL_SERVER_URL : '';
}

export function setServerBaseUrl(url: string): void {
  const previousUrl = getServerBaseUrl();
  const normalized = normalizeServerBaseUrl(url);
  const valueToPersist =
    normalized || (isChromeExtension() ? DEFAULT_OFFICIAL_SERVER_URL : '');

  const prevOrigin = extractOriginForComparison(previousUrl);
  const nextOrigin = extractOriginForComparison(valueToPersist);

  // Immediately wipe auth token across memory and chrome.storage.local
  // whenever server origin changes so old JWTs are never sent to a new server.
  if (prevOrigin !== nextOrigin) {
    setAuthToken(null);
  }

  if (typeof window !== 'undefined') {
    try {
      if (valueToPersist) {
        window.localStorage.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, valueToPersist);
      } else {
        window.localStorage.removeItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (isChromeExtension()) {
    chromeStorageSet({ [EXTENSION_STORAGE_KEYS.SERVER_URL]: valueToPersist });
  }
}

export function resolveAssetUrl(url?: string | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith(`${UPLOADS_BASE_PATH}/`) ||
    trimmed.startsWith('/api/')
  ) {
    const base = getServerBaseUrl();
    return base ? `${base}${trimmed}` : trimmed;
  }
  return trimmed;
}

function createAbortTimeoutSignal(timeoutMs: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

/**
 * Best-effort remote session revocation (`POST /api/v1/auth/logout`) with a short timeout.
 * Never throws so callers can always complete local credential & host permission cleanup.
 */
export async function revokeRemoteSessionBestEffort(
  serverUrl: string,
  token?: string | null,
  options?: {
    includeCookies?: boolean;
    timeoutMs?: number;
  },
): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const cleanServer = normalizeServerBaseUrl(serverUrl);
  const cleanToken = token?.trim() || null;
  const includeCookies = Boolean(options?.includeCookies);

  if (!cleanToken && !includeCookies) {
    return false;
  }
  // In extension mode, never send relative `/api/v1/auth/logout` against `chrome-extension://`
  if (!cleanServer && isChromeExtension()) {
    return false;
  }

  const endpoint = `${cleanServer}${API_BASE_PATH}/auth/logout`;
  const headers: Record<string, string> = {};
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }

  try {
    await fetch(endpoint, {
      method: 'POST',
      credentials: includeCookies ? 'include' : 'omit',
      headers,
      signal: createAbortTimeoutSignal(options?.timeoutMs ?? 2500),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Clear the mirrored user profile inside `chrome.storage.local['webdesk_meta']` while
 * preserving mirrored desktop pages/folders. Shared by `switchServerEndpointWithCleanup` and `OptionsApp`.
 */
export async function clearExtensionStoredMetadataUser(
  fallbackMeta: ExtensionMetadata | null = null,
): Promise<ExtensionMetadata | null> {
  if (!isChromeExtension()) return null;
  const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.META]);
  const raw = stored[EXTENSION_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
  const baseMeta =
    raw && typeof raw === 'object' ? raw : fallbackMeta;

  const nextMeta: ExtensionMetadata =
    baseMeta && typeof baseMeta === 'object'
      ? {
          ...baseMeta,
          pages: Array.isArray(baseMeta.pages) ? baseMeta.pages : [],
          user: null,
        }
      : {
          pages: [],
          user: null,
          updatedAt: 0,
        };

  setLastMirroredUser(null);
  await chromeStorageLocalSetAsync({ [EXTENSION_STORAGE_KEYS.META]: nextMeta }).catch(() => {});
  return baseMeta ? nextMeta : null;
}

/**
 * Unified server switching & resetting protocol shared by `BackupAndSharePanel` and `OptionsApp`:
 * 1. If server origin changed and an active session exists, sends best-effort `POST /api/v1/auth/logout`
 *    to the OLD server with a short timeout (failures never block switching).
 * 2. Persists the new server URL and wipes local auth tokens & mirrored user metadata.
 * 3. Calls `removeExtensionHostPermission(previousUrl, persistedUrl)` to reclaim the old custom
 *    domain's `optional_host_permissions`.
 */
export async function switchServerEndpointWithCleanup(
  nextRawUrl: string,
  options?: {
    previousServerUrl?: string;
    currentAuthToken?: string | null;
    isWebCookieAuthenticated?: boolean;
    logoutTimeoutMs?: number;
  },
): Promise<{
  previousUrl: string;
  persistedUrl: string;
  originChanged: boolean;
  hostPermissionRemoved: boolean;
  clearedMeta: ExtensionMetadata | null;
}> {
  const inExtension = isChromeExtension();
  let previousUrl =
    options?.previousServerUrl !== undefined
      ? normalizeServerBaseUrl(options.previousServerUrl)
      : getServerBaseUrl();

  if (inExtension && !previousUrl) {
    const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.SERVER_URL]);
    const rawStoredUrl = stored[EXTENSION_STORAGE_KEYS.SERVER_URL];
    previousUrl =
      typeof rawStoredUrl === 'string' && rawStoredUrl.trim()
        ? normalizeServerBaseUrl(rawStoredUrl)
        : DEFAULT_OFFICIAL_SERVER_URL;
  }

  const normalizedNext = normalizeServerBaseUrl(nextRawUrl);
  const persistedUrl = normalizedNext || (inExtension ? DEFAULT_OFFICIAL_SERVER_URL : '');
  const originChanged =
    extractOriginForComparison(previousUrl) !== extractOriginForComparison(persistedUrl);

  let hostPermissionRemoved = false;
  let clearedMeta: ExtensionMetadata | null = null;

  if (originChanged) {
    let oldToken = options?.currentAuthToken?.trim() || getAuthToken();
    if (!oldToken && inExtension) {
      const authState = await readExtensionAuthTokenAndMode();
      if (authState.token) {
        oldToken = authState.token;
      }
    }

    try {
      if (oldToken || (!inExtension && options?.isWebCookieAuthenticated)) {
        await revokeRemoteSessionBestEffort(previousUrl, oldToken, {
          includeCookies: !inExtension && Boolean(options?.isWebCookieAuthenticated),
          timeoutMs: options?.logoutTimeoutMs ?? 2500,
        });
      }
    } finally {
      setServerBaseUrl(persistedUrl);
      setAuthToken(null);
      if (inExtension) {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: persistedUrl,
        }).catch(() => {});
        await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
        if (isChromeStorageSessionAvailable()) {
          await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
        }
        clearedMeta = await clearExtensionStoredMetadataUser();
        hostPermissionRemoved = await removeExtensionHostPermission(previousUrl, persistedUrl);
      }
    }
  } else {
    setServerBaseUrl(persistedUrl);
    if (inExtension) {
      await chromeStorageLocalSetAsync({
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: persistedUrl,
      }).catch(() => {});
    }
  }

  return {
    previousUrl,
    persistedUrl,
    originChanged,
    hostPermissionRemoved,
    clearedMeta,
  };
}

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

      const resolvedMode = normalizeExtensionAuthStorageMode(
        data[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
      );
      if (!readFailed || EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in data) {
        currentAuthStorageMode = resolvedMode;
      }

      if (resolvedMode === 'session') {
        if (preloadedObj?.__preloadSessionResolved === true) {
          inMemoryAuthToken = extractCleanToken(data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
        } else if (isChromeStorageSessionAvailable()) {
          const sessionRes = await chromeStorageSessionGetDetailed([
            EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
          ]);
          if (!sessionRes.hasError) {
            inMemoryAuthToken = extractCleanToken(
              sessionRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN],
            );
          }
        } else {
          inMemoryAuthToken = null;
        }
      } else if (!readFailed || EXTENSION_STORAGE_KEYS.AUTH_TOKEN in data) {
        inMemoryAuthToken = extractCleanToken(data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
      }

      if (!readFailed && !inMemoryAuthToken) {
        clearLocalAccountPrivacyCaches({
          clearUserScopedCaches: resolvedMode === 'session',
        });
      }

      return { serverUrl: getServerBaseUrl(), token: inMemoryAuthToken };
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
}): () => void {
  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!isChromeExtension() || !onChanged) {
    return () => {};
  }

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local' && areaName !== 'session') return;

    if (areaName === 'local' && EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in changes) {
      const nextMode = normalizeExtensionAuthStorageMode(
        changes[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]?.newValue,
      );
      currentAuthStorageMode = nextMode;
      handlers.onAuthStorageModeChange?.(nextMode);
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

      if (extractOriginForComparison(prevUrl) !== extractOriginForComparison(normalized)) {
        inMemoryAuthToken = null;
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
          } catch {
            // ignore
          }
        }
        chromeStorageRemove(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
        if (isChromeStorageSessionAvailable()) {
          void chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
        }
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
      const ownsTokenArea =
        (currentAuthStorageMode === 'session' && areaName === 'session') ||
        (currentAuthStorageMode === 'local' && areaName === 'local');
      if (!ownsTokenArea) return;

      const clean = extractCleanToken(changes[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]?.newValue);
      inMemoryAuthToken = clean;
      if (!clean) {
        setLastMirroredUser(null);
      }
      purgePlaintextLocalStorageToken();
      handlers.onAuthTokenChange?.(clean);
    }
  };

  onChanged.addListener(listener);
  return () => {
    onChanged.removeListener(listener);
  };
}
