import type { StateCreator } from 'zustand';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ExtensionProfile,
  FreePosition,
  ItemSize,
  NoteItem,
  NoteThemeId,
  PageLayoutMode,
  PomodoroState,
  SearchEngine,
  TodoItem,
  UserSettings,
  WallpaperSettings,
  WeatherCoords,
  WidgetData,
} from '../../../types/index.ts';
import type { BoundUserId } from '../../../utils/accountStorage.ts';
import type { PendingExtensionBookmark } from '../../../utils/extensionBridge.ts';
import { useModalStore } from '../../useModalStore.ts';
import type { ApplyRemoteConfigOptions, SyncStatus } from '../cloudSyncEngine.ts';
import type { BootContext, PreviewSourceMeta } from '../configSanitizer.ts';
import type { DeletedDesktopSnapshot } from '../itemTreeHelpers.ts';
import type { UndoSnapshot } from './undoSlice.ts';

export type ConfigImportMode = 'replace' | 'newPage' | 'themeOnly';

export type PartialUserSettings = {
  [K in keyof UserSettings]?: Partial<NonNullable<UserSettings[K]>>;
};

export interface StashedAuthenticatedRemote {
  config: DesktopConfig;
  version?: number;
  updatedAt?: string;
}

export interface DesktopRuntimeRefs {
  stashedAuthenticatedRemote: StashedAuthenticatedRemote | null;
  stashedCloudSyncIntent: boolean;
  lastDeletedSnapshot: DeletedDesktopSnapshot | null;
  notifyInfo: (
    message: string,
    options?: { duration?: number; action?: { label: string; onClick: () => void } },
  ) => void;
  notifySuccess: (message: string) => void;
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
  extra?: Record<string, unknown>;

  boundUserId: BoundUserId | null;
  cloudSyncEnabled: boolean;
  configVersion: number;
  lastSyncedAt: string | null;
  syncStatus: SyncStatus;
  syncError: string | null;
  isDirty: boolean;

  // Transient UI / Sandbox Preview State (never serialized into DesktopConfig)
  isEditMode: boolean;
  isPreviewMode: boolean;
  previewSource: PreviewSourceMeta | null;
  previewLoading: boolean;
  previewError: string | null;
  previewCustomCssApproved: boolean;

  // Global Undo Stack (transient, max 10 entries)
  undoStack: UndoSnapshot[];
  canUndo: boolean;
  pushUndoSnapshot: (label: string) => void;
  notifyUndoableAction: (message: string) => void;
  undoLastAction: () => string | null;
  clearUndoStack: () => void;

  // Helpers & Sync
  getDesktopConfig: () => DesktopConfig;
  setBoundUserId: (userId: BoundUserId | null, options?: { hydrateUserCache?: boolean }) => void;
  resetAfterLogout: (options?: {
    preserveCloudDirty?: boolean;
    purgeAccountData?: boolean;
  }) => void;
  flushLocalPersistence: () => boolean;
  setCloudSyncEnabled: (enabled: boolean) => void;
  setConfigVersion: (version: number) => void;
  syncNow: () => Promise<void>;
  applyRemoteConfig: (
    config: DesktopConfig,
    version?: number,
    updatedAt?: string,
    options?: ApplyRemoteConfigOptions,
  ) => void;
  applyCrossTabConfig: (
    config: DesktopConfig,
    meta?: { configVersion?: number; lastSyncedAt?: string | null; preserveDirty?: boolean },
  ) => void;
  hydrateFromCloud: (config: DesktopConfig, version?: number, updatedAt?: string) => void;
  importConfig: (config: DesktopConfig) => void;
  applyImportedConfig: (config: DesktopConfig, mode: ConfigImportMode, label?: string) => void;
  applyPendingExtensionBookmark: (entry: PendingExtensionBookmark) => boolean;

  // Transient Edit Mode & Preview Sandbox Controls
  setEditMode: (enabled: boolean) => void;
  toggleEditMode: () => void;
  approvePreviewCustomCss: () => void;
  applyPreviewToMyDesktop: (mode?: ConfigImportMode) => void;
  exitPreviewMode: () => void;
  enterPreviewWithConfig: (config: DesktopConfig, source: PreviewSourceMeta) => void;

  // Page Navigation & Page Management
  setCurrentPage: (index: number) => void;
  addPage: (name?: string) => number;
  renamePage: (pageIndex: number, name: string) => void;
  removeEmptyPages: () => void;
  togglePinPage: (pageId: string) => void;
  reorderPages: (fromIndex: number, toIndex: number) => void;
  clonePage: (pageIndex: number) => number;
  deletePage: (pageIndex: number, strategy?: 'merge' | 'delete') => void;
  setPageLayoutMode: (
    pageIndex: number,
    mode: PageLayoutMode,
    initialPositions?: Record<string, FreePosition>,
  ) => void;
  setPageLayoutLocked: (pageIndex: number, locked: boolean) => void;
  updatePageItemsFreePositions: (
    pageIndex: number,
    updates: Record<string, FreePosition>,
    options?: { undoLabel?: string; pushUndo?: boolean },
  ) => void;
  resetPageFreeLayout: (pageIndex: number, nextPositions: Record<string, FreePosition>) => void;

  // Desktop Item, Folder & Cross-Zone CRUD
  addItemToDesktop: (
    item: Omit<DesktopItem, 'id'> & { id?: string },
    pageIndex?: number,
  ) => DesktopItem;
  addItemsToDesktop: (items: DesktopItem[], targetPageIndex?: number) => void;
  updateItem: (itemId: string, patch: Partial<DesktopItem>, pageIndex?: number) => void;
  removeItem: (itemId: string, pageIndex?: number) => void;
  undoLastDelete: () => boolean;
  resizeItem: (itemId: string, size: ItemSize, pageIndex?: number) => void;
  reorderItems: (pageIndex: number, fromIndex: number, toIndex: number) => void;
  moveItemToPage: {
    (itemId: string, targetPageIndex: number): void;
    (itemId: string, fromPageIndex: number, toPageIndex: number): void;
  };
  mergeItemsIntoFolder: (
    pageIndex: number,
    sourceId: string,
    targetId: string,
    folderName?: string,
  ) => void;
  mergeItemsToFolder: {
    (sourceId: string, targetId: string, folderName?: string): void;
    (pageIndex: number, sourceId: string, targetId: string, folderName?: string): void;
  };
  addItemToFolder: (
    folderId: string,
    item: Omit<DesktopItem, 'id'> & { id?: string },
    pageIndex?: number,
  ) => void;
  moveItemToFolder: (
    itemId: string,
    targetFolderId: string,
    options?: { fromDock?: boolean },
  ) => boolean;
  moveItemToNewFolder: (
    itemId: string,
    folderName?: string,
    targetPageIndex?: number,
    options?: { fromDock?: boolean },
  ) => DesktopItem | null;
  removeItemFromFolder: (
    folderId: string,
    childId: string,
    moveToDesktop?: boolean,
    pageIndex?: number,
  ) => void;
  reorderFolderChildren: (folderId: string, activeId: string, overId: string) => void;
  moveItemOutOfFolder: (
    folderId: string,
    childId: string,
    targetPageIndex?: number,
    freePos?: FreePosition,
  ) => void;
  moveItemBetweenGridAndDock: (
    itemId: string,
    direction: 'toDock' | 'toGrid',
    targetIndex?: number,
    freePos?: FreePosition,
  ) => void;
  dissolveFolder: (folderId: string, pageIndex?: number) => void;
  createEmptyFolder: (name?: string, pageIndex?: number) => DesktopItem;
  renameFolder: (folderId: string, name: string, pageIndex?: number) => void;
  duplicateItem: (itemId: string, pageIndex?: number) => DesktopItem | null;
  batchMoveItems: (itemIds: string[], targetPageIndex: number) => number;
  batchMoveItemsToFolder: (itemIds: string[], targetFolderId: string) => number;
  batchGroupIntoFolder: (itemIds: string[], folderName?: string) => DesktopItem | null;
  batchRemoveItems: (itemIds: string[]) => number;
  sortCurrentPageItems: (by: 'name' | 'type') => void;

  // Dock CRUD
  addDockItem: (item: Omit<DockItem, 'id'> & { id?: string }) => void;
  updateDockItem: (id: string, patch: Partial<DockItem>) => void;
  removeDockItem: (id: string) => void;
  reorderDockItems: (fromIndex: number, toIndex: number) => void;

  // Search
  setActiveEngine: (engineId: string) => void;
  toggleSearchEngine: (engineId: string, enabled?: boolean) => void;
  addCustomSearchEngine: (engine: {
    name: string;
    url: string;
    icon?: string;
    bang?: string;
  }) => SearchEngine;
  updateSearchEngine: (id: string, patch: Partial<SearchEngine>) => void;
  reorderSearchEngines: (fromIndex: number, toIndex: number) => void;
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
  addTodo: (text: string, priority?: TodoItem['priority'], dueDate?: string) => void;
  toggleTodo: (id: string) => void;
  deleteTodo: (id: string) => void;
  updateTodo: (id: string, patch: Partial<TodoItem>) => void;
  clearCompletedTodos: () => void;
  setExtensionProfiles: (profiles: ExtensionProfile[]) => void;
  addNote: (
    title?: string,
    content?: string,
    colorOrTheme?: string,
    theme?: NoteThemeId,
  ) => NoteItem;
  updateNote: (
    id: string,
    patch: Partial<Pick<NoteItem, 'title' | 'content' | 'color' | 'theme'>>,
  ) => void;
  deleteNote: (id: string) => void;
  setWeatherCity: (city: string, coords?: WeatherCoords) => void;
  updatePomodoroConfig: (patch: Partial<PomodoroState>) => void;
  incrementPomodoroCount: () => void;
  recordPomodoroCompletion: () => void;
}

export type DesktopSliceCreator<TSlice> = StateCreator<DesktopStoreState, [], [], TSlice>;

export type { BootContext };

export function closeOpenFolderIfAutoDestroyed(destroyedFolderIds: Set<string>): void {
  if (destroyedFolderIds.size === 0) return;
  const openFolderId = useModalStore.getState().openFolderId;
  if (openFolderId && destroyedFolderIds.has(openFolderId)) {
    useModalStore.getState().closeFolder();
  }
}
