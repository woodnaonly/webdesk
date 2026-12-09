import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { ModalShell } from '@/components/modals/ModalShell';
import { getFocusableElements } from '@/components/modals/useFocusTrap';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';

const SingleModalHarness: React.FC<{
  initialOpen?: boolean;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  onCloseSpy?: () => void;
}> = ({ initialOpen = false, closeOnBackdrop = true, closeOnEscape = true, onCloseSpy }) => {
  const [open, setOpen] = useState(initialOpen);
  const handleClose = () => {
    onCloseSpy?.();
    setOpen(false);
  };

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        打开弹窗
      </button>
      <ModalShell
        open={open}
        onClose={handleClose}
        closeOnBackdrop={closeOnBackdrop}
        closeOnEscape={closeOnEscape}
        ariaLabel="测试弹窗"
      >
        <div>
          <button type="button" style={{ display: 'none' }}>
            前置隐藏DisplayNone
          </button>
          <button type="button" aria-hidden="true" tabIndex={-1}>
            前置隐藏AriaHidden
          </button>
          <button type="button">第一个按钮</button>
          <input type="text" aria-label="输入项" />
          <button type="button" style={{ display: 'none' }}>
            隐藏按钮DisplayNone
          </button>
          <button type="button" style={{ visibility: 'hidden' }}>
            隐藏按钮VisibilityHidden
          </button>
          <div style={{ display: 'none' }}>
            <button type="button">祖先隐藏DisplayNone</button>
          </div>
          <button type="button" disabled>
            禁用按钮
          </button>
          <button type="button" onClick={handleClose}>
            关闭按钮
          </button>
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: intentionally verifies useFocusTrap ignores aria-hidden="true" buttons */}
          <button type="button" aria-hidden="true">
            后置隐藏AriaHidden
          </button>
          <div aria-hidden="true">
            <button type="button">祖先隐藏AriaHidden</button>
          </div>
          <div hidden>
            <button type="button">祖先隐藏HiddenAttr</button>
          </div>
          <button type="button" style={{ display: 'none' }}>
            后置隐藏DisplayNone
          </button>
        </div>
      </ModalShell>
    </div>
  );
};

const NestedModalHarness: React.FC<{
  onOuterClose: () => void;
  onInnerClose: () => void;
}> = ({ onOuterClose, onInnerClose }) => {
  const [outerOpen, setOuterOpen] = useState(true);
  const [innerOpen, setInnerOpen] = useState(false);

  return (
    <div>
      <ModalShell
        open={outerOpen}
        onClose={() => {
          onOuterClose();
          setOuterOpen(false);
        }}
        ariaLabel="外层弹窗"
      >
        <div>
          <h2>外层内容</h2>
          <button type="button" onClick={() => setInnerOpen(true)}>
            打开内层弹窗
          </button>
        </div>
      </ModalShell>

      <ModalShell
        open={innerOpen}
        onClose={() => {
          onInnerClose();
          setInnerOpen(false);
        }}
        ariaLabel="内层弹窗"
        zIndexClass="z-[60]"
      >
        <div>
          <h2>内层内容</h2>
          <button type="button">内层首按钮</button>
          <button type="button">内层末按钮</button>
        </div>
      </ModalShell>
    </div>
  );
};

describe('ModalShell + useFocusTrap real DOM interactions', () => {
  it('moves initial focus into modal, cycles Tab/Shift+Tab, skips hidden/disabled elements, and restores focus on close', async () => {
    const user = userEvent.setup();
    render(<SingleModalHarness />);

    const triggerBtn = screen.getByRole('button', { name: '打开弹窗' });
    await user.click(triggerBtn);

    const dialog = screen.getByRole('dialog', { name: '测试弹窗' });
    const firstBtn = screen.getByRole('button', { name: '第一个按钮' });
    const inputEl = screen.getByLabelText('输入项');
    const closeBtn = screen.getByRole('button', { name: '关闭按钮' });

    // Wait for requestAnimationFrame initial focus
    await waitFor(() => {
      expect(document.activeElement).toBe(firstBtn);
    });

    // Verify getFocusableElements excludes display:none, visibility:hidden, aria-hidden="true",
    // hidden/aria-hidden ancestors, and disabled elements.
    const focusables = getFocusableElements(dialog);
    expect(focusables).toEqual([firstBtn, inputEl, closeBtn]);

    // Forward Tab cycling: firstBtn -> inputEl -> closeBtn -> wraps to firstBtn
    await user.tab();
    expect(document.activeElement).toBe(inputEl);

    await user.tab();
    expect(document.activeElement).toBe(closeBtn);

    await user.tab();
    expect(document.activeElement).toBe(firstBtn);

    // Backward Shift+Tab cycling: firstBtn -> wraps to closeBtn -> inputEl
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(closeBtn);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(inputEl);

    // Closing modal restores focus back to the trigger button
    await user.click(closeBtn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '测试弹窗' })).toBeNull();
      expect(document.activeElement).toBe(triggerBtn);
    });
  });

  it('closes only the top-most modal on Escape in a nested modal stack, then closes outer modal on second Escape', async () => {
    const user = userEvent.setup();
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();

    render(<NestedModalHarness onOuterClose={onOuterClose} onInnerClose={onInnerClose} />);

    expect(screen.getByRole('dialog', { name: '外层弹窗' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '打开内层弹窗' }));
    expect(screen.getByRole('dialog', { name: '内层弹窗' })).toBeTruthy();

    const innerFirst = screen.getByRole('button', { name: '内层首按钮' });
    const innerLast = screen.getByRole('button', { name: '内层末按钮' });

    await waitFor(() => {
      expect(document.activeElement).toBe(innerFirst);
    });

    // Focus trap should cycle strictly inside the top-most inner modal
    await user.tab();
    expect(document.activeElement).toBe(innerLast);
    await user.tab();
    expect(document.activeElement).toBe(innerFirst);

    // First Escape closes only the inner modal
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '内层弹窗' })).toBeNull();
    });
    expect(onInnerClose).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '外层弹窗' })).toBeTruthy();

    // Second Escape closes the outer modal
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '外层弹窗' })).toBeNull();
    });
    expect(onOuterClose).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop mousedown when closeOnBackdrop is true, but not when clicking content or when disabled', async () => {
    const user = userEvent.setup();
    const onCloseSpy = vi.fn();

    const { rerender } = render(<SingleModalHarness initialOpen onCloseSpy={onCloseSpy} />);

    // Clicking inside modal content does NOT close modal
    await user.click(screen.getByRole('button', { name: '第一个按钮' }));
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '测试弹窗' })).toBeTruthy();

    // Clicking backdrop closes modal
    await user.click(screen.getByRole('dialog', { name: '测试弹窗' }));
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: '测试弹窗' })).toBeNull();

    // Re-mount with closeOnBackdrop={false} and closeOnEscape={false}
    onCloseSpy.mockClear();
    rerender(
      <SingleModalHarness
        key="locked"
        initialOpen
        closeOnBackdrop={false}
        closeOnEscape={false}
        onCloseSpy={onCloseSpy}
      />,
    );

    await user.click(screen.getByRole('dialog', { name: '测试弹窗' }));
    await user.keyboard('{Escape}');
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '测试弹窗' })).toBeTruthy();
  });
});

describe('ConfirmDialogModal Escape isolation & danger cancel default focus', () => {
  afterEach(() => {
    localStorage.clear();
    setLocale('zh-CN');
    useModalStore.setState({
      activeModal: null,
      openFolderId: null,
      contextMenu: null,
      iframePreview: null,
      confirmDialog: null,
      rescueModalOpen: false,
    });
    useDesktopStore.setState({ isEditMode: false });
    vi.restoreAllMocks();
  });

  it('focuses cancel button by default on danger confirm and never leaks Escape to underlying FolderModal or edit mode', async () => {
    const user = userEvent.setup();
    const defaults = createDefaultDesktopConfig();
    const folderId = 'folder-escape-guard';

    useDesktopStore.setState({
      pages: [
        {
          id: 'page-escape-guard',
          name: '主页',
          items: [
            {
              id: folderId,
              type: 'folder',
              name: '工作集合',
              size: '1x1',
              children: [
                {
                  id: 'child-1',
                  type: 'link',
                  name: 'GitHub',
                  url: 'https://github.com',
                  size: '1x1',
                },
              ],
            },
          ],
        },
      ],
      currentPage: 0,
      dock: defaults.dock,
      searchEngines: defaults.searchEngines,
      settings: {
        ...defaults.settings,
        layout: {
          ...defaults.settings.layout,
          mode: 'widget',
        },
        wallpaper: {
          ...defaults.settings.wallpaper,
          type: 'gradient',
          value: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 100%)',
          autoRotateBing: false,
        },
      },
      isEditMode: true,
      isPreviewMode: false,
      cloudSyncEnabled: false,
    });
    useAuthStore.setState({
      isAuthenticated: false,
      user: null,
      isLoading: false,
      pendingMerge: null,
    });
    vi.spyOn(useAuthStore.getState(), 'initAuth').mockResolvedValue(undefined);

    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    useModalStore.setState({
      activeModal: null,
      openFolderId: folderId,
      contextMenu: null,
      iframePreview: null,
      confirmDialog: null,
      rescueModalOpen: false,
    });

    render(<App />);

    // Wait for lazy FolderModal to mount over edit-mode desktop
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '文件夹：工作集合' })).toBeTruthy();
    });

    // Trigger a dangerous ConfirmDialogModal while FolderModal & edit mode are both active
    act(() => {
      useModalStore.getState().openConfirmDialog({
        title: '危险确认测试',
        description: '此操作不可恢复，默认应聚焦取消按钮',
        confirmLabel: '确认删除',
        cancelLabel: '取消',
        danger: true,
        onConfirm,
        onCancel,
      });
    });

    const alertDialog = await screen.findByRole('alertdialog', { name: '危险确认测试' });
    expect(alertDialog).toBeTruthy();

    const cancelBtn = screen.getByRole('button', { name: '取消' });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });

    // First Escape closes ONLY ConfirmDialogModal; FolderModal and edit mode must remain active
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog', { name: '危险确认测试' })).toBeNull();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(useModalStore.getState().openFolderId).toBe(folderId);
    expect(screen.getByRole('dialog', { name: '文件夹：工作集合' })).toBeTruthy();
    expect(useDesktopStore.getState().isEditMode).toBe(true);

    // Focus returns to FolderModal (on the folder rename input), so blurring or pressing Escape
    // on the input keeps FolderModal open until a non-input Escape closes FolderModal
    const folderCloseBtn = screen.getByRole('button', { name: '关闭文件夹' });
    folderCloseBtn.focus();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '文件夹：工作集合' })).toBeNull();
    });
    expect(useModalStore.getState().openFolderId).toBeNull();
    expect(useDesktopStore.getState().isEditMode).toBe(true);

    // Final Escape exits edit mode
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(useDesktopStore.getState().isEditMode).toBe(false);
    });
  });
});
