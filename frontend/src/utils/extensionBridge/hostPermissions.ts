import {
  type ChromePermissionsRequest,
  callChromeSafe,
  chromePermissionsCall,
  DEFAULT_PERMITTED_HOSTS,
  isDefaultPermittedServer,
  resolveHostPermissionTarget,
} from '@webdesk/shared';
import { getChromeApi, isChromeExtension, readLocalServerBaseUrl } from './chromeRuntime.ts';

export { chromePermissionsCall, isDefaultPermittedServer, resolveHostPermissionTarget };

export type OptionalExtensionApiPermission = 'bookmarks' | 'management' | 'tabs';

export interface GrantedExtensionPermissionsSnapshot {
  permissions: string[];
  origins: string[];
  customOrigins: string[];
}

export interface TemporaryHostPermissionResult<T> {
  granted: boolean;
  error?: string;
  result?: T;
  temporaryGrantRevoked: boolean;
}

/**
 * Pure read-only check for host permissions (`chrome.permissions.contains`).
 * Safe to call inside `useEffect` without consuming or requiring a user gesture.
 * Always verifies actual runtime permission even for `DEFAULT_PERMITTED_HOSTS`
 * because Firefox MV3 treats manifest `host_permissions` as user-revocable.
 */
export function hasExtensionHostPermission(serverUrl: string): Promise<boolean> {
  if (!isChromeExtension()) return Promise.resolve(true);
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) return Promise.resolve(false);
  if (!resolved.pattern) return Promise.resolve(true);

  const api = getChromeApi();
  if (!api?.permissions?.contains) {
    return Promise.resolve(true);
  }
  return chromePermissionsCall('contains', {
    origins: [resolved.pattern],
  });
}

/**
 * Request a host permission directly inside a click/submit handler,
 * returning structured guidance (e.g. clear Chinese guidance when an IPv6 literal like `[::1]` is entered).
 * Always invokes `permissions.request` when a valid origin pattern resolves (including the official
 * default domain, since Firefox MV3 requires explicit user consent if host_permissions are ungranted).
 * IMPORTANT: Executes zero preceding `await` before `chrome.permissions.request(...)`
 * so the browser's Transient User Activation is strictly preserved.
 */
export function requestServerHostPermission(
  serverUrl: string,
): Promise<{ granted: boolean; error?: string }> {
  if (!isChromeExtension()) return Promise.resolve({ granted: true });
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) {
    return Promise.resolve({
      granted: false,
      error: resolved.error || '服务器地址格式无效，无法申请扩展域名访问权限',
    });
  }
  if (!resolved.pattern) {
    return Promise.resolve({ granted: true });
  }

  const api = getChromeApi();
  if (!api?.permissions?.request) {
    return Promise.resolve({ granted: true });
  }

  return chromePermissionsCall('request', {
    origins: [resolved.pattern],
  }).then((granted) =>
    granted
      ? { granted: true }
      : {
          granted: false,
          error: '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
        },
  );
}

/**
 * Boolean convenience wrapper around `requestServerHostPermission` preserving zero preceding `await`.
 */
export function requestExtensionHostPermission(serverUrl: string): Promise<boolean> {
  return requestServerHostPermission(serverUrl).then((res) => res.granted);
}

export const ensureExtensionHostPermission = requestExtensionHostPermission;

/**
 * Dynamically revoke an optional custom or local server `host_permission` when no longer needed.
 * Never attempts to remove built-in manifest `host_permissions` (`https://webdesk.dyos.top/*`)
 * or a host pattern still used by `activeServerUrl`.
 */
export async function removeExtensionHostPermission(
  oldServerUrl: string,
  activeServerUrl?: string,
): Promise<boolean> {
  if (!isChromeExtension()) return false;
  const oldResolved = resolveHostPermissionTarget(oldServerUrl);
  if (!oldResolved.ok || oldResolved.builtinAllowed || !oldResolved.pattern) {
    return false;
  }

  if (activeServerUrl) {
    const activeResolved = resolveHostPermissionTarget(activeServerUrl);
    if (
      activeResolved.ok &&
      activeResolved.pattern &&
      activeResolved.pattern.toLowerCase() === oldResolved.pattern.toLowerCase()
    ) {
      return false;
    }
  }

  const api = getChromeApi();
  if (!api?.permissions?.remove) {
    return false;
  }

  try {
    return await chromePermissionsCall('remove', {
      origins: [oldResolved.pattern],
    });
  } catch {
    return false;
  }
}

/**
 * Reusable "Test Connection" helper that requests optional host permission synchronously
 * on the click call stack (zero preceding `await`), tracks whether the origin permission
 * was freshly granted solely for testing, executes `task()`, and revokes the temporary
 * host permission in `finally` if it was NOT previously granted and is NOT the active
 * saved server origin (or resident default server).
 */
export async function runWithTemporaryHostPermission<T>(
  serverUrl: string,
  task: () => Promise<T>,
  options?: {
    savedServerUrl?: string;
    getSavedServerUrl?: () => string;
  },
): Promise<TemporaryHostPermissionResult<T>> {
  if (!isChromeExtension()) {
    const result = await task();
    return { granted: true, result, temporaryGrantRevoked: false };
  }

  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) {
    return {
      granted: false,
      error: resolved.error || '服务器地址格式无效，无法申请扩展域名访问权限',
      temporaryGrantRevoked: false,
    };
  }

  if (!resolved.pattern) {
    const result = await task();
    return { granted: true, result, temporaryGrantRevoked: false };
  }

  // CRITICAL: Invoke `contains` then `request` synchronously (zero preceding `await`) so
  // `contains` captures pre-existing grant status while `request` preserves user activation.
  const hadBeforePromise = hasExtensionHostPermission(serverUrl);
  const requestPromise = requestServerHostPermission(serverUrl);

  const [hadBefore, permOutcome] = await Promise.all([hadBeforePromise, requestPromise]);
  if (!permOutcome.granted) {
    return {
      granted: false,
      error: permOutcome.error || '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
      temporaryGrantRevoked: false,
    };
  }

  let temporaryGrantRevoked = false;
  let result: T;
  try {
    result = await task();
  } finally {
    if (!hadBefore) {
      const activeSavedUrl =
        options?.getSavedServerUrl?.() ?? options?.savedServerUrl ?? readLocalServerBaseUrl();
      temporaryGrantRevoked = await removeExtensionHostPermission(serverUrl, activeSavedUrl);
    }
  }

  return {
    granted: true,
    result,
    temporaryGrantRevoked,
  };
}

/**
 * Inspect currently granted Chrome permissions (`chrome.permissions.getAll`),
 * separating custom optional host origin patterns from resident `DEFAULT_PERMITTED_HOSTS`.
 */
export async function listGrantedExtensionPermissions(): Promise<GrantedExtensionPermissionsSnapshot> {
  if (!isChromeExtension()) {
    return { permissions: [], origins: [], customOrigins: [] };
  }

  const api = getChromeApi();
  const permissionsApi = api?.permissions;
  const getAllFn = permissionsApi?.getAll;
  if (!permissionsApi || typeof getAllFn !== 'function') {
    return { permissions: [], origins: [], customOrigins: [] };
  }

  const snapshot = await callChromeSafe<ChromePermissionsRequest>(
    (cb) => getAllFn.call(permissionsApi, (res) => cb(res ?? {})),
    {},
  );

  const permissions = Array.isArray(snapshot.permissions)
    ? [...new Set(snapshot.permissions.filter((p): p is string => typeof p === 'string'))]
    : [];
  const origins = Array.isArray(snapshot.origins)
    ? [...new Set(snapshot.origins.filter((o): o is string => typeof o === 'string'))]
    : [];
  const customOrigins = origins.filter(
    (origin) => !DEFAULT_PERMITTED_HOSTS.has(origin.trim().toLowerCase()),
  );

  return { permissions, origins, customOrigins };
}

/**
 * Revoke an optional browser API permission (`bookmarks`, `management`, or `tabs`).
 */
export async function revokeOptionalExtensionPermission(
  permission: OptionalExtensionApiPermission,
): Promise<boolean> {
  if (!isChromeExtension()) return false;
  const api = getChromeApi();
  if (!api?.permissions?.remove) return false;
  return chromePermissionsCall('remove', { permissions: [permission] });
}

/**
 * Revoke a custom optional host permission match pattern directly (refusing resident defaults).
 */
export async function revokeOptionalHostOriginPattern(originPattern: string): Promise<boolean> {
  if (!isChromeExtension()) return false;
  const trimmed = typeof originPattern === 'string' ? originPattern.trim() : '';
  if (!trimmed || DEFAULT_PERMITTED_HOSTS.has(trimmed.toLowerCase())) {
    return false;
  }
  const api = getChromeApi();
  if (!api?.permissions?.remove) return false;
  return chromePermissionsCall('remove', { origins: [trimmed] });
}
