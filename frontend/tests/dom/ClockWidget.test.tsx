import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import {
  CLOCK_CLICK_DISTINGUISH_MS,
  CLOCK_DOUBLE_CLICK_RECOVERY_MS,
  ClockWidget,
} from '@/components/widgets/ClockWidget';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

function resetClockStore(mode: 'widget' | 'minimal') {
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: defaults.pages,
    currentPage: 0,
    dock: defaults.dock,
    searchEngines: defaults.searchEngines,
    activeEngineId: defaults.searchEngines[0]?.id ?? 'baidu',
    searchHistory: [],
    settings: {
      ...defaults.settings,
      clock: {
        ...defaults.settings.clock,
        visible: true,
        showNaturalWeather: false,
      },
      layout: {
        ...defaults.settings.layout,
        mode,
      },
      wallpaper: {
        ...defaults.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 100%)',
        autoRotateBing: false,
      },
    },
    favoriteWallpapers: [],
    widgetData: defaults.widgetData,
    isEditMode: false,
    isPreviewMode: false,
    cloudSyncEnabled: false,
    boundUserId: null,
  });
  useModalStore.setState({
    activeModal: null,
    openFolderId: null,
    contextMenu: null,
    iframePreview: null,
    confirmDialog: null,
    rescueModalOpen: false,
  });
}

function getClockTrigger(): HTMLElement {
  return screen.getByRole('button', { name: '桌面时钟，按回车或空格展开万年历与今日待办' });
}

describe('ClockWidget single-click calendar vs double-click minimal mode switching', () => {
  beforeEach(async () => {
    localStorage.clear();
    setLocale('zh-CN');
    resetClockStore('minimal');
    // Pre-warm lazy CalendarTodoPopover chunk so Click #1 would mount ActionPopover immediately
    // if single-click disambiguation were missing (reproducing the exact production race).
    await import('@/components/widgets/CalendarTodoPopover');
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('switches back from minimal mode to widget mode (and back again) on real double-click without opening the calendar popover', async () => {
    const user = userEvent.setup();
    render(<ClockWidget />);

    const clock = getClockTrigger();

    // Minimal -> Widget via real double-click (click detail 1 -> click detail 2 -> dblclick)
    await user.dblClick(clock);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    expect(screen.queryByRole('dialog')).toBeNull();

    // Wait past the click disambiguation window to confirm no delayed calendar popover opens
    await new Promise((resolve) => setTimeout(resolve, CLOCK_CLICK_DISTINGUISH_MS + 60));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Widget -> Minimal via double-click again
    await user.dblClick(clock);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('switches mode when a second click arrives within the disambiguation window with slight cursor drift (detail === 1)', () => {
    vi.useFakeTimers();
    render(<ClockWidget />);

    const clock = getClockTrigger();
    fireEvent.click(clock, { detail: 1, clientX: 200, clientY: 100 });
    act(() => {
      vi.advanceTimersByTime(120);
    });
    // Slight >4px cursor movement on Windows can reset native e.detail back to 1 and skip dblclick
    fireEvent.click(clock, { detail: 1, clientX: 210, clientY: 106 });

    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    act(() => {
      vi.advanceTimersByTime(CLOCK_CLICK_DISTINGUISH_MS + 100);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('recovers a slow double-click (251ms-500ms) when the 2nd click lands on the newly mounted popover backdrop over the clock', async () => {
    vi.useFakeTimers();
    render(<ClockWidget />);

    const clock = getClockTrigger();
    vi.spyOn(clock, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 60,
      left: 100,
      top: 60,
      right: 320,
      bottom: 150,
      width: 220,
      height: 90,
      toJSON: () => ({}),
    });

    fireEvent.click(clock, { detail: 1, clientX: 200, clientY: 100 });

    // Advance just past single-click threshold so ActionPopover mounts its full-screen backdrop
    await act(async () => {
      vi.advanceTimersByTime(CLOCK_CLICK_DISTINGUISH_MS + 10);
      await Promise.resolve();
    });

    const dialog = screen.getByRole('dialog');
    const backdrop = dialog.parentElement as HTMLElement;
    expect(backdrop).not.toBeNull();

    // 2nd click lands 100ms later (total ~360ms <= 500ms) on the backdrop right above the clock
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(backdrop, { detail: 1, clientX: 204, clientY: 102 });

    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the calendar popover on single-click and only closes it when clicking outside the clock or after the double-click window', async () => {
    vi.useFakeTimers();
    render(<ClockWidget />);

    const clock = getClockTrigger();
    vi.spyOn(clock, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 60,
      left: 100,
      top: 60,
      right: 320,
      bottom: 150,
      width: 220,
      height: 90,
      toJSON: () => ({}),
    });

    // 1) Single-click opens calendar; clicking outside clock within 500ms only closes popover
    fireEvent.click(clock, { detail: 1, clientX: 200, clientY: 100 });
    await act(async () => {
      vi.advanceTimersByTime(CLOCK_CLICK_DISTINGUISH_MS + 10);
      await Promise.resolve();
    });
    const firstBackdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.click(firstBackdrop, { detail: 1, clientX: 20, clientY: 20 });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');

    // 2) Single-click opens calendar; clicking back on clock after > 500ms only closes popover
    fireEvent.click(clock, { detail: 1, clientX: 200, clientY: 100 });
    await act(async () => {
      vi.advanceTimersByTime(CLOCK_DOUBLE_CLICK_RECOVERY_MS + 100);
      await Promise.resolve();
    });
    const secondBackdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.click(secondBackdrop, { detail: 1, clientX: 200, clientY: 100 });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');
  });

  it('supports immediate Alt+Click mode switching and immediate keyboard Enter calendar toggle', async () => {
    render(<ClockWidget />);
    const clock = getClockTrigger();

    // Keyboard Enter opens calendar immediately without waiting for click disambiguation
    fireEvent.keyDown(clock, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    // Alt+Click switches mode immediately and closes the calendar popover
    fireEvent.click(clock, { altKey: true });
    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('switches to minimal mode via TopBar and returns to widget mode by double-clicking the clock inside App', async () => {
    resetClockStore('widget');
    useAuthStore.setState({
      isAuthenticated: false,
      user: null,
      isLoading: false,
      pendingMerge: null,
    });
    vi.spyOn(useAuthStore.getState(), 'initAuth').mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(<App />);

    const minimalBtn = screen.getByRole('button', { name: '切换极简模式' });
    await user.click(minimalBtn);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');

    const clockInMinimal = getClockTrigger();
    await user.dblClick(clockInMinimal);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
