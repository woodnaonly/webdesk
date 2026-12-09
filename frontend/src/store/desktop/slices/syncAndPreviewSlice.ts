import {
  isItemSize,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
} from '@webdesk/shared';
import type { DesktopConfig } from '../../../types/index.ts';
import {
  clearAccountScopedDesktopData,
  normalizeBoundUserId,
  readAccountScopedConfigMeta,
  readAccountScopedRawConfig,
  saveAccountScopedConfigMeta,
  writePersistedBoundUserId,
} from '../../../utils/accountStorage.ts';
import { applyCustomCssToDom } from '../../../utils/cssSafety.ts';
import { applyCustomFont } from '../../../utils/fontLoader.ts';
import {
  getAuthStorageMode,
  getAuthToken,
  isChromeExtension,
  syncExtensionMetadata,
} from '../../../utils/extensionBridge.ts';
import { getFallbackColor, getFallbackIconText } from '../../../utils/layout.ts';
import { isSafeColorOrGradient } from '../../../utils/tileStyleSafety.ts';
import {
  clearPreviewSessionConfig,
  removePreviewQueryFromLocation,
  writePreviewSessionConfig,
} from '../../../utils/previewQuery.ts';
import { useModalStore } from '../../useModalStore.ts';
import {
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  executeCloudSyncNow,
  flushLocalPersistence,
  hasPendingLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  isWebCookieOrSessionAuthenticated,
  markSequenceSyncedToCurrent,
  persistAndScheduleSync,
  saveLocalConfig,
  setCloudDirtyFlag,
} from '../cloudSyncEngine.ts';
import {
  hydrateDefaultBootPresetsIfEmpty,
  loadLocalConfigForUser,
  mergeWithDefaults,
  sanitizeDesktopConfigNumbers,
  type BootContext,
} from '../configSanitizer.ts';
import { applyAllDomAppearanceEffects } from '../domAppearance.ts';
import type { DesktopRuntimeRefs, DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type SyncAndPreviewSlice = Pick<
  DesktopStoreState,
  | 'boundUserId'
  | 'cloudSyncEnabled'
  | 'configVersion'
  | 'lastSyncedAt'
  | 'syncStatus'
  | 'syncError'
  | 'isDirty'
  | 'isEditMode'
  | 'isPreviewMode'
  | 'previewSource'
  | 'previewLoading'
  | 'previewError'
  | 'previewCustomCssApproved'
  | 'getDesktopConfig'
  | 'setBoundUserId'
  | 'resetAfterLogout'
  | 'flushLocalPersistence'
  | 'setCloudSyncEnabled'
  | 'setConfigVersion'
  | 'syncNow'
  | 'applyRemoteConfig'
  | 'applyCrossTabConfig'
  | 'hydrateFromCloud'
  | 'importConfig'
  | 'applyPendingExtensionBookmark'
  | 'setEditMode'
  | 'toggleEditMode'
  | 'approvePreviewCustomCss'
  | 'applyPreviewToMyDesktop'
  | 'exitPreviewMode'
  | 'enterPreviewWithConfig'
  | 'undoLastDelete'
>;

function extractConfig(state: DesktopStoreState): DesktopConfig {
  return sanitizeDesktopConfigNumbers({
    pages: state.pages,
    dock: state.dock,
    searchEngines: state.searchEngines,
    activeEngineId: state.activeEngineId,
    searchHistory: state.searchHistory,
    settings: state.settings,
    favoriteWallpapers: state.favoriteWallpapers,
    widgetData: state.widgetData,
    ...(state.extra ? { extra: state.extra } : {}),
  });
}

export function createSyncAndPreviewSlice(
  boot: BootContext,
  refs: DesktopRuntimeRefs,
): DesktopSliceCreator<SyncAndPreviewSlice> {
  const initialMeta = boot.isPreviewMode ? null : readAccountScopedConfigMeta(boot.boundUserId);
  return (set, get) => ({
    boundUserId: boot.boundUserId,
    cloudSyncEnabled: false,
    configVersion: initialMeta?.configVersion ?? 0,
    lastSyncedAt: initialMeta?.lastSyncedAt ?? null,
    syncStatus: 'idle',
    syncError: null,
    isDirty: boot.isPreviewMode
      ? false
      : boot.boundUserId !== null
        ? isCloudConfigDirty(boot.boundUserId)
        : isGuestConfigDirty(),

    isEditMode: false,
    isPreviewMode: boot.isPreviewMode,
    previewSource: boot.previewSource,
    previewLoading: Boolean(boot.previewShareCodeToFetch),
    previewError: null,
    previewCustomCssApproved: false,

    getDesktopConfig: () => extractConfig(get()),

    flushLocalPersistence: () => flushLocalPersistence(),

    setBoundUserId: (userId, options) => {
      const nextBound = normalizeBoundUserId(userId);
      const prevBound = get().boundUserId;
      const changed = String(prevBound ?? '') !== String(nextBound ?? '');

      if (changed) {
        // Flush pending edits to the previous scope (guest or previous user) BEFORE switching boundUserId
        flushLocalPersistence();
        cancelCloudSyncDebounce();
        cancelCloudSyncReconnect();
      }

      writePersistedBoundUserId(nextBound);

      if (options?.hydrateUserCache && nextBound !== null && !get().isPreviewMode) {
        const userCached = loadLocalConfigForUser(nextBound);
        const userMeta = readAccountScopedConfigMeta(nextBound);
        refs.lastDeletedSnapshot = null;
        applyAllDomAppearanceEffects(userCached.settings, true);
        syncExtensionMetadata(userCached.pages);
        set({
          boundUserId: nextBound,
          pages: userCached.pages,
          currentPage: 0,
          dock: userCached.dock,
          searchEngines: userCached.searchEngines,
          activeEngineId: userCached.activeEngineId,
          searchHistory: userCached.searchHistory,
          settings: userCached.settings,
          favoriteWallpapers: userCached.favoriteWallpapers,
          widgetData: userCached.widgetData,
          extra: userCached.extra,
          configVersion: userMeta?.configVersion ?? 0,
          lastSyncedAt: userMeta?.lastSyncedAt ?? null,
          syncStatus: 'idle',
          syncError: null,
          isDirty: isCloudConfigDirty(nextBound),
        });
        return;
      }

      if (prevBound !== nextBound) {
        set({ boundUserId: nextBound });
      }
    },

    resetAfterLogout: (options) => {
      const prevBound = get().boundUserId;
      const shouldPurgeAccount =
        prevBound !== null &&
        (Boolean(options?.purgeAccountData) ||
          (isChromeExtension() && getAuthStorageMode() === 'session'));

      if (shouldPurgeAccount) {
        cancelPendingLocalPersistence();
      } else if (prevBound !== null && hasPendingLocalPersistence() && !get().isPreviewMode) {
        // Persist outgoing logged-in user's pending keystroke to their isolated user cache before unbinding
        flushLocalPersistence();
      } else {
        cancelPendingLocalPersistence();
      }

      cancelCloudSyncDebounce();
      cancelCloudSyncReconnect();

      refs.lastDeletedSnapshot = null;
      refs.stashedAuthenticatedRemote = null;
      refs.stashedCloudSyncIntent = false;
      if (shouldPurgeAccount) {
        clearAccountScopedDesktopData(prevBound);
      } else if (!options?.preserveCloudDirty) {
        clearCloudDirtyFlag(prevBound);
      }
      writePersistedBoundUserId(null);
      markSequenceSyncedToCurrent();

      useModalStore.getState().closeContextMenu();

      if (get().isPreviewMode) {
        set({
          boundUserId: null,
          cloudSyncEnabled: false,
          configVersion: 0,
          lastSyncedAt: null,
          syncStatus: 'idle',
          syncError: null,
          isDirty: false,
          isEditMode: false,
        });
        return;
      }

      const rawGuest = typeof window !== 'undefined' ? readAccountScopedRawConfig(null) : null;
      const hasCachedGuestPages = Boolean(
        rawGuest && Array.isArray(rawGuest.pages) && rawGuest.pages.length > 0,
      );
      const guestConfig = loadLocalConfigForUser(null);
      applyAllDomAppearanceEffects(guestConfig.settings, true);
      syncExtensionMetadata(guestConfig.pages, null);

      set({
        boundUserId: null,
        pages: guestConfig.pages,
        currentPage: 0,
        dock: guestConfig.dock,
        searchEngines: guestConfig.searchEngines,
        activeEngineId: guestConfig.activeEngineId,
        searchHistory: guestConfig.searchHistory,
        settings: guestConfig.settings,
        favoriteWallpapers: guestConfig.favoriteWallpapers,
        widgetData: guestConfig.widgetData,
        extra: guestConfig.extra,
        cloudSyncEnabled: false,
        configVersion: 0,
        lastSyncedAt: null,
        syncStatus: 'idle',
        syncError: null,
        isDirty: isGuestConfigDirty(),
        isEditMode: false,
      });

      if (!hasCachedGuestPages) {
        hydrateDefaultBootPresetsIfEmpty(null, get, set, (pages) =>
          syncExtensionMetadata(pages, null),
        );
      }
    },

    setCloudSyncEnabled: (enabled) => {
      if (get().isPreviewMode) {
        refs.stashedCloudSyncIntent = enabled;
        return;
      }
      if (!enabled) {
        cancelCloudSyncDebounce();
        cancelCloudSyncReconnect();
      }
      set({
        cloudSyncEnabled: enabled,
        syncStatus: enabled ? get().syncStatus : 'idle',
      });
    },

    setConfigVersion: (version) => {
      const normalized = Math.max(0, Math.round(version));
      set({ configVersion: normalized });
      const state = get();
      if (!state.isPreviewMode) {
        saveAccountScopedConfigMeta(
          { configVersion: normalized, lastSyncedAt: state.lastSyncedAt },
          state.boundUserId,
        );
      }
    },

    syncNow: async () => {
      await executeCloudSyncNow();
    },

    applyRemoteConfig: (remote, version, updatedAt, options) => {
      if (get().isPreviewMode) {
        refs.stashedAuthenticatedRemote = { config: remote, version, updatedAt };
        if (version !== undefined) {
          set({ configVersion: version });
        }
        return;
      }

      cancelPendingLocalPersistence();
      cancelCloudSyncDebounce();
      cancelCloudSyncReconnect();
      const merged = mergeWithDefaults(remote);
      const currentBoundUser = get().boundUserId;
      const resolvedVersion = version ?? get().configVersion;
      const resolvedUpdatedAt = updatedAt ?? new Date().toISOString();
      const preserveDirty = Boolean(options?.preserveDirty);
      refs.lastDeletedSnapshot = null;

      if (preserveDirty) {
        bumpMutationSequence();
      } else {
        markSequenceSyncedToCurrent();
      }

      applyAllDomAppearanceEffects(merged.settings, true);
      saveLocalConfig(merged, currentBoundUser, false);
      saveAccountScopedConfigMeta(
        { configVersion: resolvedVersion, lastSyncedAt: resolvedUpdatedAt },
        currentBoundUser,
      );
      clearGuestDirtyFlag();
      if (preserveDirty) {
        setCloudDirtyFlag(currentBoundUser);
      } else {
        clearCloudDirtyFlag(currentBoundUser);
      }
      syncExtensionMetadata(merged.pages);
      set((state) => ({
        pages: merged.pages,
        currentPage: Math.min(state.currentPage, Math.max(0, merged.pages.length - 1)),
        dock: merged.dock,
        searchEngines: merged.searchEngines,
        activeEngineId: merged.activeEngineId,
        searchHistory: merged.searchHistory,
        settings: merged.settings,
        favoriteWallpapers: merged.favoriteWallpapers,
        widgetData: merged.widgetData,
        extra: merged.extra,
        configVersion: resolvedVersion,
        lastSyncedAt: resolvedUpdatedAt,
        syncStatus: preserveDirty
          ? state.cloudSyncEnabled
            ? 'syncing'
            : 'idle'
          : state.cloudSyncEnabled
            ? 'synced'
            : 'idle',
        syncError: null,
        isDirty: preserveDirty,
      }));
    },

    applyCrossTabConfig: (sanitized, meta) => {
      if (get().isPreviewMode) return;
      refs.lastDeletedSnapshot = null;
      applyAllDomAppearanceEffects(sanitized.settings, true);
      const activeBound = get().boundUserId;
      const nextDirty = meta?.preserveDirty
        ? true
        : activeBound !== null
          ? isCloudConfigDirty(activeBound)
          : isGuestConfigDirty();

      set((state) => ({
        pages: sanitized.pages,
        currentPage: Math.min(state.currentPage, Math.max(0, sanitized.pages.length - 1)),
        dock: sanitized.dock,
        searchEngines: sanitized.searchEngines,
        activeEngineId: sanitized.activeEngineId,
        searchHistory: sanitized.searchHistory,
        settings: sanitized.settings,
        favoriteWallpapers: sanitized.favoriteWallpapers,
        widgetData: sanitized.widgetData,
        extra: sanitized.extra,
        configVersion: meta?.configVersion !== undefined ? meta.configVersion : state.configVersion,
        lastSyncedAt: meta?.lastSyncedAt !== undefined ? meta.lastSyncedAt : state.lastSyncedAt,
        isDirty: nextDirty,
        ...(!nextDirty && state.cloudSyncEnabled
          ? { syncStatus: 'synced' as const, syncError: null }
          : {}),
      }));
    },

    hydrateFromCloud: (remote, version, updatedAt) => {
      get().applyRemoteConfig(remote, version, updatedAt);
    },

    importConfig: (config) => {
      const merged = mergeWithDefaults(config);
      refs.lastDeletedSnapshot = null;
      set({
        pages: merged.pages,
        currentPage: 0,
        dock: merged.dock,
        searchEngines: merged.searchEngines,
        activeEngineId: merged.activeEngineId,
        searchHistory: merged.searchHistory,
        settings: merged.settings,
        favoriteWallpapers: merged.favoriteWallpapers,
        widgetData: merged.widgetData,
        extra: merged.extra,
      });
      persistAndScheduleSync();
    },

    applyPendingExtensionBookmark: (entry) => {
      if (get().isPreviewMode) return false;
      const url = validateAndNormalizeWebUrl(entry.url);
      if (!url) return false;
      const name = entry.title?.trim() || url;
      const icon = sanitizeBookmarkFaviconUrl(entry.icon, url);
      const iconText = getFallbackIconText(name, url);
      const rawBg = entry.bgColor?.trim() ?? '';
      const bgColor = rawBg && isSafeColorOrGradient(rawBg) ? rawBg : getFallbackColor(name + url);
      const safeSize = isItemSize(entry.size) ? entry.size : '1x1';

      if (entry.targetType === 'dock') {
        get().addDockItem({
          type: 'link',
          name,
          url,
          icon,
          iconText,
          bgColor,
        });
        return flushLocalPersistence();
      }

      const pages = get().pages;
      if (entry.targetType === 'folder' && entry.targetFolderId) {
        const folderPageIdx = pages.findIndex((p) =>
          p.items.some((it) => it.id === entry.targetFolderId && it.type === 'folder'),
        );
        if (folderPageIdx !== -1) {
          get().addItemToFolder(
            entry.targetFolderId,
            {
              type: 'link',
              name,
              size: '1x1',
              url,
              icon,
              iconText,
              bgColor,
            },
            folderPageIdx,
          );
          return flushLocalPersistence();
        }
      }

      const pageIdx = entry.targetPageId
        ? pages.findIndex((p) => p.id === entry.targetPageId)
        : get().currentPage;
      const resolvedPageIdx = pageIdx >= 0 ? pageIdx : get().currentPage;

      get().addItemToDesktop(
        {
          type: 'link',
          name,
          size: safeSize,
          url,
          icon,
          iconText,
          bgColor,
        },
        resolvedPageIdx,
      );
      return flushLocalPersistence();
    },

    setEditMode: (enabled) => {
      if (useModalStore.getState().contextMenu !== null) {
        useModalStore.getState().closeContextMenu();
      }
      if (get().isEditMode !== enabled) {
        set({ isEditMode: enabled });
      }
    },

    toggleEditMode: () => {
      if (useModalStore.getState().contextMenu !== null) {
        useModalStore.getState().closeContextMenu();
      }
      set((state) => ({ isEditMode: !state.isEditMode }));
    },

    approvePreviewCustomCss: () => {
      set({ previewCustomCssApproved: true });
      const layout = get().settings.layout;
      applyCustomFont(layout.customFontFamily, layout.customFontUrl);
      applyCustomCssToDom(layout.customCss, true);
    },

    applyPreviewToMyDesktop: () => {
      const state = get();
      if (!state.isPreviewMode) return;
      cancelPendingLocalPersistence();
      clearPreviewSessionConfig();
      removePreviewQueryFromLocation();
      refs.stashedAuthenticatedRemote = null;

      const shouldEnableCloud =
        refs.stashedCloudSyncIntent ||
        Boolean(getAuthToken()) ||
        (!isChromeExtension() && isWebCookieOrSessionAuthenticated());
      refs.stashedCloudSyncIntent = false;

      set({
        isPreviewMode: false,
        previewSource: null,
        previewLoading: false,
        previewError: null,
        previewCustomCssApproved: true,
        cloudSyncEnabled: shouldEnableCloud,
      });

      applyAllDomAppearanceEffects(get().settings, true);
      persistAndScheduleSync();
      flushLocalPersistence();
      refs.notifySuccess('已将该预览主题应用到您的桌面');
    },

    exitPreviewMode: () => {
      if (!get().isPreviewMode) return;
      cancelPendingLocalPersistence();
      clearPreviewSessionConfig();
      removePreviewQueryFromLocation();

      const stashedRemote = refs.stashedAuthenticatedRemote;
      const shouldEnableCloud = refs.stashedCloudSyncIntent;
      refs.stashedAuthenticatedRemote = null;
      refs.stashedCloudSyncIntent = false;

      set({
        isPreviewMode: false,
        previewSource: null,
        previewLoading: false,
        previewError: null,
        previewCustomCssApproved: false,
        cloudSyncEnabled: shouldEnableCloud,
      });

      if (stashedRemote) {
        get().applyRemoteConfig(
          stashedRemote.config,
          stashedRemote.version,
          stashedRemote.updatedAt,
        );
      } else {
        const activeBoundUser = get().boundUserId;
        const rawLocal =
          typeof window !== 'undefined' ? readAccountScopedRawConfig(activeBoundUser) : null;
        const hasCachedPages = Boolean(
          rawLocal && Array.isArray(rawLocal.pages) && rawLocal.pages.length > 0,
        );
        const realLocal = loadLocalConfigForUser(activeBoundUser);
        applyAllDomAppearanceEffects(realLocal.settings, true);
        syncExtensionMetadata(realLocal.pages);
        set({
          pages: realLocal.pages,
          currentPage: 0,
          dock: realLocal.dock,
          searchEngines: realLocal.searchEngines,
          activeEngineId: realLocal.activeEngineId,
          searchHistory: realLocal.searchHistory,
          settings: realLocal.settings,
          favoriteWallpapers: realLocal.favoriteWallpapers,
          widgetData: realLocal.widgetData,
          extra: realLocal.extra,
          isDirty:
            activeBoundUser !== null ? isCloudConfigDirty(activeBoundUser) : isGuestConfigDirty(),
        });
        if (!hasCachedPages) {
          hydrateDefaultBootPresetsIfEmpty(activeBoundUser, get, set, (pages) =>
            syncExtensionMetadata(pages),
          );
        }
      }
    },

    enterPreviewWithConfig: (rawConfig, source) => {
      flushLocalPersistence();
      cancelCloudSyncDebounce();
      cancelCloudSyncReconnect();
      if (get().cloudSyncEnabled) {
        refs.stashedCloudSyncIntent = true;
      }
      const rawCandidate =
        rawConfig &&
        typeof rawConfig === 'object' &&
        'config' in rawConfig &&
        (rawConfig as { config?: unknown }).config &&
        typeof (rawConfig as { config?: unknown }).config === 'object'
          ? (rawConfig as { config: Partial<DesktopConfig> }).config
          : rawConfig;
      const sanitized = mergeWithDefaults(rawCandidate);
      writePreviewSessionConfig(sanitized);
      applyAllDomAppearanceEffects(sanitized.settings, false);
      set({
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
        cloudSyncEnabled: false,
        isPreviewMode: true,
        previewSource: source,
        previewLoading: false,
        previewError: null,
        previewCustomCssApproved: false,
      });
    },

    undoLastDelete: () => {
      const snapshot = refs.lastDeletedSnapshot;
      if (!snapshot) return false;
      refs.lastDeletedSnapshot = null;

      set({
        pages: snapshot.pages,
        dock: snapshot.dock,
        currentPage: Math.min(snapshot.currentPage, Math.max(0, snapshot.pages.length - 1)),
      });
      persistAndScheduleSync();
      refs.notifySuccess(`已恢复${snapshot.isFolder ? '文件夹' : ''}「${snapshot.itemName}」`);
      return true;
    },
  });
}
