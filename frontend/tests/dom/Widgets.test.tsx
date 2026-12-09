import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountdownWidget } from '@/components/widgets/CountdownWidget';
import { NotesWidget } from '@/components/widgets/NotesWidget';
import { TodoWidget } from '@/components/widgets/TodoWidget';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import {
  GUEST_CONFIG_STORAGE_KEY,
  flushLocalPersistence,
  useDesktopStore,
} from '@/store/useDesktopStore';
import type { DesktopConfig, DesktopItem } from '@/types';

function createTodoItem(size: DesktopItem['size']): DesktopItem {
  return {
    id: `widget-todo-${size}`,
    type: 'widget',
    widgetType: 'todo',
    name: '待办清单',
    size,
    config: { title: '工作待办' },
  };
}

function createNotesItem(size: DesktopItem['size']): DesktopItem {
  return {
    id: `widget-notes-${size}`,
    type: 'widget',
    widgetType: 'notes',
    name: '便签',
    size,
    config: { defaultTheme: 'amber' },
  };
}

function readPersistedGuestConfig(): DesktopConfig | null {
  const raw = window.localStorage.getItem(GUEST_CONFIG_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as DesktopConfig) : null;
}

describe('TodoWidget & NotesWidget real DOM interactions and persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
    const defaults = createDefaultDesktopConfig();
    const notesWidget = createNotesItem('2x2');
    const todoWidget = createTodoItem('4x2');

    useDesktopStore.setState({
      pages: [
        {
          id: 'test-page-1',
          name: '主桌面',
          items: [todoWidget, notesWidget],
        },
      ],
      currentPage: 0,
      settings: defaults.settings,
      widgetData: {
        ...defaults.widgetData,
        todos: [],
        notes: [
          {
            id: 'note-initial',
            title: '初始便签',
            content: '初始内容',
            theme: 'amber',
            color: 'amber',
            updatedAt: '2026-04-01T08:00:00.000Z',
          },
        ],
      },
      boundUserId: null,
      cloudSyncEnabled: false,
      isPreviewMode: false,
    });
  });

  afterEach(() => {
    flushLocalPersistence();
    window.localStorage.clear();
  });

  it('TodoWidget (4x2): adds, toggles completion, filters, deletes todos and persists to localStorage', async () => {
    const user = userEvent.setup();
    const item = createTodoItem('4x2');

    render(<TodoWidget item={item} width={360} height={180} />);

    expect(screen.getByText('暂无待办事项')).toBeTruthy();

    // Toggle priority from '中' -> '高'
    const priorityBtn = screen.getByRole('button', { name: '中' });
    await user.click(priorityBtn);
    expect(screen.getByRole('button', { name: '高' })).toBeTruthy();

    // Add first todo via typing and clicking submit
    const input = screen.getByPlaceholderText('添加待办...') as HTMLInputElement;
    await user.type(input, '补齐前端 DOM 测试');
    await user.click(screen.getByRole('button', { name: '添加待办' }));

    expect(input.value).toBe('');
    expect(screen.getByText('补齐前端 DOM 测试')).toBeTruthy();
    expect(screen.getByText('0/1')).toBeTruthy();

    // Add second todo via Enter key
    await user.type(input, '检查 lint 门禁{Enter}');
    expect(screen.getByText('检查 lint 门禁')).toBeTruthy();
    expect(screen.getByText('0/2')).toBeTruthy();

    // Verify store & localStorage persistence
    const storedTodos = useDesktopStore.getState().widgetData.todos;
    expect(storedTodos).toHaveLength(2);
    expect(storedTodos[1]?.text).toBe('补齐前端 DOM 测试');
    expect(storedTodos[1]?.priority).toBe('high');

    flushLocalPersistence();
    const persistedAfterAdd = readPersistedGuestConfig();
    expect(persistedAfterAdd?.widgetData.todos.map((t) => t.text)).toEqual([
      '检查 lint 门禁',
      '补齐前端 DOM 测试',
    ]);

    // Toggle completion on first rendered item ('检查 lint 门禁')
    const markDoneButtons = screen.getAllByRole('button', { name: '标记完成' });
    await user.click(markDoneButtons[0]);

    expect(screen.getByText('1/2')).toBeTruthy();
    expect(useDesktopStore.getState().widgetData.todos[0]?.done).toBe(true);

    flushLocalPersistence();
    expect(readPersistedGuestConfig()?.widgetData.todos[0]?.done).toBe(true);

    // Filter tabs: '已完成' shows only completed item, '待办' shows only active item
    await user.click(screen.getByRole('button', { name: '已完成' }));
    expect(screen.getByText('检查 lint 门禁')).toBeTruthy();
    expect(screen.queryByText('补齐前端 DOM 测试')).toBeNull();

    await user.click(screen.getByRole('button', { name: '待办' }));
    expect(screen.getByText('补齐前端 DOM 测试')).toBeTruthy();
    expect(screen.queryByText('检查 lint 门禁')).toBeNull();

    // Delete active item and verify removal from DOM and store
    await user.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.queryByText('补齐前端 DOM 测试')).toBeNull();
    expect(useDesktopStore.getState().widgetData.todos).toHaveLength(1);
  });

  it('TodoWidget (1x1): opens ActionPopover on click and allows adding a todo inside popover', async () => {
    const user = userEvent.setup();
    const item = createTodoItem('1x1');

    render(<TodoWidget item={item} width={80} height={80} />);

    // Open popover by clicking compact 1x1 card
    await user.click(screen.getByRole('button', { name: /已完成/ }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    const popoverInput = screen.getByPlaceholderText('添加新的待办事项，回车确认...');
    await user.type(popoverInput, '浮层新增任务{Enter}');

    expect(screen.getByText('浮层新增任务')).toBeTruthy();
    expect(useDesktopStore.getState().widgetData.todos[0]?.text).toBe('浮层新增任务');

    // Close popover via Escape
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('NotesWidget (2x2): creates, edits title/content with debounced+blur persistence, switches notes, pins, and deletes', async () => {
    const user = userEvent.setup();
    const item = createNotesItem('2x2');

    render(<NotesWidget item={item} width={180} height={180} />);

    const titleInput = screen.getByPlaceholderText('标题...') as HTMLInputElement;
    const contentArea = screen.getByPlaceholderText('写点什么...') as HTMLTextAreaElement;

    expect(titleInput.value).toBe('初始便签');
    expect(contentArea.value).toBe('初始内容');

    // Edit title & content and blur to flush immediately into Zustand store
    await user.clear(titleInput);
    await user.type(titleInput, '架构评审记录');
    await user.clear(contentArea);
    await user.type(contentArea, '1. 补齐 Vitest + RTL 真实 DOM 交互测试');
    await user.tab();

    await waitFor(() => {
      const updated = useDesktopStore
        .getState()
        .widgetData.notes.find((n) => n.id === 'note-initial');
      expect(updated?.title).toBe('架构评审记录');
      expect(updated?.content).toBe('1. 补齐 Vitest + RTL 真实 DOM 交互测试');
    });

    // Verify persistence to localStorage
    flushLocalPersistence();
    const persisted = readPersistedGuestConfig();
    const persistedNote = persisted?.widgetData.notes.find((n) => n.id === 'note-initial');
    expect(persistedNote?.title).toBe('架构评审记录');
    expect(persistedNote?.content).toBe('1. 补齐 Vitest + RTL 真实 DOM 交互测试');

    // Create a second note via '+' button
    await user.click(screen.getByRole('button', { name: '新建便签' }));
    expect(useDesktopStore.getState().widgetData.notes).toHaveLength(2);
    expect(screen.getByText(/便签 1\/2/)).toBeTruthy();

    // Edit newly created note and switch to previous note without losing draft
    const newTitleInput = screen.getByPlaceholderText('标题...') as HTMLInputElement;
    const newContentArea = screen.getByPlaceholderText('写点什么...') as HTMLTextAreaElement;
    await user.clear(newTitleInput);
    await user.type(newTitleInput, '第二条灵感');
    await user.type(newContentArea, '切换便签时自动落盘');

    await user.click(screen.getByRole('button', { name: '下一条便签' }));

    // Switching flushed the second note and displayed the first note
    await waitFor(() => {
      const notes = useDesktopStore.getState().widgetData.notes;
      expect(
        notes.some((n) => n.title === '第二条灵感' && n.content === '切换便签时自动落盘'),
      ).toBe(true);
      expect((screen.getByPlaceholderText('标题...') as HTMLInputElement).value).toBe(
        '架构评审记录',
      );
    });

    // Pin active note to this widget card
    await user.click(screen.getByRole('button', { name: '置顶固定到此卡片' }));
    const updatedWidgetItem = useDesktopStore
      .getState()
      .pages[0]?.items.find((it) => it.id === item.id);
    expect(updatedWidgetItem?.config?.pinnedNoteId).toBe('note-initial');

    // Delete active note and verify store shrinks back to 1 note
    await user.click(screen.getByRole('button', { name: '删除便签' }));
    expect(useDesktopStore.getState().widgetData.notes).toHaveLength(1);
    expect((screen.getByPlaceholderText('标题...') as HTMLInputElement).value).toBe('第二条灵感');
  });

  it('CountdownWidget allows clearing title to "" while editing and falls back to default title on card and blur', async () => {
    const user = userEvent.setup();
    const countdownId = 'widget-countdown-edit';
    useDesktopStore.setState({
      pages: [
        {
          id: 'test-page-countdown',
          name: '主桌面',
          items: [
            {
              id: countdownId,
              type: 'widget',
              widgetType: 'countdown',
              name: '倒数日',
              size: '2x2',
              config: { title: '考研冲刺', targetDate: '2027-01-01' },
            },
          ],
        },
      ],
    });

    const ConnectedCountdown = () => {
      const liveItem = useDesktopStore((s) =>
        s.pages[0]?.items.find((it) => it.id === countdownId),
      );
      if (!liveItem) return null;
      return <CountdownWidget item={liveItem} width={180} height={180} />;
    };

    render(<ConnectedCountdown />);

    await user.click(screen.getByRole('button', { name: /考研冲刺/ }));
    const titleInput = screen.getByPlaceholderText(
      '例如：考研 / 发版日 / 恋爱纪念日 / 妈妈生日',
    ) as HTMLInputElement;
    expect(titleInput.value).toBe('考研冲刺');

    // User can clear title completely to "" without it snapping back mid-edit
    await user.clear(titleInput);
    expect(titleInput.value).toBe('');
    // Card & preview safely fall back to default title while input stays empty
    expect(screen.getAllByText('新年倒计时').length).toBeGreaterThanOrEqual(1);

    // Blurring empty title falls back and saves default title
    fireEvent.blur(titleInput);
    await waitFor(() => {
      expect(titleInput.value).toBe('新年倒计时');
    });

    // Clearing again and typing a custom title works smoothly
    await user.clear(titleInput);
    await user.type(titleInput, '产品发版日');
    expect(titleInput.value).toBe('产品发版日');
    expect(
      useDesktopStore.getState().pages[0]?.items.find((it) => it.id === countdownId)?.config?.title,
    ).toBe('产品发版日');
  });
});
