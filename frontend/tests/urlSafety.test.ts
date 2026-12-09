import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCssUrl,
  isSameOriginPreviewUrl,
  resolveIframeSandboxAttr,
  sanitizeHttpUrl,
} from '../src/utils/urlSafety.ts';

const SAMPLE_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('urlSafety security sanitizers', () => {
  describe('sanitizeHttpUrl', () => {
    it('permits standard http: and https: URLs and trims surrounding spaces', () => {
      assert.equal(
        sanitizeHttpUrl('  https://github.com/rust-lang/rust?tab=readme  '),
        'https://github.com/rust-lang/rust?tab=readme',
      );
      assert.equal(
        sanitizeHttpUrl('http://127.0.0.1:3000/api/v1/health'),
        'http://127.0.0.1:3000/api/v1/health',
      );
    });

    it('permits /uploads/ and raster base64 data:image/* only when allowRelativeOrDataImage is true and blocks /api/ relative paths', () => {
      assert.equal(sanitizeHttpUrl('/uploads/wallpapers/1.webp', false), '');
      assert.equal(
        sanitizeHttpUrl('/uploads/wallpapers/1.webp', true),
        '/uploads/wallpapers/1.webp',
      );
      assert.equal(sanitizeHttpUrl('/api/v1/wallpapers/proxy?id=1', true), '');
      assert.equal(sanitizeHttpUrl('/api/v1/user/me', true), '');

      assert.equal(sanitizeHttpUrl(SAMPLE_PNG_DATA_URI, false), '');
      assert.equal(sanitizeHttpUrl(SAMPLE_PNG_DATA_URI, true), SAMPLE_PNG_DATA_URI);
      assert.equal(
        sanitizeHttpUrl(
          'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
          true,
        ),
        'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      );
    });

    it('strictly blocks javascript:, vbscript:, data:image/svg+xml, data:text/html, and path traversal', () => {
      const dangerousInputs = [
        'javascript:alert(1)',
        '  JaVaScRiPt:confirm(document.cookie) ',
        'vbscript:msgbox("xss")',
        'data:text/html,<script>alert(1)</script>',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
        'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
        'file:///C:/Windows/System32/drivers/etc/hosts',
        '//evil.example.com/uploads/payload.png',
        '/uploads/../etc/passwd',
        '/uploads/%2e%2e/secret.png',
        '/uploads/%2E%2E/secret.png',
        '/uploads/a\\b.png',
        '/api/v1/config',
        'https://example.com/bad\u0000path',
        'https://example.com/bad\nheader',
        '',
        '   ',
      ];

      for (const bad of dangerousInputs) {
        assert.equal(sanitizeHttpUrl(bad, false), '', `Expected strict mode to block: ${bad}`);
        assert.equal(sanitizeHttpUrl(bad, true), '', `Expected asset mode to block: ${bad}`);
      }

      assert.equal(sanitizeHttpUrl(null, true), '');
      assert.equal(sanitizeHttpUrl(undefined, true), '');
    });
  });

  describe('escapeCssUrl', () => {
    it('allows safe http(s), /uploads/ and raster data:image/png URLs', () => {
      assert.equal(
        escapeCssUrl('https://images.example.com/wall.jpg'),
        'https://images.example.com/wall.jpg',
      );
      assert.equal(escapeCssUrl('/uploads/avatar-01.png'), '/uploads/avatar-01.png');
      assert.equal(escapeCssUrl(SAMPLE_PNG_DATA_URI), SAMPLE_PNG_DATA_URI);
    });

    it('escapes quotes, parentheses, and backslashes to prevent CSS url("...") breakout', () => {
      const payload = `https://example.com/bg.jpg");background:url('https://evil.test/x')`;
      const escaped = escapeCssUrl(payload);
      assert.ok(escaped.length > 0);
      assert.ok(!/(?<!\\)"/.test(escaped), 'Unescaped double quote must not remain');
      assert.ok(!/(?<!\\)'/.test(escaped), 'Unescaped single quote must not remain');
      assert.ok(!/(?<!\\)\(/.test(escaped), 'Unescaped "(" must not remain');
      assert.ok(!/(?<!\\)\)/.test(escaped), 'Unescaped ")" must not remain');
    });

    it('rejects dangerous protocols and SVG data URIs in CSS backgrounds', () => {
      assert.equal(escapeCssUrl('javascript:alert(1)'), '');
      assert.equal(escapeCssUrl('vbscript:alert(1)'), '');
      assert.equal(escapeCssUrl('data:image/svg+xml;base64,PHN2Zy8+'), '');
      assert.equal(escapeCssUrl('data:text/html;base64,PGgxPnhzczwvaDE+'), '');
    });
  });

  describe('resolveIframeSandboxAttr', () => {
    it('strips allow-same-origin for same-origin preview URLs and preserves it for cross-origin URLs', () => {
      const hostOrigin = 'https://desk.example.com';

      assert.equal(isSameOriginPreviewUrl('https://desk.example.com/tools', hostOrigin), true);
      assert.equal(isSameOriginPreviewUrl('/uploads/doc.html', hostOrigin), true);
      assert.equal(
        resolveIframeSandboxAttr('https://desk.example.com/tools', hostOrigin),
        'allow-scripts allow-forms allow-popups',
      );

      assert.equal(
        isSameOriginPreviewUrl('https://developer.mozilla.org/zh-CN/', hostOrigin),
        false,
      );
      assert.equal(
        resolveIframeSandboxAttr('https://developer.mozilla.org/zh-CN/', hostOrigin),
        'allow-scripts allow-same-origin allow-forms allow-popups',
      );
    });
  });
});
