import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Languages, Search, X } from 'lucide-react';
import { searchApi } from '@/api/endpoints';
import { useOmniSearch, type OmniSearchHit } from '@/hooks/useOmniSearch';
import { useResolvedDarkTheme } from '@/hooks/useResolvedDarkTheme';
import {
  buildExternalTranslateUrl,
  resolveTranslateTargetLang,
  useQuickTranslate,
} from '@/hooks/useQuickTranslate';
import { executeRegisteredTool } from '@/registry/toolRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { TranslateEngine } from '@/types';
import { openUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';
import { EngineIcon, EngineSwitcherDropdown } from './search/EngineSwitcherDropdown';
import {
  OmniSuggestionsDropdown,
  SearchHistoryDropdown,
} from './search/OmniSuggestionsDropdown';
import { QuickTranslatePanel } from './search/QuickTranslatePanel';
import { type NavigableRow, buildSearchUrl } from './search/searchHelpers';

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

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestReqSeq = useRef(0);
  const suggestAbortRef = useRef<AbortController | null>(null);
  const engineHintTimerRef = useRef<number | null>(null);
  const keyboardNavRef = useRef(false);

  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [engineSwitchHint, setEngineSwitchHint] = useState<string | null>(null);

  // Inline quick translate state (unified with QuickTranslateWidget via useQuickTranslate)
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateTarget, setTranslateTarget] = useState<'auto' | 'en' | 'zh' | 'ja'>('auto');
  const [copiedTranslate, setCopiedTranslate] = useState(false);

  const {
    preferredEngine: preferredTranslateEngine,
    loading: translateLoading,
    result: translateResult,
    errorMsg: translateError,
    selectPreferredEngine,
    runTranslate: executeQuickTranslate,
    cancelTranslate,
    clearTranslate,
  } = useQuickTranslate({
    fallbackErrorMessage: '内置翻译暂不可用，可点击下方引擎一键外跳查看',
    populateFallbackResultOnError: true,
  });

  const { directUrl, localHits } = useOmniSearch(query, 6);

  // Sync search-focus depth-of-field CSS dataset flag on <html>
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.searchFocus = isFocused && searchBar.visible ? '1' : '0';
  }, [isFocused, searchBar.visible]);

  useEffect(() => {
    return () => {
      if (suggestAbortRef.current !== null) {
        suggestAbortRef.current.abort();
        suggestAbortRef.current = null;
      }
      if (engineHintTimerRef.current !== null) {
        window.clearTimeout(engineHintTimerRef.current);
      }
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.searchFocus = '0';
      }
    };
  }, []);

  // Automatically release search focus backdrop if a modal or folder overlay opens
  useEffect(() => {
    if (activeModal !== null || openFolderId !== null) {
      setIsFocused(false);
      setEngineMenuOpen(false);
      setTranslateOpen(false);
      cancelTranslate();
    }
  }, [activeModal, cancelTranslate, openFolderId]);

  const enabledEngines = useMemo(() => {
    const list = searchEngines.filter((e) => e.enabled);
    return list.length > 0 ? list : searchEngines.slice(0, 1);
  }, [searchEngines]);

  const activeEngine = useMemo(
    () => enabledEngines.find((e) => e.id === activeEngineId) ?? enabledEngines[0],
    [enabledEngines, activeEngineId],
  );

  // Close popovers on outside pointer interaction (mouse & touch)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsFocused(false);
        setEngineMenuOpen(false);
        setTranslateOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  // Close engine switcher, translate panel, or search dropdown on Escape
  useEffect(() => {
    if (!engineMenuOpen && !translateOpen && !isFocused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFocused(false);
        setEngineMenuOpen(false);
        setTranslateOpen(false);
        if (document.activeElement === inputRef.current) {
          inputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [engineMenuOpen, translateOpen, isFocused]);

  // Listen for global keyboard shortcut focus & translate triggers
  useEffect(() => {
    const onFocusSearch = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
      setIsFocused(true);
    };
    const onOpenTranslate = () => {
      setTranslateOpen(true);
      setEngineMenuOpen(false);
      setIsFocused(true);
      inputRef.current?.focus();
    };
    window.addEventListener('webdesk:focus-search', onFocusSearch);
    window.addEventListener('webdesk:open-translate', onOpenTranslate);
    return () => {
      window.removeEventListener('webdesk:focus-search', onFocusSearch);
      window.removeEventListener('webdesk:open-translate', onOpenTranslate);
    };
  }, []);

  // Reset default active highlight ONLY when query, directUrl, or localSearchFirst changes
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setActiveIndex(-1);
      return;
    }
    if (directUrl) {
      setActiveIndex(0);
      return;
    }
    if (searchBar.localSearchFirst === true && localHits.length > 0) {
      setActiveIndex(0);
      return;
    }
    setActiveIndex(-1);
  }, [query, directUrl, searchBar.localSearchFirst, localHits.length]);

  // Debounced online autocomplete suggestions (with AbortController cancellation for stale requests)
  useEffect(() => {
    if (suggestAbortRef.current !== null) {
      suggestAbortRef.current.abort();
      suggestAbortRef.current = null;
    }

    const trimmed = query.trim();
    if (!trimmed || !searchBar.showSuggestions || translateOpen) {
      setSuggestions([]);
      return;
    }

    const reqId = ++suggestReqSeq.current;
    const controller = new AbortController();
    suggestAbortRef.current = controller;

    const timer = window.setTimeout(() => {
      searchApi
        .suggest(trimmed, activeEngine?.id || 'baidu', { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted || suggestReqSeq.current !== reqId) return;
          setSuggestions((res.suggestions || []).slice(0, 6));
        })
        .catch((err) => {
          if (
            controller.signal.aborted ||
            (err as { name?: string })?.name === 'AbortError' ||
            suggestReqSeq.current !== reqId
          ) {
            return;
          }
          setSuggestions([]);
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (suggestAbortRef.current === controller) {
        suggestAbortRef.current = null;
      }
    };
  }, [query, activeEngine?.id, searchBar.showSuggestions, translateOpen]);

  const finishAndCloseSearch = useCallback(() => {
    if (searchBar.autoClearInput) {
      setQuery('');
    }
    setSuggestions([]);
    setActiveIndex(-1);
    setIsFocused(false);
    inputRef.current?.blur();
  }, [searchBar.autoClearInput]);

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

  const runTranslate = useCallback(
    async (
      textToTranslate: string,
      targetLang: 'auto' | 'en' | 'zh' | 'ja' = translateTarget,
      engineOverride?: TranslateEngine,
    ) => {
      await executeQuickTranslate({
        text: textToTranslate,
        fromLang: 'auto',
        toLang: targetLang,
        providerOverride: engineOverride ?? preferredTranslateEngine,
      });
    },
    [executeQuickTranslate, preferredTranslateEngine, translateTarget],
  );

  const handleToggleTranslate = () => {
    const nextOpen = !translateOpen;
    setTranslateOpen(nextOpen);
    setEngineMenuOpen(false);
    if (nextOpen && query.trim()) {
      void runTranslate(query);
    } else if (!nextOpen) {
      cancelTranslate();
    }
    inputRef.current?.focus();
  };

  const handleSelectTranslateEngine = (engineId: TranslateEngine) => {
    selectPreferredEngine(engineId);
    if (query.trim()) {
      void runTranslate(query, translateTarget, engineId);
    }
  };

  const handleCycleEngine = useCallback(
    (direction: 1 | -1) => {
      if (enabledEngines.length <= 1 || !activeEngine) return;
      const idx = enabledEngines.findIndex((e) => e.id === activeEngine.id);
      const next =
        enabledEngines[(idx + direction + enabledEngines.length) % enabledEngines.length];
      setActiveEngine(next.id);

      setEngineSwitchHint(next.name);
      if (engineHintTimerRef.current !== null) {
        window.clearTimeout(engineHintTimerRef.current);
      }
      engineHintTimerRef.current = window.setTimeout(() => {
        setEngineSwitchHint(null);
        engineHintTimerRef.current = null;
      }, 1450);
    },
    [enabledEngines, activeEngine, setActiveEngine],
  );

  const trimmedQuery = query.trim();

  // Build unified navigable list across direct-url, local hits, web-search fallback, online suggestions, or history
  const navigableRows: NavigableRow[] = useMemo(() => {
    if (translateOpen || engineMenuOpen || !isFocused) return [];

    if (!trimmedQuery) {
      if (searchBar.showHistory && searchHistory.length > 0) {
        return searchHistory.slice(0, 12).map((h) => ({
          kind: 'history' as const,
          key: `hist-${h}`,
          text: h,
        }));
      }
      return [];
    }

    const rows: NavigableRow[] = [];

    if (directUrl) {
      rows.push({
        kind: 'direct-url',
        key: `direct-${directUrl}`,
        url: directUrl,
      });
      rows.push({
        kind: 'web-search',
        key: `web-${trimmedQuery}`,
        query: trimmedQuery,
      });
    }

    for (const hit of localHits) {
      rows.push({
        kind: 'local',
        key: `local-${hit.uid}`,
        hit,
      });
    }

    if (!directUrl && searchBar.localSearchFirst === true && localHits.length > 0) {
      rows.push({
        kind: 'web-search',
        key: `web-fallback-${trimmedQuery}`,
        query: trimmedQuery,
      });
    }

    if (searchBar.showSuggestions) {
      for (let i = 0; i < suggestions.length; i += 1) {
        const text = suggestions[i];
        rows.push({
          kind: 'suggestion',
          key: `sug-${i}-${text}`,
          text,
        });
      }
    }

    return rows;
  }, [
    translateOpen,
    engineMenuOpen,
    isFocused,
    trimmedQuery,
    directUrl,
    localHits,
    searchBar.localSearchFirst,
    searchBar.showSuggestions,
    searchBar.showHistory,
    suggestions,
    searchHistory,
  ]);

  const rowIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    navigableRows.forEach((r, idx) => map.set(r.key, idx));
    return map;
  }, [navigableRows]);

  // Keep active candidate visible inside scrollable dropdown during ArrowUp / ArrowDown navigation
  useEffect(() => {
    if (!keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    if (activeIndex < 0 || !containerRef.current) return;
    const activeEl = containerRef.current.querySelector<HTMLElement>(
      `[data-nav-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      handleCycleEngine(e.shiftKey ? -1 : 1);
      return;
    }

    if (e.key === 'Escape') {
      setIsFocused(false);
      setEngineMenuOpen(false);
      setTranslateOpen(false);
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown' && navigableRows.length > 0) {
      e.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((prev) => (prev + 1) % navigableRows.length);
      return;
    }

    if (e.key === 'ArrowUp' && navigableRows.length > 0) {
      e.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((prev) => (prev <= 0 ? navigableRows.length - 1 : prev - 1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();

      if (translateOpen) {
        if (e.shiftKey && trimmedQuery) {
          const to = resolveTranslateTargetLang(trimmedQuery, translateTarget) as
            | 'en'
            | 'zh'
            | 'ja';
          const extUrl = buildExternalTranslateUrl(
            preferredTranslateEngine,
            trimmedQuery,
            to,
            translateResult?.externalLinks,
          );
          openUrl(extUrl, true);
          return;
        }
        void runTranslate(query);
        return;
      }

      const activeRow =
        activeIndex >= 0 && activeIndex < navigableRows.length
          ? navigableRows[activeIndex]
          : null;

      // Ctrl/Cmd + Enter: jump to desktop page / open folder & flash-highlight target tile
      if (e.ctrlKey || e.metaKey) {
        const targetHit =
          activeRow?.kind === 'local' ? activeRow.hit : localHits[0] ?? null;
        if (targetHit) {
          if (!locateLocalHit(targetHit)) {
            executeLocalHit(targetHit);
          }
          return;
        }
      }

      // Alt + Enter: instant-open the first local hit (or currently selected local hit)
      if (e.altKey) {
        const targetHit =
          activeRow?.kind === 'local' ? activeRow.hit : localHits[0] ?? null;
        if (targetHit) {
          executeLocalHit(targetHit);
          return;
        }
      }

      if (activeRow) {
        switch (activeRow.kind) {
          case 'direct-url':
            executeDirectUrl(activeRow.url);
            return;
          case 'web-search':
            executeSearch(activeRow.query);
            return;
          case 'local':
            executeLocalHit(activeRow.hit);
            return;
          case 'suggestion':
          case 'history':
            setQuery(activeRow.text);
            executeSearch(activeRow.text);
            return;
        }
      }

      if (directUrl) {
        executeDirectUrl(directUrl);
        return;
      }

      executeSearch(query);
    }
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

  const isDark = useResolvedDarkTheme(theme);

  const computedOpacity = Math.min(0.96, searchBar.opacity + (isHovered || isFocused ? 0.1 : 0));
  const barBackground = isDark
    ? `rgba(28, 28, 32, ${Math.max(0.45, computedOpacity * 0.85)})`
    : `rgba(255, 255, 255, ${computedOpacity})`;

  const handleCopyTranslation = async () => {
    if (!translateResult?.translatedText) return;
    try {
      await navigator.clipboard.writeText(translateResult.translatedText);
      setCopiedTranslate(true);
      toast.success('译文已复制');
      window.setTimeout(() => setCopiedTranslate(false), 1800);
    } catch {
      toast.error('复制失败');
    }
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
    navigableRows.length > 0;

  const resolvedTranslateTo = resolveTranslateTargetLang(trimmedQuery, translateTarget) as
    | 'en'
    | 'zh'
    | 'ja';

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
            setTranslateOpen(false);
          }}
          aria-label={`切换搜索引擎（当前：${activeEngine?.name ?? '百度'}）`}
          aria-haspopup="menu"
          aria-expanded={engineMenuOpen}
          title={`当前引擎：${activeEngine?.name ?? '百度'}（Tab 正向切换 / Shift+Tab 反向切换）`}
          className="flex h-full shrink-0 items-center gap-1.5 pr-2 pl-4 transition-opacity hover:opacity-80"
        >
          {activeEngine && <EngineIcon engine={activeEngine} size={20} />}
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
              setSuggestions([]);
              clearTranslate();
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
              void runTranslate(query);
            } else if (directUrl) {
              executeDirectUrl(directUrl);
            } else {
              executeSearch(query);
            }
          }}
          title={translateOpen ? '开始翻译' : directUrl ? '直接访问网址' : '搜索'}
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

      {/* Engine Switcher Dropdown */}
      {engineMenuOpen && (
        <EngineSwitcherDropdown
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
      )}

      {/* Omni-Search Hybrid Dropdown */}
      {showingOmniDropdown && (
        <OmniSuggestionsDropdown
          trimmedQuery={trimmedQuery}
          directUrl={directUrl}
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
      )}

      {/* Search History Dropdown */}
      {showingHistory && (
        <SearchHistoryDropdown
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
      )}

      {/* Inline Quick Translate Panel */}
      {translateOpen && (
        <QuickTranslatePanel
          trimmedQuery={trimmedQuery}
          preferredTranslateEngine={preferredTranslateEngine}
          translateTarget={translateTarget}
          resolvedTranslateTo={resolvedTranslateTo}
          translateLoading={translateLoading}
          translateResult={translateResult}
          translateError={translateError}
          copiedTranslate={copiedTranslate}
          onSelectTranslateEngine={handleSelectTranslateEngine}
          onChangeTargetLang={(target) => {
            setTranslateTarget(target);
            if (trimmedQuery) void runTranslate(query, target);
          }}
          onRunTranslate={() => void runTranslate(query)}
          onCopyTranslation={() => void handleCopyTranslation()}
        />
      )}
    </div>
  );
};
