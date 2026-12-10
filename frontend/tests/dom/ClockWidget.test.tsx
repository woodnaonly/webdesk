import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { widgetApi } from '@/api/endpoints';
import App from '@/App';
import {
  CLOCK_CLICK_DISTINGUISH_MS,
  CLOCK_DOUBLE_CLICK_RECOVERY_MS,
  ClockWidget,
  OPEN_CLOCK_ZONES_POPOVER_EVENT,
} from '@/components/widgets/ClockWidget';
import { SUN_TIMES_STORAGE_KEY } from '@/components/widgets/weatherCache';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { WeatherResponse } from '@/types';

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

function makeMockWeather(city: string, temp: number, maxTemp: number): WeatherResponse {
  return {
    city,
    country: 'Test',
    lat: 22.82,
    lon: 108.37,
    temperature: temp,
    feelsLike: temp,
    humidity: 55,
    windSpeed: 10,
    weatherCode: 2,
    conditionText: '多云',
    icon: 'partly-cloudy',
    daily: [
      {
        date: '2026-12-10',
        tempMax: maxTemp,
        tempMin: temp - 4,
        weatherCode: 2,
        conditionText: '多云',
        sunrise: '06:45',
        sunset: '18:30',
      },
      {
        date: '2026-12-11',
        tempMax: maxTemp + 2,
        tempMin: temp - 2,
        weatherCode: 0,
        conditionText: '晴',
        sunrise: '06:46',
        sunset: '18:31',
      },
    ],
    updatedAt: '2026-12-10T07:00:00Z',
    isFallback: false,
  };
}

describe('ClockWidget multi-timezone & multi-region side-by-side cards', () => {
  beforeEach(async () => {
    localStorage.clear();
    setLocale('zh-CN');
    resetClockStore('widget');
    await import('@/components/widgets/CalendarTodoPopover');
    await import('@/components/widgets/clock/ClockZonesPopover');
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('renders equal side-by-side glass cards with independent weather, keeps sunset sun-times isolated, and stays multi-card in minimal mode', async () => {
    vi.spyOn(widgetApi, 'getWeather').mockImplementation(async (params) => {
      if (params?.city === '南宁') return makeMockWeather('南宁', 17, 19);
      if (params?.city === '纽约') return makeMockWeather('纽约', 5, 8);
      return makeMockWeather(params?.city || '北京', 12, 16);
    });

    useDesktopStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        clock: {
          ...prev.settings.clock,
          showGreeting: true,
          showNaturalWeather: true,
          zones: [
            {
              id: 'z-cn',
              timezone: 'Asia/Shanghai',
              label: '办公地',
              weatherCity: '南宁',
            },
            {
              id: 'z-ny',
              timezone: 'America/New_York',
              weatherCity: '纽约',
            },
            {
              id: 'z-utc',
              timezone: 'UTC',
            },
          ],
        },
      },
    }));

    const user = userEvent.setup();
    render(<ClockWidget />);

    expect(screen.getByTestId('clock-multi-zone-strip')).toBeTruthy();
    const cnCard = screen.getByTestId('clock-zone-card-z-cn');
    const nyCard = screen.getByTestId('clock-zone-card-z-ny');
    const utcCard = screen.getByTestId('clock-zone-card-z-utc');

    // Weather resolves independently per card: 南宁 prefixed because label is 办公地; 纽约 matches card label; UTC has no weather
    await waitFor(() => {
      expect(cnCard.textContent).toContain('南宁 · 当前多云 17°C');
      expect(nyCard.textContent).toContain('当前多云 5°C');
    });
    expect(nyCard.textContent).not.toContain('纽约 · 当前多云');
    expect(utcCard.textContent).not.toContain('当前多云');

    // Multi-zone clock weather fetches must NOT overwrite global sunset theme cache
    expect(localStorage.getItem(SUN_TIMES_STORAGE_KEY)).toBeNull();

    // Changing global widgetData.weatherCity must NOT alter decoupled clock zone weather
    act(() => {
      useDesktopStore.getState().setWeatherCity('哈尔滨');
    });
    expect(cnCard.textContent).toContain('南宁 · 当前多云 17°C');

    // Double-clicking any card switches to minimal mode while preserving multi-zone cards
    await user.dblClick(nyCard);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');
    expect(screen.getByTestId('clock-multi-zone-strip')).toBeTruthy();
  });

  it('opens CalendarTodoPopover targeting the clicked card timezone and supports managing zones via quick popover', async () => {
    useDesktopStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        clock: {
          ...prev.settings.clock,
          showNaturalWeather: false,
          zones: [
            { id: 'z-local', timezone: 'local' },
            { id: 'z-ny', timezone: 'America/New_York' },
          ],
        },
      },
    }));

    const user = userEvent.setup();
    render(<ClockWidget />);

    // Single-click New York card opens calendar popover tagged with 纽约
    const nyCard = screen.getByTestId('clock-zone-card-z-ny');
    fireEvent.keyDown(nyCard, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('calendar-timezone-badge').textContent).toBe('纽约');
    });

    // Open quick multi-zone management popover via hover button
    const manageBtn = screen.getByTestId('clock-zones-manage-btn');
    await user.click(manageBtn);

    await waitFor(() => {
      expect(screen.getByText('多时区与地区')).toBeTruthy();
    });

    // Add London timezone via quick popover
    await user.click(screen.getByRole('button', { name: /添加时区/ }));
    await user.click(screen.getByRole('button', { name: /伦敦/ }));

    expect(useDesktopStore.getState().settings.clock.zones?.length).toBe(3);
    expect(screen.getByTestId('clock-zone-card-tz-europe-london')).toBeTruthy();
  });

  it('shows region badge in single-zone mode when configured to a non-local timezone and responds to context menu manage event', async () => {
    useDesktopStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        clock: {
          ...prev.settings.clock,
          showNaturalWeather: false,
          zones: [{ id: 'z-tokyo', timezone: 'Asia/Tokyo' }],
        },
      },
    }));

    render(<ClockWidget />);

    expect(screen.queryByTestId('clock-multi-zone-strip')).toBeNull();
    expect(screen.getByTestId('clock-single-region-badge').textContent).toContain('东京');

    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_CLOCK_ZONES_POPOVER_EVENT));
    });

    await waitFor(() => {
      expect(screen.getByText('多时区与地区')).toBeTruthy();
    });
  });

  it('opens configured external weather site on natural weather brief click without opening calendar or toggling minimal mode', async () => {
    vi.spyOn(widgetApi, 'getWeather').mockImplementation(async (params) => {
      if (params?.city === '南宁') return makeMockWeather('南宁', 17, 19);
      return makeMockWeather(params?.city || '北京', 12, 16);
    });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    // 1. Single-zone default (Bing weather)
    useDesktopStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        clock: {
          ...prev.settings.clock,
          showGreeting: true,
          showNaturalWeather: true,
          zones: [{ id: 'z-local', timezone: 'local', weatherCity: '南宁' }],
        },
      },
    }));

    const user = userEvent.setup();
    render(<ClockWidget />);

    const singleWeatherBtn = await waitFor(() => {
      const btn = document.querySelector(
        '[data-clock-weather-link="1"]',
      ) as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });

    await user.click(singleWeatherBtn);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      `https://cn.bing.com/search?q=${encodeURIComponent('南宁天气')}`,
      '_blank',
      'noopener,noreferrer',
    );

    // Must NOT open calendar popover after single-click distinguish delay
    await new Promise((r) => window.setTimeout(r, CLOCK_CLICK_DISTINGUISH_MS + 60));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Double-clicking the weather link must NOT toggle minimal mode
    await user.dblClick(singleWeatherBtn);
    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');

    // 2. Respects clock.weatherExternalProvider (custom template) in multi-zone mode
    act(() => {
      useDesktopStore.getState().updateSettings({
        clock: {
          weatherExternalProvider: 'custom',
          weatherExternalUrl: 'https://weather.example.com/{city}?lat={lat}&lon={lon}',
          zones: [
            { id: 'z-cn', timezone: 'Asia/Shanghai', label: '办公地', weatherCity: '南宁' },
            { id: 'z-ny', timezone: 'America/New_York', weatherCity: '北京' },
          ],
        },
      });
    });

    openSpy.mockClear();
    const cnCard = screen.getByTestId('clock-zone-card-z-cn');
    const cnWeatherBtn = await waitFor(() => {
      const btn = cnCard.querySelector('[data-clock-weather-link="1"]') as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    await user.click(cnWeatherBtn);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      `https://weather.example.com/${encodeURIComponent('南宁')}?lat=22.8200&lon=108.3700`,
      '_blank',
      'noopener,noreferrer',
    );
  });
});
