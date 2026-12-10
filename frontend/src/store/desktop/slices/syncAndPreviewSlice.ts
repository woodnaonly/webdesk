import {
  isItemSize,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
} from '@webdesk/shared';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  UserSettings,
} from '../../../types/index.ts';
import {
  clearAccountScopedDesktopData,
  normalizeBoundUserId,
  readAccountScopedConfigMeta,
  readAccountScopedRawConfig,
  saveAccountScopedConfigMeta,
  writePersistedBoundUserId,
} from '../../../utils/accountStorage.ts';
import {
  getAuthStorageMode,
  getAuthToken,
  isChromeExtension,
  syncExtensionMetadata,
} from '../../../utils/extensionBridge.ts';
import { createId, getFallbackColor, getFallbackIconText } from '../../../utils/layout.ts';
import {
  clearPreviewSessionConfig,
  removePreviewQueryFromLocation,
  writePreviewSessionConfig,
} from '../../../utils/previewQuery.ts';
import { isSafeColorOrGradient } from '../../../utils/tileStyleSafety.ts';
import { setTinyWallpaperPoster } from '../../../utils/wallpaperCache.ts';
import { useModalStore } from '../../useModalStore.ts';
import {
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  clearLastSyncedSnapshot,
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
  setLastSyncedSnapshot,
} from '../cloudSyncEngine.ts';
import {
  type BootContext,
  hydrateDefaultBootPresetsIfEmpty,
  loadLocalConfigForUser,
  mergeWithDefaults,
  sanitizeDesktopConfigNumbers,
} from '../configSanitizer.ts';
import {
  applyAllDomAppearanceEffects,
  syncCustomCssEffect,
  syncCustomFontEffect,
} from '../domAppearance.ts';
import { cloneItemTreeWithFreshIds } from '../itemTreeHelpers.ts';
import type {
  ConfigImportMode,
  DesktopRuntimeRefs,
  DesktopSliceCreator,
  DesktopStoreState,
} from './types.ts';
import { createUndoSlice } from './undoSlice.ts';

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
  | 'undoStack'
  | 'canUndo'
  | 'pushUndoSnapshot'
  | 'notifyUndoableAction'
  | 'undoLastAction'
  | 'undoLastDelete'
  | 'clearUndoStack'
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
  | 'applyImportedConfig'
  | 'applyPendingExtensionBookmark'
  | 'setEditMode'
  | 'toggleEditMode'
  | 'approvePreviewCustomCss'
  | 'applyPreviewToMyDesktop'
  | 'exitPreviewMode'
  | 'enterPreviewWithConfig'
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
  const initialMeta =
    boot.deferred || boot.isPreviewMode ? null : readAccountScopedConfigMeta(boot.boundUserId);
  return (set, get, store) => ({
    ...createUndoSlice(refs)(set, get, store),
    boundUserId: boot.boundUserId,
    cloudSyncEnabled: false,
    configVersion: initialMeta?.configVersion ?? 0,
    lastSyncedAt: initialMeta?.lastSyncedAt ?? null,
    syncStatus: 'idle',
    syncError: null,
    isDirty:
      boot.deferred || boot.isPreviewMode
        ? false
        : boot.boundUserId !== null
          ? isCloudConfigDirty(boot.boundUserId)
          : isGuestConfigDirty(),

    isEditMode: false,
    isPreviewMode: boot.isPreviewMode,
    previewSource: boot.previewSource,
    previewLoading: Boolean(boot.previewShareCodeToFetch || boot.previewPresetIdToLoad),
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
        get().clearUndoStack();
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

      get().clearUndoStack();
      refs.stashedAuthenticatedRemote = null;
      refs.stashedCloudSyncIntent = false;
      clearLastSyncedSnapshot(prevBound);
      if (shouldPurgeAccount) {
        clearAccountScopedDesktopData(prevBound);
      } else if (!options?.preserveCloudDirty) {
        clearCloudDirtyFlag(prevBound);
      }
      if (prevBound !== null) {
        setTinyWallpaperPoster(null);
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
      get().clearUndoStack();

      if (preserveDirty) {
        bumpMutationSequence();
      } else {
        markSequenceSyncedToCurrent();
        setLastSyncedSnapshot(currentBoundUser, merged);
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
      get().clearUndoStack();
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
      get().applyImportedConfig(config, 'replace');
    },

    applyImportedConfig: (config, mode, label) => {
      const merged = mergeWithDefaults(config);

      if (mode === 'newPage') {
        const clonedPages: DesktopPage[] = merged.pages.map((page, idx) => ({
          id: createId('page'),
          name:
            merged.pages.length === 1 && label?.trim()
              ? label.trim().slice(0, 24)
              : page.name?.trim() || `导入分页 ${idx + 1}`,
          pinned: undefined,
          items: page.items.map(cloneItemTreeWithFreshIds),
        }));
        if (clonedPages.length === 0) return;

        const firstInsertedIdx = get().pages.length;
        set((state) => ({
          pages: [...state.pages, ...clonedPages],
          currentPage: firstInsertedIdx,
        }));
        persistAndScheduleSync();
        return;
      }

      if (mode === 'themeOnly') {
        const current = get().settings;
        const incoming = merged.settings;
        const nextSettings: UserSettings = {
          ...current,
          wallpaper: { ...incoming.wallpaper },
          layout: {
            ...current.layout,
            theme: incoming.layout.theme,
            mode: incoming.layout.mode,
            customFontFamily: incoming.layout.customFontFamily,
            customFontUrl: incoming.layout.customFontUrl,
          },
          icon: {
            ...current.icon,
            size: incoming.icon.size,
            borderRadius: incoming.icon.borderRadius,
            opacity: incoming.icon.opacity,
            gapX: incoming.icon.gapX,
            gapY: incoming.icon.gapY,
            nameColor: incoming.icon.nameColor,
            nameFontSize: incoming.icon.nameFontSize,
          },
          dock: {
            ...current.dock,
            iconSize: incoming.dock.iconSize,
            opacity: incoming.dock.opacity,
          },
          searchBar: {
            ...current.searchBar,
            height: incoming.searchBar.height,
            borderRadius: incoming.searchBar.borderRadius,
            opacity: incoming.searchBar.opacity,
          },
          clock: {
            ...current.clock,
            color: incoming.clock.color,
            fontWeight: incoming.clock.fontWeight,
            fontSize: incoming.clock.fontSize,
          },
          ...(incoming.color !== undefined ? { color: { ...incoming.color } } : {}),
        };
        if (incoming.color === undefined) {
          delete nextSettings.color;
        }
        applyAllDomAppearanceEffects(nextSettings, !get().isPreviewMode);
        set({ settings: nextSettings });
        persistAndScheduleSync();
        return;
      }

      // mode === 'replace'
      get().clearUndoStack();
      applyAllDomAppearanceEffects(merged.settings, !get().isPreviewMode);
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

      if (entry.targetType === 'note') {
        const safeUrl = (entry.url ? validateAndNormalizeWebUrl(entry.url) : '') ?? '';
        const rawContent = entry.content?.trim() || '';
        const title = entry.title?.trim() || '网页剪藏';
        const content =
          rawContent && safeUrl && !rawContent.includes(safeUrl)
            ? `${rawContent}\n\n来源：${safeUrl}`
            : rawContent || safeUrl;
        if (!content && !entry.title?.trim()) return false;
        get().addNote(title, content);
        return flushLocalPersistence();
      }

      if (entry.targetType === 'todo') {
        const rawText = entry.content?.trim() || entry.title?.trim() || '';
        if (!rawText) return false;
        get().addTodo(rawText.slice(0, 200));
        return flushLocalPersistence();
      }

      if (entry.targetType === 'folder_batch') {
        if (!Array.isArray(entry.batchItems) || entry.batchItems.length === 0) return false;
        const children: DesktopItem[] = [];
        for (const tab of entry.batchItems.slice(0, 50)) {
          const tabUrl = validateAndNormalizeWebUrl(tab.url);
          if (!tabUrl) continue;
          const tabName = tab.title?.trim() || tabUrl;
          const tabIcon = sanitizeBookmarkFaviconUrl(tab.icon, tabUrl);
          children.push({
            id: createId('link'),
            type: 'link',
            name: tabName,
            size: '1x1',
            url: tabUrl,
            icon: tabIcon,
            iconText: getFallbackIconText(tabName, tabUrl),
            bgColor: getFallbackColor(tabName + tabUrl),
          });
        }
        if (children.length === 0) return false;

        const pages = get().pages;
        if (entry.targetFolderId) {
          const targetFolderPageIdx = pages.findIndex((p) =>
            p.items.some((it) => it.id === entry.targetFolderId && it.type === 'folder'),
          );
          if (targetFolderPageIdx !== -1) {
            set((state) => ({
              pages: state.pages.map((p, idx) =>
                idx === targetFolderPageIdx
                  ? {
                      ...p,
                      items: p.items.map((it) =>
                        it.id === entry.targetFolderId && it.type === 'folder'
                          ? { ...it, children: [...(it.children ?? []), ...children] }
                          : it,
                      ),
                    }
                  : p,
              ),
            }));
            persistAndScheduleSync();
            return flushLocalPersistence();
          }
        }

        const pageIdx = entry.targetPageId
          ? pages.findIndex((p) => p.id === entry.targetPageId)
          : get().currentPage;
        const resolvedPageIdx = pageIdx >= 0 ? pageIdx : get().currentPage;

        get().addItemToDesktop(
          {
            type: 'folder',
            name: entry.title?.trim() || `标签页收纳 (${children.length})`,
            size: '1x1',
            children,
          },
          resolvedPageIdx,
        );
        return flushLocalPersistence();
      }

      const url = validateAndNormalizeWebUrl(entry.url);
      if (!url) return false;
      const name = entry.title?.trim() || url;
      const icon = sanitizeBookmarkFaviconUrl(entry.icon, url);
      const iconText = getFallbackIconText(name, url);
      const rawBg = entry.bgColor?.trim() ?? '';
      const bgColor = rawBg && isSafeColorOrGradient(rawBg) ? rawBg : getFallbackColor(name + url);
      const safeSize = isItemSize(entry.size) ? entry.size : '1x1';
      const safeDescription = entry.description?.trim().slice(0, 160) || undefined;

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
      if (entry.targetType === 'folder') {
        if (entry.targetFolderId) {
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
                description: safeDescription,
              },
              folderPageIdx,
            );
            return flushLocalPersistence();
          }
        }

        const inlineNewFolderName = entry.newFolderName?.trim().slice(0, 40);
        if (inlineNewFolderName) {
          const pageIdx = entry.targetPageId
            ? pages.findIndex((p) => p.id === entry.targetPageId)
            : get().currentPage;
          const resolvedPageIdx = pageIdx >= 0 ? pageIdx : get().currentPage;
          get().addItemToDesktop(
            {
              type: 'folder',
              name: inlineNewFolderName,
              size: '1x1',
              children: [
                {
                  id: createId('link'),
                  type: 'link',
                  name,
                  size: '1x1',
                  url,
                  icon,
                  iconText,
                  bgColor,
                  description: safeDescription,
                },
              ],
            },
            resolvedPageIdx,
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
          description: safeDescription,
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
      syncCustomFontEffect(layout.customFontFamily, layout.customFontUrl, true);
      syncCustomCssEffect(layout.customCss, true);
    },

    applyPreviewToMyDesktop: (mode: ConfigImportMode = 'replace') => {
      const state = get();
      if (!state.isPreviewMode) return;
      const previewSnapshot = state.getDesktopConfig();
      const previewLabel = state.previewSource?.label;
      const stashedRemote = refs.stashedAuthenticatedRemote;

      cancelPendingLocalPersistence();
      clearPreviewSessionConfig();
      removePreviewQueryFromLocation();
      refs.stashedAuthenticatedRemote = null;

      const shouldEnableCloud =
        refs.stashedCloudSyncIntent ||
        Boolean(getAuthToken()) ||
        (!isChromeExtension() && isWebCookieOrSessionAuthenticated());
      refs.stashedCloudSyncIntent = false;

      if (mode !== 'replace') {
        const baseConfig = stashedRemote
          ? mergeWithDefaults(stashedRemote.config)
          : loadLocalConfigForUser(state.boundUserId);
        set({
          pages: baseConfig.pages,
          currentPage: 0,
          dock: baseConfig.dock,
          searchEngines: baseConfig.searchEngines,
          activeEngineId: baseConfig.activeEngineId,
          searchHistory: baseConfig.searchHistory,
          settings: baseConfig.settings,
          favoriteWallpapers: baseConfig.favoriteWallpapers,
          widgetData: baseConfig.widgetData,
          extra: baseConfig.extra,
          isPreviewMode: false,
          previewSource: null,
          previewLoading: false,
          previewError: null,
          previewCustomCssApproved: true,
          cloudSyncEnabled: shouldEnableCloud,
        });
        get().applyImportedConfig(previewSnapshot, mode, previewLabel);
        flushLocalPersistence();
        refs.notifySuccess(
          mode === 'newPage' ? '已将预览内容导入为新分页' : '已将预览主题与外观应用到您的桌面',
        );
        return;
      }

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
  });
}
