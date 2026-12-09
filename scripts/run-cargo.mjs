#!/usr/bin/env node
/**
 * Cross-platform Cargo launcher (Node.js >= 22, zero dependencies).
 *
 * Auto-locates `cargo` (including `%USERPROFILE%\.cargo\bin` on Windows and `$CARGO_HOME/bin`)
 * and injects that directory into child `PATH` so nested `rustc`, `rustfmt`, and `clippy-driver`
 * invocations work cleanly without shell-specific PATH hacks.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function findPathKey(env) {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
}

export function resolveCargoBinDirs(
  baseEnv = process.env,
  {
    platform = process.platform,
    homeDir = baseEnv.USERPROFILE || baseEnv.HOME || os.homedir(),
  } = {},
) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const dirs = [];
  if (baseEnv.CARGO_HOME?.trim()) {
    dirs.push(pathMod.join(baseEnv.CARGO_HOME.trim(), 'bin'));
  }
  if (homeDir?.trim()) {
    dirs.push(pathMod.join(homeDir.trim(), '.cargo', 'bin'));
  }
  return Array.from(new Set(dirs));
}

export function buildCargoEnv(
  baseEnv = process.env,
  {
    platform = process.platform,
    homeDir = baseEnv.USERPROFILE || baseEnv.HOME || os.homedir(),
    existsSync = fs.existsSync,
  } = {},
) {
  const env = { ...baseEnv };
  const sep = platform === 'win32' ? ';' : ':';
  const pathKey = findPathKey(env);
  const currentPath = env[pathKey] || '';
  const existingEntries = currentPath
    .split(sep)
    .map((segment) =>
      platform === 'win32'
        ? segment.trim().replace(/\\+$/, '').toLowerCase()
        : segment.trim().replace(/\/+$/, ''),
    )
    .filter(Boolean);

  const toPrepend = [];
  for (const binDir of resolveCargoBinDirs(baseEnv, { platform, homeDir })) {
    if (!existsSync(binDir)) continue;
    const normalized =
      platform === 'win32' ? binDir.replace(/\\+$/, '').toLowerCase() : binDir.replace(/\/+$/, '');
    if (!existingEntries.includes(normalized)) {
      toPrepend.push(binDir);
      existingEntries.push(normalized);
    }
  }

  if (toPrepend.length > 0) {
    env[pathKey] = currentPath ? `${toPrepend.join(sep)}${sep}${currentPath}` : toPrepend.join(sep);
  }

  return env;
}

export function resolveCargoCommand(
  baseEnv = process.env,
  {
    platform = process.platform,
    homeDir = baseEnv.USERPROFILE || baseEnv.HOME || os.homedir(),
    existsSync = fs.existsSync,
  } = {},
) {
  const exeName = platform === 'win32' ? 'cargo.exe' : 'cargo';
  const pathMod = platform === 'win32' ? path.win32 : path.posix;

  for (const binDir of resolveCargoBinDirs(baseEnv, { platform, homeDir })) {
    const candidate = pathMod.join(binDir, exeName);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return exeName;
}

export function runCargo(
  cargoArgs,
  {
    baseEnv = process.env,
    platform = process.platform,
    homeDir = baseEnv.USERPROFILE || baseEnv.HOME || os.homedir(),
    existsSync = fs.existsSync,
    spawnFn = spawn,
    cwd = process.cwd(),
  } = {},
) {
  return new Promise((resolve) => {
    const env = buildCargoEnv(baseEnv, { platform, homeDir, existsSync });
    const command = resolveCargoCommand(baseEnv, { platform, homeDir, existsSync });

    const child = spawnFn(command, cargoArgs, {
      cwd,
      env,
      shell: false,
      stdio: 'inherit',
    });

    child.on('error', (err) => {
      process.stderr.write(
        `[run-cargo] ERROR: Failed to execute "${command}": ${err.message}\n` +
          '[run-cargo] Ensure Rust toolchain is installed (https://rustup.rs) and cargo is in PATH or ~/.cargo/bin.\n',
      );
      resolve({ code: 1, signal: null, error: err });
    });

    child.on('exit', (code, signal) => {
      if (signal) {
        resolve({ code: 1, signal, error: null });
        return;
      }
      resolve({ code: code ?? 0, signal: null, error: null });
    });
  });
}

async function main() {
  const cargoArgs = process.argv.slice(2);
  if (cargoArgs.length === 0) {
    process.stderr.write('Usage: node scripts/run-cargo.mjs <cargo-subcommand> [args...]\n');
    process.exit(1);
  }
  const result = await runCargo(cargoArgs);
  process.exit(result.code);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
