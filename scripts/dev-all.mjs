#!/usr/bin/env node
/**
 * Cross-platform full-stack dev runner (Node.js >= 22, zero dependencies).
 * Spawns `pnpm dev:backend` and `pnpm dev:frontend` in parallel with prefixed logs
 * and forwards termination signals cleanly to both child processes.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const SERVICES = [
  { name: 'backend', color: '\x1b[36m', args: ['dev:backend'] },
  { name: 'frontend', color: '\x1b[35m', args: ['dev:frontend'] },
];
const RESET = '\x1b[0m';
const useColor = Boolean(process.stdout.isTTY);

function formatPrefix(name, color) {
  const tag = `[${name.padEnd(8)}]`;
  return useColor ? `${color}${tag}${RESET}` : tag;
}

function pipePrefixed(stream, target, prefix) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on('line', (line) => {
    target.write(`${prefix} ${line}\n`);
  });
}

function terminateChild(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill(signal);
    }
  } catch {
    // Best-effort cleanup during shutdown
  }
}

function main() {
  const isWin = process.platform === 'win32';
  const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
  const children = new Map();
  let shuttingDown = false;
  let finalExitCode = 0;

  const shutdown = (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    finalExitCode = exitCode;
    process.stdout.write(`\n[dev-all] Received ${signal}, stopping all dev services...\n`);
    for (const child of children.values()) {
      terminateChild(child, signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));

  for (const svc of SERVICES) {
    const prefix = formatPrefix(svc.name, svc.color);
    const child = spawn(pnpmCmd, svc.args, {
      cwd: rootDir,
      env: process.env,
      shell: isWin,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    children.set(svc.name, child);

    pipePrefixed(child.stdout, process.stdout, prefix);
    pipePrefixed(child.stderr, process.stderr, prefix);

    child.on('error', (err) => {
      process.stderr.write(`${prefix} Failed to start: ${err.message}\n`);
      shutdown('ERROR', 1);
    });

    child.on('exit', (code, signal) => {
      children.delete(svc.name);
      if (!shuttingDown) {
        const reason = signal ? `signal ${signal}` : `exit code ${code ?? 0}`;
        process.stderr.write(`[dev-all] Service "${svc.name}" exited unexpectedly (${reason}).\n`);
        shutdown('EXIT', code && code !== 0 ? code : 1);
      }
      if (children.size === 0) {
        process.exit(finalExitCode);
      }
    });
  }
}

main();
