import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';

import { ApiError, apiRequest, getApiSessionEpoch } from '../src/api/client.ts';
import { searchApi, uploadApi } from '../src/api/endpoints.ts';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import {
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearLastWrittenConfigCacheForTests,
  connectCloudSyncEngine,
  handleCrossTabStorageEvent,
  hasPendingLocalPersistence,
  registerAuthStatusGetter,
  registerCrossTabBoundUserChangeHandler,
  saveLocalConfig,
  scheduleLocalPersistence,
} from '../src/store/desktop/cloudSyncEngine.ts';
import { normalizeDesktopPagesCached } from '../src/store/desktop/configSanitizer.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import type { DesktopConfig, DesktopItem } from '../src/types/index.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  saveAccountScopedConfigMeta,
  type StorageLike,
} from '../src/utils/accountStorage.ts';
import { setAuthToken } from '../src/utils/extensionBridge.ts';
import {
  TINY_POSTER_STORAGE_KEY,
  getTinyWallpaperPoster,
  setTinyWallpaperPoster,
} from '../src/utils/wallpaperCache.ts';

interface TrackedMemoryStorage extends StorageLike {
  setCalls: Array<{ key: string; value: string }>;
  clearSetCalls: () => void;
}

function createTrackedMemoryStorage(): TrackedMemoryStorage {
  const map = new Map<string, string>();
  const setCalls: Array<{ key: string; value: string }> = [];
  return {
    setCalls,
    clearSetCalls: () => {
      setCalls.length = 0;
    },
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      const str = String(value);
      map.set(key, str);
      setCalls.push({ key, value: str });
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalFetch = globalThis.fetch;
const originalWindow = globalRecord.window;
const originalChrome = globalRecord.chrome;

function installMockWebWindow(origin = 'https://webdesk.dyos.top') {
  const localStorage = createTrackedMemoryStorage();
  const sessionStorage = createTrackedMemoryStorage();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();

  globalRecord.window = {
    localStorage,
    sessionStorage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
      search: '',
      href: origin,
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchStorageEvent: (ev: {
      key: string | null;
      newValue: string | null;
      storageArea?: StorageLike | null;
    }) => {
      for (const fn of listeners.get('storage') ?? []) {
        fn(ev);
      }
    },
  };

  return { localStorage, sessionStorage };
}

function createTestDesktopStore(boundUserId: string | null = 'u-tab-sync') {
  const refs: DesktopRuntimeRefs = {
    stashedAuthenticatedRemote: null,
    stashedCloudSyncIntent: false,
    lastDeletedSnapshot: null,
    notifyInfo: () => {},
    notifySuccess: () => {},
  };
  const boot = {
    boundUserId,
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

afterEach(() => {
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  clearLastWrittenConfigCacheForTests();
  registerAuthStatusGetter(null);
  registerCrossTabBoundUserChangeHandler(null);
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
});

describe('1. Multi-tab storage synchronization & anti-overwrite loop prevention', () => {
  it('hydrates pages, dock, settings, widgetData & configVersion from another tab without local writeback or PUT /config loop', async () => {
    const { localStorage } = installMockWebWindow();
    delete globalRecord.chrome;
    registerAuthStatusGetter(() => true);

    const store = createTestDesktopStore('u-100');
    store.getState().setCloudSyncEnabled(true);
    store.getState().setConfigVersion(2);

    let cloudPutCount = 0;
    globalThis.fetch = async (_input, init) => {
      if (init?.method === 'PUT') {
        cloudPutCount += 1;
      }
      throw new Error('Cross-tab hydration must NOT issue network PUT /config');
    };

    const userConfigKey = getConfigStorageKeyForUser('u-100');

    // Simulate Tab B saving an updated config (new bookmark, new dock item, changed theme, new note, version 5)
    const tabBConfig: DesktopConfig = createDefaultDesktopConfig();
    tabBConfig.pages[0].items.push({
      id: 'from-tab-b',
      type: 'link',
      name: 'Tab B 新增图标',
      size: '1x1',
      url: 'https://tab-b.example.com',
    });
    tabBConfig.dock.push({
      id: 'dock-tab-b',
      type: 'link',
      name: 'Tab B Dock',
      url: 'https://dock-b.example.com',
    });
    tabBConfig.settings.wallpaper.blur = 28;
    tabBConfig.widgetData.notes = [
      {
        id: 'note-b',
        title: '跨标签页便签',
        content: '来自标签页 B 的更新',
        theme: 'sky',
        updatedAt: '2026-12-08T12:00:00.000Z',
      },
    ];

    saveAccountScopedConfigMeta(
      { configVersion: 5, lastSyncedAt: '2026-12-08T12:00:05.000Z' },
      'u-100',
      localStorage,
    );
    const serializedFromTabB = JSON.stringify(tabBConfig);
    localStorage.setItem(userConfigKey, serializedFromTabB);
    localStorage.clearSetCalls();

    const applied = handleCrossTabStorageEvent({
      key: userConfigKey,
      newValue: serializedFromTabB,
      storageArea: localStorage,
    });

    assert.equal(applied, true);
    const hydratedState = store.getState();
    assert.ok(hydratedState.pages[0].items.some((it) => it.id === 'from-tab-b'));
    assert.ok(hydratedState.dock.some((d) => d.id === 'dock-tab-b'));
    assert.equal(hydratedState.settings.wallpaper.blur, 28);
    assert.equal(hydratedState.widgetData.notes[0]?.content, '来自标签页 B 的更新');
    assert.equal(hydratedState.configVersion, 5);
    assert.equal(hydratedState.lastSyncedAt, '2026-12-08T12:00:05.000Z');

    // Wait > 300ms to confirm neither 250ms localPersistTimer nor 800ms cloudSync timer was scheduled
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(
      localStorage.setCalls.length,
      0,
      'Cross-tab hydration must NOT write back to localStorage',
    );
    assert.equal(cloudPutCount, 0, 'Cross-tab hydration must NOT trigger cloud PUT /config');
  });

  it('ignores own lastWrittenSerializedConfig loopback, ignores other accounts, and cancels stale pending timers on genuine external write', async () => {
    const { localStorage } = installMockWebWindow();
    delete globalRecord.chrome;

    const store = createTestDesktopStore('u-100');
    const userConfigKey = getConfigStorageKeyForUser('u-100');
    const otherUserKey = getConfigStorageKeyForUser('u-999');

    // 1. Own write loopback guard
    const ownConfig = store.getState().getDesktopConfig();
    saveLocalConfig(ownConfig, 'u-100', false);
    const ownSerialized = localStorage.getItem(userConfigKey);
    assert.ok(ownSerialized, 'ownSerialized should exist in localStorage');
    assert.equal(
      handleCrossTabStorageEvent({
        key: userConfigKey,
        newValue: ownSerialized,
        storageArea: localStorage,
      }),
      false,
      'Loopback event matching lastWrittenSerializedConfig must be ignored',
    );

    // 2. Different account storage event must be ignored
    const otherConfig = createDefaultDesktopConfig();
    otherConfig.widgetData.weatherCity = '深圳';
    assert.equal(
      handleCrossTabStorageEvent({
        key: otherUserKey,
        newValue: JSON.stringify(otherConfig),
        storageArea: localStorage,
      }),
      false,
    );
    assert.notEqual(store.getState().widgetData.weatherCity, '深圳');

    // 3. Stale pending localPersistTimer on Tab A must be cancelled when Tab B performs a genuine external write
    scheduleLocalPersistence();
    assert.equal(hasPendingLocalPersistence(), true);

    const newerTabBConfig = createDefaultDesktopConfig();
    newerTabBConfig.widgetData.weatherCity = '杭州';
    const newerSerialized = JSON.stringify(newerTabBConfig);
    localStorage.setItem(userConfigKey, newerSerialized);
    localStorage.clearSetCalls();

    assert.equal(
      handleCrossTabStorageEvent({
        key: userConfigKey,
        newValue: newerSerialized,
        storageArea: localStorage,
      }),
      true,
    );
    assert.equal(hasPendingLocalPersistence(), false);
    assert.equal(store.getState().widgetData.weatherCity, '杭州');

    // Wait past 250ms debounce window to ensure Tab A never overwrites Tab B's '杭州' snapshot
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(localStorage.setCalls.length, 0);
    const persistedRaw = localStorage.getItem(userConfigKey);
    assert.ok(persistedRaw, 'persisted user config should exist in localStorage');
    const persisted = JSON.parse(persistedRaw) as DesktopConfig;
    assert.equal(persisted.widgetData.weatherCity, '杭州');

    // 4. Meta-only version bump from Tab B completing cloud sync updates Tab A's configVersion
    saveAccountScopedConfigMeta(
      { configVersion: 9, lastSyncedAt: '2026-12-08T13:00:00.000Z' },
      'u-100',
      localStorage,
    );
    const metaKey = getConfigMetaStorageKeyForUser('u-100');
    assert.equal(
      handleCrossTabStorageEvent({
        key: metaKey,
        newValue: localStorage.getItem(metaKey),
        storageArea: localStorage,
      }),
      true,
    );
    assert.equal(store.getState().configVersion, 9);
  });

  it('losslessly merges pending local debounced draft changes instead of dropping them on incoming cross-tab storage event', async () => {
    const { localStorage } = installMockWebWindow();
    delete globalRecord.chrome;

    const store = createTestDesktopStore('u-draft');
    const userConfigKey = getConfigStorageKeyForUser('u-draft');

    // Establish shared baseline saved by both tabs
    const initialNote = store.getState().addNote('共享便签', '初始内容');
    const baseline = store.getState().getDesktopConfig();
    saveLocalConfig(baseline, 'u-draft', false);
    cancelPendingLocalPersistence();

    // Tab A makes unsaved debounced edits within the 250ms window (adds bookmark, todo, and updates note)
    store.getState().addItemToDesktop({
      id: 'draft-link-tab-a',
      type: 'link',
      name: 'Tab A 草稿链接',
      size: '1x1',
      url: 'https://draft-a.example.com',
    });
    store.getState().addTodo('Tab A 未落盘待办');
    store.getState().updateNote(initialNote.id, { content: 'Tab A 刚输入的最新草稿' });
    assert.equal(hasPendingLocalPersistence(), true);

    // Before Tab A's 250ms timer fires, Tab B writes its own update (changes weatherCity + adds Tab B bookmark)
    const tabBConfig: DesktopConfig = JSON.parse(JSON.stringify(baseline)) as DesktopConfig;
    tabBConfig.widgetData.weatherCity = '成都';
    tabBConfig.pages[0].items.push({
      id: 'saved-link-tab-b',
      type: 'link',
      name: 'Tab B 已保存链接',
      size: '1x1',
      url: 'https://saved-b.example.com',
    });
    const serializedFromTabB = JSON.stringify(tabBConfig);
    localStorage.setItem(userConfigKey, serializedFromTabB);
    localStorage.clearSetCalls();

    const applied = handleCrossTabStorageEvent({
      key: userConfigKey,
      newValue: serializedFromTabB,
      storageArea: localStorage,
    });

    assert.equal(applied, true);
    // crossTabSync lazily imports `configMergeCore.ts` on first draft conflict; wait for async merge settlement
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (store.getState().widgetData.weatherCity === '成都') {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const mergedState = store.getState();
    // Both Tab B's changes AND Tab A's pending draft must be preserved!
    assert.equal(mergedState.widgetData.weatherCity, '成都');
    assert.ok(mergedState.pages[0].items.some((it) => it.url === 'https://saved-b.example.com'));
    assert.ok(mergedState.pages[0].items.some((it) => it.url === 'https://draft-a.example.com'));
    assert.ok(mergedState.widgetData.todos.some((t) => t.text === 'Tab A 未落盘待办'));
    assert.equal(
      mergedState.widgetData.notes.find((n) => n.id === initialNote.id)?.content,
      'Tab A 刚输入的最新草稿',
    );
    assert.equal(mergedState.isDirty, true);
    // Merged snapshot should have been persisted to localStorage so Tab B picks it up too
    assert.ok(localStorage.setCalls.some((c) => c.key === userConfigKey));
  });

  it('freezes sync, bumps session epoch, and notifies auth handler on cross-tab webdesk_bound_user_id logout & account switch', () => {
    const { localStorage } = installMockWebWindow();
    delete globalRecord.chrome;
    registerAuthStatusGetter(() => true);

    const store = createTestDesktopStore('u-account-A');
    store.getState().setCloudSyncEnabled(true);
    scheduleLocalPersistence();

    const events: Array<{ next: string | number | null; prev: string | number | null }> = [];
    registerCrossTabBoundUserChangeHandler((next, prev) => {
      events.push({ next, prev });
    });

    // 1. Another tab switches from Account A -> Account B
    const epochBeforeSwitch = getApiSessionEpoch();
    const handledSwitch = handleCrossTabStorageEvent({
      key: BOUND_USER_ID_STORAGE_KEY,
      newValue: 'u-account-B',
      storageArea: localStorage,
    });

    assert.equal(handledSwitch, true);
    assert.equal(store.getState().cloudSyncEnabled, false);
    assert.ok(getApiSessionEpoch() > epochBeforeSwitch);
    assert.deepEqual(events, [{ next: 'u-account-B', prev: 'u-account-A' }]);

    // 2. Another tab logs out (webdesk_bound_user_id removed -> newValue: null)
    store.getState().setCloudSyncEnabled(true);
    scheduleLocalPersistence();
    const epochBeforeLogout = getApiSessionEpoch();
    const handledLogout = handleCrossTabStorageEvent({
      key: BOUND_USER_ID_STORAGE_KEY,
      newValue: null,
      storageArea: localStorage,
    });

    assert.equal(handledLogout, true);
    assert.equal(store.getState().cloudSyncEnabled, false);
    assert.equal(hasPendingLocalPersistence(), false);
    assert.ok(getApiSessionEpoch() > epochBeforeLogout);
    assert.deepEqual(events[1], { next: null, prev: 'u-account-A' });
  });
});

describe('2. O(1) WeakMap pages cache during high-frequency note typing & todo toggling', () => {
  it('reuses normalized pages reference when state.pages is unchanged and invalidates on tile mutation', () => {
    installMockWebWindow();
    const store = createTestDesktopStore(null);

    // Populate 300 bookmark items
    const bulkItems: DesktopItem[] = Array.from({ length: 300 }, (_, idx) => ({
      id: `bulk-bm-${idx}`,
      type: 'link',
      name: `Bookmark ${idx}`,
      size: '1x1',
      url: `https://site-${idx}.example.com/path?idx=${idx}`,
    }));
    store.getState().addItemsToDesktop(bulkItems, 0);

    const pagesBeforeTyping = store.getState().pages;
    const firstNormalized = normalizeDesktopPagesCached(pagesBeforeTyping);
    const secondNormalized = normalizeDesktopPagesCached(pagesBeforeTyping);
    assert.strictEqual(firstNormalized, secondNormalized);

    const cfg1 = store.getState().getDesktopConfig();
    const note = store.getState().addNote('速记', '第一行');
    store.getState().updateNote(note.id, { content: '高频打字第二行...' });
    store.getState().addTodo('测试待办');

    // state.pages reference did not change during note/todo edits
    assert.strictEqual(store.getState().pages, pagesBeforeTyping);

    const cfg2 = store.getState().getDesktopConfig();
    assert.strictEqual(
      cfg2.pages,
      cfg1.pages,
      'getDesktopConfig() must reuse cached normalized pages in O(1) when pages reference is unchanged',
    );
    assert.equal(cfg2.widgetData.notes[0]?.content, '高频打字第二行...');
    assert.equal(cfg2.widgetData.todos[0]?.text, '测试待办');

    // Mutating desktop tiles changes state.pages reference -> cache invalidates immediately
    store.getState().addItemToDesktop({
      type: 'link',
      name: 'New Bookmark After Typing',
      size: '1x1',
      url: 'https://fresh.example.com',
    });
    const cfg3 = store.getState().getDesktopConfig();
    assert.notStrictEqual(cfg3.pages, cfg2.pages);
    assert.ok(cfg3.pages[0].items.some((it) => it.url === 'https://fresh.example.com'));
  });
});

describe('3. URL-scoped tiny wallpaper poster isolation & legacy DataURI compatibility', () => {
  const SAMPLE_POSTER_A = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/userA';
  const SAMPLE_POSTER_B = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/userB';

  it('matches tiny poster strictly against current wallpaper URL and blocks cross-account bleed', () => {
    const { localStorage } = installMockWebWindow();

    setTinyWallpaperPoster(SAMPLE_POSTER_A, 'https://cdn.example.com/wp-user-a.webp');
    assert.equal(getTinyWallpaperPoster('https://cdn.example.com/wp-user-a.webp'), SAMPLE_POSTER_A);

    // Switching to User B's wallpaper URL or empty/reset wallpaper must NOT return User A's poster
    assert.equal(getTinyWallpaperPoster('https://cdn.example.com/wp-user-b.webp'), null);
    assert.equal(getTinyWallpaperPoster('idb://wp-other'), null);
    assert.equal(getTinyWallpaperPoster(''), null);

    // Updating to User B's local IDB wallpaper handle isolates to User B
    setTinyWallpaperPoster(SAMPLE_POSTER_B, 'idb://wp-user-b');
    assert.equal(getTinyWallpaperPoster('idb://wp-user-b'), SAMPLE_POSTER_B);
    assert.equal(getTinyWallpaperPoster('https://cdn.example.com/wp-user-a.webp'), null);

    // Legacy plain DataURI string & corrupted JSON must never throw
    localStorage.setItem(TINY_POSTER_STORAGE_KEY, SAMPLE_POSTER_A);
    assert.equal(getTinyWallpaperPoster(), SAMPLE_POSTER_A);
    assert.equal(
      getTinyWallpaperPoster('https://cdn.example.com/new-account.webp'),
      null,
      'Unscoped legacy plain DataURI must not bleed onto a specific expected wallpaper URL',
    );

    localStorage.setItem(TINY_POSTER_STORAGE_KEY, '{corrupted-json');
    assert.equal(getTinyWallpaperPoster('https://cdn.example.com/wp.webp'), null);

    setTinyWallpaperPoster(null);
    assert.equal(localStorage.getItem(TINY_POSTER_STORAGE_KEY), null);
  });
});

describe('4. API client AbortSignal, timeoutMs, 204 No Content & upload quota endpoints', () => {
  it('supports caller AbortController cancellation, timeoutMs 408 abort, 204 No Content, and uploadApi quota endpoints', async () => {
    installMockWebWindow();
    delete globalRecord.chrome;

    // 1. Caller AbortController cancels in-flight searchApi.suggest cleanly with AbortError
    const controller = new AbortController();
    globalThis.fetch = async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });

    const pendingSuggest = searchApi.suggest('webdesk', 'baidu', {
      signal: controller.signal,
    });
    controller.abort();
    await assert.rejects(
      () => pendingSuggest,
      (err: unknown) => Boolean(err && (err as { name?: string }).name === 'AbortError'),
    );

    // 2. Per-request timeoutMs aborts hung request with HTTP 408 ApiError
    await assert.rejects(
      () => apiRequest('/health', { timeoutMs: 25 }),
      (err: unknown) => err instanceof ApiError && err.status === 408,
    );

    // 3. uploadApi.listUploads (GET /api/v1/uploads) & uploadApi.deleteUpload (DELETE /api/v1/upload/:id with 204 No Content)
    const seenRequests: Array<{ url: string; method: string }> = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      seenRequests.push({ url, method });

      if (url.endsWith('/api/v1/uploads') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: {
              items: [
                {
                  id: 'asset-01',
                  url: '/uploads/wp-01.webp',
                  filename: 'wp-01.webp',
                  mimeType: 'image/webp',
                  sizeBytes: 12 * 1024 * 1024,
                  purpose: 'wallpaper',
                  createdAt: '2026-12-08T10:00:00.000Z',
                },
              ],
              usedBytes: 12 * 1024 * 1024,
              quotaBytes: 100 * 1024 * 1024,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/v1/upload/asset-01') && method === 'DELETE') {
        return new Response(null, { status: 204 });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const quota = await uploadApi.listUploads();
    assert.equal(quota.items.length, 1);
    assert.equal(quota.items[0]?.id, 'asset-01');
    assert.equal(quota.usedBytes, 12 * 1024 * 1024);
    assert.equal(quota.quotaBytes, 100 * 1024 * 1024);

    const deleteRes = await uploadApi.deleteUpload('asset-01');
    assert.equal(deleteRes, undefined);
    assert.deepEqual(seenRequests, [
      { url: '/api/v1/uploads', method: 'GET' },
      { url: '/api/v1/upload/asset-01', method: 'DELETE' },
    ]);
  });
});
