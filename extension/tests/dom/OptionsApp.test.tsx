import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import type { ServerConnectionTestResult } from '@webdesk/shared/server-probe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const testServerConnectionMock = vi.fn<(url: string) => Promise<ServerConnectionTestResult>>();

vi.mock('@webdesk/shared/server-probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@webdesk/shared/server-probe')>();
  return {
    ...actual,
    testServerConnection: (url: string) => testServerConnectionMock(url),
  };
});

import OptionsApp from '../../src/options/OptionsApp.tsx';

function makeValidJwt(): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const payload = btoa(JSON.stringify({ sub: 'u-1', exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.sig`;
}

function installOptionsChromeMock(options?: {
  localInitial?: Record<string, unknown>;
  grantedPermissions?: string[];
  grantedOrigins?: string[];
  containsHostPermission?: boolean;
  requestHostPermission?: boolean;
}) {
  const localStore = new Map<string, unknown>(Object.entries(options?.localInitial ?? {}));
  const sessionStore = new Map<string, unknown>();
  const perms = new Set<string>(options?.grantedPermissions ?? ['storage']);
  const origins = new Set<string>(options?.grantedOrigins ?? [`${DEFAULT_OFFICIAL_SERVER_URL}/*`]);

  const containsPermMock = vi.fn((_req: unknown, cb?: (ok: boolean) => void) => {
    const ok = options?.containsHostPermission ?? true;
    cb?.(ok);
    return Promise.resolve(ok);
  });

  const requestPermMock = vi.fn((_req: unknown, cb?: (ok: boolean) => void) => {
    const ok = options?.requestHostPermission ?? true;
    cb?.(ok);
    return Promise.resolve(ok);
  });

  const removePermMock = vi.fn(
    (req: { permissions?: string[]; origins?: string[] }, cb?: (removed: boolean) => void) => {
      for (const p of req.permissions ?? []) perms.delete(p);
      for (const o of req.origins ?? []) origins.delete(o);
      cb?.(true);
      return Promise.resolve(true);
    },
  );

  const storageListeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
  >();

  const chromeObj = {
    runtime: {
      id: 'ext-options-dom-test',
      getURL: (p: string) => `chrome-extension://ext-options-dom-test/${p}`,
      getManifest: () => ({ version: '1.0.0' }),
    },
    permissions: {
      contains: containsPermMock,
      request: requestPermMock,
      remove: removePermMock,
      getAll: vi.fn((cb?: (res: { permissions: string[]; origins: string[] }) => void) => {
        const out = {
          permissions: Array.from(perms),
          origins: Array.from(origins),
        };
        cb?.(out);
        return Promise.resolve(out);
      }),
      onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    },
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
        remove: vi.fn((keys: string | string[], cb?: () => void) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) localStore.delete(k);
          cb?.();
          return Promise.resolve();
        }),
      },
      session: {
        get: vi.fn(
          (keys: string | string[] | null, cb?: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list =
              keys === null ? Array.from(sessionStore.keys()) : Array.isArray(keys) ? keys : [keys];
            for (const k of list) {
              if (sessionStore.has(k)) out[k] = sessionStore.get(k);
            }
            cb?.(out);
            return Promise.resolve(out);
          },
        ),
        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
          for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
          cb?.();
          return Promise.resolve();
        }),
        remove: vi.fn((keys: string | string[], cb?: () => void) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) sessionStore.delete(k);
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

  const emitStorageChange = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName = 'local',
  ) => {
    for (const fn of storageListeners) {
      fn(changes, areaName);
    }
  };

  (globalThis as unknown as { chrome?: unknown }).chrome = chromeObj;
  return {
    localStore,
    sessionStore,
    containsPermMock,
    requestPermMock,
    removePermMock,
    emitStorageChange,
  };
}

describe('Extension OptionsApp DOM interactions & A11y', () => {
  beforeEach(() => {
    testServerConnectionMock.mockReset();
    testServerConnectionMock.mockResolvedValue({ ok: true, latencyMs: 12, version: '1.0.0' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('dark');
    document.documentElement.lang = '';
  });

  it('exposes accessible server input label and contains zero AI copy even in insecure HTTP warning', async () => {
    installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
    });

    const { container } = render(<OptionsApp />);

    const serverInput = screen.getByLabelText('WebDesk Rust 后端服务器地址') as HTMLInputElement;
    expect(serverInput).toBeTruthy();

    // Enter a non-loopback HTTP address to trigger the security warning banner
    fireEvent.change(serverInput, { target: { value: 'http://192.168.1.50:3000' } });

    await screen.findByText(/我知晓明文 HTTP 会暴露登录凭证风险/);
    expect(container.textContent).not.toMatch(/AI 对话|AI 密钥/);
  });

  it('requires secondary confirmation before clearing auth and warns when remote logout fails', async () => {
    const token = makeValidJwt();
    const { localStore } = installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: token,
        [EXTENSION_STORAGE_KEYS.META]: {
          pages: [{ id: 'p1', name: '主页', folders: [] }],
          user: { id: 'u-1', username: 'alice', nickname: 'Alice', avatar: null },
          updatedAt: Date.now(),
        },
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network offline'));

    render(<OptionsApp />);

    const clearTrigger = await screen.findByRole('button', { name: /清除登录凭证/ });
    fireEvent.click(clearTrigger);

    // Cancel keeps credentials intact
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(localStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN)).toBe(token);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Confirm triggers remote revoke + local clear + warning banner on remote failure
    fireEvent.click(screen.getByRole('button', { name: /清除登录凭证/ }));
    fireEvent.click(screen.getByRole('button', { name: /确认清除/ }));

    await screen.findByText(/远端会话撤销请求未成功/);
    expect(localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('toggles session privacy storage mode and revokes optional permissions', async () => {
    const token = makeValidJwt();
    const { localStore, sessionStore, removePermMock } = installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: token,
      },
      grantedPermissions: ['storage', 'bookmarks'],
      grantedOrigins: [`${DEFAULT_OFFICIAL_SERVER_URL}/*`, 'https://selfhosted.example.com/*'],
    });

    render(<OptionsApp />);

    const sessionToggle = await screen.findByLabelText('关闭浏览器后自动退出');
    fireEvent.click(sessionToggle);

    await screen.findByText(/会话模式 \(session\)/);
    expect(localStore.get(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE)).toBe('session');
    expect(sessionStore.get(EXTENSION_STORAGE_KEYS.AUTH_TOKEN)).toBe(token);
    expect(localStore.has(EXTENSION_STORAGE_KEYS.AUTH_TOKEN)).toBe(false);

    // Revoke granted bookmarks permission
    const revokeBookmarksBtn = await screen.findByRole('button', { name: '撤销' });
    fireEvent.click(revokeBookmarksBtn);

    await waitFor(() => {
      expect(removePermMock).toHaveBeenCalledWith(
        { permissions: ['bookmarks'] },
        expect.any(Function),
      );
    });
    await screen.findByText(/已撤销「浏览器书签直读」/);

    // Revoke custom host origin
    const revokeOriginBtn = screen.getByRole('button', { name: '撤销域名' });
    fireEvent.click(revokeOriginBtn);

    await waitFor(() => {
      expect(removePermMock).toHaveBeenCalledWith(
        { origins: ['https://selfhosted.example.com/*'] },
        expect.any(Function),
      );
    });
    await screen.findByText(/已撤销自定义域名权限：https:\/\/selfhosted\.example\.com\/\*/);
  });

  it('switches Options UI between Chinese and English with generic browser bookmark/extension copy', async () => {
    const { localStore } = installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
    });

    const { container } = render(<OptionsApp />);

    expect(screen.getByText('浏览器书签直读')).toBeTruthy();
    expect(container.textContent).not.toMatch(/Chrome 书签|Chrome 扩展/);

    fireEvent.click(screen.getByRole('button', { name: 'Switch to English' }));

    await screen.findByText('WebDesk Rust Backend URL');
    expect(screen.getByText('Browser Bookmarks Import')).toBeTruthy();
    expect(screen.getByText('Browser Extensions Manager')).toBeTruthy();
    expect(localStorage.getItem(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('en-US');
    await waitFor(() => {
      expect(localStore.get(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('en-US');
    });
  });

  it('requests host permission for DEFAULT_OFFICIAL_SERVER_URL on save/reset (Firefox MV3), prevents stale passive probe from overwriting manual test, and avoids false guest logout notice', async () => {
    localStorage.setItem(
      WEB_STORAGE_KEYS.GUEST_CONFIG,
      JSON.stringify({
        settings: {
          layout: { theme: 'light' },
        },
      }),
    );

    const { containsPermMock, requestPermMock } = installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
      containsHostPermission: false,
      requestHostPermission: true,
    });

    render(<OptionsApp />);

    // Theme synced on mount
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // 1. Passive probe checks actual runtime permission even for DEFAULT_OFFICIAL_SERVER_URL
    await screen.findByText(/尚未授予该服务器地址访问权限/);
    expect(containsPermMock).toHaveBeenCalledWith(
      { origins: [`${DEFAULT_OFFICIAL_SERVER_URL}/*`] },
      expect.any(Function),
    );

    // 2. Restore Default requests DEFAULT_OFFICIAL_SERVER_URL host permission synchronously
    fireEvent.click(screen.getByRole('button', { name: /恢复默认/ }));
    await waitFor(() => {
      expect(requestPermMock).toHaveBeenCalledWith(
        { origins: [`${DEFAULT_OFFICIAL_SERVER_URL}/*`] },
        expect.any(Function),
      );
    });

    // 3. Guest switching to a custom server must NOT falsely claim previous account session signed out
    const serverInput = screen.getByLabelText('WebDesk Rust 后端服务器地址') as HTMLInputElement;
    fireEvent.change(serverInput, { target: { value: 'https://custom.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /保存修改/ }));

    const notice = await screen.findByText(/后端服务器地址已切换并同步至所有 WebDesk 标签页/);
    expect(notice.textContent).not.toMatch(/原账号会话已安全退出/);
  });

  it('guards Options manual Test Connection against late-resolving passive probe and warns on HTTP 500 logout', async () => {
    const token = makeValidJwt();
    installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: token,
      },
      containsHostPermission: true,
      requestHostPermission: true,
    });

    let resolvePassive!: (val: ServerConnectionTestResult) => void;
    const passivePromise = new Promise<ServerConnectionTestResult>((resolve) => {
      resolvePassive = resolve;
    });

    testServerConnectionMock
      .mockImplementationOnce(() => passivePromise)
      .mockResolvedValueOnce({ ok: true, latencyMs: 19, version: '2.0.0' });

    render(<OptionsApp />);

    await waitFor(() => {
      expect(testServerConnectionMock).toHaveBeenCalledTimes(1);
    });

    // User clicks manual Test Connection while initial passive probe is still pending
    fireEvent.click(screen.getByRole('button', { name: /测试连接/ }));
    await screen.findByText(/19 ms/);

    // Late passive probe fails -> MUST NOT overwrite newer manual test result
    resolvePassive({ ok: false, latencyMs: 999, error: 'stale passive failure' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/19 ms/)).toBeTruthy();
    expect(screen.queryByText(/stale passive failure/)).toBeNull();

    // HTTP 500 on remote logout must show warning banner (not falsely claim success)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
    fireEvent.click(screen.getByRole('button', { name: /清除登录凭证/ }));
    fireEvent.click(screen.getByRole('button', { name: /确认清除/ }));
    await screen.findByText(/远端会话撤销请求未成功/);
  });

  it('toggles browser context menu preference in Options and syncs external storage updates live', async () => {
    const { localStore, emitStorageChange } = installOptionsChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
      containsHostPermission: true,
    });

    render(<OptionsApp />);

    const toggle = (await screen.findByLabelText(
      '在浏览器右键菜单中显示 WebDesk',
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(screen.getByText('已显示')).toBeTruthy();

    // Turn off context menu from Options page
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(localStore.get(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED)).toBe(false);
      expect(toggle.checked).toBe(false);
      expect(screen.getByText('已隐藏')).toBeTruthy();
    });
    await screen.findByText(/已隐藏浏览器右键菜单中的所有 WebDesk 入口/);

    // External update (e.g. from desktop SettingsModal) re-enables context menu live
    localStore.set(EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED, true);
    emitStorageChange(
      {
        [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: { oldValue: false, newValue: true },
      },
      'local',
    );
    await waitFor(() => {
      expect(toggle.checked).toBe(true);
      expect(screen.getByText('已显示')).toBeTruthy();
    });
  });
});
