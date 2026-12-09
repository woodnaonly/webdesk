#!/usr/bin/env node
/**
 * Unified workspace version bumper for WebDesk (Node.js >= 22, zero dependencies).
 *
 * Updates all 6 synchronized version locations in lockstep:
 *   1. package.json
 *   2. frontend/package.json
 *   3. extension/package.json
 *   4. packages/shared/package.json
 *   5. backend/Cargo.toml ([package].version)
 *   6. extension/public/manifest.json (numeric `version` + prerelease `version_name`)
 *
 * Then invokes `scripts/run-cargo.mjs` (`cargo update --workspace --offline`) to refresh
 * `backend/Cargo.lock` without requiring network access or bumping third-party crates.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCargo } from './run-cargo.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const PACKAGE_JSON_PATHS = [
  'package.json',
  'frontend/package.json',
  'extension/package.json',
  'packages/shared/package.json',
];

function printHelp() {
  console.log(`WebDesk Workspace Version Bumper (Node.js >= 22, zero dependencies)

Usage:
  node scripts/bump-version.mjs <version> [options]

Arguments:
  <version>      Target SemVer version (e.g. 1.1.0 or 1.1.0-beta.1)

Options:
  --dry-run      Preview all 6 file updates without modifying disk or Cargo.lock
  --skip-cargo   Update the 6 version files without invoking cargo to refresh Cargo.lock
  -h, --help     Show this help message and exit

Examples:
  node scripts/bump-version.mjs 1.1.0
  node scripts/bump-version.mjs 1.2.0-rc.1 --dry-run`);
}

export function validateSemver(rawVersion) {
  const trimmed = String(rawVersion ?? '')
    .trim()
    .replace(/^v(?=\d)/, '');
  const match = trimmed.match(SEMVER_RE);
  if (!match) {
    throw new Error(
      `Invalid SemVer version "${rawVersion}": expected X.Y.Z or X.Y.Z-prerelease (e.g. 1.1.0 or 1.1.0-beta.1)`,
    );
  }
  const numericCore = `${match[1]}.${match[2]}.${match[3]}`;
  const isPrerelease = Boolean(match[4]);
  return {
    version: trimmed,
    numericCore,
    isPrerelease,
  };
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    version: null,
    dryRun: false,
    skipCargo: false,
  };

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg === '--skip-cargo') {
      opts.skipCargo = true;
      continue;
    }
    if (!arg.startsWith('-') && !opts.version) {
      opts.version = arg;
      continue;
    }
    throw new Error(`Unknown argument: "${arg}" (pass --help for usage)`);
  }

  return opts;
}

export function updateCargoTomlVersion(cargoTomlText, nextVersion) {
  const lines = cargoTomlText.replace(/\r\n/g, '\n').split('\n');
  let inPackageSection = false;
  let replaced = false;

  const nextLines = lines.map((line) => {
    const trimmed = line.replace(/#.*$/, '').trim();
    if (trimmed.startsWith('[')) {
      inPackageSection = trimmed === '[package]';
      return line;
    }
    if (inPackageSection && !replaced) {
      const m = line.match(/^(\s*version\s*=\s*)"([^"]+)"(.*)$/);
      if (m) {
        replaced = true;
        return `${m[1]}"${nextVersion}"${m[3]}`;
      }
    }
    return line;
  });

  if (!replaced) {
    throw new Error('Failed to locate [package].version in backend/Cargo.toml');
  }

  return nextLines.join('\n');
}

export function updateManifestVersion(manifestText, { version, numericCore, isPrerelease }) {
  const parsed = JSON.parse(manifestText);
  const rebuilt = {};
  let versionInserted = false;

  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'version') {
      rebuilt.version = numericCore;
      if (isPrerelease) {
        rebuilt.version_name = version;
      }
      versionInserted = true;
      continue;
    }
    if (key === 'version_name') {
      continue;
    }
    rebuilt[key] = value;
  }

  if (!versionInserted) {
    throw new Error('Failed to locate "version" field in extension/public/manifest.json');
  }

  return `${JSON.stringify(rebuilt, null, 2)}\n`;
}

export async function bumpWorkspaceVersion(
  rawVersion,
  { baseDir = rootDir, dryRun = false, skipCargo = false, runCargoFn = runCargo } = {},
) {
  const parsed = validateSemver(rawVersion);
  const updates = [];

  for (const relPath of PACKAGE_JSON_PATHS) {
    const absPath = path.join(baseDir, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing workspace file: ${relPath}`);
    }
    const raw = fs.readFileSync(absPath, 'utf8');
    const pkg = JSON.parse(raw);
    const previous = pkg.version;
    pkg.version = parsed.version;
    const nextText = `${JSON.stringify(pkg, null, 2)}\n`;
    updates.push({ relPath, absPath, previous, next: parsed.version, nextText });
  }

  const cargoRel = 'backend/Cargo.toml';
  const cargoAbs = path.join(baseDir, cargoRel);
  if (!fs.existsSync(cargoAbs)) {
    throw new Error(`Missing workspace file: ${cargoRel}`);
  }
  const cargoRaw = fs.readFileSync(cargoAbs, 'utf8');
  const cargoNext = updateCargoTomlVersion(cargoRaw, parsed.version);
  updates.push({
    relPath: cargoRel,
    absPath: cargoAbs,
    previous: null,
    next: parsed.version,
    nextText: cargoNext,
  });

  const manifestRel = 'extension/public/manifest.json';
  const manifestAbs = path.join(baseDir, manifestRel);
  if (!fs.existsSync(manifestAbs)) {
    throw new Error(`Missing workspace file: ${manifestRel}`);
  }
  const manifestRaw = fs.readFileSync(manifestAbs, 'utf8');
  const manifestNext = updateManifestVersion(manifestRaw, parsed);
  updates.push({
    relPath: manifestRel,
    absPath: manifestAbs,
    previous: null,
    next: parsed.isPrerelease
      ? `${parsed.numericCore} (version_name=${parsed.version})`
      : parsed.numericCore,
    nextText: manifestNext,
  });

  if (!dryRun) {
    for (const item of updates) {
      fs.writeFileSync(item.absPath, item.nextText, 'utf8');
    }
  }

  let cargoLockUpdated = false;
  if (!dryRun && !skipCargo) {
    const cargoResult = await runCargoFn(
      ['update', '--workspace', '--offline', '--manifest-path', cargoAbs],
      { cwd: baseDir },
    );
    if (cargoResult.code !== 0) {
      throw new Error(
        `Failed to refresh backend/Cargo.lock via cargo update --workspace --offline (exit code ${cargoResult.code})`,
      );
    }
    cargoLockUpdated = true;
  }

  return {
    version: parsed.version,
    numericCore: parsed.numericCore,
    isPrerelease: parsed.isPrerelease,
    updatedFiles: updates.map((u) => u.relPath),
    cargoLockUpdated,
    dryRun,
  };
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[bump-version] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help || !opts.version) {
    printHelp();
    if (!opts.help) process.exit(1);
    return;
  }

  try {
    const result = await bumpWorkspaceVersion(opts.version, {
      dryRun: opts.dryRun,
      skipCargo: opts.skipCargo,
    });
    const modeTag = result.dryRun ? 'DRY RUN — Would update' : 'OK — Updated';
    console.log(
      `[bump-version] ${modeTag} ${result.updatedFiles.length} version files to ${result.version}:`,
    );
    for (const relPath of result.updatedFiles) {
      console.log(`  - ${relPath}`);
    }
    if (result.cargoLockUpdated) {
      console.log('  - backend/Cargo.lock (refreshed via cargo update --workspace --offline)');
    } else if (result.dryRun) {
      console.log('  - backend/Cargo.lock (skipped in --dry-run)');
    }
  } catch (err) {
    console.error(`[bump-version] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
