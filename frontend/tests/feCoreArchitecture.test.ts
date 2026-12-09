import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { create } from 'zustand';

import {
  ApiError,
  apiRequest,
  apiUpload,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
} from '../src/api/client.ts';
import { aiApi } from '../src/api/endpoints.ts';
import { BOOT_PRESETS } from '../src/data/bootPresets.ts';
import { MINIMAL_DEFAULT_SETTINGS } from '../src/data/minimalDefaults.ts';
import {
  DEFAULT_DESKTOP_PAGES,
  DEFAULT_DOCK,
  DEFAULT_PRESETS,
  DEFAULT_SEARCH_ENGINES,
  DEFAULT_SETTINGS,
  DEFAULT_WIDGET_DATA,
  createDefaultDesktopConfig,
  createDefaultDock,
  isPresetsCatalogHydrated,
  loadPresetsAsync,
  normalizePresetPage,
} from '../src/data/defaultPresets.ts';
import { loadWidgetConfigSchemasAsync } from '../src/registry/widgetRegistry.ts';
import {
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  computeReconnectBackoffDelayMs,
  configureReconnectBackoffForTests,
  connectCloudSyncEngine,
  executeCloudSyncNow,
  handleCrossTabStorageEvent,
  handleNetworkOffline,
  handleNetworkOnline,
  hasPendingInitialHydration,
  persistAndScheduleSync,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  registerInitialHydrationHandler,
  setPendingInitialHydrationState,
  type CloudSyncStoreSlice,
  type ConfigConflictPayload,
} from '../src/store/desktop/cloudSyncEngine.ts';
import { resetAuthStoreInternalsForTests, useAuthStore } from '../src/store/useAuthStore.ts';
import { isCloudConfigDirty, useDesktopStore } from '../src/store/useDesktopStore.ts';
import { toast } from '../src/utils/toastBus.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import {
  getTypedWidgetConfig,
  isDesktopActionItem,
  isDesktopFolderItem,
  isDesktopLinkItem,
  isDesktopWidgetItem,
  isItemType,
  isSystemAction,
  type DesktopConfig,
  type LocalAiConfig,
} from '../src/types/index.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  clearAccountScopedSessionAiKey,
  getAiConfigStorageKeyForUser,
  readAccountScopedAiConfig,
  saveAccountScopedAiConfig,
  type StorageLike,
} from '../src/utils/accountStorage.ts';
import { sanitizeCustomCss, sanitizeCustomCssUrl } from '../src/utils/cssSafety.ts';
import { setAuthToken } from '../src/utils/extensionBridge.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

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

function jsonResponse(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalFetch = globalThis.fetch;
const originalWindow = globalRecord.window;
const originalChrome = globalRecord.chrome;
const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function setMockNavigatorOnline(onLine: boolean): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine },
    configurable: true,
    writable: true,
  });
}

function installMockWebWindow(origin = 'https://webdesk.dyos.top'): MemoryStorage {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  globalRecord.window = {
    localStorage,
    sessionStorage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
      search: '',
      href: origin,
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return localStorage;
}

afterEach(() => {
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  configureReconnectBackoffForTests();
  setPendingInitialHydrationState(false);
  registerInitialHydrationHandler(null);
  registerConfigConflictHandler(null);
  registerCloudSyncNotifier(null);
  registerAuthStatusGetter(null);
  resetAuthStoreInternalsForTests();
  registerSessionAuthStatusGetter(null);
  registerSessionExpiredHandler(null);
  setAuthToken(null);

  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) {
    delete globalRecord.window;
  } else {
    globalRecord.window = originalWindow;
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

describe('1. bootPresets.ts <-> docs/presets.json strict parity & lazy chunk boundary', () => {
  it('matches docs/presets.json 100% on all 5 cold-boot fields and avoids static presets.json import', () => {
    const rawJsonText = fs.readFileSync(path.join(REPO_ROOT, 'docs/presets.json'), 'utf8');
    const sourcePresets = JSON.parse(rawJsonText) as Record<string, unknown>;

    assert.deepEqual(BOOT_PRESETS.searchEngines, sourcePresets.searchEngines);
    assert.deepEqual(BOOT_PRESETS.defaultDesktopPages, sourcePresets.defaultDesktopPages);
    assert.deepEqual(BOOT_PRESETS.defaultDock, sourcePresets.defaultDock);
    assert.deepEqual(BOOT_PRESETS.defaultSettings, sourcePresets.defaultSettings);
    assert.deepEqual(BOOT_PRESETS.defaultWidgetData, sourcePresets.defaultWidgetData);

    // Verify normalized runtime boot constants match normalized docs/presets.json
    assert.deepEqual(DEFAULT_SEARCH_ENGINES, sourcePresets.searchEngines);
    assert.deepEqual(DEFAULT_SETTINGS, sourcePresets.defaultSettings);
    assert.deepEqual(DEFAULT_WIDGET_DATA, sourcePresets.defaultWidgetData);
    assert.deepEqual(createDefaultDock(), sourcePresets.defaultDock);
    assert.deepEqual(
      DEFAULT_DESKTOP_PAGES,
      (sourcePresets.defaultDesktopPages as Parameters<typeof normalizePresetPage>[0][]).map((p) =>
        normalizePresetPage(p),
      ),
    );

    // Verify defaultPresets.ts has NO top-level static import of docs/presets.json
    const defaultPresetsSource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/data/defaultPresets.ts'),
      'utf8',
    );
    assert.ok(
      !/^\s*import\s+.*presets\.json/m.test(defaultPresetsSource),
      'defaultPresets.ts must not contain a static top-level import of docs/presets.json',
    );

    // Verify cold-boot minimalDefaults matches BOOT_PRESETS.defaultSettings & keeps bootPresets out of entry sanitizer
    assert.deepEqual(MINIMAL_DEFAULT_SETTINGS, BOOT_PRESETS.defaultSettings);
    const sanitizerSource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/store/desktop/configSanitizer.ts'),
      'utf8',
    );
    assert.ok(
      !/^\s*import\s+.*(defaultPresets|bootPresets)/m.test(sanitizerSource),
      'configSanitizer.ts must not statically import defaultPresets.ts or bootPresets.ts',
    );
  });

  it('enforces cold-boot bundle decoupling for ModalSuspenseFallback, widgetRegistry, useAuthStore and lazy useAiStore', async () => {
    const modalHostSource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/components/modals/ModalHost.tsx'),
      'utf8',
    );
    const toolsHostSource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/components/tools/ToolsHost.tsx'),
      'utf8',
    );
    assert.ok(modalHostSource.includes('ModalSuspenseFallback'));
    assert.ok(!modalHostSource.includes('./ModalShell'));
    assert.ok(toolsHostSource.includes('ModalSuspenseFallback'));
    assert.ok(!toolsHostSource.includes('ModalShell'));

    const widgetRegistrySource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/registry/widgetRegistry.ts'),
      'utf8',
    );
    assert.ok(
      !/^\s*import\s+(?!type\b).*widgetConfigSchemas/m.test(widgetRegistrySource),
      'widgetRegistry.ts must not have a static value import of widgetConfigSchemas.ts',
    );
    const schemasBundle = await loadWidgetConfigSchemasAsync();
    assert.ok(schemasBundle.SHELL_CONFIG_SCHEMA.length > 0);
    assert.ok(schemasBundle.getWidgetConfigSchema('weather').length > 0);

    const authStoreSource = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend/src/store/useAuthStore.ts'),
      'utf8',
    );
    assert.ok(
      !/^\s*import\s+(?!type\b).*useAiStore/m.test(authStoreSource),
      'useAuthStore.ts must not statically import useAiStore.ts',
    );
    assert.ok(
      !/^\s*import\s+(?!type\b).*configMerge/m.test(authStoreSource),
      'useAuthStore.ts must not statically import configMerge.ts',
    );

    // Dynamic import of useAiStore should NOT eagerly hydrate localStorage sessions at module init
    const { useAiStore } = await import('../src/store/useAiStore.ts');
    assert.equal(useAiStore.getState().isHydrated, false);
  });

  it('keeps heavy catalog unhydrated on cold boot until loadPresetsAsync() resolves', async () => {
    // Cold boot: createDefaultDesktopConfig() must NOT trigger heavy catalog hydration
    const cfg = createDefaultDesktopConfig();
    assert.ok(cfg.pages.length > 0);
    assert.equal(isPresetsCatalogHydrated(), false);

    const full = await loadPresetsAsync();
    assert.equal(isPresetsCatalogHydrated(), true);
    assert.ok(full.directoryLinks.length >= 160);
    assert.ok(full.categories.length > 0);
    assert.ok(full.roles.length > 0);
    assert.ok(full.curatedWallpapers.length > 0);
    assert.ok(full.solidWallpapers.length > 0);

    // DEFAULT_PRESETS lazy getters & boot constants match full loaded presets 1:1
    assert.deepEqual(DEFAULT_DOCK, full.defaultDock);
    assert.equal(DEFAULT_PRESETS.directoryLinks.length, full.directoryLinks.length);
    assert.equal(DEFAULT_PRESETS.curatedWallpapers.length, full.curatedWallpapers.length);
  });
});

describe('2. Web Cookie mode 401 session expiration & @webdesk/shared runtime envelope guard', () => {
  it('triggers sessionExpiredHandler on 401 in Web Cookie mode when memory token is null', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    setAuthToken(null); // Simulate post-reload Web Cookie mode (HttpOnly cookie, null memory token)

    const expiredMessages: Array<string | undefined> = [];
    let authenticated = true;
    registerSessionAuthStatusGetter(() => authenticated);
    registerSessionExpiredHandler((msg) => {
      expiredMessages.push(msg);
      authenticated = false;
    });

    // 1) apiRequest JSON 401 triggers session expiration even with null memory token
    globalThis.fetch = async () => jsonResponse(401, { code: 401, message: 'Cookie 会话已过期' });

    await assert.rejects(
      () => apiRequest('/config'),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
    assert.deepEqual(expiredMessages, ['Cookie 会话已过期']);

    // 2) Once unauthenticated (guest), subsequent 401s must NOT spam notifySessionExpired
    await assert.rejects(() => apiRequest('/config'));
    assert.equal(expiredMessages.length, 1);

    // 3) apiUpload 401 in authenticated Web Cookie mode triggers session expiration
    authenticated = true;
    globalThis.fetch = async () => jsonResponse(401, { code: 401, message: '上传鉴权失效' });
    const form = new FormData();
    form.append('purpose', 'wallpaper');
    await assert.rejects(() => apiUpload('/upload', form));
    assert.equal(expiredMessages.length, 2);
    assert.equal(expiredMessages[1], '上传鉴权失效');

    // 4) aiApi.streamChat 401 in authenticated Web Cookie mode triggers session expiration
    authenticated = true;
    globalThis.fetch = async () => jsonResponse(401, { code: 401, message: 'AI 会话过期' });
    const streamErrors: Error[] = [];
    await aiApi.streamChat(
      { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], useCloudKey: true },
      () => {},
      () => {},
      (err) => streamErrors.push(err),
    );
    assert.equal(streamErrors.length, 1);
    assert.equal(expiredMessages.length, 3);
    assert.equal(expiredMessages[2], 'AI 会话过期');

    // 5) Auth flow endpoints (/auth/login) returning 401 wrong password must NEVER trigger session expiry
    authenticated = true;
    globalThis.fetch = async () => jsonResponse(401, { code: 401, message: '账号或密码错误' });
    await assert.rejects(() => apiRequest('/auth/login', { method: 'POST', body: {} }));
    assert.equal(expiredMessages.length, 3);
  });

  it('rejects malformed HTTP 200 JSON responses that violate @webdesk/shared ApiResponse envelope', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;

    globalThis.fetch = async () => jsonResponse(200, { unexpected: true });
    await assert.rejects(
      () => apiRequest('/health'),
      (err: unknown) => err instanceof ApiError && err.status === 200,
    );
  });
});

describe('3. cssSafety.ts blocks /api/ background exfiltration & CSRF vectors', () => {
  it('blocks relative /api/..., CSS-escaped /api/..., and same-origin https://<origin>/api/... URLs', () => {
    installMockWebWindow('https://desk.example.com');

    // Direct URL checks
    assert.equal(sanitizeCustomCssUrl('/api/v1/config'), '');
    assert.equal(sanitizeCustomCssUrl('/api/v1/auth/logout'), '');
    assert.equal(sanitizeCustomCssUrl('/api/v1/widgets/weather?refresh=true'), '');
    assert.equal(sanitizeCustomCssUrl('/api'), '');
    assert.equal(sanitizeCustomCssUrl('https://desk.example.com/api/v1/user/me'), '');

    // Permitted URLs remain intact
    assert.equal(sanitizeCustomCssUrl('/uploads/wall-01.webp'), '/uploads/wall-01.webp');
    assert.equal(sanitizeCustomCssUrl('idb://wp-local01'), 'idb://wp-local01');
    assert.equal(
      sanitizeCustomCssUrl('blob:https://desk.example.com/550e8400-e29b-41d4-a716-446655440000'),
      'blob:https://desk.example.com/550e8400-e29b-41d4-a716-446655440000',
    );
    assert.equal(
      sanitizeCustomCssUrl('https://desk.example.com/uploads/theme.webp'),
      'https://desk.example.com/uploads/theme.webp',
    );

    // Full stylesheet sanitization (including hex-escaped /\61 pi/... and image-set)
    const maliciousThemeCss = [
      '.csrf1 { background-image: url("/api/v1/widgets/hot?source=github&refresh=true"); }',
      '.csrf2 { background-image: url("/\\61 pi/v1/user/me"); }',
      '.csrf3 { background-image: image-set("https://desk.example.com/api/v1/backups" 1x); }',
      '.valid { background-image: url("/uploads/clean.webp"); }',
    ].join('\n');

    const sanitized = sanitizeCustomCss(maliciousThemeCss);
    assert.ok(!sanitized.includes('/api/'), 'No /api/ URL may survive sanitizeCustomCss');
    assert.match(sanitized, /\.csrf1\s*\{\s*background-image:\s*none;\s*\}/);
    assert.match(sanitized, /\.csrf2\s*\{\s*background-image:\s*none;\s*\}/);
    assert.match(sanitized, /\.csrf3\s*\{\s*background-image:\s*none;\s*\}/);
    assert.ok(sanitized.includes('url("/uploads/clean.webp")'));
  });
});

describe('4. Cloud sync initial hydration recovery, offline auto-reconnect & 409 optimistic lock', () => {
  function createMockSyncHarness() {
    let config: DesktopConfig = createDefaultDesktopConfig();
    const state: CloudSyncStoreSlice = {
      boundUserId: 'u-100',
      cloudSyncEnabled: false,
      configVersion: 0,
      lastSyncedAt: null,
      syncStatus: 'idle',
      syncError: null,
      isDirty: false,
      isPreviewMode: false,
      getDesktopConfig: () => config,
      applyRemoteConfig: (nextCfg, version, updatedAt) => {
        config = nextCfg;
        state.configVersion = version ?? state.configVersion;
        state.lastSyncedAt = updatedAt ?? '2026-12-08T10:00:00Z';
        state.syncStatus = state.cloudSyncEnabled ? 'synced' : 'idle';
        state.syncError = null;
        state.isDirty = false;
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
      mutateSearchHistory: (query: string) => {
        config = { ...config, searchHistory: [query, ...config.searchHistory] };
      },
    };
  }

  it('recovers from login initial hydration failure when syncNow() or online event fires', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);
    registerAuthStatusGetter(() => true);

    const { state, mutateSearchHistory } = createMockSyncHarness();
    let hydrationCalls = 0;
    let putCalls = 0;

    // Simulate initial login `configApi.get()` failing transiently -> pendingInitialHydration recorded
    setPendingInitialHydrationState(true, {
      status: 'offline',
      error: '网络连接失败',
    });
    assert.equal(hasPendingInitialHydration(), true);
    assert.equal(state.cloudSyncEnabled, false);
    assert.equal(state.syncStatus, 'offline');

    // User makes a local edit while pending initial hydration
    mutateSearchHistory('offline-edit-before-hydration');
    persistAndScheduleSync();
    assert.equal(state.isDirty, true);

    registerInitialHydrationHandler(async () => {
      hydrationCalls += 1;
      // Remote account is brand-new default, while local has unsynced edits -> adopt base version & enable sync
      setPendingInitialHydrationState(false);
      state.configVersion = 1;
      state.cloudSyncEnabled = true;
      return 'needsPush';
    });

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/config') && init?.method === 'PUT') {
        putCalls += 1;
        return jsonResponse(200, {
          code: 0,
          data: { version: 2, updatedAt: '2026-12-08T10:05:00Z' },
          message: 'ok',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    // Clicking "云同步" (syncNow) runs pending initial hydration FIRST, enables cloudSyncEnabled, and pushes to cloud
    await state.syncNow();

    assert.equal(hydrationCalls, 1);
    assert.equal(putCalls, 1);
    assert.equal(hasPendingInitialHydration(), false);
    assert.equal(state.cloudSyncEnabled, true);
    assert.equal(state.configVersion, 2);
    assert.equal(state.syncStatus, 'synced');
    assert.equal(state.isDirty, false);
  });

  it('switches to offline on disconnect, retries with exponential backoff, and flushes on online', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    registerAuthStatusGetter(() => true);
    configureReconnectBackoffForTests({ baseDelayMs: 15, maxDelayMs: 60 });

    assert.equal(computeReconnectBackoffDelayMs(0, 1000, 30_000), 1000);
    assert.equal(computeReconnectBackoffDelayMs(2, 1000, 30_000), 4000);
    assert.equal(computeReconnectBackoffDelayMs(10, 1000, 30_000), 30_000);

    const { state, mutateSearchHistory } = createMockSyncHarness();
    state.cloudSyncEnabled = true;
    state.configVersion = 3;

    // 1) Browser goes offline -> status becomes 'offline' and edits stay buffered locally without fetch
    setMockNavigatorOnline(false);
    handleNetworkOffline();
    assert.equal(state.syncStatus, 'offline');

    let putAttempts = 0;
    globalThis.fetch = async () => {
      putAttempts += 1;
      return jsonResponse(503, { code: 503, message: 'Service Unavailable' });
    };

    mutateSearchHistory('buffered-while-offline');
    persistAndScheduleSync();
    assert.equal(state.syncStatus, 'offline');
    assert.equal(state.isDirty, true);
    assert.equal(putAttempts, 0);

    // 2) Network comes back online, first PUT hits transient 503 -> exponential backoff retries and succeeds on 2nd PUT
    globalThis.fetch = async () => {
      putAttempts += 1;
      if (putAttempts === 1) {
        return jsonResponse(503, { code: 503, message: 'Gateway restarting' });
      }
      return jsonResponse(200, {
        code: 0,
        data: { version: 4, updatedAt: '2026-12-08T10:10:00Z' },
        message: 'ok',
      });
    };

    setMockNavigatorOnline(true);
    handleNetworkOnline();

    // Wait briefly for the 1st attempt + 15ms exponential backoff 2nd attempt
    await new Promise((resolve) => setTimeout(resolve, 90));

    assert.equal(putAttempts, 2);
    assert.equal(state.syncStatus, 'synced');
    assert.equal(state.configVersion, 4);
    assert.equal(state.isDirty, false);
  });

  it('handles HTTP 409 optimistic lock conflict by pausing sync and invoking conflict handler', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);
    registerAuthStatusGetter(() => true);

    const { state, mutateSearchHistory } = createMockSyncHarness();
    state.cloudSyncEnabled = true;
    state.configVersion = 5;
    mutateSearchHistory('stale-local-edit');

    const conflicts: ConfigConflictPayload[] = [];
    const notifierInfos: string[] = [];
    registerCloudSyncNotifier({
      info: (msg) => notifierInfos.push(msg),
      error: () => {},
    });
    registerConfigConflictHandler((conflict) => {
      conflicts.push(conflict);
    });

    const remoteConfig = createDefaultDesktopConfig();
    remoteConfig.searchHistory = ['newer-remote-device-edit'];

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/config') && init?.method === 'PUT') {
        return jsonResponse(409, { code: 409, message: 'Version conflict' });
      }
      if (url.endsWith('/api/v1/config') && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, {
          code: 0,
          data: {
            config: remoteConfig,
            version: 6,
            isDefault: false,
            updatedAt: '2026-12-08T10:20:00Z',
          },
          message: 'ok',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    await state.syncNow();

    assert.equal(state.cloudSyncEnabled, false);
    assert.equal(state.syncStatus, 'error');
    assert.equal(state.isDirty, true);
    assert.equal(conflicts.length, 1);
    assert.equal(
      notifierInfos.length,
      0,
      'cloudSyncEngine must not emit a duplicate info toast when configConflictHandler handles the conflict',
    );
    assert.equal(conflicts[0].remoteVersion, 6);
    assert.deepEqual(conflicts[0].remoteConfig.searchHistory, ['newer-remote-device-edit']);
  });

  it('preserves dirty flags and keeps pendingMerge retryable when resolveConfigMerge(mergeIcons) sync fails', async () => {
    installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    // Wire real desktop store to cloudSyncEngine
    connectCloudSyncEngine({
      getState: () => useDesktopStore.getState(),
      setState: (patch) => useDesktopStore.setState(patch),
    });
    registerAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);

    const toastEvents: string[] = [];
    const unsubscribeToast = toast.subscribe((ev) => {
      toastEvents.push(ev.message);
    });

    try {
      const userId = 'u-merge-dirty';
      useDesktopStore.getState().setBoundUserId(userId);
      useDesktopStore.getState().addItemToDesktop({
        id: 'local-only-link',
        type: 'link',
        name: '本地收藏',
        size: '1x1',
        url: 'https://local-only.example.com',
      });

      const remoteConfig = createDefaultDesktopConfig();
      remoteConfig.pages = [
        {
          id: 'remote-page-1',
          name: '云端主页',
          items: [
            {
              id: 'remote-only-link',
              type: 'link',
              name: '云端收藏',
              size: '1x1',
              url: 'https://remote-only.example.com',
            },
          ],
        },
      ];

      useAuthStore.setState({
        user: {
          id: userId,
          username: 'mergeuser',
          email: null,
          nickname: 'Merge User',
          avatar: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
        isAuthenticated: true,
        isInitialized: true,
        pendingMerge: {
          remoteConfig,
          remoteVersion: 3,
          remoteUpdatedAt: '2026-12-08T11:00:00Z',
        },
      });

      // 1st attempt: cloud PUT fails with 503 -> must preserve isDirty, cloudDirty, and pendingMerge for retry
      let putCount = 0;
      let lastUploadedConfig: DesktopConfig | null = null;
      globalThis.fetch = async (input, init) => {
        if (String(input).endsWith('/api/v1/config') && init?.method === 'PUT') {
          putCount += 1;
          const parsedBody = JSON.parse(String(init.body ?? '{}')) as { config: DesktopConfig };
          lastUploadedConfig = parsedBody.config;
          if (putCount === 1) {
            return jsonResponse(503, { code: 503, message: '服务暂不可用' });
          }
          return jsonResponse(200, {
            code: 0,
            data: { version: 4, updatedAt: '2026-12-08T11:05:00Z' },
            message: 'ok',
          });
        }
        throw new Error(`Unexpected fetch: ${String(input)}`);
      };

      await assert.rejects(
        () => useAuthStore.getState().resolveConfigMerge('mergeIcons'),
        /服务暂不可用/,
      );

      assert.equal(useDesktopStore.getState().isDirty, true);
      assert.equal(isCloudConfigDirty(userId), true);
      assert.ok(useAuthStore.getState().pendingMerge !== null);
      assert.ok(
        useDesktopStore
          .getState()
          .pages[0].items.some((it) => it.url === 'https://local-only.example.com'),
      );
      assert.ok(
        useDesktopStore
          .getState()
          .pages[0].items.some((it) => it.url === 'https://remote-only.example.com'),
      );

      // 2nd attempt (retry): succeeds -> clears pendingMerge and dirty flags with both items intact
      await useAuthStore.getState().resolveConfigMerge('mergeIcons');
      assert.equal(useAuthStore.getState().pendingMerge, null);
      assert.equal(useDesktopStore.getState().isDirty, false);
      assert.equal(useDesktopStore.getState().configVersion, 4);
      assert.equal(isCloudConfigDirty(userId), false);
      assert.ok(lastUploadedConfig !== null);
      const uploadedItems = (lastUploadedConfig as DesktopConfig).pages[0].items;
      assert.ok(uploadedItems.some((it) => it.url === 'https://local-only.example.com'));
      assert.ok(uploadedItems.some((it) => it.url === 'https://remote-only.example.com'));
      assert.equal(toastEvents.length, 0);
    } finally {
      unsubscribeToast();
      useAuthStore.setState({ user: null, isAuthenticated: false, pendingMerge: null });
    }
  });

  it('prevents cross-account cloud overwrite when sibling tab switches account or logs out via BOUND_USER_ID_STORAGE_KEY', async () => {
    const localStorage = installMockWebWindow('https://webdesk.dyos.top');
    delete globalRecord.chrome;
    setMockNavigatorOnline(true);

    connectCloudSyncEngine({
      getState: () => useDesktopStore.getState(),
      setState: (patch) => useDesktopStore.setState(patch),
    });
    registerAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);

    try {
      // Tab A starts authenticated as user-A with cloud sync enabled and Account A's private bookmark
      useDesktopStore.getState().setBoundUserId('user-A');
      useDesktopStore.getState().addItemToDesktop({
        id: 'secret-a',
        type: 'link',
        name: 'Account A Secret',
        size: '1x1',
        url: 'https://account-a.example.com',
      });
      useDesktopStore.getState().setCloudSyncEnabled(true);
      useAuthStore.setState({
        user: {
          id: 'user-A',
          username: 'userA',
          email: null,
          nickname: 'User A',
          avatar: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
        isAuthenticated: true,
        isInitialized: true,
      });

      const userBRemoteConfig = createDefaultDesktopConfig();
      userBRemoteConfig.pages = [
        {
          id: 'page-b',
          name: 'B 主页',
          items: [
            {
              id: 'item-b',
              type: 'link',
              name: 'Account B Link',
              size: '1x1',
              url: 'https://account-b.example.com',
            },
          ],
        },
      ];

      let putCalls = 0;
      let meCalls = 0;
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'PUT' && url.endsWith('/api/v1/config')) {
          putCalls += 1;
          throw new Error('Must NEVER PUT Account A memory state using Account B cookie');
        }
        if (url.endsWith('/api/v1/user/me')) {
          meCalls += 1;
          // Small async delay so duplicate storage + BroadcastChannel events arrive while refreshAuth is in-flight
          await new Promise((resolve) => setTimeout(resolve, 10));
          return jsonResponse(200, {
            code: 0,
            data: {
              id: 'user-B',
              username: 'userB',
              email: null,
              nickname: 'User B',
              avatar: null,
              createdAt: '2026-01-01T00:00:00Z',
            },
            message: 'ok',
          });
        }
        if (url.endsWith('/api/v1/config')) {
          return jsonResponse(200, {
            code: 0,
            data: {
              config: userBRemoteConfig,
              version: 7,
              isDefault: false,
              updatedAt: '2026-12-08T12:00:00Z',
            },
            message: 'ok',
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      };

      // Sibling tab switches account to user-B and fires BOTH storage event + BroadcastChannel back-to-back
      localStorage.setItem(BOUND_USER_ID_STORAGE_KEY, 'user-B');
      const handledSwitch = handleCrossTabStorageEvent({
        key: BOUND_USER_ID_STORAGE_KEY,
        newValue: 'user-B',
        storageArea: localStorage,
      });
      handleCrossTabStorageEvent({
        key: BOUND_USER_ID_STORAGE_KEY,
        newValue: 'user-B',
        storageArea: localStorage,
      });
      assert.equal(handledSwitch, true);
      // Immediately frozen synchronously BEFORE async refreshAuth resolves
      assert.equal(useDesktopStore.getState().cloudSyncEnabled, false);

      // Allow refreshAuth() + syncDesktopAfterAuth() to finish
      await new Promise((resolve) => setTimeout(resolve, 60));

      assert.equal(putCalls, 0);
      assert.equal(
        meCalls,
        1,
        'Back-to-back storage + BroadcastChannel events for the same target userId must not run refreshAuth twice',
      );
      assert.equal(useAuthStore.getState().user?.id, 'user-B');
      assert.equal(useDesktopStore.getState().boundUserId, 'user-B');
      assert.ok(
        useDesktopStore
          .getState()
          .pages[0].items.some((it) => it.url === 'https://account-b.example.com'),
      );
      assert.ok(
        !useDesktopStore
          .getState()
          .pages[0].items.some((it) => it.url === 'https://account-a.example.com'),
      );

      // Sibling tab logs out when guest has NO cached config -> must hydrate full boot presets instead of empty desktop
      localStorage.removeItem(BOUND_USER_ID_STORAGE_KEY);
      const handledLogout = handleCrossTabStorageEvent({
        key: BOUND_USER_ID_STORAGE_KEY,
        newValue: null,
        storageArea: localStorage,
      });
      assert.equal(handledLogout, true);
      assert.equal(useAuthStore.getState().isAuthenticated, false);
      assert.equal(useAuthStore.getState().user, null);
      assert.equal(useDesktopStore.getState().boundUserId, null);
      assert.equal(useDesktopStore.getState().cloudSyncEnabled, false);

      // Allow async boot presets hydration after logout to empty guest cache
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.ok(
        useDesktopStore.getState().pages[0].items.length > 0,
        'Logging out with empty guest cache must lazily hydrate default boot presets instead of leaving a blank desktop',
      );
    } finally {
      useAuthStore.setState({ user: null, isAuthenticated: false, pendingMerge: null });
    }
  });
});

describe('5. Session-only AI API Key isolation, DesktopItem type guards & modular DesktopStore slices', () => {
  it('keeps AI apiKey out of localStorage when persistKeyLocally === false while preserving session usability', () => {
    const localDisk = createMemoryStorage();
    const tabSession = createMemoryStorage();

    const defaults: LocalAiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      syncEnabled: false,
      persistKeyLocally: false,
    };

    saveAccountScopedAiConfig(
      { ...defaults, apiKey: 'sk-ephemeral-tab-only', persistKeyLocally: false },
      null,
      localDisk,
      tabSession,
    );

    const rawOnDisk = JSON.parse(localDisk.getItem(getAiConfigStorageKeyForUser(null)) ?? '{}') as {
      apiKey?: string;
      persistKeyLocally?: boolean;
    };
    assert.equal(rawOnDisk.apiKey, '', 'Plaintext API key must NOT be written to localStorage');
    assert.equal(rawOnDisk.persistKeyLocally, false);

    // Reading within the same tab session restores the key seamlessly
    const withinSession = readAccountScopedAiConfig(null, defaults, localDisk, tabSession);
    assert.equal(withinSession.apiKey, 'sk-ephemeral-tab-only');

    // Opening a brand-new browser session (empty sessionStorage + cleared memory) sees empty apiKey
    clearAccountScopedSessionAiKey(null, tabSession);
    const afterTabClose = readAccountScopedAiConfig(
      null,
      defaults,
      localDisk,
      createMemoryStorage(),
    );
    assert.equal(afterTabClose.apiKey, '');
  });

  it('validates DesktopItem & WidgetConfigMap type guards and modular DesktopStore slices', () => {
    assert.equal(isItemType('widget'), true);
    assert.equal(isItemType('invalid'), false);
    assert.equal(isSystemAction('ai-chat'), true);
    assert.equal(isSystemAction('nope'), false);

    const weatherTile = {
      id: 'w-1',
      type: 'widget' as const,
      name: '天气',
      size: '2x2' as const,
      widgetType: 'weather' as const,
      config: { city: '上海', unit: 'C' },
    };
    assert.equal(isDesktopWidgetItem(weatherTile, 'weather'), true);
    assert.equal(isDesktopWidgetItem(weatherTile, 'todo'), false);
    assert.equal(getTypedWidgetConfig(weatherTile, 'weather').city, '上海');
    assert.deepEqual(getTypedWidgetConfig(weatherTile, 'todo'), {});

    assert.equal(
      isDesktopFolderItem({ id: 'f-1', type: 'folder', name: '常用', size: '1x1', children: [] }),
      true,
    );
    assert.equal(
      isDesktopLinkItem({
        id: 'l-1',
        type: 'link',
        name: 'GitHub',
        size: '1x1',
        url: 'https://github.com',
      }),
      true,
    );
    assert.equal(
      isDesktopActionItem({
        id: 's-1',
        type: 'system',
        name: '设置',
        size: '1x1',
        action: 'settings',
      }),
      true,
    );

    // Compose modular DesktopStore slices and verify core actions + single-source isEditMode + undo
    const refs: DesktopRuntimeRefs = {
      stashedAuthenticatedRemote: null,
      stashedCloudSyncIntent: false,
      lastDeletedSnapshot: null,
      notifyInfo: () => {},
      notifySuccess: () => {},
    };
    const boot = {
      boundUserId: null,
      config: createDefaultDesktopConfig(),
      isPreviewMode: false,
      previewSource: null,
      previewShareCodeToFetch: null,
    };
    const testStore = create<DesktopStoreState>((...args) => ({
      ...createPagesSlice(boot, refs)(...args),
      ...createItemsAndFoldersSlice(refs)(...args),
      ...createDockAndSearchSlice(boot)(...args),
      ...createSettingsSlice(boot, refs)(...args),
      ...createWidgetsSlice(boot)(...args),
      ...createSyncAndPreviewSlice(boot, refs)(...args),
    }));

    assert.equal(testStore.getState().isEditMode, false);
    testStore.getState().toggleEditMode();
    assert.equal(testStore.getState().isEditMode, true);
    testStore.getState().setEditMode(false);
    assert.equal(testStore.getState().isEditMode, false);

    const added = testStore.getState().addItemToDesktop({
      type: 'link',
      name: 'Rust Official',
      size: '1x1',
      url: 'https://www.rust-lang.org',
    });
    assert.ok(testStore.getState().pages[0].items.some((i) => i.id === added.id));

    testStore.getState().removeItem(added.id, 0);
    assert.ok(!testStore.getState().pages[0].items.some((i) => i.id === added.id));

    assert.equal(testStore.getState().undoLastDelete(), true);
    assert.ok(testStore.getState().pages[0].items.some((i) => i.id === added.id));
  });
});
