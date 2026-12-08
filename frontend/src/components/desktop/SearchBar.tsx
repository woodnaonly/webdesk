import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  X,
  ChevronDown,
  Plus,
  History,
  Trash2,
  Languages,
  Copy,
  Check,
  ExternalLink,
  Loader2,
  ArrowRightLeft,
  Globe,
  Folder,
  Settings as SettingsIcon,
  StickyNote,
  CheckSquare,
  Crosshair,
  Wrench,
} from 'lucide-react';
import { searchApi } from '@/api/endpoints';
import { useOmniSearch, type OmniSearchHit } from '@/hooks/useOmniSearch';
import { executeRegisteredTool } from '@/registry/toolRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SearchEngine, TranslateEngine, TranslateResponse } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText, openUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { TileIconVisual, triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

const LEGACY_TRANSLATE_ENGINE_STORAGE_KEY = 'webdesk_translate_engine';

function readLegacyTranslateEngine(): TranslateEngine {
  if (typeof window === 'undefined') return 'google';
  try {
    const saved = window.localStorage.getItem(LEGACY_TRANSLATE_ENGINE_STORAGE_KEY);
    if (saved === 'google' || saved === 'mymemory' || saved === 'baidu' || saved === 'deepl') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'google';
}

function buildExternalTranslateUrl(
  engine: TranslateEngine,
  text: string,
  to: 'en' | 'zh' | 'ja',
  links?: TranslateResponse['externalLinks'],
): string {
  const encoded = encodeURIComponent(text.trim());
  if (engine === 'baidu') {
    return (
      sanitizeHttpUrl(links?.baidu) ||
      `https://fanyi.baidu.com/#auto/${to === 'ja' ? 'jp' : to}/${encoded}`
    );
  }
  if (engine === 'deepl') {
    return (
      sanitizeHttpUrl(links?.deepl) ||
      `https://www.deepl.com/translator#auto/${to}/${encoded}`
    );
  }
  return (
    sanitizeHttpUrl(links?.google) ||
    `https://translate.google.com/?sl=auto&tl=${to === 'zh' ? 'zh-CN' : to}&text=${encoded}`
  );
}

const EngineIcon: React.FC<{ engine: SearchEngine; size?: number }> = ({ engine, size = 18 }) => {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const iconSrc = sanitizeHttpUrl(resolveAssetUrl(engine.icon), true);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
  }, [iconSrc]);

  const showImg = Boolean(iconSrc) && !failed && loaded;

  return (
    <span
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-[10px] font-bold text-white"
      style={{
        width: size,
        height: size,
        backgroundColor: showImg ? 'transparent' : getFallbackColor(engine.id || engine.name),
      }}
    >
      {!showImg && <span>{getFallbackIconText(engine.name).slice(0, 1)}</span>}
      {iconSrc && !failed && (
        <img
          src={iconSrc}
          alt={engine.name}
          width={size}
          height={size}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setLoaded(true);
            } else {
              setFailed(true);
            }
          }}
          onError={() => setFailed(true)}
          className={`shrink-0 rounded-[4px] object-contain ${
            showImg ? 'opacity-100' : 'pointer-events-none absolute opacity-0'
          }`}
          style={{ width: size, height: size }}
        />
      )}
    </span>
  );
};

function buildSearchUrl(engine: SearchEngine, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (engine.url.includes('{query}')) {
    return engine.url.replace(/\{query\}/g, encoded);
  }
  return `${engine.url}${encoded}`;
}

type NavigableRow =
  | { kind: 'direct-url'; key: string; url: string }
  | { kind: 'web-search'; key: string; query: string }
  | { kind: 'local'; key: string; hit: OmniSearchHit }
  | { kind: 'suggestion'; key: string; text: string }
  | { kind: 'history'; key: string; text: string };

const TRANSLATE_ENGINE_CHIPS: ReadonlyArray<{ id: TranslateEngine; label: string }> = [
  { id: 'google', label: 'Google' },
  { id: 'mymemory', label: 'MyMemory' },
  { id: 'baidu', label: '百度' },
  { id: 'deepl', label: 'DeepL' },
];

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
  const updateSettings = useDesktopStore((s) => s.updateSettings);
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
  const engineHintTimerRef = useRef<number | null>(null);

  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [engineSwitchHint, setEngineSwitchHint] = useState<string | null>(null);

  // Inline quick translate state
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateTarget, setTranslateTarget] = useState<'auto' | 'en' | 'zh' | 'ja'>('auto');
  const [translateLoading, setTranslateLoading] = useState(false);
  const [translateResult, setTranslateResult] = useState<TranslateResponse | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [copiedTranslate, setCopiedTranslate] = useState(false);

  const preferredTranslateEngine: TranslateEngine =
    searchBar.preferredTranslateEngine ?? readLegacyTranslateEngine();

  const { directUrl, localHits } = useOmniSearch(query, 6);

  // Sync search-focus depth-of-field CSS dataset flag on <html>
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.searchFocus = isFocused && searchBar.visible ? '1' : '0';
  }, [isFocused, searchBar.visible]);

  useEffect(() => {
    return () => {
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
    }
  }, [activeModal, openFolderId]);

  const enabledEngines = useMemo(() => {
    const list = searchEngines.filter((e) => e.enabled);
    return list.length > 0 ? list : searchEngines.slice(0, 1);
  }, [searchEngines]);

  const activeEngine = useMemo(
    () => enabledEngines.find((e) => e.id === activeEngineId) ?? enabledEngines[0],
    [enabledEngines, activeEngineId],
  );

  // Close popovers on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsFocused(false);
        setEngineMenuOpen(false);
        setTranslateOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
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
  // (never reset on async suggestions arrival, so fast ArrowDown selection is never clobbered!)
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

  // Debounced online autocomplete suggestions
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !searchBar.showSuggestions || translateOpen) {
      setSuggestions([]);
      return;
    }

    const reqId = ++suggestReqSeq.current;
    const timer = window.setTimeout(() => {
      searchApi
        .suggest(trimmed, activeEngine?.id || 'baidu')
        .then((res) => {
          if (suggestReqSeq.current !== reqId) return;
          setSuggestions((res.suggestions || []).slice(0, 6));
        })
        .catch(() => {
          if (suggestReqSeq.current !== reqId) return;
          setSuggestions([]);
        });
    }, 180);

    return () => window.clearTimeout(timer);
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
      const trimmed = textToTranslate.trim();
      if (!trimmed) {
        setTranslateResult(null);
        setTranslateError(null);
        return;
      }

      const engineToUse = engineOverride ?? preferredTranslateEngine;
      const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
      const to = targetLang === 'auto' ? (hasCjk ? 'en' : 'zh') : targetLang;

      setTranslateLoading(true);
      setTranslateError(null);
      try {
        const res = await searchApi.translate({
          text: trimmed,
          from: 'auto',
          to,
          provider: engineToUse,
        });
        setTranslateResult(res);
      } catch (err) {
        setTranslateError(
          err instanceof Error ? err.message : '内置翻译暂不可用，可点击下方引擎一键外跳查看',
        );
        const encoded = encodeURIComponent(trimmed);
        setTranslateResult({
          text: trimmed,
          translatedText: '',
          detectedLang: 'auto',
          targetLang: to,
          provider: engineToUse,
          fallbackUsed: true,
          externalLinks: {
            baidu: `https://fanyi.baidu.com/#auto/${to === 'ja' ? 'jp' : to}/${encoded}`,
            google: `https://translate.google.com/?sl=auto&tl=${to === 'zh' ? 'zh-CN' : to}&text=${encoded}`,
            deepl: `https://www.deepl.com/translator#auto/${to}/${encoded}`,
            youdao: 'https://fanyi.youdao.com/',
          },
        });
      } finally {
        setTranslateLoading(false);
      }
    },
    [preferredTranslateEngine, translateTarget],
  );

  const handleToggleTranslate = () => {
    const nextOpen = !translateOpen;
    setTranslateOpen(nextOpen);
    setEngineMenuOpen(false);
    if (nextOpen && query.trim()) {
      void runTranslate(query);
    }
    inputRef.current?.focus();
  };

  const handleSelectTranslateEngine = (engineId: TranslateEngine) => {
    updateSettings({ searchBar: { preferredTranslateEngine: engineId } });
    try {
      window.localStorage.setItem(LEGACY_TRANSLATE_ENGINE_STORAGE_KEY, engineId);
      window.dispatchEvent(new CustomEvent('webdesk:translate-engine-change'));
    } catch {
      // ignore
    }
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

    // When localSearchFirst is ON and localHits are highlighted by default, give user an explicit web-search row to arrow-down into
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
      setActiveIndex((prev) => (prev + 1) % navigableRows.length);
      return;
    }

    if (e.key === 'ArrowUp' && navigableRows.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? navigableRows.length - 1 : prev - 1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();

      if (translateOpen) {
        if (e.shiftKey && trimmedQuery) {
          const hasCjk = /[\u4e00-\u9fff]/.test(trimmedQuery);
          const to = translateTarget === 'auto' ? (hasCjk ? 'en' : 'zh') : translateTarget;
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

      // Ctrl/Cmd + Enter: jump to desktop page / open folder & flash-highlight target tile!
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

  const isDark =
    theme === 'dark' ||
    ((theme === 'auto' || theme === 'sunset') &&
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('dark'));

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

  const renderLocalHitIcon = (hit: OmniSearchHit) => {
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
  };

  const hasCjkQuery = /[\u4e00-\u9fff]/.test(trimmedQuery);
  const resolvedTranslateTo: 'en' | 'zh' | 'ja' =
    translateTarget === 'auto' ? (hasCjkQuery ? 'en' : 'zh') : translateTarget;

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

        {/* Lightweight Inline Engine Switch Capsule (replaces noisy global Toast) */}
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
              setTranslateResult(null);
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
        <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3">
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
              切换搜索引擎（Tab / Shift+Tab 双向轮换）
            </span>
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                openModal('searchEngines');
              }}
              className="flex items-center gap-1 rounded-full bg-[#1890ff]/12 px-2.5 py-1 text-xs font-medium text-[#1890ff] transition-colors hover:bg-[#1890ff] hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加 / 管理</span>
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {enabledEngines.map((engine) => {
              const isSelected = engine.id === activeEngine?.id;
              return (
                <button
                  key={engine.id}
                  type="button"
                  onClick={() => {
                    setActiveEngine(engine.id);
                    setEngineMenuOpen(false);
                    inputRef.current?.focus();
                  }}
                  className={`flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium transition-all ${
                    isSelected
                      ? 'bg-[#1890ff] text-white shadow-sm'
                      : 'text-slate-800 hover:bg-white/55 dark:text-zinc-100 dark:hover:bg-white/12'
                  }`}
                >
                  <EngineIcon engine={engine} size={18} />
                  <span className="truncate">{engine.name}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                openModal('searchEngines');
              }}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-400/50 px-2.5 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:border-[#1890ff] hover:text-[#1890ff] dark:border-white/20 dark:text-zinc-300"
            >
              <Plus className="h-4 w-4" />
              <span>添加</span>
            </button>
          </div>
        </div>
      )}

      {/* Omni-Search Hybrid Dropdown (Direct URL + Local Bookmarks/Tools/Settings/Notes/Todos + Online Suggestions) */}
      {showingOmniDropdown && (
        <div className="glass-suggest animate-modal-in mac-scrollbar absolute top-[calc(100%+10px)] left-0 max-h-[66vh] w-full overflow-y-auto rounded-[20px] py-2">
          {/* Direct URL Row (when matched) */}
          {directUrl && (() => {
            const directKey = `direct-${directUrl}`;
            const directIdx = rowIndexByKey.get(directKey) ?? 0;
            const webKey = `web-${trimmedQuery}`;
            const webIdx = rowIndexByKey.get(webKey) ?? 1;
            return (
              <div className="px-2 pb-1">
                <button
                  type="button"
                  data-active={activeIndex === directIdx ? 'true' : 'false'}
                  onMouseEnter={() => setActiveIndex(directIdx)}
                  onClick={() => executeDirectUrl(directUrl)}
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
                  type="button"
                  data-active={activeIndex === webIdx ? 'true' : 'false'}
                  onMouseEnter={() => setActiveIndex(webIdx)}
                  onClick={() => executeSearch(trimmedQuery)}
                  className={`mt-1 flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                    activeIndex === webIdx
                      ? 'bg-[#1890ff] text-white shadow-sm'
                      : 'text-slate-700 hover:bg-white/45 dark:text-zinc-200 dark:hover:bg-white/12'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Search className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <span className="truncate">
                      使用 {activeEngine?.name ?? '搜索引擎'} 搜索 “{trimmedQuery}”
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
                <span className="hidden sm:inline">
                  Alt+↵ 秒开首项 · Ctrl+↵ 定位闪烁
                </span>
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
                      onMouseEnter={() => setActiveIndex(rowIdx)}
                      className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 transition-colors ${
                        isActive
                          ? 'bg-[#1890ff]/16 text-slate-900 ring-1 ring-[#1890ff]/45 dark:bg-[#1890ff]/28 dark:text-white'
                          : 'text-slate-800 hover:bg-white/45 dark:text-zinc-100 dark:hover:bg-white/10'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => executeLocalHit(hit)}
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
                              locateLocalHit(hit);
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
            (suggestions.length > 0 ||
              (!directUrl && searchBar.localSearchFirst === true)) && (
              <div className="mx-3 my-1.5 h-px bg-black/8 dark:bg-white/10" />
            )}

          {/* Explicit Web Search Row when localSearchFirst === true */}
          {!directUrl &&
            searchBar.localSearchFirst === true &&
            localHits.length > 0 && (() => {
              const fbKey = `web-fallback-${trimmedQuery}`;
              const fbIdx = rowIndexByKey.get(fbKey) ?? -1;
              return (
                <button
                  type="button"
                  data-active={activeIndex === fbIdx ? 'true' : 'false'}
                  onMouseEnter={() => setActiveIndex(fbIdx)}
                  onClick={() => executeSearch(trimmedQuery)}
                  className="search-suggest-item flex w-full items-center justify-between gap-2.5 py-2 pr-4 text-left text-[13.5px] text-slate-800 dark:text-zinc-100"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Search className="h-3.5 w-3.5 shrink-0 text-[#1890ff]" />
                    <span className="truncate">
                      使用 {activeEngine?.name ?? '网页'} 搜索 “{trimmedQuery}”
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-slate-400">网页搜索</span>
                </button>
              );
            })()}

          {/* Lower Zone: Online Autocomplete Suggestions */}
          {searchBar.showSuggestions && suggestions.length > 0 && (
            <div>
              {localHits.length > 0 && (
                <div className="px-4 pt-0.5 pb-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  {activeEngine?.name ?? '在线'} 搜索联想
                </div>
              )}
              {suggestions.map((text, idx) => {
                const sugKey = `sug-${idx}-${text}`;
                const sugIdx = rowIndexByKey.get(sugKey) ?? -1;
                return (
                  <button
                    key={sugKey}
                    type="button"
                    data-active={activeIndex === sugIdx ? 'true' : 'false'}
                    onMouseEnter={() => setActiveIndex(sugIdx)}
                    onClick={() => {
                      setQuery(text);
                      executeSearch(text);
                    }}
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
      )}

      {/* Search History Dropdown (when input is empty) */}
      {showingHistory && (
        <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3.5">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300">
              <History className="h-3.5 w-3.5" />
              <span>搜索历史</span>
            </span>
            <button
              type="button"
              onClick={() => {
                clearSearchHistory();
                toast.info('已清空搜索历史');
              }}
              className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-slate-500 transition-colors hover:bg-black/8 hover:text-rose-500 dark:text-zinc-400 dark:hover:bg-white/10"
            >
              <Trash2 className="h-3 w-3" />
              <span>清空</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {searchHistory.slice(0, 12).map((item, idx) => (
              <div
                key={item}
                className={`group flex max-w-full items-center gap-1 rounded-full border px-3 py-1 text-[13px] transition-all ${
                  activeIndex === idx
                    ? 'border-[#1890ff] bg-[#1890ff] text-white'
                    : 'border-white/30 bg-white/45 text-slate-800 hover:bg-white/75 dark:border-white/10 dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/18'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setQuery(item);
                    executeSearch(item);
                  }}
                  className="max-w-[180px] truncate"
                >
                  {item}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeSearchHistoryItem(item);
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
      )}

      {/* Inline Quick Translate Panel */}
      {translateOpen && (
        <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-4 text-slate-800 dark:text-zinc-100">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Languages className="h-4 w-4 text-[#1890ff]" />
              <span>快捷翻译</span>
            </div>

            {/* Preferred Translate Engine Selector (synced with settings.searchBar.preferredTranslateEngine) */}
            <div className="flex flex-wrap items-center gap-1">
              {TRANSLATE_ENGINE_CHIPS.map((eng) => (
                <button
                  key={eng.id}
                  type="button"
                  onClick={() => handleSelectTranslateEngine(eng.id)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    preferredTranslateEngine === eng.id
                      ? 'bg-[#1890ff]/18 text-[#1890ff] ring-1 ring-[#1890ff]/45 dark:bg-[#1890ff]/30 dark:text-sky-200'
                      : 'bg-white/35 text-slate-600 hover:bg-white/65 dark:bg-white/8 dark:text-zinc-400 dark:hover:bg-white/16'
                  }`}
                >
                  {eng.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'auto', label: '自动互译' },
                  { id: 'en', label: '译为英文' },
                  { id: 'zh', label: '译为中文' },
                  { id: 'ja', label: '译为日文' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setTranslateTarget(opt.id);
                    if (trimmedQuery) void runTranslate(query, opt.id);
                  }}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    translateTarget === opt.id
                      ? 'bg-[#1890ff] text-white'
                      : 'bg-white/45 text-slate-700 hover:bg-white/75 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-white/20'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {(preferredTranslateEngine === 'baidu' || preferredTranslateEngine === 'deepl') &&
                trimmedQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      const extUrl = buildExternalTranslateUrl(
                        preferredTranslateEngine,
                        trimmedQuery,
                        resolvedTranslateTo,
                        translateResult?.externalLinks,
                      );
                      openUrl(extUrl, true);
                    }}
                    className="flex items-center gap-1 rounded-full border border-[#1890ff]/40 bg-[#1890ff]/12 px-2.5 py-1 text-[11px] font-medium text-[#1890ff] transition-colors hover:bg-[#1890ff] hover:text-white dark:text-sky-300"
                  >
                    <span>
                      打开{preferredTranslateEngine === 'baidu' ? '百度翻译' : 'DeepL'}
                    </span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              <button
                type="button"
                onClick={() => void runTranslate(query)}
                disabled={!trimmedQuery || translateLoading}
                className="flex items-center gap-1 rounded-full bg-[#1890ff] px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#1677ff] disabled:opacity-50"
              >
                {translateLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ArrowRightLeft className="h-3 w-3" />
                )}
                <span>内联翻译</span>
              </button>
            </div>
          </div>

          <div className="min-h-[64px] rounded-xl border border-white/30 bg-white/50 p-3 text-[14px] leading-relaxed dark:border-white/10 dark:bg-black/25">
            {translateLoading ? (
              <div className="flex items-center gap-2 text-slate-500 dark:text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-[#1890ff]" />
                <span>正在翻译中...</span>
              </div>
            ) : translateResult?.translatedText ? (
              <div className="flex items-start justify-between gap-3">
                <p className="break-words whitespace-pre-wrap">{translateResult.translatedText}</p>
                <button
                  type="button"
                  onClick={() => void handleCopyTranslation()}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-black/6 px-2 py-1 text-xs text-slate-600 transition-colors hover:bg-black/12 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20"
                >
                  {copiedTranslate ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedTranslate ? '已复制' : '复制'}</span>
                </button>
              </div>
            ) : translateError ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-amber-700 dark:text-amber-300">{translateError}</p>
                {trimmedQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      const extUrl = buildExternalTranslateUrl(
                        preferredTranslateEngine,
                        trimmedQuery,
                        resolvedTranslateTo,
                        translateResult?.externalLinks,
                      );
                      openUrl(extUrl, true);
                    }}
                    className="flex items-center gap-1 rounded-full bg-[#1890ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1677ff]"
                  >
                    <span>在首选引擎查看</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                在上方搜索框输入任意词语或句子，按 Enter 立即内联翻译，Shift+Enter 在外部翻译页打开。
              </p>
            )}
          </div>

          {trimmedQuery && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 dark:text-zinc-400">在外部翻译器中查看：</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      id: 'google' as const,
                      label: 'Google 翻译',
                      url: buildExternalTranslateUrl(
                        'google',
                        trimmedQuery,
                        resolvedTranslateTo,
                        translateResult?.externalLinks,
                      ),
                    },
                    {
                      id: 'baidu' as const,
                      label: '百度翻译',
                      url: buildExternalTranslateUrl(
                        'baidu',
                        trimmedQuery,
                        resolvedTranslateTo,
                        translateResult?.externalLinks,
                      ),
                    },
                    {
                      id: 'deepl' as const,
                      label: 'DeepL',
                      url: buildExternalTranslateUrl(
                        'deepl',
                        trimmedQuery,
                        resolvedTranslateTo,
                        translateResult?.externalLinks,
                      ),
                    },
                  ].sort((a, b) => {
                    if (a.id === preferredTranslateEngine) return -1;
                    if (b.id === preferredTranslateEngine) return 1;
                    return 0;
                  })
                ).map((ext) => {
                  const safeUrl = sanitizeHttpUrl(ext.url);
                  if (!safeUrl) return null;
                  const isPreferred = ext.id === preferredTranslateEngine;
                  return (
                    <a
                      key={ext.id}
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                        isPreferred
                          ? 'bg-[#1890ff] font-medium text-white hover:bg-[#1677ff]'
                          : 'bg-white/55 text-slate-700 hover:bg-white/85 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20'
                      }`}
                    >
                      <span>{ext.label}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
