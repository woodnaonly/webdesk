import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContextMenu } from '@/components/desktop/ContextMenu';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

function resetStoresForContextMenu() {
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [
      {
        id: 'page-1',
        name: '首页',
        items: [
          {
            id: 'tile-gh',
            type: 'link',
            name: 'GitHub',
            url: 'https://github.com',
            size: '1x1',
          },
        ],
      },
    ],
    currentPage: 0,
    dock: defaults.dock,
    searchEngines: defaults.searchEngines,
    activeEngineId: defaults.searchEngines[0]?.id ?? 'baidu',
    searchHistory: ['webdesk'],
    settings: defaults.settings,
    isEditMode: false,
    cloudSyncEnabled: false,
    isPreviewMode: false,
  });

  useModalStore.setState({
    activeModal: null,
    openFolderId: null,
    editingItem: null,
    contextMenu: null,
    iframePreview: null,
    rescueModalOpen: false,
  });
}

describe('ContextMenu real DOM rendering, viewport clamping, and keyboard/pointer dismissal', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  const originalOffsetWidthDesc = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetWidth',
  );
  const originalOffsetHeightDesc = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight',
  );

  beforeEach(() => {
    resetStoresForContextMenu();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 800,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 600,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    if (originalOffsetWidthDesc) {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidthDesc);
    }
    if (originalOffsetHeightDesc) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeightDesc);
    }
  });

  it('renders nothing when closed, renders desktop menu actions, and closes after executing an action', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ContextMenu />);
    expect(screen.queryByRole('menu')).toBeNull();

    act(() => {
      useModalStore.getState().openContextMenu(120, 140, { type: 'desktop', pageIndex: 0 });
    });
    rerender(<ContextMenu />);

    const menu = screen.getByRole('menu', { name: '桌面快捷菜单' });
    expect(menu).toBeTruthy();

    const initialItemCount = useDesktopStore.getState().pages[0].items.length;
    await user.click(screen.getByRole('menuitem', { name: '新建文件夹' }));

    expect(useDesktopStore.getState().pages[0].items).toHaveLength(initialItemCount + 1);
    expect(useDesktopStore.getState().pages[0].items.at(-1)?.type).toBe('folder');
    expect(useModalStore.getState().contextMenu).toBeNull();
  });

  it('clamps menu coordinates strictly within viewport boundaries (bottom-right overflow and negative overflow)', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 232,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 320,
    });

    // Bottom-right overflow: (790, 590) inside 800x600 viewport -> clamped to (800 - 232 - 12 = 556, 600 - 320 - 12 = 268)
    useModalStore.getState().openContextMenu(790, 590, { type: 'desktop', pageIndex: 0 });
    const { rerender } = render(<ContextMenu />);

    const menu = screen.getByRole('menu', { name: '桌面快捷菜单' }) as HTMLDivElement;
    expect(menu.style.left).toBe('556px');
    expect(menu.style.top).toBe('268px');

    // Negative top-left coordinates clamp to 12px margin
    act(() => {
      useModalStore.getState().openContextMenu(-40, -25, { type: 'desktop', pageIndex: 0 });
    });
    rerender(<ContextMenu />);

    const clampedMenu = screen.getByRole('menu', { name: '桌面快捷菜单' }) as HTMLDivElement;
    expect(clampedMenu.style.left).toBe('12px');
    expect(clampedMenu.style.top).toBe('12px');
  });

  it('supports ArrowDown, ArrowUp, Home, and End keyboard navigation across menuitems', async () => {
    const user = userEvent.setup();
    useModalStore.getState().openContextMenu(100, 100, { type: 'desktop', pageIndex: 0 });

    render(<ContextMenu />);

    const menu = screen.getByRole('menu', { name: '桌面快捷菜单' });
    const items = screen.getAllByRole('menuitem');
    expect(items.length).toBeGreaterThan(3);

    await waitFor(() => {
      expect(document.activeElement).toBe(menu);
    });

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[0]);

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);

    await user.keyboard('{End}');
    expect(document.activeElement).toBe(items[items.length - 1]);

    // Wrap around from last item back to first item
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[0]);

    // Wrap around backward from first item to last item
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(items[items.length - 1]);

    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(items[0]);
  });

  it('closes on outside pointerdown and window resize, and supports searchBar engine switching', async () => {
    const user = userEvent.setup();
    useModalStore.getState().openContextMenu(160, 160, { type: 'desktop', pageIndex: 0 });

    render(
      <div>
        <button type="button">桌面外部区域</button>
        <ContextMenu />
      </div>,
    );

    expect(screen.getByRole('menu', { name: '桌面快捷菜单' })).toBeTruthy();

    // Clicking inside menu container does not close on pointerdown alone
    fireEvent.pointerDown(screen.getByRole('menu', { name: '桌面快捷菜单' }));
    expect(useModalStore.getState().contextMenu).not.toBeNull();

    // Pointerdown outside closes the menu
    fireEvent.pointerDown(screen.getByRole('button', { name: '桌面外部区域' }));
    await waitFor(() => {
      expect(useModalStore.getState().contextMenu).toBeNull();
      expect(screen.queryByRole('menu')).toBeNull();
    });

    // Re-open on searchBar target and verify window resize closes it
    act(() => {
      useModalStore.getState().openContextMenu(200, 120, { type: 'searchBar' });
    });
    expect(screen.getByRole('menu', { name: '桌面快捷菜单' })).toBeTruthy();

    fireEvent(window, new Event('resize'));
    await waitFor(() => {
      expect(useModalStore.getState().contextMenu).toBeNull();
    });

    // Re-open searchBar menu and switch active engine via menuitemcheckbox click
    const engines = useDesktopStore.getState().searchEngines.filter((e) => e.enabled);
    const secondEngine = engines[1];
    expect(secondEngine).toBeTruthy();

    act(() => {
      useModalStore.getState().openContextMenu(200, 120, { type: 'searchBar' });
    });
    const engineItem = screen.getByRole('menuitemcheckbox', { name: secondEngine.name });
    await user.click(engineItem);

    expect(useDesktopStore.getState().activeEngineId).toBe(secondEngine.id);
    expect(useModalStore.getState().contextMenu).toBeNull();
  });

  it('supports right-click "移入文件夹" submenu for desktop icons, folder children, and Dock items', async () => {
    const user = userEvent.setup();
    useDesktopStore.setState({
      pages: [
        {
          id: 'page-1',
          name: '首页',
          items: [
            { id: 'tile-gh', type: 'link', name: 'GitHub', url: 'https://github.com', size: '1x1' },
            {
              id: 'folder-dev',
              type: 'folder',
              name: '开发工具',
              size: '1x1',
              children: [
                { id: 'child-mdn', type: 'link', name: 'MDN', url: 'https://mdn.dev', size: '1x1' },
              ],
            },
          ],
        },
        {
          id: 'page-2',
          name: '工作',
          items: [
            { id: 'folder-work', type: 'folder', name: '项目文档', size: '1x1', children: [] },
          ],
        },
      ],
      dock: [{ id: 'dock-mail', type: 'link', name: 'Mail', url: 'https://mail.example.com' }],
    });

    const { rerender } = render(<ContextMenu />);

    // 1. Desktop icon -> existing cross-page folder
    act(() => {
      useModalStore.getState().openContextMenu(120, 140, {
        type: 'item',
        item: useDesktopStore.getState().pages[0].items[0],
        pageIndex: 0,
      });
    });
    rerender(<ContextMenu />);

    await user.click(screen.getByRole('menuitem', { name: '移入文件夹' }));
    await user.click(screen.getByRole('menuitem', { name: /项目文档/ }));

    expect(useDesktopStore.getState().pages[0].items.some((i) => i.id === 'tile-gh')).toBe(false);
    expect(
      useDesktopStore
        .getState()
        .pages[1].items.find((i) => i.id === 'folder-work')
        ?.children?.some((c) => c.id === 'tile-gh'),
    ).toBe(true);

    // 2. Dock item -> existing folder
    act(() => {
      useModalStore.getState().openContextMenu(120, 140, {
        type: 'dock',
        item: useDesktopStore.getState().dock[0],
      });
    });
    rerender(<ContextMenu />);

    await user.click(screen.getByRole('menuitem', { name: '移入文件夹' }));
    await user.click(screen.getByRole('menuitem', { name: /开发工具/ }));

    expect(useDesktopStore.getState().dock).toHaveLength(0);
    expect(
      useDesktopStore
        .getState()
        .pages[0].items.find((i) => i.id === 'folder-dev')
        ?.children?.some((c) => c.id === 'dock-mail'),
    ).toBe(true);
  });
});
