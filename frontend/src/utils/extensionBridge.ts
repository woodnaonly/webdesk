import {
  API_BASE_PATH,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  UPLOADS_BASE_PATH,
  buildPendingBookmarkKey,
  chromeStorageLocalGet,
  chromeStorageLocalGetByPrefix,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  enqueuePendingBookmark,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  isValidPendingExtensionBookmark,
  safePendingBookmarkCreatedAt,
  withPendingQueueLock,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
import type { DesktopPage, UserProfile } from '../types/index.ts';

// ============================================================================
// Constants & Shared Types (Backed by @webdesk/shared Single Source of Truth)
// ============================================================================

export type { PendingExtensionBookmark };

export const DEFAULT_EXT_SERVER_URL = DEFAULT_OFFICIAL_SERVER_URL;

/**
 * Only the official cloud endpoint is declared in resident `manifest.json` `host_permissions`.
 * Local development (`http://localhost/*`, `http://127.0.0.1/*`) and self-hosted origins are
 * requested on demand via `optional_host_permissions`.
 */
export const DEFAULT_PERMITTED_HOSTS: ReadonlySet<string> = new Set<string>([
  `${DEFAULT_OFFICIAL_SERVER_URL.toLowerCase()}/*`,
]);

export const IPV6_HOST_PERMISSION_ERROR_MESSAGE =
  '受浏览器扩展权限规则限制，暂不支持 IPv6 字面量地址，本机地址请改用 http://localhost:3000 或 http://127.0.0.1:3000';

export const EXT_STORAGE_KEYS = EXTENSION_STORAGE_KEYS;

export const MAX_PENDING_EXTENSION_BOOKMARKS = QUOTA_LIMITS.MAX_PENDING_BOOKMARKS;

export function getPendingBookmarkStorageKey(id: string): string {
  return buildPendingBookmarkKey(id);
}

export interface ExtensionMetaFolder {
  id: string;
  name: string;
}

export interface ExtensionMetaPage {
  id: string;
  name: string;
  folders: ExtensionMetaFolder[];
}

export interface ExtensionMetaUser {
  id: string;
  username: string;
  nickname: string;
  avatar: string | null;
}

export interface ExtensionMetadata {
  pages: ExtensionMetaPage[];
  user: ExtensionMetaUser | null;
  updatedAt: number;
}

export interface HostPermissionTargetResolution {
  ok: boolean;
  builtinAllowed: boolean;
  pattern?: string;
  isIpv6Literal?: boolean;
  error?: string;
}

// ============================================================================
// Minimal Internal Chrome MV3 Type Declarations (no @types/chrome dependency)
// ============================================================================

interface ChromeStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface ChromePermissionsRequest {
  permissions?: string[];
  origins?: string[];
}

interface ChromeApiLike {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
  };
  permissions?: {
    contains?: (
      permissions: ChromePermissionsRequest,
      callback?: (result: boolean) => void,
    ) => Promise<boolean> | void;
    request?: (
      permissions: ChromePermissionsRequest,
      callback?: (granted: boolean) => void,
    ) => Promise<boolean> | void;
    remove?: (
      permissions: ChromePermissionsRequest,
      callback?: (removed: boolean) => void,
    ) => Promise<boolean> | void;
  };
  storage?: {
    local?: unknown;
    onChanged?: {
      addListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
      removeListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
    };
  };
}

interface WebDeskPreloadPayload extends Record<string, unknown> {
  __preloadError?: boolean;
  __clearSensitive?: () => void;
  clearSensitive?: () => void;
}

interface WebDeskPreloadGlobal {
  __WEBDESK_PRELOAD__?: Promise<WebDeskPreloadPayload> & {
    clearSensitive?: () => void;
  };
  __WEBDESK_CLEAR_PRELOAD__?: () => void;
}

function getChromeApi(): ChromeApiLike | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: ChromeApiLike }).chrome;
  return candidate ?? null;
}

function chromeStorageSet(items: Record<string, unknown>): void {
  void chromeStorageLocalSetAsync(items).catch(() => {
    // Background fire-and-forget storage mirror; critical writes use chromeStorageLocalSetAsync
  });
}

function chromeStorageRemove(keys: string | string[]): void {
  void chromeStorageLocalRemoveAsync(keys).catch(() => {
    // Background fire-and-forget storage cleanup; critical removes use chromeStorageLocalRemoveAsync
  });
}

// ============================================================================
// Runtime Detection, Loopback Guard & Server URL Management
// ============================================================================

export const isLoopbackServerHost = isLoopbackHostname;
export const isNonLoopbackHttpServerUrl = isNonLoopbackHttpUrl;

export function isChromeExtension(): boolean {
  const api = getChromeApi();
  return Boolean(api?.runtime?.id);
}

export function normalizeServerBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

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

function extractOriginForComparison(baseUrl: string): string {
  const normalized = normalizeServerBaseUrl(baseUrl);
  if (!normalized) {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin.toLowerCase();
    }
    return '';
  }
  try {
    return new URL(normalized).origin.toLowerCase();
  } catch {
    return normalized.toLowerCase();
  }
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

  lastMirroredUser = null;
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
      const storedAuth = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
      const rawTok = storedAuth[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
      if (typeof rawTok === 'string' && rawTok.trim()) {
        oldToken = rawTok.trim();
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

// ============================================================================
// Optional Host Permissions & IPv6 Match Pattern Guard (MV3 Compliance)
// ============================================================================

export function chromePermissionsCall(
  method: 'contains' | 'request' | 'remove',
  req: ChromePermissionsRequest,
): Promise<boolean> {
  const api = getChromeApi();
  const fn = api?.permissions?.[method];
  if (!fn) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (val: boolean) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    try {
      const maybePromise = fn.call(api.permissions, req, (result) => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          finish(false);
        } else {
          finish(Boolean(result));
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<boolean>).then === 'function') {
        (maybePromise as Promise<boolean>).then(
          (res) => finish(Boolean(res)),
          () => finish(false),
        );
      }
    } catch {
      finish(false);
    }
  });
}

/**
 * Resolve a server URL into its Chromium MV3 `<scheme>://<hostname>/*` match pattern.
 * - Only `https://webdesk.dyos.top/*` is treated as `builtinAllowed: true`.
 * - `http://localhost:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://localhost/*" }`.
 * - `http://127.0.0.1:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://127.0.0.1/*" }`.
 * - IPv6 literal hosts (`http://[::1]:3000`) -> `{ ok: false, builtinAllowed: false, isIpv6Literal: true, error }`
 *   because Chromium Match Patterns do not support bracketed IPv6 host literals.
 */
export function resolveHostPermissionTarget(serverUrl: string): HostPermissionTargetResolution {
  const trimmed = serverUrl.trim();
  if (!trimmed) {
    return { ok: true, builtinAllowed: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      builtinAllowed: false,
      error: `请输入有效的服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      builtinAllowed: false,
      error: '服务器地址仅支持 http:// 或 https:// 协议',
    };
  }

  if (isIpv6LiteralHost(parsed.hostname)) {
    return {
      ok: false,
      builtinAllowed: false,
      isIpv6Literal: true,
      error: IPV6_HOST_PERMISSION_ERROR_MESSAGE,
    };
  }

  // Chrome MV3 match patterns use `<scheme>://<hostname>/*` without port numbers
  const pattern = `${parsed.protocol}//${parsed.hostname}/*`;

  if (DEFAULT_PERMITTED_HOSTS.has(pattern.toLowerCase())) {
    return { ok: true, builtinAllowed: true, pattern };
  }

  return { ok: true, builtinAllowed: false, pattern };
}

/**
 * Return `true` only when `serverUrl` is covered by the extension's resident `host_permissions`
 * (`https://webdesk.dyos.top/*`), requiring no dynamic `chrome.permissions.request`.
 */
export function isDefaultPermittedServer(serverUrl: string): boolean {
  const resolved = resolveHostPermissionTarget(serverUrl);
  return resolved.ok && resolved.builtinAllowed;
}

/**
 * Pure read-only check for optional host permissions (`chrome.permissions.contains`).
 * Safe to call inside `useEffect` without consuming or requiring a user gesture.
 */
export function hasExtensionHostPermission(serverUrl: string): Promise<boolean> {
  if (!isChromeExtension()) return Promise.resolve(true);
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) return Promise.resolve(false);
  if (resolved.builtinAllowed || !resolved.pattern) return Promise.resolve(true);

  const api = getChromeApi();
  if (!api?.permissions?.contains) {
    return Promise.resolve(true);
  }
  return chromePermissionsCall('contains', {
    origins: [resolved.pattern],
  });
}

/**
 * Request an optional host permission directly inside a click/submit handler,
 * returning structured guidance (e.g. clear Chinese guidance when an IPv6 literal like `[::1]` is entered).
 * IMPORTANT: Executes zero preceding `await` before `chrome.permissions.request(...)`
 * so the browser's Transient User Activation is strictly preserved.
 */
export function requestServerHostPermission(
  serverUrl: string,
): Promise<{ granted: boolean; error?: string }> {
  if (!isChromeExtension()) return Promise.resolve({ granted: true });
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) {
    return Promise.resolve({
      granted: false,
      error: resolved.error || '服务器地址格式无效，无法申请扩展域名访问权限',
    });
  }
  if (resolved.builtinAllowed || !resolved.pattern) {
    return Promise.resolve({ granted: true });
  }

  const api = getChromeApi();
  if (!api?.permissions?.request) {
    return Promise.resolve({ granted: true });
  }

  return chromePermissionsCall('request', {
    origins: [resolved.pattern],
  }).then((granted) =>
    granted
      ? { granted: true }
      : {
          granted: false,
          error: '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
        },
  );
}

/**
 * Boolean convenience wrapper around `requestServerHostPermission` preserving zero preceding `await`.
 */
export function requestExtensionHostPermission(serverUrl: string): Promise<boolean> {
  return requestServerHostPermission(serverUrl).then((res) => res.granted);
}

export const ensureExtensionHostPermission = requestExtensionHostPermission;

/**
 * Dynamically revoke an optional custom or local server `host_permission` when no longer needed.
 * Never attempts to remove built-in manifest `host_permissions` (`https://webdesk.dyos.top/*`)
 * or a host pattern still used by `activeServerUrl`.
 */
export async function removeExtensionHostPermission(
  oldServerUrl: string,
  activeServerUrl?: string,
): Promise<boolean> {
  if (!isChromeExtension()) return false;
  const oldResolved = resolveHostPermissionTarget(oldServerUrl);
  if (!oldResolved.ok || oldResolved.builtinAllowed || !oldResolved.pattern) {
    return false;
  }

  if (activeServerUrl) {
    const activeResolved = resolveHostPermissionTarget(activeServerUrl);
    if (
      activeResolved.ok &&
      activeResolved.pattern &&
      activeResolved.pattern.toLowerCase() === oldResolved.pattern.toLowerCase()
    ) {
      return false;
    }
  }

  const api = getChromeApi();
  if (!api?.permissions?.remove) {
    return false;
  }

  try {
    return await chromePermissionsCall('remove', {
      origins: [oldResolved.pattern],
    });
  } catch {
    return false;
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

// ============================================================================
// Auth Token Bridge (Extension: chrome.storage.local + Memory; Web: Memory-Only)
// ============================================================================

let inMemoryAuthToken: string | null = null;
let hydrationPromise: Promise<{
  serverUrl: string;
  token: string | null;
}> | null = null;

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

// Immediately purge any historical plaintext JWT in localStorage on module evaluation
purgePlaintextLocalStorageToken();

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
    chromeStorageSet({ [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: clean });
  } else {
    lastMirroredUser = null;
    chromeStorageRemove(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  }
}

export const getStoredAuthToken = getAuthToken;
export const setStoredAuthToken = setAuthToken;

/**
 * Hydrate server URL and auth token from `globalThis.__WEBDESK_PRELOAD__` (or `chrome.storage.local`)
 * so changes made in the Extension Options or Popup take effect immediately on New Tab boot.
 *
 * - Caches the in-flight `hydrationPromise` so a 250ms boot timeout in `newtab/main.tsx` does not
 *   cause `useAuthStore` to issue a duplicate `chrome.storage.local.get`.
 * - Strictly distinguishes storage read failures (`__preloadError` / `runtime.lastError`) from a
 *   genuine fresh install without a `SERVER_URL` key, NEVER overwriting a custom `SERVER_URL` on read failure.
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

    try {
      if (preloadPromise && typeof preloadPromise.then === 'function') {
        try {
          const preloaded = await preloadPromise;
          if (preloaded && typeof preloaded === 'object') {
            preloadedObj = preloaded;
            if (preloaded.__preloadError === true) {
              const fallback = await chromeStorageLocalGetDetailed([
                EXTENSION_STORAGE_KEYS.SERVER_URL,
                EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
              ]);
              if (
                !fallback.hasError &&
                (EXTENSION_STORAGE_KEYS.SERVER_URL in fallback.data ||
                  EXTENSION_STORAGE_KEYS.AUTH_TOKEN in fallback.data)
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
          const fallback = await chromeStorageLocalGetDetailed([
            EXTENSION_STORAGE_KEYS.SERVER_URL,
            EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
          ]);
          data = fallback.data;
          readFailed = fallback.hasError;
        }
      } else {
        const direct = await chromeStorageLocalGetDetailed([
          EXTENSION_STORAGE_KEYS.SERVER_URL,
          EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
        ]);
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

      if (!readFailed || EXTENSION_STORAGE_KEYS.AUTH_TOKEN in data) {
        const rawToken = data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN];
        if (typeof rawToken === 'string' && rawToken.trim()) {
          inMemoryAuthToken = rawToken.trim();
        } else {
          inMemoryAuthToken = null;
        }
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
}): () => void {
  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!isChromeExtension() || !onChanged) {
    return () => {};
  }

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;

    if (EXTENSION_STORAGE_KEYS.SERVER_URL in changes) {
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

    if (EXTENSION_STORAGE_KEYS.AUTH_TOKEN in changes) {
      const next = changes[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]?.newValue;
      const clean = typeof next === 'string' && next.trim() ? next.trim() : null;
      inMemoryAuthToken = clean;
      if (!clean) {
        lastMirroredUser = null;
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

// ============================================================================
// Extension Metadata Mirror & Pending Bookmark Queue (Backed by @webdesk/shared)
// ============================================================================

let lastMirroredUser: ExtensionMetaUser | null = null;

/**
 * Mirror lightweight desktop pages/folders and user profile into `chrome.storage.local['webdesk_meta']`
 * so the Extension Popup & Background Context Menu can target any Page or Folder.
 * Pass `user` explicitly (UserProfile or null) to update user info; omit `user` (`undefined`)
 * when only pages changed so the last mirrored user is preserved.
 */
export function syncExtensionMetadata(
  pages: DesktopPage[],
  user?: UserProfile | null,
): void {
  if (user !== undefined) {
    lastMirroredUser = user
      ? {
          id: user.id,
          username: user.username,
          nickname: user.nickname,
          avatar: user.avatar,
        }
      : null;
  }

  if (!isChromeExtension()) return;

  const metaPages: ExtensionMetaPage[] = pages.map((page) => ({
    id: page.id,
    name: page.name,
    folders: page.items
      .filter((item) => item.type === 'folder')
      .map((folder) => ({ id: folder.id, name: folder.name })),
  }));

  const payload: ExtensionMetadata = {
    pages: metaPages,
    user: lastMirroredUser,
    updatedAt: Date.now(),
  };

  chromeStorageSet({ [EXTENSION_STORAGE_KEYS.META]: payload });
}

export const enqueuePendingExtensionBookmark = enqueuePendingBookmark;

function pruneProcessedIdsIfNeeded(processedIds: Set<string>): void {
  const maxTracked = MAX_PENDING_EXTENSION_BOOKMARKS * 4;
  while (processedIds.size > maxTracked) {
    const oldest = processedIds.values().next().value;
    if (oldest === undefined) break;
    processedIds.delete(oldest);
  }
}

async function drainPendingStorageUnderLock(
  onAdd: (entry: PendingExtensionBookmark) => void,
  processedIds: Set<string>,
): Promise<void> {
  await withPendingQueueLock(async () => {
    const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
    const allData = await chromeStorageLocalGetByPrefix(
      [prefix],
      [EXTENSION_STORAGE_KEYS.PENDING_ADDS],
    );

    const standaloneItems: Array<{ key: string; entry: PendingExtensionBookmark }> = [];
    const keysToRemove: string[] = [];

    for (const [key, rawVal] of Object.entries(allData)) {
      if (!key.startsWith(prefix)) continue;
      if (isValidPendingExtensionBookmark(rawVal)) {
        standaloneItems.push({ key, entry: rawVal });
      } else {
        // Clean up malformed / corrupted pending keys so they never accumulate
        keysToRemove.push(key);
      }
    }

    const hasLegacyKey = EXTENSION_STORAGE_KEYS.PENDING_ADDS in allData;
    const rawLegacy = allData[EXTENSION_STORAGE_KEYS.PENDING_ADDS];
    const legacyEntries: PendingExtensionBookmark[] = Array.isArray(rawLegacy)
      ? rawLegacy.filter(isValidPendingExtensionBookmark)
      : [];

    if (
      standaloneItems.length === 0 &&
      legacyEntries.length === 0 &&
      !hasLegacyKey &&
      keysToRemove.length === 0
    ) {
      return;
    }

    standaloneItems.sort(
      (a, b) =>
        safePendingBookmarkCreatedAt(a.entry) - safePendingBookmarkCreatedAt(b.entry) ||
        a.entry.id.localeCompare(b.entry.id),
    );
    legacyEntries.sort(
      (a, b) =>
        safePendingBookmarkCreatedAt(a) - safePendingBookmarkCreatedAt(b) ||
        a.id.localeCompare(b.id),
    );

    // Defensive cap on consumption batch: drop oldest overflow items if storage ever exceeded cap
    if (standaloneItems.length > MAX_PENDING_EXTENSION_BOOKMARKS) {
      const evicted = standaloneItems.splice(
        0,
        standaloneItems.length - MAX_PENDING_EXTENSION_BOOKMARKS,
      );
      for (const item of evicted) {
        keysToRemove.push(item.key);
      }
    }
    if (legacyEntries.length > MAX_PENDING_EXTENSION_BOOKMARKS) {
      legacyEntries.splice(0, legacyEntries.length - MAX_PENDING_EXTENSION_BOOKMARKS);
    }

    const failedLegacy: PendingExtensionBookmark[] = [];
    for (const entry of legacyEntries) {
      if (processedIds.has(entry.id)) continue;
      try {
        onAdd(entry);
        processedIds.add(entry.id);
      } catch {
        failedLegacy.push(entry);
      }
    }

    if (hasLegacyKey) {
      if (failedLegacy.length === 0) {
        keysToRemove.push(EXTENSION_STORAGE_KEYS.PENDING_ADDS);
      } else {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.PENDING_ADDS]: failedLegacy,
        });
      }
    }

    for (const { key, entry } of standaloneItems) {
      if (processedIds.has(entry.id)) {
        keysToRemove.push(key);
        continue;
      }
      try {
        onAdd(entry);
        processedIds.add(entry.id);
        keysToRemove.push(key);
      } catch {
        // Keep key in chrome.storage.local if consumer callback threw
      }
    }

    pruneProcessedIdsIfNeeded(processedIds);

    if (keysToRemove.length > 0) {
      await chromeStorageLocalRemoveAsync(keysToRemove);
    }
  });
}

function hasIncomingPendingStorageChanges(changes: Record<string, ChromeStorageChange>): boolean {
  const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
  for (const [key, change] of Object.entries(changes)) {
    if (key.startsWith(prefix) && change?.newValue !== undefined) {
      return true;
    }
    if (
      key === EXTENSION_STORAGE_KEYS.PENDING_ADDS &&
      Array.isArray(change?.newValue) &&
      change.newValue.length > 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Subscribe to live `webdesk_pending_add:*` (and legacy `webdesk_pending_adds`) changes
 * in `chrome.storage.onChanged` and consume them atomically under a cross-tab mutex lock.
 */
export function subscribePendingExtensionAdds(
  onAdd: (entry: PendingExtensionBookmark) => void,
  sharedProcessedIds?: Set<string>,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!onChanged) {
    return () => {};
  }

  const processedIds = sharedProcessedIds ?? new Set<string>();

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;
    if (!hasIncomingPendingStorageChanges(changes)) return;
    void drainPendingStorageUnderLock(onAdd, processedIds).catch(() => {});
  };

  onChanged.addListener(listener);
  return () => {
    onChanged.removeListener(listener);
  };
}

/**
 * Drain `webdesk_pending_add:*` (and legacy `webdesk_pending_adds`) on startup AND subscribe
 * to `chrome.storage.onChanged` under `navigator.locks` (`webdesk_pending_consumer`) so items
 * added via the Extension Popup or Context Menu are consumed once across multiple open tabs.
 */
export function consumePendingExtensionAdds(
  onAdd: (entry: PendingExtensionBookmark) => void,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const processedIds = new Set<string>();

  // 1. Atomically drain any pending items queued while New Tab was closed
  void drainPendingStorageUnderLock(onAdd, processedIds).catch(() => {});

  // 2. Listen for live additions while New Tab is open
  return subscribePendingExtensionAdds(onAdd, processedIds);
}
