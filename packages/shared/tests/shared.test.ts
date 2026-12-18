import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ACTION_FEEDBACK_BADGE_STALE_MS,
  API_ERROR_CODES,
  API_SUCCESS_CODE,
  type ApiEnvelope,
  BACKUP_SOURCES,
  buildPendingBookmarkKey,
  callChromeCallbackOrPromise,
  callChromeSafe,
  chromePermissionsCall,
  chromeStorageLocalGetByPrefix,
  chromeStorageLocalGetByPrefixDetailed,
  chromeStorageSessionGet,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  countPendingBookmarksInStorage,
  DEFAULT_OFFICIAL_SERVER_URL,
  DIRECTORY_FALLBACK_COLORS,
  decodeJwtExp,
  decodeJwtIat,
  decodeJwtPayload,
  deriveFaviconFromUrl,
  EXTENSION_STORAGE_KEYS,
  type ExtensionMetadata,
  enqueuePendingBookmark,
  extractWebHostname,
  formatPendingBadgeText,
  getActionFeedbackBadgeTimestamp,
  healStalePendingFeedbackBadge,
  ICON_FALLBACK_COLORS,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
  isBackupSource,
  isChromeStorageSessionAvailable,
  isDefaultPermittedServer,
  isIpv6LiteralHost,
  isJwtExpired,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  isValidPendingExtensionBookmark,
  normalizeExtensionAuthStorageMode,
  normalizeServerBaseUrl,
  PENDING_BADGE_BG_COLOR,
  type PendingExtensionBookmark,
  pickFallbackColor,
  QUOTA_LIMITS,
  RATE_LIMIT_DEFAULTS,
  recordActionFeedbackBadgeTimestamp,
  resolveHostPermissionTarget,
  SESSION_PRIVACY_PREFIXES,
  shouldRefreshJwt,
  shouldRefreshSessionWindow,
  SYSTEM_ACTIONS,
  sanitizeBookmarkFaviconUrl,
  sanitizeHttpUrl,
  sanitizeIconCandidateUrl,
  syncActionBadgeForCount,
  validateAndNormalizeWebUrl,
  validateServerUrlInput,
  WEB_STORAGE_KEYS,
  type WebDeskPreloadPayload,
  WIDGET_TYPES,
  withPendingQueueLock,
} from '../src/index.ts';

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = encodeBase64Url(JSON.stringify(payload));
  return `${header}.${body}.sig`;
}

const originalChrome = (globalThis as unknown as { chrome?: unknown }).chrome;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  } else {
    (globalThis as unknown as { chrome?: unknown }).chrome = originalChrome;
  }
});

describe('@webdesk/shared P0: pendingQueue self-healing, error propagation & runtime validation', () => {
  it('evicts oldest/malformed keys BEFORE set so a quota-full queue self-heals', async () => {
    const store = new Map<string, unknown>();
    const ops: string[] = [];
    const maxItemsQuota = 2;

    store.set(buildPendingBookmarkKey('old-1'), {
      id: 'old-1',
      title: 'Old 1',
      url: 'https://old1.example.com',
      targetType: 'page',
      createdAt: 100,
    });
    store.set(buildPendingBookmarkKey('corrupt-1'), {
      id: 'corrupt-1',
      url: 'https://broken.example.com',
      // missing title & createdAt -> malformed
      targetType: 'page',
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext', lastError: undefined },
      storage: {
        local: {
          getKeys: (cb: (keys: string[]) => void) => {
            cb(Array.from(store.keys()));
          },
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list = keys === null ? Array.from(store.keys()) : keys;
            for (const k of list) {
              if (store.has(k)) out[k] = store.get(k);
            }
            cb(out);
          },
          remove: (keys: string | string[], cb: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            ops.push(`remove:${list.join(',')}`);
            for (const k of list) store.delete(k);
            cb();
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            ops.push(`set:${Object.keys(items).join(',')}`);
            const incomingKeys = Object.keys(items);
            const projectedSize = new Set([...store.keys(), ...incomingKeys]).size;
            if (projectedSize > maxItemsQuota) {
              (
                globalThis as unknown as {
                  chrome: { runtime: { lastError?: { message: string } } };
                }
              ).chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
              cb();
              (
                globalThis as unknown as {
                  chrome: { runtime: { lastError?: { message: string } } };
                }
              ).chrome.runtime.lastError = undefined;
              return;
            }
            for (const [k, v] of Object.entries(items)) {
              store.set(k, v);
            }
            cb();
          },
        },
      },
    };

    const nextEntry: PendingExtensionBookmark = {
      id: 'new-1',
      title: 'New 1',
      url: 'https://new1.example.com',
      targetType: 'page',
      createdAt: 200,
    };

    // cap = 2: corrupt-1 must be evicted BEFORE set, bringing store from 2 -> 1 -> 2 without hitting quota!
    await enqueuePendingBookmark(nextEntry, 2);

    assert.equal(ops[0], `remove:${buildPendingBookmarkKey('corrupt-1')}`);
    assert.equal(ops[1], `set:${buildPendingBookmarkKey('new-1')}`);
    assert.equal(store.has(buildPendingBookmarkKey('corrupt-1')), false);
    assert.equal(store.has(buildPendingBookmarkKey('old-1')), true);
    assert.equal(store.has(buildPendingBookmarkKey('new-1')), true);

    // Enqueue another item when already at cap = 2: old-1 must be removed BEFORE new-2 is written
    const nextEntry2: PendingExtensionBookmark = {
      id: 'new-2',
      title: 'New 2',
      url: 'https://new2.example.com',
      targetType: 'dock',
      createdAt: 300,
    };
    await enqueuePendingBookmark(nextEntry2, 2);
    assert.equal(store.has(buildPendingBookmarkKey('old-1')), false);
    assert.equal(store.has(buildPendingBookmarkKey('new-1')), true);
    assert.equal(store.has(buildPendingBookmarkKey('new-2')), true);
  });

  it('propagates read errors in chromeStorageLocalGetByPrefixDetailed and aborts enqueue to avoid skipping cap eviction', async () => {
    const runtime = { id: 'test-ext', lastError: undefined as { message: string } | undefined };
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime,
      storage: {
        local: {
          getKeys: (cb: (keys: string[]) => void) => {
            runtime.lastError = { message: 'Transient IO error' };
            cb([]);
            runtime.lastError = undefined;
          },
          get: (_keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            runtime.lastError = { message: 'Transient IO error' };
            cb({});
            runtime.lastError = undefined;
          },
          set: (_items: Record<string, unknown>, cb: () => void) => cb(),
          remove: (_keys: string | string[], cb: () => void) => cb(),
        },
      },
    };

    const outcome = await chromeStorageLocalGetByPrefixDetailed([
      EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX,
    ]);
    assert.equal(outcome.hasError, true);
    assert.deepEqual(outcome.data, {});

    await assert.rejects(
      () =>
        enqueuePendingBookmark({
          id: 'bm-err',
          title: 'Err',
          url: 'https://example.com',
          targetType: 'page',
          createdAt: Date.now(),
        }),
      /Failed to read pending bookmark queue/,
    );
  });

  it('validates all runtime fields in isValidPendingExtensionBookmark', () => {
    const valid: PendingExtensionBookmark = {
      id: 'bm-1',
      title: 'GitHub',
      url: 'https://github.com',
      icon: 'https://github.com/favicon.ico',
      bgColor: '#3B82F6',
      size: '2x1',
      targetType: 'folder',
      targetPageId: 'page-1',
      targetFolderId: 'folder-1',
      createdAt: 1700000000000,
    };
    assert.equal(isValidPendingExtensionBookmark(valid), true);
    assert.equal(isValidPendingExtensionBookmark(null), false);
    assert.equal(isValidPendingExtensionBookmark([]), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, id: '   ' }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, title: 123 }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, createdAt: Number.NaN }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, size: '9x9' }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, icon: 42 }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, bgColor: true }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, targetPageId: 1 }), false);
    assert.equal(isValidPendingExtensionBookmark({ ...valid, targetFolderId: {} }), false);
    assert.equal(
      isValidPendingExtensionBookmark({
        ...valid,
        targetFolderId: undefined,
        newFolderName: '工作工具',
      }),
      true,
    );
    assert.equal(isValidPendingExtensionBookmark({ ...valid, newFolderName: 123 }), false);
  });
});

describe('@webdesk/shared P1: urlSecurity IPv6 canonicalization, loopback detection & URL normalizers', () => {
  it('accurately detects IPv6 literals and rejects malformed bracket/colon strings', () => {
    assert.equal(isIpv6LiteralHost('[::1]'), true);
    assert.equal(isIpv6LiteralHost('::1'), true);
    assert.equal(isIpv6LiteralHost('[::01]'), true);
    assert.equal(isIpv6LiteralHost('[::ffff:127.0.0.1]'), true);
    assert.equal(isIpv6LiteralHost('[2001:db8::1]'), true);

    assert.equal(isIpv6LiteralHost('[foo:bar]'), false);
    assert.equal(isIpv6LiteralHost('a:b:c'), false);
    assert.equal(isIpv6LiteralHost('[::g]'), false);
    assert.equal(isIpv6LiteralHost('localhost:3000'), false);
    assert.equal(isIpv6LiteralHost('[::1'), false);
  });

  it('recognizes compressed, uncompressed, leading-zero, and IPv4-mapped IPv6 loopback hosts', () => {
    assert.equal(isLoopbackHostname('localhost'), true);
    assert.equal(isLoopbackHostname('dev.localhost.'), true);
    assert.equal(isLoopbackHostname('127.0.0.1'), true);
    assert.equal(isLoopbackHostname('127.255.0.1'), true);
    assert.equal(isLoopbackHostname('[::1]'), true);
    assert.equal(isLoopbackHostname('::1'), true);
    assert.equal(isLoopbackHostname('[::01]'), true);
    assert.equal(isLoopbackHostname('0:0:0:0:0:0:0:1'), true);
    assert.equal(isLoopbackHostname('[0000:0000::0001]'), true);
    assert.equal(isLoopbackHostname('[::ffff:127.0.0.1]'), true);
    assert.equal(isLoopbackHostname('[::ffff:7f00:1]'), true);
    assert.equal(isLoopbackHostname('::ffff:127.255.255.254'), true);

    assert.equal(isLoopbackHostname('[::ffff:192.168.1.1]'), false);
    assert.equal(isLoopbackHostname('[2001:db8::1]'), false);
    assert.equal(isLoopbackHostname('[::2]'), false);
    assert.equal(isNonLoopbackHttpUrl('http://[::01]:3000'), false);
    assert.equal(isNonLoopbackHttpUrl('http://[::ffff:127.0.0.1]:3000'), false);
    assert.equal(isNonLoopbackHttpUrl('http://192.168.1.10:3000'), true);
  });

  it('normalizes server base URLs and validates/derives web & favicon URLs without DOM', () => {
    assert.equal(normalizeServerBaseUrl('https://webdesk.dyos.top/'), 'https://webdesk.dyos.top');
    assert.equal(
      normalizeServerBaseUrl('https://webdesk.dyos.top/api/v1/'),
      'https://webdesk.dyos.top',
    );
    assert.equal(
      normalizeServerBaseUrl('https://webdesk.dyos.top/api?foo=bar#sec'),
      'https://webdesk.dyos.top',
    );
    assert.equal(normalizeServerBaseUrl('https://example.com/api/v1/'), 'https://example.com');
    assert.equal(
      normalizeServerBaseUrl('https://example.com/sub/api/?foo=1'),
      'https://example.com/sub',
    );
    assert.equal(
      normalizeServerBaseUrl('https://example.com/webdesk/api/v1/?x=1#y'),
      'https://example.com/webdesk',
    );
    assert.equal(normalizeServerBaseUrl('http://[::1]:3000/api/v1/'), 'http://[::1]:3000');
    assert.equal(normalizeServerBaseUrl('javascript:alert(1)'), '');
    assert.equal(normalizeServerBaseUrl('not-a-url'), '');

    assert.equal(validateAndNormalizeWebUrl('github.com'), 'https://github.com');
    assert.equal(validateAndNormalizeWebUrl('http://nas:5000'), 'http://nas:5000');
    assert.equal(validateAndNormalizeWebUrl('http://[::1]:3000/app'), 'http://[::1]:3000/app');
    assert.equal(validateAndNormalizeWebUrl('https://'), null);
    assert.equal(validateAndNormalizeWebUrl('javascript:alert(1)'), null);

    assert.equal(extractWebHostname('https://www.github.com/org'), 'github.com');
    assert.equal(
      deriveFaviconFromUrl('http://example.com/page'),
      'https://example.com/favicon.ico',
    );
    assert.equal(deriveFaviconFromUrl('http://[::1]:3000/page'), 'http://[::1]:3000/favicon.ico');
    assert.equal(
      sanitizeBookmarkFaviconUrl('data:image/svg+xml;base64,PHN2Zz4=', 'https://github.com'),
      'https://github.com/favicon.ico',
    );
    // Relative path allowlist strictly permits /uploads/ only and blocks /api/, backslashes, and %2e traversal
    assert.equal(sanitizeIconCandidateUrl('/uploads/icons/a.png'), '/uploads/icons/a.png');
    assert.equal(sanitizeIconCandidateUrl('/api/v1/user/me'), '');
    assert.equal(sanitizeIconCandidateUrl('/uploads/..\\secret.png'), '');
    assert.equal(sanitizeIconCandidateUrl('/uploads/foo\\bar.png'), '');
    assert.equal(sanitizeIconCandidateUrl('/uploads/%2e%2e/secret.png'), '');
    assert.equal(sanitizeIconCandidateUrl('/uploads/%2E/secret.png'), '');
  });
});

describe('@webdesk/shared P2: contracts, JWT preflight & palettes', () => {
  it('supports discriminated ApiEnvelope, BACKUP_SOURCES, MAX_SVG_UPLOAD_BYTES & ExtensionMetadata', () => {
    const okEnv: ApiEnvelope<{ id: string }> = {
      code: API_SUCCESS_CODE,
      data: { id: 'u1' },
      message: 'ok',
    };
    assert.equal(isApiSuccessEnvelope(okEnv), true);
    assert.equal(isApiErrorEnvelope(okEnv), false);

    assert.deepEqual([...BACKUP_SOURCES], ['manual', 'auto', 'pre-restore', 'pre-reset']);
    assert.equal(isBackupSource('pre-reset'), true);
    assert.equal(isBackupSource('unknown'), false);
    assert.equal(QUOTA_LIMITS.MAX_SVG_UPLOAD_BYTES, 256 * 1024);

    const meta: ExtensionMetadata = {
      pages: [{ id: 'p1', name: '主页', folders: [{ id: 'f1', name: '工具' }] }],
      user: { id: '1', username: 'alice', nickname: 'Alice', avatar: null },
      updatedAt: 1700000000000,
    };
    assert.equal(meta.pages[0].folders[0].name, '工具');
  });

  it('decodes JWT payload/exp and evaluates expiration without DOM or external dependencies', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const futureToken = makeFakeJwt({ sub: '42', name: '中文用户', exp: nowSec + 300 });
    const soonToken = makeFakeJwt({ sub: '42', exp: nowSec + 10 });
    const expiredToken = makeFakeJwt({ sub: '42', exp: nowSec - 10 });
    const noExpToken = makeFakeJwt({ sub: '42' });

    assert.equal(decodeJwtPayload(futureToken)?.name, '中文用户');
    assert.equal(decodeJwtExp(futureToken), nowSec + 300);
    assert.equal(isJwtExpired(futureToken, 30, nowMs), false);
    assert.equal(isJwtExpired(soonToken, 30, nowMs), true);
    assert.equal(isJwtExpired(soonToken, 5, nowMs), false);
    assert.equal(isJwtExpired(expiredToken, 0, nowMs), true);
    assert.equal(decodeJwtExp(noExpToken), null);
    assert.equal(isJwtExpired(noExpToken, 0, nowMs), true);
    assert.equal(isJwtExpired('not.a.valid.jwt', 0, nowMs), true);
    assert.equal(isJwtExpired('', 0, nowMs), true);
  });

  it('preserves 10-color ICON_FALLBACK_COLORS and exposes 12-color DIRECTORY_FALLBACK_COLORS', () => {
    assert.equal(ICON_FALLBACK_COLORS.length, 10);
    assert.equal(DIRECTORY_FALLBACK_COLORS.length, 12);
    assert.equal(pickFallbackColor(''), ICON_FALLBACK_COLORS[0]);
    assert.equal(pickFallbackColor('', DIRECTORY_FALLBACK_COLORS), DIRECTORY_FALLBACK_COLORS[0]);
    assert.ok(
      DIRECTORY_FALLBACK_COLORS.includes(
        pickFallbackColor('github.com', DIRECTORY_FALLBACK_COLORS),
      ),
    );
  });

  it('normalizes extension auth storage modes and supports dual-mode chrome.storage.session helpers', async () => {
    assert.equal(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE, 'webdesk_auth_storage_mode');
    assert.equal(normalizeExtensionAuthStorageMode('session'), 'session');
    assert.equal(normalizeExtensionAuthStorageMode('local'), 'local');
    assert.equal(normalizeExtensionAuthStorageMode(undefined), 'local');
    assert.equal(normalizeExtensionAuthStorageMode('invalid'), 'local');
    assert.equal(isChromeStorageSessionAvailable(), false);

    const sessionMap = new Map<string, unknown>();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        session: {
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list = keys === null ? Array.from(sessionMap.keys()) : keys;
            for (const k of list) {
              if (sessionMap.has(k)) out[k] = sessionMap.get(k);
            }
            cb(out);
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            for (const [k, v] of Object.entries(items)) sessionMap.set(k, v);
            cb();
          },
          remove: (keys: string | string[], cb: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) sessionMap.delete(k);
            cb();
          },
        },
      },
    };

    assert.equal(isChromeStorageSessionAvailable(), true);
    await chromeStorageSessionSetAsync({ [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: 'session-jwt-1' });
    const read1 = await chromeStorageSessionGet([EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
    assert.equal(read1[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], 'session-jwt-1');
    await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.AUTH_TOKEN);
    const read2 = await chromeStorageSessionGet([EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
    assert.equal(read2[EXTENSION_STORAGE_KEYS.AUTH_TOKEN], undefined);
  });
});

describe('@webdesk/shared P3: lock ordering, dedup counting, getByPrefix fallback, no-TextDecoder JWT & chromeApi', () => {
  it('serializes concurrent withPendingQueueLock tasks in strict FIFO order and recovers from thrown errors', async () => {
    const order: string[] = [];

    const p1 = withPendingQueueLock(async () => {
      order.push('t1:start');
      await new Promise((r) => setTimeout(r, 25));
      order.push('t1:end');
    });
    const p2 = withPendingQueueLock(async () => {
      order.push('t2:start');
      throw new Error('t2 boom');
    });
    const p3 = withPendingQueueLock(async () => {
      order.push('t3:start');
      await new Promise((r) => setTimeout(r, 5));
      order.push('t3:end');
    });

    await p1;
    await assert.rejects(() => p2, /t2 boom/);
    await p3;

    assert.deepEqual(order, ['t1:start', 't1:end', 't2:start', 't3:start', 't3:end']);
  });

  it('deduplicates bookmark IDs across standalone keys and legacy array while skipping malformed entries in countPendingBookmarksInStorage', async () => {
    const store = new Map<string, unknown>([
      [
        buildPendingBookmarkKey('dup-1'),
        {
          id: 'dup-1',
          title: 'GitHub',
          url: 'https://github.com',
          targetType: 'page',
          createdAt: 100,
        },
      ],
      [
        buildPendingBookmarkKey('solo-2'),
        {
          id: 'solo-2',
          title: 'MDN',
          url: 'https://developer.mozilla.org',
          targetType: 'dock',
          createdAt: 200,
        },
      ],
      [buildPendingBookmarkKey('bad-3'), { id: 'bad-3', url: 'https://broken.example' }],
      [
        EXTENSION_STORAGE_KEYS.PENDING_ADDS,
        [
          {
            id: 'dup-1',
            title: 'GitHub Legacy Copy',
            url: 'https://github.com',
            targetType: 'page',
            createdAt: 100,
          },
          {
            id: 'legacy-3',
            title: 'Rust',
            url: 'https://www.rust-lang.org',
            targetType: 'page',
            createdAt: 300,
          },
          { id: '', title: 'Malformed', url: 'https://x.com', targetType: 'page', createdAt: 400 },
        ],
      ],
    ]);

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        local: {
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list = keys === null ? Array.from(store.keys()) : keys;
            for (const k of list) {
              if (store.has(k)) out[k] = store.get(k);
            }
            cb(out);
          },
          set: (_items: Record<string, unknown>, cb: () => void) => cb(),
          remove: (_keys: string | string[], cb: () => void) => cb(),
        },
      },
    };

    const count = await countPendingBookmarksInStorage();
    assert.equal(count, 3);
  });

  it('falls back to chrome.storage.local.get(null) in chromeStorageLocalGetByPrefix when getKeys is missing or fails', async () => {
    const getArgs: Array<string[] | null> = [];
    const data: Record<string, unknown> = {
      'webdesk_pending_add:a': { id: 'a' },
      unrelated: 'kept-by-full-scan',
    };

    // Case 1: getKeys unavailable (Chromium < 130)
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        local: {
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            getArgs.push(keys);
            cb(data);
          },
          set: (_items: Record<string, unknown>, cb: () => void) => cb(),
          remove: (_keys: string | string[], cb: () => void) => cb(),
        },
      },
    };

    const fallback1 = await chromeStorageLocalGetByPrefix(['webdesk_pending_add:']);
    assert.deepEqual(getArgs, [null]);
    assert.equal(fallback1['webdesk_pending_add:a'] !== undefined, true);

    // Case 2: getKeys throws / rejects -> seamlessly falls back to get(null)
    const getArgs2: Array<string[] | null> = [];
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        local: {
          getKeys: () => Promise.reject(new Error('getKeys unsupported')),
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            getArgs2.push(keys);
            cb(data);
          },
          set: (_items: Record<string, unknown>, cb: () => void) => cb(),
          remove: (_keys: string | string[], cb: () => void) => cb(),
        },
      },
    };

    const fallback2 = await chromeStorageLocalGetByPrefix(['webdesk_pending_add:']);
    assert.deepEqual(getArgs2, [null]);
    assert.deepEqual(fallback2['webdesk_pending_add:a'], { id: 'a' });
  });

  it('decodes multi-byte UTF-8 JWT payloads (ASCII, 2-byte, 3-byte CJK, 4-byte emoji) when globalThis.TextDecoder is absent', () => {
    const originalTextDecoder = (globalThis as unknown as { TextDecoder?: unknown }).TextDecoder;
    try {
      Object.defineProperty(globalThis, 'TextDecoder', {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const token = makeFakeJwt({
        sub: 'u-utf8',
        latin: 'café',
        cjk: '云桌面测试',
        emoji: '🚀✨',
        exp: 2_000_000_000,
      });

      const claims = decodeJwtPayload(token);
      assert.equal(claims?.sub, 'u-utf8');
      assert.equal(claims?.latin, 'café');
      assert.equal(claims?.cjk, '云桌面测试');
      assert.equal(claims?.emoji, '🚀✨');
      assert.equal(decodeJwtExp(token), 2_000_000_000);

      // Invalid UTF-8 continuation byte must fail closed -> null
      const badUtf8Payload = Buffer.from([0xe4, 0x20, 0x80]).toString('base64url');
      assert.equal(decodeJwtPayload(`eyJhbGciOiJIUzI1NiJ9.${badUtf8Payload}.sig`), null);
    } finally {
      Object.defineProperty(globalThis, 'TextDecoder', {
        value: originalTextDecoder,
        configurable: true,
        writable: true,
      });
    }
  });

  it('guards Chrome dual-mode callback/Promise calls with settled flag, validates server URLs, and heals stale badges by timestamp', async () => {
    // 1. Dual-mode settled guard: callback resolves first, trailing Promise rejection is ignored
    const dualRes = await callChromeCallbackOrPromise<string>((cb) => {
      cb('from-callback');
      return Promise.reject(new Error('late-rejection-must-be-ignored'));
    });
    assert.equal(dualRes, 'from-callback');

    const safeErr = await callChromeSafe<string>(() => {
      throw new Error('sync boom');
    }, 'fallback-val');
    assert.equal(safeErr, 'fallback-val');

    // 2. Host permission target & server URL validation
    assert.equal(isDefaultPermittedServer(DEFAULT_OFFICIAL_SERVER_URL), true);
    assert.equal(isDefaultPermittedServer('http://localhost:3000'), false);
    assert.equal(resolveHostPermissionTarget('http://[::1]:3000').isIpv6Literal, true);

    const emptyExt = validateServerUrlInput('   ', {
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    });
    assert.equal(emptyExt.ok, true);
    if (emptyExt.ok) {
      assert.equal(emptyExt.url, DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(emptyExt.usedDefaultFallback, true);
    }

    const ftpBad = validateServerUrlInput('ftp://bad.example.com', {
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    });
    assert.equal(ftpBad.ok, false);

    const missingScheme = validateServerUrlInput('webdesk.dyos.top', {
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    });
    assert.equal(missingScheme.ok, false);

    const ipv6Ext = validateServerUrlInput('http://[::1]:3000', {
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    });
    assert.equal(ipv6Ext.ok, false);
    if (!ipv6Ext.ok) {
      assert.equal(ipv6Ext.isIpv6Literal, true);
    }

    const lanHttp = validateServerUrlInput('http://192.168.1.5:3000/api/v1/', {
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    });
    assert.equal(lanHttp.ok, true);
    if (lanHttp.ok) {
      assert.equal(lanHttp.url, 'http://192.168.1.5:3000');
      assert.equal(lanHttp.requiresInsecureHttpConfirm, true);
      assert.equal(lanHttp.usedDefaultFallback, false);
    }

    // 3. Permissions + Badge sync & timestamp-guarded self-heal
    const sessionMap = new Map<string, unknown>();
    const localMap = new Map<string, unknown>([
      [
        buildPendingBookmarkKey('p1'),
        {
          id: 'p1',
          title: 'Pending',
          url: 'https://example.com',
          targetType: 'page',
          createdAt: 1000,
        },
      ],
    ]);
    const badge = { text: '', color: '' };

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      permissions: {
        contains: (_req: unknown, cb: (ok: boolean) => void) => {
          cb(true);
          return Promise.resolve(true);
        },
      },
      action: {
        getBadgeText: (_details: unknown, cb: (text: string) => void) => {
          cb(badge.text);
          return Promise.resolve(badge.text);
        },
        setBadgeText: (details: { text: string }, cb: () => void) => {
          badge.text = details.text;
          cb();
          return Promise.resolve();
        },
        setBadgeBackgroundColor: (details: { color: string }, cb: () => void) => {
          badge.color = details.color;
          cb();
          return Promise.resolve();
        },
      },
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb(Object.fromEntries(localMap.entries()));
          },
          set: (_items: Record<string, unknown>, cb: () => void) => cb(),
          remove: (_keys: string | string[], cb: () => void) => cb(),
        },
        session: {
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list = keys === null ? Array.from(sessionMap.keys()) : keys;
            for (const k of list) {
              if (sessionMap.has(k)) out[k] = sessionMap.get(k);
            }
            cb(out);
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            for (const [k, v] of Object.entries(items)) sessionMap.set(k, v);
            cb();
          },
          remove: (keys: string | string[], cb: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) sessionMap.delete(k);
            cb();
          },
        },
      },
    };

    assert.equal(
      await chromePermissionsCall('contains', { origins: ['https://example.com/*'] }),
      true,
    );
    assert.equal(formatPendingBadgeText(120), '99+');

    const syncRes = syncActionBadgeForCount(2, false);
    assert.equal(syncRes.badgeText, '2');
    assert.equal(badge.text, '2');
    assert.equal(badge.color, PENDING_BADGE_BG_COLOR);

    // Fresh feedback timestamp protects '✓' from premature healing
    badge.text = '✓';
    const t0 = 1_750_000_000_000;
    await recordActionFeedbackBadgeTimestamp(t0);
    assert.equal(await getActionFeedbackBadgeTimestamp(), t0);

    const freshHeal = await healStalePendingFeedbackBadge({
      now: () => t0 + 1000,
    });
    assert.equal(freshHeal, false);
    assert.equal(badge.text, '✓');

    // Active timer also blocks healing even if timestamp is expired
    const timerHeal = await healStalePendingFeedbackBadge({
      now: () => t0 + ACTION_FEEDBACK_BADGE_STALE_MS + 5000,
      hasActiveFeedbackTimer: () => true,
    });
    assert.equal(timerHeal, false);
    assert.equal(badge.text, '✓');

    // Once expired and no active timer, heals '✓' to remaining pending count '1' (never clears!)
    const expiredHeal = await healStalePendingFeedbackBadge({
      now: () => t0 + ACTION_FEEDBACK_BADGE_STALE_MS + 100,
      hasActiveFeedbackTimer: () => false,
    });
    assert.equal(expiredHeal, true);
    assert.equal(badge.text, '1');
    assert.equal(await getActionFeedbackBadgeTimestamp(), null);
  });

  it('exposes synced API_ERROR_CODES, EXTENSION_STORAGE_KEYS, RATE_LIMIT_DEFAULTS, and zero-DOM sanitizeHttpUrl', () => {
    assert.equal(API_ERROR_CODES.SERVICE_UNAVAILABLE, 503);
    assert.equal(EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE, 'webdesk_popup_health_cache_v1');
    assert.equal(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_SIGNATURE, 'webdesk_ctx_menu_sig_v1');
    assert.equal(RATE_LIMIT_DEFAULTS.UPLOAD_PER_MIN, 20);
    assert.equal(RATE_LIMIT_DEFAULTS.CONFIG_WRITE_PER_MIN, 60);
    assert.equal(RATE_LIMIT_DEFAULTS.BACKUP_WRITE_PER_MIN, 60);
    assert.equal(RATE_LIMIT_DEFAULTS.WEATHER_ANON_PER_MIN, 60);
    assert.equal(RATE_LIMIT_DEFAULTS.WEATHER_USER_PER_MIN, 120);
    assert.equal(RATE_LIMIT_DEFAULTS.WEATHER_CITY_SEARCH_PER_MIN, 60);
    assert.equal(RATE_LIMIT_DEFAULTS.WEATHER_FORCE_REFRESH_PER_MIN, 8);

    assert.equal(sanitizeHttpUrl('https://webdesk.dyos.top/path'), 'https://webdesk.dyos.top/path');
    assert.equal(sanitizeHttpUrl('/uploads/a.png', false), '');
    assert.equal(sanitizeHttpUrl('/uploads/a.png', true), '/uploads/a.png');
    assert.equal(sanitizeHttpUrl('/uploads/../secret.png', true), '');
    assert.equal(sanitizeHttpUrl('idb://wp-abc123', true), 'idb://wp-abc123');
    assert.equal(sanitizeHttpUrl('data:image/svg+xml;base64,PHN2Zz4=', true), '');
    assert.equal(sanitizeHttpUrl('javascript:alert(1)', true), '');
  });

  it('exports canonical SESSION_PRIVACY_PREFIXES & WebDeskPreloadPayload and excludes removed AI contracts', () => {
    assert.deepEqual(
      [...SESSION_PRIVACY_PREFIXES],
      [
        WEB_STORAGE_KEYS.GUEST_CONFIG_USER_PREFIX,
        WEB_STORAGE_KEYS.CONFIG_META_USER_PREFIX,
        WEB_STORAGE_KEYS.USER_CONFIG_PREFIX,
        WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX,
      ],
    );
    assert.equal((WIDGET_TYPES as readonly string[]).includes('ai'), false);
    assert.equal((SYSTEM_ACTIONS as readonly string[]).includes('ai-chat'), false);
    assert.equal('AI_CHAT_PER_MIN' in RATE_LIMIT_DEFAULTS, false);
    assert.equal('MIN_PROD_ENCRYPTION_KEY_BYTES' in QUOTA_LIMITS, false);
    assert.equal('AI_CONFIG' in WEB_STORAGE_KEYS, false);
    assert.equal('AI_SESSIONS' in WEB_STORAGE_KEYS, false);

    const payload: WebDeskPreloadPayload = {
      [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      __preloadSessionResolved: true,
    };
    assert.equal(payload[EXTENSION_STORAGE_KEYS.SERVER_URL], DEFAULT_OFFICIAL_SERVER_URL);
    assert.equal(payload.__preloadSessionResolved, true);
  });

  it('validates v2.1 pending queue targets (note, todo, folder_batch) while rejecting malformed payloads', () => {
    assert.equal(
      isValidPendingExtensionBookmark({
        id: 'note-1',
        title: '会议摘录',
        url: 'https://example.com/article',
        targetType: 'note',
        content: '选中文字剪藏内容',
        createdAt: 1000,
      }),
      true,
    );
    assert.equal(
      isValidPendingExtensionBookmark({
        id: 'todo-1',
        title: '跟进需求',
        url: '',
        targetType: 'todo',
        content: '跟进需求',
        createdAt: 1001,
      }),
      true,
    );
    assert.equal(
      isValidPendingExtensionBookmark({
        id: 'todo-empty',
        title: '   ',
        url: '',
        targetType: 'todo',
        content: '   ',
        createdAt: 1002,
      }),
      false,
    );
    assert.equal(
      isValidPendingExtensionBookmark({
        id: 'batch-1',
        title: '工作标签组',
        url: '',
        targetType: 'folder_batch',
        batchItems: [
          { title: 'GitHub', url: 'https://github.com' },
          { title: 'Rust', url: 'https://www.rust-lang.org' },
        ],
        createdAt: 1003,
      }),
      true,
    );
    assert.equal(
      isValidPendingExtensionBookmark({
        id: 'batch-empty',
        title: '空分组',
        url: '',
        targetType: 'folder_batch',
        batchItems: [],
        createdAt: 1004,
      }),
      false,
    );
  });

  it('evaluates sliding JWT & session renewal thresholds accurately', () => {
    const nowSec = 1_770_000_000;
    const nowMs = nowSec * 1000;
    const day = 86_400;

    // Fresh 7-day token with sid -> no refresh needed
    const freshJwt = makeFakeJwt({
      sub: 'u1',
      sid: 'sid-1',
      iat: nowSec - day,
      exp: nowSec + 6 * day,
    });
    assert.equal(decodeJwtIat(freshJwt), nowSec - day);
    assert.equal(shouldRefreshJwt(freshJwt, nowMs), false);

    // Past half lifetime (4 days elapsed, 3 days left) -> refresh needed
    const halfElapsedJwt = makeFakeJwt({
      sub: 'u1',
      sid: 'sid-1',
      iat: nowSec - 4 * day,
      exp: nowSec + 3 * day,
    });
    assert.equal(shouldRefreshJwt(halfElapsedJwt, nowMs), true);

    // Already expired -> false (handled by normal 401 expiry flow)
    const expiredJwt = makeFakeJwt({
      sub: 'u1',
      sid: 'sid-1',
      iat: nowSec - 8 * day,
      exp: nowSec - 10,
    });
    assert.equal(shouldRefreshJwt(expiredJwt, nowMs), false);

    // Legacy token missing `sid` -> refresh recommended to upgrade
    const legacyJwt = makeFakeJwt({
      sub: 'u1',
      iat: nowSec - 60,
      exp: nowSec + 7 * day,
    });
    assert.equal(shouldRefreshJwt(legacyJwt, nowMs), true);

    // Web cookie window helper without iat falls back to <= 24h remaining
    assert.equal(shouldRefreshSessionWindow(null, nowSec + 2 * day, nowMs), false);
    assert.equal(shouldRefreshSessionWindow(null, nowSec + 12 * 3600, nowMs), true);
    assert.equal(shouldRefreshSessionWindow(nowSec - 13 * 3600, nowSec + 11 * 3600, nowMs), true);
  });
});
