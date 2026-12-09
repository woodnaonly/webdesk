import { isIdbAssetUrl } from './urlSafety.ts';
import {
  type CacheRemoteWallpaperOptions,
  computeBufferHash,
  computeStringHash,
  getIdbObjectUrlPoolEpoch,
  ICON_STORE_NAME,
  idbGet,
  idbPut,
  openAssetsDb,
  type StoredIconRecord,
  type StoredWallpaperRecord,
  setTinyWallpaperPoster,
  touchStoredWallpaperRecord,
  WALLPAPER_STORE_NAME,
} from './wallpaperCache.ts';

const MAX_ICON_INLINE_BYTES = 6 * 1024; // 6KB threshold: <= 6KB inline DataURI, > 6KB IndexedDB
const MAX_CACHED_WALLPAPERS = 16;
const SMALL_WALLPAPER_WIDTH = 360;
const TINY_POSTER_WIDTH = 48;
const SAFE_RASTER_ICON_MIME_RE = /^image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon)$/i;
const SVG_MIME_RE = /svg/i;

let remoteWallpaperCacheSeq = 0;

function canWriteRemoteTinyPoster(
  callSeq: number,
  options?: CacheRemoteWallpaperOptions | (() => boolean),
): boolean {
  if (callSeq !== remoteWallpaperCacheSeq) {
    return false;
  }
  if (typeof options === 'function') {
    try {
      return Boolean(options());
    } catch {
      return false;
    }
  }
  if (options) {
    if (
      typeof options.seq === 'number' &&
      typeof options.getCurrentSeq === 'function' &&
      options.seq !== options.getCurrentSeq()
    ) {
      return false;
    }
    if (typeof options.shouldUpdateTinyPoster === 'function') {
      try {
        return Boolean(options.shouldUpdateTinyPoster());
      } catch {
        return false;
      }
    }
  }
  return true;
}

function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // ignore canvas cleanup errors
  }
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
  let smallCanvas: HTMLCanvasElement | null = null;
  let tinyCanvas: HTMLCanvasElement | null = null;

  try {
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
    smallCanvas = document.createElement('canvas');
    smallCanvas.width = smallW;
    smallCanvas.height = smallH;
    const smallCtx = smallCanvas.getContext('2d');
    if (!smallCtx) {
      throw new Error('2D canvas unavailable');
    }
    smallCtx.drawImage(fullCanvas, 0, 0, smallW, smallH);
    // Release full-resolution backing store as soon as small frame is drawn
    releaseCanvasMemory(fullCanvas);

    const smallBlob = await canvasToBlob(smallCanvas, mimeType, 0.82);

    // 48px tiny JPEG poster for 0ms synchronous localStorage boot paint
    const tinyScale = Math.min(1, TINY_POSTER_WIDTH / srcW);
    const tinyW = Math.max(1, Math.round(srcW * tinyScale));
    const tinyH = Math.max(1, Math.round(srcH * tinyScale));
    tinyCanvas = document.createElement('canvas');
    tinyCanvas.width = tinyW;
    tinyCanvas.height = tinyH;
    const tinyCtx = tinyCanvas.getContext('2d');
    if (!tinyCtx) {
      throw new Error('2D canvas unavailable');
    }
    tinyCtx.drawImage(smallCanvas, 0, 0, tinyW, tinyH);
    releaseCanvasMemory(smallCanvas);

    const tinyPoster = tinyCanvas.toDataURL('image/jpeg', 0.62);
    releaseCanvasMemory(tinyCanvas);

    return {
      fullBlob,
      smallBlob,
      tinyPoster,
      width: fullW,
      height: fullH,
      mimeType,
    };
  } finally {
    releaseCanvasMemory(fullCanvas);
    releaseCanvasMemory(smallCanvas);
    releaseCanvasMemory(tinyCanvas);
  }
}

/**
 * Save a locally selected wallpaper `File`/`Blob` into IndexedDB (`webdesk_assets_v1` -> `wallpapers`)
 * as dual-resolution Canvas blobs (`fullBlob` + `360px` `smallBlob`) plus `48px` `localStorage` tiny poster.
 * Returns internal asset handle `idb://wp-{hash}`.
 */
export async function saveLocalWallpaperToIdbImpl(file: File | Blob): Promise<string> {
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
export async function saveLocalIconToIdbImpl(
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

  const isSvgInput =
    SVG_MIME_RE.test(blob.type) ||
    (typeof File !== 'undefined' && blob instanceof File && /\.svg$/i.test(blob.name));
  const isSafeRasterInput = SAFE_RASTER_ICON_MIME_RE.test(blob.type) && !isSvgInput;

  // If SVG or unsupported raster type was passed as a File/Blob, rasterize through 128x128 Canvas first.
  // Malformed SVGs or unsupported formats that fail rasterization MUST throw and NEVER fall back to
  // storing `data:image/svg+xml` or raw SVG blobs.
  if (!isSafeRasterInput || blob.size > MAX_ICON_INLINE_BYTES * 4) {
    if (typeof document === 'undefined') {
      if (!isSafeRasterInput) {
        throw new Error('SVG 图标光栅化失败：当前环境不支持 Canvas 光栅化');
      }
    } else {
      const tempUrl = URL.createObjectURL(blob);
      let canvas: HTMLCanvasElement | null = null;
      try {
        const img = await decodeImageElementFromUrl(tempUrl, false);
        const maxSide = 128;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('2D canvas unavailable');
        }
        ctx.drawImage(img, 0, 0, w, h);
        let raster = await canvasToBlob(canvas, 'image/webp', 0.88);
        if (raster.type !== 'image/webp') {
          raster = await canvasToBlob(canvas, 'image/png');
        }
        blob = raster;
      } catch (err) {
        if (!isSafeRasterInput) {
          throw err instanceof Error
            ? new Error(`SVG/非法图标光栅化失败：${err.message}`)
            : new Error('SVG/非法图标光栅化失败，拒绝降级存储不安全格式');
        }
        // Keep already-validated safe raster blob if optional downscaling failed
      } finally {
        releaseCanvasMemory(canvas);
        URL.revokeObjectURL(tempUrl);
      }
    }
  }

  // Defense-in-depth: never persist or return `data:image/svg+xml` or any non-raster icon blob
  if (!SAFE_RASTER_ICON_MIME_RE.test(blob.type) || SVG_MIME_RE.test(blob.type)) {
    throw new Error('仅支持安全的位图图标格式（PNG/JPEG/GIF/WebP/ICO），拒绝保存未光栅化的 SVG');
  }

  if (blob.size <= MAX_ICON_INLINE_BYTES) {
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
 * Accepts an optional guard callback / sequence so slower older wallpapers never overwrite a newer `tinyPoster`.
 */
export async function cacheRemoteWallpaperFrameImpl(
  url: string,
  options?: CacheRemoteWallpaperOptions | (() => boolean),
): Promise<{ idbUrl: string; tinyPoster: string } | null> {
  if (typeof document === 'undefined' || !url || isIdbAssetUrl(url)) {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:')) {
    return null;
  }

  const callSeq = ++remoteWallpaperCacheSeq;
  const startEpoch = getIdbObjectUrlPoolEpoch();

  try {
    const urlHash = await computeStringHash(trimmed);
    const recordId = `wp-remote_${urlHash}`;
    const existing = await idbGet<StoredWallpaperRecord>(WALLPAPER_STORE_NAME, recordId);
    if (existing) {
      if (startEpoch === getIdbObjectUrlPoolEpoch()) {
        touchStoredWallpaperRecord(existing, startEpoch);
      }
      if (existing.tinyPoster && canWriteRemoteTinyPoster(callSeq, options)) {
        setTinyWallpaperPoster(existing.tinyPoster, trimmed);
      }
      return {
        idbUrl: `idb://${recordId}`,
        tinyPoster: existing.tinyPoster,
      };
    }

    const img = await decodeImageElementFromUrl(trimmed, true);
    const frames = await rasterizeDualWallpaperFrames(img);
    if (startEpoch !== getIdbObjectUrlPoolEpoch()) {
      return null;
    }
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
    if (canWriteRemoteTinyPoster(callSeq, options)) {
      setTinyWallpaperPoster(frames.tinyPoster, trimmed);
    }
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
