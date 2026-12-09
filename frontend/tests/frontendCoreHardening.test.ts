import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';

import {
  ApiError,
  apiRequest,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
  resetSessionExpiredLockForTests,
} from '../src/api/client.ts';
import { authApi, directoryApi, searchApi, wallpaperApi, widgetApi } from '../src/api/endpoints.ts';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import {
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearLastWrittenConfigCacheForTests,
  configureReconnectBackoffForTests,
  connectCloudSyncEngine,
  executeCloudSyncNow,
  flushDirtyCloudConfigOnHide,
  hasPendingInitialHydration,
  hasPendingLocalPersistence,
  persistAndScheduleSync,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  registerInitialHydrationHandler,
  setPendingInitialHydrationState,
  type CloudSyncStoreSlice,
} from '../src/store/desktop/cloudSyncEngine.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import { useAiStore } from '../src/store/useAiStore.ts';
import { resetAuthStoreInternalsForTests, useAuthStore } from '../src/store/useAuthStore.ts';
import { useDesktopStore } from '../src/store/useDesktopStore.ts';
import type { DesktopConfig, UserProfile } from '../src/types/index.ts';
import {
  clearAllAccountScopedData,
  getAiConfigStorageKeyForUser,
  getAiSessionsStorageKeyForUser,
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  getUserCloudDirtyStorageKey,
  readAccountScopedAiSessions,
  saveAccountScopedAiSessions,
  type StorageLike,
  type StoredAiChatSession,
} from '../src/utils/accountStorage.ts';
import {
  EXT_STORAGE_KEYS,
  setAuthToken,
  type PendingExtensionBookmark,
} from '../src/utils/extensionBridge.ts';
import { setAuthStorageMode } from '../src/utils/extensionBridge/authAndServer.ts';
import {
  applyCustomFont,
  isTrustedFontStylesheetUrl,
  validateCustomFontUrl,
} from '../src/utils/fontLoader.ts';
import { extractDomain, getFaviconUrl, normalizeUrl } from '../src/utils/layout.ts';
import { toast, type ToastItem } from '../src/utils/toastBus.ts';

interface MemoryStorage extends StorageLike {
  dump: () => Record<string, string>;
}

function createMemoryStorage(): MemoryStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function createQuotaLimitedStorage(maxChars: number): MemoryStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      const str = String(value);
      if (str.length > maxChars) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(key, str);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createUnsignedJwt(expSecondsFromNow: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expSecondsFromNow;
  const payload = Buffer.from(JSON.stringify({ sub: 'u-ext-1', exp })).toString('base64url');
  return `${header}.${payload}.sig`;
}

interface MockDomNode {
  id: string;
  tagName: string;
  rel?: string;
  href?: string;
  crossOrigin?: string;
  referrerPolicy?: string;
  textContent: string | null;
  remove: () => void;
}

function installMockBrowserEnv(origin = 'https://webdesk.dyos.top') {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const headNodes = new Map<string, MockDomNode>();
  const styleProps = new Map<string, string>();
  let bodyFontFamily = '';
  let visibilityState: 'visible' | 'hidden' = 'visible';

  const makeNode = (tagName: string): MockDomNode => {
    const node: MockDomNode = {
      id: '',
      tagName: tagName.toUpperCase(),
      textContent: '',
      remove: () => {
        if (node.id) {
          headNodes.delete(node.id);
        }
      },
    };
    return node;
  };

  const globalRecord = globalThis as unknown as Record<string, unknown>;
  globalRecord.window = {
    localStorage,
    sessionStorage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
      search: '',
      href: origin,
    },
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
  };

  globalRecord.document = {
    get visibilityState() {
      return visibilityState;
    },
    get hidden() {
      return visibilityState === 'hidden';
    },
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      docListeners.get(type)?.delete(fn);
    },
    documentElement: {
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {},
        contains: () => false,
      },
      style: {
        setProperty: (k: string, v: string) => styleProps.set(k, v),
        removeProperty: (k: string) => styleProps.delete(k),
      },
      setAttribute: () => {},
      removeAttribute: () => {},
      getAttribute: () => null,
    },
    body: {
      style: {
        get fontFamily() {
          return bodyFontFamily;
        },
        set fontFamily(v: string) {
          bodyFontFamily = v;
        },
        removeProperty: (prop: string) => {
          if (prop === 'font-family') bodyFontFamily = '';
        },
      },
    },
    head: {
      appendChild: (node: MockDomNode) => {
        if (node.id) {
          headNodes.set(node.id, node);
        }
        return node;
      },
    },
    getElementById: (id: string) => headNodes.get(id) ?? null,
    createElement: (tag: string) => makeNode(tag),
  };

  return {
    localStorage,
    sessionStorage,
    headNodes,
    styleProps,
    dispatchWindowEvent: (type: string) => {
      for (const fn of winListeners.get(type) ?? []) {
        fn();
      }
    },
    setVisibilityState: (next: 'visible' | 'hidden') => {
      visibilityState = next;
      for (const fn of docListeners.get('visibilitychange') ?? []) {
        fn();
      }
    },
  };
}

function installMockChromeExtension(initialLocal: Record<string, unknown> = {}) {
  const localMap = new Map<string, unknown>(Object.entries(initialLocal));
  const sessionMap = new Map<string, unknown>();
  const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();

  const makeArea = (store: Map<string, unknown>) => ({
    get: (keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
      const out: Record<string, unknown> = {};
      if (keys === null || keys === undefined) {
        for (const [k, v] of store.entries()) out[k] = v;
      } else if (typeof keys === 'string') {
        if (store.has(keys)) out[keys] = store.get(keys);
      } else if (Array.isArray(keys)) {
        for (const k of keys) {
          if (typeof k === 'string' && store.has(k)) out[k] = store.get(k);
        }
      }
      cb?.(out);
      return Promise.resolve(out);
    },
    set: (items: Record<string, unknown>, cb?: () => void) => {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
      cb?.();
      return Promise.resolve();
    },
    remove: (keys: string | string[], cb?: () => void) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
      cb?.();
      return Promise.resolve();
    },
  });

  const globalRecord = globalThis as unknown as Record<string, unknown>;
  globalRecord.chrome = {
    runtime: { id: 'test-ext-id' },
    storage: {
      local: makeArea(localMap),
      session: makeArea(sessionMap),
      onChanged: {
        addListener: (fn: (changes: Record<string, unknown>, area: string) => void) =>
          listeners.add(fn),
        removeListener: (fn: (changes: Record<string, unknown>, area: string) => void) =>
          listeners.delete(fn),
      },
    },
  };

  return { localMap, sessionMap, listeners };
}

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalFetch = globalThis.fetch;
const originalWindow = globalRecord.window;
const originalDocument = globalRecord.document;
const originalChrome = globalRecord.chrome;
const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function setMockNavigatorOnline(onLine: boolean): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine },
    configurable: true,
    writable: true,
  });
}

function restoreDesktopBridge() {
  connectCloudSyncEngine({
    getState: () => useDesktopStore.getState(),
    setState: (patch) => useDesktopStore.setState(patch),
  });
}

afterEach(() => {
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  configureReconnectBackoffForTests();
  clearLastWrittenConfigCacheForTests();
  setPendingInitialHydrationState(false);
  registerInitialHydrationHandler(null);
  registerConfigConflictHandler(null);
  registerCloudSyncNotifier(null);
  registerAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);
  registerSessionAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);
  registerSessionExpiredHandler(null);
  resetSessionExpiredLockForTests();
  resetAuthStoreInternalsForTests();
  setAuthToken(null);
  restoreDesktopBridge();

  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    isInitialized: false,
    error: null,
    pendingMerge: null,
    pendingInitialHydration: false,
    pendingAuthRecovery: false,
  });
  useAiStore.getState().stopStreaming();
  useAiStore.setState({
    boundUserId: null,
    isStreaming: false,
    isSavingSettings: false,
    error: null,
    cloudSettings: null,
  });
  useDesktopStore.setState({
    boundUserId: null,
    cloudSyncEnabled: false,
    isPreviewMode: false,
    syncStatus: 'idle',
    syncError: null,
    isDirty: false,
  });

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
  if (originalNavigatorDesc) {
    Object.defineProperty(globalThis, 'navigator', originalNavigatorDesc);
  }
});

describe('1. cloudSyncEngine cross-account isolation, hide-flush 401 & 409 recovery retry', () => {
  function createSyncHarness(boundUserId: string | null) {
    let config: DesktopConfig = createDefaultDesktopConfig();
    const state: CloudSyncStoreSlice = {
      boundUserId,
      cloudSyncEnabled: true,
      configVersion: 3,
      lastSyncedAt: '2026-12-08T10:00:00Z',
      syncStatus: 'idle',
      syncError: null,
      isDirty: true,
      isPreviewMode: false,
      getDesktopConfig: () => config,
      applyRemoteConfig: (nextCfg, version, updatedAt) => {
        config = nextCfg;
        state.configVersion = version ?? state.configVersion;
        state.lastSyncedAt = updatedAt ?? '2026-12-08T10:05:00Z';
      },
      syncNow: async () => {
        await executeCloudSyncNow();
      },
    };
    connectCloudSyncEngine({
      getState: () => state,
      setState: (patch) => {
        Object.assign(state, patch);
      },
    });
    return {
      state,
      setConfig: (c: DesktopConfig) => {
        config = c;
      },
    };
  }

  it('discards in-flight runSyncLoop response when boundUserId switches mid-request', async () => {
    const { localStorage } = installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);
    registerAuthStatusGetter(() => true);

    const { state } = createSyncHarness('user-A');
    let resolvePut!: (res: Response) => void;
    globalThis.fetch = () =>
      new Promise<Response>((resolve) => {
        resolvePut = resolve;
      });

    const syncPromise = executeCloudSyncNow();
    await new Promise((r) => setTimeout(r, 10));

    // Switch active account to user-B while user-A's PUT /config is still in flight
    state.boundUserId = 'user-B';
    state.configVersion = 99;
    state.syncStatus = 'idle';
    state.isDirty = true;

    resolvePut(
      jsonResponse(200, {
        code: 0,
        data: { version: 4, updatedAt: '2026-12-08T12:00:00Z' },
        message: 'ok',
      }),
    );
    await syncPromise;

    // user-B's version, state, and localStorage MUST NOT be polluted by user-A's late response
    assert.equal(state.configVersion, 99);
    assert.equal(state.isDirty, true);
    assert.equal(localStorage.getItem(getConfigStorageKeyForUser('user-B')), null);
    assert.equal(localStorage.getItem(getConfigMetaStorageKeyForUser('user-B')), null);
  });

  it('triggers notifySessionExpired on 401 and discards response on account switch in flushDirtyCloudConfigOnHide', async () => {
    const { localStorage } = installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);
    registerAuthStatusGetter(() => true);

    const expired: Array<string | undefined> = [];
    registerSessionExpiredHandler((msg) => expired.push(msg));

    // Case A: 401 on keepalive flush triggers notifySessionExpired
    const { state } = createSyncHarness('user-hide-401');
    persistAndScheduleSync();
    globalThis.fetch = async () => jsonResponse(401, { code: 401, message: 'Unauthorized' });

    flushDirtyCloudConfigOnHide();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(expired.length, 1);

    // Case B: Account switches while keepalive PUT is in flight -> late 200 discarded
    state.boundUserId = 'user-hide-A';
    state.configVersion = 10;
    state.isDirty = true;
    persistAndScheduleSync();

    let resolveHidePut!: (res: Response) => void;
    globalThis.fetch = () =>
      new Promise<Response>((resolve) => {
        resolveHidePut = resolve;
      });

    flushDirtyCloudConfigOnHide();
    state.boundUserId = 'user-hide-B';
    state.configVersion = 50;

    resolveHidePut(
      jsonResponse(200, {
        code: 0,
        data: { version: 11, updatedAt: '2026-12-08T13:00:00Z' },
        message: 'ok',
      }),
    );
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(state.configVersion, 50);
    assert.equal(localStorage.getItem(getConfigMetaStorageKeyForUser('user-hide-B')), null);
  });

  it('restores pendingInitialHydration & schedules retry when handleVersionConflict GET fails', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);
    registerAuthStatusGetter(() => true);
    configureReconnectBackoffForTests({ baseDelayMs: 15, maxDelayMs: 40 });

    const { state } = createSyncHarness('user-conflict-retry');
    let recoveryHydrationCalls = 0;

    registerInitialHydrationHandler(async () => {
      recoveryHydrationCalls += 1;
      setPendingInitialHydrationState(false);
      state.cloudSyncEnabled = true;
      state.syncStatus = 'synced';
      return 'synced';
    });

    globalThis.fetch = async (_input, init) => {
      if (init?.method === 'PUT') {
        return jsonResponse(409, { code: 409, message: 'Version conflict' });
      }
      // Subsequent configApi.get() inside handleVersionConflict fails transiently
      return jsonResponse(503, { code: 503, message: 'Upstream unavailable' });
    };

    await executeCloudSyncNow();

    assert.equal(hasPendingInitialHydration(), true);
    assert.equal(state.cloudSyncEnabled, false);
    assert.equal(state.syncStatus, 'error');

    // Scheduled backoff timer automatically invokes initialHydrationHandler to recover
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(recoveryHydrationCalls >= 1, 'Expected automatic retry after 409 GET failure');
    assert.equal(hasPendingInitialHydration(), false);
    assert.equal(state.cloudSyncEnabled, true);
  });
});

describe('2. useAuthStore single-flight initAuth, offline cold boot recovery & deleteAccount', () => {
  it('deduplicates concurrent initAuth / refreshAuth calls via single-flight lock', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    let meCalls = 0;
    const mockUser: UserProfile = {
      id: 'u-single-1',
      username: 'alice',
      email: 'alice@example.com',
      nickname: 'Alice',
      avatar: null,
      createdAt: '2026-01-01T00:00:00Z',
    };

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/user/me')) {
        meCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return jsonResponse(200, { code: 0, data: mockUser, message: 'ok' });
      }
      if (url.endsWith('/api/v1/config')) {
        return jsonResponse(200, {
          code: 0,
          data: {
            config: createDefaultDesktopConfig(),
            version: 1,
            isDefault: true,
            updatedAt: '2026-12-08T00:00:00Z',
          },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/ai/settings')) {
        return jsonResponse(404, { code: 404, message: 'Not found' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    // Simulate React 19 StrictMode double mount invoking initAuth simultaneously
    await Promise.all([
      useAuthStore.getState().initAuth(),
      useAuthStore.getState().initAuth(),
      useAuthStore.getState().refreshAuth(),
    ]);

    assert.equal(meCalls, 1, 'Concurrent initAuth/refreshAuth must share one /user/me request');
    assert.equal(useAuthStore.getState().isAuthenticated, true);
    assert.equal(useAuthStore.getState().user?.id, 'u-single-1');
  });

  it('preserves META.user on offline/5xx cold boot with valid JWT and auto-recovers on online event', async () => {
    const env = installMockBrowserEnv();
    const validJwt = createUnsignedJwt(3600);
    const { localMap } = installMockChromeExtension({
      [EXT_STORAGE_KEYS.SERVER_URL]: 'https://webdesk.dyos.top',
      [EXT_STORAGE_KEYS.AUTH_TOKEN]: validJwt,
      [EXT_STORAGE_KEYS.META]: {
        pages: [],
        user: { id: 'u-ext-1', username: 'offlineuser', nickname: 'Offline', avatar: null },
        updatedAt: Date.now(),
      },
    });
    setMockNavigatorOnline(false);

    let meAttempts = 0;
    const mockUser: UserProfile = {
      id: 'u-ext-1',
      username: 'offlineuser',
      email: null,
      nickname: 'Offline',
      avatar: null,
      createdAt: '2026-01-01T00:00:00Z',
    };

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/user/me')) {
        meAttempts += 1;
        if (meAttempts === 1) {
          throw new TypeError('Failed to fetch');
        }
        return jsonResponse(200, { code: 0, data: mockUser, message: 'ok' });
      }
      if (url.endsWith('/api/v1/config')) {
        return jsonResponse(200, {
          code: 0,
          data: {
            config: createDefaultDesktopConfig(),
            version: 2,
            isDefault: false,
            updatedAt: '2026-12-08T10:00:00Z',
          },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/ai/settings')) {
        return jsonResponse(404, { code: 404, message: 'Not found' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    await useAuthStore.getState().initAuth();

    assert.equal(meAttempts, 1);
    assert.equal(useAuthStore.getState().pendingAuthRecovery, true);
    assert.equal(useDesktopStore.getState().syncStatus, 'offline');
    // META.user must NOT have been wiped during offline cold boot
    const metaAfterOffline = localMap.get(EXT_STORAGE_KEYS.META) as {
      user: { id: string } | null;
    };
    assert.equal(metaAfterOffline.user?.id, 'u-ext-1');

    // Network comes back online -> auto-triggers refreshAuth and enables cloud sync
    setMockNavigatorOnline(true);
    env.dispatchWindowEvent('online');
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(meAttempts, 2);
    assert.equal(useAuthStore.getState().isAuthenticated, true);
    assert.equal(useAuthStore.getState().pendingAuthRecovery, false);
    assert.equal(useDesktopStore.getState().cloudSyncEnabled, true);
  });

  it('calls DELETE /api/v1/user/me and purges local account caches in deleteAccount', async () => {
    const { localStorage } = installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    const userId = 'u-delete-me';
    useDesktopStore.getState().setBoundUserId(userId);
    useAiStore.getState().bindAccount(userId);
    localStorage.setItem(getConfigStorageKeyForUser(userId), '{"pages":[]}');
    localStorage.setItem(getAiSessionsStorageKeyForUser(userId), '[{"id":"s1"}]');
    useAuthStore.setState({
      user: {
        id: userId,
        username: 'deleteme',
        email: null,
        nickname: 'Delete Me',
        avatar: null,
        createdAt: '2026-01-01T00:00:00Z',
      },
      isAuthenticated: true,
      isInitialized: true,
    });

    let seenMethod = '';
    let seenBody = '';
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith('/api/v1/user/me')) {
        seenMethod = init?.method ?? '';
        seenBody = String(init?.body ?? '');
        return jsonResponse(200, { code: 0, data: { deleted: true }, message: 'ok' });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    };

    await useAuthStore.getState().deleteAccount('MySecret123!');

    assert.equal(seenMethod, 'DELETE');
    assert.deepEqual(JSON.parse(seenBody), { currentPassword: 'MySecret123!' });
    assert.equal(useAuthStore.getState().isAuthenticated, false);
    assert.equal(useAuthStore.getState().user, null);
    assert.equal(useDesktopStore.getState().boundUserId, null);
    assert.equal(localStorage.getItem(getConfigStorageKeyForUser(userId)), null);
    assert.equal(localStorage.getItem(getAiSessionsStorageKeyForUser(userId)), null);
  });
});

describe('3. useAiStore stream controller guard, deleteSession stop & syncCloudSettings rollback', () => {
  it('aborts active stream when deleting the streaming session and isolates activeAbortController', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;

    useAiStore.getState().bindAccount('u-ai-stream');
    useAiStore.getState().updateConfig({ apiKey: 'sk-test-stream' });
    const sessionId = useAiStore.getState().createSession();
    useAiStore.getState().selectSession(sessionId);

    const capturedSignals: AbortSignal[] = [];
    globalThis.fetch = async (_input, init) => {
      if (init?.signal) {
        capturedSignals.push(init.signal);
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    };

    const firstSend = useAiStore.getState().sendMessage('hello stream');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(useAiStore.getState().isStreaming, true);
    assert.equal(capturedSignals.length, 1);
    assert.equal(capturedSignals[0].aborted, false);

    // Deleting the actively streaming session MUST stop streaming and abort its controller
    useAiStore.getState().deleteSession(sessionId);
    assert.equal(capturedSignals[0].aborted, true);
    assert.equal(useAiStore.getState().isStreaming, false);
    await firstSend;

    // Starting a new stream while an old stream finishes asynchronously must not let old callback clear new controller
    const secondSend = useAiStore.getState().sendMessage('second stream');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(capturedSignals.length, 2);
    assert.equal(capturedSignals[1].aborted, false);
    useAiStore.getState().stopStreaming();
    assert.equal(capturedSignals[1].aborted, true);
    await secondSend;
  });

  it('rolls back config on syncCloudSettings failure and prevents cross-account error pollution', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;

    useAiStore.getState().bindAccount('u-ai-A');
    useAiStore.getState().updateConfig({
      baseUrl: 'https://old.example.com/v1',
      model: 'gpt-4o-mini',
      syncEnabled: false,
    });

    // Case 1: Failure on same account rolls back config to prevConfig and sets error
    globalThis.fetch = async () => jsonResponse(500, { code: 500, message: '云端加密保存失败' });

    await assert.rejects(() =>
      useAiStore.getState().syncCloudSettings({
        baseUrl: 'https://new.example.com/v1',
        model: 'gpt-4.1',
        syncEnabled: true,
      }),
    );

    assert.equal(useAiStore.getState().config.baseUrl, 'https://old.example.com/v1');
    assert.equal(useAiStore.getState().config.model, 'gpt-4o-mini');
    assert.equal(useAiStore.getState().config.syncEnabled, false);
    assert.equal(useAiStore.getState().error, '云端加密保存失败');

    // Case 2: Account switches to u-ai-B while u-ai-A's syncCloudSettings is failing -> u-ai-B error stays null
    let rejectSave!: (err: unknown) => void;
    globalThis.fetch = () =>
      new Promise<Response>((_resolve, reject) => {
        rejectSave = reject;
      });

    const savePromise = useAiStore.getState().syncCloudSettings({ model: 'o3-mini' });
    useAiStore.getState().bindAccount('u-ai-B');
    rejectSave(new TypeError('network down'));

    await assert.rejects(() => savePromise);
    assert.equal(useAiStore.getState().boundUserId, 'u-ai-B');
    assert.equal(useAiStore.getState().error, null);
  });
});

describe('4. api/client.ts body timeout protection, GET retry/dedupe & endpoints AbortSignal passthrough', () => {
  it('enforces timeoutMs during slow response.json() body read and throws ApiError(408)', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    // Headers arrive immediately (HTTP 200), but response.json() hangs indefinitely
    globalThis.fetch = async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () => new Promise<unknown>(() => {}),
      }) as unknown as Response;

    await assert.rejects(
      () => apiRequest('/health', { timeoutMs: 30, retryOnNetworkError: false }),
      (err: unknown) => err instanceof ApiError && err.status === 408,
    );
  });

  it('retries idempotent GET once on transient network error and deduplicates concurrent dedupe=true GETs', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    // 1. Single retry on transient network error
    let retryAttempts = 0;
    globalThis.fetch = async () => {
      retryAttempts += 1;
      if (retryAttempts === 1) {
        throw new TypeError('temporary socket reset');
      }
      return jsonResponse(200, { code: 0, data: { status: 'ok' }, message: 'ok' });
    };

    const res = await apiRequest<{ status: string }>('/health', { retryDelayMs: 5 });
    assert.equal(res.status, 'ok');
    assert.equal(retryAttempts, 2);

    // 2. Concurrent in-flight deduplication for GET with dedupe: true
    let dedupeCalls = 0;
    globalThis.fetch = async () => {
      dedupeCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return jsonResponse(200, { code: 0, data: { categories: ['dev'] }, message: 'ok' });
    };

    const [a, b] = await Promise.all([
      apiRequest<{ categories: string[] }>('/directory/categories', { dedupe: true }),
      apiRequest<{ categories: string[] }>('/directory/categories', { dedupe: true }),
    ]);
    assert.equal(dedupeCalls, 1);
    assert.deepEqual(a, b);
  });

  it('forwards AbortSignal across searchApi.translate, directoryApi, wallpaperApi, widgetApi & authApi.deleteAccount', async () => {
    installMockBrowserEnv();
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    const seenSignals: Array<{ url: string; abortedAfterCancel: boolean }> = [];
    const controller = new AbortController();

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      assert.ok(init?.signal, `Expected AbortSignal to be passed for ${url}`);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          seenSignals.push({ url, abortedAfterCancel: true });
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    };

    const pendingCalls = [
      searchApi.translate({ text: 'hello', from: 'en', to: 'zh' }, { signal: controller.signal }),
      directoryApi.getLinks({ q: 'rust' }, { signal: controller.signal }),
      wallpaperApi.getList('curated', { signal: controller.signal }),
      widgetApi.hot('github', false, { signal: controller.signal }),
      widgetApi.getWeather({ city: 'Shanghai' }, { signal: controller.signal }),
      widgetApi.quote('i', false, { signal: controller.signal }),
    ];

    await new Promise((r) => setTimeout(r, 10));
    controller.abort();

    const settled = await Promise.allSettled(pendingCalls);
    assert.equal(settled.length, 6);
    assert.ok(settled.every((r) => r.status === 'rejected'));
    assert.equal(seenSignals.length, 6);

    // authApi.deleteAccount sends DELETE /api/v1/user/me
    let deleteUrl = '';
    let deleteMethod = '';
    globalThis.fetch = async (input, init) => {
      deleteUrl = String(input);
      deleteMethod = init?.method ?? '';
      return jsonResponse(200, { code: 0, data: { deleted: true }, message: 'ok' });
    };
    const delRes = await authApi.deleteAccount('pw-123');
    assert.equal(delRes.deleted, true);
    assert.ok(deleteUrl.endsWith('/api/v1/user/me'));
    assert.equal(deleteMethod, 'DELETE');
  });
});

describe('5. fontLoader.ts untrusted stylesheet blocking & direct font allowlist', () => {
  it('blocks arbitrary third-party stylesheet URLs while allowing trusted font CDNs and direct woff2 fonts', () => {
    const { headNodes } = installMockBrowserEnv();

    // Malicious / unknown external stylesheets MUST be rejected
    assert.equal(isTrustedFontStylesheetUrl('https://evil.example.com/steal.css'), false);
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/npm/evil-pkg/payload.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://user:pass@fonts.googleapis.com/css2?family=Inter'),
      false,
    );
    assert.equal(validateCustomFontUrl('https://evil.example.com/inject.css').ok, false);

    applyCustomFont('EvilFont', 'https://evil.example.com/inject.css');
    assert.equal(headNodes.get('webdesk-custom-font-link'), undefined);
    assert.equal(headNodes.get('webdesk-custom-font-face'), undefined);

    // Trusted font CDN stylesheets ARE allowed
    assert.equal(
      isTrustedFontStylesheetUrl(
        'https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap',
      ),
      true,
    );
    assert.equal(isTrustedFontStylesheetUrl('https://fonts.bunny.net/css?family=inter:400'), true);
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/npm/@fontsource/inter/index.css'),
      true,
    );

    applyCustomFont('Inter', 'https://fonts.googleapis.com/css2?family=Inter&display=swap');
    const linkNode = headNodes.get('webdesk-custom-font-link');
    assert.ok(linkNode);
    assert.equal(linkNode.rel, 'stylesheet');
    assert.equal(linkNode.referrerPolicy, 'no-referrer');

    // Direct .woff2 font file injects @font-face with forced font-display: swap and removes stylesheet link
    applyCustomFont('CustomWoff', 'https://assets.example.com/fonts/custom.woff2');
    assert.equal(headNodes.get('webdesk-custom-font-link'), undefined);
    const styleNode = headNodes.get('webdesk-custom-font-face');
    assert.ok(styleNode);
    assert.ok(styleNode.textContent?.includes('font-display: swap'));
    assert.ok(styleNode.textContent?.includes('format("woff2")'));
  });
});

describe('6. accountStorage.ts QuotaExceeded auto-trimming, session-mode purge & toastBus', () => {
  it('trims oldest AI sessions on QuotaExceededError and reports trimmed count instead of swallowing', () => {
    const sessions: StoredAiChatSession[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `chat-${idx}`,
      title: `Session ${idx}`,
      messages: [{ role: 'user', content: 'x'.repeat(200) }],
      updatedAt: `2026-12-08T10:0${idx}:00Z`,
    }));

    // Allow roughly 2 sessions worth of JSON (~650 chars)
    const storage = createQuotaLimitedStorage(700);
    const notifications: Array<{ kept: number; dropped: number }> = [];
    const result = saveAccountScopedAiSessions(sessions, 'u-quota', storage, {
      onQuotaTrimmed: (kept, dropped) => notifications.push({ kept, dropped }),
    });

    assert.equal(result.trimmed, true);
    assert.ok(result.savedCount >= 1 && result.savedCount < sessions.length);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].kept, result.savedCount);
    assert.equal(notifications[0].dropped, sessions.length - result.savedCount);

    const persisted = readAccountScopedAiSessions('u-quota', storage);
    assert.equal(persisted.length, result.savedCount);
    assert.equal(persisted[0].id, 'chat-0');

    // Default toast notification path when no custom callback is passed
    const toasts: ToastItem[] = [];
    const unsub = toast.subscribe((item) => toasts.push(item));
    const result2 = saveAccountScopedAiSessions(sessions, 'u-quota-toast', storage);
    unsub();
    assert.equal(result2.trimmed, true);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].type, 'warning');
  });

  it('purges account-scoped desktop & AI data on clearAllAccountScopedData and extension session-mode logout', async () => {
    const { localStorage, sessionStorage } = installMockBrowserEnv();
    installMockChromeExtension();
    await setAuthStorageMode('session');

    const userId = 'u-session-privacy';
    localStorage.setItem(getConfigStorageKeyForUser(userId), '{"pages":[]}');
    localStorage.setItem(getConfigMetaStorageKeyForUser(userId), '{"configVersion":2}');
    localStorage.setItem(getUserCloudDirtyStorageKey(userId), '1');
    localStorage.setItem(getAiConfigStorageKeyForUser(userId), '{"model":"gpt-4o"}');
    localStorage.setItem(getAiSessionsStorageKeyForUser(userId), '[{"id":"s1"}]');

    clearAllAccountScopedData(userId, localStorage, sessionStorage);
    assert.equal(localStorage.getItem(getConfigStorageKeyForUser(userId)), null);
    assert.equal(localStorage.getItem(getConfigMetaStorageKeyForUser(userId)), null);
    assert.equal(localStorage.getItem(getUserCloudDirtyStorageKey(userId)), null);
    assert.equal(localStorage.getItem(getAiConfigStorageKeyForUser(userId)), null);
    assert.equal(localStorage.getItem(getAiSessionsStorageKeyForUser(userId)), null);

    // Extension session mode logout through stores also purges outgoing account data
    useDesktopStore.getState().setBoundUserId(userId);
    useAiStore.getState().bindAccount(userId);
    localStorage.setItem(getConfigStorageKeyForUser(userId), '{"pages":[]}');
    localStorage.setItem(getAiSessionsStorageKeyForUser(userId), '[{"id":"s2"}]');

    useDesktopStore.getState().resetAfterLogout();
    useAiStore.getState().resetOnLogout();
    assert.equal(localStorage.getItem(getConfigStorageKeyForUser(userId)), null);
    assert.equal(localStorage.getItem(getAiSessionsStorageKeyForUser(userId)), null);

    await setAuthStorageMode('local');
  });
});

describe('7. applyPendingExtensionBookmark sync persistence & strict security validation', () => {
  function createIsolatedDesktopStore() {
    const refs: DesktopRuntimeRefs = {
      stashedAuthenticatedRemote: null,
      stashedCloudSyncIntent: false,
      lastDeletedSnapshot: null,
      notifyInfo: () => {},
      notifySuccess: () => {},
    };
    const boot = {
      boundUserId: 'u-ext-bm',
      config: createDefaultDesktopConfig(),
      isPreviewMode: false,
      previewSource: null,
      previewShareCodeToFetch: null,
    };
    const store = create<DesktopStoreState>((...args) => ({
      ...createPagesSlice(boot, refs)(...args),
      ...createItemsAndFoldersSlice(refs)(...args),
      ...createDockAndSearchSlice(boot)(...args),
      ...createSettingsSlice(boot, refs)(...args),
      ...createWidgetsSlice(boot)(...args),
      ...createSyncAndPreviewSlice(boot, refs)(...args),
    }));
    connectCloudSyncEngine({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
    });
    return store;
  }

  it('rejects malicious URLs, sanitizes unsafe icon/bgColor, and flushes localStorage synchronously', () => {
    const { localStorage } = installMockBrowserEnv();
    const store = createIsolatedDesktopStore();
    const initialCount = store.getState().pages[0].items.length;

    // 1. Dangerous bookmark URLs MUST be rejected
    const badEntries: PendingExtensionBookmark[] = [
      { id: 'bad-1', title: 'XSS', url: 'javascript:alert(1)', targetType: 'page', createdAt: 1 },
      { id: 'bad-2', title: 'Chrome', url: 'chrome://settings', targetType: 'page', createdAt: 2 },
      {
        id: 'bad-3',
        title: 'Data',
        url: 'data:text/html,<svg/onload=alert(1)>',
        targetType: 'page',
        createdAt: 3,
      },
    ];
    for (const bad of badEntries) {
      assert.equal(store.getState().applyPendingExtensionBookmark(bad), false);
    }
    assert.equal(store.getState().pages[0].items.length, initialCount);

    // 2. Valid bookmark with unsafe icon & bgColor gets sanitized AND flushed to localStorage immediately
    const applied = store.getState().applyPendingExtensionBookmark({
      id: 'good-1',
      title: 'Safe Docs',
      url: 'https://docs.example.com/guide',
      icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      bgColor: 'url(https://evil.com/leak.png); background: red',
      targetType: 'page',
      createdAt: Date.now(),
    });

    assert.equal(applied, true);
    assert.equal(
      hasPendingLocalPersistence(),
      false,
      'local persistence must be flushed synchronously',
    );

    const added = store.getState().pages[0].items.at(-1);
    assert.ok(added);
    assert.equal(added.url, 'https://docs.example.com/guide');
    assert.equal(added.icon, 'https://docs.example.com/favicon.ico');
    assert.ok(added.bgColor && !added.bgColor.includes('evil.com'));

    // Verify immediate disk write without waiting 250ms debounce
    const rawSaved = localStorage.getItem(getConfigStorageKeyForUser('u-ext-bm'));
    assert.ok(
      rawSaved,
      'Config must already be written to localStorage before applyPendingExtensionBookmark returns',
    );
    const savedConfig = JSON.parse(rawSaved) as DesktopConfig;
    assert.ok(
      savedConfig.pages[0].items.some((item) => item.url === 'https://docs.example.com/guide'),
    );
  });

  it('aligns layout.ts URL helpers with @webdesk/shared security semantics', () => {
    assert.equal(normalizeUrl('javascript:alert(1)'), '');
    assert.equal(normalizeUrl('github.com/webdesk'), 'https://github.com/webdesk');
    assert.equal(extractDomain('https://www.rust-lang.org/learn'), 'rust-lang.org');
    assert.equal(
      getFaviconUrl('https://docs.example.com/a/b'),
      'https://docs.example.com/favicon.ico',
    );
    assert.equal(getFaviconUrl('javascript:alert(1)'), '');
  });
});
