import type React from 'react';
import { useEffect, useState } from 'react';
import { wallpaperApi } from '@/api/endpoints';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useDesktopStore } from '@/store/useDesktopStore';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { applyWallpaperCssTokens } from '@/utils/themeTokens';
import { escapeCssUrl, isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  cacheRemoteWallpaperFrame,
  findCachedRemoteWallpaperHandle,
  getTinyWallpaperPoster,
} from '@/utils/wallpaperCache';

const DEFAULT_FALLBACK_GRADIENT =
  'linear-gradient(135deg, #1d2671 0%, #c33764 55%, #f2994a 100%)';

const BING_ROTATE_DATE_KEY = 'webdesk_last_bing_rotate_date';
const HIGH_BLUR_SMALL_TEXTURE_THRESHOLD = 15;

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
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  // Refresh tiny poster whenever wallpaper value or mode changes (e.g. account switch, reset, or new upload)
  useEffect(() => {
    setTinyPoster(
      isImageMode && rawResolvedUrl ? getTinyWallpaperPoster(rawResolvedUrl) : null,
    );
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
  const candidateUrl = directIsIdb
    ? resolvedIdbBlobUrl
    : resolvedIdbBlobUrl || rawResolvedUrl;

  const targetImageUrl =
    isImageMode && candidateUrl ? sanitizeHttpUrl(candidateUrl, true) || null : null;

  // Sync CSS variables directly so sliders update smoothly in real time
  useEffect(() => {
    applyWallpaperCssTokens({
      blur: wallpaper.blur,
      maskOpacity: wallpaper.maskOpacity,
    });
  }, [wallpaper.blur, wallpaper.maskOpacity]);

  // Preload image wallpaper & asynchronously cache remote frame into IndexedDB dual-res store
  useEffect(() => {
    if (!targetImageUrl) return;

    // Same-origin blob URLs from IndexedDB are already decoded in local memory; still verify via Image() for seamless swap
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setFailedUrl(null);
      setLoadedUrl(targetImageUrl);

      // Asynchronously cache remote wallpaper frame (full + 360px small + 48px 0ms poster)
      if (
        rawResolvedUrl &&
        !directIsIdb &&
        !targetImageUrl.startsWith('blob:') &&
        !targetImageUrl.startsWith('data:')
      ) {
        void cacheRemoteWallpaperFrame(rawResolvedUrl).then((cached) => {
          if (cancelled || !cached) return;
          if (cached.tinyPoster) {
            setTinyPoster(cached.tinyPoster);
          }
          setCachedRemoteHandle((prev) =>
            prev?.idbHandle === cached.idbUrl
              ? prev
              : { sourceUrl: rawResolvedUrl, idbHandle: cached.idbUrl },
          );
        });
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setFailedUrl(targetImageUrl);
      }
    };
    img.src = targetImageUrl;

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      img.src = '';
    };
  }, [directIsIdb, rawResolvedUrl, targetImageUrl]);

  // Optional auto-rotate daily Bing wallpaper once per calendar day
  useEffect(() => {
    if (!wallpaper.autoRotateBing && wallpaper.type !== 'bing') return;
    const today = formatLocalCalendarDate();
    const lastRotated = window.localStorage.getItem(BING_ROTATE_DATE_KEY);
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
        window.localStorage.setItem(BING_ROTATE_DATE_KEY, today);
      })
      .catch(() => {
        // Offline or proxy unreachable: gracefully keep existing wallpaper
      });

    return () => {
      cancelled = true;
    };
  }, [wallpaper.autoRotateBing, wallpaper.type, wallpaper.value, setWallpaper]);

  const isImageReady =
    Boolean(targetImageUrl) &&
    loadedUrl === targetImageUrl &&
    failedUrl !== targetImageUrl;
  const safeCssImageUrl = isImageReady && targetImageUrl ? escapeCssUrl(targetImageUrl) : '';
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
      <div
        className="wallpaper-blur"
        data-has-blur={hasBlur ? '1' : '0'}
      >
        {/* Base solid / gradient / 0ms tiny poster backdrop */}
        <div
          className="absolute inset-0 transition-[background] duration-500 ease-out"
          style={baseStyle}
        />

        {/* High-res (or 360px small-res when blur >= 15) wallpaper layer */}
        {isImageMode && isImageReady && safeCssImageUrl && (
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
