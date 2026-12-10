/**
 * Standalone Extension Runtime Helpers for Popup & Options pages.
 * Built strictly on `@webdesk/shared` and `@webdesk/shared/chrome` with ZERO imports from
 * `frontend/src`, ensuring Popup/Options bundles stay decoupled and lightweight.
 */
import {
  type ChromeApiLike,
  type ChromePermissionsRequest,
  callChromeCallbackOrPromise,
  callChromeSafe,
  chromePermissionsCall,
  chromeStorageLocalGet,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  chromeStorageSessionGet,
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  DEFAULT_PERMITTED_HOSTS,
  getChromeGlobal,
  isChromeExtensionRuntime,
  isChromeStorageSessionAvailable,
  isDefaultPermittedServer,
  resolveHostPermissionTarget,
} from '@webdesk/shared/chrome';
import {
  type AppLocale,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  type ExtensionAuthStorageMode,
  type ExtensionMetadata,
  IDB_ASSETS_DB_NAME,
  normalizeExtensionAuthStorageMode,
  normalizeExtensionContextMenuEnabled,
  SESSION_PRIVACY_EXACT_KEYS,
  SESSION_PRIVACY_PREFIXES,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared/contracts';
import { decodeJwtPayload } from '@webdesk/shared/jwt';
import { revokeRemoteSessionBestEffort as sharedRevokeRemoteSessionBestEffort } from '@webdesk/shared/server-probe';
import { normalizeServerBaseUrl } from '@webdesk/shared/url';

export type OptionalExtensionApiPermission = 'bookmarks' | 'management' | 'tabs';

export type FirefoxDataCollectionCategory =
  | 'authenticationInfo'
  | 'bookmarksInfo'
  | 'browsingActivity'
  | 'financialAndPaymentInfo'
  | 'healthInfo'
  | 'locationInfo'
  | 'personalCommunications'
  | 'personallyIdentifyingInfo'
  | 'searchTerms'
  | 'technicalAndInteraction'
  | 'websiteActivity'
  | 'websiteContent';

export interface FirefoxDataCollectionPermissionCheckResult {
  supported: boolean;
  granted: boolean;
}

export interface GrantedExtensionPermissionsSnapshot {
  permissions: string[];
  origins: string[];
  customOrigins: string[];
}

export interface TemporaryHostPermissionResult<T> {
  granted: boolean;
  error?: string;
  result?: T;
  temporaryGrantRevoked: boolean;
}

function getRuntimeChrome(): ChromeApiLike | null {
  return getChromeGlobal<ChromeApiLike>();
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function extractCleanToken(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function extractOriginForComparison(rawUrl: string): string {
  const clean = normalizeServerBaseUrl(rawUrl);
  if (!clean) return '';
  try {
    return new URL(clean).origin.toLowerCase();
  } catch {
    return clean.toLowerCase();
  }
}

function extractUserIdFromToken(token: string | null): string | null {
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  const sub = payload?.sub;
  if (typeof sub === 'string' && sub.trim()) {
    return sub.trim();
  }
  if (typeof sub === 'number' && Number.isFinite(sub)) {
    return String(sub);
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

export function readLocalServerBaseUrl(): string {
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const raw = ls.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      if (raw?.trim()) {
        const normalized = normalizeServerBaseUrl(raw);
        if (normalized) return normalized;
      }
    } catch {
      // Ignore
    }
  }
  return DEFAULT_OFFICIAL_SERVER_URL;
}

export function writeLocalServerBaseUrl(url: string): string {
  const normalized = normalizeServerBaseUrl(url) || DEFAULT_OFFICIAL_SERVER_URL;
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, normalized);
    } catch {
      // Ignore
    }
  }
  return normalized;
}

export function isSessionAuthStorageSupported(): boolean {
  return isChromeStorageSessionAvailable();
}

export async function readExtensionAuthTokenAndMode(): Promise<{
  mode: ExtensionAuthStorageMode;
  token: string | null;
  hasError: boolean;
}> {
  if (!isChromeExtensionRuntime()) {
    return { mode: 'local', token: null, hasError: false };
  }

  const localRes = await chromeStorageLocalGetDetailed([
    EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
    EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  ]);
  const mode = normalizeExtensionAuthStorageMode(
    localRes.data[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
  );

  if (mode === 'session') {
    if (!isChromeStorageSessionAvailable()) {
      return { mode, token: null, hasError: localRes.hasError };
    }
    const sessionRes = await chromeStorageSessionGetDetailed([EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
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
 * Synchronously clear `BOUND_USER_ID`, and in session privacy mode sweep all
 * `SESSION_PRIVACY_PREFIXES`, `SESSION_PRIVACY_EXACT_KEYS` (`webdesk_wp_tiny_poster`),
 * and asynchronously purge IndexedDB `webdesk_assets_v1`.
 */
export function clearLocalAccountPrivacyCaches(options?: {
  clearUserScopedCaches?: boolean;
  preserveUserId?: string | null;
}): void {
  const ls = getSafeLocalStorage();
  const preserveId =
    typeof options?.preserveUserId === 'string' && options.preserveUserId.trim()
      ? options.preserveUserId.trim()
      : null;

  if (!ls) {
    if (options?.clearUserScopedCaches && !preserveId) {
      deleteAssetsIndexedDbBestEffort();
    }
    return;
  }

  try {
    const boundUserId =
      typeof ls.getItem === 'function' ? ls.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID) : null;
    const hadBoundUser = typeof boundUserId === 'string' && boundUserId.trim().length > 0;

    if (!preserveId || (boundUserId && boundUserId.trim() !== preserveId)) {
      ls.removeItem(WEB_STORAGE_KEYS.BOUND_USER_ID);
    }

    if (!options?.clearUserScopedCaches) {
      if (hadBoundUser && !preserveId) {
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
        const matchedPrefix = SESSION_PRIVACY_PREFIXES.find((prefix) => key.startsWith(prefix));
        if (!matchedPrefix) continue;
        if (preserveId && key === `${matchedPrefix}${preserveId}`) {
          continue;
        }
        keysToDelete.add(key);
      }
    } else if (!preserveId && hadBoundUser && boundUserId) {
      const cleanId = boundUserId.trim();
      for (const prefix of SESSION_PRIVACY_PREFIXES) {
        keysToDelete.add(`${prefix}${cleanId}`);
      }
    }

    if (!preserveId) {
      for (const exactKey of SESSION_PRIVACY_EXACT_KEYS) {
        keysToDelete.add(exactKey);
      }
    }

    for (const key of keysToDelete) {
      ls.removeItem(key);
    }

    if (!preserveId) {
      deleteAssetsIndexedDbBestEffort();
    }
  } catch {
    // Ignore storage access errors
  }
}

export async function clearExtensionAuthTokenEverywhere(): Promise<void> {
  try {
    getSafeLocalStorage()?.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore
  }
  if (!isChromeExtensionRuntime()) return;
  await chromeStorageLocalRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
  if (isChromeStorageSessionAvailable()) {
    await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN).catch(() => {});
  }
}

export async function setAuthStorageMode(
  nextMode: ExtensionAuthStorageMode,
  locale: AppLocale = 'zh-CN',
): Promise<{
  mode: ExtensionAuthStorageMode;
  token: string | null;
}> {
  const mode = normalizeExtensionAuthStorageMode(nextMode);

  if (!isChromeExtensionRuntime()) {
    try {
      getSafeLocalStorage()?.setItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE, mode);
    } catch {
      // Ignore
    }
    return { mode, token: null };
  }

  if (mode === 'session' && !isChromeStorageSessionAvailable()) {
    throw new Error(
      locale === 'en-US'
        ? 'This browser runtime does not support chrome.storage.session for auto-logout mode.'
        : '当前浏览器环境不支持 chrome.storage.session，无法开启关闭浏览器后自动退出',
    );
  }

  const localData = await chromeStorageLocalGet([
    EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
    EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  ]);
  const prevMode = normalizeExtensionAuthStorageMode(
    localData[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
  );
  const localToken = extractCleanToken(localData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
  const sessionData = isChromeStorageSessionAvailable()
    ? await chromeStorageSessionGet([EXTENSION_STORAGE_KEYS.AUTH_TOKEN])
    : {};
  const sessionToken = extractCleanToken(sessionData[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
  const activeToken =
    prevMode === 'session' ? (sessionToken ?? localToken) : (localToken ?? sessionToken);

  if (mode === 'session') {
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

    const keepUserId = extractUserIdFromToken(activeToken);
    clearLocalAccountPrivacyCaches({
      clearUserScopedCaches: true,
      preserveUserId: keepUserId,
    });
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

  try {
    const ls = getSafeLocalStorage();
    ls?.setItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE, mode);
    ls?.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore
  }

  return { mode, token: activeToken };
}

export function hasExtensionHostPermission(serverUrl: string): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return Promise.resolve(true);
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) return Promise.resolve(false);
  if (!resolved.pattern) return Promise.resolve(true);

  const api = getRuntimeChrome();
  if (!api?.permissions?.contains) {
    return Promise.resolve(true);
  }
  return chromePermissionsCall('contains', {
    origins: [resolved.pattern],
  });
}

export function requestServerHostPermission(
  serverUrl: string,
  locale: AppLocale = 'zh-CN',
): Promise<{ granted: boolean; error?: string }> {
  if (!isChromeExtensionRuntime()) return Promise.resolve({ granted: true });
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) {
    return Promise.resolve({
      granted: false,
      error:
        resolved.error ||
        (locale === 'en-US'
          ? 'Invalid server URL format; unable to request host permission.'
          : '服务器地址格式无效，无法申请扩展域名访问权限'),
    });
  }
  if (!resolved.pattern) {
    return Promise.resolve({ granted: true });
  }

  const api = getRuntimeChrome();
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
          error:
            locale === 'en-US'
              ? 'Host permission was not granted. Please click "Allow" in the browser permission prompt and try again.'
              : '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
        },
  );
}

export async function removeExtensionHostPermission(
  oldServerUrl: string,
  activeServerUrl?: string,
): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return false;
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

  const api = getRuntimeChrome();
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

export async function runWithTemporaryHostPermission<T>(
  serverUrl: string,
  task: () => Promise<T>,
  options?: {
    savedServerUrl?: string;
    getSavedServerUrl?: () => string;
    locale?: AppLocale;
  },
): Promise<TemporaryHostPermissionResult<T>> {
  if (!isChromeExtensionRuntime()) {
    const result = await task();
    return { granted: true, result, temporaryGrantRevoked: false };
  }

  const locale = options?.locale ?? 'zh-CN';
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) {
    return {
      granted: false,
      error:
        resolved.error ||
        (locale === 'en-US'
          ? 'Invalid server URL format; unable to request host permission.'
          : '服务器地址格式无效，无法申请扩展域名访问权限'),
      temporaryGrantRevoked: false,
    };
  }

  if (!resolved.pattern) {
    const result = await task();
    return { granted: true, result, temporaryGrantRevoked: false };
  }

  // Zero preceding await so Transient User Activation is strictly preserved.
  const hadBeforePromise = hasExtensionHostPermission(serverUrl);
  const requestPromise = requestServerHostPermission(serverUrl, locale);

  const [hadBefore, permOutcome] = await Promise.all([hadBeforePromise, requestPromise]);
  if (!permOutcome.granted) {
    return {
      granted: false,
      error:
        permOutcome.error ||
        (locale === 'en-US'
          ? 'Host permission was not granted. Please click "Allow" and try again.'
          : '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试'),
      temporaryGrantRevoked: false,
    };
  }

  let temporaryGrantRevoked = false;
  let result: T;
  try {
    result = await task();
  } finally {
    if (!hadBefore) {
      const activeSavedUrl =
        options?.getSavedServerUrl?.() ?? options?.savedServerUrl ?? readLocalServerBaseUrl();
      temporaryGrantRevoked = await removeExtensionHostPermission(serverUrl, activeSavedUrl);
    }
  }

  return {
    granted: true,
    result,
    temporaryGrantRevoked,
  };
}

export async function listGrantedExtensionPermissions(): Promise<GrantedExtensionPermissionsSnapshot> {
  if (!isChromeExtensionRuntime()) {
    return { permissions: [], origins: [], customOrigins: [] };
  }

  const api = getRuntimeChrome();
  const permissionsApi = api?.permissions;
  const getAllFn = permissionsApi?.getAll;
  if (!permissionsApi || typeof getAllFn !== 'function') {
    return { permissions: [], origins: [], customOrigins: [] };
  }

  const snapshot = await callChromeSafe<ChromePermissionsRequest>(
    (cb) => getAllFn.call(permissionsApi, (res) => cb(res ?? {})),
    {},
  );

  const permissions = Array.isArray(snapshot.permissions)
    ? [...new Set(snapshot.permissions.filter((p): p is string => typeof p === 'string'))]
    : [];
  const origins = Array.isArray(snapshot.origins)
    ? [...new Set(snapshot.origins.filter((o): o is string => typeof o === 'string'))]
    : [];
  const customOrigins = origins.filter(
    (origin) => !DEFAULT_PERMITTED_HOSTS.has(origin.trim().toLowerCase()),
  );

  return { permissions, origins, customOrigins };
}

export function hasOptionalExtensionPermission(
  permission: OptionalExtensionApiPermission,
): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return Promise.resolve(false);
  const api = getRuntimeChrome();
  if (!api?.permissions?.contains) {
    return Promise.resolve(false);
  }
  return chromePermissionsCall('contains', { permissions: [permission] });
}

/**
 * Request an optional extension API permission directly inside a click handler.
 * IMPORTANT: Executes zero preceding `await` before `chrome.permissions.request(...)`
 * so the browser's Transient User Activation is strictly preserved.
 */
export function requestOptionalExtensionPermission(
  permission: OptionalExtensionApiPermission,
): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return Promise.resolve(false);
  const api = getRuntimeChrome();
  if (!api?.permissions?.request) {
    return Promise.resolve(false);
  }
  return chromePermissionsCall('request', { permissions: [permission] });
}

export async function revokeOptionalExtensionPermission(
  permission: OptionalExtensionApiPermission,
): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return false;
  const api = getRuntimeChrome();
  if (!api?.permissions?.remove) return false;
  return chromePermissionsCall('remove', { permissions: [permission] });
}

export async function revokeOptionalHostOriginPattern(originPattern: string): Promise<boolean> {
  if (!isChromeExtensionRuntime()) return false;
  const trimmed = typeof originPattern === 'string' ? originPattern.trim() : '';
  if (!trimmed || DEFAULT_PERMITTED_HOSTS.has(trimmed.toLowerCase())) {
    return false;
  }
  const api = getRuntimeChrome();
  if (!api?.permissions?.remove) return false;
  return chromePermissionsCall('remove', { origins: [trimmed] });
}

/**
 * Check Firefox 140+ AMO `data_collection_permissions` consent via
 * `permissions.contains({ data_collection })`.
 * Safely degrades to `{ supported: false, granted: true }` on Chromium, non-extension runtimes,
 * or older browsers that reject the `data_collection` schema key.
 */
export async function checkFirefoxDataCollectionPermission(
  categories: readonly FirefoxDataCollectionCategory[],
): Promise<FirefoxDataCollectionPermissionCheckResult> {
  const cleaned = [...new Set(categories.map((c) => c.trim()).filter(Boolean))];
  if (cleaned.length === 0 || !isChromeExtensionRuntime()) {
    return { supported: false, granted: true };
  }

  const api = getRuntimeChrome();
  const isFirefoxRuntime =
    typeof api?.runtime?.getURL === 'function' &&
    api.runtime.getURL('').toLowerCase().startsWith('moz-extension:');
  if (!isFirefoxRuntime) {
    return { supported: false, granted: true };
  }

  const permissionsApi = api?.permissions as
    | {
        contains?: (
          req: { data_collection?: string[] },
          cb?: (result: boolean) => void,
        ) => Promise<boolean> | undefined;
      }
    | undefined;

  if (typeof permissionsApi?.contains !== 'function') {
    return { supported: false, granted: true };
  }

  try {
    const granted = await callChromeCallbackOrPromise<boolean>(
      (cb) => permissionsApi.contains?.({ data_collection: cleaned }, (res) => cb(Boolean(res))),
      'permissions.contains(data_collection) unsupported',
    );
    return { supported: true, granted: Boolean(granted) };
  } catch {
    return { supported: false, granted: true };
  }
}

/**
 * Reuses `@webdesk/shared/server-probe`'s `revokeRemoteSessionBestEffort` so HTTP 5xx/404
 * responses accurately return `false` instead of falsely claiming remote revocation succeeded.
 */
export function revokeRemoteSessionBestEffort(
  serverUrl: string,
  token?: string | null,
  options?: number | { timeoutMs?: number },
): Promise<boolean> {
  const timeoutMs = typeof options === 'number' ? options : (options?.timeoutMs ?? 2500);
  return sharedRevokeRemoteSessionBestEffort(serverUrl, token, timeoutMs);
}

export async function clearExtensionStoredMetadataUser(
  fallbackMeta: ExtensionMetadata | null = null,
): Promise<ExtensionMetadata | null> {
  if (!isChromeExtensionRuntime()) return null;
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

  await chromeStorageLocalSetAsync({ [EXTENSION_STORAGE_KEYS.META]: nextMeta }).catch(() => {});
  return baseMeta ? nextMeta : null;
}

export async function invalidatePopupHealthCacheInSession(): Promise<void> {
  if (!isChromeExtensionRuntime() || !isChromeStorageSessionAvailable()) {
    return;
  }
  await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE).catch(() => {});
}

export async function switchServerEndpointWithCleanup(
  nextRawUrl: string,
  options?: {
    previousServerUrl?: string;
    currentAuthToken?: string | null;
    logoutTimeoutMs?: number;
  },
): Promise<{
  previousUrl: string;
  persistedUrl: string;
  originChanged: boolean;
  hadActiveSession: boolean;
  hostPermissionRemoved: boolean;
  clearedMeta: ExtensionMetadata | null;
}> {
  const inExtension = isChromeExtensionRuntime();
  let previousUrl =
    options?.previousServerUrl !== undefined
      ? normalizeServerBaseUrl(options.previousServerUrl)
      : readLocalServerBaseUrl();

  if (inExtension && !previousUrl) {
    const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.SERVER_URL]);
    const rawStoredUrl = stored[EXTENSION_STORAGE_KEYS.SERVER_URL];
    previousUrl =
      typeof rawStoredUrl === 'string' && rawStoredUrl.trim()
        ? normalizeServerBaseUrl(rawStoredUrl)
        : DEFAULT_OFFICIAL_SERVER_URL;
  }

  const normalizedNext = normalizeServerBaseUrl(nextRawUrl);
  const persistedUrl = normalizedNext || DEFAULT_OFFICIAL_SERVER_URL;
  const originChanged =
    extractOriginForComparison(previousUrl) !== extractOriginForComparison(persistedUrl);

  let hadActiveSession = false;
  let hostPermissionRemoved = false;
  let clearedMeta: ExtensionMetadata | null = null;

  if (originChanged) {
    const authSnapshot = await readExtensionAuthTokenAndMode();
    const oldToken = options?.currentAuthToken?.trim() || authSnapshot.token;
    hadActiveSession = Boolean(oldToken);

    try {
      if (oldToken) {
        await revokeRemoteSessionBestEffort(previousUrl, oldToken, {
          timeoutMs: options?.logoutTimeoutMs ?? 2500,
        });
      }
    } finally {
      writeLocalServerBaseUrl(persistedUrl);
      clearLocalAccountPrivacyCaches({
        clearUserScopedCaches: authSnapshot.mode === 'session',
      });
      if (inExtension) {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: persistedUrl,
        }).catch(() => {});
        await clearExtensionAuthTokenEverywhere();
        await invalidatePopupHealthCacheInSession();
        clearedMeta = await clearExtensionStoredMetadataUser();
        hostPermissionRemoved = await removeExtensionHostPermission(previousUrl, persistedUrl);
      }
    }
  } else {
    writeLocalServerBaseUrl(persistedUrl);
    if (inExtension) {
      await chromeStorageLocalSetAsync({
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: persistedUrl,
      }).catch(() => {});
      await invalidatePopupHealthCacheInSession();
    }
  }

  return {
    previousUrl,
    persistedUrl,
    originChanged,
    hadActiveSession,
    hostPermissionRemoved,
    clearedMeta,
  };
}

export async function readExtensionContextMenuEnabled(): Promise<boolean> {
  if (!isChromeExtensionRuntime()) {
    return true;
  }
  const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]);
  return normalizeExtensionContextMenuEnabled(stored[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]);
}

export async function setExtensionContextMenuEnabled(enabled: boolean): Promise<boolean> {
  const normalized = normalizeExtensionContextMenuEnabled(enabled);
  if (isChromeExtensionRuntime()) {
    await chromeStorageLocalSetAsync({
      [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: normalized,
    });
  }
  return normalized;
}

export { isDefaultPermittedServer };
