import {
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  QUOTA_LIMITS,
  buildPendingBookmarkKey,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  normalizeServerBaseUrl,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  type ExtensionMetadata,
  type PendingExtensionBookmark,
} from '@webdesk/shared';

export type {
  ExtensionMetaFolder,
  ExtensionMetaPage,
  ExtensionMetaUser,
  ExtensionMetadata,
  PendingExtensionBookmark,
};

export const DEFAULT_EXT_SERVER_URL = DEFAULT_OFFICIAL_SERVER_URL;

/**
 * Only the official cloud endpoint is declared in resident `manifest.json` `host_permissions`.
 * Local development (`http://localhost/*`, `http://127.0.0.1/*`) and self-hosted origins are
 * requested on demand via `optional_host_permissions`.
 */
export const DEFAULT_PERMITTED_HOSTS: ReadonlySet<string> = new Set<string>([
  `${DEFAULT_OFFICIAL_SERVER_URL.toLowerCase()}/*`,
]);

export const IPV6_HOST_PERMISSION_ERROR_MESSAGE =
  '受浏览器扩展权限规则限制，暂不支持 IPv6 字面量地址，本机地址请改用 http://localhost:3000 或 http://127.0.0.1:3000';

export const EXT_STORAGE_KEYS = EXTENSION_STORAGE_KEYS;

export const MAX_PENDING_EXTENSION_BOOKMARKS = QUOTA_LIMITS.MAX_PENDING_BOOKMARKS;

export function getPendingBookmarkStorageKey(id: string): string {
  return buildPendingBookmarkKey(id);
}


export interface HostPermissionTargetResolution {
  ok: boolean;
  builtinAllowed: boolean;
  pattern?: string;
  isIpv6Literal?: boolean;
  error?: string;
}

export interface ChromeStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface ChromePermissionsRequest {
  permissions?: string[];
  origins?: string[];
}

export interface ChromeApiLike {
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
    remove?: (
      permissions: ChromePermissionsRequest,
      callback?: (removed: boolean) => void,
    ) => Promise<boolean> | void;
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
    local?: unknown;
    session?: unknown;
    onChanged?: {
      addListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
      removeListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
    };
  };
}

export interface WebDeskPreloadPayload extends Record<string, unknown> {
  __preloadError?: boolean;
  __preloadSessionResolved?: boolean;
  __clearSensitive?: () => void;
  clearSensitive?: () => void;
}

export interface WebDeskPreloadGlobal {
  __WEBDESK_PRELOAD__?: Promise<WebDeskPreloadPayload> & {
    clearSensitive?: () => void;
  };
  __WEBDESK_CLEAR_PRELOAD__?: () => void;
}

export function getChromeApi(): ChromeApiLike | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: ChromeApiLike }).chrome;
  return candidate ?? null;
}

export function chromeStorageSet(items: Record<string, unknown>): void {
  void chromeStorageLocalSetAsync(items).catch(() => {
    // Background fire-and-forget storage mirror; critical writes use chromeStorageLocalSetAsync
  });
}

export function chromeStorageRemove(keys: string | string[]): void {
  void chromeStorageLocalRemoveAsync(keys).catch(() => {
    // Background fire-and-forget storage cleanup; critical removes use chromeStorageLocalRemoveAsync
  });
}

export const isLoopbackServerHost = isLoopbackHostname;
export const isNonLoopbackHttpServerUrl = isNonLoopbackHttpUrl;
export { normalizeServerBaseUrl };

export function isChromeExtension(): boolean {
  const api = getChromeApi();
  return Boolean(api?.runtime?.id);
}

export function extractOriginForComparison(baseUrl: string): string {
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

let lastMirroredUser: ExtensionMetaUser | null = null;

export function getLastMirroredUser(): ExtensionMetaUser | null {
  return lastMirroredUser;
}

export function setLastMirroredUser(user: ExtensionMetaUser | null): void {
  lastMirroredUser = user;
}
