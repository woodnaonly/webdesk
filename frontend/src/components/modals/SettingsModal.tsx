import type React from 'react';
import { Suspense, useEffect, useId } from 'react';
import { SlidersHorizontal, User } from 'lucide-react';
import { lazyWithRetry } from '@/components/ErrorBoundary';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SettingsTabId } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, MacSwitch, ModalShell } from './ModalShell';
import { ClockPanel, DockPanel, OpenModePanel, SearchBarPanel } from './settings/GeneralPanels';
import { IconSettingsPanel, LayoutSettingsPanel } from './settings/IconAndLayoutPanels';
import { AboutSettingsPanel, ResetSettingsPanel } from './settings/ResetAndAboutPanels';
import { CATEGORIES } from './settings/SettingsShared';
import { WallpaperSettingsPanel } from './settings/WallpaperSettingsPanel';

const BackupAndSharePanel = lazyWithRetry(() =>
  import('./settings/BackupAndSharePanel').then((m) => ({ default: m.BackupAndSharePanel })),
);

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTabId;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, initialTab }) => {
  const showAdvanced = useDesktopStore((s) => Boolean(s.settings.layout.showAdvancedSettings));
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const settingsTab = useModalStore((s) => s.settingsTab);
  const setSettingsTab = useModalStore((s) => s.setSettingsTab);
  const openModal = useModalStore((s) => s.openModal);
  const advancedSwitchId = useId();

  const activeTab: SettingsTabId = settingsTab;

  useEffect(() => {
    if (open && initialTab) {
      setSettingsTab(initialTab);
    }
  }, [open, initialTab, setSettingsTab]);

  const currentCategory = CATEGORIES.find((c) => c.id === activeTab) ?? CATEGORIES[0];
  const safeAvatarUrl =
    isAuthenticated && user?.avatar ? sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) : '';

  const renderContent = () => {
    switch (activeTab) {
      case 'openMode':
        return <OpenModePanel />;
      case 'searchBar':
        return <SearchBarPanel />;
      case 'dock':
        return <DockPanel />;
      case 'icon':
        return <IconSettingsPanel />;
      case 'clock':
        return <ClockPanel />;
      case 'wallpaper':
        return <WallpaperSettingsPanel />;
      case 'layout':
        return <LayoutSettingsPanel />;
      case 'backup':
        return (
          <Suspense
            fallback={
              <div className="flex items-center justify-center py-12 text-xs text-[var(--mac-text-secondary)]">
                正在加载备份与分享面板…
              </div>
            }
          >
            <BackupAndSharePanel onClose={onClose} />
          </Suspense>
        );
      case 'reset':
        return <ResetSettingsPanel />;
      case 'about':
        return <AboutSettingsPanel />;
      default:
        return null;
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="系统设置"
      className="w-[940px] max-w-[95vw] h-[660px] max-h-[89vh] flex flex-col sm:flex-row"
    >
      {/* Responsive Navigation: Horizontal Scrollable Capsule Bar (< 640px) / Left macOS Sidebar (>= 640px) */}
      <aside className="w-full sm:w-[212px] shrink-0 mac-sidebar border-b sm:border-b-0 sm:border-r border-[var(--mac-divider)] flex flex-col">
        {/* User Account Card (compact top row on < 640px with mobile close button) */}
        <div className="px-3 py-2 sm:p-3 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => openModal('auth')}
            className="flex-1 min-w-0 flex items-center gap-2.5 p-1.5 sm:p-2 rounded-xl hover:bg-[var(--mac-sidebar-active)] transition-colors text-left cursor-pointer"
          >
            {safeAvatarUrl ? (
              <img
                src={safeAvatarUrl}
                alt={user?.nickname || user?.username || '用户头像'}
                className="w-8 h-8 sm:w-10 sm:h-10 rounded-full object-cover border border-white/50 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-[#1890ff] to-indigo-500 text-white flex items-center justify-center font-semibold text-xs sm:text-sm shrink-0 shadow-sm">
                {isAuthenticated && user ? (
                  (user.nickname || user.username).slice(0, 1).toUpperCase()
                ) : (
                  <User className="w-4 h-4 sm:w-5 sm:h-5" />
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs sm:text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
                {isAuthenticated && user ? user.nickname || user.username : '登录 / 注册'}
              </div>
              <div className="text-[10px] sm:text-[11px] text-[var(--mac-text-secondary)] truncate">
                {isAuthenticated && user ? `@${user.username} · 云同步中` : '开启多端云端同步'}
              </div>
            </div>
          </button>

          <div className="sm:hidden shrink-0 pr-1">
            <MacCloseButton onClick={onClose} />
          </div>
        </div>

        {/* 10 Settings Categories: capsule strip on < 640px, vertical list on >= 640px */}
        <nav
          aria-label="设置分类导航"
          className="flex sm:flex-col sm:flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar px-2.5 py-2 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-0.5"
        >
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const selected = activeTab === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSettingsTab(cat.id)}
                className={`shrink-0 sm:w-full flex items-center gap-1.5 sm:gap-2.5 px-3 py-1.5 sm:px-2.5 sm:py-2 rounded-full sm:rounded-lg text-xs sm:text-[13px] font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'bg-black/5 dark:bg-white/8 sm:bg-transparent sm:dark:bg-transparent text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span
                  className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full sm:rounded-md flex items-center justify-center shrink-0 ${
                    selected ? 'bg-white/20 text-white' : `${cat.badgeBg} text-white`
                  }`}
                >
                  <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                </span>
                <span className="whitespace-nowrap sm:truncate">{cat.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden sm:flex px-3 py-2.5 border-t border-[var(--mac-divider)] items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <SlidersHorizontal className="w-3 h-3" />
            WebDesk 设置
          </span>
          <span>Esc 关闭</span>
        </div>
      </aside>

      {/* Right Main Pane */}
      <div className="flex-1 min-w-0 min-h-0 mac-window-content flex flex-col">
        <header className="h-11 sm:h-12 shrink-0 px-4 sm:px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {currentCategory.label}
          </h2>

          <div className="flex items-center gap-3.5 shrink-0">
            <label
              htmlFor={advancedSwitchId}
              className="inline-flex items-center gap-2 text-xs text-[var(--mac-text-secondary)] cursor-pointer select-none"
            >
              <span className="font-medium text-[var(--mac-text-primary)]">高级设置</span>
              <MacSwitch
                id={advancedSwitchId}
                checked={showAdvanced}
                onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
                ariaLabel="显示高级设置"
              />
            </label>
            <div className="hidden sm:block">
              <MacCloseButton onClick={onClose} />
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-4 sm:p-5">
          {renderContent()}
        </div>
      </div>
    </ModalShell>
  );
};
