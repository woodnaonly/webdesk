/**
 * WebDesk Chrome MV3 New Tab Early Preload Script (strictly external for `script-src 'self'`).
 * Starts reading lightweight boot keys from `chrome.storage.local` in `<head>` in parallel
 * with module graph evaluation; pending bookmark items (`webdesk_pending_add:*`) are drained
 * asynchronously under a cross-tab Web Lock by `consumePendingExtensionAdds`.
 */
(function () {
  var PRELOAD_KEYS = [
    'webdesk_server_url',
    'webdesk_auth_token',
    'webdesk_potato_detect_v1',
  ];

  function applyPotatoIfNeeded(rawValue) {
    if (!rawValue) return;
    try {
      var parsed = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
      if (parsed && parsed.isSoftware === true) {
        document.documentElement.classList.add('potato');
      }
    } catch (_err) {
      // Ignore malformed potato cache
    }
  }

  function preHydrateLocalStorage(items) {
    if (!items || typeof items !== 'object') return;
    try {
      var rawUrl = items.webdesk_server_url;
      if (typeof rawUrl === 'string' && rawUrl.trim()) {
        window.localStorage.setItem(
          'webdesk_server_url',
          rawUrl.trim().replace(/\/+$/, ''),
        );
      }
      // Never write plaintext JWT into localStorage; keep it solely in __WEBDESK_PRELOAD__ memory
      // for extensionBridge hydration and actively remove any legacy plaintext entry.
      window.localStorage.removeItem('webdesk_auth_token');
      if (items.webdesk_potato_detect_v1) {
        applyPotatoIfNeeded(items.webdesk_potato_detect_v1);
      }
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

  function startChromeStoragePreload() {
    var chromeApi = typeof globalThis !== 'undefined' ? globalThis.chrome : undefined;
    var localArea = chromeApi && chromeApi.storage && chromeApi.storage.local;
    if (!localArea || typeof localArea.get !== 'function') {
      return Promise.resolve(buildErrorPayload('chrome.storage.local unavailable'));
    }

    return new Promise(function (resolve) {
      var settled = false;

      function finishSuccess(data) {
        if (settled) return;
        settled = true;
        if (!data || typeof data !== 'object') {
          resolve(buildErrorPayload('chrome.storage.local.get returned non-object'));
          return;
        }
        var safeData = Object.assign({}, data);
        cachedPayloadRef = safeData;
        attachCleanupHelper(safeData);
        preHydrateLocalStorage(safeData);
        resolve(safeData);
      }

      function finishError(reason) {
        if (settled) return;
        settled = true;
        resolve(buildErrorPayload(reason));
      }

      try {
        var maybePromise = localArea.get(PRELOAD_KEYS, function (items) {
          var lastErr = chromeApi && chromeApi.runtime && chromeApi.runtime.lastError;
          if (lastErr) {
            finishError(lastErr.message || 'chrome.storage.local.get runtime.lastError');
            return;
          }
          finishSuccess(items);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finishSuccess, function (err) {
            finishError(
              err && typeof err.message === 'string'
                ? err.message
                : 'chrome.storage.local.get rejected',
            );
          });
        }
      } catch (err) {
        finishError(
          err && typeof err.message === 'string'
            ? err.message
            : 'chrome.storage.local.get threw',
        );
      }
    });
  }

  // Apply cached potato class synchronously before first paint if previously detected,
  // and purge any historical plaintext JWT from localStorage immediately.
  try {
    window.localStorage.removeItem('webdesk_auth_token');
    var rawPotato = window.localStorage.getItem('webdesk_potato_detect_v1');
    if (rawPotato) {
      applyPotatoIfNeeded(rawPotato);
    }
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
