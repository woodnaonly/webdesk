import {
  chromeStorageLocalGetByPrefix,
  chromeStorageLocalGetDetailed,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  clearActionFeedbackBadgeTimestamp,
  countPendingBookmarksInStorage,
  EXTENSION_STORAGE_KEYS,
  enqueuePendingBookmark,
  healStalePendingFeedbackBadge,
  isTransientFeedbackBadgeText,
  isValidPendingExtensionBookmark,
  type PendingExtensionBookmark,
  readActionBadgeTextSafe,
  safePendingBookmarkCreatedAt,
  syncActionBadgeForCount,
  withPendingQueueLock,
} from '@webdesk/shared';
import type { DesktopPage, UserProfile } from '../../types/index.ts';
import {
  type ChromeStorageChange,
  type ExtensionMetadata,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  getChromeApi,
  getLastMirroredUser,
  isChromeExtension,
  MAX_PENDING_EXTENSION_BOOKMARKS,
  setLastMirroredUser,
} from './chromeRuntime.ts';

function extractValidMetaUser(raw: unknown): ExtensionMetaUser | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== 'string' || !rec.id.trim() || typeof rec.username !== 'string') {
    return null;
  }
  return {
    id: rec.id,
    username: rec.username,
    nickname: typeof rec.nickname === 'string' ? rec.nickname : rec.username,
    avatar: typeof rec.avatar === 'string' ? rec.avatar : null,
  };
}

let lastAttachedMetaOnChanged: unknown = null;

function handleMetaStorageChanged(
  changes: Record<string, ChromeStorageChange>,
  areaName: string,
): void {
  if (areaName !== 'local') return;
  if (!(EXTENSION_STORAGE_KEYS.META in changes)) return;
  const nextMeta = changes[EXTENSION_STORAGE_KEYS.META]?.newValue;
  if (nextMeta && typeof nextMeta === 'object' && !Array.isArray(nextMeta)) {
    setLastMirroredUser(extractValidMetaUser((nextMeta as Record<string, unknown>).user));
  } else {
    setLastMirroredUser(null);
  }
}

function ensureMetaStorageChangeSync(): void {
  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!isChromeExtension() || !onChanged || typeof onChanged.addListener !== 'function') {
    return;
  }
  if (lastAttachedMetaOnChanged === onChanged) {
    return;
  }
  lastAttachedMetaOnChanged = onChanged;
  onChanged.addListener(handleMetaStorageChanged);
}

let metaWriteChain: Promise<void> = Promise.resolve();

/**
 * Wait for any queued `syncExtensionMetadata` read-merge-write operations to settle.
 */
export function flushExtensionMetadataWrites(): Promise<void> {
  return metaWriteChain;
}

/**
 * Mirror lightweight desktop pages/folders and user profile into `chrome.storage.local['webdesk_meta']`
 * so the Extension Popup & Background Context Menu can target any Page or Folder.
 *
 * Cross-tab overwrite protection:
 * - Subscribes to `chrome.storage.onChanged` to keep `lastMirroredUser` synchronized across tabs.
 * - Pass `user` explicitly (`UserProfile` or `null`) to update/clear user info immediately.
 * - Omit `user` (`undefined`) when only pages changed: reads the authoritative `webdesk_meta.user`
 *   from `chrome.storage.local` before writing so an older logged-out tab never overwrites
 *   a newly logged-in user with `user: null`.
 */
export function syncExtensionMetadata(pages: DesktopPage[], user?: UserProfile | null): void {
  const explicitUserProvided = user !== undefined;
  const explicitMetaUser: ExtensionMetaUser | null = user
    ? {
        id: user.id,
        username: user.username,
        nickname: user.nickname,
        avatar: user.avatar,
      }
    : null;

  if (explicitUserProvided) {
    setLastMirroredUser(explicitMetaUser);
  }

  if (!isChromeExtension()) return;

  ensureMetaStorageChangeSync();

  const metaPages: ExtensionMetaPage[] = pages.map((page) => ({
    id: page.id,
    name: page.name,
    folders: page.items
      .filter((item) => item.type === 'folder')
      .map((folder) => ({ id: folder.id, name: folder.name })),
  }));

  const runWrite = async (): Promise<void> => {
    let resolvedUser: ExtensionMetaUser | null;
    if (explicitUserProvided) {
      resolvedUser = explicitMetaUser;
    } else {
      const existingRes = await chromeStorageLocalGetDetailed([EXTENSION_STORAGE_KEYS.META]);
      const rawExisting = existingRes.data[EXTENSION_STORAGE_KEYS.META];
      if (
        !existingRes.hasError &&
        rawExisting &&
        typeof rawExisting === 'object' &&
        !Array.isArray(rawExisting) &&
        'user' in rawExisting
      ) {
        resolvedUser = extractValidMetaUser((rawExisting as Record<string, unknown>).user);
        setLastMirroredUser(resolvedUser);
      } else {
        resolvedUser = getLastMirroredUser();
      }
    }

    const payload: ExtensionMetadata = {
      pages: metaPages,
      user: resolvedUser,
      updatedAt: Date.now(),
    };

    await chromeStorageLocalSetAsync({ [EXTENSION_STORAGE_KEYS.META]: payload }).catch(() => {
      // Background fire-and-forget storage mirror
    });
  };

  metaWriteChain = metaWriteChain.then(runWrite, runWrite).catch(() => {});
}

export const enqueuePendingExtensionBookmark = enqueuePendingBookmark;

export type PendingBookmarkAddResult =
  | boolean
  | undefined
  | Promise<boolean | undefined>
  | Promise<void>;

export type PendingBookmarkAddHandler =
  | ((entry: PendingExtensionBookmark) => PendingBookmarkAddResult)
  | ((entry: PendingExtensionBookmark) => void);

export interface ConsumePendingExtensionAddsOptions {
  /**
   * Optional flush hook invoked after applying one or more queued bookmarks and
   * BEFORE removing their keys from `chrome.storage.local`. Returning `false` or
   * throwing preserves the keys in `chrome.storage.local` so they will be retried.
   */
  onBeforeCommit?: (() => PendingBookmarkAddResult) | (() => void);
}

async function syncOrHealActionBadgeAfterDrain(drainedAny: boolean): Promise<void> {
  const api = getChromeApi();
  if (!api?.action?.setBadgeText) return;

  if (!drainedAny) {
    await healStalePendingFeedbackBadge();
    return;
  }

  const remaining = await countPendingBookmarksInStorage();
  const currentBadge = await readActionBadgeTextSafe();
  if (isTransientFeedbackBadgeText(currentBadge)) {
    // Only heal if stale (respects fresh SW feedback timestamp in `webdesk_feedback_badge_ts`),
    // preserving an unexpired `'✓'` feedback badge on live drain to 0 so the SW 2.5s timer clears it.
    await healStalePendingFeedbackBadge();
    return;
  }

  if (remaining <= 0) {
    await clearActionFeedbackBadgeTimestamp();
    syncActionBadgeForCount(0, false);
    return;
  }

  syncActionBadgeForCount(remaining, false);
}

function pruneProcessedIdsIfNeeded(processedIds: Set<string>): void {
  const maxTracked = MAX_PENDING_EXTENSION_BOOKMARKS * 4;
  while (processedIds.size > maxTracked) {
    const oldest = processedIds.values().next().value;
    if (oldest === undefined) break;
    processedIds.delete(oldest);
  }
}

async function drainPendingStorageUnderLock(
  onAdd: PendingBookmarkAddHandler,
  processedIds: Set<string>,
  options?: ConsumePendingExtensionAddsOptions,
): Promise<void> {
  await withPendingQueueLock(async () => {
    const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
    const allData = await chromeStorageLocalGetByPrefix(
      [prefix],
      [EXTENSION_STORAGE_KEYS.PENDING_ADDS],
    );

    const standaloneItems: Array<{ key: string; entry: PendingExtensionBookmark }> = [];
    const malformedOrEvictedKeys: string[] = [];

    for (const [key, rawVal] of Object.entries(allData)) {
      if (!key.startsWith(prefix)) continue;
      if (isValidPendingExtensionBookmark(rawVal)) {
        standaloneItems.push({ key, entry: rawVal });
      } else {
        // Clean up malformed / corrupted pending keys so they never accumulate
        malformedOrEvictedKeys.push(key);
      }
    }

    const hasLegacyKey = EXTENSION_STORAGE_KEYS.PENDING_ADDS in allData;
    const rawLegacy = allData[EXTENSION_STORAGE_KEYS.PENDING_ADDS];
    const legacyEntries: PendingExtensionBookmark[] = Array.isArray(rawLegacy)
      ? rawLegacy.filter(isValidPendingExtensionBookmark)
      : [];

    if (
      standaloneItems.length === 0 &&
      legacyEntries.length === 0 &&
      !hasLegacyKey &&
      malformedOrEvictedKeys.length === 0
    ) {
      await syncOrHealActionBadgeAfterDrain(false);
      return;
    }

    standaloneItems.sort(
      (a, b) =>
        safePendingBookmarkCreatedAt(a.entry) - safePendingBookmarkCreatedAt(b.entry) ||
        a.entry.id.localeCompare(b.entry.id),
    );
    legacyEntries.sort(
      (a, b) =>
        safePendingBookmarkCreatedAt(a) - safePendingBookmarkCreatedAt(b) ||
        a.id.localeCompare(b.id),
    );

    // Defensive cap on consumption batch: drop oldest overflow items if storage ever exceeded cap
    if (standaloneItems.length > MAX_PENDING_EXTENSION_BOOKMARKS) {
      const evicted = standaloneItems.splice(
        0,
        standaloneItems.length - MAX_PENDING_EXTENSION_BOOKMARKS,
      );
      for (const item of evicted) {
        malformedOrEvictedKeys.push(item.key);
      }
    }
    if (legacyEntries.length > MAX_PENDING_EXTENSION_BOOKMARKS) {
      legacyEntries.splice(0, legacyEntries.length - MAX_PENDING_EXTENSION_BOOKMARKS);
    }

    const newlyProcessedIds: string[] = [];
    const failedLegacy: PendingExtensionBookmark[] = [];
    let appliedLegacyCount = 0;

    for (const entry of legacyEntries) {
      if (processedIds.has(entry.id)) continue;
      try {
        const applied = await onAdd(entry);
        if (applied === false) {
          failedLegacy.push(entry);
        } else {
          processedIds.add(entry.id);
          newlyProcessedIds.push(entry.id);
          appliedLegacyCount += 1;
        }
      } catch {
        failedLegacy.push(entry);
      }
    }

    const alreadyProcessedStandaloneKeys: string[] = [];
    const newlyAppliedStandaloneKeys: string[] = [];

    for (const { key, entry } of standaloneItems) {
      if (processedIds.has(entry.id)) {
        alreadyProcessedStandaloneKeys.push(key);
        continue;
      }
      try {
        const applied = await onAdd(entry);
        if (applied !== false) {
          processedIds.add(entry.id);
          newlyProcessedIds.push(entry.id);
          newlyAppliedStandaloneKeys.push(key);
        }
      } catch {
        // Keep key in chrome.storage.local if consumer callback threw/rejected
      }
    }

    let commitSucceeded = true;
    const hasNewlyApplied = appliedLegacyCount > 0 || newlyAppliedStandaloneKeys.length > 0;
    if (hasNewlyApplied && typeof options?.onBeforeCommit === 'function') {
      try {
        const flushResult = await options.onBeforeCommit();
        if (flushResult === false) {
          commitSucceeded = false;
        }
      } catch {
        commitSucceeded = false;
      }
    }

    if (!commitSucceeded) {
      for (const id of newlyProcessedIds) {
        processedIds.delete(id);
      }
      if (malformedOrEvictedKeys.length > 0 || alreadyProcessedStandaloneKeys.length > 0) {
        await chromeStorageLocalRemoveAsync([
          ...malformedOrEvictedKeys,
          ...alreadyProcessedStandaloneKeys,
        ]);
      }
      await syncOrHealActionBadgeAfterDrain(false);
      return;
    }

    const keysToRemove: string[] = [
      ...malformedOrEvictedKeys,
      ...alreadyProcessedStandaloneKeys,
      ...newlyAppliedStandaloneKeys,
    ];

    if (hasLegacyKey) {
      if (failedLegacy.length === 0) {
        keysToRemove.push(EXTENSION_STORAGE_KEYS.PENDING_ADDS);
      } else {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.PENDING_ADDS]: failedLegacy,
        });
      }
    }

    pruneProcessedIdsIfNeeded(processedIds);

    if (keysToRemove.length > 0) {
      await chromeStorageLocalRemoveAsync(keysToRemove);
    }
    await syncOrHealActionBadgeAfterDrain(keysToRemove.length > 0);
  });
}

function hasIncomingPendingStorageChanges(changes: Record<string, ChromeStorageChange>): boolean {
  const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
  for (const [key, change] of Object.entries(changes)) {
    if (key.startsWith(prefix) && change?.newValue !== undefined) {
      return true;
    }
    if (
      key === EXTENSION_STORAGE_KEYS.PENDING_ADDS &&
      Array.isArray(change?.newValue) &&
      change.newValue.length > 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Subscribe to live `webdesk_pending_add:*` (and legacy `webdesk_pending_adds`) changes
 * in `chrome.storage.onChanged` and consume them atomically under a cross-tab mutex lock.
 * Supports async `onAdd` returning `Promise<boolean | void>` and optional `options.onBeforeCommit`
 * so data is persisted before keys are deleted from `chrome.storage.local`.
 */
export function subscribePendingExtensionAdds(
  onAdd: PendingBookmarkAddHandler,
  sharedProcessedIds?: Set<string>,
  options?: ConsumePendingExtensionAddsOptions,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!onChanged) {
    return () => {};
  }

  const processedIds = sharedProcessedIds ?? new Set<string>();

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;
    if (!hasIncomingPendingStorageChanges(changes)) return;
    void drainPendingStorageUnderLock(onAdd, processedIds, options).catch(() => {});
  };

  onChanged.addListener(listener);
  return () => {
    onChanged.removeListener(listener);
  };
}

/**
 * Drain `webdesk_pending_add:*` (and legacy `webdesk_pending_adds`) on startup AND subscribe
 * to `chrome.storage.onChanged` under `navigator.locks` (`webdesk_pending_consumer`) so items
 * added via the Extension Popup or Context Menu are consumed once across multiple open tabs.
 *
 * `onAdd` may return a `Promise<boolean | void>` (awaited before deleting queue keys), and
 * callers may also pass `options.onBeforeCommit` to flush state to disk before removal.
 */
export function consumePendingExtensionAdds(
  onAdd: PendingBookmarkAddHandler,
  options?: ConsumePendingExtensionAddsOptions,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const processedIds = new Set<string>();

  // 1. Atomically drain any pending items queued while New Tab was closed
  void drainPendingStorageUnderLock(onAdd, processedIds, options).catch(() => {});

  // 2. Listen for live additions while New Tab is open
  return subscribePendingExtensionAdds(onAdd, processedIds, options);
}
