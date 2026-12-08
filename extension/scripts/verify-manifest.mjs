#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExtensionDir = path.resolve(scriptDir, '..');
const defaultRepoRootDir = path.resolve(defaultExtensionDir, '..');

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
  const extensionDir = options.extensionDir ?? defaultExtensionDir;
  const repoRootDir = options.repoRootDir ?? path.resolve(extensionDir, '..');
  const distDir = options.distDir ?? path.join(extensionDir, 'dist');
  const verifyDist = Boolean(options.verifyDist);

  const distManifestPath = path.join(distDir, 'manifest.json');
  const publicManifestPath = path.join(extensionDir, 'public', 'manifest.json');
  const pkgPath = path.join(extensionDir, 'package.json');
  const targetManifestPath = verifyDist ? distManifestPath : publicManifestPath;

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

  // 1. Strict Manifest V3 check
  if (manifest.manifest_version !== 3) {
    errors.push(`Expected manifest_version === 3, got ${JSON.stringify(manifest.manifest_version)}`);
  }

  // 1b. minimum_chrome_version check (chrome.runtime.getContexts requires Chromium 116+)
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

  // 2. Version sync between manifest.json and extension/package.json
  if (!manifest.version || manifest.version !== pkg.version) {
    errors.push(
      `Version mismatch: manifest.json (${manifest.version}) !== extension/package.json (${pkg.version})`,
    );
  }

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
      ['script-src', "'self'"],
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

    if (cspPages.includes("'unsafe-eval'")) {
      errors.push('content_security_policy.extension_pages must NOT contain unsafe-eval');
    }
    if (cspPages.includes("'unsafe-inline'")) {
      errors.push('content_security_policy.extension_pages must NOT allow unsafe-inline');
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
          `Path traversal detected for ${label}: "${rawRelPath}" resolves outside dist/`,
        );
        return null;
      }

      if (!fs.existsSync(fullPath)) {
        errors.push(`Missing built artifact for ${label}: extension/dist/${cleanRel}`);
        return null;
      }

      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        errors.push(
          `Expected regular file for ${label}, got non-file: extension/dist/${cleanRel}`,
        );
        return null;
      }
      if (stat.size <= 0) {
        errors.push(`Empty (0-byte) built artifact for ${label}: extension/dist/${cleanRel}`);
        return null;
      }

      if (!checkedPaths.has(fullPath)) {
        checkedPaths.add(fullPath);
        verifiedDistFilesCount += 1;
      }
      return fullPath;
    }

    assertNonEmptyDistFile('manifest.json', 'manifest.json');
    const backgroundFullPath = assertNonEmptyDistFile(
      manifest.background?.service_worker,
      'background.service_worker',
    );
    const newtabFullPath = assertNonEmptyDistFile(
      manifest.chrome_url_overrides?.newtab,
      'chrome_url_overrides.newtab',
    );
    assertNonEmptyDistFile(manifest.action?.default_popup, 'action.default_popup');
    assertNonEmptyDistFile(manifest.options_ui?.page, 'options_ui.page');

    // Traverse static ESM import graph of dist/background.js and assert:
    // 1) every transitively imported chunk exists and is non-empty inside dist/
    // 2) no file in the Service Worker chunk graph contains uncontrolled `window.` or `document.` references
    if (backgroundFullPath) {
      const STATIC_IMPORT_RE =
        /\b(?:import|export)\s*(?:[\w*{},\s$]+?from\s*)?["'](\.{1,2}\/[^"']+)["']/g;
      const STRINGS_AND_COMMENTS_RE =
        /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
      const DOM_GLOBAL_ACCESS_RE = /(?<![.$\w])(?:window|document)\s*\./g;

      const visitedSwFiles = new Set();
      const swQueue = [backgroundFullPath];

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

    // Scan all dist/*.html files: forbid inline <script> and external http(s):// / // scripts
    const htmlFiles = collectHtmlFiles(distDir);
    for (const htmlFilePath of htmlFiles) {
      const relHtml = path.relative(distDir, htmlFilePath).split(path.sep).join('/');
      const htmlContent = fs.readFileSync(htmlFilePath, 'utf8');
      const scan = scanHtmlForForbiddenScripts(htmlContent, `dist/${relHtml}`);
      errors.push(...scan.errors);
      for (const localSrc of scan.localScriptSrcs) {
        const resolvedScriptRel = localSrc.startsWith('/')
          ? localSrc
          : path.posix.join(path.posix.dirname(relHtml), localSrc);
        assertNonEmptyDistFile(resolvedScriptRel, `dist/${relHtml} <script src="${localSrc}">`);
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
        assertNonEmptyDistFile(preloadMatch[1], 'newtab.html referenced preload.js');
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

function runMain() {
  const cliArgs = new Set(process.argv.slice(2));
  const verifyDist = cliArgs.has('--verify-dist');

  const result = verifyExtensionManifest({ verifyDist });

  if (!result.ok) {
    console.error(
      `[verify-manifest] FAILED (${path.relative(process.cwd(), result.targetManifestPath)}):`,
    );
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const distSummary = verifyDist
    ? ` | dist_assets_verified=${result.verifiedDistFilesCount}`
    : '';
  console.log(
    `[verify-manifest] OK (${path.relative(process.cwd(), result.targetManifestPath)}) — MV${result.manifest.manifest_version} v${result.manifest.version} | permissions=${JSON.stringify(result.permissions)} | optional_permissions=${JSON.stringify(result.optionalPermissions)}${distSummary}`,
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
