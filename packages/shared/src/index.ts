/**
 * @webdesk/shared — Canonical cross-workspace contracts, storage namespaces,
 * widget/tile enumerations, and rate-limit/quota baselines for WebDesk.
 *
 * Compatible with TypeScript `verbatimModuleSyntax` and Node 22 `--experimental-strip-types`.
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
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export interface ApiResponse<T> {
  code: typeof API_SUCCESS_CODE;
  data: T;
  message: string;
}

export interface ApiErrorResponse {
  code: number;
  message: string;
}

export type ApiEnvelope<T> = ApiResponse<T> | ApiErrorResponse;

export function isApiSuccessEnvelope<T = unknown>(
  payload: unknown,
): payload is ApiResponse<T> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const record = payload as Record<string, unknown>;
  return (
    record.code === API_SUCCESS_CODE &&
    typeof record.message === 'string' &&
    'data' in record
  );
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
  USER_CONFIG_PREFIX: 'webdesk_user_config_v1:',
  BOUND_USER_ID: 'webdesk_bound_user_id_v1',
  GUEST_DIRTY: 'webdesk_guest_dirty',
  CLOUD_DIRTY: 'webdesk_cloud_dirty',
  CLOUD_DIRTY_USER_PREFIX: 'webdesk_cloud_dirty:',
  AI_CONFIG: 'webdesk_ai_config_v1',
  AI_CONFIG_USER_PREFIX: 'webdesk_ai_config_v1:',
  AI_SESSIONS: 'webdesk_ai_sessions_v1',
  AI_SESSIONS_USER_PREFIX: 'webdesk_ai_sessions_v1:',
  POTATO_DETECT: 'webdesk_potato_detect_v1',
} as const;

export const EXTENSION_STORAGE_KEYS = {
  SERVER_URL: 'webdesk_server_url',
  AUTH_TOKEN: 'webdesk_auth_token',
  AUTH_STORAGE_MODE: 'webdesk_auth_storage_mode',
  META: 'webdesk_meta',
  PENDING_ADDS: 'webdesk_pending_adds',
  PENDING_ADD_PREFIX: 'webdesk_pending_add:',
} as const;

export type ExtensionAuthStorageMode = 'local' | 'session';

export function normalizeExtensionAuthStorageMode(value: unknown): ExtensionAuthStorageMode {
  return value === 'session' ? 'session' : 'local';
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

export interface ExtensionMetadata {
  pages: ExtensionMetaPage[];
  user: ExtensionMetaUser | null;
  updatedAt: number;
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
  'ai',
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
  AI: 'ai',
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
  'ai-chat',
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

const WIDGET_TYPE_SET = new Set<string>(WIDGET_TYPES);
const ITEM_TYPE_SET = new Set<string>(ITEM_TYPES);
const ITEM_SIZE_SET = new Set<string>(ITEM_SIZES);
const SYSTEM_ACTION_SET = new Set<string>(SYSTEM_ACTIONS);
const HOTLIST_SOURCE_SET = new Set<string>(HOTLIST_SOURCES);
const SHARE_TTL_SET = new Set<string>(SHARE_TTLS);
const BACKUP_SOURCE_SET = new Set<string>(BACKUP_SOURCES);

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
  AI_CHAT_PER_MIN: 30,
  DIRECTORY_PROXY_PER_MIN: 60,
  AUTH_REGISTER_PER_MIN: 15,
  AUTH_LOGIN_ACCOUNT_FAILURES_5M: 10,
  AUTH_LOGIN_IP_FAILURES_5M: 25,
  SHARE_CREATE_PER_HOUR: 10,
  SHARE_READ_PER_MIN: 30,
  SEARCH_TRANSLATE_PER_MIN: 60,
  SEARCH_SUGGEST_PER_MIN: 120,
  WEATHER_COORDS_PER_MIN: 60,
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
  MIN_PROD_ENCRYPTION_KEY_BYTES: 32,
} as const;

// ============================================================================
// 5. Shared Zero-DOM Palette, JWT, URL/Icon Security & MV3 Pending Bookmark Queue
// ============================================================================

export {
  DIRECTORY_FALLBACK_COLORS,
  ICON_FALLBACK_COLORS,
  pickFallbackColor,
} from './palette.ts';

export {
  decodeJwtExp,
  decodeJwtPayload,
  isJwtExpired,
  type JwtPayloadClaims,
} from './jwt.ts';

export {
  IDB_ASSET_URL_RE,
  MAX_FAVICON_URL_LENGTH,
  SAFE_DATA_IMAGE_RE,
  deriveFaviconFromUrl,
  extractWebHostname,
  isIdbAssetUrl,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  normalizeServerBaseUrl,
  sanitizeBookmarkFaviconUrl,
  sanitizeIconCandidateUrl,
  validateAndNormalizeWebUrl,
} from './urlSecurity.ts';

export {
  chromeStorageLocalGet,
  chromeStorageLocalGetByPrefix,
  chromeStorageLocalGetByPrefixDetailed,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  chromeStorageSessionGet,
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  countPendingBookmarksInStorage,
  enqueuePendingBookmark,
  isChromeStorageSessionAvailable,
  isValidPendingExtensionBookmark,
  safePendingBookmarkCreatedAt,
  withPendingQueueLock,
  type ChromeStorageReadOutcome,
  type PendingBookmarkItemSize,
  type PendingBookmarkTargetType,
  type PendingExtensionBookmark,
} from './pendingQueue.ts';
