import {
  chromeStorageLocalGet,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  chromeStorageSessionGet,
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  decodeJwtPayload,
  EXTENSION_STORAGE_KEYS,
  type ExtensionAuthStorageMode,
  isChromeStorageSessionAvailable,
  normalizeExtensionAuthStorageMode,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import {
  chromeStorageRemove,
  chromeStorageSet,
  isChromeExtension,
  setLastMirroredUser,
} from './chromeRuntime.ts';

let inMemoryAuthToken: string | null = null;
let currentAuthStorageMode: ExtensionAuthStorageMode = 'local';

const authStorageModeListeners = new Set<(mode: ExtensionAuthStorageMode) => void>();

export function extractCleanToken(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export function purgePlaintextLocalStorageToken(): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.removeItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
  } catch {
    // Ignore storage errors
  }
}

export function setInternalAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getInternalAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setInternalAuthStorageMode(mode: ExtensionAuthStorageMode): void {
  currentAuthStorageMode = mode;
}

export function notifyAuthStorageModeListeners(mode: ExtensionAuthStorageMode): void {
  for (const listener of authStorageModeListeners) {
    try {
      listener(mode);
    } catch {
      // Isolate listener errors
    }
  }
}

/**
 * Subscribe to in-process auth storage mode changes (emitted by `setAuthStorageMode`
 * and mirrored by `subscribeExtensionStorageChanges`).
 */
export function onAuthStorageModeChange(
  listener: (mode: ExtensionAuthStorageMode) => void,
): () => void {
  authStorageModeListeners.add(listener);
  return () => {
    authStorageModeListeners.delete(listener);
  };
}

const SESSION_PRIVACY_LOCAL_PREFIXES: readonly string[] = [
  WEB_STORAGE_KEYS.USER_CONFIG_PREFIX,
  WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX,
  WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX,
];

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

/**
 * Synchronously clear `window.localStorage['webdesk_bound_user_id_v1']` so logged-out sessions
 * never flash a previous user's cached desktop, and optionally sweep account-scoped local
 * caches (`webdesk_user_config_v1:*`, `webdesk_ai_sessions_v1:*`, `webdesk_ai_config_v1:*`)
 * in `'session'` privacy mode (public/shared computers).
 *
 * When `preserveUserId` is supplied, preserves only that active user's caches and purges
 * all stale / other-account user-scoped localStorage entries.
 */
export function clearLocalAccountPrivacyCaches(options?: {
  clearUserScopedCaches?: boolean;
  preserveUserId?: string | null;
}): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const ls = window.localStorage;
    const preserveId =
      typeof options?.preserveUserId === 'string' && options.preserveUserId.trim()
        ? options.preserveUserId.trim()
        : null;
    const boundUserId =
      typeof ls.getItem === 'function' ? ls.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID) : null;

    if (!preserveId || (boundUserId && boundUserId.trim() !== preserveId)) {
      ls.removeItem(WEB_STORAGE_KEYS.BOUND_USER_ID);
    }

    if (!options?.clearUserScopedCaches) {
      return;
    }

    const keysToDelete: string[] = [];
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (typeof key !== 'string') continue;
        const matchedPrefix = SESSION_PRIVACY_LOCAL_PREFIXES.find((prefix) =>
          key.startsWith(prefix),
        );
        if (!matchedPrefix) continue;
        if (preserveId && key === `${matchedPrefix}${preserveId}`) {
          continue;
        }
        keysToDelete.push(key);
      }
    } else if (!preserveId && typeof boundUserId === 'string' && boundUserId.trim()) {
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
 * Switch JWT persistence between `'local'` (`chrome.storage.local`, default) and
 * `'session'` (`chrome.storage.session`, auto-logout when browser closes), safely
 * migrating any active JWT to the target storage area, wiping the old area,
 * proactively purging stale/other-account local caches on `'session'` mode, and
 * notifying in-process `onAuthStorageModeChange` listeners.
 */
export async function setAuthStorageMode(nextMode: ExtensionAuthStorageMode): Promise<{
  mode: ExtensionAuthStorageMode;
  token: string | null;
}> {
  const mode = normalizeExtensionAuthStorageMode(nextMode);

  if (!isChromeExtension()) {
    currentAuthStorageMode = mode;
    if (mode === 'session') {
      const keepUserId = extractUserIdFromToken(inMemoryAuthToken);
      clearLocalAccountPrivacyCaches({
        clearUserScopedCaches: true,
        preserveUserId: keepUserId,
      });
    }
    notifyAuthStorageModeListeners(mode);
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

  purgePlaintextLocalStorageToken();
  currentAuthStorageMode = mode;
  inMemoryAuthToken = activeToken;
  notifyAuthStorageModeListeners(mode);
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
