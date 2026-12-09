#!/usr/bin/env node
/**
 * Lightweight Firefox MV3 manifest transform & build helper for WebDesk Extension.
 * Produces a Firefox MV3-compatible directory (`extension/dist-firefox/`) from
 * the built Chrome `extension/dist/` without modifying Chrome `dist/` or `audit:extension`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExtensionDir = path.resolve(scriptDir, '..');

export const DEFAULT_FIREFOX_GECKO_ID = 'webdesk@dyos.top';
export const DEFAULT_FIREFOX_MIN_VERSION = '140.0';
export const DEFAULT_FIREFOX_DATA_COLLECTION_PERMISSIONS = Object.freeze({
  required: ['none'],
  optional: ['authenticationInfo', 'bookmarksInfo'],
});

function sanitizeChromeBrandCopy(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/Chrome\s*书签/gi, '浏览器书签')
    .replace(/Chrome\s*扩展/gi, '浏览器扩展')
    .replace(/\bChrome\s+bookmarks\b/gi, 'browser bookmarks')
    .replace(/\bChrome\s+extensions\b/gi, 'browser extensions')
    .replace(/\bChrome\b/gi, 'Browser');
}

function sanitizeLocaleFilesForFirefox(outDir) {
  const localesDir = path.join(outDir, '_locales');
  if (!fs.existsSync(localesDir)) return;
  for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const msgPath = path.join(localesDir, entry.name, 'messages.json');
    if (!fs.existsSync(msgPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(msgPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      let changed = false;
      for (const value of Object.values(parsed)) {
        if (value && typeof value === 'object' && typeof value.message === 'string') {
          const nextMsg = sanitizeChromeBrandCopy(value.message);
          if (nextMsg !== value.message) {
            value.message = nextMsg;
            changed = true;
          }
        }
      }
      if (changed) {
        fs.writeFileSync(msgPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
      }
    } catch {
      // Leave invalid JSON untouched so verify-manifest reports it clearly
    }
  }
}

function transformExtensionPagesCspForFirefox(rawCsp) {
  if (typeof rawCsp !== 'string' || !rawCsp.trim()) return rawCsp;
  return rawCsp
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((directivePart) => {
      const tokens = directivePart.split(/\s+/).filter(Boolean);
      if (tokens[0]?.toLowerCase() !== 'img-src') {
        return directivePart;
      }

      const nextTokens = ['img-src'];
      let insertedMoz = false;
      for (const token of tokens.slice(1)) {
        const lower = token.toLowerCase();
        if (lower === 'chrome://extension-icon' || lower === 'chrome-extension:') {
          if (!insertedMoz) {
            nextTokens.push('moz-extension:');
            insertedMoz = true;
          }
          continue;
        }
        if (lower === 'moz-extension:') {
          if (!insertedMoz) {
            nextTokens.push('moz-extension:');
            insertedMoz = true;
          }
          continue;
        }
        nextTokens.push(token);
      }

      if (!insertedMoz) {
        const selfIdx = nextTokens.indexOf("'self'");
        nextTokens.splice(selfIdx >= 0 ? selfIdx + 1 : 1, 0, 'moz-extension:');
      }

      return nextTokens.join(' ');
    })
    .join('; ');
}

/**
 * Transform a Chrome MV3 manifest object into a Firefox MV3-compatible manifest:
 * - Converts `background.service_worker` into `background.scripts` (preserving `type: "module"`).
 * - Removes Chrome-only `minimum_chrome_version`.
 * - Rewrites Chromium-specific `img-src` tokens (`chrome://extension-icon`, `chrome-extension:`)
 *   into Firefox `moz-extension:` so `browser.management` extension icons load cleanly without AMO warnings.
 * - Adds `browser_specific_settings.gecko` with addon ID, `strict_min_version`, and
 *   AMO-compliant `data_collection_permissions`.
 * - Strips any Chrome-specific copy from user-visible manifest metadata fields.
 */
export function transformManifestForFirefox(chromeManifest, options = {}) {
  if (!chromeManifest || typeof chromeManifest !== 'object') {
    throw new Error('Expected valid Chrome manifest object');
  }

  const geckoId = options.geckoId ?? DEFAULT_FIREFOX_GECKO_ID;
  const strictMinVersion = options.strictMinVersion ?? DEFAULT_FIREFOX_MIN_VERSION;
  const dataCollectionPermissions = options.dataCollectionPermissions ?? {
    required: [...DEFAULT_FIREFOX_DATA_COLLECTION_PERMISSIONS.required],
    optional: [...DEFAULT_FIREFOX_DATA_COLLECTION_PERMISSIONS.optional],
  };

  const next = structuredClone(chromeManifest);
  delete next.minimum_chrome_version;

  if (
    next.content_security_policy &&
    typeof next.content_security_policy === 'object' &&
    typeof next.content_security_policy.extension_pages === 'string'
  ) {
    next.content_security_policy.extension_pages = transformExtensionPagesCspForFirefox(
      next.content_security_policy.extension_pages,
    );
  }

  if (typeof next.name === 'string') next.name = sanitizeChromeBrandCopy(next.name);
  if (typeof next.short_name === 'string') {
    next.short_name = sanitizeChromeBrandCopy(next.short_name);
  }
  if (typeof next.description === 'string') {
    next.description = sanitizeChromeBrandCopy(next.description);
  }
  if (
    next.action &&
    typeof next.action === 'object' &&
    typeof next.action.default_title === 'string'
  ) {
    next.action.default_title = sanitizeChromeBrandCopy(next.action.default_title);
  }
  if (next.commands && typeof next.commands === 'object') {
    for (const cmd of Object.values(next.commands)) {
      if (cmd && typeof cmd === 'object' && typeof cmd.description === 'string') {
        cmd.description = sanitizeChromeBrandCopy(cmd.description);
      }
    }
  }

  if (next.background && typeof next.background === 'object') {
    const swScript = next.background.service_worker;
    const bgType = next.background.type;
    if (typeof swScript === 'string' && swScript.trim().length > 0) {
      next.background = {
        scripts: [swScript.trim()],
        ...(bgType ? { type: bgType } : {}),
      };
    }
  }

  next.browser_specific_settings = {
    ...(next.browser_specific_settings && typeof next.browser_specific_settings === 'object'
      ? next.browser_specific_settings
      : {}),
    gecko: {
      ...(next.browser_specific_settings?.gecko &&
      typeof next.browser_specific_settings.gecko === 'object'
        ? next.browser_specific_settings.gecko
        : {}),
      id: geckoId,
      strict_min_version: strictMinVersion,
      data_collection_permissions: dataCollectionPermissions,
    },
  };

  return next;
}

/**
 * Build a Firefox MV3-compatible output directory from `extension/dist/` without mutating `dist/`.
 */
export function buildFirefoxExtension(options = {}) {
  const extensionDir = options.extensionDir ?? defaultExtensionDir;
  const distDir = options.distDir ?? path.join(extensionDir, 'dist');
  const outDir = options.outDir ?? path.join(extensionDir, 'dist-firefox');
  const chromeManifestPath = path.join(distDir, 'manifest.json');

  if (!fs.existsSync(chromeManifestPath)) {
    throw new Error(
      `Chrome dist manifest not found at ${chromeManifestPath}. Run "pnpm build:extension" first.`,
    );
  }

  const chromeManifest = JSON.parse(fs.readFileSync(chromeManifestPath, 'utf8'));
  const firefoxManifest = transformManifestForFirefox(chromeManifest, {
    geckoId: options.geckoId,
    strictMinVersion: options.strictMinVersion,
    dataCollectionPermissions: options.dataCollectionPermissions,
  });

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(distDir, outDir, { recursive: true });
  sanitizeLocaleFilesForFirefox(outDir);
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    `${JSON.stringify(firefoxManifest, null, 2)}\n`,
    'utf8',
  );

  return {
    outDir,
    manifestPath: path.join(outDir, 'manifest.json'),
    manifest: firefoxManifest,
  };
}

function runMain() {
  try {
    const built = buildFirefoxExtension();
    console.log(
      `[build-firefox] OK — Generated Firefox MV3 build at ${path.relative(process.cwd(), built.outDir)} (gecko.id=${built.manifest.browser_specific_settings.gecko.id})`,
    );
  } catch (err) {
    console.error(`[build-firefox] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
