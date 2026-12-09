import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_OFFICIAL_SERVER_URL, EXTENSION_STORAGE_KEYS } from '@webdesk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConnectionTestResult } from '@/api/client';
import { clearCachedPopupServerHealth } from '../../src/shared/extensionUx.ts';

const testServerConnectionMock = vi.fn<(url: string) => Promise<ServerConnectionTestResult>>();

vi.mock('@/api/client', () => ({
  testServerConnection: (url: string) => testServerConnectionMock(url),
}));

import PopupApp from '../../src/popup/PopupApp.tsx';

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

function installChromeMock(options?: {
  localInitial?: Record<string, unknown>;
  activeTab?: { title?: string; url?: string; favIconUrl?: string };
  hasHostPermission?: boolean;
}) {
  const localStore = new Map<string, unknown>(Object.entries(options?.localInitial ?? {}));
  const sessionStore = new Map<string, unknown>();
  const openOptionsPage = vi.fn();
  const containsMock = vi.fn((_req: { origins?: string[] }, cb?: (granted: boolean) => void) => {
    const granted = options?.hasHostPermission ?? true;
    cb?.(granted);
    return Promise.resolve(granted);
  });

  const chromeObj = {
    runtime: {
      id: 'ext-popup-dom-test',
      getURL: (p: string) => `chrome-extension://ext-popup-dom-test/${p}`,
      openOptionsPage,
      getContexts: vi.fn(async () => []),
    },
    permissions: {
      contains: containsMock,
    },
    tabs: {
      query: vi.fn(async (queryInfo: { active?: boolean; currentWindow?: boolean }) => {
        if (queryInfo.active) {
          return options?.activeTab ? [options.activeTab] : [];
        }
        return [];
      }),
    },
    action: {
      getBadgeText: vi.fn((_d: unknown, cb?: (text: string) => void) => {
        cb?.('');
        return Promise.resolve('');
      }),
      setBadgeText: vi.fn((_d: unknown, cb?: () => void) => {
        cb?.();
        return Promise.resolve();
      }),
      setBadgeBackgroundColor: vi.fn((_d: unknown, cb?: () => void) => {
        cb?.();
        return Promise.resolve();
      }),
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
    },
  };

  (globalThis as unknown as { chrome?: unknown }).chrome = chromeObj;
  return { localStore, sessionStore, openOptionsPage, containsMock };
}

describe('Extension PopupApp DOM interactions & regressions', () => {
  beforeEach(async () => {
    await clearCachedPopupServerHealth();
    testServerConnectionMock.mockReset();
    testServerConnectionMock.mockResolvedValue({ ok: true, latencyMs: 18, version: '1.0.0' });
  });

  afterEach(async () => {
    await clearCachedPopupServerHealth();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    localStorage.clear();
  });

  it('refuses fake success and shows explicit error when chrome.storage.local is unavailable', async () => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;

    render(<PopupApp />);

    const urlInput = screen.getByLabelText('网页地址');
    fireEvent.change(urlInput, { target: { value: 'https://github.com/webdesk' } });

    const submitBtn = screen.getByRole('button', { name: /添加到云桌面/ });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText(/无法写入扩展存储/)).toBeTruthy();
    });
    expect(screen.queryByText('已添加到云桌面')).toBeNull();
  });

  it('checks actual host permission even for DEFAULT_OFFICIAL_SERVER_URL (Firefox MV3) and opens options on click', async () => {
    const { openOptionsPage, containsMock } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
      hasHostPermission: false,
    });

    render(<PopupApp />);

    const permButton = await screen.findByRole('button', { name: /未授权域名/ });
    expect(containsMock).toHaveBeenCalledWith(
      { origins: [`${DEFAULT_OFFICIAL_SERVER_URL}/*`] },
      expect.any(Function),
    );
    expect(testServerConnectionMock).not.toHaveBeenCalled();

    fireEvent.click(permButton);
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
  });

  it('guards pingBackend against out-of-order race responses', async () => {
    installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
      hasHostPermission: true,
    });

    let resolveFirst!: (val: ServerConnectionTestResult) => void;
    const firstPromise = new Promise<ServerConnectionTestResult>((resolve) => {
      resolveFirst = resolve;
    });

    testServerConnectionMock
      .mockImplementationOnce(() => firstPromise)
      .mockResolvedValueOnce({ ok: true, latencyMs: 11, version: '1.0.0' });

    render(<PopupApp />);

    await waitFor(() => {
      expect(testServerConnectionMock).toHaveBeenCalledTimes(1);
    });

    // Trigger a manual refresh while the first check is still in flight
    const statusButton = screen.getByRole('button', { name: /检测后端中/ });
    fireEvent.click(statusButton);

    await screen.findByText(/后端在线 · 11ms/);

    // Now settle the stale first request with an offline error; UI must keep the newer 11ms result
    resolveFirst({ ok: false, latencyMs: 999, error: 'stale offline' });
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.getByText(/后端在线 · 11ms/)).toBeTruthy();
    expect(screen.queryByText(/后端离线/)).toBeNull();
  });

  it('binds all form labels properly, pre-fills active tab info, and enqueues bookmark into chrome.storage.local', async () => {
    const { localStore } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.AUTH_TOKEN]: makeValidJwt(),
        [EXTENSION_STORAGE_KEYS.META]: {
          pages: [
            {
              id: 'page-dev',
              name: '研发工具',
              folders: [{ id: 'folder-docs', name: '技术文档' }],
            },
          ],
          user: { id: 'u-1', username: 'alice', nickname: 'Alice', avatar: null },
          updatedAt: Date.now(),
        },
      },
      activeTab: {
        title: 'MDN Web Docs',
        url: 'https://developer.mozilla.org/zh-CN/',
        favIconUrl: 'https://developer.mozilla.org/favicon.ico',
      },
      hasHostPermission: true,
    });

    render(<PopupApp />);

    const titleInput = (await screen.findByLabelText('网站名称')) as HTMLInputElement;
    const urlInput = screen.getByLabelText('网页地址') as HTMLInputElement;
    await waitFor(() => {
      expect(titleInput.value).toBe('MDN Web Docs');
      expect(urlInput.value).toBe('https://developer.mozilla.org/zh-CN/');
    });

    // Toggle custom icon input and verify label association
    fireEvent.click(screen.getByRole('button', { name: /自定义图标/ }));
    expect(screen.getByLabelText(/图标地址/)).toBeTruthy();

    // Switch target to folder and verify page & folder labels are bound to selects
    fireEvent.click(screen.getByRole('button', { name: /文件夹/ }));
    expect((screen.getByLabelText('目标页面') as HTMLSelectElement).value).toBe('page-dev');
    expect((screen.getByLabelText('目标文件夹') as HTMLSelectElement).value).toBe('folder-docs');

    fireEvent.click(screen.getByRole('button', { name: /添加到云桌面/ }));

    await screen.findByText('已添加到云桌面');
    const pendingKeys = Array.from(localStore.keys()).filter((k) =>
      k.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX),
    );
    expect(pendingKeys.length).toBe(1);
    const saved = localStore.get(pendingKeys[0]) as Record<string, unknown>;
    expect(saved.title).toBe('MDN Web Docs');
    expect(saved.targetType).toBe('folder');
    expect(saved.targetPageId).toBe('page-dev');
    expect(saved.targetFolderId).toBe('folder-docs');
  });
});
