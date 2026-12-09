/**
 * Zero-DOM canonical direct-URL detection shared across SearchBar and OmniSearch.
 */
import { sanitizeHttpUrl } from './urlSecurity.ts';

/**
 * File extensions that look like `foo.ts` / `App.tsx` / `vue.js` when typed bare
 * without scheme, port, or path — excluded from bare-domain direct URL detection.
 */
const NON_DOMAIN_FILE_EXTENSIONS = /*#__PURE__*/ new Set([
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'json',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'py',
  'rs',
  'cpp',
  'hpp',
  'java',
  'kt',
  'toml',
  'yaml',
  'yml',
  'sql',
  'md',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'pdf',
  'exe',
  'dll',
  'bat',
  'ps1',
]);

const LOCALHOST_RE = /^localhost(?::(\d{1,5}))?(?:[/?#].*)?$/i;
const IPV4_RE =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?::(\d{1,5}))?(?:[/?#].*)?$/;
const DOMAIN_WITH_OPTIONAL_PORT_PATH_RE =
  /^([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)(?::(\d{1,5}))?([/?#].*)?$/;

function isValidPort(portStr?: string): boolean {
  if (!portStr) return true;
  const n = Number(portStr);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

interface MinimalUrlLike {
  hostname: string;
}

type MinimalUrlCtor = new (input: string) => MinimalUrlLike;

function parseHost(safeUrl: string): string | null {
  const UrlCtor = (globalThis as unknown as { URL?: MinimalUrlCtor }).URL;
  if (typeof UrlCtor !== 'function') return null;
  try {
    return new UrlCtor(safeUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Detect whether raw user input is a valid direct URL, domain name, `localhost:port`, or `IP:Port`,
 * and return its sanitized `http(s)://...` URL (or `null` for regular search keywords).
 */
export function detectDirectUrl(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  // 1. Explicit http:// or https:// URL
  if (/^https?:\/\//i.test(trimmed)) {
    const safe = sanitizeHttpUrl(trimmed);
    if (!safe) return null;
    const host = parseHost(safe);
    if (host && (host === 'localhost' || host.includes('.') || host.startsWith('['))) {
      return safe;
    }
    return null;
  }

  // 2. localhost[:port][/path]
  const localhostMatch = LOCALHOST_RE.exec(trimmed);
  if (localhostMatch) {
    if (!isValidPort(localhostMatch[1])) return null;
    const safe = sanitizeHttpUrl(`http://${trimmed}`);
    return safe || null;
  }

  // 3. IPv4[:port][/path]
  const ipv4Match = IPV4_RE.exec(trimmed);
  if (ipv4Match) {
    if (!isValidPort(ipv4Match[1])) return null;
    const safe = sanitizeHttpUrl(`http://${trimmed}`);
    return safe || null;
  }

  // 4. Domain[:port][/path] (e.g. github.com, v2ex.com/t/123, dev.local:5173)
  const domainMatch = DOMAIN_WITH_OPTIONAL_PORT_PATH_RE.exec(trimmed);
  if (domainMatch) {
    const [, hostname, portStr, pathPart] = domainMatch;
    if (!isValidPort(portStr)) return null;

    const labels = hostname.toLowerCase().split('.');
    const tld = labels[labels.length - 1] ?? '';
    const isValidTld = /^[a-z]{2,18}$/.test(tld) || /^xn--[a-z0-9]{2,32}$/.test(tld);
    if (!isValidTld) return null;

    // Avoid false positives on bare filenames like `App.tsx` or `vue.js` when neither port nor path is given
    if (!portStr && !pathPart && NON_DOMAIN_FILE_EXTENSIONS.has(tld)) {
      return null;
    }

    const scheme = portStr && tld === 'local' ? 'http://' : 'https://';
    const safe = sanitizeHttpUrl(`${scheme}${trimmed}`);
    return safe || null;
  }

  return null;
}
