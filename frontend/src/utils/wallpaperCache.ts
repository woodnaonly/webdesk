import { isIdbAssetUrl } from './urlSafety.ts';

export const ASSETS_IDB_NAME = 'webdesk_assets_v1';
export const ASSETS_IDB_VERSION = 1;
export const WALLPAPER_STORE_NAME = 'wallpapers';
export const ICON_STORE_NAME = 'icons';
export const TINY_POSTER_STORAGE_KEY = 'webdesk_wp_tiny_poster';

const MAX_ICON_INLINE_BYTES = 6 * 1024; // 6KB threshold: <= 6KB inline DataURI, > 6KB IndexedDB
const MAX_CACHED_WALLPAPERS = 16;
const SMALL_WALLPAPER_WIDTH = 360;
const TINY_POSTER_WIDTH = 48;
const OBJECT_URL_REVOKE_GRACE_MS = 1500;

export interface StoredWallpaperRecord {
  id: string;
  fullBlob: Blob;
  smallBlob: Blob;
  tinyPoster: string;
  mimeType: string;
  width: number;
  height: number;
  sourceUrl?: string;
  updatedAt: number;
}

export interface StoredIconRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  updatedAt: number;
}

interface PooledObjectUrlEntry {
  objectUrl: string;
  refCount: number;
  revokeTimer: ReturnType<typeof setTimeout> | null;
}

let dbOpenPromise: Promise<IDBDatabase | null> | null = null;
const objectUrlPool = new Map<string, PooledObjectUrlEntry>();
const pendingObjectUrlLoads = new Map<string, Promise<string>>();

function openAssetsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbOpenPromise) {
    return dbOpenPromise;
  }

  dbOpenPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(ASSETS_IDB_NAME, ASSETS_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(WALLPAPER_STORE_NAME)) {
          db.createObjectStore(WALLPAPER_STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(ICON_STORE_NAME)) {
          db.createObjectStore(ICON_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbOpenPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbOpenPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbOpenPromise = null;
        resolve(null);
      };
    } catch {
      dbOpenPromise = null;
      resolve(null);
    }
  });

  return dbOpenPromise;
}

function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  return openAssetsDb().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

function idbPut<T>(storeName: string, value: T): Promise<boolean> {
  return openAssetsDb().then((db) => {
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.put(value);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  });
}

async function pruneOldWallpapers(): Promise<void> {
  const db = await openAssetsDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_STORE_NAME, 'readwrite');
      const store = tx.objectStore(WALLPAPER_STORE_NAME);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const list = (allReq.result as StoredWallpaperRecord[] | undefined) ?? [];
        if (list.length > MAX_CACHED_WALLPAPERS) {
          const sorted = [...list].sort((a, b) => b.updatedAt - a.updatedAt);
          for (const stale of sorted.slice(MAX_CACHED_WALLPAPERS)) {
            // Only auto-evict remote cache frames; keep user local uploads unless way over cap
            if (stale.sourceUrl || sorted.indexOf(stale) >= MAX_CACHED_WALLPAPERS + 8) {
              store.delete(stale.id);
            }
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Deterministic pure-JS 64-bit hash fallback when `crypto.subtle` is unavailable (e.g. HTTP LAN).
 */
function fallbackHashBytes(bytes: Uint8Array): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i += 1) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  const lenHex = (bytes.length >>> 0).toString(16).padStart(6, '0');
  return `${p1}${p2}${lenHex}`;
}

async function computeBufferHash(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < 12; i += 1) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall back to deterministic JS hash
    }
  }
  return fallbackHashBytes(new Uint8Array(buffer));
}

async function computeStringHash(text: string): Promise<string> {
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text)
      : Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
  return computeBufferHash(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Canvas toBlob failed'));
        }
      },
      mimeType,
      quality,
    );
  });
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Invalid DataURI result'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

function decodeImageElementFromUrl(src: string, anonymousCors: boolean): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    if (anonymousCors) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve(img);
      } else {
        reject(new Error('Decoded image has zero dimensions'));
      }
    };
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = src;
  });
}

function getScreenTargetMaxSize(): { maxW: number; maxH: number } {
  if (typeof window === 'undefined') {
    return { maxW: 1920, maxH: 1080 };
  }
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const rawW = (window.screen?.width || window.innerWidth || 1920) * dpr;
  const rawH = (window.screen?.height || window.innerHeight || 1080) * dpr;
  return {
    maxW: Math.min(3840, Math.max(1280, Math.round(rawW))),
    maxH: Math.min(2160, Math.max(720, Math.round(rawH))),
  };
}

async function rasterizeDualWallpaperFrames(source: HTMLImageElement | ImageBitmap): Promise<{
  fullBlob: Blob;
  smallBlob: Blob;
  tinyPoster: string;
  width: number;
  height: number;
  mimeType: string;
}> {
  const srcW = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const srcH = 'naturalHeight' in source ? source.naturalHeight : source.height;

  const { maxW, maxH } = getScreenTargetMaxSize();
  const fullScale = Math.min(1, maxW / srcW, maxH / srcH);
  const fullW = Math.max(1, Math.round(srcW * fullScale));
  const fullH = Math.max(1, Math.round(srcH * fullScale));

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = fullW;
  fullCanvas.height = fullH;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) {
    throw new Error('2D canvas unavailable');
  }
  fullCtx.drawImage(source, 0, 0, fullW, fullH);

  let mimeType = 'image/webp';
  let fullBlob = await canvasToBlob(fullCanvas, 'image/webp', 0.88);
  if (fullBlob.type !== 'image/webp') {
    mimeType = 'image/jpeg';
    fullBlob = await canvasToBlob(fullCanvas, 'image/jpeg', 0.88);
  }

  // 360px small frame for high-blur (>= 15px) & fast thumbnail rendering
  const smallScale = Math.min(1, SMALL_WALLPAPER_WIDTH / srcW);
  const smallW = Math.max(1, Math.round(srcW * smallScale));
  const smallH = Math.max(1, Math.round(srcH * smallScale));
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = smallW;
  smallCanvas.height = smallH;
  const smallCtx = smallCanvas.getContext('2d');
  if (!smallCtx) {
    throw new Error('2D canvas unavailable');
  }
  smallCtx.drawImage(fullCanvas, 0, 0, smallW, smallH);
  const smallBlob = await canvasToBlob(smallCanvas, mimeType, 0.82);

  // 48px tiny JPEG poster for 0ms synchronous localStorage boot paint
  const tinyScale = Math.min(1, TINY_POSTER_WIDTH / srcW);
  const tinyW = Math.max(1, Math.round(srcW * tinyScale));
  const tinyH = Math.max(1, Math.round(srcH * tinyScale));
  const tinyCanvas = document.createElement('canvas');
  tinyCanvas.width = tinyW;
  tinyCanvas.height = tinyH;
  const tinyCtx = tinyCanvas.getContext('2d');
  if (!tinyCtx) {
    throw new Error('2D canvas unavailable');
  }
  tinyCtx.drawImage(smallCanvas, 0, 0, tinyW, tinyH);
  const tinyPoster = tinyCanvas.toDataURL('image/jpeg', 0.62);

  return {
    fullBlob,
    smallBlob,
    tinyPoster,
    width: fullW,
    height: fullH,
    mimeType,
  };
}

export interface TinyPosterCachePayload {
  url: string;
  poster: string;
}

/**
 * Read 0ms synchronous tiny wallpaper poster DataURI (`48px` JPEG) from `localStorage`.
 * When `expectedUrl` is provided, strictly validates that the cached poster belongs to
 * `expectedUrl` so switching accounts or resetting wallpaper never flashes the previous wallpaper.
 * Gracefully tolerates legacy plain `data:image/...` strings and malformed JSON without throwing.
 */
export function getTinyWallpaperPoster(expectedUrl?: string | null): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(TINY_POSTER_STORAGE_KEY);
    if (!val) return null;

    if (val.startsWith('{')) {
      const parsed = JSON.parse(val) as Partial<TinyPosterCachePayload>;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof parsed.poster !== 'string' ||
        !parsed.poster.startsWith('data:image/')
      ) {
        return null;
      }
      if (expectedUrl !== undefined) {
        const target = (expectedUrl ?? '').trim();
        if (!target || typeof parsed.url !== 'string' || parsed.url.trim() !== target) {
          return null;
        }
      }
      return parsed.poster;
    }

    if (val.startsWith('data:image/')) {
      // Legacy plain DataURI format has no source URL metadata:
      // allow legacy unparameterized reads, but suppress mismatched/scoped boot flashes when expectedUrl is checked.
      return expectedUrl === undefined ? val : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Update or clear the 0ms synchronous tiny wallpaper poster in `localStorage`.
 * Stores `{ url, poster }` JSON when `sourceUrl` is supplied for account & wallpaper URL isolation.
 */
export function setTinyWallpaperPoster(
  dataUri: string | null,
  sourceUrl?: string | null,
): void {
  if (typeof window === 'undefined') return;
  try {
    if (dataUri && dataUri.startsWith('data:image/')) {
      const normalizedSource = typeof sourceUrl === 'string' ? sourceUrl.trim() : '';
      const payload: TinyPosterCachePayload = {
        url: normalizedSource,
        poster: dataUri,
      };
      window.localStorage.setItem(TINY_POSTER_STORAGE_KEY, JSON.stringify(payload));
    } else {
      window.localStorage.removeItem(TINY_POSTER_STORAGE_KEY);
    }
  } catch {
    // Ignore localStorage quota errors
  }
}

/**
 * Save a locally selected wallpaper `File`/`Blob` into IndexedDB (`webdesk_assets_v1` -> `wallpapers`)
 * as dual-resolution Canvas blobs (`fullBlob` + `360px` `smallBlob`) plus `48px` `localStorage` tiny poster.
 * Returns internal asset handle `idb://wp-{hash}`.
 */
export async function saveLocalWallpaperToIdb(file: File | Blob): Promise<string> {
  const rawBuffer = await file.arrayBuffer();
  const hash = await computeBufferHash(rawBuffer);
  const recordId = `wp-${hash}`;
  const handle = `idb://${recordId}`;

  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await decodeImageElementFromUrl(tempUrl, false);
    const frames = await rasterizeDualWallpaperFrames(img);
    const record: StoredWallpaperRecord = {
      id: recordId,
      fullBlob: frames.fullBlob,
      smallBlob: frames.smallBlob,
      tinyPoster: frames.tinyPoster,
      mimeType: frames.mimeType,
      width: frames.width,
      height: frames.height,
      updatedAt: Date.now(),
    };
    const saved = await idbPut(WALLPAPER_STORE_NAME, record);
    if (!saved) {
      throw new Error('IndexedDB 存储本地壁纸失败');
    }
    setTinyWallpaperPoster(frames.tinyPoster, handle);
    void pruneOldWallpapers();
    return handle;
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

/**
 * Save a custom/rasterized icon (`Blob` or `HTMLCanvasElement`):
 * - `<= 6KB`: directly returns WebP/PNG Base64 DataURI (participates in lightweight cloud sync).
 * - `> 6KB`: stores in IndexedDB `icons` store and returns `idb://icon-{hash}`.
 */
export async function saveLocalIconToIdb(
  blobOrCanvas: Blob | HTMLCanvasElement,
): Promise<string> {
  let blob: Blob;
  if (typeof HTMLCanvasElement !== 'undefined' && blobOrCanvas instanceof HTMLCanvasElement) {
    let candidate = await canvasToBlob(blobOrCanvas, 'image/webp', 0.9);
    if (candidate.type !== 'image/webp') {
      candidate = await canvasToBlob(blobOrCanvas, 'image/png');
    }
    blob = candidate;
  } else {
    blob = blobOrCanvas as Blob;
  }

  // If SVG or unsupported raster type was passed as a File/Blob, rasterize through 128x128 Canvas first
  if (
    typeof document !== 'undefined' &&
    (!/^image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon)$/i.test(blob.type) ||
      blob.size > MAX_ICON_INLINE_BYTES * 4)
  ) {
    const tempUrl = URL.createObjectURL(blob);
    try {
      const img = await decodeImageElementFromUrl(tempUrl, false);
      const maxSide = 128;
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        let raster = await canvasToBlob(canvas, 'image/webp', 0.88);
        if (raster.type !== 'image/webp') {
          raster = await canvasToBlob(canvas, 'image/png');
        }
        blob = raster;
      }
    } catch {
      // Keep original blob if decode fails
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  if (
    blob.size <= MAX_ICON_INLINE_BYTES &&
    /^image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon)$/i.test(blob.type)
  ) {
    return blobToDataUri(blob);
  }

  const buffer = await blob.arrayBuffer();
  const hash = await computeBufferHash(buffer);
  const recordId = `icon-${hash}`;
  const saved = await idbPut<StoredIconRecord>(ICON_STORE_NAME, {
    id: recordId,
    blob,
    mimeType: blob.type || 'image/png',
    sizeBytes: blob.size,
    updatedAt: Date.now(),
  });

  if (!saved) {
    // Graceful fallback to DataURI if IndexedDB is disabled (e.g. strict private mode)
    return blobToDataUri(blob);
  }

  return `idb://${recordId}`;
}

/**
 * Asynchronously cache an already-configured remote wallpaper URL into IndexedDB dual-resolution
 * frames + `48px` tiny poster. Gracefully degrades (silent `null`) on cross-origin `SecurityError`.
 */
export async function cacheRemoteWallpaperFrame(
  url: string,
): Promise<{ idbUrl: string; tinyPoster: string } | null> {
  if (typeof document === 'undefined' || !url || isIdbAssetUrl(url)) {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:')) {
    return null;
  }

  try {
    const urlHash = await computeStringHash(trimmed);
    const recordId = `wp-remote_${urlHash}`;
    const existing = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
    if (existing) {
      if (existing.tinyPoster) {
        setTinyWallpaperPoster(existing.tinyPoster, trimmed);
      }
      return {
        idbUrl: `idb://${recordId}`,
        tinyPoster: existing.tinyPoster,
      };
    }

    const img = await decodeImageElementFromUrl(trimmed, true);
    const frames = await rasterizeDualWallpaperFrames(img);
    const record: StoredWallpaperRecord = {
      id: recordId,
      fullBlob: frames.fullBlob,
      smallBlob: frames.smallBlob,
      tinyPoster: frames.tinyPoster,
      mimeType: frames.mimeType,
      width: frames.width,
      height: frames.height,
      sourceUrl: trimmed,
      updatedAt: Date.now(),
    };
    await idbPut(WALLPAPER_STORE_NAME, record);
    setTinyWallpaperPoster(frames.tinyPoster, trimmed);
    void pruneOldWallpapers();

    return {
      idbUrl: `idb://${recordId}`,
      tinyPoster: frames.tinyPoster,
    };
  } catch {
    // Cross-origin canvas taint (SecurityError) or offline network -> silent fallback
    return null;
  }
}

/**
 * Look up a previously cached remote wallpaper's internal `idb://wp-remote_...` handle if available.
 */
export async function findCachedRemoteWallpaperHandle(url: string): Promise<string | null> {
  const trimmed = url.trim();
  if (!trimmed || isIdbAssetUrl(trimmed)) return isIdbAssetUrl(trimmed) ? trimmed : null;
  const urlHash = await computeStringHash(trimmed);
  const recordId = `wp-remote_${urlHash}`;
  const existing = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
  return existing ? `idb://${recordId}` : null;
}

/**
 * Retrieve raw `Blob` from IndexedDB for an `idb://wp-...` or `idb://icon-...` handle.
 */
export async function getIdbAssetBlob(
  idbUrl: string,
  preferSmall = false,
): Promise<Blob | null> {
  if (!isIdbAssetUrl(idbUrl)) return null;
  const recordId = idbUrl.trim().slice('idb://'.length);

  if (recordId.startsWith('wp-')) {
    const wp = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
    if (!wp) return null;
    if (wp.tinyPoster && !recordId.startsWith('wp-remote_')) {
      setTinyWallpaperPoster(wp.tinyPoster, idbUrl.trim());
    }
    return preferSmall && wp.smallBlob ? wp.smallBlob : wp.fullBlob;
  }

  if (recordId.startsWith('icon-')) {
    const icon = await idbGet<StoredIconRecord>(ICON_STORE_NAME, recordId);
    return icon?.blob ?? null;
  }

  return null;
}

function makePoolKey(idbUrl: string, preferSmall: boolean): string {
  const trimmed = idbUrl.trim();
  const isWp = trimmed.startsWith('idb://wp-');
  return isWp ? `${trimmed}::${preferSmall ? 'small' : 'full'}` : trimmed;
}

/**
 * Synchronously peek an already-resolved `blob:` ObjectURL from the in-memory ref-counted pool.
 */
export function peekPooledIdbObjectUrl(
  idbUrl: string,
  preferSmall = false,
): string | null {
  if (!isIdbAssetUrl(idbUrl)) return null;
  const entry = objectUrlPool.get(makePoolKey(idbUrl, preferSmall));
  return entry?.objectUrl ?? null;
}

/**
 * Acquire a reference-counted same-origin `blob:` ObjectURL for an `idb://` asset handle.
 * Pair with `releaseIdbObjectUrl(idbUrl, preferSmall)` on component unmount.
 */
export async function acquireIdbObjectUrl(
  idbUrl: string,
  preferSmall = false,
): Promise<string> {
  if (!isIdbAssetUrl(idbUrl)) return idbUrl;
  const poolKey = makePoolKey(idbUrl, preferSmall);

  const existing = objectUrlPool.get(poolKey);
  if (existing) {
    if (existing.revokeTimer !== null) {
      clearTimeout(existing.revokeTimer);
      existing.revokeTimer = null;
    }
    existing.refCount += 1;
    return existing.objectUrl;
  }

  let inFlight = pendingObjectUrlLoads.get(poolKey);
  if (!inFlight) {
    inFlight = (async () => {
      const blob = await getIdbAssetBlob(idbUrl, preferSmall);
      if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return '';
      }
      const objectUrl = URL.createObjectURL(blob);
      objectUrlPool.set(poolKey, {
        objectUrl,
        refCount: 0,
        revokeTimer: null,
      });
      return objectUrl;
    })().finally(() => {
      pendingObjectUrlLoads.delete(poolKey);
    });
    pendingObjectUrlLoads.set(poolKey, inFlight);
  }

  const resolvedUrl = await inFlight;
  if (!resolvedUrl) return '';

  const pooled = objectUrlPool.get(poolKey);
  if (pooled) {
    if (pooled.revokeTimer !== null) {
      clearTimeout(pooled.revokeTimer);
      pooled.revokeTimer = null;
    }
    pooled.refCount += 1;
    return pooled.objectUrl;
  }

  return resolvedUrl;
}

/**
 * Decrement reference count for an `idb://` asset handle and revoke its `blob:` ObjectURL
 * after a short grace window when `refCount` reaches 0 (React StrictMode safe).
 */
export function releaseIdbObjectUrl(idbUrl: string, preferSmall = false): void {
  if (!isIdbAssetUrl(idbUrl)) return;
  const poolKey = makePoolKey(idbUrl, preferSmall);
  const entry = objectUrlPool.get(poolKey);
  if (!entry) return;

  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0 && entry.revokeTimer === null) {
    entry.revokeTimer = setTimeout(() => {
      const latest = objectUrlPool.get(poolKey);
      if (latest && latest.refCount <= 0) {
        objectUrlPool.delete(poolKey);
        try {
          URL.revokeObjectURL(latest.objectUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    }, OBJECT_URL_REVOKE_GRACE_MS);
  }
}
