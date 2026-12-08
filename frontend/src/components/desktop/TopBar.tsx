import type React from 'react';
import {
  Sparkles,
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
} from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { toast } from './ToastContainer';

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
      className={`fixed right-3.5 z-40 flex items-center gap-2 transition-all select-none ${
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
          className={`flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium backdrop-blur-md transition-all duration-150 ${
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

      {/* Quick AI Assistant Button */}
      <button
        type="button"
        onClick={() => openModal('aiChat')}
        title="打开 AI 快捷助手"
        aria-label="打开 AI 快捷助手"
        className="flex h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95"
      >
        <Sparkles className="h-3.5 w-3.5 text-indigo-300" />
        <span className="hidden sm:inline">AI 助手</span>
      </button>

      {/* Chrome Extensions Manager Button */}
      <button
        type="button"
        onClick={() => openModal('extensions')}
        title="扩展管理 / 配套 Chrome 插件"
        aria-label="扩展管理"
        className="flex h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95"
      >
        <Puzzle className="h-3.5 w-3.5 text-emerald-300" />
        <span className="hidden sm:inline">扩展</span>
      </button>

      {/* Quick Toggle for Desktop Icon Names (only relevant in widget mode) */}
      {layoutMode === 'widget' && (
        <button
          type="button"
          onClick={handleToggleIconName}
          aria-pressed={showIconName}
          aria-label={showIconName ? '隐藏桌面图标名称' : '显示桌面图标名称'}
          title={showIconName ? '隐藏桌面图标名称' : '显示桌面图标名称'}
          className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium backdrop-blur-md transition-all duration-150 active:scale-95 ${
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

      {/* Layout Mode Toggle (组件模式 / 极简模式) */}
      <button
        type="button"
        onClick={handleToggleMode}
        aria-label={layoutMode === 'widget' ? '切换到极简模式' : '切换到组件模式'}
        title={layoutMode === 'widget' ? '切换到极简模式' : '切换到组件模式'}
        className="flex h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95"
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

      {/* Signature Blue Login Button OR User Avatar Chip */}
      {isAuthenticated && user ? (
        <button
          type="button"
          onClick={() => openModal('auth')}
          title={`${user.nickname || user.username} — 账号与云端资料`}
          className="flex h-8 items-center gap-2 rounded-full border border-white/30 bg-white/22 py-0.5 pr-3 pl-1 text-xs font-medium text-white shadow-sm backdrop-blur-md transition-all duration-150 hover:bg-white/32 active:scale-95"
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
          <span className="max-w-[96px] truncate">{user.nickname || user.username}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => openModal('auth')}
          className="flex h-8 items-center gap-1.5 rounded-full bg-[#1890ff] px-4 text-xs font-medium text-white shadow-[0_2px_10px_rgba(24,144,255,0.42)] transition-all duration-150 hover:bg-[#1677ff] hover:shadow-[0_4px_14px_rgba(24,144,255,0.55)] active:scale-95"
        >
          <User className="h-3.5 w-3.5" />
          <span>登录</span>
        </button>
      )}
    </header>
  );
};
