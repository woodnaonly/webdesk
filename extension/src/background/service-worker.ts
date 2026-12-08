import {
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  chromeStorageLocalGet,
  enqueuePendingBookmark,
  pickFallbackColor,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
import {
  buildContextMenuDefinitions,
  computeContextMenuPagesSignature,
  createExtensionBookmarkId,
  extractValidMetaPages,
  getPersistedContextMenuSignature,
  healStaleActionFeedbackBadge,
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

const COMMAND_OPEN_WEBDESK = 'open-webdesk';

let badgeClearTimer: ReturnType<typeof setTimeout> | null = null;

function notifyActionFeedback(ok: boolean): void {
  try {
    if (chrome.action?.setBadgeText) {
      chrome.action.setBadgeBackgroundColor?.(
        {
          color: ok ? '#10B981' : '#EF4444',
        },
        () => {
          void chrome.runtime?.lastError;
        },
      );
      chrome.action.setBadgeText({ text: ok ? '✓' : '!' }, () => {
        void chrome.runtime?.lastError;
      });
      if (badgeClearTimer !== null) {
        clearTimeout(badgeClearTimer);
      }
      badgeClearTimer = setTimeout(() => {
        badgeClearTimer = null;
        void syncPendingQueueActionBadge();
      }, 2500);
    }
  } catch {
    // Ignore action badge errors
  }
}

function createContextMenuItemSafe(props: chrome.contextMenus.CreateProperties): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.contextMenus.create(props, () => {
        // Consume lastError to prevent duplicate-ID console warnings on concurrent SW wakeups
        void chrome.runtime?.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function removeAllContextMenusSafe(): Promise<void> {
  return new Promise((resolve) => {
    if (!chrome.contextMenus?.removeAll) {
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

let lastAppliedMenuSignature: string | null = null;
let menuRebuildChain: Promise<void> = Promise.resolve();

function rebuildContextMenusFromMeta(rawMeta: unknown, force = false): Promise<void> {
  const nextTask = async () => {
    if (!chrome.contextMenus?.create) return;

    const pages = extractValidMetaPages(rawMeta);
    const signature = computeContextMenuPagesSignature(pages);
    if (!force) {
      if (lastAppliedMenuSignature === null) {
        lastAppliedMenuSignature = await getPersistedContextMenuSignature();
      }
      if (signature === lastAppliedMenuSignature) {
        return;
      }
    }

    await removeAllContextMenusSafe();
    const definitions = buildContextMenuDefinitions(pages);
    // Create sequentially so parent menu items are always registered before submenu children
    for (const def of definitions) {
      await createContextMenuItemSafe({
        id: def.id,
        parentId: def.parentId,
        title: def.title,
        type: def.type,
        contexts: def.contexts,
      });
    }
    lastAppliedMenuSignature = signature;
    await setPersistedContextMenuSignature(signature);
  };

  menuRebuildChain = menuRebuildChain.then(nextTask, nextTask);
  return menuRebuildChain;
}

async function refreshContextMenusFromStorage(force = false): Promise<void> {
  const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.META]);
  await rebuildContextMenusFromMeta(stored[EXTENSION_STORAGE_KEYS.META], force);
}

async function appendPendingBookmark(entry: PendingExtensionBookmark): Promise<void> {
  await enqueuePendingBookmark(entry, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS);
}

// Self-heal stale `'✓'` / `'!'` transient feedback badge if a previous SW instance suspended before clearing it
void healStaleActionFeedbackBadge();

chrome.runtime.onInstalled.addListener(() => {
  void syncPendingQueueActionBadge();
  void refreshContextMenusFromStorage(true);
});

chrome.runtime.onStartup.addListener(() => {
  void syncPendingQueueActionBadge();
  void refreshContextMenusFromStorage(true);
});

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  if (EXTENSION_STORAGE_KEYS.META in changes) {
    const nextMeta = changes[EXTENSION_STORAGE_KEYS.META]?.newValue;
    void rebuildContextMenusFromMeta(nextMeta, false);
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

  if (hasPendingMutation) {
    if (hasPendingRemoval && badgeClearTimer !== null) {
      clearTimeout(badgeClearTimer);
      badgeClearTimer = null;
    }
    if (badgeClearTimer === null) {
      void syncPendingQueueActionBadge();
    }
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const actionTarget = parseContextMenuClickTarget(info.menuItemId);
  if (!actionTarget) return;

  const isLinkAction = actionTarget.source === 'link';
  const rawUrl = (isLinkAction ? info.linkUrl : info.pageUrl || tab?.url) ?? '';
  const validUrl = validateAndNormalizeWebUrl(rawUrl);

  if (!validUrl || !/^https?:\/\//i.test(rawUrl.trim())) {
    notifyActionFeedback(false);
    return;
  }

  const hostname = extractWebHostname(validUrl);
  const selectedText = info.selectionText?.trim();
  const title = isLinkAction
    ? selectedText || deriveLinkFallbackTitle(validUrl)
    : selectedText || tab?.title?.trim() || hostname;

  const icon = sanitizeBookmarkFaviconUrl(
    !isLinkAction ? tab?.favIconUrl : undefined,
    validUrl,
  );

  const entry: PendingExtensionBookmark = {
    id: createExtensionBookmarkId(),
    title,
    url: validUrl,
    icon: icon || undefined,
    bgColor: pickFallbackColor(title + validUrl),
    size: '1x1',
    targetType: actionTarget.targetType,
    targetPageId: actionTarget.targetPageId,
    createdAt: Date.now(),
  };

  void appendPendingBookmark(entry)
    .then(() => {
      notifyActionFeedback(true);
    })
    .catch(() => {
      notifyActionFeedback(false);
    });
});

chrome.commands.onCommand.addListener((command) => {
  if (command === COMMAND_OPEN_WEBDESK) {
    void openOrFocusWebDeskTab();
  }
});
