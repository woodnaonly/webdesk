export { useAuthStore } from './useAuthStore';
export type { AuthStoreState, ConfigMergeStrategy, PendingConfigMerge } from './useAuthStore';

export {
  useDesktopStore,
  flushDirtyCloudConfigOnHide,
  flushLocalPersistence,
  isGuestConfigDirty,
  clearGuestDirtyFlag,
  isCloudConfigDirty,
  clearCloudDirtyFlag,
  mergeWithDefaults,
} from './useDesktopStore';
export type {
  BoundUserId,
  ConfigConflictHandler,
  ConfigConflictPayload,
  DesktopStoreState,
  PartialUserSettings,
  PreviewSourceMeta,
  SyncStatus,
} from './useDesktopStore';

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
