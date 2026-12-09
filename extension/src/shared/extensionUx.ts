/**
 * Compatibility barrel re-exporting split MV3 Extension UX helpers:
 * - `./tabFocus.ts` (SW + NewTab + Popup + Options tab deduplication, badge sync & bookmark ID)
 * - `./swContextMenus.ts` (SW bilingual context menu builder & signature persistence)
 * - `./popupHealthCache.ts` (Popup/Options short-term health check cache)
 * - `./authInspect.ts` (Popup/Options JWT expiry pre-check & cross-browser origin info)
 *
 * Service Worker code (`handlers.ts`, `service-worker.ts`) imports directly from
 * `tabFocus.ts` and `swContextMenus.ts` to keep SW cold-start bundles minimal.
 */
export {
  type AuthTokenState,
  decodeJwtPayload,
  type ExtensionOriginInfo,
  type ExtensionRuntimeOriginApi,
  getJwtExpiryMs,
  inspectAuthTokenState,
  resolveExtensionOriginInfo,
} from './authInspect.ts';
export {
  clearCachedPopupServerHealth,
  getCachedPopupServerHealth,
  POPUP_HEALTH_CACHE_KEY,
  POPUP_HEALTH_CACHE_TTL_MS,
  POPUP_HEALTH_FAILED_CACHE_TTL_MS,
  setCachedPopupServerHealth,
} from './popupHealthCache.ts';
export {
  buildContextMenuDefinitions,
  CONTEXT_MENU_SIGNATURE_SESSION_KEY,
  type ContextMenuContextType,
  type ContextMenuFolderSummary,
  type ContextMenuItemDefinition,
  type ContextMenuPageSummary,
  clearPersistedContextMenuSignature,
  computeContextMenuPagesSignature,
  extractValidMetaPages,
  getPersistedContextMenuSignature,
  MAX_CONTEXT_MENU_FOLDERS_PER_PAGE,
  MENU_ID_ADD_LINK,
  MENU_ID_ADD_LINK_DOCK,
  MENU_ID_ADD_LINK_ROOT,
  MENU_ID_ADD_PAGE,
  MENU_ID_ADD_PAGE_DOCK,
  MENU_ID_ADD_PAGE_ROOT,
  MENU_ID_CLIP_NOTE,
  MENU_ID_CLIP_TODO,
  MENU_PREFIX_ADD_LINK_FOLDER,
  MENU_PREFIX_ADD_LINK_SUBMENU,
  MENU_PREFIX_ADD_LINK_TARGET,
  MENU_PREFIX_ADD_PAGE_FOLDER,
  MENU_PREFIX_ADD_PAGE_SUBMENU,
  MENU_PREFIX_ADD_PAGE_TARGET,
  type ParsedContextMenuClickTarget,
  parseContextMenuClickTarget,
  setPersistedContextMenuSignature,
} from './swContextMenus.ts';
export {
  clearActionFeedbackBadgeTimestamp,
  createExtensionBookmarkId,
  formatPendingBadgeText,
  hasActiveWebDeskNewTab,
  healStaleActionFeedbackBadge,
  isMatchingNewTabUrl,
  isTransientFeedbackBadgeText,
  openOrFocusWebDeskTab,
  PENDING_BADGE_BG_COLOR,
  recordActionFeedbackBadgeTimestamp,
  syncPendingQueueActionBadge,
} from './tabFocus.ts';
