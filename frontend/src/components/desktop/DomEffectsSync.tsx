import type React from 'react';
import { memo, useEffect } from 'react';
import { fetchSharedWeather } from '@/components/widgets/weatherCache';
import { setLocale } from '@/i18n';
import {
  syncColorAppearanceEffect,
  syncCustomCssEffect,
  syncCustomFontEffect,
  syncDockOffsetEffect,
  syncPotatoModeEffect,
  syncThemeEffect,
  syncWallpaperTokensEffect,
} from '@/store/desktop/domAppearance';
import { useDesktopStore } from '@/store/useDesktopStore';
import { subscribeSystemColorScheme } from '@/utils/themeTokens';

/**
 * Headless DOM side-effect synchronizer.
 * Shares the unified per-property signature cache in `domAppearance.ts` so boot-time
 * `applyAllDomAppearanceEffects` and React mount effects never double-apply or drift out of sync.
 */
export const DomEffectsSync: React.FC = memo(function DomEffectsSync() {
  const wallpaperBlur = useDesktopStore((s) => s.settings.wallpaper.blur);
  const wallpaperMaskOpacity = useDesktopStore((s) => s.settings.wallpaper.maskOpacity);

  const dockVisible = useDesktopStore((s) => s.settings.dock.visible);
  const dockAutoHide = useDesktopStore((s) => s.settings.dock.autoHide);
  const dockIconSize = useDesktopStore((s) => s.settings.dock.iconSize);

  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const locale = useDesktopStore((s) => s.settings.layout.locale);
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity);
  const weatherLat = useDesktopStore((s) => s.widgetData.weatherCoords?.lat);
  const weatherLon = useDesktopStore((s) => s.widgetData.weatherCoords?.lon);

  const potatoMode = useDesktopStore((s) => s.settings.layout.potatoMode);
  const customFontFamily = useDesktopStore((s) => s.settings.layout.customFontFamily);
  const customFontUrl = useDesktopStore((s) => s.settings.layout.customFontUrl);
  const customCss = useDesktopStore((s) => s.settings.layout.customCss);
  const colorSettings = useDesktopStore((s) => s.settings.color);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const previewCustomCssApproved = useDesktopStore((s) => s.previewCustomCssApproved);

  useEffect(() => {
    syncWallpaperTokensEffect(wallpaperBlur, wallpaperMaskOpacity);
  }, [wallpaperBlur, wallpaperMaskOpacity]);

  useEffect(() => {
    syncDockOffsetEffect(dockVisible, dockAutoHide, dockIconSize);
  }, [dockVisible, dockAutoHide, dockIconSize]);

  useEffect(() => {
    if (locale) {
      setLocale(locale);
    }
  }, [locale]);

  useEffect(() => {
    const syncTheme = (force = false) => syncThemeEffect(theme, force);
    syncTheme();

    if (theme === 'auto') {
      return subscribeSystemColorScheme(() => syncTheme(true));
    }

    if (theme === 'sunset') {
      const intervalId = window.setInterval(() => syncTheme(false), 60_000);
      const onVisibility = () => {
        if (!document.hidden) syncTheme(false);
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        window.clearInterval(intervalId);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
  }, [theme]);

  useEffect(() => {
    if (theme !== 'sunset') return;
    let cancelled = false;
    const coords =
      weatherLat !== undefined && weatherLon !== undefined
        ? { lat: weatherLat, lon: weatherLon }
        : undefined;

    void fetchSharedWeather(weatherCity || '北京', coords)
      .then(() => {
        if (!cancelled) syncThemeEffect('sunset');
      })
      .catch(() => {
        // Offline: seasonal fallback already applied
      });

    return () => {
      cancelled = true;
    };
  }, [theme, weatherCity, weatherLat, weatherLon]);

  useEffect(() => {
    syncColorAppearanceEffect(colorSettings);
  }, [colorSettings]);

  useEffect(() => {
    syncPotatoModeEffect(potatoMode);
  }, [potatoMode]);

  useEffect(() => {
    const allowExternalFont = !isPreviewMode || previewCustomCssApproved;
    syncCustomFontEffect(customFontFamily, customFontUrl, allowExternalFont);
  }, [customFontFamily, customFontUrl, isPreviewMode, previewCustomCssApproved]);

  useEffect(() => {
    const allowCustomCss = !isPreviewMode || previewCustomCssApproved;
    syncCustomCssEffect(customCss, allowCustomCss);
  }, [customCss, isPreviewMode, previewCustomCssApproved]);

  return null;
});
