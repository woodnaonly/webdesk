import type React from 'react';
import { Suspense, useEffect, useId, useMemo, useState } from 'react';
import { Search, Shield, SlidersHorizontal, User, X } from 'lucide-react';
import { lazyWithRetry } from '@/components/ErrorBoundary';
import { type I18nKey, useI18n } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SettingsTabId } from '@/types';
import { isChromeExtension, resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, MacSwitch, ModalShell } from './ModalShell';
import { ColorSettingsPanel } from './settings/ColorSettingsPanel';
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

const SETTINGS_TAB_I18N_KEY: Record<SettingsTabId, I18nKey> = {
  openMode: 'settings.tab.openMode',
  searchBar: 'settings.tab.searchBar',
  dock: 'settings.tab.dock',
  icon: 'settings.tab.icon',
  clock: 'settings.tab.clock',
  wallpaper: 'settings.tab.wallpaper',
  color: 'settings.tab.color',
  layout: 'settings.tab.layout',
  backup: 'settings.tab.backup',
  reset: 'settings.tab.reset',
  about: 'settings.tab.about',
};

const SETTINGS_SEARCH_INDEX: Record<SettingsTabId, readonly string[]> = {
  openMode: [
    '打开方式',
    '新标签页',
    '当前页',
    '图标打开',
    '搜索打开',
    '右键',
    '右键菜单',
    '浏览器右键',
    'context menu',
    'right click',
    'open mode',
    'new tab',
  ],
  searchBar: [
    '搜索栏',
    '搜索引擎',
    '联想',
    '历史',
    '翻译',
    '高度',
    '圆角',
    '透明度',
    '本地优先',
    'tab',
    'bang',
    'search',
    'translate',
  ],
  dock: ['dock', '程序坞', '底部栏', '自动隐藏', '分隔线', '图标大小', '名称标签'],
  icon: ['图标', '网格', '大小', '尺寸', '圆角', '间距', '透明度', '名称颜色', '最大宽度', 'icon'],
  clock: ['时间', '时钟', '日期', '星期', '农历', '24小时', '秒针', '问候语', '天气播报', 'clock'],
  wallpaper: [
    '壁纸',
    '主题',
    '浅色',
    '深色',
    '日出日落',
    '模糊',
    '遮罩',
    '必应',
    '轮播',
    'wallpaper',
  ],
  color: [
    '颜色',
    '颜色设置',
    '文件夹背景',
    '文件夹',
    '背景',
    '文字颜色',
    '字体颜色',
    '文字大小',
    '字体大小',
    '字号',
    '缩放',
    '透明度',
    '搜索栏文字',
    '界面文字',
    'color',
    'text',
    'font size',
    'folder',
  ],
  layout: [
    '布局',
    '极简模式',
    '组件模式',
    '滚轮切页',
    '页码',
    '语言',
    '低配模式',
    '字体',
    '自定义css',
    '高级设置',
    'layout',
    'font',
    'css',
    'potato',
  ],
  backup: [
    '备份',
    '云端',
    '快照',
    '差异',
    'diff',
    '导入',
    '导出',
    'json',
    '分享',
    '短码',
    '预设主题',
    '服务器',
    'backup',
    'share',
    'sync',
  ],
  reset: ['重置', '恢复默认', '清除缓存', '初始化', 'reset'],
  about: ['关于', '版本', '快捷键', '源码', '隐私', 'about', 'version'],
};

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, initialTab }) => {
  const { t } = useI18n();
  const showAdvanced = useDesktopStore((s) => Boolean(s.settings.layout.showAdvancedSettings));
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const settingsTab = useModalStore((s) => s.settingsTab);
  const setSettingsTab = useModalStore((s) => s.setSettingsTab);
  const openModal = useModalStore((s) => s.openModal);
  const advancedSwitchId = useId();
  const [searchQuery, setSearchQuery] = useState('');

  const activeTab: SettingsTabId = settingsTab;

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return CATEGORIES;
    return CATEGORIES.filter((cat) => {
      const label = t(SETTINGS_TAB_I18N_KEY[cat.id]).toLowerCase();
      const kws = SETTINGS_SEARCH_INDEX[cat.id];
      return (
        label.includes(q) ||
        cat.id.toLowerCase().includes(q) ||
        kws.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [searchQuery, t]);

  useEffect(() => {
    if (!searchQuery.trim()) return;
    if (filteredCategories.length > 0 && !filteredCategories.some((c) => c.id === activeTab)) {
      setSettingsTab(filteredCategories[0].id);
    }
  }, [activeTab, filteredCategories, searchQuery, setSettingsTab]);

  useEffect(() => {
    if (open && initialTab) {
      setSettingsTab(initialTab);
    }
  }, [open, initialTab, setSettingsTab]);

  const currentCategory = CATEGORIES.find((c) => c.id === activeTab) ?? CATEGORIES[0];
  const currentCategoryLabel = t(SETTINGS_TAB_I18N_KEY[currentCategory.id]);
  const safeAvatarUrl =
    isAuthenticated && user?.avatar ? sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) : '';
  const showAdminEntry = isAuthenticated && user?.role === 'admin' && !isChromeExtension();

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
      case 'color':
        return <ColorSettingsPanel />;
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
      ariaLabel={t('settings.title')}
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
              <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center font-semibold text-xs sm:text-sm shrink-0 shadow-sm">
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

        {showAdminEntry && (
          <div className="px-2.5 pt-2 sm:px-2 sm:pt-2">
            <a
              href="/admin"
              title={t('topBar.adminConsoleTitle')}
              className="flex w-full items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-500/18 dark:text-amber-300"
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t('topBar.adminConsole')}</span>
            </a>
          </div>
        )}

        {/* Real-time Settings Search Box */}
        <div className="px-2.5 pt-2 sm:px-2 sm:pt-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mac-text-secondary)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索设置项..."
              aria-label="搜索设置项"
              className="w-full rounded-lg border border-[var(--mac-card-border)] bg-white/75 py-1.5 pr-7 pl-8 text-xs text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/45 dark:bg-white/10"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空设置搜索"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* 10 Settings Categories: capsule strip on < 640px, vertical list on >= 640px */}
        <nav
          aria-label={t('settings.navAria')}
          className="flex sm:flex-col sm:flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar px-2.5 py-2 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-0.5"
        >
          {filteredCategories.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-[var(--mac-text-secondary)]">
              未找到匹配的设置项
            </div>
          ) : (
            filteredCategories.map((cat) => {
              const Icon = cat.icon;
              const selected = activeTab === cat.id;
              const label = t(SETTINGS_TAB_I18N_KEY[cat.id]);
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-current={selected ? 'page' : undefined}
                  onClick={() => setSettingsTab(cat.id)}
                  className={`shrink-0 sm:w-full flex items-center gap-1.5 sm:gap-2.5 px-3 py-1.5 sm:px-2.5 sm:py-2 rounded-full sm:rounded-lg text-xs sm:text-[13px] font-medium transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--p-c)] text-white shadow-sm'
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
                  <span className="whitespace-nowrap sm:truncate">{label}</span>
                </button>
              );
            })
          )}
        </nav>

        <div className="hidden sm:flex px-3 py-2.5 border-t border-[var(--mac-divider)] items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <SlidersHorizontal className="w-3 h-3" />
            WebDesk {t('settings.title')}
          </span>
          <span>Esc {t('common.close')}</span>
        </div>
      </aside>

      {/* Right Main Pane */}
      <div className="flex-1 min-w-0 min-h-0 mac-window-content flex flex-col">
        <header className="h-11 sm:h-12 shrink-0 px-4 sm:px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {currentCategoryLabel}
          </h2>

          <div className="flex items-center gap-3.5 shrink-0">
            <label
              htmlFor={advancedSwitchId}
              className="inline-flex items-center gap-2 text-xs text-[var(--mac-text-secondary)] cursor-pointer select-none"
            >
              <span className="font-medium text-[var(--mac-text-primary)]">
                {t('settings.layout.advancedShort')}
              </span>
              <MacSwitch
                id={advancedSwitchId}
                checked={showAdvanced}
                onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
                ariaLabel={t('settings.layout.showAdvanced')}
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
