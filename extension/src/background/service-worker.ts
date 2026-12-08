import { pickFallbackColor } from '@/data/constants';
import { EXT_STORAGE_KEYS, type PendingExtensionBookmark } from '@/utils/extensionBridge';

const STORAGE_KEY_PENDING_ADDS = EXT_STORAGE_KEYS.PENDING_ADDS;

const MENU_ID_ADD_PAGE = 'webdesk-add-page';
const MENU_ID_ADD_LINK = 'webdesk-add-link';
const COMMAND_OPEN_WEBDESK = 'open-webdesk';

function createBookmarkId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ext-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function isSupportedWebUrl(rawUrl: string): boolean {
  return /^https?:\/\//i.test(rawUrl.trim());
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

function getDefaultFavicon(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}/favicon.ico`;
  } catch {
    return '';
  }
}

let badgeClearTimer: ReturnType<typeof setTimeout> | null = null;

function notifyActionFeedback(ok: boolean, title: string, message: string): void {
  try {
    if (chrome.action?.setBadgeText) {
      void chrome.action.setBadgeBackgroundColor?.({
        color: ok ? '#10B981' : '#EF4444',
      });
      void chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
      if (badgeClearTimer) {
        clearTimeout(badgeClearTimer);
      }
      badgeClearTimer = setTimeout(() => {
        void chrome.action?.setBadgeText?.({ text: '' });
        badgeClearTimer = null;
      }, 2500);
    }
  } catch {
    // Ignore action badge errors
  }

  try {
    if (chrome.notifications?.create) {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
        title,
        message,
      });
    }
  } catch {
    // Ignore notification permission / platform errors
  }
}

function registerContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: MENU_ID_ADD_PAGE,
      title: '添加到 WebDesk 云桌面',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_ID_ADD_LINK,
      title: '收藏此链接到 WebDesk',
      contexts: ['link'],
    });
  });
}

async function appendPendingBookmark(entry: PendingExtensionBookmark): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_KEY_PENDING_ADDS]);
  const existing = Array.isArray(stored[STORAGE_KEY_PENDING_ADDS])
    ? (stored[STORAGE_KEY_PENDING_ADDS] as PendingExtensionBookmark[])
    : [];
  const next = [...existing, entry];
  await chrome.storage.local.set({ [STORAGE_KEY_PENDING_ADDS]: next });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const isLinkAction = info.menuItemId === MENU_ID_ADD_LINK;
  const isPageAction = info.menuItemId === MENU_ID_ADD_PAGE;
  if (!isLinkAction && !isPageAction) return;

  const rawUrl = (isLinkAction ? info.linkUrl : info.pageUrl || tab?.url) ?? '';
  const url = rawUrl.trim();

  if (!url || !isSupportedWebUrl(url)) {
    notifyActionFeedback(
      false,
      '无法收藏当前页面',
      '仅支持将 http:// 或 https:// 网页添加到 WebDesk 云桌面',
    );
    return;
  }

  const hostname = extractHostname(url);
  const selectedText = info.selectionText?.trim();
  const title = isLinkAction
    ? selectedText || hostname
    : selectedText || tab?.title?.trim() || hostname;

  const icon =
    !isLinkAction && tab?.favIconUrl && isSupportedWebUrl(tab.favIconUrl)
      ? tab.favIconUrl
      : getDefaultFavicon(url);

  const entry: PendingExtensionBookmark = {
    id: createBookmarkId(),
    title,
    url,
    icon,
    bgColor: pickFallbackColor(title + url),
    size: '1x1',
    targetType: 'page',
    createdAt: Date.now(),
  };

  void appendPendingBookmark(entry)
    .then(() => {
      notifyActionFeedback(true, '已添加到 WebDesk 云桌面', `${title} (${hostname})`);
    })
    .catch(() => {
      notifyActionFeedback(false, '收藏失败', '写入本地队列时出现异常，请稍后重试');
    });
});

chrome.commands.onCommand.addListener((command) => {
  if (command === COMMAND_OPEN_WEBDESK) {
    void chrome.tabs.create({ url: 'chrome://newtab' });
  }
});
