/**
 * Zero-DOM Pending Extension Bookmark Queue for Chrome MV3 Service Worker & Popup.
 * Thin re-export over `@webdesk/shared` single source of truth.
 */
export {
  countPendingBookmarksInStorage,
  enqueuePendingBookmark,
  enqueuePendingBookmark as enqueuePendingBookmarkZeroDom,
  isValidPendingExtensionBookmark,
  withPendingQueueLock,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
