import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { create } from 'zustand';
import { apiRequest, bumpApiSessionEpoch, getApiSessionEpoch } from '../src/api/client.ts';
import {
  getTopModalLayerId,
  isTopModalLayer,
  pushModalLayer,
  removeModalLayer,
  subscribeModalStack,
} from '../src/components/modals/modalStack.ts';
import {
  createDefaultDesktopConfig,
  createDefaultSettings,
  normalizePresetItem,
} from '../src/data/defaultPresets.ts';
import {
  connectCloudSyncEngine,
  disconnectCloudSyncEngine,
  flushLocalPersistence,
  hasPendingLocalPersistence,
  persistAndScheduleSync,
  saveLocalConfig,
} from '../src/store/desktop/cloudSyncEngine.ts';
import {
  applyAllDomAppearanceEffects,
  computeAppearanceSignature,
  resetDomAppearanceCache,
  syncPotatoModeEffect,
} from '../src/store/desktop/domAppearance.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import { parseConfigFromJson } from '../src/utils/bookmarks.ts';
import { loadCssSafetyModule } from '../src/utils/cssSafetyBridge.ts';
import {
  PACKAGE_FONT_CDN_PATH_RE,
  isTrustedFontStylesheetUrl,
  validateCustomFontUrl,
} from '../src/utils/fontLoader.ts';
import {
  getPomodoroSyncLifecycleSnapshot,
  subscribePomodoroSync,
  writePomodoroRuntime,
  type PomodoroRuntimeState,
} from '../src/utils/pomodoroSync.ts';
import {
  applyPotatoMode,
  DEFAULT_POTATO_MODE,
  resolvePotatoMode,
} from '../src/utils/potatoMode.ts';
import { parsePreviewQuery, removePreviewQueryFromLocation } from '../src/utils/previewQuery.ts';
import { applyDomThemeTokens, resolveDomThemeAttributes } from '../src/utils/themeTokens.ts';
import { sanitizePlainRecord } from '../src/utils/tileStyleSafety.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const frontendSrcDir = path.resolve(testDir, '..', 'src');

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalFetch = globalThis.fetch;

interface MockElement {
  id: string;
  tagName: string;
  rel?: string;
  href?: string;
  crossOrigin?: string;
  referrerPolicy?: string;
  textContent: string | null;
  attributes: Map<string, string>;
  classes: Set<string>;
  styleProps: Map<string, string>;
  style: {
    fontFamily?: string;
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  classList: {
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  remove: () => void;
}

function installMockDom(options?: { locationHref?: string; failLocalStorageSet?: boolean }) {
  const headNodes = new Map<string, MockElement>();
  const localMap = new Map<string, string>();
  const sessionMap = new Map<string, string>();
  let currentHref = options?.locationHref ?? 'https://desk.example.com/';

  const makeEl = (tagName: string): MockElement => {
    const attributes = new Map<string, string>();
    const classes = new Set<string>();
    const styleProps = new Map<string, string>();
    const el: MockElement = {
      id: '',
      tagName: tagName.toUpperCase(),
      textContent: '',
      attributes,
      classes,
      styleProps,
      style: {
        setProperty(k, v) {
          styleProps.set(k, v);
        },
        removeProperty(k) {
          styleProps.delete(k);
        },
      },
      classList: {
        toggle(cls, force) {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) classes.add(cls);
          else classes.delete(cls);
          return force;
        },
        contains(cls) {
          return classes.has(cls);
        },
        add(...cls) {
          for (const c of cls) classes.add(c);
        },
        remove(...cls) {
          for (const c of cls) classes.delete(c);
        },
      },
      setAttribute(k, v) {
        attributes.set(k, v);
      },
      getAttribute(k) {
        return attributes.get(k) ?? null;
      },
      remove() {
        if (el.id) headNodes.delete(el.id);
      },
    };
    return el;
  };

  const docEl = makeEl('html');
  const bodyEl = makeEl('body');

  const localStorageMock = {
    getItem: (key: string) => localMap.get(key) ?? null,
    setItem: (key: string, val: string) => {
      if (options?.failLocalStorageSet) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      localMap.set(key, String(val));
    },
    removeItem: (key: string) => {
      localMap.delete(key);
    },
  };

  const sessionStorageMock = {
    getItem: (key: string) => sessionMap.get(key) ?? null,
    setItem: (key: string, val: string) => {
      sessionMap.set(key, String(val));
    },
    removeItem: (key: string) => {
      sessionMap.delete(key);
    },
  };

  const mockDoc = {
    documentElement: docEl,
    body: bodyEl,
    visibilityState: 'visible',
    head: {
      appendChild(node: MockElement) {
        if (node.id) headNodes.set(node.id, node);
        return node;
      },
    },
    createElement(tag: string) {
      return makeEl(tag);
    },
    getElementById(id: string) {
      return headNodes.get(id) ?? null;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const mockWin = {
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
    location: {
      get href() {
        return currentHref;
      },
      origin: new URL(currentHref).origin,
      search: new URL(currentHref).search,
    },
    history: {
      state: null,
      replaceState(_state: unknown, _title: string, nextUrl: string) {
        currentHref = nextUrl;
      },
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener() {},
    removeEventListener() {},
  };

  (globalThis as unknown as { document: unknown }).document = mockDoc;
  (globalThis as unknown as { window: unknown }).window = mockWin;

  return {
    headNodes,
    docEl,
    localStorage: localStorageMock,
    getHref: () => currentHref,
  };
}

afterEach(() => {
  disconnectCloudSyncEngine();
  if (originalWindow === undefined) {
    delete (globalThis as unknown as { window?: unknown }).window;
  } else {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete (globalThis as unknown as { document?: unknown }).document;
  } else {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
  }
  globalThis.fetch = originalFetch;
});

describe('Frontend audit P0/P1/P2 hardening regressions', () => {
  it('1. Tightens PACKAGE_FONT_CDN_PATH_RE (blocks /gh/ & untrusted npm) and gates external font in preview sandbox', async () => {
    const { headNodes } = installMockDom();

    // /gh/ arbitrary GitHub repos and untrusted npm packages containing "font" MUST be rejected
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/gh/attacker/evil-font/steal.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://fastly.jsdelivr.net/gh/user/my-webfont/index.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/npm/evil-font-tracker@1.0.0/index.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://unpkg.com/malicious-webfont/index.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/npm/@fontsource/inter/../../evil.css'),
      false,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://cdn.jsdelivr.net/npm/@fontsource/inter/%2e%2e/evil.css'),
      false,
    );

    // Explicitly vetted packages & @fontsource / @fontsource-variable remain allowed
    assert.equal(PACKAGE_FONT_CDN_PATH_RE.test('/npm/@fontsource/inter/index.css'), true);
    assert.equal(
      isTrustedFontStylesheetUrl(
        'https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.0.0/index.css',
      ),
      true,
    );
    assert.equal(
      isTrustedFontStylesheetUrl(
        'https://fastly.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/style.css',
      ),
      true,
    );
    assert.equal(
      isTrustedFontStylesheetUrl('https://unpkg.com/@fontsource/jetbrains-mono@5.0.0/index.css'),
      true,
    );
    assert.equal(
      validateCustomFontUrl('https://assets.example.com/fonts/custom.woff2').kind,
      'direct',
    );

    // Preview sandbox (`allowCustomCss = false`) MUST NOT inject external font link/style on initial sync render
    const settings = createDefaultSettings();
    settings.layout.customFontFamily = 'Inter';
    settings.layout.customFontUrl = 'https://fonts.googleapis.com/css2?family=Inter&display=swap';
    settings.layout.customCss = '.clock-tabular { color: red; }';

    applyAllDomAppearanceEffects(settings, false, true);
    assert.equal(headNodes.get('webdesk-custom-font-link'), undefined);
    assert.equal(headNodes.get('webdesk-custom-font-face'), undefined);
    assert.equal(headNodes.get('webdesk-custom-css'), undefined);

    // Approving sandbox (`allowCustomCss = true`) injects both external font & lazy-loaded custom CSS
    applyAllDomAppearanceEffects(settings, true);
    await loadCssSafetyModule();
    await Promise.resolve();
    assert.ok(headNodes.get('webdesk-custom-font-link'));
    assert.ok(headNodes.get('webdesk-custom-css'));
  });

  it('2. Strips prototype pollution keys (__proto__, constructor, prototype) with bounded depth', () => {
    const raw = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"prototype":{"y":2},"ok":"yes","nested":{"__proto__":{"bad":1},"constructor":"evil","safe":[1,{"prototype":"bad","good":2}]}}',
    ) as Record<string, unknown>;

    const cleaned = sanitizePlainRecord(raw);
    assert.ok(cleaned);
    assert.equal(Object.hasOwn(cleaned, '__proto__'), false);
    assert.equal(Object.hasOwn(cleaned, 'constructor'), false);
    assert.equal(Object.hasOwn(cleaned, 'prototype'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(cleaned.ok, 'yes');

    const nested = cleaned.nested as Record<string, unknown>;
    assert.equal(Object.hasOwn(nested, '__proto__'), false);
    assert.equal(Object.hasOwn(nested, 'constructor'), false);
    const arr = nested.safe as unknown[];
    assert.equal(arr.length, 2);
    assert.deepEqual(arr[1], { good: 2 });

    // Bounded depth drops overly deep nested objects instead of recursing unboundedly
    const deep = { a: { b: { c: { d: 'too-deep' } } } };
    const bounded = sanitizePlainRecord(deep, 1);
    assert.deepEqual(bounded, { a: {} });

    // normalizePresetItem uses the same prototype-pollution stripping for item.config
    const presetItem = normalizePresetItem({
      id: 'w-1',
      type: 'widget',
      name: 'Widget',
      size: '2x2',
      widgetType: 'hotlist',
      config: raw,
    });
    assert.ok(presetItem.config);
    assert.equal(Object.hasOwn(presetItem.config, '__proto__'), false);
    assert.equal(Object.hasOwn(presetItem.config, 'constructor'), false);
    assert.equal(presetItem.config.ok, 'yes');
  });

  it('3. Delegates parseConfigFromJson to mergeWithDefaults with strict numeric clamping & envelope unwrapping', () => {
    const rawJson = JSON.stringify({
      schema: 'webdesk-config-v1',
      config: {
        settings: {
          icon: { size: 9999, opacity: 5.5, gapX: -50, maxWidth: 100 },
          wallpaper: { blur: 200, maskOpacity: -2 },
          dock: { iconSize: 5 },
          clock: { fontSize: 500, fontWeight: 2000 },
        },
        widgetData: {
          pomodoro: { focusMinutes: 999, shortBreakMinutes: 0, completedCount: -5 },
        },
      },
    });

    const parsed = parseConfigFromJson(rawJson);
    assert.equal(parsed.settings.icon.size, 160);
    assert.equal(parsed.settings.icon.opacity, 1);
    assert.equal(parsed.settings.icon.gapX, 0);
    assert.equal(parsed.settings.icon.maxWidth, 600);
    assert.equal(parsed.settings.wallpaper.blur, 60);
    assert.equal(parsed.settings.wallpaper.maskOpacity, 0);
    assert.equal(parsed.settings.dock.iconSize, 28);
    assert.equal(parsed.settings.clock.fontSize, 160);
    assert.equal(parsed.settings.clock.fontWeight, 900);
    assert.equal(parsed.widgetData.pomodoro.focusMinutes, 240);
    assert.equal(parsed.widgetData.pomodoro.shortBreakMinutes, 1);
    assert.equal(parsed.widgetData.pomodoro.completedCount, 0);

    assert.throws(() => parseConfigFromJson('[]'), /无效的配置文件格式/);
    assert.throws(() => parseConfigFromJson('{"config": []}'), /无效的配置文件格式/);
  });

  it('4. Verifies IconifyPicker avoids selectedId search dep and uses retryCount for Retry', () => {
    const pickerSource = fs.readFileSync(
      path.join(frontendSrcDir, 'components', 'modals', 'IconifyPicker.tsx'),
      'utf8',
    );
    assert.ok(
      pickerSource.includes('selectedIdRef'),
      'IconifyPicker should read selectedId via ref',
    );
    assert.ok(
      pickerSource.includes('[query, retryCount]'),
      'Search effect should depend on [query, retryCount]',
    );
    assert.ok(
      !pickerSource.includes('[query, selectedId]'),
      'Search effect must not depend on selectedId',
    );
    assert.ok(
      pickerSource.includes('setRetryCount((c) => c + 1)'),
      'Retry button must increment retryCount',
    );
  });

  it('5. Modal stack layering ensures only top-most modal is active across nested layers', () => {
    const notifications: number[] = [];
    const unsub = subscribeModalStack(() => notifications.push(Date.now()));

    pushModalLayer('folder-layer');
    assert.equal(isTopModalLayer('folder-layer'), true);
    assert.equal(getTopModalLayerId(), 'folder-layer');

    pushModalLayer('rescue-layer');
    assert.equal(isTopModalLayer('folder-layer'), false);
    assert.equal(isTopModalLayer('rescue-layer'), true);
    assert.equal(getTopModalLayerId(), 'rescue-layer');

    removeModalLayer('rescue-layer');
    assert.equal(isTopModalLayer('folder-layer'), true);
    assert.equal(getTopModalLayerId(), 'folder-layer');

    removeModalLayer('folder-layer');
    assert.equal(getTopModalLayerId(), null);
    assert.ok(notifications.length >= 4);
    unsub();
  });

  it('6. Synchronizes multiple Pomodoro subscribers within the same tab synchronously on writePomodoroRuntime', () => {
    installMockDom();
    const receivedA: PomodoroRuntimeState[] = [];
    const receivedB: PomodoroRuntimeState[] = [];

    const unsubA = subscribePomodoroSync({
      onStateChange: (state) => receivedA.push(state),
    });
    const unsubB = subscribePomodoroSync({
      onStateChange: (state) => receivedB.push(state),
    });

    assert.equal(getPomodoroSyncLifecycleSnapshot().activeSubscribers, 2);
    const countABefore = receivedA.length;
    const countBBefore = receivedB.length;

    const endTs = Date.now() + 25 * 60 * 1000;
    writePomodoroRuntime({
      mode: 'focus',
      isRunning: true,
      endTimestamp: endTs,
      pausedRemainingSec: 25 * 60,
      lastCompletedEndTs: null,
      updatedAt: Date.now(),
      updatedByTabId: 'same-tab',
    });

    assert.equal(receivedA.length, countABefore + 1);
    assert.equal(receivedB.length, countBBefore + 1);
    assert.equal(receivedA.at(-1)?.isRunning, true);
    assert.equal(receivedB.at(-1)?.endTimestamp, endTs);

    unsubA();
    unsubB();
    assert.equal(getPomodoroSyncLifecycleSnapshot().activeSubscribers, 0);
  });

  it('7. Isolates GET request deduplication by monotonic sessionEpoch without raw tokens', async () => {
    let fetchCount = 0;
    const resolvers: Array<() => void> = [];

    globalThis.fetch = (async () => {
      fetchCount += 1;
      const callNum = fetchCount;
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      return new Response(JSON.stringify({ code: 0, data: { callNum }, message: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const epochBefore = getApiSessionEpoch();
    const p1 = apiRequest<{ callNum: number }>('/widgets/quote', { dedupe: true });
    const p2 = apiRequest<{ callNum: number }>('/widgets/quote', { dedupe: true });
    assert.equal(fetchCount, 1, 'Concurrent GET requests within same session epoch must dedupe');

    // Account switch / logout bumps sessionEpoch and clears in-flight map
    const epochAfter = bumpApiSessionEpoch();
    assert.equal(epochAfter, epochBefore + 1);

    const p3 = apiRequest<{ callNum: number }>('/widgets/quote', { dedupe: true });
    assert.equal(
      fetchCount,
      2,
      'New GET request after session epoch bump must not share prior session in-flight promise',
    );

    for (const r of resolvers) r();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.callNum, 1);
    assert.equal(r2.callNum, 1);
    assert.equal(r3.callNum, 2);
  });

  it('8. saveLocalConfig and flushLocalPersistence return boolean reflecting actual persistence durability', () => {
    // 1. Failing localStorage (QuotaExceededError) MUST return false and keep pending flag
    installMockDom({ failLocalStorageSet: true });
    const cfg = createDefaultDesktopConfig();
    assert.equal(saveLocalConfig(cfg, 'u-quota', false), false);

    const refs: DesktopRuntimeRefs = {
      stashedAuthenticatedRemote: null,
      stashedCloudSyncIntent: false,
      lastDeletedSnapshot: null,
      notifyInfo: () => {},
      notifySuccess: () => {},
    };
    const boot = {
      boundUserId: 'u-quota',
      config: cfg,
      isPreviewMode: false,
      previewSource: null,
      previewShareCodeToFetch: null,
    };
    const store = create<DesktopStoreState>((...args) => ({
      ...createPagesSlice(boot, refs)(...args),
      ...createItemsAndFoldersSlice(refs)(...args),
      ...createDockAndSearchSlice(boot)(...args),
      ...createSettingsSlice(boot, refs)(...args),
      ...createWidgetsSlice(boot)(...args),
      ...createSyncAndPreviewSlice(boot, refs)(...args),
    }));
    connectCloudSyncEngine({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
    });

    persistAndScheduleSync();
    assert.equal(hasPendingLocalPersistence(), true);
    assert.equal(store.getState().flushLocalPersistence(), false);
    assert.equal(
      hasPendingLocalPersistence(),
      true,
      'Failed flush must preserve hasPendingLocalPersistence so callers can retry',
    );

    // 2. Working localStorage returns true and clears pending flag
    installMockDom({ failLocalStorageSet: false });
    assert.equal(flushLocalPersistence(), true);
    assert.equal(hasPendingLocalPersistence(), false);
    // Subsequent idempotent flush with nothing pending returns true
    assert.equal(flushLocalPersistence(), true);
  });

  it('9. Applies warm-amber sunset data-theme with sunrise/sunset dark toggle and parses ?share= query', () => {
    const { docEl, getHref } = installMockDom({
      locationHref: 'https://desk.example.com/?share=ab12cd&foo=1',
    });

    // Warm-amber sunset daytime & dusk attributes
    const noon = new Date(2026, 11, 8, 12, 0, 0);
    const dusk = new Date(2026, 11, 8, 19, 30, 0);
    assert.deepEqual(resolveDomThemeAttributes('sunset', false, noon), {
      isDark: false,
      dataTheme: 'sunset',
    });
    assert.deepEqual(resolveDomThemeAttributes('sunset', false, dusk), {
      isDark: true,
      dataTheme: 'sunset',
    });

    const settings = createDefaultSettings();
    settings.layout.theme = 'sunset';
    applyDomThemeTokens(settings, noon);
    assert.equal(docEl.getAttribute('data-theme'), 'sunset');
    assert.equal(docEl.classList.contains('dark'), false);

    applyDomThemeTokens(settings, dusk);
    assert.equal(docEl.getAttribute('data-theme'), 'sunset');
    assert.equal(docEl.classList.contains('dark'), true);

    // ?share=<code> parsing & removal
    const parsedShare = parsePreviewQuery('?share=ab12cd');
    assert.deepEqual(parsedShare, {
      raw: 'ab12cd',
      kind: 'share',
      shareCode: 'AB12CD',
      label: '分享桌面 · #AB12CD',
    });

    removePreviewQueryFromLocation();
    assert.equal(getHref(), 'https://desk.example.com/?foo=1');
  });

  it('10. Guards index.css backdrop-filter declaration order and high-contrast search popover tokens', () => {
    const cssText = fs.readFileSync(path.join(frontendSrcDir, 'index.css'), 'utf8');

    // Standard `backdrop-filter` MUST follow `-webkit-backdrop-filter` in every rule block;
    // otherwise Tailwind v4 / LightningCSS drops the unprefixed property and breaks Chrome/Firefox glass.
    assert.equal(
      /(?<!-webkit-)backdrop-filter\s*:[^;]+;[^}]*-webkit-backdrop-filter\s*:/i.test(cssText),
      false,
      'index.css must never place -webkit-backdrop-filter after standard backdrop-filter',
    );

    // Every `--glass-search-suggest-bg` theme token must keep >= 0.90 alpha so underlying desktop widgets stay legible
    const suggestAlphas = [
      ...cssText.matchAll(/--glass-search-suggest-bg:\s*rgba\([^)]*,\s*([0-9.]+)\s*\)/g),
    ].map((m) => Number.parseFloat(m[1]));
    assert.ok(suggestAlphas.length >= 4, 'Expected light/dark/sunset --glass-search-suggest-bg');
    for (const alpha of suggestAlphas) {
      assert.ok(alpha >= 0.9, `Expected --glass-search-suggest-bg alpha >= 0.9, got ${alpha}`);
    }

    assert.ok(
      cssText.includes('html[data-search-popover="1"] [data-desktop-grid="1"]'),
      'index.css must softly de-emphasize desktop grid while a search popover is open',
    );
  });

  it('11. Defaults potatoMode degradation strategy to "off" (always disabled) unless explicitly enabled', () => {
    assert.equal(DEFAULT_POTATO_MODE, 'off');

    // Simulate a headless / software-renderer environment where WebGL is unavailable
    const { docEl } = installMockDom();
    resetDomAppearanceCache();

    // Omitted preference must resolve to false without activating `.potato`
    assert.equal(resolvePotatoMode(), false);
    assert.equal(resolvePotatoMode(undefined), false);
    assert.equal(resolvePotatoMode('off'), false);
    assert.equal(resolvePotatoMode('on'), true);

    assert.equal(applyPotatoMode(), false);
    assert.equal(docEl.classList.contains('potato'), false);

    // Explicit 'on' toggles `.potato`, and reverting to undefined removes it again
    syncPotatoModeEffect('on', true);
    assert.equal(docEl.classList.contains('potato'), true);

    syncPotatoModeEffect(undefined);
    assert.equal(docEl.classList.contains('potato'), false);

    // Appearance signature treats omitted potatoMode identically to explicit 'off'
    const baseSettings = createDefaultSettings();
    const explicitOffSettings = createDefaultSettings();
    explicitOffSettings.layout.potatoMode = 'off';
    const explicitAutoSettings = createDefaultSettings();
    explicitAutoSettings.layout.potatoMode = 'auto';

    assert.equal(
      computeAppearanceSignature(baseSettings, false),
      computeAppearanceSignature(explicitOffSettings, false),
    );
    assert.notEqual(
      computeAppearanceSignature(baseSettings, false),
      computeAppearanceSignature(explicitAutoSettings, false),
    );

    // Guard potato mode folder surfaces against white-on-white contrast regressions in light & sunset themes
    const cssText = fs.readFileSync(path.join(frontendSrcDir, 'index.css'), 'utf8');
    const assertDarkRgb = (selectorPattern: RegExp, label: string) => {
      const match = selectorPattern.exec(cssText);
      assert.ok(match, `Expected ${label} --glass-folder-bg-rgb override in index.css`);
      const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
      const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      assert.ok(
        luma < 0.3,
        `Expected ${label} --glass-folder-bg-rgb (${r},${g},${b}) to remain dark for white folder text (luma=${luma.toFixed(2)})`,
      );
    };
    assertDarkRgb(
      /html\.potato\s*\{[^}]*--glass-folder-bg-rgb:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/,
      'html.potato',
    );
    assertDarkRgb(
      /html\.potato\[data-theme="sunset"\]\s*\{[^}]*--glass-folder-bg-rgb:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/,
      'html.potato[data-theme="sunset"]',
    );
    assert.ok(
      cssText.includes('html.potato[data-folder-dark-text="1"]'),
      'index.css must provide light potato folder surface when user selects dark folder text',
    );
  });
});
