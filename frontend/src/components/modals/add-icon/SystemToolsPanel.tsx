import type React from 'react';
import { Blocks, Check, ExternalLink, PanelBottom, Plus } from 'lucide-react';
import { resolveRegistryLucideIcon } from '@/components/desktop/lucideIcons';
import type { ToolRegistryEntry } from '@/registry/toolRegistry';

export interface SystemToolsPanelProps {
  tools: readonly ToolRegistryEntry[];
  addedIds: Record<string, boolean>;
  toolPlacementStats: {
    onDesktop: ReadonlySet<string>;
    onCurrentPage: ReadonlySet<string>;
    onDock: ReadonlySet<string>;
  };
  onAddToolToDesktop: (tool: ToolRegistryEntry) => void;
  onPinToolToDock: (tool: ToolRegistryEntry) => void;
}

export const SystemToolsPanel: React.FC<SystemToolsPanelProps> = ({
  tools,
  addedIds,
  toolPlacementStats,
  onAddToolToDesktop,
  onPinToolToDock,
}) => {
  if (tools.length === 0) {
    return (
      <div className="py-16 text-center space-y-2">
        <div className="text-sm font-medium text-[var(--mac-text-primary)]">
          未找到匹配的系统入口或工具
        </div>
        <div className="text-xs text-[var(--mac-text-secondary)]">
          请尝试其他关键词搜索
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {(['system', 'utility'] as const).map((cat) => {
        const groupTools = tools.filter((t) => t.category === cat);
        if (groupTools.length === 0) return null;
        return (
          <div key={cat} className="space-y-2.5">
            <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              {cat === 'system' ? '核心系统入口 (5)' : '内置效率工具箱 (4)'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {groupTools.map((tool) => {
                const Icon = resolveRegistryLucideIcon(tool.iconName, Blocks);
                const inDesktop = toolPlacementStats.onDesktop.has(tool.id);
                const inCurrentPage = toolPlacementStats.onCurrentPage.has(tool.id);
                const inDock = toolPlacementStats.onDock.has(tool.id);
                const justAddedDesk = Boolean(addedIds[`tool-desk-${tool.id}`]);
                const justAddedDock = Boolean(addedIds[`tool-dock-${tool.id}`]);

                return (
                  <div
                    key={tool.id}
                    className="bg-mac p-4 flex flex-col justify-between gap-3.5"
                  >
                    <div className="flex items-start gap-3.5">
                      <div
                        className="w-12 h-12 rounded-2xl text-white flex items-center justify-center shadow-md shrink-0"
                        style={{ background: tool.gradient }}
                      >
                        <Icon className="w-6 h-6" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-[var(--mac-text-primary)]">
                            {tool.name}
                          </span>
                          {inDesktop ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                              已在桌面
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300">
                              桌面未放置
                            </span>
                          )}
                          {inDock && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
                              已在 Dock
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                          {tool.description}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--mac-divider)]">
                      <button
                        type="button"
                        onClick={() => tool.triggerAction()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        立即打开
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={inDock}
                          onClick={() => onPinToolToDock(tool)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                            justAddedDock
                              ? 'bg-emerald-500 text-white'
                              : inDock
                                ? 'bg-black/6 dark:bg-white/8 text-[var(--mac-text-secondary)] cursor-default'
                                : 'bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer'
                          }`}
                        >
                          {justAddedDock || inDock ? (
                            <>
                              <Check className="w-3 h-3" />
                              已在 Dock
                            </>
                          ) : (
                            <>
                              <PanelBottom className="w-3 h-3" />
                              固定到 Dock
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={inCurrentPage}
                          onClick={() => onAddToolToDesktop(tool)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                            justAddedDesk
                              ? 'bg-emerald-500 text-white'
                              : inCurrentPage
                                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 cursor-default'
                                : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer'
                          }`}
                        >
                          {justAddedDesk ? (
                            <>
                              <Check className="w-3 h-3" />
                              已添加
                            </>
                          ) : inCurrentPage ? (
                            <>
                              <Check className="w-3 h-3" />
                              本页已有
                            </>
                          ) : (
                            <>
                              <Plus className="w-3 h-3" />
                              添加到当前页
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};
