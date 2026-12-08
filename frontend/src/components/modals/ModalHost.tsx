import React, { Suspense, lazy } from 'react';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';

const AddIconModal = lazy(() =>
  import('./AddIconModal').then((m) => ({ default: m.AddIconModal })),
);
const AuthModal = lazy(() =>
  import('./AuthModal').then((m) => ({ default: m.AuthModal })),
);
const BookmarksModal = lazy(() =>
  import('./BookmarksModal').then((m) => ({ default: m.BookmarksModal })),
);
const ConfigMergeModal = lazy(() =>
  import('./ConfigMergeModal').then((m) => ({ default: m.ConfigMergeModal })),
);
const EditItemModal = lazy(() =>
  import('./EditItemModal').then((m) => ({ default: m.EditItemModal })),
);
const ExtensionManagerModal = lazy(() =>
  import('./ExtensionManagerModal').then((m) => ({ default: m.ExtensionManagerModal })),
);
const GuideModal = lazy(() =>
  import('./GuideModal').then((m) => ({ default: m.GuideModal })),
);
const IframeModal = lazy(() =>
  import('./IframeModal').then((m) => ({ default: m.IframeModal })),
);
const SearchEngineModal = lazy(() =>
  import('./SearchEngineModal').then((m) => ({ default: m.SearchEngineModal })),
);
const SettingsModal = lazy(() =>
  import('./SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const WallpaperModal = lazy(() =>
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

  return (
    <Suspense fallback={null}>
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
  );
};
