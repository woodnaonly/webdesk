import type React from 'react';
import { useEffect, useRef } from 'react';
import { Download, Gauge, LifeBuoy, LogOut, ShieldOff, Type, X } from 'lucide-react';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { syncCustomCssEffect, syncCustomFontEffect } from '@/store/desktop/domAppearance';
import {
  GUEST_CONFIG_STORAGE_KEY,
  getConfigStorageKeyForUser,
  useDesktopStore,
} from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { downloadTextFile, exportConfigToJson } from '@/utils/bookmarks';
import { applyPotatoMode } from '@/utils/potatoMode';
import { toast } from './ToastContainer';

/**
 * Emergency Self-Rescue Cabin (`Ctrl/Cmd + Shift + ?`).
 * Uses explicit high-contrast inline styles on the outer shell so even severely broken
 * user `customCss` rules cannot hide or disable the rescue actions.
 */
export const RescueModal: React.FC = () => {
  const rescueModalOpen = useModalStore((s) => s.rescueModalOpen);
  const setRescueModalOpen = useModalStore((s) => s.setRescueModalOpen);
  const closeModal = useModalStore((s) => s.closeModal);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const closeIframePreview = useModalStore((s) => s.closeIframePreview);

  const customCss = useDesktopStore((s) => s.settings.layout.customCss);
  const customFontFamily = useDesktopStore((s) => s.settings.layout.customFontFamily);
  const customFontUrl = useDesktopStore((s) => s.settings.layout.customFontUrl);
  const potatoMode = useDesktopStore((s) => s.settings.layout.potatoMode);
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);

  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const exitPreviewMode = useDesktopStore((s) => s.exitPreviewMode);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isTopModal = useModalStackLayer(rescueModalOpen);

  useFocusTrap(dialogRef, rescueModalOpen && isTopModal);

  useEffect(() => {
    if (!rescueModalOpen || !isTopModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        setRescueModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [rescueModalOpen, isTopModal, setRescueModalOpen]);

  if (!rescueModalOpen) return null;

  const hasCustomCss = Boolean(customCss?.trim().length);
  const hasCustomFont = Boolean(customFontFamily?.trim() || customFontUrl?.trim());

  const handleClose = () => {
    setRescueModalOpen(false);
  };

  const handleDisableCustomCss = () => {
    syncCustomCssEffect('', false, true);
    updateSettings({
      layout: {
        customCss: '',
      },
    });
    toast.success('已清空并禁用自定义 CSS');
  };

  const handleResetCustomFont = () => {
    syncCustomFontEffect('', '', false, true);
    updateSettings({
      layout: {
        customFontFamily: '',
        customFontUrl: '',
      },
    });
    toast.success('已恢复系统默认字体');
  };

  const handleEnablePotatoMode = () => {
    applyPotatoMode('on');
    updateSettings({
      layout: {
        potatoMode: 'on',
      },
    });
    toast.success('已强制开启低配流畅渲染模式（关闭毛玻璃实时滤镜）');
  };

  const handleExitTransientModes = () => {
    if (isEditMode) {
      setEditMode(false);
    }
    if (isPreviewMode) {
      exitPreviewMode();
    }
    closeModal();
    closeFolder();
    closeIframePreview();
    toast.success('已退出编辑/沙箱预览模式并重置所有悬浮窗状态');
    setRescueModalOpen(false);
  };

  const handleExportEmergencyBackup = () => {
    try {
      const dateTag = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const currentConfig = getDesktopConfig();
      const jsonContent = exportConfigToJson(currentConfig);
      downloadTextFile(`webdesk-rescue-backup-${dateTag}.json`, jsonContent);
      toast.success('已导出当前桌面完整备份 JSON');
    } catch {
      // Fallback: dump raw localStorage string directly if store serialization failed
      const activeKey = getConfigStorageKeyForUser(useDesktopStore.getState().boundUserId);
      const raw =
        typeof window !== 'undefined'
          ? window.localStorage.getItem(activeKey) ||
            window.localStorage.getItem(GUEST_CONFIG_STORAGE_KEY) ||
            '{}'
          : '{}';
      downloadTextFile('webdesk-raw-localstorage-rescue.json', raw);
      toast.info('已导出本地存储原始 JSON 快照');
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Backdrop click dismissal; Escape key is handled by modal focus-trap listener
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="WebDesk 紧急自救舱"
      onClick={handleClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2147483640,
        backgroundColor: 'rgba(9, 11, 17, 0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard inside dialog */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '480px',
          backgroundColor: '#18181b',
          color: '#f4f4f5',
          border: '1px solid rgba(255, 255, 255, 0.16)',
          borderRadius: '18px',
          padding: '22px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 text-rose-400">
              <LifeBuoy className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-white">WebDesk 紧急自救舱</h2>
              <p className="text-xs text-zinc-400">
                快捷键{' '}
                <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-[11px]">
                  Ctrl/Cmd + Shift + ?
                </kbd>{' '}
                随时唤起
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭紧急自救舱"
            className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-zinc-300 transition-colors hover:bg-white/20 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-zinc-300">
          当自定义 CSS
          导致界面遮挡错位、字体加载异常或处于特殊预览/编辑状态时，可通过以下自救操作一键恢复，且不会丢失您的书签与便签数据。
        </p>

        <div className="mt-4 space-y-2.5">
          {/* 1. Clear & Disable Custom CSS */}
          <button
            type="button"
            onClick={handleDisableCustomCss}
            className="flex w-full items-center justify-between rounded-xl border border-rose-500/35 bg-rose-500/15 px-3.5 py-2.5 text-left transition-colors hover:bg-rose-500/25"
          >
            <span className="flex items-center gap-2.5">
              <ShieldOff className="h-4 w-4 shrink-0 text-rose-300" />
              <span>
                <span className="block text-xs font-semibold text-rose-100">
                  一键清空并禁用自定义 CSS
                </span>
                <span className="block text-[11px] text-rose-200/75">
                  {hasCustomCss && customCss
                    ? `当前已配置 ${customCss.length} 字符自定义样式，点击立即移除`
                    : '当前未配置自定义 CSS（点击可强制卸载残留样式节点）'}
                </span>
              </span>
            </span>
          </button>

          {/* 2. Exit Edit / Preview / Stuck Overlays */}
          <button
            type="button"
            onClick={handleExitTransientModes}
            className="flex w-full items-center justify-between rounded-xl border border-white/12 bg-white/6 px-3.5 py-2.5 text-left transition-colors hover:bg-white/12"
          >
            <span className="flex items-center gap-2.5">
              <LogOut className="h-4 w-4 shrink-0 text-amber-300" />
              <span>
                <span className="block text-xs font-semibold text-white">
                  退出整理编辑态 / 沙箱预览模式
                </span>
                <span className="block text-[11px] text-zinc-400">
                  {isPreviewMode
                    ? '当前处于沙箱预览模式，点击恢复真实桌面'
                    : isEditMode
                      ? '当前处于桌面整理模式，点击立即退出'
                      : '关闭所有打开的浮层并回到干净桌面态'}
                </span>
              </span>
            </span>
          </button>

          {/* 3. Reset Custom Font & Force Potato Mode */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleResetCustomFont}
              className="flex items-center gap-2 rounded-xl border border-white/12 bg-white/6 px-3 py-2.5 text-left transition-colors hover:bg-white/12"
            >
              <Type className="h-4 w-4 shrink-0 text-sky-300" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-white">
                  重置自定义字体
                </span>
                <span className="block truncate text-[11px] text-zinc-400">
                  {hasCustomFont ? '恢复默认系统字体' : '当前为默认字体'}
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={handleEnablePotatoMode}
              className="flex items-center gap-2 rounded-xl border border-white/12 bg-white/6 px-3 py-2.5 text-left transition-colors hover:bg-white/12"
            >
              <Gauge className="h-4 w-4 shrink-0 text-emerald-300" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-white">
                  开启低配流畅模式
                </span>
                <span className="block truncate text-[11px] text-zinc-400">
                  {potatoMode === 'on' ? '已开启软渲染优化' : '关闭毛玻璃提升帧率'}
                </span>
              </span>
            </button>
          </div>

          {/* 4. Export Raw Backup JSON */}
          <button
            type="button"
            onClick={handleExportEmergencyBackup}
            className="flex w-full items-center justify-between rounded-xl border border-sky-400/35 bg-sky-500/15 px-3.5 py-2.5 text-left transition-colors hover:bg-sky-500/25"
          >
            <span className="flex items-center gap-2.5">
              <Download className="h-4 w-4 shrink-0 text-sky-300" />
              <span>
                <span className="block text-xs font-semibold text-sky-100">
                  抢救导出原始桌面备份 JSON
                </span>
                <span className="block text-[11px] text-sky-200/75">
                  将当前所有分页书签、Dock、便签、待办与设置导出到本地文件
                </span>
              </span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
