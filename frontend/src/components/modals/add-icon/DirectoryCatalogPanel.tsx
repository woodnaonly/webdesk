import type React from 'react';
import { Check, Loader2, Plus } from 'lucide-react';
import { FaviconBadge } from '@/components/modals/ModalShell';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import type { DirectoryLink, RoleCategory } from '@/types';
import { getFaviconUrl } from '@/utils/layout';

export interface DirectoryCatalogPanelProps {
  keyword: string;
  selectedCategory: string;
  selectedRole: string;
  roles: readonly RoleCategory[];
  links: readonly DirectoryLink[];
  linksLoading: boolean;
  addedIds: Record<string, boolean>;
  existingUrls: ReadonlySet<string>;
  onSelectRole: (roleId: string) => void;
  onAddDirectoryLink: (link: DirectoryLink) => void;
}

export const DirectoryCatalogPanel: React.FC<DirectoryCatalogPanelProps> = ({
  keyword,
  selectedCategory,
  selectedRole,
  roles,
  links,
  linksLoading,
  addedIds,
  existingUrls,
  onSelectRole,
  onAddDirectoryLink,
}) => {
  const trimmedKeyword = keyword.trim();

  const {
    visibleItems,
    totalCount,
    visibleCount,
    hasMore,
    loadMore,
    sentinelRef,
  } = useProgressiveList(links, {
    threshold: 60,
    initialCount: 60,
    batchSize: 60,
    resetKey: `${selectedCategory}:${selectedRole}:${trimmedKeyword}`,
  });

  return (
    <div className="space-y-4">
      {!trimmedKeyword && selectedCategory === 'career' && roles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {roles.map((role) => {
            const active = selectedRole === role.id;
            return (
              <button
                key={role.id}
                type="button"
                onClick={() => onSelectRole(role.id)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                  active
                    ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                    : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                }`}
              >
                {role.name}
              </button>
            );
          })}
        </div>
      )}

      {linksLoading && links.length === 0 ? (
        <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          正在加载网址导航...
        </div>
      ) : links.length === 0 ? (
        <div className="py-16 text-center space-y-2">
          <div className="text-sm font-medium text-[var(--mac-text-primary)]">
            未找到匹配的站点
          </div>
          <div className="text-xs text-[var(--mac-text-secondary)]">
            试试其他关键词，或切换到「自定义图标」手动添加任意网站
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {visibleItems.map((link) => {
              const isAdded = Boolean(addedIds[link.id] || existingUrls.has(link.url));
              return (
                <div
                  key={link.id}
                  className="nav-card-lift bg-mac p-3 flex items-center gap-3"
                >
                  <FaviconBadge
                    src={link.icon || getFaviconUrl(link.url)}
                    name={link.name}
                    url={link.url}
                    bgColor={link.bgColor}
                    iconText={link.iconText}
                    sizeClass="w-10 h-10"
                    roundedClass="rounded-xl"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
                      {link.name}
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)] truncate mt-0.5">
                      {link.description || link.url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAddDirectoryLink(link)}
                    className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                      isAdded
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30'
                        : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm'
                    }`}
                  >
                    {isAdded ? (
                      <>
                        <Check className="w-3 h-3" />
                        已添加
                      </>
                    ) : (
                      <>
                        <Plus className="w-3 h-3" />
                        添加
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div ref={sentinelRef} className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={loadMore}
                className="px-4 py-1.5 rounded-full text-xs font-medium bg-mac hover:border-[#1890ff] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition cursor-pointer"
              >
                已展示 {visibleCount} / {totalCount} 个站点 · 向下滚动或点击继续加载
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
