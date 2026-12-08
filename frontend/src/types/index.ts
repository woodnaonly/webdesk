/**
 * Canonical TypeScript types for WebDesk Cloud Desktop.
 * Matches docs/api-contract.md 1:1.
 */

import {
  API_BASE_PATH,
  API_ERROR_CODES,
  API_SUCCESS_CODE,
  AUTH_COOKIE_NAME,
  DEFAULT_EXTENSION_ID,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  HOTLIST_SOURCES,
  ITEM_SIZES,
  ITEM_TYPES,
  QUOTA_LIMITS,
  RATE_LIMIT_DEFAULTS,
  REQUEST_ID_HEADER,
  SHARE_TTLS,
  SYSTEM_ACTIONS,
  UPLOADS_BASE_PATH,
  WEB_STORAGE_KEYS,
  WIDGET_TYPES,
  WidgetTypeEnum,
  buildAccountScopedStorageKey,
  buildPendingBookmarkKey,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
  isItemSize,
  isItemType,
  isShareTtl,
  isSystemAction,
  isWidgetType,
} from '@webdesk/shared';
import type {
  ApiEnvelope,
  ApiErrorCode,
  ApiErrorResponse,
  ApiResponse,
  HotlistSource,
  ItemSize,
  ItemType,
  ShareTtl,
  SystemAction,
  WidgetType,
} from '@webdesk/shared';

// ============================================================================
// 1. Standard API Response Envelope (Re-exported from @webdesk/shared)
// ============================================================================

export {
  API_BASE_PATH,
  API_ERROR_CODES,
  API_SUCCESS_CODE,
  AUTH_COOKIE_NAME,
  DEFAULT_EXTENSION_ID,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  HOTLIST_SOURCES,
  ITEM_SIZES,
  ITEM_TYPES,
  QUOTA_LIMITS,
  RATE_LIMIT_DEFAULTS,
  REQUEST_ID_HEADER,
  SHARE_TTLS,
  SYSTEM_ACTIONS,
  UPLOADS_BASE_PATH,
  WEB_STORAGE_KEYS,
  WIDGET_TYPES,
  WidgetTypeEnum,
  buildAccountScopedStorageKey,
  buildPendingBookmarkKey,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
  isItemSize,
  isItemType,
  isShareTtl,
  isSystemAction,
  isWidgetType,
};

export type {
  ApiEnvelope,
  ApiErrorCode,
  ApiErrorResponse,
  ApiResponse,
  HotlistSource,
  ItemSize,
  ItemType,
  ShareTtl,
  SystemAction,
  WidgetType,
};

export interface HealthData {
  status: string;
  version: string;
  time: string;
}

// ============================================================================
// 2. Auth & User
// ============================================================================

export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  nickname: string;
  avatar: string | null;
  createdAt: string;
}

export interface RegisterRequest {
  username: string;
  email?: string | null;
  password: string;
  nickname?: string;
}

export interface LoginRequest {
  /** Username or email */
  account: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface UpdateProfileRequest {
  nickname?: string;
  email?: string | null;
  avatar?: string | null;
}

export interface UpdatePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

// ============================================================================
// 3. Desktop Layout, Tiles, Folders, Dock & Search Engines
// ============================================================================

export interface TileShellStyle {
  opacity?: number;
  borderRadius?: number;
  glass?: boolean;
  bgTint?: string;
  frameless?: boolean;
}

export interface WeatherWidgetConfig {
  city?: string;
  lat?: number;
  lon?: number;
  unit?: 'C' | 'F';
  showForecast?: boolean;
}

export interface TodoWidgetConfig {
  title?: string;
  hideCompleted?: boolean;
  filterPriority?: 'all' | 'high' | 'medium' | 'low';
}

export interface NotesWidgetConfig {
  defaultTheme?: NoteThemeId;
  pinnedNoteId?: string;
}

export interface PomodoroWidgetConfig {
  showDailyCount?: boolean;
  muted?: boolean;
  showInTitle?: boolean;
  showTitle?: boolean;
}

export interface TranslateWidgetConfig {
  provider?: TranslateProvider;
  targetLang?: string;
}

export interface AiWidgetConfig {
  title?: string;
  placeholder?: string;
}

export interface ClockWidgetConfig {
  label?: string;
  timezone?: string;
  format24h?: boolean;
  showSeconds?: boolean;
  dialStyle?: 'digital' | 'analog';
}

export interface CountdownWidgetConfig {
  title?: string;
  targetDate?: string;
  repeatYearly?: boolean;
  isLunar?: boolean;
  mode?: 'countdown' | 'anniversary';
  accentColor?: string;
}

export interface HotlistWidgetConfig {
  source?: HotSourceId;
  enabledSources?: HotSourceId[];
  sources?: HotSourceId[];
  limit?: number;
  openInIframe?: boolean;
}

export interface QuotesWidgetConfig {
  category?: string;
  showAuthor?: boolean;
  autoRefreshMinutes?: number;
}

export interface WidgetConfigMap {
  weather: WeatherWidgetConfig;
  todo: TodoWidgetConfig;
  notes: NotesWidgetConfig;
  pomodoro: PomodoroWidgetConfig;
  translate: TranslateWidgetConfig;
  ai: AiWidgetConfig;
  clock: ClockWidgetConfig;
  countdown: CountdownWidgetConfig;
  hotlist: HotlistWidgetConfig;
  quotes: QuotesWidgetConfig;
}

export type AnyWidgetConfig = WidgetConfigMap[WidgetType];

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
  if (!item || item.type !== 'widget' || !isWidgetType(item.widgetType)) {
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
  return Boolean(item && item.type === 'link' && typeof item.url === 'string' && item.url.length > 0);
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
}

// ============================================================================
// 4. Settings (covering all 10 WebDesk settings categories)
// ============================================================================

export type SettingsTabId =
  | 'openMode'
  | 'searchBar'
  | 'dock'
  | 'icon'
  | 'clock'
  | 'wallpaper'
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
}

export type WallpaperType = 'image' | 'solid' | 'gradient' | 'bing';

export interface WallpaperSettings {
  type: WallpaperType;
  value: string;
  thumbnail?: string;
  blur: number;
  maskOpacity: number;
  autoRotateBing: boolean;
}

export type LayoutMode = 'widget' | 'minimal';
export type ThemeMode = 'light' | 'dark' | 'auto' | 'sunset';
export type PotatoModePref = 'auto' | 'on' | 'off';

export interface LayoutSettings {
  mode: LayoutMode;
  theme: ThemeMode;
  scrollSwitchPage: boolean;
  showPageIndicator: boolean;
  showAdvancedSettings?: boolean;
  potatoMode?: PotatoModePref;
  customFontFamily?: string;
  customFontUrl?: string;
  customCss?: string;
}

export interface UserSettings {
  openMode: OpenModeSettings;
  searchBar: SearchBarSettings;
  dock: DockSettings;
  icon: IconSettings;
  clock: ClockSettings;
  wallpaper: WallpaperSettings;
  layout: LayoutSettings;
}

// ============================================================================
// 5. Widget Data & Full Desktop Config
// ============================================================================

export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  priority?: 'low' | 'medium' | 'high';
  createdAt: string;
}

export type NoteThemeId = 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  color?: string;
  theme?: NoteThemeId;
  updatedAt: string;
}

export interface PomodoroState {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  completedCount: number;
  dailyHistory?: Record<string, number>;
}

export interface WeatherCoords {
  lat: number;
  lon: number;
}

export interface WidgetData {
  todos: TodoItem[];
  notes: NoteItem[];
  weatherCity: string;
  weatherCoords?: WeatherCoords;
  pomodoro: PomodoroState;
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

// ============================================================================
// 6. Config Sync & Cloud Backup API Types
// ============================================================================

export interface UserConfigResponse {
  config: DesktopConfig;
  version: number;
  isDefault: boolean;
  updatedAt: string;
}

export interface SaveConfigRequest {
  config: DesktopConfig;
  expectedVersion?: number;
}

export interface SaveConfigResponse {
  version: number;
  updatedAt: string;
}

export interface ResetConfigResponse {
  config: DesktopConfig;
  version: number;
  updatedAt: string;
}

export type BackupSource = 'manual' | 'auto' | 'pre-restore' | 'pre-reset';

export interface BackupRecord {
  id: string;
  note: string;
  source: BackupSource;
  sizeBytes: number;
  createdAt: string;
  configVersion?: number;
}

export interface BackupListResponse {
  items: BackupRecord[];
}

export interface CreateBackupRequest {
  note?: string;
  source?: 'manual' | 'auto';
  config?: DesktopConfig | null;
}

export interface LatestBackupTimeResponse {
  latestBackupAt: string | null;
  totalBackups: number;
}

// ============================================================================
// 7. Navigation Directory & Presets
// ============================================================================

export interface DirectoryCategory {
  id: string;
  name: string;
  icon?: string;
  sortOrder: number;
  roles?: RoleCategory[];
}

export interface RoleCategory {
  id: string;
  name: string;
  sortOrder: number;
}

export interface DirectoryCategoriesResponse {
  categories: DirectoryCategory[];
  roles: RoleCategory[];
}

export interface DirectoryLink {
  id: string;
  name: string;
  url: string;
  description: string;
  categoryId: string;
  roleTag?: string | null;
  icon?: string | null;
  bgColor?: string | null;
  iconText?: string | null;
  sortOrder?: number;
}

export interface DirectoryLinksResponse {
  items: DirectoryLink[];
  total: number;
  page: number;
  limit: number;
}

export interface DirectoryPresetsResponse {
  defaultDesktopPages: DesktopPage[];
  defaultDock: DockItem[];
  searchEngines: SearchEngine[];
  defaultSettings: UserSettings;
  defaultWidgetData: WidgetData;
}

export interface FetchIconResponse {
  url: string;
  domain: string;
  title: string;
  icon: string;
  fallbackColor: string;
  iconText: string;
  fetched: boolean;
}

export interface CheckEmbedResponse {
  embeddable: boolean;
  reason?: string;
}

// ============================================================================
// 8. Search & Translate Proxy
// ============================================================================

export interface SearchEnginesResponse {
  engines: SearchEngine[];
}

export interface SearchSuggestResponse {
  query: string;
  engine: string;
  suggestions: string[];
}

export type TranslateEngine = 'google' | 'mymemory' | 'baidu' | 'deepl';

export type TranslateProvider = 'auto' | TranslateEngine;

export interface TranslateRequest {
  text: string;
  from?: string;
  to?: string;
  provider?: TranslateProvider;
}

export interface TranslateExternalLinks {
  baidu: string;
  google: string;
  deepl: string;
  youdao: string;
}

export interface TranslateResponse {
  text: string;
  translatedText: string;
  detectedLang: string;
  targetLang: string;
  provider: string;
  fallbackUsed: boolean;
  externalLinks: TranslateExternalLinks;
}

// ============================================================================
// 9. Wallpapers & File Uploads
// ============================================================================

export interface WallpaperCategory {
  id: string;
  name: string;
  sortOrder: number;
}

export interface WallpaperCategoriesResponse {
  categories: WallpaperCategory[];
}

export interface WallpaperItem {
  id: string;
  category: string;
  type: 'image' | 'solid' | 'gradient';
  title: string;
  url: string;
  thumbnail?: string | null;
  fallbackColor?: string | null;
  copyright?: string | null;
  sortOrder?: number;
}

export interface WallpaperListResponse {
  category: string;
  items: WallpaperItem[];
}

export interface WallpaperFavorite {
  id: string;
  wallpaperId?: string | null;
  type: WallpaperType;
  url: string;
  thumbnail?: string | null;
  title: string;
  createdAt: string;
}

export interface WallpaperFavoritesResponse {
  items: WallpaperFavorite[];
}

export interface AddWallpaperFavoriteRequest {
  wallpaperId?: string | null;
  type: WallpaperType;
  url: string;
  thumbnail?: string | null;
  title?: string;
}

export type UploadPurpose = 'wallpaper' | 'icon' | 'avatar';

export interface UploadResponse {
  id: string;
  url: string;
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  purpose: UploadPurpose;
}

export interface UploadedAssetItem {
  id: string;
  url: string;
  filename: string;
  originalName?: string;
  mimeType: string;
  sizeBytes: number;
  purpose: UploadPurpose;
  createdAt: string;
}

export interface UploadListResponse {
  items: UploadedAssetItem[];
  usedBytes: number;
  quotaBytes: number;
}

// ============================================================================
// 10. Weather Widget
// ============================================================================

export interface WeatherDailyItem {
  date: string;
  tempMax: number;
  tempMin: number;
  weatherCode: number;
  conditionText: string;
  sunrise?: string;
  sunset?: string;
}

export interface WeatherCityCandidate {
  name: string;
  admin1?: string | null;
  country: string;
  lat: number;
  lon: number;
}

export interface WeatherCitiesResponse {
  items: WeatherCityCandidate[];
}

export interface WeatherResponse {
  city: string;
  country: string;
  lat: number;
  lon: number;
  temperature: number;
  feelsLike: number;
  humidity: number;
  windSpeed: number;
  weatherCode: number;
  conditionText: string;
  icon: string;
  daily: WeatherDailyItem[];
  updatedAt: string;
  isFallback: boolean;
}

// ============================================================================
// 11. AI Quick Chat Proxy & Cloud Encrypted Settings
// ============================================================================

export type AiRole = 'system' | 'user' | 'assistant';

export interface AiMessage {
  role: AiRole;
  content: string;
}

export interface AiChatRequest {
  baseUrl?: string;
  apiKey?: string;
  model: string;
  messages: AiMessage[];
  temperature?: number;
  stream?: boolean;
  useCloudKey?: boolean;
}

export interface AiChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AiChatResponse {
  content: string;
  model: string;
  usage?: AiChatUsage;
}

export interface AiCloudSettings {
  syncEnabled: boolean;
  baseUrl: string;
  model: string;
  hasCloudKey: boolean;
  maskedApiKey: string | null;
  updatedAt: string | null;
}

export interface UpdateAiSettingsRequest {
  syncEnabled: boolean;
  baseUrl: string;
  model: string;
  /** Optional: provide new key to encrypt & store; omit/empty to keep existing key when syncEnabled is true */
  apiKey?: string;
}

export interface LocalAiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  syncEnabled: boolean;
  systemPrompt?: string;
  /**
   * When false, `apiKey` is retained only in current tab memory / `sessionStorage`
   * and scrubbed from persistent `localStorage`.
   */
  persistKeyLocally?: boolean;
}

// ============================================================================
// 12. Presets JSON Shape (docs/presets.json)
// ============================================================================

export interface PresetsFile {
  searchEngines: SearchEngine[];
  categories: DirectoryCategory[];
  roles: RoleCategory[];
  directoryLinks: DirectoryLink[];
  defaultDesktopPages: DesktopPage[];
  defaultDock: DockItem[];
  defaultSettings: UserSettings;
  defaultWidgetData: WidgetData;
  solidWallpapers: WallpaperItem[];
  curatedWallpapers: WallpaperItem[];
}

// ============================================================================
// 13. Hot List, Daily Quote & Short-Code Desktop Share
// ============================================================================

export type HotSourceId = HotlistSource;

export interface HotListItem {
  id: string;
  title: string;
  url: string;
  hot?: string | number;
  desc?: string;
}

export interface HotListResponse {
  source: HotSourceId;
  sourceName: string;
  updatedAt: string;
  items: HotListItem[];
}

export interface QuoteResponse {
  text: string;
  from?: string | null;
  author?: string | null;
}

export interface CreateShareRequest {
  config: DesktopConfig;
  ttl?: ShareTtl;
  includeNotesTodos?: boolean;
}

export interface CreateShareResponse {
  code: string;
  expiresAt: string;
  ttl: string;
}

export type ShareDesktopResponse = CreateShareResponse;

export interface GetShareResponse {
  code: string;
  config: DesktopConfig;
  expiresAt: string;
}

// ============================================================================
// 14. Chrome MV3 Early Preload Global Declaration
// ============================================================================

export interface PotatoDetectCachePayload {
  isSoftware: boolean;
  renderer?: string;
  checkedAt?: number;
}

export interface WebDeskPreloadPayload {
  webdesk_server_url?: string;
  webdesk_auth_token?: string;
  webdesk_potato_detect_v1?: string | PotatoDetectCachePayload;
}

declare global {
  var __WEBDESK_PRELOAD__: Promise<WebDeskPreloadPayload> | undefined;
}
