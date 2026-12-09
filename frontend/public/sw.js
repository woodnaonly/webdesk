/**
 * WebDesk Lightweight Zero-Dependency PWA Service Worker
 *
 * Caching Policy:
 * - Strict NetworkOnly (NEVER cached):
 *   - Non-GET requests (POST / PUT / PATCH / DELETE / etc.)
 *   - `/api` & `/api/*` (authenticated & dynamic API endpoints)
 *   - `/uploads` & `/uploads/*` (user-uploaded private / mutable media)
 *   - `/metrics` & `/metrics/*` (observability / Prometheus metrics)
 *   - `/admin`, `/admin/*` & `/admin.html` (privileged admin console — never cached or SPA-fallback shadowed)
 *   - `/sw.js` (service worker update script itself)
 *   - Requests carrying an `Authorization` header
 *   - Cross-origin or non-HTTP(S) requests
 * - Immutable Core Precache (`PRECACHE_CACHE`, never evicted):
 *   - App shell (`/`, `/index.html`, manifest, PWA icons) + build-injected critical entry JS/CSS (`PRECACHE_CORE_ASSETS`)
 * - Bounded Cache-First (`RUNTIME_CACHE`, capped at `MAX_HASHED_ASSET_ENTRIES`):
 *   - Content-hashed Vite build assets under `/assets/*` (zero read-path write amplification)
 * - Stale-While-Revalidate (SWR):
 *   - Same-origin static assets (`/icons/*`, `/manifest.webmanifest`, etc.)
 * - Network-First with offline cache fallback (`/index.html` / `/`):
 *   - Strict SPA navigations (`request.mode === 'navigate'`)
 *   - Only `/` or `/index.html` responses refresh the cached root shell (prevents error page poisoning)
 * - Safe Update Activation:
 *   - Never calls `self.skipWaiting()` unconditionally on `install`; waits for explicit `SKIP_WAITING`
 *     message from the page update prompt so active tabs never hit lazy ChunkLoadError.
 */

const CACHE_PREFIX = 'webdesk-pwa-';
const BUILD_CACHE_VERSION = '__WEBDESK_SW_CACHE_VERSION__';
const CACHE_VERSION = BUILD_CACHE_VERSION.startsWith('__WEBDESK_')
  ? 'webdesk-pwa-dev'
  : BUILD_CACHE_VERSION;
const PRECACHE_CACHE = `${CACHE_VERSION}-core`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;
const MAX_HASHED_ASSET_ENTRIES = 160;

const PRECACHE_STATIC_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const PRECACHE_CORE_ASSETS = /*__WEBDESK_SW_CORE_ASSETS__*/ [];

const PRECACHE_URLS = Array.from(
  new Set([
    ...PRECACHE_STATIC_URLS,
    ...(Array.isArray(PRECACHE_CORE_ASSETS) ? PRECACHE_CORE_ASSETS : []),
  ]),
);

function isNetworkOnlyRequest(request, url) {
  if (request?.method !== 'GET') return true;
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return true;
  if (url.origin !== self.location.origin) return true;

  const pathname = url.pathname || '';
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (pathname === '/uploads' || pathname.startsWith('/uploads/')) return true;
  if (pathname === '/metrics' || pathname.startsWith('/metrics/')) return true;
  if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname === '/admin.html') {
    return true;
  }
  if (pathname === '/sw.js') return true;
  if (
    request.headers &&
    typeof request.headers.has === 'function' &&
    request.headers.has('authorization')
  ) {
    return true;
  }

  return false;
}

function isCacheableResponse(response) {
  if (response?.status !== 200 || response.type !== 'basic') {
    return false;
  }
  const headers = response.headers;
  if (headers && typeof headers.get === 'function') {
    const cacheControl = headers.get('cache-control') || '';
    if (/\b(?:no-store|private)\b/i.test(cacheControl)) {
      return false;
    }
    if (
      (typeof headers.has === 'function' && headers.has('set-cookie')) ||
      headers.get('set-cookie')
    ) {
      return false;
    }
    const vary = headers.get('vary') || '';
    if (vary.trim() === '*' || /(?:^|,)\s*cookie\s*(?:,|$)/i.test(vary)) {
      return false;
    }
  }
  return true;
}

function isNavigationRequest(request) {
  return request?.mode === 'navigate';
}

function isRootDocumentPath(pathname) {
  return pathname === '/' || pathname === '/index.html';
}

function isHashedAssetPath(pathname) {
  return pathname.startsWith('/assets/');
}

function isStaticAssetPath(pathname) {
  return (
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/icons/') ||
    /\.(?:js|mjs|css|svg|png|jpe?g|webp|ico|woff2?|ttf|webmanifest)$/i.test(pathname)
  );
}

async function trimHashedAssetCache(cache, maxEntries) {
  if (!cache || typeof cache.keys !== 'function' || typeof cache.delete !== 'function') {
    return;
  }
  const keys = await cache.keys();
  const assetKeys = [];
  for (const keyReq of keys) {
    try {
      const keyUrl = new URL(
        typeof keyReq === 'string' ? keyReq : keyReq.url,
        self.location.origin,
      );
      if (isHashedAssetPath(keyUrl.pathname)) {
        assetKeys.push(keyReq);
      }
    } catch {
      // Ignore malformed keys
    }
  }
  const overflow = assetKeys.length - maxEntries;
  if (overflow <= 0) return;
  await Promise.allSettled(assetKeys.slice(0, overflow).map((staleReq) => cache.delete(staleReq)));
}

async function handleNavigationRequest(request, url) {
  const coreCache = await caches.open(PRECACHE_CACHE);
  try {
    const networkResponse = await fetch(request);
    if (isCacheableResponse(networkResponse) && isRootDocumentPath(url.pathname)) {
      const contentType =
        networkResponse.headers && typeof networkResponse.headers.get === 'function'
          ? networkResponse.headers.get('content-type') || ''
          : '';
      if (!contentType || contentType.includes('text/html')) {
        await coreCache.put('/index.html', networkResponse.clone());
        await coreCache.put('/', networkResponse.clone());
      }
    }
    return networkResponse;
  } catch {
    const cachedExact = await coreCache.match(request);
    if (cachedExact) return cachedExact;
    const cachedIndex = await coreCache.match('/index.html');
    if (cachedIndex) return cachedIndex;
    const cachedRoot = await coreCache.match('/');
    if (cachedRoot) return cachedRoot;
    return new Response('Offline — WebDesk cache unavailable', {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleCacheFirst(request) {
  // Immutable core precache is checked first and never evicted
  const coreCache = await caches.open(PRECACHE_CACHE);
  const precached = await coreCache.match(request);
  if (precached) {
    return precached;
  }

  const runtimeCache = await caches.open(RUNTIME_CACHE);
  const cached = await runtimeCache.match(request);
  if (cached) {
    return cached;
  }

  const networkResponse = await fetch(request);
  if (isCacheableResponse(networkResponse)) {
    await runtimeCache.put(request, networkResponse.clone());
    await trimHashedAssetCache(runtimeCache, MAX_HASHED_ASSET_ENTRIES);
  }
  return networkResponse;
}

async function handleStaleWhileRevalidate(request, event) {
  const coreCache = await caches.open(PRECACHE_CACHE);
  const runtimeCache = await caches.open(RUNTIME_CACHE);
  const cached = (await runtimeCache.match(request)) || (await coreCache.match(request));

  const revalidatePromise = fetch(request).then(async (networkResponse) => {
    if (isCacheableResponse(networkResponse)) {
      await runtimeCache.put(request, networkResponse.clone());
    }
    return networkResponse;
  });

  if (cached) {
    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(revalidatePromise.catch(() => undefined));
    } else {
      revalidatePromise.catch(() => undefined);
    }
    return cached;
  }

  return revalidatePromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(PRECACHE_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((assetUrl) => cache.add(new Request(assetUrl, { cache: 'reload' }))),
        ),
      ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith(CACHE_PREFIX) && key !== PRECACHE_CACHE && key !== RUNTIME_CACHE,
            )
            .map((staleKey) => caches.delete(staleKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Strict NetworkOnly bypass for APIs, uploads, metrics, sw.js, non-GET, cross-origin, and auth requests
  if (isNetworkOnlyRequest(request, url)) {
    return;
  }

  if (isNavigationRequest(request)) {
    event.respondWith(handleNavigationRequest(request, url));
    return;
  }

  if (isHashedAssetPath(url.pathname)) {
    event.respondWith(handleCacheFirst(request));
    return;
  }

  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(handleStaleWhileRevalidate(request, event));
  }
});
