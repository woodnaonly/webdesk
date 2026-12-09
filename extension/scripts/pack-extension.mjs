#!/usr/bin/env node
/**
 * Cross-platform zero-dependency deterministic Chrome Web Store ZIP packager
 * for WebDesk MV3 Extension.
 * Packs `extension/dist/**` into `extension/release/webdesk-extension-v<version>.zip`
 * using POSIX paths and fixed UTC DOS timestamps (supporting `SOURCE_DATE_EPOCH`,
 * defaulting to `1980-01-01T00:00:00Z`) for bit-for-bit reproducible archives.
 *
 * Runs `verifyExtensionManifest({ verifyDist: true })` by default before zipping
 * and enforces strict ZIP32 entry/offset/size bounds.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { verifyExtensionManifest } from './verify-manifest.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExtensionDir = path.resolve(scriptDir, '..');

export const DEFAULT_DOS_EPOCH_UTC = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
export const ZIP32_MAX_ENTRIES = 0xffff;
export const ZIP32_MAX_UINT32 = 0xffffffff;
export const ZIP32_MAX_NAME_BYTES = 0xffff;

const IGNORED_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const STORE_ONLY_EXTENSIONS = new Set([
  '.png',
  '.webp',
  '.jpg',
  '.jpeg',
  '.gif',
  '.avif',
  '.woff2',
]);

export function resolveZipDate(sourceDateEpoch = process.env.SOURCE_DATE_EPOCH) {
  if (sourceDateEpoch === undefined || sourceDateEpoch === null) {
    return new Date(DEFAULT_DOS_EPOCH_UTC.getTime());
  }
  const trimmed = String(sourceDateEpoch).trim();
  if (!trimmed) {
    return new Date(DEFAULT_DOS_EPOCH_UTC.getTime());
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid SOURCE_DATE_EPOCH value: ${JSON.stringify(sourceDateEpoch)}`);
  }
  const epochSeconds = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(epochSeconds)) {
    throw new Error(`SOURCE_DATE_EPOCH out of safe integer range: ${trimmed}`);
  }
  const candidateMs = epochSeconds * 1000;
  return new Date(Math.max(DEFAULT_DOS_EPOCH_UTC.getTime(), candidateMs));
}

export function toDosDateTime(date) {
  const clamped = date.getTime() < DEFAULT_DOS_EPOCH_UTC.getTime() ? DEFAULT_DOS_EPOCH_UTC : date;
  const year = Math.max(1980, Math.min(2107, clamped.getUTCFullYear()));
  const dosTime =
    ((clamped.getUTCHours() & 0x1f) << 11) |
    ((clamped.getUTCMinutes() & 0x3f) << 5) |
    ((clamped.getUTCSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((clamped.getUTCMonth() + 1) & 0x0f) << 5) |
    (clamped.getUTCDate() & 0x1f);
  return { dosTime, dosDate };
}

export function shouldIgnoreDistFile(fileName) {
  const lower = fileName.toLowerCase();
  return IGNORED_BASENAMES.has(lower) || lower.endsWith('.map');
}

export function shouldStoreUncompressed(filePath) {
  return STORE_ONLY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function assertZip32Bounds({
  entryCount,
  localOffset,
  centralDirSize,
  nameByteLength,
  compressedSize,
  uncompressedSize,
  entryName = '',
  maxEntries = ZIP32_MAX_ENTRIES,
  maxUint32 = ZIP32_MAX_UINT32,
  maxNameBytes = ZIP32_MAX_NAME_BYTES,
}) {
  if (typeof entryCount === 'number' && entryCount > maxEntries) {
    throw new Error(
      `ZIP32 entry count limit exceeded: ${entryCount} > ${maxEntries} (ZIP64 required)`,
    );
  }
  if (typeof nameByteLength === 'number' && nameByteLength > maxNameBytes) {
    throw new Error(
      `ZIP32 filename length limit exceeded for "${entryName}": ${nameByteLength} > ${maxNameBytes}`,
    );
  }
  if (typeof uncompressedSize === 'number' && uncompressedSize > maxUint32) {
    throw new Error(
      `ZIP32 uncompressed size limit exceeded for "${entryName}": ${uncompressedSize} > ${maxUint32}`,
    );
  }
  if (typeof compressedSize === 'number' && compressedSize > maxUint32) {
    throw new Error(
      `ZIP32 compressed size limit exceeded for "${entryName}": ${compressedSize} > ${maxUint32}`,
    );
  }
  if (typeof localOffset === 'number' && localOffset > maxUint32) {
    throw new Error(
      `ZIP32 offset limit exceeded${entryName ? ` at "${entryName}"` : ''}: ${localOffset} > ${maxUint32}`,
    );
  }
  if (typeof centralDirSize === 'number' && centralDirSize > maxUint32) {
    throw new Error(
      `ZIP32 central directory size limit exceeded: ${centralDirSize} > ${maxUint32}`,
    );
  }
}

function compareCodePoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function collectDistFiles(dir, acc = []) {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => compareCodePoints(a.name, b.name));
  for (const entry of entries) {
    if (entry.name === '__MACOSX') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDistFiles(fullPath, acc);
    } else if (entry.isFile()) {
      if (shouldIgnoreDistFile(entry.name)) continue;
      acc.push(fullPath);
    }
  }
  return acc;
}

export function buildDeterministicZip(distDir, options = {}) {
  const files = collectDistFiles(distDir);
  if (files.length === 0) {
    throw new Error(`Dist directory is empty: ${distDir}`);
  }

  const maxEntries = options.maxEntries ?? ZIP32_MAX_ENTRIES;
  const maxUint32 = options.maxUint32 ?? ZIP32_MAX_UINT32;
  const maxNameBytes = options.maxNameBytes ?? ZIP32_MAX_NAME_BYTES;

  const zipDate =
    options.date instanceof Date ? options.date : resolveZipDate(options.sourceDateEpoch);
  const { dosTime, dosDate } = toDosDateTime(zipDate);

  const entries = files
    .map((absFile) => ({
      absFile,
      relPosix: path.relative(distDir, absFile).split(path.sep).join('/'),
    }))
    .sort((a, b) => compareCodePoints(a.relPosix, b.relPosix));

  assertZip32Bounds({
    entryCount: entries.length,
    maxEntries,
    maxUint32,
    maxNameBytes,
  });

  const localChunks = [];
  const centralChunks = [];
  let localOffset = 0;

  for (const { absFile, relPosix } of entries) {
    const nameBuf = Buffer.from(relPosix, 'utf8');
    const rawData = fs.readFileSync(absFile);
    const checksum = zlib.crc32(rawData) >>> 0;
    let payload = rawData;
    let method = 0;
    if (!shouldStoreUncompressed(absFile)) {
      const deflated = zlib.deflateRawSync(rawData, { level: 9 });
      if (deflated.length < rawData.length) {
        payload = deflated;
        method = 8;
      }
    }

    assertZip32Bounds({
      entryName: relPosix,
      localOffset,
      nameByteLength: nameBuf.length,
      compressedSize: payload.length,
      uncompressedSize: rawData.length,
      maxEntries,
      maxUint32,
      maxNameBytes,
    });

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);

    localChunks.push(localHeader, nameBuf, payload);
    centralChunks.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  assertZip32Bounds({
    entryCount: entries.length,
    localOffset,
    centralDirSize: centralDirBuf.length,
    maxEntries,
    maxUint32,
    maxNameBytes,
  });

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return {
    buffer: Buffer.concat([...localChunks, centralDirBuf, eocd]),
    entryNames: entries.map((e) => e.relPosix),
    dosTime,
    dosDate,
  };
}

export function packExtension(options = {}) {
  const target = options.target ?? 'chrome';
  if (target !== 'chrome' && target !== 'firefox') {
    throw new Error(
      `Unsupported pack target ${JSON.stringify(target)}: expected "chrome" or "firefox"`,
    );
  }

  const extensionDir = options.extensionDir ?? defaultExtensionDir;
  const distDir =
    options.distDir ?? path.join(extensionDir, target === 'firefox' ? 'dist-firefox' : 'dist');
  const distManifestPath = path.join(distDir, 'manifest.json');

  if (!fs.existsSync(distManifestPath)) {
    throw new Error(`Built manifest not found at ${distManifestPath}. Run build first.`);
  }

  if (options.skipVerify !== true) {
    const audit = verifyExtensionManifest({
      extensionDir,
      repoRootDir: options.repoRootDir,
      distDir,
      verifyDist: true,
      target,
      expectedOfficialServerUrl: options.expectedOfficialServerUrl,
    });
    if (!audit.ok) {
      throw new Error(
        `Manifest/dist audit failed before packing:\n  - ${audit.errors.join('\n  - ')}`,
      );
    }
  }

  const manifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'));
  const rawVersion = String(manifest.version_name || manifest.version || '1.0.0').trim();
  const version = rawVersion.replace(/[^0-9A-Za-z._+-]/g, '-');
  const releaseDir = options.releaseDir ?? path.join(extensionDir, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });
  const zipPrefix = target === 'firefox' ? 'webdesk-extension-firefox' : 'webdesk-extension';
  const outZipPath = options.outZipPath ?? path.join(releaseDir, `${zipPrefix}-v${version}.zip`);

  const result = buildDeterministicZip(distDir, {
    date: options.date,
    sourceDateEpoch: options.sourceDateEpoch,
    maxEntries: options.maxEntries,
    maxUint32: options.maxUint32,
    maxNameBytes: options.maxNameBytes,
  });

  fs.writeFileSync(outZipPath, result.buffer);
  return {
    ...result,
    outZipPath,
    version,
  };
}

function parsePackTarget(argv) {
  let target = 'chrome';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length).trim().toLowerCase();
    } else if (arg === '--target' && typeof argv[i + 1] === 'string') {
      target = argv[i + 1].trim().toLowerCase();
      i += 1;
    }
  }
  return target;
}

function runMain() {
  try {
    const target = parsePackTarget(process.argv.slice(2));
    const packed = packExtension({ target });
    console.log(
      `[pack-extension:${target}] OK — Packed ${packed.entryNames.length} files into ${path.relative(process.cwd(), packed.outZipPath)} (${packed.buffer.length} bytes)`,
    );
  } catch (err) {
    console.error(`[pack-extension] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
