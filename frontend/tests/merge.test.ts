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

  it('losslessly merges top-level widgets (respecting allowMultiple + config/id dedup) and system/tool actions', () => {
    const remote = makeMinimalConfig();
    remote.pages[0].items = [
      {
        id: 'remote-weather-bj',
        type: 'widget',
        widgetType: 'weather',
        name: '北京天气',
        size: '2x2',
        config: { city: '北京', showForecast: true },
      },
      {
        id: 'remote-todo',
        type: 'widget',
        widgetType: 'todo',
        name: '待办清单',
        size: '2x2',
        config: { title: '待办清单' },
      },
      {
        id: 'remote-sys-settings',
        type: 'system',
        name: '设置',
        size: '1x1',
        action: 'settings',
      },
    ];

    const local = makeMinimalConfig();
    local.pages[0].items = [
      // Duplicate weather widget with same config (key order flipped) -> deduplicated
      {
        id: 'local-weather-bj-dup',
        type: 'widget',
        widgetType: 'weather',
        name: '北京天气副本',
        size: '2x2',
        config: { showForecast: true, city: '北京' },
      },
      // Different city weather widget (allowMultiple: true) -> preserved!
      {
        id: 'local-weather-sh',
        type: 'widget',
        widgetType: 'weather',
        name: '上海天气',
        size: '2x2',
        config: { city: '上海', showForecast: true },
      },
      // Duplicate todo widget (allowMultiple: false) -> skipped even with different config
      {
        id: 'local-todo-extra',
        type: 'widget',
        widgetType: 'todo',
        name: '工作待办',
        size: '2x2',
        config: { title: '工作待办' },
      },
      // Unique local pomodoro widget (allowMultiple: false, not present on remote) -> preserved!
      {
        id: 'local-pomo',
        type: 'widget',
        widgetType: 'pomodoro',
        name: '番茄专注',
        size: '2x2',
      },
      // Duplicate system action 'settings' -> skipped
      {
        id: 'local-sys-settings',
        type: 'system',
        name: '系统设置',
        size: '1x1',
        action: 'settings',
      },
      // Unique tool action 'json-tool' -> preserved!
      {
        id: 'local-tool-json',
        type: 'tool',
        name: 'JSON 格式化',
        size: '1x1',
        action: 'json-tool',
      },
    ];

    const merged = buildMergedDesktopConfig(local, remote);
    const items = merged.pages[0].items;

    const weatherWidgets = items.filter((i) => i.type === 'widget' && i.widgetType === 'weather');
    assert.equal(weatherWidgets.length, 2);
    assert.deepEqual(
      weatherWidgets.map((w) => (w.config as { city?: string })?.city),
      ['北京', '上海'],
    );

    const todoWidgets = items.filter((i) => i.type === 'widget' && i.widgetType === 'todo');
    assert.equal(todoWidgets.length, 1);

    const pomoWidgets = items.filter((i) => i.type === 'widget' && i.widgetType === 'pomodoro');
    assert.equal(pomoWidgets.length, 1);

    const actions = items
      .filter((i) => i.type === 'system' || i.type === 'tool')
      .map((i) => i.action);
    assert.deepEqual(actions, ['settings', 'json-tool']);
  });

  it('losslessly unions todos strictly by id (preserving legitimate same-text todos) and merges notes by id keeping newer updatedAt', () => {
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
      {
        id: 'todo-local-same-text',
        text: '  发布   Release  ',
        done: false,
        priority: 'medium',
        createdAt: '2026-12-08T00:10:00.000Z',
      },
      {
        id: 'todo-local-unique',
        text: '本地新增待办',
        done: false,
        priority: 'low',
        createdAt: '2026-12-08T00:20:00.000Z',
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
      {
        id: 'note-shared-newer-local',
        title: '共享便签',
        content: '本地较新版本',
        color: 'amber',
        updatedAt: '2026-12-08T03:00:00.000Z',
      },
      {
        id: 'note-shared-older-local',
        title: '旧版便签',
        content: '本地旧内容不应覆盖云端',
        color: 'rose',
        updatedAt: '2026-12-08T00:30:00.000Z',
      },
    ];

    const mergedWhenRemoteEmpty = buildMergedDesktopConfig(local, remote);
    assert.equal(mergedWhenRemoteEmpty.widgetData.todos.length, 3);
    assert.equal(mergedWhenRemoteEmpty.widgetData.todos[0].text, '完成 P2 单元测试');
    assert.equal(mergedWhenRemoteEmpty.widgetData.notes.length, 3);
    assert.equal(mergedWhenRemoteEmpty.widgetData.notes[0].color, 'sky');

    // When remote already has non-empty todos and notes, merge losslessly instead of dropping local data
    const remoteWithData = makeMinimalConfig();
    remoteWithData.widgetData.todos = [
      {
        id: 'todo-1',
        text: '完成 P2 单元测试（云端状态）',
        done: true,
        priority: 'high',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
      {
        id: 'todo-remote-release',
        text: '发布 release',
        done: false,
        priority: 'high',
        createdAt: '2026-12-08T00:05:00.000Z',
      },
    ];
    remoteWithData.widgetData.notes = [
      {
        id: 'remote-note',
        title: '云端便签',
        content: '已有云端记录',
        color: 'emerald',
        updatedAt: '2026-12-08T01:00:00.000Z',
      },
      {
        id: 'note-shared-newer-local',
        title: '共享便签',
        content: '云端较旧版本',
        color: 'slate',
        updatedAt: '2026-12-08T02:00:00.000Z',
      },
      {
        id: 'note-shared-older-local',
        title: '旧版便签',
        content: '云端较新版本',
        color: 'emerald',
        updatedAt: '2026-12-08T04:00:00.000Z',
      },
    ];

    const merged = buildMergedDesktopConfig(local, remoteWithData);

    // Todos: todo-1 (dedup by id), todo-remote-release kept, todo-local-same-text NOT swallowed despite matching text, todo-local-unique appended
    assert.deepEqual(
      merged.widgetData.todos.map((t) => t.id),
      ['todo-1', 'todo-remote-release', 'todo-local-same-text', 'todo-local-unique'],
    );
    assert.equal(merged.widgetData.todos[0].done, true);

    // Notes: remote-note kept, note-shared-newer-local took newer local, note-shared-older-local kept newer remote, note-1 appended
    assert.deepEqual(
      merged.widgetData.notes.map((n) => n.id),
      ['remote-note', 'note-shared-newer-local', 'note-shared-older-local', 'note-1'],
    );
    assert.equal(merged.widgetData.notes[1].content, '本地较新版本');
    assert.equal(merged.widgetData.notes[2].content, '云端较新版本');
    assert.equal(merged.widgetData.notes[3].color, 'sky');
  });

  it('shares deterministic fallback icon colors across web and extension', () => {
    assert.equal(ICON_FALLBACK_COLORS.length, 10);
    assert.equal(pickFallbackColor(''), ICON_FALLBACK_COLORS[0]);
    const color = pickFallbackColor('GitHubhttps://github.com');
    assert.ok(ICON_FALLBACK_COLORS.includes(color));
    assert.equal(pickFallbackColor('GitHubhttps://github.com'), color);
  });
});
