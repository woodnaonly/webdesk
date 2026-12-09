import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_OFFICIAL_SERVER_URL, EXTENSION_STORAGE_KEYS } from '@webdesk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConnectionTestResult } from '@/api/client';

const testServerConnectionMock = vi.fn<(url: string) => Promise<ServerConnectionTestResult>>();

vi.mock('@/api/client', () => ({
  testServerConnection: (url: string) => testServerConnectionMock(url),
}));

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
}) {
  const localStore = new Map<string, unknown>(Object.entries(options?.localInitial ?? {}));
  const sessionStore = new Map<string, unknown>();
  const perms = new Set<string>(options?.grantedPermissions ?? ['storage']);
  const origins = new Set<string>(options?.grantedOrigins ?? [`${DEFAULT_OFFICIAL_SERVER_URL}/*`]);

  const removePermMock = vi.fn(
    (req: { permissions?: string[]; origins?: string[] }, cb?: (removed: boolean) => void) => {
      for (const p of req.permissions ?? []) perms.delete(p);
      for (const o of req.origins ?? []) origins.delete(o);
      cb?.(true);
      return Promise.resolve(true);
    },
  );

  const chromeObj = {
    runtime: {
      id: 'ext-options-dom-test',
      getURL: (p: string) => `chrome-extension://ext-options-dom-test/${p}`,
      getManifest: () => ({ version: '1.0.0' }),
    },
    permissions: {
      contains: vi.fn((_req: unknown, cb?: (ok: boolean) => void) => {
        cb?.(true);
        return Promise.resolve(true);
      }),
      request: vi.fn((_req: unknown, cb?: (ok: boolean) => void) => {
        cb?.(true);
        return Promise.resolve(true);
      }),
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
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  };

  (globalThis as unknown as { chrome?: unknown }).chrome = chromeObj;
  return { localStore, sessionStore, removePermMock };
}

describe('Extension OptionsApp DOM interactions & A11y', () => {
  beforeEach(() => {
    testServerConnectionMock.mockReset();
    testServerConnectionMock.mockResolvedValue({ ok: true, latencyMs: 12, version: '1.0.0' });
  });

  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    localStorage.clear();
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
});
