import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { create } from 'zustand';
import { createDefaultDesktopConfig } from '../src/data/defaultPresets.ts';
import {
  mergeWithDefaults,
  sanitizeDesktopConfigNumbers,
} from '../src/store/desktop/configSanitizer.ts';
import { createDockAndSearchSlice } from '../src/store/desktop/slices/dockAndSearchSlice.ts';
import { createItemsAndFoldersSlice } from '../src/store/desktop/slices/itemsAndFoldersSlice.ts';
import { createPagesSlice } from '../src/store/desktop/slices/pagesSlice.ts';
import { createSettingsSlice } from '../src/store/desktop/slices/settingsSlice.ts';
import { createSyncAndPreviewSlice } from '../src/store/desktop/slices/syncAndPreviewSlice.ts';
import type { DesktopRuntimeRefs, DesktopStoreState } from '../src/store/desktop/slices/types.ts';
import { MAX_UNDO_STACK_SIZE } from '../src/store/desktop/slices/undoSlice.ts';
import { createWidgetsSlice } from '../src/store/desktop/slices/widgetsSlice.ts';
import type { DesktopConfig, DesktopItem, SearchEngine } from '../src/types/index.ts';
import { computeDesktopConfigDiff } from '../src/utils/configDiff.ts';
import {
  isOmniCommandQuery,
  resolveOmniCommands,
  resolveSearchBang,
} from '../src/utils/omniCommands.ts';
import { evaluateSafeMathOrUnit } from '../src/utils/safeMathEval.ts';

function createIsolatedDesktopStore(initialConfig?: DesktopConfig) {
  const notifications: Array<{ kind: 'info' | 'success'; message: string; hasAction?: boolean }> =
    [];
  const refs: DesktopRuntimeRefs = {
    stashedAuthenticatedRemote: null,
    stashedCloudSyncIntent: false,
    lastDeletedSnapshot: null,
    notifyInfo: (message, options) => {
      notifications.push({ kind: 'info', message, hasAction: Boolean(options?.action) });
    },
    notifySuccess: (message) => {
      notifications.push({ kind: 'success', message });
    },
  };
  const boot = {
    boundUserId: null,
    config: initialConfig ?? createDefaultDesktopConfig(),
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
  return { store, notifications };
}

describe('1. safeMathEval — CSP-safe arithmetic & unit conversions', () => {
  it('evaluates arithmetic expressions with proper precedence, parentheses, unary minus, power, and fullwidth operators', () => {
    assert.equal(evaluateSafeMathOrUnit('(128+64)*2.5')?.formatted, '480');
    assert.equal(evaluateSafeMathOrUnit('2 + 3 * 4')?.formatted, '14');
    assert.equal(evaluateSafeMathOrUnit('2 ^ 10')?.formatted, '1024');
    assert.equal(evaluateSafeMathOrUnit('-15 + 30 / 2')?.formatted, '0');
    assert.equal(evaluateSafeMathOrUnit('0.1 + 0.2')?.formatted, '0.3');
    assert.equal(evaluateSafeMathOrUnit('（100＋50）÷3')?.formatted, '50');
    assert.equal(evaluateSafeMathOrUnit('17 % 5')?.formatted, '2');
  });

  it('rejects plain numbers, division by zero, unsafe/malformed text, and currency units', () => {
    assert.equal(evaluateSafeMathOrUnit('2026'), null);
    assert.equal(evaluateSafeMathOrUnit('-42'), null);
    assert.equal(evaluateSafeMathOrUnit('3.14159'), null);
    assert.equal(evaluateSafeMathOrUnit('10 / 0'), null);
    assert.equal(evaluateSafeMathOrUnit('10 % 0'), null);
    assert.equal(evaluateSafeMathOrUnit('alert(1)'), null);
    assert.equal(evaluateSafeMathOrUnit('100usd'), null);
    assert.equal(evaluateSafeMathOrUnit('100usd to cny'), null);
    assert.equal(evaluateSafeMathOrUnit('2^2000'), null);
  });

  it('converts CSS, length, temperature, storage, mass, and time units accurately', () => {
    assert.equal(evaluateSafeMathOrUnit('100px to rem')?.formatted, '6.25 rem');
    assert.equal(evaluateSafeMathOrUnit('2gb to mb')?.formatted, '2048 MB');
    assert.equal(evaluateSafeMathOrUnit('0c to f')?.formatted, '32 °F');
    assert.equal(evaluateSafeMathOrUnit('32f to c')?.formatted, '0 °C');
    assert.equal(evaluateSafeMathOrUnit('10km to m')?.formatted, '10000 m');
    const kmToMi = evaluateSafeMathOrUnit('10km to mi');
    assert.ok(kmToMi && Math.abs(kmToMi.value - 6.21371) < 0.001);
    assert.equal(evaluateSafeMathOrUnit('2h to min')?.formatted, '120 min');
  });
});

describe('2. omniCommands & Bang search engine routing', () => {
  it('recognizes > and 》 prefixes and resolves quick todo/note, theme, modal, and page commands', () => {
    assert.equal(isOmniCommandQuery('>dark'), true);
    assert.equal(isOmniCommandQuery('》设置'), true);
    assert.equal(isOmniCommandQuery('normal query'), false);

    const pages = [
      { id: 'p1', name: '首页', items: [] },
      { id: 'p2', name: '设计灵感', items: [] },
    ];

    const todoCmds = resolveOmniCommands('>todo 买牛奶', pages);
    assert.equal(todoCmds[0]?.action.type, 'addTodo');
    assert.equal(todoCmds[0]?.action.type === 'addTodo' ? todoCmds[0].action.text : '', '买牛奶');

    const noteCmds = resolveOmniCommands('》note 架构会议纪要', pages);
    assert.equal(noteCmds[0]?.action.type, 'addNote');
    assert.equal(
      noteCmds[0]?.action.type === 'addNote' ? noteCmds[0].action.text : '',
      '架构会议纪要',
    );

    const darkCmds = resolveOmniCommands('>深色', pages);
    assert.ok(darkCmds.some((c) => c.action.type === 'setTheme' && c.action.theme === 'dark'));

    const pageCmds = resolveOmniCommands('>设计灵感', pages);
    assert.ok(pageCmds.some((c) => c.action.type === 'jumpPage' && c.action.pageIndex === 1));
  });

  it('resolves built-in Bang prefixes and prioritizes custom engine.bang', () => {
    const engines: SearchEngine[] = [
      { id: 'baidu', name: '百度', url: 'https://www.baidu.com/s?wd={query}', enabled: true },
      {
        id: 'google',
        name: 'Google',
        url: 'https://www.google.com/search?q={query}',
        enabled: true,
      },
      {
        id: 'github',
        name: 'GitHub',
        url: 'https://github.com/search?q={query}',
        enabled: true,
        bang: 'code',
      },
      {
        id: 'npm',
        name: 'NPM',
        url: 'https://www.npmjs.com/search?q={query}',
        enabled: true,
        bang: 'g',
      },
    ];

    // Custom bang `g` on NPM overrides built-in default `g` -> Google
    const customOverride = resolveSearchBang('g zustand', engines);
    assert.equal(customOverride?.engine.id, 'npm');
    assert.equal(customOverride?.restQuery, 'zustand');

    // Custom bang `code` matches GitHub
    const ghMatch = resolveSearchBang('code webdesk', engines);
    assert.equal(ghMatch?.engine.id, 'github');
    assert.equal(ghMatch?.restQuery, 'webdesk');

    // Default bang `b` matches Baidu
    const baiduMatch = resolveSearchBang('b 今天天气', engines);
    assert.equal(baiduMatch?.engine.id, 'baidu');
    assert.equal(baiduMatch?.restQuery, '今天天气');

    // Unknown prefix returns null
    assert.equal(resolveSearchBang('hello world', engines), null);
  });
});

describe('3. configDiff — structural desktop config diff summary', () => {
  it('detects added/removed pages, links, widgets, dock delta, settings changes, and todos/notes delta', () => {
    const base = createDefaultDesktopConfig();
    const target: DesktopConfig = structuredClone(base);

    assert.equal(computeDesktopConfigDiff(base, target).hasChanges, false);

    target.pages.push({
      id: 'page-work',
      name: '研发工作台',
      items: [
        {
          id: 'lnk-rust',
          type: 'link',
          name: 'Rust Lang',
          size: '1x1',
          url: 'https://www.rust-lang.org',
        },
        {
          id: 'wdg-rss',
          type: 'widget',
          widgetType: 'hotlist',
          name: 'RSS 订阅',
          size: '2x2',
        },
      ],
    });
    target.settings.layout.theme = base.settings.layout.theme === 'dark' ? 'light' : 'dark';
    target.settings.wallpaper.value = '#0f172a';
    target.widgetData.todos.push({
      id: 't-new',
      text: '发布 v2.1.0',
      done: false,
      createdAt: new Date().toISOString(),
    });
    target.widgetData.notes = [];
    target.dock.pop();

    const diff = computeDesktopConfigDiff(base, target);
    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.addedPages, ['研发工作台']);
    assert.ok(diff.addedLinks.includes('Rust Lang'));
    assert.ok(diff.addedWidgets.includes('RSS 订阅'));
    assert.equal(diff.dockDelta, -1);
    assert.ok(diff.settingsChanged.includes('主题外观'));
    assert.ok(diff.settingsChanged.includes('壁纸设置'));
    assert.equal(diff.todosDelta, 1);
    assert.equal(diff.notesDelta, -base.widgetData.notes.length);
  });
});

describe('4. Global undoStack, destructive action protection & desktop organization actions', () => {
  it('records undo snapshots up to MAX_UNDO_STACK_SIZE and restores deletePage, removeItem, dissolveFolder, removeDockItem, deleteTodo, deleteNote, batchRemoveItems', () => {
    const { store, notifications } = createIsolatedDesktopStore();

    // 1. deletePage undo
    const page2Idx = store.getState().addPage('临时页');
    const page2Id = store.getState().pages[page2Idx].id;
    store
      .getState()
      .addItemToDesktop(
        { type: 'link', name: 'MDN', size: '1x1', url: 'https://developer.mozilla.org' },
        page2Idx,
      );
    store.getState().deletePage(page2Idx, 'delete');
    assert.equal(
      store.getState().pages.some((p) => p.id === page2Id),
      false,
    );
    assert.equal(store.getState().canUndo, true);
    assert.ok(notifications.at(-1)?.hasAction);
    const undonePage = store.getState().undoLastAction();
    assert.ok(undonePage?.includes('临时页'));
    assert.equal(
      store.getState().pages.some((p) => p.id === page2Id),
      true,
    );

    // 2. dissolveFolder undo
    const folder = store.getState().addItemToDesktop({
      type: 'folder',
      name: '开发夹',
      size: '1x1',
      children: [
        { id: 'c1', type: 'link', name: 'GitHub', size: '1x1', url: 'https://github.com' },
      ],
    });
    store.getState().dissolveFolder(folder.id);
    assert.equal(
      store.getState().pages[store.getState().currentPage].items.some((i) => i.id === folder.id),
      false,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().pages[store.getState().currentPage].items.some((i) => i.id === folder.id),
      true,
    );

    // 3. removeDockItem undo
    const firstDock = store.getState().dock[0];
    assert.ok(firstDock);
    store.getState().removeDockItem(firstDock.id);
    assert.equal(
      store.getState().dock.some((d) => d.id === firstDock.id),
      false,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().dock.some((d) => d.id === firstDock.id),
      true,
    );

    // 4. deleteTodo & deleteNote undo + dueDate + clearCompletedTodos
    store.getState().addTodo('提交 PR', 'high', '2026-12-31');
    const addedTodo = store.getState().widgetData.todos[0];
    assert.equal(addedTodo.dueDate, '2026-12-31');
    store.getState().deleteTodo(addedTodo.id);
    assert.equal(
      store.getState().widgetData.todos.some((t) => t.id === addedTodo.id),
      false,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().widgetData.todos.some((t) => t.id === addedTodo.id),
      true,
    );

    store.getState().toggleTodo(addedTodo.id);
    store.getState().clearCompletedTodos();
    assert.equal(
      store.getState().widgetData.todos.some((t) => t.done),
      false,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().widgetData.todos.some((t) => t.id === addedTodo.id),
      true,
    );

    const addedNote = store.getState().addNote('会议', '内容');
    store.getState().deleteNote(addedNote.id);
    assert.equal(
      store.getState().widgetData.notes.some((n) => n.id === addedNote.id),
      false,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().widgetData.notes.some((n) => n.id === addedNote.id),
      true,
    );

    // 5. Stack size cap (max 10)
    store.getState().clearUndoStack();
    for (let i = 0; i < MAX_UNDO_STACK_SIZE + 4; i += 1) {
      const it = store.getState().addItemToDesktop({
        type: 'link',
        name: `Link ${i}`,
        size: '1x1',
        url: `https://example.com/${i}`,
      });
      store.getState().removeItem(it.id);
    }
    assert.equal(store.getState().undoStack.length, MAX_UNDO_STACK_SIZE);
  });

  it('supports batchMoveItems, batchGroupIntoFolder, batchRemoveItems, sortCurrentPageItems, duplicateItem, reorderPages (with pinned home), and engine edit/reorder', () => {
    const cfg = createDefaultDesktopConfig();
    cfg.pages = [
      {
        id: 'home',
        name: '主页',
        pinned: true,
        items: [
          { id: 'i-z', type: 'link', name: 'Zeta', size: '1x1', url: 'https://zeta.example.com' },
          { id: 'i-a', type: 'link', name: 'Alpha', size: '1x1', url: 'https://alpha.example.com' },
          { id: 'w-1', type: 'widget', widgetType: 'todo', name: '待办', size: '2x2' },
          { id: 'f-1', type: 'folder', name: '工具箱', size: '1x1', children: [] },
        ],
      },
      { id: 'p-2', name: '工作', items: [] },
      { id: 'p-3', name: '娱乐', items: [] },
    ];
    const { store } = createIsolatedDesktopStore(cfg);

    // sortCurrentPageItems by name
    store.getState().sortCurrentPageItems('name');
    const sortedByNameIds = store.getState().pages[0].items.map((i) => i.id);
    assert.ok(sortedByNameIds.indexOf('i-a') < sortedByNameIds.indexOf('i-z'));
    assert.ok(sortedByNameIds.indexOf('w-1') < sortedByNameIds.indexOf('f-1'));

    // sortCurrentPageItems by type (folder -> widget -> link)
    store.getState().sortCurrentPageItems('type');
    assert.deepEqual(
      store.getState().pages[0].items.map((i) => i.type),
      ['folder', 'widget', 'link', 'link'],
    );

    // duplicateItem
    const dup = store.getState().duplicateItem('i-a', 0);
    assert.ok(dup && dup.id !== 'i-a' && dup.name === 'Alpha 副本');

    // batchGroupIntoFolder leaves widget untouched and merges links into a new folder
    const grouped = store.getState().batchGroupIntoFolder(['i-a', 'i-z', 'w-1'], '精选集合');
    assert.ok(grouped && grouped.type === 'folder' && grouped.children?.length === 2);
    assert.ok(store.getState().pages[0].items.some((i) => i.id === 'w-1'));

    // batchMoveItems moves selected items to page 1
    const movedCount = store.getState().batchMoveItems([grouped.id], 1);
    assert.equal(movedCount, 1);
    assert.equal(store.getState().currentPage, 1);
    assert.ok(store.getState().pages[1].items.some((i) => i.id === grouped.id));

    // batchRemoveItems + undo
    const removed = store.getState().batchRemoveItems([grouped.id]);
    assert.equal(removed, 1);
    assert.equal(store.getState().pages[1].items.length, 0);
    store.getState().undoLastAction();
    assert.equal(store.getState().pages[1].items.length, 1);

    // reorderPages respects pinned page 0
    store.getState().reorderPages(0, 2);
    assert.equal(store.getState().pages[0].id, 'home');
    store.getState().reorderPages(2, 1);
    assert.deepEqual(
      store.getState().pages.map((p) => p.id),
      ['home', 'p-3', 'p-2'],
    );

    // reorderSearchEngines & updateSearchEngine
    const firstEngineId = store.getState().searchEngines[0].id;
    const secondEngineId = store.getState().searchEngines[1].id;
    store.getState().reorderSearchEngines(0, 1);
    assert.equal(store.getState().searchEngines[0].id, secondEngineId);
    assert.equal(store.getState().searchEngines[1].id, firstEngineId);
    store.getState().updateSearchEngine(firstEngineId, { bang: 'myb', name: '定制引擎' });
    const updatedEngine = store.getState().searchEngines.find((e) => e.id === firstEngineId);
    assert.equal(updatedEngine?.bang, 'myb');
    assert.equal(updatedEngine?.name, '定制引擎');
  });
});

describe('5. applyImportedConfig (3 modes), configSanitizer v2.1 fields & pending queue extensions', () => {
  it('supports replace, newPage, and themeOnly import modes losslessly', () => {
    const { store } = createIsolatedDesktopStore();
    const initialPageCount = store.getState().pages.length;
    const initialFirstPageId = store.getState().pages[0].id;

    const incoming = createDefaultDesktopConfig();
    incoming.pages = [
      {
        id: 'incoming-p1',
        name: '极客工具',
        items: [
          {
            id: 'inc-item-1',
            type: 'link',
            name: 'Hacker News',
            size: '1x1',
            url: 'https://news.ycombinator.com',
          },
        ],
      },
    ];
    incoming.settings.layout.theme = 'dark';
    incoming.settings.wallpaper = {
      type: 'solid',
      value: '#0b1020',
      blur: 8,
      maskOpacity: 0.35,
      autoRotateBing: false,
      rotateFavorites: true,
    };

    // 1. newPage mode preserves existing pages & clones incoming with fresh IDs
    store.getState().applyImportedConfig(incoming, 'newPage', '分享工作台');
    assert.equal(store.getState().pages.length, initialPageCount + 1);
    assert.equal(store.getState().pages[0].id, initialFirstPageId);
    const addedPage = store.getState().pages[initialPageCount];
    assert.equal(addedPage.name, '分享工作台');
    assert.notEqual(addedPage.items[0].id, 'inc-item-1');

    // 2. themeOnly mode updates theme & wallpaper without altering pages/todos
    const pagesBeforeTheme = store.getState().pages.length;
    store.getState().applyImportedConfig(incoming, 'themeOnly');
    assert.equal(store.getState().pages.length, pagesBeforeTheme);
    assert.equal(store.getState().settings.layout.theme, 'dark');
    assert.equal(store.getState().settings.wallpaper.value, '#0b1020');
    assert.equal(store.getState().settings.wallpaper.rotateFavorites, true);

    // 3. replace mode replaces entire desktop
    store.getState().applyImportedConfig(incoming, 'replace');
    assert.equal(store.getState().pages.length, 1);
    assert.equal(store.getState().pages[0].name, '极客工具');
  });

  it('preserves and sanitizes all v2.1 config fields in configSanitizer', () => {
    const raw = createDefaultDesktopConfig();
    raw.searchEngines[0] = { ...raw.searchEngines[0], bang: '  GH!! ' };
    raw.settings.wallpaper.rotateFavorites = true;
    raw.pages[0].items.push({
      id: 'hot-rss-1',
      type: 'widget',
      widgetType: 'hotlist',
      name: 'RSS',
      size: '2x2',
      description: '  我的订阅  ',
      config: {
        rssUrl: 'https://hnrss.org/frontpage',
        rssTitle: 'HN Frontpage',
      },
    } as DesktopItem);
    raw.widgetData.todos = [
      { id: 't1', text: '带截止日期', done: false, dueDate: '2026-12-25', createdAt: '2026-01-01' },
      {
        id: 't2',
        text: '非法日期被清理',
        done: false,
        dueDate: 'invalid',
        createdAt: '2026-01-01',
      },
    ];
    raw.widgetData.pomodoro = {
      ...raw.widgetData.pomodoro,
      boundTodoId: 't1',
      autoStartNext: true,
      notifyDesktop: true,
    };
    raw.widgetData.extensionProfiles = [
      { id: 'dev', name: '开发模式', enabledIds: ['ext-1'], disabledIds: ['ext-2'] },
    ];

    const merged = mergeWithDefaults(raw);
    const sanitized = sanitizeDesktopConfigNumbers(merged);

    assert.equal(sanitized.searchEngines[0].bang, 'gh');
    assert.equal(sanitized.settings.wallpaper.rotateFavorites, true);
    assert.equal(sanitized.widgetData.todos[0].dueDate, '2026-12-25');
    assert.equal(sanitized.widgetData.todos[1].dueDate, undefined);
    assert.equal(sanitized.widgetData.pomodoro.boundTodoId, 't1');
    assert.equal(sanitized.widgetData.pomodoro.autoStartNext, true);
    assert.equal(sanitized.widgetData.pomodoro.notifyDesktop, true);
    assert.equal(sanitized.widgetData.extensionProfiles?.[0]?.name, '开发模式');
    const rssWidget = sanitized.pages[0].items.find((i) => i.id === 'hot-rss-1');
    assert.equal(rssWidget?.description, '我的订阅');
    assert.equal(rssWidget?.config?.rssUrl, 'https://hnrss.org/frontpage');
    assert.equal(rssWidget?.config?.rssTitle, 'HN Frontpage');
  });

  it('handles extension pending queue note, todo, and folder_batch items', () => {
    const { store } = createIsolatedDesktopStore();
    store
      .getState()
      .setExtensionProfiles([
        { id: 'focus', name: '专注模式', enabledIds: ['a'], disabledIds: ['b'] },
      ]);
    assert.equal(store.getState().widgetData.extensionProfiles?.length, 1);

    const okNote = store.getState().applyPendingExtensionBookmark({
      id: 'ext-note-1',
      title: '网页摘录',
      url: 'https://example.com/article',
      content: '这是一段选中的精彩段落',
      targetType: 'note',
      createdAt: Date.now(),
    });
    assert.equal(okNote, true);
    assert.ok(store.getState().widgetData.notes[0]?.content.includes('这是一段选中的精彩段落'));

    const okTodo = store.getState().applyPendingExtensionBookmark({
      id: 'ext-todo-1',
      title: '剪藏待办',
      url: 'https://example.com',
      content: '阅读 WebDesk 2.1 文档',
      targetType: 'todo',
      createdAt: Date.now(),
    });
    assert.equal(okTodo, true);
    assert.equal(store.getState().widgetData.todos[0]?.text, '阅读 WebDesk 2.1 文档');

    const okBatch = store.getState().applyPendingExtensionBookmark({
      id: 'ext-batch-1',
      title: '今日调研标签页',
      url: '',
      targetType: 'folder_batch',
      batchItems: [
        { title: 'Vite', url: 'https://vite.dev' },
        { title: 'React', url: 'https://react.dev' },
        { title: 'Bad Scheme', url: 'javascript:alert(1)' },
      ],
      createdAt: Date.now(),
    });
    assert.equal(okBatch, true);
    const createdFolder = store
      .getState()
      .pages[store.getState().currentPage].items.find(
        (i) => i.type === 'folder' && i.name === '今日调研标签页',
      );
    assert.ok(createdFolder && createdFolder.children?.length === 2);

    // Append folder_batch directly into an existing folder via targetFolderId
    const okBatchAppend = store.getState().applyPendingExtensionBookmark({
      id: 'ext-batch-append-1',
      title: '今日调研标签页',
      url: '',
      targetType: 'folder_batch',
      targetFolderId: createdFolder.id,
      batchItems: [{ title: 'TypeScript', url: 'https://www.typescriptlang.org' }],
      createdAt: Date.now(),
    });
    assert.equal(okBatchAppend, true);
    const updatedFolder = store
      .getState()
      .pages[store.getState().currentPage].items.find((i) => i.id === createdFolder.id);
    assert.equal(updatedFolder?.children?.length, 3);

    // Inline newFolderName creates a brand-new folder containing the bookmarked link
    const okInlineNewFolder = store.getState().applyPendingExtensionBookmark({
      id: 'ext-new-folder-1',
      title: 'MDN',
      url: 'https://developer.mozilla.org',
      targetType: 'folder',
      targetPageId: store.getState().pages[0].id,
      newFolderName: '前端资料',
      createdAt: Date.now(),
    });
    assert.equal(okInlineNewFolder, true);
    const inlineCreated = store
      .getState()
      .pages[0].items.find((i) => i.type === 'folder' && i.name === '前端资料');
    assert.ok(inlineCreated && inlineCreated.children?.length === 1);
    assert.equal(inlineCreated.children[0]?.url, 'https://developer.mozilla.org');
  });

  it('supports moveItemToFolder, moveItemToNewFolder, batchMoveItemsToFolder, existing-folder preservation in batchGroupIntoFolder, and undo for all folder merges/moves', () => {
    const cfg = createDefaultDesktopConfig();
    cfg.pages = [
      {
        id: 'home',
        name: '主页',
        items: [
          { id: 'l-1', type: 'link', name: 'GitHub', size: '1x1', url: 'https://github.com' },
          { id: 'l-2', type: 'link', name: 'MDN', size: '1x1', url: 'https://mdn.dev' },
          {
            id: 'f-work',
            type: 'folder',
            name: '工作空间',
            size: '2x2',
            shell: { glass: false, opacity: 0.85 },
            children: [
              { id: 'c-1', type: 'link', name: 'Linear', size: '1x1', url: 'https://linear.app' },
            ],
          },
        ],
      },
      {
        id: 'p-2',
        name: '归档',
        items: [{ id: 'f-archive', type: 'folder', name: '归档夹', size: '1x1', children: [] }],
      },
    ];
    cfg.dock = [{ id: 'd-mail', type: 'link', name: 'Mail', url: 'https://mail.example.com' }];
    const { store } = createIsolatedDesktopStore(cfg);

    // 1. Move desktop link into cross-page folder + undo
    assert.equal(store.getState().moveItemToFolder('l-1', 'f-archive'), true);
    assert.equal(
      store.getState().pages[0].items.some((i) => i.id === 'l-1'),
      false,
    );
    assert.equal(
      store.getState().pages[1].items.find((i) => i.id === 'f-archive')?.children?.length,
      1,
    );
    assert.ok(store.getState().canUndo);
    store.getState().undoLastAction();
    assert.equal(
      store.getState().pages[0].items.some((i) => i.id === 'l-1'),
      true,
    );

    // 2. Move Dock item directly into desktop folder + undo
    assert.equal(store.getState().moveItemToFolder('d-mail', 'f-work', { fromDock: true }), true);
    assert.equal(store.getState().dock.length, 0);
    assert.equal(
      store.getState().pages[0].items.find((i) => i.id === 'f-work')?.children?.length,
      2,
    );
    store.getState().undoLastAction();
    assert.equal(store.getState().dock.length, 1);

    // 3. Move child from one folder to another (source folder auto-destroys when emptied)
    assert.equal(store.getState().moveItemToFolder('c-1', 'f-archive'), true);
    assert.equal(
      store.getState().pages[0].items.some((i) => i.id === 'f-work'),
      false,
    );
    assert.equal(
      store
        .getState()
        .pages[1].items.find((i) => i.id === 'f-archive')
        ?.children?.some((c) => c.id === 'c-1'),
      true,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().pages[0].items.some((i) => i.id === 'f-work'),
      true,
    );

    // 4. moveItemToNewFolder replaces top-level item in-place with new folder
    const created = store.getState().moveItemToNewFolder('l-2', '常用文档', 0);
    assert.ok(created && created.name === '常用文档' && created.children?.length === 1);
    assert.equal(store.getState().pages[0].items[1]?.id, created.id);
    store.getState().undoLastAction();
    assert.equal(store.getState().pages[0].items[1]?.id, 'l-2');

    // 5. batchGroupIntoFolder with an existing folder preserves its id, name, size, and shell
    const preserved = store.getState().batchGroupIntoFolder(['f-work', 'l-1', 'l-2']);
    assert.ok(preserved);
    assert.equal(preserved.id, 'f-work');
    assert.equal(preserved.name, '工作空间');
    assert.equal(preserved.size, '2x2');
    assert.deepEqual(preserved.shell, { glass: false, opacity: 0.85 });
    assert.equal(preserved.children?.length, 3);
    store.getState().undoLastAction();

    // 6. batchMoveItemsToFolder moves selected items into target folder with undo
    const movedCount = store.getState().batchMoveItemsToFolder(['l-1', 'l-2'], 'f-archive');
    assert.equal(movedCount, 2);
    assert.equal(
      store.getState().pages[1].items.find((i) => i.id === 'f-archive')?.children?.length,
      2,
    );
    store.getState().undoLastAction();
    assert.equal(store.getState().pages[0].items.length, 3);

    // 7. mergeItemsIntoFolder records undo snapshot
    store.getState().mergeItemsIntoFolder(0, 'l-1', 'f-work');
    assert.equal(
      store.getState().pages[0].items.find((i) => i.id === 'f-work')?.children?.length,
      2,
    );
    store.getState().undoLastAction();
    assert.equal(
      store.getState().pages[0].items.find((i) => i.id === 'f-work')?.children?.length,
      1,
    );
  });
});
