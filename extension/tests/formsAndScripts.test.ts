import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_OFFICIAL_SERVER_URL } from '@webdesk/shared';
import {
  buildDeterministicZip,
  resolveZipDate,
  toDosDateTime,
} from '../scripts/pack-extension.mjs';
import {
  scanHtmlForForbiddenScripts,
  verifyExtensionManifest,
} from '../scripts/verify-manifest.mjs';
import {
  isOptionsServerInputDirty,
  validateOptionsServerUrlInput,
  validatePopupBookmarkForm,
} from '../src/shared/formValidation.ts';

function parseZipEntrySummaries(zipBuf: Buffer): Array<{
  name: string;
  method: number;
  dosTime: number;
  dosDate: number;
}> {
  // Locate End of Central Directory (0x06054b50)
  const eocdOffset = zipBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, 'ZIP must contain EOCD signature');
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  const entries: Array<{ name: string; method: number; dosTime: number; dosDate: number }> = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(zipBuf.readUInt32LE(cursor), 0x02014b50, 'Expected Central Directory signature');
    const method = zipBuf.readUInt16LE(cursor + 10);
    const dosTime = zipBuf.readUInt16LE(cursor + 12);
    const dosDate = zipBuf.readUInt16LE(cursor + 14);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    entries.push({ name, method, dosTime, dosDate });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function createTempExtensionFixture(): {
  rootDir: string;
  extDir: string;
  distDir: string;
  cleanup: () => void;
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdesk-ext-test-'));
  const extDir = path.join(rootDir, 'extension');
  const publicDir = path.join(extDir, 'public');
  const distDir = path.join(extDir, 'dist');
  const iconsDir = path.join(distDir, 'icons');
  const assetsDir = path.join(distDir, 'assets');

  fs.mkdirSync(publicDir, { recursive: true });
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const pkgJson = { name: 'webdesk-chrome-extension', version: '1.0.0' };
  fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify(pkgJson, null, 2), 'utf8');

  const manifest = {
    manifest_version: 3,
    minimum_chrome_version: '116',
    name: 'WebDesk',
    version: '1.0.0',
    icons: { '16': 'icons/icon-16.png' },
    chrome_url_overrides: { newtab: 'newtab.html' },
    action: { default_popup: 'popup.html', default_icon: { '16': 'icons/icon-16.png' } },
    options_ui: { page: 'options.html', open_in_tab: true },
    background: { service_worker: 'background.js', type: 'module' },
    permissions: ['storage', 'contextMenus', 'activeTab'],
    optional_permissions: ['bookmarks', 'management'],
    host_permissions: [`${DEFAULT_OFFICIAL_SERVER_URL}/*`],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    },
  };

  fs.writeFileSync(path.join(publicDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(iconsDir, 'icon-16.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
  fs.writeFileSync(path.join(distDir, 'preload.js'), 'console.log("preload");\n', 'utf8');
  fs.writeFileSync(path.join(distDir, 'background.js'), 'import "./assets/shared.js";\n', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'shared.js'), 'export const ok = true;\n', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'app.js'), 'console.log("app");\n', 'utf8');
  fs.writeFileSync(
    path.join(distDir, 'newtab.html'),
    '<!doctype html><html><head><script src="./preload.js"></script></head><body><script type="module" src="./assets/app.js"></script></body></html>',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'popup.html'),
    '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'options.html'),
    '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>',
    'utf8',
  );

  return {
    rootDir,
    extDir,
    distDir,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  };
}

describe('Extension OptionsApp & PopupApp Pure Form Validation', () => {
  it('only falls back to DEFAULT_OFFICIAL_SERVER_URL when input trims empty and rejects non-empty invalid inputs', () => {
    const emptyRes = validateOptionsServerUrlInput('   ');
    assert.equal(emptyRes.ok, true);
    if (emptyRes.ok) {
      assert.equal(emptyRes.url, DEFAULT_OFFICIAL_SERVER_URL);
      assert.equal(emptyRes.usedDefaultFallback, true);
      assert.equal(emptyRes.requiresInsecureHttpConfirm, false);
    }

    // Non-empty invalid URLs MUST NEVER fall back to DEFAULT_OFFICIAL_SERVER_URL
    for (const invalid of [
      'ftp://bad.example.com',
      'javascript:alert(1)',
      'webdesk.dyos.top',
      'not a url',
      'http://',
      'http://[::1]:3000',
    ]) {
      const res = validateOptionsServerUrlInput(invalid);
      assert.equal(res.ok, false, `Expected "${invalid}" to be rejected`);
    }

    // Valid custom HTTPS with trailing /api/v1/
    const httpsRes = validateOptionsServerUrlInput('https://desk.mycloud.io/sub/api/v1/');
    assert.equal(httpsRes.ok, true);
    if (httpsRes.ok) {
      assert.equal(httpsRes.url, 'https://desk.mycloud.io/sub');
      assert.equal(httpsRes.usedDefaultFallback, false);
      assert.equal(httpsRes.requiresInsecureHttpConfirm, false);
    }

    // Loopback HTTP does not require insecure HTTP confirm; LAN HTTP does
    const localRes = validateOptionsServerUrlInput('http://127.0.0.1:3000');
    assert.equal(localRes.ok, true);
    if (localRes.ok) {
      assert.equal(localRes.requiresInsecureHttpConfirm, false);
    }

    const lanRes = validateOptionsServerUrlInput('http://192.168.1.50:3000');
    assert.equal(lanRes.ok, true);
    if (lanRes.ok) {
      assert.equal(lanRes.requiresInsecureHttpConfirm, true);
    }

    // Dirty state helper
    assert.equal(isOptionsServerInputDirty(`${DEFAULT_OFFICIAL_SERVER_URL}/`, DEFAULT_OFFICIAL_SERVER_URL), false);
    assert.equal(isOptionsServerInputDirty('ftp://bad', DEFAULT_OFFICIAL_SERVER_URL), true);
    assert.equal(isOptionsServerInputDirty('https://other.example.com', DEFAULT_OFFICIAL_SERVER_URL), true);
  });

  it('validates PopupApp bookmark form inputs, rejects unsafe custom icons and missing folders, and normalizes dock size', () => {
    const badUrl = validatePopupBookmarkForm({
      title: 'Bad',
      url: 'javascript:alert(1)',
      favicon: '',
      isFaviconManuallyEdited: false,
      bgColor: '#3B82F6',
      size: '1x1',
      targetType: 'page',
      targetPageId: 'p1',
    });
    assert.equal(badUrl.ok, false);

    const missingFolder = validatePopupBookmarkForm({
      title: 'GitHub',
      url: 'https://github.com',
      favicon: '',
      isFaviconManuallyEdited: false,
      bgColor: '#3B82F6',
      size: '1x1',
      targetType: 'folder',
      targetPageId: 'p1',
      targetFolderId: '',
    });
    assert.equal(missingFolder.ok, false);

    const badCustomSvg = validatePopupBookmarkForm({
      title: 'GitHub',
      url: 'https://github.com',
      favicon: 'data:image/svg+xml;base64,PHN2Zz4=',
      isFaviconManuallyEdited: true,
      bgColor: '#3B82F6',
      size: '2x1',
      targetType: 'page',
      targetPageId: 'p1',
    });
    assert.equal(badCustomSvg.ok, false);

    const validDock = validatePopupBookmarkForm({
      title: '   ',
      url: 'github.com/webdesk',
      favicon: '',
      isFaviconManuallyEdited: false,
      bgColor: '#3B82F6',
      size: '2x2',
      targetType: 'dock',
      targetPageId: 'p1',
      targetFolderId: 'f1',
    });
    assert.equal(validDock.ok, true);
    if (validDock.ok) {
      assert.equal(validDock.normalizedUrl, 'https://github.com/webdesk');
      assert.equal(validDock.finalTitle, 'github.com');
      assert.equal(validDock.safeIcon, 'https://github.com/favicon.ico');
      assert.equal(validDock.finalSize, '1x1');
      assert.equal(validDock.targetPageId, undefined);
      assert.equal(validDock.targetFolderId, undefined);
    }
  });
});

describe('Extension Build Scripts: verify-manifest.mjs & deterministic pack-extension.mjs', () => {
  it('passes valid dist fixture and rejects weak CSP, host_permissions drift, inline <script>, and external script URLs', () => {
    const fixture = createTempExtensionFixture();
    try {
      const okRes = verifyExtensionManifest({
        extensionDir: fixture.extDir,
        verifyDist: true,
        expectedOfficialServerUrl: DEFAULT_OFFICIAL_SERVER_URL,
      });
      assert.equal(okRes.ok, true, `Expected fixture to pass, errors=${JSON.stringify(okRes.errors)}`);

      // Negative 1: inline <script> inside popup.html
      fs.writeFileSync(
        path.join(fixture.distDir, 'popup.html'),
        '<!doctype html><html><body><script>alert(1)</script></body></html>',
        'utf8',
      );
      const inlineRes = verifyExtensionManifest({
        extensionDir: fixture.extDir,
        verifyDist: true,
        expectedOfficialServerUrl: DEFAULT_OFFICIAL_SERVER_URL,
      });
      assert.equal(inlineRes.ok, false);
      assert.ok(inlineRes.errors.some((e: string) => e.includes('inline <script>')));

      // Restore popup.html, inject external https script into options.html
      fs.writeFileSync(
        path.join(fixture.distDir, 'popup.html'),
        '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>',
        'utf8',
      );
      fs.writeFileSync(
        path.join(fixture.distDir, 'options.html'),
        '<!doctype html><html><body><script src="https://cdn.evil.example/a.js"></script></body></html>',
        'utf8',
      );
      const externalRes = verifyExtensionManifest({
        extensionDir: fixture.extDir,
        verifyDist: true,
        expectedOfficialServerUrl: DEFAULT_OFFICIAL_SERVER_URL,
      });
      assert.equal(externalRes.ok, false);
      assert.ok(externalRes.errors.some((e: string) => e.includes('external <script')));

      // Negative 3: CSP missing frame-ancestors / form-action & host_permissions mismatch
      fs.writeFileSync(
        path.join(fixture.distDir, 'options.html'),
        '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>',
        'utf8',
      );
      const badManifest = JSON.parse(
        fs.readFileSync(path.join(fixture.distDir, 'manifest.json'), 'utf8'),
      );
      badManifest.content_security_policy.extension_pages =
        "script-src 'self'; object-src 'none'; base-uri 'self'";
      badManifest.host_permissions = ['https://other.example.com/*'];
      fs.writeFileSync(
        path.join(fixture.distDir, 'manifest.json'),
        JSON.stringify(badManifest, null, 2),
        'utf8',
      );

      const badManifestRes = verifyExtensionManifest({
        extensionDir: fixture.extDir,
        verifyDist: true,
        expectedOfficialServerUrl: DEFAULT_OFFICIAL_SERVER_URL,
      });
      assert.equal(badManifestRes.ok, false);
      assert.ok(badManifestRes.errors.some((e: string) => e.includes("frame-ancestors 'none'")));
      assert.ok(badManifestRes.errors.some((e: string) => e.includes("form-action 'self'")));
      assert.ok(badManifestRes.errors.some((e: string) => e.includes('DEFAULT_OFFICIAL_SERVER_URL')));

      // Direct unit check for scanHtmlForForbiddenScripts
      const scanBad = scanHtmlForForbiddenScripts(
        '<script src="//cdn.example.com/x.js"></script><script src="./a.js">evil()</script>',
        'test.html',
      );
      assert.equal(scanBad.errors.length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it('produces bit-for-bit deterministic ZIP archives with fixed DOS timestamps, POSIX paths, and filtered artifacts', () => {
    const fixture = createTempExtensionFixture();
    try {
      // Add files that must be ignored (.map, .DS_Store) and nested POSIX path assets
      fs.writeFileSync(path.join(fixture.distDir, 'assets', 'app.js.map'), '{"version":3}', 'utf8');
      fs.writeFileSync(path.join(fixture.distDir, '.DS_Store'), 'junk', 'utf8');
      fs.writeFileSync(
        path.join(fixture.distDir, 'assets', 'large.js'),
        `export const repeated = "${'webdesk-'.repeat(200)}";\n`,
        'utf8',
      );

      const zip1 = buildDeterministicZip(fixture.distDir, { sourceDateEpoch: '' });

      // Mutate file mtime to a future timestamp -> deterministic ZIP must remain byte-for-byte identical
      const futureTime = new Date(Date.UTC(2030, 5, 15, 12, 30, 0));
      fs.utimesSync(path.join(fixture.distDir, 'manifest.json'), futureTime, futureTime);
      fs.utimesSync(path.join(fixture.distDir, 'assets', 'large.js'), futureTime, futureTime);

      const zip2 = buildDeterministicZip(fixture.distDir, { sourceDateEpoch: '' });

      assert.equal(Buffer.compare(zip1.buffer, zip2.buffer), 0);

      // Default timestamp is 1980-01-01T00:00:00Z -> dosTime=0, dosDate=0x0021
      assert.equal(zip1.dosTime, 0);
      assert.equal(zip1.dosDate, 0x0021);

      const entries = parseZipEntrySummaries(zip1.buffer);
      assert.ok(entries.length > 0);
      assert.ok(entries.every((e) => !e.name.includes('\\')), 'All ZIP paths must be POSIX');
      assert.ok(entries.every((e) => !e.name.endsWith('.map') && !e.name.endsWith('.DS_Store')));
      assert.ok(entries.every((e) => e.dosTime === 0 && e.dosDate === 0x0021));

      const pngEntry = entries.find((e) => e.name === 'icons/icon-16.png');
      assert.equal(pngEntry?.method, 0, '.png files must be stored uncompressed (method 0)');

      const largeJsEntry = entries.find((e) => e.name === 'assets/large.js');
      assert.equal(largeJsEntry?.method, 8, 'compressible .js files must use deflate (method 8)');

      // SOURCE_DATE_EPOCH override works deterministically in UTC
      const customEpochDate = resolveZipDate('1704067200'); // 2024-01-01T00:00:00Z
      const expectedDos = toDosDateTime(customEpochDate);
      const zipCustom = buildDeterministicZip(fixture.distDir, { sourceDateEpoch: '1704067200' });
      assert.equal(zipCustom.dosDate, expectedDos.dosDate);
      assert.equal(zipCustom.dosTime, expectedDos.dosTime);
      assert.notEqual(Buffer.compare(zip1.buffer, zipCustom.buffer), 0);

      assert.throws(() => resolveZipDate('not-an-epoch'), /Invalid SOURCE_DATE_EPOCH/);
    } finally {
      fixture.cleanup();
    }
  });
});
