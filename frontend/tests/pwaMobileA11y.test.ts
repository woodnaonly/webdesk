import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { validatePngFile } from '../../extension/scripts/generate-icons.mjs';
import { getFocusableElements, isElementVisible } from '../src/components/modals/useFocusTrap.ts';
import {
  THEME_META_COLORS,
  applyDomThemeTokens,
  applyThemeColorMeta,
  resolveDomThemeAttributes,
  resolveThemeMetaColor,
} from '../src/utils/themeTokens.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const FRONTEND_SRC_DIR = path.resolve(FRONTEND_DIR, 'src');
const FRONTEND_PUBLIC_DIR = path.resolve(FRONTEND_DIR, 'public');

function resolveTsCandidate(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) {
      return {
        url: 'data:text/javascript,export default {};',
        shortCircuit: true,
      };
    }

    if (specifier.startsWith('@/')) {
      const target = resolveTsCandidate(path.join(FRONTEND_SRC_DIR, specifier.slice(2)));
      if (target) {
        return {
          url: pathToFileURL(target).href,
          shortCircuit: true,
        };
      }
    }

    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(FRONTEND_SRC_DIR)) {
        const target = resolveTsCandidate(path.resolve(path.dirname(parentPath), specifier));
        if (target) {
          return {
            url: pathToFileURL(target).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file://')) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(FRONTEND_SRC_DIR) && filePath.endsWith('.tsx')) {
        const source = fs.readFileSync(filePath, 'utf8');
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
          },
        });
        return {
          format: 'module',
          source: transpiled.outputText,
          shortCircuit: true,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

function restoreGlobals() {
  if (originalWindow === undefined) {
    delete (globalThis as unknown as { window?: unknown }).window;
  } else {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete (globalThis as unknown as { document?: unknown }).document;
  } else {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
  }
}

afterEach(() => {
  restoreGlobals();
});

// ============================================================================
// 1. PWA Icons, Manifest, and index.html
// ============================================================================

describe('PWA icons, manifest, and index.html metadata', () => {
  it('contains valid PNG PWA icons with exact dimensions and SVG favicon', () => {
    const expectedPngs = [
      { file: 'icon-192.png', size: 192 },
      { file: 'icon-512.png', size: 512 },
      { file: 'icon-maskable-512.png', size: 512 },
      { file: 'apple-touch-icon.png', size: 180 },
    ];

    for (const item of expectedPngs) {
      const fullPath = path.join(FRONTEND_PUBLIC_DIR, 'icons', item.file);
      assert.equal(fs.existsSync(fullPath), true, `Expected ${item.file} to exist`);
      const result = validatePngFile(fullPath, item.size);
      if (!result.ok) {
        assert.fail(`${item.file} PNG validation failed: ${result.error}`);
      }
    }

    const svgPath = path.join(FRONTEND_PUBLIC_DIR, 'icons', 'favicon.svg');
    assert.equal(fs.existsSync(svgPath), true, 'Expected favicon.svg to exist');
    const svgContent = fs.readFileSync(svgPath, 'utf8');
    assert.match(svgContent, /<svg\b[^>]*viewBox=/);
  });

  it('declares icons in manifest.webmanifest and PWA meta tags in index.html', () => {
    const manifestRaw = fs.readFileSync(
      path.join(FRONTEND_PUBLIC_DIR, 'manifest.webmanifest'),
      'utf8',
    );
    const manifest = JSON.parse(manifestRaw) as {
      display: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

    const bySrc = new Map(manifest.icons.map((i) => [i.src, i]));
    assert.equal(bySrc.get('/icons/icon-192.png')?.sizes, '192x192');
    assert.equal(bySrc.get('/icons/icon-512.png')?.sizes, '512x512');
    assert.equal(bySrc.get('/icons/icon-maskable-512.png')?.purpose, 'maskable');

    const indexHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'index.html'), 'utf8');
    assert.match(indexHtml, /viewport-fit=cover/);
    assert.match(indexHtml, /rel="icon"[^>]*href="\/icons\/favicon\.svg"/);
    assert.match(indexHtml, /rel="apple-touch-icon"[^>]*href="\/icons\/apple-touch-icon\.png"/);
    assert.match(indexHtml, /rel="manifest"[^>]*href="\/manifest\.webmanifest"/);
    assert.match(indexHtml, /name="theme-color"/);
  });
});

// ============================================================================
// 2. Service Worker Caching & Security Policy
// ============================================================================

describe('Service Worker (frontend/public/sw.js) runtime policy', () => {
  interface MockResponse {
    status: number;
    type: string;
    body: string;
    headers: Headers;
    clone: () => MockResponse;
  }

  function makeResponse(
    body: string,
    opts?: { status?: number; type?: string; headers?: Record<string, string> },
  ): MockResponse {
    const status = opts?.status ?? 200;
    const type = opts?.type ?? 'basic';
    const headers = new Headers(opts?.headers ?? {});
    return {
      status,
      type,
      body,
      headers,
      clone() {
        return makeResponse(body, {
          status,
          type,
          headers: Object.fromEntries(headers.entries()),
        });
      },
    };
  }

  function createSwHarness(options?: {
    initialCaches?: Record<string, Record<string, MockResponse>>;
    fetchImpl?: (req: Request | string) => Promise<MockResponse>;
  }) {
    const store = new Map<string, Map<string, MockResponse>>();
    for (const [cacheName, entries] of Object.entries(options?.initialCaches ?? {})) {
      store.set(cacheName, new Map(Object.entries(entries)));
    }

    const toKey = (req: Request | string): string => {
      const rawUrl = typeof req === 'string' ? req : req.url;
      const u = new URL(rawUrl, 'https://desk.example.com');
      return u.pathname + u.search;
    };

    const cachesMock = {
      async open(name: string) {
        let bucket = store.get(name);
        if (!bucket) {
          bucket = new Map();
          store.set(name, bucket);
        }
        return {
          async match(req: Request | string) {
            return bucket.get(toKey(req));
          },
          async put(req: Request | string, res: MockResponse) {
            const key = toKey(req);
            bucket.delete(key);
            bucket.set(key, res);
          },
          async add(req: Request | string) {
            const res = await fetchMock(req);
            const key = toKey(req);
            bucket.delete(key);
            bucket.set(key, res);
          },
          async delete(req: Request | string) {
            return bucket.delete(toKey(req));
          },
          async keys() {
            return Array.from(bucket.keys()).map((key) => ({
              url: new URL(key, 'https://desk.example.com').href,
            }));
          },
        };
      },
      async keys() {
        return Array.from(store.keys());
      },
      async delete(name: string) {
        return store.delete(name);
      },
    };

    const fetchCalls: string[] = [];
    const fetchMock = async (req: Request | string) => {
      const rawUrl = typeof req === 'string' ? req : req.url;
      fetchCalls.push(rawUrl);
      if (options?.fetchImpl) {
        return options.fetchImpl(req);
      }
      return makeResponse(`network:${toKey(req)}`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const listeners = new Map<string, Array<(event: unknown) => void>>();
    let skipWaitingCalled = false;
    let clientsClaimCalled = false;

    const selfObj = {
      location: { origin: 'https://desk.example.com' },
      addEventListener(type: string, cb: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      },
      async skipWaiting() {
        skipWaitingCalled = true;
      },
      clients: {
        async claim() {
          clientsClaimCalled = true;
        },
      },
    };

    const swSource = fs.readFileSync(path.join(FRONTEND_PUBLIC_DIR, 'sw.js'), 'utf8');
    const context = vm.createContext({
      self: selfObj,
      caches: cachesMock,
      fetch: fetchMock,
      URL,
      Request: class MockRequest {
        url: string;
        method: string;
        headers: Headers;
        mode: string;
        destination: string;
        constructor(
          url: string,
          init?: {
            method?: string;
            headers?: Record<string, string>;
            mode?: string;
            destination?: string;
            cache?: string;
          },
        ) {
          this.url = new URL(url, 'https://desk.example.com').href;
          this.method = (init?.method ?? 'GET').toUpperCase();
          this.headers = new Headers(init?.headers ?? {});
          this.mode = init?.mode ?? 'cors';
          this.destination = init?.destination ?? '';
        }
      },
      Response: class MockResponseCtor {
        body: string;
        status: number;
        headers: Headers;
        type = 'basic';
        constructor(body: string, init?: { status?: number; headers?: Record<string, string> }) {
          this.body = body;
          this.status = init?.status ?? 200;
          this.headers = new Headers(init?.headers ?? {});
        }
        clone() {
          return this;
        }
      },
      Headers,
      Promise,
    });

    vm.runInContext(swSource, context, { filename: 'sw.js' });

    const dispatchLifecycle = async (type: 'install' | 'activate') => {
      const waits: Promise<unknown>[] = [];
      for (const cb of listeners.get(type) ?? []) {
        cb({
          waitUntil(p: Promise<unknown>) {
            waits.push(p);
          },
        });
      }
      await Promise.all(waits);
    };

    const dispatchFetch = async (req: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      mode?: string;
      destination?: string;
    }): Promise<{ responded: boolean; response: MockResponse | null }> => {
      let responded = false;
      const box: { promise: Promise<MockResponse> | null } = { promise: null };
      const waits: Promise<unknown>[] = [];
      const requestObj = {
        url: req.url,
        method: (req.method ?? 'GET').toUpperCase(),
        headers: new Headers(req.headers ?? {}),
        mode: req.mode ?? 'cors',
        destination: req.destination ?? '',
      };

      for (const cb of listeners.get('fetch') ?? []) {
        cb({
          request: requestObj,
          respondWith(p: Promise<MockResponse>) {
            responded = true;
            box.promise = Promise.resolve(p);
          },
          waitUntil(p: Promise<unknown>) {
            waits.push(p);
          },
        });
      }

      const response = box.promise ? await box.promise : null;
      await Promise.allSettled(waits);
      return { responded, response };
    };

    const dispatchMessage = (data: unknown) => {
      for (const cb of listeners.get('message') ?? []) {
        cb({ data });
      }
    };

    return {
      store,
      fetchCalls,
      dispatchLifecycle,
      dispatchFetch,
      dispatchMessage,
      get skipWaitingCalled() {
        return skipWaitingCalled;
      },
      get clientsClaimCalled() {
        return clientsClaimCalled;
      },
    };
  }

  it('precaches shell into dedicated core cache without unconditional skipWaiting and purges stale webdesk-pwa caches on activate', async () => {
    const harness = createSwHarness({
      initialCaches: {
        'webdesk-pwa-v0': { '/index.html': makeResponse('old') },
        'other-app-cache': { '/keep': makeResponse('keep') },
      },
    });

    await harness.dispatchLifecycle('install');
    assert.equal(
      harness.skipWaitingCalled,
      false,
      'SW must NOT unconditionally skipWaiting() during install',
    );
    assert.ok(harness.store.get('webdesk-pwa-dev-core')?.has('/index.html'));
    assert.ok(harness.store.get('webdesk-pwa-dev-core')?.has('/manifest.webmanifest'));

    // Explicit SKIP_WAITING message triggers skipWaiting()
    harness.dispatchMessage({ type: 'SKIP_WAITING' });
    assert.equal(harness.skipWaitingCalled, true);

    await harness.dispatchLifecycle('activate');
    assert.equal(harness.clientsClaimCalled, true);
    assert.equal(harness.store.has('webdesk-pwa-v0'), false, 'Old SW cache must be deleted');
    assert.equal(harness.store.has('webdesk-pwa-dev-core'), true, 'Active core cache must remain');
    assert.equal(harness.store.has('other-app-cache'), true, 'Unrelated caches must be untouched');
  });

  it('strictly bypasses /api/*, /uploads/*, /metrics, /sw.js, non-GET, Authorization, and cross-origin requests (NetworkOnly)', async () => {
    const harness = createSwHarness();
    const networkOnlyRequests = [
      { url: 'https://desk.example.com/api/config', method: 'GET' },
      { url: 'https://desk.example.com/api', method: 'GET' },
      { url: 'https://desk.example.com/uploads/user-avatar.png', method: 'GET' },
      { url: 'https://desk.example.com/metrics', method: 'GET' },
      { url: 'https://desk.example.com/metrics/prometheus', method: 'GET' },
      { url: 'https://desk.example.com/admin', method: 'GET', mode: 'navigate' },
      { url: 'https://desk.example.com/admin/users', method: 'GET', mode: 'navigate' },
      { url: 'https://desk.example.com/admin.html', method: 'GET', mode: 'navigate' },
      { url: 'https://desk.example.com/sw.js', method: 'GET' },
      { url: 'https://desk.example.com/index.html', method: 'POST' },
      { url: 'https://desk.example.com/assets/app.js', method: 'PUT' },
      {
        url: 'https://desk.example.com/assets/app.js',
        method: 'GET',
        headers: { Authorization: 'Bearer secret-token' },
      },
      { url: 'https://third-party.example/script.js', method: 'GET' },
    ];

    for (const req of networkOnlyRequests) {
      const res = await harness.dispatchFetch(req);
      assert.equal(
        res.responded,
        false,
        `Request ${req.method} ${req.url} must bypass SW (NetworkOnly)`,
      );
    }
    assert.equal(harness.store.size, 0, 'NetworkOnly requests must never populate SW cache');
  });

  it('falls back to cached /index.html on offline navigation, guards root shell overwrite, enforces mode=navigate, and blocks no-store/Set-Cookie/Vary:Cookie', async () => {
    let offline = false;
    const harness = createSwHarness({
      fetchImpl: async (req) => {
        const urlStr = typeof req === 'string' ? req : req.url;
        if (offline) {
          throw new TypeError('Failed to fetch');
        }
        if (urlStr.includes('/assets/no-store.js')) {
          return makeResponse('secret-js', {
            headers: { 'cache-control': 'no-store' },
          });
        }
        if (urlStr.includes('/assets/set-cookie.js')) {
          return makeResponse('cookie-js', {
            headers: { 'set-cookie': 'sid=123; HttpOnly' },
          });
        }
        if (urlStr.includes('/assets/vary-cookie.js')) {
          return makeResponse('vary-js', {
            headers: { vary: 'Accept-Encoding, Cookie' },
          });
        }
        return makeResponse(`live:${new URL(urlStr).pathname}`, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    });

    // Online root navigation caches /index.html & /
    const navOnline = await harness.dispatchFetch({
      url: 'https://desk.example.com/',
      mode: 'navigate',
    });
    assert.equal(navOnline.responded, true);
    assert.equal(navOnline.response?.body, 'live:/');

    // Non-root navigation MUST NOT overwrite the cached root shell (prevents error page pollution)
    const nonRootNav = await harness.dispatchFetch({
      url: 'https://desk.example.com/unexpected-error-page',
      mode: 'navigate',
    });
    assert.equal(nonRootNav.responded, true);
    assert.equal(nonRootNav.response?.body, 'live:/unexpected-error-page');
    assert.equal(
      harness.store.get('webdesk-pwa-dev-core')?.get('/')?.body,
      'live:/',
      'Non-root navigation must not poison cached / shell',
    );

    // Non-navigate fetch with Accept: text/html must NOT be intercepted as navigation
    const xhrHtml = await harness.dispatchFetch({
      url: 'https://desk.example.com/fragment',
      mode: 'cors',
      headers: { accept: 'text/html' },
    });
    assert.equal(xhrHtml.responded, false, 'Only mode === "navigate" counts as navigation');

    // Offline navigation falls back to cached SPA shell instead of white-screen failure
    offline = true;
    const navOffline = await harness.dispatchFetch({
      url: 'https://desk.example.com/some-route',
      mode: 'navigate',
    });
    assert.equal(navOffline.responded, true);
    assert.equal(navOffline.response?.status, 200);
    assert.equal(navOffline.response?.body, 'live:/');

    // Hashed asset Cache-First
    offline = false;
    const asset1 = await harness.dispatchFetch({
      url: 'https://desk.example.com/assets/main-1234.js',
    });
    assert.equal(asset1.response?.body, 'live:/assets/main-1234.js');
    const callsBeforeHit = harness.fetchCalls.length;
    const asset2 = await harness.dispatchFetch({
      url: 'https://desk.example.com/assets/main-1234.js',
    });
    assert.equal(asset2.response?.body, 'live:/assets/main-1234.js');
    assert.equal(harness.fetchCalls.length, callsBeforeHit, 'Cache-First hit should skip network');

    // no-store, Set-Cookie, and Vary: Cookie responses must never be cached
    await harness.dispatchFetch({ url: 'https://desk.example.com/assets/no-store.js' });
    await harness.dispatchFetch({ url: 'https://desk.example.com/assets/set-cookie.js' });
    await harness.dispatchFetch({ url: 'https://desk.example.com/assets/vary-cookie.js' });
    const runtimeBucket = harness.store.get('webdesk-pwa-dev-runtime');
    assert.equal(runtimeBucket?.has('/assets/no-store.js'), false);
    assert.equal(runtimeBucket?.has('/assets/set-cookie.js'), false);
    assert.equal(runtimeBucket?.has('/assets/vary-cookie.js'), false);
  });

  it('bounds runtime /assets/* cache to 160 entries without evicting core precache or writing on reads', async () => {
    const harness = createSwHarness({
      initialCaches: {
        'webdesk-pwa-dev-core': {
          '/assets/core-entry.js': makeResponse('core-entry-bundle', {
            headers: { 'content-type': 'application/javascript; charset=utf-8' },
          }),
        },
      },
      fetchImpl: async (req) => {
        const urlStr = typeof req === 'string' ? req : req.url;
        return makeResponse(`asset:${new URL(urlStr).pathname}`, {
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        });
      },
    });

    // Populate 165 hashed assets (0..164) -> runtime cache capped at 160
    for (let i = 0; i < 165; i += 1) {
      await harness.dispatchFetch({
        url: `https://desk.example.com/assets/chunk-${i}.js`,
      });
    }

    const runtimeBucket = harness.store.get('webdesk-pwa-dev-runtime');
    assert.ok(runtimeBucket, 'Active runtime SW cache bucket must exist');
    const assetKeys = Array.from(runtimeBucket.keys()).filter((k) => k.startsWith('/assets/'));
    assert.equal(assetKeys.length, 160, 'Hashed /assets/* runtime cache must be bounded to 160');
    assert.equal(runtimeBucket.has('/assets/chunk-0.js'), false, 'Oldest chunk-0 must be evicted');
    assert.equal(
      runtimeBucket.has('/assets/chunk-164.js'),
      true,
      'Newest chunk-164 must be retained',
    );

    // Core precache entry is completely untouched by runtime eviction and served without network
    const coreBucket = harness.store.get('webdesk-pwa-dev-core');
    assert.equal(coreBucket?.has('/assets/core-entry.js'), true);
    const fetchesBefore = harness.fetchCalls.length;
    const coreHit = await harness.dispatchFetch({
      url: 'https://desk.example.com/assets/core-entry.js',
    });
    assert.equal(coreHit.response?.body, 'core-entry-bundle');
    assert.equal(harness.fetchCalls.length, fetchesBefore);
  });
});

// ============================================================================
// 3. Service Worker Registration Gate & Dynamic theme-color
// ============================================================================

describe('SW registration gating & dynamic <meta name="theme-color">', () => {
  it('only registers SW in production standard Web contexts (excludes extensions & dev)', () => {
    const mainSource = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'main.tsx'), 'utf8');
    // Extract and execute the pure shouldRegisterServiceWorker predicate cleanly
    const match = mainSource.match(/export function shouldRegisterServiceWorker\([\s\S]*?\n\}/);
    assert.ok(match, 'shouldRegisterServiceWorker must exist in main.tsx');

    const transpiled = ts.transpileModule(match[0].replace(/^export /, ''), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;

    const fn = vm.runInNewContext(
      `(function() { ${transpiled}; return shouldRegisterServiceWorker; })()`,
    ) as (loc: { protocol: string; hostname: string }, isProd: boolean, hasSw: boolean) => boolean;

    assert.equal(fn({ protocol: 'https:', hostname: 'desk.example.com' }, true, true), true);
    assert.equal(fn({ protocol: 'http:', hostname: 'localhost' }, true, true), true);
    assert.equal(fn({ protocol: 'http:', hostname: '127.0.0.1' }, true, true), true);
    assert.equal(fn({ protocol: 'http:', hostname: 'localhost' }, false, true), false);
    assert.equal(fn({ protocol: 'chrome-extension:', hostname: 'abcd' }, true, true), false);
    assert.equal(fn({ protocol: 'moz-extension:', hostname: 'abcd' }, true, true), false);
    assert.equal(fn({ protocol: 'http:', hostname: '192.168.1.50' }, true, true), false);
    assert.equal(fn({ protocol: 'https:', hostname: 'desk.example.com' }, true, false), false);
  });

  it('dynamically updates <meta name="theme-color"> for light, dark, and sunset day/night', () => {
    const metaAttrs = new Map<string, string>([
      ['name', 'theme-color'],
      ['content', '#0f172a'],
    ]);
    const metaEl = {
      setAttribute(k: string, v: string) {
        metaAttrs.set(k, v);
      },
      getAttribute(k: string) {
        return metaAttrs.get(k) ?? null;
      },
    };

    const docAttrs = new Map<string, string>();
    const docClasses = new Set<string>();
    const styleProps = new Map<string, string>();

    (globalThis as unknown as { document: unknown }).document = {
      documentElement: {
        style: {
          setProperty(k: string, v: string) {
            styleProps.set(k, v);
          },
        },
        classList: {
          toggle(cls: string, force?: boolean) {
            if (force) docClasses.add(cls);
            else docClasses.delete(cls);
            return Boolean(force);
          },
        },
        setAttribute(k: string, v: string) {
          docAttrs.set(k, v);
        },
      },
      querySelector(selector: string) {
        return selector === 'meta[name="theme-color"]' ? metaEl : null;
      },
    };
    (globalThis as unknown as { window: unknown }).window = {
      matchMedia: () => ({ matches: false }),
      localStorage: { getItem: () => null },
    };

    const baseInput = {
      wallpaper: { blur: 4, maskOpacity: 0.16 },
      dock: { visible: true, autoHide: false, iconSize: 48 },
    };

    // Light theme
    applyDomThemeTokens({ ...baseInput, layout: { theme: 'light' } });
    assert.equal(metaAttrs.get('content'), THEME_META_COLORS.light);
    assert.equal(docAttrs.get('data-theme'), 'light');

    // Dark theme
    applyDomThemeTokens({ ...baseInput, layout: { theme: 'dark' } });
    assert.equal(metaAttrs.get('content'), THEME_META_COLORS.dark);
    assert.equal(docAttrs.get('data-theme'), 'dark');

    // Sunset daytime (12:00)
    const noon = new Date(2026, 5, 15, 12, 0, 0);
    applyDomThemeTokens({ ...baseInput, layout: { theme: 'sunset' } }, noon);
    assert.equal(metaAttrs.get('content'), THEME_META_COLORS.sunsetDay);
    assert.equal(docAttrs.get('data-theme'), 'sunset');
    assert.equal(docClasses.has('dark'), false);

    // Sunset nighttime (22:00)
    const night = new Date(2026, 5, 15, 22, 0, 0);
    applyDomThemeTokens({ ...baseInput, layout: { theme: 'sunset' } }, night);
    assert.equal(metaAttrs.get('content'), THEME_META_COLORS.sunsetNight);
    assert.equal(docAttrs.get('data-theme'), 'sunset');
    assert.equal(docClasses.has('dark'), true);

    // Direct helper safety when querySelector is unavailable
    (globalThis as unknown as { document: unknown }).document = { head: null };
    assert.doesNotThrow(() => applyThemeColorMeta('#123456'));

    assert.equal(resolveThemeMetaColor('light', false), THEME_META_COLORS.light);
    assert.equal(resolveThemeMetaColor('dark', true), THEME_META_COLORS.dark);
    assert.equal(resolveThemeMetaColor('sunset', false), THEME_META_COLORS.sunsetDay);
    assert.equal(resolveThemeMetaColor('sunset', true), THEME_META_COLORS.sunsetNight);
    assert.deepEqual(resolveDomThemeAttributes('light', true), {
      isDark: false,
      dataTheme: 'light',
    });
  });
});

// ============================================================================
// 4. Mobile Layout, Touch Swipe, Clock Clamp, TopBar & ErrorBoundary Isolation
// ============================================================================

async function importFrontendTsx<T>(relPath: string): Promise<T> {
  const fullUrl = pathToFileURL(path.join(FRONTEND_SRC_DIR, relPath)).href;
  return (await import(fullUrl)) as T;
}

describe('Mobile layout, swipe gesture, clock clamp, TopBar, and ErrorBoundary isolation', () => {
  it('enforces horizontal dominance and drag guard in DesktopGrid touch swipe pagination', async () => {
    const { resolveSwipePageDelta } = await importFrontendTsx<{
      resolveSwipePageDelta: (input: {
        startX: number;
        startY: number;
        endX: number;
        endY: number;
        isDragging: boolean;
        pagesLength: number;
        currentPage: number;
      }) => -1 | 0 | 1;
    }>('components/desktop/DesktopGrid.tsx');

    // Clear horizontal left swipe -> next page
    assert.equal(
      resolveSwipePageDelta({
        startX: 250,
        startY: 200,
        endX: 140,
        endY: 215,
        isDragging: false,
        pagesLength: 3,
        currentPage: 1,
      }),
      1,
    );

    // Clear horizontal right swipe -> previous page
    assert.equal(
      resolveSwipePageDelta({
        startX: 100,
        startY: 200,
        endX: 220,
        endY: 210,
        isDragging: false,
        pagesLength: 3,
        currentPage: 1,
      }),
      -1,
    );

    // Vertical scroll with >60px horizontal drift must NOT flip page (|dx|=70 <= |dy|*1.3=156)
    assert.equal(
      resolveSwipePageDelta({
        startX: 200,
        startY: 300,
        endX: 130,
        endY: 180,
        isDragging: false,
        pagesLength: 3,
        currentPage: 1,
      }),
      0,
    );

    // Diagonal scroll failing 1.3 ratio must NOT flip page
    assert.equal(
      resolveSwipePageDelta({
        startX: 200,
        startY: 200,
        endX: 120,
        endY: 130,
        isDragging: false,
        pagesLength: 3,
        currentPage: 1,
      }),
      0,
    );

    // Active drag-and-drop must suppress page swipe
    assert.equal(
      resolveSwipePageDelta({
        startX: 280,
        startY: 200,
        endX: 100,
        endY: 202,
        isDragging: true,
        pagesLength: 3,
        currentPage: 1,
      }),
      0,
    );

    // Short horizontal movement (<= 60px) must not trigger
    assert.equal(
      resolveSwipePageDelta({
        startX: 200,
        startY: 200,
        endX: 140,
        endY: 200,
        isDragging: false,
        pagesLength: 3,
        currentPage: 1,
      }),
      0,
    );
  });

  it('clamps ClockWidget font size by viewport width with/without seconds', async () => {
    const { computeResponsiveClockFontSize } = await importFrontendTsx<{
      computeResponsiveClockFontSize: (fontSize: number, showSeconds: boolean) => string;
    }>('components/widgets/ClockWidget.tsx');

    assert.equal(computeResponsiveClockFontSize(84, false), 'min(84px, 18vw)');
    assert.equal(computeResponsiveClockFontSize(84, true), 'min(84px, 13.5vw)');
    assert.equal(computeResponsiveClockFontSize(64, false), 'min(64px, 18vw)');
  });

  it('hides TopBar Extensions entry on mobile and non-Chromium desktop browsers', async () => {
    const { shouldShowExtensionEntry } = await importFrontendTsx<{
      shouldShowExtensionEntry: (options?: {
        userAgent?: string;
        extensionRuntime?: boolean;
      }) => boolean;
    }>('components/desktop/TopBar.tsx');

    const chromeDesktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
    const edgeDesktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
    const safariMacUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15';
    const firefoxDesktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0';
    const androidChromeUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
    const iosSafariUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';

    assert.equal(
      shouldShowExtensionEntry({ userAgent: chromeDesktopUa, extensionRuntime: false }),
      true,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: edgeDesktopUa, extensionRuntime: false }),
      true,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: safariMacUa, extensionRuntime: false }),
      false,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: firefoxDesktopUa, extensionRuntime: false }),
      false,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: androidChromeUa, extensionRuntime: false }),
      false,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: iosSafariUa, extensionRuntime: false }),
      false,
    );
    assert.equal(
      shouldShowExtensionEntry({ userAgent: safariMacUa, extensionRuntime: true }),
      true,
    );
  });

  it('verifies DockBar safe-area & scroll, App dvh & overlay ModalErrorBoundary, and ClockWidget popover isolation', () => {
    const dockSource = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/desktop/DockBar.tsx'),
      'utf8',
    );
    assert.match(dockSource, /overflow-x-auto/);
    assert.match(dockSource, /desktop-scrollbar/);
    assert.match(dockSource, /bottom-\[max\(0\.5rem,env\(safe-area-inset-bottom\)\)\]/);

    const appSource = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'App.tsx'), 'utf8');
    assert.match(appSource, /h-screen\s+supports-\[height:100dvh\]:h-dvh\s+w-screen/);
    assert.match(appSource, /modalKey="previewBanner"[\s\S]*?<PreviewBanner\s*\/>/);
    assert.match(appSource, /modalKey=\{`folder:\$\{openFolderId\}`\}[\s\S]*?<FolderModal\s*\/>/);
    assert.match(appSource, /modalKey="contextMenu"[\s\S]*?<ContextMenu\s*\/>/);
    assert.match(appSource, /modalKey="rescueModal"[\s\S]*?<RescueModal\s*\/>/);

    const clockSource = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/widgets/ClockWidget.tsx'),
      'utf8',
    );
    assert.match(clockSource, /<ModalErrorBoundary[\s\S]*?<CalendarTodoPopover/);
  });
});

// ============================================================================
// 5. Focus Trap Visibility Detection
// ============================================================================

describe('useFocusTrap visibility detection', () => {
  interface MockFocusNode {
    id: string;
    isConnected?: boolean;
    parentElement: MockFocusNode | null;
    attrs: Map<string, string>;
    style: { display: string; visibility: string };
    rectCount: number;
    checkVisibilityImpl?: (opts?: {
      checkOpacity?: boolean;
      checkVisibilityCSS?: boolean;
    }) => boolean;
    getAttribute: (k: string) => string | null;
    hasAttribute: (k: string) => boolean;
    getClientRects: () => { length: number };
    checkVisibility?: (opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
  }

  function makeNode(
    id: string,
    opts?: {
      parent?: MockFocusNode | null;
      attrs?: Record<string, string>;
      display?: string;
      visibility?: string;
      rectCount?: number;
      isConnected?: boolean;
      checkVisibility?: (opts?: {
        checkOpacity?: boolean;
        checkVisibilityCSS?: boolean;
      }) => boolean;
    },
  ): MockFocusNode {
    const attrs = new Map(Object.entries(opts?.attrs ?? {}));
    const node: MockFocusNode = {
      id,
      isConnected: opts?.isConnected ?? true,
      parentElement: opts?.parent ?? null,
      attrs,
      style: {
        display: opts?.display ?? 'block',
        visibility: opts?.visibility ?? 'visible',
      },
      rectCount: opts?.rectCount ?? 1,
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      hasAttribute(k: string) {
        return attrs.has(k);
      },
      getClientRects() {
        return { length: node.rectCount };
      },
    };
    if (opts?.checkVisibility) {
      node.checkVisibility = opts.checkVisibility;
    }
    return node;
  }

  it('prefers checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) and rejects aria-hidden/inert ancestors', () => {
    let capturedOpts: { checkOpacity?: boolean; checkVisibilityCSS?: boolean } | undefined;
    const visibleBtn = makeNode('visible', {
      checkVisibility(opts) {
        capturedOpts = opts;
        return true;
      },
    });
    assert.equal(isElementVisible(visibleBtn as unknown as HTMLElement), true);
    assert.deepEqual(capturedOpts, { checkOpacity: false, checkVisibilityCSS: true });

    const hiddenByCheckVisibility = makeNode('hidden-cv', {
      checkVisibility() {
        return false;
      },
    });
    assert.equal(isElementVisible(hiddenByCheckVisibility as unknown as HTMLElement), false);

    // Even if checkVisibility returns true, aria-hidden or inert ancestor MUST exclude the element
    const ariaHiddenParent = makeNode('aria-parent', { attrs: { 'aria-hidden': 'true' } });
    const childUnderAriaHidden = makeNode('aria-child', {
      parent: ariaHiddenParent,
      checkVisibility: () => true,
    });
    assert.equal(isElementVisible(childUnderAriaHidden as unknown as HTMLElement), false);

    const inertParent = makeNode('inert-parent', { attrs: { inert: '' } });
    const childUnderInert = makeNode('inert-child', {
      parent: inertParent,
      checkVisibility: () => true,
    });
    assert.equal(isElementVisible(childUnderInert as unknown as HTMLElement), false);
  });

  it('falls back to getClientRects and ancestor display:none / visibility:hidden checks when checkVisibility is absent', () => {
    (globalThis as unknown as { window: unknown }).window = {
      getComputedStyle(el: MockFocusNode) {
        return el.style;
      },
    };

    const hiddenContainer = makeNode('responsive-hidden-parent', { display: 'none' });
    const hiddenChildBtn = makeNode('hidden-child-btn', {
      parent: hiddenContainer,
      rectCount: 1, // even if rects were non-empty, ancestor display:none catches it
    });
    assert.equal(isElementVisible(hiddenChildBtn as unknown as HTMLElement), false);

    const zeroRectBtn = makeNode('zero-rect-btn', { rectCount: 0 });
    assert.equal(isElementVisible(zeroRectBtn as unknown as HTMLElement), false);

    const visHiddenParent = makeNode('vis-hidden-parent', { visibility: 'hidden' });
    const visHiddenChild = makeNode('vis-hidden-child', { parent: visHiddenParent, rectCount: 1 });
    assert.equal(isElementVisible(visHiddenChild as unknown as HTMLElement), false);

    const visibleParent = makeNode('visible-parent');
    const okBtn = makeNode('ok-btn', { parent: visibleParent, rectCount: 1 });
    const disabledBtn = makeNode('disabled-btn', {
      parent: visibleParent,
      attrs: { disabled: '' },
      rectCount: 1,
    });

    const container = {
      querySelectorAll() {
        return [hiddenChildBtn, zeroRectBtn, visHiddenChild, disabledBtn, okBtn];
      },
    } as unknown as HTMLElement;

    const focusables = getFocusableElements(container);
    assert.equal(focusables.length, 1);
    assert.equal((focusables[0] as unknown as MockFocusNode).id, 'ok-btn');
  });
});

// ============================================================================
// 6. WallpaperLayer & GuideModal Fixes
// ============================================================================

describe('WallpaperLayer caching/storage resilience and GuideModal copy', () => {
  it('filters remote wallpaper cache attempts to same-origin & CORS-friendly hosts and catches localStorage errors', async () => {
    const { readLocalStorageSafe, shouldAttemptRemoteWallpaperCache, writeLocalStorageSafe } =
      await importFrontendTsx<{
        readLocalStorageSafe: (key: string) => string | null;
        writeLocalStorageSafe: (key: string, value: string) => boolean;
        shouldAttemptRemoteWallpaperCache: (
          url: string,
          currentOrigin?: string,
          failedOrigins?: ReadonlySet<string>,
        ) => boolean;
      }>('components/desktop/WallpaperLayer.tsx');

    const origin = 'https://desk.example.com';

    // Same-origin assets: allowed
    assert.equal(shouldAttemptRemoteWallpaperCache('/uploads/bg.webp', origin), true);
    assert.equal(
      shouldAttemptRemoteWallpaperCache('https://desk.example.com/uploads/bg.webp', origin),
      true,
    );

    // Known CORS-friendly CDN: allowed unless previously failed
    assert.equal(
      shouldAttemptRemoteWallpaperCache('https://images.unsplash.com/photo-123', origin),
      true,
    );
    assert.equal(
      shouldAttemptRemoteWallpaperCache(
        'https://images.unsplash.com/photo-123',
        origin,
        new Set(['https://images.unsplash.com']),
      ),
      false,
    );

    // Non-CORS third-party image hosts (e.g. Bing CDN / arbitrary host): skipped to avoid pointless re-downloads
    assert.equal(
      shouldAttemptRemoteWallpaperCache('https://cn.bing.com/th?id=OHR.Test.jpg', origin),
      false,
    );
    assert.equal(
      shouldAttemptRemoteWallpaperCache('https://random-image-host.example/4k.jpg', origin),
      false,
    );
    assert.equal(shouldAttemptRemoteWallpaperCache('idb://wp-123', origin), false);
    assert.equal(
      shouldAttemptRemoteWallpaperCache('blob:https://desk.example.com/1', origin),
      false,
    );

    // Safe localStorage wrappers must never throw when storage is blocked
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem() {
          throw new Error('SecurityError');
        },
        setItem() {
          throw new Error('QuotaExceededError');
        },
      },
    };
    assert.equal(readLocalStorageSafe('webdesk_last_bing_rotate_date'), null);
    assert.equal(writeLocalStorageSafe('webdesk_last_bing_rotate_date', '2026-12-09'), false);

    // Verify displayedImageUrl swap pattern exists in WallpaperLayer
    const wallpaperSource = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/desktop/WallpaperLayer.tsx'),
      'utf8',
    );
    assert.match(wallpaperSource, /displayedImageUrl/);
    assert.match(wallpaperSource, /requestIdleCallback/);
  });

  it('updates GuideModal widget count to 9 and documents Ctrl/Cmd+K & Ctrl/Cmd+Shift+?', () => {
    const guideSource = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/modals/GuideModal.tsx'),
      'utf8',
    );
    assert.match(guideSource, /9 款开箱即用小组件/);
    assert.doesNotMatch(guideSource, /5 款开箱即用小组件/);
    assert.match(guideSource, /Ctrl\/Cmd \+ K/);
    assert.match(guideSource, /Ctrl\/Cmd \+ Shift \+ \?/);
  });
});
