#!/usr/bin/env node
/**
 * Zero-dependency cross-platform backup verifier and guided restore utility for WebDesk SQLite + uploads.
 *
 * Verifies `.tar.gz` full backup archives (or standalone `.db` snapshots) created by
 * `scripts/backup-sqlite.mjs`: validates `backup-meta.json` and runs `PRAGMA integrity_check`
 * via Node.js >= 22 built-in `node:sqlite`, then guides safe offline restoration (reminding the
 * operator to stop the WebDesk container and remove stale `-wal` / `-shm` sidecar files).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

function printHelp() {
  console.log(`WebDesk SQLite Backup Verifier & Guided Restore Utility (Node.js >= 22, zero dependencies)

Usage:
  node scripts/restore-sqlite.mjs --archive=<path> [options]

Options:
  --archive=<path>     Path to a .tar.gz full backup archive or standalone .db snapshot.
  --target-dir=<dir>   Target WebDesk data directory containing webdesk.db and uploads/.
                       Default: ./data
  --apply              Actually restore files into --target-dir after passing all integrity checks.
                       Without --apply, runs in read-only verify + guided instructions mode.
  --force              Allow overwriting existing data in --target-dir when --apply is set.
  -h, --help           Show this help message and exit.

Safety Checklist (ALWAYS follow before --apply):
  1. Stop the running container / backend first:
       docker compose stop webdesk
  2. Remove stale SQLite WAL sidecars before starting the restored database:
       rm -f ./data/webdesk.db-wal ./data/webdesk.db-shm
  3. Apply the verified backup and restart:
       node scripts/restore-sqlite.mjs --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz --apply --force
       docker compose start webdesk`);
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    archivePath: null,
    targetDir: path.join(rootDir, 'data'),
    apply: false,
    force: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--apply') {
      opts.apply = true;
      continue;
    }
    if (arg === '--force') {
      opts.force = true;
      continue;
    }
    if (arg.startsWith('--archive=')) {
      opts.archivePath = path.resolve(process.cwd(), arg.slice('--archive='.length));
      continue;
    }
    if (arg === '--archive' && i + 1 < argv.length) {
      i += 1;
      opts.archivePath = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (arg.startsWith('--target-dir=')) {
      opts.targetDir = path.resolve(process.cwd(), arg.slice('--target-dir='.length));
      continue;
    }
    if (arg === '--target-dir' && i + 1 < argv.length) {
      i += 1;
      opts.targetDir = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (!arg.startsWith('-') && !opts.archivePath) {
      opts.archivePath = path.resolve(process.cwd(), arg);
      continue;
    }
    throw new Error(`Unknown argument: "${arg}" (pass --help for usage)`);
  }

  return opts;
}

function readNullTerminatedAscii(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  const zeroIdx = slice.indexOf(0);
  const end = zeroIdx === -1 ? slice.length : zeroIdx;
  return slice.subarray(0, end).toString('utf8');
}

function parseOctalField(buf, start, length) {
  const raw = readNullTerminatedAscii(buf, start, length).trim();
  if (!raw) return 0;
  const val = Number.parseInt(raw, 8);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`Invalid TAR octal field: "${raw}"`);
  }
  return val;
}

function parsePaxRecords(payloadBuf) {
  const records = {};
  const text = payloadBuf.toString('utf8');
  let offset = 0;
  while (offset < text.length) {
    const spaceIdx = text.indexOf(' ', offset);
    if (spaceIdx === -1) break;
    const recLen = Number.parseInt(text.slice(offset, spaceIdx), 10);
    if (!Number.isFinite(recLen) || recLen <= 0) break;
    const recordBytes = Buffer.from(text, 'utf8');
    // Parse by UTF-8 byte offsets per POSIX PAX specification
    let byteOffset = Buffer.byteLength(text.slice(0, offset), 'utf8');
    const recStr = recordBytes.subarray(byteOffset, byteOffset + recLen).toString('utf8');
    const firstSpace = recStr.indexOf(' ');
    const eqIdx = recStr.indexOf('=', firstSpace + 1);
    if (firstSpace !== -1 && eqIdx !== -1) {
      const key = recStr.slice(firstSpace + 1, eqIdx);
      const val = recStr.slice(eqIdx + 1).replace(/\n$/, '');
      records[key] = val;
    }
    byteOffset += recLen;
    offset = recordBytes.subarray(0, byteOffset).toString('utf8').length;
  }
  return records;
}

function sanitizeArchivePath(rawPath) {
  const normalized = path.posix.normalize(rawPath.replace(/\\/g, '/'));
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    throw new Error(`Unsafe archive entry path rejected: "${rawPath}"`);
  }
  return normalized;
}

export function parseTarBuffer(tarBuffer) {
  const entries = [];
  let offset = 0;
  let pendingPax = null;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    let isZeroBlock = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        isZeroBlock = false;
        break;
      }
    }
    if (isZeroBlock) {
      break;
    }

    const headerName = readNullTerminatedAscii(header, 0, 100);
    const prefix = readNullTerminatedAscii(header, 345, 155);
    const typeflag = String.fromCharCode(header[156]);
    const headerSize = parseOctalField(header, 124, 12);

    const dataStart = offset + 512;
    const effectiveSize =
      pendingPax && pendingPax.size !== undefined ? Number(pendingPax.size) : headerSize;
    const dataEnd = dataStart + effectiveSize;
    if (dataEnd > tarBuffer.length) {
      throw new Error(`Truncated TAR archive entry: "${headerName}"`);
    }

    const content = tarBuffer.subarray(dataStart, dataEnd);
    const paddedSize = Math.ceil(effectiveSize / 512) * 512;
    offset = dataStart + paddedSize;

    if (typeflag === 'x') {
      pendingPax = parsePaxRecords(content);
      continue;
    }

    const fullRawName =
      pendingPax && pendingPax.path
        ? pendingPax.path
        : prefix
          ? `${prefix}/${headerName}`
          : headerName;
    pendingPax = null;

    if (typeflag === '0' || typeflag === '\0') {
      const safePath = sanitizeArchivePath(fullRawName);
      entries.push({ path: safePath, content: Buffer.from(content) });
    }
  }

  return entries;
}

export async function runSqliteIntegrityCheck(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('PRAGMA integrity_check').all();
    const messages = rows.map((row) => String(Object.values(row)[0] ?? ''));
    const ok = messages.length === 1 && messages[0] === 'ok';
    return { ok, messages };
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function verifyBackupArchive(archivePath) {
  if (!fs.existsSync(archivePath)) {
    throw new Error(`Backup file not found: "${archivePath}"`);
  }

  const stat = fs.statSync(archivePath);
  if (!stat.isFile()) {
    throw new Error(`Backup path is not a regular file: "${archivePath}"`);
  }

  const isTarGz = archivePath.endsWith('.tar.gz') || archivePath.endsWith('.tgz');
  if (!isTarGz) {
    const integrity = await runSqliteIntegrityCheck(archivePath);
    if (!integrity.ok) {
      throw new Error(`SQLite PRAGMA integrity_check failed: ${integrity.messages.join('; ')}`);
    }
    return {
      kind: 'db',
      databaseBytes: stat.size,
      uploadFilesCount: 0,
      meta: null,
      integrity,
      entries: null,
    };
  }

  const gzBuf = fs.readFileSync(archivePath);
  const tarBuf = zlib.gunzipSync(gzBuf);
  const entries = parseTarBuffer(tarBuf);
  const entryMap = new Map(entries.map((entry) => [entry.path, entry.content]));

  const metaBuf = entryMap.get('backup-meta.json');
  if (!metaBuf) {
    throw new Error('Archive is missing required "backup-meta.json" metadata file.');
  }

  let meta;
  try {
    meta = JSON.parse(metaBuf.toString('utf8'));
  } catch (err) {
    throw new Error(`Invalid JSON in backup-meta.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (
    !meta ||
    typeof meta !== 'object' ||
    typeof meta.databaseFile !== 'string' ||
    typeof meta.databaseBytes !== 'number' ||
    typeof meta.uploadFilesCount !== 'number'
  ) {
    throw new Error('backup-meta.json is missing required fields (databaseFile, databaseBytes, uploadFilesCount).');
  }

  const dbBuf = entryMap.get(meta.databaseFile);
  if (!dbBuf) {
    throw new Error(`Archive is missing database file declared in backup-meta.json: "${meta.databaseFile}"`);
  }
  if (dbBuf.length !== meta.databaseBytes) {
    throw new Error(
      `Database size mismatch: backup-meta.json expects ${meta.databaseBytes} bytes, archive contains ${dbBuf.length} bytes.`,
    );
  }

  const uploadEntries = entries.filter((entry) => entry.path.startsWith('uploads/'));
  if (uploadEntries.length !== meta.uploadFilesCount) {
    throw new Error(
      `Upload files count mismatch: backup-meta.json expects ${meta.uploadFilesCount}, archive contains ${uploadEntries.length}.`,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-restore-verify-'));
  const tmpDbPath = path.join(tmpDir, 'webdesk.db');
  try {
    fs.writeFileSync(tmpDbPath, dbBuf);
    const integrity = await runSqliteIntegrityCheck(tmpDbPath);
    if (!integrity.ok) {
      throw new Error(`SQLite PRAGMA integrity_check failed: ${integrity.messages.join('; ')}`);
    }
    return {
      kind: 'tar.gz',
      databaseBytes: dbBuf.length,
      uploadFilesCount: uploadEntries.length,
      meta,
      integrity,
      entries,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function applyRestore(verified, archivePath, targetDir, force) {
  const targetDbPath = path.join(targetDir, 'webdesk.db');
  const walPath = `${targetDbPath}-wal`;
  const shmPath = `${targetDbPath}-shm`;

  if (fs.existsSync(targetDbPath) && !force) {
    throw new Error(
      `Target database already exists at "${targetDbPath}". Stop the container first and re-run with --apply --force.`,
    );
  }

  fs.mkdirSync(targetDir, { recursive: true });

  // Clean stale WAL / SHM sidecar files so SQLite opens the restored snapshot cleanly
  for (const sidecar of [walPath, shmPath, `${targetDbPath}-journal`]) {
    if (fs.existsSync(sidecar)) {
      fs.rmSync(sidecar, { force: true });
      console.log(`[restore-sqlite] Removed stale SQLite sidecar: ${sidecar}`);
    }
  }

  const tempDbTarget = `${targetDbPath}.restore-tmp-${process.pid}`;
  if (verified.kind === 'db') {
    fs.copyFileSync(archivePath, tempDbTarget);
    fs.renameSync(tempDbTarget, targetDbPath);
    console.log(`[restore-sqlite] Restored SQLite database to: ${targetDbPath}`);
    return;
  }

  const dbEntry = verified.entries.find((e) => e.path === verified.meta.databaseFile);
  fs.writeFileSync(tempDbTarget, dbEntry.content);
  fs.renameSync(tempDbTarget, targetDbPath);
  console.log(`[restore-sqlite] Restored SQLite database to: ${targetDbPath}`);

  const uploadsTarget = path.join(targetDir, 'uploads');
  fs.mkdirSync(uploadsTarget, { recursive: true });
  let restoredUploads = 0;
  for (const entry of verified.entries) {
    if (!entry.path.startsWith('uploads/')) continue;
    const relUploadPath = entry.path.slice('uploads/'.length);
    if (!relUploadPath) continue;
    const destPath = path.resolve(uploadsTarget, relUploadPath);
    if (!destPath.startsWith(path.resolve(uploadsTarget) + path.sep)) {
      throw new Error(`Refusing to write outside uploads directory: "${entry.path}"`);
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, entry.content);
    restoredUploads += 1;
  }
  console.log(`[restore-sqlite] Restored ${restoredUploads} upload file(s) into: ${uploadsTarget}`);
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[restore-sqlite] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help || !opts.archivePath) {
    printHelp();
    if (!opts.help) process.exit(1);
    return;
  }

  const verified = await verifyBackupArchive(opts.archivePath);
  console.log(`[restore-sqlite] OK — Backup verification passed (${verified.kind}):`);
  console.log(`  Archive          : ${opts.archivePath}`);
  if (verified.meta) {
    console.log(`  Created At       : ${verified.meta.createdAt ?? 'unknown'}`);
  }
  console.log(`  Database Bytes   : ${verified.databaseBytes}`);
  console.log(`  Upload Files     : ${verified.uploadFilesCount}`);
  console.log(`  PRAGMA integrity : ok`);

  if (!opts.apply) {
    const targetDb = path.join(opts.targetDir, 'webdesk.db');
    console.log('');
    console.log('[restore-sqlite] Guided Restore Steps (read-only verification completed):');
    console.log('  1. Stop WebDesk before touching live database files:');
    console.log('       docker compose stop webdesk');
    console.log('  2. Remove stale SQLite WAL sidecar files if present:');
    console.log(`       rm -f "${targetDb}-wal" "${targetDb}-shm"`);
    console.log('  3. Apply the verified backup:');
    console.log(
      `       node scripts/restore-sqlite.mjs --archive="${opts.archivePath}" --target-dir="${opts.targetDir}" --apply --force`,
    );
    console.log('  4. Restart WebDesk (docker-entrypoint.sh will auto-fix 1000:1000 ownership on startup):');
    console.log('       docker compose start webdesk');
    return;
  }

  applyRestore(verified, opts.archivePath, opts.targetDir, opts.force);
  console.log('');
  console.log(
    '[restore-sqlite] Restore completed. Remember to start the container (`docker compose start webdesk`) and verify `/api/v1/health`.',
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`[restore-sqlite] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
