import type React from 'react';
import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Code2,
  FlaskConical,
  Loader2,
  LogOut,
  ShieldAlert,
} from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';

export const PreviewBanner: React.FC = () => {
  const [applyMenuOpen, setApplyMenuOpen] = useState(false);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const previewSource = useDesktopStore((s) => s.previewSource);
  const previewLoading = useDesktopStore((s) => s.previewLoading);
  const previewError = useDesktopStore((s) => s.previewError);
  const previewCustomCssApproved = useDesktopStore((s) => s.previewCustomCssApproved);
  const customCss = useDesktopStore((s) => s.settings.layout.customCss);
  const customFontUrl = useDesktopStore((s) => s.settings.layout.customFontUrl);

  const approvePreviewCustomCss = useDesktopStore((s) => s.approvePreviewCustomCss);
  const applyPreviewToMyDesktop = useDesktopStore((s) => s.applyPreviewToMyDesktop);
  const exitPreviewMode = useDesktopStore((s) => s.exitPreviewMode);

  if (!isPreviewMode) return null;

  const hasCustomCss = Boolean(customCss && customCss.trim().length > 0);
  const hasExternalFontUrl = Boolean(customFontUrl && customFontUrl.trim().length > 0);
  const hasBlockedPreviewAssets = hasCustomCss || hasExternalFontUrl;
  const approveButtonLabel =
    hasCustomCss && hasExternalFontUrl
      ? '启用自定义 CSS 与外链字体'
      : hasExternalFontUrl
        ? '启用此主题外链字体'
        : '启用此主题自定义 CSS';
  const approvedBadgeLabel =
    hasCustomCss && hasExternalFontUrl
      ? '自定义 CSS 与外链字体已启用'
      : hasExternalFontUrl
        ? '外链字体已启用'
        : '自定义 CSS 已启用';

  return (
    <aside
      aria-label="沙箱预览试玩模式提示"
      onContextMenu={(e) => e.stopPropagation()}
      className="animate-modal-in fixed top-3 left-3.5 z-[45] flex max-w-[calc(100vw-28px)] flex-wrap items-center gap-2 rounded-2xl border border-amber-300/45 bg-zinc-900/86 px-3.5 py-2 text-xs text-white shadow-[0_10px_30px_rgba(0,0,0,0.36)] backdrop-blur-xl select-none lg:max-w-[calc(100vw-440px)]"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/22 text-amber-300">
          {previewLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : previewError ? (
            <AlertTriangle className="h-3.5 w-3.5 text-rose-300" />
          ) : (
            <FlaskConical className="h-3.5 w-3.5" />
          )}
        </span>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-amber-200">零污染沙箱试玩</span>
            {previewSource?.label && (
              <span className="truncate rounded-full bg-white/12 px-2 py-0.5 text-[11px] font-medium text-white/95">
                {previewSource.label}
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11px] text-white/70">
            {previewLoading
              ? '正在安全拉取并消毒分享桌面配置...'
              : previewError
                ? `加载失败：${previewError}`
                : '所有试玩操作仅存于当前会话，不会覆盖您的本地或云端桌面'}
          </p>
        </div>
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {hasBlockedPreviewAssets && !previewCustomCssApproved && (
          <button
            type="button"
            onClick={approvePreviewCustomCss}
            title="为防 UI 伪装钓鱼或外链追踪，沙箱默认拦截分享者的自定义 CSS 与外部 WebFont；确认信任后可手动启用"
            className="flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/35"
          >
            <ShieldAlert className="h-3 w-3" />
            <span>{approveButtonLabel}</span>
          </button>
        )}

        {hasBlockedPreviewAssets && previewCustomCssApproved && (
          <span className="flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200">
            <Code2 className="h-3 w-3" />
            <span>{approvedBadgeLabel}</span>
          </span>
        )}

        <div className="relative flex items-center">
          <button
            type="button"
            disabled={previewLoading || Boolean(previewError)}
            onClick={() => applyPreviewToMyDesktop('replace')}
            className="flex items-center gap-1 rounded-l-full bg-[var(--p-c)] py-1 pr-2 pl-3 text-[11px] font-semibold text-white shadow transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Check className="h-3 w-3" />
            <span>应用到我的桌面</span>
          </button>
          <button
            type="button"
            disabled={previewLoading || Boolean(previewError)}
            onClick={() => setApplyMenuOpen((v) => !v)}
            aria-label="选择应用方式"
            aria-expanded={applyMenuOpen}
            className="flex items-center justify-center rounded-r-full border-l border-white/25 bg-[var(--p-c)] py-1 pr-2 pl-1.5 text-white shadow transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ChevronDown className="h-3 w-3" />
          </button>

          {applyMenuOpen && (
            <div className="absolute top-full right-0 mt-1.5 w-44 rounded-xl border border-white/20 bg-zinc-900/95 p-1 text-left shadow-xl backdrop-blur-xl">
              <button
                type="button"
                onClick={() => {
                  setApplyMenuOpen(false);
                  applyPreviewToMyDesktop('replace');
                }}
                className="w-full rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-white hover:bg-white/12 cursor-pointer"
              >
                全量替换当前桌面
              </button>
              <button
                type="button"
                onClick={() => {
                  setApplyMenuOpen(false);
                  applyPreviewToMyDesktop('newPage');
                }}
                className="w-full rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-sky-200 hover:bg-white/12 cursor-pointer"
              >
                导入为新分页（无损）
              </button>
              <button
                type="button"
                onClick={() => {
                  setApplyMenuOpen(false);
                  applyPreviewToMyDesktop('themeOnly');
                }}
                className="w-full rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-emerald-200 hover:bg-white/12 cursor-pointer"
              >
                仅应用主题与外观
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={exitPreviewMode}
          className="flex items-center gap-1 rounded-full bg-white/14 px-2.5 py-1 text-[11px] font-medium text-white/90 transition-colors hover:bg-white/25 hover:text-white"
        >
          <LogOut className="h-3 w-3" />
          <span>退出预览</span>
        </button>
      </div>
    </aside>
  );
};
