import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu } from '@/components/desktop/ContextMenu';
import { DesktopDndCoordinator } from '@/components/desktop/DesktopDndCoordinator';
import { DesktopGrid } from '@/components/desktop/DesktopGrid';
import { LayoutSettingsPanel } from '@/components/modals/settings/LayoutSettingsPanel';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

function setupFreeLayoutStores() {
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [
      {
        id: 'page-1',
        name: '首页',
        items: [
          {
            id: 'w-hefei',
            type: 'widget',
            widgetType: 'weather',
            name: '合肥天气',
            size: '2x1',
            config: { city: '合肥' },
          },
          {
            id: 'link-gh',
            type: 'link',
            name: 'GitHub',
            url: 'https://github.com',
            size: '1x1',
          },
        ],
      },
      {
        id: 'page-2',
        name: '工作页',
        items: [
          {
            id: 'link-docs',
            type: 'link',
            name: 'Docs',
            url: 'https://example.com/docs',
            size: '1x1',
          },
        ],
      },
    ],
    currentPage: 0,
    dock: defaults.dock,
    settings: {
      ...defaults.settings,
      layout: {
        ...defaults.settings.layout,
        mode: 'widget',
        locale: 'zh-CN',
      },
    },
    isEditMode: false,
    cloudSyncEnabled: false,
    isPreviewMode: false,
    undoStack: [],
    canUndo: false,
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

describe('Per-page Free Layout DOM interactions, locking, reset/undo, and narrow-screen fallback', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: 503, message: 'mocked offline' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    setupFreeLayoutStores();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1440,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 900,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
  });

  it('switches page 1 to Free Layout via desktop context menu while page 2 stays in Grid Layout', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <DesktopDndCoordinator>
        <DesktopGrid />
        <ContextMenu />
      </DesktopDndCoordinator>,
    );

    // Initially grid mode (no free canvas)
    expect(container.querySelector('[data-desktop-free-canvas="1"]')).toBeNull();
    expect(container.querySelectorAll('[data-sortable-tile="1"]').length).toBe(2);

    // Open desktop context menu on page 0 and switch to Free Layout
    act(() => {
      useModalStore.getState().openContextMenu(200, 200, { type: 'desktop', pageIndex: 0 });
    });
    await user.click(screen.getByRole('menuitem', { name: '切换本页为自由布局' }));

    expect(useDesktopStore.getState().pages[0].layoutMode).toBe('free');
    expect(useDesktopStore.getState().pages[1].layoutMode).toBeUndefined();
    expect(container.querySelector('[data-desktop-free-canvas="1"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-free-tile="1"]').length).toBe(2);
    // Every item on page 0 now has an initialized freePos
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toBeDefined();
    expect(useDesktopStore.getState().pages[0].items[1].freePos).toBeDefined();

    // Switching to page 2 renders standard Grid Layout
    act(() => {
      useDesktopStore.getState().setCurrentPage(1);
    });
    expect(container.querySelector('[data-desktop-free-canvas="1"]')).toBeNull();
    expect(container.querySelectorAll('[data-sortable-tile="1"]').length).toBe(1);
  });

  it('supports locking, resetting to grid, and Ctrl+Z undo while preserving coordinates across grid<->free toggles', async () => {
    const user = userEvent.setup();
    render(
      <DesktopDndCoordinator>
        <DesktopGrid />
      </DesktopDndCoordinator>,
    );

    act(() => {
      useDesktopStore.getState().setPageLayoutMode(0, 'free', {
        'w-hefei': { anchor: 'bl', x: 20, y: 20 },
        'link-gh': { anchor: 'tr', x: 24, y: 180 },
      });
      useDesktopStore.getState().setEditMode(true);
    });

    // Lock layout from edit toolbar
    await user.click(screen.getByTestId('toolbar-toggle-free-lock'));
    expect(useDesktopStore.getState().pages[0].layoutLocked).toBe(true);

    // Toggle back to Grid and then back to Free -> custom freePos must survive intact
    await user.click(screen.getByTestId('toolbar-toggle-free-layout'));
    expect(useDesktopStore.getState().pages[0].layoutMode).toBeUndefined();
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toEqual({
      anchor: 'bl',
      x: 20,
      y: 20,
    });

    await user.click(screen.getByTestId('toolbar-toggle-free-layout'));
    expect(useDesktopStore.getState().pages[0].layoutMode).toBe('free');
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toEqual({
      anchor: 'bl',
      x: 20,
      y: 20,
    });

    // Reset free layout back to centered grid & undo it
    await user.click(screen.getByTestId('toolbar-reset-free-layout'));
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.anchor).toBe('tc');

    act(() => {
      useDesktopStore.getState().undoLastAction();
    });
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toEqual({
      anchor: 'bl',
      x: 20,
      y: 20,
    });
  });

  it('falls back gracefully to grid display on narrow screens (< 640px) without erasing saved desktop freePos', () => {
    act(() => {
      useDesktopStore.getState().setPageLayoutMode(0, 'free', {
        'w-hefei': { anchor: 'bl', x: 16, y: 16 },
        'link-gh': { anchor: 'tc', x: -120, y: 260 },
      });
    });

    const { container } = render(
      <DesktopDndCoordinator>
        <DesktopGrid />
      </DesktopDndCoordinator>,
    );

    // Desktop width -> Free canvas active
    expect(container.querySelector('[data-desktop-free-canvas="1"]')).not.toBeNull();

    // Shrink below 640px -> temporary grid fallback while preserving freePos
    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 480,
      });
      fireEvent(window, new Event('resize'));
    });

    expect(container.querySelector('[data-desktop-free-canvas="1"]')).toBeNull();
    expect(container.querySelectorAll('[data-sortable-tile="1"]').length).toBe(2);
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toEqual({
      anchor: 'bl',
      x: 16,
      y: 16,
    });

    // Restore desktop width -> Free canvas automatically returns
    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1440,
      });
      fireEvent(window, new Event('resize'));
    });

    expect(container.querySelector('[data-desktop-free-canvas="1"]')).not.toBeNull();
  });

  it('controls current page layout mode, lock switch, and reset inside LayoutSettingsPanel', async () => {
    const user = userEvent.setup();
    render(<LayoutSettingsPanel />);

    await user.click(screen.getByTestId('settings-page-layout-free'));
    expect(useDesktopStore.getState().pages[0].layoutMode).toBe('free');

    // Lock toggle appears when page is in free mode
    const lockSwitch = screen.getByRole('switch', { name: '锁定当前页自由布局' });
    await user.click(lockSwitch);
    expect(useDesktopStore.getState().pages[0].layoutLocked).toBe(true);

    // Reset button works
    await user.click(screen.getByTestId('settings-page-free-reset'));
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.anchor).toBe('tc');

    // Switch back to Grid
    await user.click(screen.getByTestId('settings-page-layout-grid'));
    expect(useDesktopStore.getState().pages[0].layoutMode).toBeUndefined();
  });

  it('toggles global freeSnapToGrid preference and aligns misplaced cards in-place with undo', async () => {
    const user = userEvent.setup();
    render(
      <DesktopDndCoordinator>
        <DesktopGrid />
        <LayoutSettingsPanel />
      </DesktopDndCoordinator>,
    );

    // Global switch persists even before switching current page to free mode
    const snapSwitch = screen.getByRole('switch', { name: '自由布局吸附网格' });
    expect(snapSwitch.getAttribute('aria-checked')).toBe('true');
    await user.click(snapSwitch);
    expect(useDesktopStore.getState().settings.layout.freeSnapToGrid).toBe(false);
    await user.click(snapSwitch);
    expect(useDesktopStore.getState().settings.layout.freeSnapToGrid).toBe(true);

    // Place cards off-grid in bottom-left region and enter edit mode
    act(() => {
      useDesktopStore.getState().setPageLayoutMode(0, 'free', {
        'w-hefei': { anchor: 'bl', x: 185, y: 27 },
        'link-gh': { anchor: 'bl', x: 375, y: 31 },
      });
      useDesktopStore.getState().setEditMode(true);
    });

    // Align via edit toolbar -> stays bottom-anchored (not reset to 'tc') and undoable
    await user.click(screen.getByTestId('toolbar-align-free-grid'));
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.anchor).toBe('bl');
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.y).toBe(12);

    act(() => {
      useDesktopStore.getState().undoLastAction();
    });
    expect(useDesktopStore.getState().pages[0].items[0].freePos).toEqual({
      anchor: 'bl',
      x: 185,
      y: 27,
    });

    // Align via Settings panel button works identically
    await user.click(screen.getByTestId('settings-page-free-align'));
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.anchor).toBe('bl');
    expect(useDesktopStore.getState().pages[0].items[0].freePos?.y).toBe(12);
  });
});
