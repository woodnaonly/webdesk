import {
  buildPendingBookmarkKey,
  type ChromeApiLike,
  type ChromePermissionsRequest,
  type ChromeStorageChange,
  chromeStorageLocalGet,
  chromeStorageLocalRemoveAsync,
  chromeStorageLocalSetAsync,
  DEFAULT_OFFICIAL_SERVER_URL,
  DEFAULT_PERMITTED_HOSTS,
  EXTENSION_STORAGE_KEYS,
  type ExtensionMetadata,
  type ExtensionMetaExistingUrl,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  getChromeGlobal,
  type HostPermissionTargetResolution,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  isChromeExtensionRuntime,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  normalizeExtensionContextMenuEnabled,
  normalizeServerBaseUrl,
  type PendingExtensionBookmark,
  QUOTA_LIMITS,
  type WebDeskPreloadGlobal,
  type WebDeskPreloadPayload,
} from '@webdesk/shared';

export {
  type ChromeApiLike,
  type ChromePermissionsRequest,
  type ChromeStorageChange,
  DEFAULT_PERMITTED_HOSTS,
  type ExtensionMetadata,
  type ExtensionMetaExistingUrl,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  type HostPermissionTargetResolution,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  normalizeServerBaseUrl,
  type PendingExtensionBookmark,
  type WebDeskPreloadGlobal,
  type WebDeskPreloadPayload,
};

export const DEFAULT_EXT_SERVER_URL = DEFAULT_OFFICIAL_SERVER_URL;

export const EXT_STORAGE_KEYS = EXTENSION_STORAGE_KEYS;

export const MAX_PENDING_EXTENSION_BOOKMARKS = QUOTA_LIMITS.MAX_PENDING_BOOKMARKS;

export function getPendingBookmarkStorageKey(id: string): string {
  return buildPendingBookmarkKey(id);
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

declare const __WEBDESK_IS_EXTENSION__: boolean | undefined;

export function isChromeExtension(): boolean {
  if (
    typeof __WEBDESK_IS_EXTENSION__ === 'boolean' &&
    typeof import.meta !== 'undefined' &&
    import.meta.env?.PROD === true
  ) {
    return __WEBDESK_IS_EXTENSION__;
  }
  return isChromeExtensionRuntime();
}

export function readLocalServerBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(EXTENSION_STORAGE_KEYS.SERVER_URL);
      if (stored !== null) {
        const normalized = normalizeServerBaseUrl(stored);
        if (normalized) return normalized;
        if (!isChromeExtension()) return '';
      }
    } catch {
      // Ignore storage read errors
    }
  }

  return isChromeExtension() ? DEFAULT_OFFICIAL_SERVER_URL : '';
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

export async function readExtensionContextMenuEnabled(): Promise<boolean> {
  if (!isChromeExtension()) {
    return true;
  }
  const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]);
  return normalizeExtensionContextMenuEnabled(stored[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]);
}

export async function setExtensionContextMenuEnabled(enabled: boolean): Promise<boolean> {
  const normalized = normalizeExtensionContextMenuEnabled(enabled);
  if (isChromeExtension()) {
    await chromeStorageLocalSetAsync({
      [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: normalized,
    });
  }
  return normalized;
}

export function subscribeExtensionContextMenuEnabled(
  listener: (enabled: boolean) => void,
): () => void {
  const api = getChromeApi();
  if (!isChromeExtension() || !api?.storage?.onChanged?.addListener) {
    return () => {};
  }

  const handler = (changes: Record<string, ChromeStorageChange>, areaName: string) => {
    if (areaName !== 'local') return;
    if (!(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED in changes)) return;
    const nextEnabled = normalizeExtensionContextMenuEnabled(
      changes[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]?.newValue,
    );
    listener(nextEnabled);
  };

  api.storage.onChanged.addListener(handler);
  return () => {
    api.storage?.onChanged?.removeListener?.(handler);
  };
}
