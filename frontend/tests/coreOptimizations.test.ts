import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ITEM_SIZES as SHARED_ITEM_SIZES } from '@webdesk/shared';

import {
  ApiError,
  apiRequest,
  apiUpload,
  executeFetch,
  notifySessionExpired,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
  resetSessionExpiredLockForTests,
} from '../src/api/client.ts';
import { aiApi } from '../src/api/endpoints.ts';
import { streamSseRequest } from '../src/api/sseClient.ts';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import {
  connectCloudSyncEngine,
  disconnectCloudSyncEngine,
  hasPendingLocalPersistence,
  scheduleLocalPersistence,
  type CloudSyncStoreSlice,
} from '../src/store/desktop/cloudSyncEngine.ts';
import { setAuthToken } from '../src/utils/extensionBridge.ts';
import { ITEM_SIZES as LAYOUT_ITEM_SIZES } from '../src/utils/layout.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC = path.resolve(__dirname, '../src');

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalFetch = globalThis.fetch;
const originalWindow = globalRecord.window;
const originalDocument = globalRecord.document;
const originalChrome = globalRecord.chrome;

interface ListenerTracker {
  added: Array<{ type: string; fn: unknown }>;
  removed: Array<{ type: string; fn: unknown }>;
  activeByType: Map<string, Set<(...args: unknown[]) => void>>;
  addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  removeEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  dispatch: (type: string, event?: unknown) => void;
}

function createListenerTracker(): ListenerTracker {
  const added: Array<{ type: string; fn: unknown }> = [];
  const removed: Array<{ type: string; fn: unknown }> = [];
  const activeByType = new Map<string, Set<(...args: unknown[]) => void>>();

  return {
    added,
    removed,
    activeByType,
    addEventListener(type, fn) {
      added.push({ type, fn });
      let set = activeByType.get(type);
      if (!set) {
        set = new Set();
        activeByType.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      removed.push({ type, fn });
      activeByType.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of activeByType.get(type) ?? []) {
        fn(event);
      }
    },
  };
}

function installMockDom(origin = 'https://webdesk.dyos.top') {
  const winTracker = createListenerTracker();
  const docTracker = createListenerTracker();
  const storeMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storeMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storeMap.delete(k);
    },
  };

  globalRecord.window = {
    localStorage: storage,
    sessionStorage: storage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
      search: '',
      href: origin,
    },
    addEventListener: winTracker.addEventListener,
    removeEventListener: winTracker.removeEventListener,
  };

  globalRecord.document = {
    visibilityState: 'visible',
    addEventListener: docTracker.addEventListener,
    removeEventListener: docTracker.removeEventListener,
  };

  return { winTracker, docTracker };
}

afterEach(() => {
  disconnectCloudSyncEngine();
  registerSessionAuthStatusGetter(null);
  registerSessionExpiredHandler(null);
  resetSessionExpiredLockForTests();
  setAuthToken(null);
  globalThis.fetch = originalFetch;

  if (originalWindow === undefined) {
    delete globalRecord.window;
  } else {
    globalRecord.window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete globalRecord.document;
  } else {
    globalRecord.document = originalDocument;
  }
  if (originalChrome === undefined) {
    delete globalRecord.chrome;
  } else {
    globalRecord.chrome = originalChrome;
  }
});

describe('1. executeFetch & apiUpload content-type validation', () => {
  it('validates content-type before response.json() in apiUpload and executeFetch', async () => {
    installMockDom();
    delete globalRecord.chrome;

    // Simulate a reverse-proxy HTML 413 response whose .json() would throw SyntaxError if invoked
    let jsonCalled = false;
    globalThis.fetch = async () => {
      const res = new Response('<html><body>413 Request Entity Too Large</body></html>', {
        status: 413,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
      res.json = async () => {
        jsonCalled = true;
        throw new SyntaxError('Unexpected token <');
      };
      return res;
    };

    const form = new FormData();
    form.append('purpose', 'wallpaper');
    await assert.rejects(
      () => apiUpload('/upload', form),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 413 &&
        err.message.includes('文件上传失败 (HTTP 413)'),
    );
    assert.equal(
      jsonCalled,
      false,
      'apiUpload must reject non-JSON before calling response.json()',
    );

    // Simulate HTTP 200 non-JSON response (e.g. misconfigured proxy returning HTML)
    jsonCalled = false;
    globalThis.fetch = async () => {
      const res = new Response('<html>OK</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
      res.json = async () => {
        jsonCalled = true;
        return {};
      };
      return res;
    };

    await assert.rejects(
      () => apiUpload('/upload', form),
      (err: unknown) =>
        err instanceof ApiError && err.status === 200 && err.message.includes('非 JSON'),
    );
    assert.equal(jsonCalled, false);

    // Simulate non-JSON 401 on executeFetch -> triggers session expired without calling response.json()
    let expiredCalls = 0;
    registerSessionAuthStatusGetter(() => true);
    registerSessionExpiredHandler(() => {
      expiredCalls += 1;
    });
    jsonCalled = false;
    globalThis.fetch = async () => {
      const res = new Response('Unauthorized', {
        status: 401,
        headers: { 'Content-Type': 'text/plain' },
      });
      res.json = async () => {
        jsonCalled = true;
        return {};
      };
      return res;
    };

    await assert.rejects(
      () =>
        executeFetch({
          path: '/config',
          fetchInit: { method: 'GET' },
          timeoutMs: 5000,
        }),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
    assert.equal(jsonCalled, false);
    assert.equal(expiredCalls, 1);
  });
});

describe('2. Concurrent 401 short-window idempotent lock in notifySessionExpired', () => {
  it('deduplicates concurrent 401 responses across parallel requests within the lock window', async () => {
    installMockDom();
    delete globalRecord.chrome;

    // 1) Bearer-token parallel 401 storm: all requests start with hadToken = true
    setAuthToken('jwt-active-token');
    let authenticated = true;
    const expiredEvents: Array<string | undefined> = [];
    registerSessionAuthStatusGetter(() => authenticated);
    registerSessionExpiredHandler((msg) => {
      expiredEvents.push(msg);
      authenticated = false;
    });

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 401, message: '会话已失效' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });

    const results = await Promise.allSettled([
      apiRequest('/config'),
      apiRequest('/backups'),
      apiRequest('/wallpapers/favorites'),
      apiRequest('/uploads'),
    ]);
    assert.equal(
      results.every((r) => r.status === 'rejected'),
      true,
    );
    assert.equal(
      expiredEvents.length,
      1,
      'Concurrent 401 responses must trigger sessionExpiredHandler exactly once',
    );

    // 2) Direct rapid calls while still logged out are also suppressed within the lock window
    notifySessionExpired('duplicate-1');
    notifySessionExpired('duplicate-2');
    assert.equal(expiredEvents.length, 1);

    // 3) Even when a handler does NOT synchronously clear isAuthenticated, rapid concurrent calls still lock
    resetSessionExpiredLockForTests();
    let stickyCalls = 0;
    registerSessionAuthStatusGetter(() => true);
    registerSessionExpiredHandler(() => {
      stickyCalls += 1;
    });
    await Promise.allSettled([
      apiRequest('/config'),
      apiRequest('/backups'),
      apiRequest('/uploads'),
    ]);
    assert.equal(stickyCalls, 1);
  });
});

describe('3. SSE client early [DONE] reader.cancel() and UTF-8 streaming', () => {
  it('cancels the underlying ReadableStream reader immediately upon receiving data: [DONE]', async () => {
    installMockDom();
    delete globalRecord.chrome;

    const encoder = new TextEncoder();
    let streamCancelled = false;
    let pullCount = 0;

    globalThis.fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pullCount += 1;
          if (pullCount === 1) {
            // Split a multi-byte UTF-8 character ("你") across chunks to verify stream decoding
            const firstChunk = encoder.encode('data: {"choices":[{"delta":{"content":"你');
            controller.enqueue(firstChunk.slice(0, firstChunk.length - 1));
            return;
          }
          if (pullCount === 2) {
            const firstChunk = encoder.encode('你');
            const rest = encoder.encode(
              '好"}}]}\n\ndata: [DONE]\n\ndata: {"choices":[{"delta":{"content":"SHOULD_NOT_READ"}}]}\n\n',
            );
            const combined = new Uint8Array(1 + rest.length);
            combined[0] = firstChunk[firstChunk.length - 1];
            combined.set(rest, 1);
            controller.enqueue(combined);
            return;
          }
          // Keep stream open indefinitely if not cancelled!
        },
        cancel() {
          streamCancelled = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    };

    const chunks: string[] = [];
    let doneCount = 0;
    const errors: Error[] = [];

    await aiApi.streamChat(
      { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] },
      (delta) => chunks.push(delta),
      () => {
        doneCount += 1;
      },
      (err) => errors.push(err),
    );

    assert.deepEqual(errors, []);
    assert.equal(doneCount, 1);
    assert.equal(chunks.join(''), '你好');
    assert.equal(
      streamCancelled,
      true,
      'Receiving data: [DONE] must proactively call reader.cancel() to release the stream',
    );
  });

  it('triggers 401 session expiration cleanly in streamSseRequest', async () => {
    installMockDom();
    delete globalRecord.chrome;

    let expiredMsg: string | undefined;
    registerSessionAuthStatusGetter(() => true);
    registerSessionExpiredHandler((msg) => {
      expiredMsg = msg;
    });

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 401, message: 'SSE 鉴权失效' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });

    const errors: Error[] = [];
    await streamSseRequest({
      path: '/ai/chat',
      body: { stream: true },
      onData: () => {},
      onError: (err) => errors.push(err),
    });

    assert.equal(errors.length, 1);
    assert.equal(expiredMsg, 'SSE 鉴权失效');
  });
});

describe('4. disconnectCloudSyncEngine symmetrical listener cleanup & shared ITEM_SIZES', () => {
  it('removes all 5 window/document lifecycle listeners and cancels pending timers on disconnect', () => {
    const { winTracker, docTracker } = installMockDom();

    const state: CloudSyncStoreSlice = {
      boundUserId: 'u-1',
      cloudSyncEnabled: true,
      configVersion: 1,
      lastSyncedAt: null,
      syncStatus: 'synced',
      syncError: null,
      isDirty: false,
      isPreviewMode: false,
      getDesktopConfig: () => createDefaultDesktopConfig(),
      applyRemoteConfig: () => {},
      syncNow: async () => {},
    };

    connectCloudSyncEngine({
      getState: () => state,
      setState: (patch) => {
        Object.assign(state, patch);
      },
    });

    assert.deepEqual(winTracker.added.map((e) => e.type).sort(), [
      'offline',
      'online',
      'pagehide',
      'storage',
    ]);
    assert.deepEqual(
      docTracker.added.map((e) => e.type),
      ['visibilitychange'],
    );

    // Triggering offline while connected updates state
    winTracker.dispatch('offline');
    assert.equal(state.syncStatus, 'offline');

    // Schedule pending local persistence timer to verify disconnect cancels it
    scheduleLocalPersistence();
    assert.equal(hasPendingLocalPersistence(), true);

    disconnectCloudSyncEngine();

    assert.equal(hasPendingLocalPersistence(), false);
    assert.equal(winTracker.removed.length, 4);
    assert.equal(docTracker.removed.length, 1);
    for (const type of ['offline', 'online', 'pagehide', 'storage']) {
      assert.equal(
        winTracker.activeByType.get(type)?.size ?? 0,
        0,
        `window listener '${type}' must be removed on disconnectCloudSyncEngine()`,
      );
    }
    assert.equal(
      docTracker.activeByType.get('visibilitychange')?.size ?? 0,
      0,
      'document visibilitychange listener must be removed on disconnectCloudSyncEngine()',
    );

    // Events after disconnect must no longer mutate state
    state.syncStatus = 'synced';
    winTracker.dispatch('offline');
    assert.equal(state.syncStatus, 'synced');

    // Reconnecting re-binds all 5 listeners cleanly
    connectCloudSyncEngine({
      getState: () => state,
      setState: (patch) => {
        Object.assign(state, patch);
      },
    });
    assert.equal(winTracker.activeByType.get('offline')?.size, 1);
    assert.equal(docTracker.activeByType.get('visibilitychange')?.size, 1);
  });

  it('re-exports canonical ITEM_SIZES from @webdesk/shared and keeps AppContent & settings selectors granular', () => {
    assert.strictEqual(
      LAYOUT_ITEM_SIZES,
      SHARED_ITEM_SIZES,
      'layout.ts must re-export ITEM_SIZES directly from @webdesk/shared',
    );

    const appSource = fs.readFileSync(path.join(FRONTEND_SRC, 'App.tsx'), 'utf8');
    assert.ok(appSource.includes('<DomEffectsSync />'), 'App.tsx must mount <DomEffectsSync />');
    assert.ok(
      !/useDesktopStore\(\(s\)\s*=>\s*s\.settings\.(wallpaper|dock|layout\.theme)\)/.test(
        appSource,
      ),
      'AppContent must not subscribe directly to wallpaper, dock, or theme tokens',
    );

    for (const panelFile of [
      'components/modals/settings/GeneralPanels.tsx',
      'components/modals/settings/IconAndLayoutPanels.tsx',
      'components/modals/settings/WallpaperSettingsPanel.tsx',
    ]) {
      const src = fs.readFileSync(path.join(FRONTEND_SRC, panelFile), 'utf8');
      assert.ok(
        !/useDesktopStore\(\(s\)\s*=>\s*s\.settings\)/.test(src),
        `${panelFile} must not subscribe to the whole s.settings object`,
      );
    }
  });
});
