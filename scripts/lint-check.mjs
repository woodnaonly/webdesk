import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const SOURCE_DIRS = ['frontend/src', 'extension/src', 'packages/shared/src'];
const TEST_AUDIT_DIRS = ['frontend/tests', 'extension/tests', 'packages/shared/tests'];
const SCRIPT_AUDIT_DIRS = ['scripts', 'extension/scripts'];
const UTF8_DIRS = [
  'frontend/tests',
  'extension/tests',
  'packages/shared/tests',
  'extension/scripts',
  'scripts',
  'backend/src',
  'backend/tests',
  'backend/migrations',
  'docs',
  '.github',
];
const EXTRA_UTF8_TARGETS = [
  'package.json',
  'pnpm-workspace.yaml',
  'biome.json',
  'rust-toolchain.toml',
  'frontend/package.json',
  'frontend/tsconfig.json',
  'frontend/tsconfig.app.json',
  'frontend/tsconfig.node.json',
  'frontend/tsconfig.test.json',
  'frontend/vite.config.ts',
  'frontend/vitest.config.ts',
  'frontend/index.html',
  'frontend/public/sw.js',
  'frontend/public/manifest.webmanifest',
  'extension/package.json',
  'extension/tsconfig.json',
  'extension/vite.config.ts',
  'extension/vitest.config.ts',
  'extension/public/manifest.json',
  'extension/README.md',
  'packages/shared/package.json',
  'packages/shared/tsconfig.json',
  'packages/shared/tsconfig.src.json',
  'packages/shared/tsconfig.tests.json',
  'backend/Cargo.toml',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.build.yml',
  'docker-entrypoint.sh',
  '.gitattributes',
  '.gitignore',
  '.dockerignore',
  '.env.example',
  'backend/.env.example',
  'LICENSE',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'README.md',
  'README_EN.md',
];

const EXTRA_AUDITED_CODE_FILES = new Set();
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.zip',
  '.wasm',
]);
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-firefox',
  'release',
  'backups',
  'data',
  'target',
  '.tmp',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'instanceof',
  'of',
  'else',
  'do',
]);

/** Explicit file-level allowlist map (`relative/posix/path` -> Set of rule IDs). */
const FILE_RULE_ALLOWLIST = new Map();

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const errors = [];

function toPosixRel(absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

function walkFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!BINARY_EXTENSIONS.has(ext)) {
        out.push(fullPath);
      }
    }
  }
  return out;
}

function isIdentStart(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  if (!ch) return false;
  if (isIdentStart(ch)) return true;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isJsxTagNamePart(ch) {
  return isIdentPart(ch) || ch === '-' || ch === '.' || ch === ':';
}

/**
 * Check whether `/` at `startIdx` has a valid closing `/` on the same line,
 * respecting `\` escapes and `[...]` character classes.
 */
function findRegexEndOnLine(chars, startIdx, len) {
  let j = startIdx + 1;
  if (j >= len) return -1;
  // `//` and `/*` are comments, never regexes
  if (chars[j] === '/' || chars[j] === '*' || chars[j] === '\n' || chars[j] === '\r') {
    return -1;
  }

  let inCharClass = false;
  while (j < len) {
    const c = chars[j];
    if (c === '\n' || c === '\r') {
      return -1;
    }
    if (c === '\\') {
      if (j + 1 >= len || chars[j + 1] === '\n' || chars[j + 1] === '\r') {
        return -1;
      }
      j += 2;
      continue;
    }
    if (c === '[') {
      inCharClass = true;
      j += 1;
      continue;
    }
    if (c === ']' && inCharClass) {
      inCharClass = false;
      j += 1;
      continue;
    }
    if (c === '/' && !inCharClass) {
      return j;
    }
    j += 1;
  }
  return -1;
}

/**
 * Distinguish JSX opening tag `<Tag ...>` from TypeScript generic `<T,>` / `<T extends Foo>` / `<T = Bar>`
 * when scanning `.tsx` / `.jsx` files at an expression-start position.
 */
function matchJsxOpeningTagNameEnd(chars, ltIdx, len) {
  const first = ltIdx + 1 < len ? chars[ltIdx + 1] : '';
  if (!isIdentStart(first)) return -1;

  let j = ltIdx + 2;
  while (j < len && isJsxTagNamePart(chars[j])) {
    j += 1;
  }

  const after = j < len ? chars[j] : '';
  // `<T,>` or `<Foo<Bar>>` -> TypeScript generic, not JSX tag
  if (after === ',' || after === '<' || after === '=') {
    return -1;
  }
  if (after === '>' || (after === '/' && chars[j + 1] === '>')) {
    return j;
  }
  if (after === ' ' || after === '\t' || after === '\r' || after === '\n') {
    // Peek next non-whitespace token to reject `<T extends ...>` or `<T = ...>`
    let k = j;
    while (
      k < len &&
      (chars[k] === ' ' || chars[k] === '\t' || chars[k] === '\r' || chars[k] === '\n')
    ) {
      k += 1;
    }
    if (chars[k] === '=' || chars[k] === ',') {
      return -1;
    }
    if (isIdentStart(chars[k])) {
      let wEnd = k + 1;
      while (wEnd < len && isIdentPart(chars[wEnd])) {
        wEnd += 1;
      }
      const word = chars.slice(k, wEnd).join('');
      const afterWord = chars[wEnd] ?? '';
      if (
        word === 'extends' &&
        (afterWord === ' ' || afterWord === '\t' || afterWord === '\r' || afterWord === '\n')
      ) {
        return -1;
      }
    }
    return j;
  }

  return -1;
}

/**
 * Strip JS/TS/JSX comments, string literals, regex literal interiors, and JSX rendered text
 * while strictly preserving exact line count (`\n`), preventing false positives or swallowed code
 * caused by JSX text apostrophes (e.g. `Don't`) or regex delimiters (`/foo'bar/`).
 */
export function stripCommentsAndStrings(source, isJsx = false) {
  const chars = Array.from(source);
  const len = chars.length;
  const out = new Array(len);
  const stack = [
    {
      type: 'js',
      braceDepth: 0,
      prevTokenAllowsRegex: true,
      prevCharWasDot: false,
    },
  ];

  let i = 0;
  while (i < len) {
    const frame = stack[stack.length - 1];
    const ch = chars[i];
    const next = i + 1 < len ? chars[i + 1] : '';

    if (frame.type === 'template') {
      if (ch === '\\' && i + 1 < len) {
        out[i] = ' ';
        out[i + 1] = chars[i + 1] === '\n' ? '\n' : ' ';
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        out[i] = '$';
        out[i + 1] = '{';
        i += 2;
        stack.push({
          type: 'js',
          braceDepth: 0,
          prevTokenAllowsRegex: true,
          prevCharWasDot: false,
        });
        continue;
      }
      if (ch === '`') {
        out[i] = '`';
        i += 1;
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.type === 'js') {
          parent.prevTokenAllowsRegex = false;
          parent.prevCharWasDot = false;
        }
        continue;
      }
      out[i] = ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }

    if (frame.type === 'jsxTag') {
      if (ch === '/' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
        while (i < len && chars[i] !== '\n') {
          out[i] = ' ';
          i += 1;
        }
        continue;
      }
      if (ch === '/' && next === '*') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
        while (i < len && !(chars[i] === '*' && chars[i + 1] === '/')) {
          out[i] = chars[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
        if (i < len) {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        const quote = ch;
        out[i] = quote;
        i += 1;
        while (i < len && chars[i] !== quote) {
          out[i] = chars[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
        if (i < len) {
          out[i] = quote;
          i += 1;
        }
        continue;
      }
      if (ch === '{') {
        out[i] = '{';
        i += 1;
        stack.push({
          type: 'js',
          braceDepth: 0,
          prevTokenAllowsRegex: true,
          prevCharWasDot: false,
        });
        continue;
      }
      if (ch === '/' && next === '>') {
        out[i] = '/';
        out[i + 1] = '>';
        i += 2;
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.type === 'js') {
          parent.prevTokenAllowsRegex = false;
          parent.prevCharWasDot = false;
        }
        continue;
      }
      if (ch === '>') {
        out[i] = '>';
        i += 1;
        stack[stack.length - 1] = { type: 'jsxText' };
        continue;
      }
      out[i] = ch;
      i += 1;
      continue;
    }

    if (frame.type === 'jsxText') {
      if (ch === '{') {
        out[i] = '{';
        i += 1;
        stack.push({
          type: 'js',
          braceDepth: 0,
          prevTokenAllowsRegex: true,
          prevCharWasDot: false,
        });
        continue;
      }
      if (ch === '<' && next === '/') {
        out[i] = '<';
        out[i + 1] = '/';
        i += 2;
        while (i < len && chars[i] !== '>') {
          out[i] = chars[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
        if (i < len) {
          out[i] = '>';
          i += 1;
        }
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.type === 'js') {
          parent.prevTokenAllowsRegex = false;
          parent.prevCharWasDot = false;
        }
        continue;
      }
      if (ch === '<' && next === '>') {
        out[i] = '<';
        out[i + 1] = '>';
        i += 2;
        stack.push({ type: 'jsxText' });
        continue;
      }
      if (ch === '<' && isIdentStart(next)) {
        out[i] = '<';
        i += 1;
        while (i < len && isJsxTagNamePart(chars[i])) {
          out[i] = chars[i];
          i += 1;
        }
        stack.push({ type: 'jsxTag' });
        continue;
      }
      out[i] = ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }

    // Standard JS / TS expression & statement mode (`frame.type === 'js'`)
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      out[i] = ch;
      i += 1;
      continue;
    }

    // Line comment //
    if (ch === '/' && next === '/') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < len && chars[i] !== '\n') {
        out[i] = ' ';
        i += 1;
      }
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < len && !(chars[i] === '*' && chars[i + 1] === '/')) {
        out[i] = chars[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len) {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
      }
      continue;
    }

    // Single or double quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out[i] = quote;
      i += 1;
      while (i < len && chars[i] !== quote && chars[i] !== '\n') {
        if (chars[i] === '\\' && i + 1 < len) {
          out[i] = ' ';
          out[i + 1] = chars[i + 1] === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        out[i] = ' ';
        i += 1;
      }
      if (i < len && chars[i] === quote) {
        out[i] = quote;
        i += 1;
      }
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      continue;
    }

    // Template literal `...`
    if (ch === '`') {
      out[i] = '`';
      i += 1;
      stack.push({ type: 'template' });
      continue;
    }

    // JSX fragment or opening tag in .tsx / .jsx files
    if (isJsx && ch === '<' && frame.prevTokenAllowsRegex) {
      if (next === '>') {
        out[i] = '<';
        out[i + 1] = '>';
        i += 2;
        stack.push({ type: 'jsxText' });
        continue;
      }
      const tagNameEnd = matchJsxOpeningTagNameEnd(chars, i, len);
      if (tagNameEnd !== -1) {
        while (i < tagNameEnd) {
          out[i] = chars[i];
          i += 1;
        }
        stack.push({ type: 'jsxTag' });
        continue;
      }
    }

    // RegExp literal `/pattern/flags` vs division `/`
    if (ch === '/') {
      if (frame.prevTokenAllowsRegex) {
        const regexEnd = findRegexEndOnLine(chars, i, len);
        if (regexEnd !== -1) {
          out[i] = '/';
          for (let k = i + 1; k < regexEnd; k += 1) {
            out[k] = ' ';
          }
          out[regexEnd] = '/';
          i = regexEnd + 1;
          while (i < len && isIdentPart(chars[i])) {
            out[i] = chars[i];
            i += 1;
          }
          frame.prevTokenAllowsRegex = false;
          frame.prevCharWasDot = false;
          continue;
        }
      }
      out[i] = '/';
      i += 1;
      frame.prevTokenAllowsRegex = true;
      frame.prevCharWasDot = false;
      continue;
    }

    if (ch === '{') {
      frame.braceDepth += 1;
      out[i] = '{';
      i += 1;
      frame.prevTokenAllowsRegex = true;
      frame.prevCharWasDot = false;
      continue;
    }

    if (ch === '}') {
      if (frame.braceDepth > 0) {
        frame.braceDepth -= 1;
        out[i] = '}';
        i += 1;
        frame.prevTokenAllowsRegex = false;
        frame.prevCharWasDot = false;
        continue;
      }
      if (stack.length > 1) {
        out[i] = '}';
        i += 1;
        stack.pop();
        continue;
      }
      out[i] = '}';
      i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < len && isIdentPart(chars[i])) {
        out[i] = chars[i];
        i += 1;
      }
      const word = chars.slice(start, i).join('');
      frame.prevTokenAllowsRegex = !frame.prevCharWasDot && REGEX_PRECEDING_KEYWORDS.has(word);
      frame.prevCharWasDot = false;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      while (i < len && (isIdentPart(chars[i]) || chars[i] === '.')) {
        out[i] = chars[i];
        i += 1;
      }
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out[i] = ch;
      out[i + 1] = next;
      i += 2;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      continue;
    }

    if (ch === ')' || ch === ']') {
      out[i] = ch;
      i += 1;
      frame.prevTokenAllowsRegex = false;
      frame.prevCharWasDot = false;
      continue;
    }

    out[i] = ch;
    i += 1;
    frame.prevTokenAllowsRegex = true;
    frame.prevCharWasDot = ch === '.';
  }

  return out.join('');
}

function hasInlineAllow(rawLines, lineIndex, ruleName) {
  const marker = `webdesk-lint-allow: ${ruleName}`;
  const current = rawLines[lineIndex] ?? '';
  const prev = lineIndex > 0 ? (rawLines[lineIndex - 1] ?? '') : '';
  return current.includes(marker) || prev.includes(marker);
}

function checkUtf8AndBom(absPath) {
  const rel = toPosixRel(absPath);
  const buf = fs.readFileSync(absPath);

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`${rel}: UTF-8 BOM (EF BB BF) detected; all files must be UTF-8 without BOM`);
    return null;
  }
  if (
    buf.length >= 2 &&
    ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))
  ) {
    errors.push(`${rel}: UTF-16 BOM detected; all files must be UTF-8 without BOM`);
    return null;
  }

  let text;
  try {
    text = utf8Decoder.decode(buf);
  } catch {
    errors.push(`${rel}: Invalid UTF-8 byte sequence detected (possible GBK/ANSI corruption)`);
    return null;
  }

  if (absPath.endsWith('.sh') && buf.includes(0x0d)) {
    errors.push(`${rel}: CRLF (\\r\\n) detected in shell script; .sh files must use LF (\\n) only`);
  }

  return text;
}

function auditCodeContent(absPath, rawText) {
  const rel = toPosixRel(absPath);
  const ext = path.extname(absPath).toLowerCase();
  const isJsx = ext === '.tsx' || ext === '.jsx';
  const allowedForFile = FILE_RULE_ALLOWLIST.get(rel) ?? new Set();
  const stripped = stripCommentsAndStrings(rawText, isJsx);
  const rawLines = rawText.split('\n');
  const strippedLines = stripped.split('\n');

  // Zero-dependency defense-in-depth security audit (complements Biome in node_modules-free environments)
  // webdesk-lint-self-rules-start
  const rules = [
    {
      id: 'new-function',
      regex: /\bnew\s+Function\s*\(/,
      message: 'Forbidden dangerous `new Function(...)` dynamic code execution',
    },
    {
      id: 'document-write',
      regex: /\bdocument\s*\.\s*write(?:ln)?\s*\(/,
      message: 'Forbidden `document.write(...)` invocation',
    },
  ];
  // webdesk-lint-self-rules-end

  const isSelfLintScript = rel === 'scripts/lint-check.mjs';
  let inSelfRuleDefinitions = false;

  for (let idx = 0; idx < strippedLines.length; idx += 1) {
    if (isSelfLintScript) {
      const rawTrimmed = (rawLines[idx] ?? '').trim();
      if (rawTrimmed === '// webdesk-lint-self-rules-start') {
        inSelfRuleDefinitions = true;
        continue;
      }
      if (rawTrimmed === '// webdesk-lint-self-rules-end') {
        inSelfRuleDefinitions = false;
        continue;
      }
      if (inSelfRuleDefinitions) {
        continue;
      }
    }

    const line = strippedLines[idx];
    for (const rule of rules) {
      if (allowedForFile.has(rule.id)) continue;
      if (rule.regex.test(line) && !hasInlineAllow(rawLines, idx, rule.id)) {
        errors.push(`${rel}:${idx + 1}: ${rule.message}`);
      }
    }
  }
}

function parseCargoPackageVersion(cargoTomlText) {
  let inPackageSection = false;
  for (const rawLine of cargoTomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (line.startsWith('[')) {
      inPackageSection = line === '[package]';
      continue;
    }
    if (inPackageSection) {
      const match = line.match(/^version\s*=\s*"([^"]+)"\s*$/);
      if (match) {
        return match[1];
      }
    }
  }
  return null;
}

export function parseWorkspaceCatalog(workspaceYamlText) {
  const catalog = new Map();
  let inCatalog = false;
  for (const rawLine of workspaceYamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      inCatalog = /^catalog\s*:\s*$/.test(trimmed);
      continue;
    }
    if (!inCatalog) continue;
    const match = trimmed.match(/^['"]?([^'":\s]+)['"]?\s*:\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/);
    if (match) {
      catalog.set(match[1], match[2].trim());
    }
  }
  return catalog;
}

function checkWorkspaceDependencyParity() {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const workspaceYamlPath = path.join(rootDir, 'pnpm-workspace.yaml');
  const workspaceCatalog = parseWorkspaceCatalog(fs.readFileSync(workspaceYamlPath, 'utf8'));
  const fePkgPath = path.join(rootDir, 'frontend/package.json');
  const extPkgPath = path.join(rootDir, 'extension/package.json');
  const sharedPkgPath = path.join(rootDir, 'packages/shared/package.json');
  const cargoTomlPath = path.join(rootDir, 'backend/Cargo.toml');

  const fePkg = JSON.parse(fs.readFileSync(fePkgPath, 'utf8'));
  const extPkg = JSON.parse(fs.readFileSync(extPkgPath, 'utf8'));
  const sharedPkg = JSON.parse(fs.readFileSync(sharedPkgPath, 'utf8'));

  for (const [label, pkg] of [
    ['frontend/package.json', fePkg],
    ['extension/package.json', extPkg],
    ['packages/shared/package.json', sharedPkg],
  ]) {
    if (pkg.version !== rootPkg.version) {
      errors.push(
        `Workspace version drift: ${label} (${pkg.version}) !== root package.json (${rootPkg.version})`,
      );
    }
  }

  const cargoTomlText = fs.readFileSync(cargoTomlPath, 'utf8');
  const cargoVersion = parseCargoPackageVersion(cargoTomlText);
  if (!cargoVersion) {
    errors.push('Failed to parse [package].version from backend/Cargo.toml');
  } else if (cargoVersion !== rootPkg.version) {
    errors.push(
      `Workspace version drift: backend/Cargo.toml (${cargoVersion}) !== root package.json (${rootPkg.version})`,
    );
  }

  const manifestPath = path.join(rootDir, 'extension/public/manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const numericCore = String(rootPkg.version).split('-', 1)[0];
    const isPrerelease = String(rootPkg.version).includes('-');
    if (manifest.version !== numericCore) {
      errors.push(
        `MV3 manifest version drift: extension/public/manifest.json version (${manifest.version}) !== numeric core (${numericCore}) of root package.json (${rootPkg.version})`,
      );
    }
    if (isPrerelease && manifest.version_name !== rootPkg.version) {
      errors.push(
        `MV3 manifest prerelease drift: extension/public/manifest.json version_name (${manifest.version_name ?? ''}) !== root package.json (${rootPkg.version})`,
      );
    } else if (
      !isPrerelease &&
      manifest.version_name !== undefined &&
      manifest.version_name !== rootPkg.version
    ) {
      errors.push(
        `MV3 manifest version_name drift: extension/public/manifest.json version_name (${manifest.version_name}) must be omitted or equal to ${rootPkg.version}`,
      );
    }
  }

  const feAll = { ...fePkg.devDependencies, ...fePkg.dependencies };
  const extAll = { ...extPkg.devDependencies, ...extPkg.dependencies };
  const sharedAll = { ...sharedPkg.devDependencies, ...sharedPkg.dependencies };

  const workspacePackages = [
    ['frontend/package.json', feAll],
    ['extension/package.json', extAll],
    ['packages/shared/package.json', sharedAll],
  ];

  const allDepNames = new Set();
  for (const [label, deps] of workspacePackages) {
    for (const [depName, spec] of Object.entries(deps)) {
      allDepNames.add(depName);
      if (spec === 'catalog:' && !workspaceCatalog.has(depName)) {
        errors.push(
          `Undefined pnpm catalog dependency "${depName}" referenced in ${label} (missing from pnpm-workspace.yaml catalog:)`,
        );
      }
    }
  }

  let sharedCount = 0;
  for (const depName of allDepNames) {
    const occurrences = workspacePackages
      .filter(([, deps]) => Object.hasOwn(deps, depName))
      .map(([label, deps]) => [label, deps[depName]]);

    if (occurrences.length >= 2) {
      sharedCount += 1;
      const isInternalWorkspaceRef = occurrences.every(([, spec]) =>
        String(spec).startsWith('workspace:'),
      );
      if (isInternalWorkspaceRef) {
        continue;
      }

      if (!workspaceCatalog.has(depName)) {
        errors.push(
          `Shared dependency "${depName}" (used by ${occurrences.map(([l]) => l).join(', ')}) must be defined under pnpm-workspace.yaml catalog:`,
        );
      }

      for (const [label, versionSpec] of occurrences) {
        if (versionSpec !== 'catalog:') {
          errors.push(
            `Shared dependency "${depName}" in ${label} must use "catalog:" (found "${versionSpec}")`,
          );
        }
      }
    }
  }
  return sharedCount;
}

/**
 * Verifies that the pinned Rust toolchain version matches across all 6 sources:
 * `rust-toolchain.toml`, `Dockerfile`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`,
 * `README.md` Rust badge, and `README_EN.md` Rust badge, and ensures no duplicate
 * `backend/rust-toolchain.toml` overrides the root toolchain definition.
 */
export function checkRustToolchainParity(baseDir = rootDir) {
  const specs = [
    {
      relPath: 'rust-toolchain.toml',
      regex: /^\s*channel\s*=\s*"([^"]+)"/m,
      label: 'rust-toolchain.toml [toolchain].channel',
    },
    {
      relPath: 'Dockerfile',
      regex: /^\s*ARG\s+RUST_VERSION\s*=\s*([^\s#]+)/m,
      label: 'Dockerfile ARG RUST_VERSION',
    },
    {
      relPath: '.github/workflows/ci.yml',
      regex: /^\s*(?:toolchain|RUST_TOOLCHAIN)\s*:\s*['"]?([^\s'"#]+)['"]?/m,
      label: '.github/workflows/ci.yml Rust toolchain',
    },
    {
      relPath: '.github/workflows/release.yml',
      regex: /^\s*(?:toolchain|RUST_TOOLCHAIN)\s*:\s*['"]?([^\s'"#]+)['"]?/m,
      label: '.github/workflows/release.yml Rust toolchain',
    },
    {
      relPath: 'README.md',
      regex: /\[!\[Rust\s+([0-9]+\.[0-9]+\.[0-9]+)\]\(https:\/\/img\.shields\.io\/badge\/Rust-\1-/m,
      label: 'README.md Rust version badge',
    },
    {
      relPath: 'README_EN.md',
      regex: /\[!\[Rust\s+([0-9]+\.[0-9]+\.[0-9]+)\]\(https:\/\/img\.shields\.io\/badge\/Rust-\1-/m,
      label: 'README_EN.md Rust version badge',
    },
  ];

  const found = [];
  const parityErrors = [];

  const duplicateBackendToolchain = path.join(baseDir, 'backend', 'rust-toolchain.toml');
  if (fs.existsSync(duplicateBackendToolchain)) {
    parityErrors.push(
      'Duplicate Rust toolchain file detected: backend/rust-toolchain.toml must not exist (keep root rust-toolchain.toml as the single source of truth)',
    );
  }

  for (const spec of specs) {
    const absPath = path.join(baseDir, spec.relPath);
    if (!fs.existsSync(absPath)) {
      parityErrors.push(`Missing Rust toolchain version source: ${spec.relPath}`);
      continue;
    }
    const text = fs.readFileSync(absPath, 'utf8');
    const match = text.match(spec.regex);
    if (!match?.[1]) {
      parityErrors.push(`Failed to parse Rust version from ${spec.label}`);
      continue;
    }
    found.push({ relPath: spec.relPath, label: spec.label, version: match[1].trim() });
  }

  if (found.length > 0) {
    const canonical = found[0];
    for (let i = 1; i < found.length; i += 1) {
      if (found[i].version !== canonical.version) {
        parityErrors.push(
          `Rust toolchain version drift: ${found[i].relPath} (${found[i].version}) !== ${canonical.relPath} (${canonical.version})`,
        );
      }
    }
  }

  return {
    ok: parityErrors.length === 0,
    version: found[0]?.version ?? null,
    sources: found,
    errors: parityErrors,
  };
}

function dockerignorePatternToRegex(rawPattern) {
  const cleaned = rawPattern.replace(/^\/+/, '').replace(/\/+$/, '');
  let out = '^';
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '*' && cleaned[i + 1] === '*') {
      if (cleaned[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (/[\\^$+?.()|[\]{}]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '(?:/.*)?$';
  return new RegExp(out);
}

export function isExcludedByDockerignore(dockerignoreText, repoRelPath) {
  const normalizedTarget = repoRelPath.replace(/^\.\//, '').replace(/^\/+/, '');
  let excluded = false;

  for (const rawLine of dockerignoreText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const isNegated = line.startsWith('!');
    const pattern = (isNegated ? line.slice(1) : line).trim();
    if (!pattern) continue;
    const regex = dockerignorePatternToRegex(pattern);
    if (regex.test(normalizedTarget)) {
      excluded = !isNegated;
    }
  }

  return excluded;
}

function extractDockerfileBackendCopySources(dockerfileText) {
  // Join backslash-continued lines first
  const logicalLines = [];
  let acc = '';
  for (const rawLine of dockerfileText.split(/\r?\n/)) {
    const trimmedRight = rawLine.replace(/\s+$/, '');
    if (trimmedRight.endsWith('\\')) {
      acc += `${trimmedRight.slice(0, -1)} `;
    } else {
      logicalLines.push(acc + trimmedRight);
      acc = '';
    }
  }
  if (acc) logicalLines.push(acc);

  const hasBackendBuilderStage = logicalLines.some((line) =>
    /^\s*FROM\s+.+\s+AS\s+backend-builder\b/i.test(line),
  );
  let inTargetStage = !hasBackendBuilderStage;
  const copiedSources = [];

  for (const line of logicalLines) {
    const fromMatch = line.match(/^\s*FROM\s+.+?(?:\s+AS\s+([A-Za-z0-9._-]+))?\s*$/i);
    if (fromMatch && hasBackendBuilderStage) {
      inTargetStage = (fromMatch[1] ?? '').toLowerCase() === 'backend-builder';
      continue;
    }
    if (!inTargetStage) continue;

    const copyMatch = line.match(/^\s*COPY\s+(.+)$/i);
    if (!copyMatch) continue;
    const tokens = copyMatch[1].trim().split(/\s+/).filter(Boolean);
    const hasFromFlag = tokens.some((tok) => tok.startsWith('--from='));
    if (hasFromFlag) continue;

    const positional = tokens.filter((tok) => !tok.startsWith('--'));
    if (positional.length < 2) continue;
    const sources = positional.slice(0, -1);
    for (const src of sources) {
      const norm = src.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (norm) copiedSources.push(norm);
    }
  }

  return copiedSources;
}

/**
 * Scans `backend/src/**\/*.rs` for `include_str!("../../...")` references pointing outside
 * `backend/` and verifies each referenced repository file exists, is explicitly copied into
 * `Dockerfile` (`backend-builder` stage), and is not excluded by `.dockerignore`.
 */
export function checkDockerEmbeddedAssets(baseDir = rootDir) {
  const backendSrcDir = path.join(baseDir, 'backend', 'src');
  const dockerfilePath = path.join(baseDir, 'Dockerfile');
  const dockerignorePath = path.join(baseDir, '.dockerignore');
  const assetErrors = [];
  const checked = [];

  if (!fs.existsSync(backendSrcDir)) {
    return { ok: true, checked, errors: assetErrors };
  }

  const rsFiles = walkFiles(backendSrcDir).filter((p) => p.endsWith('.rs'));
  const externalRefs = [];

  for (const rsFile of rsFiles) {
    const rsText = fs.readFileSync(rsFile, 'utf8');
    // Strip // line comments before scanning include_str!
    const uncommented = rsText.replace(/\/\/[^\n]*/g, '');
    const includeRe = /\binclude_str!\s*\(\s*"([^"]+)"\s*\)/g;
    let match = includeRe.exec(uncommented);
    while (match) {
      const targetRel = match[1];
      const resolvedAbs = path.resolve(path.dirname(rsFile), targetRel);
      const repoRel = path.relative(baseDir, resolvedAbs).split(path.sep).join('/');
      if (!repoRel.startsWith('backend/') && repoRel !== 'backend') {
        externalRefs.push({
          rsRel: path.relative(baseDir, rsFile).split(path.sep).join('/'),
          targetRel,
          repoRel,
          resolvedAbs,
        });
      }
      match = includeRe.exec(uncommented);
    }
  }

  if (externalRefs.length === 0) {
    return { ok: true, checked, errors: assetErrors };
  }

  const dockerfileText = fs.existsSync(dockerfilePath)
    ? fs.readFileSync(dockerfilePath, 'utf8')
    : '';
  const dockerignoreText = fs.existsSync(dockerignorePath)
    ? fs.readFileSync(dockerignorePath, 'utf8')
    : '';
  const copiedSources = extractDockerfileBackendCopySources(dockerfileText);

  for (const ref of externalRefs) {
    checked.push(ref.repoRel);
    if (ref.repoRel.startsWith('../') || !fs.existsSync(ref.resolvedAbs)) {
      assetErrors.push(
        `${ref.rsRel}: include_str!("${ref.targetRel}") resolves to missing file "${ref.repoRel}"`,
      );
      continue;
    }

    const isCopied = copiedSources.some(
      (src) => src === '.' || src === ref.repoRel || ref.repoRel.startsWith(`${src}/`),
    );
    if (!isCopied) {
      assetErrors.push(
        `Dockerfile backend-builder must explicitly COPY "${ref.repoRel}" (embedded via include_str!("${ref.targetRel}") in ${ref.rsRel})`,
      );
    }

    if (dockerignoreText && isExcludedByDockerignore(dockerignoreText, ref.repoRel)) {
      assetErrors.push(
        `.dockerignore excludes "${ref.repoRel}" (embedded via include_str!("${ref.targetRel}") in ${ref.rsRel}); add "!${ref.repoRel}" after matching ignore rules`,
      );
    }
  }

  return {
    ok: assetErrors.length === 0,
    checked: Array.from(new Set(checked)),
    errors: assetErrors,
  };
}

function runMain() {
  // 1. Collect all source files + test/script/backend dirs + shell scripts + critical configs
  const sourceFiles = [];
  for (const dir of SOURCE_DIRS) {
    walkFiles(path.join(rootDir, dir), sourceFiles);
  }

  const utf8DirFiles = [];
  for (const dir of UTF8_DIRS) {
    walkFiles(path.join(rootDir, dir), utf8DirFiles);
  }

  const shellFiles = walkFiles(rootDir).filter((p) => p.endsWith('.sh'));
  const extraFiles = EXTRA_UTF8_TARGETS.map((rel) => path.join(rootDir, rel)).filter((p) =>
    fs.existsSync(p),
  );

  const visited = new Set();
  let auditedCodeCount = 0;

  for (const filePath of [...sourceFiles, ...utf8DirFiles, ...shellFiles, ...extraFiles]) {
    const norm = path.normalize(filePath);
    if (visited.has(norm)) continue;
    visited.add(norm);

    const text = checkUtf8AndBom(norm);
    if (text === null) continue;

    const ext = path.extname(norm).toLowerCase();
    const rel = toPosixRel(norm);
    const shouldAuditCode =
      CODE_EXTENSIONS.has(ext) &&
      (SOURCE_DIRS.some((d) => rel.startsWith(`${d}/`)) ||
        TEST_AUDIT_DIRS.some((d) => rel.startsWith(`${d}/`)) ||
        (ext === '.mjs' && SCRIPT_AUDIT_DIRS.some((d) => rel.startsWith(`${d}/`))) ||
        EXTRA_AUDITED_CODE_FILES.has(rel));
    if (shouldAuditCode) {
      auditCodeContent(norm, text);
      auditedCodeCount += 1;
    }
  }

  // 2. Verify dependency & package version parity across workspace packages
  const sharedDepCount = checkWorkspaceDependencyParity();

  // 3. Verify 6-way Rust toolchain version parity (rust-toolchain.toml, Dockerfile, ci.yml, release.yml, README.md, README_EN.md) and forbid duplicate backend/rust-toolchain.toml
  const rustParity = checkRustToolchainParity(rootDir);
  if (!rustParity.ok) {
    errors.push(...rustParity.errors);
  }

  // 4. Verify external files embedded by Rust `include_str!("../../...")` are COPY'd in Dockerfile and not excluded by .dockerignore
  const dockerAssets = checkDockerEmbeddedAssets(rootDir);
  if (!dockerAssets.ok) {
    errors.push(...dockerAssets.errors);
  }

  if (errors.length > 0) {
    console.error(`[lint-check] FAILED with ${errors.length} issue(s):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[lint-check] OK — Checked ${visited.size} UTF-8/no-BOM files (${shellFiles.length} .sh LF-only), audited ${auditedCodeCount} source modules, verified ${sharedDepCount} shared dependency versions, Rust ${rustParity.version} parity across ${rustParity.sources.length} files, and ${dockerAssets.checked.length} Docker embedded asset(s).`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
