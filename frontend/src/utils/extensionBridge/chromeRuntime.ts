import {
  DEFAULT_OFFICIAL_SERVER_URL,
  DEFAULT_PERMITTED_HOSTS,
  EXTENSION_STORAGE_KEYS,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  QUOTA_LIMITS,
  buildPendingBookmarkKey,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  getChromeGlobal,
  isChromeExtensionRuntime,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  normalizeServerBaseUrl,
  type ChromeApiLike,
  type ChromePermissionsRequest,
  type ChromeStorageChange,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  type ExtensionMetadata,
  type HostPermissionTargetResolution,
  type PendingExtensionBookmark,
} from '@webdesk/shared';

export {
  DEFAULT_PERMITTED_HOSTS,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  normalizeServerBaseUrl,
  type ChromeApiLike,
  type ChromePermissionsRequest,
  type ChromeStorageChange,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  type ExtensionMetadata,
  type HostPermissionTargetResolution,
  type PendingExtensionBookmark,
};

export const DEFAULT_EXT_SERVER_URL = DEFAULT_OFFICIAL_SERVER_URL;

export const EXT_STORAGE_KEYS = EXTENSION_STORAGE_KEYS;

export const MAX_PENDING_EXTENSION_BOOKMARKS = QUOTA_LIMITS.MAX_PENDING_BOOKMARKS;

export function getPendingBookmarkStorageKey(id: string): string {
  return buildPendingBookmarkKey(id);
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
  return getChromeGlobal<ChromeApiLike>();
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

export function isChromeExtension(): boolean {
  return isChromeExtensionRuntime();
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
