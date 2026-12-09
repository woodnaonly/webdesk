import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  ExternalLink,
  Flame,
  RefreshCw,
  Rss,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { HotListItem, HotSourceId } from '@/types';
import { ActionPopover } from '../ActionPopover';
import {
  ALL_HOT_SOURCES,
  type HotSourceMeta,
  formatHotMetric,
  getRankBadgeClass,
} from './hotListUtils';

export type HotListActiveTab = HotSourceId | 'rss';

export const HotListSkeletonRows: React.FC<{ count: number }> = ({ count }) => (
  <div className="space-y-2 py-1 animate-pulse">
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="flex items-center gap-2">
        <div className="w-4 h-4 rounded bg-white/15 shrink-0" />
        <div className="h-3 flex-1 rounded bg-white/15" />
        <div className="h-2.5 w-8 rounded bg-white/10 shrink-0" />
      </div>
    ))}
  </div>
);

export const HotListErrorState: React.FC<{
  errorMsg: string | null;
  compact?: boolean;
  onRetry: () => void;
}> = ({ errorMsg, compact = false, onRetry }) => (
  <div className="flex-1 flex flex-col items-center justify-center text-center gap-1.5 py-4 px-2">
    <AlertTriangle className="w-4 h-4 text-amber-400" />
    {!compact && (
      <span className="text-[11px] text-white/65 line-clamp-2">
        {errorMsg || '暂时无法获取该榜单'}
      </span>
    )}
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onRetry();
      }}
      className="px-2.5 py-1 rounded-lg bg-white/14 hover:bg-white/24 text-[11px] text-white transition cursor-pointer"
    >
      点击重试
    </button>
  </div>
);

export interface HotListPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  sourceMeta: HotSourceMeta;
  activeTab: HotListActiveTab;
  enabledSources: readonly HotSourceId[];
  rssUrl: string;
  rssTitle: string;
  rssFeedDisplayTitle: string;
  items: readonly HotListItem[];
  loading: boolean;
  errorMsg: string | null;
  onSelectTab: (tab: HotListActiveTab) => void;
  onToggleEnabledSource: (source: HotSourceId) => void;
  onSaveRssConfig: (url: string, title: string) => void;
  onRefresh: () => void;
  onOpenItem: (entry: HotListItem, e: React.MouseEvent) => void;
  onBookmarkItem: (entry: HotListItem) => void;
}

export const HotListPopover: React.FC<HotListPopoverProps> = ({
  open,
  onClose,
  anchorEl,
  sourceMeta,
  activeTab,
  enabledSources,
  rssUrl,
  rssTitle,
  rssFeedDisplayTitle,
  items,
  loading,
  errorMsg,
  onSelectTab,
  onToggleEnabledSource,
  onSaveRssConfig,
  onRefresh,
  onOpenItem,
  onBookmarkItem,
}) => {
  const [keyword, setKeyword] = useState('');
  const [showSourceManager, setShowSourceManager] = useState(false);
  const [rssUrlInput, setRssUrlInput] = useState(rssUrl);
  const [rssTitleInput, setRssTitleInput] = useState(rssTitle);

  useEffect(() => {
    setRssUrlInput(rssUrl);
    setRssTitleInput(rssTitle);
  }, [rssUrl, rssTitle]);

  const filteredItems = useMemo(() => {
    const clean = keyword.trim().toLowerCase();
    if (!clean) return items;
    return items.filter(
      (entry) =>
        entry.title.toLowerCase().includes(clean) ||
        (entry.desc?.toLowerCase().includes(clean) ?? false),
    );
  }, [items, keyword]);

  const isRssTab = activeTab === 'rss';
  const headerTitle = isRssTab ? rssFeedDisplayTitle || 'RSS 订阅' : sourceMeta.fullName;

  const handleRssSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveRssConfig(rssUrlInput.trim(), rssTitleInput.trim());
  };

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={520} maxHeight={600}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {isRssTab ? (
            <Rss className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <Flame className="w-4 h-4 text-orange-400 shrink-0" />
          )}
          <span className="text-sm font-semibold truncate">{headerTitle}</span>
          {items.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/70 shrink-0">
              {keyword.trim() ? `${filteredItems.length}/${items.length}` : `Top ${items.length}`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowSourceManager((v) => !v)}
            className={`p-1.5 rounded-lg transition cursor-pointer ${
              showSourceManager
                ? 'bg-orange-500/30 text-orange-200'
                : 'bg-white/8 hover:bg-white/18 text-white/80 hover:text-white'
            }`}
            title="管理启用的榜单源"
            aria-label="管理启用的榜单源"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/18 text-white/80 hover:text-white transition cursor-pointer"
            title="强制刷新榜单"
            aria-label="强制刷新榜单"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mac-traffic-close"
            aria-label="关闭热榜浮层"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      {/* Source Tabs + Dedicated RSS Tab */}
      <div className="px-3 py-2 border-b border-white/10 flex items-center gap-1 overflow-x-auto desktop-scrollbar shrink-0 bg-black/15">
        {ALL_HOT_SOURCES.filter((s) => enabledSources.includes(s.id)).map((src) => (
          <button
            key={src.id}
            type="button"
            onClick={() => onSelectTab(src.id)}
            className={`px-2.5 py-1 rounded-lg text-xs whitespace-nowrap transition cursor-pointer ${
              activeTab === src.id
                ? 'bg-orange-500 text-white font-semibold shadow-xs'
                : 'text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            {src.shortLabel}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onSelectTab('rss')}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs whitespace-nowrap transition cursor-pointer ${
            isRssTab
              ? 'bg-amber-500 text-slate-950 font-semibold shadow-xs'
              : 'text-amber-200/85 hover:bg-white/10 hover:text-amber-100'
          }`}
        >
          <Rss className="w-3 h-3" />
          <span>RSS 订阅</span>
        </button>
      </div>

      {/* Inline Quick Source Toggles */}
      {showSourceManager && (
        <div className="px-3 py-2 border-b border-white/10 bg-white/[0.04] space-y-1.5 shrink-0">
          <div className="text-[11px] text-white/65">
            快捷启用 / 隐藏榜单数据源（至少保留 1 项）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {ALL_HOT_SOURCES.map((src) => {
              const enabled = enabledSources.includes(src.id);
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => onToggleEnabledSource(src.id)}
                  aria-pressed={enabled}
                  className={`px-2 py-0.5 rounded-md text-[11px] border transition cursor-pointer ${
                    enabled
                      ? 'bg-orange-500/25 border-orange-400/40 text-orange-100 font-medium'
                      : 'bg-white/6 border-white/12 text-white/55 hover:text-white/85'
                  }`}
                >
                  {enabled ? '✓ ' : '+ '}
                  {src.shortLabel}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Custom RSS Feed Config Form (visible when RSS tab is active) */}
      {isRssTab && (
        <form
          onSubmit={handleRssSubmit}
          className="px-3 py-2.5 border-b border-white/10 bg-black/15 space-y-2 shrink-0"
        >
          <div className="flex items-center gap-1.5">
            <input
              type="url"
              value={rssUrlInput}
              onChange={(e) => setRssUrlInput(e.target.value)}
              placeholder="粘贴公网 RSS / Atom 订阅地址，如 https://example.com/feed.xml"
              aria-label="RSS 订阅地址"
              className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none focus:border-amber-400"
            />
            <button
              type="submit"
              disabled={!rssUrlInput.trim() || loading}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-xs transition cursor-pointer shrink-0"
            >
              加载订阅
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={rssTitleInput}
              onChange={(e) => setRssTitleInput(e.target.value)}
              placeholder="自定义订阅名称（可选，留空自动使用源标题）"
              aria-label="自定义 RSS 订阅名称"
              className="flex-1 min-w-0 bg-white/8 border border-white/12 rounded-lg px-2.5 py-1 text-[11px] text-white placeholder:text-white/40 focus:outline-none focus:border-amber-400"
            />
            {rssUrl && (
              <button
                type="button"
                onClick={() => {
                  setRssUrlInput('');
                  setRssTitleInput('');
                  onSaveRssConfig('', '');
                }}
                className="px-2 py-1 rounded-lg bg-white/8 hover:bg-rose-500/25 text-[11px] text-white/70 hover:text-rose-200 transition cursor-pointer shrink-0"
              >
                清除订阅
              </button>
            )}
          </div>
        </form>
      )}

      {/* Keyword Search Filter */}
      <div className="px-3 py-2 border-b border-white/10 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-white/45 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="按关键词筛选标题或摘要..."
            aria-label="筛选热榜关键词"
            className="w-full bg-white/8 border border-white/12 rounded-lg pl-8 pr-7 py-1.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-orange-400/70"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-white/45 hover:text-white cursor-pointer"
              aria-label="清除关键词筛选"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Full List */}
      <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-2.5 space-y-1">
        {isRssTab && !rssUrl ? (
          <div className="py-12 text-center text-xs text-white/55 space-y-1">
            <div>粘贴任意公开 RSS 2.0 或 Atom 订阅链接开始阅读</div>
            <div className="text-[11px] text-white/40">
              服务端内置公网 SSRF 安全校验与纯文本净化
            </div>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="px-2">
            <HotListSkeletonRows count={10} />
          </div>
        ) : errorMsg && items.length === 0 ? (
          <HotListErrorState errorMsg={errorMsg} onRetry={onRefresh} />
        ) : filteredItems.length === 0 ? (
          <div className="py-12 text-center text-xs text-white/50">
            {keyword.trim() ? `未找到包含「${keyword.trim()}」的条目` : '暂无数据，请稍后刷新重试'}
          </div>
        ) : (
          filteredItems.slice(0, 30).map((entry, idx) => {
            const hotText = formatHotMetric(entry.hot);
            return (
              <div
                key={`${entry.id}-${idx}`}
                className="group w-full flex items-start gap-1.5 rounded-xl px-2 py-1.5 hover:bg-white/10 transition"
              >
                <button
                  type="button"
                  onClick={(e) => onOpenItem(entry, e)}
                  className="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer"
                >
                  <span
                    className={`mt-0.5 w-5 h-5 rounded-md text-[10px] flex items-center justify-center shrink-0 tabular-nums ${getRankBadgeClass(
                      idx,
                    )}`}
                  >
                    {idx + 1}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-white/95 group-hover:text-orange-200 leading-snug line-clamp-2 transition">
                      {entry.title}
                    </div>
                    {entry.desc && (
                      <div className="text-[10px] text-white/50 truncate mt-0.5">{entry.desc}</div>
                    )}
                  </div>
                </button>
                <div className="flex items-center gap-1 shrink-0 mt-0.5">
                  {hotText && (
                    <span className="text-[10px] text-orange-300/85 tabular-nums">{hotText}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => onBookmarkItem(entry)}
                    className="p-1 rounded-md text-white/45 opacity-75 group-hover:opacity-100 hover:bg-white/15 hover:text-sky-300 transition cursor-pointer"
                    title="收藏到桌面"
                    aria-label={`收藏「${entry.title}」到桌面`}
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                  </button>
                  <ExternalLink className="w-3 h-3 text-white/30 opacity-0 group-hover:opacity-100 transition" />
                </div>
              </div>
            );
          })
        )}
      </div>
    </ActionPopover>
  );
};
