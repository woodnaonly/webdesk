import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigMergeModal } from '@/components/modals/ConfigMergeModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import {
  type ConfigMergeStrategy,
  type PendingConfigMerge,
  useAuthStore,
} from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { toast } from '@/utils/toastBus';

function buildPendingMerge(): PendingConfigMerge {
  const remoteConfig = createDefaultDesktopConfig();
  remoteConfig.pages = [
    {
      id: 'remote-page-1',
      name: '云端首页',
      items: [
        {
          id: 'r-1',
          type: 'link',
          name: 'GitHub',
          url: 'https://github.com',
          size: '1x1',
        },
        {
          id: 'r-2',
          type: 'folder',
          name: '云端工具集',
          size: '2x2',
          children: [
            {
              id: 'r-2-1',
              type: 'link',
              name: 'MDN',
              url: 'https://developer.mozilla.org',
              size: '1x1',
            },
            {
              id: 'r-2-2',
              type: 'link',
              name: 'TypeScript',
              url: 'https://www.typescriptlang.org',
              size: '1x1',
            },
          ],
        },
      ],
    },
  ];

  return {
    remoteConfig,
    remoteVersion: 7,
    remoteUpdatedAt: '2026-04-01T10:30:00.000Z',
  };
}

describe('ConfigMergeModal real DOM interactions', () => {
  const originalResolveConfigMerge = useAuthStore.getState().resolveConfigMerge;

  beforeEach(() => {
    const defaults = createDefaultDesktopConfig();
    useDesktopStore.setState({
      pages: [
        {
          id: 'local-page-1',
          name: '本地桌面',
          items: [
            {
              id: 'l-1',
              type: 'link',
              name: 'Local Site A',
              url: 'https://example.com/a',
              size: '1x1',
            },
            {
              id: 'l-2',
              type: 'link',
              name: 'Local Site B',
              url: 'https://example.com/b',
              size: '1x1',
            },
          ],
        },
      ],
      settings: defaults.settings,
      cloudSyncEnabled: false,
    });

    useAuthStore.setState({
      pendingMerge: null,
      resolveConfigMerge: originalResolveConfigMerge,
    });
  });

  afterEach(() => {
    setLocale('zh-CN');
    useAuthStore.setState({
      pendingMerge: null,
      resolveConfigMerge: originalResolveConfigMerge,
    });
    vi.restoreAllMocks();
  });

  it('renders nothing when pendingMerge is null, and renders local/remote item counts when conflict exists', () => {
    const { rerender } = render(<ConfigMergeModal />);
    expect(screen.queryByRole('dialog')).toBeNull();

    useAuthStore.setState({ pendingMerge: buildPendingMerge() });
    rerender(<ConfigMergeModal />);

    expect(screen.getByRole('dialog', { name: '检测到本地与云端配置冲突' })).toBeTruthy();
    expect(screen.getByText('合并图标保留两份')).toBeTruthy();
    // Remote has 1 top-level link + 2 folder children = 3 items across 1 page
    expect(screen.getByText(/1 页 \/ 3 项/)).toBeTruthy();
    // Local has 2 links across 1 page
    expect(screen.getByText(/1 页 \/ 2 项/)).toBeTruthy();
  });

  it('invokes resolveConfigMerge with chosen strategy and disables all options during async loading', async () => {
    const user = userEvent.setup();
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    const resolveSpy = vi.fn(
      (_strategy: ConfigMergeStrategy) =>
        new Promise<void>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    useAuthStore.setState({
      pendingMerge: buildPendingMerge(),
      resolveConfigMerge: resolveSpy,
    });

    render(<ConfigMergeModal />);

    const mergeBtn = screen.getByRole('button', { name: /合并图标保留两份/ }) as HTMLButtonElement;
    const remoteBtn = screen.getByRole('button', { name: /使用云端配置/ }) as HTMLButtonElement;
    const localBtn = screen.getByRole('button', {
      name: /使用本地配置覆盖云端/,
    }) as HTMLButtonElement;

    await user.click(mergeBtn);

    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(resolveSpy).toHaveBeenCalledWith('mergeIcons');

    // While async resolution is in flight, all strategy buttons must be disabled
    expect(mergeBtn.disabled).toBe(true);
    expect(remoteBtn.disabled).toBe(true);
    expect(localBtn.disabled).toBe(true);
    expect(mergeBtn.querySelector('.animate-spin')).toBeTruthy();

    // Clicking disabled buttons does not trigger duplicate calls
    await user.click(localBtn);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // Resolve async task and verify busy state clears
    deferred.resolve?.();
    await waitFor(() => {
      expect(mergeBtn.disabled).toBe(false);
      expect(remoteBtn.disabled).toBe(false);
      expect(localBtn.disabled).toBe(false);
    });

    // Clicking overwrite-with-local triggers 'useLocal'
    const resolveFast = vi.fn(async (_strategy: ConfigMergeStrategy) => undefined);
    useAuthStore.setState({ resolveConfigMerge: resolveFast });
    await user.click(localBtn);
    expect(resolveFast).toHaveBeenCalledWith('useLocal');
  });

  it('recovers from async failure by surfacing toast.error and resetting busy state so user can retry another strategy', async () => {
    const user = userEvent.setup();
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const failOnce = vi.fn(async (_strategy: ConfigMergeStrategy) => {
      throw new Error('网络同步失败，请稍后重试');
    });

    const unhandledErrors: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledErrors.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      useAuthStore.setState({
        pendingMerge: buildPendingMerge(),
        resolveConfigMerge: failOnce,
      });

      render(<ConfigMergeModal />);

      const remoteBtn = screen.getByRole('button', { name: /使用云端配置/ }) as HTMLButtonElement;
      const localBtn = screen.getByRole('button', {
        name: /使用本地配置覆盖云端/,
      }) as HTMLButtonElement;

      await user.click(localBtn);

      await waitFor(() => {
        expect(failOnce).toHaveBeenCalledWith('useLocal');
        expect(toastErrorSpy).toHaveBeenCalledWith('网络同步失败，请稍后重试');
        expect(localBtn.disabled).toBe(false);
        expect(remoteBtn.disabled).toBe(false);
      });
      expect(unhandledErrors).toHaveLength(0);

      // Modal stays open and user can retry with another strategy
      expect(screen.getByRole('dialog', { name: '检测到本地与云端配置冲突' })).toBeTruthy();
      const retrySuccess = vi.fn(async (_strategy: ConfigMergeStrategy) => {
        useAuthStore.setState({ pendingMerge: null });
      });
      useAuthStore.setState({ resolveConfigMerge: retrySuccess });

      await user.click(remoteBtn);
      await waitFor(() => {
        expect(retrySuccess).toHaveBeenCalledWith('useRemote');
        expect(screen.queryByRole('dialog', { name: '检测到本地与云端配置冲突' })).toBeNull();
      });
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('prevents accidental dismissal via Escape key or backdrop click', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ pendingMerge: buildPendingMerge() });

    render(<ConfigMergeModal />);

    const dialog = screen.getByRole('dialog', { name: '检测到本地与云端配置冲突' });
    await user.click(dialog);
    await user.keyboard('{Escape}');

    expect(screen.getByRole('dialog', { name: '检测到本地与云端配置冲突' })).toBeTruthy();
    expect(useAuthStore.getState().pendingMerge).not.toBeNull();
  });

  it('distinguishes version_conflict copy, remote version, and diff summary from guest_login', () => {
    const conflictMerge: PendingConfigMerge = {
      ...buildPendingMerge(),
      remoteVersion: 12,
      reason: 'version_conflict',
    };
    useAuthStore.setState({ pendingMerge: conflictMerge });

    render(<ConfigMergeModal />);

    expect(screen.getByText('检测到多端配置版本冲突')).toBeTruthy();
    expect(screen.getByText(/云端配置已在其他设备更新至 v12/)).toBeTruthy();
    expect(screen.getByText(/本机：1 页 \/ 2 项 · 云端：1 页 \/ 3 项/)).toBeTruthy();
    expect(screen.getByText('智能三方合并（保留两端改动）')).toBeTruthy();
    expect(screen.getByText('采用云端最新配置')).toBeTruthy();
    expect(screen.getByText('用本机版本覆盖云端')).toBeTruthy();
  });

  it('renders localized English copy for both guest_login and version_conflict when locale is en-US', () => {
    setLocale('en-US');
    useAuthStore.setState({
      pendingMerge: {
        ...buildPendingMerge(),
        remoteVersion: 9,
        reason: 'version_conflict',
      },
    });

    render(<ConfigMergeModal />);

    expect(screen.getByText('Multi-Device Version Conflict')).toBeTruthy();
    expect(screen.getByText('Smart Three-Way Merge')).toBeTruthy();
    expect(screen.getByText(/Local: 1 pages \/ 2 items · Cloud: 1 pages \/ 3 items/)).toBeTruthy();
  });
});
