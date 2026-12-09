#!/usr/bin/env node
/**
 * Static cross-language shared constants parity verifier for WebDesk.
 *
 * Uses `packages/shared/constants.json` as the single cross-language canonical source of truth:
 * 1. Verifies `packages/shared/src/constants.ts` strictly matches `packages/shared/constants.json`.
 * 2. Verifies Rust constants and domain enumerations under `backend/src/` match `constants.json`
 *    (plus `DIRECTORY_FALLBACK_COLORS` in `packages/shared/src/palette.ts`) using a brace-depth
 *    balanced block scanner (no fragile indentation-dependent closing-brace regexes).
 * 3. Verifies `extension/src/preload/` storage key usage and `frontend`/`extension` runtime
 *    dependency parity.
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

function isIdentChar(ch) {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

/**
 * Extracts the inner text of a `{ ... }` block starting at `openBraceIndex` using brace-depth
 * balancing while skipping comments (`//`, nested `/* ... *\/`), quoted strings (`"..."`, `'...'`),
 * and Rust raw string literals (`r#"..."#`). Completely independent of source indentation.
 */
export function extractBalancedBraceBlock(source, openBraceIndex) {
  if (
    typeof source !== 'string' ||
    !Number.isInteger(openBraceIndex) ||
    openBraceIndex < 0 ||
    source[openBraceIndex] !== '{'
  ) {
    return null;
  }

  let depth = 0;
  let i = openBraceIndex;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Line comment //
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment /* ... */ (supports Rust nested block comments)
    if (ch === '/' && next === '*') {
      let commentDepth = 1;
      i += 2;
      while (i < len && commentDepth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          commentDepth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          commentDepth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Rust raw string literal: r"...", r#"..."#, br#"..."#
    if ((ch === 'r' || (ch === 'b' && next === 'r')) && !isIdentChar(source[i - 1])) {
      let j = ch === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      while (j < len && source[j] === '#') {
        hashes += 1;
        j += 1;
      }
      if (j < len && source[j] === '"') {
        j += 1;
        const closeSeq = `"${'#'.repeat(hashes)}`;
        const endIdx = source.indexOf(closeSeq, j);
        if (endIdx === -1) {
          return null;
        }
        i = endIdx + closeSeq.length;
        continue;
      }
    }

    // Double-quoted string literal
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Single-quoted char literal ('x', '\n', '\'') or TS single-quoted string
    // Avoid misreading Rust lifetimes (`'a`, `'static`, `,'b`, `('a`) or loop labels (`'outer: loop`)
    // as unclosed strings while preserving TS single-quoted strings like `fn('hello } world')`.
    if (ch === "'") {
      if (i + 1 < len && source[i + 1] === '\\') {
        // Escaped char literal like `'\''` or `'\x7f'` or `'\u{1234}'`
        let j = i + 2;
        while (j < len && source[j] !== "'" && source[j] !== '\n' && j - i <= 12) {
          j += 1;
        }
        if (j < len && source[j] === "'") {
          i = j + 1;
          continue;
        }
      } else if (i + 2 < len && source[i + 2] === "'") {
        // Single-char literal like `'{'` or `'}'`
        i += 3;
        continue;
      } else {
        const prevCh = source[i - 1] ?? '';
        let identEnd = i + 1;
        if (identEnd < len && /[A-Za-z_]/.test(source[identEnd])) {
          identEnd += 1;
          while (identEnd < len && isIdentChar(source[identEnd])) {
            identEnd += 1;
          }
        }
        const hasIdent = identEnd > i + 1;
        const afterIdent = identEnd < len ? source[identEnd] : '';
        let lineScan = i - 1;
        while (lineScan >= 0 && (source[lineScan] === ' ' || source[lineScan] === '\t')) {
          lineScan -= 1;
        }
        const prevNonSpace = lineScan >= 0 ? source[lineScan] : '';
        const prevIsLineOrBlockStart =
          lineScan < 0 ||
          prevNonSpace === '\n' ||
          prevNonSpace === '\r' ||
          prevNonSpace === '{' ||
          prevNonSpace === ';';
        const isLifetimeBoundary =
          afterIdent === ',' ||
          afterIdent === '>' ||
          afterIdent === ')' ||
          afterIdent === ':' ||
          afterIdent === '+' ||
          afterIdent === ';' ||
          afterIdent === '\n' ||
          afterIdent === '\r' ||
          afterIdent === '';

        const looksLikeRustLifetime =
          hasIdent &&
          afterIdent !== "'" &&
          (prevCh === '&' ||
            prevCh === '<' ||
            prevCh === '+' ||
            (prevIsLineOrBlockStart && afterIdent === ':') ||
            ((prevCh === ',' || prevCh === '(' || prevCh === ':' || prevCh === ' ') &&
              isLifetimeBoundary));

        if (looksLikeRustLifetime) {
          i = identEnd;
          continue;
        }

        let j = i + 1;
        while (j < len && source[j] !== "'" && source[j] !== '\n') {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          j += 1;
        }
        if (j < len && source[j] === "'") {
          i = j + 1;
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex + 1, i);
      }
    }

    i += 1;
  }

  return null;
}

/**
 * Finds the first match of `openingRegex` (whose matched text must end with `{`)
 * and returns the brace-balanced inner block text.
 */
export function extractBlockAfterRegex(source, openingRegex) {
  const match = openingRegex.exec(source);
  if (!match) return null;
  const openBraceIndex = match.index + match[0].length - 1;
  return extractBalancedBraceBlock(source, openBraceIndex);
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

function stripCommentsPreservingQuotedStrings(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      let commentDepth = 1;
      i += 2;
      while (i < len && commentDepth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          commentDepth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          commentDepth -= 1;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          out += source[i] + source[i + 1];
          i += 2;
          continue;
        }
        out += source[i];
        if (source[i] === quote || source[i] === '\n') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function extractQuotedStrings(block) {
  const uncommented = stripCommentsPreservingQuotedStrings(String(block ?? ''));
  const items = [];
  const itemRegex = /['"]([^'"]+)['"]/g;
  let m = itemRegex.exec(uncommented);
  while (m) {
    items.push(m[1]);
    m = itemRegex.exec(uncommented);
  }
  return items;
}

function normalizeSetValues(items, { caseInsensitive = false } = {}) {
  const normalized = items.map((item) => (caseInsensitive ? item.toUpperCase() : item));
  return [...new Set(normalized)].sort();
}

function valuesEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((val, idx) => val === b[idx]);
  }
  return a === b;
}

function getNestedJsonValue(obj, keyPath) {
  let cursor = obj;
  for (const seg of keyPath) {
    if (!cursor || typeof cursor !== 'object' || !Object.hasOwn(cursor, seg)) {
      return undefined;
    }
    cursor = cursor[seg];
  }
  return cursor;
}

function parseTsNumericObjectMap(tsSource, constName) {
  const body = extractBlockAfterRegex(
    tsSource,
    new RegExp(`\\bexport\\s+const\\s+${constName}\\s*=\\s*\\{`),
  );
  if (body === null) return null;
  const uncommented = stripCommentsPreservingQuotedStrings(body);
  const map = new Map();
  const entryRe = /^\s*([A-Z0-9_]+)\s*:\s*([^,\n}]+?)\s*,?\s*$/gm;
  let m = entryRe.exec(uncommented);
  while (m) {
    map.set(m[1], evalSafeIntExpr(m[2]));
    m = entryRe.exec(uncommented);
  }
  return map;
}

function parseTsStringObjectMap(tsSource, constName) {
  const body = extractBlockAfterRegex(
    tsSource,
    new RegExp(`\\bexport\\s+const\\s+${constName}\\s*=\\s*\\{`),
  );
  if (body === null) return null;
  const uncommented = stripCommentsPreservingQuotedStrings(body);
  const map = new Map();
  const entryRe = /^\s*([A-Z0-9_]+)\s*:\s*['"]([^'"]+)['"]\s*,?\s*$/gm;
  let m = entryRe.exec(uncommented);
  while (m) {
    map.set(m[1], m[2]);
    m = entryRe.exec(uncommented);
  }
  return map;
}

function parseTsStringArray(tsSource, constName) {
  const regex = new RegExp(
    `\\bexport\\s+const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as\\s+const`,
  );
  const match = tsSource.match(regex);
  if (!match) return null;
  return extractQuotedStrings(match[1]);
}

function parseTsScalarString(tsSource, constName) {
  const regex = new RegExp(`\\bexport\\s+const\\s+${constName}\\s*=\\s*['"]([^'"]+)['"]`);
  const match = tsSource.match(regex);
  return match ? match[1] : null;
}

function parseTsScalarNumber(tsSource, constName) {
  const regex = new RegExp(
    `\\bexport\\s+const\\s+${constName}\\s*=\\s*([^;\\n]+?)(?:\\s+as\\s+const)?\\s*;`,
  );
  const match = tsSource.match(regex);
  return match ? evalSafeIntExpr(match[1]) : null;
}

/**
 * Verifies that `packages/shared/src/constants.ts` is 100% synchronized with the canonical
 * `packages/shared/constants.json` across protocol constants, error code maps, enumerations,
 * defaults, rate-limit baselines, and quota limits.
 */
export function verifyConstantsJsonParity(baseDir = rootDir) {
  const jsonPath = path.join(baseDir, 'packages', 'shared', 'constants.json');
  const tsPath = path.join(baseDir, 'packages', 'shared', 'src', 'constants.ts');
  const errors = [];
  let checkedCount = 0;

  if (!fs.existsSync(jsonPath)) {
    return {
      ok: false,
      errors: [`Missing canonical constants source: ${jsonPath}`],
      checkedCount: 0,
      constantsJson: null,
    };
  }
  if (!fs.existsSync(tsPath)) {
    return {
      ok: false,
      errors: [`Missing TypeScript constants module: ${tsPath}`],
      checkedCount: 0,
      constantsJson: null,
    };
  }

  let constantsJson;
  try {
    constantsJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Failed to parse packages/shared/constants.json: ${err instanceof Error ? err.message : String(err)}`,
      ],
      checkedCount: 0,
      constantsJson: null,
    };
  }

  const tsText = fs.readFileSync(tsPath, 'utf8');

  const compareScalarString = (section, key, expected) => {
    checkedCount += 1;
    const actual = parseTsScalarString(tsText, key);
    if (actual !== expected) {
      errors.push(
        `constants.json <-> constants.ts drift for ${section}.${key}: constants.json (${JSON.stringify(expected)}) !== constants.ts (${JSON.stringify(actual)})`,
      );
    }
  };

  const compareScalarNumber = (section, key, expected) => {
    checkedCount += 1;
    const actual = parseTsScalarNumber(tsText, key);
    if (actual !== expected) {
      errors.push(
        `constants.json <-> constants.ts drift for ${section}.${key}: constants.json (${JSON.stringify(expected)}) !== constants.ts (${JSON.stringify(actual)})`,
      );
    }
  };

  const compareStringArray = (section, key, expected) => {
    checkedCount += 1;
    const actual = parseTsStringArray(tsText, key);
    if (!actual || !valuesEqual(actual, expected)) {
      errors.push(
        `constants.json <-> constants.ts drift for ${section}.${key}: constants.json (${JSON.stringify(expected)}) !== constants.ts (${JSON.stringify(actual)})`,
      );
    }
  };

  const compareNumericObject = (section, tsConstName, expectedObj) => {
    const actualMap = parseTsNumericObjectMap(tsText, tsConstName);
    if (!actualMap) {
      errors.push(
        `Failed to extract "${tsConstName}" object from packages/shared/src/constants.ts`,
      );
      return;
    }
    const expectedEntries = Object.entries(expectedObj ?? {});
    const allKeys = new Set([...expectedEntries.map(([k]) => k), ...actualMap.keys()]);
    for (const key of [...allKeys].sort()) {
      checkedCount += 1;
      const expectedVal = expectedObj?.[key];
      const actualVal = actualMap.get(key);
      if (expectedVal === undefined) {
        errors.push(
          `constants.ts ${tsConstName}.${key} (${actualVal}) is missing from packages/shared/constants.json (${section})`,
        );
      } else if (actualVal === undefined) {
        errors.push(
          `constants.json ${section}.${key} (${expectedVal}) is missing from ${tsConstName} in packages/shared/src/constants.ts`,
        );
      } else if (actualVal !== expectedVal) {
        errors.push(
          `constants.json <-> constants.ts drift for ${section}.${key}: constants.json (${expectedVal}) !== ${tsConstName}.${key} (${actualVal})`,
        );
      }
    }
  };

  const compareStringObject = (section, tsConstName, expectedObj) => {
    const actualMap = parseTsStringObjectMap(tsText, tsConstName);
    if (!actualMap) {
      errors.push(
        `Failed to extract "${tsConstName}" string object from packages/shared/src/constants.ts`,
      );
      return;
    }
    const expectedEntries = Object.entries(expectedObj ?? {});
    const allKeys = new Set([...expectedEntries.map(([k]) => k), ...actualMap.keys()]);
    for (const key of [...allKeys].sort()) {
      checkedCount += 1;
      const expectedVal = expectedObj?.[key];
      const actualVal = actualMap.get(key);
      if (expectedVal === undefined) {
        errors.push(
          `constants.ts ${tsConstName}.${key} (${JSON.stringify(actualVal)}) is missing from packages/shared/constants.json (${section})`,
        );
      } else if (actualVal === undefined) {
        errors.push(
          `constants.json ${section}.${key} (${JSON.stringify(expectedVal)}) is missing from ${tsConstName} in packages/shared/src/constants.ts`,
        );
      } else if (actualVal !== expectedVal) {
        errors.push(
          `constants.json <-> constants.ts drift for ${section}.${key}: constants.json (${JSON.stringify(expectedVal)}) !== ${tsConstName}.${key} (${JSON.stringify(actualVal)})`,
        );
      }
    }
  };

  // 1. protocol
  if (constantsJson.protocol && typeof constantsJson.protocol === 'object') {
    for (const [key, val] of Object.entries(constantsJson.protocol)) {
      if (typeof val === 'string') {
        compareScalarString('protocol', key, val);
      } else if (typeof val === 'number') {
        compareScalarNumber('protocol', key, val);
      } else if (val && typeof val === 'object' && !Array.isArray(val)) {
        const values = Object.values(val);
        if (values.length > 0 && values.every((v) => typeof v === 'string')) {
          compareStringObject(`protocol.${key}`, key, val);
        } else {
          compareNumericObject(`protocol.${key}`, key, val);
        }
      }
    }
  }

  // 2. enums
  if (constantsJson.enums && typeof constantsJson.enums === 'object') {
    for (const [key, val] of Object.entries(constantsJson.enums)) {
      if (Array.isArray(val)) {
        compareStringArray('enums', key, val);
      }
    }
  }

  // 3. defaults
  if (constantsJson.defaults && typeof constantsJson.defaults === 'object') {
    for (const [key, val] of Object.entries(constantsJson.defaults)) {
      if (typeof val === 'string') {
        compareScalarString('defaults', key, val);
      } else if (Array.isArray(val)) {
        compareStringArray('defaults', key, val);
      }
    }
  }

  // 4. rateLimits -> RATE_LIMIT_DEFAULTS
  if (constantsJson.rateLimits && typeof constantsJson.rateLimits === 'object') {
    compareNumericObject('rateLimits', 'RATE_LIMIT_DEFAULTS', constantsJson.rateLimits);
  }

  // 5. quotas -> QUOTA_LIMITS
  if (constantsJson.quotas && typeof constantsJson.quotas === 'object') {
    compareNumericObject('quotas', 'QUOTA_LIMITS', constantsJson.quotas);
  }

  return { ok: errors.length === 0, errors, checkedCount, constantsJson };
}

function extractTsConstant(tsFiles, spec, baseDir) {
  const matches = [];
  for (const filePath of tsFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    let value;
    if (typeof spec.tsExtract === 'function') {
      value = spec.tsExtract(text);
    } else {
      const match = text.match(spec.tsRegex);
      if (match && match[1] !== undefined) {
        if (spec.kind === 'number') {
          value = evalSafeIntExpr(match[1]);
        } else if (spec.kind === 'set') {
          value = normalizeSetValues(extractQuotedStrings(match[1]), spec.setOptions);
        } else {
          value = match[1];
        }
      }
    }
    if (value !== undefined && value !== null) {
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
    if (!valuesEqual(matches[i].value, first.value)) {
      throw new Error(
        `Inconsistent TypeScript definitions for "${spec.name}": ${first.file} (${JSON.stringify(first.value)}) !== ${matches[i].file} (${JSON.stringify(matches[i].value)})`,
      );
    }
  }
  return first;
}

function extractRustConstant(rustFiles, spec, baseDir) {
  const matches = [];
  for (const filePath of rustFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    let value;
    if (typeof spec.rustExtract === 'function') {
      value = spec.rustExtract(text);
    } else {
      const m = text.match(spec.rustRegex);
      if (m && m[1] !== undefined) {
        if (spec.kind === 'number') {
          value = evalSafeIntExpr(m[1]);
        } else if (spec.kind === 'set') {
          value = normalizeSetValues(extractQuotedStrings(m[1]), spec.setOptions);
        } else {
          value = m[1];
        }
      }
    }
    if (value !== undefined && value !== null) {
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
    if (!valuesEqual(matches[i].value, first.value)) {
      throw new Error(
        `Inconsistent Rust definitions for "${spec.name}": ${first.file} (${JSON.stringify(first.value)}) !== ${matches[i].file} (${JSON.stringify(matches[i].value)})`,
      );
    }
  }
  return first;
}

function resolveCanonicalFromJson(constantsJson, spec) {
  if (!spec.jsonPath) return undefined;
  const raw = getNestedJsonValue(constantsJson, spec.jsonPath);
  if (raw === undefined) {
    throw new Error(
      `Missing canonical key "${spec.jsonPath.join('.')}" in packages/shared/constants.json for "${spec.name}"`,
    );
  }
  if (typeof spec.jsonTransform === 'function') {
    return spec.jsonTransform(raw);
  }
  if (spec.kind === 'set') {
    const list = Array.isArray(raw) ? raw : Object.keys(raw);
    return normalizeSetValues(list, spec.setOptions);
  }
  return raw;
}

export const SHARED_CONSTANT_SPECS = [
  // Protocol & Identity Constants
  {
    name: 'API_BASE_PATH',
    kind: 'string',
    jsonPath: ['protocol', 'API_BASE_PATH'],
    tsRegex: /\bexport\s+const\s+API_BASE_PATH\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['API_BASE_PATH', 'build_router(.nest("/api/v1"))'],
    rustExtract(text) {
      const constMatch = text.match(/\bconst\s+API_BASE_PATH\s*:\s*&str\s*=\s*"([^"]+)"\s*;/);
      if (constMatch) return constMatch[1];
      const nestMatch = text.match(/\.nest\(\s*"([^"]+)"\s*,\s*routes::api_router\(\)\s*\)/);
      return nestMatch ? nestMatch[1] : null;
    },
  },
  {
    name: 'UPLOADS_BASE_PATH',
    kind: 'string',
    jsonPath: ['protocol', 'UPLOADS_BASE_PATH'],
    tsRegex: /\bexport\s+const\s+UPLOADS_BASE_PATH\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['UPLOADS_BASE_PATH', 'build_router(.nest("/uploads"))'],
    rustExtract(text) {
      const constMatch = text.match(/\bconst\s+UPLOADS_BASE_PATH\s*:\s*&str\s*=\s*"([^"]+)"\s*;/);
      if (constMatch) return constMatch[1];
      const nestMatch = text.match(/\.nest\(\s*"([^"]+)"\s*,\s*upload_router\s*\)/);
      return nestMatch ? nestMatch[1] : null;
    },
  },
  {
    name: 'DEFAULT_EXTENSION_ID',
    kind: 'string',
    jsonPath: ['defaults', 'DEFAULT_EXTENSION_ID'],
    tsRegex: /\bexport\s+const\s+DEFAULT_EXTENSION_ID\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['DEFAULT_EXTENSION_ID'],
    rustRegex: /\bconst\s+DEFAULT_EXTENSION_ID\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  {
    name: 'DEFAULT_TRUSTED_PROXIES',
    kind: 'set',
    jsonPath: ['defaults', 'DEFAULT_TRUSTED_PROXIES'],
    tsRegex: /\bexport\s+const\s+DEFAULT_TRUSTED_PROXIES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['DEFAULT_TRUSTED_PROXIES', 'default_trusted_proxies()'],
    rustExtract(text) {
      const constMatch = text.match(
        /\bconst\s+DEFAULT_TRUSTED_PROXIES\s*:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\]\s*;/,
      );
      if (constMatch) {
        return normalizeSetValues(extractQuotedStrings(constMatch[1]));
      }
      const fnBody = extractBlockAfterRegex(
        text,
        /pub\s+fn\s+default_trusted_proxies\s*\([^)]*\)[^{]*\{/,
      );
      if (!fnBody) return null;
      const items = extractQuotedStrings(fnBody);
      if (/\bIpv4Addr::LOCALHOST\b/.test(fnBody)) items.push('127.0.0.1/32');
      if (/\bIpv6Addr::LOCALHOST\b/.test(fnBody)) items.push('::1/128');
      return items.length > 0 ? normalizeSetValues(items) : null;
    },
  },
  {
    name: 'AUTH_COOKIE_NAME',
    kind: 'string',
    jsonPath: ['protocol', 'AUTH_COOKIE_NAME'],
    tsRegex: /\bexport\s+const\s+AUTH_COOKIE_NAME\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['AUTH_COOKIE_NAME'],
    rustRegex: /\bconst\s+AUTH_COOKIE_NAME\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  {
    name: 'REQUEST_ID_HEADER',
    kind: 'string',
    jsonPath: ['protocol', 'REQUEST_ID_HEADER'],
    tsRegex: /\bexport\s+const\s+REQUEST_ID_HEADER\s*=\s*['"]([^'"]+)['"]/,
    rustNames: ['REQUEST_ID_HEADER_NAME', 'REQUEST_ID_HEADER'],
    rustRegex:
      /\bconst\s+(?:REQUEST_ID_HEADER_NAME|REQUEST_ID_HEADER)\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  },
  // Quota & Body Size Limits
  {
    name: 'DEFAULT_MAX_UPLOAD_QUOTA_MB',
    kind: 'number',
    jsonPath: ['quotas', 'DEFAULT_MAX_UPLOAD_QUOTA_MB'],
    tsRegex: /\bDEFAULT_MAX_UPLOAD_QUOTA_MB\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_MAX_UPLOAD_QUOTA_MB'],
    rustRegex: /\bconst\s+DEFAULT_MAX_UPLOAD_QUOTA_MB\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SINGLE_UPLOAD_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_SINGLE_UPLOAD_BYTES'],
    tsRegex: /\bMAX_SINGLE_UPLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_UPLOAD_BYTES', 'MAX_SINGLE_UPLOAD_BYTES'],
    rustRegex:
      /\bconst\s+(?:MAX_UPLOAD_BYTES|MAX_SINGLE_UPLOAD_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SVG_UPLOAD_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_SVG_UPLOAD_BYTES'],
    tsRegex: /\bMAX_SVG_UPLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SVG_UPLOAD_BYTES'],
    rustRegex: /\bconst\s+MAX_SVG_UPLOAD_BYTES\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'UPLOAD_ROUTE_BODY_LIMIT_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'UPLOAD_ROUTE_BODY_LIMIT_BYTES'],
    tsRegex: /\bUPLOAD_ROUTE_BODY_LIMIT_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['UPLOAD_BODY_LIMIT_BYTES', 'UPLOAD_ROUTE_BODY_LIMIT_BYTES'],
    rustRegex:
      /\bconst\s+(?:UPLOAD_BODY_LIMIT_BYTES|UPLOAD_ROUTE_BODY_LIMIT_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'JSON_BODY_LIMIT_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'JSON_BODY_LIMIT_BYTES'],
    tsRegex: /\bJSON_BODY_LIMIT_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['JSON_API_BODY_LIMIT_BYTES', 'JSON_BODY_LIMIT_BYTES'],
    rustRegex:
      /\bconst\s+(?:JSON_API_BODY_LIMIT_BYTES|JSON_BODY_LIMIT_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SHARE_PAYLOAD_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_SHARE_PAYLOAD_BYTES'],
    tsRegex: /\bMAX_SHARE_PAYLOAD_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SHARE_CONFIG_BYTES', 'MAX_SHARE_PAYLOAD_BYTES'],
    rustRegex:
      /\bconst\s+(?:MAX_SHARE_CONFIG_BYTES|MAX_SHARE_PAYLOAD_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_MANUAL_BACKUPS',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_MANUAL_BACKUPS'],
    tsRegex: /\bMAX_MANUAL_BACKUPS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_MANUAL_BACKUPS_PER_USER', 'MAX_MANUAL_BACKUPS'],
    rustRegex:
      /\bconst\s+(?:MAX_MANUAL_BACKUPS_PER_USER|MAX_MANUAL_BACKUPS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_AUTO_BACKUPS',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_AUTO_BACKUPS'],
    tsRegex: /\bMAX_AUTO_BACKUPS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_AUTO_BACKUPS_PER_USER', 'MAX_AUTO_BACKUPS'],
    rustRegex:
      /\bconst\s+(?:MAX_AUTO_BACKUPS_PER_USER|MAX_AUTO_BACKUPS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MIN_PROD_JWT_SECRET_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MIN_PROD_JWT_SECRET_BYTES'],
    tsRegex: /\bMIN_PROD_JWT_SECRET_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: [
      'MIN_PROD_JWT_SECRET_BYTES',
      'MIN_JWT_SECRET_BYTES',
      'AppConfig::validate_security(jwt_secret.len())',
    ],
    rustExtract(text) {
      const constMatch = text.match(
        /\bconst\s+(?:MIN_PROD_JWT_SECRET_BYTES|MIN_JWT_SECRET_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
      );
      if (constMatch) return evalSafeIntExpr(constMatch[1]);
      const fnBody = extractBlockAfterRegex(
        text,
        /pub\s+fn\s+validate_security\s*\([^)]*\)[^{]*\{/,
      );
      if (!fnBody) return null;
      const cmpMatch = fnBody.match(/\bself\.jwt_secret\.len\(\)\s*<\s*([0-9_]+)/);
      return cmpMatch ? evalSafeIntExpr(cmpMatch[1]) : null;
    },
  },
  {
    name: 'MIN_METRICS_TOKEN_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MIN_METRICS_TOKEN_BYTES'],
    tsRegex: /\bMIN_METRICS_TOKEN_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MIN_METRICS_TOKEN_BYTES'],
    rustRegex: /\bconst\s+MIN_METRICS_TOKEN_BYTES\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_URL_LENGTH',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_URL_LENGTH'],
    tsRegex: /\bMAX_URL_LENGTH\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_URL_LENGTH', 'MAX_SAFE_URL_LENGTH'],
    rustRegex:
      /\bconst\s+(?:MAX_URL_LENGTH|MAX_SAFE_URL_LENGTH)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_WALLPAPER_FAVORITE_ID_CHARS',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_WALLPAPER_FAVORITE_ID_CHARS'],
    tsRegex: /\bMAX_WALLPAPER_FAVORITE_ID_CHARS\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_WALLPAPER_FAVORITE_ID_CHARS', 'MAX_FAVORITE_WALLPAPER_ID_CHARS'],
    rustRegex:
      /\bconst\s+(?:MAX_WALLPAPER_FAVORITE_ID_CHARS|MAX_FAVORITE_WALLPAPER_ID_CHARS)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES'],
    tsRegex: /\bMAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES', 'MAX_FAVORITE_DATA_IMAGE_BYTES'],
    rustRegex:
      /\bconst\s+(?:MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES|MAX_FAVORITE_DATA_IMAGE_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_WALLPAPER_FAVORITES_PER_USER',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_WALLPAPER_FAVORITES_PER_USER'],
    tsRegex: /\bMAX_WALLPAPER_FAVORITES_PER_USER\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_WALLPAPER_FAVORITES_PER_USER'],
    rustRegex: /\bconst\s+MAX_WALLPAPER_FAVORITES_PER_USER\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_WALLPAPER_FAVORITES_TOTAL_BYTES',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_WALLPAPER_FAVORITES_TOTAL_BYTES'],
    tsRegex: /\bMAX_WALLPAPER_FAVORITES_TOTAL_BYTES\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_WALLPAPER_FAVORITES_TOTAL_BYTES', 'MAX_FAVORITES_TOTAL_BYTES_PER_USER'],
    rustRegex:
      /\bconst\s+(?:MAX_WALLPAPER_FAVORITES_TOTAL_BYTES|MAX_FAVORITES_TOTAL_BYTES_PER_USER)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_UPLOAD_FILES_PER_USER',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_UPLOAD_FILES_PER_USER'],
    tsRegex: /\bMAX_UPLOAD_FILES_PER_USER\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_UPLOAD_FILES_PER_USER'],
    rustRegex: /\bconst\s+MAX_UPLOAD_FILES_PER_USER\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_ACTIVE_SESSIONS_PER_USER',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_ACTIVE_SESSIONS_PER_USER'],
    tsRegex: /\bMAX_ACTIVE_SESSIONS_PER_USER\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_ACTIVE_SESSIONS_PER_USER'],
    rustRegex: /\bconst\s+MAX_ACTIVE_SESSIONS_PER_USER\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'MAX_SESSIONS_LIST_LIMIT',
    kind: 'number',
    jsonPath: ['quotas', 'MAX_SESSIONS_LIST_LIMIT'],
    tsRegex: /\bMAX_SESSIONS_LIST_LIMIT\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SESSIONS_LIST_LIMIT'],
    rustRegex: /\bconst\s+MAX_SESSIONS_LIST_LIMIT\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  // Rate Limit Baselines
  {
    name: 'DIRECTORY_PROXY_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'DIRECTORY_PROXY_PER_MIN'],
    tsRegex: /\bDIRECTORY_PROXY_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_REGISTER_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'AUTH_REGISTER_PER_MIN'],
    tsRegex: /\bAUTH_REGISTER_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_REGISTERS_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_REGISTERS_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_LOGIN_SUCCESS_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'AUTH_LOGIN_SUCCESS_PER_MIN'],
    tsRegex: /\bAUTH_LOGIN_SUCCESS_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN', 'AUTH_LOGIN_SUCCESS_PER_MIN'],
    rustRegex:
      /\bconst\s+(?:AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN|AUTH_LOGIN_SUCCESS_PER_MIN)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_LOGIN_ACCOUNT_FAILURES_5M',
    kind: 'number',
    jsonPath: ['rateLimits', 'AUTH_LOGIN_ACCOUNT_FAILURES_5M'],
    tsRegex: /\bAUTH_LOGIN_ACCOUNT_FAILURES_5M\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_LOGIN_FAILURES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_LOGIN_FAILURES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'AUTH_LOGIN_IP_FAILURES_5M',
    kind: 'number',
    jsonPath: ['rateLimits', 'AUTH_LOGIN_IP_FAILURES_5M'],
    tsRegex: /\bAUTH_LOGIN_IP_FAILURES_5M\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_LOGIN_IP_FAILURES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_LOGIN_IP_FAILURES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SHARE_CREATE_PER_HOUR',
    kind: 'number',
    jsonPath: ['rateLimits', 'SHARE_CREATE_PER_HOUR'],
    tsRegex: /\bSHARE_CREATE_PER_HOUR\s*:\s*([^,\n}]+)/,
    rustNames: ['MAX_SHARES_PER_WINDOW'],
    rustRegex: /\bconst\s+MAX_SHARES_PER_WINDOW\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SHARE_READ_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'SHARE_READ_PER_MIN'],
    tsRegex: /\bSHARE_READ_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['SHARE_GET_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+SHARE_GET_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SEARCH_TRANSLATE_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'SEARCH_TRANSLATE_PER_MIN'],
    tsRegex: /\bSEARCH_TRANSLATE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['TRANSLATE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+TRANSLATE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'SEARCH_SUGGEST_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'SEARCH_SUGGEST_PER_MIN'],
    tsRegex: /\bSEARCH_SUGGEST_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['SUGGEST_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+SUGGEST_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'UPLOAD_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'UPLOAD_PER_MIN'],
    tsRegex: /\bUPLOAD_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'CONFIG_WRITE_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'CONFIG_WRITE_PER_MIN'],
    tsRegex: /\bCONFIG_WRITE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['CONFIG_WRITE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+CONFIG_WRITE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'BACKUP_WRITE_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'BACKUP_WRITE_PER_MIN'],
    tsRegex: /\bBACKUP_WRITE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['BACKUP_WRITE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+BACKUP_WRITE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WALLPAPER_FAV_WRITE_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'WALLPAPER_FAV_WRITE_PER_MIN'],
    tsRegex: /\bWALLPAPER_FAV_WRITE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN', 'WALLPAPER_FAV_WRITE_PER_MIN'],
    rustRegex:
      /\bconst\s+(?:WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN|WALLPAPER_FAV_WRITE_PER_MIN)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_ANON_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'WEATHER_ANON_PER_MIN'],
    tsRegex: /\bWEATHER_ANON_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_ANON_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+WEATHER_ANON_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_USER_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'WEATHER_USER_PER_MIN'],
    tsRegex: /\bWEATHER_USER_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_USER_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+WEATHER_USER_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_CITY_SEARCH_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'WEATHER_CITY_SEARCH_PER_MIN'],
    tsRegex: /\bWEATHER_CITY_SEARCH_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_FORCE_REFRESH_PER_MIN',
    kind: 'number',
    jsonPath: ['rateLimits', 'WEATHER_FORCE_REFRESH_PER_MIN'],
    tsRegex: /\bWEATHER_FORCE_REFRESH_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  // Error Status Codes & Domain Enumerations
  {
    name: 'API_ERROR_CODES',
    kind: 'set',
    jsonPath: ['protocol', 'API_ERROR_CODES'],
    rustNames: ['AppError::status_code'],
    tsExtract(text) {
      const body = extractBlockAfterRegex(text, /\bexport\s+const\s+API_ERROR_CODES\s*=\s*\{/);
      if (!body) return null;
      const names = [];
      const entryRe = /^\s*([A-Z0-9_]+)\s*:\s*(\d+)\s*,?/gm;
      let entry = entryRe.exec(body);
      while (entry) {
        names.push(entry[1]);
        entry = entryRe.exec(body);
      }
      return names.length > 0 ? normalizeSetValues(names) : null;
    },
    rustExtract(text) {
      const fnBody = extractBlockAfterRegex(
        text,
        /pub\s+fn\s+status_code\s*\(&self\)\s*->\s*StatusCode\s*\{/,
      );
      if (!fnBody) return null;
      const names = [];
      const statusRe = /\bStatusCode::([A-Z0-9_]+)\b/g;
      let s = statusRe.exec(fnBody);
      while (s) {
        names.push(s[1]);
        s = statusRe.exec(fnBody);
      }
      return names.length > 0 ? normalizeSetValues(names) : null;
    },
  },
  {
    name: 'API_ERROR_CODES.SERVICE_UNAVAILABLE',
    kind: 'number',
    jsonPath: ['protocol', 'API_ERROR_CODES', 'SERVICE_UNAVAILABLE'],
    tsRegex: /\bSERVICE_UNAVAILABLE\s*:\s*([^,\n}]+)/,
    rustNames: ['StatusCode::SERVICE_UNAVAILABLE'],
    rustExtract(text) {
      const fnBody = extractBlockAfterRegex(
        text,
        /pub\s+fn\s+status_code\s*\(&self\)\s*->\s*StatusCode\s*\{/,
      );
      if (!fnBody) return null;
      return /\bStatusCode::SERVICE_UNAVAILABLE\b/.test(fnBody) ? 503 : null;
    },
  },
  {
    name: 'API_ERROR_REASON_CODES',
    kind: 'set',
    jsonPath: ['protocol', 'API_ERROR_REASON_CODES'],
    jsonTransform: (raw) => normalizeSetValues(Object.entries(raw).map(([k, v]) => `${k}=${v}`)),
    rustNames: ['error::reason_codes'],
    tsExtract(text) {
      const map = parseTsStringObjectMap(text, 'API_ERROR_REASON_CODES');
      if (!map || map.size === 0) return null;
      return normalizeSetValues([...map.entries()].map(([k, v]) => `${k}=${v}`));
    },
    rustExtract(text) {
      const modBody = extractBlockAfterRegex(text, /\bpub\s+mod\s+reason_codes\s*\{/);
      if (!modBody) return null;
      const uncommented = stripCommentsPreservingQuotedStrings(modBody);
      const pairs = [];
      const constRe = /^\s*pub\s+const\s+([A-Z0-9_]+)\s*:\s*&str\s*=\s*"([A-Z0-9_]+)"\s*;/gm;
      let m = constRe.exec(uncommented);
      while (m) {
        pairs.push(`${m[1]}=${m[2]}`);
        m = constRe.exec(uncommented);
      }
      return pairs.length > 0 ? normalizeSetValues(pairs) : null;
    },
  },
  {
    name: 'WIDGET_TYPES',
    kind: 'set',
    jsonPath: ['enums', 'WIDGET_TYPES'],
    tsRegex: /\bexport\s+const\s+WIDGET_TYPES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(widget_type)'],
    rustRegex: /\bmatches!\s*\(\s*wt_trimmed\s*,([\s\S]*?)\)/,
  },
  {
    name: 'ITEM_TYPES',
    kind: 'set',
    jsonPath: ['enums', 'ITEM_TYPES'],
    tsRegex: /\bexport\s+const\s+ITEM_TYPES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(item_type)'],
    rustRegex: /\bmatches!\s*\(\s*item\.item_type\.as_str\(\)\s*,([\s\S]*?)\)/,
  },
  {
    name: 'ITEM_SIZES',
    kind: 'set',
    jsonPath: ['enums', 'ITEM_SIZES'],
    tsRegex: /\bexport\s+const\s+ITEM_SIZES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(size)'],
    rustRegex: /\bmatches!\s*\(\s*item\.size\.as_str\(\)\s*,([\s\S]*?)\)/,
  },
  {
    name: 'HOTLIST_SOURCES',
    kind: 'set',
    jsonPath: ['enums', 'HOTLIST_SOURCES'],
    tsRegex: /\bexport\s+const\s+HOTLIST_SOURCES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['resolve_hot_source'],
    rustExtract(text) {
      const fnBody = extractBlockAfterRegex(text, /pub\s+fn\s+resolve_hot_source\b[^{]*\{/);
      if (!fnBody) return null;
      const matchBody = extractBlockAfterRegex(fnBody, /match\s+normalized\.as_str\(\)\s*\{/);
      if (!matchBody) return null;
      const items = [];
      const armRe = /^\s*"([a-z0-9_-]+)"\s*=>/gm;
      let m = armRe.exec(matchBody);
      while (m) {
        items.push(m[1]);
        m = armRe.exec(matchBody);
      }
      return items.length > 0 ? normalizeSetValues(items) : null;
    },
  },
  {
    name: 'SHARE_TTLS',
    kind: 'set',
    jsonPath: ['enums', 'SHARE_TTLS'],
    tsRegex: /\bexport\s+const\s+SHARE_TTLS\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['parse_share_ttl'],
    rustExtract(text) {
      const fnBody = extractBlockAfterRegex(text, /pub\s+fn\s+parse_share_ttl\b[^{]*\{/);
      if (!fnBody) return null;
      const items = [];
      const armRe = /\bSome\("([^"]+)"\)/g;
      let m = armRe.exec(fnBody);
      while (m) {
        items.push(m[1]);
        m = armRe.exec(fnBody);
      }
      return items.length > 0 ? normalizeSetValues(items) : null;
    },
  },
  {
    name: 'BACKUP_SOURCES',
    kind: 'set',
    jsonPath: ['enums', 'BACKUP_SOURCES'],
    tsRegex: /\bexport\s+const\s+BACKUP_SOURCES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['BACKUP_SOURCES', 'prune_old_backups_tx'],
    rustExtract(text) {
      const constMatch = text.match(
        /\bconst\s+BACKUP_SOURCES\s*:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\]\s*;/,
      );
      if (constMatch) {
        return normalizeSetValues(extractQuotedStrings(constMatch[1]));
      }
      const fnBody = extractBlockAfterRegex(text, /fn\s+prune_old_backups_tx\b[^{]*\{/);
      if (!fnBody) return null;
      const items = [];
      const eqRe = /\bsource\s*=\s*'([^']+)'/g;
      let m = eqRe.exec(fnBody);
      while (m) {
        items.push(m[1]);
        m = eqRe.exec(fnBody);
      }
      const inRe = /\bsource\s+IN\s*\(([^)]+)\)/g;
      let inM = inRe.exec(fnBody);
      while (inM) {
        items.push(...extractQuotedStrings(inM[1]));
        inM = inRe.exec(fnBody);
      }
      return items.length > 0 ? normalizeSetValues(items) : null;
    },
  },
  {
    name: 'DIRECTORY_FALLBACK_COLORS',
    kind: 'set',
    setOptions: { caseInsensitive: true },
    tsRegex:
      /\bexport\s+const\s+DIRECTORY_FALLBACK_COLORS(?:\s*:\s*[^=]+)?\s*=\s*\[([\s\S]*?)\]\s*;/,
    rustNames: ['FALLBACK_COLORS'],
    rustRegex: /\bconst\s+FALLBACK_COLORS\s*:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\]\s*;/,
  },
];

export function verifySharedConstants(baseDir = rootDir, specs = SHARED_CONSTANT_SPECS) {
  const sharedSrcDir = path.join(baseDir, 'packages', 'shared', 'src');
  const constantsJsonPath = path.join(baseDir, 'packages', 'shared', 'constants.json');
  const backendSrcDir = path.join(baseDir, 'backend', 'src');

  if (!fs.existsSync(sharedSrcDir)) {
    throw new Error(`Missing shared source directory: ${sharedSrcDir}`);
  }
  if (!fs.existsSync(backendSrcDir)) {
    throw new Error(`Missing backend source directory: ${backendSrcDir}`);
  }

  const needsJsonSource = specs.some((spec) => Array.isArray(spec.jsonPath));
  let constantsJson = null;
  if (needsJsonSource) {
    if (!fs.existsSync(constantsJsonPath)) {
      throw new Error(`Missing canonical constants source: ${constantsJsonPath}`);
    }
    constantsJson = JSON.parse(fs.readFileSync(constantsJsonPath, 'utf8'));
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
      const canonicalValue = constantsJson
        ? resolveCanonicalFromJson(constantsJson, spec)
        : undefined;

      if (canonicalValue !== undefined && !valuesEqual(canonicalValue, tsMatch.value)) {
        errors.push(
          `Constant drift for "${spec.name}": packages/shared/constants.json (${JSON.stringify(canonicalValue)}) !== ${tsMatch.file} (${JSON.stringify(tsMatch.value)})`,
        );
        continue;
      }

      const expectedValue = canonicalValue !== undefined ? canonicalValue : tsMatch.value;
      const expectedSource =
        canonicalValue !== undefined ? 'packages/shared/constants.json' : tsMatch.file;
      const rustMatch = extractRustConstant(rustFiles, spec, baseDir);

      if (!valuesEqual(expectedValue, rustMatch.value)) {
        errors.push(
          `Constant drift for "${spec.name}": ${expectedSource} (${JSON.stringify(expectedValue)}) !== ${rustMatch.file} (${JSON.stringify(rustMatch.value)})`,
        );
      } else {
        verified.push({
          name: spec.name,
          value: expectedValue,
          jsonPath: spec.jsonPath ?? null,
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

function extractConstObjectStrings(source, objName) {
  const body = extractBlockAfterRegex(
    source,
    new RegExp(`\\bexport\\s+const\\s+${objName}\\s*=\\s*\\{`),
  );
  if (!body) return null;
  const map = new Map();
  const entryRegex = /^\s*([A-Z0-9_]+)\s*:\s*['"]([^'"]+)['"]\s*,?/gm;
  let m = entryRegex.exec(body);
  while (m) {
    map.set(m[1], m[2]);
    m = entryRegex.exec(body);
  }
  return map;
}

/**
 * Verifies that TypeScript preload sources under `extension/src/preload/` stay strictly
 * synchronized with `WEB_STORAGE_KEYS`, `EXTENSION_STORAGE_KEYS`, and `SESSION_PRIVACY_PREFIXES`
 * in `packages/shared/src/` (no hardcoded duplicate storage keys).
 */
export function verifyPreloadStorageKeys(baseDir = rootDir) {
  const sharedSrcDir = path.join(baseDir, 'packages', 'shared', 'src');
  const tsPreloadDir = path.join(baseDir, 'extension', 'src', 'preload');
  const errors = [];

  const tsFiles = walkFilesByExt(sharedSrcDir, '.ts');
  let webKeys = null;
  let extKeys = null;
  let hasPrivacyPrefixesExport = false;
  for (const filePath of tsFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    if (!webKeys) webKeys = extractConstObjectStrings(text, 'WEB_STORAGE_KEYS');
    if (!extKeys) extKeys = extractConstObjectStrings(text, 'EXTENSION_STORAGE_KEYS');
    if (/\bexport\s+const\s+SESSION_PRIVACY_PREFIXES\b/.test(text)) {
      hasPrivacyPrefixesExport = true;
    }
  }

  if (!webKeys || !extKeys) {
    return {
      ok: false,
      errors: [
        'Failed to extract WEB_STORAGE_KEYS / EXTENSION_STORAGE_KEYS from packages/shared/src/',
      ],
      checked: 0,
    };
  }

  if (!hasPrivacyPrefixesExport) {
    errors.push('packages/shared/src/: missing exported SESSION_PRIVACY_PREFIXES constant');
  }

  const tsPreloadFiles = walkFilesByExt(tsPreloadDir, '.ts');
  if (tsPreloadFiles.length === 0) {
    return {
      ok: false,
      errors: [`Missing TypeScript preload sources under ${tsPreloadDir}`],
      checked: 0,
    };
  }

  const combinedPreloadTs = tsPreloadFiles
    .map((filePath) => fs.readFileSync(filePath, 'utf8'))
    .join('\n');

  const requiredSharedImports = [
    'EXTENSION_STORAGE_KEYS',
    'WEB_STORAGE_KEYS',
    'SESSION_PRIVACY_PREFIXES',
    'normalizeServerBaseUrl',
  ];
  for (const symbol of requiredSharedImports) {
    const importRe = new RegExp(
      `import\\s*\\{[\\s\\S]*?\\b${symbol}\\b[\\s\\S]*?\\}\\s*from\\s*['"]@webdesk/shared(?:/[a-z-]+)?['"]`,
    );
    if (!importRe.test(combinedPreloadTs)) {
      errors.push(
        `extension/src/preload/: expected "${symbol}" to be imported directly from "@webdesk/shared"`,
      );
    }
  }

  const requiredKeyRefs = [
    'EXTENSION_STORAGE_KEYS.SERVER_URL',
    'EXTENSION_STORAGE_KEYS.AUTH_TOKEN',
    'EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE',
    'WEB_STORAGE_KEYS.BOUND_USER_ID',
    'SESSION_PRIVACY_PREFIXES',
  ];
  for (const ref of requiredKeyRefs) {
    if (!combinedPreloadTs.includes(ref)) {
      errors.push(`extension/src/preload/: missing canonical shared key reference "${ref}"`);
    }
  }

  return { ok: errors.length === 0, errors, checked: requiredKeyRefs.length };
}

/**
 * Verifies that `extension/package.json` and `frontend/package.json` declare identical runtime
 * `dependencies` so extension Vite builds (which alias `@` -> `../frontend/src`) never break
 * due to a runtime dependency added in one package and forgotten in the other.
 */
export function verifyRuntimeDependencyParity(baseDir = rootDir) {
  const fePkgPath = path.join(baseDir, 'frontend', 'package.json');
  const extPkgPath = path.join(baseDir, 'extension', 'package.json');
  const errors = [];

  if (!fs.existsSync(fePkgPath) || !fs.existsSync(extPkgPath)) {
    return {
      ok: false,
      errors: [
        'Missing frontend/package.json or extension/package.json for runtime dependency parity check',
      ],
      checked: 0,
    };
  }

  const feDeps = JSON.parse(fs.readFileSync(fePkgPath, 'utf8')).dependencies ?? {};
  const extDeps = JSON.parse(fs.readFileSync(extPkgPath, 'utf8')).dependencies ?? {};
  const allNames = new Set([...Object.keys(feDeps), ...Object.keys(extDeps)]);

  for (const name of [...allNames].sort()) {
    const feSpec = feDeps[name];
    const extSpec = extDeps[name];
    if (feSpec === undefined) {
      errors.push(
        `Runtime dependency drift: "${name}" is in extension/package.json (${extSpec}) but missing from frontend/package.json`,
      );
    } else if (extSpec === undefined) {
      errors.push(
        `Runtime dependency drift: "${name}" is in frontend/package.json (${feSpec}) but missing from extension/package.json`,
      );
    } else if (feSpec !== extSpec) {
      errors.push(
        `Runtime dependency version drift for "${name}": frontend/package.json (${feSpec}) !== extension/package.json (${extSpec})`,
      );
    }
  }

  return { ok: errors.length === 0, errors, checked: allNames.size };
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

  const jsonParityResult = verifyConstantsJsonParity(rootDir);
  const result = verifySharedConstants(rootDir);
  const preloadResult = verifyPreloadStorageKeys(rootDir);
  const runtimeDepsResult = verifyRuntimeDependencyParity(rootDir);
  const allErrors = [
    ...jsonParityResult.errors,
    ...result.errors,
    ...preloadResult.errors,
    ...runtimeDepsResult.errors,
  ];

  if (allErrors.length > 0) {
    console.error(`[check-shared-constants] FAILED with ${allErrors.length} issue(s):`);
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const summary = result.verified
    .map((item) => `${item.name}=${JSON.stringify(item.value)}`)
    .join(', ');
  console.log(
    `[check-shared-constants] OK — Verified ${jsonParityResult.checkedCount} constants.json <-> constants.ts entries, ` +
      `${result.verified.length} cross-language constants, ` +
      `${preloadResult.checked} preload key references, and ${runtimeDepsResult.checked} shared runtime dependencies: ${summary}.`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
