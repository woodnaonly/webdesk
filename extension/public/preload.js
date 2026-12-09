/**
 * WebDesk Chrome MV3 New Tab Early Preload Script (strictly external for `script-src 'self'`).
 * Starts reading lightweight boot keys from `chrome.storage.local` / `chrome.storage.session`
 * in `<head>` in parallel with module graph evaluation; pending bookmark items
 * (`webdesk_pending_add:*`) are drained asynchronously under a cross-tab Web Lock by
 * `consumePendingExtensionAdds`.
 */
(() => {
  const PRELOAD_LOCAL_KEYS = [
    'webdesk_server_url',
    'webdesk_auth_token',
    'webdesk_auth_storage_mode',
  ];
  const PRELOAD_SESSION_KEYS = ['webdesk_auth_token'];
  const BOUND_USER_ID_KEY = 'webdesk_bound_user_id_v1';
  const SESSION_PRIVACY_PREFIXES = [
    'webdesk_user_config_v1:',
    'webdesk_ai_sessions_v1:',
    'webdesk_ai_config_v1:',
  ];

  function normalizeServerBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return '';
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    let pathname = parsed.pathname.replace(/\/+$/, '');
    while (/\/api(?:\/v1)?$/i.test(pathname)) {
      pathname = pathname.replace(/\/api(?:\/v1)?$/i, '').replace(/\/+$/, '');
    }
    return parsed.origin + pathname;
  }

  function clearBoundUserAndSessionCaches(clearUserScopedCaches) {
    try {
      const ls = window.localStorage;
      if (!ls) return;
      const boundUserId = typeof ls.getItem === 'function' ? ls.getItem(BOUND_USER_ID_KEY) : null;
      ls.removeItem(BOUND_USER_ID_KEY);
      if (!clearUserScopedCaches) return;

      const keysToDelete = [];
      if (typeof ls.length === 'number' && typeof ls.key === 'function') {
        for (let i = 0; i < ls.length; i += 1) {
          const key = ls.key(i);
          if (typeof key !== 'string') continue;
          for (let p = 0; p < SESSION_PRIVACY_PREFIXES.length; p += 1) {
            if (key.indexOf(SESSION_PRIVACY_PREFIXES[p]) === 0) {
              keysToDelete.push(key);
              break;
            }
          }
        }
      } else if (typeof boundUserId === 'string' && boundUserId.trim()) {
        const cleanId = boundUserId.trim();
        for (let j = 0; j < SESSION_PRIVACY_PREFIXES.length; j += 1) {
          keysToDelete.push(SESSION_PRIVACY_PREFIXES[j] + cleanId);
        }
      }

      for (let d = 0; d < keysToDelete.length; d += 1) {
        ls.removeItem(keysToDelete[d]);
      }
    } catch (_err) {
      // Ignore storage quota or security errors
    }
  }

  function preHydrateLocalStorage(items) {
    if (!items || typeof items !== 'object') return;
    try {
      const rawUrl = items.webdesk_server_url;
      const normalizedUrl = normalizeServerBaseUrl(rawUrl);
      if (normalizedUrl) {
        window.localStorage.setItem('webdesk_server_url', normalizedUrl);
      }
      // Never write plaintext JWT into localStorage; keep it solely in __WEBDESK_PRELOAD__ memory
      // for extensionBridge hydration and actively remove any legacy plaintext entry.
      window.localStorage.removeItem('webdesk_auth_token');
    } catch (_err) {
      // Ignore storage quota or security errors
    }
  }

  let cachedPayloadRef = null;

  function clearPreloadSensitiveRefs() {
    if (cachedPayloadRef && typeof cachedPayloadRef === 'object') {
      delete cachedPayloadRef.webdesk_auth_token;
    }
    cachedPayloadRef = null;
  }

  function attachCleanupHelper(target) {
    if (!target || (typeof target !== 'object' && typeof target !== 'function')) {
      return target;
    }
    try {
      Object.defineProperty(target, 'clearSensitive', {
        value: clearPreloadSensitiveRefs,
        configurable: true,
        writable: true,
        enumerable: false,
      });
    } catch (_err) {
      // Ignore if non-extensible
    }
    return target;
  }

  function buildErrorPayload(reason) {
    const payload = { __preloadError: true };
    if (typeof reason === 'string' && reason.length > 0) {
      Object.defineProperty(payload, '__preloadErrorMessage', {
        value: reason,
        configurable: true,
        enumerable: false,
      });
    }
    return attachCleanupHelper(payload);
  }

  function readStorageAreaSafe(chromeApi, area, keys) {
    if (!area || typeof area.get !== 'function') {
      return Promise.resolve({ ok: false, error: 'storage area unavailable', data: {} });
    }
    return new Promise((resolve) => {
      let settled = false;
      function finishOk(data) {
        if (settled) return;
        settled = true;
        if (!data || typeof data !== 'object') {
          resolve({ ok: false, error: 'storage.get returned non-object', data: {} });
          return;
        }
        resolve({ ok: true, error: '', data });
      }
      function finishErr(reason) {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: reason, data: {} });
      }
      try {
        const maybePromise = area.get(keys, (items) => {
          const lastErr = chromeApi?.runtime?.lastError;
          if (lastErr) {
            finishErr(lastErr.message || 'storage.get runtime.lastError');
            return;
          }
          finishOk(items);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finishOk, (err) => {
            finishErr(
              err && typeof err.message === 'string' ? err.message : 'storage.get rejected',
            );
          });
        }
      } catch (err) {
        finishErr(err && typeof err.message === 'string' ? err.message : 'storage.get threw');
      }
    });
  }

  function startChromeStoragePreload() {
    const chromeApi = typeof globalThis !== 'undefined' ? globalThis.chrome : undefined;
    const localArea = chromeApi?.storage?.local;
    const sessionArea = chromeApi?.storage?.session;
    if (!localArea || typeof localArea.get !== 'function') {
      return Promise.resolve(buildErrorPayload('chrome.storage.local unavailable'));
    }

    const localPromise = readStorageAreaSafe(chromeApi, localArea, PRELOAD_LOCAL_KEYS);
    const sessionPromise =
      sessionArea && typeof sessionArea.get === 'function'
        ? readStorageAreaSafe(chromeApi, sessionArea, PRELOAD_SESSION_KEYS)
        : Promise.resolve({ ok: false, error: 'chrome.storage.session unavailable', data: {} });

    return Promise.all([localPromise, sessionPromise]).then((results) => {
      const localResult = results[0];
      const sessionResult = results[1];
      if (!localResult.ok) {
        return buildErrorPayload(localResult.error || 'chrome.storage.local.get failed');
      }

      const safeData = Object.assign({}, localResult.data);
      const storageMode = safeData.webdesk_auth_storage_mode === 'session' ? 'session' : 'local';
      safeData.webdesk_auth_storage_mode = storageMode;

      let hasActiveToken = false;
      let preloadSessionResolved = true;
      if (storageMode === 'session') {
        if (!sessionResult.ok) {
          delete safeData.webdesk_auth_token;
          hasActiveToken = false;
          preloadSessionResolved = false;
        } else if (
          typeof sessionResult.data.webdesk_auth_token === 'string' &&
          sessionResult.data.webdesk_auth_token.trim()
        ) {
          safeData.webdesk_auth_token = sessionResult.data.webdesk_auth_token.trim();
          hasActiveToken = true;
          preloadSessionResolved = true;
        } else {
          delete safeData.webdesk_auth_token;
          hasActiveToken = false;
          preloadSessionResolved = true;
        }
      } else if (
        typeof safeData.webdesk_auth_token === 'string' &&
        safeData.webdesk_auth_token.trim()
      ) {
        safeData.webdesk_auth_token = safeData.webdesk_auth_token.trim();
        hasActiveToken = true;
      } else {
        delete safeData.webdesk_auth_token;
        hasActiveToken = false;
      }

      if (storageMode === 'session') {
        if (sessionResult.ok && !hasActiveToken) {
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
    });
  }

  // Purge any historical plaintext JWT from localStorage immediately.
  try {
    window.localStorage.removeItem('webdesk_auth_token');
  } catch (_err) {
    // Ignore
  }

  const preloadPromise = attachCleanupHelper(startChromeStoragePreload());
  globalThis.__WEBDESK_PRELOAD__ = preloadPromise;
  globalThis.__WEBDESK_CLEAR_PRELOAD__ = () => {
    clearPreloadSensitiveRefs();
    globalThis.__WEBDESK_PRELOAD__ = undefined;
  };
})();
