/**
 * WebDesk Chrome MV3 New Tab Early Preload Script (strictly external for `script-src 'self'`).
 * Starts reading lightweight boot keys from `chrome.storage.local` / `chrome.storage.session`
 * in `<head>` in parallel with module graph evaluation; pending bookmark items
 * (`webdesk_pending_add:*`) are drained asynchronously under a cross-tab Web Lock by
 * `consumePendingExtensionAdds`.
 */
(function () {
  var PRELOAD_LOCAL_KEYS = [
    'webdesk_server_url',
    'webdesk_auth_token',
    'webdesk_auth_storage_mode',
  ];
  var PRELOAD_SESSION_KEYS = ['webdesk_auth_token'];
  var BOUND_USER_ID_KEY = 'webdesk_bound_user_id_v1';
  var SESSION_PRIVACY_PREFIXES = [
    'webdesk_user_config_v1:',
    'webdesk_ai_sessions_v1:',
    'webdesk_ai_config_v1:',
  ];

  function normalizeServerBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    var trimmed = rawUrl.trim();
    if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return '';
    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    var pathname = parsed.pathname.replace(/\/+$/, '');
    while (/\/api(?:\/v1)?$/i.test(pathname)) {
      pathname = pathname.replace(/\/api(?:\/v1)?$/i, '').replace(/\/+$/, '');
    }
    return parsed.origin + pathname;
  }

  function clearBoundUserAndSessionCaches(clearUserScopedCaches) {
    try {
      var ls = window.localStorage;
      if (!ls) return;
      var boundUserId = typeof ls.getItem === 'function' ? ls.getItem(BOUND_USER_ID_KEY) : null;
      ls.removeItem(BOUND_USER_ID_KEY);
      if (!clearUserScopedCaches) return;

      var keysToDelete = [];
      if (typeof ls.length === 'number' && typeof ls.key === 'function') {
        for (var i = 0; i < ls.length; i += 1) {
          var key = ls.key(i);
          if (typeof key !== 'string') continue;
          for (var p = 0; p < SESSION_PRIVACY_PREFIXES.length; p += 1) {
            if (key.indexOf(SESSION_PRIVACY_PREFIXES[p]) === 0) {
              keysToDelete.push(key);
              break;
            }
          }
        }
      } else if (typeof boundUserId === 'string' && boundUserId.trim()) {
        var cleanId = boundUserId.trim();
        for (var j = 0; j < SESSION_PRIVACY_PREFIXES.length; j += 1) {
          keysToDelete.push(SESSION_PRIVACY_PREFIXES[j] + cleanId);
        }
      }

      for (var d = 0; d < keysToDelete.length; d += 1) {
        ls.removeItem(keysToDelete[d]);
      }
    } catch (_err) {
      // Ignore storage quota or security errors
    }
  }

  function preHydrateLocalStorage(items) {
    if (!items || typeof items !== 'object') return;
    try {
      var rawUrl = items.webdesk_server_url;
      var normalizedUrl = normalizeServerBaseUrl(rawUrl);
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

  var cachedPayloadRef = null;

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
    var payload = { __preloadError: true };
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
    return new Promise(function (resolve) {
      var settled = false;
      function finishOk(data) {
        if (settled) return;
        settled = true;
        if (!data || typeof data !== 'object') {
          resolve({ ok: false, error: 'storage.get returned non-object', data: {} });
          return;
        }
        resolve({ ok: true, error: '', data: data });
      }
      function finishErr(reason) {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: reason, data: {} });
      }
      try {
        var maybePromise = area.get(keys, function (items) {
          var lastErr = chromeApi && chromeApi.runtime && chromeApi.runtime.lastError;
          if (lastErr) {
            finishErr(lastErr.message || 'storage.get runtime.lastError');
            return;
          }
          finishOk(items);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finishOk, function (err) {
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
    var chromeApi = typeof globalThis !== 'undefined' ? globalThis.chrome : undefined;
    var localArea = chromeApi && chromeApi.storage && chromeApi.storage.local;
    var sessionArea = chromeApi && chromeApi.storage && chromeApi.storage.session;
    if (!localArea || typeof localArea.get !== 'function') {
      return Promise.resolve(buildErrorPayload('chrome.storage.local unavailable'));
    }

    var localPromise = readStorageAreaSafe(chromeApi, localArea, PRELOAD_LOCAL_KEYS);
    var sessionPromise =
      sessionArea && typeof sessionArea.get === 'function'
        ? readStorageAreaSafe(chromeApi, sessionArea, PRELOAD_SESSION_KEYS)
        : Promise.resolve({ ok: false, error: 'chrome.storage.session unavailable', data: {} });

    return Promise.all([localPromise, sessionPromise]).then(function (results) {
      var localResult = results[0];
      var sessionResult = results[1];
      if (!localResult.ok) {
        return buildErrorPayload(localResult.error || 'chrome.storage.local.get failed');
      }

      var safeData = Object.assign({}, localResult.data);
      var storageMode =
        safeData.webdesk_auth_storage_mode === 'session' ? 'session' : 'local';
      safeData.webdesk_auth_storage_mode = storageMode;

      var hasActiveToken = false;
      if (storageMode === 'session') {
        if (
          sessionResult.ok &&
          typeof sessionResult.data.webdesk_auth_token === 'string' &&
          sessionResult.data.webdesk_auth_token.trim()
        ) {
          safeData.webdesk_auth_token = sessionResult.data.webdesk_auth_token.trim();
          hasActiveToken = true;
        } else {
          delete safeData.webdesk_auth_token;
          hasActiveToken = false;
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

      if (!hasActiveToken) {
        clearBoundUserAndSessionCaches(storageMode === 'session');
      }

      Object.defineProperty(safeData, '__preloadSessionResolved', {
        value: true,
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

  var preloadPromise = attachCleanupHelper(startChromeStoragePreload());
  globalThis.__WEBDESK_PRELOAD__ = preloadPromise;
  globalThis.__WEBDESK_CLEAR_PRELOAD__ = function () {
    clearPreloadSensitiveRefs();
    globalThis.__WEBDESK_PRELOAD__ = undefined;
  };
})();
