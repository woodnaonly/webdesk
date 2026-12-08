import type React from 'react';
import { Blocks, Check, Plus } from 'lucide-react';
import { resolveRegistryLucideIcon } from '@/components/desktop/lucideIcons';
import type { WidgetRegistryEntry } from '@/registry/widgetRegistry';
import type { ItemSize } from '@/types';

export interface WidgetCenterPanelProps {
  widgets: readonly WidgetRegistryEntry[];
  widgetSizes: Record<string, ItemSize>;
  addedIds: Record<string, boolean>;
  widgetInstanceStats: {
    totalByType: Record<string, number>;
    currentPageByType: Record<string, number>;
  };
  onSelectSize: (widgetType: string, size: ItemSize) => void;
  onAddWidget: (entry: WidgetRegistryEntry) => void;
}

export const WidgetCenterPanel: React.FC<WidgetCenterPanelProps> = ({
  widgets,
  widgetSizes,
  addedIds,
  widgetInstanceStats,
  onSelectSize,
  onAddWidget,
}) => {
  if (widgets.length === 0) {
    return (
      <div className="py-16 text-center space-y-2">
        <div className="text-sm font-medium text-[var(--mac-text-primary)]">
          未找到匹配的小组件
        </div>
        <div className="text-xs text-[var(--mac-text-secondary)]">
          试试清空搜索词或切换左侧小组件分类
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {widgets.map((entry) => {
        const Icon = resolveRegistryLucideIcon(entry.iconName, Blocks);
        const chosenSize = widgetSizes[entry.type] ?? entry.defaultSize;
        const justAdded = Boolean(addedIds[`widget-${entry.type}`]);
        const totalCount = widgetInstanceStats.totalByType[entry.type] ?? 0;
        const currentPageCount = widgetInstanceStats.currentPageByType[entry.type] ?? 0;
        const singleLockedOnCurrent = !entry.allowMultiple && currentPageCount > 0;

        return (
          <div
            key={entry.type}
            className="bg-mac p-4 flex flex-col justify-between gap-3.5"
          >
            <div className="flex items-start gap-3.5">
              <div
                className="w-13 h-13 rounded-2xl text-white flex items-center justify-center shadow-md shrink-0"
                style={{ background: entry.accentGradient }}
              >
                <Icon className="w-6 h-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-[var(--mac-text-primary)]">
                    {entry.name}
                  </span>
                  {entry.allowMultiple && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
                      多实例
                    </span>
                  )}
                  {totalCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                      桌面已有 {totalCount}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                  {entry.description}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--mac-divider)]">
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-[var(--mac-text-secondary)] mr-0.5">
                  尺寸:
                </span>
                {entry.supportedSizes.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => onSelectSize(entry.type, sz)}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      chosenSize === sz
                        ? 'bg-[#1890ff] text-white'
                        : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-white dark:hover:bg-white/20'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={singleLockedOnCurrent}
                onClick={() => onAddWidget(entry)}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  justAdded
                    ? 'bg-emerald-500 text-white cursor-pointer'
                    : singleLockedOnCurrent
                      ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 cursor-default'
                      : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer'
                }`}
              >
                {justAdded ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    已添加
                  </>
                ) : singleLockedOnCurrent ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    本页已存在
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    {entry.allowMultiple && totalCount > 0 ? '再添一张' : '添加到桌面'}
                  </>
                )}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
