import { IDB_ASSETS_DB_NAME, WEB_STORAGE_KEYS } from '@webdesk/shared';
import { isIdbAssetUrl } from './urlSafety.ts';

export const ASSETS_IDB_NAME = IDB_ASSETS_DB_NAME;
export const ASSETS_IDB_VERSION = 1;
export const WALLPAPER_STORE_NAME = 'wallpapers';
export const ICON_STORE_NAME = 'icons';
export const TINY_POSTER_STORAGE_KEY = WEB_STORAGE_KEYS.WP_TINY_POSTER;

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

export interface GetIdbAssetBlobOptions {
  /**
   * When `true`, synchronizes the wallpaper record's `48px` tiny poster to `localStorage`
   * for 0ms next-boot painting. Defaults to `false` so browsing wallpaper thumbnails in
   * modals never overwrites the active desktop wallpaper's global tiny poster.
   */
  updateTinyPoster?: boolean;
}

export interface CacheRemoteWallpaperOptions {
  /**
   * Optional predicate checked right before persisting `tinyPoster` to `localStorage`.
   * Return `false` if the user has already switched away to a newer wallpaper.
   */
  shouldUpdateTinyPoster?: () => boolean;
  /** Optional monotonic sequence number paired with `getCurrentSeq` to guard against stale overwrites. */
  seq?: number;
  getCurrentSeq?: () => number;
}

interface PooledObjectUrlEntry {
  objectUrl: string;
  refCount: number;
  revokeTimer: ReturnType<typeof setTimeout> | null;
  epoch: number;
  tinyPoster?: string;
  tinyPosterSourceUrl?: string;
}

let dbOpenPromise: Promise<IDBDatabase | null> | null = null;
let poolEpoch = 0;
const objectUrlPool = new Map<string, PooledObjectUrlEntry>();
const pendingObjectUrlLoads = new Map<string, Promise<string>>();

export function getIdbObjectUrlPoolEpoch(): number {
  return poolEpoch;
}

/**
 * Refresh a wallpaper record's `updatedAt` timestamp in IndexedDB to protect active/recently-read
 * wallpapers from LRU eviction in `pruneOldWallpapers()`, guarded by `poolEpoch` so a read
 * racing with `clearAllIdbAssets()` never resurrects deleted records.
 */
export function touchStoredWallpaperRecord(
  record: StoredWallpaperRecord,
  expectedEpoch: number = poolEpoch,
): void {
  if (expectedEpoch !== poolEpoch) return;
  const now = Date.now();
  const nextUpdatedAt = now > record.updatedAt ? now : record.updatedAt + 1;
  void openAssetsDb()
    .then((db) => {
      if (!db || expectedEpoch !== poolEpoch) return;
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(WALLPAPER_STORE_NAME, 'readwrite');
          const store = tx.objectStore(WALLPAPER_STORE_NAME);
          store.put({
            ...record,
            updatedAt: nextUpdatedAt,
          } satisfies StoredWallpaperRecord);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    })
    .catch(() => {});
}

export function openAssetsDb(): Promise<IDBDatabase | null> {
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

export function idbGet<T>(storeName: string, key: string): Promise<T | null> {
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

export function idbPut<T>(storeName: string, value: T): Promise<boolean> {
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

export async function computeBufferHash(buffer: ArrayBuffer): Promise<string> {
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

export async function computeStringHash(text: string): Promise<string> {
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text)
      : Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
  return computeBufferHash(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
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
export function setTinyWallpaperPoster(dataUri: string | null, sourceUrl?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (dataUri?.startsWith('data:image/')) {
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
 * On-demand lazy wrapper delegating Canvas compression & IDB writes to `wallpaperCacheWriter.ts`
 * so the cold-boot chunk never bundles rasterization/upload code.
 */
export async function saveLocalWallpaperToIdb(file: File | Blob): Promise<string> {
  const { saveLocalWallpaperToIdbImpl } = await import('./wallpaperCacheWriter.ts');
  return saveLocalWallpaperToIdbImpl(file);
}

export async function saveLocalIconToIdb(blobOrCanvas: Blob | HTMLCanvasElement): Promise<string> {
  const { saveLocalIconToIdbImpl } = await import('./wallpaperCacheWriter.ts');
  return saveLocalIconToIdbImpl(blobOrCanvas);
}

export async function cacheRemoteWallpaperFrame(
  url: string,
  options?: CacheRemoteWallpaperOptions | (() => boolean),
): Promise<{ idbUrl: string; tinyPoster: string } | null> {
  const { cacheRemoteWallpaperFrameImpl } = await import('./wallpaperCacheWriter.ts');
  return cacheRemoteWallpaperFrameImpl(url, options);
}

/**
 * Look up a previously cached remote wallpaper's internal `idb://wp-remote_...` handle if available.
 */
export async function findCachedRemoteWallpaperHandle(url: string): Promise<string | null> {
  const trimmed = url.trim();
  if (!trimmed || isIdbAssetUrl(trimmed)) return isIdbAssetUrl(trimmed) ? trimmed : null;
  const readEpoch = poolEpoch;
  const urlHash = await computeStringHash(trimmed);
  const recordId = `wp-remote_${urlHash}`;
  const existing = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
  if (existing && readEpoch === poolEpoch) {
    touchStoredWallpaperRecord(existing, readEpoch);
  }
  return existing ? `idb://${recordId}` : null;
}

/**
 * Remove unreferenced `idb://icon-*` records from IndexedDB `icons` store to reclaim storage.
 */
export async function pruneOrphanIdbIcons(referencedHandles: Iterable<string>): Promise<number> {
  const db = await openAssetsDb();
  if (!db) return 0;

  const referencedIds = new Set<string>();
  for (const raw of referencedHandles) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.startsWith('idb://icon-')) {
      referencedIds.add(trimmed.slice('idb://'.length));
    } else if (trimmed.startsWith('icon-')) {
      referencedIds.add(trimmed);
    }
  }

  return new Promise<number>((resolve) => {
    let deletedCount = 0;
    try {
      const tx = db.transaction(ICON_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ICON_STORE_NAME);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keys = (keysReq.result as IDBValidKey[] | undefined) ?? [];
        for (const key of keys) {
          if (typeof key === 'string' && !referencedIds.has(key)) {
            store.delete(key);
            deletedCount += 1;
          }
        }
      };
      tx.oncomplete = () => resolve(deletedCount);
      tx.onerror = () => resolve(deletedCount);
      tx.onabort = () => resolve(deletedCount);
    } catch {
      resolve(0);
    }
  });
}

/**
 * Revoke all pooled ObjectURLs, close the cached IndexedDB connection, clear tiny poster cache,
 * and delete the `webdesk_assets_v1` IndexedDB database (used for privacy cleanup & emergency recovery).
 */
export async function clearAllIdbAssets(): Promise<void> {
  poolEpoch += 1;
  for (const entry of objectUrlPool.values()) {
    if (entry.revokeTimer !== null) {
      clearTimeout(entry.revokeTimer);
      entry.revokeTimer = null;
    }
    try {
      URL.revokeObjectURL(entry.objectUrl);
    } catch {
      // ignore revoke errors
    }
  }
  objectUrlPool.clear();
  pendingObjectUrlLoads.clear();
  setTinyWallpaperPoster(null);

  if (dbOpenPromise) {
    const openPromise = dbOpenPromise;
    dbOpenPromise = null;
    try {
      const db = await openPromise;
      db?.close();
    } catch {
      // ignore close errors
    }
  }

  if (typeof indexedDB === 'undefined' || typeof indexedDB.deleteDatabase !== 'function') {
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(ASSETS_IDB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

function resolveWallpaperPosterSourceUrl(
  recordId: string,
  idbUrl: string,
  wp: StoredWallpaperRecord,
): string {
  if (recordId.startsWith('wp-remote_')) {
    return typeof wp.sourceUrl === 'string' ? wp.sourceUrl.trim() : '';
  }
  return idbUrl.trim();
}

/**
 * Retrieve raw `Blob` from IndexedDB for an `idb://wp-...` or `idb://icon-...` handle.
 * Pass `{ updateTinyPoster: true }` ONLY from the active desktop wallpaper layer so thumbnail
 * previews in modals never clobber the global boot `tinyPoster`.
 */
export async function getIdbAssetBlob(
  idbUrl: string,
  preferSmall = false,
  options?: GetIdbAssetBlobOptions,
): Promise<Blob | null> {
  if (!isIdbAssetUrl(idbUrl)) return null;
  const trimmed = idbUrl.trim();
  const recordId = trimmed.slice('idb://'.length);
  const readEpoch = poolEpoch;
  const shouldUpdateTinyPoster = options?.updateTinyPoster === true;

  if (recordId.startsWith('wp-')) {
    const wp = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
    if (!wp || readEpoch !== poolEpoch) return null;
    touchStoredWallpaperRecord(wp, readEpoch);
    if (shouldUpdateTinyPoster && wp.tinyPoster) {
      const sourceUrl = resolveWallpaperPosterSourceUrl(recordId, trimmed, wp);
      if (sourceUrl) {
        setTinyWallpaperPoster(wp.tinyPoster, sourceUrl);
      }
    }
    return preferSmall && wp.smallBlob ? wp.smallBlob : wp.fullBlob;
  }

  if (recordId.startsWith('icon-')) {
    const icon = await idbGet<StoredIconRecord>(ICON_STORE_NAME, recordId);
    if (readEpoch !== poolEpoch) return null;
    return icon?.blob ?? null;
  }

  return null;
}

function makePoolKey(idbUrl: string, preferSmall: boolean): string {
  const trimmed = idbUrl.trim();
  const isWp = trimmed.startsWith('idb://wp-');
  return isWp ? `${trimmed}::${preferSmall ? 'small' : 'full'}` : trimmed;
}

function syncTinyPosterForPooledWallpaper(idbUrl: string, expectedEpoch: number): void {
  const trimmed = idbUrl.trim();
  if (!trimmed.startsWith('idb://wp-')) return;
  const recordId = trimmed.slice('idb://'.length);
  void idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId)
    .then((wp) => {
      if (!wp || expectedEpoch !== poolEpoch) return;
      touchStoredWallpaperRecord(wp, expectedEpoch);
      if (wp.tinyPoster) {
        const sourceUrl = resolveWallpaperPosterSourceUrl(recordId, trimmed, wp);
        if (sourceUrl) {
          setTinyWallpaperPoster(wp.tinyPoster, sourceUrl);
        }
      }
    })
    .catch(() => {});
}

/**
 * Synchronously peek an already-resolved `blob:` ObjectURL from the in-memory ref-counted pool.
 */
export function peekPooledIdbObjectUrl(idbUrl: string, preferSmall = false): string | null {
  if (!isIdbAssetUrl(idbUrl)) return null;
  const entry = objectUrlPool.get(makePoolKey(idbUrl, preferSmall));
  return entry && entry.epoch === poolEpoch ? entry.objectUrl : null;
}

/**
 * Acquire a reference-counted same-origin `blob:` ObjectURL for an `idb://` asset handle.
 * Pair with `releaseIdbObjectUrl(idbUrl, preferSmall)` on component unmount.
 * Uses monotonic `poolEpoch` so calls racing with `clearAllIdbAssets()` never return revoked URLs.
 */
export async function acquireIdbObjectUrl(
  idbUrl: string,
  preferSmall = false,
  options?: GetIdbAssetBlobOptions,
): Promise<string> {
  if (!isIdbAssetUrl(idbUrl)) return idbUrl;
  const trimmed = idbUrl.trim();
  const poolKey = makePoolKey(trimmed, preferSmall);
  const loadEpoch = poolEpoch;
  const shouldUpdateTinyPoster = options?.updateTinyPoster === true;

  const existing = objectUrlPool.get(poolKey);
  if (existing && existing.epoch === loadEpoch) {
    if (existing.revokeTimer !== null) {
      clearTimeout(existing.revokeTimer);
      existing.revokeTimer = null;
    }
    existing.refCount += 1;
    if (shouldUpdateTinyPoster) {
      if (existing.tinyPoster && existing.tinyPosterSourceUrl) {
        setTinyWallpaperPoster(existing.tinyPoster, existing.tinyPosterSourceUrl);
      } else {
        syncTinyPosterForPooledWallpaper(trimmed, loadEpoch);
      }
    }
    return existing.objectUrl;
  }

  let inFlight = pendingObjectUrlLoads.get(poolKey);
  const reusedInFlight = Boolean(inFlight);
  if (!inFlight) {
    const loadPromise = (async () => {
      const blob = await getIdbAssetBlob(trimmed, preferSmall, options);
      if (loadEpoch !== poolEpoch) {
        return '';
      }
      if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return '';
      }
      const objectUrl = URL.createObjectURL(blob);
      if (loadEpoch !== poolEpoch) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors
        }
        return '';
      }
      objectUrlPool.set(poolKey, {
        objectUrl,
        refCount: 0,
        revokeTimer: null,
        epoch: loadEpoch,
      });
      return objectUrl;
    })().finally(() => {
      if (pendingObjectUrlLoads.get(poolKey) === loadPromise) {
        pendingObjectUrlLoads.delete(poolKey);
      }
    });
    inFlight = loadPromise;
    pendingObjectUrlLoads.set(poolKey, loadPromise);
  }

  const resolvedUrl = await inFlight;
  if (!resolvedUrl || loadEpoch !== poolEpoch) {
    return '';
  }

  const pooled = objectUrlPool.get(poolKey);
  if (!pooled || pooled.epoch !== loadEpoch) {
    return '';
  }

  if (pooled.revokeTimer !== null) {
    clearTimeout(pooled.revokeTimer);
    pooled.revokeTimer = null;
  }
  pooled.refCount += 1;

  if (shouldUpdateTinyPoster && reusedInFlight) {
    syncTinyPosterForPooledWallpaper(trimmed, loadEpoch);
  }

  return pooled.objectUrl;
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

  const entryEpoch = entry.epoch;
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0 && entry.revokeTimer === null) {
    entry.revokeTimer = setTimeout(() => {
      const latest = objectUrlPool.get(poolKey);
      if (latest && latest.epoch === entryEpoch && latest.refCount <= 0) {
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
