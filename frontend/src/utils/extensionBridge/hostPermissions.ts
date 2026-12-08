import {
  chromePermissionsCall,
  isDefaultPermittedServer,
  resolveHostPermissionTarget,
} from '@webdesk/shared';
import { getChromeApi, isChromeExtension } from './chromeRuntime.ts';

export { chromePermissionsCall, isDefaultPermittedServer, resolveHostPermissionTarget };

/**
 * Pure read-only check for optional host permissions (`chrome.permissions.contains`).
 * Safe to call inside `useEffect` without consuming or requiring a user gesture.
 */
export function hasExtensionHostPermission(serverUrl: string): Promise<boolean> {
  if (!isChromeExtension()) return Promise.resolve(true);
  const resolved = resolveHostPermissionTarget(serverUrl);
  if (!resolved.ok) return Promise.resolve(false);
  if (resolved.builtinAllowed || !resolved.pattern) return Promise.resolve(true);

  const api = getChromeApi();
  if (!api?.permissions?.contains) {
    return Promise.resolve(true);
  }
  return chromePermissionsCall('contains', {
    origins: [resolved.pattern],
  });
}

/**
 * Request an optional host permission directly inside a click/submit handler,
 * returning structured guidance (e.g. clear Chinese guidance when an IPv6 literal like `[::1]` is entered).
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
  if (resolved.builtinAllowed || !resolved.pattern) {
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
