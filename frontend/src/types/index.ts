/**
 * Canonical TypeScript types for WebDesk Cloud Desktop.
 * Thin barrel re-exporting shared contracts and domain-specific type modules.
 */

import type { WebDeskPreloadPayload } from '@webdesk/shared';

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
  isHotlistSource,
  isItemSize,
  isItemType,
  isShareTtl,
  isSystemAction,
  isWidgetType,
} from '@webdesk/shared';
export type {
  ApiEnvelope,
  ApiErrorCode,
  ApiErrorResponse,
  ApiResponse,
  BackupSource,
  HotlistSource,
  ItemSize,
  ItemType,
  ShareTtl,
  SystemAction,
  WebDeskPreloadGlobal,
  WebDeskPreloadPayload,
  WidgetType,
} from '@webdesk/shared';

export * from './api.ts';
export * from './auth.ts';
export * from './desktop.ts';
export * from './widgets.ts';

declare global {
  var __WEBDESK_PRELOAD__:
    | (Promise<WebDeskPreloadPayload> & { clearSensitive?: () => void })
    | undefined;
}
