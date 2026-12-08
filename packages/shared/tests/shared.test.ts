import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  API_SUCCESS_CODE,
  BACKUP_SOURCES,
  DIRECTORY_FALLBACK_COLORS,
  EXTENSION_STORAGE_KEYS,
  ICON_FALLBACK_COLORS,
  QUOTA_LIMITS,
  buildPendingBookmarkKey,
  chromeStorageLocalGetByPrefixDetailed,
  chromeStorageSessionGet,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  decodeJwtExp,
  decodeJwtPayload,
  deriveFaviconFromUrl,
  enqueuePendingBookmark,
  extractWebHostname,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
  isBackupSource,
  isChromeStorageSessionAvailable,
  isIpv6LiteralHost,
  isJwtExpired,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  isValidPendingExtensionBookmark,
  normalizeExtensionAuthStorageMode,
  normalizeServerBaseUrl,
  pickFallbackColor,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
  type ApiEnvelope,
  type ExtensionMetadata,
  type PendingExtensionBookmark,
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
              (globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } })
                .chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
              cb();
              (globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } })
                .chrome.runtime.lastError = undefined;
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
    assert.equal(
      normalizeServerBaseUrl('https://example.com/api/v1/'),
      'https://example.com',
    );
    assert.equal(
      normalizeServerBaseUrl('https://example.com/sub/api/?foo=1'),
      'https://example.com/sub',
    );
    assert.equal(
      normalizeServerBaseUrl('https://example.com/webdesk/api/v1/?x=1#y'),
      'https://example.com/webdesk',
    );
    assert.equal(
      normalizeServerBaseUrl('http://[::1]:3000/api/v1/'),
      'http://[::1]:3000',
    );
    assert.equal(normalizeServerBaseUrl('javascript:alert(1)'), '');
    assert.equal(normalizeServerBaseUrl('not-a-url'), '');

    assert.equal(validateAndNormalizeWebUrl('github.com'), 'https://github.com');
    assert.equal(validateAndNormalizeWebUrl('http://nas:5000'), 'http://nas:5000');
    assert.equal(validateAndNormalizeWebUrl('http://[::1]:3000/app'), 'http://[::1]:3000/app');
    assert.equal(validateAndNormalizeWebUrl('https://'), null);
    assert.equal(validateAndNormalizeWebUrl('javascript:alert(1)'), null);

    assert.equal(extractWebHostname('https://www.github.com/org'), 'github.com');
    assert.equal(deriveFaviconFromUrl('http://example.com/page'), 'https://example.com/favicon.ico');
    assert.equal(deriveFaviconFromUrl('http://[::1]:3000/page'), 'http://[::1]:3000/favicon.ico');
    assert.equal(
      sanitizeBookmarkFaviconUrl('data:image/svg+xml;base64,PHN2Zz4=', 'https://github.com'),
      'https://github.com/favicon.ico',
    );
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
    assert.ok(DIRECTORY_FALLBACK_COLORS.includes(pickFallbackColor('github.com', DIRECTORY_FALLBACK_COLORS)));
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
