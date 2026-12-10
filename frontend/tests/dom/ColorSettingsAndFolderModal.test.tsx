import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DomEffectsSync } from '@/components/desktop/DomEffectsSync';
import { FolderModal } from '@/components/desktop/FolderModal';
import { SettingsModal } from '@/components/modals/SettingsModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { resetDomAppearanceCache } from '@/store/desktop/domAppearance';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

describe('FolderModal single-row footer layout & SettingsModal ColorSettingsPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    resetDomAppearanceCache();
    const defaults = createDefaultDesktopConfig();
    useDesktopStore.setState({
      pages: [
        {
          id: 'page-1',
          name: '主页',
          items: [
            {
              id: 'folder-one-row',
              type: 'folder',
              name: '常用工具',
              size: '1x1',
              children: [
                {
                  id: 'child-1',
                  type: 'link',
                  name: 'ChatGPT 批量',
                  size: '1x1',
                  url: 'https://github.com',
                },
                {
                  id: 'child-2',
                  type: 'link',
                  name: 'Temp Mail',
                  size: '1x1',
                  url: 'https://tempmail.example.com',
                },
              ],
            },
          ],
        },
      ],
      currentPage: 0,
      dock: defaults.dock,
      searchEngines: defaults.searchEngines,
      activeEngineId: defaults.searchEngines[0]?.id ?? 'baidu',
      settings: defaults.settings,
      widgetData: defaults.widgetData,
      isEditMode: false,
      isPreviewMode: false,
      cloudSyncEnabled: false,
    });
    useModalStore.setState({
      activeModal: null,
      settingsTab: 'color',
      openFolderId: null,
      contextMenu: null,
      iframePreview: null,
      confirmDialog: null,
    });
  });

  afterEach(() => {
    localStorage.clear();
    resetDomAppearanceCache();
    const root = document.documentElement;
    for (const prop of [
      '--custom-folder-bg',
      '--custom-folder-bg-opacity',
      '--desktop-text-color',
      '--desktop-text-shadow',
      '--folder-text-color',
      '--folder-text-shadow',
      '--text-scale',
      '--search-text-primary',
      '--search-text-secondary',
      '--search-text-muted',
      '--mac-text-primary',
      '--mac-text-secondary',
    ]) {
      root.style.removeProperty(prop);
    }
    root.removeAttribute('data-custom-desktop-text');
    root.removeAttribute('data-folder-dark-text');
    root.removeAttribute('data-text-scale');
  });

  it('pins FolderModal bottom hint to the bottom via flex-col + mt-auto when folder has only one row and applies custom text size', () => {
    useDesktopStore.getState().updateSettings({
      color: {
        folderBgColor: '#1E293B',
        folderBgOpacity: 0.7,
        folderTextColor: '#FEF08A',
        folderTextSize: 15,
        textScale: 120,
      },
    });
    useModalStore.getState().openFolder('folder-one-row');

    render(
      <>
        <DomEffectsSync />
        <FolderModal />
      </>,
    );

    const panel = document.querySelector<HTMLElement>('[data-folder-modal="1"]');
    expect(panel).toBeTruthy();
    expect(panel?.className).toContain('flex-col');

    const hint = screen.getByTestId('folder-modal-hint');
    expect(hint.className).toContain('mt-auto');
    expect(hint.textContent).toContain('支持夹内拖拽排序');
    // (15 - 1) * 1.2 = 16.8 -> 17px
    expect(hint.style.fontSize).toBe('17px');

    const childLabel = screen.getByText('Temp Mail');
    // 15 * 1.2 = 18px
    expect(childLabel.style.fontSize).toBe('18px');

    expect(document.documentElement.style.getPropertyValue('--custom-folder-bg')).toBe(
      'rgba(30, 41, 59, 0.7)',
    );
    expect(document.documentElement.style.getPropertyValue('--folder-text-color')).toBe('#FEF08A');
  });

  it('SettingsModal exposes "颜色设置" tab, updates folder background and global/area text color & size, and resets cleanly', async () => {
    const user = userEvent.setup();
    render(
      <>
        <DomEffectsSync />
        <SettingsModal open onClose={() => undefined} initialTab="color" />
      </>,
    );

    const nav = screen.getByRole('navigation', { name: '设置分类导航' });
    const colorTab = within(nav).getByRole('button', { name: '颜色设置' });
    expect(colorTab.getAttribute('aria-current')).toBe('page');

    // 1. Choose folder background color & adjust opacity
    const folderBgGroup = screen.getByRole('radiogroup', { name: '文件夹背景颜色' });
    await user.click(within(folderBgGroup).getByRole('radio', { name: '选择颜色 #1E293B' }));
    expect(useDesktopStore.getState().settings.color?.folderBgColor).toBe('#1E293B');
    expect(useDesktopStore.getState().settings.color?.folderBgOpacity).toBe(0.55);
    expect(document.documentElement.style.getPropertyValue('--custom-folder-bg')).toBe(
      'rgba(30, 41, 59, 0.55)',
    );

    const opacitySlider = screen.getByRole('slider', { name: '文件夹背景不透明度' });
    fireEvent.change(opacitySlider, { target: { value: '0.8' } });
    expect(useDesktopStore.getState().settings.color?.folderBgOpacity).toBe(0.8);
    expect(document.documentElement.style.getPropertyValue('--custom-folder-bg')).toBe(
      'rgba(30, 41, 59, 0.8)',
    );

    // 2. Choose global text color -> syncs desktop, icon, clock, and folder text
    const globalTextGroup = screen.getByRole('radiogroup', { name: '全局文字颜色' });
    await user.click(within(globalTextGroup).getByRole('radio', { name: '选择颜色 #1F2937' }));
    expect(useDesktopStore.getState().settings.color?.textColor).toBe('#1F2937');
    expect(useDesktopStore.getState().settings.icon.nameColor).toBe('#1F2937');
    expect(useDesktopStore.getState().settings.clock.color).toBe('#1F2937');
    expect(document.documentElement.getAttribute('data-custom-desktop-text')).toBe('1');
    expect(document.documentElement.style.getPropertyValue('--desktop-text-color')).toBe('#1F2937');

    // 3. Choose global text size preset (115%)
    await user.click(screen.getByRole('button', { name: '偏大 (115%)' }));
    expect(useDesktopStore.getState().settings.color?.textScale).toBe(115);
    expect(document.documentElement.getAttribute('data-text-scale')).toBe('1');
    expect(document.documentElement.style.getPropertyValue('--text-scale')).toBe('1.15');

    // 4. Customize folder text size, search text color, and UI text color
    const folderSizeSlider = screen.getByRole('slider', { name: '文件夹文字大小' });
    fireEvent.change(folderSizeSlider, { target: { value: '16' } });
    expect(useDesktopStore.getState().settings.color?.folderTextSize).toBe(16);

    const searchTextGroup = screen.getByRole('radiogroup', { name: '搜索栏文字颜色' });
    await user.click(within(searchTextGroup).getByRole('radio', { name: '选择颜色 #0F172A' }));
    expect(document.documentElement.style.getPropertyValue('--search-text-primary')).toBe(
      '#0F172A',
    );

    const uiTextGroup = screen.getByRole('radiogroup', { name: '设置与弹窗文字颜色' });
    await user.click(within(uiTextGroup).getByRole('radio', { name: '选择颜色 #0EA5E9' }));
    expect(document.documentElement.style.getPropertyValue('--mac-text-primary')).toBe('#0EA5E9');

    // 5. Reset all color & size settings
    await user.click(screen.getByRole('button', { name: '恢复全部默认' }));
    expect(useDesktopStore.getState().settings.color).toBeUndefined();
    expect(useDesktopStore.getState().settings.icon.nameColor).toBe('#ffffff');
    expect(useDesktopStore.getState().settings.icon.nameFontSize).toBe(12);
    expect(useDesktopStore.getState().settings.clock.color).toBe('#ffffff');
    expect(useDesktopStore.getState().settings.clock.fontSize).toBe(62);
    expect(document.documentElement.getAttribute('data-text-scale')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--custom-folder-bg')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--mac-text-primary')).toBe('');
  });
});
