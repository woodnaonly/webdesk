import type React from 'react';
import {
  Calculator,
  CheckSquare,
  Copy,
  Crosshair,
  Folder,
  Globe,
  History,
  Search,
  Settings as SettingsIcon,
  Square,
  StickyNote,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { useI18n } from '@/i18n';
import type { OmniCommandItem } from '@/utils/omniCommands';
import type { SafeMathEvalResult } from '@/utils/safeMathEval';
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
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] ${
          hit.todoDone
            ? 'bg-emerald-500/25 text-emerald-600 dark:bg-emerald-400/25 dark:text-emerald-300'
            : 'bg-sky-500/18 text-sky-600 dark:bg-sky-400/20 dark:text-sky-300'
        }`}
      >
        {hit.todoDone ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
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
  isCommandMode?: boolean;
  commands?: OmniCommandItem[];
  mathResult?: SafeMathEvalResult | null;
  directUrl: string | null;
  localHits: OmniSearchHit[];
  suggestions: string[];
  showSuggestions: boolean;
  localSearchFirst: boolean;
  activeEngineName?: string;
  activeIndex: number;
  rowIndexByKey: Map<string, number>;
  onSetActiveIndex: (index: number) => void;
  onExecuteCommand?: (command: OmniCommandItem) => void;
  onCopyMathResult?: (result: SafeMathEvalResult) => void;
  onExecuteDirectUrl: (url: string) => void;
  onExecuteSearch: (text: string) => void;
  onSelectSuggestion: (text: string) => void;
  onExecuteLocalHit: (hit: OmniSearchHit) => void;
  onLocateLocalHit: (hit: OmniSearchHit) => void;
}

export const OmniSuggestionsDropdown: React.FC<OmniSuggestionsDropdownProps> = ({
  listboxId,
  trimmedQuery,
  isCommandMode = false,
  commands = [],
  mathResult = null,
  directUrl,
  localHits,
  suggestions,
  showSuggestions,
  localSearchFirst,
  activeEngineName,
  activeIndex,
  rowIndexByKey,
  onSetActiveIndex,
  onExecuteCommand,
  onCopyMathResult,
  onExecuteDirectUrl,
  onExecuteSearch,
  onSelectSuggestion,
  onExecuteLocalHit,
  onLocateLocalHit,
}) => {
  const { t } = useI18n();
  const engineLabel = activeEngineName ?? t('search.webSearchBadge');

  if (isCommandMode) {
    return (
      <div
        id={listboxId}
        role="listbox"
        aria-label="命令面板"
        className="glass-suggest animate-modal-in mac-scrollbar absolute top-[calc(100%+10px)] left-0 max-h-[66vh] w-full overflow-y-auto rounded-[20px] py-2"
      >
        <div className="flex items-center justify-between px-4 pt-1 pb-1.5 text-[11px] font-medium text-[var(--search-text-secondary)]">
          <span className="flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-[var(--p-c)]" />
            <span>命令面板（输入 &gt;todo / &gt;note 快速新建）</span>
          </span>
          <span className="hidden sm:inline">Enter 执行 · Esc 关闭</span>
        </div>
        {commands.length === 0 ? (
          <div className="px-4 py-3 text-xs text-[var(--search-text-muted)]">
            未匹配到命令，可尝试输入 &gt;深色、&gt;设置、&gt;todo 买牛奶 或 &gt;note 会议纪要
          </div>
        ) : (
          <div className="space-y-0.5 px-2">
            {commands.map((cmd) => {
              const rowKey = `cmd-${cmd.id}`;
              const rowIdx = rowIndexByKey.get(rowKey) ?? -1;
              const isActive = activeIndex === rowIdx;
              return (
                <button
                  key={cmd.id}
                  id={listboxId && rowIdx >= 0 ? `${listboxId}-opt-${rowIdx}` : undefined}
                  role="option"
                  aria-selected={isActive}
                  type="button"
                  data-nav-index={rowIdx}
                  data-active={isActive ? 'true' : 'false'}
                  onMouseEnter={() => onSetActiveIndex(rowIdx)}
                  onClick={() => onExecuteCommand?.(cmd)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left transition-colors ${
                    isActive
                      ? 'bg-[var(--p-c)]/16 text-[var(--search-text-primary)] ring-1 ring-[var(--p-c)]/45 dark:bg-[var(--p-c)]/28 dark:text-white'
                      : 'text-[var(--search-text-primary)] hover:bg-[var(--search-item-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--p-c)]/15 text-[var(--p-c)]">
                      <Terminal className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium">{cmd.title}</span>
                        <span className="shrink-0 rounded-full bg-[var(--search-chip-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--search-text-secondary)]">
                          {cmd.badge}
                        </span>
                      </div>
                      <div className="truncate text-[11.5px] text-[var(--search-text-muted)]">
                        {cmd.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-[var(--search-chip-bg)] px-1.5 py-0.5 text-[10.5px] text-[var(--search-text-secondary)]">
                    ↵
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label={t('search.suggestionsAria')}
      className="glass-suggest animate-modal-in mac-scrollbar absolute top-[calc(100%+10px)] left-0 max-h-[66vh] w-full overflow-y-auto rounded-[20px] py-2"
    >
      {/* Inline Safe Math / Unit Conversion Result */}
      {mathResult &&
        (() => {
          const mathKey = `math-${mathResult.copyText}`;
          const mathIdx = rowIndexByKey.get(mathKey) ?? 0;
          const isActive = activeIndex === mathIdx;
          return (
            <div className="px-2 pb-1.5">
              <button
                id={listboxId ? `${listboxId}-opt-${mathIdx}` : undefined}
                role="option"
                aria-selected={isActive}
                type="button"
                data-nav-index={mathIdx}
                data-active={isActive ? 'true' : 'false'}
                onMouseEnter={() => onSetActiveIndex(mathIdx)}
                onClick={() => onCopyMathResult?.(mathResult)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                  isActive
                    ? 'bg-[var(--p-c)] text-white shadow-sm'
                    : 'bg-[var(--p-c)]/10 text-[var(--search-text-primary)] hover:bg-[var(--p-c)]/18'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Calculator className="h-4 w-4 shrink-0" />
                  <div className="min-w-0">
                    <div className="truncate text-[16px] font-bold tracking-tight">
                      = {mathResult.formatted}
                    </div>
                    <div
                      className={`truncate text-[11px] ${
                        isActive ? 'text-white/80' : 'text-[var(--search-text-secondary)]'
                      }`}
                    >
                      {mathResult.expression}
                    </div>
                  </div>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-[var(--search-chip-bg)] text-[var(--search-text-secondary)]'
                  }`}
                >
                  <Copy className="h-3 w-3" />
                  <span>回车复制</span>
                </span>
              </button>
            </div>
          );
        })()}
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
                    ? 'bg-[var(--p-c)] text-white shadow-sm'
                    : 'text-[var(--search-text-primary)] hover:bg-[var(--search-item-hover)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5 font-medium">
                  <Globe className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    🌐 {t('search.directVisitUrl', { url: directUrl })}
                  </span>
                </span>
                <span
                  className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] ${
                    activeIndex === directIdx
                      ? 'bg-white/20 text-white'
                      : 'bg-[var(--search-chip-bg)] text-[var(--search-text-secondary)]'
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
                    ? 'bg-[var(--p-c)] text-white shadow-sm'
                    : 'text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Search className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span className="truncate">
                    {t('search.webSearchWith', { engine: engineLabel, query: trimmedQuery })}
                  </span>
                </span>
                <span className="shrink-0 text-[11px] opacity-70">↓</span>
              </button>
            </div>
          );
        })()}

      {/* Upper Zone: Local Bookmarks / Folders / Dock / Tools / Settings / Notes / Todos */}
      {localHits.length > 0 && (
        <div className="px-2">
          <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-[var(--search-text-secondary)]">
            <span>{t('search.localMatches')}</span>
            <span className="hidden sm:inline">{t('search.localMatchesHint')}</span>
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
                      ? 'bg-[var(--p-c)]/16 text-[var(--search-text-primary)] ring-1 ring-[var(--p-c)]/45 dark:bg-[var(--p-c)]/28 dark:text-white'
                      : 'text-[var(--search-text-primary)] hover:bg-[var(--search-item-hover)]'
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
                        <span
                          className={`truncate text-[13.5px] font-medium ${
                            hit.kind === 'todo' && hit.todoDone ? 'line-through opacity-65' : ''
                          }`}
                        >
                          {hit.title}
                        </span>
                        <span className="shrink-0 rounded-full bg-[var(--search-chip-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--search-text-secondary)]">
                          {hit.breadcrumb}
                        </span>
                      </div>
                      {hit.subtitle && (
                        <div className="truncate text-[11.5px] text-[var(--search-text-muted)]">
                          {hit.kind === 'todo'
                            ? `${hit.subtitle} · 点击直接${hit.todoDone ? '恢复' : '勾选完成'}`
                            : hit.kind === 'note'
                              ? `${hit.subtitle} · 点击打开编辑`
                              : hit.subtitle}
                        </div>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {hitOrder === 0 && !isActive && (
                      <span className="hidden rounded bg-[var(--search-chip-bg)] px-1.5 py-0.5 text-[10px] text-[var(--search-text-secondary)] sm:inline">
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
                        title={t('search.locateTitle')}
                        className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--search-text-secondary)] transition-all hover:bg-[var(--search-item-hover)] hover:text-[var(--p-c)] dark:hover:text-sky-300"
                      >
                        <Crosshair className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">{t('search.locate')}</span>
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
      {localHits.length > 0 && (suggestions.length > 0 || (!directUrl && localSearchFirst)) && (
        <div className="mx-3 my-1.5 h-px bg-[var(--search-divider)]" />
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
              className="search-suggest-item flex w-full items-center justify-between gap-2.5 py-2 pr-4 text-left text-[13.5px] text-[var(--search-text-primary)]"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--p-c)]" />
                <span className="truncate">
                  {t('search.webSearchWith', { engine: engineLabel, query: trimmedQuery })}
                </span>
              </span>
              <span className="shrink-0 text-[11px] text-[var(--search-text-muted)]">
                {t('search.webSearchBadge')}
              </span>
            </button>
          );
        })()}

      {/* Lower Zone: Online Autocomplete Suggestions */}
      {showSuggestions && suggestions.length > 0 && (
        <div>
          {localHits.length > 0 && (
            <div className="px-4 pt-0.5 pb-1 text-[11px] font-medium text-[var(--search-text-secondary)]">
              {activeEngineName
                ? `${activeEngineName} ${t('search.suggestions')}`
                : t('search.suggestions')}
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
                className="search-suggest-item flex w-full items-center gap-2.5 py-2 pr-4 text-left text-[14px] text-[var(--search-text-primary)]"
              >
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--search-text-muted)]" />
                <span className="truncate">{text}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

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
}) => {
  const { t } = useI18n();

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label={t('search.history')}
      className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3.5"
    >
      <div className="mb-2.5 flex items-center justify-between px-1">
        <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--search-text-secondary)]">
          <History className="h-3.5 w-3.5" />
          <span>{t('search.history')}</span>
        </span>
        <button
          type="button"
          onClick={onClearHistory}
          className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-[var(--search-text-secondary)] transition-colors hover:bg-[var(--search-item-hover)] hover:text-rose-500"
        >
          <Trash2 className="h-3 w-3" />
          <span>{t('search.clearHistory')}</span>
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
                ? 'border-[var(--p-c)] bg-[var(--p-c)] text-white shadow-sm'
                : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-primary)] hover:bg-[var(--search-item-hover)]'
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
              aria-label={t('search.removeHistoryItem', { item })}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
