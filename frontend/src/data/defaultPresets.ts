import rawPresets from './presets.json';
import type {
  DesktopConfig,
  DesktopPage,
  DockItem,
  PresetsFile,
  SearchEngine,
  UserSettings,
  WidgetData,
} from '@/types';

export const DEFAULT_PRESETS: PresetsFile = rawPresets as unknown as PresetsFile;

export const DEFAULT_SETTINGS: UserSettings = DEFAULT_PRESETS.defaultSettings;

export const DEFAULT_WIDGET_DATA: WidgetData = DEFAULT_PRESETS.defaultWidgetData;

export const DEFAULT_SEARCH_ENGINES: SearchEngine[] = DEFAULT_PRESETS.searchEngines;

export const DEFAULT_DESKTOP_PAGES: DesktopPage[] = DEFAULT_PRESETS.defaultDesktopPages;

export const DEFAULT_DOCK: DockItem[] = DEFAULT_PRESETS.defaultDock;

/** Fallback icon palette (10 colors from design-and-presets.md) */
export const ICON_FALLBACK_COLORS: readonly string[] = [
  '#F97316',
  '#EF4444',
  '#F59E0B',
  '#EAB308',
  '#84CC16',
  '#22C55E',
  '#3B82F6',
  '#6366F1',
  '#EC4899',
  '#F43F5E',
];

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
