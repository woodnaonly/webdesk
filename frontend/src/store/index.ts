export { useAuthStore } from './useAuthStore';
export type { AuthStoreState, ConfigMergeStrategy, PendingConfigMerge } from './useAuthStore';

export {
  useDesktopStore,
  isGuestConfigDirty,
  clearGuestDirtyFlag,
  isCloudConfigDirty,
  clearCloudDirtyFlag,
} from './useDesktopStore';
export type { DesktopStoreState, PartialUserSettings, SyncStatus } from './useDesktopStore';

export { useModalStore } from './useModalStore';
export type {
  AddIconTabId,
  ContextMenuState,
  ContextMenuTarget,
  EditingItemTarget,
  ModalId,
  ModalType,
  ModalStoreState,
} from './useModalStore';

export { useAiStore } from './useAiStore';
export type { AiChatSession, AiStoreState } from './useAiStore';
