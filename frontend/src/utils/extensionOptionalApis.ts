/**
 * Lazy-loaded Chrome Extension Optional APIs (`chrome.bookmarks`, `chrome.management`,
 * and cross-extension options tab navigation).
 *
 * Extracted out of `extensionBridge.ts` so these ~300+ lines are code-split exclusively
 * into `BookmarksModal` and `ExtensionManagerModal` rather than bloating the Web entry bundle.
 */
import { callChromeCallbackOrPromise, getChromeGlobal } from '@webdesk/shared';
import type { DesktopItem } from '../types/index.ts';
import { chromePermissionsCall, isChromeExtension } from './extensionBridge.ts';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from './layout.ts';
import { sanitizeHttpUrl } from './urlSafety.ts';

export interface ChromeExtensionInfo {
  id: string;
  name: string;
  shortName?: string;
  description: string;
  version: string;
  enabled: boolean;
  mayDisable: boolean;
  installType?: string;
  type?: string;
  homepageUrl?: string;
  optionsUrl?: string;
  iconUrl?: string;
  isSelf: boolean;
}

interface ChromeBookmarkTreeNode {
  id: string;
  title: string;
  url?: string;
  children?: ChromeBookmarkTreeNode[];
}

interface ChromeManagementIconInfo {
  size: number;
  url: string;
}

interface ChromeManagementExtensionInfo {
  id: string;
  name: string;
  shortName?: string;
  description?: string;
  version?: string;
  enabled: boolean;
  mayDisable: boolean;
  installType?: string;
  type?: string;
  homepageUrl?: string;
  optionsUrl?: string;
  icons?: ChromeManagementIconInfo[];
}

interface OptionalChromeApis {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
  };
  tabs?: {
    create?: (
      createProperties: { url?: string; active?: boolean },
      callback?: (tab: unknown) => void,
    ) => Promise<unknown> | undefined;
  };
  permissions?: {
    contains?: unknown;
    request?: unknown;
  };
  bookmarks?: {
    getTree: (
      callback?: (results: ChromeBookmarkTreeNode[]) => void,
    ) => Promise<ChromeBookmarkTreeNode[]> | undefined;
  };
  management?: {
    getAll: (
      callback?: (result: ChromeManagementExtensionInfo[]) => void,
    ) => Promise<ChromeManagementExtensionInfo[]> | undefined;
    setEnabled: (id: string, enabled: boolean, callback?: () => void) => Promise<void> | undefined;
    uninstall: (
      id: string,
      options?: { showConfirmDialog?: boolean },
      callback?: () => void,
    ) => Promise<void> | undefined;
  };
}

function getOptionalChromeApis(): OptionalChromeApis | null {
  return getChromeGlobal<OptionalChromeApis>();
}

// ============================================================================
// Optional Extension API Permissions (`bookmarks` / `management` / `tabs`)
// ============================================================================

/**
 * Pure read-only check for optional extension permissions (`chrome.permissions.contains`).
 * Safe to call inside `useEffect` without consuming or requiring a user gesture.
 */
export function hasExtensionPermission(
  permission: 'bookmarks' | 'management' | 'tabs',
): Promise<boolean> {
  if (!isChromeExtension()) return Promise.resolve(false);
  const api = getOptionalChromeApis();
  if (!api?.permissions?.contains) {
    return Promise.resolve(Boolean(api?.[permission]));
  }
  return chromePermissionsCall('contains', {
    permissions: [permission],
  });
}

/**
 * Request an optional extension permission directly inside a click handler.
 * IMPORTANT: Executes zero preceding `await` before `chrome.permissions.request(...)`
 * so the browser's Transient User Activation is strictly preserved.
 */
export function requestExtensionPermission(
  permission: 'bookmarks' | 'management' | 'tabs',
): Promise<boolean> {
  if (!isChromeExtension()) return Promise.resolve(false);
  const api = getOptionalChromeApis();
  if (!api?.permissions?.request) {
    return Promise.resolve(Boolean(api?.[permission]));
  }
  return chromePermissionsCall('request', {
    permissions: [permission],
  });
}

export const ensureExtensionPermission = requestExtensionPermission;

// ============================================================================
// Chrome Bookmarks API Wrapper
// ============================================================================

function toDesktopLinkFromBookmark(node: ChromeBookmarkTreeNode): DesktopItem | null {
  const rawUrl = node.url?.trim() ?? '';
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  const url = normalizeUrl(rawUrl);
  const name = node.title?.trim() || url;
  return {
    id: createId('bm'),
    type: 'link',
    name,
    size: '1x1',
    url,
    icon: getFaviconUrl(url),
    iconText: getFallbackIconText(name, url),
    bgColor: getFallbackColor(name + url),
  };
}

function collectBookmarkLinksRecursive(nodes: ChromeBookmarkTreeNode[], out: DesktopItem[]): void {
  for (const node of nodes) {
    if (node.url) {
      const link = toDesktopLinkFromBookmark(node);
      if (link) out.push(link);
    } else if (node.children?.length) {
      collectBookmarkLinksRecursive(node.children, out);
    }
  }
}

export async function readChromeBookmarks(): Promise<DesktopItem[]> {
  const api = getOptionalChromeApis();
  const bookmarksApi = api?.bookmarks;
  if (!isChromeExtension() || !bookmarksApi?.getTree) {
    throw new Error('当前非 Chrome 扩展环境，无法直接读取浏览器书签，请改用 HTML 书签导入');
  }

  const tree =
    (await callChromeCallbackOrPromise<ChromeBookmarkTreeNode[]>(
      (cb) => bookmarksApi.getTree(cb),
      '读取 Chrome 书签失败',
    )) ?? [];

  const result: DesktopItem[] = [];
  const rootChildren = tree.flatMap((root) => root.children ?? []);

  for (const topNode of rootChildren) {
    const title = topNode.title?.trim() || '';
    const isStandardBar =
      /^(bookmarks?\s*bar|bookmarks?\s*toolbar|other\s*bookmarks|mobile\s*bookmarks|书签栏|其他书签|移动设备书签)$/i.test(
        title,
      );

    if (topNode.url) {
      const link = toDesktopLinkFromBookmark(topNode);
      if (link) result.push(link);
      continue;
    }

    const children = topNode.children ?? [];
    if (children.length === 0) continue;

    if (isStandardBar) {
      for (const child of children) {
        if (child.url) {
          const link = toDesktopLinkFromBookmark(child);
          if (link) result.push(link);
        } else if (child.children?.length) {
          const folderLinks: DesktopItem[] = [];
          collectBookmarkLinksRecursive(child.children, folderLinks);
          if (folderLinks.length > 0) {
            result.push({
              id: createId('folder'),
              type: 'folder',
              name: child.title?.trim() || '书签文件夹',
              size: '1x1',
              children: folderLinks,
            });
          }
        }
      }
    } else {
      const folderLinks: DesktopItem[] = [];
      collectBookmarkLinksRecursive(children, folderLinks);
      if (folderLinks.length > 0) {
        result.push({
          id: createId('folder'),
          type: 'folder',
          name: title || '书签文件夹',
          size: '1x1',
          children: folderLinks,
        });
      }
    }
  }

  return result;
}

// ============================================================================
// Chrome Management (Extensions Manager) & Cross-Extension Navigation Wrappers
// ============================================================================

const EXTENSION_OPTIONS_PROTOCOL_RE = /^(?:chrome-extension|extension|moz-extension|edge):\/\//i;
const SAFE_EXTENSION_ICON_URL_RE =
  /^(?:(?:chrome|edge):\/\/extension-icon\/|(?:chrome-extension|extension|moz-extension):\/\/|data:image\/(?:png|jpe?g|webp|gif|bmp|x-icon|vnd\.microsoft\.icon);)/i;

export function isSafeExtensionIconUrl(rawUrl?: string | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  return SAFE_EXTENSION_ICON_URL_RE.test(trimmed) || Boolean(sanitizeHttpUrl(trimmed));
}

export function isSafeExtensionOptionsUrl(rawUrl?: string | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  return EXTENSION_OPTIONS_PROTOCOL_RE.test(trimmed) || Boolean(sanitizeHttpUrl(trimmed));
}

/**
 * Open another installed extension's `optionsUrl` via `chrome.tabs.create({ url })`
 * to avoid Chromium MV3 blocking cross-extension `<a href="chrome-extension://...">`
 * navigations (`ERR_BLOCKED_BY_CLIENT`), falling back to `window.open` only when unavailable.
 */
export function openExtensionOptionsUrl(rawUrl: string): void {
  const trimmed = rawUrl.trim();
  if (!isSafeExtensionOptionsUrl(trimmed)) return;

  const fallbackWindowOpen = () => {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(trimmed, '_blank', 'noopener,noreferrer');
    }
  };

  const api = getOptionalChromeApis();
  const createTab = api?.tabs?.create;
  if (isChromeExtension() && typeof createTab === 'function') {
    void callChromeCallbackOrPromise<unknown>(
      (cb) => createTab.call(api?.tabs, { url: trimmed }, cb),
      '打开扩展设置页失败',
    ).catch(() => {
      fallbackWindowOpen();
    });
    return;
  }

  fallbackWindowOpen();
}

export async function listChromeExtensions(): Promise<ChromeExtensionInfo[]> {
  const api = getOptionalChromeApis();
  const management = api?.management;
  if (!isChromeExtension() || !management?.getAll) {
    return [];
  }

  const selfId = api?.runtime?.id ?? '';

  const rawList =
    (await callChromeCallbackOrPromise<ChromeManagementExtensionInfo[]>(
      (cb) => management.getAll(cb),
      '获取扩展列表失败',
    )) ?? [];

  return rawList
    .filter((ext) => !ext.type || ext.type === 'extension')
    .map((ext) => {
      const sortedIcons = [...(ext.icons ?? [])]
        .filter((icon) => isSafeExtensionIconUrl(icon?.url))
        .sort((a, b) => b.size - a.size);
      const rawIconUrl = sortedIcons[0]?.url?.trim();
      return {
        id: ext.id,
        name: ext.name,
        shortName: ext.shortName,
        description: ext.description ?? '',
        version: ext.version ?? '',
        enabled: ext.enabled,
        mayDisable: ext.mayDisable,
        installType: ext.installType,
        type: ext.type,
        homepageUrl: ext.homepageUrl,
        optionsUrl: ext.optionsUrl,
        iconUrl: rawIconUrl || undefined,
        isSelf: ext.id === selfId,
      };
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
}

export async function setChromeExtensionEnabled(id: string, enabled: boolean): Promise<void> {
  const api = getOptionalChromeApis();
  const management = api?.management;
  if (!isChromeExtension() || !management?.setEnabled) {
    throw new Error('仅在 Chrome 扩展环境中支持管理其他扩展');
  }

  await callChromeCallbackOrPromise<void>(
    (cb) => management.setEnabled(id, enabled, () => cb(undefined)),
    '切换扩展状态失败',
  );
}

export async function uninstallChromeExtension(id: string): Promise<void> {
  const api = getOptionalChromeApis();
  const management = api?.management;
  if (!isChromeExtension() || !management?.uninstall) {
    throw new Error('仅在 Chrome 扩展环境中支持卸载扩展');
  }

  await callChromeCallbackOrPromise<void>(
    (cb) => management.uninstall(id, { showConfirmDialog: true }, () => cb(undefined)),
    '卸载扩展失败',
  );
}
