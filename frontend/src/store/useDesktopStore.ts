import { create } from 'zustand';
import { shareApi } from '../api/endpoints.ts';
import { createMinimalDefaultDesktopConfig } from '../data/minimalDefaults.ts';
import type { DesktopConfig, DesktopItem } from '../types/index.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  type BoundUserId,
  CLOUD_DIRTY_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  GUEST_CONFIG_STORAGE_KEY,
  GUEST_DIRTY_STORAGE_KEY,
  getConfigStorageKeyForUser,
  getUserConfigStorageKey,
  readAccountScopedConfigMeta,
  USER_CONFIG_STORAGE_PREFIX,
} from '../utils/accountStorage.ts';
import { loadCssSafetyModule } from '../utils/cssSafetyBridge.ts';
import { syncExtensionMetadata } from '../utils/extensionBridge.ts';
import { writePreviewSessionConfig } from '../utils/previewQuery.ts';
import { toast } from '../utils/toastBus.ts';
import { pruneOrphanIdbIcons } from '../utils/wallpaperCache.ts';
import {
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type ConfigMergeReason,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  clearLastSyncedSnapshot,
  connectCloudSyncEngine,
  flushDirtyCloudConfigOnHide,
  flushLocalPersistence,
  getCloudSyncMutationSeq,
  getLastSyncedSnapshot,
  isCloudConfigDirty,
  isGuestConfigDirty,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  type SyncStatus,
  setCloudDirtyFlag,
  setLastSyncedSnapshot,
} from './desktop/cloudSyncEngine.ts';
import {
  type BootContext,
  hydrateDefaultBootPresetsIfEmpty,
  mergeWithDefaults,
  type PreviewSourceMeta,
  resolveInitialBootContext,
  sanitizeDesktopConfigNumbers,
  sanitizePomodoroNumbers,
  sanitizeUserSettingsNumbers,
} from './desktop/configSanitizer.ts';
import { applyAllDomAppearanceEffects } from './desktop/domAppearance.ts';
import { createDockAndSearchSlice } from './desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from './desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from './desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from './desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from './desktop/slices/syncAndPreviewSlice.ts';
import type {
  ConfigImportMode,
  DesktopRuntimeRefs,
  DesktopStoreState,
  PartialUserSettings,
} from './desktop/slices/types.ts';
import type { UndoSnapshot } from './desktop/slices/undoSlice.ts';
import { createWidgetsSlice } from './desktop/slices/widgetsSlice.ts';

export {
  BOUND_USER_ID_STORAGE_KEY,
  type BoundUserId,
  CLOUD_DIRTY_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type ConfigImportMode,
  type ConfigMergeReason,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  clearLastSyncedSnapshot,
  type DesktopStoreState,
  flushDirtyCloudConfigOnHide,
  flushLocalPersistence,
  GUEST_CONFIG_STORAGE_KEY,
  GUEST_DIRTY_STORAGE_KEY,
  getCloudSyncMutationSeq,
  getConfigStorageKeyForUser,
  getLastSyncedSnapshot,
  getUserConfigStorageKey,
  isCloudConfigDirty,
  isGuestConfigDirty,
  mergeWithDefaults,
  type PartialUserSettings,
  type PreviewSourceMeta,
  registerAuthStatusGetter,
  registerConfigConflictHandler,
  type SyncStatus,
  sanitizeDesktopConfigNumbers,
  sanitizePomodoroNumbers,
  sanitizeUserSettingsNumbers,
  setCloudDirtyFlag,
  setLastSyncedSnapshot,
  type UndoSnapshot,
  USER_CONFIG_STORAGE_PREFIX,
};

export interface RehydrateDesktopStoreOptions {
  lateHydration?: boolean;
}

function isDeferredStoreInitRequested(): boolean {
  return (globalThis as Record<string, unknown>).__WEBDESK_DEFER_STORE_INIT__ === true;
}

function createDeferredPlaceholderBootContext(): BootContext {
  return {
    boundUserId: null,
    config: createMinimalDefaultDesktopConfig(),
    isPreviewMode: false,
    previewSource: null,
    previewShareCodeToFetch: null,
    previewPresetIdToLoad: null,
    needsBootPresetHydration: false,
    deferred: true,
  };
}

function collectIdbIconsFromItems(items: unknown, out: Set<string>): void {
  if (!Array.isArray(items)) return;
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Partial<DesktopItem>;
    if (typeof item.icon === 'string') {
      const trimmed = item.icon.trim();
      if (trimmed.startsWith('idb://icon-')) {
        out.add(trimmed);
      }
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      collectIdbIconsFromItems(item.children, out);
    }
  }
}

function collectIdbIconsFromConfigLike(raw: unknown, out: Set<string>): void {
  if (!raw || typeof raw !== 'object') return;
  const cfg = raw as { pages?: unknown; dock?: unknown; searchEngines?: unknown };
  if (Array.isArray(cfg.pages)) {
    for (const rawPage of cfg.pages) {
      if (rawPage && typeof rawPage === 'object') {
        collectIdbIconsFromItems((rawPage as { items?: unknown }).items, out);
      }
    }
  }
  if (Array.isArray(cfg.dock)) {
    for (const rawDock of cfg.dock) {
      if (rawDock && typeof rawDock === 'object') {
        const icon = (rawDock as { icon?: unknown }).icon;
        if (typeof icon === 'string') {
          const trimmed = icon.trim();
          if (trimmed.startsWith('idb://icon-')) {
            out.add(trimmed);
          }
        }
      }
    }
  }
  if (Array.isArray(cfg.searchEngines)) {
    for (const rawEngine of cfg.searchEngines) {
      if (rawEngine && typeof rawEngine === 'object') {
        const icon = (rawEngine as { icon?: unknown }).icon;
        if (typeof icon === 'string') {
          const trimmed = icon.trim();
          if (trimmed.startsWith('idb://icon-')) {
            out.add(trimmed);
          }
        }
      }
    }
  }
}

function isStoredDesktopConfigKey(key: string): boolean {
  return (
    key === GUEST_CONFIG_STORAGE_KEY ||
    key.startsWith(`${GUEST_CONFIG_STORAGE_KEY}:`) ||
    key.startsWith(USER_CONFIG_STORAGE_PREFIX)
  );
}

/**
 * Collect the union of all `idb://icon-*` handles referenced across:
 * 1. Live in-memory store state (captures newly uploaded icons after boot);
 * 2. Every stored guest & account-scoped desktop config in `localStorage`
 *    (`webdesk_guest_config_v1`, `webdesk_guest_config_v1:*`, `webdesk_user_config_v1:*`).
 */
export function collectAllReferencedIdbIconHandles(
  inMemoryState?: Pick<DesktopStoreState, 'pages' | 'dock' | 'searchEngines'> | null,
  storage: Storage | null = typeof window !== 'undefined' ? window.localStorage : null,
): string[] {
  const handles = new Set<string>();
  if (inMemoryState) {
    collectIdbIconsFromConfigLike(inMemoryState, handles);
  }
  if (storage && typeof storage.length === 'number' && typeof storage.key === 'function') {
    try {
      for (let idx = 0; idx < storage.length; idx += 1) {
        const key = storage.key(idx);
        if (!key || !isStoredDesktopConfigKey(key)) continue;
        const raw = storage.getItem(key);
        if (!raw) continue;
        try {
          collectIdbIconsFromConfigLike(JSON.parse(raw), handles);
        } catch {
          // Ignore malformed config entries
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return Array.from(handles);
}

let pendingOrphanPruneHandle: { kind: 'idle' | 'timeout'; id: number } | null = null;

function cancelScheduledOrphanIconPrune(): void {
  if (!pendingOrphanPruneHandle || typeof window === 'undefined') return;
  const win = window as Window & { cancelIdleCallback?: (id: number) => void };
  if (pendingOrphanPruneHandle.kind === 'idle' && typeof win.cancelIdleCallback === 'function') {
    win.cancelIdleCallback(pendingOrphanPruneHandle.id);
  } else {
    window.clearTimeout(pendingOrphanPruneHandle.id);
  }
  pendingOrphanPruneHandle = null;
}

export function scheduleIdleOrphanIconPrune(): void {
  if (typeof window === 'undefined') return;
  cancelScheduledOrphanIconPrune();

  const run = () => {
    pendingOrphanPruneHandle = null;
    const liveState = useDesktopStore.getState();
    if (liveState.isPreviewMode) return;
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    const handles = collectAllReferencedIdbIconHandles(liveState, storage);
    void pruneOrphanIdbIcons(handles).catch(() => {});
  };

  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    pendingOrphanPruneHandle = {
      kind: 'idle',
      id: win.requestIdleCallback(run, { timeout: 5000 }),
    };
  } else {
    pendingOrphanPruneHandle = {
      kind: 'timeout',
      id: window.setTimeout(run, 3000),
    };
  }
}

const runtimeRefs: DesktopRuntimeRefs = {
  stashedAuthenticatedRemote: null,
  stashedCloudSyncIntent: false,
  lastDeletedSnapshot: null,
  notifyInfo: (message, options) => toast.info(message, options),
  notifySuccess: (message) => toast.success(message),
};

const deferredInit = isDeferredStoreInitRequested();
const boot: BootContext = deferredInit
  ? createDeferredPlaceholderBootContext()
  : resolveInitialBootContext();

if (!deferredInit) {
  // Apply initial appearance synchronously once before React mounts to prevent first-paint FOUC
  applyAllDomAppearanceEffects(boot.config.settings, !boot.isPreviewMode, true);
  if (!boot.isPreviewMode) {
    syncExtensionMetadata(boot.config.pages, undefined, boot.config.dock);
  }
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

let cloudSyncEngineConnected = false;

function ensureCloudSyncEngineConnected(): void {
  if (cloudSyncEngineConnected) return;
  cloudSyncEngineConnected = true;
  connectCloudSyncEngine({
    getState: () => useDesktopStore.getState(),
    setState: (patch) => useDesktopStore.setState(patch),
  });
}

if (!deferredInit) {
  ensureCloudSyncEngineConnected();
}

let lastPostBootHydrationSignature: string | null = null;
let hasHydratedDesktopStore = !deferredInit;

function buildPostBootHydrationSignature(activeBoot: BootContext): string {
  return JSON.stringify({
    boundUserId: activeBoot.boundUserId,
    isPreviewMode: activeBoot.isPreviewMode,
    previewPresetIdToLoad: activeBoot.previewPresetIdToLoad,
    previewShareCodeToFetch: activeBoot.previewShareCodeToFetch,
    needsBootPresetHydration: activeBoot.needsBootPresetHydration,
    hasPendingCustomCss: Boolean(activeBoot.pendingCustomCssToSanitize),
  });
}

function runPostBootHydrations(activeBoot: BootContext): void {
  if (typeof window === 'undefined') return;
  const sig = buildPostBootHydrationSignature(activeBoot);
  if (lastPostBootHydrationSignature === sig) {
    return;
  }
  lastPostBootHydrationSignature = sig;

  // Lazily sanitize and apply any persisted custom CSS once `cssSafety.ts` loads
  // so raw unsanitized CSS never enters state or localStorage before the sanitizer is ready.
  if (activeBoot.pendingCustomCssToSanitize) {
    const rawPendingCss = activeBoot.pendingCustomCssToSanitize;
    const expectedBound = activeBoot.boundUserId;
    const expectedPreview = activeBoot.isPreviewMode;
    void loadCssSafetyModule()
      .then(({ sanitizeCustomCss }) => {
        const sanitizedCss = sanitizeCustomCss(rawPendingCss) || undefined;
        if (!sanitizedCss) return;
        const state = useDesktopStore.getState();
        if (
          String(state.boundUserId ?? '') !== String(expectedBound ?? '') ||
          state.isPreviewMode !== expectedPreview ||
          state.settings.layout.customCss !== undefined
        ) {
          return;
        }
        const nextSettings = {
          ...state.settings,
          layout: {
            ...state.settings.layout,
            customCss: sanitizedCss,
          },
        };
        useDesktopStore.setState({ settings: nextSettings });
        applyAllDomAppearanceEffects(
          nextSettings,
          !state.isPreviewMode || state.previewCustomCssApproved,
        );
      })
      .catch(() => {});
  }

  // Lazily hydrate full first-time boot presets ONLY when the visitor has no cached local desktop config.
  // Returning users with localStorage desktop data never download or parse the 1522-line `bootPresets.ts` chunk.
  if (!activeBoot.isPreviewMode && activeBoot.needsBootPresetHydration) {
    hydrateDefaultBootPresetsIfEmpty(
      activeBoot.boundUserId,
      () => useDesktopStore.getState(),
      (patch) => useDesktopStore.setState(patch),
      (pages) => syncExtensionMetadata(pages),
    );
  } else if (!activeBoot.isPreviewMode) {
    scheduleIdleOrphanIconPrune();
  }

  // Auto-hydrate `?preview=<presetId>` lazily without bundling 4 heavy sandbox presets into cold boot
  if (activeBoot.isPreviewMode && activeBoot.previewPresetIdToLoad) {
    const presetId = activeBoot.previewPresetIdToLoad;
    void import('../utils/previewSandbox.ts')
      .then(({ getPreviewPresetById }) => {
        const state = useDesktopStore.getState();
        if (!state.isPreviewMode || state.previewSource?.id !== presetId) return;
        const preset = getPreviewPresetById(presetId);
        if (!preset) {
          useDesktopStore.setState({
            previewLoading: false,
            previewError: '预览预设不存在或已失效',
          });
          return;
        }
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
      })
      .catch((err) => {
        const state = useDesktopStore.getState();
        if (!state.isPreviewMode || state.previewSource?.id !== presetId) return;
        const msg = err instanceof Error ? err.message : '加载预览预设失败';
        useDesktopStore.setState({
          previewLoading: false,
          previewError: msg,
        });
        toast.error(msg);
      });
  }

  // Auto-hydrate `?preview=<shareCode>` asynchronously via shareApi + mergeWithDefaults sanitizer
  if (activeBoot.isPreviewMode && activeBoot.previewShareCodeToFetch) {
    const code = activeBoot.previewShareCodeToFetch;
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
        if (!state.isPreviewMode || state.previewSource?.id !== code) return;
        const msg = err instanceof Error ? err.message : '分享桌面短码已过期或不存在';
        useDesktopStore.setState({
          previewLoading: false,
          previewError: msg,
        });
        toast.error(msg);
      });
  }
}

if (!deferredInit) {
  runPostBootHydrations(boot);
}

/**
 * Rehydrate the desktop store from `localStorage`, apply DOM appearance effects,
 * and sync extension metadata. Designed for extension cold start (`__WEBDESK_DEFER_STORE_INIT__ = true`)
 * immediately after `hydrateExtensionStorage()` completes privacy cleanup so stale previous-user
 * caches never flash on boot.
 */
export function rehydrateDesktopStoreFromStorage(
  options?: RehydrateDesktopStoreOptions,
): DesktopConfig {
  ensureCloudSyncEngineConnected();

  const freshBoot = resolveInitialBootContext();
  const currentState = useDesktopStore.getState();
  const sameBoundUser =
    String(currentState.boundUserId ?? '') === String(freshBoot.boundUserId ?? '');

  // Guard late hydration after timeout fallback: never clobber edits the user already made
  // (or lazily hydrated default presets) while boundUserId hasn't changed.
  const isFreshPlaceholder =
    currentState.pages.length === 1 &&
    currentState.pages[0]?.id === 'page-1' &&
    currentState.pages[0]?.items.length === 0;
  if (
    options?.lateHydration === true &&
    sameBoundUser &&
    (getCloudSyncMutationSeq() > 0 ||
      currentState.isDirty ||
      (hasHydratedDesktopStore &&
        !freshBoot.isPreviewMode &&
        freshBoot.needsBootPresetHydration &&
        !isFreshPlaceholder))
  ) {
    return currentState.getDesktopConfig();
  }

  hasHydratedDesktopStore = true;

  // Clear stale timers and transient stash before applying the freshly hydrated scope
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  if (buildPostBootHydrationSignature(freshBoot) !== lastPostBootHydrationSignature) {
    cancelScheduledOrphanIconPrune();
  }

  runtimeRefs.lastDeletedSnapshot = null;
  runtimeRefs.stashedAuthenticatedRemote = null;
  runtimeRefs.stashedCloudSyncIntent = false;

  const initialMeta = freshBoot.isPreviewMode
    ? null
    : readAccountScopedConfigMeta(freshBoot.boundUserId);
  const nextDirty = freshBoot.isPreviewMode
    ? false
    : freshBoot.boundUserId !== null
      ? isCloudConfigDirty(freshBoot.boundUserId)
      : isGuestConfigDirty();

  applyAllDomAppearanceEffects(freshBoot.config.settings, !freshBoot.isPreviewMode, true);
  if (!freshBoot.isPreviewMode) {
    syncExtensionMetadata(freshBoot.config.pages, undefined, freshBoot.config.dock);
  }

  useDesktopStore.setState({
    pages: freshBoot.config.pages,
    currentPage: 0,
    dock: freshBoot.config.dock,
    searchEngines: freshBoot.config.searchEngines,
    activeEngineId: freshBoot.config.activeEngineId,
    searchHistory: freshBoot.config.searchHistory,
    settings: freshBoot.config.settings,
    favoriteWallpapers: freshBoot.config.favoriteWallpapers,
    widgetData: freshBoot.config.widgetData,
    extra: freshBoot.config.extra,
    boundUserId: freshBoot.boundUserId,
    ...(sameBoundUser ? {} : { cloudSyncEnabled: false }),
    configVersion: initialMeta?.configVersion ?? 0,
    lastSyncedAt: initialMeta?.lastSyncedAt ?? null,
    syncStatus: 'idle',
    syncError: null,
    isDirty: nextDirty,
    isEditMode: false,
    isPreviewMode: freshBoot.isPreviewMode,
    previewSource: freshBoot.previewSource,
    previewLoading: Boolean(freshBoot.previewShareCodeToFetch || freshBoot.previewPresetIdToLoad),
    previewError: null,
    previewCustomCssApproved: false,
    undoStack: [],
    canUndo: false,
  });

  runPostBootHydrations(freshBoot);
  return freshBoot.config;
}
