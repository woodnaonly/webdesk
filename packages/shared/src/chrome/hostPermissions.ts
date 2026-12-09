/**
 * Chrome Permissions Call Helper, Host Permission Target Resolution,
 * and Canonical Server URL Input Validation.
 */

import { DEFAULT_OFFICIAL_SERVER_URL } from '../constants.ts';
import { isIpv6LiteralHost, isNonLoopbackHttpUrl, normalizeServerBaseUrl } from '../urlSecurity.ts';
import { type ChromePermissionsRequest, callChromeSafe, getChromeGlobal } from './types.ts';

export function chromePermissionsCall(
  method: 'contains' | 'request' | 'remove',
  req: ChromePermissionsRequest,
): Promise<boolean> {
  const api = getChromeGlobal();
  const permissionsApi = api?.permissions;
  const fn = permissionsApi?.[method];
  if (typeof fn !== 'function') return Promise.resolve(false);

  return callChromeSafe<boolean>(
    (cb) => fn.call(permissionsApi, req, (result) => cb(Boolean(result))),
    false,
  ).then((result) => Boolean(result));
}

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

export interface HostPermissionTargetResolution {
  ok: boolean;
  builtinAllowed: boolean;
  pattern?: string;
  isIpv6Literal?: boolean;
  error?: string;
}

interface MinimalParsedUrl {
  protocol: string;
  hostname: string;
}

type MinimalUrlCtor = new (input: string) => MinimalParsedUrl;

function parseUrlZeroDom(raw: string): MinimalParsedUrl | null {
  const UrlCtor = (globalThis as unknown as { URL?: MinimalUrlCtor }).URL;
  if (typeof UrlCtor !== 'function') return null;
  try {
    return new UrlCtor(raw);
  } catch {
    return null;
  }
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
  const trimmed = typeof serverUrl === 'string' ? serverUrl.trim() : '';
  if (!trimmed) {
    return { ok: true, builtinAllowed: true };
  }

  const parsed = parseUrlZeroDom(trimmed);
  if (!parsed) {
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

export interface ValidateServerUrlInputOptions {
  /**
   * Fallback URL used ONLY when the trimmed input is empty (`""`).
   * Non-empty invalid inputs NEVER fall back and are always rejected with an explicit error.
   */
  emptyFallbackUrl?: string;
  /**
   * When `true` (Chrome Extension mode), validates Chromium MV3 host permission pattern
   * compatibility (e.g., rejecting bracketed IPv6 literals like `http://[::1]:3000`).
   */
  checkExtensionHostPermission?: boolean;
}

export type ServerUrlValidationResult =
  | {
      ok: true;
      url: string;
      usedDefaultFallback: boolean;
      requiresInsecureHttpConfirm: boolean;
      hostPermission?: HostPermissionTargetResolution;
    }
  | {
      ok: false;
      error: string;
      isIpv6Literal?: boolean;
    };

/**
 * Canonical pure validator for user-entered WebDesk backend server URLs shared between
 * `extension/src/options/OptionsApp.tsx` and `frontend/.../ServerConfigSection.tsx`.
 *
 * - Empty/whitespace input falls back to `options.emptyFallbackUrl ?? ''`.
 * - Non-empty invalid input (e.g. `ftp://bad`, `javascript:alert(1)`, or missing `http(s)://`
 *   protocol like `webdesk.dyos.top`) is strictly rejected and NEVER silently falls back.
 */
export function validateServerUrlInput(
  rawInput: string,
  options: ValidateServerUrlInputOptions = {},
): ServerUrlValidationResult {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';

  if (!trimmed) {
    const fallbackRaw = options.emptyFallbackUrl ?? '';
    const normalizedFallback = fallbackRaw ? normalizeServerBaseUrl(fallbackRaw) : '';
    const hostPermission =
      options.checkExtensionHostPermission && normalizedFallback
        ? resolveHostPermissionTarget(normalizedFallback)
        : undefined;
    return {
      ok: true,
      url: normalizedFallback,
      usedDefaultFallback: true,
      requiresInsecureHttpConfirm: isNonLoopbackHttpUrl(normalizedFallback),
      hostPermission,
    };
  }

  const parsed = parseUrlZeroDom(trimmed);
  if (!parsed) {
    return {
      ok: false,
      error: `请输入有效的 http:// 或 https:// 服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: '服务器地址仅支持 http:// 或 https:// 协议',
    };
  }

  const normalized = normalizeServerBaseUrl(trimmed);
  if (!normalized) {
    return {
      ok: false,
      error: `请输入有效的 http:// 或 https:// 服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  let hostPermission: HostPermissionTargetResolution | undefined;
  if (options.checkExtensionHostPermission) {
    hostPermission = resolveHostPermissionTarget(normalized);
    if (!hostPermission.ok) {
      return {
        ok: false,
        error:
          hostPermission.error || `请输入有效的服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
        isIpv6Literal: hostPermission.isIpv6Literal,
      };
    }
  }

  return {
    ok: true,
    url: normalized,
    usedDefaultFallback: false,
    requiresInsecureHttpConfirm: isNonLoopbackHttpUrl(normalized),
    hostPermission,
  };
}
