#!/usr/bin/env node
/**
 * Zero-dependency cross-platform online hot backup utility for WebDesk SQLite (WAL) + uploads.
 *
 * Uses Node.js >= 22 built-in `node:sqlite` Online Backup API (with `VACUUM INTO` fallback)
 * to create a transactionally consistent single-file SQLite snapshot without stopping the
 * WebDesk container or backend process, optionally bundles `uploads/` into a streaming
 * `.tar.gz` archive via `stream/promises` `pipeline`, and prunes expired backups older
 * than `--keep-days` (default: 14).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const BACKUP_FILE_PATTERN = /^webdesk-(?:db|full)-\d{8}-\d{6}(?:-[0-9A-Za-z_-]+)?\.(?:db|tar\.gz)$/;
const DEFAULT_KEEP_DAYS = 14;
export const TAR_FILE_MODE = 0o644;

function printHelp() {
  console.log(`WebDesk SQLite WAL Online Hot Backup & Retention Utility (Node.js >= 22, zero dependencies)

Usage:
  node scripts/backup-sqlite.mjs [options]

Options:
  --db=<path>          Path to source SQLite database file.
                       Default: $WEBDESK_DB_PATH, or ./data/webdesk.db (Docker Compose),
                       falling back to ./backend/data/webdesk.db (local dev).
  --uploads=<dir>      Path to uploaded static assets directory.
                       Default: <dirname(db)>/uploads
  --no-uploads         Only snapshot the SQLite database; skip .tar.gz archiving with uploads/.
  --keep-standalone-db Keep the standalone webdesk-db-*.db snapshot after creating the full .tar.gz archive.
  --out-dir=<dir>      Output directory for backup snapshots and archives.
                       Default: ./backups
  --keep-days=<days>   Delete webdesk-* backup artifacts in --out-dir older than <days> days.
                       Set to 0 to disable automatic retention cleanup. (Default: ${DEFAULT_KEEP_DAYS})
  --dry-run            Validate paths and preview retention cleanup without writing/deleting files.
  -h, --help           Show this help message and exit.

Examples:
  # Standard production hot backup (Docker bind mount ./data -> ./backups, keep 14 days, UTC filename)
  node scripts/backup-sqlite.mjs

  # Custom paths and 30-day retention
  node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=/var/backups/webdesk --keep-days=30

  # Snapshot SQLite DB only (skip uploads archive)
  node scripts/backup-sqlite.mjs --no-uploads`);
}

function resolveDefaultDbPath() {
  if (process.env.WEBDESK_DB_PATH && process.env.WEBDESK_DB_PATH.trim().length > 0) {
    return path.resolve(process.cwd(), process.env.WEBDESK_DB_PATH.trim());
  }
  const composeDb = path.join(rootDir, 'data', 'webdesk.db');
  if (fs.existsSync(composeDb)) {
    return composeDb;
  }
  const devDb = path.join(rootDir, 'backend', 'data', 'webdesk.db');
  if (fs.existsSync(devDb)) {
    return devDb;
  }
  return composeDb;
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    dbPath: null,
    uploadsDir: null,
    includeUploads: true,
    keepStandaloneDb: false,
    outDir: path.join(rootDir, 'backups'),
    keepDays: DEFAULT_KEEP_DAYS,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--no-uploads') {
      opts.includeUploads = false;
      continue;
    }
    if (arg === '--keep-standalone-db') {
      opts.keepStandaloneDb = true;
      continue;
    }
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg.startsWith('--db=')) {
      opts.dbPath = path.resolve(process.cwd(), arg.slice('--db='.length));
      continue;
    }
    if (arg === '--db' && i + 1 < argv.length) {
      i += 1;
      opts.dbPath = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (arg.startsWith('--uploads=')) {
      opts.uploadsDir = path.resolve(process.cwd(), arg.slice('--uploads='.length));
      continue;
    }
    if (arg === '--uploads' && i + 1 < argv.length) {
      i += 1;
      opts.uploadsDir = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (arg.startsWith('--out-dir=')) {
      opts.outDir = path.resolve(process.cwd(), arg.slice('--out-dir='.length));
      continue;
    }
    if (arg === '--out-dir' && i + 1 < argv.length) {
      i += 1;
      opts.outDir = path.resolve(process.cwd(), argv[i]);
      continue;
    }
    if (arg.startsWith('--keep-days=')) {
      opts.keepDays = Number(arg.slice('--keep-days='.length));
      continue;
    }
    if (arg === '--keep-days' && i + 1 < argv.length) {
      i += 1;
      opts.keepDays = Number(argv[i]);
      continue;
    }
    throw new Error(`Unknown argument: "${arg}" (pass --help for usage)`);
  }

  if (!Number.isFinite(opts.keepDays) || opts.keepDays < 0 || !Number.isInteger(opts.keepDays)) {
    throw new Error(
      `Invalid --keep-days value: expected a non-negative integer, got ${opts.keepDays}`,
    );
  }

  if (!opts.dbPath) {
    opts.dbPath = resolveDefaultDbPath();
  }
  if (!opts.uploadsDir) {
    opts.uploadsDir = path.join(path.dirname(opts.dbPath), 'uploads');
  }

  return opts;
}

/**
 * Formats backup filename timestamp strictly in UTC (`YYYYMMDD-HHMMSS`)
 * to prevent local timezone or DST ambiguities across hosts/containers.
 */
export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

/**
 * Resolves unique `.db` / `.tar.gz` output paths in `outDir` so rapid same-second backups
 * never overwrite or collide with an existing backup artifact.
 */
export function resolveUniqueBackupPaths(outDir, stamp) {
  for (let seq = 0; seq < 1000; seq += 1) {
    const suffix = seq === 0 ? '' : `-${String(seq).padStart(3, '0')}`;
    const snapshotDbPath = path.join(outDir, `webdesk-db-${stamp}${suffix}.db`);
    const archivePath = path.join(outDir, `webdesk-full-${stamp}${suffix}.tar.gz`);
    if (!fs.existsSync(snapshotDbPath) && !fs.existsSync(archivePath)) {
      return { snapshotDbPath, archivePath };
    }
  }
  const fallbackSuffix = `-${process.pid}-${Date.now() % 100000}`;
  return {
    snapshotDbPath: path.join(outDir, `webdesk-db-${stamp}${fallbackSuffix}.db`),
    archivePath: path.join(outDir, `webdesk-full-${stamp}${fallbackSuffix}.tar.gz`),
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function collectRegularFiles(baseDir, currentDir = baseDir, acc = []) {
  if (!fs.existsSync(currentDir)) return acc;
  let entries;
  try {
    entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      console.warn(
        `[backup-sqlite] WARN: Directory disappeared during scan, skipping: ${currentDir}`,
      );
      return acc;
    }
    throw err;
  }

  for (const entry of entries) {
    // Never follow symlinks inside data/uploads
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectRegularFiles(baseDir, fullPath, acc);
    } else if (entry.isFile()) {
      const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
      acc.push({ absPath: fullPath, relPosix });
    }
  }
  return acc;
}

function writeOctalField(buf, offset, length, value) {
  const str = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, '0');
  buf.write(str.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function buildUstarHeader({ name, size, mtimeSec, typeflag = '0', mode = TAR_FILE_MODE }) {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(Buffer.byteLength(name, 'utf8'), 100), 'utf8');
  writeOctalField(header, 100, 8, mode);
  writeOctalField(header, 108, 8, 1000); // uid
  writeOctalField(header, 116, 8, 1000); // gid
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, mtimeSec);
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('webdesk', 265, 7, 'ascii');
  header.write('webdesk', 297, 7, 'ascii');

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i];
  }
  const chk = sum.toString(8).padStart(6, '0');
  header.write(chk, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function formatPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body, 'utf8') + 3;
  while (true) {
    const candidate = `${len}${body}`;
    const actual = Buffer.byteLength(candidate, 'utf8');
    if (actual === len) return Buffer.from(candidate, 'utf8');
    len = actual;
  }
}

export async function writeChunk(stream, buf, getPipeError, pipePromise = null) {
  const pipeErr = getPipeError?.();
  if (pipeErr) {
    throw pipeErr;
  }
  if (stream.destroyed || stream.writableEnded) {
    throw new Error('Archive output stream closed unexpectedly');
  }
  if (!stream.write(buf)) {
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        stream.off('drain', onDrain);
        stream.off('close', onClose);
        stream.off('error', onError);
      };
      const finish = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      const onDrain = () => finish(null);
      const onClose = () =>
        finish(getPipeError?.() ?? new Error('Archive output stream closed unexpectedly'));
      const onError = (err) => finish(getPipeError?.() ?? err);

      if (stream.destroyed || stream.writableEnded) {
        finish(getPipeError?.() ?? new Error('Archive output stream closed unexpectedly'));
        return;
      }

      stream.once('drain', onDrain);
      stream.once('close', onClose);
      stream.once('error', onError);

      if (pipePromise) {
        pipePromise.then(
          () => finish(getPipeError?.() ?? null),
          (err) => finish(getPipeError?.() ?? err),
        );
      }
    });

    const postPipeErr = getPipeError?.();
    if (postPipeErr) {
      throw postPipeErr;
    }
    if (stream.destroyed || stream.writableEnded) {
      throw new Error('Archive output stream closed unexpectedly');
    }
  }
}

async function appendTarEntry(
  gzipStream,
  archivePath,
  sourceBufferOrFilePath,
  mtimeMs,
  getPipeError,
  pipePromise,
) {
  const isBuffer = Buffer.isBuffer(sourceBufferOrFilePath);
  let fd = null;
  let size = 0;
  let effectiveMtimeMs = mtimeMs;

  if (isBuffer) {
    size = sourceBufferOrFilePath.length;
  } else {
    // Open file descriptor before emitting TAR headers so an ENOENT race aborts cleanly
    // without corrupting the TAR stream, and POSIX unlink-after-open still streams safely.
    fd = fs.openSync(sourceBufferOrFilePath, 'r');
    try {
      const st = fs.fstatSync(fd);
      size = st.size;
      effectiveMtimeMs = st.mtimeMs;
    } catch (err) {
      fs.closeSync(fd);
      throw err;
    }
  }

  const mtimeSec = Math.floor(effectiveMtimeMs / 1000);

  const isAsciiPath = /^[\x20-\x7e]+$/.test(archivePath);
  const pathByteLen = Buffer.byteLength(archivePath, 'utf8');
  const needsPax = !isAsciiPath || pathByteLen > 100 || size > 0o77777777777;

  try {
    let shortName = archivePath;
    if (needsPax) {
      const paxRecords = [formatPaxRecord('path', archivePath)];
      if (size > 0o77777777777) {
        paxRecords.push(formatPaxRecord('size', String(size)));
      }
      const paxPayload = Buffer.concat(paxRecords);
      const paxHeader = buildUstarHeader({
        name: `PaxHeaders.0/${path.posix.basename(archivePath).slice(0, 80) || 'entry'}`,
        size: paxPayload.length,
        mtimeSec,
        typeflag: 'x',
        mode: TAR_FILE_MODE,
      });
      await writeChunk(gzipStream, paxHeader, getPipeError, pipePromise);
      await writeChunk(gzipStream, paxPayload, getPipeError, pipePromise);
      const paxRem = paxPayload.length % 512;
      if (paxRem > 0) {
        await writeChunk(gzipStream, Buffer.alloc(512 - paxRem, 0), getPipeError, pipePromise);
      }
      shortName = Buffer.from(archivePath, 'utf8').subarray(0, 99).toString('ascii');
    }

    const entryHeader = buildUstarHeader({
      name: shortName,
      size: size > 0o77777777777 ? 0 : size,
      mtimeSec,
      typeflag: '0',
      mode: TAR_FILE_MODE,
    });
    await writeChunk(gzipStream, entryHeader, getPipeError, pipePromise);

    if (isBuffer) {
      if (size > 0) {
        await writeChunk(gzipStream, sourceBufferOrFilePath, getPipeError, pipePromise);
      }
    } else if (size > 0) {
      const fileStream = fs.createReadStream('', {
        fd,
        autoClose: true,
        highWaterMark: 64 * 1024,
      });
      fd = null; // ownership transferred to ReadStream
      let bytesWritten = 0;
      for await (const chunk of fileStream) {
        bytesWritten += chunk.length;
        await writeChunk(gzipStream, chunk, getPipeError, pipePromise);
      }
      if (bytesWritten !== size) {
        throw new Error(
          `Concurrent size change detected while archiving "${archivePath}" (expected ${size}, read ${bytesWritten})`,
        );
      }
    } else if (fd !== null) {
      fs.closeSync(fd);
      fd = null;
    }

    const remainder = size % 512;
    if (remainder > 0) {
      await writeChunk(gzipStream, Buffer.alloc(512 - remainder, 0), getPipeError, pipePromise);
    }
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    throw err;
  }
}

export async function createFullTarGzArchive({
  outTarGzPath,
  snapshotDbPath,
  uploadsDir,
  timestampIso,
  uploadFilesOverride = null,
}) {
  const tempTarGzPath = `${outTarGzPath}.tmp-${process.pid}`;
  const outStream = fs.createWriteStream(tempTarGzPath);
  const gzipStream = zlib.createGzip({ level: 6 });

  // Use `stream/promises` pipeline so disk-full (ENOSPC) / write errors propagate cleanly
  // instead of crashing the process with an unhandled `'error'` event on the output stream.
  let pipeError = null;
  const pipePromise = pipeline(gzipStream, outStream).catch((err) => {
    pipeError = err;
  });
  const getPipeError = () => pipeError;

  try {
    const dbStat = fs.statSync(snapshotDbPath);
    await appendTarEntry(
      gzipStream,
      'webdesk.db',
      snapshotDbPath,
      dbStat.mtimeMs,
      getPipeError,
      pipePromise,
    );

    const uploadFiles = uploadFilesOverride ?? collectRegularFiles(uploadsDir);
    let archivedUploadsCount = 0;
    for (const file of uploadFiles) {
      try {
        const st = fs.statSync(file.absPath);
        await appendTarEntry(
          gzipStream,
          `uploads/${file.relPosix}`,
          file.absPath,
          st.mtimeMs,
          getPipeError,
          pipePromise,
        );
        archivedUploadsCount += 1;
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          console.warn(
            `[backup-sqlite] WARN: Upload file disappeared during archiving, skipping: uploads/${file.relPosix}`,
          );
          continue;
        }
        throw err;
      }
    }

    const metaJson = Buffer.from(
      `${JSON.stringify(
        {
          createdAt: timestampIso,
          databaseFile: 'webdesk.db',
          databaseBytes: dbStat.size,
          uploadFilesCount: archivedUploadsCount,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    await appendTarEntry(
      gzipStream,
      'backup-meta.json',
      metaJson,
      Date.now(),
      getPipeError,
      pipePromise,
    );

    // End-of-archive marker: two 512-byte zero blocks
    await writeChunk(gzipStream, Buffer.alloc(1024, 0), getPipeError, pipePromise);
    gzipStream.end();
    await pipePromise;
    if (pipeError) {
      throw pipeError;
    }

    fs.renameSync(tempTarGzPath, outTarGzPath);
    return archivedUploadsCount;
  } catch (err) {
    gzipStream.destroy();
    outStream.destroy();
    await pipePromise;
    if (fs.existsSync(tempTarGzPath)) {
      fs.rmSync(tempTarGzPath, { force: true });
    }
    throw pipeError ?? err;
  }
}

export async function createOnlineSqliteSnapshot(sourceDbPath, destDbPath) {
  const sqlite = await import('node:sqlite');
  const { DatabaseSync } = sqlite;
  const tempDestPath = `${destDbPath}.tmp-${process.pid}`;
  if (fs.existsSync(tempDestPath)) {
    fs.rmSync(tempDestPath, { force: true });
  }

  let srcDb = null;
  try {
    srcDb = new DatabaseSync(sourceDbPath);
    srcDb.exec('PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;');

    if (typeof sqlite.backup === 'function') {
      await sqlite.backup(srcDb, tempDestPath, { rate: 128 });
    } else {
      const escapedDest = tempDestPath.replace(/'/g, "''");
      srcDb.exec(`VACUUM INTO '${escapedDest}'`);
    }
  } finally {
    if (srcDb) {
      srcDb.close();
    }
  }

  // Normalize snapshot to single-file DELETE journal mode (cleans up -wal/-shm sidecars) and verify integrity
  let verifyDb = null;
  try {
    verifyDb = new DatabaseSync(tempDestPath);
    verifyDb.exec('PRAGMA journal_mode = DELETE;');
    const row = verifyDb.prepare('PRAGMA quick_check').get();
    const status = row ? Object.values(row)[0] : '';
    if (status !== 'ok') {
      throw new Error(`SQLite snapshot quick_check failed: ${JSON.stringify(row)}`);
    }
  } catch (err) {
    if (verifyDb) {
      verifyDb.close();
      verifyDb = null;
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (fs.existsSync(`${tempDestPath}${suffix}`)) {
        fs.rmSync(`${tempDestPath}${suffix}`, { force: true });
      }
    }
    throw err;
  } finally {
    if (verifyDb) {
      verifyDb.close();
    }
  }

  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(`${tempDestPath}${suffix}`)) {
      fs.rmSync(`${tempDestPath}${suffix}`, { force: true });
    }
  }

  fs.renameSync(tempDestPath, destDbPath);
}

export function pruneExpiredBackups(outDir, keepDays, dryRun = false) {
  if (keepDays <= 0 || !fs.existsSync(outDir)) {
    return [];
  }

  const cutoffMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  const pruned = [];

  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!BACKUP_FILE_PATTERN.test(entry.name)) continue;

    const fullPath = path.join(outDir, entry.name);
    const stat = fs.statSync(fullPath);
    if (stat.mtimeMs < cutoffMs) {
      if (!dryRun) {
        fs.rmSync(fullPath, { force: true });
      }
      pruned.push(entry.name);
    }
  }

  return pruned;
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[backup-sqlite] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    return;
  }

  if (!fs.existsSync(opts.dbPath)) {
    console.error(
      `[backup-sqlite] ERROR: Source SQLite database not found at "${opts.dbPath}". Pass --db=<path> or --help.`,
    );
    process.exit(1);
  }

  const dbStat = fs.statSync(opts.dbPath);
  if (!dbStat.isFile()) {
    console.error(`[backup-sqlite] ERROR: "${opts.dbPath}" is not a regular file.`);
    process.exit(1);
  }

  if (opts.dryRun) {
    const expired = pruneExpiredBackups(opts.outDir, opts.keepDays, true);
    console.log('[backup-sqlite] DRY RUN:');
    console.log(`  Source DB     : ${opts.dbPath} (${formatBytes(dbStat.size)})`);
    console.log(
      `  Uploads Dir   : ${opts.includeUploads ? `${opts.uploadsDir} (${fs.existsSync(opts.uploadsDir) ? 'present' : 'not found, will archive empty'})` : '(skipped via --no-uploads)'}`,
    );
    console.log(`  Output Dir    : ${opts.outDir}`);
    console.log(
      `  Retention     : ${opts.keepDays > 0 ? `${opts.keepDays} day(s) (${expired.length} expired file(s) would be pruned)` : 'disabled'}`,
    );
    return;
  }

  fs.mkdirSync(opts.outDir, { recursive: true });

  const now = new Date();
  const stamp = formatTimestamp(now);
  const { snapshotDbPath, archivePath } = resolveUniqueBackupPaths(opts.outDir, stamp);

  await createOnlineSqliteSnapshot(opts.dbPath, snapshotDbPath);
  const snapStat = fs.statSync(snapshotDbPath);
  console.log(
    `[backup-sqlite] OK — Verified SQLite snapshot: ${path.relative(process.cwd(), snapshotDbPath)} (${formatBytes(snapStat.size)})`,
  );

  if (opts.includeUploads) {
    const uploadCount = await createFullTarGzArchive({
      outTarGzPath: archivePath,
      snapshotDbPath,
      uploadsDir: opts.uploadsDir,
      timestampIso: now.toISOString(),
    });
    const archiveStat = fs.statSync(archivePath);
    console.log(
      `[backup-sqlite] OK — Full archive (${uploadCount} upload file(s)): ${path.relative(process.cwd(), archivePath)} (${formatBytes(archiveStat.size)})`,
    );
    if (!opts.keepStandaloneDb && fs.existsSync(snapshotDbPath)) {
      fs.rmSync(snapshotDbPath, { force: true });
      console.log(
        `[backup-sqlite] Cleaned up temporary standalone snapshot: ${path.relative(process.cwd(), snapshotDbPath)} (pass --keep-standalone-db to retain)`,
      );
    }
  }

  const pruned = pruneExpiredBackups(opts.outDir, opts.keepDays, false);
  if (pruned.length > 0) {
    console.log(
      `[backup-sqlite] Pruned ${pruned.length} expired backup(s) older than ${opts.keepDays} day(s): ${pruned.join(', ')}`,
    );
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`[backup-sqlite] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
