import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_ERROR_REASON_CODES } from '@webdesk/shared';
import { adminApi } from '../src/admin/api/adminApi.ts';
import { adminEnUS } from '../src/admin/i18n/en-US.ts';
import { adminZhCN } from '../src/admin/i18n/zh-CN.ts';
import { buildAdminPath, parseAdminRoute } from '../src/admin/router.ts';
import {
  formatBytes,
  formatJsonPretty,
  formatUptime,
  parseContentDispositionFilename,
} from '../src/admin/utils/formatters.ts';
import { ApiError } from '../src/api/client.ts';
import { setLocale } from '../src/i18n/core.ts';
import { translateApiErrorCode } from '../src/i18n/errorCodes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const FRONTEND_SRC_DIR = path.resolve(FRONTEND_DIR, 'src');
const ADMIN_SRC_DIR = path.resolve(FRONTEND_SRC_DIR, 'admin');

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

function extractPlaceholders(template: string): string[] {
  return Array.from(new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))).sort();
}

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalDocument === undefined) {
    delete (globalThis as unknown as { document?: unknown }).document;
  } else {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
  }
});

describe('Admin console router & formatter utilities', () => {
  it('parses and builds canonical /admin routes safely', () => {
    assert.equal(parseAdminRoute('/admin'), 'overview');
    assert.equal(parseAdminRoute('/admin/'), 'overview');
    assert.equal(parseAdminRoute('/admin.html'), 'overview');
    assert.equal(parseAdminRoute('/admin/users'), 'users');
    assert.equal(parseAdminRoute('/admin/sessions?userId=u1'), 'sessions');
    assert.equal(parseAdminRoute('/admin/invites'), 'invites');
    assert.equal(parseAdminRoute('/admin/invites?status=available'), 'invites');
    assert.equal(parseAdminRoute('/admin/content'), 'content');
    assert.equal(parseAdminRoute('/admin/storage'), 'storage');
    assert.equal(parseAdminRoute('/admin/system'), 'system');
    assert.equal(parseAdminRoute('/admin/audit'), 'audit');
    assert.equal(parseAdminRoute('/admin/unknown-subroute'), 'overview');

    assert.equal(buildAdminPath('overview'), '/admin');
    assert.equal(buildAdminPath('users'), '/admin/users');
    assert.equal(buildAdminPath('users', { q: 'alice' }), '/admin/users?q=alice');
    assert.equal(buildAdminPath('invites'), '/admin/invites');
    assert.equal(
      buildAdminPath('sessions', { userId: 'u-42', empty: '' }),
      '/admin/sessions?userId=u-42',
    );
  });

  it('formats bytes, uptime, JSON payloads, and Content-Disposition filenames accurately', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(3 * 1024 * 1024), '3.00 MB');
    assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.00 GB');

    assert.equal(formatUptime(45, false), '45 秒');
    assert.equal(formatUptime(90061, true), '1d 1h 1m');
    assert.equal(formatJsonPretty('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(formatJsonPretty('invalid-json'), 'invalid-json');

    assert.equal(
      parseContentDispositionFilename('attachment; filename="webdesk-2026.db"', 'fallback.db'),
      'webdesk-2026.db',
    );
    assert.equal(
      parseContentDispositionFilename(
        "attachment; filename*=UTF-8''backup%20snap.db",
        'fallback.db',
      ),
      'backup snap.db',
    );
    assert.equal(parseContentDispositionFilename(null, 'fallback.db'), 'fallback.db');
  });
});

describe('Admin i18n integrity, error codes & MPA isolation guards', () => {
  it('keeps admin zh-CN and en-US dictionaries 100% key-aligned with matching placeholders', () => {
    const zhKeys = Object.keys(adminZhCN).sort();
    const enKeys = Object.keys(adminEnUS).sort();
    assert.deepEqual(enKeys, zhKeys, 'admin zh-CN.ts and en-US.ts must have identical key sets');

    for (const key of zhKeys as Array<keyof typeof adminZhCN>) {
      assert.ok(adminZhCN[key].trim().length > 0, `adminZhCN["${key}"] must be non-empty`);
      assert.ok(adminEnUS[key].trim().length > 0, `adminEnUS["${key}"] must be non-empty`);
      assert.deepEqual(
        extractPlaceholders(adminEnUS[key]),
        extractPlaceholders(adminZhCN[key]),
        `Placeholder mismatch for admin i18n key "${key}"`,
      );
    }
  });

  it('localizes all admin and invite API_ERROR_REASON_CODES in both zh-CN and en-US', () => {
    const codes = [
      API_ERROR_REASON_CODES.ADMIN_REQUIRED,
      API_ERROR_REASON_CODES.ACCOUNT_DISABLED,
      API_ERROR_REASON_CODES.ADMIN_SELF_ACTION_FORBIDDEN,
      API_ERROR_REASON_CODES.LAST_ADMIN_PROTECTED,
      API_ERROR_REASON_CODES.INVITE_CODE_REQUIRED,
      API_ERROR_REASON_CODES.INVITE_CODE_INVALID,
    ] as const;

    for (const code of codes) {
      const zh = translateApiErrorCode(code, 'fallback', 'zh-CN');
      const en = translateApiErrorCode(code, 'fallback', 'en-US');
      assert.notEqual(zh, 'fallback', `Missing zh-CN translation for ${code}`);
      assert.notEqual(en, 'fallback', `Missing en-US translation for ${code}`);
    }
  });

  it('preserves admin document.title when core setLocale runs under data-app="admin"', () => {
    const mockDoc = {
      documentElement: {
        lang: 'zh-CN',
        dataset: { app: 'admin' },
      },
      title: 'WebDesk Admin - 后台管理',
    };
    (globalThis as unknown as { document: unknown }).document = mockDoc;

    setLocale('en-US', { persist: false, syncExtension: false });
    assert.equal(mockDoc.documentElement.lang, 'en-US');
    assert.equal(mockDoc.title, 'WebDesk Admin - 后台管理');
    setLocale('zh-CN', { persist: false, syncExtension: false });
  });

  it('enforces strict bundle decoupling between desktop SPA and src/admin MPA', () => {
    const allFrontendFiles = collectTsFiles(FRONTEND_SRC_DIR);
    const desktopFiles = allFrontendFiles.filter((f) => !f.startsWith(ADMIN_SRC_DIR + path.sep));
    const adminFiles = allFrontendFiles.filter((f) => f.startsWith(ADMIN_SRC_DIR + path.sep));

    assert.ok(adminFiles.length > 0, 'Expected admin source files under frontend/src/admin');

    for (const file of desktopFiles) {
      const src = fs.readFileSync(file, 'utf8');
      assert.equal(
        /(?:from|import)\s*\(?\s*['"][^'"]*\/admin(?:\/|['"])/.test(src),
        false,
        `Desktop module ${path.relative(FRONTEND_SRC_DIR, file)} must NOT import from src/admin/`,
      );
    }

    const forbiddenAdminImports = ['useDesktopStore', 'useAuthStore', 'cloudSyncEngine'];
    for (const file of adminFiles) {
      const src = fs.readFileSync(file, 'utf8');
      for (const forbidden of forbiddenAdminImports) {
        assert.equal(
          src.includes(forbidden),
          false,
          `Admin module ${path.relative(FRONTEND_SRC_DIR, file)} must NOT couple to desktop ${forbidden}`,
        );
      }
      assert.equal(
        src.includes('[#1890ff]') || src.includes('hover:bg-[#1677ff]'),
        false,
        `Admin module ${path.relative(FRONTEND_SRC_DIR, file)} must use var(--p-c) instead of hardcoded #1890ff`,
      );
    }

    const adminHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'admin.html'), 'utf8');
    assert.match(adminHtml, /data-app="admin"/);
    assert.match(adminHtml, /name="robots"\s+content="noindex,\s*nofollow"/);
    assert.match(adminHtml, /select-text/);
    assert.match(adminHtml, /src="\/src\/admin\/main\.tsx"/);
    assert.equal(
      /<script(?![^>]*\bsrc=)[^>]*>/.test(adminHtml),
      false,
      'admin.html must not contain inline scripts (CSP script-src self)',
    );
  });
});

describe('Admin API client backup download & error handling', () => {
  it('downloads binary backup blob with filename and surfaces typed ApiError on 401/403', async () => {
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65]), {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="webdesk-snapshot.db"',
        },
      })) as typeof fetch;

    const okRes = await adminApi.exportDatabaseBackup('secret-pass');
    assert.equal(okRes.filename, 'webdesk-snapshot.db');
    assert.equal(okRes.blob.size, 6);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 401,
          message: '密码错误',
          errorCode: API_ERROR_REASON_CODES.INVALID_CREDENTIALS,
        }),
        {
          status: 401,
          headers: { 'content-type': 'application/json' },
        },
      )) as typeof fetch;

    await assert.rejects(
      () => adminApi.exportDatabaseBackup('wrong-pass'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 401 &&
        err.errorCode === API_ERROR_REASON_CODES.INVALID_CREDENTIALS,
    );
  });
});
