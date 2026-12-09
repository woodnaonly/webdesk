import type React from 'react';
import { Suspense } from 'react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';
import { ModalSuspenseFallback } from './ModalSuspenseFallback';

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
const ConfirmDialogModal = lazyWithRetry(() =>
  import('./ConfirmDialogModal').then((m) => ({ default: m.ConfirmDialogModal })),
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

/**
 * Isolated multi-slot modal host.
 * Business modals, IframeModal, and ConfigMergeModal each own an independent
 * `<ModalErrorBoundary><Suspense>` slot so opening an async overlay (e.g. a 409
 * ConfigMergeModal or IframeModal) never suspends or unmounts unsaved form state
 * inside an open business modal.
 */
export const ModalHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const authInitialTab = useModalStore((s) => s.authInitialTab);
  const authPrefillInviteCode = useModalStore((s) => s.authPrefillInviteCode);
  const closeModal = useModalStore((s) => s.closeModal);
  const iframePreview = useModalStore((s) => s.iframePreview);
  const closeIframePreview = useModalStore((s) => s.closeIframePreview);
  const confirmDialog = useModalStore((s) => s.confirmDialog);
  const closeConfirmDialog = useModalStore((s) => s.closeConfirmDialog);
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

  if (!hasActiveBusinessModal && !pendingMerge && !iframePreview && !confirmDialog) {
    return null;
  }

  return (
    <>
      {hasActiveBusinessModal && (
        <ModalErrorBoundary modalKey={`business:${activeModal ?? ''}`} onClose={closeModal}>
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
            {activeModal === 'auth' && (
              <AuthModal
                open
                onClose={closeModal}
                initialMode={authInitialTab}
                initialInviteCode={authPrefillInviteCode}
              />
            )}
            {activeModal === 'searchEngines' && <SearchEngineModal open onClose={closeModal} />}
            {activeModal === 'bookmarks' && <BookmarksModal open onClose={closeModal} />}
            {activeModal === 'extensions' && <ExtensionManagerModal open onClose={closeModal} />}
            {activeModal === 'guide' && <GuideModal open onClose={closeModal} />}
            {activeModal === 'editItem' && <EditItemModal open onClose={closeModal} />}
          </Suspense>
        </ModalErrorBoundary>
      )}

      {iframePreview && (
        <ModalErrorBoundary
          modalKey={`iframe:${iframePreview.url}`}
          modalName="页内速览"
          onClose={closeIframePreview}
        >
          <Suspense fallback={<ModalSuspenseFallback />}>
            <IframeModal target={iframePreview} onClose={closeIframePreview} />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {pendingMerge && (
        <ModalErrorBoundary
          modalKey={`pendingMerge:${pendingMerge.reason ?? 'guest_login'}:${pendingMerge.remoteVersion}`}
          modalName="云端配置合并"
          onClose={() => useAuthStore.setState({ pendingMerge: null })}
        >
          <Suspense fallback={<ModalSuspenseFallback />}>
            <ConfigMergeModal />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {confirmDialog && (
        <ModalErrorBoundary
          modalKey={`confirm:${confirmDialog.title}`}
          modalName="确认操作"
          onClose={closeConfirmDialog}
        >
          <Suspense fallback={<ModalSuspenseFallback />}>
            <ConfirmDialogModal request={confirmDialog} onClose={closeConfirmDialog} />
          </Suspense>
        </ModalErrorBoundary>
      )}
    </>
  );
};
