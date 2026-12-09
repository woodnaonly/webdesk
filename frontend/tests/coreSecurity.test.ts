import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultDesktopConfig,
  normalizePresetItem,
  normalizePresetPage,
  toSystemAction,
  toThemeMode,
  toWidgetType,
} from '../src/data/defaultPresets.ts';
import {
  GUEST_CONFIG_STORAGE_KEY,
  GUEST_DIRTY_STORAGE_KEY,
  getUserConfigStorageKey,
  readAccountScopedRawConfig,
  readCloudDirtyFlag,
  readGuestDirtyFlag,
  removeCloudDirtyFlag,
  saveAccountScopedConfig,
  writeCloudDirtyFlag,
  type StorageLike,
} from '../src/utils/accountStorage.ts';
import { resolveIsDarkTheme, resolveSunsetIsDark } from '../src/utils/themeTokens.ts';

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

describe('defaultPresets enum exhaustiveness & extended metadata preservation', () => {
  it('retains newly added widget types, system actions, and sunset theme mode', () => {
    assert.equal(toWidgetType('countdown'), 'countdown');
    assert.equal(toWidgetType('hotlist'), 'hotlist');
    assert.equal(toWidgetType('quotes'), 'quotes');
    assert.equal(toWidgetType('unknown-widget'), undefined);

    assert.equal(toSystemAction('extensions'), 'extensions');
    assert.equal(toSystemAction('bookmarks'), 'bookmarks');
    assert.equal(toSystemAction('unknown-action'), undefined);

    assert.equal(toThemeMode('sunset'), 'sunset');
    assert.equal(toThemeMode('dark'), 'dark');
    assert.equal(toThemeMode('invalid'), 'light');
  });

  it('preserves valid item.config, item.shell, and page.pinned while stripping unsafe CSS injections', () => {
    const item = normalizePresetItem({
      id: 'w-hotlist',
      type: 'widget',
      name: '今日热榜',
      size: '2x2',
      widgetType: 'hotlist',
      bgColor: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
      config: { source: 'github', limit: 10 },
      shell: {
        opacity: 0.85,
        borderRadius: 20,
        glass: true,
        frameless: false,
        bgTint: 'rgba(15, 23, 42, 0.6)',
      },
    });

    assert.equal(item.widgetType, 'hotlist');
    assert.deepEqual(item.config, { source: 'github', limit: 10 });
    assert.deepEqual(item.shell, {
      opacity: 0.85,
      borderRadius: 20,
      glass: true,
      frameless: false,
      bgTint: 'rgba(15, 23, 42, 0.6)',
    });

    const evilItem = normalizePresetItem({
      id: 'evil-item',
      type: 'system',
      name: '扩展',
      size: '1x1',
      action: 'extensions',
      bgColor: 'red; background-image: url(javascript:alert(1))',
      config: ['not-a-plain-record'],
      shell: {
        bgTint: 'url(https://evil.example.com/track.png)',
      },
    });

    assert.equal(evilItem.action, 'extensions');
    assert.equal(evilItem.bgColor, undefined);
    assert.equal(evilItem.config, undefined);
    assert.equal(evilItem.shell, undefined);

    const pinnedPage = normalizePresetPage({
      id: 'page-main',
      name: '主屏',
      pinned: true,
      items: [item],
    });
    assert.equal(pinnedPage.pinned, true);
    assert.equal(pinnedPage.items.length, 1);
  });
});

describe('sunset theme single source of truth & account storage isolation', () => {
  it('computes consistent day/night results via resolveSunsetIsDark and resolveIsDarkTheme', () => {
    const winterNoon = new Date(2026, 11, 8, 12, 0, 0);
    const winterDusk = new Date(2026, 11, 8, 17, 50, 0); // After 17:45 winter sunset, before 18:00
    assert.equal(resolveSunsetIsDark(winterNoon), false);
    assert.equal(resolveSunsetIsDark(winterDusk), true);
    assert.equal(resolveIsDarkTheme('sunset', false, winterDusk), true);
    assert.equal(resolveIsDarkTheme('sunset', true, winterNoon), false);
  });

  it('isolates authenticated user cache from guest cache and prevents guest dirty contamination', () => {
    const storage = createMemoryStorage();
    const guestCfg = createDefaultDesktopConfig();
    guestCfg.searchHistory = ['guest-only-query'];

    // 1. Guest modifies desktop -> writes webdesk_guest_config_v1 and sets webdesk_guest_dirty
    saveAccountScopedConfig(guestCfg, null, { markGuestDirty: true, storage });
    assert.equal(readGuestDirtyFlag(storage), true);
    assert.deepEqual(readAccountScopedRawConfig(null, storage)?.searchHistory, [
      'guest-only-query',
    ]);

    // 2. Logged-in User 101 saves private desktop -> writes webdesk_user_config_v1:101 ONLY
    const user101Cfg = createDefaultDesktopConfig();
    user101Cfg.searchHistory = ['user-101-private-secret'];
    const cleanGuestStorage = createMemoryStorage();
    saveAccountScopedConfig(user101Cfg, 101, { markGuestDirty: true, storage: cleanGuestStorage });

    assert.equal(cleanGuestStorage.getItem(GUEST_CONFIG_STORAGE_KEY), null);
    assert.equal(cleanGuestStorage.getItem(GUEST_DIRTY_STORAGE_KEY), null);
    assert.equal(readGuestDirtyFlag(cleanGuestStorage), false);
    assert.ok(cleanGuestStorage.getItem(getUserConfigStorageKey(101)));
    assert.deepEqual(readAccountScopedRawConfig(101, cleanGuestStorage)?.searchHistory, [
      'user-101-private-secret',
    ]);

    // 3. Per-user cloud dirty flags never bleed from User 101 to User 202
    writeCloudDirtyFlag(101, cleanGuestStorage);
    assert.equal(readCloudDirtyFlag(101, cleanGuestStorage), true);
    assert.equal(readCloudDirtyFlag(202, cleanGuestStorage), false);

    removeCloudDirtyFlag(101, cleanGuestStorage);
    assert.equal(readCloudDirtyFlag(101, cleanGuestStorage), false);
  });
});
