import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { parseWorkspaceCatalog, stripCommentsAndStrings } from '../lint-check.mjs';
import { evalSafeIntExpr, verifySharedConstants } from '../check-shared-constants.mjs';
import {
  createFullTarGzArchive,
  createOnlineSqliteSnapshot,
  parseCliArgs as parseBackupArgs,
} from '../backup-sqlite.mjs';
import {
  SAFE_DIR_MODE,
  SAFE_FILE_MODE,
  applyRestore,
  extractTarGzStream,
  verifyBackupArchive,
} from '../restore-sqlite.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(testDir, '..', '..');
const backupScriptPath = path.join(rootDir, 'scripts', 'backup-sqlite.mjs');
const restoreScriptPath = path.join(rootDir, 'scripts', 'restore-sqlite.mjs');

describe('lint-check.mjs: stripCommentsAndStrings', () => {
  it('strips line comments, block comments, and string literals while preserving exact line count', () => {
    const source = [
      'const a = "eval(1)"; // debugger',
      '/* multi-line',
      '   new Function("return 1")',
      '*/',
      "const b = 'document.write(2)';",
      'const c = `prefix ${realCall()} suffix debugger`;',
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
});

describe('backup-sqlite.mjs & restore-sqlite.mjs: online WAL hot backup flow', () => {
  it('parses --keep-standalone-db flag properly', () => {
    const defaultOpts = parseBackupArgs([]);
    assert.equal(defaultOpts.keepStandaloneDb, false);

    const keepOpts = parseBackupArgs(['--keep-standalone-db', '--keep-days=7']);
    assert.equal(keepOpts.keepStandaloneDb, true);
    assert.equal(keepOpts.keepDays, 7);
  });

  it('creates verified WAL snapshot, packs tar.gz, tolerates ENOENT uploads, and verifies restore', async () => {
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
          { absPath: path.join(uploadsDir, 'deleted-concurrently.png'), relPosix: 'deleted-concurrently.png' },
        ],
      });
      assert.equal(archivedCount, 1);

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
        [backupScriptPath, `--db=${dbPath}`, `--uploads=${uploadsDir}`, `--out-dir=${cliOutAuto}`, '--keep-days=0'],
        { stdio: 'pipe' },
      );
      const autoFiles = fs.readdirSync(cliOutAuto);
      assert.equal(autoFiles.some((f) => f.endsWith('.tar.gz')), true);
      assert.equal(autoFiles.some((f) => f.endsWith('.db')), false);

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
      assert.equal(keepFiles.some((f) => f.endsWith('.tar.gz')), true);
      assert.equal(keepFiles.some((f) => f.endsWith('.db')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('streams tar.gz verification & restore (PAX Unicode/long paths, multi-chunk files, WAL cleanup, no RAM payload retention)', async () => {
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

      // Apply restore into a target directory with pre-existing DB and stale WAL/SHM sidecars
      const targetDir = path.join(tmpRoot, 'restored-data');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'webdesk.db'), 'stale-db');
      fs.writeFileSync(path.join(targetDir, 'webdesk.db-wal'), 'stale-wal');
      fs.writeFileSync(path.join(targetDir, 'webdesk.db-shm'), 'stale-shm');

      // Refuses overwrite without --force
      const verifiedKeep = await verifyBackupArchive(tarGzPath, { keepStagingDir: true });
      const stagingDirPath = verifiedKeep.stagingDir;
      assert.ok(stagingDirPath && fs.existsSync(stagingDirPath));
      await assert.rejects(
        () => applyRestore(verifiedKeep, tarGzPath, targetDir, false),
        /Target database already exists/,
      );

      // Succeeds with force=true and cleans up staging directory
      const result = await applyRestore(verifiedKeep, tarGzPath, targetDir, true);
      assert.equal(result.restoredUploads, 2);
      assert.equal(fs.existsSync(stagingDirPath), false);
      assert.equal(fs.existsSync(path.join(targetDir, 'webdesk.db-wal')), false);
      assert.equal(fs.existsSync(path.join(targetDir, 'webdesk.db-shm')), false);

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

      // End-to-end CLI --apply --force execution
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

describe('check-shared-constants.mjs & pnpm catalog parser', () => {
  it('evaluates safe integer expressions and verifies repo shared constants parity', () => {
    assert.equal(evalSafeIntExpr('256 * 1024'), 262144);
    assert.equal(evalSafeIntExpr('262_144'), 262144);
    assert.equal(evalSafeIntExpr('20'), 20);
    assert.throws(() => evalSafeIntExpr('process.exit(1)'), /Unsupported integer constant expression/);

    const repoResult = verifySharedConstants(rootDir);
    assert.equal(repoResult.ok, true, repoResult.errors.join('; '));
    assert.equal(repoResult.verified.length, 3);
  });

  it('detects drift when Rust constant diverges from TypeScript shared constant', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-const-drift-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'packages', 'shared', 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'backend', 'src', 'routes', 'upload'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'packages', 'shared', 'src', 'index.ts'),
        [
          "export const DEFAULT_EXTENSION_ID = 'abc123' as const;",
          'export const QUOTA_LIMITS = { MAX_SVG_UPLOAD_BYTES: 256 * 1024, MAX_MANUAL_BACKUPS: 20 } as const;',
        ].join('\n'),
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

      const res = verifySharedConstants(tmpRoot);
      assert.equal(res.ok, false);
      assert.equal(res.errors.length, 1);
      assert.match(res.errors[0], /MAX_SVG_UPLOAD_BYTES/);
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
