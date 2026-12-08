import type { DesktopItem, DesktopPage, ItemSize, UserProfile } from '@/types';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from './layout';

// ============================================================================
// Constants & Shared Types
// ============================================================================

export const DEFAULT_EXT_SERVER_URL = 'https://webdesk.dyos.top';

const BUILTIN_ALLOWED_HOST_PATTERNS = new Set<string>([
  'https://webdesk.dyos.top/*',
  'http://127.0.0.1/*',
  'http://localhost/*',
]);

export const EXT_STORAGE_KEYS = {
  SERVER_URL: 'webdesk_server_url',
  AUTH_TOKEN: 'webdesk_auth_token',
  META: 'webdesk_meta',
  PENDING_ADDS: 'webdesk_pending_adds',
} as const;

export interface PendingExtensionBookmark {
  id: string;
  title: string;
  url: string;
  icon?: string;
  bgColor?: string;
  size?: ItemSize;
  targetType: 'page' | 'folder' | 'dock';
  targetPageId?: string;
  targetFolderId?: string;
  createdAt: number;
}

export interface ExtensionMetaFolder {
  id: string;
  name: string;
}

export interface ExtensionMetaPage {
  id: string;
  name: string;
  folders: ExtensionMetaFolder[];
}

export interface ExtensionMetaUser {
  id: string;
  username: string;
  nickname: string;
  avatar: string | null;
}

export interface ExtensionMetadata {
  pages: ExtensionMetaPage[];
  user: ExtensionMetaUser | null;
  updatedAt: number;
}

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

// ============================================================================
// Minimal Internal Chrome MV3 Type Declarations (no @types/chrome dependency)
// ============================================================================

interface ChromeStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

interface ChromeStorageArea {
  get: (
    keys?: string | string[] | Record<string, unknown> | null,
    callback?: (items: Record<string, unknown>) => void,
  ) => Promise<Record<string, unknown>> | void;
  set: (items: Record<string, unknown>, callback?: () => void) => Promise<void> | void;
  remove: (keys: string | string[], callback?: () => void) => Promise<void> | void;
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

interface ChromePermissionsRequest {
  permissions?: string[];
  origins?: string[];
}

interface ChromeApiLike {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
  };
  permissions?: {
    contains?: (
      permissions: ChromePermissionsRequest,
      callback?: (result: boolean) => void,
    ) => Promise<boolean> | void;
    request?: (
      permissions: ChromePermissionsRequest,
      callback?: (granted: boolean) => void,
    ) => Promise<boolean> | void;
  };
  storage?: {
    local?: ChromeStorageArea;
    onChanged?: {
      addListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
      removeListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
    };
  };
  bookmarks?: {
    getTree: (
      callback?: (results: ChromeBookmarkTreeNode[]) => void,
    ) => Promise<ChromeBookmarkTreeNode[]> | void;
  };
  management?: {
    getAll: (
      callback?: (result: ChromeManagementExtensionInfo[]) => void,
    ) => Promise<ChromeManagementExtensionInfo[]> | void;
    setEnabled: (
      id: string,
      enabled: boolean,
      callback?: () => void,
    ) => Promise<void> | void;
    uninstall: (
      id: string,
      options?: { showConfirmDialog?: boolean },
      callback?: () => void,
    ) => Promise<void> | void;
  };
}

function getChromeApi(): ChromeApiLike | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: ChromeApiLike }).chrome;
  return candidate ?? null;
}

function chromeStorageGet(keys: string[]): Promise<Record<string, unknown>> {
  const api = getChromeApi();
  const local = api?.storage?.local;
  if (!local) return Promise.resolve({});

  return new Promise((resolve) => {
    try {
      const maybePromise = local.get(keys, (items) => {
        resolve(items ?? {});
      });
      if (maybePromise && typeof (maybePromise as Promise<Record<string, unknown>>).then === 'function') {
        (maybePromise as Promise<Record<string, unknown>>).then(
          (items) => resolve(items ?? {}),
          () => resolve({}),
        );
      }
    } catch {
      resolve({});
    }
  });
}

function chromeStorageSet(items: Record<string, unknown>): void {
  const api = getChromeApi();
  const local = api?.storage?.local;
  if (!local) return;
  try {
    const res = local.set(items);
    if (res && typeof (res as Promise<void>).catch === 'function') {
      (res as Promise<void>).catch(() => {});
    }
  } catch {
    // Ignore storage write errors
  }
}

function chromeStorageRemove(keys: string | string[]): void {
  const api = getChromeApi();
  const local = api?.storage?.local;
  if (!local) return;
  try {
    const res = local.remove(keys);
    if (res && typeof (res as Promise<void>).catch === 'function') {
      (res as Promise<void>).catch(() => {});
    }
  } catch {
    // Ignore storage remove errors
  }
}

// ============================================================================
// Runtime Detection & Server URL Management
// ============================================================================

export function isChromeExtension(): boolean {
  const api = getChromeApi();
  return Boolean(api?.runtime?.id);
}

export function normalizeServerBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function getServerBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(EXT_STORAGE_KEYS.SERVER_URL);
      if (stored !== null) {
        const normalized = normalizeServerBaseUrl(stored);
        if (normalized) return normalized;
        if (!isChromeExtension()) return '';
      }
    } catch {
      // Ignore storage read errors
    }
  }

  return isChromeExtension() ? DEFAULT_EXT_SERVER_URL : '';
}

function extractOriginForComparison(baseUrl: string): string {
  const normalized = normalizeServerBaseUrl(baseUrl);
  if (!normalized) {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin.toLowerCase();
    }
    return '';
  }
  try {
    return new URL(normalized).origin.toLowerCase();
  } catch {
    return normalized.toLowerCase();
  }
}

export function setServerBaseUrl(url: string): void {
  const previousUrl = getServerBaseUrl();
  const normalized = normalizeServerBaseUrl(url);
  const valueToPersist = normalized || (isChromeExtension() ? DEFAULT_EXT_SERVER_URL : '');

  const prevOrigin = extractOriginForComparison(previousUrl);
  const nextOrigin = extractOriginForComparison(valueToPersist);

  // Immediately wipe auth token across localStorage and chrome.storage.local
  // whenever server origin changes so old JWTs are never sent to a new server.
  if (prevOrigin !== nextOrigin) {
    setAuthToken(null);
  }

  if (typeof window !== 'undefined') {
    try {
      if (valueToPersist) {
        window.localStorage.setItem(EXT_STORAGE_KEYS.SERVER_URL, valueToPersist);
      } else {
        window.localStorage.removeItem(EXT_STORAGE_KEYS.SERVER_URL);
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (isChromeExtension()) {
    chromeStorageSet({ [EXT_STORAGE_KEYS.SERVER_URL]: valueToPersist });
  }
}

// ============================================================================
// Optional Extension Permissions & Host Permissions (MV3 Compliance)
// ============================================================================

function chromePermissionsCall(
  method: 'contains' | 'request',
  req: ChromePermissionsRequest,
): Promise<boolean> {
  const api = getChromeApi();
  const fn = api?.permissions?.[method];
  if (!fn) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (val: boolean) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    try {
      const maybePromise = fn.call(api.permissions, req, (result) => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          finish(false);
        } else {
          finish(Boolean(result));
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<boolean>).then === 'function') {
        (maybePromise as Promise<boolean>).then(
          (res) => finish(Boolean(res)),
          () => finish(false),
        );
      }
    } catch {
      finish(false);
    }
  });
}

export async function ensureExtensionPermission(
  permission: 'bookmarks' | 'management',
): Promise<boolean> {
  if (!isChromeExtension()) return false;
  const api = getChromeApi();
  if (!api?.permissions?.contains || !api?.permissions?.request) {
    return Boolean(api?.[permission]);
  }

  const alreadyGranted = await chromePermissionsCall('contains', {
    permissions: [permission],
  });
  if (alreadyGranted) return true;

  return chromePermissionsCall('request', {
    permissions: [permission],
  });
}

export async function ensureExtensionHostPermission(serverUrl: string): Promise<boolean> {
  if (!isChromeExtension()) return true;
  const trimmed = serverUrl.trim();
  if (!trimmed) return true;

  let pattern: string;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    // Chrome MV3 match patterns use `<scheme>://<hostname>/*` without port numbers
    pattern = `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return false;
  }

  if (BUILTIN_ALLOWED_HOST_PATTERNS.has(pattern.toLowerCase())) {
    return true;
  }

  const api = getChromeApi();
  if (!api?.permissions?.contains || !api?.permissions?.request) {
    return true;
  }

  const alreadyGranted = await chromePermissionsCall('contains', {
    origins: [pattern],
  });
  if (alreadyGranted) return true;

  return chromePermissionsCall('request', {
    origins: [pattern],
  });
}

export function resolveAssetUrl(url?: string | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/api/')) {
    const base = getServerBaseUrl();
    return base ? `${base}${trimmed}` : trimmed;
  }
  return trimmed;
}

// ============================================================================
// Auth Token Bridge (localStorage <-> chrome.storage.local)
// ============================================================================

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = window.localStorage.getItem(EXT_STORAGE_KEYS.AUTH_TOKEN);
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  const clean = token?.trim() || null;

  if (typeof window !== 'undefined') {
    try {
      if (clean) {
        window.localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, clean);
      } else {
        window.localStorage.removeItem(EXT_STORAGE_KEYS.AUTH_TOKEN);
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (isChromeExtension()) {
    if (clean) {
      chromeStorageSet({ [EXT_STORAGE_KEYS.AUTH_TOKEN]: clean });
    } else {
      chromeStorageRemove(EXT_STORAGE_KEYS.AUTH_TOKEN);
    }
  }
}

/**
 * Hydrate server URL and auth token from `chrome.storage.local` into `localStorage`
 * so changes made in the Extension Options or Popup take effect immediately on New Tab boot.
 */
export async function hydrateExtensionStorage(): Promise<{
  serverUrl: string;
  token: string | null;
}> {
  if (!isChromeExtension()) {
    return { serverUrl: getServerBaseUrl(), token: getAuthToken() };
  }

  const data = await chromeStorageGet([
    EXT_STORAGE_KEYS.SERVER_URL,
    EXT_STORAGE_KEYS.AUTH_TOKEN,
  ]);

  const rawServerUrl = data[EXT_STORAGE_KEYS.SERVER_URL];
  if (typeof rawServerUrl === 'string' && rawServerUrl.trim()) {
    const normalized = normalizeServerBaseUrl(rawServerUrl);
    if (normalized && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(EXT_STORAGE_KEYS.SERVER_URL, normalized);
      } catch {
        // ignore
      }
    }
  } else {
    // Seed default server URL into chrome.storage.local for Popup/Background
    chromeStorageSet({ [EXT_STORAGE_KEYS.SERVER_URL]: getServerBaseUrl() });
  }

  const rawToken = data[EXT_STORAGE_KEYS.AUTH_TOKEN];
  if (typeof rawToken === 'string' && rawToken.trim()) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, rawToken.trim());
      } catch {
        // ignore
      }
    }
  } else {
    // If localStorage already has a token, mirror it back to chrome.storage.local
    const existingLocal = getAuthToken();
    if (existingLocal) {
      chromeStorageSet({ [EXT_STORAGE_KEYS.AUTH_TOKEN]: existingLocal });
    }
  }

  return { serverUrl: getServerBaseUrl(), token: getAuthToken() };
}

export function subscribeExtensionStorageChanges(handlers: {
  onServerUrlChange?: (url: string) => void;
  onAuthTokenChange?: (token: string | null) => void;
}): () => void {
  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!isChromeExtension() || !onChanged) {
    return () => {};
  }

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;

    if (EXT_STORAGE_KEYS.SERVER_URL in changes) {
      const prevRaw = changes[EXT_STORAGE_KEYS.SERVER_URL]?.oldValue;
      const prevUrl =
        typeof prevRaw === 'string' && prevRaw.trim()
          ? normalizeServerBaseUrl(prevRaw)
          : getServerBaseUrl();
      const next = changes[EXT_STORAGE_KEYS.SERVER_URL]?.newValue;
      const normalized =
        typeof next === 'string' && next.trim()
          ? normalizeServerBaseUrl(next)
          : DEFAULT_EXT_SERVER_URL;

      if (extractOriginForComparison(prevUrl) !== extractOriginForComparison(normalized)) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(EXT_STORAGE_KEYS.AUTH_TOKEN);
          } catch {
            // ignore
          }
        }
        chromeStorageRemove(EXT_STORAGE_KEYS.AUTH_TOKEN);
      }

      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(EXT_STORAGE_KEYS.SERVER_URL, normalized);
        } catch {
          // ignore
        }
      }
      handlers.onServerUrlChange?.(normalized);
    }

    if (EXT_STORAGE_KEYS.AUTH_TOKEN in changes) {
      const next = changes[EXT_STORAGE_KEYS.AUTH_TOKEN]?.newValue;
      const clean = typeof next === 'string' && next.trim() ? next.trim() : null;
      if (typeof window !== 'undefined') {
        try {
          if (clean) {
            window.localStorage.setItem(EXT_STORAGE_KEYS.AUTH_TOKEN, clean);
          } else {
            window.localStorage.removeItem(EXT_STORAGE_KEYS.AUTH_TOKEN);
          }
        } catch {
          // ignore
        }
      }
      handlers.onAuthTokenChange?.(clean);
    }
  };

  onChanged.addListener(listener);
  return () => {
    onChanged.removeListener(listener);
  };
}

// ============================================================================
// Extension Metadata Mirror & Pending Bookmark Queue
// ============================================================================

let lastMirroredUser: ExtensionMetaUser | null = null;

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
    lastMirroredUser = user
      ? {
          id: user.id,
          username: user.username,
          nickname: user.nickname,
          avatar: user.avatar,
        }
      : null;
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
    user: lastMirroredUser,
    updatedAt: Date.now(),
  };

  chromeStorageSet({ [EXT_STORAGE_KEYS.META]: payload });
}

function isValidPendingBookmark(entry: unknown): entry is PendingExtensionBookmark {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.url === 'string' &&
    candidate.url.trim().length > 0 &&
    (candidate.targetType === 'page' ||
      candidate.targetType === 'folder' ||
      candidate.targetType === 'dock')
  );
}

/**
 * Drain `chrome.storage.local['webdesk_pending_adds']` on startup AND subscribe to
 * `chrome.storage.onChanged` so items added via the Extension Popup or Context Menu
 * appear instantaneously on open WebDesk New Tab pages.
 */
export function consumePendingExtensionAdds(
  onAdd: (entry: PendingExtensionBookmark) => void,
): () => void {
  if (!isChromeExtension()) {
    return () => {};
  }

  const processedIds = new Set<string>();
  let cleanupChain: Promise<void> = Promise.resolve();

  const removeConsumedFromStorage = (batchIds: Set<string>) => {
    cleanupChain = cleanupChain.then(async () => {
      const latestData = await chromeStorageGet([EXT_STORAGE_KEYS.PENDING_ADDS]);
      const latestRaw = latestData[EXT_STORAGE_KEYS.PENDING_ADDS];
      if (!Array.isArray(latestRaw) || latestRaw.length === 0) return;

      const remaining = latestRaw.filter(
        (item) =>
          isValidPendingBookmark(item) &&
          !batchIds.has(item.id) &&
          !processedIds.has(item.id),
      );

      if (remaining.length !== latestRaw.length) {
        chromeStorageSet({ [EXT_STORAGE_KEYS.PENDING_ADDS]: remaining });
      }
    });
  };

  const drainEntries = (rawList: unknown) => {
    if (!Array.isArray(rawList) || rawList.length === 0) return;

    const validEntries = rawList.filter(isValidPendingBookmark);
    const batchIds = new Set<string>();

    for (const entry of validEntries) {
      batchIds.add(entry.id);
      if (processedIds.has(entry.id)) continue;
      processedIds.add(entry.id);
      onAdd(entry);
    }

    // Remove only the IDs observed in this read batch so concurrent additions are preserved
    removeConsumedFromStorage(batchIds);
  };

  // 1. Drain any pending items queued while New Tab was closed
  void chromeStorageGet([EXT_STORAGE_KEYS.PENDING_ADDS]).then((data) => {
    drainEntries(data[EXT_STORAGE_KEYS.PENDING_ADDS]);
  });

  // 2. Listen for live additions while New Tab is open
  const api = getChromeApi();
  const onChanged = api?.storage?.onChanged;
  if (!onChanged) {
    return () => {};
  }

  const listener = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;
    if (!(EXT_STORAGE_KEYS.PENDING_ADDS in changes)) return;
    drainEntries(changes[EXT_STORAGE_KEYS.PENDING_ADDS]?.newValue);
  };

  onChanged.addListener(listener);
  return () => {
    onChanged.removeListener(listener);
  };
}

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

function collectBookmarkLinksRecursive(
  nodes: ChromeBookmarkTreeNode[],
  out: DesktopItem[],
): void {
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
  const api = getChromeApi();
  const bookmarksApi = api?.bookmarks;
  if (!isChromeExtension() || !bookmarksApi?.getTree) {
    throw new Error('当前非 Chrome 扩展环境，无法直接读取浏览器书签，请改用 HTML 书签导入');
  }

  const tree = await new Promise<ChromeBookmarkTreeNode[]>((resolve, reject) => {
    try {
      const maybePromise = bookmarksApi.getTree((results) => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          reject(new Error(lastErr));
        } else {
          resolve(results ?? []);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<ChromeBookmarkTreeNode[]>).then === 'function') {
        (maybePromise as Promise<ChromeBookmarkTreeNode[]>).then(resolve, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error('读取 Chrome 书签失败'));
    }
  });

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
// Chrome Management (Extensions Manager) API Wrappers
// ============================================================================

export async function listChromeExtensions(): Promise<ChromeExtensionInfo[]> {
  const api = getChromeApi();
  const management = api?.management;
  if (!isChromeExtension() || !management?.getAll) {
    return [];
  }

  const selfId = api?.runtime?.id ?? '';

  const rawList = await new Promise<ChromeManagementExtensionInfo[]>((resolve, reject) => {
    try {
      const maybePromise = management.getAll((items) => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          reject(new Error(lastErr));
        } else {
          resolve(items ?? []);
        }
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<ChromeManagementExtensionInfo[]>).then === 'function'
      ) {
        (maybePromise as Promise<ChromeManagementExtensionInfo[]>).then(resolve, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error('获取扩展列表失败'));
    }
  });

  return rawList
    .filter((ext) => !ext.type || ext.type === 'extension')
    .map((ext) => {
      const sortedIcons = [...(ext.icons ?? [])].sort((a, b) => b.size - a.size);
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
        iconUrl: sortedIcons[0]?.url,
        isSelf: ext.id === selfId,
      };
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
}

export async function setChromeExtensionEnabled(id: string, enabled: boolean): Promise<void> {
  const api = getChromeApi();
  const management = api?.management;
  if (!isChromeExtension() || !management?.setEnabled) {
    throw new Error('仅在 Chrome 扩展环境中支持管理其他扩展');
  }

  await new Promise<void>((resolve, reject) => {
    try {
      const maybePromise = management.setEnabled(id, enabled, () => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          reject(new Error(lastErr));
        } else {
          resolve();
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(resolve, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error('切换扩展状态失败'));
    }
  });
}

export async function uninstallChromeExtension(id: string): Promise<void> {
  const api = getChromeApi();
  const management = api?.management;
  if (!isChromeExtension() || !management?.uninstall) {
    throw new Error('仅在 Chrome 扩展环境中支持卸载扩展');
  }

  await new Promise<void>((resolve, reject) => {
    try {
      const maybePromise = management.uninstall(id, { showConfirmDialog: true }, () => {
        const lastErr = api?.runtime?.lastError?.message;
        if (lastErr) {
          reject(new Error(lastErr));
        } else {
          resolve();
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(resolve, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error('卸载扩展失败'));
    }
  });
}
