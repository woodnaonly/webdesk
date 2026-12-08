import type React from 'react';
import { Suspense } from 'react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';
import { ModalSuspenseFallback } from './ModalShell';

const AddIconModal = lazyWithRetry(() =>
  import('./AddIconModal').then((m) => ({ default: m.AddIconModal })),
);
const AuthModal = lazyWithRetry(() =>
  import('./AuthModal').then((m) => ({ default: m.AuthModal })),
);
const BookmarksModal = lazyWithRetry(() =>
  import('./BookmarksModal').then((m) => ({ default: m.BookmarksModal })),
);
const ConfigMergeModal = lazyWithRetry(() =>
  import('./ConfigMergeModal').then((m) => ({ default: m.ConfigMergeModal })),
);
const EditItemModal = lazyWithRetry(() =>
  import('./EditItemModal').then((m) => ({ default: m.EditItemModal })),
);
const ExtensionManagerModal = lazyWithRetry(() =>
  import('./ExtensionManagerModal').then((m) => ({ default: m.ExtensionManagerModal })),
);
const GuideModal = lazyWithRetry(() =>
  import('./GuideModal').then((m) => ({ default: m.GuideModal })),
);
const IframeModal = lazyWithRetry(() =>
  import('./IframeModal').then((m) => ({ default: m.IframeModal })),
);
const SearchEngineModal = lazyWithRetry(() =>
  import('./SearchEngineModal').then((m) => ({ default: m.SearchEngineModal })),
);
const SettingsModal = lazyWithRetry(() =>
  import('./SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const WallpaperModal = lazyWithRetry(() =>
  import('./WallpaperModal').then((m) => ({ default: m.WallpaperModal })),
);

export const ModalHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const closeModal = useModalStore((s) => s.closeModal);
  const iframePreview = useModalStore((s) => s.iframePreview);
  const closeIframePreview = useModalStore((s) => s.closeIframePreview);
  const pendingMerge = useAuthStore((s) => s.pendingMerge);

  const isSettingsOpen =
    activeModal === 'settings' || activeModal === 'backup' || activeModal === 'share';
  const hasActiveBusinessModal =
    isSettingsOpen ||
    activeModal === 'wallpaper' ||
    activeModal === 'addIcon' ||
    activeModal === 'auth' ||
    activeModal === 'searchEngines' ||
    activeModal === 'bookmarks' ||
    activeModal === 'extensions' ||
    activeModal === 'guide' ||
    activeModal === 'editItem';

  if (!hasActiveBusinessModal && !pendingMerge && !iframePreview) {
    return null;
  }

  const boundaryKey = [
    hasActiveBusinessModal ? activeModal : '',
    iframePreview ? `iframe:${iframePreview.url}` : '',
    pendingMerge ? 'pendingMerge' : '',
  ].join('|');

  const handleBoundaryClose = () => {
    if (pendingMerge && !hasActiveBusinessModal && !iframePreview) {
      useAuthStore.setState({ pendingMerge: null });
      return;
    }
    if (iframePreview) {
      closeIframePreview();
      return;
    }
    if (hasActiveBusinessModal) {
      closeModal();
    }
  };

  return (
    <ModalErrorBoundary modalKey={boundaryKey} onClose={handleBoundaryClose}>
      <Suspense fallback={<ModalSuspenseFallback />}>
        {isSettingsOpen && (
          <SettingsModal
            open
            onClose={closeModal}
            initialTab={
              activeModal === 'backup' || activeModal === 'share' ? 'backup' : undefined
            }
          />
        )}
        {activeModal === 'wallpaper' && <WallpaperModal open onClose={closeModal} />}
        {activeModal === 'addIcon' && <AddIconModal open onClose={closeModal} />}
        {activeModal === 'auth' && <AuthModal open onClose={closeModal} />}
        {activeModal === 'searchEngines' && <SearchEngineModal open onClose={closeModal} />}
        {activeModal === 'bookmarks' && <BookmarksModal open onClose={closeModal} />}
        {activeModal === 'extensions' && <ExtensionManagerModal open onClose={closeModal} />}
        {activeModal === 'guide' && <GuideModal open onClose={closeModal} />}
        {activeModal === 'editItem' && <EditItemModal open onClose={closeModal} />}
        {iframePreview && <IframeModal target={iframePreview} onClose={closeIframePreview} />}
        {pendingMerge && <ConfigMergeModal />}
      </Suspense>
    </ModalErrorBoundary>
  );
};
