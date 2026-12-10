import { detectDirectUrl } from '@webdesk/shared/direct-url';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Languages, Search, Terminal, X } from 'lucide-react';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { useSearchKeyboardNav } from '@/hooks/useSearchKeyboardNav';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopPage } from '@/types';
import { isOmniCommandQuery, resolveOmniCommands, resolveSearchBang } from '@/utils/omniCommands';
import { evaluateSafeMathOrUnit } from '@/utils/safeMathEval';
import type { QuickTranslateControllerHandle } from './search/QuickTranslateController';
import { SearchBarPopovers } from './search/SearchBarPopovers';
import { SearchEngineBadge } from './search/SearchEngineBadge';
import { useSearchActions } from './search/useSearchActions';

const EMPTY_LOCAL_HITS: OmniSearchHit[] = [];
const EMPTY_SUGGESTIONS: string[] = [];
const EMPTY_PAGES: DesktopPage[] = [];

export const SearchBar: React.FC = () => {
  const { t } = useI18n();
  const searchBar = useDesktopStore((s) => s.settings.searchBar);
  const searchOpenInNewTab = useDesktopStore((s) => s.settings.openMode.searchOpenInNewTab);
  const iconOpenInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const activeEngineId = useDesktopStore((s) => s.activeEngineId);
  const searchHistory = useDesktopStore((s) => s.searchHistory);

  const setActiveEngine = useDesktopStore((s) => s.setActiveEngine);
  const removeSearchHistoryItem = useDesktopStore((s) => s.removeSearchHistoryItem);
  const clearSearchHistory = useDesktopStore((s) => s.clearSearchHistory);

  const activeModal = useModalStore((s) => s.activeModal);
  const openFolderId = useModalStore((s) => s.openFolderId);
  const openModal = useModalStore((s) => s.openModal);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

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

  const [directUrl, setDirectUrl] = useState<string | null>(null);
  const [localHits, setLocalHits] = useState<OmniSearchHit[]>(EMPTY_LOCAL_HITS);
  const [suggestions, setSuggestions] = useState<string[]>(EMPTY_SUGGESTIONS);
  const clearSuggestionsRef = useRef<() => void>(() => {});

  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateAutoRunOnMount, setTranslateAutoRunOnMount] = useState(false);

  const trimmedQuery = query.trim();
  const isCommandMode = !translateOpen && isOmniCommandQuery(trimmedQuery);
  const pagesForCommands = useDesktopStore((s) => (isCommandMode ? s.pages : EMPTY_PAGES));

  const enabledEngines = useMemo(() => {
    const list = searchEngines.filter((e) => e.enabled);
    return list.length > 0 ? list : searchEngines.slice(0, 1);
  }, [searchEngines]);

  const activeEngine = useMemo(
    () => enabledEngines.find((e) => e.id === activeEngineId) ?? enabledEngines[0],
    [enabledEngines, activeEngineId],
  );

  const matchedBang = useMemo(
    () => (!isCommandMode && !translateOpen ? resolveSearchBang(query, searchEngines) : null),
    [isCommandMode, query, searchEngines, translateOpen],
  );

  const commands = useMemo(
    () => (isCommandMode ? resolveOmniCommands(trimmedQuery, pagesForCommands) : []),
    [isCommandMode, pagesForCommands, trimmedQuery],
  );

  const mathResult = useMemo(
    () =>
      !isCommandMode && !translateOpen && !matchedBang && trimmedQuery
        ? evaluateSafeMathOrUnit(trimmedQuery)
        : null,
    [isCommandMode, matchedBang, translateOpen, trimmedQuery],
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

  const closeTranslatePanel = useCallback(() => {
    setTranslateOpen(false);
    setTranslateAutoRunOnMount(false);
  }, []);

  const closeAllPopovers = useCallback(() => {
    setIsFocused(false);
    setEngineMenuOpen(false);
    closeTranslatePanel();
  }, [closeTranslatePanel]);

  useEffect(() => {
    if (activeModal !== null || openFolderId !== null) {
      closeAllPopovers();
    }
  }, [activeModal, closeAllPopovers, openFolderId]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeAllPopovers();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [closeAllPopovers]);

  const {
    executeSearch,
    executeDirectUrl,
    locateLocalHit,
    executeLocalHit,
    executeCommand,
    copyMathResult,
  } = useSearchActions({
    activeEngine,
    searchEngines,
    autoClearInput: searchBar.autoClearInput,
    searchOpenInNewTab,
    iconOpenInNewTab,
    inputRef,
    setQuery,
    setIsFocused,
    clearSuggestions,
  });

  const effectiveDirectUrl =
    isCommandMode || matchedBang || mathResult
      ? null
      : (directUrl ?? (trimmedQuery ? detectDirectUrl(trimmedQuery) : null));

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

  const tabSwitchEngine = searchBar.tabSwitchEngine === true;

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
    showSuggestions: searchBar.showSuggestions && !isCommandMode && !mathResult,
    localSearchFirst: searchBar.localSearchFirst === true,
    isCommandMode,
    commands,
    mathResult,
    tabSwitchEngine,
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
    onExecuteCommand: executeCommand,
    onCopyMathResult: copyMathResult,
    onRunTranslate: handleRunTranslateAction,
    onOpenExternalTranslate: handleOpenExternalTranslate,
  });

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
    if (e.altKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, { type: 'searchBar' });
  };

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
    (isCommandMode || navigableRows.length > 0);

  const hasOpenPopover = engineMenuOpen || showingOmniDropdown || showingHistory || translateOpen;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const isActive = (isFocused || hasOpenPopover) && searchBar.visible;
    document.documentElement.dataset.searchFocus = isActive ? '1' : '0';
    document.documentElement.dataset.searchPopover =
      hasOpenPopover && searchBar.visible ? '1' : '0';
  }, [hasOpenPopover, isFocused, searchBar.visible]);

  useEffect(() => {
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.searchFocus = '0';
        document.documentElement.dataset.searchPopover = '0';
      }
    };
  }, []);

  if (!searchBar.visible) return null;

  const isInteracting = isHovered || isFocused || hasOpenPopover;
  const computedOpacity = isInteracting
    ? Math.min(0.96, Math.max(0.84, searchBar.opacity + 0.16))
    : Math.min(0.96, Math.max(0.32, searchBar.opacity));

  const activeListboxId = showingOmniDropdown
    ? omniListboxId
    : showingHistory
      ? historyListboxId
      : undefined;
  const activeDescendantId =
    activeListboxId && activeIndex >= 0 ? `${activeListboxId}-opt-${activeIndex}` : undefined;

  const switchHintText = tabSwitchEngine ? t('search.tabHintTab') : t('search.tabHintAlt');
  const rawPlaceholder = searchBar.placeholder?.trim() ?? '';
  const resolvedPlaceholder =
    !rawPlaceholder || rawPlaceholder === '请输入搜索内容'
      ? t('search.placeholder')
      : searchBar.placeholder;

  const popoverState = {
    assistActivated,
    query,
    trimmedQuery,
    assistQuery: matchedBang ? matchedBang.restQuery : query,
    assistEngineId: matchedBang?.engine.id || activeEngine?.id || 'baidu',
    isCommandMode,
    commands,
    mathResult,
    activeEngine,
    displayEngineName: matchedBang?.engine.name ?? activeEngine?.name,
    enabledEngines,
    showSuggestions: searchBar.showSuggestions,
    localSearchFirst: searchBar.localSearchFirst === true,
    tabSwitchEngine,
    engineMenuOpen,
    showingOmniDropdown,
    showingHistory,
    translateOpen,
    translateAutoRunOnMount,
    omniListboxId,
    historyListboxId,
    effectiveDirectUrl,
    localHits: isCommandMode ? EMPTY_LOCAL_HITS : localHits,
    suggestions: isCommandMode ? EMPTY_SUGGESTIONS : suggestions,
    searchHistory,
    activeIndex,
    rowIndexByKey,
  };

  const popoverActions = {
    onSyncAssistResults: handleSyncAssistResults,
    onSelectEngine: (engineId: string) => {
      setActiveEngine(engineId);
      setEngineMenuOpen(false);
      inputRef.current?.focus();
    },
    onOpenManageModal: () => {
      setEngineMenuOpen(false);
      openModal('searchEngines');
    },
    onSetActiveIndex: setActiveIndex,
    onExecuteCommand: executeCommand,
    onCopyMathResult: copyMathResult,
    onExecuteDirectUrl: executeDirectUrl,
    onExecuteSearch: executeSearch,
    onSelectSuggestionOrHistory: (text: string) => {
      if (matchedBang) {
        setQuery(`${matchedBang.bang} ${text}`);
        executeSearch(text, matchedBang.engine);
      } else {
        setQuery(text);
        executeSearch(text);
      }
    },
    onExecuteLocalHit: executeLocalHit,
    onLocateLocalHit: locateLocalHit,
    onRemoveHistoryItem: removeSearchHistoryItem,
    onClearHistory: clearSearchHistory,
  };

  const popoverRefs = {
    clearSuggestionsRef,
    translateControllerRef,
  };

  return (
    <div
      ref={containerRef}
      onContextMenu={handleBarContextMenu}
      className="relative z-30 mx-auto mt-5 w-[92vw] max-w-[600px]"
    >
      <div
        data-system-keepout="search"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={`glass-search flex items-center transition-all duration-200 ${
          isFocused || hasOpenPopover ? 'ring-2 ring-[var(--p-c)]/30' : ''
        }`}
        style={
          {
            height: `${searchBar.height}px`,
            borderRadius: `${searchBar.borderRadius}px`,
            '--search-bar-opacity': String(computedOpacity),
          } as React.CSSProperties
        }
      >
        <button
          type="button"
          onClick={() => {
            setEngineMenuOpen((v) => !v);
            closeTranslatePanel();
          }}
          aria-label={t('search.switchEngineAria', { name: activeEngine?.name ?? 'Google' })}
          aria-haspopup="menu"
          aria-expanded={engineMenuOpen}
          title={`${activeEngine?.name ?? 'Google'} (${switchHintText})`}
          className="flex h-full shrink-0 items-center gap-1.5 pr-2 pl-4 transition-opacity hover:opacity-80"
        >
          {activeEngine && <SearchEngineBadge engine={activeEngine} size={20} />}
          <ChevronDown
            className={`h-3.5 w-3.5 text-[var(--search-text-secondary)] transition-transform duration-150 ${
              engineMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <div className="h-5 w-px shrink-0" style={{ backgroundColor: 'var(--search-divider)' }} />

        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={t('search.inputAria')}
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
          placeholder={translateOpen ? t('search.translatePlaceholder') : resolvedPlaceholder}
          className="h-full min-w-0 flex-1 bg-transparent px-3.5 text-[15px] text-[var(--search-text-primary)] outline-none placeholder:text-[0.93em] placeholder:text-[var(--search-text-muted)]"
          autoComplete="off"
          spellCheck={false}
        />

        {isCommandMode && (
          <span
            data-testid="omni-command-badge"
            className="animate-modal-in pointer-events-none mr-1.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--p-c)]/16 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--p-c)] dark:bg-[var(--p-c)]/30 dark:text-sky-200"
          >
            <Terminal className="h-3 w-3" />
            <span>命令</span>
          </span>
        )}

        {matchedBang && (
          <span
            data-testid="search-bang-badge"
            className="animate-modal-in pointer-events-none mr-1.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--p-c)]/18 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--p-c)] dark:bg-[var(--p-c)]/30 dark:text-sky-200"
          >
            <span className="font-mono uppercase">{matchedBang.bang}</span>
            <span>→ {matchedBang.engine.name}</span>
          </span>
        )}

        {engineSwitchHint && !matchedBang && !isCommandMode && (
          <span className="animate-modal-in pointer-events-none mr-1.5 shrink-0 rounded-full bg-[var(--p-c)]/16 px-2.5 py-0.5 text-[11px] font-medium text-[var(--p-c)] dark:bg-[var(--p-c)]/28 dark:text-sky-200">
            {engineSwitchHint}
          </span>
        )}

        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              clearSuggestions();
              translateControllerRef.current?.clear();
              inputRef.current?.focus();
            }}
            className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--search-text-secondary)] transition-colors hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]"
            aria-label={t('search.clearInput')}
          >
            <X className="h-4 w-4" />
          </button>
        )}

        {searchBar.enableTranslate && (
          <button
            type="button"
            onClick={handleToggleTranslate}
            title={t('search.translateToggle')}
            className={`mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
              translateOpen
                ? 'bg-[var(--p-c)] text-white shadow-sm'
                : 'text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]'
            }`}
            aria-label={t('search.translateToggle')}
          >
            <Languages className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (translateOpen) {
              handleRunTranslateAction();
            } else if (isCommandMode && commands[0]) {
              executeCommand(commands[0]);
            } else if (mathResult) {
              copyMathResult(mathResult);
            } else if (effectiveDirectUrl) {
              executeDirectUrl(effectiveDirectUrl);
            } else {
              executeSearch(query);
            }
          }}
          title={
            translateOpen
              ? t('search.translateToggle')
              : effectiveDirectUrl
                ? t('search.directVisit')
                : t('search.submitAria')
          }
          className="mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--search-text-secondary)] transition-colors hover:bg-[var(--search-item-hover)] hover:text-[var(--p-c)]"
          aria-label={t('search.submitAria')}
        >
          <Search className="h-[18px] w-[18px]" />
        </button>
      </div>

      <SearchBarPopovers state={popoverState} actions={popoverActions} refs={popoverRefs} />
    </div>
  );
};
