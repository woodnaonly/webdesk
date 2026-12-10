import type React from 'react';
import {
  Bookmark,
  Calendar,
  Clock,
  CloudSun,
  Eye,
  EyeOff,
  FilePlus2,
  FolderPlus,
  Globe2,
  Image as ImageIcon,
  Languages,
  LayoutGrid,
  Lock,
  MessageSquareHeart,
  Minimize2,
  Move,
  Plus,
  Puzzle,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  resetPageFreeLayoutToGrid,
  switchPageLayoutMode,
} from '@/components/desktop/freeLayoutActions';
import { toast } from '@/components/desktop/ToastContainer';
import { OPEN_CLOCK_ZONES_POPOVER_EVENT } from '@/components/widgets/ClockWidget';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { MenuButton, MenuDivider, MenuSectionTitle } from './MenuPrimitives';

export const EmptyDesktopMenu: React.FC<{ pageIndex: number }> = ({ pageIndex }) => {
  const { t, locale } = useI18n();
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const showIconName = useDesktopStore((s) => s.settings.icon.showName);
  const page = useDesktopStore((s) => s.pages[pageIndex]);

  const toggleEditMode = useDesktopStore((s) => s.toggleEditMode);
  const createEmptyFolder = useDesktopStore((s) => s.createEmptyFolder);
  const addPage = useDesktopStore((s) => s.addPage);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const setPageLayoutLocked = useDesktopStore((s) => s.setPageLayoutLocked);

  const isPageFree = page?.layoutMode === 'free';
  const isPageLocked = Boolean(page?.layoutLocked);

  return (
    <>
      <MenuButton
        icon={<Plus className="h-4 w-4" />}
        label={locale === 'en-US' ? t('contextMenu.addIcon') : '添加新图标 / 组件'}
        onClick={() => openModal('addIcon')}
      />
      {layoutMode !== 'minimal' && (
        <>
          <MenuButton
            icon={<Sparkles className="h-4 w-4 text-sky-500" />}
            label={
              isEditMode
                ? locale === 'en-US'
                  ? t('contextMenu.finishEdit')
                  : '完成整理桌面'
                : locale === 'en-US'
                  ? t('contextMenu.editLayout')
                  : '✨ 整理桌面（编辑模式）'
            }
            onClick={() => {
              toggleEditMode();
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={
              isPageFree ? (
                <LayoutGrid className="h-4 w-4 text-sky-500" />
              ) : (
                <Move className="h-4 w-4 text-sky-500" />
              )
            }
            label={isPageFree ? '切换本页为网格布局' : '切换本页为自由布局'}
            onClick={() => {
              const nextMode = isPageFree ? 'grid' : 'free';
              switchPageLayoutMode(pageIndex, nextMode);
              toast.info(
                nextMode === 'free'
                  ? '本页已切换为自由布局，任意拖动即可摆放'
                  : '本页已切换为网格布局（自由坐标已保留）',
              );
              closeContextMenu();
            }}
          />
          {isPageFree && (
            <>
              <MenuButton
                icon={
                  isPageLocked ? (
                    <Lock className="h-4 w-4 text-amber-500" />
                  ) : (
                    <Unlock className="h-4 w-4" />
                  )
                }
                label={isPageLocked ? '解锁本页自由布局' : '锁定本页自由布局'}
                checked={isPageLocked}
                onClick={() => {
                  const nextLocked = !isPageLocked;
                  setPageLayoutLocked(pageIndex, nextLocked);
                  toast.info(nextLocked ? '已锁定本页自由布局' : '已解锁本页自由布局');
                  closeContextMenu();
                }}
              />
              <MenuButton
                icon={<RotateCcw className="h-4 w-4" />}
                label="按网格重新整理本页"
                disabled={!page || page.items.length === 0}
                onClick={() => {
                  resetPageFreeLayoutToGrid(pageIndex);
                  closeContextMenu();
                }}
              />
            </>
          )}
        </>
      )}
      <MenuButton
        icon={<FolderPlus className="h-4 w-4" />}
        label={t('contextMenu.newFolder')}
        onClick={() => {
          createEmptyFolder('新建文件夹', pageIndex);
          toast.success('已新建文件夹');
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={<FilePlus2 className="h-4 w-4" />}
        label="新建分页"
        onClick={() => {
          const idx = addPage();
          toast.success(`已新建「第 ${idx + 1} 页」`);
          closeContextMenu();
        }}
      />
      <MenuDivider />
      <MenuButton
        icon={<ImageIcon className="h-4 w-4" />}
        label={t('contextMenu.changeWallpaper')}
        onClick={() => openModal('wallpaper')}
      />
      <MenuButton
        icon={
          layoutMode === 'widget' ? (
            <Minimize2 className="h-4 w-4" />
          ) : (
            <LayoutGrid className="h-4 w-4" />
          )
        }
        label={layoutMode === 'widget' ? t('topBar.minimalMode') : t('topBar.widgetMode')}
        onClick={() => {
          toggleLayoutMode();
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={showIconName ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        label={showIconName ? '隐藏图标名称' : '显示图标名称'}
        onClick={() => {
          const next = !showIconName;
          updateSettings({ icon: { showName: next } });
          toast.info(next ? '已显示桌面图标名称' : '已隐藏桌面图标名称');
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={<Bookmark className="h-4 w-4" />}
        label="书签管理"
        onClick={() => openModal('bookmarks')}
      />
      <MenuButton
        icon={<Puzzle className="h-4 w-4" />}
        label="扩展管理"
        onClick={() => openModal('extensions')}
      />
      <MenuDivider />
      <MenuButton
        icon={<Settings className="h-4 w-4" />}
        label={locale === 'en-US' ? t('contextMenu.settings') : '系统设置'}
        onClick={() => openModal('settings')}
      />
    </>
  );
};

export const ClockContextMenu: React.FC = () => {
  const { t } = useI18n();
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);
  const clock = useDesktopStore((s) => s.settings.clock);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  return (
    <>
      <MenuSectionTitle>主时钟快捷控制</MenuSectionTitle>
      <MenuButton
        icon={<Clock className="h-4 w-4" />}
        label="24 小时制"
        checked={clock.format24h}
        onClick={() => {
          updateSettings({ clock: { format24h: !clock.format24h } });
        }}
      />
      <MenuButton
        icon={<Clock className="h-4 w-4" />}
        label="显示秒针跳动"
        checked={clock.showSeconds}
        onClick={() => {
          updateSettings({ clock: { showSeconds: !clock.showSeconds } });
        }}
      />
      <MenuButton
        icon={<Calendar className="h-4 w-4" />}
        label="显示农历日期"
        checked={clock.showLunar}
        onClick={() => {
          updateSettings({ clock: { showLunar: !clock.showLunar } });
        }}
      />
      <MenuButton
        icon={<MessageSquareHeart className="h-4 w-4" />}
        label="人文时段问候语"
        checked={clock.showGreeting !== false}
        onClick={() => {
          updateSettings({
            clock: { showGreeting: clock.showGreeting === false },
          });
        }}
      />
      <MenuButton
        icon={<CloudSun className="h-4 w-4" />}
        label="自然语言天气简报"
        checked={Boolean(clock.showNaturalWeather)}
        onClick={() => {
          updateSettings({
            clock: { showNaturalWeather: !clock.showNaturalWeather },
          });
        }}
      />
      <MenuDivider />
      <MenuButton
        icon={<Globe2 className="h-4 w-4" />}
        label={`${t('clock.zones.manage')}...`}
        onClick={() => {
          closeContextMenu();
          window.dispatchEvent(new CustomEvent(OPEN_CLOCK_ZONES_POPOVER_EVENT));
        }}
      />
      <MenuButton
        icon={<Settings className="h-4 w-4" />}
        label="时间日期详细设置..."
        onClick={() => openModal('settings', { settingsTab: 'clock' })}
      />
    </>
  );
};

export const SearchBarContextMenu: React.FC = () => {
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const activeEngineId = useDesktopStore((s) => s.activeEngineId);
  const searchHistory = useDesktopStore((s) => s.searchHistory);
  const searchBar = useDesktopStore((s) => s.settings.searchBar);

  const setActiveEngine = useDesktopStore((s) => s.setActiveEngine);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const clearSearchHistory = useDesktopStore((s) => s.clearSearchHistory);

  return (
    <>
      <MenuSectionTitle>快速切换搜索引擎</MenuSectionTitle>
      {searchEngines
        .filter((e) => e.enabled)
        .slice(0, 6)
        .map((eng) => (
          <MenuButton
            key={eng.id}
            icon={<Search className="h-3.5 w-3.5" />}
            label={eng.name}
            checked={eng.id === activeEngineId}
            onClick={() => {
              setActiveEngine(eng.id);
              closeContextMenu();
            }}
          />
        ))}
      <MenuDivider />
      <MenuButton
        icon={<Languages className="h-4 w-4" />}
        label="显示快捷翻译按钮"
        checked={searchBar.enableTranslate}
        onClick={() => {
          updateSettings({
            searchBar: { enableTranslate: !searchBar.enableTranslate },
          });
        }}
      />
      <MenuButton
        icon={<Sparkles className="h-4 w-4" />}
        label="回车优先本地命中"
        checked={Boolean(searchBar.localSearchFirst)}
        onClick={() => {
          updateSettings({
            searchBar: { localSearchFirst: !searchBar.localSearchFirst },
          });
        }}
      />
      <MenuButton
        icon={<Trash2 className="h-4 w-4" />}
        label={`清空搜索历史 (${searchHistory.length})`}
        disabled={searchHistory.length === 0}
        onClick={() => {
          clearSearchHistory();
          toast.info('已清空搜索历史');
          closeContextMenu();
        }}
      />
      <MenuDivider />
      <MenuButton
        icon={<Settings className="h-4 w-4" />}
        label="搜索栏详细设置..."
        onClick={() => openModal('settings', { settingsTab: 'searchBar' })}
      />
    </>
  );
};
