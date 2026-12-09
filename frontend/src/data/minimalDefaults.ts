import { isItemSize, isWidgetType } from '@webdesk/shared';
import {
  isItemType,
  isSystemAction,
  type DesktopConfig,
  type DesktopPage,
  type DockItem,
  type ItemSize,
  type ItemType,
  type SearchEngine,
  type SystemAction,
  type ThemeMode,
  type UserSettings,
  type WidgetData,
  type WidgetType,
} from '../types/index.ts';

const VALID_THEME_MODES = {
  light: true,
  dark: true,
  auto: true,
  sunset: true,
} as const satisfies Record<ThemeMode, true>;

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

export function toThemeMode(value: string): ThemeMode {
  return Object.hasOwn(VALID_THEME_MODES, value) ? (value as ThemeMode) : 'light';
}

/**
 * Lightweight cold-boot defaults strictly free of the 1522-line `bootPresets.ts` icon catalog.
 * Returning users with cached localStorage config never download or parse `bootPresets.ts` on first paint;
 * first-time visitors render immediately with matching settings/dock/engines and hydrate full preset pages asynchronously.
 */
export const MINIMAL_DEFAULT_SETTINGS: UserSettings = {
  openMode: {
    iconOpenInNewTab: true,
    searchOpenInNewTab: true,
  },
  searchBar: {
    visible: true,
    height: 46,
    borderRadius: 24,
    opacity: 0.8,
    showHistory: true,
    showSuggestions: true,
    enableTranslate: true,
    autoClearInput: false,
    placeholder: '请输入搜索内容',
  },
  dock: {
    visible: true,
    autoHide: false,
    iconSize: 50,
    opacity: 0.4,
    showDivider: true,
    showLabels: false,
  },
  icon: {
    size: 64,
    borderRadius: 16,
    opacity: 1,
    gapX: 32,
    gapY: 38,
    showName: true,
    nameFontSize: 12,
    nameColor: '#ffffff',
    maxWidth: 1350,
  },
  clock: {
    visible: true,
    format24h: true,
    showSeconds: false,
    showDate: true,
    showWeekday: true,
    showLunar: true,
    fontSize: 62,
    fontWeight: 500,
    color: '#ffffff',
  },
  wallpaper: {
    type: 'image',
    value: 'https://cn.bing.com/th?id=OHR.ViesteItaly_ZH-CN6693499674_1920x1080.jpg',
    thumbnail: 'https://cn.bing.com/th?id=OHR.ViesteItaly_ZH-CN6693499674_400x240.jpg',
    blur: 4,
    maskOpacity: 0.16,
    autoRotateBing: false,
  },
  layout: {
    mode: 'widget',
    theme: 'light',
    scrollSwitchPage: true,
    showPageIndicator: true,
  },
};

export const MINIMAL_DEFAULT_SEARCH_ENGINES: SearchEngine[] = [
  {
    id: 'baidu',
    name: '百度',
    url: 'https://www.baidu.com/s?wd={query}',
    icon: 'https://www.baidu.com/favicon.ico',
    enabled: true,
    defaultActive: true,
  },
  {
    id: 'google',
    name: 'Google',
    url: 'https://www.google.com/search?q={query}',
    icon: 'https://www.google.com/favicon.ico',
    enabled: true,
    defaultActive: true,
  },
  {
    id: 'bing',
    name: '必应',
    url: 'https://cn.bing.com/search?q={query}',
    icon: 'https://cn.bing.com/sa/simg/favicon-trans-bg-blue-mg.ico',
    enabled: true,
    defaultActive: true,
  },
];

export const MINIMAL_DEFAULT_DOCK: DockItem[] = [
  {
    id: 'dock-ai-assistant',
    type: 'tool',
    name: 'AI助手',
    icon: '',
    iconText: 'AI',
    bgColor: '#4F46E5',
    action: 'ai-chat',
  },
  {
    id: 'dock-settings',
    type: 'system',
    name: '设置',
    icon: '',
    iconText: '设置',
    bgColor: '#64748B',
    action: 'settings',
  },
];

export const MINIMAL_DEFAULT_WIDGET_DATA: WidgetData = {
  todos: [],
  notes: [],
  weatherCity: '北京',
  weatherCoords: {
    lat: 39.9042,
    lon: 116.4074,
  },
  pomodoro: {
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    completedCount: 0,
  },
};

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createMinimalDefaultSettings(): UserSettings {
  return cloneValue(MINIMAL_DEFAULT_SETTINGS);
}

export function createMinimalDefaultPages(): DesktopPage[] {
  return [
    {
      id: 'page-1',
      name: '主页',
      items: [],
    },
  ];
}

export function createMinimalDefaultDesktopConfig(): DesktopConfig {
  return {
    pages: createMinimalDefaultPages(),
    dock: cloneValue(MINIMAL_DEFAULT_DOCK),
    searchEngines: cloneValue(MINIMAL_DEFAULT_SEARCH_ENGINES),
    activeEngineId: 'baidu',
    searchHistory: [],
    settings: createMinimalDefaultSettings(),
    favoriteWallpapers: [],
    widgetData: cloneValue(MINIMAL_DEFAULT_WIDGET_DATA),
  };
}
