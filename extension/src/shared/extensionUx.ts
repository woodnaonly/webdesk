/**
 * Zero-DOM Chrome MV3 Extension UX Helpers:
 * 1. `openOrFocusWebDeskTab()` & `hasActiveWebDeskNewTab()` — prevent duplicate New Tab stacking;
 * 2. `syncPendingQueueActionBadge()` & `healStaleActionFeedbackBadge()` — unified badge sync &
 *    timestamp-guarded self-heal powered by `@webdesk/shared`;
 * 3. `getCachedPopupServerHealth()` / `setCachedPopupServerHealth()` — 45s `chrome.storage.session`
 *    (with in-memory fallback) health check cache for instant Popup opening on offline/slow networks;
 * 4. `buildContextMenuDefinitions()` / `parseContextMenuClickTarget()` — dynamic single-level vs
 *    multi-page + Dock two-level context menu builder.
 */
import {
  type ChromeApiLike,
  type ChromeTabLike,
  callChromeSafe,
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  clearActionFeedbackBadgeTimestamp,
  decodeJwtExp,
  decodeJwtPayload,
  EXTENSION_STORAGE_KEYS,
  formatPendingBadgeText,
  getChromeGlobal,
  type HealActionFeedbackBadgeOptions,
  healStalePendingFeedbackBadge,
  isChromeStorageSessionAvailable,
  isJwtExpired,
  isTransientFeedbackBadgeText,
  PENDING_BADGE_BG_COLOR,
  recordActionFeedbackBadgeTimestamp,
  syncPendingBookmarksBadge,
} from '@webdesk/shared';

export {
  clearActionFeedbackBadgeTimestamp,
  decodeJwtPayload,
  formatPendingBadgeText,
  isTransientFeedbackBadgeText,
  PENDING_BADGE_BG_COLOR,
  recordActionFeedbackBadgeTimestamp,
};

export const MENU_ID_ADD_PAGE = 'webdesk-add-page';
export const MENU_ID_ADD_LINK = 'webdesk-add-link';
export const MENU_ID_ADD_PAGE_ROOT = 'webdesk-add-page-root';
export const MENU_ID_ADD_LINK_ROOT = 'webdesk-add-link-root';
export const MENU_ID_ADD_PAGE_DOCK = 'webdesk-add-page:dock';
export const MENU_ID_ADD_LINK_DOCK = 'webdesk-add-link:dock';
export const MENU_PREFIX_ADD_PAGE_TARGET = 'webdesk-add-page:page:';
export const MENU_PREFIX_ADD_LINK_TARGET = 'webdesk-add-link:page:';

export const POPUP_HEALTH_CACHE_TTL_MS = 45_000;
export const POPUP_HEALTH_FAILED_CACHE_TTL_MS = 5_000;
export const POPUP_HEALTH_CACHE_KEY = EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE;
export const CONTEXT_MENU_SIGNATURE_SESSION_KEY = EXTENSION_STORAGE_KEYS.CONTEXT_MENU_SIGNATURE;
const MAX_CACHED_HEALTH_ORIGINS = 6;
const MAX_CONTEXT_MENU_PAGES = 20;

export interface ExtensionOriginInfo {
  protocol: 'chrome-extension:' | 'moz-extension:' | 'other';
  isFirefox: boolean;
  /** The Origin host token required by backend `ALLOWED_EXTENSION_IDS` (UUID on Firefox, 32-char ID on Chromium). */
  originId: string;
  /** Raw `runtime.id` (e.g. `webdesk@dyos.top` on Firefox or 32-char ID on Chromium). */
  runtimeId: string;
  /** True when `originId` is a per-profile UUID distinct from `runtimeId` (Firefox). */
  usesPerProfileUuid: boolean;
  /** Protocol-aware keyboard shortcut configuration hint. */
  shortcutGuideText: string;
}

export interface ExtensionRuntimeOriginApi {
  runtime?: {
    id?: string;
    getURL?: (path: string) => string;
  };
}

export function resolveExtensionOriginInfo(
  api: ExtensionRuntimeOriginApi | null,
): ExtensionOriginInfo {
  const runtimeId = typeof api?.runtime?.id === 'string' ? api.runtime.id.trim() : '';

  if (typeof api?.runtime?.getURL === 'function') {
    try {
      const parsed = new URL(api.runtime.getURL(''));
      if (parsed.protocol === 'moz-extension:') {
        const originId = parsed.hostname.trim();
        return {
          protocol: 'moz-extension:',
          isFirefox: true,
          originId,
          runtimeId,
          usesPerProfileUuid: Boolean(originId && originId !== runtimeId),
          shortcutGuideText:
            '可在 Firefox 扩展管理页（about:addons → 右上角齿轮 → 管理扩展快捷键）自定义快捷键',
        };
      }
      if (parsed.protocol === 'chrome-extension:') {
        const originId = parsed.hostname.trim() || runtimeId;
        return {
          protocol: 'chrome-extension:',
          isFirefox: false,
          originId,
          runtimeId,
          usesPerProfileUuid: false,
          shortcutGuideText:
            '可在 chrome://extensions/shortcuts（Edge 为 edge://extensions/shortcuts）自定义快捷键',
        };
      }
    } catch {
      // Fall through to protocol-agnostic fallback
    }
  }

  return {
    protocol: 'other',
    isFirefox: false,
    originId: runtimeId,
    runtimeId,
    usesPerProfileUuid: false,
    shortcutGuideText: '可在浏览器扩展管理页的「快捷键设置」中自定义快捷键',
  };
}

function getUxChrome(): ChromeApiLike | null {
  return getChromeGlobal<ChromeApiLike>();
}

function getExtensionNewTabUrl(api: ChromeApiLike | null): string {
  if (typeof api?.runtime?.getURL === 'function') {
    return api.runtime.getURL('newtab.html');
  }
  return '';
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

// ============================================================================
// 1. Prevent Duplicate Blank New Tab Stacking
// ============================================================================

/**
 * Detect whether at least one live WebDesk `newtab.html` tab context currently exists
 * (excluding read-only `?preview=` and `?share=` sandbox tabs).
 */
export async function hasActiveWebDeskNewTab(): Promise<boolean> {
  const api = getUxChrome();
  if (!api?.runtime?.id) return false;

  const newtabUrl = getExtensionNewTabUrl(api);

  if (typeof api.runtime.getContexts === 'function' && newtabUrl) {
    try {
      // Query without exact `documentUrls` filter so query/hash variants are matched in JS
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
      // Fall through to tabs.query fallback
    }
  }

  const currentTabs = await queryTabsSafe(api, { currentWindow: true });
  return currentTabs.some(
    (tab) =>
      isMatchingNewTabUrl(tab.url, newtabUrl, { excludeSandbox: true }) ||
      isMatchingNewTabUrl(tab.pendingUrl, newtabUrl, { excludeSandbox: true }),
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
        (isMatchingNewTabUrl(tab.url, newtabUrl, { excludeSandbox: true }) ||
          isMatchingNewTabUrl(tab.pendingUrl, newtabUrl, { excludeSandbox: true })),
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

/**
 * Synchronize the browser toolbar extension badge with unconsumed `webdesk_pending_add:*` queue state:
 * - Clears badge (`""`) when queue is empty OR when an active `newtab.html` tab is open to consume live;
 * - Displays pending bookmark count (e.g. `"1"`, `"3"`, `"99+"`) when items are queued with no open New Tab.
 */
export function syncPendingQueueActionBadge(): Promise<{
  pendingCount: number;
  hasActiveTab: boolean;
  badgeText: string;
}> {
  return syncPendingBookmarksBadge(hasActiveWebDeskNewTab);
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

async function readSessionHealthMap(): Promise<CachedHealthMap | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed(POPUP_HEALTH_CACHE_KEY);
  if (res.hasError) return null;
  const raw = res.data[POPUP_HEALTH_CACHE_KEY];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as CachedHealthMap) : {};
}

async function writeSessionHealthMap(nextMap: CachedHealthMap): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionSetAsync({ [POPUP_HEALTH_CACHE_KEY]: nextMap }).catch(() => {});
}

function isFailedHealthResult(result: unknown): boolean {
  return (
    Boolean(result) &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    (result as { ok?: unknown }).ok === false
  );
}

export async function getCachedPopupServerHealth<T>(
  serverUrl: string,
  ttlMs?: number,
  now: number = Date.now(),
  failedTtlMs: number = POPUP_HEALTH_FAILED_CACHE_TTL_MS,
): Promise<T | null> {
  const key = normalizeHealthServerKey(serverUrl);
  if (!key) return null;

  const sessionMap = await readSessionHealthMap();
  const candidate = sessionMap?.[key] ?? memoryHealthCache.get(key);

  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.cachedAt !== 'number' ||
    !('result' in candidate)
  ) {
    return null;
  }

  const effectiveTtlMs =
    typeof ttlMs === 'number'
      ? ttlMs
      : isFailedHealthResult(candidate.result)
        ? failedTtlMs
        : POPUP_HEALTH_CACHE_TTL_MS;

  const ageMs = now - candidate.cachedAt;
  if (ageMs < 0 || ageMs >= effectiveTtlMs) {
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

  const existingMap = (await readSessionHealthMap()) ?? {};
  const mergedEntries = Object.entries({ ...existingMap, [key]: entry })
    .filter(([, item]) => item && typeof item.cachedAt === 'number')
    .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
    .slice(0, MAX_CACHED_HEALTH_ORIGINS);

  await writeSessionHealthMap(Object.fromEntries(mergedEntries));
}

export async function clearCachedPopupServerHealth(): Promise<void> {
  memoryHealthCache.clear();
  if (isChromeStorageSessionAvailable()) {
    await chromeStorageSessionRemoveAsync(POPUP_HEALTH_CACHE_KEY).catch(() => {});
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

export async function getPersistedContextMenuSignature(): Promise<string | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed(CONTEXT_MENU_SIGNATURE_SESSION_KEY);
  if (res.hasError) return null;
  const raw = res.data[CONTEXT_MENU_SIGNATURE_SESSION_KEY];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

export async function setPersistedContextMenuSignature(signature: string): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionSetAsync({
    [CONTEXT_MENU_SIGNATURE_SESSION_KEY]: signature,
  }).catch(() => {});
}

export async function clearPersistedContextMenuSignature(): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionRemoveAsync(CONTEXT_MENU_SIGNATURE_SESSION_KEY).catch(() => {});
}

/**
 * Self-heal stale `'✓'` or `'!'` temporary action feedback badges left behind if the
 * MV3 Service Worker was suspended before the 2.5s clear timer fired.
 * Respects `hasActiveFeedbackTimer` and `chrome.storage.session[webdesk_feedback_badge_ts]`
 * so cold-wakeup healing never clobbers a fresh context-menu feedback badge.
 */
export function healStaleActionFeedbackBadge(
  options: Omit<HealActionFeedbackBadgeOptions, 'getPendingCount' | 'hasActiveTab'> = {},
): Promise<boolean> {
  return healStalePendingFeedbackBadge({
    ...options,
    hasActiveTab: hasActiveWebDeskNewTab,
  });
}

// ============================================================================
// 6. Zero-Dependency Local JWT Expiration Pre-Check
// ============================================================================

export type AuthTokenState = 'none' | 'valid' | 'expired' | 'invalid';

export function getJwtExpiryMs(token: string): number | null {
  const exp = decodeJwtExp(token);
  if (exp === null) return null;
  return exp * 1000;
}

/**
 * Inspect local JWT expiration without network round-trips using `@webdesk/shared`
 * fail-closed JWT helpers (`decodeJwtExp` / `isJwtExpired`).
 * Explicitly distinguishes missing (`'none'`), malformed or missing-`exp` (`'invalid'`),
 * expired (`'expired'`), and valid (`'valid'`) tokens so corrupted values never falsely
 * display active cloud sync in Popup or Options UI.
 */
export function inspectAuthTokenState(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  skewSeconds: number = 0,
): AuthTokenState {
  if (typeof token !== 'string' || !token.trim()) {
    return 'none';
  }
  const exp = decodeJwtExp(token);
  if (exp === null) {
    return 'invalid';
  }
  return isJwtExpired(token, skewSeconds, nowMs) ? 'expired' : 'valid';
}
