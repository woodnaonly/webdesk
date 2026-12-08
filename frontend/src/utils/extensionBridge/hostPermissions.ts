import { DEFAULT_OFFICIAL_SERVER_URL, isIpv6LiteralHost } from '@webdesk/shared';
import {
  DEFAULT_PERMITTED_HOSTS,
  IPV6_HOST_PERMISSION_ERROR_MESSAGE,
  getChromeApi,
  isChromeExtension,
  type ChromePermissionsRequest,
  type HostPermissionTargetResolution,
} from './chromeRuntime.ts';

export function chromePermissionsCall(
  method: 'contains' | 'request' | 'remove',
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

/**
 * Resolve a server URL into its Chromium MV3 `<scheme>://<hostname>/*` match pattern.
 * - Only `https://webdesk.dyos.top/*` is treated as `builtinAllowed: true`.
 * - `http://localhost:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://localhost/*" }`.
 * - `http://127.0.0.1:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://127.0.0.1/*" }`.
 * - IPv6 literal hosts (`http://[::1]:3000`) -> `{ ok: false, builtinAllowed: false, isIpv6Literal: true, error }`
 *   because Chromium Match Patterns do not support bracketed IPv6 host literals.
 */
export function resolveHostPermissionTarget(serverUrl: string): HostPermissionTargetResolution {
  const trimmed = serverUrl.trim();
  if (!trimmed) {
    return { ok: true, builtinAllowed: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      builtinAllowed: false,
      error: `请输入有效的服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      builtinAllowed: false,
      error: '服务器地址仅支持 http:// 或 https:// 协议',
    };
  }

  if (isIpv6LiteralHost(parsed.hostname)) {
    return {
      ok: false,
      builtinAllowed: false,
      isIpv6Literal: true,
      error: IPV6_HOST_PERMISSION_ERROR_MESSAGE,
    };
  }

  // Chrome MV3 match patterns use `<scheme>://<hostname>/*` without port numbers
  const pattern = `${parsed.protocol}//${parsed.hostname}/*`;

  if (DEFAULT_PERMITTED_HOSTS.has(pattern.toLowerCase())) {
    return { ok: true, builtinAllowed: true, pattern };
  }

  return { ok: true, builtinAllowed: false, pattern };
}

/**
 * Return `true` only when `serverUrl` is covered by the extension's resident `host_permissions`
 * (`https://webdesk.dyos.top/*`), requiring no dynamic `chrome.permissions.request`.
 */
export function isDefaultPermittedServer(serverUrl: string): boolean {
  const resolved = resolveHostPermissionTarget(serverUrl);
  return resolved.ok && resolved.builtinAllowed;
}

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
