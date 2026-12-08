/**
 * Zero-DOM MV3 Pending Bookmark Queue & Dual-Mode `chrome.storage.local` Primitives.
 *
 * Shared across `extension/src/background/service-worker.ts`, `extension/src/popup/PopupApp.tsx`,
 * and `frontend/src/utils/extensionBridge.ts` to eliminate dual maintenance while strictly
 * avoiding any `window` / `document` references.
 */

import {
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  buildPendingBookmarkKey,
  isItemSize,
  type ItemSize,
} from './index.ts';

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

export interface ChromeStorageReadOutcome {
  data: Record<string, unknown>;
  hasError: boolean;
}

interface MinimalStorageArea {
  get: (
    keys?: string | string[] | Record<string, unknown> | null,
    callback?: (items: Record<string, unknown>) => void,
  ) => Promise<Record<string, unknown>> | void;
  getKeys?: (callback?: (keys: string[]) => void) => Promise<string[]> | void;
  set: (items: Record<string, unknown>, callback?: () => void) => Promise<void> | void;
  remove: (keys: string | string[], callback?: () => void) => Promise<void> | void;
}

interface MinimalChromeGlobal {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
  };
  storage?: {
    local?: MinimalStorageArea;
    session?: MinimalStorageArea;
  };
}

interface MinimalNavigatorWithLocks {
  locks?: {
    request?: (
      name: string,
      callback: () => Promise<void>,
    ) => Promise<unknown>;
  };
}

function getChromeGlobal(): MinimalChromeGlobal | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;
  return candidate ?? null;
}

function chromeStorageAreaGetDetailed(
  areaName: 'local' | 'session',
  keys: string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area) return Promise.resolve({ data: {}, hasError: false });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (items?: Record<string, unknown>, hasError = false) => {
      if (!settled) {
        settled = true;
        resolve({
          data: !hasError && items && typeof items === 'object' ? items : {},
          hasError,
        });
      }
    };

    try {
      const maybePromise = area.get(keys, (items) => {
        if (api?.runtime?.lastError) {
          finish({}, true);
        } else {
          finish(items, false);
        }
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<Record<string, unknown>>).then === 'function'
      ) {
        (maybePromise as Promise<Record<string, unknown>>).then(
          (items) => {
            if (api?.runtime?.lastError) {
              finish({}, true);
            } else {
              finish(items, false);
            }
          },
          () => finish({}, true),
        );
      }
    } catch {
      finish({}, true);
    }
  });
}

function chromeStorageAreaSetAsync(
  areaName: 'local' | 'session',
  items: Record<string, unknown>,
): Promise<void> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const finishReject = (err: unknown) => {
      if (!settled) {
        settled = true;
        reject(
          err instanceof Error
            ? err
            : new Error(typeof err === 'string' && err ? err : 'Storage write failed'),
        );
      }
    };

    try {
      const maybePromise = area.set(items, () => {
        const lastErr = api?.runtime?.lastError;
        if (lastErr) {
          finishReject(new Error(lastErr.message || 'Storage write failed'));
        } else {
          finishResolve();
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(() => {
          const lastErr = api?.runtime?.lastError;
          if (lastErr) {
            finishReject(new Error(lastErr.message || 'Storage write failed'));
          } else {
            finishResolve();
          }
        }, finishReject);
      }
    } catch (err) {
      finishReject(err);
    }
  });
}

function chromeStorageAreaRemoveAsync(
  areaName: 'local' | 'session',
  keys: string | string[],
): Promise<void> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const finishReject = (err: unknown) => {
      if (!settled) {
        settled = true;
        reject(
          err instanceof Error
            ? err
            : new Error(typeof err === 'string' && err ? err : 'Storage remove failed'),
        );
      }
    };

    try {
      const maybePromise = area.remove(keys, () => {
        const lastErr = api?.runtime?.lastError;
        if (lastErr) {
          finishReject(new Error(lastErr.message || 'Storage remove failed'));
        } else {
          finishResolve();
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(() => {
          const lastErr = api?.runtime?.lastError;
          if (lastErr) {
            finishReject(new Error(lastErr.message || 'Storage remove failed'));
          } else {
            finishResolve();
          }
        }, finishReject);
      }
    } catch (err) {
      finishReject(err);
    }
  });
}

export function isChromeStorageSessionAvailable(): boolean {
  const session = getChromeGlobal()?.storage?.session;
  return Boolean(
    session &&
      typeof session.get === 'function' &&
      typeof session.set === 'function' &&
      typeof session.remove === 'function',
  );
}

/**
 * Dual-mode (callback + Promise) `chrome.storage.local.get` wrapper that distinguishes
 * storage read failures (`runtime.lastError` / Promise rejection) from empty keys.
 */
export function chromeStorageLocalGetDetailed(
  keys: string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  return chromeStorageAreaGetDetailed('local', keys);
}

export function chromeStorageLocalGet(
  keys: string[] | null = null,
): Promise<Record<string, unknown>> {
  return chromeStorageLocalGetDetailed(keys).then((res) => res.data);
}

export function chromeStorageSessionGetDetailed(
  keys: string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  return chromeStorageAreaGetDetailed('session', keys);
}

export function chromeStorageSessionGet(
  keys: string[] | null = null,
): Promise<Record<string, unknown>> {
  return chromeStorageSessionGetDetailed(keys).then((res) => res.data);
}

/**
 * Scan `chrome.storage.local` keys using Chromium 130+ `getKeys()` when available,
 * deserializing only matching prefix/extra keys and seamlessly falling back to `get(null)`.
 * Preserves `hasError` when `chrome.runtime.lastError` or a storage rejection occurs so
 * callers (such as capacity-bounded queue writers) never mistake transient read failures for empty storage.
 */
export async function chromeStorageLocalGetByPrefixDetailed(
  prefixes: readonly string[],
  extraKeys: readonly string[] = [],
): Promise<ChromeStorageReadOutcome> {
  const api = getChromeGlobal();
  const local = api?.storage?.local;
  if (!local) return { data: {}, hasError: false };

  if (typeof local.getKeys === 'function') {
    const allKeys = await new Promise<string[] | null>((resolve) => {
      let settled = false;
      const finish = (keys: string[] | null) => {
        if (!settled) {
          settled = true;
          resolve(keys);
        }
      };

      try {
        const maybePromise = local.getKeys!((keys) => {
          if (api?.runtime?.lastError) {
            finish(null);
          } else {
            finish(Array.isArray(keys) ? keys : null);
          }
        });
        if (maybePromise && typeof (maybePromise as Promise<string[]>).then === 'function') {
          (maybePromise as Promise<string[]>).then(
            (keys) => {
              if (api?.runtime?.lastError) {
                finish(null);
              } else {
                finish(Array.isArray(keys) ? keys : null);
              }
            },
            () => finish(null),
          );
        }
      } catch {
        finish(null);
      }
    });

    if (allKeys !== null) {
      const extraSet = new Set(extraKeys);
      const matchingKeys = allKeys.filter(
        (key) => extraSet.has(key) || prefixes.some((prefix) => key.startsWith(prefix)),
      );
      if (matchingKeys.length === 0) {
        return { data: {}, hasError: false };
      }
      return chromeStorageLocalGetDetailed(matchingKeys);
    }
  }

  return chromeStorageLocalGetDetailed(null);
}

/**
 * Convenience wrapper over `chromeStorageLocalGetByPrefixDetailed` returning only `data`.
 */
export async function chromeStorageLocalGetByPrefix(
  prefixes: readonly string[],
  extraKeys: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const outcome = await chromeStorageLocalGetByPrefixDetailed(prefixes, extraKeys);
  return outcome.data;
}

export function chromeStorageLocalSetAsync(items: Record<string, unknown>): Promise<void> {
  return chromeStorageAreaSetAsync('local', items);
}

export function chromeStorageLocalRemoveAsync(keys: string | string[]): Promise<void> {
  return chromeStorageAreaRemoveAsync('local', keys);
}

export function chromeStorageSessionSetAsync(items: Record<string, unknown>): Promise<void> {
  return chromeStorageAreaSetAsync('session', items);
}

export function chromeStorageSessionRemoveAsync(keys: string | string[]): Promise<void> {
  return chromeStorageAreaRemoveAsync('session', keys);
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
