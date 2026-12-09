import { API_BASE_PATH, UPLOADS_BASE_PATH } from '@webdesk/shared';
import { registerCssSafetyRuntime } from './cssSafetyBridge.ts';
import { escapeCssUrl, isIdbAssetUrl, sanitizeHttpUrl } from './urlSafety.ts';

export const MAX_CUSTOM_CSS_LENGTH = 65_536;
export const CUSTOM_CSS_STYLE_ID = 'webdesk-custom-css';

// Illegal ASCII control characters except TAB (\u0009), LF (\u000A), and CR (\u000D)
const ILLEGAL_CSS_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Closing </style> tag breakout attempts (including whitespace/slash variations)
const STYLE_TAG_BREAKOUT_RE = /<\s*\/?\s*style\b[^>]*>|<\s*\/\s*style/gi;

// Legacy IE / Mozilla script execution vectors in CSS
const LEGACY_CSS_SCRIPT_RE =
  /(?:expression\s*\(|-moz-binding\s*:|behavior\s*:|javascript\s*:|vbscript\s*:)/gi;

// Dangerous external/encoding CSS at-rules after escape normalization (handles semicolons inside quoted URLs)
const DANGEROUS_AT_RULE_RE =
  /@(?:import|charset|namespace)\b(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^;{}])*(?:;|\{[\s\S]*?\}|$)/gi;

// Safe selector punctuation escapes (e.g. Tailwind `.sm\:px-4`, `.w-1\/2`) that never participate in @import/url/image-set keywords
const SAFE_SELECTOR_PUNCT_ESCAPE_RE = /^[:./[\]%#!+~*]$/;

function isHexDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function isCssNewline(ch: string): boolean {
  return ch === '\n' || ch === '\r' || ch === '\f';
}

function isCssWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || isCssNewline(ch);
}

function codePointFromCssHex(hex: string): string {
  const cp = Number.parseInt(hex, 16);
  // CSS Syntax Level 3 §4.3.7: zero, surrogate, or above maximum code point -> U+FFFD
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '\uFFFD';
  }
  if (cp <= 0x1f || cp === 0x7f) {
    return '\uFFFD';
  }
  return String.fromCodePoint(cp);
}

/**
 * Decode CSS backslash escapes according to CSS Syntax Level 3 (§4.3.7):
 * - `\<newline>` line continuations are removed;
 * - `\XXXXXX` (1-6 hex digits) + optional single trailing whitespace (`\r\n` or `[ \t\r\n\f]`)
 *   decodes to the corresponding Unicode code point (or U+FFFD for 0 / surrogates / out-of-range);
 * - `\<char>` decodes to `<char>`;
 * - Trailing dangling `\` decodes to U+FFFD.
 */
export function decodeCssEscapes(input: string): string {
  if (typeof input !== 'string' || !input.includes('\\')) {
    return typeof input === 'string' ? input : '';
  }

  let out = '';
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }

    if (i + 1 >= len) {
      out += '\uFFFD';
      i += 1;
      continue;
    }

    const next = input[i + 1];
    if (isCssNewline(next)) {
      if (next === '\r' && input[i + 2] === '\n') {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }

    if (isHexDigit(next)) {
      let end = i + 2;
      while (end < len && end - (i + 1) < 6 && isHexDigit(input[end])) {
        end += 1;
      }
      const hex = input.slice(i + 1, end);
      if (end < len && isCssWhitespace(input[end])) {
        if (input[end] === '\r' && input[end + 1] === '\n') {
          end += 2;
        } else {
          end += 1;
        }
      }
      out += codePointFromCssHex(hex);
      i = end;
      continue;
    }

    out += next;
    i += 2;
  }

  return out;
}

function encodeSafeDoubleQuotedCssString(decoded: string): string {
  const safe = decoded
    .replace(ILLEGAL_CSS_CONTROL_RE, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\a ');
  return `"${safe}"`;
}

const API_PATH_ROOT = API_BASE_PATH.split('/')[1] ? `/${API_BASE_PATH.split('/')[1]}` : '/api';

function isApiEndpointPath(pathname: string): boolean {
  return pathname === API_PATH_ROOT || pathname.startsWith(`${API_PATH_ROOT}/`);
}

/**
 * Validate a URL referenced inside user Custom CSS (`url(...)` or `image-set(...)`).
 * To prevent third-party CSS data exfiltration (`url("https://evil.com/leak")`),
 * authenticated same-origin API CSRF/side-channel probing (`/api/...`), and XSS:
 * - Permits safe local relative `/uploads/...` paths;
 * - Permits inline raster `data:image/(png|jpeg|jpg|gif|webp|ico);base64,...` URIs;
 * - Permits internal `idb://` handles and same-origin `blob:` ObjectURLs;
 * - Permits `http(s)://` static asset URLs ONLY when their origin matches `window.location.origin`
 *   AND their path does NOT target `/api/...`;
 * - Blocks `/api/...`, all external third-party `http(s)://` URLs, `javascript:`, `vbscript:`, and `data:image/svg+xml`.
 */
export function sanitizeCustomCssUrl(rawCandidate: string): string {
  const decoded = decodeCssEscapes(rawCandidate).trim();
  if (!decoded) return '';

  const safeUrl = sanitizeHttpUrl(decoded, true);
  if (!safeUrl) return '';

  if (isApiEndpointPath(safeUrl)) {
    return '';
  }

  if (
    safeUrl.startsWith(`${UPLOADS_BASE_PATH}/`) ||
    isIdbAssetUrl(safeUrl) ||
    /^data:image\//i.test(safeUrl) ||
    safeUrl.startsWith('blob:')
  ) {
    return safeUrl;
  }

  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    try {
      const parsed = new URL(safeUrl);
      if (parsed.origin === window.location.origin && !isApiEndpointPath(parsed.pathname)) {
        return safeUrl;
      }
    } catch {
      return '';
    }
  }

  return '';
}

/**
 * Single-pass CSS lexical normalizer:
 * 1. Strips block comments `/* ... * /` (including unclosed trailing comments) outside strings;
 * 2. Decodes hex and character escapes inside strings, dropping any declaration with unclosed quotes;
 * 3. Decodes hex escapes (`\75\72\6c`) and identifier escapes (`\u\r\l`, `@\i\m\p\o\r\t`) outside strings
 *    while preserving benign Tailwind selector punctuation escapes (e.g. `.sm\:p-4`), and neutralizing
 *    suspicious delimiter escapes (`\(`, `\)`, `\"`, `\'`, `\<`, `\>`, `\;`, `\{`, `\}`).
 */
function normalizeCssLexicalTokens(css: string): string {
  let out = '';
  let i = 0;
  const len = css.length;

  const discardCurrentDeclaration = () => {
    // Rewind output back to the last `;`, `{`, or `}` boundary so the broken declaration is completely removed
    let cutIdx = out.length;
    while (cutIdx > 0) {
      const prev = out[cutIdx - 1];
      if (prev === ';' || prev === '{' || prev === '}') {
        break;
      }
      cutIdx -= 1;
    }
    out = out.slice(0, cutIdx);

    // Advance input cursor past the end of the broken declaration (`;` or before `}`)
    while (i < len) {
      const c = css[i];
      if (c === ';') {
        i += 1;
        break;
      }
      if (c === '}') {
        break;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = css[i];

    // 1. Block comments outside strings
    if (ch === '/' && css[i + 1] === '*') {
      const closeIdx = css.indexOf('*/', i + 2);
      if (closeIdx === -1) {
        // Unclosed trailing comment -> truncate
        break;
      }
      i = closeIdx + 2;
      continue;
    }

    // 2. Quoted CSS strings ("..." or '...')
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let decodedStr = '';
      let closed = false;

      while (i < len) {
        const sc = css[i];
        if (sc === quote) {
          closed = true;
          i += 1;
          break;
        }
        if (isCssNewline(sc)) {
          // Unescaped newline inside CSS string -> invalid unclosed string token
          closed = false;
          break;
        }
        if (sc === '\\') {
          if (i + 1 >= len) {
            closed = false;
            i += 1;
            break;
          }
          const next = css[i + 1];
          if (isCssNewline(next)) {
            i += next === '\r' && css[i + 2] === '\n' ? 3 : 2;
            continue;
          }
          if (isHexDigit(next)) {
            let end = i + 2;
            while (end < len && end - (i + 1) < 6 && isHexDigit(css[end])) {
              end += 1;
            }
            const hex = css.slice(i + 1, end);
            if (end < len && isCssWhitespace(css[end])) {
              end += css[end] === '\r' && css[end + 1] === '\n' ? 2 : 1;
            }
            decodedStr += codePointFromCssHex(hex);
            i = end;
            continue;
          }
          decodedStr += next;
          i += 2;
          continue;
        }
        decodedStr += sc;
        i += 1;
      }

      if (!closed) {
        discardCurrentDeclaration();
        continue;
      }

      out += encodeSafeDoubleQuotedCssString(decodedStr);
      continue;
    }

    // 3. Backslash escapes outside strings
    if (ch === '\\') {
      if (i + 1 >= len) {
        discardCurrentDeclaration();
        break;
      }
      const next = css[i + 1];
      if (isCssNewline(next)) {
        out += ' ';
        i += next === '\r' && css[i + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (isHexDigit(next)) {
        let end = i + 2;
        while (end < len && end - (i + 1) < 6 && isHexDigit(css[end])) {
          end += 1;
        }
        const hex = css.slice(i + 1, end);
        if (end < len && isCssWhitespace(css[end])) {
          end += css[end] === '\r' && css[end + 1] === '\n' ? 2 : 1;
        }
        const decodedChar = codePointFromCssHex(hex);
        if (decodedChar === '<' || decodedChar === '>' || decodedChar === '\uFFFD') {
          out += '\uFFFD';
        } else {
          out += decodedChar;
        }
        i = end;
        continue;
      }
      if (/[a-zA-Z0-9_@-]/.test(next) || next.charCodeAt(0) >= 0x80) {
        // Identifier / at-rule / non-ASCII char escape: emit plain char so \u\r\l -> url, @\i\m\p\o\r\t -> @import
        out += next;
        i += 2;
        continue;
      }
      if (SAFE_SELECTOR_PUNCT_ESCAPE_RE.test(next)) {
        out += `\\${next}`;
        i += 2;
        continue;
      }
      // Suspicious escaped syntax delimiter (e.g. \(, \), \", \', \\, \{, \}, \;) -> block declaration
      discardCurrentDeclaration();
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Find matching closing parenthesis `)` starting right after an opening `(`, respecting quoted strings.
 * Returns -1 if parentheses are unbalanced.
 */
function findMatchingClosingParen(css: string, contentStart: number): number {
  let depth = 1;
  let i = contentStart;
  const len = css.length;

  while (i < len) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (css[i] === '\\') {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Sanitize all `url(...)` function calls (quoted or unquoted, handling nested parens inside quotes
 * and unclosed `url(` tokens).
 */
function sanitizeAllCssUrlCalls(css: string): string {
  const urlStartRe = /\burl\s*\(/gi;
  let result = '';
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = urlStartRe.exec(css)) !== null) {
    const startIdx = match.index;
    if (startIdx < cursor) continue;

    // Avoid matching `-url(` inside a custom identifier like `--my-url(...)`
    if (startIdx > 0 && /[a-zA-Z0-9_-]/.test(css[startIdx - 1])) {
      continue;
    }

    result += css.slice(cursor, startIdx);
    const bodyStart = startIdx + match[0].length;
    const closeIdx = findMatchingClosingParen(css, bodyStart);

    if (closeIdx === -1) {
      // Unclosed url( -> replace until end of declaration with `none`
      result += 'none';
      let skip = bodyStart;
      while (skip < css.length && css[skip] !== ';' && css[skip] !== '}') {
        skip += 1;
      }
      cursor = skip;
      urlStartRe.lastIndex = cursor;
      continue;
    }

    const rawArg = css.slice(bodyStart, closeIdx).trim();
    let candidate = rawArg;
    if (
      (candidate.startsWith('"') && candidate.endsWith('"') && candidate.length >= 2) ||
      (candidate.startsWith("'") && candidate.endsWith("'") && candidate.length >= 2)
    ) {
      candidate = candidate.slice(1, -1);
    } else if (/["'()]/.test(candidate)) {
      // Malformed unquoted url(...) containing stray quotes or parens -> block
      candidate = '';
    }

    const validated = candidate ? sanitizeCustomCssUrl(candidate) : '';
    const escaped = validated ? escapeCssUrl(validated) : '';
    result += escaped ? `url("${escaped}")` : 'none';

    cursor = closeIdx + 1;
    urlStartRe.lastIndex = cursor;
  }

  result += css.slice(cursor);
  return result;
}

/**
 * Sanitize all `image-set(...)` and `-webkit-image-set(...)` calls, validating both
 * `url(...)` entries AND bare string URL entries (`image-set("https://evil.com/x" 1x)`).
 * If any image candidate inside `image-set(...)` fails the safe URL whitelist (or is malformed),
 * the entire `image-set(...)` expression is safely replaced with `none`.
 */
function sanitizeAllCssImageSets(css: string): string {
  const imageSetRe = /(?:-webkit-|-moz-|-o-|-ms-)?image-set\s*\(/gi;
  let result = '';
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = imageSetRe.exec(css)) !== null) {
    const startIdx = match.index;
    if (startIdx < cursor) continue;

    if (startIdx > 0 && /[a-zA-Z0-9_]/.test(css[startIdx - 1])) {
      continue;
    }

    result += css.slice(cursor, startIdx);
    const fnPrefix = match[0];
    const bodyStart = startIdx + fnPrefix.length;
    const closeIdx = findMatchingClosingParen(css, bodyStart);

    if (closeIdx === -1) {
      result += 'none';
      let skip = bodyStart;
      while (skip < css.length && css[skip] !== ';' && css[skip] !== '}') {
        skip += 1;
      }
      cursor = skip;
      imageSetRe.lastIndex = cursor;
      continue;
    }

    const body = css.slice(bodyStart, closeIdx);
    const sanitizedBody = sanitizeSingleImageSetBody(body);
    result += sanitizedBody !== null ? `${fnPrefix}${sanitizedBody})` : 'none';

    cursor = closeIdx + 1;
    imageSetRe.lastIndex = cursor;
  }

  result += css.slice(cursor);
  return result;
}

function sanitizeSingleImageSetBody(body: string): string | null {
  if (!body.trim()) return null;

  let out = '';
  let i = 0;
  let hasValidImage = false;
  const len = body.length;

  while (i < len) {
    const rest = body.slice(i);

    // 1. Keep `type("image/webp")` MIME descriptors intact (not URLs)
    const typeMatch = /^type\s*\(\s*(?:"([^"]*)"|'([^']*)')\s*\)/i.exec(rest);
    if (typeMatch && (i === 0 || !/[a-zA-Z0-9_-]/.test(body[i - 1]))) {
      const mime = (typeMatch[1] ?? typeMatch[2] ?? '').trim();
      if (!/^image\/[a-z0-9.+-]+$/i.test(mime)) {
        return null;
      }
      out += `type("${mime}")`;
      i += typeMatch[0].length;
      continue;
    }

    // 2. Explicit `url(...)` inside `image-set(...)`
    const urlMatch = /^url\s*\(/i.exec(rest);
    if (urlMatch && (i === 0 || !/[a-zA-Z0-9_-]/.test(body[i - 1]))) {
      const argStart = i + urlMatch[0].length;
      const argClose = findMatchingClosingParen(body, argStart);
      if (argClose === -1) return null;

      let rawArg = body.slice(argStart, argClose).trim();
      if (
        (rawArg.startsWith('"') && rawArg.endsWith('"') && rawArg.length >= 2) ||
        (rawArg.startsWith("'") && rawArg.endsWith("'") && rawArg.length >= 2)
      ) {
        rawArg = rawArg.slice(1, -1);
      } else if (/["'()]/.test(rawArg)) {
        return null;
      }

      const validated = sanitizeCustomCssUrl(rawArg);
      const escaped = validated ? escapeCssUrl(validated) : '';
      if (!escaped) return null;

      hasValidImage = true;
      out += `url("${escaped}")`;
      i = argClose + 1;
      continue;
    }

    // 3. Bare string URL inside `image-set("..." 1x)`
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = i + 1;
      let rawUrl = '';
      let closed = false;
      while (end < len) {
        if (body[end] === '\\') {
          if (end + 1 >= len) return null;
          rawUrl += body[end] + body[end + 1];
          end += 2;
          continue;
        }
        if (body[end] === quote) {
          closed = true;
          end += 1;
          break;
        }
        rawUrl += body[end];
        end += 1;
      }
      if (!closed) return null;

      const validated = sanitizeCustomCssUrl(rawUrl);
      const escaped = validated ? escapeCssUrl(validated) : '';
      if (!escaped) return null;

      hasValidImage = true;
      out += `url("${escaped}")`;
      i = end;
      continue;
    }

    out += ch;
    i += 1;
  }

  return hasValidImage ? out : null;
}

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
 * 2. Illegal control characters & unclosed string quotes
 * 3. CSS Syntax Level 3 hex/backslash escape bypasses (`\75\72\6c(...)`, `@\69mport`)
 * 4. External `@import` / `@charset` / `@namespace` & legacy `expression(` / `-moz-binding`
 * 5. Unsafe `url(...)` AND bare-string `image-set(...)` / `-webkit-image-set(...)` exfiltration
 * 6. Oversized payloads (capped at 64KB)
 */
export function sanitizeCustomCss(rawCss: string): string {
  if (typeof rawCss !== 'string') return '';

  let css = truncateUtf8Safe(rawCss, MAX_CUSTOM_CSS_LENGTH);
  css = css.replace(ILLEGAL_CSS_CONTROL_RE, '');
  if (!css.trim()) return '';

  // Pre-strip raw HTML tag breakouts before lexical scan
  css = css.replace(STYLE_TAG_BREAKOUT_RE, '');
  css = css.replace(/<!--|-->/g, '');

  // Strip comments, decode CSS hex & identifier backslash escapes, and drop unclosed-quote declarations
  css = normalizeCssLexicalTokens(css);
  if (!css.trim()) return '';

  // Strip post-decode HTML breakouts & legacy script/binding vectors
  css = css.replace(STYLE_TAG_BREAKOUT_RE, '');
  css = css.replace(/<!--|-->/g, '');
  css = css.replace(LEGACY_CSS_SCRIPT_RE, '/* blocked */');

  // Remove all @import / @charset / @namespace rules (loop until stable in case of nested fragments)
  let prev = '';
  while (prev !== css) {
    prev = css;
    css = css.replace(DANGEROUS_AT_RULE_RE, '');
  }

  // Validate image-set(...) / -webkit-image-set(...) (both bare string URLs and nested url(...)) first
  css = sanitizeAllCssImageSets(css);

  // Validate and escape every remaining standalone url(...) reference
  css = sanitizeAllCssUrlCalls(css);

  // Final pass to block any legacy vectors exposed after rewriting
  css = css.replace(LEGACY_CSS_SCRIPT_RE, '/* blocked */');

  return truncateUtf8Safe(css.trim(), MAX_CUSTOM_CSS_LENGTH);
}

/**
 * Mount, update, or remove `<style id="webdesk-custom-css">` in `document.head`.
 */
export function applyCustomCssToDom(rawCss: string | undefined | null, enabled = true): string {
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

registerCssSafetyRuntime({
  sanitizeCustomCss,
  applyCustomCssToDom,
});
