/**
 * Zero-DOM MV3 Pending Bookmark Queue & Cross-Context Web Lock Primitives.
 *
 * Shared across `extension/src/background/service-worker.ts`, `extension/src/popup/PopupApp.tsx`,
 * and `frontend/src/utils/extensionBridge` to eliminate dual maintenance while strictly
 * avoiding any `window` / `document` references or circular imports.
 */

import {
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
  healStaleActionFeedbackBadgeCore,
  isChromeStorageSessionAvailable,
  syncActionBadgeForCount,
  type ActionBadgeSyncResult,
  type ChromeStorageReadOutcome,
  type HealActionFeedbackBadgeOptions,
} from './chromeApi.ts';
import {
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  buildPendingBookmarkKey,
  isItemSize,
  type ItemSize,
} from './constants.ts';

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
  type ChromeStorageReadOutcome,
};

const PENDING_QUEUE_LOCK_NAME = 'webdesk_pending_consumer';

export type PendingBookmarkItemSize = ItemSize;
export type PendingBookmarkTargetType = 'page' | 'folder' | 'dock';

export interface PendingExtensionBookmark {
  id: string;
  title: string;
  url: string;
  icon?: string;
  bgColor?: string;
  size?: PendingBookmarkItemSize;
  targetType: PendingBookmarkTargetType;
  targetPageId?: string;
  targetFolderId?: string;
  createdAt: number;
}

interface MinimalNavigatorWithLocks {
  locks?: {
    request?: (
      name: string,
      callback: () => Promise<void>,
    ) => Promise<unknown>;
  };
}

let fallbackQueueLockChain: Promise<void> = Promise.resolve();

/**
 * Cross-context mutex using Web Locks API (`navigator.locks`) when available,
 * falling back to an in-process Promise chain in Node.js tests.
 */
export function withPendingQueueLock(task: () => Promise<void>): Promise<void> {
  const nav =
    typeof globalThis !== 'undefined'
      ? (globalThis as unknown as { navigator?: MinimalNavigatorWithLocks }).navigator
      : undefined;

  if (nav?.locks && typeof nav.locks.request === 'function') {
    return nav.locks
      .request(PENDING_QUEUE_LOCK_NAME, async () => {
        await task();
      })
      .then(() => undefined);
  }

  const next = fallbackQueueLockChain.then(task, task);
  fallbackQueueLockChain = next.catch(() => {});
  return next;
}

export function isValidPendingExtensionBookmark(
  entry: unknown,
): entry is PendingExtensionBookmark {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const candidate = entry as Record<string, unknown>;

  if (typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
    return false;
  }
  if (typeof candidate.title !== 'string') {
    return false;
  }
  if (typeof candidate.url !== 'string' || candidate.url.trim().length === 0) {
    return false;
  }
  if (
    candidate.targetType !== 'page' &&
    candidate.targetType !== 'folder' &&
    candidate.targetType !== 'dock'
  ) {
    return false;
  }
  if (typeof candidate.createdAt !== 'number' || !Number.isFinite(candidate.createdAt)) {
    return false;
  }
  if (candidate.size !== undefined && !isItemSize(candidate.size)) {
    return false;
  }
  if (candidate.icon !== undefined && typeof candidate.icon !== 'string') {
    return false;
  }
  if (candidate.bgColor !== undefined && typeof candidate.bgColor !== 'string') {
    return false;
  }
  if (candidate.targetPageId !== undefined && typeof candidate.targetPageId !== 'string') {
    return false;
  }
  if (candidate.targetFolderId !== undefined && typeof candidate.targetFolderId !== 'string') {
    return false;
  }

  return true;
}

export function safePendingBookmarkCreatedAt(entry: { createdAt?: unknown }): number {
  return typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
    ? entry.createdAt
    : 0;
}

/**
 * Enqueue a pending bookmark into `chrome.storage.local` under `webdesk_pending_add:<id>`
 * synchronized via Web Lock `'webdesk_pending_consumer'`.
 * - Enforces a strict capacity cap (default `QUOTA_LIMITS.MAX_PENDING_BOOKMARKS`), evicting oldest
 *   entries by `createdAt` (and malformed keys) **before** writing the new entry so the queue
 *   can self-heal even when storage quota is full.
 * - Uses `chromeStorageLocalGetByPrefixDetailed` and rejects on transient read errors so capacity
 *   pruning is never silently skipped.
 * - Propagates storage write failures (`chrome.runtime.lastError` / quota exceeded) by rejecting.
 */
export async function enqueuePendingBookmark(
  entry: PendingExtensionBookmark,
  maxCapacity: number = QUOTA_LIMITS.MAX_PENDING_BOOKMARKS,
): Promise<void> {
  const cap = Math.max(1, Math.floor(maxCapacity));
  const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
  const targetKey = buildPendingBookmarkKey(entry.id);

  await withPendingQueueLock(async () => {
    const existingOutcome = await chromeStorageLocalGetByPrefixDetailed([prefix]);
    if (existingOutcome.hasError) {
      throw new Error('Failed to read pending bookmark queue from storage');
    }

    const existingValid: Array<{ key: string; id: string; createdAt: number }> = [];
    const keysToEvict: string[] = [];

    for (const [key, rawVal] of Object.entries(existingOutcome.data)) {
      if (!key.startsWith(prefix) || key === targetKey) continue;
      if (isValidPendingExtensionBookmark(rawVal)) {
        existingValid.push({
          key,
          id: rawVal.id,
          createdAt: safePendingBookmarkCreatedAt(rawVal),
        });
      } else {
        keysToEvict.push(key);
      }
    }

    if (existingValid.length >= cap) {
      existingValid.sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      );
      const overflowCount = existingValid.length - cap + 1;
      for (let i = 0; i < overflowCount; i += 1) {
        keysToEvict.push(existingValid[i].key);
      }
    }

    if (keysToEvict.length > 0) {
      await chromeStorageLocalRemoveAsync(keysToEvict);
    }
    await chromeStorageLocalSetAsync({ [targetKey]: entry });
  });
}

/**
 * Count currently unconsumed valid pending bookmarks in `chrome.storage.local`
 * (`webdesk_pending_add:*` + legacy `webdesk_pending_adds`).
 */
export async function countPendingBookmarksInStorage(): Promise<number> {
  const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
  const legacyKey = EXTENSION_STORAGE_KEYS.PENDING_ADDS;
  const allData = await chromeStorageLocalGetByPrefix([prefix], [legacyKey]);

  const uniqueIds = new Set<string>();
  for (const [key, rawVal] of Object.entries(allData)) {
    if (key.startsWith(prefix) && isValidPendingExtensionBookmark(rawVal)) {
      uniqueIds.add(rawVal.id);
    }
  }

  const rawLegacy = allData[legacyKey];
  if (Array.isArray(rawLegacy)) {
    for (const item of rawLegacy) {
      if (isValidPendingExtensionBookmark(item)) {
        uniqueIds.add(item.id);
      }
    }
  }

  return uniqueIds.size;
}

/**
 * Convenience wrapper over `syncActionBadgeForCount` backed by `countPendingBookmarksInStorage`.
 */
export async function syncPendingBookmarksBadge(
  hasActiveTab: boolean | (() => Promise<boolean>) = false,
): Promise<ActionBadgeSyncResult> {
  const pendingCount = await countPendingBookmarksInStorage();
  if (pendingCount <= 0) {
    return syncActionBadgeForCount(0, false);
  }
  const activeTab =
    typeof hasActiveTab === 'function' ? await hasActiveTab() : Boolean(hasActiveTab);
  return syncActionBadgeForCount(pendingCount, activeTab);
}

/**
 * Convenience wrapper over `healStaleActionFeedbackBadgeCore` backed by `countPendingBookmarksInStorage`.
 */
export function healStalePendingFeedbackBadge(
  options: Omit<HealActionFeedbackBadgeOptions, 'getPendingCount'> = {},
): Promise<boolean> {
  return healStaleActionFeedbackBadgeCore({
    ...options,
    getPendingCount: countPendingBookmarksInStorage,
  });
}
