#!/usr/bin/env node
/**
 * Zero-dependency cross-platform `.env` initializer for WebDesk Docker Compose deployments.
 *
 * Generates `.env` from `.env.example` with cryptographically strong, distinct 32-byte
 * (64-hex) `JWT_SECRET` and `AI_ENCRYPTION_KEY` values — replacing non-portable `sed -i`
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
  --force            Overwrite an existing destination .env file
  --fill-missing     If destination .env already exists, only fill blank JWT_SECRET / AI_ENCRYPTION_KEY
  --http-local       Set COOKIE_SECURE=false for local/LAN HTTP testing
  --bind-loopback    Set BIND_HOST=127.0.0.1 for same-host reverse-proxy deployments
  --dry-run          Preview generated changes without writing to disk
  -h, --help         Show this help message and exit

Examples:
  # Standard first-time setup
  node scripts/init-env.mjs

  # Same-host Nginx/Caddy reverse-proxy setup (loopback port binding)
  node scripts/init-env.mjs --bind-loopback

  # Local pure-HTTP quick test
  node scripts/init-env.mjs --http-local`);
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    templatePath: path.join(rootDir, '.env.example'),
    outPath: path.join(rootDir, '.env'),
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
    aiEncryptionKey = generateSecretHex(32),
    onlyIfEmpty = false,
    httpLocal = false,
    bindLoopback = false,
  } = {},
) {
  let effectiveAiKey = aiEncryptionKey;
  while (effectiveAiKey === jwtSecret) {
    effectiveAiKey = generateSecretHex(32);
  }

  const normalized = sourceText.replace(/\r\n/g, '\n');
  const hadTrailingNewline = normalized.endsWith('\n');
  let lines = hadTrailingNewline ? normalized.slice(0, -1).split('\n') : normalized.split('\n');

  const changedKeys = [];

  const jwtRes = setOrAppendEnvKey(lines, 'JWT_SECRET', jwtSecret, { onlyIfEmpty });
  lines = jwtRes.lines;
  if (jwtRes.updated) changedKeys.push('JWT_SECRET');

  const aiRes = setOrAppendEnvKey(lines, 'AI_ENCRYPTION_KEY', effectiveAiKey, { onlyIfEmpty });
  lines = aiRes.lines;
  if (aiRes.updated) changedKeys.push('AI_ENCRYPTION_KEY');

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

  return {
    content: `${lines.join('\n')}\n`,
    changedKeys,
  };
}

export function initEnvFile(options) {
  const {
    templatePath,
    outPath,
    force = false,
    fillMissing = false,
    httpLocal = false,
    bindLoopback = false,
    dryRun = false,
  } = options;

  const targetExists = fs.existsSync(outPath);
  if (targetExists && !force && !fillMissing) {
    throw new Error(
      `Destination "${outPath}" already exists. Pass --fill-missing to populate empty secrets or --force to overwrite.`,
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

  return {
    outPath,
    sourcePath,
    changedKeys,
    dryRun,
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
      return;
    }
    console.log(
      `[init-env] OK — Generated ${relOut} (updated keys: ${result.changedKeys.join(', ') || 'none'}).`,
    );
    console.log('[init-env] Next steps:');
    console.log('  1. Review CORS_ORIGINS / COOKIE_SECURE / BIND_HOST in .env as needed.');
    console.log('  2. Start with GHCR prebuilt image: docker compose up -d');
  } catch (err) {
    console.error(`[init-env] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
