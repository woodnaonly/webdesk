const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|ico|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i;

export const IDB_ASSET_URL_RE = /^idb:\/\/(?:wp|icon)-[a-zA-Z0-9_-]{6,64}$/;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

/**
 * Check whether a URL string is an internal IndexedDB asset handle (`idb://wp-...` or `idb://icon-...`).
 */
export function isIdbAssetUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  return IDB_ASSET_URL_RE.test(rawUrl.trim());
}

/**
 * Validate and sanitize external or asset URLs.
 * - Trims leading/trailing whitespace.
 * - When `allowRelativeOrDataImage` is true, permits:
 *   1. `/uploads/...`, `/api/...` relative paths;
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
      (trimmed.startsWith('/uploads/') || trimmed.startsWith('/api/')) &&
      !trimmed.startsWith('//') &&
      !trimmed.includes('..')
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
 * Validate URL safety (allowing relative `/uploads/`, `/api/`, same-origin `blob:`, `idb://`, and raster `data:image/`)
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
