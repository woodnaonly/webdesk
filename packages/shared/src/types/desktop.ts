import {
  type AppLocale,
  type ItemSize,
  type ItemType,
  type SystemAction,
  type WidgetType,
  isWidgetType,
} from '../constants.ts';
import type {
  TranslateEngine,
  WeatherCoords,
  WeatherExternalProvider,
  WidgetConfigMap,
  WidgetData,
} from './widgets.ts';

export const PAGE_LAYOUT_MODES = ['grid', 'free'] as const;
export type PageLayoutMode = (typeof PAGE_LAYOUT_MODES)[number];

export const FREE_POSITION_ANCHORS = ['tl', 'tc', 'tr', 'bl', 'bc', 'br'] as const;
export type FreePositionAnchor = (typeof FREE_POSITION_ANCHORS)[number];

export interface FreePosition {
  /** Smart viewport region anchor: horizontal (left/center/right) x vertical (top/bottom) */
  anchor: FreePositionAnchor;
  /** Pixel offset relative to anchor (l: from left, r: from right, c: signed offset from center) */
  x: number;
  /** Pixel offset relative to anchor (t: from top, b: from bottom) */
  y: number;
}

export interface TileShellStyle {
  opacity?: number;
  borderRadius?: number;
  glass?: boolean;
  bgTint?: string;
  frameless?: boolean;
}

export interface DesktopItem {
  id: string;
  type: ItemType;
  name: string;
  size: ItemSize;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  description?: string;
  /** Child items when type === 'folder' */
  children?: DesktopItem[];
  /** Built-in widget kind when type === 'widget' */
  widgetType?: WidgetType;
  /** Built-in modal/app action when type === 'system' | 'tool' */
  action?: SystemAction;
  /** Instance-level configuration for multi-instance widgets & custom behaviors */
  config?: Record<string, unknown>;
  /** Instance-level tile shell style overrides */
  shell?: TileShellStyle;
  /** Free-layout anchor & pixel offset when parent page uses free layout mode */
  freePos?: FreePosition;
}

export type TypedWidgetDesktopItem<W extends WidgetType = WidgetType> = Omit<
  DesktopItem,
  'type' | 'widgetType' | 'config'
> & {
  type: 'widget';
  widgetType: W;
  config?: WidgetConfigMap[W] & Record<string, unknown>;
};

export type FolderDesktopItem = Omit<DesktopItem, 'type' | 'children'> & {
  type: 'folder';
  children: DesktopItem[];
};

export type LinkDesktopItem = Omit<DesktopItem, 'type' | 'url'> & {
  type: 'link';
  url: string;
};

export type ActionDesktopItem = Omit<DesktopItem, 'type'> & {
  type: 'system' | 'tool';
  action?: SystemAction;
};

export function isDesktopWidgetItem<W extends WidgetType = WidgetType>(
  item: DesktopItem | null | undefined,
  expectedWidgetType?: W,
): item is TypedWidgetDesktopItem<W> {
  if (item?.type !== 'widget' || !isWidgetType(item.widgetType)) {
    return false;
  }
  return expectedWidgetType === undefined || item.widgetType === expectedWidgetType;
}

export function isDesktopFolderItem(
  item: DesktopItem | null | undefined,
): item is FolderDesktopItem {
  return Boolean(item && item.type === 'folder' && Array.isArray(item.children));
}

export function isDesktopLinkItem(item: DesktopItem | null | undefined): item is LinkDesktopItem {
  return Boolean(
    item && item.type === 'link' && typeof item.url === 'string' && item.url.length > 0,
  );
}

export function isDesktopActionItem(
  item: DesktopItem | null | undefined,
): item is ActionDesktopItem {
  return Boolean(item && (item.type === 'system' || item.type === 'tool'));
}

export function getTypedWidgetConfig<W extends WidgetType>(
  item: DesktopItem | null | undefined,
  widgetType: W,
): Partial<WidgetConfigMap[W]> {
  if (!isDesktopWidgetItem(item, widgetType)) {
    return {};
  }
  const rawConfig = item.config;
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    return {};
  }
  return rawConfig as Partial<WidgetConfigMap[W]>;
}

export interface DesktopPage {
  id: string;
  name: string;
  items: DesktopItem[];
  /** Locked as primary home page at index 0 */
  pinned?: boolean;
  /** Per-page desktop layout mode ('grid' default, 'free' for full-viewport free positioning) */
  layoutMode?: PageLayoutMode;
  /** Lock card dragging on this page when layoutMode === 'free' */
  layoutLocked?: boolean;
}

export interface DockItem {
  id: string;
  type: 'link' | 'system' | 'tool';
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: SystemAction;
}

export interface SearchEngine {
  id: string;
  name: string;
  /** URL template containing `{query}` placeholder */
  url: string;
  icon?: string;
  enabled: boolean;
  defaultActive?: boolean;
  isCustom?: boolean;
  /** Optional short bang prefix for instant search bar routing (e.g. `g`, `gh`, `b`) */
  bang?: string;
}

export type SettingsTabId =
  | 'openMode'
  | 'searchBar'
  | 'dock'
  | 'icon'
  | 'clock'
  | 'wallpaper'
  | 'color'
  | 'layout'
  | 'backup'
  | 'reset'
  | 'about';

export interface OpenModeSettings {
  iconOpenInNewTab: boolean;
  searchOpenInNewTab: boolean;
}

export interface SearchBarSettings {
  visible: boolean;
  height: number;
  borderRadius: number;
  opacity: number;
  showHistory: boolean;
  showSuggestions: boolean;
  enableTranslate: boolean;
  autoClearInput: boolean;
  placeholder: string;
  preferredTranslateEngine?: TranslateEngine;
  localSearchFirst?: boolean;
  /** Optional legacy preference (default false to comply with WCAG 2.1.2 keyboard navigation) */
  tabSwitchEngine?: boolean;
}

export interface DockSettings {
  visible: boolean;
  autoHide: boolean;
  iconSize: number;
  opacity: number;
  showDivider: boolean;
  showLabels: boolean;
}

export interface IconSettings {
  size: number;
  borderRadius: number;
  opacity: number;
  gapX: number;
  gapY: number;
  showName: boolean;
  nameFontSize: number;
  nameColor: string;
  maxWidth: number;
}

export const MAX_CLOCK_ZONES = 8 as const;

export interface ClockZoneItem {
  id: string;
  /** 'local' or IANA timezone identifier (e.g. 'Asia/Tokyo', 'America/New_York', 'UTC') */
  timezone: string;
  /** Optional custom display name */
  label?: string;
  /** Optional independent weather city bound to this clock zone */
  weatherCity?: string;
  /** Optional coordinates paired with weatherCity */
  weatherCoords?: WeatherCoords;
}

export interface ClockSettings {
  visible: boolean;
  format24h: boolean;
  showSeconds: boolean;
  showDate: boolean;
  showWeekday: boolean;
  showLunar: boolean;
  fontSize: number;
  fontWeight: number;
  color: string;
  showGreeting?: boolean;
  greetingName?: string;
  showNaturalWeather?: boolean;
  /** Preferred external weather website when clicking the clock natural weather brief */
  weatherExternalProvider?: WeatherExternalProvider;
  /** Custom URL template when weatherExternalProvider is 'custom' ({city}/{lat}/{lon}) */
  weatherExternalUrl?: string;
  /** Optional ordered list of multi-timezone / multi-region clock entries (1..8) */
  zones?: ClockZoneItem[];
}

export type WallpaperType = 'image' | 'solid' | 'gradient' | 'bing';

export interface WallpaperSettings {
  type: WallpaperType;
  value: string;
  thumbnail?: string;
  blur: number;
  maskOpacity: number;
  autoRotateBing: boolean;
  /** Rotate through user favorite wallpapers on each new tab / session */
  rotateFavorites?: boolean;
}

export type LayoutMode = 'widget' | 'minimal';
export type ThemeMode = 'light' | 'dark' | 'auto' | 'sunset';
export type PotatoModePref = 'auto' | 'on' | 'off';

export interface LayoutSettings {
  mode: LayoutMode;
  theme: ThemeMode;
  locale?: AppLocale;
  scrollSwitchPage: boolean;
  showPageIndicator: boolean;
  showAdvancedSettings?: boolean;
  /** Snap free-layout cards to full/half desktop grid cells (defaults to true) */
  freeSnapToGrid?: boolean;
  potatoMode?: PotatoModePref;
  customFontFamily?: string;
  customFontUrl?: string;
  customCss?: string;
}

export interface ColorSettings {
  /** Custom folder background color (hex, rgb/rgba, gradient, or 'transparent'; omitted = follow theme) */
  folderBgColor?: string;
  /** Custom folder background opacity (0..1; omitted = follow theme) */
  folderBgOpacity?: number;
  /** Unified desktop & folder text color (omitted = follow theme/defaults) */
  textColor?: string;
  /** Global text size scale in percent (75..150, 100 = default) */
  textScale?: number;
  /** Dedicated folder panel text color override (falls back to textColor) */
  folderTextColor?: string;
  /** Dedicated folder panel icon label font size in px (10..20, default 12) */
  folderTextSize?: number;
  /** Search bar & suggestions text color override (omitted = follow theme) */
  searchTextColor?: string;
  /** Interface / settings / modal text color override (omitted = follow theme) */
  uiTextColor?: string;
}

export interface UserSettings {
  openMode: OpenModeSettings;
  searchBar: SearchBarSettings;
  dock: DockSettings;
  icon: IconSettings;
  clock: ClockSettings;
  wallpaper: WallpaperSettings;
  layout: LayoutSettings;
  color?: ColorSettings;
}

export interface DesktopConfig {
  pages: DesktopPage[];
  dock: DockItem[];
  searchEngines: SearchEngine[];
  activeEngineId: string;
  searchHistory: string[];
  settings: UserSettings;
  favoriteWallpapers: string[];
  widgetData: WidgetData;
  extra?: Record<string, unknown>;
}

export interface PotatoDetectCachePayload {
  isSoftware: boolean;
  renderer?: string;
  checkedAt?: number;
}
