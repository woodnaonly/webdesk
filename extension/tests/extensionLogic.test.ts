import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  buildPendingBookmarkKey,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  enqueuePendingBookmark,
  ICON_FALLBACK_COLORS,
  isIpv6LiteralHost,
  type PendingExtensionBookmark,
  pickFallbackColor,
  QUOTA_LIMITS,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import {
  ICON_FALLBACK_COLORS as FE_FALLBACK_COLORS,
  pickFallbackColor as pickFeFallbackColor,
} from '../../frontend/src/data/constants.ts';
import {
  clearExtensionAuthTokenEverywhere,
  clearExtensionStoredMetadataUser,
  clearLocalAccountPrivacyCaches,
  consumePendingExtensionAdds,
  enqueuePendingExtensionBookmark,
  flushExtensionMetadataWrites,
  getAuthStorageMode,
  getAuthToken,
  getServerBaseUrl,
  hasExtensionHostPermission,
  hydrateExtensionStorage,
  isDefaultPermittedServer,
  isNonLoopbackHttpServerUrl,
  listGrantedExtensionPermissions,
  normalizeServerBaseUrl,
  onAuthStorageModeChange,
  POPUP_HEALTH_CACHE_STORAGE_KEY,
  readExtensionAuthTokenAndMode,
  removeExtensionHostPermission,
  requestServerHostPermission,
  resolveHostPermissionTarget,
  revokeOptionalExtensionPermission,
  revokeOptionalHostOriginPattern,
  runWithTemporaryHostPermission,
  setAuthStorageMode,
  setAuthToken,
  setServerBaseUrl,
  subscribeExtensionStorageChanges,
  switchServerEndpointWithCleanup,
  syncExtensionMetadata,
} from '../../frontend/src/utils/extensionBridge/index.ts';
import { openExtensionOptionsUrl } from '../../frontend/src/utils/extensionOptionalApis.ts';
import { installWebDeskPreload } from '../src/preload/core.ts';
import {
  buildContextMenuDefinitions,
  CONTEXT_MENU_SIGNATURE_SESSION_KEY,
  clearCachedPopupServerHealth,
  computeContextMenuPagesSignature,
  createExtensionBookmarkId,
  decodeJwtPayload,
  extractValidMetaPages,
  formatPendingBadgeText,
  getCachedPopupServerHealth,
  getJwtExpiryMs,
  getPersistedContextMenuSignature,
  hasActiveWebDeskNewTab,
  healStaleActionFeedbackBadge,
  inspectAuthTokenState,
  isMatchingNewTabUrl,
  isTransientFeedbackBadgeText,
  MENU_ID_ADD_LINK,
  MENU_ID_ADD_LINK_DOCK,
  MENU_ID_ADD_LINK_ROOT,
  MENU_ID_ADD_PAGE,
  MENU_ID_ADD_PAGE_DOCK,
  MENU_ID_ADD_PAGE_ROOT,
  openOrFocusWebDeskTab,
  PENDING_BADGE_BG_COLOR,
  POPUP_HEALTH_CACHE_TTL_MS,
  POPUP_HEALTH_FAILED_CACHE_TTL_MS,
  parseContextMenuClickTarget,
  recordActionFeedbackBadgeTimestamp,
  resolveExtensionOriginInfo,
  setCachedPopupServerHealth,
  setPersistedContextMenuSignature,
  syncPendingQueueActionBadge,
} from '../src/shared/extensionUx.ts';
import {
  deriveFaviconFromUrl,
  deriveLinkFallbackTitle,
  EXT_ICON_FALLBACK_COLORS,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  MAX_FAVICON_URL_LENGTH,
  pickExtFallbackColor,
  sanitizeBookmarkFaviconUrl,
  sanitizeIconCandidateUrl,
  validateAndNormalizeWebUrl,
  validateCustomFaviconUrl,
} from '../src/shared/urlUtils.ts';

interface MemoryWindowStorage {
  readonly length: number;
  key: (index: number) => string | null;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  dump: () => Record<string, string>;
}

function createMemoryLocalStorage(): MemoryWindowStorage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key: (index) => {
      const keys = Array.from(store.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    dump: () => Object.fromEntries(store.entries()),
  };
}

interface MockChromeOptions {
  getLastError?: string | null;
  setLastError?: string | null;
  removeLastError?: string | null;
  enableGetKeys?: boolean;
  enableSessionStorage?: boolean;
  getDelayMs?: number;
  permissionGrantResult?: boolean;
}

interface MockTabEntry {
  id: number;
  windowId?: number;
  url?: string;
  pendingUrl?: string;
  active?: boolean;
}

interface MockExtensionContext {
  contextType: string;
  documentUrl: string;
  tabId?: number;
  windowId?: number;
}

interface MockChromeController {
  localStore: Map<string, unknown>;
  sessionStore: Map<string, unknown>;
  getCalls: Array<string | string[] | Record<string, unknown> | null | undefined>;
  getKeysCalls: number;
  setCalls: Array<Record<string, unknown>>;
  requestedOrigins: string[][];
  removedOrigins: string[][];
  createdTabs: Array<{ url?: string; active?: boolean }>;
  updatedTabs: Array<{ tabId: number; props: { active?: boolean } }>;
  focusedWindows: number[];
  queriedTabs: MockTabEntry[];
  activeContexts: MockExtensionContext[];
  badgeState: { text: string; color: string };
  options: MockChromeOptions;
  emitStorageChange: (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: 'local' | 'session',
  ) => void;
}

const EXT_ID = 'gcjapfhfjkajhphodmbapdfgafoodajg';
const NEWTAB_HTML_URL = `chrome-extension://${EXT_ID}/newtab.html`;

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalWindow = globalRecord.window;
const originalChrome = globalRecord.chrome;
const originalPreload = globalRecord.__WEBDESK_PRELOAD__;
const originalFetch = globalRecord.fetch;
const originalNavigator = globalRecord.navigator;

function installMockWindow(origin = `chrome-extension://${EXT_ID}`): {
  localStorage: MemoryWindowStorage;
  openedUrls: string[];
} {
  const localStorage = createMemoryLocalStorage();
  const openedUrls: string[] = [];
  globalRecord.window = {
    localStorage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
    },
    open: (url: string) => {
      openedUrls.push(url);
      return null;
    },
  };
  return { localStorage, openedUrls };
}

function installMockChrome(initialOptions: MockChromeOptions = {}): MockChromeController {
  const localStore = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const getCalls: Array<string | string[] | Record<string, unknown> | null | undefined> = [];
  const setCalls: Array<Record<string, unknown>> = [];
  const requestedOrigins: string[][] = [];
  const removedOrigins: string[][] = [];
  const createdTabs: Array<{ url?: string; active?: boolean }> = [];
  const updatedTabs: Array<{ tabId: number; props: { active?: boolean } }> = [];
  const focusedWindows: number[] = [];
  const queriedTabs: MockTabEntry[] = [];
  const activeContexts: MockExtensionContext[] = [];
  const badgeState = { text: '', color: '' };
  const storageListeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
  >();
  const options: MockChromeOptions = {
    permissionGrantResult: true,
    ...initialOptions,
  };

  let getKeysCalls = 0;

  const runtimeObj: {
    id: string;
    lastError?: { message: string };
    getURL: (path: string) => string;
    getContexts?: (filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }) => Promise<MockExtensionContext[]>;
  } = {
    id: EXT_ID,
    getURL: (relPath: string) => `chrome-extension://${EXT_ID}/${relPath.replace(/^\/+/, '')}`,
    getContexts: async (filter) => {
      return activeContexts.filter((ctx) => {
        if (filter.contextTypes && !filter.contextTypes.includes(ctx.contextType)) {
          return false;
        }
        if (filter.documentUrls && !filter.documentUrls.includes(ctx.documentUrl)) {
          return false;
        }
        return true;
      });
    },
  };

  const withRuntimeError = <T>(errMsg: string | null | undefined, invokeCb: () => T): T => {
    if (errMsg) {
      runtimeObj.lastError = { message: errMsg };
      try {
        return invokeCb();
      } finally {
        delete runtimeObj.lastError;
      }
    }
    delete runtimeObj.lastError;
    return invokeCb();
  };

  const localArea: Record<string, unknown> = {
    get: (
      keys?: string | string[] | Record<string, unknown> | null,
      cb?: (items: Record<string, unknown>) => void,
    ) => {
      getCalls.push(keys);

      const produceResult = (): Record<string, unknown> => {
        if (options.getLastError) {
          return {};
        }
        const out: Record<string, unknown> = {};
        if (keys === null || keys === undefined) {
          for (const [k, v] of localStore.entries()) {
            out[k] = v;
          }
        } else if (typeof keys === 'string') {
          if (localStore.has(keys)) {
            out[keys] = localStore.get(keys);
          }
        } else if (Array.isArray(keys)) {
          for (const k of keys) {
            if (localStore.has(k)) {
              out[k] = localStore.get(k);
            }
          }
        } else {
          Object.assign(out, keys);
          for (const k of Object.keys(keys)) {
            if (localStore.has(k)) {
              out[k] = localStore.get(k);
            }
          }
        }
        return out;
      };

      const deliver = () => {
        const result = produceResult();
        if (cb) {
          withRuntimeError(options.getLastError, () => cb(result));
        }
        if (options.getLastError) {
          return Promise.reject(new Error(options.getLastError));
        }
        return Promise.resolve(result);
      };

      if (options.getDelayMs && options.getDelayMs > 0) {
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          setTimeout(() => {
            const result = produceResult();
            if (cb) {
              withRuntimeError(options.getLastError, () => cb(result));
            }
            if (options.getLastError) {
              reject(new Error(options.getLastError));
            } else {
              resolve(result);
            }
          }, options.getDelayMs);
        });
      }

      if (cb) {
        withRuntimeError(options.getLastError, () => cb(produceResult()));
        return undefined;
      }
      return deliver();
    },

    set: (items: Record<string, unknown>, cb?: () => void) => {
      setCalls.push(items);
      if (!options.setLastError) {
        for (const [k, v] of Object.entries(items)) {
          localStore.set(k, v);
        }
      }
      if (cb) {
        withRuntimeError(options.setLastError, () => cb());
        return undefined;
      }
      if (options.setLastError) {
        return Promise.reject(new Error(options.setLastError));
      }
      return Promise.resolve();
    },

    remove: (keys: string | string[], cb?: () => void) => {
      if (!options.removeLastError) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) {
          localStore.delete(k);
        }
      }
      if (cb) {
        withRuntimeError(options.removeLastError, () => cb());
        return undefined;
      }
      if (options.removeLastError) {
        return Promise.reject(new Error(options.removeLastError));
      }
      return Promise.resolve();
    },
  };

  if (options.enableGetKeys) {
    localArea.getKeys = (cb?: (keys: string[]) => void) => {
      getKeysCalls += 1;
      const keys = Array.from(localStore.keys());
      if (cb) {
        withRuntimeError(null, () => cb(keys));
        return undefined;
      }
      return Promise.resolve(keys);
    };
  }

  const sessionArea: Record<string, unknown> | undefined = options.enableSessionStorage
    ? {
        get: (keys?: string | string[] | null, cb?: (items: Record<string, unknown>) => void) => {
          const out: Record<string, unknown> = {};
          if (!keys) {
            for (const [k, v] of sessionStore.entries()) out[k] = v;
          } else if (typeof keys === 'string') {
            if (sessionStore.has(keys)) out[keys] = sessionStore.get(keys);
          } else if (Array.isArray(keys)) {
            for (const k of keys) {
              if (sessionStore.has(k)) out[k] = sessionStore.get(k);
            }
          }
          cb?.(out);
          return Promise.resolve(out);
        },
        set: (items: Record<string, unknown>, cb?: () => void) => {
          for (const [k, v] of Object.entries(items)) {
            sessionStore.set(k, v);
          }
          cb?.();
          return Promise.resolve();
        },
        remove: (keys: string | string[], cb?: () => void) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) sessionStore.delete(k);
          cb?.();
          return Promise.resolve();
        },
      }
    : undefined;

  globalRecord.chrome = {
    runtime: runtimeObj,
    tabs: {
      query: (
        queryInfo: { active?: boolean; currentWindow?: boolean },
        cb?: (tabs: MockTabEntry[]) => void,
      ) => {
        const filtered = queriedTabs.filter((t) =>
          queryInfo.active !== undefined ? Boolean(t.active) === queryInfo.active : true,
        );
        cb?.(filtered);
        return Promise.resolve(filtered);
      },
      update: (tabId: number, props: { active?: boolean }, cb?: (tab: MockTabEntry) => void) => {
        updatedTabs.push({ tabId, props });
        const resultTab: MockTabEntry = { id: tabId, ...props };
        cb?.(resultTab);
        return Promise.resolve(resultTab);
      },
      create: (props: { url?: string; active?: boolean }, cb?: (tab: unknown) => void) => {
        createdTabs.push(props);
        cb?.({ id: 1, ...props });
        return Promise.resolve({ id: 1, ...props });
      },
    },
    windows: {
      update: (windowId: number, _info: { focused?: boolean }, cb?: (win: unknown) => void) => {
        focusedWindows.push(windowId);
        cb?.({ id: windowId, focused: true });
        return Promise.resolve({ id: windowId, focused: true });
      },
    },
    action: {
      getBadgeText: (_details: { tabId?: number }, cb?: (text: string) => void) => {
        cb?.(badgeState.text);
        return Promise.resolve(badgeState.text);
      },
      setBadgeText: (details: { text: string }, cb?: () => void) => {
        badgeState.text = details.text;
        cb?.();
        return Promise.resolve();
      },
      setBadgeBackgroundColor: (details: { color: string }, cb?: () => void) => {
        badgeState.color = details.color;
        cb?.();
        return Promise.resolve();
      },
    },
    storage: {
      local: localArea,
      ...(sessionArea ? { session: sessionArea } : {}),
      onChanged: {
        addListener: (
          cb: (
            changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
            areaName: string,
          ) => void,
        ) => {
          storageListeners.add(cb);
        },
        removeListener: (
          cb: (
            changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
            areaName: string,
          ) => void,
        ) => {
          storageListeners.delete(cb);
        },
      },
    },
    permissions: {
      contains: () => Promise.resolve(Boolean(options.permissionGrantResult)),
      request: (req: { origins?: string[] }, cb?: (granted: boolean) => void) => {
        if (req.origins) {
          requestedOrigins.push([...req.origins]);
        }
        const granted = Boolean(options.permissionGrantResult);
        cb?.(granted);
        return Promise.resolve(granted);
      },
      remove: (req: { origins?: string[] }, cb?: (removed: boolean) => void) => {
        if (req.origins) {
          removedOrigins.push([...req.origins]);
        }
        cb?.(true);
        return Promise.resolve(true);
      },
    },
  };

  return {
    localStore,
    sessionStore,
    getCalls,
    get getKeysCalls() {
      return getKeysCalls;
    },
    setCalls,
    requestedOrigins,
    removedOrigins,
    createdTabs,
    updatedTabs,
    focusedWindows,
    queriedTabs,
    activeContexts,
    badgeState,
    options,
    emitStorageChange: (changes, areaName) => {
      for (const listener of storageListeners) {
        listener(changes, areaName);
      }
    },
  };
}

async function restoreAllGlobals(): Promise<void> {
  await clearCachedPopupServerHealth();
  await setAuthStorageMode('local').catch(() => undefined);
  setAuthToken(null);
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
  if (originalPreload === undefined) {
    delete globalRecord.__WEBDESK_PRELOAD__;
  } else {
    globalRecord.__WEBDESK_PRELOAD__ = originalPreload;
  }
  if (originalFetch === undefined) {
    delete globalRecord.fetch;
  } else {
    globalRecord.fetch = originalFetch;
  }
  if (originalNavigator === undefined) {
    delete globalRecord.navigator;
  } else {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  }
}

describe('Extension MV3 Core Reliability, Security Filtering & Protocol Parity', () => {
  afterEach(async () => {
    await restoreAllGlobals();
  });

  describe('1. Storage write lastError propagation & Chromium 130+ getKeys() queue scan', () => {
    it('rejects enqueuePendingExtensionBookmark and enqueuePendingBookmarkZeroDom when chrome.storage.local.set fails with runtime.lastError', async () => {
      installMockWindow();
      const mock = installMockChrome({
        setLastError: 'QUOTA_BYTES quota exceeded',
      });

      const sampleEntry: PendingExtensionBookmark = {
        id: 'fail-bm-1',
        title: 'GitHub',
        url: 'https://github.com',
        targetType: 'page',
        createdAt: Date.now(),
      };

      await assert.rejects(
        () => enqueuePendingExtensionBookmark(sampleEntry),
        /QUOTA_BYTES quota exceeded/,
        'extensionBridge enqueuePendingExtensionBookmark must reject on runtime.lastError',
      );

      await assert.rejects(
        () => enqueuePendingBookmark(sampleEntry),
        /QUOTA_BYTES quota exceeded/,
        'Zero-DOM service-worker queue must reject on runtime.lastError',
      );

      assert.equal(mock.localStore.has(buildPendingBookmarkKey('fail-bm-1')), false);

      // Also verify rejection still propagates when Web Locks API (navigator.locks.request) is active
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          locks: {
            request: async (_name: string, callback: () => Promise<void>) => {
              await callback();
            },
          },
        },
        configurable: true,
        writable: true,
      });

      await assert.rejects(
        () => enqueuePendingExtensionBookmark(sampleEntry),
        /QUOTA_BYTES quota exceeded/,
        'Web Locks wrapper must NEVER swallow storage write rejections',
      );
      await assert.rejects(
        () => enqueuePendingBookmark(sampleEntry),
        /QUOTA_BYTES quota exceeded/,
        'Zero-DOM Web Locks wrapper must NEVER swallow storage write rejections',
      );
    });

    it('uses chrome.storage.local.getKeys() when available to avoid full-storage deserialization', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableGetKeys: true });

      // Populate large unrelated metadata in chrome.storage.local
      mock.localStore.set(EXTENSION_STORAGE_KEYS.META, {
        pages: [{ id: 'p1', name: '主页', folders: [] }],
        user: null,
        updatedAt: 1000,
      });
      mock.localStore.set(EXTENSION_STORAGE_KEYS.SERVER_URL, 'https://selfhosted.example.com');

      const entry1: PendingExtensionBookmark = {
        id: 'fast-1',
        title: 'Rust Lang',
        url: 'https://www.rust-lang.org',
        targetType: 'page',
        createdAt: 1000,
      };
      await enqueuePendingExtensionBookmark(entry1, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS);

      // First enqueue had 0 matching pending keys -> should NOT have called get(null)!
      assert.equal(mock.getKeysCalls, 1);
      assert.equal(
        mock.getCalls.some((arg) => arg === null),
        false,
        'Must not call get(null) when getKeys() is supported',
      );

      // Second enqueue sees 1 matching pending key -> calls get(['webdesk_pending_add:fast-1']) only
      const entry2: PendingExtensionBookmark = {
        id: 'fast-2',
        title: 'MDN',
        url: 'https://developer.mozilla.org',
        targetType: 'dock',
        createdAt: 2000,
      };
      await enqueuePendingBookmark(entry2, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS);

      assert.equal(mock.getKeysCalls, 2);
      assert.deepEqual(mock.getCalls, [[buildPendingBookmarkKey('fast-1')]]);

      // Drain pending bookmarks via consumePendingExtensionAdds -> also uses getKeys()
      const consumedIds: string[] = [];
      const unsubscribe = consumePendingExtensionAdds((item) => {
        consumedIds.push(item.id);
      });
      await new Promise((r) => setTimeout(r, 25));
      unsubscribe();

      assert.deepEqual(consumedIds, ['fast-1', 'fast-2']);
      assert.equal(
        mock.getCalls.some((arg) => arg === null),
        false,
        'Consumer drain must also filter via getKeys() without full-storage get(null)',
      );
    });
  });

  describe('2. Hydration race protection & custom SERVER_URL preservation on read errors', () => {
    it('never overwrites custom SERVER_URL when preload or chrome.storage.local.get reports an error', async () => {
      const { localStorage } = installMockWindow();
      const customServer = 'https://nas.my-private-cloud.example:8443';

      // Case A: __WEBDESK_PRELOAD__ reports __preloadError: true AND fallback read fails with lastError
      const mockA = installMockChrome({
        getLastError: 'LevelDB corruption / I/O error',
      });
      mockA.localStore.set(EXTENSION_STORAGE_KEYS.SERVER_URL, customServer);
      localStorage.setItem(EXTENSION_STORAGE_KEYS.SERVER_URL, customServer);

      globalRecord.__WEBDESK_PRELOAD__ = Promise.resolve({
        __preloadError: true,
      });

      const resA = await hydrateExtensionStorage();
      assert.equal(resA.serverUrl, customServer);
      assert.equal(
        mockA.setCalls.length,
        0,
        'Must NEVER call chromeStorageSet to overwrite SERVER_URL when preload & storage read fail',
      );
      assert.equal(mockA.localStore.get(EXTENSION_STORAGE_KEYS.SERVER_URL), customServer);

      // Case B: Direct chrome.storage.local.get fails with runtime.lastError (no __WEBDESK_PRELOAD__)
      // Even if window.localStorage is empty (cold profile cache), must NOT write DEFAULT_OFFICIAL_SERVER_URL into chrome.storage.local!
      localStorage.removeItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      const resB = await hydrateExtensionStorage();
      assert.equal(resB.serverUrl, DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(
        mockA.setCalls.length,
        0,
        'Must NEVER overwrite chrome.storage.local[SERVER_URL] with default URL on storage read error',
      );
      assert.equal(
        mockA.localStore.get(EXTENSION_STORAGE_KEYS.SERVER_URL),
        customServer,
        'Custom SERVER_URL in chrome.storage.local must survive transient read failure intact',
      );

      // Case C: Genuine fresh install (no read error, and SERVER_URL key truly absent) -> seeds default
      mockA.options.getLastError = null;
      mockA.localStore.clear();
      const resC = await hydrateExtensionStorage();
      assert.equal(resC.serverUrl, DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(mockA.setCalls.length, 1);
      assert.equal(
        mockA.localStore.get(EXTENSION_STORAGE_KEYS.SERVER_URL),
        DEFAULT_OFFICIAL_SERVER_URL,
      );
    });

    it('deduplicates concurrent hydrateExtensionStorage() calls across the 250ms boot race and purges preload token after completion', async () => {
      installMockWindow();
      const mock = installMockChrome();

      const preloadPayload: Record<string, unknown> = {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: 'https://custom-sync.example.com/',
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'secret-jwt-token-xyz',
      };

      globalRecord.__WEBDESK_PRELOAD__ = new Promise((resolve) => {
        setTimeout(() => resolve(preloadPayload), 60);
      });

      const p1 = hydrateExtensionStorage();
      await new Promise((r) => setTimeout(r, 20));
      const p2 = hydrateExtensionStorage();

      assert.equal(p1, p2, 'In-flight hydrationPromise singleton must be shared');

      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1.serverUrl, 'https://custom-sync.example.com');
      assert.equal(r2.token, 'secret-jwt-token-xyz');
      assert.equal(getAuthToken(), 'secret-jwt-token-xyz');
      assert.equal(
        mock.getCalls.length,
        0,
        'useAuthStore must NOT trigger a duplicate chrome.storage.local.get during in-flight preload hydration',
      );

      assert.equal(EXTENSION_STORAGE_KEYS.AUTH_TOKEN in preloadPayload, false);
      assert.equal(globalRecord.__WEBDESK_PRELOAD__, undefined);
    });
  });

  describe('3. Popup URL validation, live Favicon derivation & @webdesk/shared palette parity', () => {
    it('shares identical fallback color palette and hash function across @webdesk/shared, frontend, and extension', () => {
      assert.equal(ICON_FALLBACK_COLORS, FE_FALLBACK_COLORS);
      assert.equal(ICON_FALLBACK_COLORS, EXT_ICON_FALLBACK_COLORS);
      for (const seed of ['', 'GitHubhttps://github.com', 'WebDesk 云桌面', 'rust-lang.org']) {
        assert.equal(pickFallbackColor(seed), pickFeFallbackColor(seed));
        assert.equal(pickFallbackColor(seed), pickExtFallbackColor(seed));
      }
    });

    it('does not lock onto https://h/favicon.ico on partial typing and supports domains, LAN hosts, ports, and IPv6', () => {
      for (const partial of [
        'h',
        'ht',
        'http',
        'https',
        'https:',
        'https:/',
        'https://',
        'https://g',
        'https://github.c',
      ]) {
        assert.equal(
          deriveFaviconFromUrl(partial),
          '',
          `Partial input "${partial}" must NOT produce a premature favicon URL`,
        );
        assert.equal(validateAndNormalizeWebUrl(partial), null);
      }

      assert.equal(validateAndNormalizeWebUrl('github.com'), 'https://github.com');
      assert.equal(deriveFaviconFromUrl('github.com'), 'https://github.com/favicon.ico');
      assert.equal(
        deriveFaviconFromUrl('https://github.com/anthropics/claude-code'),
        'https://github.com/favicon.ico',
      );

      assert.equal(validateAndNormalizeWebUrl('http://[::1]:3000'), 'http://[::1]:3000');
      assert.equal(
        deriveFaviconFromUrl('http://[::1]:3000/dashboard'),
        'http://[::1]:3000/favicon.ico',
      );

      assert.equal(validateAndNormalizeWebUrl('http://localhost:5173'), 'http://localhost:5173');
      assert.equal(
        deriveFaviconFromUrl('http://localhost:5173'),
        'http://localhost:5173/favicon.ico',
      );
      assert.equal(validateAndNormalizeWebUrl('http://nas:5000'), 'http://nas:5000');
      assert.equal(deriveFaviconFromUrl('http://nas:5000'), 'http://nas:5000/favicon.ico');
      assert.equal(
        validateAndNormalizeWebUrl('http://192.168.1.25:8080/admin'),
        'http://192.168.1.25:8080/admin',
      );

      assert.equal(validateAndNormalizeWebUrl('javascript:alert(1)'), null);
      assert.equal(validateAndNormalizeWebUrl('data:text/html,<h1>x</h1>'), null);
      assert.equal(validateAndNormalizeWebUrl('ftp://files.example.com'), null);
    });

    it('blocks SVG data URIs, unsafe schemes, and >4096-byte raster data URIs with standard HTTPS /favicon.ico fallback', () => {
      const smallSafePng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      assert.equal(
        sanitizeBookmarkFaviconUrl(smallSafePng, 'https://example.com/app'),
        smallSafePng,
      );

      const maliciousSvgDataUri =
        'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
      assert.equal(sanitizeIconCandidateUrl(maliciousSvgDataUri), '');
      assert.equal(
        sanitizeBookmarkFaviconUrl(maliciousSvgDataUri, 'https://example.com/docs'),
        'https://example.com/favicon.ico',
      );

      const hugeRasterDataUri = `data:image/png;base64,${'A'.repeat(MAX_FAVICON_URL_LENGTH + 100)}`;
      assert.ok(hugeRasterDataUri.length > MAX_FAVICON_URL_LENGTH);
      assert.equal(sanitizeIconCandidateUrl(hugeRasterDataUri), '');
      assert.equal(
        sanitizeBookmarkFaviconUrl(hugeRasterDataUri, 'http://example.com/blog'),
        'https://example.com/favicon.ico',
      );

      assert.equal(
        sanitizeBookmarkFaviconUrl('javascript:alert(document.cookie)', 'https://github.com'),
        'https://github.com/favicon.ico',
      );
    });
  });

  describe('4. Least-privilege host permissions, IPv6 [::1] guidance & server switch protocol', () => {
    it('treats only official cloud URL as builtinAllowed, requests localhost/127.0.0.1 on demand, and returns clear guidance for IPv6 literals', async () => {
      installMockWindow();
      const mock = installMockChrome();

      // IPv6 literal detection
      assert.equal(isIpv6LiteralHost('[::1]'), true);
      assert.equal(isIpv6LiteralHost('::1'), true);
      assert.equal(isIpv6LiteralHost('[2001:db8::1]'), true);
      assert.equal(isIpv6LiteralHost('localhost'), false);
      assert.equal(isIpv6LiteralHost('127.0.0.1'), false);
      assert.equal(isIpv6LiteralHost('localhost:3000'), false);

      // Official cloud server -> resident builtinAllowed (never revocable),
      // yet still checks/requests actual runtime permission for Firefox MV3 compatibility
      assert.equal(isDefaultPermittedServer(DEFAULT_OFFICIAL_SERVER_URL), true);
      assert.deepEqual(resolveHostPermissionTarget(DEFAULT_OFFICIAL_SERVER_URL), {
        ok: true,
        builtinAllowed: true,
        pattern: 'https://webdesk.dyos.top/*',
      });

      const chromePerms = (
        globalRecord.chrome as {
          permissions: {
            contains: (req: { origins?: string[] }, cb?: (ok: boolean) => void) => Promise<boolean>;
            request: (req: { origins?: string[] }, cb?: (ok: boolean) => void) => Promise<boolean>;
          };
        }
      ).permissions;
      const origContains = chromePerms.contains;
      const containsCalls: string[][] = [];
      chromePerms.contains = (req, cb) => {
        containsCalls.push(req.origins ?? []);
        cb?.(false);
        return Promise.resolve(false);
      };
      assert.equal(await hasExtensionHostPermission(DEFAULT_OFFICIAL_SERVER_URL), false);
      assert.deepEqual(containsCalls, [['https://webdesk.dyos.top/*']]);
      chromePerms.contains = origContains;

      const officialGrant = await requestServerHostPermission(DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(officialGrant.granted, true);
      assert.deepEqual(mock.requestedOrigins, [['https://webdesk.dyos.top/*']]);
      mock.requestedOrigins.length = 0;

      // Localhost & 127.0.0.1 -> now on-demand optional_host_permissions (NOT resident!)
      assert.equal(isDefaultPermittedServer('http://localhost:3000'), false);
      assert.equal(isDefaultPermittedServer('http://127.0.0.1:3000'), false);
      assert.deepEqual(resolveHostPermissionTarget('http://localhost:3000'), {
        ok: true,
        builtinAllowed: false,
        pattern: 'http://localhost/*',
      });
      assert.deepEqual(resolveHostPermissionTarget('http://127.0.0.1:3000'), {
        ok: true,
        builtinAllowed: false,
        pattern: 'http://127.0.0.1/*',
      });

      const localGrant = await requestServerHostPermission('http://localhost:3000');
      assert.equal(localGrant.granted, true);
      assert.deepEqual(mock.requestedOrigins, [['http://localhost/*']]);

      // Removing localhost permission when switching back to official server succeeds
      assert.equal(
        await removeExtensionHostPermission('http://localhost:3000', DEFAULT_OFFICIAL_SERVER_URL),
        true,
      );
      assert.deepEqual(mock.removedOrigins, [['http://localhost/*']]);

      // Official resident permission is never removed
      assert.equal(
        await removeExtensionHostPermission(DEFAULT_OFFICIAL_SERVER_URL, 'http://localhost:3000'),
        false,
      );

      // IPv6 literal (`http://[::1]:3000`) -> intercepted cleanly with Chinese guidance without calling chrome.permissions.request
      const ipv6Target = resolveHostPermissionTarget('http://[::1]:3000');
      assert.equal(ipv6Target.ok, false);
      assert.equal(ipv6Target.isIpv6Literal, true);
      assert.ok(ipv6Target.error?.includes('http://localhost:3000'));
      assert.ok(ipv6Target.error?.includes('http://127.0.0.1:3000'));

      const reqCountBefore = mock.requestedOrigins.length;
      const ipv6Perm = await requestServerHostPermission('http://[::1]:3000');
      assert.equal(ipv6Perm.granted, false);
      assert.ok(ipv6Perm.error?.includes('http://localhost:3000'));
      assert.equal(
        mock.requestedOrigins.length,
        reqCountBefore,
        'Must NOT pass invalid IPv6 match pattern to chrome.permissions.request',
      );
    });

    it('accurately identifies loopback hosts vs non-loopback plaintext http:// server URLs', () => {
      assert.equal(isNonLoopbackHttpUrl('https://webdesk.dyos.top'), false);
      assert.equal(isNonLoopbackHttpUrl('https://192.168.1.50:8443'), false);
      assert.equal(isNonLoopbackHttpServerUrl('https://desk.example.com'), false);

      assert.equal(isLoopbackHostname('localhost'), true);
      assert.equal(isLoopbackHostname('127.0.0.1'), true);
      assert.equal(isLoopbackHostname('[::1]'), true);
      assert.equal(isNonLoopbackHttpUrl('http://localhost:3000'), false);
      assert.equal(isNonLoopbackHttpUrl('http://127.0.0.1:3000'), false);
      assert.equal(isNonLoopbackHttpUrl('http://[::1]:3000'), false);
      assert.equal(isNonLoopbackHttpServerUrl('http://[::1]:3000'), false);

      for (const riskyHttpUrl of [
        'http://192.168.1.100:3000',
        'http://10.0.0.12:8080',
        'http://172.16.0.5:3000',
        'http://nas.local:3000',
        'http://desk.example.com',
        'http://0.0.0.0:3000',
        'http://127.0.0.1.evil.com:3000',
      ]) {
        assert.equal(
          isNonLoopbackHttpUrl(riskyHttpUrl),
          true,
          `Expected "${riskyHttpUrl}" to require non-loopback HTTP risk confirmation`,
        );
        assert.equal(isNonLoopbackHttpServerUrl(riskyHttpUrl), true);
      }
    });

    it('revokes remote session on old server, clears local credentials & privacy caches via shared helper, and removes old optional_host_permissions on server switch', async () => {
      const { localStorage } = installMockWindow();
      const mock = installMockChrome({ enableSessionStorage: true });

      const oldCustomServer = 'https://old-desk.example.com:8443';
      setServerBaseUrl(oldCustomServer);
      await setAuthStorageMode('session');
      setAuthToken('old-jwt-token-123');
      localStorage.setItem(WEB_STORAGE_KEYS.BOUND_USER_ID, 'u1');
      localStorage.setItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u1`, '{"pages":["private"]}');
      localStorage.setItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u1`, '1');
      localStorage.setItem(WEB_STORAGE_KEYS.GUEST_CONFIG, '{"pages":["guest"]}');
      mock.localStore.set(EXTENSION_STORAGE_KEYS.META, {
        pages: [{ id: 'p1', name: '工作台', folders: [] }],
        user: { id: 'u1', username: 'alice', nickname: 'Alice', avatar: null },
        updatedAt: 12345,
      });

      const logoutCalls: Array<{ url: string; authHeader: string | null }> = [];
      globalRecord.fetch = async (input: string | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        logoutCalls.push({
          url: String(input),
          authHeader: headers.Authorization ?? null,
        });
        return new Response(JSON.stringify({ code: 0, data: null, message: 'ok' }), {
          status: 200,
        });
      };

      const switched = await switchServerEndpointWithCleanup(DEFAULT_OFFICIAL_SERVER_URL, {
        previousServerUrl: oldCustomServer,
      });

      assert.equal(switched.originChanged, true);
      assert.equal(switched.persistedUrl, DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(switched.hostPermissionRemoved, true);
      assert.equal(getServerBaseUrl(), DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(getAuthToken(), null);
      assert.equal(mock.localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);
      assert.equal(mock.sessionStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);
      // Session-mode switch clears BOUND_USER_ID and all SESSION_PRIVACY_PREFIXES while keeping guest config
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u1`), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u1`), null);
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.GUEST_CONFIG), '{"pages":["guest"]}');
      assert.deepEqual(logoutCalls, [
        {
          url: 'https://old-desk.example.com:8443/api/v1/auth/logout',
          authHeader: 'Bearer old-jwt-token-123',
        },
      ]);
      assert.deepEqual(mock.removedOrigins, [['https://old-desk.example.com/*']]);
      assert.equal(switched.clearedMeta?.user, null);
      assert.equal(switched.clearedMeta?.pages.length, 1);

      // Restore local mode for subsequent tests
      await setAuthStorageMode('local');

      // Shared clearExtensionStoredMetadataUser also clears user while preserving pages
      mock.localStore.set(EXTENSION_STORAGE_KEYS.META, {
        pages: [{ id: 'p2', name: '开发页', folders: [] }],
        user: { id: 'u2', username: 'bob', nickname: 'Bob', avatar: null },
        updatedAt: 999,
      });
      const cleared = await clearExtensionStoredMetadataUser();
      assert.equal(cleared?.user, null);
      assert.equal(cleared?.pages[0]?.id, 'p2');
    });

    it('opens cross-extension optionsUrl via chrome.tabs.create in MV3 and falls back to window.open when unavailable', () => {
      const { openedUrls } = installMockWindow();
      const mock = installMockChrome();

      const otherExtOptions = 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/options.html';
      openExtensionOptionsUrl(otherExtOptions);

      assert.deepEqual(mock.createdTabs, [{ url: otherExtOptions }]);
      assert.equal(openedUrls.length, 0);

      openExtensionOptionsUrl('javascript:alert(1)');
      assert.equal(mock.createdTabs.length, 1);
      assert.equal(openedUrls.length, 0);

      delete globalRecord.chrome;
      openExtensionOptionsUrl('https://example.com/ext-help');
      assert.deepEqual(openedUrls, ['https://example.com/ext-help']);
    });
  });

  describe('5. Extension UX upgrades: tab deduplication, pending badge, 45s health cache & multi-page menus', () => {
    it('focuses existing WebDesk newtab via getContexts or chrome://newtab/ query instead of stacking duplicate blank tabs', async () => {
      installMockWindow();
      const mock = installMockChrome();

      // Case 1: Active newtab context reported by chrome.runtime.getContexts -> focuses tab 77
      mock.activeContexts.push({
        contextType: 'TAB',
        documentUrl: NEWTAB_HTML_URL,
        tabId: 77,
        windowId: 10,
      });

      const res1 = await openOrFocusWebDeskTab();
      assert.deepEqual(res1, { action: 'focused', tabId: 77 });
      assert.deepEqual(mock.updatedTabs, [{ tabId: 77, props: { active: true } }]);
      assert.deepEqual(mock.focusedWindows, [10]);
      assert.equal(mock.createdTabs.length, 0);

      // Case 2: No getContexts hit, but current window has chrome://newtab/ -> focuses tab 88
      mock.activeContexts.length = 0;
      mock.queriedTabs.push({
        id: 88,
        windowId: 12,
        url: 'chrome://newtab/',
        active: false,
      });

      const res2 = await openOrFocusWebDeskTab();
      assert.deepEqual(res2, { action: 'focused', tabId: 88 });
      assert.equal(mock.createdTabs.length, 0);

      // Case 3: No open newtab anywhere -> creates a new tab
      mock.queriedTabs.length = 0;
      const res3 = await openOrFocusWebDeskTab();
      assert.deepEqual(res3, { action: 'created' });
      assert.equal(mock.createdTabs.length, 1);
    });

    it('updates toolbar badge with unconsumed pending bookmark count when no New Tab is open and clears badge once consumed', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableGetKeys: true });

      assert.equal(formatPendingBadgeText(0), '');
      assert.equal(formatPendingBadgeText(5), '5');
      assert.equal(formatPendingBadgeText(128), '99+');

      // Enqueue 2 bookmarks while no New Tab is open -> badge shows '2'
      await enqueuePendingBookmark({
        id: 'q1',
        title: 'One',
        url: 'https://one.example.com',
        targetType: 'page',
        createdAt: 1000,
      });
      await enqueuePendingBookmark({
        id: 'q2',
        title: 'Two',
        url: 'https://two.example.com',
        targetType: 'dock',
        createdAt: 2000,
      });

      const syncWhileClosed = await syncPendingQueueActionBadge();
      assert.equal(syncWhileClosed.pendingCount, 2);
      assert.equal(syncWhileClosed.hasActiveTab, false);
      assert.equal(mock.badgeState.text, '2');
      assert.equal(mock.badgeState.color, PENDING_BADGE_BG_COLOR);

      // Open New Tab consumes pending items -> badge clears to ''
      const consumed: string[] = [];
      const unsub = consumePendingExtensionAdds((entry) => {
        consumed.push(entry.id);
      });
      await new Promise((r) => setTimeout(r, 25));
      unsub();
      assert.deepEqual(consumed, ['q1', 'q2']);

      const syncAfterConsume = await syncPendingQueueActionBadge();
      assert.equal(syncAfterConsume.pendingCount, 0);
      assert.equal(mock.badgeState.text, '');
    });

    it('caches Popup server health check results for 45s in chrome.storage.session with seamless in-memory fallback', async () => {
      installMockWindow();
      const mockWithSession = installMockChrome({ enableSessionStorage: true });

      const sampleHealth = { ok: true, latencyMs: 18, version: '1.0.0' };
      const t0 = 1_700_000_000_000;

      await setCachedPopupServerHealth('https://webdesk.dyos.top/', sampleHealth, t0);
      assert.equal(mockWithSession.sessionStore.size, 1);

      // Within 45s TTL -> cache hit
      const hit = await getCachedPopupServerHealth<typeof sampleHealth>(
        'https://webdesk.dyos.top',
        POPUP_HEALTH_CACHE_TTL_MS,
        t0 + 30_000,
      );
      assert.deepEqual(hit, sampleHealth);

      // At/after 45s TTL -> expired (null)
      const expired = await getCachedPopupServerHealth<typeof sampleHealth>(
        'https://webdesk.dyos.top',
        POPUP_HEALTH_CACHE_TTL_MS,
        t0 + POPUP_HEALTH_CACHE_TTL_MS,
      );
      assert.equal(expired, null);

      // Fallback when chrome.storage.session is unavailable
      await clearCachedPopupServerHealth();
      installMockChrome({ enableSessionStorage: false });
      const offlineHealth = { ok: false, latencyMs: 5000, error: 'Timeout' };
      await setCachedPopupServerHealth('http://localhost:3000', offlineHealth, t0);

      const fallbackHit = await getCachedPopupServerHealth<typeof offlineHealth>(
        'http://localhost:3000/',
        POPUP_HEALTH_CACHE_TTL_MS,
        t0 + 10_000,
      );
      assert.deepEqual(fallbackHit, offlineHealth);
    });

    it('builds flat single-level context menus for 0-1 pages and dynamic two-level page + Dock submenus for multiple pages', () => {
      // 0 or 1 page -> flat 1-level quick bookmark menus
      assert.deepEqual(buildContextMenuDefinitions(extractValidMetaPages(null)), [
        { id: MENU_ID_ADD_PAGE, title: '添加到 WebDesk 云桌面', contexts: ['page'] },
        { id: MENU_ID_ADD_LINK, title: '收藏此链接到 WebDesk', contexts: ['link'] },
      ]);
      assert.equal(
        buildContextMenuDefinitions(
          extractValidMetaPages({ pages: [{ id: 'p-home', name: '常用主页' }] }),
        ).length,
        2,
      );

      // Multiple pages -> parent + each page + separator + Dock for both `page` and `link` contexts
      const multiPages = extractValidMetaPages({
        pages: [
          { id: 'p-work', name: '工作台' },
          { id: 'p-dev', name: '开发工具' },
        ],
      });
      const defs = buildContextMenuDefinitions(multiPages);
      const ids = defs.map((d) => d.id);
      assert.deepEqual(ids, [
        MENU_ID_ADD_PAGE_ROOT,
        'webdesk-add-page:page:p-work',
        'webdesk-add-page:page:p-dev',
        'webdesk-add-page:sep',
        MENU_ID_ADD_PAGE_DOCK,
        MENU_ID_ADD_LINK_ROOT,
        'webdesk-add-link:page:p-work',
        'webdesk-add-link:page:p-dev',
        'webdesk-add-link:sep',
        MENU_ID_ADD_LINK_DOCK,
      ]);

      // Parse click targets accurately
      assert.deepEqual(parseContextMenuClickTarget(MENU_ID_ADD_PAGE), {
        source: 'page',
        targetType: 'page',
      });
      assert.deepEqual(parseContextMenuClickTarget('webdesk-add-page:page:p-dev'), {
        source: 'page',
        targetType: 'page',
        targetPageId: 'p-dev',
      });
      assert.deepEqual(parseContextMenuClickTarget(MENU_ID_ADD_LINK_DOCK), {
        source: 'link',
        targetType: 'dock',
      });
      assert.equal(parseContextMenuClickTarget('unknown-menu-id'), null);
    });
  });

  describe('6. SW cold-wakeup menu signature dedup, badge self-heal, JWT expiry precheck, full UUID & link titles', () => {
    function makeMockJwt(payload: Record<string, unknown>): string {
      const toBase64Url = (obj: unknown) =>
        Buffer.from(JSON.stringify(obj), 'utf8')
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, '');
      return `${toBase64Url({ alg: 'HS256', typ: 'JWT' })}.${toBase64Url(payload)}.mock_sig`;
    }

    it('persists context menu signature in chrome.storage.session for SW cold-wakeup deduplication with safe fallback', async () => {
      const mock = installMockChrome({ enableSessionStorage: true });
      const pages = extractValidMetaPages({
        pages: [
          { id: 'p-home', name: '常用主页' },
          { id: 'p-dev', name: '开发工具' },
        ],
      });
      const sig = computeContextMenuPagesSignature(pages);

      assert.equal(await getPersistedContextMenuSignature(), null);
      await setPersistedContextMenuSignature(sig);
      assert.equal(mock.sessionStore.get(CONTEXT_MENU_SIGNATURE_SESSION_KEY), sig);
      assert.equal(await getPersistedContextMenuSignature(), sig);

      // Identical pages produce identical signature -> SW cold wakeup skips rebuild
      const sameSig = computeContextMenuPagesSignature(
        extractValidMetaPages({
          pages: [
            { id: 'p-home', name: '常用主页' },
            { id: 'p-dev', name: '开发工具' },
          ],
        }),
      );
      assert.equal(sameSig, sig);

      // Graceful fallback when chrome.storage.session is unavailable
      installMockChrome({ enableSessionStorage: false });
      await setPersistedContextMenuSignature(sig);
      assert.equal(await getPersistedContextMenuSignature(), null);
    });

    it('self-heals stale transient feedback badges ("✓" / "!") on SW wakeup while preserving normal queue counts', async () => {
      const mock = installMockChrome({ enableGetKeys: true });

      assert.equal(isTransientFeedbackBadgeText('✓'), true);
      assert.equal(isTransientFeedbackBadgeText('!'), true);
      assert.equal(isTransientFeedbackBadgeText('3'), false);
      assert.equal(isTransientFeedbackBadgeText(''), false);

      // Stale "✓" with empty pending queue -> healed to ""
      mock.badgeState.text = '✓';
      const healedEmpty = await healStaleActionFeedbackBadge();
      assert.equal(healedEmpty, true);
      assert.equal(mock.badgeState.text, '');

      // Stale "!" with 1 pending bookmark -> healed to "1"
      await enqueuePendingBookmark({
        id: 'heal-1',
        title: 'WebDesk',
        url: 'https://webdesk.dyos.top',
        targetType: 'page',
        createdAt: Date.now(),
      });
      mock.badgeState.text = '!';
      const healedPending = await healStaleActionFeedbackBadge();
      assert.equal(healedPending, true);
      assert.equal(mock.badgeState.text, '1');

      // Normal badge "1" is not touched
      const untouched = await healStaleActionFeedbackBadge();
      assert.equal(untouched, false);
      assert.equal(mock.badgeState.text, '1');
    });

    it('pre-checks local JWT exp via zero-dependency base64url decoding', () => {
      const nowMs = 1_750_000_000_000;
      const nowSec = Math.floor(nowMs / 1000);

      assert.equal(inspectAuthTokenState(null, nowMs), 'none');
      assert.equal(inspectAuthTokenState('', nowMs), 'none');
      assert.equal(inspectAuthTokenState('   ', nowMs), 'none');

      const validJwt = makeMockJwt({ sub: 'u1', nickname: '测试用户', exp: nowSec + 3600 });
      const decoded = decodeJwtPayload(validJwt);
      assert.equal(decoded?.sub, 'u1');
      assert.equal(decoded?.nickname, '测试用户');
      assert.equal(getJwtExpiryMs(validJwt), (nowSec + 3600) * 1000);
      assert.equal(inspectAuthTokenState(validJwt, nowMs), 'valid');

      const expiredJwt = makeMockJwt({ sub: 'u1', exp: nowSec - 10 });
      assert.equal(inspectAuthTokenState(expiredJwt, nowMs), 'expired');

      const exactBoundaryJwt = makeMockJwt({ sub: 'u1', exp: nowSec });
      assert.equal(inspectAuthTokenState(exactBoundaryJwt, nowMs), 'expired');

      // Fail-closed: token without numeric `exp`, malformed JWT, or opaque token must return 'invalid' (never 'valid')
      const noExpJwt = makeMockJwt({ sub: 'u1' });
      assert.equal(getJwtExpiryMs(noExpJwt), null);
      assert.equal(inspectAuthTokenState(noExpJwt, nowMs), 'invalid');
      assert.equal(inspectAuthTokenState('opaque-token', nowMs), 'invalid');
      assert.equal(inspectAuthTokenState('header.payload', nowMs), 'invalid');
      assert.equal(inspectAuthTokenState('a.!!!invalid-b64!!!.c', nowMs), 'invalid');
      assert.equal(
        inspectAuthTokenState(makeMockJwt({ sub: 'u1', exp: 'not-a-number' }), nowMs),
        'invalid',
      );

      // Custom skewSeconds works via @webdesk/shared isJwtExpired
      const nearExpiryJwt = makeMockJwt({ sub: 'u1', exp: nowSec + 15 });
      assert.equal(inspectAuthTokenState(nearExpiryJwt, nowMs, 0), 'valid');
      assert.equal(inspectAuthTokenState(nearExpiryJwt, nowMs, 30), 'expired');
    });

    it('generates full UUID bookmark IDs without 32-bit truncation', () => {
      const id1 = createExtensionBookmarkId();
      const id2 = createExtensionBookmarkId();

      assert.match(id1, /^ext-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      assert.notEqual(id1, id2);
    });

    it('derives friendly link fallback titles from URL pathname and validates custom favicon inputs', () => {
      assert.equal(
        deriveLinkFallbackTitle('https://example.com/docs/getting-started.html'),
        'getting started',
      );
      assert.equal(
        deriveLinkFallbackTitle('https://github.com/anthropics/claude-code'),
        'claude code',
      );
      assert.equal(
        deriveLinkFallbackTitle('https://example.com/guide/%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B'),
        '快速开始',
      );
      assert.equal(deriveLinkFallbackTitle('https://example.com/docs/index.html'), 'docs');
      assert.equal(deriveLinkFallbackTitle('https://example.com/posts/123456'), 'posts');
      assert.equal(deriveLinkFallbackTitle('https://www.example.com/'), 'example.com');
      assert.equal(
        deriveLinkFallbackTitle('https://www.example.com/550e8400-e29b-41d4-a716-446655440000'),
        'example.com',
      );

      // Custom icon validation surfaces explicit errors instead of silently falling back
      assert.deepEqual(validateCustomFaviconUrl(''), { ok: true, sanitized: '' });
      assert.deepEqual(validateCustomFaviconUrl('https://cdn.example.com/icon.png'), {
        ok: true,
        sanitized: 'https://cdn.example.com/icon.png',
      });
      const svgRes = validateCustomFaviconUrl('data:image/svg+xml;base64,PHN2Zz4=');
      assert.equal(svgRes.ok, false);
      const jsRes = validateCustomFaviconUrl('javascript:alert(1)');
      assert.equal(jsRes.ok, false);
      const longRes = validateCustomFaviconUrl(
        `https://example.com/${'a'.repeat(MAX_FAVICON_URL_LENGTH)}`,
      );
      assert.equal(longRes.ok, false);
    });
  });

  describe('7. normalizeServerBaseUrl parity, TypeScript preload normalization & session-only auth mode', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const preloadCorePath = path.resolve(currentDir, '../src/preload/core.ts');
    const distPreloadPath = path.resolve(currentDir, '../dist/preload.js');

    it('re-exports strict @webdesk/shared normalizeServerBaseUrl from extensionBridge without weakening', () => {
      assert.equal(normalizeServerBaseUrl('https://example.com/api/v1/'), 'https://example.com');
      assert.equal(
        normalizeServerBaseUrl('https://example.com/sub/api/?foo=1'),
        'https://example.com/sub',
      );
      assert.equal(
        normalizeServerBaseUrl('https://example.com/sub/api/v1/?foo=1#frag'),
        'https://example.com/sub',
      );
      assert.equal(normalizeServerBaseUrl('http://localhost:3000/api/v1'), 'http://localhost:3000');
      assert.equal(normalizeServerBaseUrl('javascript:alert(1)'), '');
      assert.equal(normalizeServerBaseUrl('not-a-valid-url'), '');
    });

    it('normalizes server URLs and respects session auth mode in TypeScript preload (and compiled dist/preload.js when built)', async () => {
      const runPreload = async (
        localInitial: Record<string, unknown>,
        sessionInitial: Record<string, unknown>,
      ) => {
        const { localStorage } = installMockWindow();
        localStorage.setItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN, 'legacy-plaintext-jwt');

        globalRecord.chrome = {
          runtime: { id: EXT_ID },
          storage: {
            local: {
              get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
                const out: Record<string, unknown> = {};
                for (const k of keys) {
                  if (k in localInitial) out[k] = localInitial[k];
                }
                cb(out);
              },
            },
            session: {
              get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
                const out: Record<string, unknown> = {};
                for (const k of keys) {
                  if (k in sessionInitial) out[k] = sessionInitial[k];
                }
                cb(out);
              },
            },
          },
        };

        const preloadPromise = installWebDeskPreload();
        const payload = await preloadPromise;
        return { payload, localStorage };
      };

      // Case A: Strips /api/v1/ and query/hash while preserving reverse-proxy subpath
      const caseA = await runPreload(
        {
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: 'https://example.com/sub/api/?foo=1#bar',
          [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'local-jwt-a',
        },
        {},
      );
      assert.equal(
        caseA.localStorage.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL),
        'https://example.com/sub',
      );
      assert.equal(caseA.localStorage.getItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), null);
      assert.equal(caseA.payload[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], 'local-jwt-a');
      assert.equal(caseA.payload[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE], 'local');

      // Case B: Strips root /api/v1/ and reads JWT exclusively from chrome.storage.session when mode is 'session'
      const caseB = await runPreload(
        {
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: 'https://example.com/api/v1/',
          [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session',
          [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'stale-local-jwt-must-be-ignored',
        },
        {
          [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'live-session-jwt-b',
        },
      );
      assert.equal(
        caseB.localStorage.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL),
        'https://example.com',
      );
      assert.equal(caseB.localStorage.getItem(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), null);
      assert.equal(caseB.payload[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE], 'session');
      assert.equal(caseB.payload[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], 'live-session-jwt-b');

      // Case C: After browser restart (session empty), session mode does NOT resurrect stale local token
      const caseC = await runPreload(
        {
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: 'https://example.com/api/v1/',
          [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session',
          [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'stale-local-jwt',
        },
        {},
      );
      assert.equal(caseC.payload[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], undefined);

      // When built, also verify compiled zero-dependency dist/preload.js IIFE executes cleanly in vm
      if (fs.existsSync(distPreloadPath)) {
        const compiledCode = fs.readFileSync(distPreloadPath, 'utf8');
        const vmLs = createMemoryLocalStorage();
        const sandbox: Record<string, unknown> = {
          URL,
          Promise,
          Object,
          chrome: {
            runtime: { id: EXT_ID },
            storage: {
              local: {
                get: (_keys: string[], cb: (items: Record<string, unknown>) => void) =>
                  cb({
                    [EXTENSION_STORAGE_KEYS.SERVER_URL]: 'https://compiled.example.com/api/v1/',
                    [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'compiled-jwt',
                  }),
              },
            },
          },
          window: { localStorage: vmLs },
        };
        sandbox.globalThis = sandbox;
        vm.runInNewContext(compiledCode, sandbox);
        const compiledPayload = await (sandbox.__WEBDESK_PRELOAD__ as Promise<
          Record<string, unknown>
        >);
        assert.equal(
          vmLs.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL),
          'https://compiled.example.com',
        );
        assert.equal(compiledPayload[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], 'compiled-jwt');
      }
    });

    it('migrates JWT cleanly between chrome.storage.local and chrome.storage.session and syncs readers', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableSessionStorage: true });

      // Default mode is 'local' for backward compatibility
      setAuthToken('jwt-initial-local');
      assert.equal(getAuthStorageMode(), 'local');
      assert.equal(mock.localStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), 'jwt-initial-local');
      assert.equal(mock.sessionStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);

      // Enable "auto-logout on browser close" -> migrates JWT to session & deletes local copy
      const toSession = await setAuthStorageMode('session');
      assert.equal(toSession.mode, 'session');
      assert.equal(toSession.token, 'jwt-initial-local');
      assert.equal(getAuthStorageMode(), 'session');
      assert.equal(mock.localStore.get(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE), 'session');
      assert.equal(mock.localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);
      assert.equal(mock.sessionStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), 'jwt-initial-local');

      // New login writes go to session storage only
      setAuthToken('jwt-fresh-session');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(mock.sessionStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), 'jwt-fresh-session');
      assert.equal(mock.localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);

      // Consistent reads across Popup/Options helper & NewTab hydration
      const snapshot = await readExtensionAuthTokenAndMode();
      assert.equal(snapshot.mode, 'session');
      assert.equal(snapshot.token, 'jwt-fresh-session');

      const hydrated = await hydrateExtensionStorage();
      assert.equal(hydrated.token, 'jwt-fresh-session');

      // Storage change subscription ignores local AUTH_TOKEN deletions while in session mode,
      // and reacts to session AUTH_TOKEN updates
      const observedTokens: Array<string | null> = [];
      const unsub = subscribeExtensionStorageChanges({
        onAuthTokenChange: (tok) => observedTokens.push(tok),
      });
      mock.emitStorageChange(
        { [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: { oldValue: 'old-local', newValue: undefined } },
        'local',
      );
      assert.deepEqual(observedTokens, []);
      mock.emitStorageChange(
        {
          [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: {
            oldValue: 'jwt-fresh-session',
            newValue: 'jwt-session-2',
          },
        },
        'session',
      );
      assert.deepEqual(observedTokens, ['jwt-session-2']);
      assert.equal(getAuthToken(), 'jwt-session-2');
      unsub();

      // Simulate browser close (chrome.storage.session cleared, chrome.storage.local preserved)
      mock.sessionStore.clear();
      const afterRestart = await hydrateExtensionStorage();
      assert.equal(afterRestart.token, null);
      assert.equal(getAuthStorageMode(), 'session');

      // Switch back to 'local' with an active session token -> migrates back & cleans session
      setAuthToken('jwt-back-to-local');
      await new Promise((r) => setTimeout(r, 10));
      const toLocal = await setAuthStorageMode('local');
      assert.equal(toLocal.mode, 'local');
      assert.equal(toLocal.token, 'jwt-back-to-local');
      assert.equal(mock.localStore.get(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE), 'local');
      assert.equal(mock.localStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), 'jwt-back-to-local');
      assert.equal(mock.sessionStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);

      // Clear everywhere removes from both areas
      mock.sessionStore.set(EXTENSION_STORAGE_KEYS.AUTH_TOKEN, 'leftover');
      await clearExtensionAuthTokenEverywhere();
      assert.equal(mock.localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);
      assert.equal(mock.sessionStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN), false);
      assert.equal(getAuthToken(), null);

      // Throws explicit error if chrome.storage.session is unavailable
      installMockChrome({ enableSessionStorage: false });
      await assert.rejects(() => setAuthStorageMode('session'), /chrome\.storage\.session/);
    });

    it('heals stale transient action feedback badge ("✓"/"!") automatically after newtab consumes pending queue', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableGetKeys: true });

      mock.badgeState.text = '✓';
      await enqueuePendingBookmark({
        id: 'heal-after-consume-1',
        title: 'Example',
        url: 'https://example.com',
        targetType: 'page',
        createdAt: 1000,
      });

      const consumed: string[] = [];
      const unsub = consumePendingExtensionAdds((entry) => {
        consumed.push(entry.id);
      });
      await new Promise((r) => setTimeout(r, 30));
      unsub();

      assert.deepEqual(consumed, ['heal-after-consume-1']);
      assert.equal(mock.badgeState.text, '');
    });

    it('clears bound user id and user-scoped caches in TypeScript preload on session/local logout and removes dead potato logic', async () => {
      const preloadCode = fs.readFileSync(preloadCorePath, 'utf8');
      assert.equal(
        preloadCode.includes('webdesk_potato_detect_v1'),
        false,
        'preload core must no longer contain dead webdesk_potato_detect_v1 logic',
      );

      const runWithLocalStorage = async (
        localInitial: Record<string, unknown>,
        sessionInitial: Record<string, unknown>,
        initialWindowLs: Record<string, string>,
      ) => {
        const { localStorage: ls } = installMockWindow();
        for (const [k, v] of Object.entries(initialWindowLs)) {
          ls.setItem(k, v);
        }
        globalRecord.chrome = {
          runtime: { id: EXT_ID },
          storage: {
            local: {
              get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
                const out: Record<string, unknown> = {};
                for (const k of keys) {
                  if (k in localInitial) out[k] = localInitial[k];
                }
                cb(out);
              },
            },
            session: {
              get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
                const out: Record<string, unknown> = {};
                for (const k of keys) {
                  if (k in sessionInitial) out[k] = sessionInitial[k];
                }
                cb(out);
              },
            },
          },
        };
        await installWebDeskPreload();
        return ls;
      };

      // Session mode without session token -> clears bound user id AND all user-scoped privacy caches
      const lsSessionExpired = await runWithLocalStorage(
        {
          [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session',
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        },
        {},
        {
          [WEB_STORAGE_KEYS.BOUND_USER_ID]: 'u42',
          [`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u42`]: '{"pages":[]}',
          [`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u42`]: '1',
          [WEB_STORAGE_KEYS.GUEST_CONFIG]: '{"pages":["guest"]}',
        },
      );
      assert.equal(lsSessionExpired.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), null);
      assert.equal(lsSessionExpired.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u42`), null);
      assert.equal(
        lsSessionExpired.getItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u42`),
        null,
      );
      assert.equal(lsSessionExpired.getItem(WEB_STORAGE_KEYS.GUEST_CONFIG), '{"pages":["guest"]}');

      // Local mode without local token -> clears bound user id while preserving guest config
      const lsLocalLoggedOut = await runWithLocalStorage(
        { [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'local' },
        {},
        {
          [WEB_STORAGE_KEYS.BOUND_USER_ID]: 'u42',
          [WEB_STORAGE_KEYS.GUEST_CONFIG]: '{"pages":["guest"]}',
        },
      );
      assert.equal(lsLocalLoggedOut.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), null);
      assert.equal(lsLocalLoggedOut.getItem(WEB_STORAGE_KEYS.GUEST_CONFIG), '{"pages":["guest"]}');

      // Session mode WITH live session token -> preserves bound user id and caches
      const lsSessionActive = await runWithLocalStorage(
        { [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session' },
        { [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'live-session-jwt' },
        {
          [WEB_STORAGE_KEYS.BOUND_USER_ID]: 'u42',
          [`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u42`]: '{"pages":[]}',
        },
      );
      assert.equal(lsSessionActive.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), 'u42');
      assert.equal(
        lsSessionActive.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u42`),
        '{"pages":[]}',
      );

      // OptionsApp handleClearAuth helper: clearLocalAccountPrivacyCaches
      const { localStorage } = installMockWindow();
      localStorage.setItem(WEB_STORAGE_KEYS.BOUND_USER_ID, 'u99');
      localStorage.setItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u99`, '{"pages":[]}');
      localStorage.setItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u99`, '1');
      clearLocalAccountPrivacyCaches({ clearUserScopedCaches: true });
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u99`), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u99`), null);
    });

    it('awaits async onAdd and onBeforeCommit before deleting pending keys, preserves remaining badge count, and prevents cross-tab META user clobbering', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableGetKeys: true, enableSessionStorage: true });

      // 1. Async onAdd + onBeforeCommit: key must remain in storage until async commit succeeds
      await enqueuePendingBookmark({
        id: 'async-1',
        title: 'Async Bookmark',
        url: 'https://async.example.com',
        targetType: 'page',
        createdAt: 1000,
      });

      const keyAsync1 = buildPendingBookmarkKey('async-1');
      let keyPresentDuringOnAdd = false;
      let keyPresentDuringBeforeCommit = false;
      let commitAllowed = false;

      const unsub1 = consumePendingExtensionAdds(
        async () => {
          await new Promise((r) => setTimeout(r, 15));
          keyPresentDuringOnAdd = mock.localStore.has(keyAsync1);
          return true;
        },
        {
          onBeforeCommit: async () => {
            await new Promise((r) => setTimeout(r, 10));
            keyPresentDuringBeforeCommit = mock.localStore.has(keyAsync1);
            return commitAllowed;
          },
        },
      );
      await new Promise((r) => setTimeout(r, 60));
      unsub1();

      assert.equal(keyPresentDuringOnAdd, true);
      assert.equal(keyPresentDuringBeforeCommit, true);
      // Because onBeforeCommit returned false, key must NOT have been deleted!
      assert.equal(mock.localStore.has(keyAsync1), true);

      // Re-run with commitAllowed = true -> now deleted after async onAdd & onBeforeCommit
      commitAllowed = true;
      const unsub2 = consumePendingExtensionAdds(
        async () => {
          await new Promise((r) => setTimeout(r, 10));
          return true;
        },
        {
          onBeforeCommit: async () => true,
        },
      );
      await new Promise((r) => setTimeout(r, 50));
      unsub2();
      assert.equal(mock.localStore.has(keyAsync1), false);

      // 2. Unified badge self-heal: when remaining > 0 and badge is stale '✓', heals to '1' (NOT '')
      await enqueuePendingBookmark({
        id: 'stay-1',
        title: 'Deferred',
        url: 'https://stay.example.com',
        targetType: 'page',
        createdAt: 2000,
      });
      mock.badgeState.text = '✓';
      const unsub3 = consumePendingExtensionAdds(() => false);
      await new Promise((r) => setTimeout(r, 40));
      unsub3();
      assert.equal(mock.localStore.has(buildPendingBookmarkKey('stay-1')), true);
      assert.equal(mock.badgeState.text, '1');

      // 3. Cross-tab webdesk_meta protection: stale logged-out Tab A calling syncExtensionMetadata(pages)
      //    must NOT overwrite Tab B's newly logged-in user with null!
      mock.localStore.set(EXTENSION_STORAGE_KEYS.META, {
        pages: [{ id: 'p-old', name: '旧页面', folders: [] }],
        user: { id: 'u-alice', username: 'alice', nickname: 'Alice', avatar: null },
        updatedAt: 5000,
      });

      syncExtensionMetadata([{ id: 'p-new', name: '新页面', items: [] }]);
      await flushExtensionMetadataWrites();

      const mergedMeta = mock.localStore.get(EXTENSION_STORAGE_KEYS.META) as {
        pages: Array<{ id: string; name: string }>;
        user: { id: string; username: string } | null;
      };
      assert.equal(mergedMeta.pages[0]?.id, 'p-new');
      assert.equal(mergedMeta.user?.id, 'u-alice');
      assert.equal(mergedMeta.user?.username, 'alice');

      // Explicit logout `syncExtensionMetadata(pages, null)` DOES clear user
      syncExtensionMetadata([{ id: 'p-new', name: '新页面', items: [] }], null);
      await flushExtensionMetadataWrites();
      const clearedMeta = mock.localStore.get(EXTENSION_STORAGE_KEYS.META) as {
        user: unknown;
      };
      assert.equal(clearedMeta.user, null);
    });
  });

  describe('8. Audit hardening: preload session resilience, temporary host revocation, bystander sync, preview tab exclusion & ✓ preservation', () => {
    it('preserves localStorage caches and leaves __preloadSessionResolved=false when preload session read transiently fails, then retries in hydrateExtensionStorage', async () => {
      const { localStorage } = installMockWindow();
      localStorage.setItem(WEB_STORAGE_KEYS.BOUND_USER_ID, 'u77');
      localStorage.setItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u77`, '{"pages":["mine"]}');
      localStorage.setItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u77`, '1');

      let sessionRuntimeErr: { message: string } | undefined = { message: 'session transient I/O' };
      globalRecord.chrome = {
        runtime: {
          id: EXT_ID,
          get lastError() {
            return sessionRuntimeErr;
          },
        },
        storage: {
          local: {
            get: (_keys: string[], cb: (items: Record<string, unknown>) => void) => {
              const savedErr = sessionRuntimeErr;
              sessionRuntimeErr = undefined;
              cb({
                [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
                [EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]: 'session',
              });
              sessionRuntimeErr = savedErr;
            },
          },
          session: {
            get: (_keys: string[], cb: (items: Record<string, unknown>) => void) => {
              cb({});
            },
          },
        },
      };

      const payload = await installWebDeskPreload();

      // Transient session read failure MUST NOT clear local caches and MUST set __preloadSessionResolved = false
      assert.equal(payload.__preloadSessionResolved, false);
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), 'u77');
      assert.equal(
        localStorage.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u77`),
        '{"pages":["mine"]}',
      );
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u77`), '1');

      // Now hydrateExtensionStorage() retries chrome.storage.session and recovers the live session token
      const mock = installMockChrome({ enableSessionStorage: true });
      mock.sessionStore.set(EXTENSION_STORAGE_KEYS.AUTH_TOKEN, 'recovered-session-jwt');
      globalRecord.__WEBDESK_PRELOAD__ = Promise.resolve(payload);

      const hydrated = await hydrateExtensionStorage();
      assert.equal(hydrated.token, 'recovered-session-jwt');
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), 'u77');
    });

    it('revokes freshly granted temporary host permissions in finally for Test Connection while keeping saved/existing grants', async () => {
      installMockWindow();
      const mock = installMockChrome();
      const chromeAny = globalRecord.chrome as {
        permissions: {
          contains: (req: { origins?: string[] }, cb?: (res: boolean) => void) => Promise<boolean>;
          getAll?: (
            cb?: (res: { permissions?: string[]; origins?: string[] }) => void,
          ) => Promise<unknown>;
          remove: (
            req: { permissions?: string[]; origins?: string[] },
            cb?: (removed: boolean) => void,
          ) => Promise<boolean>;
        };
      };

      const grantedOrigins = new Set<string>([`${DEFAULT_OFFICIAL_SERVER_URL}/*`]);
      const grantedPerms = new Set<string>(['storage', 'bookmarks', 'management']);
      const removedPermCalls: Array<{ permissions?: string[]; origins?: string[] }> = [];

      chromeAny.permissions.contains = (req, cb) => {
        const hasAll = (req.origins ?? []).every((o) => grantedOrigins.has(o));
        cb?.(hasAll);
        return Promise.resolve(hasAll);
      };
      chromeAny.permissions.getAll = (cb) => {
        const out = {
          permissions: Array.from(grantedPerms),
          origins: Array.from(grantedOrigins),
        };
        cb?.(out);
        return Promise.resolve(out);
      };
      chromeAny.permissions.remove = (req, cb) => {
        removedPermCalls.push(req);
        for (const o of req.origins ?? []) grantedOrigins.delete(o);
        for (const p of req.permissions ?? []) grantedPerms.delete(p);
        cb?.(true);
        return Promise.resolve(true);
      };

      // Case 1: Temporary test on unsaved staging origin -> revokes in finally
      const tempRes = await runWithTemporaryHostPermission(
        'https://staging.example.com:8443',
        async () => ({ ok: true, latencyMs: 12 }),
        { savedServerUrl: DEFAULT_OFFICIAL_SERVER_URL },
      );
      assert.equal(tempRes.granted, true);
      assert.equal(tempRes.temporaryGrantRevoked, true);
      assert.deepEqual(tempRes.result, { ok: true, latencyMs: 12 });
      assert.deepEqual(removedPermCalls[0], { origins: ['https://staging.example.com/*'] });

      // Case 2: Task throws -> STILL revokes temporary permission in finally
      await assert.rejects(
        () =>
          runWithTemporaryHostPermission(
            'https://failing.example.com',
            async () => {
              throw new Error('network boom');
            },
            { savedServerUrl: DEFAULT_OFFICIAL_SERVER_URL },
          ),
        /network boom/,
      );
      assert.deepEqual(removedPermCalls[1], { origins: ['https://failing.example.com/*'] });

      // Case 3: Previously granted origin -> NOT revoked
      grantedOrigins.add('https://existing.example.com/*');
      const existingRes = await runWithTemporaryHostPermission(
        'https://existing.example.com',
        async () => 'ok',
        { savedServerUrl: DEFAULT_OFFICIAL_SERVER_URL },
      );
      assert.equal(existingRes.temporaryGrantRevoked, false);
      assert.equal(removedPermCalls.length, 2);

      // Case 4: Unseen origin that matches savedServerUrl -> NOT revoked
      const savedRes = await runWithTemporaryHostPermission(
        'https://saved.example.com',
        async () => 'ok',
        { savedServerUrl: 'https://saved.example.com' },
      );
      assert.equal(savedRes.temporaryGrantRevoked, false);
      assert.equal(removedPermCalls.length, 2);

      // Case 5: listGrantedExtensionPermissions & revoke helpers
      const listed = await listGrantedExtensionPermissions();
      assert.ok(listed.permissions.includes('bookmarks'));
      assert.deepEqual(listed.customOrigins, ['https://existing.example.com/*']);

      assert.equal(await revokeOptionalExtensionPermission('bookmarks'), true);
      assert.equal(
        await revokeOptionalHostOriginPattern(`${DEFAULT_OFFICIAL_SERVER_URL}/*`),
        false,
      );
      assert.equal(await revokeOptionalHostOriginPattern('https://existing.example.com/*'), true);
      assert.equal(mock.requestedOrigins.length >= 3, true);
    });

    it('avoids bystander chrome.storage.remove race on SERVER_URL change, purges caches on session mode switch, and invalidates Popup health cache', async () => {
      const { localStorage } = installMockWindow();
      const mock = installMockChrome({ enableSessionStorage: true });
      const localRemoveCalls: Array<string | string[]> = [];
      const sessionRemoveCalls: Array<string | string[]> = [];

      const chromeStorage = (
        globalRecord.chrome as {
          storage: {
            local: { remove: (k: string | string[], cb?: () => void) => Promise<void> };
            session: { remove: (k: string | string[], cb?: () => void) => Promise<void> };
          };
        }
      ).storage;
      const origLocalRemove = chromeStorage.local.remove;
      const origSessionRemove = chromeStorage.session.remove;
      chromeStorage.local.remove = (keys, cb) => {
        localRemoveCalls.push(keys);
        return origLocalRemove(keys, cb);
      };
      chromeStorage.session.remove = (keys, cb) => {
        sessionRemoveCalls.push(keys);
        return origSessionRemove(keys, cb);
      };

      // 1. Bystander tab reacts to SERVER_URL origin change without touching chrome.storage.remove
      setAuthToken('tab-token');
      localRemoveCalls.length = 0;
      sessionRemoveCalls.length = 0;
      const seenUrls: string[] = [];
      const unsub = subscribeExtensionStorageChanges({
        onServerUrlChange: (url) => seenUrls.push(url),
      });

      mock.emitStorageChange(
        {
          [EXTENSION_STORAGE_KEYS.SERVER_URL]: {
            oldValue: DEFAULT_OFFICIAL_SERVER_URL,
            newValue: 'https://new-server.example.com',
          },
        },
        'local',
      );
      unsub();

      assert.deepEqual(seenUrls, ['https://new-server.example.com']);
      assert.equal(getAuthToken(), null);
      assert.equal(
        localRemoveCalls.length,
        0,
        'Bystander tab must NOT call chrome.storage.local.remove',
      );
      assert.equal(
        sessionRemoveCalls.length,
        0,
        'Bystander tab must NOT call chrome.storage.session.remove',
      );

      // 2. setAuthStorageMode('session') purges stale other-account caches and emits onAuthStorageModeChange
      localStorage.setItem(WEB_STORAGE_KEYS.BOUND_USER_ID, 'u-old');
      localStorage.setItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u-old`, '{"pages":["old"]}');
      localStorage.setItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u-old`, '1');

      const observedModes: string[] = [];
      const unsubMode = onAuthStorageModeChange((m) => observedModes.push(m));
      await setAuthStorageMode('session');
      unsubMode();

      assert.deepEqual(observedModes, ['session']);
      assert.equal(localStorage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.USER_CONFIG_PREFIX}u-old`), null);
      assert.equal(localStorage.getItem(`${WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX}u-old`), null);

      // 3. setServerBaseUrl invalidates Popup health cache key in chrome.storage.session
      mock.sessionStore.set(POPUP_HEALTH_CACHE_STORAGE_KEY, {
        'https://webdesk.dyos.top': { result: { ok: true }, cachedAt: Date.now() },
      });
      setServerBaseUrl('https://another.example.com');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(mock.sessionStore.has(POPUP_HEALTH_CACHE_STORAGE_KEY), false);

      // 4. Failed Popup health check cache expires after 5s (POPUP_HEALTH_FAILED_CACHE_TTL_MS) by default
      const t0 = 1_780_000_000_000;
      await setCachedPopupServerHealth(
        'https://offline.example.com',
        { ok: false, latencyMs: 1200, error: 'offline' },
        t0,
      );
      const hitWithin5s = await getCachedPopupServerHealth(
        'https://offline.example.com',
        undefined,
        t0 + POPUP_HEALTH_FAILED_CACHE_TTL_MS - 100,
      );
      assert.ok(hitWithin5s);
      const expiredAfter5s = await getCachedPopupServerHealth(
        'https://offline.example.com',
        undefined,
        t0 + POPUP_HEALTH_FAILED_CACHE_TTL_MS + 10,
      );
      assert.equal(expiredAfter5s, null);
    });

    it('matches newtab.html query/hash contexts without exact documentUrls filter and excludes ?preview= and ?share= sandbox tabs', async () => {
      installMockWindow();
      const mock = installMockChrome();
      const receivedFilters: Array<{ contextTypes?: string[]; documentUrls?: string[] }> = [];

      const runtimeAny = (
        globalRecord.chrome as {
          runtime: {
            getContexts: (f: {
              contextTypes?: string[];
              documentUrls?: string[];
            }) => Promise<unknown[]>;
          };
        }
      ).runtime;
      const origGetContexts = runtimeAny.getContexts;
      runtimeAny.getContexts = async (filter) => {
        receivedFilters.push(filter);
        return origGetContexts(filter);
      };

      // Only preview & share sandbox tabs open -> hasActiveWebDeskNewTab() MUST return false
      mock.activeContexts.push(
        { contextType: 'TAB', documentUrl: `${NEWTAB_HTML_URL}?preview=code123`, tabId: 11 },
        { contextType: 'TAB', documentUrl: `${NEWTAB_HTML_URL}?share=code456#top`, tabId: 12 },
      );
      assert.equal(await hasActiveWebDeskNewTab(), false);
      assert.equal(
        receivedFilters[0]?.documentUrls,
        undefined,
        'Must not pass exact documentUrls filter',
      );

      // Regular newtab with query/hash -> hasActiveWebDeskNewTab() MUST return true and openOrFocusWebDeskTab focuses it
      mock.activeContexts.push({
        contextType: 'TAB',
        documentUrl: `${NEWTAB_HTML_URL}?tab=home#page-1`,
        tabId: 55,
        windowId: 9,
      });
      assert.equal(await hasActiveWebDeskNewTab(), true);
      const focused = await openOrFocusWebDeskTab();
      assert.deepEqual(focused, { action: 'focused', tabId: 55 });
    });

    it('preserves unexpired ✓ feedback badge when consumePendingExtensionAdds drains pending queue to 0', async () => {
      installMockWindow();
      const mock = installMockChrome({ enableGetKeys: true, enableSessionStorage: true });

      mock.badgeState.text = '✓';
      await recordActionFeedbackBadgeTimestamp(Date.now());
      await enqueuePendingBookmark({
        id: 'preserve-check-1',
        title: 'Fresh Right Click',
        url: 'https://fresh.example.com',
        targetType: 'page',
        createdAt: Date.now(),
      });

      const consumed: string[] = [];
      const unsub = consumePendingExtensionAdds((entry) => {
        consumed.push(entry.id);
      });
      await new Promise((r) => setTimeout(r, 30));
      unsub();

      assert.deepEqual(consumed, ['preserve-check-1']);
      assert.equal(
        mock.badgeState.text,
        '✓',
        'Unexpired ✓ feedback badge must be preserved on live drain so SW 2.5s timer clears it',
      );
    });

    it('extracts Firefox moz-extension:// Origin UUID, protocol-aware shortcut guide, about:newtab matching, and unified storage keys', () => {
      assert.equal(POPUP_HEALTH_CACHE_STORAGE_KEY, EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE);
      assert.equal(
        CONTEXT_MENU_SIGNATURE_SESSION_KEY,
        EXTENSION_STORAGE_KEYS.CONTEXT_MENU_SIGNATURE,
      );

      const ffUuid = '12345678-1234-1234-1234-1234567890ab';
      const firefoxInfo = resolveExtensionOriginInfo({
        runtime: {
          id: 'webdesk@dyos.top',
          getURL: (p: string) => `moz-extension://${ffUuid}/${p.replace(/^\/+/, '')}`,
        },
      });
      assert.equal(firefoxInfo.protocol, 'moz-extension:');
      assert.equal(firefoxInfo.isFirefox, true);
      assert.equal(firefoxInfo.originId, ffUuid);
      assert.equal(firefoxInfo.runtimeId, 'webdesk@dyos.top');
      assert.equal(firefoxInfo.usesPerProfileUuid, true);
      assert.match(firefoxInfo.shortcutGuideText, /about:addons/);
      assert.doesNotMatch(firefoxInfo.shortcutGuideText, /chrome:\/\/extensions\/shortcuts/);

      const chromeInfo = resolveExtensionOriginInfo({
        runtime: {
          id: EXT_ID,
          getURL: (p: string) => `chrome-extension://${EXT_ID}/${p.replace(/^\/+/, '')}`,
        },
      });
      assert.equal(chromeInfo.protocol, 'chrome-extension:');
      assert.equal(chromeInfo.isFirefox, false);
      assert.equal(chromeInfo.originId, EXT_ID);
      assert.equal(chromeInfo.usesPerProfileUuid, false);
      assert.match(chromeInfo.shortcutGuideText, /chrome:\/\/extensions\/shortcuts/);

      const ffNewtab = `moz-extension://${ffUuid}/newtab.html`;
      assert.equal(isMatchingNewTabUrl('about:newtab', ffNewtab), true);
      assert.equal(isMatchingNewTabUrl('about:newtab/', ffNewtab), true);
      assert.equal(isMatchingNewTabUrl(ffNewtab, ffNewtab), true);
      assert.equal(
        isMatchingNewTabUrl(`${ffNewtab}?preview=1`, ffNewtab, { excludeSandbox: true }),
        false,
      );
      assert.equal(
        isMatchingNewTabUrl(`chrome-extension://${EXT_ID}/newtab.html`, '', {
          excludeSandbox: true,
        }),
        false,
      );
    });
  });
});
