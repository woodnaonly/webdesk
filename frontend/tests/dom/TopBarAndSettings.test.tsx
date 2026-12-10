import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EXTENSION_STORAGE_KEYS } from '@webdesk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi, searchApi } from '@/api/endpoints';
import { TopBar } from '@/components/desktop/TopBar';
import { AuthModal } from '@/components/modals/AuthModal';
import { ConfirmDialogModal } from '@/components/modals/ConfirmDialogModal';
import { SettingsModal } from '@/components/modals/SettingsModal';
import { AccountSessionsPanel } from '@/components/modals/auth/AccountSessionsPanel';
import { QuickTranslateWidget } from '@/components/widgets/QuickTranslateWidget';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { LOCALE_STORAGE_KEY, setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

describe('TopBar A11y, SettingsModal i18n/version, AccountSessionsPanel, and QuickTranslateWidget IME', () => {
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
      settings: defaults.settings,
      widgetData: defaults.widgetData,
      isEditMode: false,
      isPreviewMode: false,
      cloudSyncEnabled: false,
    });
    useAuthStore.setState({
      isAuthenticated: true,
      user: {
        id: 'u-1',
        username: 'alice',
        nickname: 'Alice',
        email: 'alice@example.com',
        avatar: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      isLoading: false,
      pendingMerge: null,
    });
    useModalStore.setState({
      activeModal: null,
      settingsTab: 'layout',
      openFolderId: null,
      contextMenu: null,
      iframePreview: null,
      confirmDialog: null,
    });
  });

  afterEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('TopBar mobile menu supports ArrowDown/ArrowUp/Home/End/Escape keyboard navigation and focus restoration', async () => {
    const user = userEvent.setup();
    render(<TopBar />);

    const moreBtn = screen.getByRole('button', { name: '更多操作' });
    await user.click(moreBtn);

    const menu = screen.getByRole('menu', { name: '更多操作' });
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items.length).toBeGreaterThanOrEqual(4);

    // Auto-focuses first menu item on open
    await waitFor(() => {
      expect(document.activeElement).toBe(items[0]);
    });

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);

    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);

    // Escape closes menu and restores focus to trigger button
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: '更多操作' })).toBeNull();
    expect(document.activeElement).toBe(moreBtn);
  });

  it('TopBar places account/sync/extensions/admin on top-left, view/free-lock controls on top-right, and hides top-left in preview mode', async () => {
    const uaSpy = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36',
      );
    try {
      useAuthStore.setState((prev) => ({
        ...prev,
        isAuthenticated: true,
        user: prev.user ? { ...prev.user, role: 'admin' } : null,
      }));
      useDesktopStore.setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p, idx) => (idx === 0 ? { ...p, layoutMode: 'free' } : p)),
      }));

      render(<TopBar />);

      const leftBar = screen.getByTestId('topbar-left');
      const rightBar = screen.getByTestId('topbar-right');
      expect(leftBar.getAttribute('data-system-keepout')).toBe('topbar-left');
      expect(rightBar.getAttribute('data-system-keepout')).toBe('topbar-right');

      // Left bar order: [Account/Avatar, Cloud Sync, Extensions, Admin]
      const leftLabels = Array.from(leftBar.querySelectorAll<HTMLElement>('button, a')).map(
        (el) => el.getAttribute('aria-label') || el.textContent?.trim(),
      );
      expect(leftLabels).toEqual([
        'Alice — 个人中心',
        '点击立即同步',
        '扩展管理',
        '打开 WebDesk 后台管理控制台',
      ]);

      // Right bar desktop controls order: [Free Lock, Icon Labels, Minimal Mode, More trigger]
      const rightLabels = Array.from(rightBar.querySelectorAll<HTMLElement>('button')).map(
        (el) => el.getAttribute('aria-label') || el.textContent?.trim(),
      );
      expect(rightLabels).toEqual([
        '锁定本页自由布局',
        '隐藏桌面图标名称',
        '切换极简模式',
        '更多操作',
      ]);

      // In sandbox preview mode, top-left bar is hidden to avoid colliding with PreviewBanner
      act(() => {
        useDesktopStore.setState({ isPreviewMode: true });
      });
      expect(screen.queryByTestId('topbar-left')).toBeNull();
      expect(screen.getByTestId('topbar-right')).toBeTruthy();

      // Mobile menu also omits cloud sync / extensions / admin during sandbox preview
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: '更多操作' }));
      const previewMenu = screen.getByRole('menu', { name: '更多操作' });
      expect(within(previewMenu).queryByRole('menuitem', { name: '云同步' })).toBeNull();
      expect(within(previewMenu).queryByRole('menuitem', { name: '扩展管理' })).toBeNull();
      expect(within(previewMenu).queryByRole('menuitem', { name: '管理后台' })).toBeNull();
      expect(within(previewMenu).getByRole('menuitem', { name: '锁定本页自由布局' })).toBeTruthy();
    } finally {
      uaSpy.mockRestore();
    }
  });

  it('TopBar free-layout lock toggle appears only on free pages in widget mode, syncs with page.layoutLocked, and folds lock + cloud sync into mobile menu', async () => {
    const user = userEvent.setup();
    const originalSyncNow = useDesktopStore.getState().syncNow;
    const syncNowSpy = vi.fn().mockResolvedValue(undefined);
    useDesktopStore.setState((prev) => ({
      ...prev,
      syncNow: syncNowSpy,
      pages: [
        { ...prev.pages[0], layoutMode: undefined, layoutLocked: undefined },
        { id: 'page-2', name: '第 2 页', items: [] },
      ],
      currentPage: 0,
    }));

    try {
      render(<TopBar />);

      // Grid page -> lock toggle hidden
      expect(screen.queryByTestId('topbar-free-lock-toggle')).toBeNull();

      // Switch page 0 to free layout -> lock toggle appears unlocked
      act(() => {
        useDesktopStore.getState().setPageLayoutMode(0, 'free');
      });
      const lockBtn = screen.getByTestId('topbar-free-lock-toggle');
      expect(lockBtn.getAttribute('aria-pressed')).toBe('false');
      expect(lockBtn.getAttribute('data-desktop-topbar-pill')).toBe('1');
      expect(lockBtn.textContent).toContain('锁定');

      // Click to lock current page
      await user.click(lockBtn);
      expect(useDesktopStore.getState().pages[0].layoutLocked).toBe(true);
      expect(lockBtn.getAttribute('aria-pressed')).toBe('true');
      expect(lockBtn.textContent).toContain('已锁定');

      // Switch to minimal mode -> lock toggle hidden even while page 0 is free
      act(() => {
        useDesktopStore.getState().toggleLayoutMode();
      });
      expect(screen.queryByTestId('topbar-free-lock-toggle')).toBeNull();

      // Return to widget mode -> lock toggle reappears still locked
      act(() => {
        useDesktopStore.getState().toggleLayoutMode();
      });
      expect(screen.getByTestId('topbar-free-lock-toggle').getAttribute('aria-pressed')).toBe(
        'true',
      );

      // Narrow-screen More menu exposes both free lock toggle and cloud sync
      await user.click(screen.getByRole('button', { name: '更多操作' }));
      const menu = screen.getByRole('menu', { name: '更多操作' });
      const menuLockItem = within(menu).getByRole('menuitem', { name: '解锁本页自由布局' });
      const menuSyncItem = within(menu).getByRole('menuitem', { name: '云同步' });
      expect(menuSyncItem).toBeTruthy();

      await user.click(menuLockItem);
      expect(useDesktopStore.getState().pages[0].layoutLocked).toBeUndefined();

      await user.click(screen.getByRole('button', { name: '更多操作' }));
      await user.click(
        within(screen.getByRole('menu', { name: '更多操作' })).getByRole('menuitem', {
          name: '云同步',
        }),
      );
      expect(syncNowSpy).toHaveBeenCalledTimes(1);

      // Switching to grid page 2 hides lock toggle again
      act(() => {
        useDesktopStore.getState().setCurrentPage(1);
      });
      expect(screen.queryByTestId('topbar-free-lock-toggle')).toBeNull();
    } finally {
      useDesktopStore.setState({ syncNow: originalSyncNow });
    }
  });

  it('SettingsModal marks active tab with aria-current="page", switches zh-CN/en-US live, exposes tabSwitchEngine toggle, and renders injected app version', async () => {
    const user = userEvent.setup();
    render(<SettingsModal open onClose={() => undefined} />);

    // Active tab ("界面与布局") has aria-current="page"
    const layoutTab = screen.getByRole('button', { name: /界面与布局/ });
    expect(layoutTab.getAttribute('aria-current')).toBe('page');

    // Switch language to English
    const enRadio = screen.getByRole('radio', { name: 'English' });
    await user.click(enRadio);

    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Appearance & Layout/ })).toBeTruthy();

    // Switch back to Simplified Chinese
    const zhRadio = screen.getByRole('radio', { name: '简体中文' });
    await user.click(zhRadio);
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(screen.getByRole('dialog', { name: '设置' })).toBeTruthy();

    // Verify SearchBar tabSwitchEngine toggle defaults to false and can be toggled on
    const nav = screen.getByRole('navigation', { name: '设置分类导航' });
    await user.click(within(nav).getByRole('button', { name: '搜索栏' }));
    const tabSwitch = await screen.findByRole('switch', { name: '允许 Tab 键切换搜索引擎' });
    expect(tabSwitch.getAttribute('aria-checked')).toBe('false');
    await user.click(tabSwitch);
    expect(useDesktopStore.getState().settings.searchBar.tabSwitchEngine).toBe(true);

    // Verify About panel renders injected version (not hardcoded v1.2.0)
    await user.click(within(nav).getByRole('button', { name: '关于 WebDesk' }));
    const expectedVersion = `v${__WEBDESK_APP_VERSION__}`;
    expect(await screen.findByText(new RegExp(expectedVersion))).toBeTruthy();
  });

  it('AuthModal Devices tab lists signed-in sessions, revokes single device, and revokes all other devices', async () => {
    const user = userEvent.setup();
    const getSessionsSpy = vi.spyOn(authApi, 'getSessions').mockResolvedValue({
      items: [
        {
          id: 'sess-current',
          deviceLabel: 'Chrome · Windows',
          userAgent: 'Mozilla/5.0 Chrome',
          ipPrefix: '192.168.1.0/24',
          createdAt: '2026-04-01T08:00:00.000Z',
          lastSeenAt: '2026-04-02T09:00:00.000Z',
          expiresAt: '2026-05-01T08:00:00.000Z',
          isCurrent: true,
        },
        {
          id: 'sess-phone',
          deviceLabel: 'Safari · iOS',
          userAgent: 'Mozilla/5.0 iPhone Safari',
          ipPrefix: '10.0.0.0/24',
          createdAt: '2026-03-30T08:00:00.000Z',
          lastSeenAt: '2026-04-01T21:00:00.000Z',
          expiresAt: '2026-04-30T08:00:00.000Z',
          isCurrent: false,
        },
        {
          id: 'sess-laptop',
          deviceLabel: 'Firefox · macOS',
          userAgent: 'Mozilla/5.0 Firefox',
          ipPrefix: '172.16.0.0/24',
          createdAt: '2026-03-29T08:00:00.000Z',
          lastSeenAt: '2026-04-01T15:00:00.000Z',
          expiresAt: '2026-04-29T08:00:00.000Z',
          isCurrent: false,
        },
      ],
    });
    const revokeOneSpy = vi
      .spyOn(authApi, 'revokeSession')
      .mockResolvedValue({ deleted: true, id: 'sess-phone' });
    const revokeOthersSpy = vi
      .spyOn(authApi, 'revokeOtherSessions')
      .mockResolvedValue({ revokedCount: 1 });

    const ConfirmHost = () => {
      const confirmDialog = useModalStore((s) => s.confirmDialog);
      const closeConfirmDialog = useModalStore((s) => s.closeConfirmDialog);
      return <ConfirmDialogModal request={confirmDialog} onClose={closeConfirmDialog} />;
    };

    render(
      <>
        <AuthModal open onClose={() => undefined} />
        <ConfirmHost />
      </>,
    );

    const devicesTab = screen.getByRole('tab', { name: /登录设备/ });
    await user.click(devicesTab);

    await waitFor(() => {
      expect(getSessionsSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Chrome · Windows')).toBeTruthy();
      expect(screen.getByText('当前设备')).toBeTruthy();
      expect(screen.getByText('Safari · iOS')).toBeTruthy();
      expect(screen.getByText('Firefox · macOS')).toBeTruthy();
    });

    // Kick single non-current device
    const kickButtons = screen.getAllByRole('button', { name: '踢下线' });
    expect(kickButtons).toHaveLength(2);
    await user.click(kickButtons[0]);

    await waitFor(() => {
      expect(revokeOneSpy).toHaveBeenCalledWith('sess-phone');
      expect(screen.queryByText('Safari · iOS')).toBeNull();
    });

    // Clicking "退出其他所有设备" opens ConfirmDialogModal instead of revoking immediately
    const revokeAllBtn = screen.getByRole('button', { name: /退出其他所有设备/ });
    await user.click(revokeAllBtn);
    expect(revokeOthersSpy).not.toHaveBeenCalled();

    const alertDialog = await screen.findByRole('alertdialog', { name: '退出其他所有设备' });
    expect(alertDialog).toBeTruthy();

    // Cancelling keeps the remaining session intact
    const cancelBtn = within(alertDialog).getByRole('button', { name: '取消' });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });
    await user.click(cancelBtn);
    expect(revokeOthersSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Firefox · macOS')).toBeTruthy();

    // Confirming revokes all other devices
    await user.click(revokeAllBtn);
    const confirmDialog = await screen.findByRole('alertdialog', { name: '退出其他所有设备' });
    await user.click(within(confirmDialog).getByRole('button', { name: '确认退出其他设备' }));

    await waitFor(() => {
      expect(revokeOthersSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Firefox · macOS')).toBeNull();
      expect(screen.getByText('Chrome · Windows')).toBeTruthy();
    });
  });

  it('AccountSessionsPanel ignores stale confirm & in-flight revokeOtherSessions after unmount without cross-talk', async () => {
    const user = userEvent.setup();
    vi.spyOn(authApi, 'getSessions').mockResolvedValue({
      items: [
        {
          id: 'sess-current',
          deviceLabel: 'Chrome · Windows',
          userAgent: 'Mozilla/5.0 Chrome',
          ipPrefix: '192.168.1.0/24',
          createdAt: '2026-04-01T08:00:00.000Z',
          lastSeenAt: '2026-04-02T09:00:00.000Z',
          expiresAt: '2026-05-01T08:00:00.000Z',
          isCurrent: true,
        },
        {
          id: 'sess-other',
          deviceLabel: 'Safari · iPad',
          userAgent: 'Mozilla/5.0 iPad Safari',
          ipPrefix: '10.0.0.0/24',
          createdAt: '2026-03-30T08:00:00.000Z',
          lastSeenAt: '2026-04-01T21:00:00.000Z',
          expiresAt: '2026-04-30T08:00:00.000Z',
          isCurrent: false,
        },
      ],
    });

    const onSuccessA = vi.fn();
    const onErrorA = vi.fn();
    const revokeOthersSpy = vi.spyOn(authApi, 'revokeOtherSessions');

    // Case 1: Panel unmounts BEFORE user confirms the opened ConfirmDialogModal
    const firstRender = render(<AccountSessionsPanel onSuccess={onSuccessA} onError={onErrorA} />);
    await screen.findByText('Safari · iPad');

    await user.click(screen.getByRole('button', { name: /退出其他所有设备/ }));
    const pendingConfirm = useModalStore.getState().confirmDialog;
    expect(pendingConfirm).not.toBeNull();

    firstRender.unmount();
    pendingConfirm?.onConfirm();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(revokeOthersSpy).not.toHaveBeenCalled();
    expect(onSuccessA).not.toHaveBeenCalled();
    expect(onErrorA).not.toHaveBeenCalled();

    // Case 2: Panel unmounts WHILE revokeOtherSessions() is in-flight
    useModalStore.setState({ confirmDialog: null });
    const deferred: { resolve: ((val: { revokedCount: number }) => void) | null } = {
      resolve: null,
    };
    revokeOthersSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const onSuccessB = vi.fn();
    const onErrorB = vi.fn();
    const secondRender = render(<AccountSessionsPanel onSuccess={onSuccessB} onError={onErrorB} />);
    await screen.findByText('Safari · iPad');

    await user.click(screen.getByRole('button', { name: /退出其他所有设备/ }));
    useModalStore.getState().confirmDialog?.onConfirm();

    await waitFor(() => {
      expect(revokeOthersSpy).toHaveBeenCalledTimes(1);
    });

    secondRender.unmount();
    deferred.resolve?.({ revokedCount: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onSuccessB).not.toHaveBeenCalled();
    expect(onErrorB).not.toHaveBeenCalled();
  });

  it('QuickTranslateWidget blocks Enter during IME composition and translates on normal Enter', async () => {
    const user = userEvent.setup();
    const translateSpy = vi.spyOn(searchApi, 'translate').mockResolvedValue({
      text: '你好',
      translatedText: 'Hello',
      detectedLang: 'zh',
      targetLang: 'en',
      provider: 'google',
      fallbackUsed: false,
      externalLinks: {
        baidu: 'https://fanyi.baidu.com',
        google: 'https://translate.google.com',
        deepl: 'https://www.deepl.com/translator',
        youdao: 'https://fanyi.youdao.com',
      },
    });

    render(
      <QuickTranslateWidget
        item={{
          id: 'w-translate-1',
          type: 'widget',
          widgetType: 'translate',
          name: '快捷翻译',
          size: '2x2',
        }}
        width={200}
        height={200}
      />,
    );

    const textarea = screen.getByPlaceholderText('输入中文或英文，回车翻译...');
    await user.click(textarea);
    await user.type(textarea, '你好');

    // IME composing Enter must NOT trigger translate API
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(translateSpy).not.toHaveBeenCalled();

    // Non-composing Enter triggers translate API
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: false });
    await waitFor(() => {
      expect(translateSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Hello')).toBeTruthy();
    });
  });

  it('SettingsModal shows browser context menu switch only in extension runtime and syncs live with chrome.storage', async () => {
    const user = userEvent.setup();

    // 1. In standard web mode (no chrome.runtime.id), browser context menu section stays hidden
    const webView = render(<SettingsModal open onClose={() => undefined} initialTab="openMode" />);
    expect(screen.queryByRole('switch', { name: '在浏览器右键菜单中显示 WebDesk' })).toBeNull();
    webView.unmount();

    // 2. In browser extension runtime, switch renders, persists to chrome.storage.local, and reacts to external updates
    const localStore = new Map<string, unknown>();
    const storageListeners = new Set<
      (
        changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
        areaName: string,
      ) => void
    >();
    const prevChrome = (globalThis as Record<string, unknown>).chrome;
    (globalThis as Record<string, unknown>).chrome = {
      runtime: { id: 'webdesk-settings-ext-test' },
      storage: {
        local: {
          get: vi.fn(
            (keys: string | string[] | null, cb?: (items: Record<string, unknown>) => void) => {
              const out: Record<string, unknown> = {};
              const list =
                keys === null ? Array.from(localStore.keys()) : Array.isArray(keys) ? keys : [keys];
              for (const k of list) {
                if (localStore.has(k)) out[k] = localStore.get(k);
              }
              cb?.(out);
              return Promise.resolve(out);
            },
          ),
          set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
            for (const [k, v] of Object.entries(items)) localStore.set(k, v);
            cb?.();
            return Promise.resolve();
          }),
        },
        onChanged: {
          addListener: vi.fn(
            (
              fn: (
                changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
                areaName: string,
              ) => void,
            ) => {
              storageListeners.add(fn);
            },
          ),
          removeListener: vi.fn(
            (
              fn: (
                changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
                areaName: string,
              ) => void,
            ) => {
              storageListeners.delete(fn);
            },
          ),
        },
      },
    };

    try {
      render(<SettingsModal open onClose={() => undefined} initialTab="openMode" />);

      const ctxSwitch = await screen.findByRole('switch', {
        name: '在浏览器右键菜单中显示 WebDesk',
      });
      expect(ctxSwitch.getAttribute('aria-checked')).toBe('true');

      await user.click(ctxSwitch);
      await waitFor(() => {
        expect(localStore.get(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED)).toBe(false);
        expect(ctxSwitch.getAttribute('aria-checked')).toBe('false');
      });

      // Simulate toggle from Options page via storage.onChanged
      localStore.set(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED, true);
      for (const listener of storageListeners) {
        listener(
          {
            [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: { oldValue: false, newValue: true },
          },
          'local',
        );
      }
      await waitFor(() => {
        expect(ctxSwitch.getAttribute('aria-checked')).toBe('true');
      });
    } finally {
      if (prevChrome === undefined) {
        Reflect.deleteProperty(globalThis, 'chrome');
      } else {
        (globalThis as Record<string, unknown>).chrome = prevChrome;
      }
    }
  });

  it('LayoutAdvancedSection defaults potatoMode selection to 始终关闭 ("off") and allows switching', async () => {
    const user = userEvent.setup();
    render(<SettingsModal open onClose={() => undefined} initialTab="layout" />);

    const expandBtn = await screen.findByRole('button', { name: '展开高级设置' });
    await user.click(expandBtn);

    const offBtn = await screen.findByRole('button', { name: /始终关闭/ });
    const autoBtn = screen.getByRole('button', { name: /智能检测/ });
    const onBtn = screen.getByRole('button', { name: /强制开启/ });

    expect(offBtn.getAttribute('aria-pressed')).toBe('true');
    expect(autoBtn.getAttribute('aria-pressed')).toBe('false');
    expect(onBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.classList.contains('potato')).toBe(false);

    await user.click(autoBtn);
    expect(useDesktopStore.getState().settings.layout.potatoMode).toBe('auto');
    expect(autoBtn.getAttribute('aria-pressed')).toBe('true');
    expect(offBtn.getAttribute('aria-pressed')).toBe('false');

    await user.click(offBtn);
    expect(useDesktopStore.getState().settings.layout.potatoMode).toBe('off');
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');
  });
});
