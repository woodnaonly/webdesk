#!/usr/bin/env node
/**
 * Static cross-language shared constants parity verifier for WebDesk.
 *
 * Recursively scans TypeScript files under `packages/shared/src/` (supporting both `index.ts`
 * and extracted `constants.ts` / `contracts.ts` modules) and compares canonical protocol,
 * quota, and rate-limit constants against their Rust counterparts under `backend/src/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

function printHelp() {
  console.log(`WebDesk Cross-Language Shared Constants Parity Verifier

Usage:
  node scripts/check-shared-constants.mjs [--check] [--help]

Options:
  --check     Read-only verification mode (default behavior).
  -h, --help  Show this help message and exit.`);
}

/**
 * Safely evaluates simple integer constant expressions like `256 * 1024`, `10 * 1024 * 1024`,
 * or `262_144` without using `eval` or `new Function`.
 */
export function evalSafeIntExpr(rawExpr) {
  const cleaned = rawExpr
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/_/g, '')
    .trim();

  if (!cleaned || !/^[0-9+\-*\s()]+$/.test(cleaned)) {
    throw new Error(`Unsupported integer constant expression: "${rawExpr}"`);
  }

  // Tokenize numbers and + - * ( )
  const tokens = cleaned.match(/\d+|[+\-*()]/g);
  if (!tokens || tokens.join('') !== cleaned.replace(/\s+/g, '')) {
    throw new Error(`Malformed integer constant expression: "${rawExpr}"`);
  }

  let idx = 0;
  function parseAddSub() {
    let val = parseMul();
    while (idx < tokens.length && (tokens[idx] === '+' || tokens[idx] === '-')) {
      const op = tokens[idx];
      idx += 1;
      const rhs = parseMul();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }

  function parseMul() {
    let val = parseAtom();
    while (idx < tokens.length && tokens[idx] === '*') {
      idx += 1;
      val *= parseAtom();
    }
    return val;
  }

  function parseAtom() {
    const tok = tokens[idx];
    if (tok === '(') {
      idx += 1;
      const val = parseAddSub();
      if (tokens[idx] !== ')') {
        throw new Error(`Unclosed parenthesis in expression: "${rawExpr}"`);
      }
      idx += 1;
      return val;
    }
    if (!tok || !/^\d+$/.test(tok)) {
      throw new Error(`Unexpected token "${tok ?? '<EOF>'}" in expression: "${rawExpr}"`);
    }
    idx += 1;
    const num = Number.parseInt(tok, 10);
    if (!Number.isSafeInteger(num)) {
      throw new Error(`Integer overflow in expression: "${rawExpr}"`);
    }
    return num;
  }

  const result = parseAddSub();
  if (idx !== tokens.length) {
    throw new Error(`Unexpected trailing token "${tokens[idx]}" in expression: "${rawExpr}"`);
  }
  return result;
}

function walkFilesByExt(dirPath, ext, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkFilesByExt(fullPath, ext, out);
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      out.push(fullPath);
    }
  }
  return out;
}

function extractTsConstant(tsFiles, spec, baseDir) {
  const matches = [];
  for (const filePath of tsFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    const match = text.match(spec.tsRegex);
    if (match && match[1] !== undefined) {
      const value = spec.kind === 'number' ? evalSafeIntExpr(match[1]) : match[1];
      matches.push({
        file: path.relative(baseDir, filePath).split(path.sep).join('/'),
        value,
      });
    }
  }
  if (matches.length === 0) {
    throw new Error(
      `Failed to extract TypeScript constant "${spec.name}" under packages/shared/src/`,
    );
  }
  const first = matches[0];
  for (let i = 1; i < matches.length; i += 1) {
    if (matches[i].value !== first.value) {
      throw new Error(
        `Inconsistent TypeScript definitions for "${spec.name}": ${first.file} (${first.value}) !== ${matches[i].file} (${matches[i].value})`,
      );
    }
  }
  return first;
}

function extractRustConstant(rustFiles, spec, baseDir) {
  const matches = [];
  for (const filePath of rustFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    const m = text.match(spec.rustRegex);
    if (m && m[1] !== undefined) {
      const value = spec.kind === 'number' ? evalSafeIntExpr(m[1]) : m[1];
      matches.push({
        file: path.relative(baseDir, filePath).split(path.sep).join('/'),
        value,
      });
    }
  }
  if (matches.length === 0) {
    throw new Error(
      `Failed to locate Rust constant for "${spec.name}" (${spec.rustNames.join(' / ')}) under backend/src/`,
    );
  }
  // Ensure multiple Rust definitions (if any) agree with each other
  const first = matches[0];
  for (let i = 1; i < matches.length; i += 1) {
    if (matches[i].value !== first.value) {
      throw new Error(
        `Inconsistent Rust definitions for "${spec.name}": ${first.file} (${first.value}) !== ${matches[i].file} (${matches[i].value})`,
      );
    }
  }
  return first;
}

export const SHARED_CONSTANT_SPECS = [
  // Protocol & Identity Constants
  {
    name: 'DEFAULT_EXTENSION_ID',
    kind: 'string',
    tsRegex: /\bexport\s+const\s+DEFAULT_EXTENSION_ID\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['DEFAULT_EXTENSION_ID'],
    rustRegex: /\bconst\s+DEFAULT_EXTENSION_ID\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  {
    name: 'AUTH_COOKIE_NAME',
    kind: 'string',
    tsRegex: /\bexport\s+const\s+AUTH_COOKIE_NAME\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['AUTH_COOKIE_NAME'],
    rustRegex: /\bconst\s+AUTH_COOKIE_NAME\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  {
    name: 'REQUEST_ID_HEADER',
    kind: 'string',
    tsRegex: /\bexport\s+const\s+REQUEST_ID_HEADER\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['REQUEST_ID_HEADER_NAME', 'REQUEST_ID_HEADER'],
    rustRegex: /\bconst\s+(?:REQUEST_ID_HEADER_NAME|REQUEST_ID_HEADER)\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  // Quota & Body Size Limits
  {
    name: 'DEFAULT_MAX_UPLOAD_QUOTA_MB',
    kind: 'number',
    tsRegex: /\bDEFAULT_MAX_UPLOAD_QUOTA_MB\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_MAX_UPLOAD_QUOTA_MB'],
    rustRegex: /\bconst\s+DEFAULT_MAX_UPLOAD_QUOTA_MB\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SINGLE_UPLOAD_BYTES',
    kind: 'number',
    tsRegex: /\bMAX_SINGLE_UPLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_UPLOAD_BYTES', 'MAX_SINGLE_UPLOAD_BYTES'],
    rustRegex: /\bconst\s+(?:MAX_UPLOAD_BYTES|MAX_SINGLE_UPLOAD_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SVG_UPLOAD_BYTES',
    kind: 'number',
    tsRegex: /\bMAX_SVG_UPLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SVG_UPLOAD_BYTES'],
    rustRegex: /\bconst\s+MAX_SVG_UPLOAD_BYTES\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'UPLOAD_ROUTE_BODY_LIMIT_BYTES',
    kind: 'number',
    tsRegex: /\bUPLOAD_ROUTE_BODY_LIMIT_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['UPLOAD_BODY_LIMIT_BYTES', 'UPLOAD_ROUTE_BODY_LIMIT_BYTES'],
    rustRegex:
      /\bconst\s+(?:UPLOAD_BODY_LIMIT_BYTES|UPLOAD_ROUTE_BODY_LIMIT_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'JSON_BODY_LIMIT_BYTES',
    kind: 'number',
    tsRegex: /\bJSON_BODY_LIMIT_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['JSON_API_BODY_LIMIT_BYTES', 'JSON_BODY_LIMIT_BYTES'],
    rustRegex:
      /\bconst\s+(?:JSON_API_BODY_LIMIT_BYTES|JSON_BODY_LIMIT_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SHARE_PAYLOAD_BYTES',
    kind: 'number',
    tsRegex: /\bMAX_SHARE_PAYLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SHARE_CONFIG_BYTES', 'MAX_SHARE_PAYLOAD_BYTES'],
    rustRegex:
      /\bconst\s+(?:MAX_SHARE_CONFIG_BYTES|MAX_SHARE_PAYLOAD_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_MANUAL_BACKUPS',
    kind: 'number',
    tsRegex: /\bMAX_MANUAL_BACKUPS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_MANUAL_BACKUPS_PER_USER', 'MAX_MANUAL_BACKUPS'],
    rustRegex:
      /\bconst\s+(?:MAX_MANUAL_BACKUPS_PER_USER|MAX_MANUAL_BACKUPS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_AUTO_BACKUPS',
    kind: 'number',
    tsRegex: /\bMAX_AUTO_BACKUPS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_AUTO_BACKUPS_PER_USER', 'MAX_AUTO_BACKUPS'],
    rustRegex:
      /\bconst\s+(?:MAX_AUTO_BACKUPS_PER_USER|MAX_AUTO_BACKUPS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  // Rate Limit Baselines
  {
    name: 'AI_CHAT_PER_MIN',
    kind: 'number',
    tsRegex: /\bAI_CHAT_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_AI_CHAT_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+DEFAULT_AI_CHAT_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'DIRECTORY_PROXY_PER_MIN',
    kind: 'number',
    tsRegex: /\bDIRECTORY_PROXY_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_REGISTER_PER_MIN',
    kind: 'number',
    tsRegex: /\bAUTH_REGISTER_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_REGISTERS_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_REGISTERS_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_LOGIN_ACCOUNT_FAILURES_5M',
    kind: 'number',
    tsRegex: /\bAUTH_LOGIN_ACCOUNT_FAILURES_5M\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_LOGIN_FAILURES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_LOGIN_FAILURES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_LOGIN_IP_FAILURES_5M',
    kind: 'number',
    tsRegex: /\bAUTH_LOGIN_IP_FAILURES_5M\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_LOGIN_IP_FAILURES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_LOGIN_IP_FAILURES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SHARE_CREATE_PER_HOUR',
    kind: 'number',
    tsRegex: /\bSHARE_CREATE_PER_HOUR\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SHARES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_SHARES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SHARE_READ_PER_MIN',
    kind: 'number',
    tsRegex: /\bSHARE_READ_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['SHARE_GET_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+SHARE_GET_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SEARCH_TRANSLATE_PER_MIN',
    kind: 'number',
    tsRegex: /\bSEARCH_TRANSLATE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['TRANSLATE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+TRANSLATE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SEARCH_SUGGEST_PER_MIN',
    kind: 'number',
    tsRegex: /\bSEARCH_SUGGEST_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['SUGGEST_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+SUGGEST_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
];

export function verifySharedConstants(baseDir = rootDir, specs = SHARED_CONSTANT_SPECS) {
  const sharedSrcDir = path.join(baseDir, 'packages', 'shared', 'src');
  const backendSrcDir = path.join(baseDir, 'backend', 'src');

  if (!fs.existsSync(sharedSrcDir)) {
    throw new Error(`Missing shared source directory: ${sharedSrcDir}`);
  }
  if (!fs.existsSync(backendSrcDir)) {
    throw new Error(`Missing backend source directory: ${backendSrcDir}`);
  }

  const tsFiles = walkFilesByExt(sharedSrcDir, '.ts');
  if (tsFiles.length === 0) {
    throw new Error(`No TypeScript files found under: ${sharedSrcDir}`);
  }
  const rustFiles = walkFilesByExt(backendSrcDir, '.rs');
  const errors = [];
  const verified = [];

  for (const spec of specs) {
    try {
      const tsMatch = extractTsConstant(tsFiles, spec, baseDir);
      const rustMatch = extractRustConstant(rustFiles, spec, baseDir);
      if (tsMatch.value !== rustMatch.value) {
        errors.push(
          `Constant drift for "${spec.name}": ${tsMatch.file} (${JSON.stringify(tsMatch.value)}) !== ${rustMatch.file} (${JSON.stringify(rustMatch.value)})`,
        );
      } else {
        verified.push({
          name: spec.name,
          value: tsMatch.value,
          tsFile: tsMatch.file,
          rustFile: rustMatch.file,
        });
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { ok: errors.length === 0, errors, verified };
}

function runMain() {
  const args = new Set(process.argv.slice(2));
  if (args.has('-h') || args.has('--help')) {
    printHelp();
    return;
  }

  for (const arg of args) {
    if (arg !== '--check') {
      console.error(
        `[check-shared-constants] ERROR: Unknown argument "${arg}" (pass --help for usage).`,
      );
      process.exit(1);
    }
  }

  const result = verifySharedConstants(rootDir);
  if (!result.ok) {
    console.error(`[check-shared-constants] FAILED with ${result.errors.length} issue(s):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const summary = result.verified
    .map((item) => `${item.name}=${JSON.stringify(item.value)}`)
    .join(', ');
  console.log(
    `[check-shared-constants] OK — Verified ${result.verified.length} cross-language shared constants: ${summary}.`,
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
