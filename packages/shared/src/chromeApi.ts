/**
 * Zero-DOM Chrome MV3 API Primitives, Dual-Mode Storage/Permission Wrappers,
 * Action Badge Sync & Timestamp Self-Heal, Host Permission Pattern Resolution,
 * and Shared Server URL Input Validation.
 *
 * Strictly avoids `window` / `document` references so it is safe across MV3 Service Worker,
 * Popup, Options, New Tab, Frontend Web, and Node.js test environments.
 */

export {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  ACTION_FEEDBACK_BADGE_STALE_MS,
  type ActionBadgeSyncResult,
  clearActionFeedbackBadgeTimestamp,
  formatPendingBadgeText,
  getActionFeedbackBadgeTimestamp,
  type HealActionFeedbackBadgeOptions,
  healStaleActionFeedbackBadgeCore,
  isTransientFeedbackBadgeText,
  PENDING_BADGE_BG_COLOR,
  readActionBadgeTextSafe,
  recordActionFeedbackBadgeTimestamp,
  setActionBadgeSafe,
  syncActionBadgeForCount,
} from './chrome/actionBadge.ts';
export {
  chromePermissionsCall,
  DEFAULT_PERMITTED_HOSTS,
  type HostPermissionTargetResolution,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  isDefaultPermittedServer,
  resolveHostPermissionTarget,
  type ServerUrlValidationResult,
  type ValidateServerUrlInputOptions,
  validateServerUrlInput,
} from './chrome/hostPermissions.ts';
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
  isChromeStorageSessionAvailable,
} from './chrome/storage.ts';
export {
  type ChromeApiLike,
  type ChromeExtensionContextLike,
  type ChromePermissionsEventLike,
  type ChromePermissionsRequest,
  type ChromeRuntimeLastError,
  type ChromeStorageAreaLike,
  type ChromeStorageChange,
  type ChromeStorageReadOutcome,
  type ChromeTabLike,
  callChromeCallbackOrPromise,
  callChromeSafe,
  getChromeGlobal,
  isChromeExtensionRuntime,
} from './chrome/types.ts';
