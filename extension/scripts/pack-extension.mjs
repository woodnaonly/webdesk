#!/usr/bin/env node
/**
 * Cross-platform zero-dependency Chrome Web Store ZIP packager for WebDesk MV3 Extension.
 * Packs `extension/dist/**` into `extension/release/webdesk-extension-v<version>.zip` using POSIX paths.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, '..');
const distDir = path.join(extensionDir, 'dist');
const distManifestPath = path.join(distDir, 'manifest.json');

if (!fs.existsSync(distManifestPath)) {
  console.error(
    `[pack-extension] ERROR: Built manifest not found at ${distManifestPath}. Run build first.`,
  );
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'));
const version = String(manifest.version || '1.0.0').trim();
const releaseDir = path.join(extensionDir, 'release');
fs.mkdirSync(releaseDir, { recursive: true });
const outZipPath = path.join(releaseDir, `webdesk-extension-v${version}.zip`);

function toDosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

const IGNORED_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const STORE_ONLY_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg', '.gif', '.avif', '.woff2']);

function shouldIgnoreDistFile(fileName) {
  const lower = fileName.toLowerCase();
  return IGNORED_BASENAMES.has(lower) || lower.endsWith('.map');
}

function shouldStoreUncompressed(filePath) {
  return STORE_ONLY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function collectDistFiles(dir, acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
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

const files = collectDistFiles(distDir);
if (files.length === 0) {
  console.error('[pack-extension] ERROR: extension/dist is empty.');
  process.exit(1);
}

const localChunks = [];
const centralChunks = [];
let localOffset = 0;

for (const absFile of files) {
  const relPosix = path.relative(distDir, absFile).split(path.sep).join('/');
  const nameBuf = Buffer.from(relPosix, 'utf8');
  const rawData = fs.readFileSync(absFile);
  const stat = fs.statSync(absFile);
  const { dosTime, dosDate } = toDosDateTime(stat.mtime);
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
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralDirBuf.length, 12);
eocd.writeUInt32LE(localOffset, 16);
eocd.writeUInt16LE(0, 20);

const zipBuffer = Buffer.concat([...localChunks, centralDirBuf, eocd]);
fs.writeFileSync(outZipPath, zipBuffer);

console.log(
  `[pack-extension] OK — Packed ${files.length} files into ${path.relative(process.cwd(), outZipPath)} (${zipBuffer.length} bytes)`,
);
