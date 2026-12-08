import {
  EXTENSION_STORAGE_KEYS,
  chromeStorageLocalGetByPrefix,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  countPendingBookmarksInStorage,
  enqueuePendingBookmark,
  isValidPendingExtensionBookmark,
  safePendingBookmarkCreatedAt,
  withPendingQueueLock,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
import type { DesktopPage, UserProfile } from '../../types/index.ts';
import {
  MAX_PENDING_EXTENSION_BOOKMARKS,
  chromeStorageSet,
  getChromeApi,
  getLastMirroredUser,
  isChromeExtension,
  setLastMirroredUser,
  type ChromeStorageChange,
  type ExtensionMetaPage,
  type ExtensionMetadata,
} from './chromeRuntime.ts';

/**
 * Mirror lightweight desktop pages/folders and user profile into `chrome.storage.local['webdesk_meta']`
 * so the Extension Popup & Background Context Menu can target any Page or Folder.
 * Pass `user` explicitly (UserProfile or null) to update user info; omit `user` (`undefined`)
 * when only pages changed so the last mirrored user is preserved.
 */
export function syncExtensionMetadata(
  pages: DesktopPage[],
  user?: UserProfile | null,
): void {
  if (user !== undefined) {
    setLastMirroredUser(
      user
        ? {
            id: user.id,
            username: user.username,
            nickname: user.nickname,
            avatar: user.avatar,
          }
        : null,
    );
  }

  if (!isChromeExtension()) return;

  const metaPages: ExtensionMetaPage[] = pages.map((page) => ({
    id: page.id,
    name: page.name,
    folders: page.items
      .filter((item) => item.type === 'folder')
      .map((folder) => ({ id: folder.id, name: folder.name })),
  }));

  const payload: ExtensionMetadata = {
    pages: metaPages,
    user: getLastMirroredUser(),
    updatedAt: Date.now(),
  };

  chromeStorageSet({ [EXTENSION_STORAGE_KEYS.META]: payload });
}

export const enqueuePendingExtensionBookmark = enqueuePendingBookmark;

const TRANSIENT_FEEDBACK_BADGE_TEXTS = new Set(['✓', '!']);

function readActionBadgeTextSafe(): Promise<string | null> {
  const api = getChromeApi();
  const getFn = api?.action?.getBadgeText;
  if (typeof getFn !== 'function') return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (text: string | null) => {
      if (!settled) {
        settled = true;
        resolve(text);
      }
    };
    try {
      const maybePromise = getFn.call(api?.action, {}, (text) => {
        if (api?.runtime?.lastError) {
          finish(null);
        } else {
          finish(typeof text === 'string' ? text : '');
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<string>).then === 'function') {
        (maybePromise as Promise<string>).then(
          (text) => finish(api?.runtime?.lastError ? null : typeof text === 'string' ? text : ''),
          () => finish(null),
        );
      }
    } catch {
      finish(null);
    }
  });
}

function clearActionBadgeSafe(): void {
  const api = getChromeApi();
  if (!api?.action?.setBadgeText) return;
  try {
    api.action.setBadgeText({ text: '' }, () => {
      void api.runtime?.lastError;
    });
  } catch {
    // Ignore action badge errors
  }
}

async function syncOrHealActionBadgeAfterDrain(drainedAny: boolean): Promise<void> {
  const api = getChromeApi();
  if (!api?.action?.setBadgeText) return;

  const currentBadge = await readActionBadgeTextSafe();
  const isStaleTransient =
    typeof currentBadge === 'string' && TRANSIENT_FEEDBACK_BADGE_TEXTS.has(currentBadge);

  if (!drainedAny && !isStaleTransient) {
    return;
  }

  const remaining = await countPendingBookmarksInStorage();
  if (remaining <= 0 || isStaleTransient) {
    clearActionBadgeSafe();
  }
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
  onAdd: (entry: PendingExtensionBookmark) => boolean | void,
  processedIds: Set<string>,
): Promise<void> {
  await withPendingQueueLock(async () => {
    const prefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
    const allData = await chromeStorageLocalGetByPrefix(
      [prefix],
      [EXTENSION_STORAGE_KEYS.PENDING_ADDS],
    );

    const standaloneItems: Array<{ key: string; entry: PendingExtensionBookmark }> = [];
    const keysToRemove: string[] = [];

    for (const [key, rawVal] of Object.entries(allData)) {
      if (!key.startsWith(prefix)) continue;
      if (isValidPendingExtensionBookmark(rawVal)) {
        standaloneItems.push({ key, entry: rawVal });
      } else {
        // Clean up malformed / corrupted pending keys so they never accumulate
        keysToRemove.push(key);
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
      keysToRemove.length === 0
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
        keysToRemove.push(item.key);
      }
    }
    if (legacyEntries.length > MAX_PENDING_EXTENSION_BOOKMARKS) {
      legacyEntries.splice(0, legacyEntries.length - MAX_PENDING_EXTENSION_BOOKMARKS);
    }

    const failedLegacy: PendingExtensionBookmark[] = [];
    for (const entry of legacyEntries) {
      if (processedIds.has(entry.id)) continue;
      try {
        const applied = onAdd(entry);
        if (applied === false) {
          failedLegacy.push(entry);
        } else {
          processedIds.add(entry.id);
        }
      } catch {
        failedLegacy.push(entry);
      }
    }

    if (hasLegacyKey) {
      if (failedLegacy.length === 0) {
        keysToRemove.push(EXTENSION_STORAGE_KEYS.PENDING_ADDS);
      } else {
        await chromeStorageLocalSetAsync({
          [EXTENSION_STORAGE_KEYS.PENDING_ADDS]: failedLegacy,
        });
      }
    }

    for (const { key, entry } of standaloneItems) {
      if (processedIds.has(entry.id)) {
        keysToRemove.push(key);
        continue;
      }
      try {
        const applied = onAdd(entry);
        if (applied !== false) {
          processedIds.add(entry.id);
          keysToRemove.push(key);
        }
      } catch {
        // Keep key in chrome.storage.local if consumer callback threw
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
 */
export function subscribePendingExtensionAdds(
  onAdd: (entry: PendingExtensionBookmark) => boolean | void,
  sharedProcessedIds?: Set<string>,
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
    void drainPendingStorageUnderLock(onAdd, processedIds).catch(() => {});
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
 */
export function consumePendingExtensionAdds(
  onAdd: (entry: PendingExtensionBookmark) => boolean | void,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const processedIds = new Set<string>();

  // 1. Atomically drain any pending items queued while New Tab was closed
  void drainPendingStorageUnderLock(onAdd, processedIds).catch(() => {});

  // 2. Listen for live additions while New Tab is open
  return subscribePendingExtensionAdds(onAdd, processedIds);
}
