import React from 'react';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';
import { AddIconModal } from './AddIconModal';
import { AuthModal } from './AuthModal';
import { BookmarksModal } from './BookmarksModal';
import { ConfigMergeModal } from './ConfigMergeModal';
import { EditItemModal } from './EditItemModal';
import { ExtensionManagerModal } from './ExtensionManagerModal';
import { GuideModal } from './GuideModal';
import { SearchEngineModal } from './SearchEngineModal';
import { SettingsModal } from './SettingsModal';
import { WallpaperModal } from './WallpaperModal';

export const ModalHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const closeModal = useModalStore((s) => s.closeModal);
  const pendingMerge = useAuthStore((s) => s.pendingMerge);

  return (
    <>
      <SettingsModal
        open={activeModal === 'settings' || activeModal === 'backup'}
        onClose={closeModal}
        initialTab={activeModal === 'backup' ? 'backup' : undefined}
      />
      <WallpaperModal open={activeModal === 'wallpaper'} onClose={closeModal} />
      <AddIconModal open={activeModal === 'addIcon'} onClose={closeModal} />
      <AuthModal open={activeModal === 'auth'} onClose={closeModal} />
      <SearchEngineModal open={activeModal === 'searchEngines'} onClose={closeModal} />
      <BookmarksModal open={activeModal === 'bookmarks'} onClose={closeModal} />
      <ExtensionManagerModal open={activeModal === 'extensions'} onClose={closeModal} />
      <GuideModal open={activeModal === 'guide'} onClose={closeModal} />
      <EditItemModal open={activeModal === 'editItem'} onClose={closeModal} />
      {pendingMerge && <ConfigMergeModal />}
    </>
  );
};
