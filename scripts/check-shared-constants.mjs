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

function extractQuotedStrings(block) {
  const items = [];
  const itemRegex = /['"]([^'"]+)['"]/g;
  let m = itemRegex.exec(block);
  while (m) {
    items.push(m[1]);
    m = itemRegex.exec(block);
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
    rustRegex:
      /\bconst\s+(?:REQUEST_ID_HEADER_NAME|REQUEST_ID_HEADER)\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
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
    rustRegex:
      /\bconst\s+(?:MAX_UPLOAD_BYTES|MAX_SINGLE_UPLOAD_BYTES)\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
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
  {
    name: 'UPLOAD_PER_MIN',
    kind: 'number',
    tsRegex: /\bUPLOAD_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'CONFIG_WRITE_PER_MIN',
    kind: 'number',
    tsRegex: /\bCONFIG_WRITE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['CONFIG_WRITE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+CONFIG_WRITE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'BACKUP_WRITE_PER_MIN',
    kind: 'number',
    tsRegex: /\bBACKUP_WRITE_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['BACKUP_WRITE_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+BACKUP_WRITE_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_ANON_PER_MIN',
    kind: 'number',
    tsRegex: /\bWEATHER_ANON_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_ANON_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+WEATHER_ANON_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_USER_PER_MIN',
    kind: 'number',
    tsRegex: /\bWEATHER_USER_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_USER_RATE_LIMIT_PER_MIN'],
    rustRegex: /\bconst\s+WEATHER_USER_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_CITY_SEARCH_PER_MIN',
    kind: 'number',
    tsRegex: /\bWEATHER_CITY_SEARCH_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  {
    name: 'WEATHER_FORCE_REFRESH_PER_MIN',
    kind: 'number',
    tsRegex: /\bWEATHER_FORCE_REFRESH_PER_MIN\s*:\s*([^,\n}]+)/,
    rustNames: ['WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN'],
    rustRegex:
      /\bconst\s+WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN\s*:\s*[A-Za-z0-9_]+\s*=\s*([^;]+);/,
  },
  // Error Status Codes & Domain Enumerations
  {
    name: 'API_ERROR_CODES',
    kind: 'set',
    rustNames: ['AppError::status_code'],
    tsExtract(text) {
      const m = text.match(/\bexport\s+const\s+API_ERROR_CODES\s*=\s*\{([\s\S]*?)\}\s*as\s+const/);
      if (!m) return null;
      const names = [];
      const entryRe = /^\s*([A-Z0-9_]+)\s*:\s*(\d+)\s*,?/gm;
      let entry = entryRe.exec(m[1]);
      while (entry) {
        names.push(entry[1]);
        entry = entryRe.exec(m[1]);
      }
      return names.length > 0 ? normalizeSetValues(names) : null;
    },
    rustExtract(text) {
      const fnMatch = text.match(
        /pub\s+fn\s+status_code\s*\(&self\)\s*->\s*StatusCode\s*\{([\s\S]*?)\n\s{4}\}/,
      );
      if (!fnMatch) return null;
      const names = [];
      const statusRe = /\bStatusCode::([A-Z0-9_]+)\b/g;
      let s = statusRe.exec(fnMatch[1]);
      while (s) {
        names.push(s[1]);
        s = statusRe.exec(fnMatch[1]);
      }
      return names.length > 0 ? normalizeSetValues(names) : null;
    },
  },
  {
    name: 'API_ERROR_CODES.SERVICE_UNAVAILABLE',
    kind: 'number',
    tsRegex: /\bSERVICE_UNAVAILABLE\s*:\s*([^,\n}]+)/,
    rustNames: ['StatusCode::SERVICE_UNAVAILABLE'],
    rustExtract(text) {
      const fnMatch = text.match(
        /pub\s+fn\s+status_code\s*\(&self\)\s*->\s*StatusCode\s*\{([\s\S]*?)\n\s{4}\}/,
      );
      if (!fnMatch) return null;
      return /\bStatusCode::SERVICE_UNAVAILABLE\b/.test(fnMatch[1]) ? 503 : null;
    },
  },
  {
    name: 'WIDGET_TYPES',
    kind: 'set',
    tsRegex: /\bexport\s+const\s+WIDGET_TYPES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(widget_type)'],
    rustRegex: /\bmatches!\s*\(\s*wt_trimmed\s*,([\s\S]*?)\)/,
  },
  {
    name: 'ITEM_TYPES',
    kind: 'set',
    tsRegex: /\bexport\s+const\s+ITEM_TYPES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(item_type)'],
    rustRegex: /\bmatches!\s*\(\s*item\.item_type\.as_str\(\)\s*,([\s\S]*?)\)/,
  },
  {
    name: 'ITEM_SIZES',
    kind: 'set',
    tsRegex: /\bexport\s+const\s+ITEM_SIZES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['validate_desktop_item_tree(size)'],
    rustRegex: /\bmatches!\s*\(\s*item\.size\.as_str\(\)\s*,([\s\S]*?)\)/,
  },
  {
    name: 'HOTLIST_SOURCES',
    kind: 'set',
    tsRegex: /\bexport\s+const\s+HOTLIST_SOURCES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['resolve_hot_source'],
    rustExtract(text) {
      const fnMatch = text.match(
        /pub\s+fn\s+resolve_hot_source[\s\S]*?match\s+normalized\.as_str\(\)\s*\{([\s\S]*?)\n\s{4}\}/,
      );
      if (!fnMatch) return null;
      const items = [];
      const armRe = /^\s*"([a-z0-9_-]+)"\s*=>/gm;
      let m = armRe.exec(fnMatch[1]);
      while (m) {
        items.push(m[1]);
        m = armRe.exec(fnMatch[1]);
      }
      return items.length > 0 ? normalizeSetValues(items) : null;
    },
  },
  {
    name: 'SHARE_TTLS',
    kind: 'set',
    tsRegex: /\bexport\s+const\s+SHARE_TTLS\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
    rustNames: ['parse_share_ttl'],
    rustExtract(text) {
      const fnMatch = text.match(/pub\s+fn\s+parse_share_ttl[\s\S]*?\{([\s\S]*?)\n\}/);
      if (!fnMatch) return null;
      const items = [];
      const armRe = /\bSome\("([^"]+)"\)/g;
      let m = armRe.exec(fnMatch[1]);
      while (m) {
        items.push(m[1]);
        m = armRe.exec(fnMatch[1]);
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
      if (!valuesEqual(tsMatch.value, rustMatch.value)) {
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

function extractStringArrayLiteral(source, varName) {
  const regex = new RegExp(`\\b(?:var|const|let)\\s+${varName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*;`);
  const match = source.match(regex);
  if (!match) return null;
  const items = [];
  const itemRegex = /['"]([^'"]+)['"]/g;
  let m = itemRegex.exec(match[1]);
  while (m) {
    items.push(m[1]);
    m = itemRegex.exec(match[1]);
  }
  return items;
}

function extractStringVarLiteral(source, varName) {
  const regex = new RegExp(`\\b(?:var|const|let)\\s+${varName}\\s*=\\s*['"]([^'"]+)['"]\\s*;`);
  const match = source.match(regex);
  return match ? match[1] : null;
}

function extractConstObjectStrings(source, objName) {
  const regex = new RegExp(
    `\\bexport\\s+const\\s+${objName}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as\\s+const`,
  );
  const match = source.match(regex);
  if (!match) return null;
  const map = new Map();
  const entryRegex = /^\s*([A-Z0-9_]+)\s*:\s*['"]([^'"]+)['"]\s*,?/gm;
  let m = entryRegex.exec(match[1]);
  while (m) {
    map.set(m[1], m[2]);
    m = entryRegex.exec(match[1]);
  }
  return map;
}

/**
 * Verifies that preload storage keys stay strictly synchronized with `WEB_STORAGE_KEYS` and
 * `EXTENSION_STORAGE_KEYS` in `packages/shared/src/`:
 * - When TypeScript preload sources exist under `extension/src/preload/`, verifies that they
 *   import `EXTENSION_STORAGE_KEYS`, `WEB_STORAGE_KEYS`, and `normalizeServerBaseUrl` directly
 *   from `@webdesk/shared` and reference every required boot/privacy key without hardcoding.
 * - Otherwise falls back to checking legacy plain-JS `extension/public/preload.js` literals.
 */
export function verifyPreloadStorageKeys(baseDir = rootDir) {
  const sharedSrcDir = path.join(baseDir, 'packages', 'shared', 'src');
  const tsPreloadDir = path.join(baseDir, 'extension', 'src', 'preload');
  const legacyPreloadPath = path.join(baseDir, 'extension', 'public', 'preload.js');
  const errors = [];

  const tsFiles = walkFilesByExt(sharedSrcDir, '.ts');
  let webKeys = null;
  let extKeys = null;
  for (const filePath of tsFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    if (!webKeys) webKeys = extractConstObjectStrings(text, 'WEB_STORAGE_KEYS');
    if (!extKeys) extKeys = extractConstObjectStrings(text, 'EXTENSION_STORAGE_KEYS');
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

  const tsPreloadFiles = walkFilesByExt(tsPreloadDir, '.ts');
  if (tsPreloadFiles.length > 0) {
    const combinedPreloadTs = tsPreloadFiles
      .map((filePath) => fs.readFileSync(filePath, 'utf8'))
      .join('\n');

    const requiredSharedImports = [
      'EXTENSION_STORAGE_KEYS',
      'WEB_STORAGE_KEYS',
      'normalizeServerBaseUrl',
    ];
    for (const symbol of requiredSharedImports) {
      const importRe = new RegExp(
        `import\\s*\\{[\\s\\S]*?\\b${symbol}\\b[\\s\\S]*?\\}\\s*from\\s*['"]@webdesk/shared['"]`,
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
      'WEB_STORAGE_KEYS.USER_CONFIG_PREFIX',
      'WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX',
      'WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX',
    ];
    for (const ref of requiredKeyRefs) {
      if (!combinedPreloadTs.includes(ref)) {
        errors.push(`extension/src/preload/: missing canonical shared key reference "${ref}"`);
      }
    }

    if (fs.existsSync(legacyPreloadPath)) {
      errors.push(
        `Legacy extension/public/preload.js must be removed once TypeScript preload exists under extension/src/preload/`,
      );
    }

    return { ok: errors.length === 0, errors, checked: 4 };
  }

  if (!fs.existsSync(legacyPreloadPath)) {
    return { ok: false, errors: [`Missing preload script: ${legacyPreloadPath}`], checked: 0 };
  }

  const preloadText = fs.readFileSync(legacyPreloadPath, 'utf8');
  const localKeys = extractStringArrayLiteral(preloadText, 'PRELOAD_LOCAL_KEYS');
  const sessionKeys = extractStringArrayLiteral(preloadText, 'PRELOAD_SESSION_KEYS');
  const boundUserIdKey = extractStringVarLiteral(preloadText, 'BOUND_USER_ID_KEY');
  const privacyPrefixes = extractStringArrayLiteral(preloadText, 'SESSION_PRIVACY_PREFIXES');

  const expectedLocalKeys = [
    extKeys.get('SERVER_URL'),
    extKeys.get('AUTH_TOKEN'),
    extKeys.get('AUTH_STORAGE_MODE'),
  ];
  const expectedSessionKeys = [extKeys.get('AUTH_TOKEN')];
  const expectedBoundUserId = webKeys.get('BOUND_USER_ID');
  const expectedPrivacyPrefixes = [
    webKeys.get('USER_CONFIG_PREFIX'),
    webKeys.get('AI_SESSIONS_USER_PREFIX'),
    webKeys.get('AI_CONFIG_USER_PREFIX'),
  ];

  const compareArrays = (label, actual, expected) => {
    if (!actual) {
      errors.push(`extension/public/preload.js: missing ${label}`);
      return;
    }
    const sortedActual = [...actual].sort();
    const sortedExpected = [...expected].sort();
    if (
      sortedActual.length !== sortedExpected.length ||
      sortedActual.some((val, idx) => val !== sortedExpected[idx])
    ) {
      errors.push(
        `Preload storage key drift in ${label}: preload.js (${JSON.stringify(actual)}) !== shared constants (${JSON.stringify(expected)})`,
      );
    }
  };

  compareArrays('PRELOAD_LOCAL_KEYS', localKeys, expectedLocalKeys);
  compareArrays('PRELOAD_SESSION_KEYS', sessionKeys, expectedSessionKeys);
  compareArrays('SESSION_PRIVACY_PREFIXES', privacyPrefixes, expectedPrivacyPrefixes);

  if (!boundUserIdKey) {
    errors.push('extension/public/preload.js: missing BOUND_USER_ID_KEY');
  } else if (boundUserIdKey !== expectedBoundUserId) {
    errors.push(
      `Preload storage key drift in BOUND_USER_ID_KEY: preload.js (${JSON.stringify(boundUserIdKey)}) !== shared constants (${JSON.stringify(expectedBoundUserId)})`,
    );
  }

  return { ok: errors.length === 0, errors, checked: 4 };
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

  const result = verifySharedConstants(rootDir);
  const preloadResult = verifyPreloadStorageKeys(rootDir);
  const runtimeDepsResult = verifyRuntimeDependencyParity(rootDir);
  const allErrors = [...result.errors, ...preloadResult.errors, ...runtimeDepsResult.errors];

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
    `[check-shared-constants] OK — Verified ${result.verified.length} cross-language constants, ` +
      `${preloadResult.checked} preload.js key groups, and ${runtimeDepsResult.checked} shared runtime dependencies: ${summary}.`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
