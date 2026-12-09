import type React from 'react';
import { useEffect, useState } from 'react';
import { wallpaperApi } from '@/api/endpoints';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useDesktopStore } from '@/store/useDesktopStore';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { escapeCssUrl, isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  cacheRemoteWallpaperFrame,
  findCachedRemoteWallpaperHandle,
  getTinyWallpaperPoster,
} from '@/utils/wallpaperCache';

const DEFAULT_FALLBACK_GRADIENT = 'linear-gradient(135deg, #1d2671 0%, #c33764 55%, #f2994a 100%)';

const BING_ROTATE_DATE_KEY = 'webdesk_last_bing_rotate_date';
const HIGH_BLUR_SMALL_TEXTURE_THRESHOLD = 15;
const IDLE_CACHE_TIMEOUT_MS = 4000;
const IDLE_CACHE_FALLBACK_DELAY_MS = 1500;

/**
 * Known third-party wallpaper CDNs that reliably serve `Access-Control-Allow-Origin: *`
 * for anonymous CORS canvas rasterization. Arbitrary cross-origin hosts (e.g. Bing CDN)
 * reject CORS canvas reads and would otherwise wastefully re-download 4K images.
 */
const CORS_FRIENDLY_WALLPAPER_HOSTS = new Set([
  'images.unsplash.com',
  'images.pexels.com',
  'picsum.photos',
]);

const failedCorsCacheOrigins = new Set<string>();

function isGradientOrColor(val: string): boolean {
  const trimmed = val.trim().toLowerCase();
  return (
    trimmed.startsWith('linear-gradient') ||
    trimmed.startsWith('radial-gradient') ||
    trimmed.startsWith('conic-gradient') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('rgb') ||
    trimmed.startsWith('hsl')
  );
}

function formatLocalCalendarDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function readLocalStorageSafe(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocalStorageSafe(key: string, value: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether a remote wallpaper URL should be queued for idle IndexedDB dual-resolution caching.
 * Allows same-origin URLs and known CORS-friendly hosts; skips non-CORS image hosts & previously
 * failed origins so we never trigger redundant 4K downloads or CORS console noise.
 */
export function shouldAttemptRemoteWallpaperCache(
  url: string,
  currentOrigin?: string,
  failedOrigins: ReadonlySet<string> = failedCorsCacheOrigins,
): boolean {
  const trimmed = url.trim();
  if (
    !trimmed ||
    isIdbAssetUrl(trimmed) ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:')
  ) {
    return false;
  }

  const baseOrigin =
    currentOrigin ??
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');

  // Relative same-origin paths (e.g. /uploads/..., /api/...) are always safe for canvas readback
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = baseOrigin ? new URL(trimmed, baseOrigin) : new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (baseOrigin && parsed.origin === baseOrigin) {
    return true;
  }

  if (failedOrigins.has(parsed.origin)) {
    return false;
  }

  return CORS_FRIENDLY_WALLPAPER_HOSTS.has(parsed.hostname.toLowerCase());
}

function scheduleIdleTask(task: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(task, { timeout: IDLE_CACHE_TIMEOUT_MS });
    return () => {
      if (typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(id);
      }
    };
  }
  const timerId = window.setTimeout(task, IDLE_CACHE_FALLBACK_DELAY_MS);
  return () => window.clearTimeout(timerId);
}

interface DisplayedWallpaperState {
  sourceUrl: string;
  imageUrl: string;
}

export const WallpaperLayer: React.FC = () => {
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);

  const isImageMode =
    (wallpaper.type === 'image' || wallpaper.type === 'bing') &&
    Boolean(wallpaper.value) &&
    !isGradientOrColor(wallpaper.value);

  const preferSmallTexture = wallpaper.blur >= HIGH_BLUR_SMALL_TEXTURE_THRESHOLD;

  const rawResolvedUrl = isImageMode ? resolveAssetUrl(wallpaper.value) : '';
  const directIsIdb = isIdbAssetUrl(rawResolvedUrl);

  // 0ms synchronous URL-scoped tiny poster from localStorage to eliminate cold-boot flash
  // while strictly preventing cross-account / post-reset stale wallpaper bleed
  const [tinyPoster, setTinyPoster] = useState<string | null>(() =>
    isImageMode && rawResolvedUrl ? getTinyWallpaperPoster(rawResolvedUrl) : null,
  );
  const [cachedRemoteHandle, setCachedRemoteHandle] = useState<{
    sourceUrl: string;
    idbHandle: string;
  } | null>(null);
  // Keep previously loaded image mounted until the next candidate finishes onload,
  // eliminating the https -> blob swap flicker completely.
  const [displayedImage, setDisplayedImage] = useState<DisplayedWallpaperState | null>(null);

  // Refresh tiny poster whenever wallpaper value or mode changes (e.g. account switch, reset, or new upload)
  useEffect(() => {
    setTinyPoster(isImageMode && rawResolvedUrl ? getTinyWallpaperPoster(rawResolvedUrl) : null);
    if (!isImageMode) {
      setDisplayedImage(null);
    }
  }, [isImageMode, rawResolvedUrl]);

  // Look up existing IndexedDB dual-resolution cache for remote wallpapers
  useEffect(() => {
    if (!isImageMode || !rawResolvedUrl || directIsIdb) {
      setCachedRemoteHandle(null);
      return;
    }

    let cancelled = false;
    void findCachedRemoteWallpaperHandle(rawResolvedUrl).then((handle) => {
      if (cancelled) return;
      if (handle) {
        setCachedRemoteHandle({ sourceUrl: rawResolvedUrl, idbHandle: handle });
      } else {
        setCachedRemoteHandle(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [directIsIdb, isImageMode, rawResolvedUrl]);

  const activeIdbHandle = directIsIdb
    ? rawResolvedUrl
    : cachedRemoteHandle?.sourceUrl === rawResolvedUrl
      ? cachedRemoteHandle.idbHandle
      : '';

  const resolvedIdbBlobUrl = useIdbAssetUrl(activeIdbHandle, preferSmallTexture);

  // Prefer resolved IndexedDB blob URL (supports dual-res smallBlob when blur >= 15); otherwise fall back to sanitized remote URL
  const candidateUrl = directIsIdb ? resolvedIdbBlobUrl : resolvedIdbBlobUrl || rawResolvedUrl;

  const targetImageUrl =
    isImageMode && candidateUrl ? sanitizeHttpUrl(candidateUrl, true) || null : null;

  // Preload image wallpaper & swap displayedImageUrl only after onload succeeds;
  // defer remote IDB caching to browser idle time and skip non-CORS image hosts.
  useEffect(() => {
    if (!targetImageUrl) return;

    let cancelled = false;
    let cancelIdleCache: (() => void) | null = null;
    const img = new Image();

    img.onload = () => {
      if (cancelled) return;
      setDisplayedImage((prev) =>
        prev?.sourceUrl === rawResolvedUrl && prev.imageUrl === targetImageUrl
          ? prev
          : { sourceUrl: rawResolvedUrl, imageUrl: targetImageUrl },
      );

      // Defer remote dual-resolution caching until idle, and skip non-CORS hosts
      if (
        rawResolvedUrl &&
        !directIsIdb &&
        !targetImageUrl.startsWith('blob:') &&
        !targetImageUrl.startsWith('data:') &&
        shouldAttemptRemoteWallpaperCache(rawResolvedUrl)
      ) {
        cancelIdleCache = scheduleIdleTask(() => {
          if (cancelled) return;
          void cacheRemoteWallpaperFrame(rawResolvedUrl).then((cached) => {
            if (cancelled) return;
            if (!cached) {
              try {
                const origin = new URL(
                  rawResolvedUrl,
                  typeof window !== 'undefined' ? window.location.origin : undefined,
                ).origin;
                if (typeof window === 'undefined' || origin !== window.location.origin) {
                  failedCorsCacheOrigins.add(origin);
                }
              } catch {
                // Ignore URL parse error
              }
              return;
            }
            if (cached.tinyPoster) {
              setTinyPoster(cached.tinyPoster);
            }
            setCachedRemoteHandle((prev) =>
              prev?.idbHandle === cached.idbUrl
                ? prev
                : { sourceUrl: rawResolvedUrl, idbHandle: cached.idbUrl },
            );
          });
        });
      }
    };

    img.onerror = () => {
      if (cancelled) return;
      // Clear stale image from a previous wallpaper on failure, but preserve an already-loaded
      // fallback URL for the exact same wallpaper (e.g. if a transient blob decode fails).
      setDisplayedImage((prev) => (prev?.sourceUrl === rawResolvedUrl ? prev : null));
    };

    img.src = targetImageUrl;

    return () => {
      cancelled = true;
      cancelIdleCache?.();
      img.onload = null;
      img.onerror = null;
      img.src = '';
    };
  }, [directIsIdb, rawResolvedUrl, targetImageUrl]);

  // Optional auto-rotate daily Bing wallpaper once per calendar day
  useEffect(() => {
    if (!wallpaper.autoRotateBing && wallpaper.type !== 'bing') return;
    const today = formatLocalCalendarDate();
    const lastRotated = readLocalStorageSafe(BING_ROTATE_DATE_KEY);
    if (wallpaper.type !== 'bing' && lastRotated === today) return;
    if (wallpaper.type === 'bing' && wallpaper.value && lastRotated === today) return;

    let cancelled = false;
    wallpaperApi
      .getList('bing')
      .then((res) => {
        if (cancelled || !res.items.length) return;
        const latest = res.items[0];
        if (latest?.url && latest.url !== wallpaper.value) {
          setWallpaper({
            type: 'bing',
            value: latest.url,
            thumbnail: latest.thumbnail ?? latest.url,
          });
        }
        writeLocalStorageSafe(BING_ROTATE_DATE_KEY, today);
      })
      .catch(() => {
        // Offline or proxy unreachable: gracefully keep existing wallpaper
      });

    return () => {
      cancelled = true;
    };
  }, [wallpaper.autoRotateBing, wallpaper.type, wallpaper.value, setWallpaper]);

  const displayedImageUrl = isImageMode ? (displayedImage?.imageUrl ?? null) : null;
  const safeCssImageUrl = displayedImageUrl ? escapeCssUrl(displayedImageUrl) : '';
  const safeTinyPosterCssUrl = isImageMode && tinyPoster ? escapeCssUrl(tinyPoster) : '';

  const baseStyle: React.CSSProperties = isImageMode
    ? safeTinyPosterCssUrl
      ? {
          backgroundImage: `url("${safeTinyPosterCssUrl}")`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }
      : {
          background: DEFAULT_FALLBACK_GRADIENT,
        }
    : {
        background:
          wallpaper.value && isSafeColorOrGradient(wallpaper.value)
            ? wallpaper.value
            : DEFAULT_FALLBACK_GRADIENT,
      };

  const hasBlur = wallpaper.blur > 0;

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none">
      {/* Static blurred wallpaper stage — filter & scale are composed purely via CSS variables in index.css */}
      <div className="wallpaper-blur" data-has-blur={hasBlur ? '1' : '0'}>
        {/* Base solid / gradient / 0ms tiny poster backdrop */}
        <div
          className="absolute inset-0 transition-[background] duration-500 ease-out"
          style={baseStyle}
        />

        {/* High-res (or 360px small-res when blur >= 15) wallpaper layer */}
        {isImageMode && safeCssImageUrl && (
          <div
            className="absolute inset-0 animate-[wd-fade-in_260ms_ease-out] bg-cover bg-center bg-no-repeat"
            style={{
              backgroundImage: `url("${safeCssImageUrl}")`,
            }}
          />
        )}
      </div>

      {/* Lightweight dark mask overlay honoring --bg-mask + search-focus depth darkening */}
      <div className="wallpaper-mask" />
    </div>
  );
};
