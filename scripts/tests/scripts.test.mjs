import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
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
  SHARED_CONSTANT_SPECS,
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
} from '../dev-all.mjs';
import {
  buildPostInitNotices,
  initEnvFile,
  parseCliArgs as parseInitEnvArgs,
  renderEnvContent,
} from '../init-env.mjs';
import {
  checkDockerEmbeddedAssets,
  checkRustToolchainParity,
  isExcludedByDockerignore,
  parseWorkspaceCatalog,
  stripCommentsAndStrings,
} from '../lint-check.mjs';
import {
  applyRestore,
  checkActiveWalWrite,
  DEFAULT_DB_NAME,
  DEFAULT_UPLOADS_DIR,
  extractTarGzStream,
  formatRemoveWalCommand,
  parseCliArgs as parseRestoreArgs,
  probeDatabaseExclusiveLock,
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

  it('distinguishes TypeScript generics from JSX opening tags in TSX files', () => {
    const source = [
      'const identity = <T,>(value: T): T => value;',
      'function wrap<T extends { id: string }>(item: T) {',
      '  return <span>{item.id}</span>;',
      '}',
    ].join('\n');

    const stripped = stripCommentsAndStrings(source, true);
    assert.equal(stripped.split('\n').length, source.split('\n').length);
    assert.match(stripped, /identity/);
    assert.match(stripped, /wrap/);
    assert.match(stripped, /item\.id/);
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
  it('parses --keep-standalone-db flag and formats backup timestamps strictly in UTC', () => {
    const defaultOpts = parseBackupArgs([]);
    assert.equal(defaultOpts.keepStandaloneDb, false);

    const keepOpts = parseBackupArgs(['--keep-standalone-db', '--keep-days=7']);
    assert.equal(keepOpts.keepStandaloneDb, true);
    assert.equal(keepOpts.keepDays, 7);

    assert.equal(formatTimestamp(new Date('2026-12-08T01:02:03.456Z')), '20261208-010203');
    assert.equal(TAR_FILE_MODE, 0o644);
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

      // 2. Rollback webdesk.db when uploads/ replacement throws
      const rollbackDir = path.join(tmpRoot, 'rollback-target');
      fs.mkdirSync(rollbackDir, { recursive: true });
      const origDbPath = path.join(rollbackDir, 'webdesk.db');
      const origDb = new DatabaseSync(origDbPath);
      try {
        origDb.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('original-value');");
      } finally {
        origDb.close();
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

      // Verify webdesk.db was rolled back intact and no temp rollback file remains
      const afterDb = new DatabaseSync(origDbPath, { readOnly: true });
      const row = afterDb.prepare('SELECT v FROM t').get();
      afterDb.close();
      assert.equal(row.v, 'original-value');
      assert.equal(
        fs.readdirSync(rollbackDir).some((f) => f.startsWith('.webdesk.db.pre-restore-')),
        false,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('supports custom --db-name and --uploads-dir in parseCliArgs, applyRestore, and CLI execution', async () => {
    const defaultOpts = parseRestoreArgs([]);
    assert.equal(defaultOpts.dbName, DEFAULT_DB_NAME);
    assert.equal(defaultOpts.uploadsDir, DEFAULT_UPLOADS_DIR);

    const eqOpts = parseRestoreArgs(['--db-name=custom.db', '--uploads-dir=media/assets']);
    assert.equal(eqOpts.dbName, 'custom.db');
    assert.equal(eqOpts.uploadsDir, 'media/assets');

    const spaceOpts = parseRestoreArgs(['--db-name', 'prod.sqlite', '--uploads-dir', 'custom-up']);
    assert.equal(spaceOpts.dbName, 'prod.sqlite');
    assert.equal(spaceOpts.uploadsDir, 'custom-up');

    assert.throws(() => parseRestoreArgs(['--db-name=']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=../evil.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=sub/custom.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--db-name=C:evil.db']), /Invalid --db-name/);
    assert.throws(() => parseRestoreArgs(['--uploads-dir=']), /Invalid --uploads-dir/);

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

      // 1. Custom relative --db-name & --uploads-dir via applyRestore
      const targetRelDir = path.join(tmpRoot, 'target-rel');
      const existingCustomUploads = path.join(targetRelDir, 'custom-media');
      fs.mkdirSync(existingCustomUploads, { recursive: true });
      fs.writeFileSync(path.join(existingCustomUploads, 'stale.txt'), 'dirty');
      fs.writeFileSync(path.join(targetRelDir, 'prod.db-shm'), 'stale-shm');

      const verifiedRel = await verifyBackupArchive(archivePath, { keepStagingDir: true });
      const resRel = await applyRestore(verifiedRel, archivePath, targetRelDir, true, {
        dbName: 'prod.db',
        uploadsDir: 'custom-media',
      });
      assert.equal(resRel.restoredUploads, 1);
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
        ],
        { encoding: 'utf8' },
      );
      assert.match(guideOutput, /--db-name="app\.sqlite"/);
      assert.match(guideOutput, /--uploads-dir=/);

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
      { platform: 'win32', repoRoot: 'C:\\repo', comspec: 'C:\\Windows\\System32\\cmd.exe' },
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

    const posixBackendOnly = buildServiceSpecs(
      { backendOnly: true },
      { platform: 'linux', repoRoot: '/srv/webdesk' },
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
    let attachedErrorHandler = false;
    const mockSpawn = (cmd, args) => {
      spawned.push([cmd, args]);
      const emitter = new EventEmitter();
      const origOn = emitter.on.bind(emitter);
      emitter.on = (ev, fn) => {
        if (ev === 'error') attachedErrorHandler = true;
        return origOn(ev, fn);
      };
      return emitter;
    };

    // Graceful signal uses taskkill /T (without /F)
    terminateChild({ pid: 9876, exitCode: null, signalCode: null, kill: () => {} }, 'SIGINT', {
      platform: 'win32',
      spawnFn: mockSpawn,
    });
    // Timeout fallback SIGKILL escalates to taskkill /T /F
    terminateChild({ pid: 9876, exitCode: null, signalCode: null, kill: () => {} }, 'SIGKILL', {
      platform: 'win32',
      spawnFn: mockSpawn,
    });
    assert.deepEqual(spawned, [
      ['taskkill', ['/pid', '9876', '/T']],
      ['taskkill', ['/pid', '9876', '/T', '/F']],
    ]);
    assert.equal(attachedErrorHandler, true);
  });

  it('exits with non-zero code on child ENOENT instead of silently exiting 0', async () => {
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
    // Reset process.exitCode modified by runServices during test
    process.exitCode = 0;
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
  it('evaluates safe integer expressions and verifies all repo shared constants parity', () => {
    assert.equal(evalSafeIntExpr('256 * 1024'), 262144);
    assert.equal(evalSafeIntExpr('262_144'), 262144);
    assert.equal(evalSafeIntExpr('20'), 20);
    assert.throws(
      () => evalSafeIntExpr('process.exit(1)'),
      /Unsupported integer constant expression/,
    );

    const repoResult = verifySharedConstants(rootDir);
    assert.equal(repoResult.ok, true, repoResult.errors.join('; '));
    assert.equal(repoResult.verified.length, SHARED_CONSTANT_SPECS.length);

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

  it('scans packages/shared/src/constants.ts seamlessly and detects Rust constant drift', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-const-drift-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'packages', 'shared', 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'backend', 'src', 'routes', 'upload'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'src', 'constants.ts'),
        [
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

      const subset = SHARED_CONSTANT_SPECS.filter((spec) =>
        ['DEFAULT_EXTENSION_ID', 'MAX_SVG_UPLOAD_BYTES', 'MAX_MANUAL_BACKUPS'].includes(spec.name),
      );
      const res = verifySharedConstants(tmpRoot, subset);
      assert.equal(res.ok, false);
      assert.equal(res.errors.length, 1);
      assert.match(res.errors[0], /MAX_SVG_UPLOAD_BYTES/);
      assert.match(res.errors[0], /packages\/shared\/src\/constants\.ts/);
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
