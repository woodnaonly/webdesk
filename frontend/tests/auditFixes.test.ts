import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';

import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import {
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearLastWrittenConfigCacheForTests,
  connectCloudSyncEngine,
  isCloudConfigDirty,
  setCloudDirtyFlag,
} from '../src/store/desktop/cloudSyncEngine.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import type { BackupSource } from '../src/types/index.ts';
import type { StorageLike } from '../src/utils/accountStorage.ts';
import {
  EXT_STORAGE_KEYS,
  consumePendingExtensionAdds,
  getPendingBookmarkStorageKey,
  type PendingExtensionBookmark,
} from '../src/utils/extensionBridge.ts';
import {
  getPomodoroSyncLifecycleSnapshot,
  pausePomodoroRuntime,
  resetPomodoroRuntime,
  startPomodoroRuntime,
  subscribePomodoroSync,
} from '../src/utils/pomodoroSync.ts';

function createMemoryStorage(): StorageLike & { dump: () => Record<string, string> } {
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

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalWindow = globalRecord.window;
const originalDocument = globalRecord.document;
const originalChrome = globalRecord.chrome;
const originalBroadcastChannel = globalRecord.BroadcastChannel;

function installMockWindow(origin = 'https://webdesk.dyos.top') {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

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
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      listeners.get(type)?.delete(fn);
    },
  };

  globalRecord.document = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
    documentElement: {
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {},
        contains: () => false,
      },
      style: { setProperty: () => {}, removeProperty: () => {} },
      setAttribute: () => {},
      removeAttribute: () => {},
      getAttribute: () => null,
    },
    getElementById: () => null,
    head: { appendChild: () => {} },
    createElement: () => ({ id: '', textContent: '', remove: () => {} }),
  };

  return { localStorage, sessionStorage, listeners };
}

function createTestDesktopStore(options: { boundUserId?: string | null; isPreviewMode?: boolean }) {
  const refs: DesktopRuntimeRefs = {
    stashedAuthenticatedRemote: null,
    stashedCloudSyncIntent: false,
    lastDeletedSnapshot: null,
    notifyInfo: () => {},
    notifySuccess: () => {},
  };
  const boot = {
    boundUserId: options.boundUserId ?? null,
    config: createDefaultDesktopConfig(),
    isPreviewMode: options.isPreviewMode ?? false,
    previewSource: null,
    previewPresetIdToLoad: null,
    previewShareCodeToFetch: null,
    configVersion: 3,
    lastSyncedAt: '2026-01-01T00:00:00.000Z',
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
  globalRecord.window = originalWindow;
  globalRecord.document = originalDocument;
  globalRecord.chrome = originalChrome;
  globalRecord.BroadcastChannel = originalBroadcastChannel;
});

describe('Audit P0/P1/P2 frontend regressions', () => {
  it('preserves cloudDirty on passive 401 expiry while clearing it on explicit logout', () => {
    installMockWindow();
    const userId = 'user-401-test';
    const store = createTestDesktopStore({ boundUserId: userId, isPreviewMode: false });

    setCloudDirtyFlag(userId);
    assert.equal(isCloudConfigDirty(userId), true);

    // Passive 401 session expiration: unbind account & switch to guest, but KEEP cloudDirty flag
    store.getState().resetAfterLogout({ preserveCloudDirty: true });
    assert.equal(store.getState().boundUserId, null);
    assert.equal(store.getState().cloudSyncEnabled, false);
    assert.equal(isCloudConfigDirty(userId), true);

    // Re-bind same user and perform explicit user logout: cloudDirty MUST be cleared
    store.getState().setBoundUserId(userId);
    assert.equal(store.getState().boundUserId, userId);
    store.getState().resetAfterLogout();
    assert.equal(store.getState().boundUserId, null);
    assert.equal(isCloudConfigDirty(userId), false);

    clearCloudDirtyFlag(userId);
  });

  it('does not consume or drop pending extension bookmarks when preview mode is active', async () => {
    installMockWindow();
    const store = createTestDesktopStore({ boundUserId: null, isPreviewMode: true });
    const initialCount = store.getState().pages[0].items.length;

    const entry: PendingExtensionBookmark = {
      id: 'ext-preview-guard-1',
      title: 'Example Docs',
      url: 'https://example.com/docs',
      targetType: 'page',
      createdAt: Date.now(),
    };

    // 1. Store action itself refuses to mutate and returns false in preview mode
    assert.equal(store.getState().applyPendingExtensionBookmark(entry), false);
    assert.equal(store.getState().pages[0].items.length, initialCount);

    // 2. consumePendingExtensionAdds preserves the chrome.storage.local key when callback returns false
    const key = getPendingBookmarkStorageKey(entry.id);
    const localStore = new Map<string, unknown>([
      [key, entry],
      [EXT_STORAGE_KEYS.PENDING_ADDS, [{ ...entry, id: 'ext-legacy-guard-1' }]],
    ]);
    const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();

    globalRecord.chrome = {
      runtime: { id: 'test-ext-id' },
      storage: {
        local: {
          get: (_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
            const out = Object.fromEntries(localStore.entries());
            cb?.(out);
            return Promise.resolve(out);
          },
          set: (items: Record<string, unknown>, cb?: () => void) => {
            for (const [k, v] of Object.entries(items)) {
              localStore.set(k, v);
            }
            cb?.();
            return Promise.resolve();
          },
          remove: (keys: string | string[], cb?: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) localStore.delete(k);
            cb?.();
            return Promise.resolve();
          },
        },
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>, area: string) => void) =>
            listeners.add(fn),
          removeListener: (fn: (changes: Record<string, unknown>, area: string) => void) =>
            listeners.delete(fn),
        },
      },
    };

    const unsubPreview = consumePendingExtensionAdds((item) =>
      store.getState().applyPendingExtensionBookmark(item),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    unsubPreview();

    assert.equal(localStore.has(key), true, 'standalone pending bookmark key must be preserved');
    assert.equal(
      Array.isArray(localStore.get(EXT_STORAGE_KEYS.PENDING_ADDS)) &&
        (localStore.get(EXT_STORAGE_KEYS.PENDING_ADDS) as unknown[]).length === 1,
      true,
      'legacy pending bookmark must be preserved',
    );

    // 3. Once preview mode is exited, consumption succeeds and removes keys
    store.setState({ isPreviewMode: false });
    const unsubNormal = consumePendingExtensionAdds((item) =>
      store.getState().applyPendingExtensionBookmark(item),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    unsubNormal();

    assert.equal(
      localStore.has(key),
      false,
      'standalone pending key should be removed after apply',
    );
    assert.equal(
      localStore.has(EXT_STORAGE_KEYS.PENDING_ADDS),
      false,
      'legacy pending key should be removed after apply',
    );
    assert.equal(store.getState().pages[0].items.length, initialCount + 2);
  });

  it('starts pomodoro heartbeat only while running and fully cleans up when subscribers reach zero', () => {
    installMockWindow();

    let closedChannels = 0;
    class MockBroadcastChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(): void {}
      close(): void {
        closedChannels += 1;
      }
    }
    globalRecord.BroadcastChannel = MockBroadcastChannel;

    const states: boolean[] = [];
    const unsub1 = subscribePomodoroSync({
      onStateChange: (s) => states.push(s.isRunning),
    });
    const unsub2 = subscribePomodoroSync({
      onStateChange: () => {},
    });

    // Idle state: subscribed, listeners attached, but NO 4-second heartbeat timer running
    let snap = getPomodoroSyncLifecycleSnapshot();
    assert.equal(snap.activeSubscribers, 2);
    assert.equal(snap.listenersAttached, true);
    assert.equal(snap.hasHeartbeatTimer, false);

    // Starting Pomodoro turns ON heartbeat timer
    startPomodoroRuntime(60);
    snap = getPomodoroSyncLifecycleSnapshot();
    assert.equal(snap.isRuntimeRunning, true);
    assert.equal(snap.hasHeartbeatTimer, true);

    // Pausing Pomodoro immediately stops heartbeat timer
    pausePomodoroRuntime(25);
    snap = getPomodoroSyncLifecycleSnapshot();
    assert.equal(snap.isRuntimeRunning, false);
    assert.equal(snap.hasHeartbeatTimer, false);

    // Restarting then unsubscribing first subscriber keeps lifecycle active for second subscriber
    startPomodoroRuntime(60);
    unsub1();
    snap = getPomodoroSyncLifecycleSnapshot();
    assert.equal(snap.activeSubscribers, 1);
    assert.equal(snap.hasHeartbeatTimer, true);

    // Resetting stops heartbeat; unsubscribing last subscriber tears down channel & listeners
    resetPomodoroRuntime('focus', 25 * 60);
    unsub2();
    snap = getPomodoroSyncLifecycleSnapshot();
    assert.equal(snap.activeSubscribers, 0);
    assert.equal(snap.hasHeartbeatTimer, false);
    assert.equal(snap.hasSharedChannel, false);
    assert.equal(snap.listenersAttached, false);
    assert.ok(closedChannels >= 2, 'BroadcastChannel instances must be closed on cleanup');
  });

  it('includes pre-reset in BackupSource union type', () => {
    const validSources: BackupSource[] = ['manual', 'auto', 'pre-restore', 'pre-reset'];
    assert.equal(validSources.includes('pre-reset'), true);
  });
});
