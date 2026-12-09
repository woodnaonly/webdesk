import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookmarksModal } from '@/components/modals/BookmarksModal';
import { ExtensionManagerModal } from '@/components/modals/ExtensionManagerModal';
import { useDesktopStore } from '@/store/useDesktopStore';

interface MockManagementExt {
  id: string;
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  mayDisable: boolean;
  type: string;
}

function installExtensionRuntimeMock(initialExts: MockManagementExt[]) {
  const extensions = initialExts.map((ext) => ({ ...ext }));
  const setEnabledMock = vi.fn((id: string, enabled: boolean, cb?: () => void) => {
    const target = extensions.find((item) => item.id === id);
    if (target) {
      target.enabled = enabled;
    }
    cb?.();
    return Promise.resolve();
  });

  const chromeObj = {
    runtime: {
      id: 'webdesk-self-id',
    },
    permissions: {
      contains: vi.fn((_req: unknown, cb?: (granted: boolean) => void) => {
        cb?.(true);
        return Promise.resolve(true);
      }),
      request: vi.fn((_req: unknown, cb?: (granted: boolean) => void) => {
        cb?.(true);
        return Promise.resolve(true);
      }),
    },
    management: {
      getAll: vi.fn((cb?: (list: MockManagementExt[]) => void) => {
        const snapshot = extensions.map((item) => ({ ...item }));
        cb?.(snapshot);
        return Promise.resolve(snapshot);
      }),
      setEnabled: setEnabledMock,
      uninstall: vi.fn((_id: string, _opts: unknown, cb?: () => void) => {
        cb?.();
        return Promise.resolve();
      }),
    },
  };

  (globalThis as unknown as { chrome?: unknown }).chrome = chromeObj;
  return { extensions, setEnabledMock };
}

describe('v2.1.0 Extension Modals (ExtensionManagerModal presets & BookmarksModal tree dedup)', () => {
  const initialStoreSnapshot = useDesktopStore.getState();

  beforeEach(() => {
    useDesktopStore.setState({
      pages: [
        {
          id: 'page-1',
          name: '主页',
          items: [
            {
              id: 'existing-1',
              type: 'link',
              name: 'GitHub',
              size: '1x1',
              url: 'https://github.com/',
            },
            {
              id: 'existing-folder',
              type: 'folder',
              name: '文档',
              size: '1x1',
              children: [
                {
                  id: 'existing-2',
                  type: 'link',
                  name: 'MDN',
                  size: '1x1',
                  url: 'https://developer.mozilla.org/zh-CN',
                },
              ],
            },
          ],
        },
      ],
      currentPage: 0,
      dock: [
        {
          id: 'dock-rust',
          type: 'link',
          name: 'Rust',
          url: 'https://www.rust-lang.org/',
        },
      ],
      widgetData: {
        ...initialStoreSnapshot.widgetData,
        extensionProfiles: [],
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    localStorage.clear();
  });

  it('saves, applies (diff-only, skipping self & locked), and deletes ExtensionManagerModal scenario presets', async () => {
    const { setEnabledMock } = installExtensionRuntimeMock([
      {
        id: 'webdesk-self-id',
        name: 'WebDesk 云桌面',
        description: 'Self extension',
        version: '2.1.0',
        enabled: true,
        mayDisable: true,
        type: 'extension',
      },
      {
        id: 'ext-locked',
        name: '企业策略插件',
        description: 'Managed policy',
        version: '1.0.0',
        enabled: true,
        mayDisable: false,
        type: 'extension',
      },
      {
        id: 'ext-dev',
        name: 'React DevTools',
        description: 'React inspector',
        version: '5.0.0',
        enabled: true,
        mayDisable: true,
        type: 'extension',
      },
      {
        id: 'ext-adblock',
        name: 'uBlock Origin',
        description: 'Blocker',
        version: '1.60.0',
        enabled: false,
        mayDisable: true,
        type: 'extension',
      },
    ]);

    render(<ExtensionManagerModal open={true} onClose={() => undefined} />);

    // Wait for extensions to load
    await screen.findByText('React DevTools');
    expect(screen.getByText('uBlock Origin')).toBeTruthy();

    // 1. Save current state as "开发模式" -> captures only manageable ext-dev (enabled) and ext-adblock (disabled)
    fireEvent.click(screen.getByRole('button', { name: /保存当前为预设/ }));
    const nameInput = screen.getByLabelText('场景预设名称') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '开发模式' } });
    fireEvent.click(screen.getByRole('button', { name: /保存预设/ }));

    await screen.findByText(/已保存场景预设「开发模式」/);
    const savedProfiles = useDesktopStore.getState().widgetData.extensionProfiles ?? [];
    expect(savedProfiles).toHaveLength(1);
    expect(savedProfiles[0]?.name).toBe('开发模式');
    expect(savedProfiles[0]?.enabledIds).toEqual(['ext-dev']);
    expect(savedProfiles[0]?.disabledIds).toEqual(['ext-adblock']);

    // 2. Seed a second preset "专注模式" (disables ext-dev, enables ext-adblock, and attempts to disable self/locked)
    useDesktopStore.setState((s) => ({
      widgetData: {
        ...s.widgetData,
        extensionProfiles: [
          ...(s.widgetData.extensionProfiles ?? []),
          {
            id: 'prof-focus',
            name: '专注模式',
            enabledIds: ['ext-adblock'],
            disabledIds: ['ext-dev', 'webdesk-self-id', 'ext-locked'],
          },
        ],
      },
    }));

    const focusBtn = await screen.findByRole('button', { name: /^专注模式/ });
    fireEvent.click(focusBtn);

    await screen.findByText(/已切换至「专注模式」：启用 1 个，禁用 1 个/);

    // Verify setEnabled was called ONLY for ext-dev (false) and ext-adblock (true), skipping self & locked!
    expect(setEnabledMock).toHaveBeenCalledTimes(2);
    expect(setEnabledMock).toHaveBeenCalledWith('ext-dev', false, expect.any(Function));
    expect(setEnabledMock).toHaveBeenCalledWith('ext-adblock', true, expect.any(Function));

    // Re-applying "专注模式" when already matching should perform zero API calls
    setEnabledMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^专注模式/ }));
    await screen.findByText(/当前扩展状态已符合场景「专注模式」，无需变更/);
    expect(setEnabledMock).not.toHaveBeenCalled();

    // 3. Delete "开发模式" preset
    fireEvent.click(screen.getByRole('button', { name: '删除预设 开发模式' }));
    await screen.findByText(/已删除场景预设「开发模式」/);
    expect(useDesktopStore.getState().widgetData.extensionProfiles?.map((p) => p.name)).toEqual([
      '专注模式',
    ]);
  });

  it('provides interactive folder/link tree selection and automatic URL deduplication in BookmarksModal', async () => {
    const sampleHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<DL><p>
  <DT><H3>技术资料</H3>
  <DL><p>
    <DT><A HREF="https://GITHUB.COM">GitHub 重复</A>
    <DT><A HREF="https://vite.dev/">Vite 官网</A>
    <DT><A HREF="https://react.dev/">React 官网</A>
  </DL><p>
  <DT><H3>全重复目录</H3>
  <DL><p>
    <DT><A HREF="https://www.rust-lang.org">Rust 重复</A>
  </DL><p>
  <DT><A HREF="https://developer.mozilla.org/zh-CN/#section">MDN 重复</A>
  <DT><A HREF="https://tailwindcss.com/">Tailwind CSS</A>
</DL><p>`;

    const { container } = render(<BookmarksModal open={true} onClose={() => undefined} />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const file = new File([sampleHtml], 'bookmarks.html', { type: 'text/html' });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(sampleHtml),
    });

    fireEvent.change(fileInput, { target: { files: [file] } });

    // Preview tree loaded: 6 total links, 3 duplicates (GitHub, Rust on Dock, MDN in folder)
    await screen.findByText(/解析成功：bookmarks\.html/);
    expect(screen.getByText(/已选 6 \/ 6 条/)).toBeTruthy();

    // Dedup toggle is enabled by default -> skips 3 duplicates -> effective import count = 3
    const dedupToggle = screen.getByLabelText(/自动跳过桌面已存在网址/) as HTMLInputElement;
    expect(dedupToggle.checked).toBe(true);
    expect(screen.getByText(/将跳过 3 条重复/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /作为新页面导入 \(3\)/ })).toBeTruthy();

    // Expand "技术资料" folder to inspect & uncheck individual link ("React 官网")
    expect(screen.queryByText('React 官网')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开文件夹 技术资料' }));
    expect(screen.getByText('React 官网')).toBeTruthy();
    expect(screen.getByText('Vite 官网')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('选择书签 React 官网'));
    expect(screen.getByText(/已选 5 \/ 6 条/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /作为新页面导入 \(2\)/ })).toBeTruthy();

    // Collapse folder hides children again
    fireEvent.click(screen.getByRole('button', { name: '折叠文件夹 技术资料' }));
    expect(screen.queryByText('React 官网')).toBeNull();

    // Select None / Select All buttons work cleanly
    fireEvent.click(screen.getByRole('button', { name: '全不选' }));
    expect(screen.getByText(/已选 0 \/ 6 条/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /作为新页面导入 \(0\)/ }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(screen.getByText(/已选 6 \/ 6 条/)).toBeTruthy();

    // Uncheck "React 官网" again then import as new page with dedup ON
    fireEvent.click(screen.getByRole('button', { name: '展开文件夹 技术资料' }));
    fireEvent.click(screen.getByLabelText('选择书签 React 官网'));

    fireEvent.click(screen.getByRole('button', { name: /作为新页面导入 \(2\)/ }));
    await screen.findByText(/并导入 2 条书签（已跳过 3 条重复网址）/);

    // Verify new page contains ONLY "技术资料" folder (with Vite) + Tailwind CSS; "全重复目录" was dropped!
    const nextPages = useDesktopStore.getState().pages;
    expect(nextPages).toHaveLength(2);
    const importedPage = nextPages[1];
    expect(importedPage?.items).toHaveLength(2);
    const importedFolder = importedPage?.items.find((i) => i.type === 'folder');
    expect(importedFolder?.name).toBe('技术资料');
    expect(importedFolder?.children?.map((c) => c.name)).toEqual(['Vite 官网']);
    const importedTopLink = importedPage?.items.find((i) => i.type === 'link');
    expect(importedTopLink?.name).toBe('Tailwind CSS');
  });
});
