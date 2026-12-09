#!/usr/bin/env node
/**
 * Zero-dependency cross-platform backup verifier and guided restore utility for WebDesk SQLite + uploads.
 *
 * Verifies `.tar.gz` full backup archives (or standalone `.db` snapshots) created by
 * `scripts/backup-sqlite.mjs` using streaming gunzip + streaming TAR extraction into a temporary
 * staging directory (keeping only entry metadata in memory to prevent OOM on large archives),
 * validates `backup-meta.json` and runs `PRAGMA integrity_check` via Node.js >= 22 built-in
 * `node:sqlite`, detects active SQLite WAL writes before destructive restore, atomically swaps
 * `uploads/` to eliminate post-backup dirty files, and applies explicit POSIX permission baselines
 * (`0755` directories, `0644` files) compatible with non-DAC_OVERRIDE containers.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

export const SAFE_DIR_MODE = 0o755;
export const SAFE_FILE_MODE = 0o644;
export const ACTIVE_WAL_WINDOW_MS = 5000;
export const DEFAULT_DB_NAME = 'webdesk.db';
export const DEFAULT_UPLOADS_DIR = 'uploads';

const MAX_PAX_HEADER_BYTES = 1024 * 1024; // 1 MiB safety cap for PAX metadata blocks
const MAX_META_JSON_BYTES = 1024 * 1024; // 1 MiB safety cap for backup-meta.json

export function formatRemoveWalCommand(dbPath, platform = process.platform) {
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  if (platform === 'win32') {
    return `Remove-Item -Force -ErrorAction SilentlyContinue "${walPath}", "${shmPath}"`;
  }
  return `rm -f "${walPath}" "${shmPath}"`;
}

function printHelp() {
  console.log(`WebDesk SQLite Backup Verifier & Guided Restore Utility (Node.js >= 22, zero dependencies)

Usage:
  node scripts/restore-sqlite.mjs --archive=<path> [options]

Options:
  --archive=<path>     Path to a .tar.gz full backup archive or standalone .db snapshot.
  --target-dir=<dir>   Target WebDesk data directory containing the database and uploads.
                       Default: ./data
  --staging-dir=<dir>  Optional parent directory for temporary TAR extraction staging.
                       Set to a directory on the same disk as --target-dir to avoid filling /tmp tmpfs.
  --db-name=<name>     Target SQLite database filename inside --target-dir.
                       Default: ${DEFAULT_DB_NAME}
  --uploads-dir=<dir>  Target uploads directory name (relative to --target-dir) or path.
                       Default: ${DEFAULT_UPLOADS_DIR}
  --apply              Actually restore files into --target-dir after passing all integrity checks.
                       Without --apply, runs in read-only verify + guided instructions mode.
  --force              Allow overwriting existing data in --target-dir when --apply is set.
  --allow-active-wal   Override the active WAL (< 5s recent write) safety guard during --apply.
                       Only use if you are certain no WebDesk process is accessing the database.
  --allow-uid-mismatch Allow probing/restoring as POSIX root (UID 0) against a non-root owned SQLite DB.
                       Not recommended because SQLite WAL sidecars may become root-owned.
  -h, --help           Show this help message and exit.

Safety Checklist (ALWAYS follow before --apply):
  1. Stop the running container / backend first:
       docker compose stop webdesk
  2. Remove stale SQLite WAL sidecars before starting the restored database:
       ${formatRemoveWalCommand('./data/webdesk.db')}
  3. Apply the verified backup and restart:
       node scripts/restore-sqlite.mjs --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz --apply --force
       docker compose start webdesk`);
}

function normalizeDbName(rawDbName) {
  const trimmed = String(rawDbName ?? '').trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    trimmed.includes('\0')
  ) {
    throw new Error(
      `Invalid --db-name value: "${rawDbName}" (must be a non-empty filename without path separators)`,
    );
  }
  return trimmed;
}

function normalizeUploadsDir(rawUploadsDir) {
  const trimmed = String(rawUploadsDir ?? '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(
      `Invalid --uploads-dir value: "${rawUploadsDir}" (must be a non-empty directory name or path)`,
    );
  }
  return trimmed;
}

function normalizeStagingDir(rawStagingDir) {
  const trimmed = String(rawStagingDir ?? '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(
      `Invalid --staging-dir value: "${rawStagingDir}" (must be a non-empty directory path)`,
    );
  }
  return path.resolve(process.cwd(), trimmed);
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    archivePath: null,
    targetDir: path.join(rootDir, 'data'),
    stagingDir: null,
    dbName: DEFAULT_DB_NAME,
    uploadsDir: DEFAULT_UPLOADS_DIR,
    apply: false,
    force: false,
    allowActiveWal: false,
    allowUidMismatch: false,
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
    if (arg === '--allow-active-wal') {
      opts.allowActiveWal = true;
      continue;
    }
    if (arg === '--allow-uid-mismatch') {
      opts.allowUidMismatch = true;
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
    if (arg.startsWith('--staging-dir=')) {
      opts.stagingDir = normalizeStagingDir(arg.slice('--staging-dir='.length));
      continue;
    }
    if (arg === '--staging-dir' && i + 1 < argv.length) {
      i += 1;
      opts.stagingDir = normalizeStagingDir(argv[i]);
      continue;
    }
    if (arg.startsWith('--db-name=')) {
      opts.dbName = normalizeDbName(arg.slice('--db-name='.length));
      continue;
    }
    if (arg === '--db-name' && i + 1 < argv.length) {
      i += 1;
      opts.dbName = normalizeDbName(argv[i]);
      continue;
    }
    if (arg.startsWith('--uploads-dir=')) {
      opts.uploadsDir = normalizeUploadsDir(arg.slice('--uploads-dir='.length));
      continue;
    }
    if (arg === '--uploads-dir' && i + 1 < argv.length) {
      i += 1;
      opts.uploadsDir = normalizeUploadsDir(argv[i]);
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

/**
 * Checks whether a target SQLite `-wal` file shows recent write activity within `activeWindowMs`
 * (default 5 seconds), which strongly indicates a live WebDesk server/container is still running.
 */
export function checkActiveWalWrite(
  walPath,
  activeWindowMs = ACTIVE_WAL_WINDOW_MS,
  nowMs = Date.now(),
) {
  if (!fs.existsSync(walPath)) {
    return { active: false, nonEmptyWal: false, ageMs: null, sizeBytes: 0 };
  }
  const stat = fs.statSync(walPath);
  if (!stat.isFile() || stat.size === 0) {
    return {
      active: false,
      nonEmptyWal: false,
      ageMs: Math.max(0, nowMs - stat.mtimeMs),
      sizeBytes: stat.size,
    };
  }
  const ageMs = nowMs - stat.mtimeMs;
  return {
    active: ageMs < activeWindowMs,
    nonEmptyWal: true,
    ageMs: Math.max(0, Math.round(ageMs)),
    sizeBytes: stat.size,
  };
}

/**
 * Guards against opening a non-root-owned SQLite WAL database as POSIX root (UID 0),
 * which risks creating root-owned `-wal`/`-shm` sidecars during exclusive-lock probing.
 */
export function checkRestorePosixUidMismatch(
  dbStat,
  {
    platform = process.platform,
    getuid = typeof process.getuid === 'function' ? () => process.getuid() : null,
    allowUidMismatch = false,
  } = {},
) {
  if (platform === 'win32' || allowUidMismatch || typeof getuid !== 'function') {
    return { mismatch: false, currentUid: null, dbUid: dbStat?.uid ?? null, message: null };
  }
  const currentUid = getuid();
  const dbUid = dbStat?.uid;
  if (currentUid === 0 && typeof dbUid === 'number' && dbUid !== 0) {
    const dbGid = typeof dbStat?.gid === 'number' ? dbStat.gid : dbUid;
    return {
      mismatch: true,
      currentUid,
      dbUid,
      message:
        `Refusing to open/probe SQLite database as root (UID 0) on a file owned by UID ${dbUid} (GID ${dbGid}).\n` +
        'Opening a WAL-mode database as root can create root-owned -wal/-shm sidecars and break non-root container writes.\n' +
        'Recommended fixes:\n' +
        `  1. Run as UID ${dbUid} matching the database owner:\n` +
        `       sudo -u "#${dbUid}" node scripts/restore-sqlite.mjs ...\n` +
        `  2. Only if you intend to fix ownership afterward (e.g. \`chown -R ${dbUid}:${dbGid} ./data\`), pass --allow-uid-mismatch to override.`,
    };
  }
  return { mismatch: false, currentUid, dbUid: dbUid ?? null, message: null };
}

/**
 * Probes whether another live process currently holds a SQLite connection/lock on `dbPath`
 * (even if the process has been idle longer than the 5s WAL mtime window).
 */
export async function probeDatabaseExclusiveLock(dbPath, options = {}) {
  const { statSyncFn = fs.statSync } = options;
  if (!fs.existsSync(dbPath)) {
    return { locked: false, reason: null };
  }
  let stat;
  try {
    stat = statSyncFn(dbPath);
  } catch {
    return { locked: false, reason: null };
  }
  if (!stat.isFile() || stat.size < 16) {
    return { locked: false, reason: null };
  }

  const uidCheck = checkRestorePosixUidMismatch(stat, options);
  if (uidCheck.mismatch) {
    throw new Error(uidCheck.message);
  }

  // Verify SQLite magic header before probing so fake/corrupt files do not fail open/closed unexpectedly
  let headerBuf;
  try {
    const fd = fs.openSync(dbPath, 'r');
    try {
      headerBuf = Buffer.alloc(16);
      fs.readSync(fd, headerBuf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EACCES' || err.code === 'EPERM')) {
      return { locked: true, reason: err.message };
    }
    return { locked: false, reason: null };
  }

  if (headerBuf.toString('ascii') !== 'SQLite format 3\0') {
    return { locked: false, reason: null };
  }

  const { DatabaseSync } = await import('node:sqlite');
  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 0;');
    db.exec('PRAGMA locking_mode = EXCLUSIVE;');
    db.exec('BEGIN EXCLUSIVE;');
    db.exec('ROLLBACK;');
    return { locked: false, reason: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err && typeof err === 'object' ? String(err.errcode ?? err.code ?? '') : '';
    if (
      /database is locked|database table is locked|busy|SQLITE_BUSY|SQLITE_LOCKED/i.test(message) ||
      code === '5' ||
      code === '6'
    ) {
      return { locked: true, reason: message };
    }
    return { locked: false, reason: null };
  } finally {
    if (db) {
      try {
        db.exec('PRAGMA locking_mode = NORMAL;');
      } catch {
        // Ignore cleanup errors when database was busy/locked
      }
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

function applySafeMode(targetPath, mode) {
  try {
    fs.chmodSync(targetPath, mode);
  } catch (err) {
    // Ignore unsupported chmod platforms (e.g. restrictive virtual mounts), but never hide real EACCES on POSIX
    if (err && (err.code === 'ENOSYS' || err.code === 'ENOTSUP')) {
      return;
    }
    if (process.platform !== 'win32') {
      throw err;
    }
  }
}

export function ensureSafeDir(dirPath, stopAtDir = null) {
  const resolvedTarget = path.resolve(dirPath);
  const stopBoundary = stopAtDir ? path.resolve(stopAtDir) : null;

  const toEnsure = [];
  let cursor = resolvedTarget;
  while (true) {
    if (!fs.existsSync(cursor)) {
      toEnsure.push(cursor);
    } else {
      // Also enforce safe baseline on the requested leaf directory (and subdirectories inside stopBoundary)
      if (
        cursor === resolvedTarget ||
        (stopBoundary && cursor.startsWith(stopBoundary + path.sep))
      ) {
        toEnsure.push(cursor);
      }
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    if (stopBoundary && cursor === stopBoundary) break;
    cursor = parent;
  }

  fs.mkdirSync(resolvedTarget, { recursive: true, mode: SAFE_DIR_MODE });
  for (let i = toEnsure.length - 1; i >= 0; i -= 1) {
    applySafeMode(toEnsure[i], SAFE_DIR_MODE);
  }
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
  let byteOffset = 0;
  while (byteOffset < payloadBuf.length) {
    const spaceIdx = payloadBuf.indexOf(0x20, byteOffset);
    if (spaceIdx === -1) break;
    const recLen = Number.parseInt(payloadBuf.subarray(byteOffset, spaceIdx).toString('ascii'), 10);
    if (!Number.isFinite(recLen) || recLen <= 0 || byteOffset + recLen > payloadBuf.length) {
      break;
    }
    const recStr = payloadBuf.subarray(byteOffset, byteOffset + recLen).toString('utf8');
    const firstSpace = recStr.indexOf(' ');
    const eqIdx = recStr.indexOf('=', firstSpace + 1);
    if (firstSpace !== -1 && eqIdx !== -1) {
      const key = recStr.slice(firstSpace + 1, eqIdx);
      const val = recStr.slice(eqIdx + 1).replace(/\n$/, '');
      records[key] = val;
    }
    byteOffset += recLen;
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

function isAllZeroBlock(buf, length = buf.length) {
  for (let i = 0; i < length; i += 1) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

async function writeFullBuffer(fileHandle, buf) {
  let written = 0;
  while (written < buf.length) {
    const res = await fileHandle.write(buf, written, buf.length - written);
    if (res.bytesWritten <= 0) {
      throw new Error('Short write while extracting backup archive entry');
    }
    written += res.bytesWritten;
  }
}

/**
 * Streams a `.tar.gz` archive through `fs.createReadStream().pipe(zlib.createGunzip())`
 * and extracts regular files directly into `stagingDir` without buffering file payloads in RAM.
 * Returns metadata-only descriptors (`{ path, size, stagingPath }`).
 */
export async function extractTarGzStream(archivePath, stagingDir) {
  const stagingRoot = path.resolve(stagingDir);
  ensureSafeDir(stagingRoot);

  const readStream = fs.createReadStream(archivePath, { highWaterMark: 64 * 1024 });
  const gunzip = zlib.createGunzip();
  readStream.on('error', (err) => {
    gunzip.destroy(err);
  });
  readStream.pipe(gunzip);

  const entries = [];
  const seenPaths = new Set();

  const headerBuf = Buffer.alloc(512);
  let headerFilled = 0;
  let state = 'HEADER'; // 'HEADER' | 'FILE_DATA' | 'PAX_DATA' | 'SKIP' | 'DONE'
  let remaining = 0;
  let pendingPadding = 0;
  let pendingPax = null;
  let paxChunks = [];
  let activeFileHandle = null;
  let activeFilePath = null;
  let activeEntryName = '';

  try {
    for await (const chunk of gunzip) {
      let pos = 0;
      while (pos < chunk.length) {
        if (state === 'DONE') {
          // Consume any remaining zero padding so zlib finishes CRC32/ISIZE verification cleanly
          pos = chunk.length;
          break;
        }

        if (state === 'HEADER') {
          const take = Math.min(512 - headerFilled, chunk.length - pos);
          chunk.copy(headerBuf, headerFilled, pos, pos + take);
          headerFilled += take;
          pos += take;

          if (headerFilled < 512) {
            continue;
          }
          headerFilled = 0;

          if (isAllZeroBlock(headerBuf, 512)) {
            state = 'DONE';
            continue;
          }

          const headerName = readNullTerminatedAscii(headerBuf, 0, 100);
          const prefix = readNullTerminatedAscii(headerBuf, 345, 155);
          const typeflag = String.fromCharCode(headerBuf[156]);
          const headerSize = parseOctalField(headerBuf, 124, 12);

          const effectiveSize =
            pendingPax && pendingPax.size !== undefined ? Number(pendingPax.size) : headerSize;
          if (!Number.isSafeInteger(effectiveSize) || effectiveSize < 0) {
            throw new Error(`Invalid TAR entry size for "${headerName}": ${effectiveSize}`);
          }
          const padding = (512 - (effectiveSize % 512)) % 512;

          if (typeflag === 'x') {
            if (effectiveSize > MAX_PAX_HEADER_BYTES) {
              throw new Error(`PAX header exceeds safety limit (${effectiveSize} bytes)`);
            }
            paxChunks = [];
            if (effectiveSize === 0) {
              pendingPax = {};
              state = 'HEADER';
            } else {
              activeEntryName = headerName;
              remaining = effectiveSize;
              pendingPadding = padding;
              state = 'PAX_DATA';
            }
            continue;
          }

          const fullRawName = pendingPax?.path
            ? pendingPax.path
            : prefix
              ? `${prefix}/${headerName}`
              : headerName;
          pendingPax = null;

          if (typeflag === '1' || typeflag === '2') {
            throw new Error(`Unsafe archive link entry rejected: "${fullRawName}"`);
          }

          if (typeflag === '0' || typeflag === '\0') {
            const safePath = sanitizeArchivePath(fullRawName);
            if (seenPaths.has(safePath)) {
              throw new Error(`Duplicate archive entry rejected: "${safePath}"`);
            }
            seenPaths.add(safePath);

            const destPath = path.resolve(stagingRoot, safePath);
            if (!destPath.startsWith(stagingRoot + path.sep)) {
              throw new Error(`Refusing to extract outside staging directory: "${safePath}"`);
            }

            ensureSafeDir(path.dirname(destPath), stagingRoot);
            activeFileHandle = await fs.promises.open(destPath, 'w', SAFE_FILE_MODE);
            activeFilePath = destPath;
            activeEntryName = safePath;
            entries.push({ path: safePath, size: effectiveSize, stagingPath: destPath });

            if (effectiveSize === 0) {
              await activeFileHandle.close();
              activeFileHandle = null;
              applySafeMode(destPath, SAFE_FILE_MODE);
              activeFilePath = null;
              state = 'HEADER';
            } else {
              remaining = effectiveSize;
              pendingPadding = padding;
              state = 'FILE_DATA';
            }
            continue;
          }

          // Skip directory entries ('5') or non-regular metadata blocks safely
          const skipBytes = effectiveSize + padding;
          if (skipBytes > 0) {
            activeEntryName = fullRawName;
            remaining = skipBytes;
            state = 'SKIP';
          } else {
            state = 'HEADER';
          }
          continue;
        }

        if (state === 'FILE_DATA') {
          const take = Math.min(remaining, chunk.length - pos);
          const slice = chunk.subarray(pos, pos + take);
          await writeFullBuffer(activeFileHandle, slice);
          pos += take;
          remaining -= take;

          if (remaining === 0) {
            await activeFileHandle.close();
            activeFileHandle = null;
            applySafeMode(activeFilePath, SAFE_FILE_MODE);
            activeFilePath = null;
            if (pendingPadding > 0) {
              remaining = pendingPadding;
              pendingPadding = 0;
              state = 'SKIP';
            } else {
              state = 'HEADER';
            }
          }
          continue;
        }

        if (state === 'PAX_DATA') {
          const take = Math.min(remaining, chunk.length - pos);
          paxChunks.push(Buffer.from(chunk.subarray(pos, pos + take)));
          pos += take;
          remaining -= take;

          if (remaining === 0) {
            pendingPax = parsePaxRecords(Buffer.concat(paxChunks));
            paxChunks = [];
            if (pendingPadding > 0) {
              remaining = pendingPadding;
              pendingPadding = 0;
              state = 'SKIP';
            } else {
              state = 'HEADER';
            }
          }
          continue;
        }

        if (state === 'SKIP') {
          const take = Math.min(remaining, chunk.length - pos);
          pos += take;
          remaining -= take;
          if (remaining === 0) {
            state = 'HEADER';
          }
        }
      }
    }

    if (
      state === 'FILE_DATA' ||
      state === 'PAX_DATA' ||
      state === 'SKIP' ||
      (state === 'HEADER' && headerFilled > 0 && !isAllZeroBlock(headerBuf, headerFilled))
    ) {
      throw new Error(`Truncated TAR archive entry: "${activeEntryName || '<unknown>'}"`);
    }

    return entries;
  } catch (err) {
    readStream.destroy();
    gunzip.destroy();
    throw err;
  } finally {
    if (activeFileHandle) {
      try {
        await activeFileHandle.close();
      } catch {
        // ignore close errors during unwind
      }
    }
  }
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

export async function verifyBackupArchive(archivePath, options = {}) {
  const { keepStagingDir = false, stagingBaseDir = null } = options;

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
      stagingDir: null,
    };
  }

  let effectiveStagingBase = os.tmpdir();
  if (stagingBaseDir) {
    effectiveStagingBase = path.resolve(stagingBaseDir);
    ensureSafeDir(effectiveStagingBase);
  }
  const stagingDir = fs.mkdtempSync(path.join(effectiveStagingBase, 'webdesk-restore-stage-'));
  let preserveStaging = false;

  try {
    const stagedEntries = await extractTarGzStream(archivePath, stagingDir);
    const entryMap = new Map(stagedEntries.map((entry) => [entry.path, entry]));

    const metaEntry = entryMap.get('backup-meta.json');
    if (!metaEntry) {
      throw new Error('Archive is missing required "backup-meta.json" metadata file.');
    }
    if (metaEntry.size > MAX_META_JSON_BYTES) {
      throw new Error(`backup-meta.json exceeds safety limit (${metaEntry.size} bytes).`);
    }

    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(metaEntry.stagingPath, 'utf8'));
    } catch (err) {
      throw new Error(
        `Invalid JSON in backup-meta.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (
      !meta ||
      typeof meta !== 'object' ||
      typeof meta.databaseFile !== 'string' ||
      typeof meta.databaseBytes !== 'number' ||
      typeof meta.uploadFilesCount !== 'number'
    ) {
      throw new Error(
        'backup-meta.json is missing required fields (databaseFile, databaseBytes, uploadFilesCount).',
      );
    }

    const dbEntry = entryMap.get(meta.databaseFile);
    if (!dbEntry) {
      throw new Error(
        `Archive is missing database file declared in backup-meta.json: "${meta.databaseFile}"`,
      );
    }
    if (dbEntry.size !== meta.databaseBytes) {
      throw new Error(
        `Database size mismatch: backup-meta.json expects ${meta.databaseBytes} bytes, archive contains ${dbEntry.size} bytes.`,
      );
    }

    const uploadEntries = stagedEntries.filter((entry) => entry.path.startsWith('uploads/'));
    if (uploadEntries.length !== meta.uploadFilesCount) {
      throw new Error(
        `Upload files count mismatch: backup-meta.json expects ${meta.uploadFilesCount}, archive contains ${uploadEntries.length}.`,
      );
    }

    const integrity = await runSqliteIntegrityCheck(dbEntry.stagingPath);
    if (!integrity.ok) {
      throw new Error(`SQLite PRAGMA integrity_check failed: ${integrity.messages.join('; ')}`);
    }

    const metadataOnlyEntries = stagedEntries.map(({ path: entryPath, size, stagingPath }) =>
      keepStagingDir ? { path: entryPath, size, stagingPath } : { path: entryPath, size },
    );

    preserveStaging = keepStagingDir;
    return {
      kind: 'tar.gz',
      databaseBytes: dbEntry.size,
      uploadFilesCount: uploadEntries.length,
      meta,
      integrity,
      entries: metadataOnlyEntries,
      stagingDir: keepStagingDir ? stagingDir : null,
    };
  } finally {
    if (!preserveStaging) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

function copyFileAtomicallyWithSafeMode(srcPath, destPath) {
  const tempPath = `${destPath}.restore-tmp-${process.pid}`;
  try {
    fs.copyFileSync(srcPath, tempPath);
    applySafeMode(tempPath, SAFE_FILE_MODE);
    fs.renameSync(tempPath, destPath);
    applySafeMode(destPath, SAFE_FILE_MODE);
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true });
    }
    throw err;
  }
}

function resolveSafeUploadsTarget(targetDir, uploadsDir = DEFAULT_UPLOADS_DIR) {
  const resolvedTargetDir = path.resolve(targetDir);
  const uploadsTarget = path.resolve(resolvedTargetDir, normalizeUploadsDir(uploadsDir));
  const rootAnchor = path.parse(uploadsTarget).root;
  const relToTargetDir = path.relative(uploadsTarget, resolvedTargetDir);
  const uploadsIsOutsideTargetAncestry =
    relToTargetDir === '..' ||
    relToTargetDir.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relToTargetDir);
  if (!uploadsIsOutsideTargetAncestry || uploadsTarget === rootAnchor) {
    throw new Error(`Refusing to replace unsafe uploads target directory: "${uploadsTarget}"`);
  }
  return uploadsTarget;
}

/**
 * Atomically replaces the target uploads directory (default `uploads/` inside `targetDir`,
 * or a custom relative/absolute path via `--uploads-dir`) with a cleanly staged directory built
 * from the backup archive, removing any post-backup dirty files while rolling back on rename failure.
 */
export function replaceUploadsAtomically(
  targetDir,
  entries,
  uploadsDir = DEFAULT_UPLOADS_DIR,
  { rmSyncFn = fs.rmSync } = {},
) {
  const uploadsTarget = resolveSafeUploadsTarget(targetDir, uploadsDir);
  const uploadsParentDir = path.dirname(uploadsTarget);
  const uploadsBaseName = path.basename(uploadsTarget);
  const uniqueSuffix = `${process.pid}-${Date.now()}`;
  const uploadsTempDir = path.join(
    uploadsParentDir,
    `.${uploadsBaseName}-restore-tmp-${uniqueSuffix}`,
  );
  const uploadsPrevDir = path.join(
    uploadsParentDir,
    `.${uploadsBaseName}-pre-restore-${uniqueSuffix}`,
  );

  if (!fs.existsSync(uploadsParentDir)) {
    ensureSafeDir(uploadsParentDir);
  }
  ensureSafeDir(uploadsTempDir, uploadsParentDir);

  let restoredUploads = 0;
  let movedPrevious = false;
  try {
    for (const entry of entries) {
      if (!entry.path.startsWith('uploads/')) continue;
      const relUploadPath = entry.path.slice('uploads/'.length);
      if (!relUploadPath) continue;
      const destPath = path.resolve(uploadsTempDir, relUploadPath);
      if (!destPath.startsWith(uploadsTempDir + path.sep)) {
        throw new Error(`Refusing to write outside uploads directory: "${entry.path}"`);
      }
      ensureSafeDir(path.dirname(destPath), uploadsTempDir);
      copyFileAtomicallyWithSafeMode(entry.stagingPath, destPath);
      restoredUploads += 1;
    }

    if (fs.existsSync(uploadsTarget)) {
      fs.renameSync(uploadsTarget, uploadsPrevDir);
      movedPrevious = true;
    }

    fs.renameSync(uploadsTempDir, uploadsTarget);
    applySafeMode(uploadsTarget, SAFE_DIR_MODE);
  } catch (err) {
    if (movedPrevious && !fs.existsSync(uploadsTarget) && fs.existsSync(uploadsPrevDir)) {
      try {
        fs.renameSync(uploadsPrevDir, uploadsTarget);
      } catch {
        // Best-effort rollback if swap failed mid-flight
      }
    }
    if (fs.existsSync(uploadsTempDir)) {
      try {
        fs.rmSync(uploadsTempDir, { recursive: true, force: true });
      } catch {
        // Ignore temp staging cleanup error during unwind
      }
    }
    throw err;
  }

  // Post-commit cleanup: uploadsTarget is already atomically swapped into place, so cleanup errors
  // must NEVER throw or trigger a reverse rollback that could tear DB and uploads apart.
  if (movedPrevious && fs.existsSync(uploadsPrevDir)) {
    try {
      rmSyncFn(uploadsPrevDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.warn(
        `[restore-sqlite] WARN: Uploads directory replaced successfully, but failed to remove previous uploads backup "${uploadsPrevDir}": ${
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        }. Please remove it manually.`,
      );
    }
  }

  return restoredUploads;
}

function moveDbGroupToPreRestoreDir(targetDir, dbGroupNames, preRestoreDir) {
  const existingNames = dbGroupNames.filter((name) => fs.existsSync(path.join(targetDir, name)));
  if (existingNames.length === 0) {
    return { preRestoreDir: null, movedFiles: [] };
  }

  ensureSafeDir(preRestoreDir, targetDir);
  const movedFiles = [];
  try {
    for (const fileName of existingNames) {
      const origPath = path.join(targetDir, fileName);
      const backupPath = path.join(preRestoreDir, fileName);
      fs.renameSync(origPath, backupPath);
      movedFiles.push({ fileName, origPath, backupPath });
    }
    return { preRestoreDir, movedFiles };
  } catch (err) {
    for (let i = movedFiles.length - 1; i >= 0; i -= 1) {
      const item = movedFiles[i];
      if (fs.existsSync(item.backupPath) && !fs.existsSync(item.origPath)) {
        try {
          fs.renameSync(item.backupPath, item.origPath);
        } catch {
          // Best-effort rollback of partially moved DB group
        }
      }
    }
    if (fs.existsSync(preRestoreDir)) {
      try {
        fs.rmSync(preRestoreDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
    throw err;
  }
}

function rollbackDbGroupFromPreRestoreDir(
  targetDir,
  targetDbPath,
  dbGroupNames,
  movedFiles,
  preRestoreDir,
) {
  // Remove any newly written or half-written target DB / sidecar / temp files before restoring originals
  const tempWritePath = `${targetDbPath}.restore-tmp-${process.pid}`;
  if (fs.existsSync(tempWritePath)) {
    fs.rmSync(tempWritePath, { force: true });
  }
  for (const fileName of dbGroupNames) {
    const destPath = path.join(targetDir, fileName);
    if (fs.existsSync(destPath)) {
      fs.rmSync(destPath, { force: true });
    }
  }

  let restoredCount = 0;
  for (const item of movedFiles) {
    if (fs.existsSync(item.backupPath)) {
      fs.renameSync(item.backupPath, item.origPath);
      restoredCount += 1;
    }
  }

  if (preRestoreDir && fs.existsSync(preRestoreDir)) {
    fs.rmSync(preRestoreDir, { recursive: true, force: true });
  }

  return restoredCount;
}

export async function applyRestore(verified, archivePath, targetDir, force, options = {}) {
  const {
    allowActiveWal = false,
    allowUidMismatch = false,
    activeWalWindowMs = ACTIVE_WAL_WINDOW_MS,
    dbName = DEFAULT_DB_NAME,
    uploadsDir = DEFAULT_UPLOADS_DIR,
    stagingBaseDir = null,
    replaceUploadsFn = null,
    copyDbFn = copyFileAtomicallyWithSafeMode,
    rmSyncFn = fs.rmSync,
  } = options;
  const normalizedDbName = normalizeDbName(dbName);
  const normalizedUploadsDir = normalizeUploadsDir(uploadsDir);
  const validatedUploadsTarget =
    verified.kind === 'db' ? null : resolveSafeUploadsTarget(targetDir, normalizedUploadsDir);
  const targetDbPath = path.join(targetDir, normalizedDbName);
  const walPath = `${targetDbPath}-wal`;
  const dbGroupNames = [
    normalizedDbName,
    `${normalizedDbName}-wal`,
    `${normalizedDbName}-shm`,
    `${normalizedDbName}-journal`,
  ];

  if (fs.existsSync(targetDbPath) && !force) {
    throw new Error(
      `Target database already exists at "${targetDbPath}". Stop the container first and re-run with --apply --force.`,
    );
  }

  // Guard 1: Check whether a live process currently holds an active SQLite connection/lock
  // (catches running idle servers even when the -wal mtime is older than 5 seconds).
  const lockCheck = await probeDatabaseExclusiveLock(targetDbPath, { allowUidMismatch });
  if (lockCheck.locked) {
    if (!allowActiveWal) {
      throw new Error(
        `Refusing to restore: active SQLite database lock detected on "${targetDbPath}" (${lockCheck.reason}). ` +
          'Stop the running WebDesk server/container (`docker compose stop webdesk`) first, ' +
          'or pass --allow-active-wal if you are certain no process is using the database.',
      );
    }
    console.warn(
      `[restore-sqlite] WARN: Overriding active SQLite lock guard (--allow-active-wal) on "${targetDbPath}".`,
    );
  }

  // Guard 2: Check whether target SQLite -wal file shows recent writes or uncheckpointed frames
  const walCheck = checkActiveWalWrite(walPath, activeWalWindowMs);
  if (walCheck.active) {
    if (!allowActiveWal) {
      throw new Error(
        `Refusing to restore: active SQLite WAL writes detected at "${walPath}" ` +
          `(${walCheck.sizeBytes} bytes, modified ${walCheck.ageMs}ms ago < ${activeWalWindowMs}ms). ` +
          'Stop the running WebDesk server/container (`docker compose stop webdesk`) first, ' +
          'or pass --allow-active-wal if you are certain no process is using the database.',
      );
    }
    console.warn(
      `[restore-sqlite] WARN: Overriding active WAL guard (--allow-active-wal); "${walPath}" was modified ${walCheck.ageMs}ms ago.`,
    );
  } else if (walCheck.nonEmptyWal) {
    console.warn(
      `[restore-sqlite] WARN: Non-empty uncheckpointed WAL detected at "${walPath}" ` +
        `(${walCheck.sizeBytes} bytes, modified ${walCheck.ageMs}ms ago). Proceeding because no live lock was detected.`,
    );
  }

  ensureSafeDir(targetDir);

  let effectiveVerified = verified;
  let ownedStagingDir = verified.stagingDir ?? null;
  let preRestoreDir = null;
  let movedFiles = [];
  let restoreAttempted = false;
  let restoreCommitted = false;

  try {
    let sourceDbPath = archivePath;
    if (verified.kind !== 'db') {
      if (!ownedStagingDir) {
        effectiveVerified = await verifyBackupArchive(archivePath, {
          keepStagingDir: true,
          stagingBaseDir,
        });
        ownedStagingDir = effectiveVerified.stagingDir;
      }

      const dbEntry = effectiveVerified.entries.find(
        (e) => e.path === effectiveVerified.meta.databaseFile,
      );
      if (!dbEntry?.stagingPath) {
        throw new Error('Staged database entry is unavailable for restore.');
      }
      sourceDbPath = dbEntry.stagingPath;
    }

    // Move existing DB + all SQLite sidecars (-wal / -shm / -journal) as a cohesive unit into
    // a hidden temporary backup directory BEFORE overwriting anything, so rollback restores the
    // exact pre-restore DB + WAL state without ever losing uncheckpointed sidecar data.
    const candidatePreRestoreDir = path.join(
      targetDir,
      `.pre-restore-${process.pid}-${Date.now()}`,
    );
    const moved = moveDbGroupToPreRestoreDir(targetDir, dbGroupNames, candidatePreRestoreDir);
    preRestoreDir = moved.preRestoreDir;
    movedFiles = moved.movedFiles;
    restoreAttempted = true;

    copyDbFn(sourceDbPath, targetDbPath);
    console.log(`[restore-sqlite] Restored SQLite database to: ${targetDbPath}`);

    let restoredUploads = 0;
    if (verified.kind !== 'db') {
      const uploadsTarget = validatedUploadsTarget ?? path.resolve(targetDir, normalizedUploadsDir);
      restoredUploads = replaceUploadsFn
        ? replaceUploadsFn(targetDir, effectiveVerified.entries, normalizedUploadsDir)
        : replaceUploadsAtomically(targetDir, effectiveVerified.entries, normalizedUploadsDir, {
            rmSyncFn,
          });
      console.log(
        `[restore-sqlite] Atomically replaced ${uploadsTarget} with ${restoredUploads} upload file(s) (dir=0755, file=0644)`,
      );
    }

    // Both DB and uploads are now committed; post-commit cleanup must NEVER trigger a reverse rollback.
    restoreCommitted = true;

    if (preRestoreDir && fs.existsSync(preRestoreDir)) {
      try {
        rmSyncFn(preRestoreDir, { recursive: true, force: true });
        preRestoreDir = null;
        movedFiles = [];
      } catch (cleanupErr) {
        console.warn(
          `[restore-sqlite] WARN: Restore committed successfully, but failed to remove pre-restore backup directory "${preRestoreDir}": ${
            cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
          }. Please remove it manually once verified.`,
        );
      }
    }

    return { restoredUploads };
  } catch (err) {
    if (restoreAttempted && !restoreCommitted) {
      try {
        const restoredCount = rollbackDbGroupFromPreRestoreDir(
          targetDir,
          targetDbPath,
          dbGroupNames,
          movedFiles,
          preRestoreDir,
        );
        preRestoreDir = null;
        movedFiles = [];
        if (restoredCount > 0) {
          console.warn(
            `[restore-sqlite] Rolled back "${targetDbPath}" and ${Math.max(0, restoredCount - 1)} SQLite sidecar(s) to pre-restore state after restore failure.`,
          );
        } else {
          console.warn(
            `[restore-sqlite] Cleaned up partially restored "${targetDbPath}" after restore failure.`,
          );
        }
      } catch (rollbackErr) {
        const rescueHint = preRestoreDir
          ? ` Original database and SQLite sidecars (-wal/-shm/-journal) may still be preserved in "${preRestoreDir}" for manual recovery.`
          : '';
        console.error(
          `[restore-sqlite] ERROR: Failed to roll back "${targetDbPath}": ${
            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
          }.${rescueHint}`,
        );
      }
    }
    throw err;
  } finally {
    if (ownedStagingDir && fs.existsSync(ownedStagingDir)) {
      try {
        fs.rmSync(ownedStagingDir, { recursive: true, force: true });
      } catch (stageCleanupErr) {
        console.warn(
          `[restore-sqlite] WARN: Failed to remove temporary staging directory "${ownedStagingDir}": ${
            stageCleanupErr instanceof Error ? stageCleanupErr.message : String(stageCleanupErr)
          }. Please remove it manually.`,
        );
      }
    }
  }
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

  const verified = await verifyBackupArchive(opts.archivePath, {
    keepStagingDir: opts.apply,
    stagingBaseDir: opts.stagingDir,
  });
  try {
    console.log(`[restore-sqlite] OK — Backup verification passed (${verified.kind}):`);
    console.log(`  Archive          : ${opts.archivePath}`);
    if (verified.meta) {
      console.log(`  Created At       : ${verified.meta.createdAt ?? 'unknown'}`);
    }
    console.log(`  Database Bytes   : ${verified.databaseBytes}`);
    console.log(`  Upload Files     : ${verified.uploadFilesCount}`);
    console.log('  PRAGMA integrity : ok');

    if (!opts.apply) {
      const targetDb = path.join(opts.targetDir, opts.dbName);
      const extraArgs = [];
      if (opts.dbName !== DEFAULT_DB_NAME) {
        extraArgs.push(`--db-name="${opts.dbName}"`);
      }
      if (opts.uploadsDir !== DEFAULT_UPLOADS_DIR) {
        extraArgs.push(`--uploads-dir="${opts.uploadsDir}"`);
      }
      if (opts.stagingDir) {
        extraArgs.push(`--staging-dir="${opts.stagingDir}"`);
      }
      const extraSuffix = extraArgs.length > 0 ? ` ${extraArgs.join(' ')}` : '';
      console.log('');
      console.log('[restore-sqlite] Guided Restore Steps (read-only verification completed):');
      console.log('  1. Stop WebDesk before touching live database files:');
      console.log('       docker compose stop webdesk');
      console.log('  2. Remove stale SQLite WAL sidecar files if present:');
      console.log(`       ${formatRemoveWalCommand(targetDb)}`);
      console.log('  3. Apply the verified backup:');
      console.log(
        `       node scripts/restore-sqlite.mjs --archive="${opts.archivePath}" --target-dir="${opts.targetDir}"${extraSuffix} --apply --force`,
      );
      console.log(
        '  4. Restart WebDesk (default `runtime` image auto-fixes 1000:1000 ownership via docker-entrypoint.sh;',
      );
      console.log(
        '     if using the Distroless `runtime-rootless` image which has no entrypoint, run `chown -R 1000:1000 ./data` first):',
      );
      console.log('       docker compose start webdesk');
      return;
    }

    await applyRestore(verified, opts.archivePath, opts.targetDir, opts.force, {
      allowActiveWal: opts.allowActiveWal,
      allowUidMismatch: opts.allowUidMismatch,
      dbName: opts.dbName,
      uploadsDir: opts.uploadsDir,
      stagingBaseDir: opts.stagingDir,
    });
    console.log('');
    console.log(
      '[restore-sqlite] Restore completed. If using the Distroless `runtime-rootless` image, ensure `chown -R 1000:1000 ./data` before starting the container (`docker compose start webdesk`) and verifying `/api/v1/health`.',
    );
  } finally {
    if (verified.stagingDir && fs.existsSync(verified.stagingDir)) {
      fs.rmSync(verified.stagingDir, { recursive: true, force: true });
    }
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`[restore-sqlite] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
