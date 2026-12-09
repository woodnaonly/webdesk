/**
 * Zero-DOM MV3 Tab Focus, Pending Queue Action Badge & Bookmark ID Helpers.
 * Shared across Service Worker, New Tab, Popup, and Options with minimal dependencies
 * (zero JWT, health cache, or context-menu strings) to keep SW cold-start minimal.
 */
import {
  type ChromeApiLike,
  type ChromeTabLike,
  callChromeSafe,
  clearActionFeedbackBadgeTimestamp,
  formatPendingBadgeText,
  getChromeGlobal,
  type HealActionFeedbackBadgeOptions,
  isTransientFeedbackBadgeText,
  PENDING_BADGE_BG_COLOR,
  recordActionFeedbackBadgeTimestamp,
} from '@webdesk/shared/chrome';
import {
  healStalePendingFeedbackBadge,
  syncPendingBookmarksBadge,
} from '@webdesk/shared/pending-queue';

export {
  clearActionFeedbackBadgeTimestamp,
  formatPendingBadgeText,
  isTransientFeedbackBadgeText,
  PENDING_BADGE_BG_COLOR,
  recordActionFeedbackBadgeTimestamp,
};

function getUxChrome(): ChromeApiLike | null {
  return getChromeGlobal<ChromeApiLike>();
}

function getExtensionNewTabUrl(api: ChromeApiLike | null): string {
  if (typeof api?.runtime?.getURL === 'function') {
    return api.runtime.getURL('newtab.html');
  }
  return '';
}

function buildExtensionNewTabUrlPatterns(extensionNewTabUrl: string): string[] {
  if (!extensionNewTabUrl) return [];
  return [extensionNewTabUrl, `${extensionNewTabUrl}?*`, `${extensionNewTabUrl}#*`];
}

function isSandboxPreviewOrShareUrl(rawUrl: string): boolean {
  const queryStart = rawUrl.indexOf('?');
  if (queryStart < 0) return false;
  const hashStart = rawUrl.indexOf('#', queryStart);
  const queryPart =
    hashStart >= 0 ? rawUrl.slice(queryStart + 1, hashStart) : rawUrl.slice(queryStart + 1);
  if (!queryPart) return false;

  try {
    const params = new URLSearchParams(queryPart);
    return params.has('preview') || params.has('share');
  } catch {
    return /(?:^|&)(?:preview|share)(?:=|$)/i.test(queryPart);
  }
}

export function isMatchingNewTabUrl(
  rawUrl: string | undefined,
  extensionNewTabUrl: string,
  options?: { excludeSandbox?: boolean },
): boolean {
  if (typeof rawUrl !== 'string') return false;
  const clean = rawUrl.trim();
  if (!clean) return false;
  if (options?.excludeSandbox && isSandboxPreviewOrShareUrl(clean)) {
    return false;
  }
  const lower = clean.toLowerCase();
  if (
    lower === 'chrome://newtab/' ||
    lower === 'chrome://newtab' ||
    lower === 'edge://newtab/' ||
    lower === 'edge://newtab' ||
    lower === 'about:newtab' ||
    lower === 'about:newtab/'
  ) {
    return true;
  }
  if (extensionNewTabUrl) {
    const extLower = extensionNewTabUrl.toLowerCase();
    return (
      lower === extLower || lower.startsWith(`${extLower}?`) || lower.startsWith(`${extLower}#`)
    );
  }
  return false;
}

function queryTabsSafe(
  api: ChromeApiLike,
  queryInfo: { currentWindow?: boolean; active?: boolean; url?: string | string[] },
): Promise<ChromeTabLike[]> {
  const queryFn = api.tabs?.query;
  if (typeof queryFn !== 'function') return Promise.resolve([]);

  return callChromeSafe<ChromeTabLike[]>((cb) => queryFn.call(api.tabs, queryInfo, cb), []).then(
    (tabs) => (Array.isArray(tabs) ? tabs : []),
  );
}

function updateTabActiveSafe(api: ChromeApiLike, tabId: number): Promise<boolean> {
  const updateFn = api.tabs?.update;
  if (typeof updateFn !== 'function') return Promise.resolve(false);

  return callChromeSafe<boolean>((cb) => {
    const maybePromise = updateFn.call(api.tabs, tabId, { active: true }, () => cb(true));
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      return (maybePromise as Promise<unknown>).then(() => true);
    }
    return undefined;
  }, false);
}

function focusWindowBestEffort(api: ChromeApiLike, windowId?: number): Promise<void> {
  const updateWin = api.windows?.update;
  if (typeof windowId !== 'number' || windowId < 0 || typeof updateWin !== 'function') {
    return Promise.resolve();
  }

  return callChromeSafe<void>((cb) => {
    const maybePromise = updateWin.call(api.windows, windowId, { focused: true }, () =>
      cb(undefined),
    );
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      return (maybePromise as Promise<unknown>).then(() => undefined);
    }
    return undefined;
  }, undefined);
}

function createNewTabSafe(api: ChromeApiLike): Promise<boolean> {
  const createFn = api.tabs?.create;
  if (typeof createFn !== 'function') return Promise.resolve(false);

  return callChromeSafe<boolean>((cb) => {
    const maybePromise = createFn.call(api.tabs, {}, () => cb(true));
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      return (maybePromise as Promise<unknown>).then(() => true);
    }
    return undefined;
  }, false);
}

function isMatchedNewTabEntry(tab: ChromeTabLike, extensionNewTabUrl: string): boolean {
  return (
    isMatchingNewTabUrl(tab.url, extensionNewTabUrl, { excludeSandbox: true }) ||
    isMatchingNewTabUrl(tab.pendingUrl, extensionNewTabUrl, { excludeSandbox: true })
  );
}

/**
 * Detect whether at least one live WebDesk `newtab.html` tab context currently exists
 * across all browser windows (excluding read-only `?preview=` and `?share=` sandbox tabs)
 * without requiring the `"tabs"` permission.
 */
export async function hasActiveWebDeskNewTab(): Promise<boolean> {
  const api = getUxChrome();
  if (!api?.runtime?.id) return false;

  const newtabUrl = getExtensionNewTabUrl(api);

  // 1. Primary zero-permission lookup: Chromium 116+ `chrome.runtime.getContexts`
  if (typeof api.runtime.getContexts === 'function' && newtabUrl) {
    try {
      const contexts = await api.runtime.getContexts({
        contextTypes: ['TAB'],
      });
      if (
        Array.isArray(contexts) &&
        contexts.some((ctx) =>
          isMatchingNewTabUrl(ctx.documentUrl, newtabUrl, { excludeSandbox: true }),
        )
      ) {
        return true;
      }
    } catch {
      // Fall through to own-extension URL query
    }
  }

  // 2. Cross-window own-extension URL query (works on Firefox MV3 without `"tabs"` permission)
  if (newtabUrl) {
    const ownExtensionTabs = await queryTabsSafe(api, {
      url: buildExtensionNewTabUrlPatterns(newtabUrl),
    });
    if (ownExtensionTabs.some((tab) => isMatchedNewTabEntry(tab, newtabUrl))) {
      return true;
    }
  }

  // 3. Current-window fallback for `chrome://newtab/` / `edge://newtab/` / `about:newtab`
  const currentTabs = await queryTabsSafe(api, { currentWindow: true });
  return currentTabs.some((tab) => isMatchedNewTabEntry(tab, newtabUrl));
}

/**
 * Focus an already-open WebDesk `newtab.html` tab if one exists across browser windows
 * (via `chrome.runtime.getContexts`, own-extension `tabs.query({ url })`, or current-window scan
 * without requiring `"tabs"` permission), otherwise open a new tab.
 */
export async function openOrFocusWebDeskTab(): Promise<{
  action: 'focused' | 'created' | 'fallback';
  tabId?: number;
}> {
  const api = getUxChrome();
  if (!api?.runtime?.id) {
    return { action: 'fallback' };
  }

  const newtabUrl = getExtensionNewTabUrl(api);
  let candidateTabId: number | undefined;
  let candidateWindowId: number | undefined;

  // 1. Primary zero-permission lookup: Chromium 116+ `chrome.runtime.getContexts`
  if (typeof api.runtime.getContexts === 'function' && newtabUrl) {
    try {
      const allTabContexts = await api.runtime.getContexts({
        contextTypes: ['TAB'],
      });
      const contexts = Array.isArray(allTabContexts)
        ? allTabContexts.filter((ctx) =>
            isMatchingNewTabUrl(ctx.documentUrl, newtabUrl, { excludeSandbox: true }),
          )
        : [];
      if (contexts.length > 0) {
        const activeTabs = await queryTabsSafe(api, { active: true, currentWindow: true });
        const currentWindowId = activeTabs[0]?.windowId;

        const preferred =
          (typeof currentWindowId === 'number'
            ? contexts.find(
                (ctx) =>
                  ctx.windowId === currentWindowId &&
                  typeof ctx.tabId === 'number' &&
                  ctx.tabId >= 0,
              )
            : undefined) ?? contexts.find((ctx) => typeof ctx.tabId === 'number' && ctx.tabId >= 0);

        if (preferred && typeof preferred.tabId === 'number') {
          candidateTabId = preferred.tabId;
          candidateWindowId = preferred.windowId;
        }
      }
    } catch {
      // Fall through to own-extension cross-window URL query
    }
  }

  // 2. Cross-window own-extension URL query (Firefox MV3 multi-window support without `"tabs"` permission)
  if (candidateTabId === undefined && newtabUrl) {
    const ownExtensionTabs = await queryTabsSafe(api, {
      url: buildExtensionNewTabUrlPatterns(newtabUrl),
    });
    const matchedOwnTabs = ownExtensionTabs.filter(
      (tab) => typeof tab.id === 'number' && tab.id >= 0 && isMatchedNewTabEntry(tab, newtabUrl),
    );
    if (matchedOwnTabs.length > 0) {
      const activeTabs = await queryTabsSafe(api, { active: true, currentWindow: true });
      const currentWindowId = activeTabs[0]?.windowId;
      const preferred =
        (typeof currentWindowId === 'number'
          ? matchedOwnTabs.find((tab) => tab.windowId === currentWindowId)
          : undefined) ?? matchedOwnTabs[0];
      if (preferred && typeof preferred.id === 'number') {
        candidateTabId = preferred.id;
        candidateWindowId = preferred.windowId;
      }
    }
  }

  // 3. Fallback lookup: scan current window tabs matching extension newtab.html or browser newtab URLs
  if (candidateTabId === undefined) {
    const windowTabs = await queryTabsSafe(api, { currentWindow: true });
    const matchedTab = windowTabs.find(
      (tab) => typeof tab.id === 'number' && tab.id >= 0 && isMatchedNewTabEntry(tab, newtabUrl),
    );
    if (matchedTab && typeof matchedTab.id === 'number') {
      candidateTabId = matchedTab.id;
      candidateWindowId = matchedTab.windowId;
    }
  }

  if (candidateTabId !== undefined) {
    const activated = await updateTabActiveSafe(api, candidateTabId);
    if (activated) {
      await focusWindowBestEffort(api, candidateWindowId);
      return { action: 'focused', tabId: candidateTabId };
    }
  }

  const created = await createNewTabSafe(api);
  return created ? { action: 'created' } : { action: 'fallback' };
}

/**
 * Synchronize the browser toolbar extension badge with unconsumed `webdesk_pending_add:*` queue state.
 */
export function syncPendingQueueActionBadge(): Promise<{
  pendingCount: number;
  hasActiveTab: boolean;
  badgeText: string;
}> {
  return syncPendingBookmarksBadge(hasActiveWebDeskNewTab);
}

/**
 * Self-heal stale `'✓'` or `'!'` temporary action feedback badges left behind if the
 * MV3 Service Worker was suspended before the 2.5s clear timer fired.
 */
export function healStaleActionFeedbackBadge(
  options: Omit<HealActionFeedbackBadgeOptions, 'getPendingCount' | 'hasActiveTab'> = {},
): Promise<boolean> {
  return healStalePendingFeedbackBadge({
    ...options,
    hasActiveTab: hasActiveWebDeskNewTab,
  });
}

export function createExtensionBookmarkId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ext-${crypto.randomUUID()}`;
  }
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
