/**
 * Zero-DOM Chrome MV3 Extension UX Helpers:
 * 1. `openOrFocusWebDeskTab()` & `hasActiveWebDeskNewTab()` — prevent duplicate New Tab stacking;
 * 2. `syncPendingQueueActionBadge()` — show unconsumed pending bookmark count when no New Tab is open;
 * 3. `getCachedPopupServerHealth()` / `setCachedPopupServerHealth()` — 45s `chrome.storage.session`
 *    (with in-memory fallback) health check cache for instant Popup opening on offline/slow networks;
 * 4. `buildContextMenuDefinitions()` / `parseContextMenuClickTarget()` — dynamic single-level vs
 *    multi-page + Dock two-level context menu builder.
 */
import { countPendingBookmarksInStorage } from '@webdesk/shared';

export const MENU_ID_ADD_PAGE = 'webdesk-add-page';
export const MENU_ID_ADD_LINK = 'webdesk-add-link';
export const MENU_ID_ADD_PAGE_ROOT = 'webdesk-add-page-root';
export const MENU_ID_ADD_LINK_ROOT = 'webdesk-add-link-root';
export const MENU_ID_ADD_PAGE_DOCK = 'webdesk-add-page:dock';
export const MENU_ID_ADD_LINK_DOCK = 'webdesk-add-link:dock';
export const MENU_PREFIX_ADD_PAGE_TARGET = 'webdesk-add-page:page:';
export const MENU_PREFIX_ADD_LINK_TARGET = 'webdesk-add-link:page:';

export const POPUP_HEALTH_CACHE_TTL_MS = 45_000;
export const POPUP_HEALTH_CACHE_KEY = 'webdesk_popup_health_cache_v1';
export const CONTEXT_MENU_SIGNATURE_SESSION_KEY = 'webdesk_ctx_menu_sig_v1';
const MAX_CACHED_HEALTH_ORIGINS = 6;
const MAX_CONTEXT_MENU_PAGES = 20;

export const PENDING_BADGE_BG_COLOR = '#3B82F6';
const TRANSIENT_FEEDBACK_BADGE_TEXTS = new Set(['✓', '!']);

interface MinimalExtensionContext {
  contextType?: string;
  documentUrl?: string;
  tabId?: number;
  windowId?: number;
}

interface MinimalTab {
  id?: number;
  windowId?: number;
  url?: string;
  pendingUrl?: string;
  active?: boolean;
}

interface MinimalSessionStorageArea {
  get: (
    keys?: string | string[] | null,
    callback?: (items: Record<string, unknown>) => void,
  ) => Promise<Record<string, unknown>> | void;
  set: (items: Record<string, unknown>, callback?: () => void) => Promise<void> | void;
  remove?: (keys: string | string[], callback?: () => void) => Promise<void> | void;
}

interface MinimalUxChrome {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
    getURL?: (path: string) => string;
    getContexts?: (filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }) => Promise<MinimalExtensionContext[]>;
  };
  tabs?: {
    query?: (
      queryInfo: { currentWindow?: boolean; active?: boolean; url?: string | string[] },
      callback?: (tabs: MinimalTab[]) => void,
    ) => Promise<MinimalTab[]> | void;
    update?: (
      tabId: number,
      updateProperties: { active?: boolean },
      callback?: (tab?: MinimalTab) => void,
    ) => Promise<MinimalTab | undefined> | void;
    create?: (
      createProperties: { url?: string; active?: boolean },
      callback?: (tab?: MinimalTab) => void,
    ) => Promise<MinimalTab | undefined> | void;
  };
  windows?: {
    update?: (
      windowId: number,
      updateInfo: { focused?: boolean },
      callback?: (win?: unknown) => void,
    ) => Promise<unknown> | void;
  };
  action?: {
    getBadgeText?: (
      details: { tabId?: number },
      callback?: (result: string) => void,
    ) => Promise<string> | void;
    setBadgeText?: (
      details: { text: string },
      callback?: () => void,
    ) => Promise<void> | void;
    setBadgeBackgroundColor?: (
      details: { color: string },
      callback?: () => void,
    ) => Promise<void> | void;
  };
  storage?: {
    session?: MinimalSessionStorageArea;
  };
}

function getUxChrome(): MinimalUxChrome | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: MinimalUxChrome }).chrome;
  return candidate ?? null;
}

function getExtensionNewTabUrl(api: MinimalUxChrome | null): string {
  if (typeof api?.runtime?.getURL === 'function') {
    return api.runtime.getURL('newtab.html');
  }
  if (api?.runtime?.id) {
    return `chrome-extension://${api.runtime.id}/newtab.html`;
  }
  return '';
}

function isMatchingNewTabUrl(rawUrl: string | undefined, extensionNewTabUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const clean = rawUrl.trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (
    lower === 'chrome://newtab/' ||
    lower === 'chrome://newtab' ||
    lower === 'edge://newtab/' ||
    lower === 'edge://newtab'
  ) {
    return true;
  }
  if (extensionNewTabUrl) {
    const extLower = extensionNewTabUrl.toLowerCase();
    return (
      lower === extLower ||
      lower.startsWith(`${extLower}?`) ||
      lower.startsWith(`${extLower}#`)
    );
  }
  return false;
}

function queryTabsSafe(
  api: MinimalUxChrome,
  queryInfo: { currentWindow?: boolean; active?: boolean; url?: string | string[] },
): Promise<MinimalTab[]> {
  const queryFn = api.tabs?.query;
  if (typeof queryFn !== 'function') return Promise.resolve([]);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (tabs?: MinimalTab[]) => {
      if (!settled) {
        settled = true;
        resolve(Array.isArray(tabs) ? tabs : []);
      }
    };

    try {
      const maybePromise = queryFn.call(api.tabs, queryInfo, (tabs) => {
        if (api.runtime?.lastError) {
          finish([]);
        } else {
          finish(tabs);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<MinimalTab[]>).then === 'function') {
        (maybePromise as Promise<MinimalTab[]>).then(
          (tabs) => {
            if (api.runtime?.lastError) {
              finish([]);
            } else {
              finish(tabs);
            }
          },
          () => finish([]),
        );
      }
    } catch {
      finish([]);
    }
  });
}

function updateTabActiveSafe(api: MinimalUxChrome, tabId: number): Promise<boolean> {
  const updateFn = api.tabs?.update;
  if (typeof updateFn !== 'function') return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    try {
      const maybePromise = updateFn.call(api.tabs, tabId, { active: true }, (tab) => {
        if (api.runtime?.lastError) {
          finish(false);
        } else {
          finish(Boolean(tab) || true);
        }
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<MinimalTab | undefined>).then === 'function'
      ) {
        (maybePromise as Promise<MinimalTab | undefined>).then(
          () => {
            if (api.runtime?.lastError) {
              finish(false);
            } else {
              finish(true);
            }
          },
          () => finish(false),
        );
      }
    } catch {
      finish(false);
    }
  });
}

function focusWindowBestEffort(api: MinimalUxChrome, windowId?: number): Promise<void> {
  const updateWin = api.windows?.update;
  if (typeof windowId !== 'number' || windowId < 0 || typeof updateWin !== 'function') {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    try {
      const maybePromise = updateWin.call(api.windows, windowId, { focused: true }, () => {
        void api.runtime?.lastError;
        finish();
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        (maybePromise as Promise<unknown>).then(finish, finish);
      }
    } catch {
      finish();
    }
  });
}

function createNewTabSafe(api: MinimalUxChrome): Promise<boolean> {
  const createFn = api.tabs?.create;
  if (typeof createFn !== 'function') return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    try {
      const maybePromise = createFn.call(api.tabs, {}, () => {
        if (api.runtime?.lastError) {
          finish(false);
        } else {
          finish(true);
        }
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<MinimalTab | undefined>).then === 'function'
      ) {
        (maybePromise as Promise<MinimalTab | undefined>).then(
          () => finish(!api.runtime?.lastError),
          () => finish(false),
        );
      }
    } catch {
      finish(false);
    }
  });
}

// ============================================================================
// 1. Prevent Duplicate Blank New Tab Stacking
// ============================================================================

/**
 * Detect whether at least one live WebDesk `newtab.html` tab context currently exists.
 */
export async function hasActiveWebDeskNewTab(): Promise<boolean> {
  const api = getUxChrome();
  if (!api?.runtime?.id) return false;

  const newtabUrl = getExtensionNewTabUrl(api);

  if (typeof api.runtime.getContexts === 'function' && newtabUrl) {
    try {
      const contexts = await api.runtime.getContexts({
        contextTypes: ['TAB'],
        documentUrls: [newtabUrl],
      });
      if (Array.isArray(contexts) && contexts.length > 0) {
        return true;
      }
    } catch {
      // Fall through to tabs.query fallback
    }
  }

  const currentTabs = await queryTabsSafe(api, { currentWindow: true });
  return currentTabs.some(
    (tab) =>
      isMatchingNewTabUrl(tab.url, newtabUrl) ||
      isMatchingNewTabUrl(tab.pendingUrl, newtabUrl),
  );
}

/**
 * Focus an already-open WebDesk `newtab.html` tab if one exists (via `chrome.runtime.getContexts`
 * or current-window tab matching without requiring `"tabs"` permission), otherwise open a new tab.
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
      const contexts = await api.runtime.getContexts({
        contextTypes: ['TAB'],
        documentUrls: [newtabUrl],
      });
      if (Array.isArray(contexts) && contexts.length > 0) {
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
            : undefined) ??
          contexts.find((ctx) => typeof ctx.tabId === 'number' && ctx.tabId >= 0);

        if (preferred && typeof preferred.tabId === 'number') {
          candidateTabId = preferred.tabId;
          candidateWindowId = preferred.windowId;
        }
      }
    } catch {
      // Fall through to current-window tab scan
    }
  }

  // 2. Fallback lookup: scan current window tabs matching extension newtab.html or chrome://newtab/
  if (candidateTabId === undefined) {
    const windowTabs = await queryTabsSafe(api, { currentWindow: true });
    const matchedTab = windowTabs.find(
      (tab) =>
        typeof tab.id === 'number' &&
        tab.id >= 0 &&
        (isMatchingNewTabUrl(tab.url, newtabUrl) ||
          isMatchingNewTabUrl(tab.pendingUrl, newtabUrl)),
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

// ============================================================================
// 2. Pending Queue Action Badge Feedback
// ============================================================================

export function formatPendingBadgeText(pendingCount: number): string {
  if (!Number.isFinite(pendingCount) || pendingCount <= 0) return '';
  return pendingCount > 99 ? '99+' : String(Math.floor(pendingCount));
}

function setActionBadgeSafe(text: string, bgColor?: string): void {
  const api = getUxChrome();
  if (!api?.action?.setBadgeText) return;

  try {
    if (bgColor && api.action.setBadgeBackgroundColor) {
      api.action.setBadgeBackgroundColor({ color: bgColor }, () => {
        void api.runtime?.lastError;
      });
    }
    api.action.setBadgeText({ text }, () => {
      void api.runtime?.lastError;
    });
  } catch {
    // Ignore badge API errors
  }
}

/**
 * Synchronize the browser toolbar extension badge with unconsumed `webdesk_pending_add:*` queue state:
 * - Clears badge (`""`) when queue is empty OR when an active `newtab.html` tab is open to consume live;
 * - Displays pending bookmark count (e.g. `"1"`, `"3"`, `"99+"`) when items are queued with no open New Tab.
 */
export async function syncPendingQueueActionBadge(): Promise<{
  pendingCount: number;
  hasActiveTab: boolean;
  badgeText: string;
}> {
  const pendingCount = await countPendingBookmarksInStorage();
  if (pendingCount <= 0) {
    setActionBadgeSafe('');
    return { pendingCount: 0, hasActiveTab: false, badgeText: '' };
  }

  const hasActiveTab = await hasActiveWebDeskNewTab();
  if (hasActiveTab) {
    setActionBadgeSafe('');
    return { pendingCount, hasActiveTab: true, badgeText: '' };
  }

  const badgeText = formatPendingBadgeText(pendingCount);
  setActionBadgeSafe(badgeText, PENDING_BADGE_BG_COLOR);
  return { pendingCount, hasActiveTab: false, badgeText };
}

// ============================================================================
// 3. Popup Health Check Short-Term Cache (`chrome.storage.session` + Memory Fallback)
// ============================================================================

interface CachedHealthEntry<T = unknown> {
  serverUrl: string;
  result: T;
  cachedAt: number;
}

type CachedHealthMap = Record<string, CachedHealthEntry<unknown>>;

const memoryHealthCache = new Map<string, CachedHealthEntry<unknown>>();

function normalizeHealthServerKey(serverUrl: string): string {
  return serverUrl.trim().replace(/\/+$/, '').toLowerCase();
}

function readSessionHealthMap(api: MinimalUxChrome | null): Promise<CachedHealthMap | null> {
  const sessionArea = api?.storage?.session;
  if (!sessionArea?.get) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (map: CachedHealthMap | null) => {
      if (!settled) {
        settled = true;
        resolve(map);
      }
    };

    try {
      const maybePromise = sessionArea.get(POPUP_HEALTH_CACHE_KEY, (items) => {
        if (api?.runtime?.lastError) {
          finish(null);
          return;
        }
        const raw = items?.[POPUP_HEALTH_CACHE_KEY];
        finish(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as CachedHealthMap) : {});
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<Record<string, unknown>>).then === 'function'
      ) {
        (maybePromise as Promise<Record<string, unknown>>).then(
          (items) => {
            if (api?.runtime?.lastError) {
              finish(null);
              return;
            }
            const raw = items?.[POPUP_HEALTH_CACHE_KEY];
            finish(
              raw && typeof raw === 'object' && !Array.isArray(raw)
                ? (raw as CachedHealthMap)
                : {},
            );
          },
          () => finish(null),
        );
      }
    } catch {
      finish(null);
    }
  });
}

function writeSessionHealthMap(
  api: MinimalUxChrome | null,
  nextMap: CachedHealthMap,
): Promise<void> {
  const sessionArea = api?.storage?.session;
  if (!sessionArea?.set) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    try {
      const maybePromise = sessionArea.set({ [POPUP_HEALTH_CACHE_KEY]: nextMap }, () => {
        void api?.runtime?.lastError;
        finish();
      });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(finish, finish);
      }
    } catch {
      finish();
    }
  });
}

export async function getCachedPopupServerHealth<T>(
  serverUrl: string,
  ttlMs: number = POPUP_HEALTH_CACHE_TTL_MS,
  now: number = Date.now(),
): Promise<T | null> {
  const key = normalizeHealthServerKey(serverUrl);
  if (!key) return null;

  const api = getUxChrome();
  const sessionMap = await readSessionHealthMap(api);
  const candidate = sessionMap?.[key] ?? memoryHealthCache.get(key);

  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.cachedAt !== 'number' ||
    !('result' in candidate)
  ) {
    return null;
  }

  const ageMs = now - candidate.cachedAt;
  if (ageMs < 0 || ageMs >= ttlMs) {
    memoryHealthCache.delete(key);
    return null;
  }

  memoryHealthCache.set(key, candidate);
  return candidate.result as T;
}

export async function setCachedPopupServerHealth<T>(
  serverUrl: string,
  result: T,
  now: number = Date.now(),
): Promise<void> {
  const key = normalizeHealthServerKey(serverUrl);
  if (!key) return;

  const entry: CachedHealthEntry<T> = {
    serverUrl: key,
    result,
    cachedAt: now,
  };

  memoryHealthCache.set(key, entry);
  while (memoryHealthCache.size > MAX_CACHED_HEALTH_ORIGINS) {
    const oldestKey = memoryHealthCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryHealthCache.delete(oldestKey);
  }

  const api = getUxChrome();
  const existingMap = (await readSessionHealthMap(api)) ?? {};
  const mergedEntries = Object.entries({ ...existingMap, [key]: entry })
    .filter(([, item]) => item && typeof item.cachedAt === 'number')
    .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
    .slice(0, MAX_CACHED_HEALTH_ORIGINS);

  await writeSessionHealthMap(api, Object.fromEntries(mergedEntries));
}

export async function clearCachedPopupServerHealth(): Promise<void> {
  memoryHealthCache.clear();
  const api = getUxChrome();
  const sessionArea = api?.storage?.session;
  if (sessionArea?.remove) {
    await new Promise<void>((resolve) => {
      try {
        const maybePromise = sessionArea.remove!(POPUP_HEALTH_CACHE_KEY, () => {
          void api?.runtime?.lastError;
          resolve();
        });
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          (maybePromise as Promise<void>).then(() => resolve(), () => resolve());
        }
      } catch {
        resolve();
      }
    });
  } else {
    await writeSessionHealthMap(api, {});
  }
}

// ============================================================================
// 4. Dynamic Context Menu Specification Builder & Click Dispatcher
// ============================================================================

export interface ContextMenuPageSummary {
  id: string;
  name: string;
}

export interface ContextMenuItemDefinition {
  id: string;
  parentId?: string;
  title?: string;
  type?: 'normal' | 'separator';
  contexts: ['page' | 'link', ...Array<'page' | 'link'>];
}

export interface ParsedContextMenuClickTarget {
  source: 'page' | 'link';
  targetType: 'page' | 'dock';
  targetPageId?: string;
}

export function extractValidMetaPages(rawMeta: unknown): ContextMenuPageSummary[] {
  if (!rawMeta || typeof rawMeta !== 'object') return [];
  const rawPages = (rawMeta as { pages?: unknown }).pages;
  if (!Array.isArray(rawPages)) return [];

  const seenIds = new Set<string>();
  const out: ContextMenuPageSummary[] = [];

  for (const item of rawPages) {
    if (!item || typeof item !== 'object') continue;
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const id = rawId.trim();
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const rawName = (item as { name?: unknown }).name;
    const name =
      typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 40) : '未命名分页';
    out.push({ id, name });
    if (out.length >= MAX_CONTEXT_MENU_PAGES) break;
  }

  return out;
}

export function computeContextMenuPagesSignature(pages: readonly ContextMenuPageSummary[]): string {
  if (pages.length <= 1) return '__single__';
  return pages.map((p) => `${p.id}\u0000${p.name}`).join('\u0001');
}

/**
 * Build Chrome context menu item definitions in creation order (parents before children):
 * - 0 or 1 desktop page: flat single-level quick bookmark items (`page` + `link`).
 * - 2+ desktop pages: clean two-level submenu listing each desktop page name + bottom Dock.
 */
export function buildContextMenuDefinitions(
  pages: readonly ContextMenuPageSummary[],
): ContextMenuItemDefinition[] {
  if (pages.length <= 1) {
    return [
      {
        id: MENU_ID_ADD_PAGE,
        title: '添加到 WebDesk 云桌面',
        contexts: ['page'],
      },
      {
        id: MENU_ID_ADD_LINK,
        title: '收藏此链接到 WebDesk',
        contexts: ['link'],
      },
    ];
  }

  const items: ContextMenuItemDefinition[] = [
    {
      id: MENU_ID_ADD_PAGE_ROOT,
      title: '添加到 WebDesk 云桌面',
      contexts: ['page'],
    },
  ];

  for (const page of pages) {
    items.push({
      id: `${MENU_PREFIX_ADD_PAGE_TARGET}${page.id}`,
      parentId: MENU_ID_ADD_PAGE_ROOT,
      title: page.name,
      contexts: ['page'],
    });
  }

  items.push(
    {
      id: 'webdesk-add-page:sep',
      parentId: MENU_ID_ADD_PAGE_ROOT,
      type: 'separator',
      contexts: ['page'],
    },
    {
      id: MENU_ID_ADD_PAGE_DOCK,
      parentId: MENU_ID_ADD_PAGE_ROOT,
      title: '底部程序坞 (Dock)',
      contexts: ['page'],
    },
    {
      id: MENU_ID_ADD_LINK_ROOT,
      title: '收藏此链接到 WebDesk',
      contexts: ['link'],
    },
  );

  for (const page of pages) {
    items.push({
      id: `${MENU_PREFIX_ADD_LINK_TARGET}${page.id}`,
      parentId: MENU_ID_ADD_LINK_ROOT,
      title: page.name,
      contexts: ['link'],
    });
  }

  items.push(
    {
      id: 'webdesk-add-link:sep',
      parentId: MENU_ID_ADD_LINK_ROOT,
      type: 'separator',
      contexts: ['link'],
    },
    {
      id: MENU_ID_ADD_LINK_DOCK,
      parentId: MENU_ID_ADD_LINK_ROOT,
      title: '底部程序坞 (Dock)',
      contexts: ['link'],
    },
  );

  return items;
}

export function parseContextMenuClickTarget(
  menuItemId: string | number,
): ParsedContextMenuClickTarget | null {
  if (typeof menuItemId !== 'string' || !menuItemId) return null;

  if (menuItemId === MENU_ID_ADD_PAGE) {
    return { source: 'page', targetType: 'page' };
  }
  if (menuItemId === MENU_ID_ADD_LINK) {
    return { source: 'link', targetType: 'page' };
  }
  if (menuItemId === MENU_ID_ADD_PAGE_DOCK) {
    return { source: 'page', targetType: 'dock' };
  }
  if (menuItemId === MENU_ID_ADD_LINK_DOCK) {
    return { source: 'link', targetType: 'dock' };
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_PAGE_TARGET)) {
    const pageId = menuItemId.slice(MENU_PREFIX_ADD_PAGE_TARGET.length).trim();
    return pageId ? { source: 'page', targetType: 'page', targetPageId: pageId } : null;
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_LINK_TARGET)) {
    const pageId = menuItemId.slice(MENU_PREFIX_ADD_LINK_TARGET.length).trim();
    return pageId ? { source: 'link', targetType: 'page', targetPageId: pageId } : null;
  }

  return null;
}

// ============================================================================
// 5. SW Lifecycle Persistence: Context Menu Signature, Badge Self-Heal & Full UUID
// ============================================================================

export function createExtensionBookmarkId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ext-${crypto.randomUUID()}`;
  }
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getPersistedContextMenuSignature(): Promise<string | null> {
  const api = getUxChrome();
  const sessionArea = api?.storage?.session;
  if (!sessionArea?.get) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (sig: string | null) => {
      if (!settled) {
        settled = true;
        resolve(sig);
      }
    };

    const extract = (items?: Record<string, unknown>) => {
      if (api?.runtime?.lastError) {
        finish(null);
        return;
      }
      const raw = items?.[CONTEXT_MENU_SIGNATURE_SESSION_KEY];
      finish(typeof raw === 'string' && raw.length > 0 ? raw : null);
    };

    try {
      const maybePromise = sessionArea.get(CONTEXT_MENU_SIGNATURE_SESSION_KEY, extract);
      if (
        maybePromise &&
        typeof (maybePromise as Promise<Record<string, unknown>>).then === 'function'
      ) {
        (maybePromise as Promise<Record<string, unknown>>).then(extract, () => finish(null));
      }
    } catch {
      finish(null);
    }
  });
}

export function setPersistedContextMenuSignature(signature: string): Promise<void> {
  const api = getUxChrome();
  const sessionArea = api?.storage?.session;
  if (!sessionArea?.set) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    try {
      const maybePromise = sessionArea.set(
        { [CONTEXT_MENU_SIGNATURE_SESSION_KEY]: signature },
        () => {
          void api?.runtime?.lastError;
          finish();
        },
      );
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(finish, finish);
      }
    } catch {
      finish();
    }
  });
}

export function isTransientFeedbackBadgeText(text: string | null | undefined): boolean {
  return typeof text === 'string' && TRANSIENT_FEEDBACK_BADGE_TEXTS.has(text);
}

function getActionBadgeTextSafe(api: MinimalUxChrome | null): Promise<string | null> {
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
          (text) => {
            if (api?.runtime?.lastError) {
              finish(null);
            } else {
              finish(typeof text === 'string' ? text : '');
            }
          },
          () => finish(null),
        );
      }
    } catch {
      finish(null);
    }
  });
}

/**
 * Self-heal stale `'✓'` or `'!'` temporary action feedback badges left behind if the
 * MV3 Service Worker was suspended before the 2.5s clear timer fired.
 */
export async function healStaleActionFeedbackBadge(): Promise<boolean> {
  const api = getUxChrome();
  const currentBadge = await getActionBadgeTextSafe(api);
  if (!isTransientFeedbackBadgeText(currentBadge)) {
    return false;
  }
  await syncPendingQueueActionBadge();
  return true;
}

// ============================================================================
// 6. Zero-Dependency Local JWT Expiration Pre-Check
// ============================================================================

export type AuthTokenState = 'none' | 'valid' | 'expired';

function decodeBase64UrlToUtf8(segment: string): string | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    return null;
  }
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);

  try {
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(bytes);
      }
      return binary;
    }
  } catch {
    return null;
  }
  return null;
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;

  const decodedJson = decodeBase64UrlToUtf8(parts[1]);
  if (!decodedJson) return null;

  try {
    const parsed: unknown = JSON.parse(decodedJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getJwtExpiryMs(token: string): number | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    return null;
  }
  return exp * 1000;
}

/**
 * Inspect local JWT expiration without network round-trips so Popup and Options can
 * accurately report "登录已过期（待重登）" instead of falsely claiming active cloud sync.
 */
export function inspectAuthTokenState(
  token: string | null | undefined,
  nowMs: number = Date.now(),
): AuthTokenState {
  if (typeof token !== 'string' || !token.trim()) {
    return 'none';
  }
  const expiryMs = getJwtExpiryMs(token);
  if (expiryMs !== null && nowMs >= expiryMs) {
    return 'expired';
  }
  return 'valid';
}
