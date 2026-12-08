import { create } from 'zustand';
import { ApiError, buildApiUrl } from '@/api/client';
import { configApi, shareApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import {
  createDefaultDesktopConfig,
  createDefaultDock,
  createDefaultPages,
  createDefaultSettings,
} from '@/data/defaultPresets';
import { useModalStore } from '@/store/useModalStore';
import type {
  ApiResponse,
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ItemSize,
  NoteItem,
  NoteThemeId,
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
  isValidNoteTheme,
  normalizePinnedPages,
  parseConfigFromJson,
  sanitizeDailyHistory,
  sanitizeNoteItem,
  sanitizePlainRecord,
  sanitizeTileShell,
} from '@/utils/bookmarks';
import { applyCustomCssToDom, sanitizeCustomCss } from '@/utils/cssSafety';
import {
  getAuthToken,
  syncExtensionMetadata,
  type PendingExtensionBookmark,
} from '@/utils/extensionBridge';
import { applyCustomFont } from '@/utils/fontLoader';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { applyPotatoMode } from '@/utils/potatoMode';
import {
  clearPreviewSessionConfig,
  getPreviewPresetById,
  parsePreviewQuery,
  readPreviewSessionConfig,
  removePreviewQueryFromLocation,
  writePreviewSessionConfig,
} from '@/utils/previewSandbox';
import { applyDomThemeTokens } from '@/utils/themeTokens';

export const GUEST_CONFIG_STORAGE_KEY = 'webdesk_guest_config_v1';
export const GUEST_DIRTY_STORAGE_KEY = 'webdesk_guest_dirty';
export const CLOUD_DIRTY_STORAGE_KEY = 'webdesk_cloud_dirty';
const LEGACY_NOTE_COLORS_KEY = 'webdesk_note_colors_v1';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export type PartialUserSettings = {
  [K in keyof UserSettings]?: Partial<UserSettings[K]>;
};

export interface PreviewSourceMeta {
  kind: 'preset' | 'share';
  id: string;
  label: string;
}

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

/** Stashed cloud config when app boots in `?preview=` mode while user is logged in */
let stashedAuthenticatedRemote: {
  config: DesktopConfig;
  version?: number;
  updatedAt?: string;
} | null = null;
let stashedCloudSyncIntent = false;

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
    config: item.config ? { ...item.config } : undefined,
    shell: item.shell ? { ...item.shell } : undefined,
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

function cloneItemTreeWithFreshIds(item: DesktopItem): DesktopItem {
  return {
    ...item,
    id: createId(item.type),
    config: item.config ? { ...item.config } : undefined,
    shell: item.shell ? { ...item.shell } : undefined,
    children: item.children ? item.children.map(cloneItemTreeWithFreshIds) : undefined,
  };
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

function formatLocalTodayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

function normalizeDesktopItemMetadata(item: DesktopItem): DesktopItem {
  return {
    ...item,
    config: sanitizePlainRecord(item.config),
    shell: sanitizeTileShell(item.shell),
    children: Array.isArray(item.children)
      ? item.children.map(normalizeDesktopItemMetadata)
      : undefined,
  };
}

function normalizeDesktopPages(pages: DesktopPage[]): DesktopPage[] {
  const cleaned = pages.map((page, idx) => ({
    ...page,
    id: page.id || `page-${idx + 1}`,
    name: page.name || `第 ${idx + 1} 页`,
    pinned: page.pinned === true ? true : undefined,
    items: Array.isArray(page.items) ? page.items.map(normalizeDesktopItemMetadata) : [],
  }));
  return normalizePinnedPages(cleaned);
}

function readLegacyNoteColorsMap(): Record<string, NoteThemeId> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LEGACY_NOTE_COLORS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, NoteThemeId> = {};
    for (const [id, theme] of Object.entries(parsed)) {
      if (isValidNoteTheme(theme)) {
        out[id] = theme;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function sanitizeUserSettingsNumbers(
  settings: UserSettings,
  defaults: UserSettings = createDefaultSettings(),
): UserSettings {
  const sanitizedCustomCss =
    typeof settings.layout.customCss === 'string' && settings.layout.customCss.trim()
      ? sanitizeCustomCss(settings.layout.customCss)
      : undefined;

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
    layout: {
      ...settings.layout,
      customCss: sanitizedCustomCss || undefined,
    },
  };
}

export function sanitizePomodoroNumbers(pomodoro: PomodoroState): PomodoroState {
  const dailyHistory = sanitizeDailyHistory(pomodoro.dailyHistory);
  return {
    focusMinutes: clampInt(pomodoro.focusMinutes, 1, 240, 25),
    shortBreakMinutes: clampInt(pomodoro.shortBreakMinutes, 1, 120, 5),
    longBreakMinutes: clampInt(pomodoro.longBreakMinutes, 1, 180, 15),
    completedCount: clampInt(pomodoro.completedCount, 0, 1_000_000, 0),
    ...(dailyHistory ? { dailyHistory } : {}),
  };
}

export function sanitizeDesktopConfigNumbers(config: DesktopConfig): DesktopConfig {
  const extra = sanitizePlainRecord(config.extra);
  return {
    ...config,
    pages: normalizeDesktopPages(config.pages),
    settings: sanitizeUserSettingsNumbers(config.settings),
    widgetData: {
      ...config.widgetData,
      notes: config.widgetData.notes
        .map((n) => sanitizeNoteItem(n))
        .filter((n): n is NoteItem => n !== null),
      pomodoro: sanitizePomodoroNumbers(config.widgetData.pomodoro),
    },
    ...(extra ? { extra } : {}),
  };
}

function applyAllDomAppearanceEffects(
  settings: UserSettings,
  allowCustomCss: boolean,
): void {
  applyDomThemeTokens(settings);
  if (settings.layout.theme === 'sunset' && typeof document !== 'undefined') {
    const hour = new Date().getHours();
    const isNight = hour >= 18 || hour < 6;
    document.documentElement.classList.toggle('dark', isNight);
    document.documentElement.setAttribute('data-theme', isNight ? 'dark' : 'light');
  }
  applyPotatoMode(settings.layout.potatoMode ?? 'auto');
  applyCustomFont(settings.layout.customFontFamily, settings.layout.customFontUrl);
  applyCustomCssToDom(settings.layout.customCss, allowCustomCss);
}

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

  const legacyColors = readLegacyNoteColorsMap();
  const rawNotesSource = Array.isArray(candidate.widgetData?.notes)
    ? candidate.widgetData.notes
    : defaults.widgetData.notes;

  const mergedNotes = rawNotesSource
    .map((note) => {
      const legacyTheme = note?.id ? legacyColors[note.id] : undefined;
      return sanitizeNoteItem({
        ...note,
        theme: note?.theme ?? legacyTheme,
      });
    })
    .filter((n): n is NoteItem => n !== null);

  const mergedPages =
    Array.isArray(candidate.pages) && candidate.pages.length > 0
      ? normalizeDesktopPages(candidate.pages)
      : defaults.pages;

  const extra = sanitizePlainRecord(candidate.extra);

  return {
    pages: mergedPages,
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
      notes: mergedNotes,
      weatherCity: candidate.widgetData?.weatherCity || defaults.widgetData.weatherCity,
      weatherCoords: candidate.widgetData?.weatherCoords ?? defaults.widgetData.weatherCoords,
      pomodoro: sanitizePomodoroNumbers(rawPomodoro),
    },
    ...(extra ? { extra } : {}),
  };
}

function loadRealLocalConfig(): DesktopConfig {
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

interface BootContext {
  config: DesktopConfig;
  isPreviewMode: boolean;
  previewSource: PreviewSourceMeta | null;
  previewShareCodeToFetch: string | null;
}

function resolveInitialBootContext(): BootContext {
  const previewQuery = parsePreviewQuery();
  if (!previewQuery) {
    return {
      config: loadRealLocalConfig(),
      isPreviewMode: false,
      previewSource: null,
      previewShareCodeToFetch: null,
    };
  }

  if (previewQuery.kind === 'preset' && previewQuery.presetId) {
    const preset = getPreviewPresetById(previewQuery.presetId);
    const config = mergeWithDefaults(preset ? preset.buildConfig() : createDefaultDesktopConfig());
    writePreviewSessionConfig(config);
    return {
      config,
      isPreviewMode: true,
      previewSource: {
        kind: 'preset',
        id: previewQuery.presetId,
        label: previewQuery.label,
      },
      previewShareCodeToFetch: null,
    };
  }

  const shareCode = previewQuery.shareCode ?? previewQuery.raw.toUpperCase();
  const existingSession = readPreviewSessionConfig();
  const initialPreviewConfig = existingSession
    ? mergeWithDefaults(existingSession)
    : createDefaultDesktopConfig();

  return {
    config: initialPreviewConfig,
    isPreviewMode: true,
    previewSource: {
      kind: 'share',
      id: shareCode,
      label: previewQuery.label,
    },
    previewShareCodeToFetch: shareCode,
  };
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

function closeOpenFolderIfAutoDestroyed(destroyedFolderIds: Set<string>): void {
  if (destroyedFolderIds.size === 0) return;
  const openFolderId = useModalStore.getState().openFolderId;
  if (openFolderId && destroyedFolderIds.has(openFolderId)) {
    useModalStore.getState().closeFolder();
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
  extra?: Record<string, unknown>;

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

  // Helpers & Sync
  getDesktopConfig: () => DesktopConfig;
  setCloudSyncEnabled: (enabled: boolean) => void;
  setConfigVersion: (version: number) => void;
  syncNow: () => Promise<void>;
  applyRemoteConfig: (config: DesktopConfig, version?: number, updatedAt?: string) => void;
  importConfig: (config: DesktopConfig) => void;
  applyPendingExtensionBookmark: (entry: PendingExtensionBookmark) => void;

  // Transient Edit Mode & Preview Sandbox Controls
  setEditMode: (enabled: boolean) => void;
  toggleEditMode: () => void;
  approvePreviewCustomCss: () => void;
  applyPreviewToMyDesktop: () => void;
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
  removeItemFromFolder: (
    folderId: string,
    childId: string,
    moveToDesktop?: boolean,
    pageIndex?: number,
  ) => void;
  reorderFolderChildren: (folderId: string, activeId: string, overId: string) => void;
  moveItemOutOfFolder: (folderId: string, childId: string, targetPageIndex?: number) => void;
  moveItemBetweenGridAndDock: (
    itemId: string,
    direction: 'toDock' | 'toGrid',
    targetIndex?: number,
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

const boot = resolveInitialBootContext();
applyAllDomAppearanceEffects(boot.config.settings, !boot.isPreviewMode);
if (!boot.isPreviewMode) {
  syncExtensionMetadata(boot.config.pages);
}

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
      ...(state.extra ? { extra: state.extra } : {}),
    });

  const handleVersionConflict = async () => {
    setCloudDirtyFlag();
    set({
      cloudSyncEnabled: false,
      syncStatus: 'error',
      syncError: '检测到多端配置版本冲突，正在拉取最新云端版本',
      isDirty: true,
    });

    try {
      const latest = await configApi.get();
      if (configConflictHandler) {
        configConflictHandler({
          remoteConfig: latest.config,
          remoteVersion: latest.version,
          remoteUpdatedAt: latest.updatedAt,
        });
        toast.info('检测到云端配置已在其他设备更新，请选择冲突合并策略');
      } else {
        get().applyRemoteConfig(latest.config, latest.version, latest.updatedAt);
        set({ cloudSyncEnabled: true, syncStatus: 'synced' });
        toast.info('检测到云端配置有新版本，已自动同步最新配置');
      }
    } catch {
      toast.error('检测到云端版本冲突，但拉取最新云端配置失败，请稍后重试');
    }
  };

  const persistAndScheduleSync = () => {
    const state = get();
    const config = extractConfig(state);
    const allowCss = !state.isPreviewMode || state.previewCustomCssApproved;
    applyAllDomAppearanceEffects(config.settings, allowCss);

    // Sandbox isolation: in preview mode, write ONLY to sessionStorage; never touch localStorage, cloud, or extensionBridge
    if (state.isPreviewMode) {
      writePreviewSessionConfig(config);
      return;
    }

    mutationSeq += 1;
    saveLocalConfig(config, !state.cloudSyncEnabled);
    syncExtensionMetadata(config.pages);

    if (!state.cloudSyncEnabled) {
      if (getAuthToken()) {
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

  const performMergeItems = (
    pageIndex: number,
    sourceId: string,
    targetId: string,
    folderName = '新建文件夹',
  ) => {
    if (sourceId === targetId) return;
    set((state) => {
      const page = state.pages[pageIndex];
      if (!page) return state;
      const source = page.items.find((i) => i.id === sourceId);
      const target = page.items.find((i) => i.id === targetId);
      if (!source || !target) return state;
      // Widgets cannot be placed inside folders
      if (source.type === 'widget' || target.type === 'widget') {
        return state;
      }

      let nextItems: DesktopItem[];

      if (source.type === 'folder' && target.type === 'folder') {
        // Dual-folder merge (folder -> folder): append all source children into target folder
        const mergedChildren = [
          ...(target.children ?? []),
          ...(source.children ?? []).map((c) => ({ ...c, size: '1x1' as ItemSize })),
        ];
        const updatedTarget: DesktopItem = {
          ...target,
          children: mergedChildren,
        };
        nextItems = page.items
          .filter((i) => i.id !== sourceId)
          .map((i) => (i.id === targetId ? updatedTarget : i));
      } else if (source.type === 'folder' && target.type !== 'folder') {
        // Folder dragged onto a single item: fold target into source folder at target's slot
        const updatedFolder: DesktopItem = {
          ...source,
          children: [{ ...target, size: '1x1' }, ...(source.children ?? [])],
        };
        nextItems = page.items
          .filter((i) => i.id !== sourceId)
          .map((i) => (i.id === targetId ? updatedFolder : i));
      } else if (target.type === 'folder') {
        // Item dragged onto folder
        const updatedFolder: DesktopItem = {
          ...target,
          children: [...(target.children ?? []), { ...source, size: '1x1' }],
        };
        nextItems = page.items
          .filter((i) => i.id !== sourceId)
          .map((i) => (i.id === targetId ? updatedFolder : i));
      } else {
        // Two regular items -> create new folder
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
  };

  return {
    pages: boot.config.pages,
    currentPage: 0,
    dock: boot.config.dock,
    searchEngines: boot.config.searchEngines,
    activeEngineId: boot.config.activeEngineId,
    searchHistory: boot.config.searchHistory,
    settings: boot.config.settings,
    favoriteWallpapers: boot.config.favoriteWallpapers,
    widgetData: boot.config.widgetData,
    extra: boot.config.extra,

    cloudSyncEnabled: false,
    configVersion: 0,
    lastSyncedAt: null,
    syncStatus: 'idle',
    syncError: null,
    isDirty: boot.isPreviewMode ? false : isGuestConfigDirty() || isCloudConfigDirty(),

    isEditMode: false,
    isPreviewMode: boot.isPreviewMode,
    previewSource: boot.previewSource,
    previewLoading: Boolean(boot.previewShareCodeToFetch),
    previewError: null,
    previewCustomCssApproved: false,

    getDesktopConfig: () => extractConfig(get()),

    setCloudSyncEnabled: (enabled) => {
      if (get().isPreviewMode) {
        stashedCloudSyncIntent = enabled;
        return;
      }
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
      if (get().isPreviewMode || !get().cloudSyncEnabled) return;
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }

      if (inFlightSyncPromise) {
        await inFlightSyncPromise;
        if (!get().isPreviewMode && get().cloudSyncEnabled && mutationSeq > syncedSeq) {
          return get().syncNow();
        }
        return;
      }

      const runSyncLoop = async () => {
        let firstIteration = true;

        while (
          !get().isPreviewMode &&
          get().cloudSyncEnabled &&
          (firstIteration || mutationSeq > syncedSeq)
        ) {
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
      if (get().isPreviewMode) {
        stashedAuthenticatedRemote = { config: remote, version, updatedAt };
        if (version !== undefined) {
          set({ configVersion: version });
        }
        return;
      }

      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }
      const merged = mergeWithDefaults(remote);
      lastDeletedSnapshot = null;
      syncedSeq = mutationSeq;
      applyAllDomAppearanceEffects(merged.settings, true);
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
        extra: merged.extra,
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
        extra: merged.extra,
      });
      persistAndScheduleSync();
    },

    applyPendingExtensionBookmark: (entry) => {
      if (get().isPreviewMode) return;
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
    // Transient Edit Mode & Sandbox Preview Controls
    // =========================================================================

    setEditMode: (enabled) => {
      set({ isEditMode: enabled });
      if (useModalStore.getState().isEditMode !== enabled) {
        useModalStore.getState().setEditMode(enabled);
      }
    },

    toggleEditMode: () => {
      const next = !get().isEditMode;
      set({ isEditMode: next });
      if (useModalStore.getState().isEditMode !== next) {
        useModalStore.getState().setEditMode(next);
      }
    },

    approvePreviewCustomCss: () => {
      set({ previewCustomCssApproved: true });
      applyCustomCssToDom(get().settings.layout.customCss, true);
    },

    applyPreviewToMyDesktop: () => {
      const state = get();
      if (!state.isPreviewMode) return;
      clearPreviewSessionConfig();
      removePreviewQueryFromLocation();
      stashedAuthenticatedRemote = null;

      const shouldEnableCloud = stashedCloudSyncIntent || Boolean(getAuthToken());
      stashedCloudSyncIntent = false;

      set({
        isPreviewMode: false,
        previewSource: null,
        previewLoading: false,
        previewError: null,
        previewCustomCssApproved: true,
        cloudSyncEnabled: shouldEnableCloud,
      });

      persistAndScheduleSync();
      toast.success('已将该预览主题应用到您的桌面');
    },

    exitPreviewMode: () => {
      if (!get().isPreviewMode) return;
      clearPreviewSessionConfig();
      removePreviewQueryFromLocation();

      const stashedRemote = stashedAuthenticatedRemote;
      const shouldEnableCloud = stashedCloudSyncIntent;
      stashedAuthenticatedRemote = null;
      stashedCloudSyncIntent = false;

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
        const realLocal = loadRealLocalConfig();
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
          isDirty: isGuestConfigDirty() || isCloudConfigDirty(),
        });
      }
    },

    enterPreviewWithConfig: (rawConfig, source) => {
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }
      if (get().cloudSyncEnabled) {
        stashedCloudSyncIntent = true;
      }
      const sanitized = mergeWithDefaults(parseConfigFromJson(JSON.stringify(rawConfig)));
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

    // =========================================================================
    // Page Navigation & Management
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
        const filtered = state.pages.filter(
          (p, idx) => idx === 0 || p.pinned === true || p.items.length > 0,
        );
        const safePages = filtered.length > 0 ? filtered : [state.pages[0]];
        return {
          pages: safePages,
          currentPage: Math.min(state.currentPage, safePages.length - 1),
        };
      });
      persistAndScheduleSync();
    },

    togglePinPage: (pageId) => {
      set((state) => {
        const targetIdx = state.pages.findIndex((p) => p.id === pageId);
        if (targetIdx === -1) return state;

        const targetPage = state.pages[targetIdx];
        if (targetPage.pinned) {
          return {
            pages: state.pages.map((p) =>
              p.id === pageId ? { ...p, pinned: undefined } : p,
            ),
          };
        }

        const pinnedPage: DesktopPage = {
          ...targetPage,
          pinned: true,
        };
        const others = state.pages
          .filter((p) => p.id !== pageId)
          .map((p) => (p.pinned ? { ...p, pinned: undefined } : p));

        return {
          pages: [pinnedPage, ...others],
          currentPage: 0,
        };
      });
      persistAndScheduleSync();
    },

    reorderPages: (fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        const total = state.pages.length;
        if (fromIndex < 0 || fromIndex >= total || toIndex < 0 || toIndex >= total) {
          return state;
        }

        const hasPinnedHome = state.pages[0]?.pinned === true;
        // Locked pinned page at index 0 cannot be moved away, nor can another page displace index 0
        if (hasPinnedHome && fromIndex === 0) {
          return state;
        }
        const effectiveTo = hasPinnedHome ? Math.max(1, toIndex) : toIndex;
        if (fromIndex === effectiveTo) return state;

        const activePageId = state.pages[state.currentPage]?.id;
        const nextPages = [...state.pages];
        const [moved] = nextPages.splice(fromIndex, 1);
        nextPages.splice(effectiveTo, 0, moved);

        const normalized = normalizePinnedPages(nextPages);
        const nextCurrent = activePageId
          ? Math.max(
              0,
              normalized.findIndex((p) => p.id === activePageId),
            )
          : Math.min(state.currentPage, normalized.length - 1);

        return {
          pages: normalized,
          currentPage: nextCurrent,
        };
      });
      persistAndScheduleSync();
    },

    clonePage: (pageIndex) => {
      const state = get();
      const sourcePage = state.pages[pageIndex];
      if (!sourcePage) return state.currentPage;

      const clonedPage: DesktopPage = {
        id: createId('page'),
        name: `${sourcePage.name} 副本`,
        pinned: undefined,
        items: sourcePage.items.map(cloneItemTreeWithFreshIds),
      };

      const insertAt = pageIndex + 1;
      set((prev) => {
        const nextPages = [...prev.pages];
        nextPages.splice(insertAt, 0, clonedPage);
        return {
          pages: normalizePinnedPages(nextPages),
          currentPage: insertAt,
        };
      });
      persistAndScheduleSync();
      return insertAt;
    },

    deletePage: (pageIndex, strategy = 'delete') => {
      const prevState = get();
      if (prevState.pages.length <= 1) {
        toast.info('至少需要保留一个桌面分页');
        return;
      }
      const targetPage = prevState.pages[pageIndex];
      if (!targetPage) return;
      if (targetPage.pinned) {
        toast.info('首屏锁定主页不可直接删除，请先取消锁定');
        return;
      }

      lastDeletedSnapshot = {
        itemName: targetPage.name,
        isFolder: false,
        pages: clonePagesSnapshot(prevState.pages),
        dock: cloneDockSnapshot(prevState.dock),
        currentPage: prevState.currentPage,
        createdAt: Date.now(),
      };

      set((state) => {
        if (state.pages.length <= 1) return state;
        const pageToDelete = state.pages[pageIndex];
        if (!pageToDelete || pageToDelete.pinned) return state;

        const remaining = state.pages.filter((_, idx) => idx !== pageIndex);
        if (strategy === 'merge' && pageToDelete.items.length > 0 && remaining.length > 0) {
          const mergeTargetIdx = Math.max(0, Math.min(pageIndex - 1, remaining.length - 1));
          remaining[mergeTargetIdx] = {
            ...remaining[mergeTargetIdx],
            items: [...remaining[mergeTargetIdx].items, ...pageToDelete.items],
          };
        }

        const normalized = normalizePinnedPages(remaining);
        const nextCurrent = Math.max(
          0,
          Math.min(
            state.currentPage > pageIndex ? state.currentPage - 1 : state.currentPage,
            normalized.length - 1,
          ),
        );

        return {
          pages: normalized,
          currentPage: nextCurrent,
        };
      });
      persistAndScheduleSync();
    },

    // =========================================================================
    // Desktop Item, Folder & Cross-Zone CRUD
    // =========================================================================

    addItemToDesktop: (item, pageIndex) => {
      const targetIdx = pageIndex ?? get().currentPage;
      const created: DesktopItem = normalizeDesktopItemMetadata({
        ...item,
        id: item.id || createId(item.type),
      });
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
      const prepared: DesktopItem[] = items.map((item) =>
        normalizeDesktopItemMetadata({
          ...item,
          id: item.id || createId(item.type),
          size: item.size || '1x1',
        }),
      );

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
              return normalizeDesktopItemMetadata({ ...item, ...patch });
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

      const destroyedFolders = new Set<string>();

      set((state) => {
        const filterList = (items: DesktopItem[]): DesktopItem[] =>
          items
            .filter((item) => item.id !== itemId)
            .map((item) => {
              if (item.type === 'folder' && item.children) {
                const nextChildren = item.children.filter((c) => c.id !== itemId);
                return { ...item, children: nextChildren };
              }
              return item;
            })
            .filter((item) => {
              // Auto-destroy folder if deleting its child made it empty
              if (
                item.type === 'folder' &&
                Array.isArray(item.children) &&
                item.children.length === 0 &&
                targetItem.id !== item.id
              ) {
                // Only auto-destroy folders that previously had children and just became empty
                const hadChild = state.pages.some((p) =>
                  p.items.some(
                    (orig) =>
                      orig.id === item.id && (orig.children?.length ?? 0) > 0,
                  ),
                );
                if (hadChild) {
                  destroyedFolders.add(item.id);
                  return false;
                }
              }
              return true;
            });

        const pages = state.pages.map((page, idx) =>
          pageIndex === undefined || idx === pageIndex
            ? { ...page, items: filterList(page.items) }
            : page,
        );
        return { pages };
      });
      closeOpenFolderIfAutoDestroyed(destroyedFolders);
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

    moveItemToPage: (
      itemId: string,
      pageOrFromIndex: number,
      maybeToPageIndex?: number,
    ) => {
      const destroyedFolders = new Set<string>();

      set((state) => {
        let fromPageIndex = -1;
        let sourceFolderId: string | null = null;
        let movingItem: DesktopItem | null = null;
        const toPageIndex =
          maybeToPageIndex !== undefined ? maybeToPageIndex : pageOrFromIndex;

        if (toPageIndex < 0 || toPageIndex >= state.pages.length) {
          return state;
        }

        const searchPages =
          maybeToPageIndex !== undefined ? [pageOrFromIndex] : state.pages.map((_, i) => i);

        for (const pIdx of searchPages) {
          const p = state.pages[pIdx];
          if (!p) continue;
          const topHit = p.items.find((it) => it.id === itemId);
          if (topHit) {
            fromPageIndex = pIdx;
            movingItem = topHit;
            break;
          }
          for (const it of p.items) {
            if (it.type === 'folder' && it.children) {
              const childHit = it.children.find((c) => c.id === itemId);
              if (childHit) {
                fromPageIndex = pIdx;
                sourceFolderId = it.id;
                movingItem = { ...childHit, size: '1x1' };
                break;
              }
            }
          }
          if (movingItem) break;
        }

        if (!movingItem || fromPageIndex === -1) return state;
        if (fromPageIndex === toPageIndex && !sourceFolderId) return state;

        const pages = state.pages.map((p, idx) => {
          let nextItems = p.items;

          if (idx === fromPageIndex) {
            if (sourceFolderId) {
              nextItems = nextItems
                .map((it) => {
                  if (it.id === sourceFolderId && it.type === 'folder') {
                    const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                    if (remaining.length === 0) {
                      destroyedFolders.add(it.id);
                    }
                    return { ...it, children: remaining };
                  }
                  return it;
                })
                .filter((it) => !destroyedFolders.has(it.id));
            } else {
              nextItems = nextItems.filter((it) => it.id !== itemId);
            }
          }

          if (idx === toPageIndex) {
            nextItems = [...nextItems, movingItem];
          }

          return nextItems === p.items ? p : { ...p, items: nextItems };
        });

        return { pages, currentPage: toPageIndex };
      });

      closeOpenFolderIfAutoDestroyed(destroyedFolders);
      persistAndScheduleSync();
    },

    mergeItemsIntoFolder: (pageIndex, sourceId, targetId, folderName = '新建文件夹') => {
      performMergeItems(pageIndex, sourceId, targetId, folderName);
    },

    mergeItemsToFolder: (
      arg0: number | string,
      arg1: string,
      arg2?: string,
      arg3?: string,
    ) => {
      if (typeof arg0 === 'number') {
        performMergeItems(arg0, arg1, arg2 ?? '', arg3 ?? '新建文件夹');
      } else {
        const pages = get().pages;
        const detectedPageIdx = pages.findIndex((p) =>
          p.items.some((it) => it.id === arg0 || it.id === arg1),
        );
        performMergeItems(
          detectedPageIdx >= 0 ? detectedPageIdx : get().currentPage,
          arg0,
          arg1,
          arg2 ?? '新建文件夹',
        );
      }
    },

    addItemToFolder: (folderId, item, pageIndex) => {
      const child: DesktopItem = normalizeDesktopItemMetadata({
        ...item,
        id: item.id || createId(item.type),
        size: '1x1',
      });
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

      const destroyedFolders = new Set<string>();

      set((state) => {
        const pages = state.pages.map((page, idx) => {
          if (pageIndex !== undefined && idx !== pageIndex) return page;
          const folder = page.items.find((it) => it.id === folderId && it.type === 'folder');
          if (!folder) return page;
          const extracted = folder.children?.find((c) => c.id === childId);
          const remainingChildren = (folder.children ?? []).filter((c) => c.id !== childId);

          let nextItems: DesktopItem[];
          if (remainingChildren.length === 0) {
            // Auto-destroy empty folder!
            destroyedFolders.add(folderId);
            nextItems = page.items.filter((it) => it.id !== folderId);
          } else {
            nextItems = page.items.map((it) =>
              it.id === folderId ? { ...it, children: remainingChildren } : it,
            );
          }

          if (moveToDesktop && extracted) {
            nextItems = [...nextItems, { ...extracted, size: '1x1' }];
          }
          return { ...page, items: nextItems };
        });
        return { pages };
      });

      closeOpenFolderIfAutoDestroyed(destroyedFolders);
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

    reorderFolderChildren: (folderId, activeId, overId) => {
      if (!activeId || !overId || activeId === overId) return;
      set((state) => {
        let changed = false;
        const pages = state.pages.map((page) => {
          const folderIdx = page.items.findIndex(
            (it) => it.id === folderId && it.type === 'folder',
          );
          if (folderIdx === -1) return page;

          const folder = page.items[folderIdx];
          const children = folder.children ?? [];
          const fromIdx = children.findIndex((c) => c.id === activeId);
          const toIdx = children.findIndex((c) => c.id === overId);
          if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return page;

          changed = true;
          const nextChildren = [...children];
          const [moved] = nextChildren.splice(fromIdx, 1);
          nextChildren.splice(toIdx, 0, moved);

          const nextItems = page.items.map((it, i) =>
            i === folderIdx ? { ...it, children: nextChildren } : it,
          );
          return { ...page, items: nextItems };
        });
        return changed ? { pages } : state;
      });
      persistAndScheduleSync();
    },

    moveItemOutOfFolder: (folderId, childId, targetPageIndex) => {
      const destroyedFolders = new Set<string>();

      set((state) => {
        let folderPageIdx = -1;
        let extractedChild: DesktopItem | undefined;

        for (let i = 0; i < state.pages.length; i += 1) {
          const folder = state.pages[i].items.find(
            (it) => it.id === folderId && it.type === 'folder',
          );
          if (folder) {
            extractedChild = folder.children?.find((c) => c.id === childId);
            if (extractedChild) {
              folderPageIdx = i;
              break;
            }
          }
        }

        if (!extractedChild || folderPageIdx === -1) return state;

        const destPageIdx =
          targetPageIndex !== undefined
            ? Math.max(0, Math.min(targetPageIndex, state.pages.length - 1))
            : folderPageIdx;

        const pages = state.pages.map((page, idx) => {
          let nextItems = page.items;

          if (idx === folderPageIdx) {
            const folder = nextItems.find((it) => it.id === folderId && it.type === 'folder');
            if (folder) {
              const remaining = (folder.children ?? []).filter((c) => c.id !== childId);
              if (remaining.length === 0) {
                destroyedFolders.add(folderId);
                nextItems = nextItems.filter((it) => it.id !== folderId);
              } else {
                nextItems = nextItems.map((it) =>
                  it.id === folderId ? { ...it, children: remaining } : it,
                );
              }
            }
          }

          if (idx === destPageIdx) {
            nextItems = [...nextItems, { ...extractedChild, size: '1x1' as ItemSize }];
          }

          return nextItems === page.items ? page : { ...page, items: nextItems };
        });

        return { pages };
      });

      closeOpenFolderIfAutoDestroyed(destroyedFolders);
      persistAndScheduleSync();
    },

    moveItemBetweenGridAndDock: (itemId, direction, targetIndex) => {
      const destroyedFolders = new Set<string>();

      set((state) => {
        if (direction === 'toDock') {
          let sourceItem: DesktopItem | null = null;
          let sourcePageIdx = -1;
          let sourceFolderId: string | null = null;

          for (let pIdx = 0; pIdx < state.pages.length; pIdx += 1) {
            const page = state.pages[pIdx];
            const top = page.items.find((it) => it.id === itemId);
            if (top) {
              sourceItem = top;
              sourcePageIdx = pIdx;
              break;
            }
            for (const it of page.items) {
              if (it.type === 'folder' && it.children) {
                const child = it.children.find((c) => c.id === itemId);
                if (child) {
                  sourceItem = child;
                  sourcePageIdx = pIdx;
                  sourceFolderId = it.id;
                  break;
                }
              }
            }
            if (sourceItem) break;
          }

          if (
            !sourceItem ||
            sourcePageIdx === -1 ||
            (sourceItem.type !== 'link' &&
              sourceItem.type !== 'system' &&
              sourceItem.type !== 'tool')
          ) {
            return state;
          }

          const newDockItem: DockItem = {
            id: sourceItem.id,
            type: sourceItem.type,
            name: sourceItem.name,
            url: sourceItem.url,
            icon: sourceItem.icon,
            iconText: sourceItem.iconText,
            bgColor: sourceItem.bgColor,
            action: sourceItem.action,
          };

          const pages = state.pages.map((p, idx) => {
            if (idx !== sourcePageIdx) return p;
            if (sourceFolderId) {
              const nextItems = p.items
                .map((it) => {
                  if (it.id === sourceFolderId && it.type === 'folder') {
                    const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                    if (remaining.length === 0) {
                      destroyedFolders.add(it.id);
                    }
                    return { ...it, children: remaining };
                  }
                  return it;
                })
                .filter((it) => !destroyedFolders.has(it.id));
              return { ...p, items: nextItems };
            }
            return { ...p, items: p.items.filter((it) => it.id !== itemId) };
          });

          const filteredDock = state.dock.filter((d) => d.id !== newDockItem.id);
          const nextDock = [...filteredDock];
          if (targetIndex !== undefined && Number.isFinite(targetIndex)) {
            const insertIdx = Math.max(0, Math.min(Math.round(targetIndex), nextDock.length));
            nextDock.splice(insertIdx, 0, newDockItem);
          } else {
            nextDock.push(newDockItem);
          }

          return { pages, dock: nextDock };
        }

        // direction === 'toGrid'
        const dockItem = state.dock.find((d) => d.id === itemId);
        if (!dockItem) return state;

        const gridItem: DesktopItem = {
          id: dockItem.id,
          type: dockItem.type,
          name: dockItem.name,
          size: '1x1',
          url: dockItem.url,
          icon: dockItem.icon,
          iconText: dockItem.iconText,
          bgColor: dockItem.bgColor,
          action: dockItem.action,
        };

        const safePageIdx = Math.max(0, Math.min(state.currentPage, state.pages.length - 1));
        const pages = state.pages.map((p, idx) => {
          if (idx !== safePageIdx) return p;
          const withoutDup = p.items.filter((it) => it.id !== gridItem.id);
          const nextItems = [...withoutDup];
          if (targetIndex !== undefined && Number.isFinite(targetIndex)) {
            const insertIdx = Math.max(0, Math.min(Math.round(targetIndex), nextItems.length));
            nextItems.splice(insertIdx, 0, gridItem);
          } else {
            nextItems.push(gridItem);
          }
          return { ...p, items: nextItems };
        });

        return {
          pages,
          dock: state.dock.filter((d) => d.id !== itemId),
        };
      });

      closeOpenFolderIfAutoDestroyed(destroyedFolders);
      persistAndScheduleSync();
    },

    dissolveFolder: (folderId, pageIndex) => {
      const destroyedFolders = new Set<string>([folderId]);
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
      closeOpenFolderIfAutoDestroyed(destroyedFolders);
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
      if (!get().isPreviewMode && get().cloudSyncEnabled) {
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
      if (!get().isPreviewMode && get().cloudSyncEnabled) {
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

    addNote: (title = '新建便签', content = '', color = 'amber', theme) => {
      const resolvedTheme: NoteThemeId =
        theme ?? (isValidNoteTheme(color) ? color : 'amber');
      const note: NoteItem = {
        id: createId('note'),
        title,
        content,
        color,
        theme: resolvedTheme,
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
          notes: state.widgetData.notes.map((n) => {
            if (n.id !== id) return n;
            const nextTheme: NoteThemeId | undefined =
              patch.theme ??
              (isValidNoteTheme(patch.color) ? patch.color : n.theme);
            const nextColor = patch.color ?? (patch.theme ? patch.theme : n.color);
            return {
              ...n,
              ...patch,
              color: nextColor,
              theme: nextTheme,
              updatedAt: new Date().toISOString(),
            };
          }),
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
      get().recordPomodoroCompletion();
    },

    recordPomodoroCompletion: () => {
      const todayKey = formatLocalTodayKey();
      set((state) => {
        const prev = state.widgetData.pomodoro;
        const prevDaily = prev.dailyHistory ?? {};
        const nextDaily: Record<string, number> = {
          ...prevDaily,
          [todayKey]: (prevDaily[todayKey] ?? 0) + 1,
        };
        return {
          widgetData: {
            ...state.widgetData,
            pomodoro: sanitizePomodoroNumbers({
              ...prev,
              completedCount: prev.completedCount + 1,
              dailyHistory: nextDaily,
            }),
          },
        };
      });
      persistAndScheduleSync();
    },
  };
});

// Keep transient `isEditMode` synchronized if toggled from `useModalStore` directly
useModalStore.subscribe((modalState, prevModalState) => {
  if (modalState.isEditMode !== prevModalState.isEditMode) {
    if (useDesktopStore.getState().isEditMode !== modalState.isEditMode) {
      useDesktopStore.setState({ isEditMode: modalState.isEditMode });
    }
  }
});

// Auto-hydrate `?preview=<shareCode>` asynchronously via shareApi + parseConfigFromJson sanitizer
if (typeof window !== 'undefined' && boot.isPreviewMode && boot.previewShareCodeToFetch) {
  const code = boot.previewShareCodeToFetch;
  void shareApi
    .get(code)
    .then((res) => {
      const state = useDesktopStore.getState();
      if (!state.isPreviewMode || state.previewSource?.id !== code) return;
      const sanitized = parseConfigFromJson(JSON.stringify(res.config));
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
      const msg =
        err instanceof Error ? err.message : '分享桌面短码已过期或不存在';
      useDesktopStore.setState({
        previewLoading: false,
        previewError: msg,
      });
      toast.error(msg);
    });
}

// ============================================================================
// Page Lifecycle Keepalive Flush (prevents losing 800ms debounced edits on close)
// ============================================================================

function flushDirtyCloudConfigOnHide(): void {
  const state = useDesktopStore.getState();
  if (state.isPreviewMode) return;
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
