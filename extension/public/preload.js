/**
 * WebDesk Chrome MV3 New Tab Early Preload Script (strictly external for `script-src 'self'`).
 * Starts reading `chrome.storage.local` in `<head>` in parallel with module graph evaluation.
 */
(function () {
  var PRELOAD_KEYS = [
    'webdesk_server_url',
    'webdesk_auth_token',
    'webdesk_pending_adds',
  ];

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
      var rawToken = items.webdesk_auth_token;
      if (typeof rawToken === 'string' && rawToken.trim()) {
        window.localStorage.setItem('webdesk_auth_token', rawToken.trim());
      }
    } catch (_err) {
      // Ignore storage quota or security errors
    }
  }

  function startChromeStoragePreload() {
    var chromeApi = typeof globalThis !== 'undefined' ? globalThis.chrome : undefined;
    var localArea = chromeApi && chromeApi.storage && chromeApi.storage.local;
    if (!localArea || typeof localArea.get !== 'function') {
      return Promise.resolve({});
    }

    return new Promise(function (resolve) {
      var settled = false;
      function finish(data) {
        if (settled) return;
        settled = true;
        var safeData = data && typeof data === 'object' ? data : {};
        preHydrateLocalStorage(safeData);
        resolve(safeData);
      }

      try {
        var maybePromise = localArea.get(PRELOAD_KEYS, function (items) {
          finish(items);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finish, function () {
            finish({});
          });
        }
      } catch (_err) {
        finish({});
      }
    });
  }

  // Apply cached potato class synchronously before first paint if previously detected
  try {
    var rawPotato = window.localStorage.getItem('webdesk_potato_detect_v1');
    if (rawPotato) {
      var parsedPotato = JSON.parse(rawPotato);
      if (parsedPotato && parsedPotato.isSoftware === true) {
        document.documentElement.classList.add('potato');
      }
    }
  } catch (_err) {
    // Ignore
  }

  globalThis.__WEBDESK_PRELOAD__ = startChromeStoragePreload();
})();
