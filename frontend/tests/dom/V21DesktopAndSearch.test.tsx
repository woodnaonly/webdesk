import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopDndCoordinator } from '@/components/desktop/DesktopDndCoordinator';
import { DesktopGrid } from '@/components/desktop/DesktopGrid';
import { FolderModal } from '@/components/desktop/FolderModal';
import { SearchBar } from '@/components/desktop/SearchBar';
import { SettingsModal } from '@/components/modals/SettingsModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

function resetV21Stores() {
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [
      {
        id: 'page-1',
        name: '工作台',
        items: [
          {
            id: 'tile-1',
            type: 'link',
            name: 'Zeta Docs',
            size: '1x1',
            url: 'https://zeta.example.com',
          },
          {
            id: 'tile-2',
            type: 'link',
            name: 'Alpha Site',
            size: '1x1',
            url: 'https://alpha.example.com',
          },
          {
            id: 'folder-big',
            type: 'folder',
            name: '资源集合',
            size: '1x1',
            children: [
              { id: 'fc-1', type: 'link', name: 'Zulu', size: '1x1', url: 'https://z.example.com' },
              {
                id: 'fc-2',
                type: 'link',
                name: 'Alpha',
                size: '1x1',
                url: 'https://a.example.com',
              },
              {
                id: 'fc-3',
                type: 'link',
                name: 'Bravo',
                size: '1x1',
                url: 'https://b.example.com',
              },
              {
                id: 'fc-4',
                type: 'link',
                name: 'Charlie',
                size: '1x1',
                url: 'https://c.example.com',
              },
              {
                id: 'fc-5',
                type: 'link',
                name: 'Delta',
                size: '1x1',
                url: 'https://d.example.com',
              },
              { id: 'fc-6', type: 'link', name: 'Echo', size: '1x1', url: 'https://e.example.com' },
            ],
          },
        ],
      },
      { id: 'page-2', name: '阅读', items: [] },
    ],
    currentPage: 0,
    dock: defaults.dock,
    searchEngines: [
      { id: 'baidu', name: '百度', url: 'https://www.baidu.com/s?wd={query}', enabled: true },
      {
        id: 'google',
        name: 'Google',
        url: 'https://www.google.com/search?q={query}',
        enabled: true,
      },
    ],
    activeEngineId: 'baidu',
    searchHistory: [],
    settings: {
      ...defaults.settings,
      searchBar: {
        ...defaults.settings.searchBar,
        visible: true,
        showSuggestions: false,
        showHistory: true,
        autoClearInput: false,
        localSearchFirst: false,
      },
    },
    widgetData: {
      ...defaults.widgetData,
      todos: [
        {
          id: 'todo-dom-1',
          text: '完成 v2.1 验收',
          done: false,
          priority: 'high',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      notes: [
        {
          id: 'note-dom-1',
          title: '发布清单',
          content: '检查构建与测试结果',
          theme: 'amber',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
    isEditMode: false,
    isPreviewMode: false,
    cloudSyncEnabled: false,
    undoStack: [],
    canUndo: false,
  });

  useModalStore.setState({
    activeModal: null,
    settingsTab: 'openMode',
    openFolderId: null,
    contextMenu: null,
    iframePreview: null,
    rescueModalOpen: false,
    highlightedItemId: null,
  });
}

describe('WebDesk v2.1.0 DOM interactions (OmniSearch, Multi-Select, Folder, Settings Search)', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    resetV21Stores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('OmniSearch supports > command palette (>todo quick create), safe math calculator, and Bang prefix badge/routing', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    render(<SearchBar />);
    const input = screen.getByRole('combobox', { name: '搜索网页、本地书签或输入网址' });

    // 1. Command Palette: `>todo 买咖啡`
    await user.click(input);
    await user.type(input, '>todo 买咖啡');

    await waitFor(() => {
      expect(screen.getByTestId('omni-command-badge')).toBeTruthy();
      expect(screen.getByText('新建待办：买咖啡')).toBeTruthy();
    });

    await user.keyboard('{Enter}');
    expect(useDesktopStore.getState().widgetData.todos[0]?.text).toBe('买咖啡');

    // 2. Safe Math Calculator: `(128+64)*2`
    await user.click(input);
    await user.type(input, '(128+64)*2');

    await waitFor(() => {
      expect(screen.getByText('= 384')).toBeTruthy();
    });

    // 3. Bang prefix routing: `g rust` -> Google
    await user.clear(input);
    await user.type(input, 'g rust');

    await waitFor(() => {
      const badge = screen.getByTestId('search-bang-badge');
      expect(badge.textContent).toContain('g');
      expect(badge.textContent).toContain('Google');
    });

    await user.keyboard('{Enter}');
    expect(openSpy).toHaveBeenCalledWith(
      'https://www.google.com/search?q=rust',
      expect.any(String),
      expect.any(String),
    );
  });

  it('OmniSearch directly toggles todo completion and dispatches open-note event on note hit', async () => {
    const user = userEvent.setup();
    const noteEvents: string[] = [];
    const onOpenNote = (evt: Event) => {
      const detail = (evt as CustomEvent<{ noteId?: string }>).detail;
      if (detail?.noteId) noteEvents.push(detail.noteId);
    };
    window.addEventListener('webdesk:open-note', onOpenNote);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox', { name: '搜索网页、本地书签或输入网址' });

      // Search local todo and click directly to toggle completion
      await user.click(input);
      await user.type(input, '验收');

      const todoBtn = await screen.findByText('完成 v2.1 验收');
      await user.click(todoBtn);
      expect(
        useDesktopStore.getState().widgetData.todos.find((t) => t.id === 'todo-dom-1')?.done,
      ).toBe(true);

      // Search local note and click to dispatch webdesk:open-note
      await user.clear(input);
      await user.click(input);
      await user.type(input, '发布清单');

      const noteBtn = await screen.findByText('发布清单');
      await user.click(noteBtn);
      expect(noteEvents).toContain('note-dom-1');
    } finally {
      window.removeEventListener('webdesk:open-note', onOpenNote);
    }
  });

  it('DesktopGrid + DesktopDndCoordinator edit mode renders a single unified adaptive toolbar without overlapping bars', async () => {
    const user = userEvent.setup();
    act(() => {
      useDesktopStore.getState().setEditMode(true);
    });

    render(
      <DesktopDndCoordinator>
        <DesktopGrid />
      </DesktopDndCoordinator>,
    );

    // Strictly one toolbar rendered (no duplicate EditModeFloatingBar overlap)
    const toolbars = screen.getAllByRole('toolbar');
    expect(toolbars).toHaveLength(1);
    expect(screen.getByText('整理模式')).toBeTruthy();
    expect(screen.getByRole('button', { name: '全选本页' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '按名称排序' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '完成整理 (Esc)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '批量删除' })).toBeNull();

    // Select all on current page -> switches toolbar in-place to batch actions
    await user.click(screen.getByRole('button', { name: '全选本页' }));
    const totalOnPage = useDesktopStore.getState().pages[0].items.length;
    expect(screen.getByText(`已选 ${totalOnPage} 项`)).toBeTruthy();
    expect(screen.getByRole('button', { name: '移动分页' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '批量删除' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '完成整理 (Esc)' })).toBeTruthy();

    // Clear selection -> switches cleanly back to idle organize controls
    await user.click(screen.getByRole('button', { name: '取消选择' }));
    expect(screen.getByText('整理模式')).toBeTruthy();

    // Clicking finish exits edit mode in one step
    await user.click(screen.getByRole('button', { name: '完成整理 (Esc)' }));
    expect(useDesktopStore.getState().isEditMode).toBe(false);
  });

  it('DesktopGrid edit mode supports multi-select checkboxes, batch folder grouping, and batch delete with undo', async () => {
    const user = userEvent.setup();
    act(() => {
      useDesktopStore.getState().setEditMode(true);
    });

    render(<DesktopGrid />);

    expect(screen.getByTestId('desktop-batch-toolbar')).toBeTruthy();

    const cb1 = screen.getByTestId('tile-select-tile-1');
    const cb2 = screen.getByTestId('tile-select-tile-2');
    await user.click(cb1);
    await user.click(cb2);
    expect(screen.getByText('已选 2 项')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '合并文件夹' }));

    const pageItems = useDesktopStore.getState().pages[0].items;
    const mergedFolder = pageItems.find((i) => i.type === 'folder' && i.name === '新建文件夹');
    expect(mergedFolder).toBeTruthy();
    expect(mergedFolder?.children?.length).toBe(2);

    // Select merged folder and batch delete, then undo
    const cbFolder = screen.getByTestId(`tile-select-${mergedFolder?.id}`);
    await user.click(cbFolder);
    await user.click(screen.getByRole('button', { name: '批量删除' }));
    expect(useDesktopStore.getState().pages[0].items.some((i) => i.id === mergedFolder?.id)).toBe(
      false,
    );
    expect(useDesktopStore.getState().canUndo).toBe(true);

    act(() => {
      useDesktopStore.getState().undoLastAction();
    });
    expect(useDesktopStore.getState().pages[0].items.some((i) => i.id === mergedFolder?.id)).toBe(
      true,
    );
  });

  it('FolderModal displays search and sort bar when folder has >= 6 items and sorts children by name', async () => {
    const user = userEvent.setup();
    act(() => {
      useModalStore.getState().openFolder('folder-big');
    });

    render(<FolderModal />);

    expect(screen.getByPlaceholderText(/检索文件夹内全部 6 项/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '名称' }));

    const folder = useDesktopStore.getState().pages[0].items.find((i) => i.id === 'folder-big');
    expect(folder?.children?.[0]?.name).toBe('Alpha');
    expect(folder?.children?.[folder.children.length - 1]?.name).toBe('Zulu');
  });

  it('SettingsModal real-time sidebar search filters categories and jumps to matching tab', async () => {
    const user = userEvent.setup();
    render(<SettingsModal open onClose={() => {}} />);

    const searchInput = screen.getByLabelText('搜索设置项');
    fireEvent.change(searchInput, { target: { value: '农历' } });

    await waitFor(() => {
      expect(useModalStore.getState().settingsTab).toBe('clock');
    });

    await user.clear(searchInput);
    await user.type(searchInput, '壁纸');
    await waitFor(() => {
      expect(useModalStore.getState().settingsTab).toBe('wallpaper');
    });
  });
});
