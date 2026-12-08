import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  ExternalLink,
  Languages,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import { searchApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  DesktopItem,
  TranslateEngine,
  TranslateProvider,
  TranslateResponse,
} from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { ActionPopover } from './ActionPopover';

export interface QuickTranslateWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const LEGACY_TRANSLATE_ENGINE_KEY = 'webdesk_translate_engine';

function isValidTranslateEngine(val: unknown): val is TranslateEngine {
  return val === 'google' || val === 'mymemory' || val === 'baidu' || val === 'deepl';
}

function isValidTranslateProvider(val: unknown): val is TranslateProvider {
  return val === 'auto' || isValidTranslateEngine(val);
}

const LANG_OPTIONS = [
  { code: 'auto', label: '自动' },
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
] as const;

const PROVIDERS: ReadonlyArray<{ id: TranslateProvider; label: string }> = [
  { id: 'auto', label: '智能' },
  { id: 'google', label: 'Google' },
  { id: 'deepl', label: 'DeepL' },
  { id: 'baidu', label: '百度' },
  { id: 'mymemory', label: 'MyMemory' },
];

const ENGINE_LABELS: Record<TranslateEngine, string> = {
  google: 'Google 翻译',
  deepl: 'DeepL',
  baidu: '百度翻译',
  mymemory: 'MyMemory',
};

function containsCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const QuickTranslateWidget: React.FC<QuickTranslateWidgetProps> = ({ item }) => {
  const storePreferredEngine = useDesktopStore(
    (s) => s.settings.searchBar.preferredTranslateEngine,
  );
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const configProvider: TranslateProvider | null = isValidTranslateProvider(item.config?.provider)
    ? item.config.provider
    : null;
  const configTargetLang =
    typeof item.config?.targetLang === 'string' && item.config.targetLang.trim()
      ? item.config.targetLang.trim()
      : 'auto';

  const preferredEngine: TranslateEngine = isValidTranslateEngine(storePreferredEngine)
    ? storePreferredEngine
    : 'google';

  const [sourceText, setSourceText] = useState('');
  const [fromLang, setFromLang] = useState('auto');
  const [toLang, setToLang] = useState<string>(configTargetLang);
  const [provider, setProvider] = useState<TranslateProvider>(() => {
    if (configProvider && configProvider !== 'auto') return configProvider;
    if (isValidTranslateEngine(storePreferredEngine)) return storePreferredEngine;
    return 'auto';
  });
  const [result, setResult] = useState<TranslateResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);

  // Migrate legacy localStorage['webdesk_translate_engine'] into synced SearchBarSettings once
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const legacy = window.localStorage.getItem(LEGACY_TRANSLATE_ENGINE_KEY);
      if (isValidTranslateEngine(legacy)) {
        if (!storePreferredEngine) {
          updateSettings({ searchBar: { preferredTranslateEngine: legacy } });
        }
        window.localStorage.removeItem(LEGACY_TRANSLATE_ENGINE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [storePreferredEngine, updateSettings]);

  // Sync when store preferredTranslateEngine or instance config changes
  useEffect(() => {
    if (configProvider && configProvider !== 'auto') {
      setProvider(configProvider);
    } else if (isValidTranslateEngine(storePreferredEngine)) {
      setProvider(storePreferredEngine);
    }
  }, [configProvider, storePreferredEngine]);

  useEffect(() => {
    setToLang(configTargetLang);
  }, [configTargetLang]);

  const handleSelectProvider = (next: TranslateProvider) => {
    setProvider(next);
    if (isValidTranslateEngine(next) && (!configProvider || configProvider === 'auto')) {
      updateSettings({ searchBar: { preferredTranslateEngine: next } });
    }
  };

  const resolveTargetLang = (text: string): string => {
    if (toLang !== 'auto') return toLang;
    if (fromLang === 'zh') return 'en';
    if (fromLang === 'en') return 'zh';
    return containsCjk(text) ? 'en' : 'zh';
  };

  const buildExternalUrlForEngine = (
    engine: 'google' | 'baidu' | 'deepl',
    rawText: string,
  ): string => {
    const trimmed = rawText.trim();
    const encoded = encodeURIComponent(trimmed);
    const target = resolveTargetLang(trimmed || 'hello');

    if (engine === 'baidu') {
      const candidate =
        (trimmed && sanitizeHttpUrl(result?.externalLinks?.baidu)) ||
        (trimmed
          ? `https://fanyi.baidu.com/#auto/${target === 'ja' ? 'jp' : target}/${encoded}`
          : 'https://fanyi.baidu.com/');
      return sanitizeHttpUrl(candidate);
    }
    if (engine === 'deepl') {
      const candidate =
        (trimmed && sanitizeHttpUrl(result?.externalLinks?.deepl)) ||
        (trimmed
          ? `https://www.deepl.com/translator#auto/${target}/${encoded}`
          : 'https://www.deepl.com/translator');
      return sanitizeHttpUrl(candidate);
    }
    const candidate =
      (trimmed && sanitizeHttpUrl(result?.externalLinks?.google)) ||
      (trimmed
        ? `https://translate.google.com/?sl=auto&tl=${target === 'zh' ? 'zh-CN' : target}&text=${encoded}`
        : 'https://translate.google.com/');
    return sanitizeHttpUrl(candidate);
  };

  const buildSafeExternalLinks = (rawText: string) => {
    const engines: Array<{ id: 'google' | 'baidu' | 'deepl'; label: string }> = [
      { id: 'google', label: 'Google' },
      { id: 'baidu', label: '百度翻译' },
      { id: 'deepl', label: 'DeepL' },
    ];
    const activePref = isValidTranslateEngine(provider) ? provider : preferredEngine;
    return engines
      .map((item) => ({
        ...item,
        safeUrl: buildExternalUrlForEngine(item.id, rawText),
      }))
      .filter((item) => Boolean(item.safeUrl))
      .sort((a, b) => {
        if (a.id === activePref) return -1;
        if (b.id === activePref) return 1;
        return 0;
      });
  };

  const openExternalEngine = (engine: 'google' | 'baidu' | 'deepl') => {
    const safeUrl = buildExternalUrlForEngine(engine, sourceText);
    if (!safeUrl || typeof window === 'undefined') return;
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  };

  const handleTranslate = async () => {
    const trimmed = sourceText.trim();
    if (!trimmed) return;
    setLoading(true);
    setErrorMsg(null);
    const target = resolveTargetLang(trimmed);
    // Backend inline proxy natively handles 'auto' | 'google' | 'mymemory' (and returns externalLinks for baidu/deepl)
    const proxyProvider: TranslateProvider =
      provider === 'baidu' || provider === 'deepl' ? 'auto' : provider;
    try {
      const res = await searchApi.translate({
        text: trimmed,
        from: fromLang,
        to: target,
        provider: proxyProvider,
      });
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '内联翻译请求失败，可一键打开下方外部精翻');
    } finally {
      setLoading(false);
    }
  };

  const handleSwap = () => {
    if (fromLang === 'auto' && toLang === 'auto') {
      if (result?.detectedLang && result?.targetLang) {
        setFromLang(result.targetLang);
        setToLang(result.detectedLang);
      } else {
        setFromLang('en');
        setToLang('zh');
      }
    } else {
      const prevFrom = fromLang === 'auto' ? (result?.detectedLang ?? 'zh') : fromLang;
      const prevTo = toLang === 'auto' ? (result?.targetLang ?? 'en') : toLang;
      setFromLang(prevTo);
      setToLang(prevFrom);
    }
    if (result?.translatedText) {
      setSourceText(result.translatedText);
      setResult(null);
    }
  };

  const handleCopy = async () => {
    const text = result?.translatedText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard errors
    }
  };

  const externalJumpEngine: 'baidu' | 'deepl' | null =
    provider === 'baidu' || provider === 'deepl'
      ? provider
      : preferredEngine === 'baidu' || preferredEngine === 'deepl'
        ? preferredEngine
        : null;

  const renderPopover = () => {
    const externalLinks = buildSafeExternalLinks(sourceText);
    return (
      <ActionPopover
        open={popoverOpen}
        onClose={() => setPopoverOpen(false)}
        anchorEl={cardRef.current}
        width={520}
        maxHeight={500}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Languages className="w-4 h-4 text-cyan-400" />
            <span>快捷翻译</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200 border border-cyan-400/25 font-normal">
              首选：{ENGINE_LABELS[preferredEngine]}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPopoverOpen(false)}
            className="mac-traffic-close"
            aria-label="关闭翻译浮层"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto mac-scrollbar">
          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <select
                value={fromLang}
                onChange={(e) => setFromLang(e.target.value)}
                className="bg-white/10 border border-white/15 rounded-lg px-2 py-1 text-xs text-white focus:outline-none"
              >
                {LANG_OPTIONS.map((l) => (
                  <option key={l.code} value={l.code} className="bg-slate-900">
                    {l.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleSwap}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition cursor-pointer"
                title="互换语言"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
              </button>
              <select
                value={toLang}
                onChange={(e) => setToLang(e.target.value)}
                className="bg-white/10 border border-white/15 rounded-lg px-2 py-1 text-xs text-white focus:outline-none"
              >
                {LANG_OPTIONS.map((l) => (
                  <option key={l.code} value={l.code} className="bg-slate-900">
                    {l.code === 'auto' ? '中↔英自动' : l.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-0.5 bg-white/8 rounded-lg p-0.5">
              {PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectProvider(p.id)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition cursor-pointer ${
                    provider === p.id
                      ? 'bg-cyan-500 text-white font-medium'
                      : 'text-white/65 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <textarea
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                e.preventDefault();
                void handleTranslate();
              }
            }}
            rows={3}
            placeholder="输入要翻译的文本（Enter 内联秒译，Shift+Enter 换行）..."
            className="w-full resize-none bg-white/10 border border-white/15 rounded-xl p-2.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-400"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/65">
              {externalLinks.map((ext) => (
                <a
                  key={ext.id}
                  href={ext.safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border transition ${
                    ext.id === (isValidTranslateEngine(provider) ? provider : preferredEngine)
                      ? 'bg-cyan-500/20 border-cyan-400/35 text-cyan-200 font-medium hover:bg-cyan-500/30'
                      : 'bg-white/5 border-white/10 hover:text-cyan-300 hover:border-cyan-400/25'
                  }`}
                >
                  {ext.label} <ExternalLink className="w-2.5 h-2.5" />
                </a>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {externalJumpEngine && sourceText.trim() && (
                <button
                  type="button"
                  onClick={() => openExternalEngine(externalJumpEngine)}
                  className="px-2.5 py-1.5 rounded-lg bg-white/12 hover:bg-white/22 text-xs text-cyan-200 flex items-center gap-1 transition cursor-pointer"
                  title={`在新标签页打开 ${ENGINE_LABELS[externalJumpEngine]}`}
                >
                  <span>{externalJumpEngine === 'baidu' ? '百度精翻' : 'DeepL 精翻'}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleTranslate()}
                disabled={loading || !sourceText.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                内联翻译
              </button>
            </div>
          </div>

          {(result || errorMsg) && (
            <div className="rounded-xl bg-white/8 border border-white/12 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-white/60">
                <span>
                  {errorMsg
                    ? '提示'
                    : `${result?.provider ?? provider} · ${result?.detectedLang ?? ''} → ${result?.targetLang ?? ''}`}
                </span>
                {result?.translatedText && (
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="flex items-center gap-1 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copied ? '已复制' : '复制'}
                  </button>
                )}
              </div>
              <div className="text-xs leading-relaxed text-white/95 whitespace-pre-wrap break-words max-h-36 overflow-y-auto mac-scrollbar">
                {errorMsg ?? result?.translatedText}
              </div>
            </div>
          )}
        </div>
      </ActionPopover>
    );
  };

  // 1x1: Compact translate launcher -> ActionPopover
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-cyan-500/80 to-blue-700/85 text-white hover:brightness-110 transition cursor-pointer p-1"
          title={`快捷翻译 · 首选 ${ENGINE_LABELS[preferredEngine]}`}
        >
          <Languages className="w-6 h-6 drop-shadow-sm" />
          <span className="text-[10px] font-medium">中↔英</span>
        </div>
        {renderPopover()}
      </>
    );
  }

  // 2x1: Compact single-line quick translator
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col justify-between bg-slate-900/60 text-white px-2.5 py-2 select-none"
        >
          <div className="flex items-center justify-between">
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
              className="flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>快捷翻译</span>
            </button>
            <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
              {externalJumpEngine && sourceText.trim() && (
                <button
                  type="button"
                  onClick={() => openExternalEngine(externalJumpEngine)}
                  className="text-[9px] text-cyan-300 hover:text-cyan-200 flex items-center gap-0.5 cursor-pointer"
                  title={`跳转 ${ENGINE_LABELS[externalJumpEngine]}`}
                >
                  <span>{externalJumpEngine === 'baidu' ? '百度' : 'DeepL'}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </button>
              )}
              <button
                type="button"
                onClick={handleSwap}
                className="text-[10px] text-white/70 hover:text-white flex items-center gap-0.5 cursor-pointer"
                title="互换方向"
              >
                <span>{fromLang === 'auto' ? '自动' : fromLang.toUpperCase()}</span>
                <ArrowLeftRight className="w-2.5 h-2.5" />
                <span>{toLang === 'auto' ? '中/英' : toLang.toUpperCase()}</span>
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleTranslate();
            }}
            onPointerDown={stopPointer}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              placeholder={result?.translatedText ? result.translatedText : '输入文本回车翻译...'}
              className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-md px-2 py-0.5 text-[11px] text-white placeholder:text-white/50 focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={loading}
              className="p-1 rounded-md bg-cyan-500 hover:bg-cyan-400 text-white transition cursor-pointer shrink-0"
              aria-label="翻译"
            >
              {loading ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Send className="w-3 h-3" />
              )}
            </button>
          </form>

          {result?.translatedText && (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => void handleCopy()}
              className="text-left text-[10px] text-cyan-200 truncate hover:underline cursor-pointer"
              title={`点击复制：${result.translatedText}`}
            >
              {copied ? '已复制译文' : result.translatedText}
            </button>
          )}
        </div>
        {renderPopover()}
      </>
    );
  }

  // 1x2: Compact vertical translator
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col justify-between bg-slate-900/60 text-white p-2 select-none gap-1"
        >
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            className="flex items-center justify-center gap-1 text-[10px] font-semibold text-cyan-300 cursor-pointer"
          >
            <Languages className="w-3.5 h-3.5" />
            <span>翻译</span>
          </button>

          <textarea
            value={sourceText}
            onPointerDown={stopPointer}
            onChange={(e) => setSourceText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleTranslate();
              }
            }}
            placeholder="输入..."
            className="flex-1 w-full resize-none bg-white/10 rounded-md p-1.5 text-[10px] text-white placeholder:text-white/45 focus:outline-none desktop-scrollbar"
          />

          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => void handleTranslate()}
            disabled={loading || !sourceText.trim()}
            className="py-1 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-[10px] font-medium cursor-pointer"
          >
            {loading ? '...' : '翻译'}
          </button>

          {result?.translatedText && (
            <div
              onPointerDown={stopPointer}
              onClick={() => void handleCopy()}
              className="text-[10px] text-cyan-200 bg-white/8 rounded p-1 line-clamp-2 cursor-pointer"
              title={result.translatedText}
            >
              {copied ? '已复制' : result.translatedText}
            </div>
          )}
        </div>
        {renderPopover()}
      </>
    );
  }

  // 4x2: Wide side-by-side translator
  if (item.size === '4x2') {
    const extLinks = buildSafeExternalLinks(sourceText);
    return (
      <div
        ref={cardRef}
        className="w-full h-full flex flex-col bg-slate-900/62 text-white p-2.5 select-none gap-2"
      >
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <Languages className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-xs font-semibold">快捷翻译</span>
          </div>

          <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
            <select
              value={fromLang}
              onChange={(e) => setFromLang(e.target.value)}
              className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-white focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.code} value={l.code} className="bg-slate-900">
                  {l.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleSwap}
              className="p-1 rounded-md bg-white/10 hover:bg-white/20 cursor-pointer"
              title="互换语言"
            >
              <ArrowLeftRight className="w-3 h-3" />
            </button>
            <select
              value={toLang}
              onChange={(e) => setToLang(e.target.value)}
              className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-white focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.code} value={l.code} className="bg-slate-900">
                  {l.code === 'auto' ? '中↔英' : l.label}
                </option>
              ))}
            </select>
            <select
              value={provider}
              onChange={(e) => handleSelectProvider(e.target.value as TranslateProvider)}
              className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-cyan-200 focus:outline-none"
              title="首选翻译引擎"
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id} className="bg-slate-900">
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-2 gap-2" onPointerDown={stopPointer}>
          <div className="relative flex flex-col bg-white/8 border border-white/12 rounded-xl p-2">
            <textarea
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleTranslate();
                }
              }}
              placeholder="输入文本，回车翻译..."
              className="flex-1 w-full resize-none bg-transparent text-[11px] leading-relaxed text-white placeholder:text-white/45 focus:outline-none mac-scrollbar"
            />
            <div className="flex items-center justify-between gap-1 pt-1">
              <div className="flex items-center gap-1.5 text-[10px] text-white/55">
                {extLinks.map((ext) => (
                  <a
                    key={ext.id}
                    href={ext.safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-cyan-300 inline-flex items-center gap-0.5"
                  >
                    {ext.id === 'baidu' ? '百度' : ext.label}
                    <ExternalLink className="w-2 h-2" />
                  </a>
                ))}
              </div>
              <div className="flex items-center gap-1">
                {sourceText && (
                  <button
                    type="button"
                    onClick={() => {
                      setSourceText('');
                      setResult(null);
                      setErrorMsg(null);
                    }}
                    className="text-[10px] text-white/50 hover:text-white px-1 cursor-pointer"
                  >
                    清空
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleTranslate()}
                  disabled={loading || !sourceText.trim()}
                  className="px-2 py-0.5 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-[10px] font-medium flex items-center gap-1 cursor-pointer"
                >
                  {loading && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                  翻译
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between bg-black/20 border border-white/10 rounded-xl p-2 min-h-0">
            <div className="flex-1 overflow-y-auto mac-scrollbar text-[11px] leading-relaxed text-cyan-100 whitespace-pre-wrap break-words">
              {errorMsg ? (
                <span className="text-rose-300">{errorMsg}</span>
              ) : result?.translatedText ? (
                result.translatedText
              ) : (
                <span className="text-white/40">译文将显示在这里</span>
              )}
            </div>
            <div className="flex items-center justify-between pt-1 text-[10px] text-white/55">
              <span>{result ? `${result.provider}` : ''}</span>
              {result?.translatedText && (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? '已复制' : '复制'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2x2: Standard full quick translator card
  return (
    <div
      ref={cardRef}
      className="w-full h-full flex flex-col bg-slate-900/62 text-white p-2.5 select-none gap-1.5"
    >
      <div className="flex items-center justify-between gap-1 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <Languages className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="text-[11px] font-semibold truncate">翻译</span>
        </div>

        <div className="flex items-center gap-1 shrink-0" onPointerDown={stopPointer}>
          <button
            type="button"
            onClick={handleSwap}
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] cursor-pointer"
            title="互换语言"
          >
            <span>{fromLang === 'auto' ? '自' : fromLang.toUpperCase()}</span>
            <ArrowLeftRight className="w-2.5 h-2.5" />
            <span>{toLang === 'auto' ? '中/英' : toLang.toUpperCase()}</span>
          </button>
          <select
            value={provider}
            onChange={(e) => handleSelectProvider(e.target.value as TranslateProvider)}
            className="bg-white/10 rounded px-1 py-0.5 text-[10px] text-cyan-200 focus:outline-none max-w-[68px]"
            title="首选翻译引擎"
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id} className="bg-slate-900">
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 flex flex-col gap-1" onPointerDown={stopPointer}>
        <textarea
          value={sourceText}
          onChange={(e) => setSourceText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleTranslate();
            }
          }}
          placeholder="输入中文或英文，回车翻译..."
          className="w-full h-[46%] resize-none bg-white/10 border border-white/12 rounded-lg p-1.5 text-[11px] leading-snug text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-400/80 mac-scrollbar"
        />

        <div className="flex-1 min-h-0 bg-black/22 border border-white/10 rounded-lg p-1.5 flex flex-col justify-between">
          <div className="flex-1 overflow-y-auto mac-scrollbar text-[11px] leading-snug text-cyan-100 break-words">
            {loading ? (
              <span className="inline-flex items-center gap-1 text-white/60">
                <Loader2 className="w-3 h-3 animate-spin" /> 翻译中...
              </span>
            ) : errorMsg ? (
              <span className="text-rose-300 text-[10px]">{errorMsg}</span>
            ) : result?.translatedText ? (
              result.translatedText
            ) : (
              <span className="text-white/40 text-[10px]">等待翻译结果...</span>
            )}
          </div>
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <div className="flex items-center gap-1.5 text-[9px] text-white/55">
              {(['baidu', 'deepl', 'google'] as const).map((eng) => (
                <button
                  key={eng}
                  type="button"
                  onClick={() => openExternalEngine(eng)}
                  className={`hover:text-cyan-300 cursor-pointer ${
                    (isValidTranslateEngine(provider) ? provider : preferredEngine) === eng
                      ? 'text-cyan-300 font-medium'
                      : ''
                  }`}
                  title={`用 ${ENGINE_LABELS[eng]} 打开`}
                >
                  {eng === 'baidu' ? '百度↗' : eng === 'deepl' ? 'DeepL↗' : 'Google↗'}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              {result?.translatedText && (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="p-0.5 rounded hover:bg-white/15 text-cyan-300 cursor-pointer"
                  title="复制译文"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleTranslate()}
                disabled={loading || !sourceText.trim()}
                className="px-1.5 py-0.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 text-[10px] font-medium cursor-pointer"
              >
                译
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default QuickTranslateWidget;
