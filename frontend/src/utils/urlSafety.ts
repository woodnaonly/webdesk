const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|ico|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

/**
 * Validate and sanitize external or asset URLs.
 * - Trims leading/trailing whitespace.
 * - When `allowRelativeOrDataImage` is true, permits `/uploads/...`, `/api/...`
 *   relative paths and safe raster `data:image/(png|jpeg|jpg|gif|webp|ico);base64,...` URIs
 *   (explicitly excluding `data:image/svg+xml` and `data:text/html`).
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
 * Validate URL safety (allowing relative `/uploads/`, `/api/` and raster `data:image/`)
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
