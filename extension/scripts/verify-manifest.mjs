#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformManifestForFirefox } from './build-firefox.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExtensionDir = path.resolve(scriptDir, '..');
const defaultRepoRootDir = path.resolve(defaultExtensionDir, '..');

const MANIFEST_NUMERIC_VERSION_RE = /^\d+(?:\.\d+){0,3}$/;
const PKG_SEMVER_RE = /^(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const MAX_CHROME_VERSION_SEGMENT = 65535;
const FIREFOX_MIN_MAJOR_VERSION = 140;
const FIREFOX_GECKO_ID_RE =
  /^(?:\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}|[a-zA-Z0-9-._]+@[a-zA-Z0-9-._]+)$/;

export const ALLOWED_STYLE_SRC_ORIGINS = Object.freeze([
  'https://fonts.googleapis.com',
  'https://fonts.bunny.net',
  'https://fonts.loli.net',
  'https://fonts.font.im',
  'https://use.typekit.net',
  'https://fontsapi.zeoseven.com',
  'https://cdn.jsdelivr.net',
  'https://fastly.jsdelivr.net',
  'https://unpkg.com',
]);

const ALLOWED_STYLE_SRC_ORIGIN_SET = new Set(ALLOWED_STYLE_SRC_ORIGINS);

export const VALID_FIREFOX_DATA_COLLECTION_PERMISSIONS = new Set([
  'none',
  'authenticationInfo',
  'bookmarksInfo',
  'browsingActivity',
  'financialAndPaymentInfo',
  'healthInfo',
  'locationInfo',
  'personalCommunications',
  'personallyIdentifyingInfo',
  'searchTerms',
  'technicalAndInteraction',
  'websiteActivity',
  'websiteContent',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'instanceof',
  'of',
  'else',
  'do',
]);

function isIdentStart(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  if (!ch) return false;
  if (isIdentStart(ch)) return true;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function findRegexEndOnLine(source, startIdx) {
  const len = source.length;
  let j = startIdx + 1;
  if (j >= len) return -1;
  const first = source[j];
  if (first === '/' || first === '*' || first === '\n' || first === '\r') {
    return -1;
  }
  let inCharClass = false;
  while (j < len) {
    const c = source[j];
    if (c === '\n' || c === '\r') return -1;
    if (c === '\\') {
      if (j + 1 >= len || source[j + 1] === '\n' || source[j + 1] === '\r') {
        return -1;
      }
      j += 2;
      continue;
    }
    if (c === '[') {
      inCharClass = true;
      j += 1;
      continue;
    }
    if (c === ']' && inCharClass) {
      inCharClass = false;
      j += 1;
      continue;
    }
    if (c === '/' && !inCharClass) {
      return j;
    }
    j += 1;
  }
  return -1;
}

function skipWhitespaceAndComments(source, idx) {
  const len = source.length;
  let i = idx;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = i < len ? i + 2 : len;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Inspect the argument list of a dynamic `import(...)` starting right after `(`.
 * Accepts ONLY a single constant local string literal (e.g. `import("./App-abc.js")`);
 * rejects expressions, variables, template interpolations, and remote URLs (`http(s):`, `//`, `data:`).
 */
function inspectDynamicImportCall(source, openParenIdx) {
  const len = source.length;
  const argStart = skipWhitespaceAndComments(source, openParenIdx + 1);
  if (argStart >= len) {
    return { ok: false, reason: 'non-constant' };
  }

  const quote = source[argStart];
  if (quote !== '"' && quote !== "'" && quote !== '`') {
    return { ok: false, reason: 'non-constant' };
  }

  let i = argStart + 1;
  let literalValue = '';
  while (i < len) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < len) {
      literalValue += source[i + 1];
      i += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && source[i + 1] === '{') {
      return { ok: false, reason: 'non-constant' };
    }
    if (ch === quote) {
      break;
    }
    if ((quote === '"' || quote === "'") && (ch === '\n' || ch === '\r')) {
      return { ok: false, reason: 'non-constant' };
    }
    literalValue += ch;
    i += 1;
  }

  if (i >= len || source[i] !== quote) {
    return { ok: false, reason: 'non-constant' };
  }

  const afterString = skipWhitespaceAndComments(source, i + 1);
  if (source[afterString] !== ')') {
    return { ok: false, reason: 'non-constant' };
  }

  const trimmedVal = literalValue.trim();
  if (/^(?:https?:|data:|javascript:|blob:|\/\/)/i.test(trimmedVal)) {
    return { ok: false, reason: 'remote-url', value: trimmedVal };
  }

  return { ok: true, value: trimmedVal };
}

/**
 * Static MV3 remotely-hosted-code audit for built `dist/assets/*.js` / `dist-firefox/assets/*.js`
 * chunks. Properly skips comments, string literals, and regex literals so minified bundles do not
 * trigger false positives, while blocking:
 * - non-constant dynamic `import(...)` expressions (and any remote URL dynamic `import(...)`)
 * - `eval(` (including global `window.eval(` / `self.eval(` / `globalThis.eval(`)
 * - `new Function(`
 */
export function scanDistAssetJsForRemoteCode(source, relPath) {
  const errors = [];
  const len = source.length;
  const stack = [
    {
      type: 'js',
      braceDepth: 0,
      prevTokenAllowsRegex: true,
      prevCharWasDot: false,
      prevWord: '',
      prevPrevCharWasDot: false,
    },
  ];

  let foundEval = false;
  let foundNewFunction = false;
  let foundNonConstImport = false;
  const remoteImportUrls = new Set();

  let i = 0;
  while (i < len) {
    const frame = stack[stack.length - 1];
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    if (frame.type === 'template') {
      if (ch === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        i += 2;
        stack.push({
          type: 'js',
          braceDepth: 0,
          prevTokenAllowsRegex: true,
          prevCharWasDot: false,
          prevWord: '',
          prevPrevCharWasDot: false,
        });
        continue;
      }
      if (ch === '`') {
        i += 1;
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.type === 'js') {
          parent.prevTokenAllowsRegex = false;
          parent.prevCharWasDot = false;
          parent.prevWord = '';
        }
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = i < len ? i + 2 : len;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i < len && source[i] === quote) i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (ch === '`') {
      i += 1;
      stack.push({ type: 'template' });
      continue;
    }

    if (ch === '/') {
      if (frame.prevTokenAllowsRegex) {
        const regexEnd = findRegexEndOnLine(source, i);
        if (regexEnd !== -1) {
          i = regexEnd + 1;
          while (i < len && isIdentPart(source[i])) i += 1;
          frame.prevTokenAllowsRegex = false;
          frame.prevCharWasDot = false;
          frame.prevWord = '';
          continue;
        }
      }
      i += 1;
      frame.prevTokenAllowsRegex = true;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (ch === '{') {
      frame.braceDepth += 1;
      i += 1;
      frame.prevTokenAllowsRegex = true;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (ch === '}') {
      if (frame.braceDepth > 0) {
        frame.braceDepth -= 1;
        i += 1;
        frame.prevTokenAllowsRegex = false;
        frame.prevCharWasDot = false;
        frame.prevWord = '';
        continue;
      }
      if (stack.length > 1) {
        i += 1;
        stack.pop();
        continue;
      }
      i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < len && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      const afterIdx = skipWhitespaceAndComments(source, i);
      const nextNonWs = source[afterIdx];

      if (word === 'import' && !frame.prevCharWasDot && nextNonWs === '(') {
        const check = inspectDynamicImportCall(source, afterIdx);
        if (!check.ok) {
          if (check.reason === 'remote-url' && check.value) {
            remoteImportUrls.add(check.value);
          } else {
            foundNonConstImport = true;
          }
        }
      } else if (word === 'eval' && nextNonWs === '(') {
        const isGlobalObjEval =
          frame.prevCharWasDot &&
          !frame.prevPrevCharWasDot &&
          (frame.prevWord === 'window' ||
            frame.prevWord === 'globalThis' ||
            frame.prevWord === 'self');
        if (!frame.prevCharWasDot || isGlobalObjEval) {
          foundEval = true;
        }
      } else if (
        word === 'Function' &&
        !frame.prevCharWasDot &&
        frame.prevWord === 'new' &&
        nextNonWs === '('
      ) {
        foundNewFunction = true;
      }

      frame.prevTokenAllowsRegex = !frame.prevCharWasDot && REGEX_PRECEDING_KEYWORDS.has(word);
      frame.prevPrevCharWasDot = frame.prevCharWasDot;
      frame.prevCharWasDot = false;
      frame.prevWord = word;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      i += 2;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (ch === ')' || ch === ']') {
      i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      frame.prevWord = '';
      continue;
    }

    if (ch === '.') {
      i += 1;
      frame.prevTokenAllowsRegex = true;
      frame.prevCharWasDot = true;
      continue;
    }

    i += 1;
    frame.prevTokenAllowsRegex = true;
    frame.prevCharWasDot = false;
    frame.prevWord = '';
  }

  if (foundNonConstImport) {
    errors.push(
      `Built asset "${relPath}" contains disallowed non-constant dynamic import(...) expression`,
    );
  }
  for (const remoteUrl of remoteImportUrls) {
    errors.push(
      `Built asset "${relPath}" contains disallowed remote dynamic import("${remoteUrl}")`,
    );
  }
  if (foundEval) {
    errors.push(`Built asset "${relPath}" contains forbidden eval( invocation`);
  }
  if (foundNewFunction) {
    errors.push(`Built asset "${relPath}" contains forbidden new Function( invocation`);
  }

  return errors;
}

/**
 * Extract canonical `DEFAULT_OFFICIAL_SERVER_URL` from `packages/shared/src/constants.ts`
 * (falling back to `packages/shared/src/index.ts`).
 */
export function readDefaultOfficialServerUrl(repoRootDir = defaultRepoRootDir) {
  const candidates = [
    path.join(repoRootDir, 'packages', 'shared', 'src', 'constants.ts'),
    path.join(repoRootDir, 'packages', 'shared', 'src', 'index.ts'),
  ];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    const match = text.match(
      /\bexport\s+const\s+DEFAULT_OFFICIAL_SERVER_URL\s*=\s*['"]([^'"]+)['"]/,
    );
    if (match?.[1]) {
      return match[1].trim().replace(/\/+$/, '');
    }
  }
  return null;
}

/**
 * Validate Chrome MV3 `manifest.version` (strictly 1-4 dot-separated integers 0..65535)
 * and optional `manifest.version_name` against `extension/package.json` `version`.
 */
export function verifyManifestVersionSync(manifest, rawPkgVersion) {
  const errors = [];
  const manifestVersion = typeof manifest?.version === 'string' ? manifest.version.trim() : '';
  const manifestVersionName =
    typeof manifest?.version_name === 'string' ? manifest.version_name.trim() : undefined;
  const pkgVersion = typeof rawPkgVersion === 'string' ? rawPkgVersion.trim() : '';

  if (!manifestVersion || !MANIFEST_NUMERIC_VERSION_RE.test(manifestVersion)) {
    errors.push(
      `Invalid MV3 manifest.version ${JSON.stringify(manifest?.version)}: expected 1-4 dot-separated integers (e.g. "1.0.0")`,
    );
  } else {
    const segments = manifestVersion.split('.').map((part) => Number.parseInt(part, 10));
    if (
      segments.some((seg) => !Number.isInteger(seg) || seg < 0 || seg > MAX_CHROME_VERSION_SEGMENT)
    ) {
      errors.push(
        `Invalid MV3 manifest.version "${manifestVersion}": each numeric segment must be 0..${MAX_CHROME_VERSION_SEGMENT}`,
      );
    }
  }

  const pkgMatch = pkgVersion.match(PKG_SEMVER_RE);
  if (!pkgMatch) {
    errors.push(`Invalid extension/package.json version: ${JSON.stringify(rawPkgVersion)}`);
    return errors;
  }

  const pkgCore = pkgMatch[1];
  const pkgPrerelease = pkgMatch[2] ?? '';

  if (manifestVersion && manifestVersion !== pkgCore) {
    errors.push(
      `Version mismatch: manifest.json version (${manifestVersion}) !== extension/package.json numeric core (${pkgCore} from ${pkgVersion})`,
    );
  }

  if (pkgPrerelease) {
    if (manifestVersionName !== pkgVersion) {
      errors.push(
        `Prerelease version mismatch: extension/package.json is "${pkgVersion}", so manifest.json must set version="${pkgCore}" and version_name="${pkgVersion}" (got version_name=${JSON.stringify(manifest?.version_name)})`,
      );
    }
  } else if (manifestVersionName !== undefined && manifestVersionName !== pkgVersion) {
    errors.push(
      `Stable release version_name mismatch: extension/package.json is "${pkgVersion}", so manifest.json version_name must be omitted or "${pkgVersion}" (got ${JSON.stringify(manifest?.version_name)})`,
    );
  }

  return errors;
}

function canonicalizeJson(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeJson(value[key]);
    }
    return sorted;
  }
  return value;
}

function collectManifestI18nKeys(value, out = new Set()) {
  if (typeof value === 'string') {
    const MSG_RE = /__MSG_([A-Za-z0-9_@]+)__/g;
    let match;
    while ((match = MSG_RE.exec(value)) !== null) {
      const key = match[1];
      if (!key.startsWith('@@')) {
        out.add(key);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectManifestI18nKeys(item, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const val of Object.values(value)) {
      collectManifestI18nKeys(val, out);
    }
  }
  return out;
}

/**
 * Scan an HTML document for MV3-forbidden inline `<script>` blocks and external
 * `http://`, `https://`, or protocol-relative `//` `<script src="...">` references.
 */
export function scanHtmlForForbiddenScripts(html, label) {
  const errors = [];
  const localScriptSrcs = [];

  const SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

  let match;
  while ((match = SCRIPT_BLOCK_RE.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const body = (match[2] ?? '').trim();
    const srcMatch = attrs.match(SRC_ATTR_RE);
    const srcVal = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim();

    if (!srcVal) {
      errors.push(`${label} contains a forbidden inline <script> tag (missing src attribute)`);
      continue;
    }

    if (/^(?:https?:)?\/\//i.test(srcVal)) {
      errors.push(`${label} contains a forbidden external <script src="${srcVal}"> reference`);
      continue;
    }

    if (body.length > 0) {
      errors.push(
        `${label} contains forbidden inline script content inside <script src="${srcVal}">`,
      );
    }

    localScriptSrcs.push(srcVal);
  }

  return { errors, localScriptSrcs };
}

/**
 * Scan an HTML document for inline event handler attributes (`on*=`, e.g. `onclick=`, `onload=`).
 */
export function scanHtmlForInlineEventHandlers(html, label) {
  const errors = [];
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const TAG_RE = /<([a-zA-Z][\w:-]*)(\s[^>]*?)?>/g;
  const INLINE_EVENT_ATTR_RE = /(?:^|\s)(on[a-z]+)\s*=/gi;

  let tagMatch;
  while ((tagMatch = TAG_RE.exec(cleaned)) !== null) {
    const tagName = tagMatch[1];
    const attrs = tagMatch[2] ?? '';
    if (!attrs) continue;

    INLINE_EVENT_ATTR_RE.lastIndex = 0;
    let attrMatch;
    while ((attrMatch = INLINE_EVENT_ATTR_RE.exec(attrs)) !== null) {
      errors.push(
        `${label} contains forbidden inline event handler attribute "${attrMatch[1]}" on <${tagName}>`,
      );
    }
  }

  return errors;
}

/**
 * Scan `<link rel="stylesheet|modulepreload|icon" href="...">` tags in dist HTML.
 */
export function scanHtmlForLinkAssets(html, label) {
  const errors = [];
  const localLinkHrefs = [];
  const CHECKED_RELS = new Set(['stylesheet', 'modulepreload', 'icon']);

  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  const LINK_TAG_RE = /<link\b([^>]*?)>/gi;
  const REL_ATTR_RE = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
  const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

  let match;
  while ((match = LINK_TAG_RE.exec(cleaned)) !== null) {
    const attrs = match[1] ?? '';
    const relMatch = attrs.match(REL_ATTR_RE);
    const relRaw = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? '').trim().toLowerCase();
    if (!relRaw) continue;

    const relTokens = relRaw.split(/\s+/).filter(Boolean);
    const matchedRel = relTokens.find((token) => CHECKED_RELS.has(token));
    if (!matchedRel) continue;

    const hrefMatch = attrs.match(HREF_ATTR_RE);
    const hrefVal = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim();
    if (!hrefVal) {
      errors.push(`${label} contains <link rel="${relRaw}"> without a valid href attribute`);
      continue;
    }

    if (/^(?:https?:)?\/\//i.test(hrefVal)) {
      errors.push(
        `${label} contains a forbidden external <link rel="${relRaw}" href="${hrefVal}"> reference`,
      );
      continue;
    }

    if (matchedRel === 'icon' && /^data:/i.test(hrefVal)) {
      continue;
    }

    localLinkHrefs.push({ rel: relRaw, href: hrefVal });
  }

  return { errors, localLinkHrefs };
}

function collectFilesByExt(dir, extRe, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesByExt(fullPath, extRe, acc);
    } else if (entry.isFile() && extRe.test(entry.name)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function validateFirefoxDataCollectionPermissions(gecko, errors) {
  const dcp = gecko.data_collection_permissions;
  if (!dcp || typeof dcp !== 'object' || Array.isArray(dcp)) {
    errors.push(
      'Firefox MV3 manifest must declare browser_specific_settings.gecko.data_collection_permissions object',
    );
    return;
  }

  if (!Array.isArray(dcp.required) || dcp.required.length === 0) {
    errors.push(
      'browser_specific_settings.gecko.data_collection_permissions.required must be a non-empty string array (e.g. ["none"])',
    );
  } else {
    for (const item of dcp.required) {
      if (typeof item !== 'string' || !VALID_FIREFOX_DATA_COLLECTION_PERMISSIONS.has(item)) {
        errors.push(
          `Invalid browser_specific_settings.gecko.data_collection_permissions.required entry ${JSON.stringify(item)}`,
        );
      }
    }
    if (dcp.required.includes('none') && dcp.required.length > 1) {
      errors.push(
        'browser_specific_settings.gecko.data_collection_permissions.required cannot combine "none" with other permission types',
      );
    }
  }

  if (dcp.optional !== undefined) {
    if (!Array.isArray(dcp.optional)) {
      errors.push(
        'browser_specific_settings.gecko.data_collection_permissions.optional must be a string array when declared',
      );
    } else {
      for (const item of dcp.optional) {
        if (
          typeof item !== 'string' ||
          item === 'none' ||
          !VALID_FIREFOX_DATA_COLLECTION_PERMISSIONS.has(item)
        ) {
          errors.push(
            `Invalid browser_specific_settings.gecko.data_collection_permissions.optional entry ${JSON.stringify(item)}`,
          );
        }
      }
    }
  }
}

export function verifyExtensionManifest(options = {}) {
  const target = options.target ?? 'chrome';
  if (target !== 'chrome' && target !== 'firefox') {
    return {
      ok: false,
      errors: [
        `Unsupported audit target ${JSON.stringify(target)}: expected "chrome" or "firefox"`,
      ],
      targetManifestPath: '',
      manifest: null,
      verifiedDistFilesCount: 0,
    };
  }

  const extensionDir = options.extensionDir ?? defaultExtensionDir;
  const repoRootDir = options.repoRootDir ?? path.resolve(extensionDir, '..');
  const defaultDistSubdir = target === 'firefox' ? 'dist-firefox' : 'dist';
  const distDir = options.distDir ?? path.join(extensionDir, defaultDistSubdir);
  const distLabel = path.basename(distDir);
  const verifyDist = Boolean(options.verifyDist);

  const distManifestPath = path.join(distDir, 'manifest.json');
  const publicManifestPath = path.join(extensionDir, 'public', 'manifest.json');
  const pkgPath = path.join(extensionDir, 'package.json');
  const targetManifestPath =
    verifyDist || target === 'firefox' ? distManifestPath : publicManifestPath;

  const errors = [];

  if (verifyDist && !fs.existsSync(distManifestPath)) {
    return {
      ok: false,
      errors: [`--verify-dist requires built manifest at ${distManifestPath}`],
      targetManifestPath,
      manifest: null,
      verifiedDistFilesCount: 0,
    };
  }

  if (!fs.existsSync(targetManifestPath)) {
    return {
      ok: false,
      errors: [`Manifest file not found at ${targetManifestPath}`],
      targetManifestPath,
      manifest: null,
      verifiedDistFilesCount: 0,
    };
  }

  if (!fs.existsSync(pkgPath)) {
    return {
      ok: false,
      errors: [`extension/package.json not found at ${pkgPath}`],
      targetManifestPath,
      manifest: null,
      verifiedDistFilesCount: 0,
    };
  }

  const manifest = JSON.parse(fs.readFileSync(targetManifestPath, 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  // 0. When verifying dist, assert public/manifest.json and built manifest.json parity
  if (verifyDist && fs.existsSync(publicManifestPath)) {
    const publicManifest = JSON.parse(fs.readFileSync(publicManifestPath, 'utf8'));
    const expectedManifest =
      target === 'firefox'
        ? transformManifestForFirefox(publicManifest, {
            geckoId:
              typeof manifest.browser_specific_settings?.gecko?.id === 'string'
                ? manifest.browser_specific_settings.gecko.id
                : undefined,
            strictMinVersion:
              typeof manifest.browser_specific_settings?.gecko?.strict_min_version === 'string'
                ? manifest.browser_specific_settings.gecko.strict_min_version
                : undefined,
          })
        : publicManifest;
    if (
      JSON.stringify(canonicalizeJson(expectedManifest)) !==
      JSON.stringify(canonicalizeJson(manifest))
    ) {
      errors.push(
        `Manifest parity mismatch: extension/public/manifest.json differs from extension/${distLabel}/manifest.json (rebuild extension/${distLabel})`,
      );
    }
  }

  // 1. Strict Manifest V3 check
  if (manifest.manifest_version !== 3) {
    errors.push(
      `Expected manifest_version === 3, got ${JSON.stringify(manifest.manifest_version)}`,
    );
  }

  // 1a. I18n `_locales` and `__MSG_*__` consistency check
  const referencedMsgKeys = collectManifestI18nKeys(manifest);
  const manifestDir = path.dirname(targetManifestPath);
  const manifestDirLabel = path.basename(manifestDir);
  let verifiedLocaleFilesCount = 0;

  if (manifest.default_locale !== undefined || referencedMsgKeys.size > 0) {
    const defaultLocale =
      typeof manifest.default_locale === 'string' ? manifest.default_locale.trim() : '';
    if (!defaultLocale) {
      errors.push(
        'Manifest uses __MSG_*__ placeholders or default_locale but is missing a valid non-empty "default_locale"',
      );
    }

    const requiredLocales = new Set(['zh_CN', 'en']);
    if (defaultLocale) {
      requiredLocales.add(defaultLocale);
    }

    for (const locale of requiredLocales) {
      const localeFile = path.join(manifestDir, '_locales', locale, 'messages.json');
      if (!fs.existsSync(localeFile)) {
        errors.push(
          `Missing required locale catalog: extension/${manifestDirLabel}/_locales/${locale}/messages.json`,
        );
        continue;
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(localeFile, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          errors.push(
            `Invalid locale catalog JSON (expected object): extension/${manifestDirLabel}/_locales/${locale}/messages.json`,
          );
          continue;
        }
        verifiedLocaleFilesCount += 1;
        for (const msgKey of referencedMsgKeys) {
          const entry = parsed[msgKey];
          if (
            !entry ||
            typeof entry !== 'object' ||
            typeof entry.message !== 'string' ||
            !entry.message.trim()
          ) {
            errors.push(
              `Missing or empty __MSG_${msgKey}__ definition in extension/${manifestDirLabel}/_locales/${locale}/messages.json`,
            );
          }
        }
        if (target === 'firefox') {
          for (const [k, entry] of Object.entries(parsed)) {
            if (entry && typeof entry === 'object' && typeof entry.message === 'string') {
              if (/chrome/i.test(entry.message)) {
                errors.push(
                  `Firefox locale catalog _locales/${locale}/messages.json key "${k}" must NOT contain Chrome-specific branding: ${JSON.stringify(entry.message)}`,
                );
              }
            }
          }
        }
      } catch (err) {
        errors.push(
          `Failed to parse locale catalog extension/${manifestDirLabel}/_locales/${locale}/messages.json: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // 1b. Target-specific browser version, AMO data_collection_permissions & background schema checks
  if (target === 'firefox') {
    if ('minimum_chrome_version' in manifest) {
      errors.push('Firefox MV3 manifest must NOT declare Chrome-only "minimum_chrome_version"');
    }

    const visibleCopyFields = [
      ['name', manifest.name],
      ['short_name', manifest.short_name],
      ['description', manifest.description],
      ['action.default_title', manifest.action?.default_title],
    ];
    if (manifest.commands && typeof manifest.commands === 'object') {
      for (const [cmdName, cmdObj] of Object.entries(manifest.commands)) {
        visibleCopyFields.push([`commands.${cmdName}.description`, cmdObj?.description]);
      }
    }
    for (const [fieldLabel, fieldValue] of visibleCopyFields) {
      if (typeof fieldValue === 'string' && /chrome/i.test(fieldValue)) {
        errors.push(
          `Firefox manifest field "${fieldLabel}" must NOT contain Chrome-specific branding: ${JSON.stringify(fieldValue)}`,
        );
      }
    }

    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko || typeof gecko !== 'object') {
      errors.push('Firefox MV3 manifest must declare browser_specific_settings.gecko');
    } else {
      const geckoId = typeof gecko.id === 'string' ? gecko.id.trim() : '';
      if (!geckoId || !FIREFOX_GECKO_ID_RE.test(geckoId)) {
        errors.push(
          `Invalid browser_specific_settings.gecko.id ${JSON.stringify(gecko.id)}: expected valid Firefox add-on ID (e.g. "webdesk@dyos.top")`,
        );
      }

      const minVer =
        typeof gecko.strict_min_version === 'string' ? gecko.strict_min_version.trim() : '';
      if (!minVer || !/^\d+(?:\.\d+)*$/.test(minVer)) {
        errors.push(
          `Expected numeric browser_specific_settings.gecko.strict_min_version (e.g. "${FIREFOX_MIN_MAJOR_VERSION}.0"), got ${JSON.stringify(gecko.strict_min_version)}`,
        );
      } else {
        const majorFirefox = Number.parseInt(minVer.split('.')[0], 10);
        if (!Number.isFinite(majorFirefox) || majorFirefox < FIREFOX_MIN_MAJOR_VERSION) {
          errors.push(
            `Expected browser_specific_settings.gecko.strict_min_version >= ${FIREFOX_MIN_MAJOR_VERSION}.0, got "${minVer}"`,
          );
        }
      }

      validateFirefoxDataCollectionPermissions(gecko, errors);
    }

    if (manifest.background?.service_worker !== undefined) {
      errors.push(
        'Firefox MV3 manifest must use background.scripts instead of background.service_worker',
      );
    }
    const bgScripts = manifest.background?.scripts;
    if (
      !Array.isArray(bgScripts) ||
      bgScripts.length === 0 ||
      bgScripts.some((item) => typeof item !== 'string' || item.trim().length === 0)
    ) {
      errors.push('Firefox MV3 manifest must declare a non-empty background.scripts string array');
    }
  } else {
    // Chrome MV3: minimum_chrome_version check (chrome.runtime.getContexts requires Chromium 116+)
    if (
      typeof manifest.minimum_chrome_version !== 'string' ||
      !/^\d+(?:\.\d+)*$/.test(manifest.minimum_chrome_version.trim())
    ) {
      errors.push(
        `Expected numeric string minimum_chrome_version (e.g. "116"), got ${JSON.stringify(manifest.minimum_chrome_version)}`,
      );
    } else {
      const majorChrome = Number.parseInt(manifest.minimum_chrome_version.trim().split('.')[0], 10);
      if (!Number.isFinite(majorChrome) || majorChrome < 116) {
        errors.push(
          `Expected minimum_chrome_version >= 116 (required for chrome.runtime.getContexts), got "${manifest.minimum_chrome_version}"`,
        );
      }
    }
  }

  // 2. Version sync between manifest.json and extension/package.json
  errors.push(...verifyManifestVersionSync(manifest, pkg.version));

  // 3. Least-privilege permission checks (CWS / AMO compliance)
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const optionalPermissions = Array.isArray(manifest.optional_permissions)
    ? manifest.optional_permissions
    : [];
  const hostPermissions = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];

  if (permissions.includes('unlimitedStorage')) {
    errors.push('Resident permissions must NOT include "unlimitedStorage"');
  }

  for (const hostPattern of hostPermissions) {
    if (
      typeof hostPattern === 'string' &&
      /(?:^|\/\/)(?:localhost|127\.(?:\d+\.){2}\d+|\[::1\])(?::|\/|$)/i.test(hostPattern)
    ) {
      errors.push(
        `Resident host_permissions must NOT include loopback origin "${hostPattern}" (use optional_host_permissions instead)`,
      );
    }
  }

  const forbiddenBroadHosts = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']);
  for (const perm of [...permissions, ...hostPermissions]) {
    if (forbiddenBroadHosts.has(perm)) {
      errors.push(`Resident permissions/host_permissions must NOT include broad match "${perm}"`);
    }
  }

  // 3a. Verify resident host_permissions stays consistent with DEFAULT_OFFICIAL_SERVER_URL
  const expectedOfficialUrl =
    options.expectedOfficialServerUrl ?? readDefaultOfficialServerUrl(repoRootDir);
  if (expectedOfficialUrl) {
    const expectedPattern = `${expectedOfficialUrl.replace(/\/+$/, '').toLowerCase()}/*`;
    const normalizedHosts = hostPermissions
      .filter((h) => typeof h === 'string')
      .map((h) => h.trim().toLowerCase());
    if (!normalizedHosts.includes(expectedPattern)) {
      errors.push(
        `Resident host_permissions must include DEFAULT_OFFICIAL_SERVER_URL pattern "${expectedPattern}" (got: ${JSON.stringify(hostPermissions)})`,
      );
    }
  }

  for (const sensitivePerm of ['bookmarks', 'management', 'tabs']) {
    if (permissions.includes(sensitivePerm)) {
      errors.push(
        `Permission "${sensitivePerm}" must be on-demand in optional_permissions, NOT resident permissions`,
      );
    }
    if (!optionalPermissions.includes(sensitivePerm)) {
      errors.push(`Expected "${sensitivePerm}" to be declared in optional_permissions`);
    }
  }

  // 3b. Clickjacking protection: web_accessible_resources must NEVER expose internal .html pages
  if ('web_accessible_resources' in manifest) {
    const warList = manifest.web_accessible_resources;
    if (!Array.isArray(warList)) {
      errors.push('web_accessible_resources must be an array when declared');
    } else {
      for (const entry of warList) {
        const resources = Array.isArray(entry?.resources) ? entry.resources : [];
        for (const res of resources) {
          const normalizedRes = String(res).trim().split(/[?#]/)[0].toLowerCase();
          if (
            normalizedRes === '*' ||
            normalizedRes.endsWith('/*') ||
            normalizedRes.endsWith('.html') ||
            normalizedRes.endsWith('.htm')
          ) {
            errors.push(
              `web_accessible_resources must NOT expose internal HTML extension page or wildcard "${res}" (prevents external iframe clickjacking)`,
            );
          }
        }
      }
    }
  }

  // 4. Canonical MV3 options_ui declaration check
  if ('options_page' in manifest) {
    errors.push('Manifest must use MV3 "options_ui" instead of legacy "options_page"');
  }
  if (
    typeof manifest.options_ui?.page !== 'string' ||
    manifest.options_ui.page.trim().length === 0
  ) {
    errors.push('Missing options_ui.page declaration in manifest.json');
  } else if (manifest.options_ui.open_in_tab !== true) {
    errors.push('Expected options_ui.open_in_tab === true in manifest.json');
  }

  // 5. Strict Content Security Policy check (tightened style-src allowlist + HTTPS-only frame-src)
  const cspPages = manifest.content_security_policy?.extension_pages;
  if (typeof cspPages !== 'string' || cspPages.trim().length === 0) {
    errors.push('Missing content_security_policy.extension_pages');
  } else {
    const directives = new Map(
      cspPages
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const tokens = part.split(/\s+/);
          return [tokens[0], tokens.slice(1).join(' ')];
        }),
    );

    const requiredDirectives = [
      ['default-src', "'self'"],
      ['script-src', "'self'"],
      ['worker-src', "'self'"],
      ['object-src', "'none'"],
      ['base-uri', "'self'"],
      ['frame-ancestors', "'none'"],
      ['form-action', "'self'"],
    ];

    for (const [directive, expected] of requiredDirectives) {
      if (directives.get(directive) !== expected) {
        errors.push(
          `content_security_policy.extension_pages must enforce "${directive} ${expected}" (got: ${cspPages})`,
        );
      }
    }

    const requiredExplicitResourceDirectives = [
      'img-src',
      'font-src',
      'style-src',
      'connect-src',
      'frame-src',
    ];
    for (const directive of requiredExplicitResourceDirectives) {
      const value = directives.get(directive);
      if (!value || value.trim().length === 0) {
        errors.push(
          `content_security_policy.extension_pages must explicitly declare "${directive}" (got: ${cspPages})`,
        );
      }
    }

    if (cspPages.includes("'unsafe-eval'")) {
      errors.push('content_security_policy.extension_pages must NOT contain unsafe-eval');
    }

    for (const [directive, value] of directives.entries()) {
      if (directive !== 'style-src' && value.includes("'unsafe-inline'")) {
        errors.push(
          `content_security_policy.extension_pages must NOT allow 'unsafe-inline' in "${directive}"`,
        );
      }
    }

    for (const httpsOnlyDirective of ['style-src', 'font-src', 'frame-src']) {
      const value = directives.get(httpsOnlyDirective) ?? '';
      if (/(?:^|\s)http:(?:\s|$)/i.test(value)) {
        errors.push(
          `content_security_policy.extension_pages must NOT allow plaintext "http:" in "${httpsOnlyDirective}" (got: ${cspPages})`,
        );
      }
    }

    // Extension Manager icon rendering CSP checks:
    // - Chrome/Chromium requires `chrome://extension-icon` (least-privilege, never broad `chrome:`)
    // - Firefox requires `moz-extension:` and must not retain Chromium-only schemes
    const imgSrcValue = directives.get('img-src') ?? '';
    if (imgSrcValue) {
      const imgTokens = imgSrcValue
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => t.toLowerCase());
      if (!imgTokens.includes("'self'")) {
        errors.push(
          `content_security_policy.extension_pages "img-src" must include 'self' (got: ${imgSrcValue})`,
        );
      }
      if (imgTokens.includes('chrome:')) {
        errors.push(
          `content_security_policy.extension_pages "img-src" must NOT allow overly broad "chrome:" scheme (use "chrome://extension-icon" instead)`,
        );
      }
      if (target === 'firefox') {
        if (!imgTokens.includes('moz-extension:')) {
          errors.push(
            `Firefox content_security_policy.extension_pages "img-src" must include "moz-extension:" for Extension Manager icons (got: ${imgSrcValue})`,
          );
        }
        for (const forbiddenChromeToken of ['chrome://extension-icon', 'chrome-extension:']) {
          if (imgTokens.includes(forbiddenChromeToken)) {
            errors.push(
              `Firefox content_security_policy.extension_pages "img-src" must NOT contain Chromium-only source "${forbiddenChromeToken}"`,
            );
          }
        }
      } else if (!imgTokens.includes('chrome://extension-icon')) {
        errors.push(
          `Chrome content_security_policy.extension_pages "img-src" must include "chrome://extension-icon" for chrome.management extension icons (got: ${imgSrcValue})`,
        );
      }
    }

    // Tightened style-src allowlist: forbid wildcard `https:` or non-allowlisted origins
    const styleSrcValue = directives.get('style-src') ?? '';
    if (styleSrcValue) {
      const styleTokens = styleSrcValue.split(/\s+/).filter(Boolean);
      if (!styleTokens.includes("'self'")) {
        errors.push(
          `content_security_policy.extension_pages "style-src" must include 'self' (got: ${styleSrcValue})`,
        );
      }
      for (const token of styleTokens) {
        if (token === "'self'" || token === "'unsafe-inline'") continue;
        if (!ALLOWED_STYLE_SRC_ORIGIN_SET.has(token)) {
          errors.push(
            `content_security_policy.extension_pages "style-src" contains disallowed or overly broad source "${token}" (only explicit allowlisted font/style CDN origins are permitted)`,
          );
        }
      }
    }

    const frameSrcValue = directives.get('frame-src') ?? '';
    if (frameSrcValue) {
      if (/(?:^|\s)'self'(?:\s|$)/.test(frameSrcValue)) {
        errors.push(
          `content_security_policy.extension_pages must NOT allow 'self' in "frame-src" (got: ${cspPages})`,
        );
      }
      const frameTokens = frameSrcValue.split(/\s+/).filter(Boolean);
      for (const token of frameTokens) {
        if (token !== 'https:' && !/^https:\/\/[^\s]+$/i.test(token)) {
          errors.push(
            `content_security_policy.extension_pages "frame-src" only permits HTTPS origins/scheme (got disallowed token "${token}")`,
          );
        }
      }
    }
  }

  // 6. Dist bundle physical integrity & static remote-code audit when `--verify-dist` is specified
  let verifiedDistFilesCount = verifyDist ? verifiedLocaleFilesCount : 0;

  if (verifyDist) {
    const checkedPaths = new Set();

    function normalizeRelAssetPath(rawRelPath) {
      return String(rawRelPath)
        .trim()
        .split(/[?#]/)[0]
        .replace(/^(?:\.\/|\/)+/, '');
    }

    function assertNonEmptyDistFile(rawRelPath, label) {
      if (typeof rawRelPath !== 'string' || rawRelPath.trim().length === 0) {
        errors.push(`Missing manifest path for ${label}`);
        return null;
      }

      const cleanRel = normalizeRelAssetPath(rawRelPath);
      if (!cleanRel) {
        errors.push(`Invalid empty relative path for ${label}: ${JSON.stringify(rawRelPath)}`);
        return null;
      }

      const fullPath = path.resolve(distDir, cleanRel);
      const relToDist = path.relative(distDir, fullPath);
      if (relToDist.startsWith('..') || path.isAbsolute(relToDist)) {
        errors.push(
          `Path traversal detected for ${label}: "${rawRelPath}" resolves outside ${distLabel}/`,
        );
        return null;
      }

      if (!fs.existsSync(fullPath)) {
        errors.push(`Missing built artifact for ${label}: extension/${distLabel}/${cleanRel}`);
        return null;
      }

      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        errors.push(
          `Expected regular file for ${label}, got non-file: extension/${distLabel}/${cleanRel}`,
        );
        return null;
      }
      if (stat.size <= 0) {
        errors.push(
          `Empty (0-byte) built artifact for ${label}: extension/${distLabel}/${cleanRel}`,
        );
        return null;
      }

      if (!checkedPaths.has(fullPath)) {
        checkedPaths.add(fullPath);
        verifiedDistFilesCount += 1;
      }
      return fullPath;
    }

    assertNonEmptyDistFile('manifest.json', 'manifest.json');
    const backgroundEntryPaths = [];
    if (target === 'firefox') {
      const bgScripts = Array.isArray(manifest.background?.scripts)
        ? manifest.background.scripts
        : [];
      for (let i = 0; i < bgScripts.length; i += 1) {
        const entryFullPath = assertNonEmptyDistFile(bgScripts[i], `background.scripts[${i}]`);
        if (entryFullPath) {
          backgroundEntryPaths.push(entryFullPath);
        }
      }
    } else {
      const swFullPath = assertNonEmptyDistFile(
        manifest.background?.service_worker,
        'background.service_worker',
      );
      if (swFullPath) {
        backgroundEntryPaths.push(swFullPath);
      }
    }
    const newtabFullPath = assertNonEmptyDistFile(
      manifest.chrome_url_overrides?.newtab,
      'chrome_url_overrides.newtab',
    );
    assertNonEmptyDistFile(manifest.action?.default_popup, 'action.default_popup');
    assertNonEmptyDistFile(manifest.options_ui?.page, 'options_ui.page');

    // Traverse static ESM import graph of background entrypoints
    if (backgroundEntryPaths.length > 0) {
      const STATIC_IMPORT_RE =
        /\b(?:import|export)\s*(?:[\w*{},\s$]+?from\s*)?["'](\.{1,2}\/[^"']+)["']/g;
      const STRINGS_AND_COMMENTS_RE =
        /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
      const DOM_GLOBAL_ACCESS_RE = /(?<![.$\w])(?:window|document)\s*\./g;
      const DYNAMIC_IMPORT_RE = /\bimport\s*\(/g;
      const FORBIDDEN_SW_PATTERNS = [
        { label: 'localStorage', re: /(?<![.$\w])localStorage\b/g },
        { label: 'sessionStorage', re: /(?<![.$\w])sessionStorage\b/g },
        { label: 'XMLHttpRequest', re: /(?<![.$\w])XMLHttpRequest\b/g },
        { label: 'HTMLElement', re: /(?<![.$\w])HTMLElement\b/g },
        { label: 'eval(', re: /(?<![.$\w])eval\s*\(/g },
        { label: 'new Function(', re: /\bnew\s+Function\s*\(/g },
      ];

      const visitedSwFiles = new Set();
      const swQueue = [...backgroundEntryPaths];

      while (swQueue.length > 0) {
        const currentFile = swQueue.shift();
        if (!currentFile || visitedSwFiles.has(currentFile)) continue;
        visitedSwFiles.add(currentFile);

        const relCurrent = path.relative(distDir, currentFile).split(path.sep).join('/');
        const source = fs.readFileSync(currentFile, 'utf8');

        STATIC_IMPORT_RE.lastIndex = 0;
        let match;
        while ((match = STATIC_IMPORT_RE.exec(source)) !== null) {
          const specifier = match[1];
          const resolvedChunk = path.resolve(path.dirname(currentFile), specifier);
          const relChunk = path.relative(distDir, resolvedChunk).split(path.sep).join('/');
          const verifiedChunkPath = assertNonEmptyDistFile(
            relChunk,
            `background.js static import "${specifier}" from ${relCurrent}`,
          );
          if (verifiedChunkPath && !visitedSwFiles.has(verifiedChunkPath)) {
            swQueue.push(verifiedChunkPath);
          }
        }

        const strippedSource = source.replace(STRINGS_AND_COMMENTS_RE, ' ');

        DOM_GLOBAL_ACCESS_RE.lastIndex = 0;
        const domHits = [];
        let domMatch;
        while ((domMatch = DOM_GLOBAL_ACCESS_RE.exec(strippedSource)) !== null) {
          domHits.push(domMatch[0].replace(/\s+/g, ''));
        }
        if (domHits.length > 0) {
          const uniqueHits = [...new Set(domHits)];
          errors.push(
            `Service Worker bundle "${relCurrent}" contains disallowed DOM global reference(s): ${uniqueHits.join(', ')}`,
          );
        }

        DYNAMIC_IMPORT_RE.lastIndex = 0;
        if (DYNAMIC_IMPORT_RE.test(strippedSource)) {
          errors.push(
            `Service Worker bundle "${relCurrent}" contains disallowed dynamic import() call`,
          );
        }

        const forbiddenHits = [];
        for (const { label, re } of FORBIDDEN_SW_PATTERNS) {
          re.lastIndex = 0;
          if (re.test(strippedSource)) {
            forbiddenHits.push(label);
          }
        }
        if (forbiddenHits.length > 0) {
          errors.push(
            `Service Worker bundle "${relCurrent}" contains forbidden SW global/API reference(s): ${forbiddenHits.join(', ')}`,
          );
        }
      }
    }

    // Static remotely-hosted-code security audit on all `dist/assets/**/*.js` chunks
    const assetsDir = path.join(distDir, 'assets');
    const builtJsAssets = collectFilesByExt(assetsDir, /\.m?js$/i);
    for (const jsFilePath of builtJsAssets) {
      const relAsset = path.relative(distDir, jsFilePath).split(path.sep).join('/');
      if (!checkedPaths.has(jsFilePath)) {
        checkedPaths.add(jsFilePath);
        verifiedDistFilesCount += 1;
      }
      const jsSource = fs.readFileSync(jsFilePath, 'utf8');
      errors.push(...scanDistAssetJsForRemoteCode(jsSource, `${distLabel}/${relAsset}`));
    }

    // Top-level icons + action.default_icon
    const iconsMap = manifest.icons;
    if (!iconsMap || typeof iconsMap !== 'object' || Object.keys(iconsMap).length === 0) {
      errors.push('Missing or empty top-level icons map in manifest.json');
    } else {
      for (const [size, iconPath] of Object.entries(iconsMap)) {
        assertNonEmptyDistFile(iconPath, `icons["${size}"]`);
      }
    }

    const actionIcons = manifest.action?.default_icon;
    if (typeof actionIcons === 'string') {
      assertNonEmptyDistFile(actionIcons, 'action.default_icon');
    } else if (actionIcons && typeof actionIcons === 'object') {
      for (const [size, iconPath] of Object.entries(actionIcons)) {
        assertNonEmptyDistFile(iconPath, `action.default_icon["${size}"]`);
      }
    }

    // Scan all built *.html files using dynamic distLabel (`dist/` or `dist-firefox/`)
    const htmlFiles = collectFilesByExt(distDir, /\.html?$/i);
    for (const htmlFilePath of htmlFiles) {
      const relHtml = path.relative(distDir, htmlFilePath).split(path.sep).join('/');
      const htmlContent = fs.readFileSync(htmlFilePath, 'utf8');

      const scriptScan = scanHtmlForForbiddenScripts(htmlContent, `${distLabel}/${relHtml}`);
      errors.push(...scriptScan.errors);
      for (const localSrc of scriptScan.localScriptSrcs) {
        const resolvedScriptRel = localSrc.startsWith('/')
          ? localSrc
          : path.posix.join(path.posix.dirname(relHtml), localSrc);
        assertNonEmptyDistFile(
          resolvedScriptRel,
          `${distLabel}/${relHtml} <script src="${localSrc}">`,
        );
      }

      errors.push(...scanHtmlForInlineEventHandlers(htmlContent, `${distLabel}/${relHtml}`));

      const linkScan = scanHtmlForLinkAssets(htmlContent, `${distLabel}/${relHtml}`);
      errors.push(...linkScan.errors);
      for (const { rel, href } of linkScan.localLinkHrefs) {
        const resolvedLinkRel = href.startsWith('/')
          ? href
          : path.posix.join(path.posix.dirname(relHtml), href);
        assertNonEmptyDistFile(
          resolvedLinkRel,
          `${distLabel}/${relHtml} <link rel="${rel}" href="${href}">`,
        );
      }
    }

    // Verify newtab.html references external preload.js and that preload.js exists with size > 0
    if (newtabFullPath) {
      const newtabHtml = fs.readFileSync(newtabFullPath, 'utf8');
      const preloadMatch = newtabHtml.match(
        /<script\b[^>]*\bsrc=["']([^"']*preload\.js(?:\?[^"']*)?)["'][^>]*>/i,
      );
      if (!preloadMatch?.[1]) {
        errors.push(
          `extension/${distLabel}/newtab.html does not reference preload.js via <script src="...">`,
        );
      } else {
        const preloadFullPath = assertNonEmptyDistFile(
          preloadMatch[1],
          `${distLabel}/newtab.html referenced preload.js`,
        );
        if (preloadFullPath) {
          const preloadSource = fs.readFileSync(preloadFullPath, 'utf8');
          if (/\b(?:import|export)\s*(?:\{|from\b|\*|default\b)/m.test(preloadSource)) {
            errors.push(
              `extension/${distLabel}/preload.js must be compiled as a standalone synchronous IIFE without ESM import/export statements`,
            );
          }
          errors.push(...scanDistAssetJsForRemoteCode(preloadSource, `${distLabel}/preload.js`));
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    targetManifestPath,
    manifest,
    permissions,
    optionalPermissions,
    verifiedDistFilesCount,
  };
}

function parseCliTarget(argv) {
  let target = 'chrome';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length).trim().toLowerCase();
    } else if (arg === '--target' && typeof argv[i + 1] === 'string') {
      target = argv[i + 1].trim().toLowerCase();
      i += 1;
    }
  }
  return target;
}

function runMain() {
  const argv = process.argv.slice(2);
  const cliArgs = new Set(argv);
  const verifyDist = cliArgs.has('--verify-dist');
  const target = parseCliTarget(argv);

  const result = verifyExtensionManifest({ verifyDist, target });

  if (!result.ok) {
    console.error(
      `[verify-manifest:${target}] FAILED (${result.targetManifestPath ? path.relative(process.cwd(), result.targetManifestPath) : target}):`,
    );
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const distSummary = verifyDist ? ` | dist_assets_verified=${result.verifiedDistFilesCount}` : '';
  const versionDisplay = result.manifest.version_name
    ? `${result.manifest.version} (${result.manifest.version_name})`
    : result.manifest.version;
  console.log(
    `[verify-manifest:${target}] OK (${path.relative(process.cwd(), result.targetManifestPath)}) — MV${result.manifest.manifest_version} v${versionDisplay} | permissions=${JSON.stringify(result.permissions)} | optional_permissions=${JSON.stringify(result.optionalPermissions)}${distSummary}`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
