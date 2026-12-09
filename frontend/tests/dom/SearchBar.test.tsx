import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchApi } from '@/api/endpoints';
import { SearchBar } from '@/components/desktop/SearchBar';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

function resetStoresForSearch() {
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
      searchBar: {
        ...defaults.settings.searchBar,
        visible: true,
        showSuggestions: true,
        showHistory: true,
        autoClearInput: false,
        localSearchFirst: false,
      },
    },
    widgetData: defaults.widgetData,
    isPreviewMode: false,
    cloudSyncEnabled: false,
  });

  useModalStore.setState({
    activeModal: null,
    openFolderId: null,
    contextMenu: null,
    iframePreview: null,
    rescueModalOpen: false,
    highlightedItemId: null,
  });
}

describe('SearchBar real DOM interactions', () => {
  beforeEach(() => {
    resetStoresForSearch();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('types query, fetches online suggestions, navigates with ArrowDown/ArrowUp, and executes selected suggestion on Enter', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const suggestSpy = vi.spyOn(searchApi, 'suggest').mockResolvedValue({
      query: 'vitest',
      engine: 'baidu',
      suggestions: ['vitest testing library', 'vitest happy dom', 'vitest coverage'],
    });

    render(<SearchBar />);

    const input = screen.getByRole('combobox', { name: '搜索网页、本地书签或输入网址' });
    await user.click(input);
    await user.type(input, 'vitest');

    // Wait for debounced suggestion fetch and listbox options to appear
    await waitFor(
      () => {
        expect(suggestSpy).toHaveBeenCalled();
        expect(screen.getByRole('option', { name: 'vitest testing library' })).toBeTruthy();
      },
      { timeout: 2000 },
    );

    const opt0 = screen.getByRole('option', { name: 'vitest testing library' });
    const opt1 = screen.getByRole('option', { name: 'vitest happy dom' });

    // ArrowDown moves selection to first option, then second option
    await user.keyboard('{ArrowDown}');
    expect(opt0.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(opt0.id);

    await user.keyboard('{ArrowDown}');
    expect(opt1.getAttribute('aria-selected')).toBe('true');
    expect(opt0.getAttribute('aria-selected')).toBe('false');
    expect(input.getAttribute('aria-activedescendant')).toBe(opt1.id);

    // ArrowUp moves selection back to first option
    await user.keyboard('{ArrowUp}');
    expect(opt0.getAttribute('aria-selected')).toBe('true');

    // Press Enter to execute the highlighted suggestion
    await user.keyboard('{Enter}');
    expect(openSpy).toHaveBeenCalledTimes(1);
    const openedUrl = String(openSpy.mock.calls[0]?.[0] ?? '');
    expect(openedUrl).toContain(encodeURIComponent('vitest testing library'));
    expect(useDesktopStore.getState().searchHistory[0]).toBe('vitest testing library');
  });

  it('focuses and selects input on global webdesk:focus-search shortcut, and closes on Escape', async () => {
    const user = userEvent.setup();
    vi.spyOn(searchApi, 'suggest').mockResolvedValue({
      query: '',
      engine: 'baidu',
      suggestions: [],
    });

    render(<SearchBar />);

    const input = screen.getByRole('combobox', {
      name: '搜索网页、本地书签或输入网址',
    }) as HTMLInputElement;
    expect(document.activeElement).not.toBe(input);

    // Dispatch global focus shortcut event
    act(() => {
      window.dispatchEvent(new CustomEvent('webdesk:focus-search'));
    });

    await waitFor(() => {
      expect(document.activeElement).toBe(input);
      expect(document.documentElement.dataset.searchFocus).toBe('1');
    });

    await user.type(input, 'hello');
    expect(input.value).toBe('hello');

    // Clear button empties the query while keeping focus on input
    const clearBtn = screen.getByRole('button', { name: '清空输入' });
    await user.click(clearBtn);
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);

    // Escape blurs input and clears focus dataset flag
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(input);
    expect(document.documentElement.dataset.searchFocus).toBe('0');
  });

  it('switches search engines via Tab/Shift+Tab cycling and via engine switcher dropdown', async () => {
    const user = userEvent.setup();
    vi.spyOn(searchApi, 'suggest').mockResolvedValue({
      query: '',
      engine: 'baidu',
      suggestions: [],
    });

    const enabledEngines = useDesktopStore.getState().searchEngines.filter((e) => e.enabled);
    expect(enabledEngines.length).toBeGreaterThanOrEqual(3);

    render(<SearchBar />);

    const input = screen.getByRole('combobox', { name: '搜索网页、本地书签或输入网址' });
    await user.click(input);

    // Tab cycles forward from engine[0] -> engine[1]
    await user.keyboard('{Tab}');
    expect(useDesktopStore.getState().activeEngineId).toBe(enabledEngines[1].id);
    expect(screen.getByText(enabledEngines[1].name)).toBeTruthy();

    // Shift+Tab cycles backward back to engine[0]
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(useDesktopStore.getState().activeEngineId).toBe(enabledEngines[0].id);

    // Click engine switcher trigger button to open dropdown and select engine[2]
    const switcherBtn = screen.getByRole('button', {
      name: new RegExp(`切换搜索引擎（当前：${enabledEngines[0].name}）`),
    });
    await user.click(switcherBtn);
    expect(switcherBtn.getAttribute('aria-expanded')).toBe('true');

    const targetEngineBtn = await screen.findByRole('button', {
      name: new RegExp(enabledEngines[2].name),
    });
    await user.click(targetEngineBtn);

    expect(useDesktopStore.getState().activeEngineId).toBe(enabledEngines[2].id);
    expect(switcherBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(input);
  });

  it('detects direct URL input, pre-selects direct navigation row, and opens URL on Enter', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.spyOn(searchApi, 'suggest').mockResolvedValue({
      query: '',
      engine: 'baidu',
      suggestions: [],
    });

    render(<SearchBar />);

    const input = screen.getByRole('combobox', { name: '搜索网页、本地书签或输入网址' });
    await user.click(input);
    await user.type(input, 'https://github.com/woodnaonly/webdesk');

    const directOption = await screen.findByRole('option', {
      name: /直接访问 https:\/\/github\.com\/woodnaonly\/webdesk/,
    });
    expect(directOption.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{Enter}');
    expect(openSpy).toHaveBeenCalledWith(
      'https://github.com/woodnaonly/webdesk',
      '_blank',
      'noopener,noreferrer',
    );
  });
});
