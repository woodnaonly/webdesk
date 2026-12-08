import React, { useEffect, useState } from 'react';
import { wallpaperApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { escapeCssUrl, sanitizeHttpUrl } from '@/utils/urlSafety';

const DEFAULT_FALLBACK_GRADIENT =
  'linear-gradient(135deg, #1d2671 0%, #c33764 55%, #f2994a 100%)';

const BING_ROTATE_DATE_KEY = 'webdesk_last_bing_rotate_date';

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

export const WallpaperLayer: React.FC = () => {
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);

  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const isImageMode =
    (wallpaper.type === 'image' || wallpaper.type === 'bing') &&
    Boolean(wallpaper.value) &&
    !isGradientOrColor(wallpaper.value);

  const rawResolvedUrl = isImageMode ? resolveAssetUrl(wallpaper.value) : '';
  const targetImageUrl = rawResolvedUrl ? sanitizeHttpUrl(rawResolvedUrl, true) || null : null;

  // Sync CSS variables directly so sliders update smoothly in real time
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--bg-filter', `${wallpaper.blur}px`);
    root.style.setProperty('--bg-mask', String(wallpaper.maskOpacity));
  }, [wallpaper.blur, wallpaper.maskOpacity]);

  // Preload image wallpaper so transitions never flash white or show broken images
  useEffect(() => {
    if (!targetImageUrl) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) {
        setFailedUrl(null);
        setLoadedUrl(targetImageUrl);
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
    };
  }, [targetImageUrl]);

  // Optional auto-rotate daily Bing wallpaper once per calendar day
  useEffect(() => {
    if (!wallpaper.autoRotateBing && wallpaper.type !== 'bing') return;
    const today = new Date().toISOString().slice(0, 10);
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

  // Only display external image once Image.onload has completed for the exact targetImageUrl
  const isImageReady =
    Boolean(targetImageUrl) &&
    loadedUrl === targetImageUrl &&
    failedUrl !== targetImageUrl;
  const safeCssImageUrl = isImageReady && targetImageUrl ? escapeCssUrl(targetImageUrl) : '';

  const baseStyle: React.CSSProperties = isImageMode
    ? {
        background: DEFAULT_FALLBACK_GRADIENT,
      }
    : {
        background: wallpaper.value || DEFAULT_FALLBACK_GRADIENT,
      };

  const hasBlur = wallpaper.blur > 0;

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none">
      {/* Static blurred wallpaper stage (GPU filter on background texture instead of full-viewport backdrop-filter) */}
      <div
        className="wallpaper-blur"
        style={{
          filter: hasBlur ? undefined : 'none',
          transform: hasBlur ? 'scale(1.04)' : 'scale(1)',
        }}
      >
        {/* Base solid / gradient / offline fallback backdrop */}
        <div
          className="absolute inset-0 transition-[background] duration-500 ease-out"
          style={baseStyle}
        />

        {/* Image wallpaper layer — rendered only after Image.onload succeeds */}
        {isImageMode && isImageReady && safeCssImageUrl && (
          <div
            className="absolute inset-0 bg-cover bg-center bg-no-repeat animate-[wd-fade-in_300ms_ease-out]"
            style={{
              backgroundImage: `url("${safeCssImageUrl}")`,
            }}
          />
        )}
      </div>

      {/* Lightweight dark mask overlay honoring --bg-mask */}
      <div className="wallpaper-mask" />
    </div>
  );
};
