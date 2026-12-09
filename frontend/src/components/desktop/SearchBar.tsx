import type React from 'react';
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Languages, Search, X } from 'lucide-react';
import { lazyWithRetry } from '@/components/ErrorBoundary';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { useResolvedDarkTheme } from '@/hooks/useResolvedDarkTheme';
import { useSearchKeyboardNav } from '@/hooks/useSearchKeyboardNav';
import { executeRegisteredTool } from '@/registry/toolRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SearchEngine } from '@/types';
import { openUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import type { QuickTranslateControllerHandle } from './search/QuickTranslateController';
import { SearchEngineBadge } from './search/SearchEngineBadge';
import { triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

function buildSearchUrl(engine: SearchEngine, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (engine.url.includes('{query}')) {
    return engine.url.replace(/\{query\}/g, encoded);
  }
  return `${engine.url}${encoded}`;
}

function detectDirectUrlFallback(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return sanitizeHttpUrl(trimmed) || null;
  }
  if (
    /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?(?:\/.*)?$/i.test(
      trimmed,
    )
  ) {
    const scheme = /^(?:localhost|\d)/i.test(trimmed) ? 'http://' : 'https://';
    return sanitizeHttpUrl(`${scheme}${trimmed}`) || null;
  }
  return null;
}

const EMPTY_LOCAL_HITS: OmniSearchHit[] = [];
const EMPTY_SUGGESTIONS: string[] = [];

const LazySearchAssistBridge = lazyWithRetry(() =>
  import('./search/SearchAssistBridge').then((m) => ({ default: m.SearchAssistBridge })),
);

const LazyEngineSwitcherDropdown = lazyWithRetry(() =>
  import('./search/EngineSwitcherDropdown').then((m) => ({ default: m.EngineSwitcherDropdown })),
);

const LazyOmniSuggestionsDropdown = lazyWithRetry(() =>
  import('./search/OmniSuggestionsDropdown').then((m) => ({
    default: m.OmniSuggestionsDropdown,
  })),
);

const LazySearchHistoryDropdown = lazyWithRetry(() =>
  import('./search/OmniSuggestionsDropdown').then((m) => ({
    default: m.SearchHistoryDropdown,
  })),
);

const LazyQuickTranslateController = lazyWithRetry(() =>
  import('./search/QuickTranslateController').then((m) => ({
    default: m.QuickTranslateController,
  })),
);

export const SearchBar: React.FC = () => {
  const searchBar = useDesktopStore((s) => s.settings.searchBar);
  const searchOpenInNewTab = useDesktopStore((s) => s.settings.openMode.searchOpenInNewTab);
  const iconOpenInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const activeEngineId = useDesktopStore((s) => s.activeEngineId);
  const searchHistory = useDesktopStore((s) => s.searchHistory);

  const setActiveEngine = useDesktopStore((s) => s.setActiveEngine);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const addSearchHistory = useDesktopStore((s) => s.addSearchHistory);
  const removeSearchHistoryItem = useDesktopStore((s) => s.removeSearchHistoryItem);
  const clearSearchHistory = useDesktopStore((s) => s.clearSearchHistory);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);

  const activeModal = useModalStore((s) => s.activeModal);
  const openFolderId = useModalStore((s) => s.openFolderId);
  const openModal = useModalStore((s) => s.openModal);
  const openFolder = useModalStore((s) => s.openFolder);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const flashHighlightItem = useModalStore((s) => s.flashHighlightItem);

  const isDark = useResolvedDarkTheme(theme);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const translateControllerRef = useRef<QuickTranslateControllerHandle | null>(null);
  const listboxBaseId = useId();
  const omniListboxId = `${listboxBaseId}-omni`;
  const historyListboxId = `${listboxBaseId}-history`;

  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [assistActivated, setAssistActivated] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);

  // Lazily populated by LazySearchAssistBridge once search is focused or typed into
  const [directUrl, setDirectUrl] = useState<string | null>(null);
  const [localHits, setLocalHits] = useState<OmniSearchHit[]>(EMPTY_LOCAL_HITS);
  const [suggestions, setSuggestions] = useState<string[]>(EMPTY_SUGGESTIONS);
  const clearSuggestionsRef = useRef<() => void>(() => {});

  // Inline quick translate state (lazy-loaded controller mounted only when translateOpen === true)
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateAutoRunOnMount, setTranslateAutoRunOnMount] = useState(false);

  const enabledEngines = useMemo(() => {
    const list = searchEngines.filter((e) => e.enabled);
    return list.length > 0 ? list : searchEngines.slice(0, 1);
  }, [searchEngines]);

  const activeEngine = useMemo(
    () => enabledEngines.find((e) => e.id === activeEngineId) ?? enabledEngines[0],
    [enabledEngines, activeEngineId],
  );

  const handleSyncAssistResults = useCallback(
    (nextDirectUrl: string | null, nextLocalHits: OmniSearchHit[], nextSuggestions: string[]) => {
      setDirectUrl(nextDirectUrl);
      setLocalHits(nextLocalHits);
      setSuggestions(nextSuggestions);
    },
    [],
  );

  const clearSuggestions = useCallback(() => {
    clearSuggestionsRef.current();
    setSuggestions(EMPTY_SUGGESTIONS);
  }, []);

  useEffect(() => {
    if ((isFocused || query.trim().length > 0) && !assistActivated) {
      setAssistActivated(true);
    }
  }, [assistActivated, isFocused, query]);

  // Sync search-focus depth-of-field CSS dataset flag on <html>
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.searchFocus = isFocused && searchBar.visible ? '1' : '0';
  }, [isFocused, searchBar.visible]);

  useEffect(() => {
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.searchFocus = '0';
      }
    };
  }, []);

  const closeTranslatePanel = useCallback(() => {
    setTranslateOpen(false);
    setTranslateAutoRunOnMount(false);
  }, []);

  const closeAllPopovers = useCallback(() => {
    setIsFocused(false);
    setEngineMenuOpen(false);
    closeTranslatePanel();
  }, [closeTranslatePanel]);

  // Automatically release search focus backdrop if a modal or folder overlay opens
  useEffect(() => {
    if (activeModal !== null || openFolderId !== null) {
      closeAllPopovers();
    }
  }, [activeModal, closeAllPopovers, openFolderId]);

  // Close popovers on outside pointer interaction (mouse & touch)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeAllPopovers();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [closeAllPopovers]);

  const finishAndCloseSearch = useCallback(() => {
    if (searchBar.autoClearInput) {
      setQuery('');
    }
    clearSuggestions();
    setIsFocused(false);
    inputRef.current?.blur();
  }, [clearSuggestions, searchBar.autoClearInput]);

  const executeSearch = useCallback(
    (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed || !activeEngine) return;
      addSearchHistory(trimmed);
      const url = buildSearchUrl(activeEngine, trimmed);
      openUrl(url, searchOpenInNewTab);
      finishAndCloseSearch();
    },
    [activeEngine, addSearchHistory, finishAndCloseSearch, searchOpenInNewTab],
  );

  const executeDirectUrl = useCallback(
    (url: string) => {
      const safe = sanitizeHttpUrl(url);
      if (!safe) return;
      addSearchHistory(safe);
      openUrl(safe, searchOpenInNewTab);
      finishAndCloseSearch();
    },
    [addSearchHistory, finishAndCloseSearch, searchOpenInNewTab],
  );

  const locateLocalHit = useCallback(
    (hit: OmniSearchHit): boolean => {
      if (hit.pageIndex !== undefined) {
        setCurrentPage(hit.pageIndex);
        if (hit.folderId) {
          openFolder(hit.folderId);
          flashHighlightItem(hit.locateTileId || hit.id, 2600);
        } else {
          closeFolder();
          flashHighlightItem(hit.locateTileId || hit.id, 2600);
        }
        finishAndCloseSearch();
        return true;
      }

      if (hit.kind === 'dock') {
        closeFolder();
        flashHighlightItem(hit.id, 2600);
        finishAndCloseSearch();
        return true;
      }

      return false;
    },
    [closeFolder, finishAndCloseSearch, flashHighlightItem, openFolder, setCurrentPage],
  );

  const executeLocalHit = useCallback(
    (hit: OmniSearchHit) => {
      switch (hit.kind) {
        case 'bookmark':
        case 'dock': {
          if (hit.itemType === 'system' || hit.itemType === 'tool') {
            finishAndCloseSearch();
            if (!executeRegisteredTool(hit.toolId || hit.action)) {
              triggerSystemAction(hit.action);
            }
            return;
          }
          if (hit.url) {
            openUrl(hit.url, iconOpenInNewTab);
            finishAndCloseSearch();
            return;
          }
          locateLocalHit(hit);
          return;
        }
        case 'folder': {
          if (hit.pageIndex !== undefined) {
            setCurrentPage(hit.pageIndex);
          }
          finishAndCloseSearch();
          openFolder(hit.id);
          return;
        }
        case 'tool': {
          if (hit.itemType === 'widget') {
            locateLocalHit(hit);
            return;
          }
          finishAndCloseSearch();
          if (!executeRegisteredTool(hit.toolId || hit.action)) {
            triggerSystemAction(hit.action);
          }
          return;
        }
        case 'setting': {
          finishAndCloseSearch();
          openModal('settings', hit.settingsTab ? { settingsTab: hit.settingsTab } : undefined);
          return;
        }
        case 'note': {
          if (!locateLocalHit(hit)) {
            finishAndCloseSearch();
            toast.info(`${hit.title}：${hit.subtitle}`);
          }
          return;
        }
        case 'todo': {
          if (!locateLocalHit(hit)) {
            toggleTodo(hit.id);
            toast.success(hit.todoDone ? '已恢复待办项' : '已勾选完成该待办');
            finishAndCloseSearch();
          }
          return;
        }
      }
    },
    [
      finishAndCloseSearch,
      iconOpenInNewTab,
      locateLocalHit,
      openFolder,
      openModal,
      setCurrentPage,
      toggleTodo,
    ],
  );

  const trimmedQuery = query.trim();
  const effectiveDirectUrl =
    directUrl ?? (trimmedQuery ? detectDirectUrlFallback(trimmedQuery) : null);

  const handleFocusSearchShortcut = useCallback(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    setIsFocused(true);
  }, []);

  const handleOpenTranslateShortcut = useCallback(() => {
    setTranslateAutoRunOnMount(false);
    setTranslateOpen(true);
    setEngineMenuOpen(false);
    setIsFocused(true);
    inputRef.current?.focus();
  }, []);

  const handleRunTranslateAction = useCallback(() => {
    if (!query.trim()) return;
    if (translateControllerRef.current) {
      translateControllerRef.current.runTranslate(query);
    } else {
      setTranslateAutoRunOnMount(true);
    }
  }, [query]);

  const handleOpenExternalTranslate = useCallback(() => {
    translateControllerRef.current?.openExternal();
  }, []);

  const {
    activeIndex,
    setActiveIndex,
    resetActiveIndex,
    navigableRows,
    rowIndexByKey,
    engineSwitchHint,
    handleKeyDown,
  } = useSearchKeyboardNav({
    containerRef,
    inputRef,
    query,
    trimmedQuery,
    isFocused,
    engineMenuOpen,
    translateOpen,
    directUrl: effectiveDirectUrl,
    localHits,
    suggestions,
    searchHistory,
    showHistory: searchBar.showHistory,
    showSuggestions: searchBar.showSuggestions,
    localSearchFirst: searchBar.localSearchFirst === true,
    enabledEngines,
    activeEngine,
    onSetActiveEngine: setActiveEngine,
    onSetQuery: setQuery,
    onCloseAllPopovers: closeAllPopovers,
    onFocusSearchShortcut: handleFocusSearchShortcut,
    onOpenTranslateShortcut: handleOpenTranslateShortcut,
    onExecuteDirectUrl: executeDirectUrl,
    onExecuteSearch: executeSearch,
    onExecuteLocalHit: executeLocalHit,
    onLocateLocalHit: locateLocalHit,
    onRunTranslate: handleRunTranslateAction,
    onOpenExternalTranslate: handleOpenExternalTranslate,
  });

  // Reset keyboard active index whenever focus leaves search
  useEffect(() => {
    if (!isFocused) {
      resetActiveIndex();
    }
  }, [isFocused, resetActiveIndex]);

  const handleToggleTranslate = () => {
    const nextOpen = !translateOpen;
    if (nextOpen) {
      setTranslateAutoRunOnMount(Boolean(query.trim()));
      setTranslateOpen(true);
    } else {
      closeTranslatePanel();
    }
    setEngineMenuOpen(false);
    inputRef.current?.focus();
  };

  const handleBarContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, { type: 'searchBar' });
  };

  if (!searchBar.visible) return null;

  const computedOpacity = Math.min(0.96, searchBar.opacity + (isHovered || isFocused ? 0.1 : 0));
  const barBackground = isDark
    ? `rgba(28, 28, 32, ${Math.max(0.45, computedOpacity * 0.85)})`
    : `rgba(255, 255, 255, ${computedOpacity})`;

  const showingHistory =
    isFocused &&
    !translateOpen &&
    !engineMenuOpen &&
    !trimmedQuery &&
    searchBar.showHistory &&
    searchHistory.length > 0;

  const showingOmniDropdown =
    isFocused &&
    !translateOpen &&
    !engineMenuOpen &&
    Boolean(trimmedQuery) &&
    navigableRows.length > 0;

  const activeListboxId = showingOmniDropdown
    ? omniListboxId
    : showingHistory
      ? historyListboxId
      : undefined;
  const activeDescendantId =
    activeListboxId && activeIndex >= 0 ? `${activeListboxId}-opt-${activeIndex}` : undefined;

  return (
    <div
      ref={containerRef}
      onContextMenu={handleBarContextMenu}
      className="relative z-30 mx-auto mt-5 w-[92vw] max-w-[600px]"
    >
      {/* Main Frosted Pill Bar */}
      <div
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className="glass-search flex items-center transition-all duration-200"
        style={{
          height: `${searchBar.height}px`,
          borderRadius: `${searchBar.borderRadius}px`,
          backgroundColor: barBackground,
        }}
      >
        {/* Left Engine Switcher */}
        <button
          type="button"
          onClick={() => {
            setEngineMenuOpen((v) => !v);
            closeTranslatePanel();
          }}
          aria-label={`切换搜索引擎（当前：${activeEngine?.name ?? '百度'}）`}
          aria-haspopup="menu"
          aria-expanded={engineMenuOpen}
          title={`当前引擎：${activeEngine?.name ?? '百度'}（Tab 正向切换 / Shift+Tab 反向切换）`}
          className="flex h-full shrink-0 items-center gap-1.5 pr-2 pl-4 transition-opacity hover:opacity-80"
        >
          {activeEngine && <SearchEngineBadge engine={activeEngine} size={20} />}
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-150 ${
              isDark ? 'text-zinc-300' : 'text-slate-500'
            } ${engineMenuOpen ? 'rotate-180' : ''}`}
          />
        </button>

        <div
          className="h-5 w-px shrink-0"
          style={{ backgroundColor: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.1)' }}
        />

        {/* Search Input */}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="搜索网页、本地书签或输入网址"
          aria-autocomplete="list"
          aria-expanded={showingOmniDropdown || showingHistory}
          aria-controls={activeListboxId}
          aria-activedescendant={activeDescendantId}
          aria-haspopup="listbox"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!isFocused) setIsFocused(true);
          }}
          onFocus={() => {
            setIsFocused(true);
            setEngineMenuOpen(false);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            translateOpen
              ? '输入要翻译的中外文，Enter 立即翻译（Shift+Enter 外部打开）...'
              : searchBar.placeholder || '搜索网页、本地书签、工具或直接输入网址...'
          }
          className={`h-full min-w-0 flex-1 bg-transparent px-3.5 text-[15px] outline-none placeholder:text-[14px] ${
            isDark
              ? 'text-zinc-100 placeholder:text-zinc-400'
              : 'text-[#030303] placeholder:text-slate-500/80'
          }`}
          autoComplete="off"
          spellCheck={false}
        />

        {/* Lightweight Inline Engine Switch Capsule */}
        {engineSwitchHint && (
          <span className="animate-modal-in pointer-events-none mr-1.5 shrink-0 rounded-full bg-[#1890ff]/16 px-2.5 py-0.5 text-[11px] font-medium text-[#1890ff] dark:bg-[#1890ff]/28 dark:text-sky-200">
            {engineSwitchHint}
          </span>
        )}

        {/* Clear button */}
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              clearSuggestions();
              translateControllerRef.current?.clear();
              inputRef.current?.focus();
            }}
            className={`mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${
              isDark
                ? 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100'
                : 'text-slate-400 hover:bg-black/8 hover:text-slate-700'
            }`}
            aria-label="清空输入"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        {/* Inline Quick Translate Toggle */}
        {searchBar.enableTranslate && (
          <button
            type="button"
            onClick={handleToggleTranslate}
            title="快捷翻译"
            className={`mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
              translateOpen
                ? 'bg-[#1890ff] text-white'
                : isDark
                  ? 'text-zinc-300 hover:bg-white/10 hover:text-white'
                  : 'text-slate-500 hover:bg-black/8 hover:text-slate-800'
            }`}
            aria-label="快捷翻译"
          >
            <Languages className="h-4 w-4" />
          </button>
        )}

        {/* Submit Button */}
        <button
          type="button"
          onClick={() => {
            if (translateOpen) {
              handleRunTranslateAction();
            } else if (effectiveDirectUrl) {
              executeDirectUrl(effectiveDirectUrl);
            } else {
              executeSearch(query);
            }
          }}
          title={translateOpen ? '开始翻译' : effectiveDirectUrl ? '直接访问网址' : '搜索'}
          className={`mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
            isDark
              ? 'text-zinc-200 hover:bg-white/12'
              : 'text-slate-600 hover:bg-black/8 hover:text-[#1890ff]'
          }`}
          aria-label="搜索"
        >
          <Search className="h-[18px] w-[18px]" />
        </button>
      </div>

      {/* On-demand Omni-Search & Suggestions Engine (loaded on first focus/input) */}
      {assistActivated && (
        <Suspense fallback={null}>
          <LazySearchAssistBridge
            query={query}
            engineId={activeEngine?.id || 'baidu'}
            suggestionsEnabled={searchBar.showSuggestions && !translateOpen}
            onSyncResults={handleSyncAssistResults}
            clearSuggestionsRef={clearSuggestionsRef}
          />
        </Suspense>
      )}

      {/* Engine Switcher Dropdown (lazy-loaded on click) */}
      {engineMenuOpen && (
        <Suspense fallback={null}>
          <LazyEngineSwitcherDropdown
            enabledEngines={enabledEngines}
            activeEngineId={activeEngine?.id}
            onSelectEngine={(engineId) => {
              setActiveEngine(engineId);
              setEngineMenuOpen(false);
              inputRef.current?.focus();
            }}
            onOpenManageModal={() => {
              setEngineMenuOpen(false);
              openModal('searchEngines');
            }}
          />
        </Suspense>
      )}

      {/* Omni-Search Hybrid Dropdown (lazy-loaded on input) */}
      {showingOmniDropdown && (
        <Suspense fallback={null}>
          <LazyOmniSuggestionsDropdown
            listboxId={omniListboxId}
            trimmedQuery={trimmedQuery}
            directUrl={effectiveDirectUrl}
            localHits={localHits}
            suggestions={suggestions}
            showSuggestions={searchBar.showSuggestions}
            localSearchFirst={searchBar.localSearchFirst === true}
            activeEngineName={activeEngine?.name}
            activeIndex={activeIndex}
            rowIndexByKey={rowIndexByKey}
            onSetActiveIndex={setActiveIndex}
            onExecuteDirectUrl={executeDirectUrl}
            onExecuteSearch={executeSearch}
            onSelectSuggestion={(text) => {
              setQuery(text);
              executeSearch(text);
            }}
            onExecuteLocalHit={executeLocalHit}
            onLocateLocalHit={(hit) => {
              locateLocalHit(hit);
            }}
          />
        </Suspense>
      )}

      {/* Search History Dropdown (lazy-loaded on focus) */}
      {showingHistory && (
        <Suspense fallback={null}>
          <LazySearchHistoryDropdown
            listboxId={historyListboxId}
            history={searchHistory}
            activeIndex={activeIndex}
            onSelectHistoryItem={(item) => {
              setQuery(item);
              executeSearch(item);
            }}
            onRemoveHistoryItem={removeSearchHistoryItem}
            onClearHistory={() => {
              clearSearchHistory();
              toast.info('已清空搜索历史');
            }}
          />
        </Suspense>
      )}

      {/* Inline Quick Translate Panel (lazy-loaded with useQuickTranslate on demand) */}
      {translateOpen && (
        <Suspense fallback={null}>
          <LazyQuickTranslateController
            query={query}
            trimmedQuery={trimmedQuery}
            autoRunOnMount={translateAutoRunOnMount}
            controllerRef={translateControllerRef}
          />
        </Suspense>
      )}
    </div>
  );
};
