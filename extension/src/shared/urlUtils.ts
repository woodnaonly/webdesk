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
