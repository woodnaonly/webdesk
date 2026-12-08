#!/usr/bin/env node
/**
 * Static cross-language shared constants parity verifier for WebDesk.
 *
 * Compares canonical constants in `packages/shared/src/index.ts` against their Rust counterparts
 * in `backend/src/` (recursively scanning `.rs` files so module splits like `upload.rs` ->
 * `upload/mod.rs` + `upload/svg.rs` remain seamlessly supported).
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

function walkRustFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkRustFiles(fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      out.push(fullPath);
    }
  }
  return out;
}

function extractTsConstant(tsText, spec) {
  const match = tsText.match(spec.tsRegex);
  if (!match || match[1] === undefined) {
    throw new Error(`Failed to extract TypeScript constant "${spec.name}" from packages/shared/src/index.ts`);
  }
  return spec.kind === 'number' ? evalSafeIntExpr(match[1]) : match[1];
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

const SHARED_CONSTANT_SPECS = [
  {
    name: 'DEFAULT_EXTENSION_ID',
    kind: 'string',
    tsRegex: /\bexport\s+const\s+DEFAULT_EXTENSION_ID\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['DEFAULT_EXTENSION_ID'],
    rustRegex: /\bconst\s+DEFAULT_EXTENSION_ID\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  {
    name: 'MAX_SVG_UPLOAD_BYTES',
    kind: 'number',
    tsRegex: /\bMAX_SVG_UPLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SVG_UPLOAD_BYTES'],
    rustRegex: /\bconst\s+MAX_SVG_UPLOAD_BYTES\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_MANUAL_BACKUPS',
    kind: 'number',
    tsRegex: /\bMAX_MANUAL_BACKUPS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_MANUAL_BACKUPS_PER_USER', 'MAX_MANUAL_BACKUPS'],
    rustRegex: /\bconst\s+(?:MAX_MANUAL_BACKUPS_PER_USER|MAX_MANUAL_BACKUPS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
];

export function verifySharedConstants(baseDir = rootDir) {
  const sharedIndexPath = path.join(baseDir, 'packages', 'shared', 'src', 'index.ts');
  const backendSrcDir = path.join(baseDir, 'backend', 'src');

  if (!fs.existsSync(sharedIndexPath)) {
    throw new Error(`Missing shared constants source: ${sharedIndexPath}`);
  }
  if (!fs.existsSync(backendSrcDir)) {
    throw new Error(`Missing backend source directory: ${backendSrcDir}`);
  }

  const tsText = fs.readFileSync(sharedIndexPath, 'utf8');
  const rustFiles = walkRustFiles(backendSrcDir);
  const errors = [];
  const verified = [];

  for (const spec of SHARED_CONSTANT_SPECS) {
    try {
      const tsValue = extractTsConstant(tsText, spec);
      const rustMatch = extractRustConstant(rustFiles, spec, baseDir);
      if (tsValue !== rustMatch.value) {
        errors.push(
          `Constant drift for "${spec.name}": packages/shared/src/index.ts (${JSON.stringify(tsValue)}) !== ${rustMatch.file} (${JSON.stringify(rustMatch.value)})`,
        );
      } else {
        verified.push({ name: spec.name, value: tsValue, rustFile: rustMatch.file });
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
    .map((item) => `${item.name}=${JSON.stringify(item.value)} (${item.rustFile})`)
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
