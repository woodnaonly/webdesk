import assert from 'node:assert/strict';
import test from 'node:test';
import {
  API_ERROR_REASON_CODES,
  IDB_ASSETS_DB_NAME,
  SESSION_PRIVACY_EXACT_KEYS,
  SESSION_PRIVACY_PREFIXES,
} from '@webdesk/shared';
import { clearLocalCacheAndReload } from '../src/components/error-boundary/emergencyRecovery.ts';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import { setLocale, translateErrorCode } from '../src/i18n/core.ts';
import type { DesktopConfig } from '../src/types/index.ts';
import { mergeDesktopConfigsCore } from '../src/utils/configMergeCore.ts';
import { clearLocalAccountPrivacyCaches } from '../src/utils/extensionBridge/authState.ts';
import {
  flushExtensionMetadataWrites,
  syncExtensionMetadata,
} from '../src/utils/extensionBridge/metadataAndPending.ts';

function makeBaseConfig(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  return {
    ...base,
    pages: [
      {
        id: 'page-home',
        name: '主页',
        items: [
          {
            id: 'item-a',
            type: 'link',
            name: 'Alpha',
            url: 'https://alpha.example.com',
            size: '1x1',
          },
          {
            id: 'item-b',
            type: 'link',
            name: 'Beta',
            url: 'https://beta.example.com',
            size: '1x1',
          },
        ],
      },
      {
        id: 'page-work',
        name: '工作',
        items: [
          {
            id: 'item-c',
            type: 'link',
            name: 'Jira',
            url: 'https://jira.example.com',
            size: '1x1',
          },
        ],
      },
    ],
    settings: {
      ...base.settings,
      clock: {
        ...base.settings.clock,
        showSeconds: false,
      },
      wallpaper: {
        ...base.settings.wallpaper,
        type: 'solid',
        value: '#0f172a',
        blur: 0,
      },
    },
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

test('mergeDesktopConfigsCore performs 3-way merge with baseline: keeps secondary pages, respects local deletions, and preserves local setting edits', () => {
  const baseline = makeBaseConfig();

  // Local device: deleted item-b from page-home, added item-local-work to page-work, changed clock.showSeconds to true
  const local = structuredClone(baseline);
  local.pages[0].items = local.pages[0].items.filter((i) => i.id !== 'item-b');
  local.pages[1].items.push({
    id: 'item-local-work',
    type: 'link',
    name: 'Local Work Tool',
    url: 'https://local-work.example.com',
    size: '1x1',
  });
  local.settings.clock.showSeconds = true;

  // Remote device: added item-remote-home to page-home, changed wallpaper blur to 12
  const remote = structuredClone(baseline);
  remote.pages[0].items.push({
    id: 'item-remote-home',
    type: 'link',
    name: 'Remote Home Link',
    url: 'https://remote-home.example.com',
    size: '1x1',
  });
  remote.settings.wallpaper.blur = 12;

  const { merged } = mergeDesktopConfigsCore({ local, remote, base: baseline });

  // item-b was deleted locally and unchanged on remote -> should stay deleted
  const homeUrls = merged.pages[0].items.map((i) => i.url);
  assert.ok(homeUrls.includes('https://alpha.example.com'));
  assert.ok(homeUrls.includes('https://remote-home.example.com'));
  assert.ok(!homeUrls.includes('https://beta.example.com'));

  // item-local-work must remain on page-work (NOT dumped into page-home!)
  assert.ok(!homeUrls.includes('https://local-work.example.com'));
  const workPage = merged.pages.find((p) => p.id === 'page-work');
  assert.ok(workPage);
  assert.ok(workPage.items.some((i) => i.url === 'https://local-work.example.com'));

  // Both non-conflicting setting edits preserved!
  assert.equal(merged.settings.clock.showSeconds, true);
  assert.equal(merged.settings.wallpaper.blur, 12);
});

test('mergeDesktopConfigsCore without baseline creates dedicated pages instead of dumping multi-page local icons into pages[0]', () => {
  const remote = makeBaseConfig();
  remote.pages = [remote.pages[0]]; // remote only has Home

  const local = makeBaseConfig();
  local.pages.push({
    id: 'page-design',
    name: '设计灵感',
    items: [
      {
        id: 'item-figma',
        type: 'link',
        name: 'Figma',
        url: 'https://www.figma.com',
        size: '1x1',
      },
    ],
  });

  const { merged } = mergeDesktopConfigsCore({ local, remote });

  const designPage = merged.pages.find((p) => p.id === 'page-design' || p.name === '设计灵感');
  assert.ok(designPage, 'Secondary local page should be preserved as its own page');
  assert.ok(designPage.items.some((i) => i.url === 'https://www.figma.com'));
  assert.ok(
    !merged.pages[0].items.some((i) => i.url === 'https://www.figma.com'),
    'Secondary page icons must not be dumped into pages[0]',
  );
});

test('translateErrorCode maps backend API_ERROR_REASON_CODES for both zh-CN and en-US', () => {
  setLocale('zh-CN');
  assert.match(
    translateErrorCode(API_ERROR_REASON_CODES.INVALID_CREDENTIALS, 'fallback'),
    /密码错误/,
  );
  assert.match(
    translateErrorCode(API_ERROR_REASON_CODES.CONFIG_VERSION_CONFLICT, 'fallback'),
    /版本冲突/,
  );

  setLocale('en-US');
  assert.match(
    translateErrorCode(API_ERROR_REASON_CODES.INVALID_CREDENTIALS, 'fallback'),
    /Incorrect account or password/i,
  );
  assert.match(
    translateErrorCode(API_ERROR_REASON_CODES.CONFIG_VERSION_CONFLICT, 'fallback'),
    /resolve the conflict/i,
  );

  // Unknown code falls back cleanly to caller fallback message
  assert.equal(translateErrorCode('UNKNOWN_REASON_CODE', 'Server fallback'), 'Server fallback');
  setLocale('zh-CN');
});

test('clearLocalCacheAndReload & clearLocalAccountPrivacyCaches purge all SESSION_PRIVACY_* keys and trigger IndexedDB cleanup', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  const mem = createMemoryStorage();
  const deletedDbs: string[] = [];
  let reloadCount = 0;

  const mockWindow = {
    localStorage: mem,
    location: {
      reload() {
        reloadCount += 1;
      },
    },
    setTimeout,
    clearTimeout,
  };

  Object.defineProperty(globalThis, 'window', {
    value: mockWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: mem,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: {
      deleteDatabase(name: string) {
        deletedDbs.push(name);
        return {};
      },
    },
    configurable: true,
    writable: true,
  });

  try {
    const seedPrivacyKeys = () => {
      for (const prefix of SESSION_PRIVACY_PREFIXES) {
        mem.setItem(`${prefix}sample_user`, 'secret');
      }
      for (const exact of SESSION_PRIVACY_EXACT_KEYS) {
        mem.setItem(exact, 'secret');
      }
      mem.setItem('unrelated_public_key', 'keep');
    };

    seedPrivacyKeys();
    clearLocalAccountPrivacyCaches({ clearUserScopedCaches: true });
    for (const prefix of SESSION_PRIVACY_PREFIXES) {
      assert.equal(mem.getItem(`${prefix}sample_user`), null);
    }
    for (const exact of SESSION_PRIVACY_EXACT_KEYS) {
      assert.equal(mem.getItem(exact), null);
    }
    assert.equal(mem.getItem('unrelated_public_key'), 'keep');
    assert.ok(deletedDbs.includes(IDB_ASSETS_DB_NAME));

    deletedDbs.length = 0;
    seedPrivacyKeys();
    clearLocalCacheAndReload();
    for (const prefix of SESSION_PRIVACY_PREFIXES) {
      assert.equal(mem.getItem(`${prefix}sample_user`), null);
    }
    for (const exact of SESSION_PRIVACY_EXACT_KEYS) {
      assert.equal(mem.getItem(exact), null);
    }
    assert.ok(deletedDbs.includes(IDB_ASSETS_DB_NAME));
    assert.equal(reloadCount, 1);
  } finally {
    Object.defineProperty(globalThis, 'window', {
      value: prevWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      value: prevIdb,
      configurable: true,
      writable: true,
    });
  }
});

test('syncExtensionMetadata deduplicates unchanged { pages, user } writes to chrome.storage.local', async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const setCalls: Array<Record<string, unknown>> = [];

  const mockChrome = {
    runtime: { id: 'ext-dedup-test', lastError: undefined },
    storage: {
      local: {
        set(items: Record<string, unknown>, cb?: () => void) {
          setCalls.push(items);
          cb?.();
        },
        get(_keys: unknown, cb?: (res: Record<string, unknown>) => void) {
          cb?.({});
        },
        remove(_keys: unknown, cb?: () => void) {
          cb?.();
        },
      },
    },
  };

  Object.defineProperty(globalThis, 'window', {
    value: { location: { protocol: 'chrome-extension:' }, chrome: mockChrome },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'chrome', {
    value: mockChrome,
    configurable: true,
    writable: true,
  });

  try {
    const pages = [
      { id: 'p1', name: 'Home', items: [] },
      { id: 'p2', name: 'Work', items: [] },
    ];
    syncExtensionMetadata(pages, null);
    await flushExtensionMetadataWrites();
    syncExtensionMetadata(pages, null);
    await flushExtensionMetadataWrites();
    assert.equal(setCalls.length, 1, 'Second identical call must be skipped by fingerprint cache');

    syncExtensionMetadata(
      [
        { id: 'p1', name: 'Home', items: [] },
        { id: 'p2', name: 'Work Renamed', items: [] },
      ],
      null,
    );
    await flushExtensionMetadataWrites();
    assert.equal(setCalls.length, 2, 'Changed page metadata must trigger a new write');
  } finally {
    Object.defineProperty(globalThis, 'chrome', {
      value: prevChrome,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'window', {
      value: prevWindow,
      configurable: true,
      writable: true,
    });
  }
});
