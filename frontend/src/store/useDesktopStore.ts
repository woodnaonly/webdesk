import { create } from 'zustand';
import { shareApi } from '../api/endpoints.ts';
import { toast } from '../utils/toastBus.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  CLOUD_DIRTY_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  GUEST_CONFIG_STORAGE_KEY,
  GUEST_DIRTY_STORAGE_KEY,
  USER_CONFIG_STORAGE_PREFIX,
  getConfigStorageKeyForUser,
  getUserConfigStorageKey,
  type BoundUserId,
} from '../utils/accountStorage.ts';
import { syncExtensionMetadata } from '../utils/extensionBridge.ts';
import { writePreviewSessionConfig } from '../utils/previewQuery.ts';
import {
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  connectCloudSyncEngine,
  flushDirtyCloudConfigOnHide,
  flushLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  setCloudDirtyFlag,
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type SyncStatus,
} from './desktop/cloudSyncEngine.ts';
import {
  hydrateDefaultBootPresetsIfEmpty,
  mergeWithDefaults,
  resolveInitialBootContext,
  sanitizeDesktopConfigNumbers,
  sanitizePomodoroNumbers,
  sanitizeUserSettingsNumbers,
  type PreviewSourceMeta,
} from './desktop/configSanitizer.ts';
import { applyAllDomAppearanceEffects } from './desktop/domAppearance.ts';
import { createDockAndSearchSlice } from './desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from './desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from './desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from './desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from './desktop/slices/syncAndPreviewSlice.ts';
import type {
  DesktopRuntimeRefs,
  DesktopStoreState,
  PartialUserSettings,
} from './desktop/slices/types.ts';
import { createWidgetsSlice } from './desktop/slices/widgetsSlice.ts';

export {
  BOUND_USER_ID_STORAGE_KEY,
  CLOUD_DIRTY_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  GUEST_CONFIG_STORAGE_KEY,
  GUEST_DIRTY_STORAGE_KEY,
  USER_CONFIG_STORAGE_PREFIX,
  getConfigStorageKeyForUser,
  getUserConfigStorageKey,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  flushDirtyCloudConfigOnHide,
  flushLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  mergeWithDefaults,
  registerAuthStatusGetter,
  registerConfigConflictHandler,
  sanitizeDesktopConfigNumbers,
  sanitizePomodoroNumbers,
  sanitizeUserSettingsNumbers,
  setCloudDirtyFlag,
  type BoundUserId,
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type DesktopStoreState,
  type PartialUserSettings,
  type PreviewSourceMeta,
  type SyncStatus,
};

const runtimeRefs: DesktopRuntimeRefs = {
  stashedAuthenticatedRemote: null,
  stashedCloudSyncIntent: false,
  lastDeletedSnapshot: null,
  notifyInfo: (message, options) => toast.info(message, options),
  notifySuccess: (message) => toast.success(message),
};

const boot = resolveInitialBootContext();
// Apply initial appearance synchronously once before React mounts to prevent first-paint FOUC
applyAllDomAppearanceEffects(boot.config.settings, !boot.isPreviewMode, true);
if (!boot.isPreviewMode) {
  syncExtensionMetadata(boot.config.pages);
}

export const useDesktopStore = create<DesktopStoreState>((...args) => ({
  ...createPagesSlice(boot, runtimeRefs)(...args),
  ...createItemsAndFoldersSlice(runtimeRefs)(...args),
  ...createDockAndSearchSlice(boot)(...args),
  ...createSettingsSlice(boot, runtimeRefs)(...args),
  ...createWidgetsSlice(boot)(...args),
  ...createSyncAndPreviewSlice(boot, runtimeRefs)(...args),
}));

// Wire cloud sync & debounced local persistence engine + toast notifications + pagehide keepalive flush
registerCloudSyncNotifier({
  info: (msg) => toast.info(msg),
  error: (msg) => toast.error(msg),
});

connectCloudSyncEngine({
  getState: () => useDesktopStore.getState(),
  setState: (patch) => useDesktopStore.setState(patch),
});

// Lazily hydrate full first-time boot presets ONLY when the visitor has no cached local desktop config.
// Returning users with localStorage desktop data never download or parse the 1522-line `bootPresets.ts` chunk.
if (typeof window !== 'undefined' && !boot.isPreviewMode && boot.needsBootPresetHydration) {
  hydrateDefaultBootPresetsIfEmpty(
    boot.boundUserId,
    () => useDesktopStore.getState(),
    (patch) => useDesktopStore.setState(patch),
    (pages) => syncExtensionMetadata(pages),
  );
}

// Auto-hydrate `?preview=<presetId>` lazily without bundling 4 heavy sandbox presets into cold boot
if (typeof window !== 'undefined' && boot.isPreviewMode && boot.previewPresetIdToLoad) {
  const presetId = boot.previewPresetIdToLoad;
  void import('../utils/previewSandbox.ts').then(({ getPreviewPresetById }) => {
    const state = useDesktopStore.getState();
    if (!state.isPreviewMode || state.previewSource?.id !== presetId) return;
    const preset = getPreviewPresetById(presetId);
    if (!preset) return;
    const sanitized = mergeWithDefaults(preset.buildConfig());
    writePreviewSessionConfig(sanitized);
    applyAllDomAppearanceEffects(sanitized.settings, state.previewCustomCssApproved);
    useDesktopStore.setState({
      pages: sanitized.pages,
      currentPage: 0,
      dock: sanitized.dock,
      searchEngines: sanitized.searchEngines,
      activeEngineId: sanitized.activeEngineId,
      searchHistory: sanitized.searchHistory,
      settings: sanitized.settings,
      favoriteWallpapers: sanitized.favoriteWallpapers,
      widgetData: sanitized.widgetData,
      extra: sanitized.extra,
      previewLoading: false,
      previewError: null,
    });
  });
}

// Auto-hydrate `?preview=<shareCode>` asynchronously via shareApi + mergeWithDefaults sanitizer
if (typeof window !== 'undefined' && boot.isPreviewMode && boot.previewShareCodeToFetch) {
  const code = boot.previewShareCodeToFetch;
  void shareApi
    .get(code)
    .then((res) => {
      const state = useDesktopStore.getState();
      if (!state.isPreviewMode || state.previewSource?.id !== code) return;
      const sanitized = mergeWithDefaults(res.config);
      writePreviewSessionConfig(sanitized);
      applyAllDomAppearanceEffects(sanitized.settings, state.previewCustomCssApproved);
      useDesktopStore.setState({
        pages: sanitized.pages,
        currentPage: 0,
        dock: sanitized.dock,
        searchEngines: sanitized.searchEngines,
        activeEngineId: sanitized.activeEngineId,
        searchHistory: sanitized.searchHistory,
        settings: sanitized.settings,
        favoriteWallpapers: sanitized.favoriteWallpapers,
        widgetData: sanitized.widgetData,
        extra: sanitized.extra,
        previewLoading: false,
        previewError: null,
      });
    })
    .catch((err) => {
      const state = useDesktopStore.getState();
      if (!state.isPreviewMode) return;
      const msg = err instanceof Error ? err.message : '分享桌面短码已过期或不存在';
      useDesktopStore.setState({
        previewLoading: false,
        previewError: msg,
      });
      toast.error(msg);
    });
}
