import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeCssEscapes,
  sanitizeCustomCss,
  sanitizeCustomCssUrl,
} from '../src/utils/cssSafety.ts';
import { isSafeColorOrGradient } from '../src/utils/bookmarks.ts';
import {
  GUEST_AI_CONFIG_STORAGE_KEY,
  GUEST_AI_SESSIONS_STORAGE_KEY,
  getAiConfigStorageKeyForUser,
  getAiSessionsStorageKeyForUser,
  readAccountScopedAiConfig,
  readAccountScopedAiSessions,
  sanitizeStoredAiConfig,
  sanitizeStoredAiMessage,
  sanitizeStoredAiSessions,
  saveAccountScopedAiConfig,
  saveAccountScopedAiSessions,
  type StorageLike,
} from '../src/utils/accountStorage.ts';
import {
  DEFAULT_EXT_SERVER_URL,
  EXT_STORAGE_KEYS,
  MAX_PENDING_EXTENSION_BOOKMARKS,
  enqueuePendingExtensionBookmark,
  getAuthToken,
  getPendingBookmarkStorageKey,
  getServerBaseUrl,
  hydrateExtensionStorage,
  isChromeExtension,
  removeExtensionHostPermission,
  setAuthToken,
  setServerBaseUrl,
} from '../src/utils/extensionBridge.ts';
import { mergeWithDefaults } from '../src/store/desktop/configSanitizer.ts';
import { createDefaultSettings, loadPresetsAsync } from '../src/data/defaultPresets.ts';
import type { LocalAiConfig } from '../src/types/index.ts';
import {
  API_ERROR_CODES,
  API_SUCCESS_CODE,
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  RATE_LIMIT_DEFAULTS,
  WEB_STORAGE_KEYS,
  buildAccountScopedStorageKey,
  buildPendingBookmarkKey,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
  isItemSize,
  isShareTtl,
  isWidgetType,
} from '@webdesk/shared';

const SAMPLE_RASTER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

interface MemoryStorage extends StorageLike {
  dump: () => Record<string, string>;
  clear: () => void;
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
    clear: () => {
      map.clear();
    },
  };
}

interface MockChromeEnv {
  localStore: Map<string, unknown>;
  removedOrigins: string[][];
}

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalWindow = globalRecord.window;
const originalChrome = globalRecord.chrome;
const originalPreload = globalRecord.__WEBDESK_PRELOAD__;

function installMockWindow(origin = 'https://webdesk.dyos.top'): MemoryStorage {
  const localStorage = createMemoryStorage();
  globalRecord.window = {
    localStorage,
    location: {
      origin,
      protocol: new URL(origin).protocol,
    },
  };
  return localStorage;
}

function installMockChromeExtension(
  extensionId = 'gcjapfhfjkajhphodmbapdfgafoodajg',
): MockChromeEnv {
  const localStore = new Map<string, unknown>();
  const removedOrigins: string[][] = [];

  globalRecord.chrome = {
    runtime: {
      id: extensionId,
    },
    storage: {
      local: {
        get: (
          keys?: string | string[] | Record<string, unknown> | null,
          cb?: (items: Record<string, unknown>) => void,
        ) => {
          let out: Record<string, unknown> = {};
          if (keys === null || keys === undefined) {
            out = Object.fromEntries(localStore.entries());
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
            out = { ...keys };
            for (const k of Object.keys(keys)) {
              if (localStore.has(k)) {
                out[k] = localStore.get(k);
              }
            }
          }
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
          for (const k of list) {
            localStore.delete(k);
          }
          cb?.();
          return Promise.resolve();
        },
      },
    },
    permissions: {
      contains: () => Promise.resolve(true),
      request: () => Promise.resolve(true),
      remove: (req: { origins?: string[] }, cb?: (removed: boolean) => void) => {
        if (req.origins) {
          removedOrigins.push([...req.origins]);
        }
        cb?.(true);
        return Promise.resolve(true);
      },
    },
  };

  return { localStore, removedOrigins };
}

function restoreGlobals(): void {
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
}

describe('P0-P3 security & architecture regressions', () => {
  afterEach(() => {
    restoreGlobals();
  });

  describe('1. CSS security sanitizer (hex Unicode escapes, bare image-set & gradient guard)', () => {
    it('decodes CSS Syntax Level 3 hex escapes and blocks obfuscated url(...) & @import rules', () => {
      assert.equal(decodeCssEscapes('\\75\\72\\6c'), 'url');
      assert.equal(decodeCssEscapes('\\000069 mport'), 'import');

      const obfuscatedCss = [
        '@\\69mport "https://evil.com/a.css";',
        '@\\000069 mport url("https://evil.com/b.css");',
        '@\\i\\m\\p\\o\\r\\t "https://evil.com/c.css";',
        '@im/*split*/\\70ort "https://evil.com/d.css";',
        '@\\63harset "utf-7";',
        '.leak-hex { background-image: \\75\\72\\6c("https://evil.com/x"); }',
        '.leak-space { background: \\75 \\72 \\6c ("https://evil.com/y"); }',
        '.leak-ident { background: \\u\\r\\l("https://evil.com/z"); }',
        '.leak-js { background: u/**/r\\6c("\\6a avascript:alert(1)"); }',
        '.leak-expr { width: \\65xpression(alert(1)); }',
      ].join('\n');

      const cleaned = sanitizeCustomCss(obfuscatedCss);
      assert.ok(
        !cleaned.toLowerCase().includes('@import'),
        'All @import variants must be stripped',
      );
      assert.ok(
        !cleaned.toLowerCase().includes('@charset'),
        'All @charset variants must be stripped',
      );
      assert.ok(!cleaned.includes('evil.com'), 'No external exfiltration host may survive');
      assert.ok(!cleaned.toLowerCase().includes('javascript:'), 'No javascript: URI may survive');
      assert.ok(!cleaned.toLowerCase().includes('expression('), 'No IE expression() may survive');
    });

    it('blocks bare-string image-set(...) / -webkit-image-set(...) without url() wrapper', () => {
      const bareImageSetCss = [
        '.bg1 { background-image: image-set("https://evil.com/x" 1x, "https://evil.com/x2" 2x); }',
        ".bg2 { background-image: -webkit-image-set('https://evil.com/track.png' 1x); }",
        '.bg3 { background-image: \\69mage-set("https://evil.com/hex.webp" 1x); }',
        '.bg4 { background-image: image-set("data:image/svg+xml;base64,PHN2Zy8+" 1x); }',
      ].join('\n');

      const cleaned = sanitizeCustomCss(bareImageSetCss);
      assert.ok(!cleaned.includes('evil.com'), 'External bare image-set URLs must be blocked');
      assert.ok(!cleaned.includes('svg+xml'), 'SVG data URIs in image-set must be blocked');
      assert.match(cleaned, /\.bg1\s*\{\s*background-image:\s*none;\s*\}/);
      assert.match(cleaned, /\.bg2\s*\{\s*background-image:\s*none;\s*\}/);
      assert.match(cleaned, /\.bg3\s*\{\s*background-image:\s*none;\s*\}/);
    });

    it('discards unclosed-quote / delimiter-escape obfuscations while preserving glassmorphism & safe assets', () => {
      const mixedCss = [
        '.bad-quote { background: url("https://evil.com/unclosed;',
        '.bad-delim { background: url\\("https://evil.com/delim"\\); color: #fff; }',
        '.glass-card {',
        '  border-radius: 22px;',
        '  backdrop-filter: blur(18px) saturate(160%);',
        '  -webkit-backdrop-filter: blur(18px);',
        '  background: linear-gradient(135deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.08));',
        '  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.28);',
        '}',
        '.safe-wall {',
        '  background-image: image-set("/uploads/wall-1x.webp" 1x, "/uploads/wall-2x.webp" 2x);',
        '}',
        `.safe-inline { background-image: url("${SAMPLE_RASTER_PNG}"); }`,
      ].join('\n');

      const cleaned = sanitizeCustomCss(mixedCss);
      assert.ok(!cleaned.includes('evil.com'));
      assert.ok(cleaned.includes('border-radius: 22px;'));
      assert.ok(cleaned.includes('backdrop-filter: blur(18px) saturate(160%);'));
      assert.ok(
        cleaned.includes(
          'linear-gradient(135deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.08))',
        ),
      );
      assert.ok(cleaned.includes('url("/uploads/wall-1x.webp") 1x'));
      assert.ok(cleaned.includes('url("/uploads/wall-2x.webp") 2x'));
      assert.ok(cleaned.includes(`url("${SAMPLE_RASTER_PNG}")`));

      // Verify sanitizeCustomCssUrl blocks arbitrary external hosts while allowing same-origin
      assert.equal(sanitizeCustomCssUrl('https://evil.com/leak.png'), '');
      installMockWindow('https://desk.example.com');
      assert.equal(
        sanitizeCustomCssUrl('https://desk.example.com/assets/bg.webp'),
        'https://desk.example.com/assets/bg.webp',
      );
      assert.equal(sanitizeCustomCssUrl('https://other.example.com/assets/bg.webp'), '');
    });

    it('enforces strict inline background guard in isSafeColorOrGradient', () => {
      // Valid colors & CSS gradients
      assert.equal(isSafeColorOrGradient('#1890ff'), true);
      assert.equal(isSafeColorOrGradient('rgba(15, 23, 42, 0.72)'), true);
      assert.equal(
        isSafeColorOrGradient('linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)'),
        true,
      );
      assert.equal(
        isSafeColorOrGradient(
          'radial-gradient(circle at 20% 20%, rgba(56,189,248,0.4), transparent 70%)',
        ),
        true,
      );

      // Must strictly reject backslashes, image-set(, url(, expression(, ;, {, }, <, >, /*
      const unsafeBackgrounds = [
        '\\75\\72\\6c("https://evil.com/x")',
        'linear-gradient(#000, #111), \\75\\72\\6c(https://evil.com/x)',
        'image-set("https://evil.com/x" 1x)',
        '-webkit-image-set("https://evil.com/x" 1x)',
        'IMAGE-SET("/uploads/a.png" 1x)',
        'url("https://evil.com/a.png")',
        'red; background-image: url(https://evil.com/a.png)',
        'red } body { display: none',
        'expression(alert(1))',
        'linear-gradient(red, blue) /* comment */',
      ];
      for (const bad of unsafeBackgrounds) {
        assert.equal(
          isSafeColorOrGradient(bad),
          false,
          `Expected isSafeColorOrGradient to reject: ${bad}`,
        );
      }
    });
  });

  describe('2. Account-isolated AI storage & extensionBridge token single source of truth', () => {
    const DEFAULT_AI: LocalAiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      syncEnabled: false,
      systemPrompt: '默认提示词',
    };

    it('isolates AI configs & chat sessions per userId and repairs corrupted JSON entries', () => {
      const storage = createMemoryStorage();

      assert.equal(getAiConfigStorageKeyForUser(null), GUEST_AI_CONFIG_STORAGE_KEY);
      assert.equal(getAiConfigStorageKeyForUser(101), 'webdesk_ai_config_v1:101');
      assert.equal(getAiSessionsStorageKeyForUser(null), GUEST_AI_SESSIONS_STORAGE_KEY);
      assert.equal(getAiSessionsStorageKeyForUser('202'), 'webdesk_ai_sessions_v1:202');

      // User 101 saves private unmanaged API key & confidential session
      saveAccountScopedAiConfig(
        { ...DEFAULT_AI, apiKey: 'sk-user-101-secret', model: 'deepseek-chat' },
        101,
        storage,
      );
      saveAccountScopedAiSessions(
        [
          {
            id: 'chat-101',
            title: 'User 101 私密对话',
            messages: [{ role: 'user', content: '我的私有密钥架构' }],
            updatedAt: '2026-12-08T08:00:00.000Z',
          },
        ],
        101,
        storage,
      );

      // Guest and User 202 never see User 101's API key or chat sessions
      assert.equal(readAccountScopedAiConfig(null, DEFAULT_AI, storage).apiKey, '');
      assert.equal(readAccountScopedAiConfig(202, DEFAULT_AI, storage).apiKey, '');
      assert.deepEqual(readAccountScopedAiSessions(null, storage), []);
      assert.deepEqual(readAccountScopedAiSessions(202, storage), []);

      // User 101 reads back own isolated data accurately
      assert.equal(
        readAccountScopedAiConfig(101, DEFAULT_AI, storage).apiKey,
        'sk-user-101-secret',
      );
      assert.equal(readAccountScopedAiSessions(101, storage)[0]?.title, 'User 101 私密对话');

      // Runtime guards filter out corrupted sessions/messages without crashing
      const dirtySessions: unknown = [
        null,
        'not-an-object',
        { id: '', title: '空 ID', messages: [] },
        { id: 'broken-msgs', title: '非数组消息', messages: { bad: true } },
        {
          id: '  valid-session  ',
          title: '部分损坏消息修复',
          messages: [
            null,
            { role: 'hacker', content: '非法角色' },
            { role: 'user', content: 12345 },
            { role: 'user', content: '保留正常提问' },
            { role: 'assistant', content: '保留正常回答' },
          ],
          updatedAt: '',
        },
      ];
      const repaired = sanitizeStoredAiSessions(dirtySessions);
      assert.equal(repaired.length, 1);
      assert.equal(repaired[0].id, 'valid-session');
      assert.deepEqual(repaired[0].messages, [
        { role: 'user', content: '保留正常提问' },
        { role: 'assistant', content: '保留正常回答' },
      ]);

      assert.equal(sanitizeStoredAiMessage({ role: 'invalid', content: 'x' }), null);
      assert.deepEqual(sanitizeStoredAiConfig(['bad-array'], DEFAULT_AI), DEFAULT_AI);
    });

    it('keeps Web mode JWT strictly memory-only and actively purges legacy localStorage tokens', async () => {
      const localStorage = installMockWindow('https://webdesk.dyos.top');
      delete globalRecord.chrome;

      assert.equal(isChromeExtension(), false);

      // Seed a legacy plaintext token in localStorage -> must be purged immediately on read
      localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, 'legacy-plaintext-web-jwt');
      assert.equal(getAuthToken(), null);
      assert.equal(localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN), null);

      // Setting token in Web mode stores in memory only, never in localStorage
      setAuthToken('  web-memory-only-jwt  ');
      assert.equal(getAuthToken(), 'web-memory-only-jwt');
      assert.equal(localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN), null);

      const hydrated = await hydrateExtensionStorage();
      assert.equal(hydrated.token, 'web-memory-only-jwt');
      assert.equal(localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN), null);

      setAuthToken(null);
      assert.equal(getAuthToken(), null);
    });

    it('prevents localStorage dual-write & zombie token revival in Chrome Extension mode', async () => {
      const localStorage = installMockWindow('chrome-extension://gcjapfhfjkajhphodmbapdfgafoodajg');
      const { localStore, removedOrigins } = installMockChromeExtension();

      assert.equal(isChromeExtension(), true);

      // 1. setAuthToken writes ONLY to chrome.storage.local + memory, NEVER to localStorage
      localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, 'stale-plaintext-token');
      setAuthToken('ext-live-jwt-001');

      assert.equal(getAuthToken(), 'ext-live-jwt-001');
      assert.equal(localStore.get(EXT_STORAGE_KEYS.AUTH_TOKEN), 'ext-live-jwt-001');
      assert.equal(
        localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN),
        null,
        'Extension mode must never dual-write JWT to window.localStorage',
      );

      // 2. Zombie token revival regression check:
      // Simulate user logging out in Options page (chrome.storage.local token removed),
      // while a stale token somehow lingers in localStorage.
      localStore.delete(EXT_STORAGE_KEYS.AUTH_TOKEN);
      localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, 'zombie-localstorage-jwt');

      const afterLogoutHydrate = await hydrateExtensionStorage();
      assert.equal(afterLogoutHydrate.token, null, 'Zombie token must NOT revive after logout');
      assert.equal(getAuthToken(), null);
      assert.equal(localStore.has(EXT_STORAGE_KEYS.AUTH_TOKEN), false);
      assert.equal(localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN), null);

      // 3. __WEBDESK_PRELOAD__ memory hydration works without writing JWT to localStorage
      globalRecord.__WEBDESK_PRELOAD__ = Promise.resolve({
        [EXT_STORAGE_KEYS.SERVER_URL]: 'https://private.example.com///',
        [EXT_STORAGE_KEYS.AUTH_TOKEN]: 'preloaded-ext-jwt',
      });
      const preloaded = await hydrateExtensionStorage();
      assert.equal(preloaded.serverUrl, 'https://private.example.com');
      assert.equal(preloaded.token, 'preloaded-ext-jwt');
      assert.equal(localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN), null);

      // 4. Switching server origin wipes token across memory and chrome.storage.local
      localStore.set(EXT_STORAGE_KEYS.AUTH_TOKEN, 'preloaded-ext-jwt');
      setServerBaseUrl(DEFAULT_EXT_SERVER_URL);
      assert.equal(getServerBaseUrl(), DEFAULT_EXT_SERVER_URL);
      assert.equal(getAuthToken(), null);
      assert.equal(localStore.has(EXT_STORAGE_KEYS.AUTH_TOKEN), false);

      // 5. Dynamic host permission revocation protects built-in resident host and revokes on-demand origins (including loopback)
      assert.equal(
        await removeExtensionHostPermission(DEFAULT_EXT_SERVER_URL, 'https://b.example.com'),
        false,
      );
      assert.equal(
        await removeExtensionHostPermission('http://127.0.0.1:3000', DEFAULT_EXT_SERVER_URL),
        true,
      );
      assert.equal(
        await removeExtensionHostPermission('https://a.example.com:8443', 'https://a.example.com'),
        false,
      );
      assert.equal(
        await removeExtensionHostPermission(
          'https://private.example.com:8443',
          DEFAULT_EXT_SERVER_URL,
        ),
        true,
      );
      assert.deepEqual(removedOrigins, [['http://127.0.0.1/*'], ['https://private.example.com/*']]);

      // 6. Pending bookmark queue enforces capacity cap and evicts oldest overflow entries
      assert.equal(MAX_PENDING_EXTENSION_BOOKMARKS, 200);
      for (let idx = 1; idx <= 4; idx += 1) {
        await enqueuePendingExtensionBookmark(
          {
            id: `bm-${idx}`,
            title: `Bookmark ${idx}`,
            url: `https://example.com/${idx}`,
            targetType: 'page',
            createdAt: idx * 1000,
          },
          3,
        );
      }
      assert.equal(localStore.has(getPendingBookmarkStorageKey('bm-1')), false);
      assert.equal(localStore.has(getPendingBookmarkStorageKey('bm-2')), true);
      assert.equal(localStore.has(getPendingBookmarkStorageKey('bm-3')), true);
      assert.equal(localStore.has(getPendingBookmarkStorageKey('bm-4')), true);
    });
  });

  describe('3. @webdesk/shared contract guards & frontend configSanitizer runtime resilience', () => {
    it('validates @webdesk/shared envelopes, storage keys, enumerations, and quota baselines', () => {
      assert.equal(
        isApiSuccessEnvelope({ code: API_SUCCESS_CODE, data: { ok: true }, message: 'ok' }),
        true,
      );
      assert.equal(isApiSuccessEnvelope({ code: 0, message: 'missing data field' }), false);
      assert.equal(
        isApiErrorEnvelope({ code: API_ERROR_CODES.TOO_MANY_REQUESTS, message: '请求过于频繁' }),
        true,
      );
      assert.equal(isApiErrorEnvelope({ code: 0, message: 'not an error' }), false);

      // Verify storage key parity between @webdesk/shared and frontend modules
      assert.equal(
        buildAccountScopedStorageKey(WEB_STORAGE_KEYS.AI_CONFIG, 42),
        getAiConfigStorageKeyForUser(42),
      );
      assert.equal(
        buildAccountScopedStorageKey(WEB_STORAGE_KEYS.AI_CONFIG, null),
        GUEST_AI_CONFIG_STORAGE_KEY,
      );
      assert.equal(buildPendingBookmarkKey('abc'), getPendingBookmarkStorageKey('abc'));
      assert.equal(EXTENSION_STORAGE_KEYS.AUTH_TOKEN, EXT_STORAGE_KEYS.AUTH_TOKEN);

      // Verify widget, tile size, share TTL type guards, and aligned 100MB upload quota
      assert.equal(isWidgetType('pomodoro'), true);
      assert.equal(isWidgetType('hotlist'), true);
      assert.equal(isWidgetType('non-existent'), false);
      assert.equal(isItemSize('4x2'), true);
      assert.equal(isItemSize('8x8'), false);
      assert.equal(isShareTtl('24h'), true);
      assert.equal(isShareTtl('30d'), false);
      assert.equal(QUOTA_LIMITS.DEFAULT_MAX_UPLOAD_QUOTA_MB, 100);
      assert.equal(QUOTA_LIMITS.MAX_PENDING_BOOKMARKS, MAX_PENDING_EXTENSION_BOOKMARKS);
      assert.equal(RATE_LIMIT_DEFAULTS.AI_CHAT_PER_MIN, 30);
      assert.equal(RATE_LIMIT_DEFAULTS.DIRECTORY_PROXY_PER_MIN, 60);
    });

    it('sanitizes untrusted partial DesktopConfig in mergeWithDefaults and resolves loadPresetsAsync', async () => {
      const baseSettings = createDefaultSettings();
      const sanitized = mergeWithDefaults({
        settings: {
          ...baseSettings,
          searchBar: { ...baseSettings.searchBar, height: -20, opacity: 5 },
          icon: {
            ...baseSettings.icon,
            size: Number.NaN,
          },
          wallpaper: {
            ...baseSettings.wallpaper,
            type: 'gradient',
            value: 'linear-gradient(red, blue), \\75\\72\\6c(https://evil.com/bg.png)',
            blur: 999,
            maskOpacity: -1,
          },
          layout: {
            ...baseSettings.layout,
            theme: 'sunset',
            customFontFamily: 'Inter"; body { display:none } \\',
            customFontUrl: 'javascript:alert(1)',
            customCss:
              '@\\69mport "https://evil.com/pwn.css"; .dock { border-radius: 24px; background: image-set("https://evil.com/track" 1x); }',
          },
        },
        favoriteWallpapers: ['curated-01', '/uploads/ok.webp', 'javascript:alert(1)'],
      });

      assert.ok(Number.isFinite(sanitized.settings.icon.size));
      assert.equal(sanitized.settings.wallpaper.blur, 60);
      assert.equal(sanitized.settings.wallpaper.maskOpacity, 0);
      assert.ok(!sanitized.settings.wallpaper.value.includes('evil.com'));
      assert.equal(sanitized.settings.layout.customFontUrl, undefined);
      assert.ok(!sanitized.settings.layout.customFontFamily?.includes('{'));
      assert.ok(!sanitized.settings.layout.customCss?.includes('evil.com'));
      assert.ok(sanitized.settings.layout.customCss?.includes('border-radius: 24px;'));
      assert.deepEqual(sanitized.favoriteWallpapers, ['curated-01', '/uploads/ok.webp']);

      const presets = await loadPresetsAsync();
      assert.ok(Array.isArray(presets.directoryLinks) && presets.directoryLinks.length > 0);
      assert.ok(Array.isArray(presets.curatedWallpapers) && presets.curatedWallpapers.length > 0);
    });
  });
});
