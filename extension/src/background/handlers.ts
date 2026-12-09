/**
 * Zero-DOM, dependency-injectable MV3 Service Worker event handlers.
 * Keeps `service-worker.ts` thin while enabling deterministic unit testing of:
 * - context menu bookmarking (page & link targets, selection text, favicon fallback)
 * - non-HTTP(S) / invalid URL interception with error feedback
 * - concurrent context-menu rebuild serialization & signature deduplication
 * - storage.onChanged pending-queue badge synchronization & feedback timer cancellation
 */
import {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  ACTION_FEEDBACK_BADGE_STALE_MS,
  chromeStorageLocalGet,
  clearActionFeedbackBadgeTimestamp,
  EXTENSION_STORAGE_KEYS,
  enqueuePendingBookmark,
  getActionFeedbackBadgeTimestamp,
  type PendingExtensionBookmark,
  pickFallbackColor,
  QUOTA_LIMITS,
  readActionBadgeTextSafe,
  recordActionFeedbackBadgeTimestamp,
  setActionBadgeSafe,
} from '@webdesk/shared';
import {
  buildContextMenuDefinitions,
  type ContextMenuItemDefinition,
  clearPersistedContextMenuSignature,
  computeContextMenuPagesSignature,
  createExtensionBookmarkId,
  extractValidMetaPages,
  getPersistedContextMenuSignature,
  openOrFocusWebDeskTab,
  parseContextMenuClickTarget,
  setPersistedContextMenuSignature,
  syncPendingQueueActionBadge,
} from '../shared/extensionUx.ts';
import {
  deriveLinkFallbackTitle,
  extractWebHostname,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
} from '../shared/urlUtils.ts';

export const COMMAND_OPEN_WEBDESK = 'open-webdesk';
export { ACTION_FEEDBACK_BADGE_DURATION_MS };

export interface SwContextMenuClickInfo {
  menuItemId: string | number;
  linkUrl?: string;
  pageUrl?: string;
  selectionText?: string;
}

export interface SwContextMenuTab {
  url?: string;
  title?: string;
  favIconUrl?: string;
}

export interface SwStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface ServiceWorkerControllerDeps {
  setBadgeFeedback?: (text: string, color: string) => void;
  readBadgeText?: () => Promise<string | null>;
  recordFeedbackTimestamp?: (tsMs: number) => Promise<void> | void;
  getFeedbackTimestamp?: () => Promise<number | null>;
  clearFeedbackTimestamp?: () => Promise<void> | void;
  removeAllContextMenus?: () => Promise<void>;
  createContextMenuItem?: (def: ContextMenuItemDefinition) => Promise<boolean> | Promise<void>;
  hasContextMenusCreate?: () => boolean;
  readStoredMeta?: () => Promise<unknown>;
  getPersistedMenuSignature?: () => Promise<string | null>;
  setPersistedMenuSignature?: (sig: string) => Promise<void>;
  clearPersistedMenuSignature?: () => Promise<void>;
  enqueueBookmark?: (entry: PendingExtensionBookmark) => Promise<void>;
  syncPendingBadge?: () => Promise<unknown>;
  openOrFocusWebDesk?: () => Promise<unknown>;
  createBookmarkId?: () => string;
  now?: () => number;
  scheduleTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ContextMenuClickOutcome {
  ok: boolean;
  reason?: 'ignored' | 'invalid-url' | 'storage-error';
  entry?: PendingExtensionBookmark;
}

export interface ContextMenuRebuildOutcome {
  rebuilt: boolean;
  signature: string;
  itemCount: number;
}

export interface StorageChangedOutcome {
  ignored: boolean;
  rebuiltMenu: boolean;
  syncedBadge: boolean;
  clearedFeedbackTimer: boolean;
}

function defaultSetBadgeFeedback(text: string, color: string): void {
  setActionBadgeSafe(text, color);
}

export function isIgnorableDuplicateMenuError(message: string | undefined): boolean {
  return typeof message === 'string' && /(?:duplicate\s+id|already\s+exists)/i.test(message);
}

export function defaultCreateContextMenuItem(def: ContextMenuItemDefinition): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.contextMenus?.create) {
      resolve(false);
      return;
    }
    try {
      chrome.contextMenus.create(
        {
          id: def.id,
          parentId: def.parentId,
          title: def.title,
          type: def.type,
          contexts: def.contexts,
        },
        () => {
          const lastErr = chrome.runtime?.lastError;
          if (!lastErr) {
            resolve(true);
            return;
          }
          // Treat duplicate-id races as ignorable while surfacing real creation failures
          resolve(isIgnorableDuplicateMenuError(lastErr.message));
        },
      );
    } catch {
      resolve(false);
    }
  });
}

function defaultRemoveAllContextMenus(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.contextMenus?.removeAll) {
      resolve();
      return;
    }
    try {
      chrome.contextMenus.removeAll(() => {
        void chrome.runtime?.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export function createServiceWorkerController(deps: ServiceWorkerControllerDeps = {}) {
  const setBadgeFeedback = deps.setBadgeFeedback ?? defaultSetBadgeFeedback;
  const readBadgeText = deps.readBadgeText ?? readActionBadgeTextSafe;
  const recordFeedbackTimestamp =
    deps.recordFeedbackTimestamp ?? recordActionFeedbackBadgeTimestamp;
  const getFeedbackTimestamp = deps.getFeedbackTimestamp ?? getActionFeedbackBadgeTimestamp;
  const clearFeedbackTimestamp = deps.clearFeedbackTimestamp ?? clearActionFeedbackBadgeTimestamp;
  const removeAllContextMenus = deps.removeAllContextMenus ?? defaultRemoveAllContextMenus;
  const createContextMenuItem = deps.createContextMenuItem ?? defaultCreateContextMenuItem;
  const hasContextMenusCreate =
    deps.hasContextMenusCreate ??
    (() => typeof chrome !== 'undefined' && typeof chrome.contextMenus?.create === 'function');
  const readStoredMeta =
    deps.readStoredMeta ??
    (async () => {
      const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.META]);
      return stored[EXTENSION_STORAGE_KEYS.META];
    });
  const getPersistedMenuSignature =
    deps.getPersistedMenuSignature ?? getPersistedContextMenuSignature;
  const setPersistedMenuSignature =
    deps.setPersistedMenuSignature ?? setPersistedContextMenuSignature;
  const clearPersistedMenuSignature =
    deps.clearPersistedMenuSignature ?? clearPersistedContextMenuSignature;
  const enqueueBookmark =
    deps.enqueueBookmark ??
    ((entry: PendingExtensionBookmark) =>
      enqueuePendingBookmark(entry, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS));
  const syncPendingBadge = deps.syncPendingBadge ?? syncPendingQueueActionBadge;
  const openOrFocusWebDesk = deps.openOrFocusWebDesk ?? openOrFocusWebDeskTab;
  const createBookmarkId = deps.createBookmarkId ?? createExtensionBookmarkId;
  const now = deps.now ?? (() => Date.now());
  const scheduleTimeout = deps.scheduleTimeout ?? ((cb, ms) => setTimeout(cb, ms));
  const cancelTimeout = deps.cancelTimeout ?? ((id) => clearTimeout(id));

  let badgeClearTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFeedbackKind: 'success' | 'error' | null = null;
  let lastAppliedMenuSignature: string | null = null;
  let menuRebuildChain: Promise<ContextMenuRebuildOutcome> = Promise.resolve({
    rebuilt: false,
    signature: '',
    itemCount: 0,
  });

  function notifyActionFeedback(ok: boolean): void {
    try {
      setBadgeFeedback(ok ? '✓' : '!', ok ? '#10B981' : '#EF4444');
      activeFeedbackKind = ok ? 'success' : 'error';
      void Promise.resolve(recordFeedbackTimestamp(now())).catch(() => {});
      if (badgeClearTimer !== null) {
        cancelTimeout(badgeClearTimer);
      }
      badgeClearTimer = scheduleTimeout(() => {
        badgeClearTimer = null;
        activeFeedbackKind = null;
        void Promise.resolve(clearFeedbackTimestamp()).catch(() => {});
        void syncPendingBadge();
      }, ACTION_FEEDBACK_BADGE_DURATION_MS);
    } catch {
      // Ignore action badge errors
    }
  }

  function rebuildContextMenusFromMeta(
    rawMeta: unknown,
    force = false,
  ): Promise<ContextMenuRebuildOutcome> {
    const nextTask = async (): Promise<ContextMenuRebuildOutcome> => {
      if (!hasContextMenusCreate()) {
        return { rebuilt: false, signature: '', itemCount: 0 };
      }

      const pages = extractValidMetaPages(rawMeta);
      const signature = computeContextMenuPagesSignature(pages);
      if (!force) {
        if (lastAppliedMenuSignature === null) {
          lastAppliedMenuSignature = await getPersistedMenuSignature();
        }
        if (signature === lastAppliedMenuSignature) {
          return { rebuilt: false, signature, itemCount: 0 };
        }
      }

      await removeAllContextMenus();
      const definitions = buildContextMenuDefinitions(pages);
      // Create sequentially so parent menu items are always registered before submenu children
      let allSucceeded = true;
      let createdCount = 0;
      for (const def of definitions) {
        try {
          const outcome = await createContextMenuItem(def);
          if (outcome === false) {
            allSucceeded = false;
          } else {
            createdCount += 1;
          }
        } catch {
          allSucceeded = false;
        }
      }

      if (!allSucceeded) {
        await removeAllContextMenus();
        lastAppliedMenuSignature = null;
        await clearPersistedMenuSignature();
        return { rebuilt: false, signature, itemCount: createdCount };
      }

      lastAppliedMenuSignature = signature;
      await setPersistedMenuSignature(signature);
      return { rebuilt: true, signature, itemCount: definitions.length };
    };

    const nextPromise = menuRebuildChain.then(nextTask, nextTask);
    menuRebuildChain = nextPromise;
    return nextPromise;
  }

  async function refreshContextMenusFromStorage(force = false): Promise<ContextMenuRebuildOutcome> {
    const rawMeta = await readStoredMeta();
    return rebuildContextMenusFromMeta(rawMeta, force);
  }

  async function ensureContextMenusOnWakeup(): Promise<ContextMenuRebuildOutcome | null> {
    const persisted = await getPersistedMenuSignature();
    if (persisted !== null) {
      lastAppliedMenuSignature = persisted;
      return null;
    }
    return refreshContextMenusFromStorage(false);
  }

  async function handleLifecycleInit(): Promise<void> {
    await Promise.all([
      Promise.resolve(syncPendingBadge()).catch(() => undefined),
      refreshContextMenusFromStorage(true).catch(() => undefined),
    ]);
  }

  async function handleStorageChanged(
    changes: Record<string, SwStorageChange>,
    areaName: string,
  ): Promise<StorageChangedOutcome> {
    if (areaName !== 'local') {
      return {
        ignored: true,
        rebuiltMenu: false,
        syncedBadge: false,
        clearedFeedbackTimer: false,
      };
    }

    let rebuiltMenu = false;
    if (EXTENSION_STORAGE_KEYS.META in changes) {
      const nextMeta = changes[EXTENSION_STORAGE_KEYS.META]?.newValue;
      const rebuildRes = await rebuildContextMenusFromMeta(nextMeta, false);
      rebuiltMenu = rebuildRes.rebuilt;
    }

    const pendingPrefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
    let hasPendingMutation = false;
    let hasPendingRemoval = false;

    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith(pendingPrefix) || key === EXTENSION_STORAGE_KEYS.PENDING_ADDS) {
        hasPendingMutation = true;
        if (change?.newValue === undefined) {
          hasPendingRemoval = true;
        }
      }
    }

    let syncedBadge = false;
    let clearedFeedbackTimer = false;
    if (hasPendingMutation) {
      const hasActiveSuccessFeedbackTimer =
        badgeClearTimer !== null && activeFeedbackKind === 'success';
      if (hasPendingRemoval && badgeClearTimer !== null && !hasActiveSuccessFeedbackTimer) {
        cancelTimeout(badgeClearTimer);
        badgeClearTimer = null;
        activeFeedbackKind = null;
        clearedFeedbackTimer = true;
        void Promise.resolve(clearFeedbackTimestamp()).catch(() => {});
      }
      if (badgeClearTimer === null) {
        let preserveActiveSuccessBadge = false;
        if (hasPendingRemoval) {
          const [currentBadge, feedbackTs] = await Promise.all([
            Promise.resolve(readBadgeText()).catch(() => null),
            Promise.resolve(getFeedbackTimestamp()).catch(() => null),
          ]);
          if (currentBadge === '✓' && feedbackTs !== null) {
            const ageMs = now() - feedbackTs;
            if (ageMs >= 0 && ageMs < ACTION_FEEDBACK_BADGE_STALE_MS) {
              preserveActiveSuccessBadge = true;
            }
          }
        }
        if (!preserveActiveSuccessBadge) {
          await syncPendingBadge();
          syncedBadge = true;
        }
      }
    }

    return {
      ignored: false,
      rebuiltMenu,
      syncedBadge,
      clearedFeedbackTimer,
    };
  }

  async function handleContextMenuClick(
    info: SwContextMenuClickInfo,
    tab?: SwContextMenuTab,
  ): Promise<ContextMenuClickOutcome> {
    const actionTarget = parseContextMenuClickTarget(info.menuItemId);
    if (!actionTarget) {
      return { ok: false, reason: 'ignored' };
    }

    const isLinkAction = actionTarget.source === 'link';
    const rawUrl = (isLinkAction ? info.linkUrl : info.pageUrl || tab?.url) ?? '';
    const validUrl = validateAndNormalizeWebUrl(rawUrl);

    if (!validUrl || !/^https?:\/\//i.test(rawUrl.trim())) {
      notifyActionFeedback(false);
      return { ok: false, reason: 'invalid-url' };
    }

    const hostname = extractWebHostname(validUrl);
    const selectedText = info.selectionText?.trim();
    const title = isLinkAction
      ? selectedText || deriveLinkFallbackTitle(validUrl)
      : selectedText || tab?.title?.trim() || hostname;

    const icon = sanitizeBookmarkFaviconUrl(!isLinkAction ? tab?.favIconUrl : undefined, validUrl);

    const entry: PendingExtensionBookmark = {
      id: createBookmarkId(),
      title,
      url: validUrl,
      icon: icon || undefined,
      bgColor: pickFallbackColor(title + validUrl),
      size: '1x1',
      targetType: actionTarget.targetType,
      targetPageId: actionTarget.targetPageId,
      createdAt: now(),
    };

    try {
      await enqueueBookmark(entry);
      notifyActionFeedback(true);
      return { ok: true, entry };
    } catch {
      notifyActionFeedback(false);
      return { ok: false, reason: 'storage-error', entry };
    }
  }

  async function handleCommand(command: string): Promise<boolean> {
    if (command !== COMMAND_OPEN_WEBDESK) {
      return false;
    }
    await openOrFocusWebDesk();
    return true;
  }

  function hasActiveFeedbackTimer(): boolean {
    return badgeClearTimer !== null;
  }

  function dispose(): void {
    if (badgeClearTimer !== null) {
      cancelTimeout(badgeClearTimer);
      badgeClearTimer = null;
    }
    activeFeedbackKind = null;
  }

  return {
    notifyActionFeedback,
    rebuildContextMenusFromMeta,
    refreshContextMenusFromStorage,
    ensureContextMenusOnWakeup,
    handleLifecycleInit,
    handleStorageChanged,
    handleContextMenuClick,
    handleCommand,
    hasActiveFeedbackTimer,
    dispose,
  };
}
