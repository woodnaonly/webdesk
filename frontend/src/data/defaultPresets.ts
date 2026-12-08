import rawPresets from '../../../docs/presets.json' with { type: 'json' };
import { ICON_FALLBACK_COLORS, pickFallbackColor } from './constants.ts';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ItemSize,
  ItemType,
  LayoutMode,
  PresetsFile,
  SearchEngine,
  SystemAction,
  ThemeMode,
  TodoItem,
  UserSettings,
  WallpaperItem,
  WallpaperType,
  WidgetData,
  WidgetType,
} from '../types/index.ts';

export { ICON_FALLBACK_COLORS, pickFallbackColor };

interface RawPresetItem {
  id: string;
  type: string;
  name: string;
  size: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  description?: string;
  children?: RawPresetItem[];
  widgetType?: string;
  action?: string;
}

interface RawDockItem {
  id: string;
  type: string;
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: string;
}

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

function toItemType(value: string): ItemType {
  if (
    value === 'link' ||
    value === 'folder' ||
    value === 'widget' ||
    value === 'system' ||
    value === 'tool'
  ) {
    return value;
  }
  return 'link';
}

function toItemSize(value: string): ItemSize {
  if (value === '1x1' || value === '2x1' || value === '1x2' || value === '2x2' || value === '4x2') {
    return value;
  }
  return '1x1';
}

function toWidgetType(value?: string): WidgetType | undefined {
  if (
    value === 'weather' ||
    value === 'todo' ||
    value === 'notes' ||
    value === 'pomodoro' ||
    value === 'translate' ||
    value === 'ai' ||
    value === 'clock'
  ) {
    return value;
  }
  return undefined;
}

function toSystemAction(value?: string): SystemAction | undefined {
  if (
    value === 'settings' ||
    value === 'wallpaper' ||
    value === 'add-icon' ||
    value === 'bookmarks' ||
    value === 'guide' ||
    value === 'json-tool' ||
    value === 'qrcode-tool' ||
    value === 'ai-chat' ||
    value === 'translate-tool'
  ) {
    return value;
  }
  return undefined;
}

function toDockType(value: string): DockItem['type'] {
  if (value === 'link' || value === 'system' || value === 'tool') {
    return value;
  }
  return 'link';
}

function toWallpaperType(value: string): WallpaperType {
  if (value === 'image' || value === 'solid' || value === 'gradient' || value === 'bing') {
    return value;
  }
  return 'image';
}

function toWallpaperItemType(value: string): WallpaperItem['type'] {
  if (value === 'image' || value === 'solid' || value === 'gradient') {
    return value;
  }
  return 'image';
}

function toLayoutMode(value: string): LayoutMode {
  return value === 'minimal' ? 'minimal' : 'widget';
}

function toThemeMode(value: string): ThemeMode {
  if (value === 'light' || value === 'dark' || value === 'auto') {
    return value;
  }
  return 'light';
}

function toTodoPriority(value?: string): TodoItem['priority'] {
  if (value === 'low' || value === 'medium' || value === 'high') {
    return value;
  }
  return 'medium';
}

function normalizePresetItem(item: RawPresetItem): DesktopItem {
  return {
    id: item.id,
    type: toItemType(item.type),
    name: item.name,
    size: toItemSize(item.size),
    url: item.url,
    icon: item.icon,
    iconText: item.iconText,
    bgColor: item.bgColor,
    description: item.description,
    children: item.children?.map(normalizePresetItem),
    widgetType: toWidgetType(item.widgetType),
    action: toSystemAction(item.action),
  };
}

function normalizePresetDockItem(item: RawDockItem): DockItem {
  return {
    id: item.id,
    type: toDockType(item.type),
    name: item.name,
    url: item.url,
    icon: item.icon,
    iconText: item.iconText,
    bgColor: item.bgColor,
    action: toSystemAction(item.action),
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

function buildTypedPresets(): PresetsFile {
  return {
    searchEngines: rawPresets.searchEngines,
    categories: rawPresets.categories,
    roles: rawPresets.roles,
    directoryLinks: rawPresets.directoryLinks,
    defaultDesktopPages: rawPresets.defaultDesktopPages.map((page) => ({
      id: page.id,
      name: page.name,
      items: page.items.map((item) => normalizePresetItem(item)),
    })),
    defaultDock: rawPresets.defaultDock.map((item) => normalizePresetDockItem(item)),
    defaultSettings: {
      openMode: rawPresets.defaultSettings.openMode,
      searchBar: rawPresets.defaultSettings.searchBar,
      dock: rawPresets.defaultSettings.dock,
      icon: rawPresets.defaultSettings.icon,
      clock: rawPresets.defaultSettings.clock,
      wallpaper: {
        ...rawPresets.defaultSettings.wallpaper,
        type: toWallpaperType(rawPresets.defaultSettings.wallpaper.type),
      },
      layout: {
        ...rawPresets.defaultSettings.layout,
        mode: toLayoutMode(rawPresets.defaultSettings.layout.mode),
        theme: toThemeMode(rawPresets.defaultSettings.layout.theme),
      },
    },
    defaultWidgetData: {
      ...rawPresets.defaultWidgetData,
      todos: rawPresets.defaultWidgetData.todos.map((todo) => ({
        ...todo,
        priority: toTodoPriority(todo.priority),
      })),
    },
    solidWallpapers: rawPresets.solidWallpapers.map((w) => normalizePresetWallpaper(w)),
    curatedWallpapers: rawPresets.curatedWallpapers.map((w) => normalizePresetWallpaper(w)),
  };
}

export const DEFAULT_PRESETS: PresetsFile = buildTypedPresets();

export const DEFAULT_SETTINGS: UserSettings = DEFAULT_PRESETS.defaultSettings;

export const DEFAULT_WIDGET_DATA: WidgetData = DEFAULT_PRESETS.defaultWidgetData;

export const DEFAULT_SEARCH_ENGINES: SearchEngine[] = DEFAULT_PRESETS.searchEngines;

export const DEFAULT_DESKTOP_PAGES: DesktopPage[] = DEFAULT_PRESETS.defaultDesktopPages;

export const DEFAULT_DOCK: DockItem[] = DEFAULT_PRESETS.defaultDock;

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
