import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { TileIconVisual } from '@/components/desktop/TileVisual';
import { ToastContainer } from '@/components/desktop/ToastContainer';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import {
  GUEST_CONFIG_STORAGE_KEY,
  rehydrateDesktopStoreFromStorage,
  useDesktopStore,
} from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

describe('App cold start, layout toggle, deferred rehydrate, ToastContainer, and TileVisual', () => {
  beforeEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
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
        layout: {
          ...defaults.settings.layout,
          mode: 'widget',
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
      isPreviewMode: false,
      cloudSyncEnabled: false,
      boundUserId: null,
    });
    useAuthStore.setState({
      isAuthenticated: false,
      user: null,
      isLoading: false,
      pendingMerge: null,
    });
    useModalStore.setState({
      activeModal: null,
      openFolderId: null,
      contextMenu: null,
      iframePreview: null,
      confirmDialog: null,
      rescueModalOpen: false,
    });
  });

  afterEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('mounts a single desktop <main> tree without double-mounting DesktopDndCoordinator and switches layouts cleanly', async () => {
    // Prevent real auth network probe during App mount
    vi.spyOn(useAuthStore.getState(), 'initAuth').mockResolvedValue(undefined);

    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelectorAll('main')).toHaveLength(1);
    });
    expect(screen.getAllByRole('combobox', { name: '搜索网页、本地书签或输入网址' })).toHaveLength(
      1,
    );

    // Switch layout from widget -> minimal and back without duplicating desktop trees
    act(() => {
      useDesktopStore.getState().toggleLayoutMode();
    });
    expect(useDesktopStore.getState().settings.layout.mode).toBe('minimal');
    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(screen.getAllByRole('combobox', { name: '搜索网页、本地书签或输入网址' })).toHaveLength(
      1,
    );

    act(() => {
      useDesktopStore.getState().toggleLayoutMode();
    });
    expect(useDesktopStore.getState().settings.layout.mode).toBe('widget');
    expect(container.querySelectorAll('main')).toHaveLength(1);
  });

  it('rehydrateDesktopStoreFromStorage reloads updated localStorage config and applies DOM appearance', () => {
    const customConfig = createDefaultDesktopConfig();
    customConfig.pages = [
      {
        id: 'rehydrated-page',
        name: '已恢复主页',
        items: [
          {
            id: 'rehydrated-item-1',
            type: 'link',
            name: 'Rehydrated Docs',
            url: 'https://docs.example.com',
            size: '1x1',
          },
        ],
      },
    ];
    customConfig.settings.layout.theme = 'dark';
    localStorage.setItem(GUEST_CONFIG_STORAGE_KEY, JSON.stringify(customConfig));

    const loaded = rehydrateDesktopStoreFromStorage();

    expect(loaded.pages[0]?.id).toBe('rehydrated-page');
    expect(useDesktopStore.getState().pages[0]?.items[0]?.name).toBe('Rehydrated Docs');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('keeps ToastContainer aria-live region mounted even when there are zero active toasts', () => {
    const { container } = render(<ToastContainer />);
    const liveRegion = container.querySelector('[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion?.getAttribute('aria-atomic')).toBe('false');
  });

  it('applies CSS linear-gradient via background style on link tiles', () => {
    const gradient = 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)';
    const { container } = render(
      <TileIconVisual
        id="grad-link-1"
        type="link"
        name="Gradient App"
        url="https://example.com"
        bgColor={gradient}
        size={64}
        borderRadius={16}
      />,
    );

    const tileBox = container.firstElementChild as HTMLElement | null;
    expect(tileBox).not.toBeNull();
    expect(tileBox?.style.background).toContain('linear-gradient');
  });
});
