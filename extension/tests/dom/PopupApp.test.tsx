import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import type { ServerConnectionTestResult } from '@webdesk/shared/server-probe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCachedPopupServerHealth } from '../../src/shared/extensionUx.ts';

const testServerConnectionMock = vi.fn<(url: string) => Promise<ServerConnectionTestResult>>();

vi.mock('@webdesk/shared/server-probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@webdesk/shared/server-probe')>();
  return {
    ...actual,
    testServerConnection: (url: string) => testServerConnectionMock(url),
  };
});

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
  windowTabs?: Array<{ id?: number; title?: string; url?: string; favIconUrl?: string }>;
  hasHostPermission?: boolean;
  hasTabsPermission?: boolean;
  requestTabsGrant?: boolean;
}) {
  const localStore = new Map<string, unknown>(Object.entries(options?.localInitial ?? {}));
  const sessionStore = new Map<string, unknown>();
  const openOptionsPage = vi.fn();
  let tabsPermGranted = options?.hasTabsPermission ?? false;
  const containsMock = vi.fn(
    (req: { origins?: string[]; permissions?: string[] }, cb?: (granted: boolean) => void) => {
      const granted = req.permissions?.includes('tabs')
        ? tabsPermGranted
        : (options?.hasHostPermission ?? true);
      cb?.(granted);
      return Promise.resolve(granted);
    },
  );
  const requestMock = vi.fn(
    (req: { origins?: string[]; permissions?: string[] }, cb?: (granted: boolean) => void) => {
      const granted = req.permissions?.includes('tabs')
        ? (options?.requestTabsGrant ?? true)
        : (options?.hasHostPermission ?? true);
      if (req.permissions?.includes('tabs') && granted) {
        tabsPermGranted = true;
      }
      cb?.(granted);
      return Promise.resolve(granted);
    },
  );

  const chromeObj = {
    runtime: {
      id: 'ext-popup-dom-test',
      getURL: (p: string) => `chrome-extension://ext-popup-dom-test/${p}`,
      openOptionsPage,
      getContexts: vi.fn(async () => []),
    },
    permissions: {
      contains: containsMock,
      request: requestMock,
    },
    tabs: {
      query: vi.fn(async (queryInfo: { active?: boolean; currentWindow?: boolean }) => {
        if (queryInfo.active) {
          return options?.activeTab ? [options.activeTab] : [];
        }
        return options?.windowTabs ?? [];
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
  return { localStore, sessionStore, openOptionsPage, containsMock, requestMock };
}

describe('Extension PopupApp DOM interactions & regressions', () => {
  beforeEach(async () => {
    await clearCachedPopupServerHealth();
    testServerConnectionMock.mockReset();
    testServerConnectionMock.mockResolvedValue({ ok: true, latencyMs: 18, version: '1.0.0' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearCachedPopupServerHealth();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('dark');
    document.documentElement.lang = '';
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

  it('switches Popup UI between Chinese and English and syncs locale to localStorage & chrome.storage.local', async () => {
    const { localStore } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
      },
      hasHostPermission: true,
    });

    render(<PopupApp />);

    expect(screen.getByLabelText('网站名称')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Switch to English' }));

    await screen.findByLabelText('Site Title');
    expect(screen.getByRole('button', { name: /Add to WebDesk/ })).toBeTruthy();
    expect(localStorage.getItem(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('en-US');
    await waitFor(() => {
      expect(localStore.get(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('en-US');
    });

    fireEvent.click(screen.getByRole('button', { name: '切换为简体中文' }));
    await screen.findByLabelText('网站名称');
    expect(localStorage.getItem(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('zh-CN');
  });

  it('preserves explicit localStorage locale freshly switched in New Tab instead of reverting to stale chrome.storage.local and syncs WebDesk theme on mount', async () => {
    localStorage.setItem(WEB_STORAGE_KEYS.LOCALE, 'en-US');
    localStorage.setItem(
      WEB_STORAGE_KEYS.GUEST_CONFIG,
      JSON.stringify({
        settings: {
          layout: { theme: 'sunset' },
        },
      }),
    );

    const { localStore } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.LOCALE]: 'zh-CN',
      },
      hasHostPermission: true,
    });

    render(<PopupApp />);

    expect(screen.getByLabelText('Site Title')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-theme')).toBe('sunset');
    expect(document.documentElement.lang).toBe('en-US');

    await waitFor(() => {
      expect(localStore.get(EXTENSION_STORAGE_KEYS.LOCALE)).toBe('en-US');
    });
    expect(localStorage.getItem(WEB_STORAGE_KEYS.LOCALE)).toBe('en-US');
    expect(screen.getByLabelText('Site Title')).toBeTruthy();
  });

  it('detects already-bookmarked duplicate URLs, supports Smart Fetch metadata, and remembers last-used target', async () => {
    const { localStore } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.META]: {
          pages: [
            { id: 'page-home', name: '常用主页', folders: [] },
            {
              id: 'page-dev',
              name: '研发工具',
              folders: [{ id: 'folder-docs', name: '技术文档' }],
            },
          ],
          existingUrls: [
            { url: 'https://developer.mozilla.org/zh-CN', location: '研发工具 / 技术文档' },
          ],
          user: null,
          updatedAt: Date.now(),
        },
        webdesk_last_popup_target: {
          targetType: 'folder',
          targetPageId: 'page-dev',
          targetFolderId: 'folder-docs',
        },
      },
      activeTab: {
        title: 'MDN Web Docs',
        url: 'https://developer.mozilla.org/zh-CN/#top',
        favIconUrl: 'https://developer.mozilla.org/favicon.ico',
      },
      hasHostPermission: true,
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          message: 'ok',
          data: {
            url: 'https://developer.mozilla.org/zh-CN/#top',
            domain: 'developer.mozilla.org',
            title: 'MDN 官方文档',
            icon: 'https://developer.mozilla.org/apple-touch-icon.png',
            fallbackColor: '#3B82F6',
            themeColor: '#1E293B',
            description: 'Web 开发者权威技术文档库',
            iconText: 'MD',
            fetched: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<PopupApp />);

    // 1. Duplicate URL banner appears for normalized URL match
    await screen.findByText(/已在「研发工具 \/ 技术文档」收藏过该网址/);

    // 2. Last-used target (folder -> page-dev / folder-docs) was restored automatically
    expect((screen.getByLabelText('目标页面') as HTMLSelectElement).value).toBe('page-dev');
    expect((screen.getByLabelText('目标文件夹') as HTMLSelectElement).value).toBe('folder-docs');

    // 3. Click Smart Fetch -> populates title, themeColor (#1E293B), description
    fireEvent.click(screen.getByRole('button', { name: /智能抓取/ }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect((screen.getByLabelText('网站名称') as HTMLInputElement).value).toBe('MDN 官方文档');
    });
    expect(screen.getByText('#1E293B')).toBeTruthy();
    expect(screen.getByText('Web 开发者权威技术文档库')).toBeTruthy();

    // 4. User can still submit duplicate URL and target + description are saved
    fireEvent.click(screen.getByRole('button', { name: /添加到云桌面/ }));
    await screen.findByText('已添加到云桌面');

    const pendingKeys = Array.from(localStore.keys()).filter((k) =>
      k.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX),
    );
    expect(pendingKeys.length).toBe(1);
    const saved = localStore.get(pendingKeys[0]) as Record<string, unknown>;
    expect(saved.description).toBe('Web 开发者权威技术文档库');
    expect(saved.bgColor).toBe('#1E293B');
    expect(localStore.get('webdesk_last_popup_target')).toEqual({
      targetType: 'folder',
      targetPageId: 'page-dev',
      targetFolderId: 'folder-docs',
    });
  });

  it('supports OneTab batch window tab saver with on-demand tabs permission request and folder_batch enqueue', async () => {
    const { localStore, requestMock } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.META]: {
          pages: [
            { id: 'page-home', name: '常用主页', folders: [] },
            { id: 'page-read', name: '稍后阅读', folders: [] },
          ],
          user: null,
          updatedAt: Date.now(),
        },
      },
      windowTabs: [
        { id: 1, title: 'GitHub', url: 'https://github.com/rust-lang/rust' },
        { id: 2, title: 'Extensions', url: 'chrome://extensions/' },
        { id: 3, title: 'Vite Guide', url: 'https://vite.dev/guide/' },
      ],
      hasHostPermission: true,
      hasTabsPermission: false,
      requestTabsGrant: true,
    });

    render(<PopupApp />);

    // Switch to Save Window Tabs tab
    fireEvent.click(screen.getByRole('tab', { name: /收纳本窗标签页/ }));

    // Initially shows optional tabs permission explanation card
    const grantBtn = await screen.findByRole('button', { name: /授权并读取当前窗口标签页/ });
    fireEvent.click(grantBtn);

    await waitFor(() => {
      expect(requestMock).toHaveBeenCalledWith({ permissions: ['tabs'] }, expect.any(Function));
    });

    // Only http(s) tabs are shown (chrome://extensions filtered out)
    await screen.findByText('GitHub');
    expect(screen.getByText('Vite Guide')).toBeTruthy();
    expect(screen.queryByText('Extensions')).toBeNull();
    expect(screen.getByText(/已选 2 \/ 2 个网页/)).toBeTruthy();

    // Customize folder name & page, uncheck one tab, and submit
    const folderInput = screen.getByLabelText('文件夹名称') as HTMLInputElement;
    fireEvent.change(folderInput, { target: { value: 'Rust 资料组' } });
    fireEvent.change(screen.getByLabelText('目标页面'), { target: { value: 'page-read' } });

    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[1]); // Uncheck Vite Guide
    expect(screen.getByText(/已选 1 \/ 2 个网页/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /一键收纳为桌面文件夹 \(1\)/ }));
    await screen.findByText('已添加到云桌面');

    const pendingKeys = Array.from(localStore.keys()).filter((k) =>
      k.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX),
    );
    expect(pendingKeys.length).toBe(1);
    const saved = localStore.get(pendingKeys[0]) as {
      title: string;
      targetType: string;
      targetPageId?: string;
      batchItems?: Array<{ title: string; url: string }>;
    };
    expect(saved.targetType).toBe('folder_batch');
    expect(saved.title).toBe('Rust 资料组');
    expect(saved.targetPageId).toBe('page-read');
    expect(saved.batchItems).toHaveLength(1);
    expect(saved.batchItems?.[0]?.url).toBe('https://github.com/rust-lang/rust');
  });

  it('allows cross-page folder picking and inline new folder creation in PopupApp, and appending tabs to an existing folder in BatchTabsPanel', async () => {
    const { localStore } = installChromeMock({
      localInitial: {
        [EXTENSION_STORAGE_KEYS.SERVER_URL]: DEFAULT_OFFICIAL_SERVER_URL,
        [EXTENSION_STORAGE_KEYS.META]: {
          pages: [
            { id: 'page-home', name: '常用主页', folders: [] },
            {
              id: 'page-dev',
              name: '研发工具',
              folders: [{ id: 'folder-docs', name: '技术文档' }],
            },
          ],
          user: null,
          updatedAt: Date.now(),
        },
      },
      activeTab: {
        title: 'TypeScript Docs',
        url: 'https://www.typescriptlang.org/docs/',
      },
      windowTabs: [
        { id: 1, title: 'TypeScript', url: 'https://www.typescriptlang.org/docs/' },
        { id: 2, title: 'Vitest', url: 'https://vitest.dev/' },
      ],
      hasHostPermission: true,
      hasTabsPermission: true,
    });

    render(<PopupApp />);
    await screen.findByDisplayValue('https://www.typescriptlang.org/docs/');

    // 1. Switch destination to "文件夹" from page-home (0 folders) -> auto-locates page-dev / folder-docs!
    fireEvent.click(screen.getByRole('button', { name: '文件夹' }));
    await waitFor(() => {
      expect((screen.getByLabelText('目标页面') as HTMLSelectElement).value).toBe('page-dev');
      expect((screen.getByLabelText('目标文件夹') as HTMLSelectElement).value).toBe('folder-docs');
    });

    // 2. Choose inline "+ 新建文件夹..." option and submit with custom folder name
    fireEvent.change(screen.getByLabelText('目标文件夹'), {
      target: { value: '__new_folder__' },
    });
    const newFolderInput = await screen.findByLabelText('新文件夹名称');
    fireEvent.change(newFolderInput, { target: { value: 'TS 学习' } });
    fireEvent.click(screen.getByRole('button', { name: /添加到云桌面/ }));
    await screen.findByText('已添加到云桌面');

    const keysAfterBookmark = Array.from(localStore.keys()).filter((k) =>
      k.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX),
    );
    expect(keysAfterBookmark).toHaveLength(1);
    const savedBookmark = localStore.get(keysAfterBookmark[0]) as Record<string, unknown>;
    expect(savedBookmark.targetType).toBe('folder');
    expect(savedBookmark.targetFolderId).toBeUndefined();
    expect(savedBookmark.newFolderName).toBe('TS 学习');

    // 3. Click "继续收藏", switch to "收纳本窗标签页", choose "追加到已有文件夹" and submit
    fireEvent.click(screen.getByRole('button', { name: '继续收藏' }));
    fireEvent.click(screen.getByRole('tab', { name: /收纳本窗标签页/ }));
    await screen.findByText('Vitest');

    fireEvent.click(screen.getByRole('button', { name: '追加到已有文件夹' }));
    expect((screen.getByLabelText('目标文件夹') as HTMLSelectElement).value).toBe('folder-docs');

    fireEvent.click(screen.getByRole('button', { name: /追加 2 个标签页到「技术文档」/ }));
    await screen.findByText('已添加到云桌面');

    const keysAfterBatch = Array.from(localStore.keys()).filter((k) =>
      k.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX),
    );
    expect(keysAfterBatch).toHaveLength(2);
    const batchKey = keysAfterBatch.find((k) => k !== keysAfterBookmark[0]);
    expect(batchKey).toBeTruthy();
    const savedBatch = localStore.get(batchKey as string) as Record<string, unknown>;
    expect(savedBatch.targetType).toBe('folder_batch');
    expect(savedBatch.targetPageId).toBe('page-dev');
    expect(savedBatch.targetFolderId).toBe('folder-docs');
  });
});
