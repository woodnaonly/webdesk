/**
 * Zero-DOM URL, Favicon & Server Transport Security Utilities for Chrome MV3 Extension.
 * Core palette, loopback/IPv6 detection, and data:image sanitizers are backed by `@webdesk/shared`.
 */
import {
  ICON_FALLBACK_COLORS,
  IDB_ASSET_URL_RE,
  MAX_FAVICON_URL_LENGTH,
  SAFE_DATA_IMAGE_RE,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  pickFallbackColor,
  sanitizeIconCandidateUrl,
} from '@webdesk/shared';

export {
  ICON_FALLBACK_COLORS,
  ICON_FALLBACK_COLORS as EXT_ICON_FALLBACK_COLORS,
  IDB_ASSET_URL_RE,
  MAX_FAVICON_URL_LENGTH,
  SAFE_DATA_IMAGE_RE,
  isIpv6LiteralHost,
  isLoopbackHostname,
  isNonLoopbackHttpUrl,
  pickFallbackColor,
  pickFallbackColor as pickExtFallbackColor,
  sanitizeIconCandidateUrl,
};

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const IPV4_EXACT_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

const NON_HTTP_DANGEROUS_SCHEME_RE =
  /^(?:javascript|data|vbscript|file|about|chrome|chrome-extension|moz-extension|edge|mailto|tel|blob):/i;

const ANY_EXPLICIT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function isPrivateOrLocalIpv4(hostname: string): boolean {
  if (!IPV4_EXACT_RE.test(hostname)) return false;
  const parts = hostname.split('.').map((n) => Number(n));
  const [a, b] = parts;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function isValidWebHostname(hostname: string, hasExplicitContext: boolean): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return false;

  // IPv6 literal in brackets: e.g. [::1], [2001:db8::1]
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return isIpv6LiteralHost(lower);
  }

  // Loopback (`localhost`, `*.localhost`, `127.x.x.x`)
  if (isLoopbackHostname(lower)) {
    return true;
  }

  // Standard IPv4 literal: e.g. 192.168.1.1
  if (IPV4_EXACT_RE.test(lower)) {
    return true;
  }

  // Multi-label domain name: e.g. github.com, nas.local, sub.domain.co.uk
  if (lower.includes('.')) {
    if (lower.startsWith('.') || lower.endsWith('.') || lower.includes('..')) {
      return false;
    }
    const labels = lower.split('.');
    if (labels.some((label) => !RFC1123_LABEL_RE.test(label))) {
      return false;
    }
    const tld = labels[labels.length - 1];
    // Require >= 2-char alphabetic or punycode TLD so partial input like `https://github.c` or `192.168` is rejected
    return /^[a-z]{2,}$/i.test(tld) || /^xn--[a-z0-9-]{2,}$/i.test(tld);
  }

  // Single-label LAN hostname (e.g. `http://nas:5000`, `http://intranet/wiki`, `nas:8080`):
  // Only accept when explicit scheme/port/path context exists and hostname has >= 2 chars,
  // preventing single-keystroke partial input like `h` or `https://g` from resolving to `https://h`.
  if (hasExplicitContext && lower.length >= 2 && RFC1123_LABEL_RE.test(lower) && !/^\d+$/.test(lower)) {
    return true;
  }

  return false;
}

/**
 * Validate and normalize a user-entered or tab bookmark URL using standard WHATWG `new URL(...)`.
 * Supports public domains, LAN hostnames (`http://nas:5000`), custom ports, and IPv6 (`http://[::1]:3000`),
 * while rejecting incomplete keystrokes (`h`, `https://`, `https://g`) and non-HTTP schemes.
 */
export function validateAndNormalizeWebUrl(rawInput: string): string | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if ('https://'.startsWith(lower) || 'http://'.startsWith(lower)) {
    return null;
  }
  if (NON_HTTP_DANGEROUS_SCHEME_RE.test(trimmed)) {
    return null;
  }

  const hasExplicitHttpScheme = /^https?:\/\//i.test(trimmed);
  if (!hasExplicitHttpScheme && ANY_EXPLICIT_SCHEME_RE.test(trimmed)) {
    return null;
  }

  const candidate = hasExplicitHttpScheme ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const withoutScheme = hasExplicitHttpScheme
    ? trimmed.replace(/^https?:\/\//i, '')
    : trimmed;
  const hasExplicitContext =
    hasExplicitHttpScheme || parsed.port.length > 0 || withoutScheme.includes('/');

  if (!isValidWebHostname(parsed.hostname, hasExplicitContext)) {
    return null;
  }

  return candidate;
}

/**
 * Extract clean display hostname (stripping leading `www.`) from a web URL.
 */
export function extractWebHostname(rawUrl: string): string {
  const valid = validateAndNormalizeWebUrl(rawUrl);
  try {
    const parsed = new URL(valid ?? rawUrl);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl.trim();
  }
}

/**
 * Derive a clean `/favicon.ico` URL only when `rawInput` parses to a valid, complete hostname.
 * - Returns `''` for partial typing (`'h'`, `'https://'`, `'https://g'`) so UI never locks onto `https://h/favicon.ico`.
 * - Upgrades portless public `http://example.com` fallback icons to `https://example.com/favicon.ico`,
 *   while preserving `http://` for loopback, private LAN IPs, and custom HTTP ports (e.g. `http://[::1]:3000/favicon.ico`).
 */
export function deriveFaviconFromUrl(rawInput: string): string {
  const validUrl = validateAndNormalizeWebUrl(rawInput);
  if (!validUrl) return '';

  try {
    const parsed = new URL(validUrl);
    if (
      parsed.protocol === 'http:' &&
      !parsed.port &&
      !isLoopbackHostname(parsed.hostname) &&
      !isPrivateOrLocalIpv4(parsed.hostname) &&
      parsed.hostname.includes('.')
    ) {
      return `https://${parsed.hostname}/favicon.ico`;
    }
    return `${parsed.origin}/favicon.ico`;
  } catch {
    return '';
  }
}

/**
 * Sanitize a tab `favIconUrl` or manually entered icon URL, automatically falling back
 * to the page's derived `/favicon.ico` when the candidate is unsafe (e.g. `data:image/svg+xml`)
 * or exceeds `MAX_FAVICON_URL_LENGTH` (4096 chars).
 */
export function sanitizeBookmarkFaviconUrl(
  rawIcon: string | undefined | null,
  pageUrl: string,
  maxLength: number = MAX_FAVICON_URL_LENGTH,
): string {
  const safeCandidate = sanitizeIconCandidateUrl(rawIcon, maxLength);
  if (safeCandidate) {
    return safeCandidate;
  }
  return deriveFaviconFromUrl(pageUrl);
}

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
): CustomFaviconValidationResult {
  const trimmed = rawIcon.trim();
  if (!trimmed) {
    return { ok: true, sanitized: '' };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `图标地址过长（最多支持 ${maxLength} 个字符）`,
    };
  }
  if (/^data:image\/svg\+xml/i.test(trimmed)) {
    return {
      ok: false,
      error: '出于安全限制，不支持 SVG Data URI，请改用 HTTPS 图片链接或 PNG/WebP',
    };
  }
  const sanitized = sanitizeIconCandidateUrl(trimmed, maxLength);
  if (!sanitized) {
    return {
      ok: false,
      error: '图标地址无效，请输入合法的 https://、http:// 图片链接或 PNG/JPEG/WebP Data URI',
    };
  }
  return { ok: true, sanitized };
}

const GENERIC_PATH_SEGMENTS_RE = /^(?:index|default|home|main)$/i;
const WEB_PAGE_EXT_RE = /\.(?:html?|php|aspx?|jsp|md|mdx|xml|json)$/i;
const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

      const cleaned = withoutExt
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length >= 2) {
        return cleaned.slice(0, 60);
      }
    }
  } catch {
    // Fall back to hostname
  }

  return hostname;
}
