#!/usr/bin/env node
/**
 * Zero-dependency cross-platform `.env` initializer for WebDesk Docker Compose deployments.
 *
 * Generates `.env` from `.env.example` with a cryptographically strong 32-byte
 * (64-hex) `JWT_SECRET` value — replacing non-portable `sed -i`
 * and `openssl` commands across Windows PowerShell, macOS, and Linux.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

function printHelp() {
  console.log(`WebDesk Cross-Platform .env & Secret Initializer (Node.js >= 22, zero dependencies)

Usage:
  node scripts/init-env.mjs [options]

Options:
  --template=<path>  Source template file (default: ./.env.example)
  --out=<path>       Destination .env file (default: ./.env)
  --port=<port>      Set host PORT (1-65535); also syncs CORS_ORIGINS to localhost/127.0.0.1:<port>
                     unless --origin is explicitly provided
  --origin=<url>     Set CORS_ORIGINS (single origin or comma-separated origins, e.g. https://desk.example.com)
  --force            Overwrite an existing destination .env file
  --fill-missing     If destination .env already exists, only fill a blank JWT_SECRET
  --http-local       Set COOKIE_SECURE=false for local/LAN HTTP testing
  --bind-loopback    Set BIND_HOST=127.0.0.1 for same-host reverse-proxy deployments
  --dry-run          Preview generated changes without writing to disk
  -h, --help         Show this help message and exit

Examples:
  # Standard first-time setup
  node scripts/init-env.mjs

  # Same-host Nginx/Caddy reverse-proxy setup (loopback binding + production origin)
  node scripts/init-env.mjs --bind-loopback --origin=https://desk.example.com

  # Local pure-HTTP quick test on a custom port (syncs PORT & CORS_ORIGINS automatically)
  node scripts/init-env.mjs --http-local --port=8080`);
}

function parsePortValue(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 1 and 65535`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 1 and 65535`);
  }
  return num;
}

function normalizeOriginList(raw) {
  const parts = String(raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('Invalid --origin value: expected at least one http:// or https:// origin');
  }
  const normalized = [];
  for (const part of parts) {
    if (part === '*' || part.includes('*')) {
      throw new Error(`Invalid --origin value "${part}": wildcard origins are forbidden`);
    }
    let parsed;
    try {
      parsed = new URL(part);
    } catch {
      throw new Error(`Invalid --origin URL: "${part}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `Invalid --origin protocol in "${part}": only http:// and https:// are allowed`,
      );
    }
    if (parsed.username || parsed.password) {
      throw new Error(`Invalid --origin URL "${part}": embedded credentials are forbidden`);
    }
    if (!normalized.includes(parsed.origin)) {
      normalized.push(parsed.origin);
    }
  }
  return normalized.join(',');
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    templatePath: path.join(rootDir, '.env.example'),
    outPath: path.join(rootDir, '.env'),
    port: null,
    origin: null,
    force: false,
    fillMissing: false,
    httpLocal: false,
    bindLoopback: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--force') {
      opts.force = true;
      continue;
    }
    if (arg === '--fill-missing') {
      opts.fillMissing = true;
      continue;
    }
    if (arg === '--http-local') {
      opts.httpLocal = true;
      continue;
    }
    if (arg === '--bind-loopback') {
      opts.bindLoopback = true;
      continue;
    }
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg.startsWith('--port=')) {
      opts.port = parsePortValue(arg.slice('--port='.length));
      continue;
    }
    if (arg === '--port' && i + 1 < argv.length) {
      i += 1;
      opts.port = parsePortValue(argv[i]);
      continue;
    }
    if (arg.startsWith('--origin=')) {
      opts.origin = normalizeOriginList(arg.slice('--origin='.length));
      continue;
    }
    if (arg === '--origin' && i + 1 < argv.length) {
      i += 1;
      opts.origin = normalizeOriginList(argv[i]);
      continue;
    }
    if (arg.startsWith('--template=')) {
      opts.templatePath = path.resolve(process.cwd(), arg.slice('--template='.length));
      continue;
    }
    if (arg === '--template' && i + 1 < argv.length) {
      i += 1;
      opts.templatePath = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (arg.startsWith('--out=')) {
      opts.outPath = path.resolve(process.cwd(), arg.slice('--out='.length));
      continue;
    }
    if (arg === '--out' && i + 1 < argv.length) {
      i += 1;
      opts.outPath = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    throw new Error(`Unknown argument: "${arg}" (pass --help for usage)`);
  }

  return opts;
}

export function generateSecretHex(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function setOrAppendEnvKey(lines, key, value, { onlyIfEmpty = false } = {}) {
  let found = false;
  let updated = false;
  const nextLines = lines.map((line) => {
    const match = line.match(new RegExp(`^\\s*${key}\\s*=(.*)$`));
    if (!match) return line;
    found = true;
    const current = match[1].trim();
    if (onlyIfEmpty && current.length > 0) {
      return line;
    }
    updated = true;
    return `${key}=${value}`;
  });

  if (!found) {
    nextLines.push(`${key}=${value}`);
    updated = true;
  }

  return { lines: nextLines, updated };
}

export function renderEnvContent(
  sourceText,
  {
    jwtSecret = generateSecretHex(32),
    onlyIfEmpty = false,
    httpLocal = false,
    bindLoopback = false,
    port = null,
    origin = null,
  } = {},
) {
  const normalized = sourceText.replace(/\r\n/g, '\n');
  const hadTrailingNewline = normalized.endsWith('\n');
  let lines = hadTrailingNewline ? normalized.slice(0, -1).split('\n') : normalized.split('\n');

  const changedKeys = [];

  const jwtRes = setOrAppendEnvKey(lines, 'JWT_SECRET', jwtSecret, { onlyIfEmpty });
  lines = jwtRes.lines;
  if (jwtRes.updated) changedKeys.push('JWT_SECRET');

  if (httpLocal) {
    const cookieRes = setOrAppendEnvKey(lines, 'COOKIE_SECURE', 'false');
    lines = cookieRes.lines;
    if (cookieRes.updated) changedKeys.push('COOKIE_SECURE');
  }

  if (bindLoopback) {
    const bindRes = setOrAppendEnvKey(lines, 'BIND_HOST', '127.0.0.1');
    lines = bindRes.lines;
    if (bindRes.updated) changedKeys.push('BIND_HOST');
  }

  const effectivePort = port !== null && port !== undefined ? parsePortValue(port) : null;
  if (effectivePort !== null) {
    const portRes = setOrAppendEnvKey(lines, 'PORT', String(effectivePort));
    lines = portRes.lines;
    if (portRes.updated) changedKeys.push('PORT');
  }

  const effectiveCorsOrigins =
    origin !== null && origin !== undefined
      ? normalizeOriginList(origin)
      : effectivePort !== null
        ? `http://localhost:${effectivePort},http://127.0.0.1:${effectivePort}`
        : null;

  if (effectiveCorsOrigins !== null) {
    const corsRes = setOrAppendEnvKey(lines, 'CORS_ORIGINS', effectiveCorsOrigins);
    lines = corsRes.lines;
    if (corsRes.updated) changedKeys.push('CORS_ORIGINS');
  }

  return {
    content: `${lines.join('\n')}\n`,
    changedKeys,
  };
}

export function extractEnvValue(content, key) {
  const match = String(content ?? '').match(new RegExp(`^\\s*${key}\\s*=(.*)$`, 'm'));
  return match ? match[1].trim() : null;
}

export function buildPostInitNotices(content, { origin = null } = {}) {
  const notices = [];
  const cookieSecure = (extractEnvValue(content, 'COOKIE_SECURE') ?? '').toLowerCase();
  const corsOrigins = extractEnvValue(content, 'CORS_ORIGINS') ?? '';
  const hasDefaultLocalhostOrigin =
    /(?:^|,)http:\/\/localhost:3000(?:,|$)/.test(corsOrigins) ||
    /(?:^|,)http:\/\/127\.0\.0\.1:3000(?:,|$)/.test(corsOrigins);

  if (!origin && cookieSecure === 'true' && hasDefaultLocalhostOrigin) {
    notices.push(
      '[init-env] NOTICE: COOKIE_SECURE=true while CORS_ORIGINS is still set to http://localhost:3000.\n' +
        '  - Local / LAN plain HTTP testing: re-run with `--http-local --force` (sets COOKIE_SECURE=false so browsers send login cookies over HTTP).\n' +
        '  - Production HTTPS behind reverse proxy: re-run with `--bind-loopback --origin=https://desk.example.com --force`.',
    );
  }

  const allowRegistration = (extractEnvValue(content, 'ALLOW_REGISTRATION') ?? '').toLowerCase();
  if (allowRegistration !== 'false') {
    notices.push(
      '[init-env] TIP: For personal self-hosted instances, set ALLOW_REGISTRATION=false (or MAX_USERS=1) in .env and restart after registering your first account.',
    );
  }

  return notices;
}

export function initEnvFile(options) {
  const {
    templatePath,
    outPath,
    force = false,
    fillMissing = false,
    httpLocal = false,
    bindLoopback = false,
    port = null,
    origin = null,
    dryRun = false,
  } = options;

  const targetExists = fs.existsSync(outPath);
  if (targetExists && !force && !fillMissing) {
    throw new Error(
      `Destination "${outPath}" already exists. Pass --fill-missing to populate an empty secret or --force to overwrite.`,
    );
  }

  const sourcePath = targetExists && fillMissing && !force ? outPath : templatePath;
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Template file not found: "${sourcePath}"`);
  }

  const sourceText = fs.readFileSync(sourcePath, 'utf8');
  const { content, changedKeys } = renderEnvContent(sourceText, {
    onlyIfEmpty: targetExists && fillMissing && !force,
    httpLocal,
    bindLoopback,
    port,
    origin,
  });

  if (!dryRun) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(outPath, 0o600);
      } catch {
        // Ignore unsupported chmod on virtual filesystems
      }
    }
  }

  const notices = buildPostInitNotices(content, { origin });

  return {
    outPath,
    sourcePath,
    changedKeys,
    dryRun,
    notices,
  };
}

function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[init-env] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    return;
  }

  try {
    const result = initEnvFile(opts);
    const relOut = path.relative(process.cwd(), result.outPath) || result.outPath;
    if (result.dryRun) {
      console.log(
        `[init-env] DRY RUN — Would write ${relOut} (updated keys: ${result.changedKeys.join(', ') || 'none'}).`,
      );
      for (const notice of result.notices) {
        console.log(notice);
      }
      return;
    }
    console.log(
      `[init-env] OK — Generated ${relOut} (updated keys: ${result.changedKeys.join(', ') || 'none'}).`,
    );
    for (const notice of result.notices) {
      console.log(notice);
    }
    console.log('[init-env] Next steps:');
    console.log('  1. Review CORS_ORIGINS / COOKIE_SECURE / BIND_HOST in .env as needed.');
    console.log('  2. Start with GHCR prebuilt image: docker compose up -d');
  } catch (err) {
    console.error(`[init-env] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
