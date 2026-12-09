/**
 * WebDesk Lightweight Zero-Dependency PWA Service Worker
 *
 * Caching Policy:
 * - Strict NetworkOnly (NEVER cached):
 *   - Non-GET requests (POST / PUT / PATCH / DELETE / etc.)
 *   - `/api` & `/api/*` (authenticated & dynamic API endpoints)
 *   - `/uploads` & `/uploads/*` (user-uploaded private / mutable media)
 *   - Requests carrying an `Authorization` header
 *   - Cross-origin or non-HTTP(S) requests
 * - Cache-First:
 *   - Content-hashed Vite build assets under `/assets/*`
 * - Stale-While-Revalidate (SWR):
 *   - Same-origin static assets (`/icons/*`, `/manifest.webmanifest`, etc.)
 * - Network-First with offline cache fallback (`/index.html` / `/`):
 *   - SPA document navigations so offline reloads never white-screen
 * - Automatic old cache version cleanup on `activate`
 */

const CACHE_PREFIX = 'webdesk-pwa-';
const CACHE_VERSION = 'webdesk-pwa-v1';

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

function isNetworkOnlyRequest(request, url) {
  if (!request || request.method !== 'GET') return true;
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return true;
  if (url.origin !== self.location.origin) return true;

  const pathname = url.pathname || '';
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (pathname === '/uploads' || pathname.startsWith('/uploads/')) return true;
  if (request.headers && typeof request.headers.has === 'function' && request.headers.has('authorization')) {
    return true;
  }

  return false;
}

function isCacheableResponse(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') {
    return false;
  }
  const cacheControl =
    response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('cache-control') || ''
      : '';
  if (/\b(?:no-store|private)\b/i.test(cacheControl)) {
    return false;
  }
  return true;
}

function isNavigationRequest(request) {
  if (request.mode === 'navigate' || request.destination === 'document') {
    return true;
  }
  const accept =
    request.headers && typeof request.headers.get === 'function'
      ? request.headers.get('accept') || ''
      : '';
  return accept.includes('text/html');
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

async function handleNavigationRequest(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const networkResponse = await fetch(request);
    if (isCacheableResponse(networkResponse)) {
      const contentType =
        networkResponse.headers && typeof networkResponse.headers.get === 'function'
          ? networkResponse.headers.get('content-type') || ''
          : '';
      if (!contentType || contentType.includes('text/html')) {
        await cache.put('/index.html', networkResponse.clone());
        await cache.put('/', networkResponse.clone());
      }
    }
    return networkResponse;
  } catch {
    const cachedExact = await cache.match(request);
    if (cachedExact) return cachedExact;
    const cachedIndex = await cache.match('/index.html');
    if (cachedIndex) return cachedIndex;
    const cachedRoot = await cache.match('/');
    if (cachedRoot) return cachedRoot;
    return new Response('Offline — WebDesk cache unavailable', {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleCacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const networkResponse = await fetch(request);
  if (isCacheableResponse(networkResponse)) {
    await cache.put(request, networkResponse.clone());
  }
  return networkResponse;
}

async function handleStaleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);

  const revalidatePromise = fetch(request).then(async (networkResponse) => {
    if (isCacheableResponse(networkResponse)) {
      await cache.put(request, networkResponse.clone());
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
      .open(CACHE_VERSION)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((assetUrl) =>
            cache.add(new Request(assetUrl, { cache: 'reload' })),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_VERSION)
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

  // Strict NetworkOnly bypass for APIs, uploads, non-GET, cross-origin, and auth requests
  if (isNetworkOnlyRequest(request, url)) {
    return;
  }

  if (isNavigationRequest(request)) {
    event.respondWith(handleNavigationRequest(request));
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
