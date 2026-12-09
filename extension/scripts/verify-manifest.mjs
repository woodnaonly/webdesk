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
const FIREFOX_MIN_MAJOR_VERSION = 128;
const FIREFOX_GECKO_ID_RE =
  /^(?:\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}|[a-zA-Z0-9-._]+@[a-zA-Z0-9-._]+)$/;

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
 * and optional `manifest.version_name` against `extension/package.json` `version`:
 * - Stable SemVer (`1.2.3`): `manifest.version === "1.2.3"`, and `manifest.version_name`
 *   must be omitted or equal `"1.2.3"`.
 * - Prerelease SemVer (`1.2.3-rc.1`): `manifest.version === "1.2.3"` (MV3 numeric core)
 *   AND `manifest.version_name === "1.2.3-rc.1"`.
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

/**
 * Scan an HTML document for MV3-forbidden inline `<script>` blocks and external
 * `http://`, `https://`, or protocol-relative `//` `<script src="...">` references.
 * Returns `{ errors, localScriptSrcs }`.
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
 * Strips HTML comments and `<script>` / `<style>` bodies to avoid false positives.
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
 * Rejects external `http(s)://` / `//` hrefs and returns local asset hrefs for existence verification.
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

function collectHtmlFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectHtmlFiles(fullPath, acc);
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      acc.push(fullPath);
    }
  }
  return acc;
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

  // 1b. Target-specific browser version & background schema checks
  if (target === 'firefox') {
    if ('minimum_chrome_version' in manifest) {
      errors.push('Firefox MV3 manifest must NOT declare Chrome-only "minimum_chrome_version"');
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

  // 2. Version sync between manifest.json (numeric `version` + optional prerelease `version_name`)
  //    and extension/package.json
  errors.push(...verifyManifestVersionSync(manifest, pkg.version));

  // 3. Least-privilege permission checks (CWS compliance)
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const optionalPermissions = Array.isArray(manifest.optional_permissions)
    ? manifest.optional_permissions
    : [];
  const hostPermissions = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];

  if (permissions.includes('tabs') || optionalPermissions.includes('tabs')) {
    errors.push('Manifest must NOT request "tabs" in permissions or optional_permissions');
  }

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

  for (const sensitivePerm of ['bookmarks', 'management']) {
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

  // 5. Strict Content Security Policy check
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

    const requiredExplicitResourceDirectives = ['img-src', 'font-src', 'style-src', 'connect-src'];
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

    for (const httpsOnlyDirective of ['style-src', 'font-src']) {
      const value = directives.get(httpsOnlyDirective) ?? '';
      if (/(?:^|\s)http:(?:\s|$)/i.test(value)) {
        errors.push(
          `content_security_policy.extension_pages must NOT allow plaintext "http:" in "${httpsOnlyDirective}" (got: ${cspPages})`,
        );
      }
    }

    const frameSrcValue = directives.get('frame-src') ?? '';
    if (frameSrcValue && /(?:^|\s)'self'(?:\s|$)/.test(frameSrcValue)) {
      errors.push(
        `content_security_policy.extension_pages must NOT allow 'self' in "frame-src" (got: ${cspPages})`,
      );
    }
  }

  // 6. Dist bundle physical integrity check when `--verify-dist` is specified
  let verifiedDistFilesCount = 0;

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

    // Traverse static ESM import graph of background entrypoints (`background.service_worker`
    // for Chrome or `background.scripts[]` for Firefox) and assert:
    // 1) every transitively imported chunk exists and is non-empty inside distDir
    // 2) no file in the background chunk graph contains dynamic `import()`,
    //    DOM global access (`window.`, `document.`), or forbidden SW globals/APIs
    //    (`localStorage`, `sessionStorage`, `XMLHttpRequest`, `HTMLElement`, `eval(`, `new Function(`)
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

    // Scan all dist/*.html files:
    // - forbid inline <script> and external http(s):// / // scripts
    // - forbid inline event handler attributes (on*=)
    // - validate <link rel="stylesheet|modulepreload|icon" href> local asset existence
    const htmlFiles = collectHtmlFiles(distDir);
    for (const htmlFilePath of htmlFiles) {
      const relHtml = path.relative(distDir, htmlFilePath).split(path.sep).join('/');
      const htmlContent = fs.readFileSync(htmlFilePath, 'utf8');

      const scriptScan = scanHtmlForForbiddenScripts(htmlContent, `dist/${relHtml}`);
      errors.push(...scriptScan.errors);
      for (const localSrc of scriptScan.localScriptSrcs) {
        const resolvedScriptRel = localSrc.startsWith('/')
          ? localSrc
          : path.posix.join(path.posix.dirname(relHtml), localSrc);
        assertNonEmptyDistFile(resolvedScriptRel, `dist/${relHtml} <script src="${localSrc}">`);
      }

      errors.push(...scanHtmlForInlineEventHandlers(htmlContent, `dist/${relHtml}`));

      const linkScan = scanHtmlForLinkAssets(htmlContent, `dist/${relHtml}`);
      errors.push(...linkScan.errors);
      for (const { rel, href } of linkScan.localLinkHrefs) {
        const resolvedLinkRel = href.startsWith('/')
          ? href
          : path.posix.join(path.posix.dirname(relHtml), href);
        assertNonEmptyDistFile(
          resolvedLinkRel,
          `dist/${relHtml} <link rel="${rel}" href="${href}">`,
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
          'extension/dist/newtab.html does not reference preload.js via <script src="...">',
        );
      } else {
        const preloadFullPath = assertNonEmptyDistFile(
          preloadMatch[1],
          'newtab.html referenced preload.js',
        );
        if (preloadFullPath) {
          const preloadSource = fs.readFileSync(preloadFullPath, 'utf8');
          if (/\b(?:import|export)\s*(?:\{|from\b|\*|default\b)/m.test(preloadSource)) {
            errors.push(
              'extension/dist/preload.js must be compiled as a standalone synchronous IIFE without ESM import/export statements',
            );
          }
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
