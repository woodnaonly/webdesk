import { isItemSize, isWidgetType } from '@webdesk/shared';
import {
  BOOT_PRESETS,
  type BootPresetsSource,
  type RawBootDockItem,
  type RawBootNoteItem,
  type RawBootPresetItem,
  type RawBootPresetPage,
} from './bootPresets.ts';
import { ICON_FALLBACK_COLORS, pickFallbackColor } from './constants.ts';
import { sanitizePlainRecord } from '../utils/tileStyleSafety.ts';
import {
  isItemType,
  isSystemAction,
  type DesktopConfig,
  type DesktopItem,
  type DesktopPage,
  type DirectoryCategory,
  type DirectoryLink,
  type DockItem,
  type ItemSize,
  type ItemType,
  type LayoutMode,
  type NoteItem,
  type NoteThemeId,
  type PresetsFile,
  type RoleCategory,
  type SearchEngine,
  type SystemAction,
  type ThemeMode,
  type TileShellStyle,
  type TodoItem,
  type UserSettings,
  type WallpaperItem,
  type WallpaperType,
  type WidgetData,
  type WidgetType,
} from '../types/index.ts';

export { ICON_FALLBACK_COLORS, pickFallbackColor };

export type RawPresetItem = RawBootPresetItem;
export type RawPresetPage = RawBootPresetPage;

interface RawWallpaperItem {
  id: string;
  category: string;
  type: string;
  title: string;
  url: string;
  thumbnail?: string | null;
  fallbackColor?: string | null;
  copyright?: string | null;
  sortOrder?: number;
}

interface RawFullPresetsShape extends BootPresetsSource {
  categories: DirectoryCategory[];
  roles: RoleCategory[];
  directoryLinks: DirectoryLink[];
  solidWallpapers: RawWallpaperItem[];
  curatedWallpapers: RawWallpaperItem[];
}

const VALID_DOCK_TYPES = {
  link: true,
  system: true,
  tool: true,
} as const satisfies Record<DockItem['type'], true>;

const VALID_WALLPAPER_TYPES = {
  image: true,
  solid: true,
  gradient: true,
  bing: true,
} as const satisfies Record<WallpaperType, true>;

const VALID_WALLPAPER_ITEM_TYPES = {
  image: true,
  solid: true,
  gradient: true,
} as const satisfies Record<WallpaperItem['type'], true>;

const VALID_LAYOUT_MODES = {
  widget: true,
  minimal: true,
} as const satisfies Record<LayoutMode, true>;

const VALID_THEME_MODES = {
  light: true,
  dark: true,
  auto: true,
  sunset: true,
} as const satisfies Record<ThemeMode, true>;

const VALID_TODO_PRIORITIES = {
  low: true,
  medium: true,
  high: true,
} as const satisfies Record<NonNullable<TodoItem['priority']>, true>;

const VALID_NOTE_THEMES = {
  amber: true,
  sky: true,
  emerald: true,
  rose: true,
  slate: true,
} as const satisfies Record<NoteThemeId, true>;

function hasOwnKey<T extends Record<string, true>>(
  map: T,
  key: string | undefined,
): key is keyof T & string {
  return typeof key === 'string' && Object.hasOwn(map, key);
}

export function toItemType(value: string): ItemType {
  return isItemType(value) ? value : 'link';
}

export function toItemSize(value: string): ItemSize {
  return isItemSize(value) ? value : '1x1';
}

export function toWidgetType(value?: string): WidgetType | undefined {
  return isWidgetType(value) ? value : undefined;
}

export function toSystemAction(value?: string): SystemAction | undefined {
  return isSystemAction(value) ? value : undefined;
}

function toDockType(value: string): DockItem['type'] {
  return hasOwnKey(VALID_DOCK_TYPES, value) ? value : 'link';
}

function toWallpaperType(value: string): WallpaperType {
  return hasOwnKey(VALID_WALLPAPER_TYPES, value) ? value : 'image';
}

function toWallpaperItemType(value: string): WallpaperItem['type'] {
  return hasOwnKey(VALID_WALLPAPER_ITEM_TYPES, value) ? value : 'image';
}

function toLayoutMode(value: string): LayoutMode {
  return hasOwnKey(VALID_LAYOUT_MODES, value) ? value : 'widget';
}

export function toThemeMode(value: string): ThemeMode {
  return hasOwnKey(VALID_THEME_MODES, value) ? value : 'light';
}

function toTodoPriority(value?: string): TodoItem['priority'] {
  return hasOwnKey(VALID_TODO_PRIORITIES, value) ? value : 'medium';
}

function toNoteTheme(value?: string): NoteThemeId | undefined {
  return hasOwnKey(VALID_NOTE_THEMES, value) ? value : undefined;
}

function isSafePresetColorOrGradient(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (
    /[\\;{}<>]|(?:url|image-set|expression)\s*\(|-moz-binding|behavior\s*:|javascript:|vbscript:|@import|@charset|\/\*/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  return true;
}

function normalizePresetConfigRecord(raw: unknown): Record<string, unknown> | undefined {
  return sanitizePlainRecord(raw);
}

function normalizePresetShell(rawShell: unknown): TileShellStyle | undefined {
  if (!rawShell || typeof rawShell !== 'object' || Array.isArray(rawShell)) {
    return undefined;
  }
  const s = rawShell as Record<string, unknown>;
  const out: TileShellStyle = {};

  if (typeof s.opacity === 'number' && Number.isFinite(s.opacity)) {
    out.opacity = Math.round(Math.min(1, Math.max(0, s.opacity)) * 100) / 100;
  }
  if (typeof s.borderRadius === 'number' && Number.isFinite(s.borderRadius)) {
    out.borderRadius = Math.round(Math.min(80, Math.max(0, s.borderRadius)));
  }
  if (typeof s.glass === 'boolean') {
    out.glass = s.glass;
  }
  if (typeof s.frameless === 'boolean') {
    out.frameless = s.frameless;
  }
  if (typeof s.bgTint === 'string' && s.bgTint.trim() && isSafePresetColorOrGradient(s.bgTint)) {
    out.bgTint = s.bgTint.trim();
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizePresetItem(item: RawPresetItem): DesktopItem {
  const config = normalizePresetConfigRecord(item.config);
  const shell = normalizePresetShell(item.shell);
  const safeBgColor =
    typeof item.bgColor === 'string' && isSafePresetColorOrGradient(item.bgColor)
      ? item.bgColor.trim()
      : undefined;
  const widgetType = toWidgetType(item.widgetType);
  const action = toSystemAction(item.action);
  const children = item.children?.map(normalizePresetItem);

  return {
    id: item.id,
    type: toItemType(item.type),
    name: item.name,
    size: toItemSize(item.size),
    ...(item.url !== undefined ? { url: item.url } : {}),
    ...(item.icon !== undefined ? { icon: item.icon } : {}),
    ...(item.iconText !== undefined ? { iconText: item.iconText } : {}),
    ...(safeBgColor !== undefined ? { bgColor: safeBgColor } : {}),
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(children !== undefined ? { children } : {}),
    ...(widgetType !== undefined ? { widgetType } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(config ? { config } : {}),
    ...(shell ? { shell } : {}),
  };
}

export function normalizePresetPage(page: RawPresetPage): DesktopPage {
  return {
    id: page.id,
    name: page.name,
    ...(page.pinned === true ? { pinned: true } : {}),
    items: page.items.map((item) => normalizePresetItem(item)),
  };
}

function normalizePresetDockItem(item: RawBootDockItem): DockItem {
  const safeBgColor =
    typeof item.bgColor === 'string' && isSafePresetColorOrGradient(item.bgColor)
      ? item.bgColor.trim()
      : undefined;
  const action = toSystemAction(item.action);

  return {
    id: item.id,
    type: toDockType(item.type),
    name: item.name,
    ...(item.url !== undefined ? { url: item.url } : {}),
    ...(item.icon !== undefined ? { icon: item.icon } : {}),
    ...(item.iconText !== undefined ? { iconText: item.iconText } : {}),
    ...(safeBgColor !== undefined ? { bgColor: safeBgColor } : {}),
    ...(action !== undefined ? { action } : {}),
  };
}

function normalizePresetNoteItem(note: RawBootNoteItem): NoteItem {
  const theme = toNoteTheme(note.theme);
  return {
    id: note.id,
    title: note.title,
    content: note.content,
    ...(note.color !== undefined ? { color: note.color } : {}),
    ...(theme !== undefined ? { theme } : {}),
    updatedAt: note.updatedAt,
  };
}

function normalizePresetWallpaper(item: RawWallpaperItem): WallpaperItem {
  return {
    id: item.id,
    category: item.category,
    type: toWallpaperItemType(item.type),
    title: item.title,
    url: item.url,
    thumbnail: item.thumbnail,
    fallbackColor: item.fallbackColor,
    copyright: item.copyright,
    sortOrder: item.sortOrder,
  };
}

interface BootTypedDefaults {
  searchEngines: SearchEngine[];
  defaultDesktopPages: DesktopPage[];
  defaultDock: DockItem[];
  defaultSettings: UserSettings;
  defaultWidgetData: WidgetData;
}

interface HydratedHeavyCatalog {
  categories: DirectoryCategory[];
  roles: RoleCategory[];
  directoryLinks: DirectoryLink[];
  solidWallpapers: WallpaperItem[];
  curatedWallpapers: WallpaperItem[];
}

function buildBootTypedDefaults(source: BootPresetsSource): BootTypedDefaults {
  const defaultSettings: UserSettings = {
    openMode: source.defaultSettings.openMode,
    searchBar: source.defaultSettings.searchBar,
    dock: source.defaultSettings.dock,
    icon: source.defaultSettings.icon,
    clock: source.defaultSettings.clock,
    wallpaper: {
      ...source.defaultSettings.wallpaper,
      type: toWallpaperType(source.defaultSettings.wallpaper.type),
    },
    layout: {
      ...source.defaultSettings.layout,
      mode: toLayoutMode(source.defaultSettings.layout.mode),
      theme: toThemeMode(source.defaultSettings.layout.theme),
    },
  };

  const defaultWidgetData: WidgetData = {
    weatherCity: source.defaultWidgetData.weatherCity,
    ...(source.defaultWidgetData.weatherCoords
      ? { weatherCoords: { ...source.defaultWidgetData.weatherCoords } }
      : {}),
    pomodoro: { ...source.defaultWidgetData.pomodoro },
    todos: source.defaultWidgetData.todos.map((todo) => ({
      ...todo,
      priority: toTodoPriority(todo.priority),
    })),
    notes: source.defaultWidgetData.notes.map((note) => normalizePresetNoteItem(note)),
  };

  const searchEngines: SearchEngine[] = source.searchEngines.map((engine) => ({ ...engine }));
  const defaultDesktopPages: DesktopPage[] = source.defaultDesktopPages.map((page) =>
    normalizePresetPage(page),
  );
  const defaultDock: DockItem[] = source.defaultDock.map((item) => normalizePresetDockItem(item));

  return {
    searchEngines,
    defaultDesktopPages,
    defaultDock,
    defaultSettings,
    defaultWidgetData,
  };
}

function buildHeavyCatalog(source: RawFullPresetsShape): HydratedHeavyCatalog {
  return {
    categories: Array.isArray(source.categories) ? source.categories.slice() : [],
    roles: Array.isArray(source.roles) ? source.roles.slice() : [],
    directoryLinks: Array.isArray(source.directoryLinks) ? source.directoryLinks.slice() : [],
    solidWallpapers: Array.isArray(source.solidWallpapers)
      ? source.solidWallpapers.map((w) => normalizePresetWallpaper(w))
      : [],
    curatedWallpapers: Array.isArray(source.curatedWallpapers)
      ? source.curatedWallpapers.map((w) => normalizePresetWallpaper(w))
      : [],
  };
}

const EMPTY_CATEGORIES: DirectoryCategory[] = [];
const EMPTY_ROLES: RoleCategory[] = [];
const EMPTY_DIRECTORY_LINKS: DirectoryLink[] = [];
const EMPTY_WALLPAPERS: WallpaperItem[] = [];

const bootDefaults = buildBootTypedDefaults(BOOT_PRESETS);

let hydratedCatalog: HydratedHeavyCatalog | null = null;
let cachedPresetsPromise: Promise<PresetsFile> | null = null;
const catalogListeners = new Set<(presets: PresetsFile) => void>();

export function isPresetsCatalogHydrated(): boolean {
  return hydratedCatalog !== null;
}

export function subscribePresetsCatalog(listener: (presets: PresetsFile) => void): () => void {
  catalogListeners.add(listener);
  return () => {
    catalogListeners.delete(listener);
  };
}

function defineAsyncBackedCatalogProperty<K extends keyof HydratedHeavyCatalog>(
  target: PresetsFile,
  key: K,
  emptyFallback: HydratedHeavyCatalog[K],
): void {
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get(): HydratedHeavyCatalog[K] {
      if (hydratedCatalog !== null) {
        return hydratedCatalog[key];
      }
      // Automatically trigger on-demand dynamic chunk load when a lazy modal accesses DEFAULT_PRESETS.<key>
      void loadPresetsAsync();
      return emptyFallback;
    },
  });
}

function createBootBackedPresetsProxy(): PresetsFile {
  const presets = {
    searchEngines: bootDefaults.searchEngines,
    defaultDesktopPages: bootDefaults.defaultDesktopPages,
    defaultDock: bootDefaults.defaultDock,
    defaultSettings: bootDefaults.defaultSettings,
    defaultWidgetData: bootDefaults.defaultWidgetData,
  } as PresetsFile;

  defineAsyncBackedCatalogProperty(presets, 'categories', EMPTY_CATEGORIES);
  defineAsyncBackedCatalogProperty(presets, 'roles', EMPTY_ROLES);
  defineAsyncBackedCatalogProperty(presets, 'directoryLinks', EMPTY_DIRECTORY_LINKS);
  defineAsyncBackedCatalogProperty(presets, 'solidWallpapers', EMPTY_WALLPAPERS);
  defineAsyncBackedCatalogProperty(presets, 'curatedWallpapers', EMPTY_WALLPAPERS);

  return presets;
}

export const DEFAULT_PRESETS: PresetsFile = createBootBackedPresetsProxy();

export const DEFAULT_SETTINGS: UserSettings = bootDefaults.defaultSettings;

export const DEFAULT_WIDGET_DATA: WidgetData = bootDefaults.defaultWidgetData;

export const DEFAULT_SEARCH_ENGINES: SearchEngine[] = bootDefaults.searchEngines;

export const DEFAULT_DESKTOP_PAGES: DesktopPage[] = bootDefaults.defaultDesktopPages;

export const DEFAULT_DOCK: DockItem[] = bootDefaults.defaultDock;

/**
 * On-demand cached asynchronous loader for the full presets catalog (`docs/presets.json`).
 * Dynamically imports the 124KB JSON catalog only when requested (e.g. opening AddIconModal or WallpaperModal),
 * keeping first-paint HTML free of `<link rel="modulepreload">` for `presets-data`.
 */
export function loadPresetsAsync(): Promise<PresetsFile> {
  if (!cachedPresetsPromise) {
    cachedPresetsPromise = import('@presets/presets.json')
      .catch(() => {
        // Fallback for Node native test runner where Vite `@presets` alias is unavailable
        const nodeFallback = ['..', '..', '..', 'docs', 'presets.json'].join('/');
        return import(/* @vite-ignore */ nodeFallback, { with: { type: 'json' } });
      })
      .then((mod) => {
        const loaded = (mod?.default ?? mod) as unknown as RawFullPresetsShape;
        const typedBoot = buildBootTypedDefaults(loaded);
        const catalog = buildHeavyCatalog(loaded);
        hydratedCatalog = catalog;

        const fullPresets: PresetsFile = {
          ...typedBoot,
          ...catalog,
        };

        catalogListeners.forEach((fn) => {
          try {
            fn(fullPresets);
          } catch {
            // ignore listener error
          }
        });

        return fullPresets;
      })
      .catch(() => {
        cachedPresetsPromise = null;
        return DEFAULT_PRESETS;
      });
  }
  return cachedPresetsPromise;
}

export interface DirectoryCatalogPresets {
  categories: DirectoryCategory[];
  roles: RoleCategory[];
  directoryLinks: DirectoryLink[];
}

export async function loadDirectoryCatalogAsync(): Promise<DirectoryCatalogPresets> {
  const presets = await loadPresetsAsync();
  return {
    categories: presets.categories,
    roles: presets.roles,
    directoryLinks: presets.directoryLinks,
  };
}

export interface WallpaperGalleryPresets {
  solidWallpapers: WallpaperItem[];
  curatedWallpapers: WallpaperItem[];
}

export async function loadWallpaperGalleryAsync(): Promise<WallpaperGalleryPresets> {
  const presets = await loadPresetsAsync();
  return {
    solidWallpapers: presets.solidWallpapers,
    curatedWallpapers: presets.curatedWallpapers,
  };
}

/** Quick clock & label text color swatches (8 colors) */
export const TEXT_COLOR_SWATCHES: readonly string[] = [
  '#FFFFFF',
  '#AAAAAA',
  '#525252',
  '#DC2626',
  '#F97316',
  '#A16207',
  '#16A34A',
  '#0EA5E9',
];

/** Custom icon background swatches (8 colors + transparent) */
export const CUSTOM_ICON_BG_SWATCHES: readonly string[] = [
  'rgb(20, 236, 243)',
  '#4D4DFF',
  '#F04006',
  '#A93400',
  '#3AAB75',
  '#00CAFC',
  '#F0DC82',
  '#F57918',
  'transparent',
];

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDefaultSettings(): UserSettings {
  return deepClone(DEFAULT_SETTINGS);
}

export function createDefaultWidgetData(): WidgetData {
  return deepClone(DEFAULT_WIDGET_DATA);
}

export function createDefaultPages(): DesktopPage[] {
  return deepClone(DEFAULT_DESKTOP_PAGES);
}

export function createDefaultDock(): DockItem[] {
  return deepClone(DEFAULT_DOCK);
}

export function createDefaultSearchEngines(): SearchEngine[] {
  return deepClone(DEFAULT_SEARCH_ENGINES);
}

export function createDefaultDesktopConfig(): DesktopConfig {
  const defaultActiveEngine =
    DEFAULT_SEARCH_ENGINES.find((e) => e.defaultActive || e.enabled)?.id ?? 'baidu';

  return {
    pages: createDefaultPages(),
    dock: createDefaultDock(),
    searchEngines: createDefaultSearchEngines(),
    activeEngineId: defaultActiveEngine,
    searchHistory: [],
    settings: createDefaultSettings(),
    favoriteWallpapers: [],
    widgetData: createDefaultWidgetData(),
  };
}
