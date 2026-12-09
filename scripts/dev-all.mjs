#!/usr/bin/env node
/**
 * Cross-platform full-stack dev runner (Node.js >= 22, zero dependencies).
 *
 * Features:
 * - Automatically discovers `%USERPROFILE%\.cargo\bin` on Windows and injects it into child PATH.
 * - Eliminates Node 22 DEP0190 warnings by avoiding `shell: true` with argument arrays.
 * - Isolates backend SQLite data by running `cargo run` with `cwd: backend/`.
 * - Uses POSIX process groups (`detached: true` + negative PID kill) with a 5s SIGKILL fallback
 *   to prevent orphaned `webdesk-backend` child processes after Ctrl+C / SIGTERM.
 * - Supports `--with-extension` to watch-build the Chrome MV3 extension in parallel,
 *   and `--backend-only` for `pnpm dev:backend`.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const RESET = '\x1b[0m';
const FORCE_KILL_TIMEOUT_MS = 5000;

function printHelp() {
  console.log(`WebDesk Cross-Platform Full-Stack Dev Runner (Node.js >= 22)

Usage:
  node scripts/dev-all.mjs [options]

Options:
  --with-extension   Also run Chrome MV3 extension watch build in parallel
  --backend-only     Run only the Rust backend in backend/ (used by pnpm dev:backend)
  -h, --help         Show this help message and exit`);
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    withExtension: false,
    backendOnly: false,
  };

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--with-extension') {
      opts.withExtension = true;
      continue;
    }
    if (arg === '--backend-only') {
      opts.backendOnly = true;
      continue;
    }
    throw new Error(`Unknown argument: "${arg}" (pass --help for usage)`);
  }

  return opts;
}

/**
 * Builds child process environment; on Windows automatically prepends `%USERPROFILE%\.cargo\bin`
 * (when present) into PATH without duplicating existing entries.
 */
export function buildChildEnv(
  baseEnv = process.env,
  {
    platform = process.platform,
    homeDir = baseEnv.USERPROFILE || os.homedir(),
    existsSync = fs.existsSync,
  } = {},
) {
  const env = { ...baseEnv };
  if (platform !== 'win32') {
    return env;
  }

  const cargoBin = path.win32.join(homeDir, '.cargo', 'bin');
  if (!existsSync(cargoBin)) {
    return env;
  }

  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const currentPath = env[pathKey] || '';
  const entries = currentPath
    .split(';')
    .map((segment) => segment.trim().replace(/\\+$/, '').toLowerCase())
    .filter(Boolean);
  const normalizedCargoBin = cargoBin.replace(/\\+$/, '').toLowerCase();

  if (!entries.includes(normalizedCargoBin)) {
    env[pathKey] = currentPath ? `${cargoBin};${currentPath}` : cargoBin;
  }

  return env;
}

/**
 * Constructs spawn specifications for selected dev services without using `shell: true`
 * alongside argument lists (preventing Node 22 DEP0190 deprecation warnings).
 */
export function buildServiceSpecs(
  { withExtension = false, backendOnly = false } = {},
  { platform = process.platform, repoRoot = rootDir, comspec = process.env.ComSpec } = {},
) {
  const isWin = platform === 'win32';
  const backendDir = path.join(repoRoot, 'backend');
  const winShell = comspec || 'cmd.exe';

  const makePnpmSpec = (name, color, pnpmSubArgs) => {
    if (isWin) {
      return {
        name,
        color,
        command: winShell,
        args: ['/d', '/s', '/c', `pnpm ${pnpmSubArgs.join(' ')}`],
        cwd: repoRoot,
        shell: false,
      };
    }
    return {
      name,
      color,
      command: 'pnpm',
      args: pnpmSubArgs,
      cwd: repoRoot,
      shell: false,
    };
  };

  const specs = [
    {
      name: 'backend',
      color: '\x1b[36m',
      command: isWin ? 'cargo.exe' : 'cargo',
      args: ['run'],
      cwd: backendDir,
      shell: false,
    },
  ];

  if (!backendOnly) {
    specs.push(makePnpmSpec('frontend', '\x1b[35m', ['--dir', 'frontend', 'dev']));
    if (withExtension) {
      specs.push(makePnpmSpec('extension', '\x1b[33m', ['--dir', 'extension', 'build:watch']));
    }
  }

  return specs;
}

function formatPrefix(name, color, useColor) {
  const tag = `[${name.padEnd(9)}]`;
  return useColor ? `${color}${tag}${RESET}` : tag;
}

function pipePrefixed(stream, target, prefix) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on('line', (line) => {
    target.write(`${prefix} ${line}\n`);
  });
}

export function terminateChild(
  child,
  signal,
  { platform = process.platform, killFn = process.kill, spawnFn = spawn } = {},
) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    if (platform === 'win32' && child.pid) {
      const killer = spawnFn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      if (killer && typeof killer.on === 'function') {
        killer.on('error', () => {});
      }
      return;
    }

    if (platform !== 'win32' && child.pid) {
      try {
        // Send signal to the entire POSIX process group so `cargo run -> webdesk-backend` exits cleanly
        killFn(-child.pid, signal);
        return;
      } catch {
        // Fall back to direct child signal if process group already exited
      }
    }

    child.kill(signal);
  } catch {
    // Best-effort cleanup during shutdown
  }
}

export function runServices(
  services,
  {
    platform = process.platform,
    childEnv = buildChildEnv(process.env),
    useColor = Boolean(process.stdout.isTTY),
    spawnFn = spawn,
    stdout = process.stdout,
    stderr = process.stderr,
    forceKillTimeoutMs = FORCE_KILL_TIMEOUT_MS,
    registerSignals = true,
  } = {},
) {
  const isWin = platform === 'win32';
  const children = new Map();
  let shuttingDown = false;
  let finalExitCode = 0;
  let forceKillTimer = null;
  let settled = false;

  return new Promise((resolve) => {
    const clearForceKillTimer = () => {
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
    };

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearForceKillTimer();
      if (registerSignals) {
        process.off('SIGINT', onSigInt);
        process.off('SIGTERM', onSigTerm);
      }
      resolve(exitCode);
    };

    const shutdown = (signal, exitCode = 0) => {
      if (shuttingDown) return;
      shuttingDown = true;
      finalExitCode = exitCode;
      process.exitCode = finalExitCode;
      stdout.write(`\n[dev-all] Received ${signal}, stopping all dev services...\n`);
      const forwardSignal = signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM';
      for (const child of children.values()) {
        terminateChild(child, forwardSignal, { platform, spawnFn });
      }

      if (children.size === 0) {
        finish(finalExitCode);
        return;
      }

      forceKillTimer = setTimeout(() => {
        if (children.size === 0) return;
        stderr.write(
          `[dev-all] Force killing ${children.size} remaining service(s) after ${forceKillTimeoutMs}ms timeout...\n`,
        );
        for (const child of children.values()) {
          terminateChild(child, 'SIGKILL', { platform, spawnFn });
        }
        finish(finalExitCode || 1);
      }, forceKillTimeoutMs);
      forceKillTimer.unref();
    };

    const onSigInt = () => shutdown('SIGINT', 0);
    const onSigTerm = () => shutdown('SIGTERM', 0);

    if (registerSignals) {
      process.on('SIGINT', onSigInt);
      process.on('SIGTERM', onSigTerm);
    }

    if (services.length === 0) {
      finish(0);
      return;
    }

    for (const svc of services) {
      const prefix = formatPrefix(svc.name, svc.color, useColor);
      const child = spawnFn(svc.command, svc.args, {
        cwd: svc.cwd,
        env: childEnv,
        shell: false,
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.set(svc.name, child);

      pipePrefixed(child.stdout, stdout, prefix);
      pipePrefixed(child.stderr, stderr, prefix);

      child.on('error', (err) => {
        children.delete(svc.name);
        stderr.write(`${prefix} Failed to start (${svc.command}): ${err.message}\n`);
        if (!shuttingDown) {
          shutdown('ERROR', 1);
        } else if (finalExitCode === 0) {
          finalExitCode = 1;
          process.exitCode = 1;
        }
        if (children.size === 0) {
          finish(finalExitCode);
        }
      });

      child.on('exit', (code, signal) => {
        children.delete(svc.name);
        if (!shuttingDown) {
          const reason = signal ? `signal ${signal}` : `exit code ${code ?? 0}`;
          stderr.write(`[dev-all] Service "${svc.name}" exited unexpectedly (${reason}).\n`);
          shutdown('EXIT', code && code !== 0 ? code : 1);
        }
        if (children.size === 0) {
          finish(finalExitCode);
        }
      });
    }
  });
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[dev-all] ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    return;
  }

  const services = buildServiceSpecs(opts);
  const exitCode = await runServices(services);
  process.exitCode = exitCode;
  process.exit(exitCode);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
