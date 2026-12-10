/**
 * @webdesk/shared — Zero-dependency canonical cross-workspace constants,
 * contracts, storage namespaces, enumerations, and quota baselines.
 *
 * Strictly zero imports so `pendingQueue.ts`, `chromeApi.ts`, and `index.ts`
 * can depend on it unidirectionally without circular dependencies.
 */

// ============================================================================
// 1. Unified REST API Envelope & HTTP Protocol Constants
// ============================================================================

export const API_BASE_PATH = '/api/v1' as const;
export const UPLOADS_BASE_PATH = '/uploads' as const;
export const AUTH_COOKIE_NAME = 'webdesk_token' as const;
export const REQUEST_ID_HEADER = 'x-request-id' as const;
export const API_SUCCESS_CODE = 0 as const;

export const API_ERROR_CODES = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export const API_ERROR_REASON_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  SESSION_REVOKED: 'SESSION_REVOKED',
  FORBIDDEN: 'FORBIDDEN',
  ADMIN_REQUIRED: 'ADMIN_REQUIRED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  ADMIN_SELF_ACTION_FORBIDDEN: 'ADMIN_SELF_ACTION_FORBIDDEN',
  LAST_ADMIN_PROTECTED: 'LAST_ADMIN_PROTECTED',
  REGISTRATION_DISABLED: 'REGISTRATION_DISABLED',
  INVITE_CODE_REQUIRED: 'INVITE_CODE_REQUIRED',
  INVITE_CODE_INVALID: 'INVITE_CODE_INVALID',
  MAX_USERS_REACHED: 'MAX_USERS_REACHED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  USER_ALREADY_EXISTS: 'USER_ALREADY_EXISTS',
  CONFIG_VERSION_CONFLICT: 'CONFIG_VERSION_CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  UNPROCESSABLE_ENTITY: 'UNPROCESSABLE_ENTITY',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  BAD_GATEWAY: 'BAD_GATEWAY',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  DATABASE_BUSY: 'DATABASE_BUSY',
} as const;

export type ApiErrorReasonCode =
  (typeof API_ERROR_REASON_CODES)[keyof typeof API_ERROR_REASON_CODES];

export interface ApiResponse<T> {
  code: typeof API_SUCCESS_CODE;
  data: T;
  message: string;
}

export interface ApiErrorResponse {
  code: number;
  message: string;
  errorCode?: ApiErrorReasonCode | string;
}

export type ApiEnvelope<T> = ApiResponse<T> | ApiErrorResponse;

export function isApiSuccessEnvelope<T = unknown>(payload: unknown): payload is ApiResponse<T> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const record = payload as Record<string, unknown>;
  return record.code === API_SUCCESS_CODE && typeof record.message === 'string' && 'data' in record;
}

export function isApiErrorEnvelope(payload: unknown): payload is ApiErrorResponse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const record = payload as Record<string, unknown>;
  return (
    typeof record.code === 'number' &&
    record.code !== API_SUCCESS_CODE &&
    typeof record.message === 'string'
  );
}

// ============================================================================
// 2. Storage Key Conventions & Account Isolation Helpers
// ============================================================================

export const WEB_STORAGE_KEYS = {
  GUEST_CONFIG: 'webdesk_guest_config_v1',
  GUEST_CONFIG_USER_PREFIX: 'webdesk_guest_config_v1:',
  USER_CONFIG_PREFIX: 'webdesk_user_config_v1:',
  CONFIG_META: 'webdesk_config_meta_v1',
  CONFIG_META_USER_PREFIX: 'webdesk_config_meta_v1:',
  BOUND_USER_ID: 'webdesk_bound_user_id_v1',
  GUEST_DIRTY: 'webdesk_guest_dirty',
  CLOUD_DIRTY: 'webdesk_cloud_dirty',
  CLOUD_DIRTY_USER_PREFIX: 'webdesk_cloud_dirty:',
  WP_TINY_POSTER: 'webdesk_wp_tiny_poster',
  POTATO_DETECT: 'webdesk_potato_detect_v1',
  LOCALE: 'webdesk_locale_v1',
  SUN_TIMES: 'webdesk_sun_times_v1',
} as const;

export const IDB_ASSETS_DB_NAME = 'webdesk_assets_v1' as const;

export const SESSION_PRIVACY_PREFIXES = [
  WEB_STORAGE_KEYS.GUEST_CONFIG_USER_PREFIX,
  WEB_STORAGE_KEYS.CONFIG_META_USER_PREFIX,
  WEB_STORAGE_KEYS.USER_CONFIG_PREFIX,
  WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX,
] as const;

export const SESSION_PRIVACY_EXACT_KEYS = [WEB_STORAGE_KEYS.WP_TINY_POSTER] as const;

export const EXTENSION_STORAGE_KEYS = {
  SERVER_URL: 'webdesk_server_url',
  AUTH_TOKEN: 'webdesk_auth_token',
  AUTH_STORAGE_MODE: 'webdesk_auth_storage_mode',
  META: 'webdesk_meta',
  PENDING_ADDS: 'webdesk_pending_adds',
  PENDING_ADD_PREFIX: 'webdesk_pending_add:',
  FEEDBACK_BADGE_TS: 'webdesk_feedback_badge_ts',
  POPUP_HEALTH_CACHE: 'webdesk_popup_health_cache_v1',
  CONTEXT_MENU_SIGNATURE: 'webdesk_ctx_menu_sig_v1',
  CONTEXT_MENU_ENABLED: 'webdesk_ext_context_menu_enabled',
  LOCALE: 'webdesk_locale_v1',
} as const;

export const EXTENSION_RUNTIME_MESSAGES = {
  FLUSH_CLOUD_SYNC: 'WEBDESK_FLUSH_CLOUD_SYNC',
} as const;

export type ExtensionAuthStorageMode = 'local' | 'session';

export function normalizeExtensionAuthStorageMode(value: unknown): ExtensionAuthStorageMode {
  return value === 'session' ? 'session' : 'local';
}

export function normalizeExtensionContextMenuEnabled(value: unknown): boolean {
  return value !== false;
}

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export function normalizeAppLocale(value: unknown): AppLocale {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower.startsWith('en')) {
      return 'en-US';
    }
    if (lower.startsWith('zh')) {
      return 'zh-CN';
    }
  }
  return 'zh-CN';
}

export interface ExtensionMetaFolder {
  id: string;
  name: string;
}

export interface ExtensionMetaPage {
  id: string;
  name: string;
  folders: ExtensionMetaFolder[];
}

export interface ExtensionMetaUser {
  id: string;
  username: string;
  nickname: string;
  avatar: string | null;
}

export interface ExtensionMetaExistingUrl {
  url: string;
  location: string;
}

export interface ExtensionMetadata {
  pages: ExtensionMetaPage[];
  user: ExtensionMetaUser | null;
  updatedAt: number;
  existingUrls?: ExtensionMetaExistingUrl[];
}

export interface WebDeskPreloadPayload extends Record<string, unknown> {
  __preloadError?: boolean;
  __preloadErrorMessage?: string;
  __preloadSessionResolved?: boolean;
  __clearSensitive?: () => void;
  clearSensitive?: () => void;
}

export interface WebDeskPreloadGlobal {
  __WEBDESK_PRELOAD__?: Promise<WebDeskPreloadPayload> & {
    clearSensitive?: () => void;
  };
  __WEBDESK_CLEAR_PRELOAD__?: () => void;
}

export function buildAccountScopedStorageKey(
  baseKey: string,
  userId?: string | number | null,
): string {
  if (typeof userId === 'number') {
    return Number.isFinite(userId) ? `${baseKey}:${String(userId)}` : baseKey;
  }
  if (typeof userId === 'string') {
    const trimmed = userId.trim();
    return trimmed.length > 0 ? `${baseKey}:${trimmed}` : baseKey;
  }
  return baseKey;
}

export function buildPendingBookmarkKey(id: string): string {
  return `${EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX}${id.trim()}`;
}

// ============================================================================
// 3. Widget, Tile, Size, Action, Backup & Share Enumerations
// ============================================================================

export const WIDGET_TYPES = [
  'weather',
  'todo',
  'notes',
  'pomodoro',
  'translate',
  'clock',
  'countdown',
  'hotlist',
  'quotes',
] as const;

export type WidgetType = (typeof WIDGET_TYPES)[number];

export const WidgetTypeEnum = {
  WEATHER: 'weather',
  TODO: 'todo',
  NOTES: 'notes',
  POMODORO: 'pomodoro',
  TRANSLATE: 'translate',
  CLOCK: 'clock',
  COUNTDOWN: 'countdown',
  HOTLIST: 'hotlist',
  QUOTES: 'quotes',
} as const;

export const ITEM_TYPES = ['link', 'folder', 'widget', 'system', 'tool'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_SIZES = ['1x1', '2x1', '1x2', '2x2', '4x2'] as const;
export type ItemSize = (typeof ITEM_SIZES)[number];

export const SYSTEM_ACTIONS = [
  'settings',
  'wallpaper',
  'add-icon',
  'bookmarks',
  'extensions',
  'guide',
  'json-tool',
  'qrcode-tool',
  'translate-tool',
] as const;
export type SystemAction = (typeof SYSTEM_ACTIONS)[number];

export const HOTLIST_SOURCES = [
  'github',
  'hackernews',
  'v2ex',
  'bilibili',
  'juejin',
  'sspai',
  'weibo',
  'zhihu',
] as const;
export type HotlistSource = (typeof HOTLIST_SOURCES)[number];

export const SHARE_TTLS = ['15m', '24h', '7d'] as const;
export type ShareTtl = (typeof SHARE_TTLS)[number];

export const BACKUP_SOURCES = ['manual', 'auto', 'pre-restore', 'pre-reset'] as const;
export type BackupSource = (typeof BACKUP_SOURCES)[number];

const WIDGET_TYPE_SET = /*#__PURE__*/ new Set<string>(WIDGET_TYPES);
const ITEM_TYPE_SET = /*#__PURE__*/ new Set<string>(ITEM_TYPES);
const ITEM_SIZE_SET = /*#__PURE__*/ new Set<string>(ITEM_SIZES);
const SYSTEM_ACTION_SET = /*#__PURE__*/ new Set<string>(SYSTEM_ACTIONS);
const HOTLIST_SOURCE_SET = /*#__PURE__*/ new Set<string>(HOTLIST_SOURCES);
const SHARE_TTL_SET = /*#__PURE__*/ new Set<string>(SHARE_TTLS);
const BACKUP_SOURCE_SET = /*#__PURE__*/ new Set<string>(BACKUP_SOURCES);

export function isWidgetType(value: unknown): value is WidgetType {
  return typeof value === 'string' && WIDGET_TYPE_SET.has(value);
}

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && ITEM_TYPE_SET.has(value);
}

export function isItemSize(value: unknown): value is ItemSize {
  return typeof value === 'string' && ITEM_SIZE_SET.has(value);
}

export function isSystemAction(value: unknown): value is SystemAction {
  return typeof value === 'string' && SYSTEM_ACTION_SET.has(value);
}

export function isHotlistSource(value: unknown): value is HotlistSource {
  return typeof value === 'string' && HOTLIST_SOURCE_SET.has(value);
}

export function isShareTtl(value: unknown): value is ShareTtl {
  return typeof value === 'string' && SHARE_TTL_SET.has(value);
}

export function isBackupSource(value: unknown): value is BackupSource {
  return typeof value === 'string' && BACKUP_SOURCE_SET.has(value);
}

// ============================================================================
// 4. Rate Limit, Quota & Deployment Security Baselines
// ============================================================================

export const DEFAULT_OFFICIAL_SERVER_URL = 'https://webdesk.dyos.top' as const;
export const DEFAULT_EXTENSION_ID = 'gcjapfhfjkajhphodmbapdfgafoodajg' as const;
export const DEFAULT_TRUSTED_PROXIES = ['127.0.0.1/32', '::1/128'] as const;

export const RATE_LIMIT_DEFAULTS = {
  DIRECTORY_PROXY_PER_MIN: 60,
  UPLOAD_PER_MIN: 20,
  CONFIG_WRITE_PER_MIN: 60,
  BACKUP_WRITE_PER_MIN: 60,
  WALLPAPER_FAV_WRITE_PER_MIN: 60,
  AUTH_REGISTER_PER_MIN: 15,
  AUTH_LOGIN_SUCCESS_PER_MIN: 20,
  AUTH_LOGIN_ACCOUNT_FAILURES_5M: 10,
  AUTH_LOGIN_IP_FAILURES_5M: 25,
  SHARE_CREATE_PER_HOUR: 10,
  SHARE_READ_PER_MIN: 30,
  SEARCH_TRANSLATE_PER_MIN: 60,
  SEARCH_SUGGEST_PER_MIN: 120,
  WEATHER_ANON_PER_MIN: 60,
  WEATHER_USER_PER_MIN: 120,
  WEATHER_CITY_SEARCH_PER_MIN: 60,
  WEATHER_FORCE_REFRESH_PER_MIN: 8,
} as const;

export const QUOTA_LIMITS = {
  DEFAULT_MAX_UPLOAD_QUOTA_MB: 100,
  MAX_SINGLE_UPLOAD_BYTES: 10 * 1024 * 1024,
  MAX_SVG_UPLOAD_BYTES: 256 * 1024,
  UPLOAD_ROUTE_BODY_LIMIT_BYTES: 12 * 1024 * 1024,
  JSON_BODY_LIMIT_BYTES: 1024 * 1024,
  MAX_SHARE_PAYLOAD_BYTES: 256 * 1024,
  MAX_MANUAL_BACKUPS: 20,
  MAX_AUTO_BACKUPS: 20,
  MAX_PENDING_BOOKMARKS: 200,
  MIN_PROD_JWT_SECRET_BYTES: 32,
  MIN_METRICS_TOKEN_BYTES: 32,
  MAX_URL_LENGTH: 2048,
  MAX_WALLPAPER_FAVORITE_ID_CHARS: 128,
  MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES: 64 * 1024,
  MAX_WALLPAPER_FAVORITES_PER_USER: 1000,
  MAX_WALLPAPER_FAVORITES_TOTAL_BYTES: 4 * 1024 * 1024,
  MAX_UPLOAD_FILES_PER_USER: 1000,
  MAX_ACTIVE_SESSIONS_PER_USER: 50,
  MAX_SESSIONS_LIST_LIMIT: 100,
} as const;
