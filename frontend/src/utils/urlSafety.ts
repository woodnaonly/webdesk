import {
  IDB_ASSET_URL_RE,
  SAFE_DATA_IMAGE_RE,
  isIdbAssetUrl,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  sanitizeHttpUrl as sanitizeSharedHttpUrl,
  sanitizeIconCandidateUrl,
} from '@webdesk/shared';

export {
  IDB_ASSET_URL_RE,
  SAFE_DATA_IMAGE_RE,
  isIdbAssetUrl,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  sanitizeIconCandidateUrl,
};

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

/**
 * Validate and sanitize external or asset URLs.
 * Delegates canonical `http(s):`, `/uploads/`, `idb://`, and raster `data:image/*`
 * checks to `@webdesk/shared`'s zero-DOM `sanitizeHttpUrl`, extending it with browser-only
 * same-origin `blob:${window.location.origin}/...` ObjectURL support when
 * `allowRelativeOrDataImage` is true.
 */
export function sanitizeHttpUrl(
  rawUrl: string | undefined | null,
  allowRelativeOrDataImage = false,
): string {
  if (allowRelativeOrDataImage && typeof rawUrl === 'string') {
    const trimmed = rawUrl.trim();
    if (
      trimmed &&
      !CONTROL_CHARS_RE.test(trimmed) &&
      typeof window !== 'undefined' &&
      window.location.origin !== 'null' &&
      trimmed.startsWith(`blob:${window.location.origin}/`)
    ) {
      return trimmed;
    }
  }

  return sanitizeSharedHttpUrl(rawUrl, allowRelativeOrDataImage);
}

/**
 * Validate URL safety (allowing relative `/uploads/`, same-origin `blob:`, `idb://`, and raster `data:image/`)
 * and escape characters (`\`, `"`, `'`, `(`, `)`, control chars) for safe CSS `url("...")` interpolation.
 */
export function escapeCssUrl(rawUrl: string | undefined | null): string {
  const safe = sanitizeHttpUrl(rawUrl, true);
  if (!safe) return '';

  return safe
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/'/g, "\\'")
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Check whether a target preview URL shares the same origin as `currentOrigin` (or `window.location.origin`).
 * Fails closed (`true`) on malformed URLs so `allow-same-origin` is omitted.
 */
export function isSameOriginPreviewUrl(url: string, currentOrigin?: string): boolean {
  if (!url) return false;
  const origin = currentOrigin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  try {
    const base = origin && origin !== 'null' ? origin : 'http://localhost';
    const parsed = new URL(url, base);
    if (!origin || origin === 'null') {
      return parsed.origin === 'null';
    }
    return parsed.origin === origin;
  } catch {
    return true;
  }
}

/**
 * Compute hardened `sandbox` attribute for in-page iframe preview:
 * strips `allow-same-origin` when framing same-origin resources to prevent sandbox escape.
 */
export function resolveIframeSandboxAttr(url: string, currentOrigin?: string): string {
  return isSameOriginPreviewUrl(url, currentOrigin)
    ? 'allow-scripts allow-forms allow-popups'
    : 'allow-scripts allow-same-origin allow-forms allow-popups';
}
