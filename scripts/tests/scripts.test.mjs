import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
  BACKUP_ARTIFACT_MODE,
  buildPaxPlaceholderNames,
  checkPosixUidMismatch,
  createFullTarGzArchive,
  createOnlineSqliteSnapshot,
  formatTimestamp,
  parseCliArgs as parseBackupArgs,
  pruneExpiredBackups,
  resolveUniqueBackupPaths,
  TAR_FILE_MODE,
  writeChunk,
} from '../backup-sqlite.mjs';
import {
  bumpWorkspaceVersion,
  parseCliArgs as parseBumpArgs,
  updateCargoTomlVersion,
  updateManifestVersion,
  validateSemver,
} from '../bump-version.mjs';
import {
  evalSafeIntExpr,
  extractBalancedBraceBlock,
  extractQuotedStrings,
  SHARED_CONSTANT_SPECS,
  verifyConstantsJsonParity,
  verifyPreloadStorageKeys,
  verifyRuntimeDependencyParity,
  verifySharedConstants,
} from '../check-shared-constants.mjs';
import {
  buildChildEnv,
  buildServiceSpecs,
  checkBackendEnvHint,
  parseCliArgs as parseDevAllArgs,
  runServices,
  terminateChild,
  WINDOWS_GRACEFUL_SHUTDOWN_MS,
} from '../dev-all.mjs';
import {
  buildPostInitNotices,
  initEnvFile,
  parseCliArgs as parseInitEnvArgs,
  renderEnvContent,
} from '../init-env.mjs';
import {
  checkDockerEmbeddedAssets,
  checkEnvExampleParity,
  checkExtensionImportBoundaries,
  checkRustToolchainParity,
  checkWorkspaceDependencyParity,
  isExcludedByDockerignore,
  parseEnvExampleKeys,
  parseWorkspaceCatalog,
  parseWorkspacePackagePatterns,
  resolveWorkspacePackageDirs,
  stripCommentsAndStrings,
} from '../lint-check.mjs';
import {
  applyRestore,
  checkActiveWalWrite,
  checkRestorePosixUidMismatch,
  DEFAULT_DB_NAME,
  DEFAULT_UPLOADS_DIR,
  extractTarGzStream,
  formatRemoveWalCommand,
  parseCliArgs as parseRestoreArgs,
  probeDatabaseExclusiveLock,
  replaceUploadsAtomically,
  SAFE_DIR_MODE,
  SAFE_FILE_MODE,
  verifyBackupArchive,
} from '../restore-sqlite.mjs';
import { buildCargoEnv, resolveCargoCommand, runCargo } from '../run-cargo.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(testDir, '..', '..');
const backupScriptPath = path.join(rootDir, 'scripts', 'backup-sqlite.mjs');
const restoreScriptPath = path.join(rootDir, 'scripts', 'restore-sqlite.mjs');
const initEnvScriptPath = path.join(rootDir, 'scripts', 'init-env.mjs');

describe('lint-check.mjs: stripCommentsAndStrings & Rust toolchain parity', () => {
  it('strips line comments, block comments, and string literals while preserving exact line count', () => {
    const source = [
      'const a = "eval(1)"; // debugger',
      '/* multi-line',
      '   new Function("return 1")',
      '*/',
      "const b = 'document.write(2)';",
      `${'const c = `prefix $'}{realCall()} suffix debugger\`;`,
    ].join('\n');

    const stripped = stripCommentsAndStrings(source, false);
    assert.equal(stripped.split('\n').length, source.split('\n').length);
    assert.doesNotMatch(stripped, /\beval\s*\(/);
    assert.doesNotMatch(stripped, /\bdebugger\b/);
    assert.doesNotMatch(stripped, /\bnew\s+Function\b/);
    assert.doesNotMatch(stripped, /\bdocument\s*\.\s*write\b/);
    assert.match(stripped, /realCall\(\)/);
  });

  it('handles JSX text apostrophes without swallowing subsequent executable code', () => {
    const source = [
      'export function Banner() {',
      '  return (',
      "    <div>Don't panic — it's fine</div>",
      '  );',
      '}',
      'const afterJsx = keepThisIdentifier();',
    ].join('\n');

    const stripped = stripCommentsAndStrings(source, true);
    assert.equal(stripped.split('\n').length, source.split('\n').length);
    assert.match(stripped, /keepThisIdentifier\(\)/);
  });

  it('distinguishes TypeScript generics (including single-param generic arrow functions) from JSX opening tags in TSX files', () => {
    const source = [
      'const identity = <T,>(value: T): T => value;',
      'const genericArrow = <T>(x: T) => { return checkInsideArrow(x); };',
      'const typedArrow = <T>(x: T): Promise<T> => { return checkInsideTypedArrow(x); };',
      'function wrap<T extends { id: string }>(item: T) {',
      "  return <span>(optional): Don't strip {item.id}</span>;",
      '}',
      'const afterAll = keepAfterGenericArrow();',
    ].join('\n');

    const stripped = stripCommentsAndStrings(source, true);
    assert.equal(stripped.split('\n').length, source.split('\n').length);
    assert.match(stripped, /identity/);
    assert.match(stripped, /checkInsideArrow\(x\)/);
    assert.match(stripped, /checkInsideTypedArrow\(x\)/);
    assert.match(stripped, /wrap/);
    assert.match(stripped, /item\.id/);
    assert.match(stripped, /keepAfterGenericArrow\(\)/);
    assert.doesNotMatch(stripped, /optional/);
  });

  it('distinguishes RegExp literals from division operators', () => {
    const source = [
      "const re = /foo'bar\\/eval\\(/g;",
      'const ratio = total / count / 2;',
      'const ok = keepAfterRegex();',
    ].join('\n');

    const stripped = stripCommentsAndStrings(source, false);
    assert.equal(stripped.split('\n').length, source.split('\n').length);
    assert.doesNotMatch(stripped, /\beval\s*\(/);
    assert.match(stripped, /total \/ count \/ 2/);
    assert.match(stripped, /keepAfterRegex\(\)/);
  });

  it('verifies 6-way Rust toolchain parity on repo (including README badges) and catches version drift', () => {
    const repoCheck = checkRustToolchainParity(rootDir);
    assert.equal(repoCheck.ok, true, repoCheck.errors.join('; '));
    assert.equal(repoCheck.sources.length, 6);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-rust-parity-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, '.github', 'workflows'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'rust-toolchain.toml'),
        '[toolchain]\nchannel = "1.99.0"\n',
      );
      fs.writeFileSync(path.join(tmpRoot, 'Dockerfile'), 'ARG RUST_VERSION=1.98.0\n');
      fs.writeFileSync(
        path.join(tmpRoot, '.github', 'workflows', 'ci.yml'),
        "RUST_TOOLCHAIN: '1.99.0'\n",
      );
      fs.writeFileSync(
        path.join(tmpRoot, '.github', 'workflows', 'release.yml'),
        "RUST_TOOLCHAIN: '1.99.0'\n",
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'README.md'),
        '[![Rust 1.99.0](https://img.shields.io/badge/Rust-1.99.0-CE422B)](rust-toolchain.toml)\n',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'README_EN.md'),
        '[![Rust 1.97.0](https://img.shields.io/badge/Rust-1.97.0-CE422B)](rust-toolchain.toml)\n',
      );

      const drift = checkRustToolchainParity(tmpRoot);
      assert.equal(drift.ok, false);
      assert.equal(drift.errors.length, 2);
      assert.match(
        drift.errors[0],
        /Dockerfile \(1\.98\.0\) !== rust-toolchain\.toml \(1\.99\.0\)/,
      );
      assert.match(
        drift.errors[1],
        /README_EN\.md \(1\.97\.0\) !== rust-toolchain\.toml \(1\.99\.0\)/,
      );

      // Verify duplicate backend/rust-toolchain.toml is rejected even when all 6 sources align
      fs.writeFileSync(path.join(tmpRoot, 'Dockerfile'), 'ARG RUST_VERSION=1.99.0\n');
      fs.writeFileSync(
        path.join(tmpRoot, 'README_EN.md'),
        '[![Rust 1.99.0](https://img.shields.io/badge/Rust-1.99.0-CE422B)](rust-toolchain.toml)\n',
      );
      // Verify dynamic rust-toolchain.toml extraction in workflows is accepted
      fs.writeFileSync(
        path.join(tmpRoot, '.github', 'workflows', 'ci.yml'),
        'run: sed -n "s/channel=//p" rust-toolchain.toml\n',
      );
      fs.writeFileSync(
        path.join(tmpRoot, '.github', 'workflows', 'release.yml'),
        'run: sed -n "s/channel=//p" rust-toolchain.toml\n',
      );
      const dynamicOk = checkRustToolchainParity(tmpRoot);
      assert.equal(dynamicOk.ok, true, dynamicOk.errors.join('; '));
      assert.equal(dynamicOk.sources.filter((s) => s.dynamic).length, 2);

      fs.mkdirSync(path.join(tmpRoot, 'backend'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'rust-toolchain.toml'),
        '[toolchain]\nchannel = "stable"\n',
      );
      const dupCheck = checkRustToolchainParity(tmpRoot);
      assert.equal(dupCheck.ok, false);
      assert.equal(dupCheck.errors.length, 1);
      assert.match(dupCheck.errors[0], /backend\/rust-toolchain\.toml must not exist/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('dynamically resolves pnpm-workspace.yaml packages, verifies .env.example parity, and enforces extension import boundaries', () => {
    const repoDirs = resolveWorkspacePackageDirs(rootDir);
    assert.deepEqual(repoDirs, ['extension', 'frontend', 'packages/shared']);

    const repoWorkspaceParity = checkWorkspaceDependencyParity(rootDir);
    assert.equal(repoWorkspaceParity.ok, true, repoWorkspaceParity.errors.join('; '));

    const repoEnvParity = checkEnvExampleParity(rootDir);
    assert.equal(repoEnvParity.ok, true, repoEnvParity.errors.join('; '));
    assert.ok(repoEnvParity.sharedKeys.includes('PRESETS_PATH'));
    assert.ok(repoEnvParity.sharedKeys.includes('METRICS_TOKEN_FILE'));
    assert.ok(repoEnvParity.sharedKeys.includes('JWT_SECRET_PREVIOUS_FILE'));
    assert.ok(repoEnvParity.sharedKeys.includes('DIRECTORY_PROXY_REQUIRE_AUTH'));

    const parsedPatterns = parseWorkspacePackagePatterns(
      "packages:\n  - 'frontend'\n  - \"packages/*\"\n  - '!packages/ignored'\ncatalog:\n  react: '^19.1.0'\n",
    );
    assert.deepEqual(parsedPatterns, ['frontend', 'packages/*', '!packages/ignored']);

    const envKeys = parseEnvExampleKeys(
      'PORT=3000\n# METRICS_TOKEN_FILE=/run/secrets/metrics_token\n# prose comment\n',
    );
    assert.equal(envKeys.has('PORT'), true);
    assert.equal(envKeys.has('METRICS_TOKEN_FILE'), true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-lint-rules-'));
    try {
      // 1. Dynamic workspace package resolution with an extra package under packages/*
      fs.mkdirSync(path.join(tmpRoot, 'packages', 'extra'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'frontend'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'pnpm-workspace.yaml'),
        "packages:\n  - 'frontend'\n  - 'packages/*'\ncatalog:\n  zod: '^3.24.0'\n",
      );
      fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ version: '1.0.0' }));
      fs.writeFileSync(
        path.join(tmpRoot, 'frontend', 'package.json'),
        JSON.stringify({ version: '1.0.0', dependencies: { zod: 'catalog:' } }),
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'extra', 'package.json'),
        JSON.stringify({ version: '0.9.0', dependencies: { zod: '^3.24.0' } }),
      );
      const wsCheck = checkWorkspaceDependencyParity(tmpRoot);
      assert.equal(wsCheck.ok, false);
      assert.deepEqual(wsCheck.packageDirs, ['frontend', 'packages/extra']);
      assert.ok(wsCheck.errors.some((e) => e.includes('packages/extra/package.json (0.9.0)')));
      assert.ok(wsCheck.errors.some((e) => e.includes('Shared dependency "zod"')));

      // 2. .env.example <-> backend/.env.example drift detection
      fs.mkdirSync(path.join(tmpRoot, 'backend'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, '.env.example'),
        'WEBDESK_IMAGE=img\nBIND_HOST=0.0.0.0\nPORT=3000\nPRESETS_PATH=\n',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', '.env.example'),
        'HOST=127.0.0.1\nDEV_MODE=true\nPORT=3000\nDIRECTORY_PROXY_REQUIRE_AUTH=false\n',
      );
      const envDrift = checkEnvExampleParity(tmpRoot);
      assert.equal(envDrift.ok, false);
      assert.ok(envDrift.errors.some((e) => e.includes('"PRESETS_PATH"')));
      assert.ok(envDrift.errors.some((e) => e.includes('"DIRECTORY_PROXY_REQUIRE_AUTH"')));

      // 3. Extension boundary isolation check
      fs.mkdirSync(path.join(tmpRoot, 'extension', 'src', 'popup'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'extension', 'src', 'options'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'extension', 'src', 'background'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'src', 'popup', 'PopupApp.tsx'),
        [
          "import { QUOTA_LIMITS } from '@webdesk/shared';",
          "// import { ignored } from '@/api/client';",
          "import { badApi } from '@/api/client';",
          "import { badRel } from '../../../frontend/src/utils/secret';",
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'src', 'options', 'OptionsApp.tsx'),
        "import { badHook } from '@/hooks/useServerEndpointForm';\n",
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'src', 'background', 'handlers.ts'),
        "import { ok } from '../shared/extensionUx.ts';\n",
      );
      const boundary = checkExtensionImportBoundaries(tmpRoot);
      assert.equal(boundary.ok, false);
      assert.equal(boundary.errors.length, 3);
      assert.ok(boundary.errors.some((e) => e.includes('@/api/client')));
      assert.ok(boundary.errors.some((e) => e.includes('../../../frontend/src/utils/secret')));
      assert.ok(boundary.errors.some((e) => e.includes('@/hooks/useServerEndpointForm')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('verifies Docker embedded include_str! assets against Dockerfile COPY and .dockerignore', () => {
    const repoAssets = checkDockerEmbeddedAssets(rootDir);
    assert.equal(repoAssets.ok, true, repoAssets.errors.join('; '));
    assert.ok(repoAssets.checked.includes('.env.example'));
    assert.ok(repoAssets.checked.includes('docs/presets.json'));

    assert.equal(isExcludedByDockerignore('.env\n.env.*\n', '.env.example'), true);
    assert.equal(isExcludedByDockerignore('.env\n.env.*\n!.env.example\n', '.env.example'), false);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-docker-assets-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'backend', 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, '.env.example'), 'JWT_SECRET=\n', 'utf8');
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'src', 'ops.rs'),
        'const TPL: &str = include_str!("../../.env.example");\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'Dockerfile'),
        'FROM rust:1.99.0 AS backend-builder\nCOPY backend/src ./backend/src\n',
        'utf8',
      );
      fs.writeFileSync(path.join(tmpRoot, '.dockerignore'), '.env\n.env.*\n', 'utf8');

      const broken = checkDockerEmbeddedAssets(tmpRoot);
      assert.equal(broken.ok, false);
      assert.equal(broken.errors.length, 2);
      assert.match(broken.errors[0], /COPY "\.env\.example"/);
      assert.match(broken.errors[1], /\.dockerignore excludes "\.env\.example"/);

      fs.writeFileSync(
        path.join(tmpRoot, 'Dockerfile'),
        'FROM rust:1.99.0 AS backend-builder\nCOPY .env.example ./.env.example\nCOPY backend/src ./backend/src\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, '.dockerignore'),
        '.env\n.env.*\n!.env.example\n',
        'utf8',
      );
      const fixed = checkDockerEmbeddedAssets(tmpRoot);
      assert.equal(fixed.ok, true, fixed.errors.join('; '));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('backup-sqlite.mjs & restore-sqlite.mjs: online WAL hot backup flow', () => {
  it('parses --keep-standalone-db and --allow-uid-mismatch flags, enforces POSIX UID mismatch guard, and formats pure-ASCII PAX placeholders', () => {
    const defaultOpts = parseBackupArgs([]);
    assert.equal(defaultOpts.keepStandaloneDb, false);
    assert.equal(defaultOpts.allowUidMismatch, false);

    const keepOpts = parseBackupArgs([
      '--keep-standalone-db',
      '--allow-uid-mismatch',
      '--keep-days=7',
    ]);
    assert.equal(keepOpts.keepStandaloneDb, true);
    assert.equal(keepOpts.allowUidMismatch, true);
    assert.equal(keepOpts.keepDays, 7);

    assert.equal(formatTimestamp(new Date('2026-12-08T01:02:03.456Z')), '20261208-010203');
    assert.equal(TAR_FILE_MODE, 0o644);
    assert.equal(BACKUP_ARTIFACT_MODE, 0o600);

    // POSIX root (UID 0) vs non-root DB owner (UID 1000) must be blocked by default
    const blocked = checkPosixUidMismatch(
      { uid: 1000, gid: 1000 },
      { platform: 'linux', getuid: () => 0, allowUidMismatch: false },
    );
    assert.equal(blocked.mismatch, true);
    assert.equal(blocked.warning, null);
    assert.match(blocked.message ?? '', /UID 1000/);
    assert.match(blocked.message ?? '', /docker compose exec -u 1000:1000/);
    assert.match(blocked.message ?? '', /--allow-uid-mismatch/);

    // Non-root cross-UID backup emits an explicit warning without blocking
    const crossUidWarn = checkPosixUidMismatch(
      { uid: 1000, gid: 1000 },
      { platform: 'linux', getuid: () => 1001, allowUidMismatch: false },
    );
    assert.equal(crossUidWarn.mismatch, false);
    assert.match(crossUidWarn.warning ?? '', /UID 1001.*UID 1000/);

    // Explicit override or matching UID or Windows is permitted
    assert.equal(
      checkPosixUidMismatch(
        { uid: 1000, gid: 1000 },
        { platform: 'linux', getuid: () => 0, allowUidMismatch: true },
      ).mismatch,
      false,
    );
    assert.equal(
      checkPosixUidMismatch(
        { uid: 1000, gid: 1000 },
        { platform: 'linux', getuid: () => 1000, allowUidMismatch: false },
      ).mismatch,
      false,
    );
    assert.equal(
      checkPosixUidMismatch(
        { uid: 0, gid: 0 },
        { platform: 'linux', getuid: () => 0, allowUidMismatch: false },
      ).mismatch,
      false,
    );
    assert.equal(
      checkPosixUidMismatch(
        { uid: 1000, gid: 1000 },
        { platform: 'win32', getuid: () => 0, allowUidMismatch: false },
      ).mismatch,
      false,
    );

    // PAX placeholder names are strictly pure ASCII and well within the 100-byte USTAR name field
    const paxNames = buildPaxPlaceholderNames(7);
    assert.equal(paxNames.paxHeaderName, 'PaxHeaders.0/pax-long-entry-7');
    assert.equal(paxNames.ustarFallbackName, 'pax-long-entry-7');
    assert.match(paxNames.paxHeaderName, /^[\x20-\x7e]+$/);
    assert.match(paxNames.ustarFallbackName, /^[\x20-\x7e]+$/);
    assert.ok(Buffer.byteLength(paxNames.paxHeaderName, 'utf8') <= 100);
    assert.ok(Buffer.byteLength(paxNames.ustarFallbackName, 'utf8') <= 100);
  });

  it('creates verified WAL snapshot, packs tar.gz with 0644 TAR mode, tolerates ENOENT uploads, and verifies restore', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-backup-test-'));
    try {
      const dataDir = path.join(tmpRoot, 'data');
      const uploadsDir = path.join(dataDir, 'uploads');
      const outDir = path.join(tmpRoot, 'backups');
      fs.mkdirSync(uploadsDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });

      const dbPath = path.join(dataDir, 'webdesk.db');
      const db = new DatabaseSync(dbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);');
      db.exec("INSERT INTO items (name) VALUES ('alpha'), ('beta');");

      const sampleUpload = path.join(uploadsDir, 'sample.txt');
      fs.writeFileSync(sampleUpload, 'hello-webdesk-upload', 'utf8');

      // 1. Online hot snapshot while DB connection is still open in WAL mode
      const snapshotPath = path.join(outDir, 'snapshot.db');
      await createOnlineSqliteSnapshot(dbPath, snapshotPath);
      db.close();

      assert.equal(fs.existsSync(snapshotPath), true);
      assert.equal(fs.existsSync(`${snapshotPath}-wal`), false);
      assert.equal(fs.existsSync(`${snapshotPath}-shm`), false);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(snapshotPath).mode & 0o777, BACKUP_ARTIFACT_MODE);
      }

      // 1b. Failed snapshot cleans up temporary .tmp-* and -wal/-shm sidecars
      const failedSnapPath = path.join(outDir, 'failed-snapshot.db');
      await assert.rejects(
        () =>
          createOnlineSqliteSnapshot(dbPath, failedSnapPath, {
            backupFn: async (_srcDb, tempDest) => {
              fs.writeFileSync(tempDest, 'partial-db');
              fs.writeFileSync(`${tempDest}-wal`, 'partial-wal');
              fs.writeFileSync(`${tempDest}-shm`, 'partial-shm');
              throw new Error('simulated sqlite.backup ENOSPC');
            },
          }),
        /simulated sqlite\.backup ENOSPC/,
      );
      assert.equal(fs.existsSync(failedSnapPath), false);
      assert.equal(
        fs.readdirSync(outDir).some((f) => f.startsWith('failed-snapshot.db.tmp-')),
        false,
      );

      // 2. Archive with one real file + one simulated concurrently deleted (ENOENT) file
      const tarGzPath = path.join(outDir, 'webdesk-full-20261208-120000.tar.gz');
      const archivedCount = await createFullTarGzArchive({
        outTarGzPath: tarGzPath,
        snapshotDbPath: snapshotPath,
        uploadsDir,
        timestampIso: '2026-12-08T12:00:00.000Z',
        uploadFilesOverride: [
          { absPath: sampleUpload, relPosix: 'sample.txt' },
          {
            absPath: path.join(uploadsDir, 'deleted-concurrently.png'),
            relPosix: 'deleted-concurrently.png',
          },
        ],
      });
      assert.equal(archivedCount, 1);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(tarGzPath).mode & 0o777, BACKUP_ARTIFACT_MODE);
      }

      // Verify first TAR entry header mode is strictly 0644
      const rawTar = zlib.gunzipSync(fs.readFileSync(tarGzPath));
      const modeField = rawTar.subarray(100, 107).toString('ascii');
      assert.equal(modeField, '0000644');

      // 3. Verify archive with restore-sqlite.mjs (backup-meta.json + PRAGMA integrity_check)
      const verified = await verifyBackupArchive(tarGzPath);
      assert.equal(verified.kind, 'tar.gz');
      assert.equal(verified.uploadFilesCount, 1);
      assert.equal(verified.meta.uploadFilesCount, 1);
      assert.equal(verified.integrity.ok, true);

      // 4. End-to-end CLI test: auto-removes temporary standalone .db unless --keep-standalone-db is passed
      const cliOutAuto = path.join(tmpRoot, 'cli-auto');
      execFileSync(
        process.execPath,
        [
          backupScriptPath,
          `--db=${dbPath}`,
          `--uploads=${uploadsDir}`,
          `--out-dir=${cliOutAuto}`,
          '--keep-days=0',
        ],
        { stdio: 'pipe' },
      );
      const autoFiles = fs.readdirSync(cliOutAuto);
      assert.equal(
        autoFiles.some((f) => f.endsWith('.tar.gz')),
        true,
      );
      assert.equal(
        autoFiles.some((f) => f.endsWith('.db')),
        false,
      );

      const cliOutKeep = path.join(tmpRoot, 'cli-keep');
      execFileSync(
        process.execPath,
        [
          backupScriptPath,
          `--db=${dbPath}`,
          `--uploads=${uploadsDir}`,
          `--out-dir=${cliOutKeep}`,
          '--keep-days=0',
          '--keep-standalone-db',
        ],
        { stdio: 'pipe' },
      );
      const keepFiles = fs.readdirSync(cliOutKeep);
      assert.equal(
        keepFiles.some((f) => f.endsWith('.tar.gz')),
        true,
      );
      assert.equal(
        keepFiles.some((f) => f.endsWith('.db')),
        true,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('streams tar.gz verification & restore (PAX Unicode/long paths, multi-chunk files, WAL guard, atomic uploads cleanup)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-stream-restore-test-'));
    try {
      const dataDir = path.join(tmpRoot, 'src-data');
      const uploadsDir = path.join(dataDir, 'uploads');
      const nestedDir = path.join(uploadsDir, 'icons', 'nested-中文目录');
      const outDir = path.join(tmpRoot, 'backups');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });

      const dbPath = path.join(dataDir, 'webdesk.db');
      const db = new DatabaseSync(dbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('CREATE TABLE widgets (id INTEGER PRIMARY KEY, label TEXT NOT NULL);');
      db.exec("INSERT INTO widgets (label) VALUES ('clock'), ('weather'), ('hotlist');");

      // Create a multi-chunk file (>192 KiB) and a long PAX/Unicode path
      const largeContent = Buffer.alloc(192 * 1024 + 333, 0x61);
      const largeUploadPath = path.join(uploadsDir, 'large-wallpaper.bin');
      fs.writeFileSync(largeUploadPath, largeContent);

      const longSegment = 'segment-'.repeat(16);
      const paxUploadPath = path.join(nestedDir, `${longSegment}壁纸.txt`);
      fs.writeFileSync(paxUploadPath, 'pax-unicode-payload', 'utf8');

      const snapshotPath = path.join(outDir, 'snapshot.db');
      await createOnlineSqliteSnapshot(dbPath, snapshotPath);
      db.close();

      const tarGzPath = path.join(outDir, 'webdesk-full-20261208-130000.tar.gz');
      const archivedCount = await createFullTarGzArchive({
        outTarGzPath: tarGzPath,
        snapshotDbPath: snapshotPath,
        uploadsDir,
        timestampIso: '2026-12-08T13:00:00.000Z',
      });
      assert.equal(archivedCount, 2);

      // Verify raw TAR USTAR headers for PAX long/Unicode entries use pure ASCII placeholders
      const rawPaxTar = zlib.gunzipSync(fs.readFileSync(tarGzPath));
      const tarHeaderNames = [];
      let offset = 0;
      while (offset + 512 <= rawPaxTar.length) {
        const hdr = rawPaxTar.subarray(offset, offset + 512);
        if (hdr.every((b) => b === 0)) break;
        const nameSlice = hdr.subarray(0, 100);
        const nul = nameSlice.indexOf(0);
        const rawNameBytes = nameSlice.subarray(0, nul === -1 ? 100 : nul);
        const rawName = rawNameBytes.toString('utf8');
        assert.match(rawName, /^[\x20-\x7e]+$/, `Non-ASCII USTAR header name: ${rawName}`);
        const typeflag = String.fromCharCode(hdr[156]);
        tarHeaderNames.push({ typeflag, name: rawName });
        const sizeOctal = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
        const entrySize = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
        const dataBlocks = Math.ceil(entrySize / 512) * 512;
        offset += 512 + dataBlocks;
      }
      assert.ok(
        tarHeaderNames.some(
          (h) => h.typeflag === 'x' && /^PaxHeaders\.0\/pax-long-entry-\d+$/.test(h.name),
        ),
        `Expected pure-ASCII PAX header placeholder, got: ${JSON.stringify(tarHeaderNames)}`,
      );
      assert.ok(
        tarHeaderNames.some((h) => h.typeflag === '0' && /^pax-long-entry-\d+$/.test(h.name)),
        `Expected pure-ASCII USTAR fallback placeholder, got: ${JSON.stringify(tarHeaderNames)}`,
      );

      // Read-only verify must return metadata-only entries (no in-memory Buffer content) and clean stagingDir
      const verifiedReadOnly = await verifyBackupArchive(tarGzPath);
      assert.equal(verifiedReadOnly.kind, 'tar.gz');
      assert.equal(verifiedReadOnly.uploadFilesCount, 2);
      assert.equal(verifiedReadOnly.stagingDir, null);
      assert.equal(
        verifiedReadOnly.entries.every((e) => !('content' in e) && typeof e.size === 'number'),
        true,
      );

      // Apply restore into a target directory with pre-existing DB, WAL/SHM sidecars, and post-backup dirty upload
      const targetDir = path.join(tmpRoot, 'restored-data');
      const dirtyUploadsDir = path.join(targetDir, 'uploads');
      fs.mkdirSync(dirtyUploadsDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'webdesk.db'), 'stale-db');
      const targetWalPath = path.join(targetDir, 'webdesk.db-wal');
      fs.writeFileSync(targetWalPath, 'active-wal-bytes');
      fs.writeFileSync(path.join(targetDir, 'webdesk.db-shm'), 'stale-shm');
      fs.writeFileSync(path.join(dirtyUploadsDir, 'dirty-after-backup.png'), 'dirty-payload');

      // Refuses overwrite without --force
      const verifiedKeep = await verifyBackupArchive(tarGzPath, { keepStagingDir: true });
      const stagingDirPath = verifiedKeep.stagingDir;
      assert.ok(stagingDirPath && fs.existsSync(stagingDirPath));
      await assert.rejects(
        () => applyRestore(verifiedKeep, tarGzPath, targetDir, false),
        /Target database already exists/,
      );

      // Rejects restore when active WAL write (< 5s) is detected
      assert.equal(checkActiveWalWrite(targetWalPath).active, true);
      await assert.rejects(
        () => applyRestore(verifiedKeep, tarGzPath, targetDir, true),
        /active SQLite WAL writes detected/,
      );

      // Age WAL file past 5s window to simulate a stopped server with stale WAL
      const staleDate = new Date(Date.now() - 60_000);
      fs.utimesSync(targetWalPath, staleDate, staleDate);
      assert.equal(checkActiveWalWrite(targetWalPath).active, false);

      // Succeeds with force=true, atomically replaces uploads/ (removing dirty file), and cleans stagingDir
      const result = await applyRestore(verifiedKeep, tarGzPath, targetDir, true);
      assert.equal(result.restoredUploads, 2);
      assert.equal(fs.existsSync(stagingDirPath), false);
      assert.equal(fs.existsSync(targetWalPath), false);
      assert.equal(fs.existsSync(path.join(targetDir, 'webdesk.db-shm')), false);
      assert.equal(fs.existsSync(path.join(dirtyUploadsDir, 'dirty-after-backup.png')), false);
      assert.equal(
        fs.readdirSync(targetDir).some((name) => name.startsWith('.uploads-')),
        false,
      );

      // Validate restored DB rows and restored upload payloads
      const restoredDb = new DatabaseSync(path.join(targetDir, 'webdesk.db'), { readOnly: true });
      const rows = restoredDb.prepare('SELECT label FROM widgets ORDER BY id ASC').all();
      restoredDb.close();
      assert.deepEqual(
        rows.map((r) => r.label),
        ['clock', 'weather', 'hotlist'],
      );

      const restoredLarge = fs.readFileSync(path.join(targetDir, 'uploads', 'large-wallpaper.bin'));
      assert.equal(Buffer.compare(restoredLarge, largeContent), 0);

      const restoredPax = fs.readFileSync(
        path.join(targetDir, 'uploads', 'icons', 'nested-中文目录', `${longSegment}壁纸.txt`),
        'utf8',
      );
      assert.equal(restoredPax, 'pax-unicode-payload');

      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(targetDir).mode & 0o777, SAFE_DIR_MODE);
        assert.equal(fs.statSync(path.join(targetDir, 'uploads')).mode & 0o777, SAFE_DIR_MODE);
        assert.equal(fs.statSync(path.join(targetDir, 'webdesk.db')).mode & 0o777, SAFE_FILE_MODE);
        assert.equal(
          fs.statSync(path.join(targetDir, 'uploads', 'large-wallpaper.bin')).mode & 0o777,
          SAFE_FILE_MODE,
        );
      }

      // Active WAL override works when --allow-active-wal is explicitly passed
      fs.writeFileSync(targetWalPath, 'fresh-wal-bytes');
      const verifiedOverride = await verifyBackupArchive(tarGzPath, { keepStagingDir: true });
      await applyRestore(verifiedOverride, tarGzPath, targetDir, true, { allowActiveWal: true });
      assert.equal(fs.existsSync(targetWalPath), false);

      // End-to-end CLI --apply execution
      const cliTargetDir = path.join(tmpRoot, 'cli-restored');
      execFileSync(
        process.execPath,
        [restoreScriptPath, `--archive=${tarGzPath}`, `--target-dir=${cliTargetDir}`, '--apply'],
        { stdio: 'pipe' },
      );
      assert.equal(fs.existsSync(path.join(cliTargetDir, 'webdesk.db')), true);
      assert.equal(fs.existsSync(path.join(cliTargetDir, 'uploads', 'large-wallpaper.bin')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects unsafe path traversal and symlink entries during streaming TAR extraction', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-tar-security-test-'));
    try {
      const makeSingleHeaderTarGz = (name, typeflag) => {
        const header = Buffer.alloc(512, 0);
        header.write(name, 0, 'utf8');
        header.write('0000644\0', 100, 'ascii');
        header.write('00000000000\0', 124, 'ascii');
        header.write(typeflag, 156, 1, 'ascii');
        header.write('ustar\0', 257, 'ascii');
        const tarBuf = Buffer.concat([header, Buffer.alloc(1024, 0)]);
        return zlib.gzipSync(tarBuf);
      };

      const traversalArchive = path.join(tmpRoot, 'traversal.tar.gz');
      fs.writeFileSync(traversalArchive, makeSingleHeaderTarGz('../escape.txt', '0'));
      await assert.rejects(
        () => extractTarGzStream(traversalArchive, path.join(tmpRoot, 'stage-1')),
        /Unsafe archive entry path rejected/,
      );

      const symlinkArchive = path.join(tmpRoot, 'symlink.tar.gz');
      fs.writeFileSync(symlinkArchive, makeSingleHeaderTarGz('uploads/evil-link', '2'));
      await assert.rejects(
        () => extractTarGzStream(symlinkArchive, path.join(tmpRoot, 'stage-2')),
        /Unsafe archive link entry rejected/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('prevents ENOSPC backpressure deadlock in writeChunk and avoids same-second filename collisions', async () => {
    // Simulate a Writable stream that applies backpressure (write returns false) and then fails with ENOSPC
    let pipeError = null;
    const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    const fakeStream = new Writable({
      highWaterMark: 16,
      write(_chunk, _enc, cb) {
        setTimeout(() => {
          pipeError = enospc;
          fakeStream.destroy(enospc);
          cb(enospc);
        }, 15);
      },
    });
    fakeStream.on('error', () => {});

    const pipePromise = new Promise((resolve) => {
      fakeStream.once('close', () => resolve());
    });

    await assert.rejects(
      () => writeChunk(fakeStream, Buffer.alloc(64, 0x41), () => pipeError, pipePromise),
      /no space left on device/,
    );

    // Verify collision-safe same-second backup path generation and retention pattern matching
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-backup-collision-'));
    try {
      const stamp = '20261209-010203';
      const first = resolveUniqueBackupPaths(tmpOut, stamp);
      assert.equal(path.basename(first.archivePath), `webdesk-full-${stamp}.tar.gz`);
      fs.writeFileSync(first.archivePath, 'first');

      const second = resolveUniqueBackupPaths(tmpOut, stamp);
      assert.equal(path.basename(second.archivePath), `webdesk-full-${stamp}-001.tar.gz`);
      fs.writeFileSync(second.archivePath, 'second');

      const oldTime = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
      fs.utimesSync(first.archivePath, oldTime, oldTime);
      fs.utimesSync(second.archivePath, oldTime, oldTime);
      const pruned = pruneExpiredBackups(tmpOut, 14, false);
      assert.equal(pruned.length, 2);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('detects live SQLite locks even with aged WAL and rolls back webdesk.db when uploads swap fails', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-restore-rollback-'));
    try {
      const srcDir = path.join(tmpRoot, 'src');
      const srcUploads = path.join(srcDir, 'uploads');
      const backupsDir = path.join(tmpRoot, 'backups');
      fs.mkdirSync(srcUploads, { recursive: true });
      fs.mkdirSync(backupsDir, { recursive: true });

      const srcDbPath = path.join(srcDir, 'webdesk.db');
      const srcDb = new DatabaseSync(srcDbPath);
      try {
        srcDb.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('restored-value');");
      } finally {
        srcDb.close();
      }
      fs.writeFileSync(path.join(srcUploads, 'a.txt'), 'upload-a');

      const snapPath = path.join(backupsDir, 'snap.db');
      await createOnlineSqliteSnapshot(srcDbPath, snapPath);
      const archivePath = path.join(backupsDir, 'webdesk-full-20261209-000000.tar.gz');
      await createFullTarGzArchive({
        outTarGzPath: archivePath,
        snapshotDbPath: snapPath,
        uploadsDir: srcUploads,
        timestampIso: '2026-12-09T00:00:00.000Z',
      });

      // 1. Live SQLite connection lock detection even when WAL mtime is older than 5s
      const liveTargetDir = path.join(tmpRoot, 'live-target');
      fs.mkdirSync(liveTargetDir, { recursive: true });
      const liveDbPath = path.join(liveTargetDir, 'webdesk.db');
      const liveDb = new DatabaseSync(liveDbPath);
      try {
        liveDb.exec(
          "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('live');",
        );
        const liveWalPath = `${liveDbPath}-wal`;
        if (fs.existsSync(liveWalPath)) {
          const aged = new Date(Date.now() - 60_000);
          fs.utimesSync(liveWalPath, aged, aged);
        }
        const lockProbe = await probeDatabaseExclusiveLock(liveDbPath);
        assert.equal(lockProbe.locked, true);

        const verifiedForLock = await verifyBackupArchive(archivePath, { keepStagingDir: true });
        await assert.rejects(
          () => applyRestore(verifiedForLock, archivePath, liveTargetDir, true),
          /active SQLite database lock detected/,
        );
      } finally {
        liveDb.close();
      }

      // 2. Rollback a real WAL-mode SQLite DB when uploads/ replacement throws (zero WAL data loss)
      const rollbackDir = path.join(tmpRoot, 'rollback-target');
      fs.mkdirSync(rollbackDir, { recursive: true });
      const origDbPath = path.join(rollbackDir, 'webdesk.db');
      const origDb = new DatabaseSync(origDbPath);
      try {
        origDb.exec(
          "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('original-value');",
        );
      } finally {
        origDb.close();
      }
      const origWalPath = `${origDbPath}-wal`;
      const agedWalDate = new Date(Date.now() - 60_000);
      if (fs.existsSync(origWalPath)) {
        fs.utimesSync(origWalPath, agedWalDate, agedWalDate);
      }

      const verifiedForRollback = await verifyBackupArchive(archivePath, { keepStagingDir: true });
      await assert.rejects(
        () =>
          applyRestore(verifiedForRollback, archivePath, rollbackDir, true, {
            replaceUploadsFn: () => {
              throw new Error('simulated uploads swap EPERM');
            },
          }),
        /simulated uploads swap EPERM/,
      );

      // Verify webdesk.db was rolled back intact with its original committed WAL row and no temp rollback dir remains
      const afterDb = new DatabaseSync(origDbPath, { readOnly: true });
      try {
        const row = afterDb.prepare('SELECT v FROM t').get();
        assert.equal(row.v, 'original-value');
      } finally {
        afterDb.close();
      }
      assert.equal(
        fs
          .readdirSync(rollbackDir)
          .some((f) => f.startsWith('.pre-restore-') || f.startsWith('.webdesk.db.pre-restore-')),
        false,
      );

      // 3. Rollback DB + all 3 sidecars (-wal / -shm / -journal) intact on BOTH uploads/ failure AND copyDbFn failure
      const fullSidecarDir = path.join(tmpRoot, 'rollback-all-sidecars');
      fs.mkdirSync(fullSidecarDir, { recursive: true });
      const fullDbPath = path.join(fullSidecarDir, 'webdesk.db');
      const fullWalPath = `${fullDbPath}-wal`;
      const fullShmPath = `${fullDbPath}-shm`;
      const fullJournalPath = `${fullDbPath}-journal`;
      fs.writeFileSync(fullDbPath, 'original-db-raw-snapshot', 'utf8');
      fs.writeFileSync(fullWalPath, 'uncheckpointed-wal-frame-bytes', 'utf8');
      fs.writeFileSync(fullShmPath, 'original-shm-index-bytes', 'utf8');
      fs.writeFileSync(fullJournalPath, 'original-journal-bytes', 'utf8');
      fs.utimesSync(fullWalPath, agedWalDate, agedWalDate);

      const verifiedForSidecarUploadsFail = await verifyBackupArchive(archivePath, {
        keepStagingDir: true,
      });
      await assert.rejects(
        () =>
          applyRestore(verifiedForSidecarUploadsFail, archivePath, fullSidecarDir, true, {
            replaceUploadsFn: () => {
              throw new Error('simulated uploads failure with sidecars');
            },
          }),
        /simulated uploads failure with sidecars/,
      );
      assert.equal(fs.readFileSync(fullDbPath, 'utf8'), 'original-db-raw-snapshot');
      assert.equal(fs.readFileSync(fullWalPath, 'utf8'), 'uncheckpointed-wal-frame-bytes');
      assert.equal(fs.readFileSync(fullShmPath, 'utf8'), 'original-shm-index-bytes');
      assert.equal(fs.readFileSync(fullJournalPath, 'utf8'), 'original-journal-bytes');
      assert.equal(
        fs.readdirSync(fullSidecarDir).some((f) => f.startsWith('.pre-restore-')),
        false,
      );

      const verifiedForCopyFail = await verifyBackupArchive(archivePath, { keepStagingDir: true });
      await assert.rejects(
        () =>
          applyRestore(verifiedForCopyFail, archivePath, fullSidecarDir, true, {
            copyDbFn: (_src, destPath) => {
              fs.writeFileSync(destPath, 'half-written-corrupt-db', 'utf8');
              throw new Error('simulated ENOSPC mid-DB-copy');
            },
          }),
        /simulated ENOSPC mid-DB-copy/,
      );
      assert.equal(fs.readFileSync(fullDbPath, 'utf8'), 'original-db-raw-snapshot');
      assert.equal(fs.readFileSync(fullWalPath, 'utf8'), 'uncheckpointed-wal-frame-bytes');
      assert.equal(fs.readFileSync(fullShmPath, 'utf8'), 'original-shm-index-bytes');
      assert.equal(fs.readFileSync(fullJournalPath, 'utf8'), 'original-journal-bytes');
      assert.equal(
        fs.readdirSync(fullSidecarDir).some((f) => f.startsWith('.pre-restore-')),
        false,
      );

      // 4. Standalone .db restore also preserves & rolls back DB + all 3 sidecars on failure
      const verifiedStandalone = await verifyBackupArchive(snapPath);
      await assert.rejects(
        () =>
          applyRestore(verifiedStandalone, snapPath, fullSidecarDir, true, {
            copyDbFn: (_src, destPath) => {
              fs.writeFileSync(destPath, 'partial-standalone-db', 'utf8');
              throw new Error('simulated standalone copy failure');
            },
          }),
        /simulated standalone copy failure/,
      );
      assert.equal(fs.readFileSync(fullDbPath, 'utf8'), 'original-db-raw-snapshot');
      assert.equal(fs.readFileSync(fullWalPath, 'utf8'), 'uncheckpointed-wal-frame-bytes');
      assert.equal(fs.readFileSync(fullShmPath, 'utf8'), 'original-shm-index-bytes');
      assert.equal(fs.readFileSync(fullJournalPath, 'utf8'), 'original-journal-bytes');
      assert.equal(
        fs.readdirSync(fullSidecarDir).some((f) => f.startsWith('.pre-restore-')),
        false,
      );

      // 5. Post-commit cleanup failures (preRestoreDir / uploadsPrevDir) warn ONLY and NEVER trigger reverse rollback
      const postCommitDir = path.join(tmpRoot, 'post-commit-cleanup');
      const postCommitUploads = path.join(postCommitDir, 'uploads');
      fs.mkdirSync(postCommitUploads, { recursive: true });
      const postCommitDbPath = path.join(postCommitDir, 'webdesk.db');
      const postCommitDb = new DatabaseSync(postCommitDbPath);
      try {
        postCommitDb.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('pre-restore-old');");
      } finally {
        postCommitDb.close();
      }
      fs.writeFileSync(path.join(postCommitUploads, 'old.txt'), 'old-upload', 'utf8');

      const verifiedPostCommit = await verifyBackupArchive(archivePath, { keepStagingDir: true });
      const failedCleanupTargets = [];
      const postCommitResult = await applyRestore(
        verifiedPostCommit,
        archivePath,
        postCommitDir,
        true,
        {
          rmSyncFn: (targetPath, _opts) => {
            failedCleanupTargets.push(targetPath);
            throw Object.assign(new Error('simulated EPERM removing backup dir'), {
              code: 'EPERM',
            });
          },
        },
      );
      assert.equal(postCommitResult.restoredUploads, 1);
      assert.equal(failedCleanupTargets.length, 2);
      assert.ok(
        failedCleanupTargets.some((p) => path.basename(p).startsWith('.uploads-pre-restore-')),
      );
      assert.ok(failedCleanupTargets.some((p) => path.basename(p).startsWith('.pre-restore-')));

      // Both DB and uploads MUST remain committed to the restored backup (no reverse rollback / split-brain)
      const committedDb = new DatabaseSync(postCommitDbPath, { readOnly: true });
      try {
        assert.equal(committedDb.prepare('SELECT v FROM t').get().v, 'restored-value');
      } finally {
        committedDb.close();
      }
      assert.equal(fs.readFileSync(path.join(postCommitUploads, 'a.txt'), 'utf8'), 'upload-a');
      assert.equal(fs.existsSync(path.join(postCommitUploads, 'old.txt')), false);

      // 6. Direct replaceUploadsAtomically post-commit cleanup error does not revert the new uploads/
      const directUploadsTarget = path.join(tmpRoot, 'direct-uploads-target');
      fs.mkdirSync(path.join(directUploadsTarget, 'uploads'), { recursive: true });
      fs.writeFileSync(path.join(directUploadsTarget, 'uploads', 'stale.txt'), 'stale', 'utf8');
      const stageFile = path.join(tmpRoot, 'staged-new.txt');
      fs.writeFileSync(stageFile, 'fresh-content', 'utf8');
      const directCount = replaceUploadsAtomically(
        directUploadsTarget,
        [{ path: 'uploads/fresh.txt', stagingPath: stageFile }],
        'uploads',
        {
          rmSyncFn: () => {
            throw Object.assign(new Error('simulated EBUSY on uploadsPrevDir'), { code: 'EBUSY' });
          },
        },
      );
      assert.equal(directCount, 1);
      assert.equal(
        fs.readFileSync(path.join(directUploadsTarget, 'uploads', 'fresh.txt'), 'utf8'),
        'fresh-content',
      );
      assert.equal(fs.existsSync(path.join(directUploadsTarget, 'uploads', 'stale.txt')), false);

      // 7. POSIX root UID mismatch guard on restore lock probe + --allow-uid-mismatch override
      const uidGuardBlocked = checkRestorePosixUidMismatch(
        { uid: 1000, gid: 1000 },
        { platform: 'linux', getuid: () => 0, allowUidMismatch: false },
      );
      assert.equal(uidGuardBlocked.mismatch, true);
      assert.match(uidGuardBlocked.message ?? '', /UID 1000/);
      assert.match(uidGuardBlocked.message ?? '', /--allow-uid-mismatch/);

      assert.equal(
        checkRestorePosixUidMismatch(
          { uid: 1000, gid: 1000 },
          { platform: 'linux', getuid: () => 0, allowUidMismatch: true },
        ).mismatch,
        false,
      );
      await assert.rejects(
        () =>
          probeDatabaseExclusiveLock(postCommitDbPath, {
            platform: 'linux',
            getuid: () => 0,
            allowUidMismatch: false,
            statSyncFn: () => ({ isFile: () => true, size: 4096, uid: 1000, gid: 1000 }),
          }),
        /Refusing to open\/probe SQLite database as root/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('supports custom --db-name and --uploads-dir in parseCliArgs, applyRestore, and CLI execution', async () => {
    const defaultOpts = parseRestoreArgs([]);
    assert.equal(defaultOpts.dbName, DEFAULT_DB_NAME);
    assert.equal(defaultOpts.uploadsDir, DEFAULT_UPLOADS_DIR);
    assert.equal(defaultOpts.stagingDir, null);
    assert.equal(defaultOpts.allowUidMismatch, false);

    const eqOpts = parseRestoreArgs([
      '--db-name=custom.db',
      '--uploads-dir=media/assets',
      '--staging-dir=custom-stage',
      '--allow-uid-mismatch',
    ]);
    assert.equal(eqOpts.dbName, 'custom.db');
    assert.equal(eqOpts.uploadsDir, 'media/assets');
    assert.equal(eqOpts.stagingDir, path.resolve(process.cwd(), 'custom-stage'));
    assert.equal(eqOpts.allowUidMismatch, true);

    const spaceOpts = parseRestoreArgs([
      '--db-name',
      'prod.sqlite',
      '--uploads-dir',
      'custom-up',
      '--staging-dir',
      'space-stage',
    ]);
    assert.equal(spaceOpts.dbName, 'prod.sqlite');
    assert.equal(spaceOpts.uploadsDir, 'custom-up');
    assert.equal(spaceOpts.stagingDir, path.resolve(process.cwd(), 'space-stage'));

    assert.throws(() => parseRestoreArgs(['--db-name=']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=../evil.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=sub/custom.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=C:evil.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--uploads-dir=']), /Invalid --uploads-dir/);
    assert.throws(() => parseRestoreArgs(['--staging-dir=']), /Invalid --staging-dir/);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-restore-custom-paths-'));
    try {
      const srcDir = path.join(tmpRoot, 'src');
      const srcUploads = path.join(srcDir, 'uploads');
      const backupsDir = path.join(tmpRoot, 'backups');
      fs.mkdirSync(srcUploads, { recursive: true });
      fs.mkdirSync(backupsDir, { recursive: true });

      const srcDbPath = path.join(srcDir, 'webdesk.db');
      const srcDb = new DatabaseSync(srcDbPath);
      try {
        srcDb.exec("CREATE TABLE kv (k TEXT); INSERT INTO kv VALUES ('custom-path-ok');");
      } finally {
        srcDb.close();
      }
      fs.writeFileSync(path.join(srcUploads, 'banner.txt'), 'custom-upload-payload', 'utf8');

      const snapPath = path.join(backupsDir, 'snap.db');
      await createOnlineSqliteSnapshot(srcDbPath, snapPath);
      const archivePath = path.join(backupsDir, 'webdesk-full-20261209-020000.tar.gz');
      await createFullTarGzArchive({
        outTarGzPath: archivePath,
        snapshotDbPath: snapPath,
        uploadsDir: srcUploads,
        timestampIso: '2026-12-09T02:00:00.000Z',
      });

      // 1. Custom relative --db-name, --uploads-dir & --staging-dir via verifyBackupArchive + applyRestore
      const targetRelDir = path.join(tmpRoot, 'target-rel');
      const customStagingBase = path.join(tmpRoot, 'same-disk-stage');
      const existingCustomUploads = path.join(targetRelDir, 'custom-media');
      fs.mkdirSync(existingCustomUploads, { recursive: true });
      fs.writeFileSync(path.join(existingCustomUploads, 'stale.txt'), 'dirty');
      fs.writeFileSync(path.join(targetRelDir, 'prod.db-shm'), 'stale-shm');

      const verifiedRel = await verifyBackupArchive(archivePath, {
        keepStagingDir: true,
        stagingBaseDir: customStagingBase,
      });
      assert.ok(
        verifiedRel.stagingDir &&
          path.dirname(verifiedRel.stagingDir) === path.resolve(customStagingBase),
        `Expected stagingDir inside ${customStagingBase}, got ${verifiedRel.stagingDir}`,
      );
      const customStageRunDir = verifiedRel.stagingDir;
      const resRel = await applyRestore(verifiedRel, archivePath, targetRelDir, true, {
        dbName: 'prod.db',
        uploadsDir: 'custom-media',
        stagingBaseDir: customStagingBase,
      });
      assert.equal(resRel.restoredUploads, 1);
      assert.equal(fs.existsSync(customStageRunDir), false);
      assert.equal(fs.existsSync(path.join(targetRelDir, 'webdesk.db')), false);
      assert.equal(fs.existsSync(path.join(targetRelDir, 'prod.db')), true);
      assert.equal(fs.existsSync(path.join(targetRelDir, 'prod.db-shm')), false);
      assert.equal(fs.existsSync(path.join(existingCustomUploads, 'stale.txt')), false);
      assert.equal(
        fs.readFileSync(path.join(existingCustomUploads, 'banner.txt'), 'utf8'),
        'custom-upload-payload',
      );

      const relDb = new DatabaseSync(path.join(targetRelDir, 'prod.db'), { readOnly: true });
      const relRow = relDb.prepare('SELECT k FROM kv').get();
      relDb.close();
      assert.equal(relRow.k, 'custom-path-ok');

      // 2. Rejects unsafe --uploads-dir=. and ancestor --uploads-dir=.. (would replace targetDir or its parent)
      const verifiedUnsafeDot = await verifyBackupArchive(archivePath);
      await assert.rejects(
        () =>
          applyRestore(verifiedUnsafeDot, archivePath, targetRelDir, true, {
            dbName: 'prod.db',
            uploadsDir: '.',
          }),
        /Refusing to replace unsafe uploads target directory/,
      );

      const verifiedUnsafeParent = await verifyBackupArchive(archivePath);
      await assert.rejects(
        () =>
          applyRestore(verifiedUnsafeParent, archivePath, targetRelDir, true, {
            dbName: 'prod.db',
            uploadsDir: '..',
          }),
        /Refusing to replace unsafe uploads target directory/,
      );

      // 3. End-to-end CLI execution with custom --db-name and absolute --uploads-dir (preserving existing parent dir mode)
      const cliTargetDir = path.join(tmpRoot, 'cli-target-db');
      const existingExternalParent = path.join(tmpRoot, 'external-existing-parent');
      fs.mkdirSync(existingExternalParent, { recursive: true });
      if (process.platform !== 'win32') {
        fs.chmodSync(existingExternalParent, 0o750);
      }
      const cliAbsUploadsDir = path.join(existingExternalParent, 'webdesk-files');
      const guideOutput = execFileSync(
        process.execPath,
        [
          restoreScriptPath,
          `--archive=${archivePath}`,
          `--target-dir=${cliTargetDir}`,
          '--db-name=app.sqlite',
          `--uploads-dir=${cliAbsUploadsDir}`,
          `--staging-dir=${customStagingBase}`,
        ],
        { encoding: 'utf8' },
      );
      assert.match(guideOutput, /--db-name="app\.sqlite"/);
      assert.match(guideOutput, /--uploads-dir=/);
      assert.match(guideOutput, /--staging-dir=/);
      assert.match(guideOutput, /runtime-rootless/);
      assert.match(guideOutput, /chown -R 1000:1000 \.\/data/);

      execFileSync(
        process.execPath,
        [
          restoreScriptPath,
          `--archive=${archivePath}`,
          `--target-dir=${cliTargetDir}`,
          '--db-name=app.sqlite',
          `--uploads-dir=${cliAbsUploadsDir}`,
          '--apply',
        ],
        { stdio: 'pipe' },
      );
      assert.equal(fs.existsSync(path.join(cliTargetDir, 'app.sqlite')), true);
      assert.equal(fs.existsSync(path.join(cliTargetDir, 'webdesk.db')), false);
      assert.equal(
        fs.readFileSync(path.join(cliAbsUploadsDir, 'banner.txt'), 'utf8'),
        'custom-upload-payload',
      );
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(existingExternalParent).mode & 0o777, 0o750);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('formats platform-appropriate WAL cleanup commands (PowerShell on Windows, rm -f on POSIX)', () => {
    const winCmd = formatRemoveWalCommand('C:\\srv\\webdesk\\data\\webdesk.db', 'win32');
    assert.match(winCmd, /^Remove-Item -Force -ErrorAction SilentlyContinue /);
    assert.match(winCmd, /webdesk\.db-wal/);
    assert.match(winCmd, /webdesk\.db-shm/);

    const posixCmd = formatRemoveWalCommand('/srv/webdesk/data/webdesk.db', 'linux');
    assert.equal(
      posixCmd,
      'rm -f "/srv/webdesk/data/webdesk.db-wal" "/srv/webdesk/data/webdesk.db-shm"',
    );
  });
});

describe('init-env.mjs: cross-platform .env & secret initializer', () => {
  it('generates 64-hex JWT_SECRET, respects --fill-missing/--http-local/--bind-loopback, emits notices, and guards overwrite', () => {
    const opts = parseInitEnvArgs(['--http-local', '--bind-loopback', '--fill-missing']);
    assert.equal(opts.httpLocal, true);
    assert.equal(opts.bindLoopback, true);
    assert.equal(opts.fillMissing, true);

    const template = [
      'BIND_HOST=0.0.0.0',
      'JWT_SECRET=',
      'COOKIE_SECURE=true',
      'CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000',
      'ALLOW_REGISTRATION=true',
    ].join('\n');

    const rendered = renderEnvContent(template, { httpLocal: true, bindLoopback: true });
    assert.match(rendered.content, /^BIND_HOST=127\.0\.0\.1$/m);
    assert.match(rendered.content, /^COOKIE_SECURE=false$/m);
    const jwtMatch = rendered.content.match(/^JWT_SECRET=([0-9a-f]{64})$/m);
    assert.ok(jwtMatch);
    assert.doesNotMatch(rendered.content, /AI_ENCRYPTION_KEY/);

    // Post-init notices warn when COOKIE_SECURE=true with localhost CORS_ORIGINS and no --origin
    const defaultRendered = renderEnvContent(template);
    const defaultNotices = buildPostInitNotices(defaultRendered.content, { origin: null });
    assert.equal(defaultNotices.length, 2);
    assert.match(defaultNotices[0], /--http-local/);
    assert.match(defaultNotices[0], /--bind-loopback --origin=https:\/\//);
    assert.match(defaultNotices[1], /ALLOW_REGISTRATION=false/);

    // No cookie/localhost mismatch warning when --http-local or --origin is used
    const localNotices = buildPostInitNotices(rendered.content, { origin: null });
    assert.equal(localNotices.length, 1);
    assert.match(localNotices[0], /ALLOW_REGISTRATION=false/);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-init-env-'));
    try {
      const tplPath = path.join(tmpRoot, '.env.example');
      const outPath = path.join(tmpRoot, '.env');
      fs.writeFileSync(tplPath, template, 'utf8');

      const first = initEnvFile({ templatePath: tplPath, outPath });
      assert.deepEqual(first.changedKeys, ['JWT_SECRET']);
      assert.equal(first.notices.length, 2);
      assert.throws(() => initEnvFile({ templatePath: tplPath, outPath }), /already exists/);

      // Preserve existing JWT_SECRET via --fill-missing
      fs.writeFileSync(
        outPath,
        'JWT_SECRET=custom-existing-secret-value-at-least-32-chars\nCOOKIE_SECURE=true\n',
        'utf8',
      );
      const preserved = initEnvFile({ templatePath: tplPath, outPath, fillMissing: true });
      assert.deepEqual(preserved.changedKeys, []);
      assert.match(
        fs.readFileSync(outPath, 'utf8'),
        /^JWT_SECRET=custom-existing-secret-value-at-least-32-chars$/m,
      );

      // Populate blank JWT_SECRET via --fill-missing
      fs.writeFileSync(outPath, 'JWT_SECRET=\nCOOKIE_SECURE=true\n', 'utf8');
      const filled = initEnvFile({ templatePath: tplPath, outPath, fillMissing: true });
      assert.deepEqual(filled.changedKeys, ['JWT_SECRET']);
      assert.match(fs.readFileSync(outPath, 'utf8'), /^JWT_SECRET=[0-9a-f]{64}$/m);

      // End-to-end CLI execution
      const cliOut = path.join(tmpRoot, 'cli.env');
      execFileSync(
        process.execPath,
        [initEnvScriptPath, `--template=${tplPath}`, `--out=${cliOut}`, '--http-local'],
        { stdio: 'pipe' },
      );
      const cliBuf = fs.readFileSync(cliOut);
      assert.equal(cliBuf.includes(0x0d), false);
      assert.match(cliBuf.toString('utf8'), /^COOKIE_SECURE=false$/m);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('supports --port and --origin flags and keeps PORT and CORS_ORIGINS synchronized', () => {
    const portOnlyOpts = parseInitEnvArgs(['--port=8080', '--http-local']);
    assert.equal(portOnlyOpts.port, 8080);
    assert.equal(portOnlyOpts.origin, null);

    const template = [
      'PORT=3000',
      'JWT_SECRET=',
      'CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000',
    ].join('\n');

    const portSynced = renderEnvContent(template, { port: 8080 });
    assert.match(portSynced.content, /^PORT=8080$/m);
    assert.match(
      portSynced.content,
      /^CORS_ORIGINS=http:\/\/localhost:8080,http:\/\/127\.0\.0\.1:8080$/m,
    );

    const originOpts = parseInitEnvArgs([
      '--port=3001',
      '--origin=https://desk.example.com/',
      '--bind-loopback',
    ]);
    assert.equal(originOpts.port, 3001);
    assert.equal(originOpts.origin, 'https://desk.example.com');

    const originRendered = renderEnvContent(template, {
      port: originOpts.port,
      origin: originOpts.origin,
    });
    assert.match(originRendered.content, /^PORT=3001$/m);
    assert.match(originRendered.content, /^CORS_ORIGINS=https:\/\/desk\.example\.com$/m);

    assert.throws(() => parseInitEnvArgs(['--port=70000']), /Invalid --port/);
    assert.throws(() => parseInitEnvArgs(['--origin=*']), /wildcard origins are forbidden/);
    assert.throws(
      () => parseInitEnvArgs(['--origin=ftp://example.com']),
      /only http:\/\/ and https:\/\//,
    );
  });
});

describe('dev-all.mjs: cross-platform dev runner helpers', () => {
  it('parses CLI flags and constructs DEP0190-free service specs with backend cwd isolation', () => {
    assert.deepEqual(parseDevAllArgs([]), {
      help: false,
      withExtension: false,
      backendOnly: false,
    });
    assert.equal(parseDevAllArgs(['--with-extension']).withExtension, true);
    assert.equal(parseDevAllArgs(['--backend-only']).backendOnly, true);
    assert.throws(() => parseDevAllArgs(['--invalid']), /Unknown argument/);

    const winSpecs = buildServiceSpecs(
      { withExtension: true },
      {
        platform: 'win32',
        repoRoot: 'C:\\repo',
        comspec: 'C:\\Windows\\System32\\cmd.exe',
        existsSync: () => false,
      },
    );
    assert.deepEqual(
      winSpecs.map((s) => s.name),
      ['backend', 'frontend', 'extension'],
    );
    assert.equal(
      winSpecs.every((s) => s.shell === false),
      true,
    );
    assert.equal(winSpecs[0].command, 'cargo.exe');
    assert.equal(winSpecs[0].cwd, path.join('C:\\repo', 'backend'));
    assert.equal(winSpecs[1].command, 'C:\\Windows\\System32\\cmd.exe');

    // Reuses resolveCargoCommand() to resolve %USERPROFILE%\.cargo\bin\cargo.exe when present
    const resolvedWinSpecs = buildServiceSpecs(
      { backendOnly: true },
      {
        platform: 'win32',
        repoRoot: 'C:\\repo',
        env: { USERPROFILE: 'C:\\Users\\tester' },
        existsSync: (p) => p === 'C:\\Users\\tester\\.cargo\\bin\\cargo.exe',
      },
    );
    assert.equal(resolvedWinSpecs[0].command, 'C:\\Users\\tester\\.cargo\\bin\\cargo.exe');

    const posixBackendOnly = buildServiceSpecs(
      { backendOnly: true },
      { platform: 'linux', repoRoot: '/srv/webdesk', existsSync: () => false },
    );
    assert.equal(posixBackendOnly.length, 1);
    assert.equal(posixBackendOnly[0].command, 'cargo');
    assert.equal(posixBackendOnly[0].cwd, path.join('/srv/webdesk', 'backend'));
  });

  it('reuses CARGO_HOME discovery, checks missing backend/.env, and uses gentle-then-force shutdown on Windows', () => {
    const injected = buildChildEnv(
      { Path: 'C:\\Windows\\System32', CARGO_HOME: 'D:\\rust\\cargo' },
      {
        platform: 'win32',
        homeDir: 'C:\\Users\\tester',
        existsSync: (p) => p === 'D:\\rust\\cargo\\bin' || p === 'C:\\Users\\tester\\.cargo\\bin',
      },
    );
    assert.equal(
      injected.Path,
      'D:\\rust\\cargo\\bin;C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32',
    );

    const deduped = buildChildEnv(
      { Path: 'C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32' },
      {
        platform: 'win32',
        homeDir: 'C:\\Users\\tester',
        existsSync: () => true,
      },
    );
    assert.equal(deduped.Path, 'C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32');

    const missingWinHint = checkBackendEnvHint('C:\\repo', {
      platform: 'win32',
      existsSync: () => false,
    });
    assert.match(missingWinHint ?? '', /Copy-Item backend\\\.env\.example backend\\\.env/);
    assert.equal(
      checkBackendEnvHint('C:\\repo', { platform: 'win32', existsSync: () => true }),
      null,
    );

    const killed = [];
    terminateChild({ pid: 4321, exitCode: null, signalCode: null, kill: () => {} }, 'SIGTERM', {
      platform: 'linux',
      killFn: (pid, sig) => killed.push([pid, sig]),
    });
    assert.deepEqual(killed, [[-4321, 'SIGTERM']]);

    const spawned = [];
    const emitters = [];
    let attachedErrorHandler = false;
    const mockSpawn = (cmd, args) => {
      spawned.push([cmd, args]);
      const emitter = new EventEmitter();
      const origOn = emitter.on.bind(emitter);
      emitter.on = (ev, fn) => {
        if (ev === 'error') attachedErrorHandler = true;
        return origOn(ev, fn);
      };
      emitters.push(emitter);
      return emitter;
    };

    // Graceful signal uses taskkill /T without immediately escalating to /F so console children
    // retain their graceful shutdown window before SIGKILL fires.
    assert.equal(WINDOWS_GRACEFUL_SHUTDOWN_MS, 2000);
    const aliveChild = { pid: 9876, exitCode: null, signalCode: null, kill: () => {} };
    terminateChild(aliveChild, 'SIGINT', {
      platform: 'win32',
      spawnFn: mockSpawn,
    });
    assert.deepEqual(spawned, [['taskkill', ['/pid', '9876', '/T']]]);
    // Non-zero taskkill /T exit on a console process must NOT immediately trigger /F
    emitters[0].emit('exit', 128);
    assert.deepEqual(spawned, [['taskkill', ['/pid', '9876', '/T']]]);

    // When graceful taskkill /T exits 0, no /F escalation is spawned
    spawned.length = 0;
    emitters.length = 0;
    terminateChild({ pid: 2468, exitCode: null, signalCode: null, kill: () => {} }, 'SIGTERM', {
      platform: 'win32',
      spawnFn: mockSpawn,
    });
    emitters[0].emit('exit', 0);
    assert.deepEqual(spawned, [['taskkill', ['/pid', '2468', '/T']]]);

    // Timeout fallback SIGKILL uses taskkill /T /F directly
    spawned.length = 0;
    terminateChild({ pid: 9876, exitCode: null, signalCode: null, kill: () => {} }, 'SIGKILL', {
      platform: 'win32',
      spawnFn: mockSpawn,
    });
    assert.deepEqual(spawned, [['taskkill', ['/pid', '9876', '/T', '/F']]]);
    assert.equal(attachedErrorHandler, true);
  });

  it('grants Windows graceful SIGINT window, drains stderr until close, returns exit code without mutating process.exitCode', async () => {
    const keepAlive = setInterval(() => {}, 10);
    const initialProcessExitCode = process.exitCode;
    try {
      // 1. Windows user SIGINT: child exits gracefully inside window -> NO taskkill /F called, exit code 0
      const gracefulSignalTarget = new EventEmitter();
      const gracefulKillCalls = [];
      let gracefulChild = null;
      const gracefulPromise = runServices(
        [{ name: 'backend', color: '', command: 'cargo', args: ['run'], cwd: rootDir }],
        {
          platform: 'win32',
          useColor: false,
          forceKillTimeoutMs: 120,
          registerSignals: true,
          signalTarget: gracefulSignalTarget,
          stdout: { write: () => {} },
          stderr: { write: () => {} },
          spawnFn: (cmd, args) => {
            if (cmd === 'taskkill') {
              gracefulKillCalls.push(args);
              return new EventEmitter();
            }
            gracefulChild = new EventEmitter();
            gracefulChild.pid = 6666;
            gracefulChild.stdout = null;
            gracefulChild.stderr = null;
            gracefulChild.exitCode = null;
            gracefulChild.signalCode = null;
            gracefulChild.kill = () => {};
            return gracefulChild;
          },
        },
      );
      queueMicrotask(() => {
        gracefulSignalTarget.emit('SIGINT');
        setTimeout(() => {
          gracefulChild.exitCode = 0;
          gracefulChild.emit('close', 0, null);
        }, 15);
      });
      const gracefulExit = await gracefulPromise;
      assert.equal(gracefulExit, 0);
      assert.equal(gracefulKillCalls.length, 0);

      // 2. Windows user SIGINT timeout: stubborn child escalates to taskkill /T /F after window, exit code stays 0
      const signalTarget = new EventEmitter();
      const stdoutChunks = [];
      const stderrChunks = [];
      const killCalls = [];

      const sigIntPromise = runServices(
        [{ name: 'backend', color: '', command: 'cargo', args: ['run'], cwd: rootDir }],
        {
          platform: 'win32',
          useColor: false,
          forceKillTimeoutMs: 25,
          registerSignals: true,
          signalTarget,
          stdout: { write: (s) => stdoutChunks.push(s) },
          stderr: { write: (s) => stderrChunks.push(s) },
          spawnFn: (cmd, args) => {
            if (cmd === 'taskkill') {
              killCalls.push(args);
              return new EventEmitter();
            }
            // Stubborn child that never emits 'close' so forceKillTimeoutMs triggers
            const stubborn = new EventEmitter();
            stubborn.pid = 7777;
            stubborn.stdout = null;
            stubborn.stderr = null;
            stubborn.exitCode = null;
            stubborn.signalCode = null;
            stubborn.kill = () => {};
            return stubborn;
          },
        },
      );

      queueMicrotask(() => signalTarget.emit('SIGINT'));
      const sigIntExit = await sigIntPromise;
      assert.equal(sigIntExit, 0);
      assert.deepEqual(killCalls, [['/pid', '7777', '/T', '/F']]);
      assert.match(stderrChunks.join(''), /Force killing/);

      // 3. Waits for `close` (after stderr pipe drains) rather than `exit`, preserving trailing crash logs
      const crashStderrChunks = [];
      const crashExit = await runServices(
        [{ name: 'backend', color: '', command: 'cargo', args: ['run'], cwd: rootDir }],
        {
          platform: 'linux',
          useColor: false,
          forceKillTimeoutMs: 25,
          registerSignals: false,
          stdout: { write: () => {} },
          stderr: { write: (s) => crashStderrChunks.push(s) },
          spawnFn: () => {
            const fake = new EventEmitter();
            const errPipe = new PassThrough();
            fake.pid = 1009;
            fake.stdout = null;
            fake.stderr = errPipe;
            fake.exitCode = null;
            fake.signalCode = null;
            fake.kill = () => {};
            queueMicrotask(() => {
              fake.exitCode = 1;
              // Emit 'exit' first while final crash line is still buffered on stderr
              fake.emit('exit', 1, null);
              setTimeout(() => {
                errPipe.end('fatal: trailing panic backtrace line');
                errPipe.once('close', () => {
                  fake.emit('close', 1, null);
                });
              }, 10);
            });
            return fake;
          },
        },
      );
      assert.equal(crashExit, 1);
      assert.match(crashStderrChunks.join(''), /fatal: trailing panic backtrace line/);

      // 4. Unexpected child close returns non-zero without mutating global process.exitCode
      const unexpectedExit = await runServices(
        [
          { name: 'backend', color: '', command: 'cargo', args: ['run'], cwd: rootDir },
          { name: 'frontend', color: '', command: 'pnpm', args: ['dev'], cwd: rootDir },
        ],
        {
          platform: 'linux',
          useColor: false,
          forceKillTimeoutMs: 25,
          registerSignals: false,
          stdout: { write: () => {} },
          stderr: { write: () => {} },
          spawnFn: (cmd) => {
            const fake = new EventEmitter();
            fake.pid = cmd === 'cargo' ? 1001 : 1002;
            fake.stdout = null;
            fake.stderr = null;
            fake.exitCode = null;
            fake.signalCode = null;
            fake.kill = () => {};
            if (cmd === 'cargo') {
              queueMicrotask(() => {
                fake.exitCode = 2;
                fake.emit('close', 2, null);
              });
            }
            return fake;
          },
        },
      );
      assert.equal(unexpectedExit, 2);
      assert.equal(process.exitCode, initialProcessExitCode);
    } finally {
      clearInterval(keepAlive);
    }
  });

  it('exits with non-zero code on child ENOENT without mutating global process.exitCode', async () => {
    const initialProcessExitCode = process.exitCode;
    const stderrChunks = [];
    const stdoutChunks = [];
    const exitCode = await runServices(
      [
        {
          name: 'backend',
          color: '',
          command: 'definitely-nonexistent-webdesk-binary-xyz',
          args: [],
          cwd: rootDir,
        },
      ],
      {
        registerSignals: false,
        useColor: false,
        stdout: { write: (s) => stdoutChunks.push(s) },
        stderr: { write: (s) => stderrChunks.push(s) },
        spawnFn: () => {
          const fakeChild = new EventEmitter();
          fakeChild.stdout = null;
          fakeChild.stderr = null;
          fakeChild.exitCode = null;
          fakeChild.signalCode = null;
          fakeChild.kill = () => {};
          queueMicrotask(() => {
            fakeChild.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
          });
          return fakeChild;
        },
      },
    );

    assert.equal(exitCode, 1);
    assert.match(stderrChunks.join(''), /Failed to start/);
    assert.equal(process.exitCode, initialProcessExitCode);
  });
});

describe('run-cargo.mjs: cross-platform cargo auto-discovery', () => {
  it('resolves cargo from %USERPROFILE%\\.cargo\\bin on Windows and $CARGO_HOME/bin on POSIX', async () => {
    const winCmd = resolveCargoCommand(
      { USERPROFILE: 'C:\\Users\\dev' },
      {
        platform: 'win32',
        existsSync: (p) => p === 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe',
      },
    );
    assert.equal(winCmd, 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe');

    const winEnv = buildCargoEnv(
      { Path: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\dev' },
      {
        platform: 'win32',
        existsSync: (p) => p === 'C:\\Users\\dev\\.cargo\\bin',
      },
    );
    assert.equal(winEnv.Path, 'C:\\Users\\dev\\.cargo\\bin;C:\\Windows\\System32');

    const posixCmd = resolveCargoCommand(
      { CARGO_HOME: '/opt/cargo', HOME: '/home/dev' },
      {
        platform: 'linux',
        existsSync: (p) => p === '/opt/cargo/bin/cargo',
      },
    );
    assert.equal(posixCmd, '/opt/cargo/bin/cargo');

    const missingResult = await runCargo(['--version'], {
      platform: 'linux',
      existsSync: () => false,
      spawnFn: () => {
        const fakeChild = new EventEmitter();
        queueMicrotask(() => {
          fakeChild.emit(
            'error',
            Object.assign(new Error('spawn cargo ENOENT'), { code: 'ENOENT' }),
          );
        });
        return fakeChild;
      },
    });
    assert.equal(missingResult.code, 1);
  });
});

describe('check-shared-constants.mjs & pnpm catalog parser', () => {
  it('evaluates safe integer expressions, scans brace-balanced blocks regardless of indentation, and verifies all repo shared constants parity', () => {
    assert.equal(evalSafeIntExpr('256 * 1024'), 262144);
    assert.equal(evalSafeIntExpr('262_144'), 262144);
    assert.equal(evalSafeIntExpr('20'), 20);
    assert.throws(
      () => evalSafeIntExpr('process.exit(1)'),
      /Unsupported integer constant expression/,
    );

    // Brace-depth balanced scanner handles arbitrary indentation, strings, comments, raw strings,
    // comma/paren-adjacent Rust lifetimes (`<'a,'b>`, `('a, 'b)`), and line-start loop labels (`'outer: loop`).
    const sampleRust = [
      "pub fn demo<'a,'b>(s: &'a str, pair: ('a, 'b)) -> usize {",
      '  // comment with } brace',
      '  /* nested /* } */ comment */',
      '  let a = "string with } inside";',
      '  let b = r#"raw } string"#;',
      "  let c = '}';",
      "'outer: loop {",
      "    'inner: for _ in 0..1 {",
      "      break 'outer;",
      '    }',
      '  }',
      '  if s.len() > 0 {',
      '    return 42;',
      '  }',
      '  0',
      '}',
    ].join('\n');
    const inner = extractBalancedBraceBlock(sampleRust, sampleRust.indexOf('{'));
    assert.ok(inner?.includes('return 42;') && inner.trim().endsWith('0'));

    // TS single-quoted string containing `}` inside parentheses is still treated as a string
    const sampleTsWithBraceString = "export const fn = () => { return fmt('hello } world'); };";
    const tsInner = extractBalancedBraceBlock(
      sampleTsWithBraceString,
      sampleTsWithBraceString.indexOf('{'),
    );
    assert.equal(tsInner?.trim(), "return fmt('hello } world');");

    // extractQuotedStrings strips line & block comments before extracting while preserving URLs inside strings
    assert.deepEqual(
      extractQuotedStrings(
        [
          '// "commented-out"',
          '/* "block-commented" /* nested "deep" */ */',
          '"https://example.com",',
          "'valid-item', // 'trailing-comment'",
        ].join('\n'),
      ),
      ['https://example.com', 'valid-item'],
    );

    const jsonParity = verifyConstantsJsonParity(rootDir);
    assert.equal(jsonParity.ok, true, jsonParity.errors.join('; '));
    assert.ok(jsonParity.checkedCount >= 60);

    const repoResult = verifySharedConstants(rootDir);
    assert.equal(repoResult.ok, true, repoResult.errors.join('; '));
    assert.equal(repoResult.verified.length, SHARED_CONSTANT_SPECS.length);
    const verifiedNames = new Set(repoResult.verified.map((v) => v.name));
    assert.ok(verifiedNames.has('API_ERROR_REASON_CODES'));
    assert.ok(verifiedNames.has('AUTH_LOGIN_SUCCESS_PER_MIN'));
    assert.ok(verifiedNames.has('MAX_ACTIVE_SESSIONS_PER_USER'));
    assert.ok(verifiedNames.has('MAX_SESSIONS_LIST_LIMIT'));

    const preloadRepo = verifyPreloadStorageKeys(rootDir);
    assert.equal(preloadRepo.ok, true, preloadRepo.errors.join('; '));

    const runtimeDepsRepo = verifyRuntimeDependencyParity(rootDir);
    assert.equal(runtimeDepsRepo.ok, true, runtimeDepsRepo.errors.join('; '));
  });

  it('detects TypeScript preload storage key drift and frontend/extension runtime dependency drift', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-preload-deps-drift-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'packages', 'shared', 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'extension', 'src', 'preload'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'frontend'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'src', 'constants.ts'),
        [
          'export const WEB_STORAGE_KEYS = {',
          "  BOUND_USER_ID: 'webdesk_bound_user_id_v1',",
          "  USER_CONFIG_PREFIX: 'webdesk_user_config_v1:',",
          '} as const;',
          'export const SESSION_PRIVACY_PREFIXES = [WEB_STORAGE_KEYS.USER_CONFIG_PREFIX] as const;',
          'export const EXTENSION_STORAGE_KEYS = {',
          "  SERVER_URL: 'webdesk_server_url',",
          "  AUTH_TOKEN: 'webdesk_auth_token',",
          "  AUTH_STORAGE_MODE: 'webdesk_auth_storage_mode',",
          '} as const;',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'src', 'preload', 'core.ts'),
        [
          "import { EXTENSION_STORAGE_KEYS, WEB_STORAGE_KEYS, normalizeServerBaseUrl } from '@webdesk/shared';",
          'export const keys = [EXTENSION_STORAGE_KEYS.SERVER_URL, EXTENSION_STORAGE_KEYS.AUTH_TOKEN, EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE, WEB_STORAGE_KEYS.BOUND_USER_ID];',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'frontend', 'package.json'),
        JSON.stringify({ dependencies: { react: 'catalog:', zustand: 'catalog:' } }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'package.json'),
        JSON.stringify({ dependencies: { react: 'catalog:' } }),
        'utf8',
      );

      const preloadDrift = verifyPreloadStorageKeys(tmpRoot);
      assert.equal(preloadDrift.ok, false);
      assert.match(preloadDrift.errors.join('; '), /SESSION_PRIVACY_PREFIXES/);

      const depsDrift = verifyRuntimeDependencyParity(tmpRoot);
      assert.equal(depsDrift.ok, false);
      assert.match(depsDrift.errors[0], /zustand/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('uses packages/shared/constants.json as canonical source and detects both TS and Rust constant drift', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-const-drift-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'packages', 'shared', 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'backend', 'src', 'routes', 'upload'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'constants.json'),
        JSON.stringify(
          {
            protocol: { API_BASE_PATH: '/api/v1' },
            defaults: { DEFAULT_EXTENSION_ID: 'abc123' },
            quotas: { MAX_SVG_UPLOAD_BYTES: 262144, MAX_MANUAL_BACKUPS: 20 },
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'src', 'constants.ts'),
        [
          "export const API_BASE_PATH = '/api/v2' as const;",
          "export const DEFAULT_EXTENSION_ID = 'abc123' as const;",
          'export const QUOTA_LIMITS = { MAX_SVG_UPLOAD_BYTES: 256 * 1024, MAX_MANUAL_BACKUPS: 20 } as const;',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'src', 'index.ts'),
        "export * from './constants.ts';\n",
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'src', 'lib.rs'),
        'pub const API_BASE_PATH: &str = "/api/v1";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'src', 'config.rs'),
        'pub const DEFAULT_EXTENSION_ID: &str = "abc123";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'src', 'routes', 'upload', 'svg.rs'),
        'pub const MAX_SVG_UPLOAD_BYTES: usize = 128 * 1024;\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'backend', 'src', 'routes', 'config.rs'),
        'const MAX_MANUAL_BACKUPS_PER_USER: i64 = 20;\n',
        'utf8',
      );

      const jsonCheck = verifyConstantsJsonParity(tmpRoot);
      assert.equal(jsonCheck.ok, false);
      assert.match(jsonCheck.errors[0], /API_BASE_PATH/);

      const subset = SHARED_CONSTANT_SPECS.filter((spec) =>
        [
          'API_BASE_PATH',
          'DEFAULT_EXTENSION_ID',
          'MAX_SVG_UPLOAD_BYTES',
          'MAX_MANUAL_BACKUPS',
        ].includes(spec.name),
      );
      const res = verifySharedConstants(tmpRoot, subset);
      assert.equal(res.ok, false);
      assert.equal(res.errors.length, 2);
      assert.match(res.errors[0], /API_BASE_PATH/);
      assert.match(res.errors[0], /packages\/shared\/constants\.json/);
      assert.match(res.errors[1], /MAX_SVG_UPLOAD_BYTES/);
      assert.match(res.errors[1], /packages\/shared\/constants\.json/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('parses pnpm-workspace.yaml catalog entries accurately', () => {
    const catalog = parseWorkspaceCatalog(
      [
        'packages:',
        "  - 'frontend'",
        'catalog:',
        "  '@dnd-kit/core': '^6.3.1'",
        "  react: '^19.1.0'",
        "  typescript: '^5.8.3'",
      ].join('\n'),
    );
    assert.equal(catalog.get('@dnd-kit/core'), '^6.3.1');
    assert.equal(catalog.get('react'), '^19.1.0');
    assert.equal(catalog.get('typescript'), '^5.8.3');
  });
});

describe('bump-version.mjs: unified 6-file workspace version bumper', () => {
  it('validates SemVer inputs, updates all 6 files for stable & prerelease versions, and invokes cargo offline update', async () => {
    assert.deepEqual(validateSemver('1.2.3'), {
      version: '1.2.3',
      numericCore: '1.2.3',
      isPrerelease: false,
    });
    assert.deepEqual(validateSemver('v2.0.0-rc.1'), {
      version: '2.0.0-rc.1',
      numericCore: '2.0.0',
      isPrerelease: true,
    });
    assert.throws(() => validateSemver('not-a-version'), /Invalid SemVer/);
    assert.deepEqual(parseBumpArgs(['1.2.0', '--dry-run']), {
      help: false,
      version: '1.2.0',
      dryRun: true,
      skipCargo: false,
    });

    const sampleCargo = [
      '[package]',
      'name = "webdesk-backend"',
      'version = "1.0.0"',
      'edition = "2024"',
      '',
      '[dependencies]',
      'serde = { version = "1.0.219" }',
      '',
    ].join('\n');
    const updatedCargo = updateCargoTomlVersion(sampleCargo, '1.3.0-beta.2');
    assert.match(updatedCargo, /^version = "1\.3\.0-beta\.2"$/m);
    assert.match(updatedCargo, /serde = \{ version = "1\.0\.219" \}/);

    const manifestPre = JSON.parse(
      updateManifestVersion(
        JSON.stringify({ manifest_version: 3, name: 'WebDesk', version: '1.0.0' }),
        validateSemver('1.3.0-beta.2'),
      ),
    );
    assert.equal(manifestPre.version, '1.3.0');
    assert.equal(manifestPre.version_name, '1.3.0-beta.2');

    const manifestStable = JSON.parse(
      updateManifestVersion(JSON.stringify(manifestPre), validateSemver('1.3.0')),
    );
    assert.equal(manifestStable.version, '1.3.0');
    assert.equal(manifestStable.version_name, undefined);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-bump-version-'));
    try {
      for (const rel of [
        'package.json',
        'frontend/package.json',
        'extension/package.json',
        'packages/shared/package.json',
      ]) {
        const abs = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, `${JSON.stringify({ name: rel, version: '1.0.0' }, null, 2)}\n`);
      }
      fs.mkdirSync(path.join(tmpRoot, 'backend'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'backend', 'Cargo.toml'), sampleCargo);
      fs.mkdirSync(path.join(tmpRoot, 'extension', 'public'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'extension', 'public', 'manifest.json'),
        `${JSON.stringify({ manifest_version: 3, version: '1.0.0' }, null, 2)}\n`,
      );

      // Dry-run does not modify disk or invoke cargo
      const cargoCalls = [];
      const dryRes = await bumpWorkspaceVersion('1.1.0-alpha.1', {
        baseDir: tmpRoot,
        dryRun: true,
        runCargoFn: async (args) => {
          cargoCalls.push(args);
          return { code: 0 };
        },
      });
      assert.equal(dryRes.updatedFiles.length, 6);
      assert.equal(dryRes.cargoLockUpdated, false);
      assert.equal(cargoCalls.length, 0);
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(tmpRoot, 'package.json'), 'utf8')).version,
        '1.0.0',
      );

      // Real run updates all 6 files and invokes cargo update --workspace --offline
      const realRes = await bumpWorkspaceVersion('1.1.0-alpha.1', {
        baseDir: tmpRoot,
        runCargoFn: async (args) => {
          cargoCalls.push(args);
          return { code: 0 };
        },
      });
      assert.equal(realRes.updatedFiles.length, 6);
      assert.equal(realRes.cargoLockUpdated, true);
      assert.equal(cargoCalls.length, 1);
      assert.deepEqual(cargoCalls[0].slice(0, 4), [
        'update',
        '--workspace',
        '--offline',
        '--manifest-path',
      ]);
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(tmpRoot, 'packages/shared/package.json'), 'utf8'))
          .version,
        '1.1.0-alpha.1',
      );
      const bumpedManifest = JSON.parse(
        fs.readFileSync(path.join(tmpRoot, 'extension/public/manifest.json'), 'utf8'),
      );
      assert.equal(bumpedManifest.version, '1.1.0');
      assert.equal(bumpedManifest.version_name, '1.1.0-alpha.1');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
