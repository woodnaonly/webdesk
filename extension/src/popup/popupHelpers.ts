/**
 * Pure & network helpers for Extension PopupApp:
 * - Offline canonical URL duplicate detection against mirrored `webdesk_meta.existingUrls`
 * - Last-used destination persistence (`webdesk_last_popup_target`)
 * - Smart site metadata fetching via `/api/v1/directory/fetch-icon`
 * - OneTab current-window tab filtering & default folder naming
 */
import {
  API_BASE_PATH,
  type AppLocale,
  type ExtensionMetaExistingUrl,
  type ExtensionMetaPage,
  isApiSuccessEnvelope,
} from '@webdesk/shared/contracts';
import { normalizeServerBaseUrl } from '@webdesk/shared/url';
import { hasExtensionHostPermission } from '../shared/extensionRuntime.ts';
import type { PopupTargetType } from '../shared/formValidation.ts';
import {
  extractWebHostname,
  isLoopbackHostname,
  MAX_FAVICON_URL_LENGTH,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
} from '../shared/urlUtils.ts';

export const POPUP_LAST_TARGET_STORAGE_KEY = 'webdesk_last_popup_target' as const;
export const POPUP_NEW_FOLDER_SENTINEL = '__new_folder__' as const;
export const MAX_ONETAB_BATCH_ITEMS = 50;
export const SMART_FETCH_TIMEOUT_MS = 6000;

const VALID_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const PRIVATE_IPV4_RE =
  /^(?:10(?:\.\d{1,3}){3}|127(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/;

export interface PersistedPopupTarget {
  targetType: PopupTargetType;
  targetPageId?: string;
  targetFolderId?: string;
}

export interface ResolvedPopupTarget {
  targetType: PopupTargetType;
  targetPageId: string;
  targetFolderId: string;
}

export interface PopupSiteMetadataPayload {
  title: string;
  icon: string;
  bgColor?: string;
  description: string;
}

export type PopupSiteMetadataResult =
  | { ok: true; data: PopupSiteMetadataPayload }
  | {
      ok: false;
      reason: 'invalid-url' | 'offline' | 'host-permission-missing' | 'network-error' | 'aborted';
      error: string;
    };

export interface FlattenedExtensionFolder {
  pageId: string;
  pageName: string;
  folderId: string;
  folderName: string;
}

/**
 * Flatten folders across all mirrored desktop pages while keeping page grouping metadata,
 * optionally prioritizing `preferredPageId` first so current-page folders stay on top.
 */
export function flattenExtensionFolders(
  pages: readonly ExtensionMetaPage[],
  preferredPageId?: string,
): FlattenedExtensionFolder[] {
  const orderedPages = preferredPageId
    ? [...pages].sort((a, b) => {
        const aPref = a.id === preferredPageId ? 0 : 1;
        const bPref = b.id === preferredPageId ? 0 : 1;
        return aPref - bPref;
      })
    : pages;

  const out: FlattenedExtensionFolder[] = [];
  for (const page of orderedPages) {
    for (const folder of page.folders ?? []) {
      out.push({
        pageId: page.id,
        pageName: page.name,
        folderId: folder.id,
        folderName: folder.name,
      });
    }
  }
  return out;
}

export interface SelectableWindowTab {
  tabKey: string;
  title: string;
  url: string;
  hostname: string;
  icon: string;
}

interface RawWindowTabLike {
  id?: number;
  title?: string;
  url?: string;
  favIconUrl?: string;
}

interface FetchIconApiData {
  title?: unknown;
  icon?: unknown;
  fallbackColor?: unknown;
  themeColor?: unknown;
  description?: unknown;
}

export function isValidHexColor(raw: unknown): raw is string {
  return typeof raw === 'string' && VALID_HEX_COLOR_RE.test(raw.trim());
}

/**
 * Normalize a web URL into a canonical comparison key matching `extensionBridge`'s
 * `canonicalizeExistingUrl`: lowercase origin, no trailing slash on pathname, keep query,
 * strip non-route `#anchor` fragments.
 */
export function normalizeUrlForComparison(rawUrl: string | undefined | null): string {
  if (typeof rawUrl !== 'string') return '';
  const valid = validateAndNormalizeWebUrl(rawUrl);
  if (!valid) return '';
  try {
    const parsed = new URL(valid);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const cleanHash = parsed.hash.startsWith('#/') ? parsed.hash : '';
    return `${parsed.origin.toLowerCase()}${cleanPath}${parsed.search}${cleanHash}`;
  } catch {
    return valid.trim().replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Check whether `rawUrl` already exists in mirrored `meta.existingUrls` and return
 * its human-readable location label (e.g. "常用主页", "开发工具 / 文档", or "Dock").
 */
export function findExistingBookmarkLocation(
  rawUrl: string,
  existingUrls?: readonly ExtensionMetaExistingUrl[] | null,
): string | null {
  if (!Array.isArray(existingUrls) || existingUrls.length === 0) return null;
  const normalizedTarget = normalizeUrlForComparison(rawUrl);
  if (!normalizedTarget) return null;

  for (const item of existingUrls) {
    if (!item || typeof item.url !== 'string' || typeof item.location !== 'string') continue;
    const normalizedEntry = normalizeUrlForComparison(item.url);
    if (normalizedEntry && normalizedEntry === normalizedTarget) {
      return item.location.trim() || '桌面';
    }
  }
  return null;
}

/**
 * Determine whether `rawUrl` is a valid public HTTP(S) URL suitable for auto-triggering
 * backend `/api/v1/directory/fetch-icon` (excludes loopback, private LAN IPs, and bare local hostnames).
 */
export function isPublicFetchableUrl(rawUrl: string): boolean {
  const valid = validateAndNormalizeWebUrl(rawUrl);
  if (!valid) return false;
  try {
    const parsed = new URL(valid);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host?.includes('.')) return false;
    if (isLoopbackHostname(host) || PRIVATE_IPV4_RE.test(host)) return false;
    if (host.startsWith('[') && host.endsWith(']')) return false;
    if (host.endsWith('.local') || host.endsWith('.internal')) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a previously stored Popup target against the current desktop pages/folders,
 * gracefully falling back if the saved page or folder no longer exists.
 */
export function resolveRestoredPopupTarget(
  stored: unknown,
  pages: readonly ExtensionMetaPage[],
): ResolvedPopupTarget {
  const firstPage = pages[0];
  const fallbackPageId = firstPage?.id ?? 'page-home';
  const fallbackFolderId = firstPage?.folders?.[0]?.id ?? '';

  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return {
      targetType: 'page',
      targetPageId: fallbackPageId,
      targetFolderId: fallbackFolderId,
    };
  }

  const rec = stored as Partial<PersistedPopupTarget>;
  const rawType = rec.targetType;
  const rawPageId = typeof rec.targetPageId === 'string' ? rec.targetPageId.trim() : '';
  const rawFolderId = typeof rec.targetFolderId === 'string' ? rec.targetFolderId.trim() : '';

  if (rawType === 'dock') {
    const matchedPage = pages.find((p) => p.id === rawPageId) ?? firstPage;
    return {
      targetType: 'dock',
      targetPageId: matchedPage?.id ?? fallbackPageId,
      targetFolderId: matchedPage?.folders?.[0]?.id ?? '',
    };
  }

  if (rawType === 'folder') {
    const matchedPage = pages.find((p) => p.id === rawPageId);
    if (matchedPage) {
      const matchedFolder = matchedPage.folders.find((f) => f.id === rawFolderId);
      if (matchedFolder) {
        return {
          targetType: 'folder',
          targetPageId: matchedPage.id,
          targetFolderId: matchedFolder.id,
        };
      }
      return {
        targetType: 'page',
        targetPageId: matchedPage.id,
        targetFolderId: matchedPage.folders[0]?.id ?? '',
      };
    }
    return {
      targetType: 'page',
      targetPageId: fallbackPageId,
      targetFolderId: fallbackFolderId,
    };
  }

  if (rawType === 'page') {
    const matchedPage = pages.find((p) => p.id === rawPageId);
    if (matchedPage) {
      return {
        targetType: 'page',
        targetPageId: matchedPage.id,
        targetFolderId: matchedPage.folders[0]?.id ?? '',
      };
    }
  }

  return {
    targetType: 'page',
    targetPageId: fallbackPageId,
    targetFolderId: fallbackFolderId,
  };
}

/**
 * Fetch site title, favicon, brand themeColor/fallbackColor, and description from
 * `${serverUrl}/api/v1/directory/fetch-icon?url=...` with timeout & host-permission checks.
 */
export async function fetchPopupSiteMetadata(
  serverUrl: string,
  rawTargetUrl: string,
  options?: {
    locale?: AppLocale;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    checkHostPermission?: (url: string) => Promise<boolean>;
  },
): Promise<PopupSiteMetadataResult> {
  const isEn = options?.locale === 'en-US';
  const validTargetUrl = validateAndNormalizeWebUrl(rawTargetUrl);
  if (!validTargetUrl) {
    return {
      ok: false,
      reason: 'invalid-url',
      error: isEn ? 'Please enter a valid web URL first.' : '请先输入有效的网页地址',
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      reason: 'offline',
      error: isEn
        ? 'Browser is offline; smart fetch unavailable.'
        : '当前处于离线状态，无法智能抓取',
    };
  }

  const normalizedServer = normalizeServerBaseUrl(serverUrl);
  if (!normalizedServer) {
    return {
      ok: false,
      reason: 'network-error',
      error: isEn ? 'Invalid backend server URL.' : '后端服务地址无效',
    };
  }

  const checkPerm = options?.checkHostPermission ?? hasExtensionHostPermission;
  const hasPerm = await checkPerm(normalizedServer);
  if (!hasPerm) {
    return {
      ok: false,
      reason: 'host-permission-missing',
      error: isEn
        ? 'Server host permission is not granted yet.'
        : '尚未授予后端服务器域名权限，请先在扩展设置页授权',
    };
  }

  const doFetch = options?.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) {
    return {
      ok: false,
      reason: 'network-error',
      error: isEn ? 'Fetch API unavailable.' : '当前环境不支持网络请求',
    };
  }

  const endpoint = `${normalizedServer}${API_BASE_PATH}/directory/fetch-icon?url=${encodeURIComponent(validTargetUrl)}`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = options?.timeoutMs ?? SMART_FETCH_TIMEOUT_MS;
  let timedOut = false;

  const onExternalAbort = () => {
    controller?.abort();
  };
  if (options?.signal) {
    if (options.signal.aborted) {
      return {
        ok: false,
        reason: 'aborted',
        error: isEn ? 'Fetch cancelled.' : '已取消抓取',
      };
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer =
    controller !== null
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const res = await doFetch(endpoint, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        reason: 'network-error',
        error: isEn ? `Fetch failed (HTTP ${res.status}).` : `抓取失败（HTTP ${res.status}）`,
      };
    }

    const body: unknown = await res.json();
    if (!isApiSuccessEnvelope<FetchIconApiData>(body) || !body.data) {
      return {
        ok: false,
        reason: 'network-error',
        error: isEn ? 'Unexpected server response.' : '服务端返回格式异常',
      };
    }

    const d = body.data;
    const rawTitle = typeof d.title === 'string' ? d.title.trim().slice(0, 60) : '';
    const rawIcon = typeof d.icon === 'string' ? d.icon.trim() : '';
    const safeIcon = sanitizeBookmarkFaviconUrl(rawIcon, validTargetUrl, MAX_FAVICON_URL_LENGTH);
    const themeColor = isValidHexColor(d.themeColor)
      ? d.themeColor.trim().toUpperCase()
      : undefined;
    const fallbackColor = isValidHexColor(d.fallbackColor)
      ? d.fallbackColor.trim().toUpperCase()
      : undefined;
    const description = typeof d.description === 'string' ? d.description.trim().slice(0, 160) : '';

    return {
      ok: true,
      data: {
        title: rawTitle || extractWebHostname(validTargetUrl),
        icon: safeIcon,
        bgColor: themeColor ?? fallbackColor,
        description,
      },
    };
  } catch (err) {
    if (options?.signal?.aborted) {
      return {
        ok: false,
        reason: 'aborted',
        error: isEn ? 'Fetch cancelled.' : '已取消抓取',
      };
    }
    if (timedOut) {
      return {
        ok: false,
        reason: 'network-error',
        error: isEn ? 'Smart fetch timed out.' : '抓取超时，请稍后重试',
      };
    }
    const detail = err instanceof Error && err.message ? err.message : '';
    return {
      ok: false,
      reason: 'network-error',
      error: isEn
        ? `Smart fetch failed${detail ? `: ${detail}` : '.'}`
        : `抓取失败${detail ? `：${detail}` : ''}`,
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function formatDefaultTabGroupName(
  date: Date = new Date(),
  locale: AppLocale = 'zh-CN',
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return locale === 'en-US' ? `Tab Group ${stamp}` : `标签组 ${stamp}`;
}

/**
 * Filter current-window browser tabs to valid `http(s)://` pages suitable for batch saving
 * into a desktop folder (`folder_batch`).
 */
export function filterSavableWindowTabs(tabs: readonly RawWindowTabLike[]): SelectableWindowTab[] {
  const out: SelectableWindowTab[] = [];
  for (let idx = 0; idx < tabs.length; idx += 1) {
    const tab = tabs[idx];
    const rawUrl = tab?.url?.trim() ?? '';
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;
    const validUrl = validateAndNormalizeWebUrl(rawUrl);
    if (!validUrl) continue;
    const hostname = extractWebHostname(validUrl);
    const title = (tab?.title?.trim() || hostname).slice(0, 60);
    const icon = sanitizeBookmarkFaviconUrl(tab?.favIconUrl, validUrl, MAX_FAVICON_URL_LENGTH);
    const tabKey = typeof tab?.id === 'number' ? `tab-${tab.id}-${idx}` : `tab-idx-${idx}`;
    out.push({
      tabKey,
      title,
      url: validUrl,
      hostname,
      icon,
    });
  }
  return out;
}
