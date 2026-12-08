import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripCommentsAndStrings } from '../lint-check.mjs';
import {
  createFullTarGzArchive,
  createOnlineSqliteSnapshot,
  parseCliArgs as parseBackupArgs,
} from '../backup-sqlite.mjs';
import { verifyBackupArchive } from '../restore-sqlite.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(testDir, '..', '..');
const backupScriptPath = path.join(rootDir, 'scripts', 'backup-sqlite.mjs');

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
});
