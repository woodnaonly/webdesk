import React, { useEffect } from 'react';
import { AppErrorBoundary } from '@/components/ErrorBoundary';
import {
  ClockWidget,
  ContextMenu,
  DesktopDndCoordinator,
  DesktopGrid,
  DockBar,
  FolderModal,
  PageDots,
  PreviewBanner,
  RescueModal,
  SearchBar,
  ToastContainer,
  TopBar,
  WallpaperLayer,
  toast,
} from '@/components/desktop';
import { ModalHost } from '@/components/modals/ModalHost';
import { ToolsHost } from '@/components/tools/ToolsHost';
import {
  SUN_TIMES_STORAGE_KEY,
  fetchSharedWeather,
  parseTimeMinutes,
  type CachedSunTimes,
} from '@/components/widgets/weatherCache';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { applyCustomCssToDom } from '@/utils/cssSafety';
import { consumePendingExtensionAdds } from '@/utils/extensionBridge';
import { applyCustomFont } from '@/utils/fontLoader';
import { applyPotatoMode } from '@/utils/potatoMode';
import { applyDomThemeTokens, subscribeSystemColorScheme } from '@/utils/themeTokens';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Seasonal local sunrise/sunset fallback (in minutes since midnight) when offline or no cached weather exists,
 * refined seamlessly by real astronomical `sunrise`/`sunset` in `localStorage['webdesk_sun_times_v1']`.
 */
function getSeasonalSunWindowMinutes(date: Date): { sunriseMin: number; sunsetMin: number } {
  const month = date.getMonth() + 1;
  if (month >= 5 && month <= 8) {
    // Summer: ~05:45 - 19:15
    return { sunriseMin: 5 * 60 + 45, sunsetMin: 19 * 60 + 15 };
  }
  if (month === 11 || month === 12 || month === 1 || month === 2) {
    // Winter: ~06:50 - 17:45
    return { sunriseMin: 6 * 60 + 50, sunsetMin: 17 * 60 + 45 };
  }
  // Spring / Autumn: 06:30 - 18:30
  return { sunriseMin: 6 * 60 + 30, sunsetMin: 18 * 60 + 30 };
}

function resolveSunsetIsDark(now = new Date()): boolean {
  const seasonal = getSeasonalSunWindowMinutes(now);
  let sunriseMin = seasonal.sunriseMin;
  let sunsetMin = seasonal.sunsetMin;

  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(SUN_TIMES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CachedSunTimes>;
        if (parsed.sunrise) {
          sunriseMin = parseTimeMinutes(parsed.sunrise, seasonal.sunriseMin);
        }
        if (parsed.sunset) {
          sunsetMin = parseTimeMinutes(parsed.sunset, seasonal.sunsetMin);
        }
      }
    } catch {
      // Fall back to seasonal sun window
    }
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes < sunriseMin || nowMinutes >= sunsetMin;
}

function AppContent() {
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const potatoMode = useDesktopStore((s) => s.settings.layout.potatoMode);
  const customFontFamily = useDesktopStore((s) => s.settings.layout.customFontFamily);
  const customFontUrl = useDesktopStore((s) => s.settings.layout.customFontUrl);
  const customCss = useDesktopStore((s) => s.settings.layout.customCss);
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const dock = useDesktopStore((s) => s.settings.dock);
  const weatherCity = useDesktopStore((s) => s.widgetData.weatherCity);
  const weatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const previewCustomCssApproved = useDesktopStore((s) => s.previewCustomCssApproved);

  const openFolderId = useModalStore((s) => s.openFolderId);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  // Initialize auth & hydrate remote config if session cookie is present
  useEffect(() => {
    void useAuthStore.getState().initAuth();
  }, []);

  // Consume pending bookmarks queued by the companion Chrome Extension Popup / Context Menu
  useEffect(() => {
    return consumePendingExtensionAdds((entry) => {
      useDesktopStore.getState().applyPendingExtensionBookmark(entry);
      const dest =
        entry.targetType === 'dock'
          ? 'Dock'
          : entry.targetType === 'folder'
            ? '文件夹'
            : '桌面';
      toast.success(`已收藏「${entry.title || entry.url}」到${dest}`);
    });
  }, []);

  // Keep DOM CSS variables & light/dark/auto/sunset theme tokens synchronized
  useEffect(() => {
    const applyTokens = () => {
      applyDomThemeTokens({
        wallpaper,
        dock,
        layout: { theme },
      });

      if (theme === 'sunset' && typeof document !== 'undefined') {
        const isDark = resolveSunsetIsDark(new Date());
        document.documentElement.classList.toggle('dark', isDark);
        document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
      }
    };

    applyTokens();

    if (theme === 'auto') {
      return subscribeSystemColorScheme(applyTokens);
    }

    if (theme === 'sunset') {
      // Warm sunrise/sunset cache asynchronously via shared weather deduplicator
      let cancelled = false;
      void fetchSharedWeather(weatherCity || '北京', weatherCoords)
        .then(() => {
          if (!cancelled) applyTokens();
        })
        .catch(() => {
          // Offline: seasonal fallback already applied
        });

      const intervalId = window.setInterval(applyTokens, 60_000);
      const onVisibility = () => {
        if (!document.hidden) applyTokens();
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        cancelled = true;
        window.clearInterval(intervalId);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
  }, [
    theme,
    wallpaper.blur,
    wallpaper.maskOpacity,
    dock.visible,
    dock.autoHide,
    dock.iconSize,
    weatherCity,
    weatherCoords,
  ]);

  // Synchronize low-spec .potato software rasterizer degradation
  useEffect(() => {
    applyPotatoMode(potatoMode ?? 'auto');
  }, [potatoMode]);

  // Synchronize custom local / HTTPS WebFont
  useEffect(() => {
    applyCustomFont(customFontFamily, customFontUrl);
  }, [customFontFamily, customFontUrl]);

  // Synchronize sanitized custom CSS (blocked by default in ?preview= sandbox until user approves!)
  useEffect(() => {
    const allowCustomCss = !isPreviewMode || previewCustomCssApproved;
    applyCustomCssToDom(customCss, allowCustomCss);
  }, [customCss, isPreviewMode, previewCustomCssApproved]);

  // Global keyboard shortcuts: Ctrl/Cmd+Shift+?, /, Ctrl+K, Escape, Home, ArrowLeft/ArrowRight
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const modalState = useModalStore.getState();
      const desktopState = useDesktopStore.getState();

      // Emergency Rescue Cabin (`Ctrl/Cmd + Shift + ?`) — always reachable even inside inputs/modals
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        (e.key === '?' || e.key === '/' || e.code === 'Slash')
      ) {
        e.preventDefault();
        modalState.setRescueModalOpen(!modalState.rescueModalOpen);
        return;
      }

      // Ctrl+K / Cmd+K focuses search bar anywhere
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (modalState.rescueModalOpen) modalState.setRescueModalOpen(false);
        if (modalState.activeModal) modalState.closeModal();
        if (modalState.openFolderId) modalState.closeFolder();
        if (modalState.contextMenu) modalState.closeContextMenu();
        window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
        return;
      }

      // Escape closes rescue modal, context menu, folder overlay, or desktop edit mode
      if (e.key === 'Escape') {
        if (modalState.rescueModalOpen) {
          modalState.setRescueModalOpen(false);
          return;
        }
        if (modalState.contextMenu) {
          modalState.closeContextMenu();
          return;
        }
        if (modalState.openFolderId && !modalState.activeModal) {
          modalState.closeFolder();
          return;
        }
        if (desktopState.isEditMode && !modalState.activeModal) {
          desktopState.setEditMode(false);
          return;
        }
        return;
      }

      // Skip navigation shortcuts while typing or while a modal/overlay is open
      if (isEditableElement(e.target)) return;
      if (
        modalState.activeModal ||
        modalState.openFolderId ||
        modalState.rescueModalOpen ||
        modalState.iframePreview
      ) {
        return;
      }

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
        return;
      }

      if (desktopState.settings.layout.mode !== 'minimal' && desktopState.pages.length > 1) {
        if (e.key === 'Home' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          if (desktopState.currentPage !== 0) {
            desktopState.setCurrentPage(0);
          }
          return;
        }

        if (e.key === 'ArrowRight') {
          const next = Math.min(desktopState.pages.length - 1, desktopState.currentPage + 1);
          if (next !== desktopState.currentPage) {
            desktopState.setCurrentPage(next);
          }
        } else if (e.key === 'ArrowLeft') {
          const prev = Math.max(0, desktopState.currentPage - 1);
          if (prev !== desktopState.currentPage) {
            desktopState.setCurrentPage(prev);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleRootContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, {
      type: 'desktop',
      pageIndex: currentPage,
    });
  };

  return (
    <div
      onContextMenu={handleRootContextMenu}
      className="relative h-screen w-screen overflow-hidden select-none"
    >
      {/* Dynamic Dual-Resolution Wallpaper Layer */}
      <WallpaperLayer />

      {/* Sandbox Preview Mode Banner (mounted only in ?preview= sandbox) */}
      {isPreviewMode && <PreviewBanner />}

      {/* Top-Right Controls */}
      <TopBar />

      {/* Unified Cross-Zone Drag-and-Drop Coordinator */}
      <DesktopDndCoordinator>
        {/* Main Desktop Stage */}
        <main
          className={
            layoutMode === 'minimal'
              ? 'flex h-full w-full flex-col items-center justify-center pb-[12vh] transition-all duration-300'
              : 'flex h-full w-full flex-col items-center pt-10 transition-all duration-300 sm:pt-12'
          }
        >
          <ClockWidget />
          <SearchBar />
          <DesktopGrid />
        </main>

        {/* Bottom Pagination Dots & Floating macOS Dock */}
        <PageDots />
        <DockBar />

        {/* Folder Overlay (mounted on demand only when openFolderId is active) */}
        {openFolderId && <FolderModal />}
      </DesktopDndCoordinator>

      {/* Context Menu, Modals, Built-in Tools, Emergency Rescue Cabin & Toasts */}
      <ContextMenu />
      <ModalHost />
      <ToolsHost />
      <RescueModal />
      <ToastContainer />
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppContent />
    </AppErrorBoundary>
  );
}
