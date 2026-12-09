import {
  API_BASE_PATH,
  chromeStorageLocalGet,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  chromeStorageSessionRemoveAsync,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  isChromeStorageSessionAvailable,
  revokeRemoteSessionBestEffort as sharedRevokeRemoteSessionBestEffort,
  UPLOADS_BASE_PATH,
} from '@webdesk/shared';
import {
  clearLocalAccountPrivacyCaches,
  getAuthStorageMode,
  getAuthToken,
  readExtensionAuthTokenAndMode,
  setAuthToken,
} from './authState.ts';
import {
  chromeStorageSet,
  type ExtensionMetadata,
  extractOriginForComparison,
  isChromeExtension,
  normalizeServerBaseUrl,
  readLocalServerBaseUrl,
  setLastMirroredUser,
} from './chromeRuntime.ts';
import { removeExtensionHostPermission } from './hostPermissions.ts';

export const POPUP_HEALTH_CACHE_STORAGE_KEY = EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE;

/**
 * Invalidate the cached Popup server health check map in `chrome.storage.session`
 * whenever the backend server URL is updated or reset.
 */
export async function invalidatePopupServerHealthCache(): Promise<void> {
  if (!isChromeExtension() || !isChromeStorageSessionAvailable()) {
    return;
  }
  await chromeStorageSessionRemoveAsync(POPUP_HEALTH_CACHE_STORAGE_KEY).catch(() => {});
}

export function getServerBaseUrl(): string {
  return readLocalServerBaseUrl();
}

export function setServerBaseUrl(url: string): void {
  const previousUrl = getServerBaseUrl();
  const normalized = normalizeServerBaseUrl(url);
  const valueToPersist = normalized || (isChromeExtension() ? DEFAULT_OFFICIAL_SERVER_URL : '');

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
    void invalidatePopupServerHealthCache();
  }
}

export function resetServerBaseUrl(): void {
  setServerBaseUrl('');
}

export function resolveAssetUrl(url?: string | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(`${UPLOADS_BASE_PATH}/`) || trimmed.startsWith('/api/')) {
    const base = getServerBaseUrl();
    return base ? `${base}${trimmed}` : trimmed;
  }
  return trimmed;
}

/**
 * Best-effort remote session revocation (`POST /api/v1/auth/logout`) with a short timeout.
 * Delegates Bearer token revocation directly to `@webdesk/shared`'s `revokeRemoteSessionBestEffort`,
 * while supporting Web HttpOnly cookie revocation when `options.includeCookies` is true.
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
  const timeoutMs = options?.timeoutMs ?? 2500;
  const includeCookies = Boolean(options?.includeCookies);

  if (!includeCookies) {
    return sharedRevokeRemoteSessionBestEffort(serverUrl, token, timeoutMs);
  }

  if (typeof fetch !== 'function') return false;
  const cleanServer = normalizeServerBaseUrl(serverUrl);
  const cleanToken = token?.trim() || null;

  // In extension mode, never send relative `/api/v1/auth/logout` against `chrome-extension://`
  if (!cleanServer && isChromeExtension()) {
    return false;
  }

  const endpoint = `${cleanServer}${API_BASE_PATH}/auth/logout`;
  const headers: Record<string, string> = {};
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers,
      signal: controller?.signal,
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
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
  const baseMeta = raw && typeof raw === 'object' ? raw : fallbackMeta;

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
 * Unified server switching & resetting protocol shared by `ServerConfigSection` and `OptionsApp`:
 * 1. If server origin changed and an active session exists, sends best-effort `POST /api/v1/auth/logout`
 *    to the OLD server with a short timeout (failures never block switching).
 * 2. Persists the new server URL, invalidates Popup health cache, and wipes local auth tokens
 *    & mirrored user metadata (single writer — bystander tabs do not duplicate storage removals).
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
      clearLocalAccountPrivacyCaches({
        clearUserScopedCaches: getAuthStorageMode() === 'session',
      });
      if (inExtension) {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: persistedUrl,
        }).catch(() => {});
        await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
        if (isChromeStorageSessionAvailable()) {
          await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
        }
        await invalidatePopupServerHealthCache();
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
      await invalidatePopupServerHealthCache();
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
