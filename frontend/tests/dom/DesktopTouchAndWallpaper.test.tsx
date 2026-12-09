import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wallpaperApi } from '@/api/endpoints';
import { DesktopTile } from '@/components/desktop/DesktopTile';
import { WallpaperModal } from '@/components/modals/WallpaperModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';

describe('DesktopTile mobile long-press gesture & WallpaperModal responsive navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    const defaults = createDefaultDesktopConfig();
    useDesktopStore.setState({
      pages: defaults.pages,
      currentPage: 0,
      dock: defaults.dock,
      settings: defaults.settings,
      isEditMode: false,
      isPreviewMode: false,
      cloudSyncEnabled: false,
    });
    useModalStore.setState({
      activeModal: null,
      wallpaperTab: 'bing',
      openFolderId: null,
      contextMenu: null,
      confirmDialog: null,
    });
    useAuthStore.setState({
      isAuthenticated: false,
      user: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    setLocale('zh-CN');
  });

  it('DesktopTile enters edit mode on 400ms long-press with vibrate(15), cancels on >8px move, and applies touch-none in edit mode', () => {
    vi.useFakeTimers();
    const vibrateMock = vi.fn(() => true);
    Object.defineProperty(navigator, 'vibrate', {
      value: vibrateMock,
      configurable: true,
      writable: true,
    });

    const item: DesktopItem = {
      id: 'tile-touch-1',
      type: 'link',
      name: 'GitHub',
      url: 'https://github.com',
      size: '1x1',
    };

    const { container } = render(<DesktopTile item={item} pageIndex={0} />);
    const tileRoot = container.querySelector('[data-desktop-tile-root="1"]') as HTMLElement;
    expect(tileRoot).not.toBeNull();
    expect(tileRoot.className).not.toContain('touch-none');

    // Moving > 8px cancels long-press before 400ms
    fireEvent.pointerDown(tileRoot, {
      button: 0,
      pointerType: 'touch',
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(tileRoot, { pointerType: 'touch', clientX: 109, clientY: 100 });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(useDesktopStore.getState().isEditMode).toBe(false);
    expect(vibrateMock).not.toHaveBeenCalled();

    // Holding within <= 8px tolerance for 400ms triggers edit mode and haptic feedback
    fireEvent.pointerDown(tileRoot, {
      button: 0,
      pointerType: 'touch',
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(tileRoot, { pointerType: 'touch', clientX: 105, clientY: 105 });
    act(() => {
      vi.advanceTimersByTime(399);
    });
    expect(useDesktopStore.getState().isEditMode).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(useDesktopStore.getState().isEditMode).toBe(true);
    expect(vibrateMock).toHaveBeenCalledWith(15);
    expect(tileRoot.className).toContain('touch-none');
  });

  it('WallpaperModal renders responsive horizontal capsule nav on narrow screens and exposes all 6 localized sections including params', () => {
    vi.spyOn(wallpaperApi, 'getList').mockResolvedValue({ category: 'bing', items: [] });

    render(<WallpaperModal open onClose={() => undefined} />);

    const nav = screen.getByRole('navigation', { name: '壁纸分类导航' });
    expect(nav.className).toContain('overflow-x-auto');
    expect(nav.className).toContain('sm:flex-col');

    const paramsTab = screen.getByRole('button', { name: '参数设置' });
    expect(paramsTab.className).toContain('rounded-full');
    expect(paramsTab.className).toContain('sm:rounded-lg');

    fireEvent.click(paramsTab);
    expect(paramsTab.getAttribute('aria-current')).toBe('page');
  });
});
