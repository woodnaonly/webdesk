/**
 * Zero-DOM URL, Favicon DataURI & Loopback/IPv6 Host Security Helpers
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

const IPV4_LOOPBACK_RE =
  /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

interface MinimalParsedUrl {
  protocol: string;
  hostname: string;
  port: string;
  origin: string;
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
 * Check whether a URL string is an internal IndexedDB asset handle (`idb://wp-...` or `idb://icon-...`).
 */
export function isIdbAssetUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  return IDB_ASSET_URL_RE.test(rawUrl.trim());
}

/**
 * Detect whether a hostname (e.g. `new URL(u).hostname` like `"[::1]"` or raw `"::1"` / `"2001:db8::1"`)
 * is an IPv6 literal host. Chromium MV3 Match Patterns do not support IPv6 literal origins.
 */
export function isIpv6LiteralHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase();
  if (!host) return false;

  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1);
    return inner.length > 0 && inner.includes(':');
  }

  // Unbracketed IPv6 literal (must have >= 2 colons and no scheme delimiter `://`,
  // avoiding false positives on `hostname:port` strings).
  if (!host.includes('://') && host.includes(':')) {
    const firstColon = host.indexOf(':');
    const lastColon = host.lastIndexOf(':');
    return firstColon !== lastColon;
  }

  return false;
}

/**
 * Determine whether a hostname (as produced by `new URL(u).hostname` or raw host)
 * refers to the local loopback interface (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `::1`).
 */
export function isLoopbackHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  if (
    host === '[::1]' ||
    host === '::1' ||
    host === '[0:0:0:0:0:0:0:1]' ||
    host === '0:0:0:0:0:0:0:1'
  ) {
    return true;
  }
  if (IPV4_LOOPBACK_RE.test(host)) {
    return true;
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
  if (!parsed || parsed.protocol !== 'http:') {
    return false;
  }
  return !isLoopbackHostname(parsed.hostname);
}

/**
 * Zero-DOM sanitizer for bookmark/tab icon URLs (aligned with `sanitizeHttpUrl(raw, true)` + `<= 4096` cap).
 * - Blocks `data:image/svg+xml`, `data:text/html`, `javascript:`, `chrome://`, and any string `> maxLength` chars.
 * - Allows `http(s)://`, `/uploads/...`, `/api/...`, `idb://...`, and raster `data:image/(png|jpeg|jpg|gif|webp|ico);base64,...` within `maxLength` chars.
 */
export function sanitizeIconCandidateUrl(
  rawIcon: string | undefined | null,
  maxLength: number = MAX_FAVICON_URL_LENGTH,
): string {
  if (typeof rawIcon !== 'string') return '';
  const trimmed = rawIcon.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return '';

  if (/^data:/i.test(trimmed)) {
    if (!/^data:image\//i.test(trimmed)) return '';
    const compact = trimmed.replace(/\s+/g, '');
    if (compact.length > maxLength) return '';
    return SAFE_DATA_IMAGE_RE.test(compact) ? compact : '';
  }

  if (trimmed.length > maxLength) {
    return '';
  }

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

  const parsed = parseWhatwgUrl(trimmed);
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return trimmed;
  }
  return '';
}
