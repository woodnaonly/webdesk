import React, { useEffect, useState } from 'react';
import { wallpaperApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import { resolveAssetUrl } from '@/utils/extensionBridge';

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

  const targetImageUrl = isImageMode ? resolveAssetUrl(wallpaper.value) : null;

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

  const activeImageUrl =
    targetImageUrl && failedUrl !== targetImageUrl
      ? loadedUrl === targetImageUrl
        ? targetImageUrl
        : loadedUrl ?? targetImageUrl
      : null;

  const baseStyle: React.CSSProperties = isImageMode
    ? {
        background: DEFAULT_FALLBACK_GRADIENT,
      }
    : {
        background: wallpaper.value || DEFAULT_FALLBACK_GRADIENT,
      };

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none">
      {/* Base solid / gradient / fallback backdrop */}
      <div
        className="absolute inset-0 transition-[background] duration-500 ease-out"
        style={baseStyle}
      />

      {/* Image wallpaper layer with smooth crossfade */}
      {isImageMode && activeImageUrl && (
        <div
          className="absolute inset-0 bg-cover bg-center bg-no-repeat transition-[background-image,opacity] duration-500 ease-out"
          style={{
            backgroundImage: `url("${activeImageUrl.replace(/"/g, '\\"')}")`,
            opacity: failedUrl === targetImageUrl ? 0 : 1,
            transform: wallpaper.blur > 0 ? 'scale(1.03)' : 'scale(1)',
          }}
        />
      )}

      {/* Live Gaussian blur & dark mask overlay honoring --bg-filter and --bg-mask */}
      <div
        className="wallpaper-blur"
        style={{
          background: 'transparent',
          zIndex: 0,
        }}
      />
    </div>
  );
};
