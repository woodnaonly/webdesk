import type React from 'react';
import { Suspense, useEffect } from 'react';
import { AppErrorBoundary, ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { ClockWidget } from '@/components/desktop/ClockWidget';
import { DesktopDndCoordinator } from '@/components/desktop/DesktopDndCoordinator';
import { DesktopGrid } from '@/components/desktop/DesktopGrid';
import { DockBar } from '@/components/desktop/DockBar';
import { DomEffectsSync } from '@/components/desktop/DomEffectsSync';
import { PageDots } from '@/components/desktop/PageDots';
import { SearchBar } from '@/components/desktop/SearchBar';
import { ToastContainer, toast } from '@/components/desktop/ToastContainer';
import { TopBar } from '@/components/desktop/TopBar';
import { WallpaperLayer } from '@/components/desktop/WallpaperLayer';
import { isEditableElement } from '@/components/desktop/desktopHelpers';
import { ModalHost } from '@/components/modals/ModalHost';
import { getTopModalLayerId } from '@/components/modals/modalStack';
import { ToolsHost } from '@/components/tools/ToolsHost';
import { t } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { consumePendingExtensionAdds } from '@/utils/extensionBridge';
import { extractInviteCodeFromSearch, stripInviteParamFromCurrentUrl } from '@/utils/inviteLink';

const PreviewBanner = lazyWithRetry(() =>
  import('@/components/desktop/PreviewBanner').then((m) => ({ default: m.PreviewBanner })),
);
const FolderModal = lazyWithRetry(() =>
  import('@/components/desktop/FolderModal').then((m) => ({ default: m.FolderModal })),
);
const ContextMenu = lazyWithRetry(() =>
  import('@/components/desktop/ContextMenu').then((m) => ({ default: m.ContextMenu })),
);
const RescueModal = lazyWithRetry(() =>
  import('@/components/desktop/RescueModal').then((m) => ({ default: m.RescueModal })),
);

function AppContent() {
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const isAuthInitialized = useAuthStore((s) => s.isInitialized);

  const openFolderId = useModalStore((s) => s.openFolderId);
  const hasContextMenu = useModalStore((s) => s.contextMenu !== null);
  const rescueModalOpen = useModalStore((s) => s.rescueModalOpen);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  // Initialize auth & hydrate remote config if session cookie is present
  useEffect(() => {
    void useAuthStore.getState().initAuth();
  }, []);

  // Direct invite link handoff (`/?invite=XXXX`): wait until auth state is resolved,
  // clean the query parameter via replaceState, and either open register modal or show toast.
  useEffect(() => {
    if (isPreviewMode || !isAuthInitialized || typeof window === 'undefined') return;
    const inviteCode = extractInviteCodeFromSearch(window.location.search);
    if (!inviteCode) return;

    stripInviteParamFromCurrentUrl();
    if (useAuthStore.getState().isAuthenticated) {
      toast.info(t('auth.invite.alreadySignedInToast'));
      return;
    }

    useModalStore.getState().openModal('auth', {
      authTab: 'register',
      inviteCode,
    });
  }, [isAuthInitialized, isPreviewMode]);

  // Consume pending bookmarks queued by the companion Chrome Extension Popup / Context Menu.
  // Wait for auth initialization (to avoid guest-vs-user startup race) and pause in preview sandbox mode.
  useEffect(() => {
    if (isPreviewMode || !isAuthInitialized) return;
    return consumePendingExtensionAdds(
      (entry) => {
        const applied = useDesktopStore.getState().applyPendingExtensionBookmark(entry);
        if (!applied) return false;
        if (entry.targetType === 'note') {
          toast.success(`已剪藏便签「${entry.title || '网页剪藏'}」`);
        } else if (entry.targetType === 'todo') {
          const text = (entry.content || entry.title || '').trim();
          toast.success(`已添加待办「${text.slice(0, 20)}${text.length > 20 ? '…' : ''}」`);
        } else if (entry.targetType === 'folder_batch') {
          const count = entry.batchItems?.length ?? 0;
          if (entry.targetFolderId) {
            toast.success(`已追加 ${count} 个标签页到文件夹「${entry.title || '文件夹'}」`);
          } else {
            toast.success(`已收纳 ${count} 个标签页为文件夹「${entry.title || '标签页收纳'}」`);
          }
        } else if (entry.targetType === 'folder' && entry.newFolderName?.trim()) {
          toast.success(
            `已新建文件夹「${entry.newFolderName.trim()}」并收藏「${entry.title || entry.url}」`,
          );
        } else {
          const dest =
            entry.targetType === 'dock'
              ? 'Dock'
              : entry.targetType === 'folder'
                ? '文件夹'
                : '桌面';
          toast.success(`已收藏「${entry.title || entry.url}」到${dest}`);
        }
        return true;
      },
      {
        onBeforeCommit: () => useDesktopStore.getState().flushLocalPersistence(),
      },
    );
  }, [isAuthInitialized, isPreviewMode]);

  // Global keyboard shortcuts: Ctrl/Cmd+Shift+?, /, Ctrl+K, Escape, Home, ArrowLeft/ArrowRight
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const modalState = useModalStore.getState();
      const desktopState = useDesktopStore.getState();
      const hasPendingConfigMerge = useAuthStore.getState().pendingMerge !== null;
      const hasTopModalLayer = getTopModalLayerId() !== null;
      const hasIframePreview = Boolean(
        modalState.iframePreview || (modalState as { iframeUrl?: string | null }).iframeUrl,
      );
      const hasBlockingOverlay = Boolean(
        modalState.activeModal ||
          modalState.confirmDialog ||
          hasIframePreview ||
          modalState.rescueModalOpen ||
          hasPendingConfigMerge ||
          hasTopModalLayer,
      );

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

      // Ctrl+K / Cmd+K focuses search bar only when no blocking modal/confirm/iframe/merge dialog is active
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        if (hasBlockingOverlay || modalState.openFolderId) {
          return;
        }
        e.preventDefault();
        if (modalState.contextMenu) modalState.closeContextMenu();
        window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
        return;
      }

      // Escape closes context menu first; when any modal/confirm/iframe/merge/stack layer is open,
      // yield strictly to the top-most modal layer so Escape never leaks to underlying folder/edit mode.
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (modalState.contextMenu) {
          modalState.closeContextMenu();
          return;
        }
        if (
          modalState.confirmDialog ||
          hasIframePreview ||
          hasPendingConfigMerge ||
          modalState.activeModal ||
          hasTopModalLayer
        ) {
          return;
        }
        if (modalState.rescueModalOpen) {
          modalState.setRescueModalOpen(false);
          return;
        }
        if (modalState.openFolderId) {
          modalState.closeFolder();
          return;
        }
        if (desktopState.isEditMode) {
          desktopState.setEditMode(false);
          return;
        }
        return;
      }

      // Skip navigation / undo shortcuts while typing or while any modal/confirm/iframe/merge/folder/menu is open
      if (isEditableElement(e.target)) return;
      if (hasBlockingOverlay || modalState.openFolderId || modalState.contextMenu) {
        return;
      }

      // Global Undo (`Ctrl/Cmd + Z`)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
        if (desktopState.canUndo) {
          e.preventDefault();
          const undone = desktopState.undoLastAction();
          if (undone) {
            toast.success(`已撤销：${undone}`);
          }
        }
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
      pageIndex: useDesktopStore.getState().currentPage,
    });
  };

  const handleRootClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const state = useDesktopStore.getState();
    if (!state.isEditMode) return;
    if (e.target === e.currentTarget || (e.target as HTMLElement).tagName === 'MAIN') {
      state.setEditMode(false);
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Blank desktop click exits edit mode; Escape key is handled globally
    <div
      onClick={handleRootClick}
      onContextMenu={handleRootContextMenu}
      className="relative isolate h-screen supports-[height:100dvh]:h-dvh w-screen overflow-hidden select-none"
    >
      {/* Dynamic Dual-Resolution Wallpaper Layer */}
      <WallpaperLayer />

      {/* Sandbox Preview Mode Banner (lazy-mounted only in ?preview= sandbox) */}
      {isPreviewMode && (
        <ModalErrorBoundary
          modalKey="previewBanner"
          modalName="预览模式横幅"
          onClose={() => useDesktopStore.getState().exitPreviewMode()}
        >
          <Suspense fallback={null}>
            <PreviewBanner />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {/* Top-Left & Top-Right Controls */}
      <TopBar />

      {/* Unified Cross-Zone Drag-and-Drop Coordinator (skipped in minimal mode) */}
      {layoutMode === 'minimal' ? (
        <>
          <main className="flex h-full w-full flex-col items-center justify-center pb-[12vh] transition-all duration-300">
            <ClockWidget />
            <SearchBar />
          </main>
          <DockBar />
        </>
      ) : (
        <DesktopDndCoordinator>
          {/* Main Desktop Stage */}
          <main className="flex h-full w-full flex-col items-center pt-10 transition-all duration-300 sm:pt-12">
            <ClockWidget />
            <SearchBar />
            <DesktopGrid />
          </main>

          {/* Bottom Pagination Dots & Floating macOS Dock */}
          <PageDots />
          <DockBar />

          {/* Folder Overlay (lazy-mounted on demand only when openFolderId is active) */}
          {openFolderId && (
            <ModalErrorBoundary
              modalKey={`folder:${openFolderId}`}
              modalName="文件夹弹窗"
              onClose={() => useModalStore.getState().closeFolder()}
            >
              <Suspense fallback={null}>
                <FolderModal />
              </Suspense>
            </ModalErrorBoundary>
          )}
        </DesktopDndCoordinator>
      )}

      {/* Context Menu, Modals, Built-in Tools, Emergency Rescue Cabin & Toasts */}
      {hasContextMenu && (
        <ModalErrorBoundary
          modalKey="contextMenu"
          modalName="右键菜单"
          onClose={() => useModalStore.getState().closeContextMenu()}
        >
          <Suspense fallback={null}>
            <ContextMenu />
          </Suspense>
        </ModalErrorBoundary>
      )}
      <ModalHost />
      <ToolsHost />
      {rescueModalOpen && (
        <ModalErrorBoundary
          modalKey="rescueModal"
          modalName="紧急救援舱"
          onClose={() => useModalStore.getState().setRescueModalOpen(false)}
        >
          <Suspense fallback={null}>
            <RescueModal />
          </Suspense>
        </ModalErrorBoundary>
      )}
      <ToastContainer />
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <DomEffectsSync />
      <AppContent />
    </AppErrorBoundary>
  );
}
