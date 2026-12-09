import {
  IDB_ASSET_URL_RE,
  SAFE_DATA_IMAGE_RE,
  isIdbAssetUrl,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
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
const ENCODED_DOT_RE = /%2e/i;

/**
 * Validate and sanitize external or asset URLs.
 * - Trims leading/trailing whitespace.
 * - When `allowRelativeOrDataImage` is true, permits:
 *   1. `/uploads/...` relative paths (excluding traversal `..`, `%2e`, and backslashes `\\`);
 *   2. Safe raster `data:image/(png|jpeg|jpg|gif|webp|ico);base64,...` URIs
 *      (explicitly excluding `data:image/svg+xml` and `data:text/html`);
 *   3. Same-origin `blob:` ObjectURLs (`blob:${window.location.origin}/...`);
 *   4. Internal IndexedDB asset handles (`idb://wp-...` / `idb://icon-...`).
 * - Otherwise strictly requires `http:` or `https:` validated via `new URL()`.
 * - Returns `''` for any unsafe or malformed input (e.g. `javascript:`, `vbscript:`).
 */
export function sanitizeHttpUrl(
  rawUrl: string | undefined | null,
  allowRelativeOrDataImage = false,
): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return '';

  if (allowRelativeOrDataImage) {
    if (
      trimmed.startsWith('/uploads/') &&
      !trimmed.startsWith('//') &&
      !trimmed.includes('..') &&
      !trimmed.includes('\\') &&
      !ENCODED_DOT_RE.test(trimmed)
    ) {
      return trimmed;
    }

    if (IDB_ASSET_URL_RE.test(trimmed)) {
      return trimmed;
    }

    if (
      typeof window !== 'undefined' &&
      window.location.origin !== 'null' &&
      trimmed.startsWith(`blob:${window.location.origin}/`)
    ) {
      return trimmed;
    }

    if (/^data:image\//i.test(trimmed)) {
      const compactDataUrl = trimmed.replace(/\s+/g, '');
      return SAFE_DATA_IMAGE_RE.test(compactDataUrl) ? compactDataUrl : '';
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
    return '';
  } catch {
    return '';
  }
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
