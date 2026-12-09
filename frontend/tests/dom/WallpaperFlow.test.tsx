import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wallpaperApi } from '@/api/endpoints';
import { BING_ROTATE_DATE_KEY, WallpaperLayer } from '@/components/desktop/WallpaperLayer';
import { WallpaperModal } from '@/components/modals/WallpaperModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';

describe('WallpaperModal request deduplication & WallpaperLayer auto-rotate guard', () => {
  beforeEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    const defaults = createDefaultDesktopConfig();
    useDesktopStore.setState({
      pages: defaults.pages,
      settings: {
        ...defaults.settings,
        wallpaper: {
          ...defaults.settings.wallpaper,
          type: 'gradient',
          value: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 100%)',
          autoRotateBing: true,
        },
      },
      favoriteWallpapers: [],
      isPreviewMode: false,
      cloudSyncEnabled: false,
    });
    useAuthStore.setState({
      isAuthenticated: true,
      user: {
        id: 'user-1',
        username: 'tester',
        nickname: 'Tester',
        email: 'tester@example.com',
        avatar: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });
  });

  afterEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('loads Bing and Favorites once without duplicate requests when switching tabs, sets aria-current="page", and disables autoRotateBing on manual wallpaper selection', async () => {
    const user = userEvent.setup();
    const getListSpy = vi.spyOn(wallpaperApi, 'getList').mockImplementation(async (category) => {
      if (category === 'bing') {
        return {
          category: 'bing',
          items: [
            {
              id: 'bing-1',
              type: 'image',
              title: 'Alpine Lake',
              url: 'https://cdn.example.com/bing-1.jpg',
              thumbnail: 'https://cdn.example.com/bing-1-thumb.jpg',
              category: 'bing',
            },
          ],
        };
      }
      return {
        category: category ?? 'curated',
        items: [
          {
            id: 'curated-1',
            type: 'image',
            title: 'Mountain Dawn',
            url: 'https://cdn.example.com/curated-1.jpg',
            thumbnail: 'https://cdn.example.com/curated-1-thumb.jpg',
            category: category ?? 'curated',
          },
        ],
      };
    });
    const getFavoritesSpy = vi.spyOn(wallpaperApi, 'getFavorites').mockResolvedValue({
      items: [],
    });

    render(<WallpaperModal open onClose={() => undefined} />);

    await waitFor(() => {
      expect(getListSpy).toHaveBeenCalledWith('bing');
      expect(getFavoritesSpy).toHaveBeenCalledTimes(1);
    });

    // Active nav button exposes aria-current="page"
    const bingTab = screen.getByRole('button', { name: /必应每日/ });
    expect(bingTab.getAttribute('aria-current')).toBe('page');

    // Switch to Curated tab -> fetches curated once, does NOT re-fetch bing or favorites
    const curatedTab = screen.getByRole('button', { name: /精选图库/ });
    await user.click(curatedTab);
    expect(curatedTab.getAttribute('aria-current')).toBe('page');
    expect(bingTab.getAttribute('aria-current')).toBeNull();

    await waitFor(() => {
      expect(getListSpy).toHaveBeenCalledWith('curated');
    });

    // Switch back to Bing -> still only 1 bing fetch and 1 favorites fetch!
    await user.click(bingTab);
    const bingCalls = getListSpy.mock.calls.filter(([cat]) => cat === 'bing');
    expect(bingCalls).toHaveLength(1);
    expect(getFavoritesSpy).toHaveBeenCalledTimes(1);

    // Switch to Solid & Gradient tab and manually pick a gradient wallpaper
    const solidTab = screen.getByRole('button', { name: /纯色渐变/ });
    await user.click(solidTab);
    expect(solidTab.getAttribute('aria-current')).toBe('page');

    const applySolidBtn = await screen.findByRole('button', { name: '应用纯色' });
    await user.click(applySolidBtn);

    // Manual non-Bing selection must turn off autoRotateBing and write today's skip marker
    expect(useDesktopStore.getState().settings.wallpaper.autoRotateBing).toBe(false);
    expect(localStorage.getItem(BING_ROTATE_DATE_KEY)).toBeTruthy();
  });

  it('does not overwrite a manually chosen wallpaper with Bing daily auto-rotation', async () => {
    const getListSpy = vi.spyOn(wallpaperApi, 'getList').mockResolvedValue({
      category: 'bing',
      items: [
        {
          id: 'bing-daily-1',
          type: 'image',
          title: 'Bing Daily',
          url: 'https://cdn.example.com/bing-daily.jpg',
          thumbnail: 'https://cdn.example.com/bing-daily-thumb.jpg',
          category: 'bing',
        },
      ],
    });

    render(<WallpaperLayer />);

    // First mount with autoRotateBing: true fetches Bing once
    await waitFor(() => {
      expect(getListSpy).toHaveBeenCalledTimes(1);
      expect(useDesktopStore.getState().settings.wallpaper.value).toBe(
        'https://cdn.example.com/bing-daily.jpg',
      );
    });

    // User manually switches wallpaper value -> WallpaperLayer must NOT re-run Bing auto-rotate
    act(() => {
      useDesktopStore.getState().updateSettings({
        wallpaper: {
          type: 'solid',
          value: '#1e293b',
        },
      });
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(getListSpy).toHaveBeenCalledTimes(1);
    expect(useDesktopStore.getState().settings.wallpaper.type).toBe('solid');
    expect(useDesktopStore.getState().settings.wallpaper.value).toBe('#1e293b');
  });
});
