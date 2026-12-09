import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonFormatterModal } from '@/components/tools/JsonFormatterModal';
import { JSON_TOOL_SESSION_STORAGE_KEY } from '@/components/tools/json-formatter/jsonParser';
import { QrCodeModal } from '@/components/tools/QrCodeModal';
import { CalendarTodoPopover } from '@/components/widgets/CalendarTodoPopover';
import { CountdownWidget } from '@/components/widgets/CountdownWidget';
import { HotListWidget } from '@/components/widgets/HotListWidget';
import { HOT_MEM_CACHE } from '@/components/widgets/hotlist/hotListUtils';
import { clearRssFeedCache } from '@/components/widgets/hotlist/rssCache';
import { NotesWidget } from '@/components/widgets/NotesWidget';
import { SafeMarkdownPreview } from '@/components/widgets/notes/SafeMarkdownPreview';
import { PomodoroWidget } from '@/components/widgets/PomodoroWidget';
import { QuickTranslateWidget } from '@/components/widgets/QuickTranslateWidget';
import { QuotesWidget } from '@/components/widgets/QuotesWidget';
import { TodoWidget } from '@/components/widgets/TodoWidget';
import { WeatherDetailPopover } from '@/components/widgets/weather/WeatherDetailPopover';
import { WorldClockWidget } from '@/components/widgets/WorldClockWidget';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { WIDGET_CONFIG_SCHEMAS } from '@/registry/widgetConfigSchemas';
import { flushLocalPersistence, useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, WeatherResponse } from '@/types';

function resetDesktopStoreForTests(items: DesktopItem[] = []): void {
  window.localStorage.clear();
  window.sessionStorage.clear();
  HOT_MEM_CACHE.clear();
  clearRssFeedCache();
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [
      {
        id: 'v21-test-page',
        name: '主桌面',
        items,
      },
    ],
    currentPage: 0,
    settings: defaults.settings,
    widgetData: {
      ...defaults.widgetData,
      todos: [],
      notes: [],
    },
    boundUserId: null,
    cloudSyncEnabled: false,
    isPreviewMode: false,
  });
}

describe('WebDesk v2.1.0 Widgets & Built-in Tools DOM Tests', () => {
  beforeEach(() => {
    resetDesktopStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    flushLocalPersistence();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('unlocks v2.1.0 schema fields for countdown, hotlist, and pomodoro', () => {
    const countdownKeys = WIDGET_CONFIG_SCHEMAS.countdown.map((f) => f.key);
    expect(countdownKeys).toContain('mode');
    expect(countdownKeys).toContain('isLunar');

    const hotlistKeys = WIDGET_CONFIG_SCHEMAS.hotlist.map((f) => f.key);
    expect(hotlistKeys).toContain('openInIframe');
    expect(hotlistKeys).toContain('rssUrl');
    expect(hotlistKeys).toContain('rssTitle');

    const pomodoroKeys = WIDGET_CONFIG_SCHEMAS.pomodoro.map((f) => f.key);
    expect(pomodoroKeys).toContain('autoStartNext');
    expect(pomodoroKeys).toContain('notifyDesktop');
  });

  it('TodoWidget (2x2): supports inline editing of text/priority/dueDate, due-date badge, filter tabs, and clear completed', async () => {
    const user = userEvent.setup();
    useDesktopStore.setState((state) => ({
      widgetData: {
        ...state.widgetData,
        todos: [
          {
            id: 'todo-1',
            text: '撰写设计稿',
            done: false,
            priority: 'medium',
            dueDate: '2020-01-15',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'todo-2',
            text: '已完成任务',
            done: true,
            priority: 'low',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    }));

    const todoItem: DesktopItem = {
      id: 'w-todo-2x2',
      type: 'widget',
      widgetType: 'todo',
      name: '待办清单',
      size: '2x2',
      config: { title: '今日待办' },
    };

    render(<TodoWidget item={todoItem} width={180} height={180} />);

    // Overdue due-date badge is visible
    expect(screen.getByText(/逾期 01-15/)).toBeTruthy();

    // Filter tabs are available on 2x2 size
    await user.click(screen.getByRole('button', { name: '待办' }));
    expect(screen.getByText('撰写设计稿')).toBeTruthy();
    expect(screen.queryByText('已完成任务')).toBeNull();

    await user.click(screen.getByRole('button', { name: '全部' }));
    expect(screen.getByText('已完成任务')).toBeTruthy();

    // Inline edit first todo: change text, priority, and dueDate
    const editButtons = screen.getAllByRole('button', { name: '编辑待办' });
    await user.click(editButtons[0]);

    const editInput = screen.getByLabelText('编辑待办内容') as HTMLInputElement;
    await user.clear(editInput);
    await user.type(editInput, '完成 v2.1.0 评审');

    await user.click(screen.getByRole('button', { name: /编辑优先级/ }));

    const dueDateInput = screen.getByLabelText('截止日期') as HTMLInputElement;
    fireEvent.change(dueDateInput, { target: { value: '2027-06-01' } });

    await user.click(screen.getByRole('button', { name: '保存待办' }));

    const updated = useDesktopStore.getState().widgetData.todos.find((t) => t.id === 'todo-1');
    expect(updated?.text).toBe('完成 v2.1.0 评审');
    expect(updated?.priority).toBe('high');
    expect(updated?.dueDate).toBe('2027-06-01');
    expect(screen.getByText('06-01')).toBeTruthy();

    // Clear completed todos button removes completed item
    await user.click(screen.getByRole('button', { name: '清除已完成' }));
    expect(useDesktopStore.getState().widgetData.todos).toHaveLength(1);
    expect(screen.queryByText('已完成任务')).toBeNull();
  });

  it('CalendarTodoPopover: shows due-date dot indicators, filters by clicked date, assigns dueDate on add, and toggles back to all', async () => {
    const user = userEvent.setup();
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const targetDateKey = `${yyyy}-${mm}-15`;
    const otherDateKey = `${yyyy}-${mm}-20`;

    useDesktopStore.setState((state) => ({
      widgetData: {
        ...state.widgetData,
        todos: [
          {
            id: 'cal-todo-1',
            text: '15号汇报材料',
            done: false,
            priority: 'high',
            dueDate: targetDateKey,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'cal-todo-2',
            text: '20号上线复盘',
            done: false,
            priority: 'medium',
            dueDate: otherDateKey,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    }));

    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    render(<CalendarTodoPopover open onClose={() => undefined} anchorEl={anchor} />);

    // Dot indicator appears on day cells with matching dueDate
    expect(screen.getByTestId(`calendar-dot-${targetDateKey}`)).toBeTruthy();
    expect(screen.getByTestId(`calendar-dot-${otherDateKey}`)).toBeTruthy();

    // Click the 15th cell to filter todos for that day
    const day15Button = document.querySelector(
      `button[data-calendar-date="${targetDateKey}"]`,
    ) as HTMLButtonElement;
    expect(day15Button).toBeTruthy();
    await user.click(day15Button);

    expect(screen.getByText('15号汇报材料')).toBeTruthy();
    expect(screen.queryByText('20号上线复盘')).toBeNull();

    // Add a todo while date 15 is selected -> automatically assigns dueDate to targetDateKey
    const input = screen.getByPlaceholderText(`添加到 ${targetDateKey}，回车确认...`);
    await user.type(input, '15号准备演示{Enter}');

    const created = useDesktopStore
      .getState()
      .widgetData.todos.find((t) => t.text === '15号准备演示');
    expect(created?.dueDate).toBe(targetDateKey);
    expect(screen.getByText('15号准备演示')).toBeTruthy();

    // Toggle back to "全部待办" shows todos across all dates
    await user.click(screen.getByRole('button', { name: '全部待办' }));
    expect(screen.getByText('20号上线复盘')).toBeTruthy();
    anchor.remove();
  });

  it('CountdownWidget: toggles anniversary mode with elapsed/year copy and applies holiday presets', async () => {
    const user = userEvent.setup();
    const pastYear = new Date().getFullYear() - 2;
    const countdownId = 'w-countdown-v21';

    resetDesktopStoreForTests([
      {
        id: countdownId,
        type: 'widget',
        widgetType: 'countdown',
        name: '倒数日',
        size: '2x2',
        config: {
          title: '入职纪念日',
          targetDate: `${pastYear}-01-01`,
          mode: 'countdown',
        },
      },
    ]);

    const ConnectedCountdown = () => {
      const liveItem = useDesktopStore((s) =>
        s.pages[0]?.items.find((it) => it.id === countdownId),
      );
      if (!liveItem) return null;
      return <CountdownWidget item={liveItem} width={180} height={180} />;
    };

    render(<ConnectedCountdown />);

    await user.click(screen.getByRole('button', { name: /入职纪念日/ }));

    // Switch to Anniversary mode
    await user.click(screen.getByRole('button', { name: '纪念日正计时' }));
    const updatedCfg = useDesktopStore
      .getState()
      .pages[0]?.items.find((it) => it.id === countdownId)?.config;
    expect(updatedCfg?.mode).toBe('anniversary');
    expect(screen.getAllByText(/已经过去 \d+ 天/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/第 \d+ 周年/).length).toBeGreaterThanOrEqual(1);

    // Click Spring Festival holiday preset chip
    await user.click(screen.getByRole('button', { name: /春节/ }));
    const springCfg = useDesktopStore
      .getState()
      .pages[0]?.items.find((it) => it.id === countdownId)?.config;
    expect(springCfg?.title).toBe('春节');
    expect(springCfg?.isLunar).toBe(true);
    expect(springCfg?.repeatYearly).toBe(true);
    expect(springCfg?.mode).toBe('countdown');
  });

  it('PomodoroWidget: binds todo task, skips phase, edits longBreakMinutes, and requests Notification permission on toggle click', async () => {
    const user = userEvent.setup();
    const requestPermissionSpy = vi.fn().mockResolvedValue('granted');
    const OriginalNotification = globalThis.Notification;
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: Object.assign(vi.fn(), {
        permission: 'default',
        requestPermission: requestPermissionSpy,
      }),
    });

    try {
      const pomoItem: DesktopItem = {
        id: 'w-pomo-2x2',
        type: 'widget',
        widgetType: 'pomodoro',
        name: '番茄专注',
        size: '2x2',
        config: {},
      };
      resetDesktopStoreForTests([pomoItem]);
      useDesktopStore.setState((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: [
            {
              id: 'focus-task-1',
              text: '重构状态管理',
              done: false,
              priority: 'high',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      }));

      render(<PomodoroWidget item={pomoItem} width={180} height={180} />);

      // Open 2x2 quick settings
      await user.click(screen.getByRole('button', { name: '时长设置' }));

      // Update long break minutes in 2x2 quick settings
      const longBreakInput = screen.getByLabelText('长休时长') as HTMLInputElement;
      fireEvent.change(longBreakInput, { target: { value: '20' } });
      expect(useDesktopStore.getState().widgetData.pomodoro.longBreakMinutes).toBe(20);

      // Bind task from dropdown
      const taskSelect = screen.getByLabelText('绑定专注待办任务') as HTMLSelectElement;
      await user.selectOptions(taskSelect, 'focus-task-1');
      expect(useDesktopStore.getState().widgetData.pomodoro.boundTodoId).toBe('focus-task-1');

      // Toggle autoStartNext and desktop notification (requests permission on user click)
      await user.click(screen.getByLabelText('自动续播'));
      expect(useDesktopStore.getState().widgetData.pomodoro.autoStartNext).toBe(true);

      await user.click(screen.getByLabelText('桌面通知'));
      await waitFor(() => {
        expect(requestPermissionSpy).toHaveBeenCalledTimes(1);
        expect(useDesktopStore.getState().widgetData.pomodoro.notifyDesktop).toBe(true);
      });

      // Close settings to see bound task pill on card
      await user.click(screen.getByRole('button', { name: '时长设置' }));
      expect(screen.getByText('重构状态管理')).toBeTruthy();

      // Skip current focus phase -> transitions to shortBreak
      await user.click(screen.getByRole('button', { name: '跳过当前阶段' }));
      expect(screen.getByText('05:00')).toBeTruthy();
    } finally {
      Object.defineProperty(globalThis, 'Notification', {
        configurable: true,
        writable: true,
        value: OriginalNotification,
      });
    }
  });

  it('NotesWidget & SafeMarkdownPreview: renders safe Markdown, toggles interactive checkboxes in store, filters notes, and opens via webdesk:open-note event', async () => {
    const user = userEvent.setup();
    const notesItem: DesktopItem = {
      id: 'w-notes-2x2',
      type: 'widget',
      widgetType: 'notes',
      name: '快捷便签',
      size: '2x2',
      config: { defaultTheme: 'amber' },
    };

    resetDesktopStoreForTests([notesItem]);
    useDesktopStore.setState((state) => ({
      widgetData: {
        ...state.widgetData,
        notes: [
          {
            id: 'note-md',
            title: '发布清单',
            content:
              '# 版本发布\n- [ ] 跑完单元测试\n- [x] 核对文案\n<script>window.__xss=1</script>',
            theme: 'amber',
            color: 'amber',
            updatedAt: '2026-04-01T08:00:00.000Z',
          },
          {
            id: 'note-second',
            title: '会议纪要',
            content: '讨论下季度规划',
            theme: 'sky',
            color: 'sky',
            updatedAt: '2026-04-02T08:00:00.000Z',
          },
        ],
      },
    }));

    // Verify SafeMarkdownPreview directly renders text safely with no script tags injected
    const { container: previewContainer, unmount: unmountPreview } = render(
      <SafeMarkdownPreview content={'## 小标题\n**粗体** `code`\n<script>alert(1)</script>'} />,
    );
    expect(previewContainer.querySelector('script')).toBeNull();
    expect(previewContainer.textContent).toContain('<script>alert(1)</script>');
    unmountPreview();

    render(<NotesWidget item={notesItem} width={180} height={180} />);

    // Switch 2x2 card to Markdown Preview and toggle first checkbox
    await user.click(screen.getByRole('button', { name: 'Markdown 预览' }));
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);

    await user.click(checkboxes[0]);
    const updatedNote = useDesktopStore.getState().widgetData.notes.find((n) => n.id === 'note-md');
    expect(updatedNote?.content).toContain('- [x] 跑完单元测试');

    // Dispatch OmniSearch custom event `webdesk:open-note` for note-second
    window.dispatchEvent(
      new CustomEvent('webdesk:open-note', { detail: { noteId: 'note-second' } }),
    );
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect((screen.getByPlaceholderText('便签标题...') as HTMLInputElement).value).toBe(
        '会议纪要',
      );
    });

    // Sidebar search filters notes
    const searchInput = screen.getByLabelText('搜索便签');
    await user.type(searchInput, '发布');
    expect(screen.getByRole('button', { name: /发布清单/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /会议纪要/ })).toBeNull();
  });

  it('WeatherDetailPopover: renders 24-hour SVG trend chart, UV badge, AQI badge, and precipitation probabilities', () => {
    const sampleWeather: WeatherResponse = {
      city: '上海',
      country: '中国',
      lat: 31.2304,
      lon: 121.4737,
      temperature: 24,
      feelsLike: 23,
      humidity: 58,
      windSpeed: 12,
      weatherCode: 1,
      conditionText: '多云',
      icon: 'partly-cloudy',
      uvIndex: 6.5,
      aqi: 78,
      aqiLabel: '良',
      hourly: [
        { time: '2026-06-01T12:00', temperature: 24, weatherCode: 1, precipProb: 15 },
        { time: '2026-06-01T14:00', temperature: 26, weatherCode: 0, precipProb: 10 },
        { time: '2026-06-01T16:00', temperature: 25, weatherCode: 2, precipProb: 45 },
      ],
      daily: [
        {
          date: '2026-06-01',
          tempMax: 27,
          tempMin: 18,
          weatherCode: 1,
          conditionText: '多云',
          sunrise: '05:00',
          sunset: '19:00',
          precipProb: 40,
          uvIndexMax: 7,
        },
      ],
      updatedAt: '2026-06-01T12:00:00.000Z',
      isFallback: false,
    };

    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    render(
      <WeatherDetailPopover
        open
        anchorEl={anchor}
        data={sampleWeather}
        activeCity="上海"
        isInstanceBound={false}
        unit="C"
        loading={false}
        onClose={() => undefined}
        onRefresh={() => undefined}
        onSetUnit={() => undefined}
        onBindCityToCard={() => undefined}
        onResetToGlobalCity={() => undefined}
        onWeatherFetched={() => undefined}
      />,
    );

    expect(screen.getByText('UV 6.5 · 强')).toBeTruthy();
    expect(screen.getByText('AQI 78 · 良')).toBeTruthy();
    expect(screen.getByRole('img', { name: '未来 24 小时温度折线趋势' })).toBeTruthy();
    expect(screen.getByText('14:00')).toBeTruthy();
    expect(screen.getByText('45%')).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();
    anchor.remove();
  });

  it('HotListWidget: supports keyword filtering, bookmarking to desktop, and custom RSS feed loading', async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/widgets/hot')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: {
              source: 'github',
              sourceName: 'GitHub Trending',
              updatedAt: '2026-06-01T12:00:00.000Z',
              items: [
                {
                  id: 'gh-1',
                  title: 'Rust Async Runtime Guide',
                  url: 'https://github.com/example/rust-async',
                  hot: 2500,
                },
                {
                  id: 'gh-2',
                  title: 'React 19 Compiler Deep Dive',
                  url: 'https://github.com/example/react-19',
                  hot: 1800,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/widgets/rss')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: {
              feedUrl: 'https://example.com/feed.xml',
              title: 'Tech Blog RSS',
              updatedAt: '2026-06-01T12:00:00.000Z',
              items: [
                {
                  id: 'rss-1',
                  title: 'WebDesk v2.1.0 Release Notes',
                  url: 'https://example.com/posts/v2-1-0',
                  publishedAt: '2026-06-01T10:00:00.000Z',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 404, message: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const hotItem: DesktopItem = {
      id: 'w-hot-2x2',
      type: 'widget',
      widgetType: 'hotlist',
      name: '全网热榜',
      size: '2x2',
      config: {
        source: 'github',
        enabledSources: ['github', 'hackernews'],
        limit: 10,
      },
    };
    resetDesktopStoreForTests([hotItem]);

    const ConnectedHotList = () => {
      const liveItem = useDesktopStore((s) => s.pages[0]?.items.find((it) => it.id === hotItem.id));
      if (!liveItem) return null;
      return <HotListWidget item={liveItem} width={180} height={180} />;
    };

    render(<ConnectedHotList />);

    await waitFor(() => {
      expect(screen.getByText('Rust Async Runtime Guide')).toBeTruthy();
    });

    // Open full HotListPopover
    await user.click(screen.getByRole('button', { name: '展开完整 30 条榜单' }));

    // Filter by keyword
    const filterInput = screen.getByLabelText('筛选热榜关键词');
    await user.type(filterInput, 'React');
    expect(screen.queryByText('Rust Async Runtime Guide')).toBeTruthy(); // still on card behind dialog
    expect(screen.getByText('1/2')).toBeTruthy();

    // Bookmark item to desktop
    await user.click(
      screen.getByRole('button', { name: '收藏「React 19 Compiler Deep Dive」到桌面' }),
    );
    const desktopLinks = useDesktopStore
      .getState()
      .pages[0]?.items.filter((i) => i.type === 'link');
    expect(desktopLinks?.some((l) => l.url === 'https://github.com/example/react-19')).toBe(true);

    // Clear filter and switch to RSS tab
    await user.clear(filterInput);
    await user.click(screen.getByRole('button', { name: 'RSS 订阅' }));

    const rssInput = screen.getByLabelText('RSS 订阅地址');
    await user.type(rssInput, 'https://example.com/feed.xml');
    await user.click(screen.getByRole('button', { name: '加载订阅' }));

    await waitFor(() => {
      expect(screen.getAllByText('WebDesk v2.1.0 Release Notes').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('WorldClockWidget, QuotesWidget, and QuickTranslateWidget expose v2.1.0 enhancements', async () => {
    const user = userEvent.setup();

    // 1. WorldClock searchable IANA timezone list + offset label
    const clockItem: DesktopItem = {
      id: 'w-clock-2x2',
      type: 'widget',
      widgetType: 'clock',
      name: '世界时钟',
      size: '2x2',
      config: { timezone: 'local', label: '本地时间' },
    };
    resetDesktopStoreForTests([clockItem]);

    const { unmount: unmountClock } = render(
      <WorldClockWidget item={clockItem} width={180} height={180} />,
    );
    await user.click(screen.getByRole('button', { name: /本地时间/ }));
    const tzSearch = screen.getByLabelText('搜索世界时钟时区');
    await user.type(tzSearch, '首尔');
    expect(screen.getByText('Asia/Seoul')).toBeTruthy();
    await user.click(screen.getByText('Asia/Seoul'));
    expect(
      useDesktopStore.getState().pages[0]?.items.find((i) => i.id === clockItem.id)?.config
        ?.timezone,
    ).toBe('Asia/Seoul');
    unmountClock();

    // 2. Quotes in-popover category switcher pills
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/widgets/quote')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: { text: '海内存知己，天涯若比邻。', from: '送杜少府之任蜀州', author: '王勃' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/search/translate')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: {
              text: 'hello',
              translatedText: '你好',
              detectedLang: 'en',
              targetLang: 'zh',
              provider: 'google',
              fallbackUsed: false,
              phonetic: 'həˈloʊ',
              definitions: [{ pos: 'interj.', terms: ['你好', '喂'] }],
              externalLinks: {
                baidu: 'https://fanyi.baidu.com/',
                google: 'https://translate.google.com/',
                deepl: 'https://www.deepl.com/',
                youdao: 'https://fanyi.youdao.com/',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 404, message: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const quoteItem: DesktopItem = {
      id: 'w-quote-1x1',
      type: 'widget',
      widgetType: 'quotes',
      name: '每日一言',
      size: '1x1',
      config: { category: '' },
    };
    resetDesktopStoreForTests([quoteItem]);
    const { unmount: unmountQuote } = render(
      <QuotesWidget item={quoteItem} width={80} height={80} />,
    );
    await user.click(screen.getByRole('button', { name: '每日一言' }));
    await user.click(screen.getByRole('button', { name: '诗词' }));
    expect(
      useDesktopStore.getState().pages[0]?.items.find((i) => i.id === quoteItem.id)?.config
        ?.category,
    ).toBe('i');
    unmountQuote();

    // 3. QuickTranslate 2x2 target-lang selector + phonetic/definitions + TTS + clear
    const speakSpy = vi.fn();
    const cancelSpy = vi.fn();
    const OrigSpeechSynth = window.speechSynthesis;
    const OrigUtterance = globalThis.SpeechSynthesisUtterance;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: { speak: speakSpy, cancel: cancelSpy },
    });
    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
      configurable: true,
      writable: true,
      value: class MockUtterance {
        text: string;
        lang = '';
        constructor(text: string) {
          this.text = text;
        }
      },
    });

    try {
      const translateItem: DesktopItem = {
        id: 'w-tr-2x2',
        type: 'widget',
        widgetType: 'translate',
        name: '快捷翻译',
        size: '2x2',
        config: {},
      };
      render(<QuickTranslateWidget item={translateItem} width={180} height={180} />);

      const targetSelect = screen.getByLabelText('目标语言') as HTMLSelectElement;
      await user.selectOptions(targetSelect, 'ja');
      expect(targetSelect.value).toBe('ja');

      const inputBox = screen.getByPlaceholderText('输入中文或英文，回车翻译...');
      await user.type(inputBox, 'hello');
      await user.click(screen.getByRole('button', { name: '译' }));

      await waitFor(() => {
        expect(screen.getByText('你好')).toBeTruthy();
        expect(screen.getByText('/həˈloʊ/')).toBeTruthy();
        expect(screen.getByText('interj.')).toBeTruthy();
      });

      await user.click(screen.getByRole('button', { name: '朗读译文' }));
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(speakSpy).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: '清空翻译' }));
      expect((inputBox as HTMLTextAreaElement).value).toBe('');
    } finally {
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        writable: true,
        value: OrigSpeechSynth,
      });
      Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
        configurable: true,
        writable: true,
        value: OrigUtterance,
      });
    }
  });

  it('JsonFormatterModal: recursively sorts keys, highlights search matches, and persists input to sessionStorage', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<JsonFormatterModal onClose={() => undefined} />);

    const textarea = screen.getByPlaceholderText(
      '粘贴或输入 JSON，例如 {"name": "WebDesk"}',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: '{"zeta": 1, "alpha": {"d": 4, "b": 2}}' },
    });

    // Click recursive key sort
    await user.click(screen.getByRole('button', { name: '按 Key 排序' }));
    const sortedObj = JSON.parse(textarea.value) as Record<string, unknown>;
    expect(Object.keys(sortedObj)).toEqual(['alpha', 'zeta']);
    expect(Object.keys(sortedObj.alpha as Record<string, unknown>)).toEqual(['b', 'd']);

    // Verify sessionStorage persistence
    expect(window.sessionStorage.getItem(JSON_TOOL_SESSION_STORAGE_KEY)).toBe(textarea.value);

    // Search & highlight match count
    const searchInput = screen.getByLabelText('搜索 JSON 内容');
    await user.type(searchInput, 'alpha');
    expect(screen.getByText('1 处匹配')).toBeTruthy();
    expect(document.querySelector('mark')?.textContent).toBe('alpha');

    // Remount restores last input from sessionStorage
    unmount();
    render(<JsonFormatterModal onClose={() => undefined} />);
    const restoredTextarea = screen.getByPlaceholderText(
      '粘贴或输入 JSON，例如 {"name": "WebDesk"}',
    ) as HTMLTextAreaElement;
    expect(restoredTextarea.value).toContain('"alpha"');
  });

  it('QrCodeModal: builds structured Wi-Fi and vCard payloads and renders optional center badge overlay', async () => {
    const user = userEvent.setup();
    render(<QrCodeModal onClose={() => undefined} />);

    // Switch to Wi-Fi tab
    await user.click(screen.getByRole('button', { name: 'Wi-Fi' }));
    await user.type(screen.getByPlaceholderText('例如：Office-5G'), 'WebDeskGuest');
    await user.type(screen.getByPlaceholderText('输入连接密码'), 'Secret123');

    expect(screen.getByTestId('qr-encoded-preview').textContent).toBe(
      'WIFI:T:WPA;S:WebDeskGuest;P:Secret123;;',
    );

    // Optional center badge text
    const badgeInput = screen.getByPlaceholderText('例如：Wi-Fi / WebDesk / 名片（留空不叠加）');
    await user.type(badgeInput, 'GUEST');
    await waitFor(() => {
      expect(screen.getByAltText('生成的二维码')).toBeTruthy();
      expect(screen.getByText('GUEST')).toBeTruthy();
    });

    // Switch to vCard tab
    await user.click(screen.getByRole('button', { name: '名片 vCard' }));
    await user.type(screen.getByPlaceholderText('例如：张小明'), '李华');
    await user.type(screen.getByPlaceholderText('+86 138 0000 0000'), '13800138000');

    const vcardPreview = screen.getByTestId('qr-encoded-preview').textContent ?? '';
    expect(vcardPreview).toContain('BEGIN:VCARD');
    expect(vcardPreview).toContain('FN:李华');
    expect(vcardPreview).toContain('TEL;TYPE=CELL:13800138000');
    expect(vcardPreview).toContain('END:VCARD');
  });
});
