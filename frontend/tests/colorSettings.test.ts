import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMinimalDefaultDesktopConfig } from '../src/data/minimalDefaults.ts';
import { mergeWithDefaults, sanitizeColorSettings } from '../src/store/desktop/configSanitizer.ts';
import {
  computeAppearanceSignature,
  resetDomAppearanceCache,
  syncColorAppearanceEffect,
} from '../src/store/desktop/domAppearance.ts';
import { computeDesktopConfigDiff } from '../src/utils/configDiff.ts';
import { mergeDesktopConfigsCore } from '../src/utils/configMergeCore.ts';
import {
  isDarkCssColor,
  normalizeTextScalePercent,
  resolveFolderBackgroundStyle,
} from '../src/utils/themeTokens.ts';

describe('ColorSettings helpers, sanitizer, diff, merge, and DOM tokens', () => {
  it('resolves folder background colors, opacities, transparent, and gradients accurately', () => {
    assert.deepEqual(resolveFolderBackgroundStyle(undefined, undefined), {
      customFolderBg: null,
      customFolderBgOpacity: null,
    });
    assert.deepEqual(resolveFolderBackgroundStyle(undefined, 0.7), {
      customFolderBg: null,
      customFolderBgOpacity: '0.7',
    });
    assert.deepEqual(resolveFolderBackgroundStyle('#1e293b', 0.65), {
      customFolderBg: 'rgba(30, 41, 59, 0.65)',
      customFolderBgOpacity: null,
    });
    assert.deepEqual(resolveFolderBackgroundStyle('#ffffff', undefined), {
      customFolderBg: 'rgba(255, 255, 255, 0.55)',
      customFolderBgOpacity: null,
    });
    assert.deepEqual(resolveFolderBackgroundStyle('transparent', 0.5), {
      customFolderBg: 'transparent',
      customFolderBgOpacity: null,
    });
    assert.deepEqual(
      resolveFolderBackgroundStyle('linear-gradient(135deg, #0f172a, #1e293b)', 0.5),
      {
        customFolderBg: 'linear-gradient(135deg, #0f172a, #1e293b)',
        customFolderBgOpacity: null,
      },
    );
  });

  it('detects dark vs light CSS colors and clamps text scale', () => {
    assert.equal(isDarkCssColor('#1f2937'), true);
    assert.equal(isDarkCssColor('#000000'), true);
    assert.equal(isDarkCssColor('#ffffff'), false);
    assert.equal(isDarkCssColor('#f8fafc'), false);
    assert.equal(isDarkCssColor('rgb(20, 24, 36)'), true);
    assert.equal(isDarkCssColor('rgb(245, 245, 250)'), false);

    assert.equal(normalizeTextScalePercent(undefined), 100);
    assert.equal(normalizeTextScalePercent(50), 75);
    assert.equal(normalizeTextScalePercent(180), 150);
    assert.equal(normalizeTextScalePercent(115), 115);
  });

  it('sanitizes ColorSettings, rejects unsafe CSS colors, and omits empty records', () => {
    assert.equal(sanitizeColorSettings(undefined), undefined);
    assert.equal(sanitizeColorSettings({}), undefined);
    assert.equal(
      sanitizeColorSettings({
        folderBgColor: 'red; url(javascript:alert(1))',
        textColor: 'expression(alert(1))',
      }),
      undefined,
    );

    const cleaned = sanitizeColorSettings({
      folderBgColor: ' #1e293b ',
      folderBgOpacity: 1.8,
      textColor: '#1f2937',
      textScale: 220,
      folderTextColor: '#0f172a',
      folderTextSize: 4,
      searchTextColor: '#111827',
      uiTextColor: '#334155',
    });

    assert.deepEqual(cleaned, {
      folderBgColor: '#1e293b',
      folderBgOpacity: 1,
      textColor: '#1f2937',
      textScale: 150,
      folderTextColor: '#0f172a',
      folderTextSize: 10,
      searchTextColor: '#111827',
      uiTextColor: '#334155',
    });

    const merged = mergeWithDefaults({
      settings: {
        ...createMinimalDefaultDesktopConfig().settings,
        color: { folderBgColor: '#0f172a', folderBgOpacity: 0.72, textScale: 120 },
      },
    });
    assert.deepEqual(merged.settings.color, {
      folderBgColor: '#0f172a',
      folderBgOpacity: 0.72,
      textScale: 120,
    });
  });

  it('tracks ColorSettings in appearance signatures, config diff, and 3-way merge', () => {
    const base = createMinimalDefaultDesktopConfig();
    const local = createMinimalDefaultDesktopConfig();
    const remote = createMinimalDefaultDesktopConfig();

    local.settings.color = { folderBgColor: '#1e293b', folderBgOpacity: 0.6 };
    remote.settings.color = { textScale: 120 };

    const sigBase = computeAppearanceSignature(base.settings, false);
    const sigLocal = computeAppearanceSignature(local.settings, false);
    assert.notEqual(sigBase, sigLocal);

    const diff = computeDesktopConfigDiff(base, local);
    assert.equal(diff.hasChanges, true);
    assert.ok(diff.settingsChanged.includes('颜色与字号'));

    const { merged, changed } = (() => {
      const res = mergeDesktopConfigsCore({ local, remote, base });
      return { merged: res.merged, changed: res.preservedLocalDraft };
    })();
    assert.equal(changed, true);
    assert.deepEqual(merged.settings.color, {
      folderBgColor: '#1e293b',
      folderBgOpacity: 0.6,
      textScale: 120,
    });
  });

  it('applies and removes CSS custom properties cleanly via syncColorAppearanceEffect', () => {
    const props = new Map<string, string>();
    const attrs = new Map<string, string>();
    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
          removeProperty: (k: string) => props.delete(k),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
    };

    try {
      resetDomAppearanceCache();
      syncColorAppearanceEffect(
        {
          folderBgColor: '#1e293b',
          folderBgOpacity: 0.75,
          textColor: '#1f2937',
          textScale: 125,
          searchTextColor: '#0f172a',
          uiTextColor: '#111827',
        },
        true,
      );

      assert.equal(props.get('--custom-folder-bg'), 'rgba(30, 41, 59, 0.75)');
      assert.equal(props.get('--desktop-text-color'), '#1f2937');
      assert.equal(props.get('--folder-text-color'), '#1f2937');
      assert.equal(attrs.get('data-custom-desktop-text'), '1');
      assert.equal(attrs.get('data-desktop-dark-text'), '1');
      assert.equal(attrs.get('data-folder-dark-text'), '1');
      assert.equal(attrs.get('data-text-scale'), '1');
      assert.equal(props.get('--text-scale'), '1.25');
      assert.equal(props.get('--search-text-primary'), '#0f172a');
      assert.equal(props.get('--mac-text-primary'), '#111827');

      syncColorAppearanceEffect(undefined, true);
      assert.equal(props.has('--custom-folder-bg'), false);
      assert.equal(props.has('--desktop-text-color'), false);
      assert.equal(props.has('--folder-text-color'), false);
      assert.equal(props.has('--text-scale'), false);
      assert.equal(attrs.has('data-custom-desktop-text'), false);
      assert.equal(attrs.has('data-desktop-dark-text'), false);
      assert.equal(attrs.has('data-folder-dark-text'), false);
      assert.equal(attrs.has('data-text-scale'), false);
      assert.equal(props.has('--search-text-primary'), false);
      assert.equal(props.has('--mac-text-primary'), false);
    } finally {
      resetDomAppearanceCache();
      if (prevDocument === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
    }
  });
});
