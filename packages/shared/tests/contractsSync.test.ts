import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  API_BASE_PATH,
  API_ERROR_CODES,
  API_ERROR_REASON_CODES,
  API_SUCCESS_CODE,
  AUTH_COOKIE_NAME,
  BACKUP_SOURCES,
  DEFAULT_EXTENSION_ID,
  DEFAULT_OFFICIAL_SERVER_URL,
  DEFAULT_TRUSTED_PROXIES,
  EXTENSION_STORAGE_KEYS,
  HOTLIST_SOURCES,
  ITEM_SIZES,
  ITEM_TYPES,
  QUOTA_LIMITS,
  RATE_LIMIT_DEFAULTS,
  REQUEST_ID_HEADER,
  SESSION_PRIVACY_EXACT_KEYS,
  SESSION_PRIVACY_PREFIXES,
  SHARE_TTLS,
  SUPPORTED_LOCALES,
  SYSTEM_ACTIONS,
  UPLOADS_BASE_PATH,
  WEB_STORAGE_KEYS,
  WIDGET_TYPES,
  buildAccountScopedStorageKey,
  detectDirectUrl,
  getFallbackIconText,
  normalizeAppLocale,
  normalizeExtensionContextMenuEnabled,
} from '../src/index.ts';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const constantsJsonPath = path.resolve(testsDir, '../constants.json');

describe('packages/shared constants.json parity & new utilities', () => {
  it('keeps constants.json strictly synchronized with constants.ts exports', () => {
    const raw = fs.readFileSync(constantsJsonPath, 'utf8');
    const json = JSON.parse(raw) as {
      protocol: Record<string, unknown>;
      enums: Record<string, unknown>;
      defaults: Record<string, unknown>;
      rateLimits: Record<string, number>;
      quotas: Record<string, number>;
    };

    assert.equal(json.protocol.API_BASE_PATH, API_BASE_PATH);
    assert.equal(json.protocol.UPLOADS_BASE_PATH, UPLOADS_BASE_PATH);
    assert.equal(json.protocol.AUTH_COOKIE_NAME, AUTH_COOKIE_NAME);
    assert.equal(json.protocol.REQUEST_ID_HEADER, REQUEST_ID_HEADER);
    assert.equal(json.protocol.API_SUCCESS_CODE, API_SUCCESS_CODE);
    assert.deepEqual(json.protocol.API_ERROR_CODES, API_ERROR_CODES);
    assert.deepEqual(json.protocol.API_ERROR_REASON_CODES, API_ERROR_REASON_CODES);

    assert.deepEqual(json.enums.WIDGET_TYPES, [...WIDGET_TYPES]);
    assert.deepEqual(json.enums.ITEM_TYPES, [...ITEM_TYPES]);
    assert.deepEqual(json.enums.ITEM_SIZES, [...ITEM_SIZES]);
    assert.deepEqual(json.enums.SYSTEM_ACTIONS, [...SYSTEM_ACTIONS]);
    assert.deepEqual(json.enums.HOTLIST_SOURCES, [...HOTLIST_SOURCES]);
    assert.deepEqual(json.enums.SHARE_TTLS, [...SHARE_TTLS]);
    assert.deepEqual(json.enums.BACKUP_SOURCES, [...BACKUP_SOURCES]);
    assert.deepEqual(json.enums.SUPPORTED_LOCALES, [...SUPPORTED_LOCALES]);

    assert.equal(json.defaults.DEFAULT_OFFICIAL_SERVER_URL, DEFAULT_OFFICIAL_SERVER_URL);
    assert.equal(json.defaults.DEFAULT_EXTENSION_ID, DEFAULT_EXTENSION_ID);
    assert.deepEqual(json.defaults.DEFAULT_TRUSTED_PROXIES, [...DEFAULT_TRUSTED_PROXIES]);

    assert.deepEqual(json.rateLimits, RATE_LIMIT_DEFAULTS);
    assert.deepEqual(json.quotas, QUOTA_LIMITS);
  });

  it('includes real account-scoped config & meta prefixes in SESSION_PRIVACY_PREFIXES', () => {
    const userConfigKey = buildAccountScopedStorageKey(WEB_STORAGE_KEYS.GUEST_CONFIG, 'u42');
    const userMetaKey = buildAccountScopedStorageKey(WEB_STORAGE_KEYS.CONFIG_META, 'u42');
    const userDirtyKey = buildAccountScopedStorageKey(WEB_STORAGE_KEYS.CLOUD_DIRTY, 'u42');

    assert.ok(SESSION_PRIVACY_PREFIXES.some((prefix) => userConfigKey.startsWith(prefix)));
    assert.ok(SESSION_PRIVACY_PREFIXES.some((prefix) => userMetaKey.startsWith(prefix)));
    assert.ok(SESSION_PRIVACY_PREFIXES.some((prefix) => userDirtyKey.startsWith(prefix)));
    assert.ok(SESSION_PRIVACY_EXACT_KEYS.includes(WEB_STORAGE_KEYS.WP_TINY_POSTER));
  });

  it('detects direct URLs while excluding bare filenames and invalid ports', () => {
    assert.equal(detectDirectUrl('github.com/woodnaonly'), 'https://github.com/woodnaonly');
    assert.equal(detectDirectUrl('localhost:5173/test'), 'http://localhost:5173/test');
    assert.equal(detectDirectUrl('127.0.0.1:3000'), 'http://127.0.0.1:3000');
    assert.equal(detectDirectUrl('App.tsx'), null);
    assert.equal(detectDirectUrl('vue.js'), null);
    assert.equal(detectDirectUrl('localhost:99999'), null);
    assert.equal(detectDirectUrl('javascript:alert(1)'), null);
  });

  it('normalizes locales and computes fallback icon text deterministically', () => {
    assert.equal(normalizeAppLocale('en-GB'), 'en-US');
    assert.equal(normalizeAppLocale('zh-TW'), 'zh-CN');
    assert.equal(normalizeAppLocale('fr-FR'), 'zh-CN');
    assert.equal(getFallbackIconText('云桌面'), '云桌');
    assert.equal(getFallbackIconText('Git Hub'), 'GH');
    assert.equal(getFallbackIconText('', 'https://github.com'), 'GI');
    assert.equal(getFallbackIconText(''), 'WD');

    assert.equal(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED, 'webdesk_ext_context_menu_enabled');
    assert.equal(normalizeExtensionContextMenuEnabled(undefined), true);
    assert.equal(normalizeExtensionContextMenuEnabled(null), true);
    assert.equal(normalizeExtensionContextMenuEnabled(true), true);
    assert.equal(normalizeExtensionContextMenuEnabled('false'), true);
    assert.equal(normalizeExtensionContextMenuEnabled(false), false);
  });
});
