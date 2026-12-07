import { create } from 'zustand';
import { configApi } from '@/api/endpoints';
import {
  createDefaultDesktopConfig,
  createDefaultDock,
  createDefaultPages,
  createDefaultSettings,
} from '@/data/defaultPresets';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ItemSize,
  NoteItem,
  PomodoroState,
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
  syncExtensionMetadata,
  type PendingExtensionBookmark,
} from '@/utils/extensionBridge';

export const GUEST_CONFIG_STORAGE_KEY = 'webdesk_guest_config_v1';
export const GUEST_DIRTY_STORAGE_KEY = 'webdesk_guest_dirty';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export type PartialUserSettings = {
  [K in keyof UserSettings]?: Partial<UserSettings[K]>;
};

let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function applyDomTokens(settings: UserSettings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--bg-filter', `${settings.wallpaper.blur}px`);
  root.style.setProperty('--bg-mask', String(settings.wallpaper.maskOpacity));
  const dotsBottom =
    settings.dock.visible && !settings.dock.autoHide ? settings.dock.iconSize + 36 : 24;
  root.style.setProperty('--dots-bottom', `${dotsBottom}px`);

  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const shouldDark =
    settings.layout.theme === 'dark' ||
    (settings.layout.theme === 'auto' && prefersDark);

  root.classList.toggle('dark', shouldDark);
  root.setAttribute('data-theme', shouldDark ? 'dark' : 'light');
}

function mergeWithDefaults(candidate: Partial<DesktopConfig> | null | undefined): DesktopConfig {
  const defaults = createDefaultDesktopConfig();
  if (!candidate || typeof candidate !== 'object') {
    return defaults;
  }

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
    settings: {
      openMode: { ...defaults.settings.openMode, ...(candidate.settings?.openMode ?? {}) },
      searchBar: { ...defaults.settings.searchBar, ...(candidate.settings?.searchBar ?? {}) },
      dock: { ...defaults.settings.dock, ...(candidate.settings?.dock ?? {}) },
      icon: { ...defaults.settings.icon, ...(candidate.settings?.icon ?? {}) },
      clock: { ...defaults.settings.clock, ...(candidate.settings?.clock ?? {}) },
      wallpaper: { ...defaults.settings.wallpaper, ...(candidate.settings?.wallpaper ?? {}) },
      layout: { ...defaults.settings.layout, ...(candidate.settings?.layout ?? {}) },
    },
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
      pomodoro: {
        ...defaults.widgetData.pomodoro,
        ...(candidate.widgetData?.pomodoro ?? {}),
      },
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

function saveLocalConfig(config: DesktopConfig, markGuestDirty: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_CONFIG_STORAGE_KEY, JSON.stringify(config));
    if (markGuestDirty) {
      window.localStorage.setItem(GUEST_DIRTY_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function isGuestConfigDirty(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(GUEST_DIRTY_STORAGE_KEY) === '1';
}

export function clearGuestDirtyFlag(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(GUEST_DIRTY_STORAGE_KEY);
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
  updateItem: (itemId: string, patch: Partial<DesktopItem>, pageIndex?: number) => void;
  removeItem: (itemId: string, pageIndex?: number) => void;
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
  addNote: (title?: string, content?: string) => NoteItem;
  updateNote: (id: string, patch: Partial<Pick<NoteItem, 'title' | 'content'>>) => void;
  deleteNote: (id: string) => void;
  setWeatherCity: (city: string, coords?: WeatherCoords) => void;
  updatePomodoroConfig: (patch: Partial<PomodoroState>) => void;
  incrementPomodoroCount: () => void;
}

const initialConfig = loadInitialConfig();
applyDomTokens(initialConfig.settings);
syncExtensionMetadata(initialConfig.pages);

export const useDesktopStore = create<DesktopStoreState>((set, get) => {
  const extractConfig = (state: DesktopStoreState): DesktopConfig => ({
    pages: state.pages,
    dock: state.dock,
    searchEngines: state.searchEngines,
    activeEngineId: state.activeEngineId,
    searchHistory: state.searchHistory,
    settings: state.settings,
    favoriteWallpapers: state.favoriteWallpapers,
    widgetData: state.widgetData,
  });

  const persistAndScheduleSync = () => {
    const state = get();
    const config = extractConfig(state);
    applyDomTokens(config.settings);
    saveLocalConfig(config, !state.cloudSyncEnabled);
    syncExtensionMetadata(config.pages);

    if (!state.cloudSyncEnabled) {
      set({ isDirty: true, syncStatus: 'idle' });
      return;
    }

    set({ isDirty: true, syncStatus: 'syncing', syncError: null });
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
    }
    syncDebounceTimer = setTimeout(() => {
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
    isDirty: isGuestConfigDirty(),

    getDesktopConfig: () => extractConfig(get()),

    setCloudSyncEnabled: (enabled) => {
      set({
        cloudSyncEnabled: enabled,
        syncStatus: enabled ? get().syncStatus : 'idle',
      });
    },

    syncNow: async () => {
      const state = get();
      if (!state.cloudSyncEnabled) return;
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }

      set({ syncStatus: 'syncing', syncError: null });
      try {
        const config = extractConfig(get());
        const res = await configApi.save({ config });
        clearGuestDirtyFlag();
        set({
          configVersion: res.version,
          lastSyncedAt: res.updatedAt,
          syncStatus: 'synced',
          syncError: null,
          isDirty: false,
        });
      } catch (err) {
        set({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : '云同步失败',
        });
      }
    },

    applyRemoteConfig: (remote, version, updatedAt) => {
      const merged = mergeWithDefaults(remote);
      applyDomTokens(merged.settings);
      saveLocalConfig(merged, false);
      clearGuestDirtyFlag();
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
        // Avoid duplicates by URL or action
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
        // Ensure at least one engine remains enabled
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
      set((state) => ({
        settings: {
          openMode: { ...state.settings.openMode, ...(patch.openMode ?? {}) },
          searchBar: { ...state.settings.searchBar, ...(patch.searchBar ?? {}) },
          dock: { ...state.settings.dock, ...(patch.dock ?? {}) },
          icon: { ...state.settings.icon, ...(patch.icon ?? {}) },
          clock: { ...state.settings.clock, ...(patch.clock ?? {}) },
          wallpaper: { ...state.settings.wallpaper, ...(patch.wallpaper ?? {}) },
          layout: { ...state.settings.layout, ...(patch.layout ?? {}) },
        },
      }));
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

    addNote: (title = '新建便签', content = '') => {
      const note: NoteItem = {
        id: createId('note'),
        title,
        content,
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
          pomodoro: {
            ...state.widgetData.pomodoro,
            ...patch,
          },
        },
      }));
      persistAndScheduleSync();
    },

    incrementPomodoroCount: () => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          pomodoro: {
            ...state.widgetData.pomodoro,
            completedCount: state.widgetData.pomodoro.completedCount + 1,
          },
        },
      }));
      persistAndScheduleSync();
    },
  };
});
