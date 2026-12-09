/**
 * Zero-DOM URL, Favicon & Server Transport Security Utilities for Chrome MV3 Extension.
 * Canonical URL validation, hostname/favicon derivation, loopback/IPv6 detection, palette,
 * and data:image sanitizers are re-exported directly from `@webdesk/shared`; this module
 * retains only extension-specific custom icon validation and link fallback title extraction.
 */
import type { AppLocale } from '@webdesk/shared/contracts';
import { ICON_FALLBACK_COLORS, pickFallbackColor } from '@webdesk/shared/palette';
import {
  deriveFaviconFromUrl,
  extractWebHostname,
  IDB_ASSET_URL_RE,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  MAX_FAVICON_URL_LENGTH,
  SAFE_DATA_IMAGE_RE,
  sanitizeBookmarkFaviconUrl,
  sanitizeIconCandidateUrl,
  validateAndNormalizeWebUrl,
} from '@webdesk/shared/url';

export {
  deriveFaviconFromUrl,
  extractWebHostname,
  ICON_FALLBACK_COLORS,
  ICON_FALLBACK_COLORS as EXT_ICON_FALLBACK_COLORS,
  IDB_ASSET_URL_RE,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  MAX_FAVICON_URL_LENGTH,
  pickFallbackColor,
  pickFallbackColor as pickExtFallbackColor,
  SAFE_DATA_IMAGE_RE,
  sanitizeBookmarkFaviconUrl,
  sanitizeIconCandidateUrl,
  validateAndNormalizeWebUrl,
};

export type CustomFaviconValidationResult =
  | { ok: true; sanitized: string }
  | { ok: false; error: string };

/**
 * Validate a manually entered custom icon URL in PopupApp so invalid inputs surface
 * explicit feedback instead of silently falling back to `/favicon.ico`.
 */
export function validateCustomFaviconUrl(
  rawIcon: string,
  maxLength: number = MAX_FAVICON_URL_LENGTH,
  locale: AppLocale = 'zh-CN',
): CustomFaviconValidationResult {
  const isEn = locale === 'en-US';
  const trimmed = rawIcon.trim();
  if (!trimmed) {
    return { ok: true, sanitized: '' };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: isEn
        ? `Icon URL is too long (maximum ${maxLength} characters)`
        : `图标地址过长（最多支持 ${maxLength} 个字符）`,
    };
  }
  if (/^data:image\/svg\+xml/i.test(trimmed)) {
    return {
      ok: false,
      error: isEn
        ? 'SVG Data URIs are blocked for security. Use an HTTPS image URL or PNG/WebP instead.'
        : '出于安全限制，不支持 SVG Data URI，请改用 HTTPS 图片链接或 PNG/WebP',
    };
  }
  const sanitized = sanitizeIconCandidateUrl(trimmed, maxLength);
  if (!sanitized) {
    return {
      ok: false,
      error: isEn
        ? 'Invalid icon URL. Enter a valid https://, http:// image URL, or PNG/JPEG/WebP Data URI.'
        : '图标地址无效，请输入合法的 https://、http:// 图片链接或 PNG/JPEG/WebP Data URI',
    };
  }
  return { ok: true, sanitized };
}

const GENERIC_PATH_SEGMENTS_RE = /^(?:index|default|home|main)$/i;
const WEB_PAGE_EXT_RE = /\.(?:html?|php|aspx?|jsp|md|mdx|xml|json)$/i;
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX_HASH_RE = /^[0-9a-f]{16,}$/i;

/**
 * Extract a human-friendly fallback title from a hyperlink URL's pathname when no
 * selection text is available (e.g. `https://example.com/docs/getting-started.html` -> `getting started`),
 * falling back to the clean hostname when the pathname has no readable segment.
 */
export function deriveLinkFallbackTitle(rawUrl: string): string {
  const validUrl = validateAndNormalizeWebUrl(rawUrl);
  const hostname = extractWebHostname(validUrl ?? rawUrl);
  if (!validUrl) return hostname;

  try {
    const parsed = new URL(validUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      let decoded = segments[i];
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep raw segment on malformed percent-encoding
      }
      const withoutExt = decoded.replace(WEB_PAGE_EXT_RE, '').trim();
      if (
        !withoutExt ||
        GENERIC_PATH_SEGMENTS_RE.test(withoutExt) ||
        /^\d+$/.test(withoutExt) ||
        UUID_SEGMENT_RE.test(withoutExt) ||
        LONG_HEX_HASH_RE.test(withoutExt)
      ) {
        continue;
      }

      const cleaned = withoutExt.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleaned.length >= 2) {
        return cleaned.slice(0, 60);
      }
    }
  } catch {
    // Fall back to hostname
  }

  return hostname;
}
