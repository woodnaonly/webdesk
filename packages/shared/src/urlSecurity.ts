/**
 * Zero-DOM URL, Favicon DataURI, Server Base URL & Loopback/IPv6 Host Security Helpers
 * shared across Web frontend and Chrome MV3 Extension contexts.
 *
 * Avoids referencing DOM-only globals (`window`, `document`) and accesses standard
 * WHATWG `URL` via `globalThis` so `packages/shared` compiles cleanly under pure ES2023 lib.
 */

export const MAX_FAVICON_URL_LENGTH = 4096 as const;

export const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|ico|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i;

export const IDB_ASSET_URL_RE = /^idb:\/\/(?:wp|icon)-[a-zA-Z0-9_-]{6,64}$/;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const ENCODED_DOT_RE = /%2e/i;

const IPV4_EXACT_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

const IPV4_LOOPBACK_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * WHATWG URL canonicalizes IPv4-mapped IPv6 loopback addresses (`[::ffff:127.0.0.0/104]`)
 * into `[::ffff:7fXX:YYYY]` hex form (e.g. `[::ffff:127.0.0.1]` -> `[::ffff:7f00:1]`).
 */
const IPV4_MAPPED_IPV6_LOOPBACK_RE = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/i;

const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

const NON_HTTP_DANGEROUS_SCHEME_RE =
  /^(?:javascript|data|vbscript|file|about|chrome|chrome-extension|moz-extension|edge|mailto|tel|blob):/i;

const ANY_EXPLICIT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

interface MinimalParsedUrl {
  protocol: string;
  hostname: string;
  port: string;
  origin: string;
  pathname: string;
  search: string;
  hash: string;
  href: string;
}

type MinimalUrlConstructor = new (input: string, base?: string) => MinimalParsedUrl;

function parseWhatwgUrl(rawInput: string): MinimalParsedUrl | null {
  const UrlCtor = (globalThis as unknown as { URL?: MinimalUrlConstructor }).URL;
  if (typeof UrlCtor !== 'function') return null;
  try {
    return new UrlCtor(rawInput);
  } catch {
    return null;
  }
}

/**
 * Canonicalize a bracketed (`[::01]`, `[::ffff:127.0.0.1]`) or unbracketed (`::1`, `2001:db8::1`)
 * IPv6 literal host using standard WHATWG `new URL(...)`.
 * Returns the canonical bracketed lowercase hostname (e.g. `"[::1]"` or `"[::ffff:7f00:1]"`)
 * or `null` when the input is not a valid IPv6 literal.
 */
function normalizeIpv6LiteralHostname(rawHostname: string): string | null {
  if (typeof rawHostname !== 'string') return null;
  const host = rawHostname.trim().toLowerCase();
  if (
    !host ||
    CONTROL_CHARS_RE.test(host) ||
    /\s/.test(host) ||
    host.includes('://') ||
    host.includes('/') ||
    host.includes('?') ||
    host.includes('#') ||
    host.includes('@')
  ) {
    return null;
  }

  let bracketed: string;
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1);
    if (!inner || inner.includes('[') || inner.includes(']') || !inner.includes(':')) {
      return null;
    }
    bracketed = host;
  } else {
    if (host.includes('[') || host.includes(']')) {
      return null;
    }
    const firstColon = host.indexOf(':');
    const lastColon = host.lastIndexOf(':');
    // Unbracketed IPv6 literal must contain at least 2 colons (avoiding `hostname:port`)
    if (firstColon === -1 || firstColon === lastColon) {
      return null;
    }
    bracketed = `[${host}]`;
  }

  const parsed = parseWhatwgUrl(`http://${bracketed}/`);
  if (!parsed?.hostname.startsWith('[') || !parsed.hostname.endsWith(']')) {
    return null;
  }
  return parsed.hostname;
}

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
  if (
    hasExplicitContext &&
    lower.length >= 2 &&
    RFC1123_LABEL_RE.test(lower) &&
    !/^\d+$/.test(lower)
  ) {
    return true;
  }

  return false;
}

/**
 * Check whether a URL string is an internal IndexedDB asset handle (`idb://wp-...` or `idb://icon-...`).
 */
export function isIdbAssetUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  return IDB_ASSET_URL_RE.test(rawUrl.trim());
}

/**
 * Detect whether a hostname (e.g. `new URL(u).hostname` like `"[::1]"` or raw `"::1"` / `"2001:db8::1"`)
 * is a valid IPv6 literal host using standard WHATWG `new URL(...)` validation.
 * Chromium MV3 Match Patterns do not support IPv6 literal origins.
 */
export function isIpv6LiteralHost(rawHostname: string): boolean {
  return normalizeIpv6LiteralHostname(rawHostname) !== null;
}

/**
 * Determine whether a hostname (as produced by `new URL(u).hostname` or raw host)
 * refers to the local loopback interface (`localhost`, `*.localhost`, `127.0.0.0/8`,
 * `[::1]` / `[::01]` / `[0:0:0:0:0:0:0:1]`, or IPv4-mapped loopback `[::ffff:127.0.0.0/104]`).
 */
export function isLoopbackHostname(rawHostname: string): boolean {
  if (typeof rawHostname !== 'string') return false;
  const host = rawHostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;

  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  if (IPV4_LOOPBACK_RE.test(host)) {
    return true;
  }

  const normalizedIpv6 = normalizeIpv6LiteralHostname(host);
  if (normalizedIpv6 !== null) {
    return normalizedIpv6 === '[::1]' || IPV4_MAPPED_IPV6_LOOPBACK_RE.test(normalizedIpv6);
  }

  return false;
}

/**
 * Check whether a server base URL uses plaintext `http://` targeting a non-loopback host
 * (e.g. LAN IPs `http://192.168.1.10:3000` or public domains `http://desk.example.com`),
 * which exposes JWT credentials and AI API keys in cleartext over the network.
 */
export function isNonLoopbackHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const parsed = parseWhatwgUrl(trimmed);
  if (parsed?.protocol !== 'http:') {
    return false;
  }
  return !isLoopbackHostname(parsed.hostname);
}

/**
 * Zero-DOM normalizer for WebDesk backend server base URLs.
 * - Requires valid `http://` or `https://` URL (returns `''` otherwise).
 * - Strips query string (`?...`), hash (`#...`), trailing slashes, and redundant trailing `/api/v1` or `/api` suffixes.
 * - Preserves reverse-proxy subpaths (e.g. `https://example.com/webdesk/api/v1/` -> `https://example.com/webdesk`).
 */
export function normalizeServerBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return '';

  const parsed = parseWhatwgUrl(trimmed);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return '';
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  while (/\/api(?:\/v1)?$/i.test(pathname)) {
    pathname = pathname.replace(/\/api(?:\/v1)?$/i, '').replace(/\/+$/, '');
  }

  return `${parsed.origin}${pathname}`;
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
  const parsed = parseWhatwgUrl(candidate);
  if (!parsed) {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const withoutScheme = hasExplicitHttpScheme ? trimmed.replace(/^https?:\/\//i, '') : trimmed;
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
  const parsed = parseWhatwgUrl(valid ?? rawUrl);
  if (parsed) {
    return parsed.hostname.replace(/^www\./i, '');
  }
  return rawUrl.trim();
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

  const parsed = parseWhatwgUrl(validUrl);
  if (!parsed) return '';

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
}

/**
 * Zero-DOM URL sanitizer shared across Web frontend and MV3 Extension contexts.
 * - Trims leading/trailing whitespace and rejects ASCII control characters.
 * - When `allowRelativeOrDataImage` is true, permits:
 *   1. `/uploads/...` relative paths (excluding `//`, `..`, `%2e`, and `\\`);
 *   2. Internal IndexedDB asset handles (`idb://wp-...` / `idb://icon-...`);
 *   3. Safe raster `data:image/(png|jpeg|jpg|gif|webp|ico|x-icon|vnd.microsoft.icon);base64,...`
 *      URIs (explicitly excluding `data:image/svg+xml` and `data:text/html`).
 * - Otherwise strictly requires `http:` or `https:` validated via WHATWG `new URL()`.
 * - Returns `''` for any unsafe or malformed input (e.g. `javascript:`, `vbscript:`, `chrome://`, `/api/...`).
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

    if (/^data:image\//i.test(trimmed)) {
      const compactDataUrl = trimmed.replace(/\s+/g, '');
      return SAFE_DATA_IMAGE_RE.test(compactDataUrl) ? compactDataUrl : '';
    }
  }

  const parsed = parseWhatwgUrl(trimmed);
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return trimmed;
  }
  return '';
}

/**
 * Zero-DOM sanitizer for bookmark/tab icon URLs (delegates to `sanitizeHttpUrl(raw, true)` with a `<= maxLength` cap).
 * - Blocks `data:image/svg+xml`, `data:text/html`, `javascript:`, `chrome://`, `/api/...`, and any string `> maxLength` chars.
 * - Allows `http(s)://`, `/uploads/...` (no traversal `..`, `%2e`, or `\\`), `idb://...`, and raster `data:image/(png|jpeg|jpg|gif|webp|ico);base64,...` within `maxLength` chars.
 */
export function sanitizeIconCandidateUrl(
  rawIcon: string | undefined | null,
  maxLength: number = MAX_FAVICON_URL_LENGTH,
): string {
  const safe = sanitizeHttpUrl(rawIcon, true);
  if (!safe || safe.length > maxLength) {
    return '';
  }
  return safe;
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
