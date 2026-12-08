import { escapeCssUrl, sanitizeHttpUrl } from './urlSafety.ts';

export const MAX_CUSTOM_CSS_LENGTH = 65_536;
export const CUSTOM_CSS_STYLE_ID = 'webdesk-custom-css';

// Illegal ASCII control characters except TAB (\u0009), LF (\u000A), and CR (\u000D)
const ILLEGAL_CSS_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Closing </style> tag breakout attempts (including whitespace/slash variations)
const STYLE_TAG_BREAKOUT_RE = /<\s*\/?\s*style\b[^>]*>|<\s*\/\s*style/gi;

// Legacy IE / Mozilla script execution vectors in CSS
const LEGACY_CSS_SCRIPT_RE = /(?:expression\s*\(|-moz-binding\s*:|behavior\s*:|javascript\s*:|vbscript\s*:)/gi;

// Match @import even when obfuscated with CSS hex escapes or inline spaces
const AT_IMPORT_RE =
  /@(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*i(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*m(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*p(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*o(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*r(?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\s])*t\b[^;{}]*(?:;|$)/gi;

// Match CSS url(...) tokens with double-quoted, single-quoted, or unquoted arguments
const CSS_URL_TOKEN_RE = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;

function truncateUtf8Safe(input: string, maxBytes: number): string {
  if (typeof TextEncoder === 'undefined') {
    return input.slice(0, maxBytes);
  }
  const encoder = new TextEncoder();
  if (encoder.encode(input).length <= maxBytes) {
    return input;
  }
  let low = 0;
  let high = Math.min(input.length, maxBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encoder.encode(input.slice(0, mid)).length <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // Avoid leaving a dangling high surrogate at the end
  if (low > 0) {
    const lastCode = input.charCodeAt(low - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      low -= 1;
    }
  }
  return input.slice(0, low);
}

/**
 * Sanitize user-supplied custom CSS to guarantee MV3 CSP safety and prevent:
 * 1. `<style>` tag breakout (`</style>`) & HTML comment breakouts
 * 2. Illegal control characters
 * 3. External `@import` exfiltration / stylesheet loading
 * 4. Unsafe `url(...)` references (validated through `sanitizeHttpUrl(..., true)`)
 * 5. Oversized payloads (capped at 64KB)
 */
export function sanitizeCustomCss(rawCss: string): string {
  if (typeof rawCss !== 'string') return '';

  let css = truncateUtf8Safe(rawCss, MAX_CUSTOM_CSS_LENGTH);
  css = css.replace(ILLEGAL_CSS_CONTROL_RE, '');
  if (!css.trim()) return '';

  // Strip comments first so comment-split tokens like `@im/**/port` or `u/**/rl(` cannot bypass filters
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // Strip any unclosed trailing block comment
  const unclosedIdx = css.indexOf('/*');
  if (unclosedIdx !== -1) {
    css = css.slice(0, unclosedIdx);
  }

  // Strip HTML tag breakouts & legacy script vectors
  css = css.replace(STYLE_TAG_BREAKOUT_RE, '');
  css = css.replace(/<!--|-->/g, '');
  css = css.replace(LEGACY_CSS_SCRIPT_RE, '/* blocked */');

  // Remove all @import rules (loop until stable in case of nested fragments)
  let prev = '';
  while (prev !== css) {
    prev = css;
    css = css.replace(AT_IMPORT_RE, '');
  }

  // Validate and escape every url(...) reference
  css = css.replace(
    CSS_URL_TOKEN_RE,
    (_fullMatch, dq?: string, sq?: string, bare?: string) => {
      const candidate = (dq ?? sq ?? bare ?? '').trim();
      if (!candidate) return 'none';
      const validated = sanitizeHttpUrl(candidate, true);
      if (!validated) {
        return 'none';
      }
      const escaped = escapeCssUrl(validated);
      return escaped ? `url("${escaped}")` : 'none';
    },
  );

  return truncateUtf8Safe(css.trim(), MAX_CUSTOM_CSS_LENGTH);
}

/**
 * Mount, update, or remove `<style id="webdesk-custom-css">` in `document.head`.
 */
export function applyCustomCssToDom(
  rawCss: string | undefined | null,
  enabled = true,
): string {
  if (typeof document === 'undefined') {
    return enabled && typeof rawCss === 'string' ? sanitizeCustomCss(rawCss) : '';
  }

  const sanitized = enabled && typeof rawCss === 'string' ? sanitizeCustomCss(rawCss) : '';
  const existing = document.getElementById(CUSTOM_CSS_STYLE_ID) as HTMLStyleElement | null;

  if (!sanitized) {
    if (existing) {
      existing.remove();
    }
    return '';
  }

  const styleEl = existing ?? document.createElement('style');
  if (!existing) {
    styleEl.id = CUSTOM_CSS_STYLE_ID;
    styleEl.setAttribute('data-webdesk-custom', 'true');
    document.head.appendChild(styleEl);
  }
  if (styleEl.textContent !== sanitized) {
    styleEl.textContent = sanitized;
  }
  return sanitized;
}
