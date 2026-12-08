import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import { ICON_FALLBACK_COLORS, pickFallbackColor } from '../src/data/constants.ts';
import { buildMergedDesktopConfig, canonicalUrlKey } from '../src/utils/configMerge.ts';
import type { DesktopConfig, DockItem } from '../src/types/index.ts';

function makeMinimalConfig(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  return {
    ...base,
    pages: [
      {
        id: 'page-home',
        name: '主页',
        items: [],
      },
    ],
    dock: [],
    widgetData: {
      ...base.widgetData,
      todos: [],
      notes: [],
    },
  };
}

describe('guest-to-cloud desktop config merge & shared constants', () => {
  it('canonicalizes URLs consistently (case-insensitive & trailing-slash agnostic)', () => {
    assert.equal(canonicalUrlKey('  HTTPS://GitHub.com/// '), 'https://github.com');
    assert.equal(canonicalUrlKey(''), '');
    assert.equal(canonicalUrlKey(undefined), '');
  });

  it('deduplicates top-level links, recursively merges same-name folders, and preserves unique local folders', () => {
    const remote = makeMinimalConfig();
    remote.pages[0].items = [
      {
        id: 'shared-id-1',
        type: 'link',
        name: 'GitHub',
        size: '1x1',
        url: 'https://github.com/',
      },
      {
        id: 'folder-dev',
        type: 'folder',
        name: '开发工具',
        size: '1x1',
        children: [
          {
            id: 'child-rust',
            type: 'link',
            name: 'Rust',
            size: '1x1',
            url: 'https://www.rust-lang.org',
          },
        ],
      },
    ];

    const local = makeMinimalConfig();
    local.pages[0].items = [
      // Duplicate of remote top-level link (different trailing slash/case) -> must NOT duplicate
      {
        id: 'local-dup-gh',
        type: 'link',
        name: 'GitHub Mirror',
        size: '1x1',
        url: 'HTTPS://GITHUB.COM',
      },
      // Unique local top-level link with colliding ID 'shared-id-1' -> must be kept with a fresh unique ID
      {
        id: 'shared-id-1',
        type: 'link',
        name: 'V2EX',
        size: '1x1',
        url: 'https://www.v2ex.com',
      },
      // Same-name folder (with whitespace difference) -> merge unique child into remote '开发工具'
      {
        id: 'local-folder-dev',
        type: 'folder',
        name: ' 开发工具 ',
        size: '1x1',
        children: [
          {
            id: 'dup-rust',
            type: 'link',
            name: 'Rust Duplicate',
            size: '1x1',
            url: 'https://www.rust-lang.org/',
          },
          {
            id: 'child-vite',
            type: 'link',
            name: 'Vite',
            size: '1x1',
            url: 'https://vite.dev',
          },
        ],
      },
      // Brand new unique local folder -> preserved whole on merged desktop
      {
        id: 'folder-reading',
        type: 'folder',
        name: '阅读专栏',
        size: '2x2',
        children: [
          {
            id: 'child-hn',
            type: 'link',
            name: 'Hacker News',
            size: '1x1',
            url: 'https://news.ycombinator.com',
          },
        ],
      },
    ];

    const merged = buildMergedDesktopConfig(local, remote);
    const items = merged.pages[0].items;

    // Expected top-level items: GitHub, 开发工具, V2EX, 阅读专栏
    assert.equal(items.length, 4);
    assert.equal(items[0].url, 'https://github.com/');

    // Same-name folder '开发工具' recursively received 'Vite' without duplicating 'Rust'
    const devFolder = items[1];
    assert.equal(devFolder.type, 'folder');
    assert.equal(devFolder.name, '开发工具');
    assert.equal(devFolder.children?.length, 2);
    assert.deepEqual(
      devFolder.children?.map((c) => c.url),
      ['https://www.rust-lang.org', 'https://vite.dev'],
    );

    // Unique top-level link V2EX kept with non-colliding ID
    const v2ex = items[2];
    assert.equal(v2ex.url, 'https://www.v2ex.com');
    assert.notEqual(v2ex.id, 'shared-id-1');

    // Unique local folder '阅读专栏' preserved intact
    const readingFolder = items[3];
    assert.equal(readingFolder.type, 'folder');
    assert.equal(readingFolder.name, '阅读专栏');
    assert.equal(readingFolder.size, '2x2');
    assert.equal(readingFolder.children?.length, 1);
    assert.equal(readingFolder.children?.[0].url, 'https://news.ycombinator.com');
  });

  it('merges custom local dock items while skipping unmodified default preset dock items', () => {
    const presetDockSample: DockItem[] = [
      {
        id: 'preset-dock-bilibili',
        type: 'link',
        name: '哔哩哔哩',
        url: 'https://www.bilibili.com',
      },
    ];

    const remote = makeMinimalConfig();
    remote.dock = [
      {
        id: 'remote-dock-settings',
        type: 'system',
        name: '设置',
        action: 'settings',
      },
    ];

    const local = makeMinimalConfig();
    local.dock = [
      // Unmodified default preset dock item -> skipped because remote already customized its dock
      ...presetDockSample,
      // Duplicate system action -> skipped
      {
        id: 'local-dock-settings',
        type: 'system',
        name: '系统设置',
        action: 'settings',
      },
      // Genuine user-added custom dock link -> merged!
      {
        id: 'custom-dock-linear',
        type: 'link',
        name: 'Linear',
        url: 'https://linear.app',
      },
    ];

    const merged = buildMergedDesktopConfig(local, remote, presetDockSample);
    assert.equal(merged.dock.length, 2);
    assert.equal(merged.dock[0].id, 'remote-dock-settings');
    assert.equal(merged.dock[1].name, 'Linear');
    assert.equal(merged.dock[1].url, 'https://linear.app');
  });

  it('preserves non-empty local todos and notes (with synced note color) when remote lists are empty', () => {
    const remote = makeMinimalConfig();
    const local = makeMinimalConfig();
    local.widgetData.todos = [
      {
        id: 'todo-1',
        text: '完成 P2 单元测试',
        done: false,
        priority: 'high',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ];
    local.widgetData.notes = [
      {
        id: 'note-1',
        title: '灵感记录',
        content: '便签颜色随云端同步',
        color: 'sky',
        updatedAt: '2026-12-08T00:00:00.000Z',
      },
    ];

    const mergedWhenRemoteEmpty = buildMergedDesktopConfig(local, remote);
    assert.equal(mergedWhenRemoteEmpty.widgetData.todos.length, 1);
    assert.equal(mergedWhenRemoteEmpty.widgetData.todos[0].text, '完成 P2 单元测试');
    assert.equal(mergedWhenRemoteEmpty.widgetData.notes.length, 1);
    assert.equal(mergedWhenRemoteEmpty.widgetData.notes[0].color, 'sky');

    // When remote already has non-empty notes, remote takes precedence
    const remoteWithNotes = makeMinimalConfig();
    remoteWithNotes.widgetData.notes = [
      {
        id: 'remote-note',
        title: '云端便签',
        content: '已有云端记录',
        color: 'emerald',
        updatedAt: '2026-12-08T01:00:00.000Z',
      },
    ];
    const mergedWhenRemoteNonEmpty = buildMergedDesktopConfig(local, remoteWithNotes);
    assert.equal(mergedWhenRemoteNonEmpty.widgetData.notes.length, 1);
    assert.equal(mergedWhenRemoteNonEmpty.widgetData.notes[0].id, 'remote-note');
    assert.equal(mergedWhenRemoteNonEmpty.widgetData.notes[0].color, 'emerald');
  });

  it('shares deterministic fallback icon colors across web and extension', () => {
    assert.equal(ICON_FALLBACK_COLORS.length, 10);
    assert.equal(pickFallbackColor(''), ICON_FALLBACK_COLORS[0]);
    const color = pickFallbackColor('GitHubhttps://github.com');
    assert.ok(ICON_FALLBACK_COLORS.includes(color));
    assert.equal(pickFallbackColor('GitHubhttps://github.com'), color);
  });
});
