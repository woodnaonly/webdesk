import type React from 'react';
import { memo, useEffect } from 'react';
import { fetchSharedWeather } from '@/components/widgets/weatherCache';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { ThemeMode } from '@/types';
import { applyCustomCssToDom } from '@/utils/cssSafety';
import { applyCustomFont } from '@/utils/fontLoader';
import { applyPotatoMode } from '@/utils/potatoMode';
import {
  applyThemeColorMeta,
  applyWallpaperCssTokens,
  computeDotsBottomOffset,
  resolveDomThemeAttributes,
  resolveThemeMetaColor,
  subscribeSystemColorScheme,
} from '@/utils/themeTokens';

function applyThemeClass(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const { isDark, dataTheme } = resolveDomThemeAttributes(theme, prefersDark);
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', dataTheme);
  applyThemeColorMeta(resolveThemeMetaColor(dataTheme, isDark));
}

/**
 * Headless DOM side-effect synchronizer.
 * Isolates fine-grained primitive subscriptions for wallpaper/dock CSS tokens,
 * light/dark/auto/sunset theme syncing, potato mode, custom fonts, and sanitized
 * custom CSS so high-frequency slider drags never re-render AppContent or reset
 * sunset weather timers.
 */
export const DomEffectsSync: React.FC = memo(function DomEffectsSync() {
  const wallpaperBlur = useDesktopStore((s) => s.settings.wallpaper.blur);
  const wallpaperMaskOpacity = useDesktopStore((s) => s.settings.wallpaper.maskOpacity);

  const dockVisible = useDesktopStore((s) => s.settings.dock.visible);
  const dockAutoHide = useDesktopStore((s) => s.settings.dock.autoHide);
  const dockIconSize = useDesktopStore((s) => s.settings.dock.iconSize);

  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity);
  const weatherLat = useDesktopStore((s) => s.widgetData.weatherCoords?.lat);
  const weatherLon = useDesktopStore((s) => s.widgetData.weatherCoords?.lon);

  const potatoMode = useDesktopStore((s) => s.settings.layout.potatoMode);
  const customFontFamily = useDesktopStore((s) => s.settings.layout.customFontFamily);
  const customFontUrl = useDesktopStore((s) => s.settings.layout.customFontUrl);
  const customCss = useDesktopStore((s) => s.settings.layout.customCss);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const previewCustomCssApproved = useDesktopStore((s) => s.previewCustomCssApproved);

  // Synchronize wallpaper blur & mask CSS variables independently
  useEffect(() => {
    applyWallpaperCssTokens({
      blur: wallpaperBlur,
      maskOpacity: wallpaperMaskOpacity,
    });
  }, [wallpaperBlur, wallpaperMaskOpacity]);

  // Synchronize bottom pagination dots offset from Dock layout primitives independently
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty(
      '--dots-bottom',
      `${computeDotsBottomOffset({
        visible: dockVisible,
        autoHide: dockAutoHide,
        iconSize: dockIconSize,
      })}px`,
    );
  }, [dockVisible, dockAutoHide, dockIconSize]);

  // Synchronize light/dark/auto/sunset DOM class & 60s sunset tick independently
  useEffect(() => {
    const syncTheme = () => applyThemeClass(theme);
    syncTheme();

    if (theme === 'auto') {
      return subscribeSystemColorScheme(syncTheme);
    }

    if (theme === 'sunset') {
      const intervalId = window.setInterval(syncTheme, 60_000);
      const onVisibility = () => {
        if (!document.hidden) syncTheme();
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        window.clearInterval(intervalId);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
  }, [theme]);

  // Warm sunrise/sunset astronomical cache asynchronously only when sunset theme is active
  useEffect(() => {
    if (theme !== 'sunset') return;
    let cancelled = false;
    const coords =
      weatherLat !== undefined && weatherLon !== undefined
        ? { lat: weatherLat, lon: weatherLon }
        : undefined;

    void fetchSharedWeather(weatherCity || '北京', coords)
      .then(() => {
        if (!cancelled) applyThemeClass('sunset');
      })
      .catch(() => {
        // Offline: seasonal fallback already applied
      });

    return () => {
      cancelled = true;
    };
  }, [theme, weatherCity, weatherLat, weatherLon]);

  // Synchronize low-spec .potato software rasterizer degradation
  useEffect(() => {
    applyPotatoMode(potatoMode ?? 'auto');
  }, [potatoMode]);

  // Synchronize custom local / HTTPS WebFont (block external font URL in ?preview= sandbox until approved)
  useEffect(() => {
    const allowExternalFont = !isPreviewMode || previewCustomCssApproved;
    applyCustomFont(customFontFamily, allowExternalFont ? customFontUrl : undefined);
  }, [customFontFamily, customFontUrl, isPreviewMode, previewCustomCssApproved]);

  // Synchronize sanitized custom CSS (blocked by default in ?preview= sandbox until user approves!)
  useEffect(() => {
    const allowCustomCss = !isPreviewMode || previewCustomCssApproved;
    applyCustomCssToDom(customCss, allowCustomCss);
  }, [customCss, isPreviewMode, previewCustomCssApproved]);

  return null;
});
