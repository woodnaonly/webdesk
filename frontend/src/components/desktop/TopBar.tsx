import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  Loader2,
  LayoutGrid,
  Minimize2,
  Check,
  User,
  Puzzle,
  Eye,
  EyeOff,
  MoreHorizontal,
  Plus,
  Image as ImageIcon,
  Settings,
} from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { isChromeExtension, resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { toast } from './ToastContainer';

/**
 * Determine whether the Chromium companion extension entry is relevant for the current browser.
 * Hidden on mobile/tablet browsers and non-Chromium desktop browsers (e.g. Safari, Firefox)
 * unless already running inside the extension runtime.
 */
export function shouldShowExtensionEntry(options?: {
  userAgent?: string;
  extensionRuntime?: boolean;
}): boolean {
  const inExtension = options?.extensionRuntime ?? isChromeExtension();
  if (inExtension) return true;

  const ua =
    options?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  if (!ua) return false;

  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MicroMessenger/i.test(ua);
  if (isMobileUa) return false;

  return /(?:Chrome|Chromium|Edg|OPR|Vivaldi|Brave)\/\d/i.test(ua);
}

export const TopBar: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const syncStatus = useDesktopStore((s) => s.syncStatus);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const syncError = useDesktopStore((s) => s.syncError);
  const lastSyncedAt = useDesktopStore((s) => s.lastSyncedAt);
  const syncNow = useDesktopStore((s) => s.syncNow);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const showIconName = useDesktopStore((s) => s.settings.icon.showName);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const openModal = useModalStore((s) => s.openModal);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);

  const showExtensionsButton = useMemo(() => shouldShowExtensionEntry(), []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileMenuOpen]);

  const handleManualSync = async () => {
    if (!isAuthenticated) {
      openModal('auth');
      return;
    }
    await syncNow();
    const latestStatus = useDesktopStore.getState().syncStatus;
    if (latestStatus === 'synced') {
      toast.success('已同步到云端');
    } else if (latestStatus === 'error') {
      toast.error(useDesktopStore.getState().syncError || '云同步失败，请稍后重试');
    }
  };

  const handleToggleMode = () => {
    const nextIsMinimal = layoutMode === 'widget';
    toggleLayoutMode();
    toast.info(nextIsMinimal ? '已切换至极简模式（双击时钟可切回）' : '已切换至组件模式');
  };

  const handleToggleIconName = () => {
    const next = !showIconName;
    updateSettings({ icon: { showName: next } });
    toast.info(next ? '已显示桌面图标名称' : '已隐藏桌面图标名称');
  };

  const avatarLetter = (user?.nickname || user?.username || 'U').slice(0, 1).toUpperCase();

  const syncTitle =
    syncStatus === 'syncing'
      ? '正在同步配置到云端...'
      : syncStatus === 'offline'
        ? '离线待同步：网络恢复后将自动同步（点击重试）'
        : syncStatus === 'error'
          ? `同步失败：${syncError || '网络异常'}（点击重试）`
          : lastSyncedAt
            ? `云端已同步（${new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}），点击立即同步`
            : '点击立即云端同步';

  return (
    <header
      className={`fixed right-2.5 z-40 flex max-w-[calc(100vw-1.25rem)] items-center gap-1.5 transition-all select-none sm:right-3.5 sm:gap-2 ${
        isPreviewMode ? 'top-[76px] lg:top-3' : 'top-3'
      }`}
    >
      {/* Cloud Sync Indicator Badge (when logged in) */}
      {isAuthenticated && (
        <button
          type="button"
          onClick={() => void handleManualSync()}
          title={syncTitle}
          aria-label={syncTitle}
          className={`flex h-8 items-center gap-1.5 rounded-full border px-2 text-xs font-medium backdrop-blur-md transition-all duration-150 sm:px-2.5 ${
            syncStatus === 'error'
              ? 'border-rose-400/40 bg-rose-500/25 text-rose-100 hover:bg-rose-500/35'
              : syncStatus === 'offline'
                ? 'border-amber-400/40 bg-amber-500/25 text-amber-100 hover:bg-amber-500/35'
                : 'border-white/25 bg-black/22 text-white/90 hover:bg-black/35'
          }`}
        >
          {syncStatus === 'syncing' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
          ) : syncStatus === 'offline' ? (
            <CloudOff className="h-3.5 w-3.5 text-amber-300" />
          ) : syncStatus === 'error' ? (
            <CloudOff className="h-3.5 w-3.5 text-rose-300" />
          ) : syncStatus === 'synced' ? (
            <span className="relative flex items-center">
              <Cloud className="h-3.5 w-3.5 text-emerald-300" />
              <Check className="absolute -right-1 -bottom-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 text-white" />
            </span>
          ) : (
            <Cloud className="h-3.5 w-3.5 text-white/80" />
          )}
          <span className="hidden sm:inline">
            {syncStatus === 'syncing'
              ? '同步中'
              : syncStatus === 'offline'
                ? '离线待同步'
                : syncStatus === 'error'
                  ? '同步失败'
                  : '云同步'}
          </span>
        </button>
      )}

      {/* Chrome Extensions Manager Button (Chromium desktop only, hidden on < 640px narrow viewports) */}
      {showExtensionsButton && (
        <button
          type="button"
          onClick={() => openModal('extensions')}
          title="扩展管理 / 配套 Chrome 插件"
          aria-label="扩展管理"
          className="hidden h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95 sm:flex"
        >
          <Puzzle className="h-3.5 w-3.5 text-emerald-300" />
          <span className="hidden sm:inline">扩展</span>
        </button>
      )}

      {/* Quick Toggle for Desktop Icon Names (desktop >= 640px; folded into More menu on narrow screens) */}
      {layoutMode === 'widget' && (
        <button
          type="button"
          onClick={handleToggleIconName}
          aria-pressed={showIconName}
          aria-label={showIconName ? '隐藏桌面图标名称' : '显示桌面图标名称'}
          title={showIconName ? '隐藏桌面图标名称' : '显示桌面图标名称'}
          className={`hidden h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium backdrop-blur-md transition-all duration-150 active:scale-95 sm:flex ${
            showIconName
              ? 'border-white/35 bg-white/20 text-white hover:bg-white/30'
              : 'border-white/25 bg-black/22 text-white/95 hover:bg-black/38'
          }`}
        >
          {showIconName ? (
            <Eye className="h-3.5 w-3.5 text-sky-300" />
          ) : (
            <EyeOff className="h-3.5 w-3.5 text-white/75" />
          )}
          <span className="hidden md:inline">名称</span>
        </button>
      )}

      {/* Layout Mode Toggle (desktop >= 640px; folded into More menu on narrow screens) */}
      <button
        type="button"
        onClick={handleToggleMode}
        aria-label={layoutMode === 'widget' ? '切换到极简模式' : '切换到组件模式'}
        title={layoutMode === 'widget' ? '切换到极简模式' : '切换到组件模式'}
        className="hidden h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95 sm:flex"
      >
        {layoutMode === 'widget' ? (
          <>
            <Minimize2 className="h-3.5 w-3.5 text-white/85" />
            <span className="hidden md:inline">极简</span>
          </>
        ) : (
          <>
            <LayoutGrid className="h-3.5 w-3.5 text-sky-300" />
            <span className="hidden md:inline">组件</span>
          </>
        )}
      </button>

      {/* Narrow-screen (< 640px) compact secondary actions menu */}
      <div ref={mobileMenuRef} className="relative sm:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={mobileMenuOpen}
          aria-label="更多快捷操作"
          title="更多快捷操作"
          className="flex h-8 items-center justify-center rounded-full border border-white/25 bg-black/22 px-2 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>

        {mobileMenuOpen && (
          <div
            role="menu"
            aria-label="更多快捷操作"
            className="glass-context-menu absolute top-10 right-0 z-50 min-w-[148px] rounded-xl p-1.5 text-xs shadow-xl"
          >
            {layoutMode === 'widget' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  handleToggleIconName();
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
              >
                {showIconName ? (
                  <Eye className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 opacity-75" />
                )}
                <span>{showIconName ? '隐藏图标名称' : '显示图标名称'}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                handleToggleMode();
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              {layoutMode === 'widget' ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5 opacity-85" />
                  <span>切换到极简模式</span>
                </>
              ) : (
                <>
                  <LayoutGrid className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
                  <span>切换到组件模式</span>
                </>
              )}
            </button>

            {showExtensionsButton && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  openModal('extensions');
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
              >
                <Puzzle className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-300" />
                <span>扩展管理</span>
              </button>
            )}

            <div className="my-1 border-t border-black/10 dark:border-white/12" />

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('addIcon');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <Plus className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
              <span>添加图标</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('wallpaper');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <ImageIcon className="h-3.5 w-3.5 text-pink-500 dark:text-pink-300" />
              <span>更换壁纸</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('settings');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <Settings className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
              <span>系统设置</span>
            </button>
          </div>
        )}
      </div>

      {/* Signature Blue Login Button OR User Avatar Chip */}
      {isAuthenticated && user ? (
        <button
          type="button"
          onClick={() => openModal('auth')}
          title={`${user.nickname || user.username} — 账号与云端资料`}
          aria-label={`${user.nickname || user.username} — 账号与云端资料`}
          className="flex h-8 items-center gap-1.5 rounded-full border border-white/30 bg-white/22 py-0.5 pr-1 pl-1 text-xs font-medium text-white shadow-sm backdrop-blur-md transition-all duration-150 hover:bg-white/32 active:scale-95 sm:gap-2 sm:pr-3"
        >
          {user.avatar && sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) ? (
            <img
              src={sanitizeHttpUrl(resolveAssetUrl(user.avatar), true)}
              alt={user.nickname || user.username}
              className="h-6 w-6 rounded-full object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1890ff] text-[11px] font-semibold text-white shadow-inner">
              {avatarLetter}
            </span>
          )}
          <span className="hidden max-w-[96px] truncate sm:inline">
            {user.nickname || user.username}
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => openModal('auth')}
          className="flex h-8 items-center gap-1.5 rounded-full bg-[#1890ff] px-3 text-xs font-medium text-white shadow-[0_2px_10px_rgba(24,144,255,0.42)] transition-all duration-150 hover:bg-[#1677ff] hover:shadow-[0_4px_14px_rgba(24,144,255,0.55)] active:scale-95 sm:px-4"
        >
          <User className="h-3.5 w-3.5" />
          <span>登录</span>
        </button>
      )}
    </header>
  );
};
