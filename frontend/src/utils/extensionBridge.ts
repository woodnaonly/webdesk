export {
  DEFAULT_EXT_SERVER_URL,
  DEFAULT_PERMITTED_HOSTS,
  EXT_STORAGE_KEYS,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  MAX_PENDING_EXTENSION_BOOKMARKS,
  getPendingBookmarkStorageKey,
  isChromeExtension,
  isLoopbackServerHost,
  isNonLoopbackHttpServerUrl,
  normalizeServerBaseUrl,
  type ChromePermissionsRequest,
  type ExtensionMetaFolder,
  type ExtensionMetaPage,
  type ExtensionMetaUser,
  type ExtensionMetadata,
  type HostPermissionTargetResolution,
  type PendingExtensionBookmark,
} from './extensionBridge/chromeRuntime.ts';

export {
  chromePermissionsCall,
  ensureExtensionHostPermission,
  hasExtensionHostPermission,
  isDefaultPermittedServer,
  removeExtensionHostPermission,
  requestExtensionHostPermission,
  requestServerHostPermission,
  resolveHostPermissionTarget,
} from './extensionBridge/hostPermissions.ts';

export {
  clearExtensionStoredMetadataUser,
  getAuthToken,
  getServerBaseUrl,
  getStoredAuthToken,
  hydrateExtensionStorage,
  resolveAssetUrl,
  revokeRemoteSessionBestEffort,
  setAuthToken,
  setServerBaseUrl,
  setStoredAuthToken,
  subscribeExtensionStorageChanges,
  switchServerEndpointWithCleanup,
} from './extensionBridge/authAndServer.ts';

export {
  consumePendingExtensionAdds,
  enqueuePendingExtensionBookmark,
  subscribePendingExtensionAdds,
  syncExtensionMetadata,
} from './extensionBridge/metadataAndPending.ts';
