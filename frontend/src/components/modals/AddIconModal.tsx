import type React from 'react';
import { Blocks, Compass, PlusCircle, Search, Wrench } from 'lucide-react';
import { useI18n } from '@/i18n';
import { TOOL_LIST } from '@/registry/toolRegistry';
import { WIDGET_CATEGORY_LABELS, WIDGET_LIST } from '@/registry/widgetRegistry';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { type AddIconTabId, useModalStore } from '@/store/useModalStore';
import { MacCloseButton, ModalShell } from './ModalShell';
import { CustomIconFormPanel } from './add-icon/CustomIconFormPanel';
import { DirectoryCatalogPanel } from './add-icon/DirectoryCatalogPanel';
import { SystemToolsPanel } from './add-icon/SystemToolsPanel';
import { useAddIconCatalog } from './add-icon/useAddIconCatalog';
import { WidgetCenterPanel } from './add-icon/WidgetCenterPanel';

export interface AddIconModalProps {
  open: boolean;
  onClose: () => void;
}

export const AddIconModal: React.FC<AddIconModalProps> = ({ open, onClose }) => {
  const { t, locale } = useI18n();
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const addIconTab = useModalStore((s) => s.addIconTab);
  const setAddIconTab = useModalStore((s) => s.setAddIconTab);

  const {
    catalog,
    keyword,
    setKeyword,
    selectedCategory,
    setSelectedCategory,
    selectedRole,
    setSelectedRole,
    links,
    linksLoading,
    addedIds,
    existingUrls,
    widgetCategoryFilter,
    setWidgetCategoryFilter,
    widgetSizes,
    setWidgetSizes,
    widgetInstanceStats,
    toolPlacementStats,
    filteredWidgets,
    filteredTools,
    handleAddDirectoryLink,
    handleAddWidget,
    handleAddToolToDesktop,
    handlePinToolToDock,
    addItemToDesktop,
    addItemToFolder,
    addDockItem,
    pages,
    currentPage,
  } = useAddIconCatalog(open, addIconTab);

  const tabs: Array<{
    id: AddIconTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    { id: 'directory', label: locale === 'en-US' ? 'Directory' : '网址导航', icon: Compass },
    {
      id: 'widgets',
      label: locale === 'en-US' ? 'Widgets' : '桌面小组件',
      icon: Blocks,
      badge: String(WIDGET_LIST.length),
    },
    {
      id: 'tools',
      label: locale === 'en-US' ? 'System & Tools' : '系统与工具',
      icon: Wrench,
      badge: String(TOOL_LIST.length),
    },
    { id: 'custom', label: locale === 'en-US' ? 'Custom Icon' : '自定义图标', icon: PlusCircle },
  ];

  const searchPlaceholder =
    addIconTab === 'widgets'
      ? `搜索 ${WIDGET_LIST.length} 款小组件...`
      : addIconTab === 'tools'
        ? '搜索系统与内置工具...'
        : '搜索精选网站...';

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={t('addIcon.title')}
      className="w-[1040px] max-w-[95vw] h-[640px] max-h-[90vh] flex flex-col sm:flex-row"
    >
      <aside className="w-full sm:w-[208px] shrink-0 mac-sidebar border-b sm:border-b-0 sm:border-r border-[var(--mac-divider)] flex flex-col">
        <div className="px-3 py-2.5 sm:p-3 border-b border-[var(--mac-divider)] flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                if (addIconTab === 'custom' && e.target.value.trim()) {
                  setAddIconTab('directory');
                }
              }}
              placeholder={searchPlaceholder}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg text-xs bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
          </div>
          <div className="sm:hidden shrink-0">
            <MacCloseButton onClick={onClose} />
          </div>
        </div>

        <div className="flex sm:flex-col overflow-x-auto sm:overflow-x-hidden mac-scrollbar px-2.5 py-1.5 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-0.5 border-b border-[var(--mac-divider)]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = addIconTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setAddIconTab(tab.id)}
                className={`shrink-0 sm:w-full flex items-center justify-between gap-1.5 sm:gap-2 px-3 py-1.5 sm:px-2.5 sm:py-2 rounded-full sm:rounded-lg text-xs sm:text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--p-c)] text-white shadow-sm'
                    : 'bg-black/5 dark:bg-white/8 sm:bg-transparent sm:dark:bg-transparent text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap sm:truncate">
                  <Icon className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                  <span className="sm:truncate">{tab.label}</span>
                </span>
                {tab.badge && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                      active
                        ? 'bg-white/25 text-white'
                        : 'bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)]'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {addIconTab === 'directory' ? (
          <nav className="flex sm:flex-col sm:flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar px-2.5 py-1.5 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-0.5">
            <div className="hidden sm:block px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              导航分类 ({catalog.categories.length})
            </div>
            {catalog.categories.map((cat) => {
              const active = !keyword.trim() && selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    setKeyword('');
                    setSelectedCategory(cat.id);
                  }}
                  className={`shrink-0 sm:w-full text-left px-2.5 py-1 sm:py-1.5 rounded-full sm:rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)]/15 text-[var(--p-c)] font-semibold'
                      : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </nav>
        ) : addIconTab === 'widgets' ? (
          <div className="flex sm:flex-col sm:flex-1 px-2.5 py-1.5 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar">
            <div className="hidden sm:block px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              小组件分类
            </div>
            {(
              [
                ['all', `全部小组件 (${WIDGET_LIST.length})`],
                ['productivity', WIDGET_CATEGORY_LABELS.productivity],
                ['lifestyle', WIDGET_CATEGORY_LABELS.lifestyle],
                ['information', WIDGET_CATEGORY_LABELS.information],
                ['tools', WIDGET_CATEGORY_LABELS.tools],
              ] as const
            ).map(([catId, label]) => {
              const active = widgetCategoryFilter === catId;
              return (
                <button
                  key={catId}
                  type="button"
                  onClick={() => setWidgetCategoryFilter(catId)}
                  className={`shrink-0 sm:w-full text-left px-2.5 py-1 sm:py-1.5 rounded-full sm:rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)]/15 text-[var(--p-c)] font-semibold'
                      : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
            <div className="hidden sm:block px-2 pt-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
              支持 5
              档尺寸自由混排，标记「多实例」的组件可重复添加并右键独立配置城市、时区、热榜源与纪念日。
            </div>
          </div>
        ) : addIconTab === 'tools' ? (
          <div className="hidden sm:block flex-1 p-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed space-y-2">
            <p>
              汇总全部{' '}
              <strong className="text-[var(--mac-text-primary)]">{TOOL_LIST.length} 项</strong>{' '}
              系统入口与极客效率工具。
            </p>
            <p>
              误删「系统设置」「壁纸画廊」或「JSON
              工具」后，随时在此一键恢复到当前桌面页或固定回底部 Dock 栏。
            </p>
          </div>
        ) : (
          <div className="hidden sm:block flex-1 p-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed space-y-2">
            <p>
              输入任意网址自动抓取图标与标题，免登录支持本地图片上传及{' '}
              <strong className="text-[var(--mac-text-primary)]">Iconify 20万+ 矢量图标</strong>{' '}
              自由改色。
            </p>
          </div>
        )}
      </aside>

      <div className="flex-1 min-w-0 min-h-0 mac-window-content flex flex-col">
        <header className="h-11 sm:h-12 shrink-0 px-4 sm:px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
              {addIconTab === 'directory'
                ? keyword.trim()
                  ? `搜索「${keyword.trim()}」`
                  : (catalog.categories.find((c) => c.id === selectedCategory)?.name ?? '网址导航')
                : addIconTab === 'widgets'
                  ? '桌面小组件中心'
                  : addIconTab === 'tools'
                    ? '系统入口与内置工具箱'
                    : '自定义网站与矢量图标'}
            </h2>
            {addIconTab === 'directory' && (
              <span className="text-xs text-[var(--mac-text-secondary)] shrink-0">
                ({links.length} 个站点)
              </span>
            )}
            {addIconTab === 'widgets' && (
              <span className="text-xs text-[var(--mac-text-secondary)] shrink-0">
                ({filteredWidgets.length} 款组件)
              </span>
            )}
            {addIconTab === 'tools' && (
              <span className="text-xs text-[var(--mac-text-secondary)] shrink-0">
                ({filteredTools.length} 项工具)
              </span>
            )}
          </div>
          <div className="hidden sm:block">
            <MacCloseButton onClick={onClose} />
          </div>
        </header>

        <div
          data-progressive-scroll-root="1"
          className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-3.5 sm:p-5"
        >
          {addIconTab === 'directory' && (
            <DirectoryCatalogPanel
              keyword={keyword}
              selectedCategory={selectedCategory}
              selectedRole={selectedRole}
              roles={catalog.roles}
              links={links}
              linksLoading={linksLoading}
              addedIds={addedIds}
              existingUrls={existingUrls}
              onSelectRole={setSelectedRole}
              onAddDirectoryLink={handleAddDirectoryLink}
            />
          )}

          {addIconTab === 'widgets' && (
            <WidgetCenterPanel
              widgets={filteredWidgets}
              widgetSizes={widgetSizes}
              addedIds={addedIds}
              widgetInstanceStats={widgetInstanceStats}
              onSelectSize={(widgetType, sz) =>
                setWidgetSizes((prev) => ({ ...prev, [widgetType]: sz }))
              }
              onAddWidget={handleAddWidget}
            />
          )}

          {addIconTab === 'tools' && (
            <SystemToolsPanel
              tools={filteredTools}
              addedIds={addedIds}
              toolPlacementStats={toolPlacementStats}
              onAddToolToDesktop={handleAddToolToDesktop}
              onPinToolToDock={handlePinToolToDock}
            />
          )}

          {addIconTab === 'custom' && (
            <CustomIconFormPanel
              isAuthenticated={isAuthenticated}
              iconBorderRadius={iconBorderRadius}
              pages={pages}
              currentPage={currentPage}
              onAddDesktopItem={addItemToDesktop}
              onAddItemToFolder={addItemToFolder}
              onAddDockItem={addDockItem}
            />
          )}
        </div>
      </div>
    </ModalShell>
  );
};
