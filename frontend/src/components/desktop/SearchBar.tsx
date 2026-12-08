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
} from 'lucide-react';
import { searchApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SearchEngine, TranslateProvider, TranslateResponse } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText, openUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { toast } from './ToastContainer';

const TRANSLATE_ENGINE_STORAGE_KEY = 'webdesk_translate_engine';
type PreferredTranslateEngine = 'google' | 'mymemory' | 'baidu' | 'deepl';

function readPreferredTranslateEngine(): PreferredTranslateEngine {
  if (typeof window === 'undefined') return 'google';
  try {
    const saved = window.localStorage.getItem(TRANSLATE_ENGINE_STORAGE_KEY);
    if (saved === 'google' || saved === 'mymemory' || saved === 'baidu' || saved === 'deepl') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'google';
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

export const SearchBar: React.FC = () => {
  const searchBar = useDesktopStore((s) => s.settings.searchBar);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.searchOpenInNewTab);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const activeEngineId = useDesktopStore((s) => s.activeEngineId);
  const searchHistory = useDesktopStore((s) => s.searchHistory);

  const setActiveEngine = useDesktopStore((s) => s.setActiveEngine);
  const addSearchHistory = useDesktopStore((s) => s.addSearchHistory);
  const removeSearchHistoryItem = useDesktopStore((s) => s.removeSearchHistoryItem);
  const clearSearchHistory = useDesktopStore((s) => s.clearSearchHistory);
  const openModal = useModalStore((s) => s.openModal);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestReqSeq = useRef(0);

  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);

  // Inline quick translate state
  const [translateOpen, setTranslateOpen] = useState(false);
  const [preferredTranslateEngine, setPreferredTranslateEngine] =
    useState<PreferredTranslateEngine>(() => readPreferredTranslateEngine());
  const [translateTarget, setTranslateTarget] = useState<'auto' | 'en' | 'zh' | 'ja'>('auto');
  const [translateLoading, setTranslateLoading] = useState(false);
  const [translateResult, setTranslateResult] = useState<TranslateResponse | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [copiedTranslate, setCopiedTranslate] = useState(false);

  useEffect(() => {
    const syncTranslateEngine = () => {
      setPreferredTranslateEngine(readPreferredTranslateEngine());
    };
    window.addEventListener('webdesk:translate-engine-change', syncTranslateEngine);
    window.addEventListener('storage', syncTranslateEngine);
    return () => {
      window.removeEventListener('webdesk:translate-engine-change', syncTranslateEngine);
      window.removeEventListener('storage', syncTranslateEngine);
    };
  }, []);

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

  // Close engine switcher, translate panel, or search dropdown on Escape regardless of focused element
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
      inputRef.current?.focus();
    };
    window.addEventListener('webdesk:focus-search', onFocusSearch);
    window.addEventListener('webdesk:open-translate', onOpenTranslate);
    return () => {
      window.removeEventListener('webdesk:focus-search', onFocusSearch);
      window.removeEventListener('webdesk:open-translate', onOpenTranslate);
    };
  }, []);

  // Debounced autocomplete suggestions
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !searchBar.showSuggestions || translateOpen) {
      setSuggestions([]);
      setActiveIndex(-1);
      return;
    }

    const reqId = ++suggestReqSeq.current;
    const timer = window.setTimeout(() => {
      searchApi
        .suggest(trimmed, activeEngine?.id || 'baidu')
        .then((res) => {
          if (suggestReqSeq.current !== reqId) return;
          setSuggestions((res.suggestions || []).slice(0, 8));
          setActiveIndex(-1);
        })
        .catch(() => {
          if (suggestReqSeq.current !== reqId) return;
          setSuggestions([]);
        });
    }, 180);

    return () => window.clearTimeout(timer);
  }, [query, activeEngine?.id, searchBar.showSuggestions, translateOpen]);

  const executeSearch = useCallback(
    (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed || !activeEngine) return;
      addSearchHistory(trimmed);
      const url = buildSearchUrl(activeEngine, trimmed);
      openUrl(url, openInNewTab);
      if (searchBar.autoClearInput) {
        setQuery('');
      }
      setSuggestions([]);
      setActiveIndex(-1);
      setIsFocused(false);
    },
    [activeEngine, addSearchHistory, openInNewTab, searchBar.autoClearInput],
  );

  const runTranslate = useCallback(
    async (textToTranslate: string, targetLang: 'auto' | 'en' | 'zh' | 'ja' = translateTarget) => {
      const trimmed = textToTranslate.trim();
      if (!trimmed) {
        setTranslateResult(null);
        setTranslateError(null);
        return;
      }

      const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
      const to = targetLang === 'auto' ? (hasCjk ? 'en' : 'zh') : targetLang;
      const proxyProvider: Extract<TranslateProvider, 'auto' | 'google' | 'mymemory'> =
        preferredTranslateEngine === 'mymemory'
          ? 'mymemory'
          : preferredTranslateEngine === 'google'
            ? 'google'
            : 'auto';

      setTranslateLoading(true);
      setTranslateError(null);
      try {
        const res = await searchApi.translate({
          text: trimmed,
          from: 'auto',
          to,
          provider: proxyProvider,
        });
        setTranslateResult(res);
      } catch (err) {
        setTranslateError(err instanceof Error ? err.message : '翻译请求失败，可使用下方外部翻译');
        const encoded = encodeURIComponent(trimmed);
        setTranslateResult({
          text: trimmed,
          translatedText: '',
          detectedLang: 'auto',
          targetLang: to,
          provider: 'external',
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

  const handleCycleEngine = useCallback(() => {
    if (enabledEngines.length <= 1 || !activeEngine) return;
    const idx = enabledEngines.findIndex((e) => e.id === activeEngine.id);
    const next = enabledEngines[(idx + 1) % enabledEngines.length];
    setActiveEngine(next.id);
    toast.info(`已切换搜索引擎：${next.name}`, 1500);
  }, [enabledEngines, activeEngine, setActiveEngine]);

  const dropdownItems = useMemo(() => {
    if (translateOpen || engineMenuOpen || !isFocused) return [] as string[];
    const trimmed = query.trim();
    if (trimmed && searchBar.showSuggestions && suggestions.length > 0) {
      return suggestions;
    }
    if (!trimmed && searchBar.showHistory && searchHistory.length > 0) {
      return searchHistory.slice(0, 8);
    }
    return [] as string[];
  }, [
    translateOpen,
    engineMenuOpen,
    isFocused,
    query,
    searchBar.showSuggestions,
    searchBar.showHistory,
    suggestions,
    searchHistory,
  ]);

  const showingHistory =
    isFocused &&
    !translateOpen &&
    !engineMenuOpen &&
    !query.trim() &&
    searchBar.showHistory &&
    searchHistory.length > 0;

  const showingSuggestions =
    isFocused &&
    !translateOpen &&
    !engineMenuOpen &&
    Boolean(query.trim()) &&
    searchBar.showSuggestions &&
    suggestions.length > 0;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      handleCycleEngine();
      return;
    }

    if (e.key === 'Escape') {
      setIsFocused(false);
      setEngineMenuOpen(false);
      setTranslateOpen(false);
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown' && dropdownItems.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % dropdownItems.length);
      return;
    }

    if (e.key === 'ArrowUp' && dropdownItems.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? dropdownItems.length - 1 : prev - 1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (translateOpen) {
        void runTranslate(query);
        return;
      }
      if (activeIndex >= 0 && activeIndex < dropdownItems.length) {
        const picked = dropdownItems[activeIndex];
        setQuery(picked);
        executeSearch(picked);
      } else {
        executeSearch(query);
      }
    }
  };

  if (!searchBar.visible) return null;

  const isDark =
    theme === 'dark' ||
    (theme === 'auto' &&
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

  return (
    <div ref={containerRef} className="relative z-30 mx-auto mt-5 w-[92vw] max-w-[600px]">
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
          title={`当前引擎：${activeEngine?.name ?? '百度'}（点击切换，输入框内按 Tab 快速轮换）`}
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
              ? '输入要翻译的中文或英文，按 Enter 翻译...'
              : searchBar.placeholder || '请输入搜索内容'
          }
          className={`h-full min-w-0 flex-1 bg-transparent px-3.5 text-[15px] outline-none placeholder:text-[14px] ${
            isDark
              ? 'text-zinc-100 placeholder:text-zinc-400'
              : 'text-[#030303] placeholder:text-slate-500/80'
          }`}
          autoComplete="off"
          spellCheck={false}
        />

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
            className={`mr-1 flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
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
            className={`mr-1 flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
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
            } else {
              executeSearch(query);
            }
          }}
          title={translateOpen ? '开始翻译' : '搜索'}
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
              切换搜索引擎（输入框按 Tab 可快速轮换）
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

      {/* Live Autocomplete Suggestions Dropdown */}
      {showingSuggestions && (
        <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full overflow-hidden rounded-[20px] py-2">
          {suggestions.map((text, idx) => (
            <button
              key={`${text}-${idx}`}
              type="button"
              data-active={activeIndex === idx ? 'true' : 'false'}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => {
                setQuery(text);
                executeSearch(text);
              }}
              className="search-suggest-item flex w-full items-center gap-2.5 py-2.5 pr-4 text-left text-[14px] text-slate-800 dark:text-zinc-100"
            >
              <Search className="h-3.5 w-3.5 shrink-0 opacity-50" />
              <span className="truncate">{text}</span>
            </button>
          ))}
        </div>
      )}

      {/* Search History Dropdown */}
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
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Languages className="h-4 w-4 text-[#1890ff]" />
              <span>快捷翻译</span>
            </div>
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
                    if (query.trim()) void runTranslate(query, opt.id);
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
              <button
                type="button"
                onClick={() => void runTranslate(query)}
                disabled={!query.trim() || translateLoading}
                className="ml-1 flex items-center gap-1 rounded-full bg-[#1890ff] px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#1677ff] disabled:opacity-50"
              >
                {translateLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ArrowRightLeft className="h-3 w-3" />
                )}
                <span>翻译</span>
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
              <p className="text-xs text-amber-700 dark:text-amber-300">{translateError}</p>
            ) : (
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                在上方搜索框输入任意词语或句子，按 Enter 立即翻译。
              </p>
            )}
          </div>

          {query.trim() && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 dark:text-zinc-400">在外部翻译器中查看：</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      id: 'google' as const,
                      label: 'Google 翻译',
                      url:
                        sanitizeHttpUrl(translateResult?.externalLinks?.google) ||
                        `https://translate.google.com/?sl=auto&tl=en&text=${encodeURIComponent(query.trim())}`,
                    },
                    {
                      id: 'baidu' as const,
                      label: '百度翻译',
                      url:
                        sanitizeHttpUrl(translateResult?.externalLinks?.baidu) ||
                        `https://fanyi.baidu.com/#auto/en/${encodeURIComponent(query.trim())}`,
                    },
                    {
                      id: 'deepl' as const,
                      label: 'DeepL',
                      url:
                        sanitizeHttpUrl(translateResult?.externalLinks?.deepl) ||
                        `https://www.deepl.com/translator#auto/en/${encodeURIComponent(query.trim())}`,
                    },
                  ]
                    .sort((a, b) => {
                      if (a.id === preferredTranslateEngine) return -1;
                      if (b.id === preferredTranslateEngine) return 1;
                      return 0;
                    })
                ).map((ext) => {
                  const safeUrl = sanitizeHttpUrl(ext.url);
                  if (!safeUrl) return null;
                  const isPreferred = ext.id === preferredTranslateEngine;
                  return (
                    <button
                      key={ext.id}
                      type="button"
                      onClick={() => openUrl(safeUrl, true)}
                      className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        isPreferred
                          ? 'bg-[#1890ff]/18 text-[#1890ff] ring-1 ring-[#1890ff]/40 hover:bg-[#1890ff] hover:text-white dark:bg-[#1890ff]/25 dark:text-sky-200'
                          : 'bg-white/55 text-slate-700 hover:bg-[#1890ff] hover:text-white dark:bg-white/10 dark:text-zinc-200'
                      }`}
                    >
                      <span>{ext.label}</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </button>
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
