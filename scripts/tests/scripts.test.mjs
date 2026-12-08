import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
  TAR_FILE_MODE,
  createFullTarGzArchive,
  createOnlineSqliteSnapshot,
  formatTimestamp,
  parseCliArgs as parseBackupArgs,
} from '../backup-sqlite.mjs';
import {
  SHARED_CONSTANT_SPECS,
  evalSafeIntExpr,
  verifySharedConstants,
} from '../check-shared-constants.mjs';
import {
  buildChildEnv,
  buildServiceSpecs,
  parseCliArgs as parseDevAllArgs,
  terminateChild,
} from '../dev-all.mjs';
import { initEnvFile, parseCliArgs as parseInitEnvArgs, renderEnvContent } from '../init-env.mjs';
import {
  checkRustToolchainParity,
  parseWorkspaceCatalog,
  stripCommentsAndStrings,
} from '../lint-check.mjs';
import {
  SAFE_DIR_MODE,
  SAFE_FILE_MODE,
  applyRestore,
  checkActiveWalWrite,
  extractTarGzStream,
  verifyBackupArchive,
} from '../restore-sqlite.mjs';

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

  it('verifies 4-way Rust toolchain parity on repo and catches version drift', () => {
    const repoCheck = checkRustToolchainParity(rootDir);
    assert.equal(repoCheck.ok, true, repoCheck.errors.join('; '));
    assert.equal(repoCheck.sources.length, 4);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-rust-parity-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, '.github', 'workflows'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'rust-toolchain.toml'), '[toolchain]\nchannel = "1.99.0"\n');
      fs.writeFileSync(path.join(tmpRoot, 'Dockerfile'), 'ARG RUST_VERSION=1.98.0\n');
      fs.writeFileSync(path.join(tmpRoot, '.github', 'workflows', 'ci.yml'), 'toolchain: 1.99.0\n');
      fs.writeFileSync(
        path.join(tmpRoot, '.github', 'workflows', 'release.yml'),
        'toolchain: 1.99.0\n',
      );

      const drift = checkRustToolchainParity(tmpRoot);
      assert.equal(drift.ok, false);
      assert.match(drift.errors[0], /Dockerfile \(1\.98\.0\) !== rust-toolchain\.toml \(1\.99\.0\)/);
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
});

describe('init-env.mjs: cross-platform .env & secret initializer', () => {
  it('generates distinct 64-hex secrets, respects --fill-missing/--http-local/--bind-loopback, and guards overwrite', () => {
    const opts = parseInitEnvArgs(['--http-local', '--bind-loopback', '--fill-missing']);
    assert.equal(opts.httpLocal, true);
    assert.equal(opts.bindLoopback, true);
    assert.equal(opts.fillMissing, true);

    const template = [
      'BIND_HOST=0.0.0.0',
      'JWT_SECRET=',
      'AI_ENCRYPTION_KEY=',
      'COOKIE_SECURE=true',
    ].join('\n');

    const rendered = renderEnvContent(template, { httpLocal: true, bindLoopback: true });
    assert.match(rendered.content, /^BIND_HOST=127\.0\.0\.1$/m);
    assert.match(rendered.content, /^COOKIE_SECURE=false$/m);
    const jwtMatch = rendered.content.match(/^JWT_SECRET=([0-9a-f]{64})$/m);
    const aiMatch = rendered.content.match(/^AI_ENCRYPTION_KEY=([0-9a-f]{64})$/m);
    assert.ok(jwtMatch && aiMatch);
    assert.notEqual(jwtMatch[1], aiMatch[1]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-init-env-'));
    try {
      const tplPath = path.join(tmpRoot, '.env.example');
      const outPath = path.join(tmpRoot, '.env');
      fs.writeFileSync(tplPath, template, 'utf8');

      const first = initEnvFile({ templatePath: tplPath, outPath });
      assert.deepEqual(first.changedKeys, ['JWT_SECRET', 'AI_ENCRYPTION_KEY']);
      assert.throws(() => initEnvFile({ templatePath: tplPath, outPath }), /already exists/);

      // Preserve existing JWT_SECRET while populating blank AI_ENCRYPTION_KEY via --fill-missing
      fs.writeFileSync(
        outPath,
        'JWT_SECRET=custom-existing-secret-value-at-least-32-chars\nAI_ENCRYPTION_KEY=\n',
        'utf8',
      );
      const filled = initEnvFile({ templatePath: tplPath, outPath, fillMissing: true });
      assert.deepEqual(filled.changedKeys, ['AI_ENCRYPTION_KEY']);
      const finalText = fs.readFileSync(outPath, 'utf8');
      assert.match(finalText, /^JWT_SECRET=custom-existing-secret-value-at-least-32-chars$/m);
      assert.match(finalText, /^AI_ENCRYPTION_KEY=[0-9a-f]{64}$/m);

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
    assert.equal(winSpecs.every((s) => s.shell === false), true);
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

  it('injects %USERPROFILE%\\.cargo\\bin on Windows without duplicating and terminates POSIX process groups', () => {
    const injected = buildChildEnv(
      { Path: 'C:\\Windows\\System32' },
      {
        platform: 'win32',
        homeDir: 'C:\\Users\\tester',
        existsSync: (p) => p === 'C:\\Users\\tester\\.cargo\\bin',
      },
    );
    assert.equal(injected.Path, 'C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32');

    const deduped = buildChildEnv(
      { Path: 'C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32' },
      {
        platform: 'win32',
        homeDir: 'C:\\Users\\tester',
        existsSync: () => true,
      },
    );
    assert.equal(deduped.Path, 'C:\\Users\\tester\\.cargo\\bin;C:\\Windows\\System32');

    const killed = [];
    terminateChild(
      { pid: 4321, exitCode: null, signalCode: null, kill: () => {} },
      'SIGTERM',
      {
        platform: 'linux',
        killFn: (pid, sig) => killed.push([pid, sig]),
      },
    );
    assert.deepEqual(killed, [[-4321, 'SIGTERM']]);

    const spawned = [];
    terminateChild(
      { pid: 9876, exitCode: null, signalCode: null, kill: () => {} },
      'SIGINT',
      {
        platform: 'win32',
        spawnFn: (cmd, args) => spawned.push([cmd, args]),
      },
    );
    assert.deepEqual(spawned, [['taskkill', ['/pid', '9876', '/T', '/F']]]);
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
