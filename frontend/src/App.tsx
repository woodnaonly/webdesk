import React, { useEffect } from 'react';
import { AppErrorBoundary } from '@/components/ErrorBoundary';
import {
  ClockWidget,
  ContextMenu,
  DesktopGrid,
  DockBar,
  FolderModal,
  PageDots,
  SearchBar,
  ToastContainer,
  TopBar,
  WallpaperLayer,
  toast,
} from '@/components/desktop';
import { ModalHost } from '@/components/modals/ModalHost';
import { ToolsHost } from '@/components/tools/ToolsHost';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { consumePendingExtensionAdds } from '@/utils/extensionBridge';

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

function AppContent() {
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const dock = useDesktopStore((s) => s.settings.dock);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  // Initialize auth & hydrate remote config if session cookie is present
  useEffect(() => {
    void useAuthStore.getState().initAuth();
  }, []);

  // Consume pending bookmarks queued by the companion Chrome Extension Popup / Context Menu
  useEffect(() => {
    return consumePendingExtensionAdds((entry) => {
      useDesktopStore.getState().applyPendingExtensionBookmark(entry);
      const dest = entry.targetType === 'dock' ? 'Dock' : entry.targetType === 'folder' ? '文件夹' : '桌面';
      toast.success(`已收藏「${entry.title || entry.url}」到${dest}`);
    });
  }, []);

  // Keep DOM CSS variables & light/dark theme tokens synchronized
  useEffect(() => {
    const applyTokens = () => {
      const root = document.documentElement;
      root.style.setProperty('--bg-filter', `${wallpaper.blur}px`);
      root.style.setProperty('--bg-mask', String(wallpaper.maskOpacity));
      const dotsBottom = dock.visible && !dock.autoHide ? dock.iconSize + 36 : 24;
      root.style.setProperty('--dots-bottom', `${dotsBottom}px`);

      const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      const shouldDark = theme === 'dark' || (theme === 'auto' && prefersDark);
      root.classList.toggle('dark', shouldDark);
      root.setAttribute('data-theme', shouldDark ? 'dark' : 'light');
    };

    applyTokens();

    if (theme === 'auto' && typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      media.addEventListener('change', applyTokens);
      return () => media.removeEventListener('change', applyTokens);
    }
  }, [theme, wallpaper.blur, wallpaper.maskOpacity, dock.visible, dock.autoHide, dock.iconSize]);

  // Global keyboard shortcuts: /, Ctrl+K, Escape, ArrowLeft/ArrowRight
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const modalState = useModalStore.getState();
      const desktopState = useDesktopStore.getState();

      // Ctrl+K / Cmd+K focuses search bar anywhere
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (modalState.activeModal) modalState.closeModal();
        if (modalState.openFolderId) modalState.closeFolder();
        if (modalState.contextMenu) modalState.closeContextMenu();
        window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
        return;
      }

      // Escape closes context menu or folder overlay
      if (e.key === 'Escape') {
        if (modalState.contextMenu) {
          modalState.closeContextMenu();
          return;
        }
        if (modalState.openFolderId && !modalState.activeModal) {
          modalState.closeFolder();
          return;
        }
        return;
      }

      // Skip navigation shortcuts while typing or while a modal is open
      if (isEditableElement(e.target)) return;
      if (modalState.activeModal || modalState.openFolderId) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
        return;
      }

      if (desktopState.settings.layout.mode !== 'minimal' && desktopState.pages.length > 1) {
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
    if (e.defaultPrevented) return;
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
      {/* Dynamic Wallpaper Layer */}
      <WallpaperLayer />

      {/* Top-Right Controls */}
      <TopBar />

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

      {/* Overlays, Context Menu, Modals, Built-in Tools & Toasts */}
      <FolderModal />
      <ContextMenu />
      <ModalHost />
      <ToolsHost />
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
