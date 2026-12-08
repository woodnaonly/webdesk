import { create } from 'zustand';
import { ApiError, buildApiUrl } from '@/api/client';
import { configApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import {
  createDefaultDesktopConfig,
  createDefaultDock,
  createDefaultPages,
  createDefaultSettings,
} from '@/data/defaultPresets';
import type {
  ApiResponse,
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ItemSize,
  NoteItem,
  PomodoroState,
  SaveConfigRequest,
  SaveConfigResponse,
  SearchEngine,
  TodoItem,
  UserSettings,
  WallpaperSettings,
  WeatherCoords,
  WidgetData,
} from '@/types';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import {
  getAuthToken,
  syncExtensionMetadata,
  type PendingExtensionBookmark,
} from '@/utils/extensionBridge';
import { applyDomThemeTokens } from '@/utils/themeTokens';

export const GUEST_CONFIG_STORAGE_KEY = 'webdesk_guest_config_v1';
export const GUEST_DIRTY_STORAGE_KEY = 'webdesk_guest_dirty';
export const CLOUD_DIRTY_STORAGE_KEY = 'webdesk_cloud_dirty';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export type PartialUserSettings = {
  [K in keyof UserSettings]?: Partial<UserSettings[K]>;
};

export interface ConfigConflictPayload {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
}

export type ConfigConflictHandler = (conflict: ConfigConflictPayload) => void;

let configConflictHandler: ConfigConflictHandler | null = null;

export function registerConfigConflictHandler(handler: ConfigConflictHandler | null): void {
  configConflictHandler = handler;
}

let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let mutationSeq = 0;
let syncedSeq = 0;
let inFlightSyncPromise: Promise<void> | null = null;
let lastKeepaliveFlushSeq = -1;
let lastKeepaliveFlushAt = 0;
let lastQuotaToastAt = 0;

const UNDO_DELETE_DURATION_MS = 6000;

interface DeletedDesktopSnapshot {
  itemName: string;
  isFolder: boolean;
  pages: DesktopPage[];
  dock: DockItem[];
  currentPage: number;
  createdAt: number;
}

let lastDeletedSnapshot: DeletedDesktopSnapshot | null = null;

function cloneItemTreeSnapshot(item: DesktopItem): DesktopItem {
  return {
    ...item,
    children: item.children ? item.children.map(cloneItemTreeSnapshot) : undefined,
  };
}

function clonePagesSnapshot(pages: DesktopPage[]): DesktopPage[] {
  return pages.map((page) => ({
    ...page,
    items: page.items.map(cloneItemTreeSnapshot),
  }));
}

function cloneDockSnapshot(dock: DockItem[]): DockItem[] {
  return dock.map((d) => ({ ...d }));
}

function findItemByIdInPages(
  pages: DesktopPage[],
  itemId: string,
  pageIndex?: number,
): DesktopItem | null {
  for (let idx = 0; idx < pages.length; idx += 1) {
    if (pageIndex !== undefined && idx !== pageIndex) continue;
    for (const item of pages[idx].items) {
      if (item.id === itemId) return item;
      if (item.type === 'folder' && item.children) {
        const child = item.children.find((c) => c.id === itemId);
        if (child) return child;
      }
    }
  }
  return null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function clampRatio(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return Math.round(clamped * 100) / 100;
}

export function sanitizeUserSettingsNumbers(
  settings: UserSettings,
  defaults: UserSettings = createDefaultSettings(),
): UserSettings {
  return {
    ...settings,
    searchBar: {
      ...settings.searchBar,
      height: clampInt(settings.searchBar.height, 28, 96, defaults.searchBar.height),
      borderRadius: clampInt(
        settings.searchBar.borderRadius,
        0,
        64,
        defaults.searchBar.borderRadius,
      ),
      opacity: clampRatio(settings.searchBar.opacity, 0, 1, defaults.searchBar.opacity),
    },
    dock: {
      ...settings.dock,
      iconSize: clampInt(settings.dock.iconSize, 28, 96, defaults.dock.iconSize),
      opacity: clampRatio(settings.dock.opacity, 0, 1, defaults.dock.opacity),
    },
    icon: {
      ...settings.icon,
      size: clampInt(settings.icon.size, 32, 160, defaults.icon.size),
      borderRadius: clampInt(settings.icon.borderRadius, 0, 80, defaults.icon.borderRadius),
      opacity: clampRatio(settings.icon.opacity, 0, 1, defaults.icon.opacity),
      gapX: clampInt(settings.icon.gapX, 0, 120, defaults.icon.gapX),
      gapY: clampInt(settings.icon.gapY, 0, 120, defaults.icon.gapY),
      nameFontSize: clampInt(settings.icon.nameFontSize, 9, 32, defaults.icon.nameFontSize),
      maxWidth: clampInt(settings.icon.maxWidth, 600, 3840, defaults.icon.maxWidth),
    },
    clock: {
      ...settings.clock,
      fontSize: clampInt(settings.clock.fontSize, 20, 160, defaults.clock.fontSize),
      fontWeight: clampInt(settings.clock.fontWeight, 100, 900, defaults.clock.fontWeight),
    },
    wallpaper: {
      ...settings.wallpaper,
      blur: clampInt(settings.wallpaper.blur, 0, 60, defaults.wallpaper.blur),
      maskOpacity: clampRatio(
        settings.wallpaper.maskOpacity,
        0,
        1,
        defaults.wallpaper.maskOpacity,
      ),
    },
  };
}

export function sanitizePomodoroNumbers(pomodoro: PomodoroState): PomodoroState {
  return {
    focusMinutes: clampInt(pomodoro.focusMinutes, 1, 240, 25),
    shortBreakMinutes: clampInt(pomodoro.shortBreakMinutes, 1, 120, 5),
    longBreakMinutes: clampInt(pomodoro.longBreakMinutes, 1, 180, 15),
    completedCount: clampInt(pomodoro.completedCount, 0, 1_000_000, 0),
  };
}

export function sanitizeDesktopConfigNumbers(config: DesktopConfig): DesktopConfig {
  return {
    ...config,
    settings: sanitizeUserSettingsNumbers(config.settings),
    widgetData: {
      ...config.widgetData,
      pomodoro: sanitizePomodoroNumbers(config.widgetData.pomodoro),
    },
  };
}

// Shared DOM token helper imported from @/utils/themeTokens

function mergeWithDefaults(candidate: Partial<DesktopConfig> | null | undefined): DesktopConfig {
  const defaults = createDefaultDesktopConfig();
  if (!candidate || typeof candidate !== 'object') {
    return defaults;
  }

  const rawSettings: UserSettings = {
    openMode: { ...defaults.settings.openMode, ...(candidate.settings?.openMode ?? {}) },
    searchBar: { ...defaults.settings.searchBar, ...(candidate.settings?.searchBar ?? {}) },
    dock: { ...defaults.settings.dock, ...(candidate.settings?.dock ?? {}) },
    icon: { ...defaults.settings.icon, ...(candidate.settings?.icon ?? {}) },
    clock: { ...defaults.settings.clock, ...(candidate.settings?.clock ?? {}) },
    wallpaper: { ...defaults.settings.wallpaper, ...(candidate.settings?.wallpaper ?? {}) },
    layout: { ...defaults.settings.layout, ...(candidate.settings?.layout ?? {}) },
  };

  const rawPomodoro: PomodoroState = {
    ...defaults.widgetData.pomodoro,
    ...(candidate.widgetData?.pomodoro ?? {}),
  };

  return {
    pages:
      Array.isArray(candidate.pages) && candidate.pages.length > 0
        ? candidate.pages
        : defaults.pages,
    dock: Array.isArray(candidate.dock) ? candidate.dock : defaults.dock,
    searchEngines:
      Array.isArray(candidate.searchEngines) && candidate.searchEngines.length > 0
        ? candidate.searchEngines
        : defaults.searchEngines,
    activeEngineId:
      typeof candidate.activeEngineId === 'string' && candidate.activeEngineId
        ? candidate.activeEngineId
        : defaults.activeEngineId,
    searchHistory: Array.isArray(candidate.searchHistory) ? candidate.searchHistory : [],
    settings: sanitizeUserSettingsNumbers(rawSettings, defaults.settings),
    favoriteWallpapers: Array.isArray(candidate.favoriteWallpapers)
      ? candidate.favoriteWallpapers
      : [],
    widgetData: {
      todos: Array.isArray(candidate.widgetData?.todos)
        ? candidate.widgetData.todos
        : defaults.widgetData.todos,
      notes: Array.isArray(candidate.widgetData?.notes)
        ? candidate.widgetData.notes
        : defaults.widgetData.notes,
      weatherCity: candidate.widgetData?.weatherCity || defaults.widgetData.weatherCity,
      weatherCoords: candidate.widgetData?.weatherCoords ?? defaults.widgetData.weatherCoords,
      pomodoro: sanitizePomodoroNumbers(rawPomodoro),
    },
  };
}

function loadInitialConfig(): DesktopConfig {
  if (typeof window === 'undefined') {
    return createDefaultDesktopConfig();
  }
  try {
    const raw = window.localStorage.getItem(GUEST_CONFIG_STORAGE_KEY);
    if (!raw) return createDefaultDesktopConfig();
    const parsed = JSON.parse(raw) as Partial<DesktopConfig>;
    return mergeWithDefaults(parsed);
  } catch {
    return createDefaultDesktopConfig();
  }
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: string; code?: number; message?: string };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014 ||
    Boolean(candidate.message && /quota/i.test(candidate.message))
  );
}

function saveLocalConfig(config: DesktopConfig, markGuestDirty: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_CONFIG_STORAGE_KEY, JSON.stringify(config));
    if (markGuestDirty) {
      window.localStorage.setItem(GUEST_DIRTY_STORAGE_KEY, '1');
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      const now = Date.now();
      if (now - lastQuotaToastAt > 5000) {
        lastQuotaToastAt = now;
        toast.error('本地存储空间已满（QuotaExceeded），请清理自定义大图图标或开启云同步');
      }
    }
  }
}

export function isGuestConfigDirty(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(GUEST_DIRTY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearGuestDirtyFlag(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GUEST_DIRTY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isCloudConfigDirty(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(CLOUD_DIRTY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setCloudDirtyFlag(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CLOUD_DIRTY_STORAGE_KEY, '1');
  } catch {
    // ignore
  }
}

export function clearCloudDirtyFlag(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CLOUD_DIRTY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export interface DesktopStoreState {
  pages: DesktopPage[];
  currentPage: number;
  dock: DockItem[];
  searchEngines: SearchEngine[];
  activeEngineId: string;
  searchHistory: string[];
  settings: UserSettings;
  favoriteWallpapers: string[];
  widgetData: WidgetData;

  cloudSyncEnabled: boolean;
  configVersion: number;
  lastSyncedAt: string | null;
  syncStatus: SyncStatus;
  syncError: string | null;
  isDirty: boolean;

  // Helpers & Sync
  getDesktopConfig: () => DesktopConfig;
  setCloudSyncEnabled: (enabled: boolean) => void;
  setConfigVersion: (version: number) => void;
  syncNow: () => Promise<void>;
  applyRemoteConfig: (config: DesktopConfig, version?: number, updatedAt?: string) => void;
  importConfig: (config: DesktopConfig) => void;
  applyPendingExtensionBookmark: (entry: PendingExtensionBookmark) => void;

  // Page Navigation
  setCurrentPage: (index: number) => void;
  addPage: (name?: string) => number;
  renamePage: (pageIndex: number, name: string) => void;
  removeEmptyPages: () => void;

  // Desktop Item CRUD
  addItemToDesktop: (item: Omit<DesktopItem, 'id'> & { id?: string }, pageIndex?: number) => DesktopItem;
  addItemsToDesktop: (items: DesktopItem[], targetPageIndex?: number) => void;
  updateItem: (itemId: string, patch: Partial<DesktopItem>, pageIndex?: number) => void;
  removeItem: (itemId: string, pageIndex?: number) => void;
  undoLastDelete: () => boolean;
  resizeItem: (itemId: string, size: ItemSize, pageIndex?: number) => void;
  reorderItems: (pageIndex: number, fromIndex: number, toIndex: number) => void;
  moveItemToPage: (itemId: string, fromPageIndex: number, toPageIndex: number) => void;
  mergeItemsIntoFolder: (
    pageIndex: number,
    sourceId: string,
    targetId: string,
    folderName?: string,
  ) => void;
  addItemToFolder: (
    folderId: string,
    item: Omit<DesktopItem, 'id'> & { id?: string },
    pageIndex?: number,
  ) => void;
  removeItemFromFolder: (
    folderId: string,
    childId: string,
    moveToDesktop?: boolean,
    pageIndex?: number,
  ) => void;
  dissolveFolder: (folderId: string, pageIndex?: number) => void;
  createEmptyFolder: (name?: string, pageIndex?: number) => DesktopItem;
  renameFolder: (folderId: string, name: string, pageIndex?: number) => void;

  // Dock CRUD
  addDockItem: (item: Omit<DockItem, 'id'> & { id?: string }) => void;
  removeDockItem: (id: string) => void;
  reorderDockItems: (fromIndex: number, toIndex: number) => void;

  // Search
  setActiveEngine: (engineId: string) => void;
  toggleSearchEngine: (engineId: string, enabled?: boolean) => void;
  addCustomSearchEngine: (engine: { name: string; url: string; icon?: string }) => SearchEngine;
  removeCustomSearchEngine: (engineId: string) => void;
  addSearchHistory: (query: string) => void;
  clearSearchHistory: () => void;
  removeSearchHistoryItem: (query: string) => void;

  // Settings
  updateSettings: (patch: PartialUserSettings) => void;
  setWallpaper: (wallpaper: Partial<WallpaperSettings>) => void;
  toggleFavoriteWallpaper: (urlOrId: string) => void;
  toggleLayoutMode: () => void;
  resetSettings: () => Promise<void>;
  resetIcons: () => Promise<void>;

  // Widgets
  addTodo: (text: string, priority?: TodoItem['priority']) => void;
  toggleTodo: (id: string) => void;
  deleteTodo: (id: string) => void;
  updateTodo: (id: string, patch: Partial<TodoItem>) => void;
  addNote: (title?: string, content?: string, color?: string) => NoteItem;
  updateNote: (id: string, patch: Partial<Pick<NoteItem, 'title' | 'content' | 'color'>>) => void;
  deleteNote: (id: string) => void;
  setWeatherCity: (city: string, coords?: WeatherCoords) => void;
  updatePomodoroConfig: (patch: Partial<PomodoroState>) => void;
  incrementPomodoroCount: () => void;
}

const initialConfig = loadInitialConfig();
applyDomThemeTokens(initialConfig.settings);
syncExtensionMetadata(initialConfig.pages);

export const useDesktopStore = create<DesktopStoreState>((set, get) => {
  const extractConfig = (state: DesktopStoreState): DesktopConfig =>
    sanitizeDesktopConfigNumbers({
      pages: state.pages,
      dock: state.dock,
      searchEngines: state.searchEngines,
      activeEngineId: state.activeEngineId,
      searchHistory: state.searchHistory,
      settings: state.settings,
      favoriteWallpapers: state.favoriteWallpapers,
      widgetData: state.widgetData,
    });

  const handleVersionConflict = async () => {
    // Pause auto-sync while user chooses conflict resolution strategy
    setCloudDirtyFlag();
    set({
      cloudSyncEnabled: false,
      syncStatus: 'error',
      syncError: '检测到多端配置版本冲突，请选择合并策略',
      isDirty: true,
    });

    try {
      const latest = await configApi.get();
      configConflictHandler?.({
        remoteConfig: latest.config,
        remoteVersion: latest.version,
        remoteUpdatedAt: latest.updatedAt,
      });
    } catch {
      toast.error('检测到云端版本冲突，但拉取最新云端配置失败，请稍后重试');
    }
  };

  const persistAndScheduleSync = () => {
    mutationSeq += 1;
    const state = get();
    const config = extractConfig(state);
    applyDomThemeTokens(config.settings);
    saveLocalConfig(config, !state.cloudSyncEnabled);
    syncExtensionMetadata(config.pages);

    if (!state.cloudSyncEnabled) {
      if (getAuthToken()) {
        // Authenticated user whose cloud sync is temporarily paused (e.g. pending merge)
        setCloudDirtyFlag();
      }
      set({ isDirty: true, syncStatus: 'idle' });
      return;
    }

    setCloudDirtyFlag();
    set({ isDirty: true, syncStatus: 'syncing', syncError: null });
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
    }
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = null;
      void get().syncNow();
    }, 800);
  };

  return {
    pages: initialConfig.pages,
    currentPage: 0,
    dock: initialConfig.dock,
    searchEngines: initialConfig.searchEngines,
    activeEngineId: initialConfig.activeEngineId,
    searchHistory: initialConfig.searchHistory,
    settings: initialConfig.settings,
    favoriteWallpapers: initialConfig.favoriteWallpapers,
    widgetData: initialConfig.widgetData,

    cloudSyncEnabled: false,
    configVersion: 0,
    lastSyncedAt: null,
    syncStatus: 'idle',
    syncError: null,
    isDirty: isGuestConfigDirty() || isCloudConfigDirty(),

    getDesktopConfig: () => extractConfig(get()),

    setCloudSyncEnabled: (enabled) => {
      if (!enabled && syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }
      set({
        cloudSyncEnabled: enabled,
        syncStatus: enabled ? get().syncStatus : 'idle',
      });
    },

    setConfigVersion: (version) => {
      set({ configVersion: Math.max(0, Math.round(version)) });
    },

    syncNow: async () => {
      if (!get().cloudSyncEnabled) return;
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }

      if (inFlightSyncPromise) {
        await inFlightSyncPromise;
        // If new mutations remain unsynced after the in-flight request settled and sync wasn't paused, trigger again
        if (get().cloudSyncEnabled && mutationSeq > syncedSeq) {
          return get().syncNow();
        }
        return;
      }

      const runSyncLoop = async () => {
        // Ensure explicit manual sync also executes at least once even if mutationSeq === syncedSeq
        let firstIteration = true;

        while (get().cloudSyncEnabled && (firstIteration || mutationSeq > syncedSeq)) {
          firstIteration = false;
          if (syncDebounceTimer) {
            clearTimeout(syncDebounceTimer);
            syncDebounceTimer = null;
          }

          const targetSeq = mutationSeq;
          const snapshotState = get();
          const config = extractConfig(snapshotState);
          const expectedVersion =
            snapshotState.configVersion > 0 ? snapshotState.configVersion : undefined;

          set({ syncStatus: 'syncing', syncError: null });

          try {
            const res = await configApi.save({
              config,
              expectedVersion,
            });

            syncedSeq = Math.max(syncedSeq, targetSeq);
            const caughtUp = syncedSeq >= mutationSeq;

            if (caughtUp) {
              clearGuestDirtyFlag();
              clearCloudDirtyFlag();
              set({
                configVersion: res.version,
                lastSyncedAt: res.updatedAt,
                syncStatus: 'synced',
                syncError: null,
                isDirty: false,
              });
              break;
            } else {
              // Concurrent edits happened during flight; update version and loop immediately
              setCloudDirtyFlag();
              set({
                configVersion: res.version,
                lastSyncedAt: res.updatedAt,
                syncStatus: 'syncing',
                syncError: null,
                isDirty: true,
              });
            }
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              await handleVersionConflict();
              break;
            }
            set({
              syncStatus: 'error',
              syncError: err instanceof Error ? err.message : '云同步失败',
            });
            break;
          }
        }
      };

      inFlightSyncPromise = runSyncLoop().finally(() => {
        inFlightSyncPromise = null;
      });

      await inFlightSyncPromise;
    },

    applyRemoteConfig: (remote, version, updatedAt) => {
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }
      const merged = mergeWithDefaults(remote);
      lastDeletedSnapshot = null;
      syncedSeq = mutationSeq;
      applyDomThemeTokens(merged.settings);
      saveLocalConfig(merged, false);
      clearGuestDirtyFlag();
      clearCloudDirtyFlag();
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
        configVersion: version ?? state.configVersion,
        lastSyncedAt: updatedAt ?? new Date().toISOString(),
        syncStatus: state.cloudSyncEnabled ? 'synced' : 'idle',
        syncError: null,
        isDirty: false,
      }));
    },

    importConfig: (config) => {
      const merged = mergeWithDefaults(config);
      lastDeletedSnapshot = null;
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
      });
      persistAndScheduleSync();
    },

    applyPendingExtensionBookmark: (entry) => {
      const url = normalizeUrl(entry.url);
      if (!url) return;
      const name = entry.title?.trim() || url;
      const icon = entry.icon?.trim() || getFaviconUrl(url);
      const iconText = getFallbackIconText(name, url);
      const bgColor = entry.bgColor?.trim() || getFallbackColor(name + url);

      if (entry.targetType === 'dock') {
        get().addDockItem({
          type: 'link',
          name,
          url,
          icon,
          iconText,
          bgColor,
        });
        return;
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
          return;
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
          size: entry.size ?? '1x1',
          url,
          icon,
          iconText,
          bgColor,
        },
        resolvedPageIdx,
      );
    },

    // =========================================================================
    // Page Navigation
    // =========================================================================

    setCurrentPage: (index) => {
      const total = get().pages.length;
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(index, total - 1));
      set({ currentPage: clamped });
    },

    addPage: (name) => {
      const nextIndex = get().pages.length;
      const newPage: DesktopPage = {
        id: createId('page'),
        name: name?.trim() || `第 ${nextIndex + 1} 页`,
        items: [],
      };
      set((state) => ({
        pages: [...state.pages, newPage],
        currentPage: nextIndex,
      }));
      persistAndScheduleSync();
      return nextIndex;
    },

    renamePage: (pageIndex, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set((state) => ({
        pages: state.pages.map((p, i) => (i === pageIndex ? { ...p, name: trimmed } : p)),
      }));
      persistAndScheduleSync();
    },

    removeEmptyPages: () => {
      set((state) => {
        if (state.pages.length <= 1) return state;
        const filtered = state.pages.filter((p, idx) => idx === 0 || p.items.length > 0);
        const safePages = filtered.length > 0 ? filtered : [state.pages[0]];
        return {
          pages: safePages,
          currentPage: Math.min(state.currentPage, safePages.length - 1),
        };
      });
      persistAndScheduleSync();
    },

    // =========================================================================
    // Desktop Item CRUD
    // =========================================================================

    addItemToDesktop: (item, pageIndex) => {
      const targetIdx = pageIndex ?? get().currentPage;
      const created: DesktopItem = {
        ...item,
        id: item.id || createId(item.type),
      };
      set((state) => {
        const safeIdx = Math.max(0, Math.min(targetIdx, state.pages.length - 1));
        const pages = state.pages.map((page, idx) =>
          idx === safeIdx ? { ...page, items: [...page.items, created] } : page,
        );
        return { pages };
      });
      persistAndScheduleSync();
      return created;
    },

    addItemsToDesktop: (items, targetPageIndex) => {
      if (!Array.isArray(items) || items.length === 0) return;
      const targetIdx = targetPageIndex ?? get().currentPage;
      const prepared: DesktopItem[] = items.map((item) => ({
        ...item,
        id: item.id || createId(item.type),
        size: item.size || '1x1',
      }));

      set((state) => {
        const safeIdx = Math.max(0, Math.min(targetIdx, state.pages.length - 1));
        const pages = state.pages.map((page, idx) =>
          idx === safeIdx ? { ...page, items: [...page.items, ...prepared] } : page,
        );
        return { pages };
      });
      persistAndScheduleSync();
    },

    updateItem: (itemId, patch, pageIndex) => {
      set((state) => {
        const updateList = (items: DesktopItem[]): DesktopItem[] =>
          items.map((item) => {
            if (item.id === itemId) {
              return { ...item, ...patch };
            }
            if (item.type === 'folder' && item.children) {
              return { ...item, children: updateList(item.children) };
            }
            return item;
          });

        const pages = state.pages.map((page, idx) =>
          pageIndex === undefined || idx === pageIndex
            ? { ...page, items: updateList(page.items) }
            : page,
        );
        return { pages };
      });
      persistAndScheduleSync();
    },

    removeItem: (itemId, pageIndex) => {
      const prevState = get();
      const targetItem = findItemByIdInPages(prevState.pages, itemId, pageIndex);
      if (!targetItem) return;

      lastDeletedSnapshot = {
        itemName: targetItem.name,
        isFolder: targetItem.type === 'folder',
        pages: clonePagesSnapshot(prevState.pages),
        dock: cloneDockSnapshot(prevState.dock),
        currentPage: prevState.currentPage,
        createdAt: Date.now(),
      };

      set((state) => {
        const filterList = (items: DesktopItem[]): DesktopItem[] =>
          items
            .filter((item) => item.id !== itemId)
            .map((item) =>
              item.type === 'folder' && item.children
                ? { ...item, children: item.children.filter((c) => c.id !== itemId) }
                : item,
            );

        const pages = state.pages.map((page, idx) =>
          pageIndex === undefined || idx === pageIndex
            ? { ...page, items: filterList(page.items) }
            : page,
        );
        return { pages };
      });
      persistAndScheduleSync();

      const childCount = targetItem.type === 'folder' ? (targetItem.children?.length ?? 0) : 0;
      const message =
        targetItem.type === 'folder'
          ? `已删除文件夹「${targetItem.name}」${childCount > 0 ? `（含 ${childCount} 个图标）` : ''}`
          : `已删除「${targetItem.name}」`;

      toast.info(message, {
        duration: UNDO_DELETE_DURATION_MS,
        action: {
          label: '撤销',
          onClick: () => {
            get().undoLastDelete();
          },
        },
      });
    },

    undoLastDelete: () => {
      const snapshot = lastDeletedSnapshot;
      if (!snapshot) return false;
      lastDeletedSnapshot = null;

      set({
        pages: snapshot.pages,
        dock: snapshot.dock,
        currentPage: Math.min(snapshot.currentPage, Math.max(0, snapshot.pages.length - 1)),
      });
      persistAndScheduleSync();
      toast.success(`已恢复${snapshot.isFolder ? '文件夹' : ''}「${snapshot.itemName}」`);
      return true;
    },

    resizeItem: (itemId, size, pageIndex) => {
      get().updateItem(itemId, { size }, pageIndex);
    },

    reorderItems: (pageIndex, fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        const page = state.pages[pageIndex];
        if (!page) return state;
        if (
          fromIndex < 0 ||
          fromIndex >= page.items.length ||
          toIndex < 0 ||
          toIndex >= page.items.length
        ) {
          return state;
        }
        const nextItems = [...page.items];
        const [moved] = nextItems.splice(fromIndex, 1);
        nextItems.splice(toIndex, 0, moved);
        const pages = state.pages.map((p, idx) =>
          idx === pageIndex ? { ...p, items: nextItems } : p,
        );
        return { pages };
      });
      persistAndScheduleSync();
    },

    moveItemToPage: (itemId, fromPageIndex, toPageIndex) => {
      if (fromPageIndex === toPageIndex) return;
      set((state) => {
        const fromPage = state.pages[fromPageIndex];
        const toPage = state.pages[toPageIndex];
        if (!fromPage || !toPage) return state;
        const moving = fromPage.items.find((it) => it.id === itemId);
        if (!moving) return state;

        const pages = state.pages.map((p, idx) => {
          if (idx === fromPageIndex) {
            return { ...p, items: p.items.filter((it) => it.id !== itemId) };
          }
          if (idx === toPageIndex) {
            return { ...p, items: [...p.items, moving] };
          }
          return p;
        });
        return { pages, currentPage: toPageIndex };
      });
      persistAndScheduleSync();
    },

    mergeItemsIntoFolder: (pageIndex, sourceId, targetId, folderName = '新建文件夹') => {
      if (sourceId === targetId) return;
      set((state) => {
        const page = state.pages[pageIndex];
        if (!page) return state;
        const source = page.items.find((i) => i.id === sourceId);
        const target = page.items.find((i) => i.id === targetId);
        if (!source || !target) return state;
        if (source.type === 'folder' || source.type === 'widget' || target.type === 'widget') {
          return state;
        }

        let nextItems: DesktopItem[];
        if (target.type === 'folder') {
          const updatedFolder: DesktopItem = {
            ...target,
            children: [...(target.children ?? []), { ...source, size: '1x1' }],
          };
          nextItems = page.items
            .filter((i) => i.id !== sourceId)
            .map((i) => (i.id === targetId ? updatedFolder : i));
        } else {
          const newFolder: DesktopItem = {
            id: createId('folder'),
            type: 'folder',
            name: folderName,
            size: '1x1',
            children: [
              { ...target, size: '1x1' },
              { ...source, size: '1x1' },
            ],
          };
          nextItems = page.items
            .filter((i) => i.id !== sourceId)
            .map((i) => (i.id === targetId ? newFolder : i));
        }

        const pages = state.pages.map((p, idx) =>
          idx === pageIndex ? { ...p, items: nextItems } : p,
        );
        return { pages };
      });
      persistAndScheduleSync();
    },

    addItemToFolder: (folderId, item, pageIndex) => {
      const child: DesktopItem = {
        ...item,
        id: item.id || createId(item.type),
        size: '1x1',
      };
      set((state) => {
        const pages = state.pages.map((page, idx) => {
          if (pageIndex !== undefined && idx !== pageIndex) return page;
          return {
            ...page,
            items: page.items.map((it) =>
              it.id === folderId && it.type === 'folder'
                ? { ...it, children: [...(it.children ?? []), child] }
                : it,
            ),
          };
        });
        return { pages };
      });
      persistAndScheduleSync();
    },

    removeItemFromFolder: (folderId, childId, moveToDesktop = false, pageIndex) => {
      const prevState = get();
      let deletedChild: DesktopItem | undefined;
      for (let idx = 0; idx < prevState.pages.length; idx += 1) {
        if (pageIndex !== undefined && idx !== pageIndex) continue;
        const folder = prevState.pages[idx].items.find(
          (it) => it.id === folderId && it.type === 'folder',
        );
        if (folder) {
          deletedChild = folder.children?.find((c) => c.id === childId);
          if (deletedChild) break;
        }
      }
      if (!deletedChild) return;

      if (!moveToDesktop) {
        lastDeletedSnapshot = {
          itemName: deletedChild.name,
          isFolder: deletedChild.type === 'folder',
          pages: clonePagesSnapshot(prevState.pages),
          dock: cloneDockSnapshot(prevState.dock),
          currentPage: prevState.currentPage,
          createdAt: Date.now(),
        };
      }

      set((state) => {
        const pages = state.pages.map((page, idx) => {
          if (pageIndex !== undefined && idx !== pageIndex) return page;
          const folder = page.items.find((it) => it.id === folderId && it.type === 'folder');
          if (!folder) return page;
          const extracted = folder.children?.find((c) => c.id === childId);
          const remainingChildren = (folder.children ?? []).filter((c) => c.id !== childId);

          const nextItems = page.items.map((it) =>
            it.id === folderId ? { ...it, children: remainingChildren } : it,
          );
          if (moveToDesktop && extracted) {
            nextItems.push({ ...extracted, size: '1x1' });
          }
          return { ...page, items: nextItems };
        });
        return { pages };
      });
      persistAndScheduleSync();

      if (!moveToDesktop) {
        toast.info(`已删除「${deletedChild.name}」`, {
          duration: UNDO_DELETE_DURATION_MS,
          action: {
            label: '撤销',
            onClick: () => {
              get().undoLastDelete();
            },
          },
        });
      }
    },

    dissolveFolder: (folderId, pageIndex) => {
      set((state) => {
        const pages = state.pages.map((page, idx) => {
          if (pageIndex !== undefined && idx !== pageIndex) return page;
          const folderIndex = page.items.findIndex(
            (it) => it.id === folderId && it.type === 'folder',
          );
          if (folderIndex === -1) return page;
          const folder = page.items[folderIndex];
          const released = (folder.children ?? []).map((c) => ({ ...c, size: '1x1' as ItemSize }));
          const nextItems = [...page.items];
          nextItems.splice(folderIndex, 1, ...released);
          return { ...page, items: nextItems };
        });
        return { pages };
      });
      persistAndScheduleSync();
    },

    createEmptyFolder: (name = '新建文件夹', pageIndex) => {
      return get().addItemToDesktop(
        {
          type: 'folder',
          name,
          size: '1x1',
          children: [],
        },
        pageIndex,
      );
    },

    renameFolder: (folderId, name, pageIndex) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      get().updateItem(folderId, { name: trimmed }, pageIndex);
    },

    // =========================================================================
    // Dock CRUD
    // =========================================================================

    addDockItem: (item) => {
      set((state) => {
        const exists = state.dock.some(
          (d) =>
            (item.url && d.url === item.url) ||
            (item.action && d.action === item.action) ||
            (item.id && d.id === item.id),
        );
        if (exists) return state;
        const created: DockItem = {
          ...item,
          id: item.id || createId('dock'),
        };
        return { dock: [...state.dock, created] };
      });
      persistAndScheduleSync();
    },

    removeDockItem: (id) => {
      set((state) => ({
        dock: state.dock.filter((d) => d.id !== id),
      }));
      persistAndScheduleSync();
    },

    reorderDockItems: (fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        if (
          fromIndex < 0 ||
          fromIndex >= state.dock.length ||
          toIndex < 0 ||
          toIndex >= state.dock.length
        ) {
          return state;
        }
        const next = [...state.dock];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { dock: next };
      });
      persistAndScheduleSync();
    },

    // =========================================================================
    // Search
    // =========================================================================

    setActiveEngine: (engineId) => {
      set({ activeEngineId: engineId });
      persistAndScheduleSync();
    },

    toggleSearchEngine: (engineId, enabled) => {
      set((state) => {
        const nextEngines = state.searchEngines.map((e) =>
          e.id === engineId ? { ...e, enabled: enabled ?? !e.enabled } : e,
        );
        const enabledList = nextEngines.filter((e) => e.enabled);
        if (enabledList.length === 0) return state;

        const nextActive = enabledList.some((e) => e.id === state.activeEngineId)
          ? state.activeEngineId
          : enabledList[0].id;
        return { searchEngines: nextEngines, activeEngineId: nextActive };
      });
      persistAndScheduleSync();
    },

    addCustomSearchEngine: ({ name, url, icon }) => {
      const created: SearchEngine = {
        id: createId('engine'),
        name: name.trim(),
        url: url.trim(),
        icon: icon?.trim() || undefined,
        enabled: true,
        isCustom: true,
      };
      set((state) => ({
        searchEngines: [...state.searchEngines, created],
      }));
      persistAndScheduleSync();
      return created;
    },

    removeCustomSearchEngine: (engineId) => {
      set((state) => {
        const nextEngines = state.searchEngines.filter((e) => e.id !== engineId);
        const enabledList = nextEngines.filter((e) => e.enabled);
        const nextActive = enabledList.some((e) => e.id === state.activeEngineId)
          ? state.activeEngineId
          : (enabledList[0]?.id ?? nextEngines[0]?.id ?? 'baidu');
        return { searchEngines: nextEngines, activeEngineId: nextActive };
      });
      persistAndScheduleSync();
    },

    addSearchHistory: (query) => {
      const trimmed = query.trim();
      if (!trimmed) return;
      set((state) => {
        const filtered = state.searchHistory.filter((q) => q !== trimmed);
        return { searchHistory: [trimmed, ...filtered].slice(0, 20) };
      });
      persistAndScheduleSync();
    },

    clearSearchHistory: () => {
      set({ searchHistory: [] });
      persistAndScheduleSync();
    },

    removeSearchHistoryItem: (query) => {
      set((state) => ({
        searchHistory: state.searchHistory.filter((q) => q !== query),
      }));
      persistAndScheduleSync();
    },

    // =========================================================================
    // Settings
    // =========================================================================

    updateSettings: (patch) => {
      set((state) => {
        const merged: UserSettings = {
          openMode: { ...state.settings.openMode, ...(patch.openMode ?? {}) },
          searchBar: { ...state.settings.searchBar, ...(patch.searchBar ?? {}) },
          dock: { ...state.settings.dock, ...(patch.dock ?? {}) },
          icon: { ...state.settings.icon, ...(patch.icon ?? {}) },
          clock: { ...state.settings.clock, ...(patch.clock ?? {}) },
          wallpaper: { ...state.settings.wallpaper, ...(patch.wallpaper ?? {}) },
          layout: { ...state.settings.layout, ...(patch.layout ?? {}) },
        };
        return {
          settings: sanitizeUserSettingsNumbers(merged, state.settings),
        };
      });
      persistAndScheduleSync();
    },

    setWallpaper: (wallpaper) => {
      get().updateSettings({ wallpaper });
    },

    toggleFavoriteWallpaper: (urlOrId) => {
      set((state) => {
        const exists = state.favoriteWallpapers.includes(urlOrId);
        return {
          favoriteWallpapers: exists
            ? state.favoriteWallpapers.filter((w) => w !== urlOrId)
            : [urlOrId, ...state.favoriteWallpapers],
        };
      });
      persistAndScheduleSync();
    },

    toggleLayoutMode: () => {
      const current = get().settings.layout.mode;
      get().updateSettings({
        layout: { mode: current === 'widget' ? 'minimal' : 'widget' },
      });
    },

    resetSettings: async () => {
      if (get().cloudSyncEnabled) {
        try {
          const res = await configApi.resetSettings();
          get().applyRemoteConfig(res.config, res.version, res.updatedAt);
          return;
        } catch {
          // Fall through to local reset
        }
      }
      set({ settings: createDefaultSettings() });
      persistAndScheduleSync();
    },

    resetIcons: async () => {
      if (get().cloudSyncEnabled) {
        try {
          const res = await configApi.resetIcons();
          get().applyRemoteConfig(res.config, res.version, res.updatedAt);
          return;
        } catch {
          // Fall through to local reset
        }
      }
      lastDeletedSnapshot = null;
      set({
        pages: createDefaultPages(),
        dock: createDefaultDock(),
        currentPage: 0,
      });
      persistAndScheduleSync();
    },

    // =========================================================================
    // Widgets
    // =========================================================================

    addTodo: (text, priority = 'medium') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const todo: TodoItem = {
        id: createId('todo'),
        text: trimmed,
        done: false,
        priority,
        createdAt: new Date().toISOString(),
      };
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: [todo, ...state.widgetData.todos],
        },
      }));
      persistAndScheduleSync();
    },

    toggleTodo: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
        },
      }));
      persistAndScheduleSync();
    },

    deleteTodo: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.filter((t) => t.id !== id),
        },
      }));
      persistAndScheduleSync();
    },

    updateTodo: (id, patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.map((t) => (t.id === id ? { ...t, ...patch } : t)),
        },
      }));
      persistAndScheduleSync();
    },

    addNote: (title = '新建便签', content = '', color = 'amber') => {
      const note: NoteItem = {
        id: createId('note'),
        title,
        content,
        color,
        updatedAt: new Date().toISOString(),
      };
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: [note, ...state.widgetData.notes],
        },
      }));
      persistAndScheduleSync();
      return note;
    },

    updateNote: (id, patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: state.widgetData.notes.map((n) =>
            n.id === id ? { ...n, ...patch, updatedAt: new Date().toISOString() } : n,
          ),
        },
      }));
      persistAndScheduleSync();
    },

    deleteNote: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: state.widgetData.notes.filter((n) => n.id !== id),
        },
      }));
      persistAndScheduleSync();
    },

    setWeatherCity: (city, coords) => {
      const trimmed = city.trim();
      if (!trimmed) return;
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          weatherCity: trimmed,
          weatherCoords: coords,
        },
      }));
      persistAndScheduleSync();
    },

    updatePomodoroConfig: (patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          pomodoro: sanitizePomodoroNumbers({
            ...state.widgetData.pomodoro,
            ...patch,
          }),
        },
      }));
      persistAndScheduleSync();
    },

    incrementPomodoroCount: () => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          pomodoro: sanitizePomodoroNumbers({
            ...state.widgetData.pomodoro,
            completedCount: state.widgetData.pomodoro.completedCount + 1,
          }),
        },
      }));
      persistAndScheduleSync();
    },
  };
});

// ============================================================================
// Page Lifecycle Keepalive Flush (prevents losing 800ms debounced edits on close)
// ============================================================================

function flushDirtyCloudConfigOnHide(): void {
  const state = useDesktopStore.getState();
  const token = getAuthToken();
  if (!state.cloudSyncEnabled || !token) return;
  if (!state.isDirty && !isCloudConfigDirty() && mutationSeq <= syncedSeq) return;
  if (inFlightSyncPromise) return;

  const now = Date.now();
  if (lastKeepaliveFlushSeq === mutationSeq && now - lastKeepaliveFlushAt < 2000) {
    return;
  }

  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }

  const config = state.getDesktopConfig();
  const reqBody: SaveConfigRequest = {
    config,
    expectedVersion: state.configVersion > 0 ? state.configVersion : undefined,
  };
  const serialized = JSON.stringify(reqBody);
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(serialized).length
      : serialized.length * 2;

  // Browser `keepalive: true` enforces a 64KB body cap; only use keepalive when < 60KB
  if (byteLength >= 60_000) {
    void state.syncNow();
    return;
  }

  const targetSeq = mutationSeq;
  lastKeepaliveFlushSeq = targetSeq;
  lastKeepaliveFlushAt = now;

  void fetch(buildApiUrl('/config'), {
    method: 'PUT',
    credentials: 'include',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: serialized,
  })
    .then(async (res) => {
      if (res.status === 409) {
        useDesktopStore.setState({
          cloudSyncEnabled: false,
          syncStatus: 'error',
          syncError: '检测到多端配置版本冲突，请选择合并策略',
          isDirty: true,
        });
        try {
          const latest = await configApi.get();
          configConflictHandler?.({
            remoteConfig: latest.config,
            remoteVersion: latest.version,
            remoteUpdatedAt: latest.updatedAt,
          });
        } catch {
          // ignore while hidden/unloading
        }
        return;
      }
      if (!res.ok) return;

      const payload = (await res.json()) as ApiResponse<SaveConfigResponse>;
      if (payload?.code === 0 && payload.data) {
        syncedSeq = Math.max(syncedSeq, targetSeq);
        const caughtUp = syncedSeq >= mutationSeq;
        if (caughtUp) {
          clearGuestDirtyFlag();
          clearCloudDirtyFlag();
          useDesktopStore.setState({
            configVersion: payload.data.version,
            lastSyncedAt: payload.data.updatedAt,
            syncStatus: 'synced',
            syncError: null,
            isDirty: false,
          });
        } else {
          useDesktopStore.setState({
            configVersion: payload.data.version,
            lastSyncedAt: payload.data.updatedAt,
          });
        }
      }
    })
    .catch(() => {
      // Keep webdesk_cloud_dirty = '1' in localStorage so next boot recovers unsynced changes
    });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushDirtyCloudConfigOnHide();
    }
  });
  window.addEventListener('pagehide', () => {
    flushDirtyCloudConfigOnHide();
  });
}
