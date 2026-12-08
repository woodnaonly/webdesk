import type React from 'react';
import {
  CheckSquare,
  Crosshair,
  Folder,
  Globe,
  History,
  Search,
  Settings as SettingsIcon,
  StickyNote,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { TileIconVisual } from '../TileVisual';

function renderLocalHitIcon(hit: OmniSearchHit): React.ReactNode {
  if (hit.kind === 'bookmark' || hit.kind === 'dock') {
    return (
      <TileIconVisual
        id={hit.id}
        type={hit.itemType ?? 'link'}
        name={hit.title}
        url={hit.url}
        icon={hit.icon}
        iconText={hit.iconText}
        bgColor={hit.bgColor}
        action={hit.action}
        size={28}
        borderRadius={8}
        mini
      />
    );
  }
  if (hit.kind === 'folder') {
    return (
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-sky-500/20 text-sky-600 dark:bg-sky-400/20 dark:text-sky-300">
        <Folder className="h-4 w-4" />
      </span>
    );
  }
  if (hit.kind === 'setting') {
    return (
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-slate-500/18 text-slate-700 dark:bg-white/12 dark:text-zinc-200">
        <SettingsIcon className="h-4 w-4" />
      </span>
    );
  }
  if (hit.kind === 'note') {
    return (
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-amber-500/20 text-amber-600 dark:bg-amber-400/20 dark:text-amber-300">
        <StickyNote className="h-4 w-4" />
      </span>
    );
  }
  if (hit.kind === 'todo') {
    return (
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-emerald-500/20 text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-300">
        <CheckSquare className="h-4 w-4" />
      </span>
    );
  }
  if (hit.action) {
    return (
      <TileIconVisual
        id={hit.id}
        type={hit.itemType ?? 'tool'}
        name={hit.title}
        iconText={hit.iconText}
        bgColor={hit.bgColor}
        action={hit.action}
        size={28}
        borderRadius={8}
        mini
      />
    );
  }
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-indigo-500/20 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-300">
      <Wrench className="h-4 w-4" />
    </span>
  );
}

export interface OmniSuggestionsDropdownProps {
  listboxId?: string;
  trimmedQuery: string;
  directUrl: string | null;
  localHits: OmniSearchHit[];
  suggestions: string[];
  showSuggestions: boolean;
  localSearchFirst: boolean;
  activeEngineName?: string;
  activeIndex: number;
  rowIndexByKey: Map<string, number>;
  onSetActiveIndex: (index: number) => void;
  onExecuteDirectUrl: (url: string) => void;
  onExecuteSearch: (text: string) => void;
  onSelectSuggestion: (text: string) => void;
  onExecuteLocalHit: (hit: OmniSearchHit) => void;
  onLocateLocalHit: (hit: OmniSearchHit) => void;
}

export const OmniSuggestionsDropdown: React.FC<OmniSuggestionsDropdownProps> = ({
  listboxId,
  trimmedQuery,
  directUrl,
  localHits,
  suggestions,
  showSuggestions,
  localSearchFirst,
  activeEngineName,
  activeIndex,
  rowIndexByKey,
  onSetActiveIndex,
  onExecuteDirectUrl,
  onExecuteSearch,
  onSelectSuggestion,
  onExecuteLocalHit,
  onLocateLocalHit,
}) => (
  <div
    id={listboxId}
    role="listbox"
    aria-label="搜索建议与本地结果"
    className="glass-suggest animate-modal-in mac-scrollbar absolute top-[calc(100%+10px)] left-0 max-h-[66vh] w-full overflow-y-auto rounded-[20px] py-2"
  >
    {/* Direct URL Row (when matched) */}
    {directUrl &&
      (() => {
        const directKey = `direct-${directUrl}`;
        const directIdx = rowIndexByKey.get(directKey) ?? 0;
        const webKey = `web-${trimmedQuery}`;
        const webIdx = rowIndexByKey.get(webKey) ?? 1;
        return (
          <div className="px-2 pb-1">
            <button
              id={listboxId ? `${listboxId}-opt-${directIdx}` : undefined}
              role="option"
              aria-selected={activeIndex === directIdx}
              type="button"
              data-nav-index={directIdx}
              data-active={activeIndex === directIdx ? 'true' : 'false'}
              onMouseEnter={() => onSetActiveIndex(directIdx)}
              onClick={() => onExecuteDirectUrl(directUrl)}
              className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-left text-[14px] transition-colors ${
                activeIndex === directIdx
                  ? 'bg-[#1890ff] text-white shadow-sm'
                  : 'text-slate-800 hover:bg-white/45 dark:text-zinc-100 dark:hover:bg-white/12'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5 font-medium">
                <Globe className="h-4 w-4 shrink-0" />
                <span className="truncate">🌐 直接访问 {directUrl}</span>
              </span>
              <span
                className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] ${
                  activeIndex === directIdx
                    ? 'bg-white/20 text-white'
                    : 'bg-black/6 text-slate-500 dark:bg-white/10 dark:text-zinc-300'
                }`}
              >
                Enter ↵
              </span>
            </button>

            <button
              id={listboxId ? `${listboxId}-opt-${webIdx}` : undefined}
              role="option"
              aria-selected={activeIndex === webIdx}
              type="button"
              data-nav-index={webIdx}
              data-active={activeIndex === webIdx ? 'true' : 'false'}
              onMouseEnter={() => onSetActiveIndex(webIdx)}
              onClick={() => onExecuteSearch(trimmedQuery)}
              className={`mt-1 flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                activeIndex === webIdx
                  ? 'bg-[#1890ff] text-white shadow-sm'
                  : 'text-slate-700 hover:bg-white/45 dark:text-zinc-200 dark:hover:bg-white/12'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Search className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">
                  使用 {activeEngineName ?? '搜索引擎'} 搜索 “{trimmedQuery}”
                </span>
              </span>
              <span className="shrink-0 text-[11px] opacity-70">↓ 切换</span>
            </button>
          </div>
        );
      })()}

    {/* Upper Zone: Local Bookmarks / Folders / Dock / Tools / Settings / Notes / Todos */}
    {localHits.length > 0 && (
      <div className="px-2">
        <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
          <span>本地桌面与快捷功能</span>
          <span className="hidden sm:inline">Alt+↵ 秒开首项 · Ctrl+↵ 定位闪烁</span>
        </div>
        <div className="space-y-0.5">
          {localHits.map((hit, hitOrder) => {
            const rowKey = `local-${hit.uid}`;
            const rowIdx = rowIndexByKey.get(rowKey) ?? -1;
            const isActive = activeIndex === rowIdx;
            const canLocate = hit.pageIndex !== undefined || hit.kind === 'dock';

            return (
              <div
                key={hit.uid}
                id={listboxId && rowIdx >= 0 ? `${listboxId}-opt-${rowIdx}` : undefined}
                role="option"
                tabIndex={-1}
                aria-selected={isActive}
                data-nav-index={rowIdx}
                onMouseEnter={() => onSetActiveIndex(rowIdx)}
                className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 transition-colors ${
                  isActive
                    ? 'bg-[#1890ff]/16 text-slate-900 ring-1 ring-[#1890ff]/45 dark:bg-[#1890ff]/28 dark:text-white'
                    : 'text-slate-800 hover:bg-white/45 dark:text-zinc-100 dark:hover:bg-white/10'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onExecuteLocalHit(hit)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  {renderLocalHitIcon(hit)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium">{hit.title}</span>
                      <span className="shrink-0 rounded-full bg-black/6 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-white/12 dark:text-zinc-300">
                        {hit.breadcrumb}
                      </span>
                    </div>
                    {hit.subtitle && (
                      <div className="truncate text-[11.5px] text-slate-500 dark:text-zinc-400">
                        {hit.subtitle}
                      </div>
                    )}
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {hitOrder === 0 && !isActive && (
                    <span className="hidden rounded bg-black/6 px-1.5 py-0.5 text-[10px] text-slate-500 sm:inline dark:bg-white/10 dark:text-zinc-300">
                      Alt+↵
                    </span>
                  )}
                  {canLocate && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLocateLocalHit(hit);
                      }}
                      title="在桌面定位并闪烁高亮 (Ctrl+Enter)"
                      className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-600 opacity-75 transition-all hover:bg-black/8 hover:text-[#1890ff] hover:opacity-100 dark:text-zinc-300 dark:hover:bg-white/15 dark:hover:text-sky-300"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">定位</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    )}

    {/* Divider when both local hits and lower web section exist */}
    {localHits.length > 0 &&
      (suggestions.length > 0 || (!directUrl && localSearchFirst)) && (
        <div className="mx-3 my-1.5 h-px bg-black/8 dark:bg-white/10" />
      )}

    {/* Explicit Web Search Row when localSearchFirst === true */}
    {!directUrl &&
      localSearchFirst &&
      localHits.length > 0 &&
      (() => {
        const fbKey = `web-fallback-${trimmedQuery}`;
        const fbIdx = rowIndexByKey.get(fbKey) ?? -1;
        return (
          <button
            id={listboxId && fbIdx >= 0 ? `${listboxId}-opt-${fbIdx}` : undefined}
            role="option"
            aria-selected={activeIndex === fbIdx}
            type="button"
            data-nav-index={fbIdx}
            data-active={activeIndex === fbIdx ? 'true' : 'false'}
            onMouseEnter={() => onSetActiveIndex(fbIdx)}
            onClick={() => onExecuteSearch(trimmedQuery)}
            className="search-suggest-item flex w-full items-center justify-between gap-2.5 py-2 pr-4 text-left text-[13.5px] text-slate-800 dark:text-zinc-100"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[#1890ff]" />
              <span className="truncate">
                使用 {activeEngineName ?? '网页'} 搜索 “{trimmedQuery}”
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-400">网页搜索</span>
          </button>
        );
      })()}

    {/* Lower Zone: Online Autocomplete Suggestions */}
    {showSuggestions && suggestions.length > 0 && (
      <div>
        {localHits.length > 0 && (
          <div className="px-4 pt-0.5 pb-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
            {activeEngineName ?? '在线'} 搜索联想
          </div>
        )}
        {suggestions.map((text, idx) => {
          const sugKey = `sug-${idx}-${text}`;
          const sugIdx = rowIndexByKey.get(sugKey) ?? -1;
          return (
            <button
              key={sugKey}
              id={listboxId && sugIdx >= 0 ? `${listboxId}-opt-${sugIdx}` : undefined}
              role="option"
              aria-selected={activeIndex === sugIdx}
              type="button"
              data-nav-index={sugIdx}
              data-active={activeIndex === sugIdx ? 'true' : 'false'}
              onMouseEnter={() => onSetActiveIndex(sugIdx)}
              onClick={() => onSelectSuggestion(text)}
              className="search-suggest-item flex w-full items-center gap-2.5 py-2 pr-4 text-left text-[14px] text-slate-800 dark:text-zinc-100"
            >
              <Search className="h-3.5 w-3.5 shrink-0 opacity-50" />
              <span className="truncate">{text}</span>
            </button>
          );
        })}
      </div>
    )}
  </div>
);

export interface SearchHistoryDropdownProps {
  listboxId?: string;
  history: string[];
  activeIndex: number;
  onSelectHistoryItem: (item: string) => void;
  onRemoveHistoryItem: (item: string) => void;
  onClearHistory: () => void;
}

export const SearchHistoryDropdown: React.FC<SearchHistoryDropdownProps> = ({
  listboxId,
  history,
  activeIndex,
  onSelectHistoryItem,
  onRemoveHistoryItem,
  onClearHistory,
}) => (
  <div
    id={listboxId}
    role="listbox"
    aria-label="搜索历史"
    className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3.5"
  >
    <div className="mb-2.5 flex items-center justify-between px-1">
      <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300">
        <History className="h-3.5 w-3.5" />
        <span>搜索历史</span>
      </span>
      <button
        type="button"
        onClick={onClearHistory}
        className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-slate-500 transition-colors hover:bg-black/8 hover:text-rose-500 dark:text-zinc-400 dark:hover:bg-white/10"
      >
        <Trash2 className="h-3 w-3" />
        <span>清空</span>
      </button>
    </div>
    <div className="flex flex-wrap gap-2">
      {history.slice(0, 12).map((item, idx) => (
        <div
          key={item}
          id={listboxId ? `${listboxId}-opt-${idx}` : undefined}
          role="option"
          tabIndex={-1}
          aria-selected={activeIndex === idx}
          data-nav-index={idx}
          className={`group flex max-w-full items-center gap-1 rounded-full border px-3 py-1 text-[13px] transition-all ${
            activeIndex === idx
              ? 'border-[#1890ff] bg-[#1890ff] text-white'
              : 'border-white/30 bg-white/45 text-slate-800 hover:bg-white/75 dark:border-white/10 dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/18'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectHistoryItem(item)}
            className="max-w-[180px] truncate"
          >
            {item}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemoveHistoryItem(item);
            }}
            className="rounded-full p-0.5 opacity-60 transition-opacity hover:opacity-100"
            aria-label={`删除 ${item}`}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  </div>
);
