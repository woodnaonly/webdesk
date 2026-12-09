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
export const DEFAULT_FIREFOX_MIN_VERSION = '128.0';

/**
 * Transform a Chrome MV3 manifest object into a Firefox MV3-compatible manifest:
 * - Converts `background.service_worker` into `background.scripts` (preserving `type: "module"`).
 * - Removes Chrome-only `minimum_chrome_version`.
 * - Adds `browser_specific_settings.gecko` with addon ID and `strict_min_version`.
 */
export function transformManifestForFirefox(chromeManifest, options = {}) {
  if (!chromeManifest || typeof chromeManifest !== 'object') {
    throw new Error('Expected valid Chrome manifest object');
  }

  const geckoId = options.geckoId ?? DEFAULT_FIREFOX_GECKO_ID;
  const strictMinVersion = options.strictMinVersion ?? DEFAULT_FIREFOX_MIN_VERSION;

  const next = structuredClone(chromeManifest);
  delete next.minimum_chrome_version;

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
  });

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(distDir, outDir, { recursive: true });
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
