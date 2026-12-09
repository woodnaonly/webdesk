import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Maximize2, Quote, RefreshCw, X } from 'lucide-react';
import { widgetsApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, QuoteResponse } from '@/types';
import { ActionPopover } from './ActionPopover';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';

export interface QuotesWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const OFFLINE_QUOTES_POOL: readonly QuoteResponse[] = [
  { text: '行到水穷处，坐看云起时。', from: '终南别业', author: '王维' },
  { text: '莫听穿林打叶声，何妨吟啸且徐行。', from: '定风波', author: '苏轼' },
  { text: '万物皆有裂痕，那是光照进来的地方。', from: 'Anthem', author: 'Leonard Cohen' },
  { text: '流水不争先，争的是滔滔不绝。', from: '道德经感悟', author: '老子' },
  { text: '山高路远，看世界，也找自己。', from: '人间词话随笔', author: '佚名' },
  { text: '知不足而奋进，望远山而前行。', from: '人民日报寄语', author: null },
];

const QUOTE_CATEGORIES: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: '综合' },
  { id: 'i', label: '诗词' },
  { id: 'd', label: '文学' },
  { id: 'k', label: '哲学' },
  { id: 'a', label: '影视' },
  { id: 'j', label: '音乐' },
];

const QUOTE_MEM_CACHE = new Map<string, QuoteResponse>();

function pickFallbackQuote(): QuoteResponse {
  const idx = Math.floor(Math.random() * OFFLINE_QUOTES_POOL.length);
  return OFFLINE_QUOTES_POOL[idx] ?? OFFLINE_QUOTES_POOL[0];
}

function formatQuoteSource(quote: QuoteResponse): string {
  const author = quote.author?.trim();
  const from = quote.from?.trim();
  if (author && from && author !== from) {
    return `${author}《${from}》`;
  }
  if (from) return `《${from}》`;
  if (author) return author;
  return '';
}

export const QuotesWidget: React.FC<QuotesWidgetProps> = ({ item }) => {
  const isPageVisible = usePageVisibility();
  const updateItem = useDesktopStore((s) => s.updateItem);

  const configCategory =
    typeof item.config?.category === 'string' ? item.config.category.trim() : '';
  const [selectedCategory, setSelectedCategory] = useState(configCategory);
  useEffect(() => {
    setSelectedCategory(configCategory);
  }, [configCategory]);

  const category = selectedCategory;
  const showAuthor = item.config?.showAuthor !== false;
  const autoRefreshMinutes =
    typeof item.config?.autoRefreshMinutes === 'number' &&
    Number.isFinite(item.config.autoRefreshMinutes)
      ? Math.max(0, Math.min(240, Math.round(item.config.autoRefreshMinutes)))
      : 30;

  const cacheKey = `${item.id}:${category}`;

  const [quote, setQuote] = useState<QuoteResponse>(
    () => QUOTE_MEM_CACHE.get(cacheKey) ?? OFFLINE_QUOTES_POOL[0],
  );
  const [loading, setLoading] = useState(false);
  const [animating, setAnimating] = useState(false);
  const { copied, copy: copyToClipboard } = useCopyToClipboard(1600);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const reqSeqRef = useRef(0);

  const fetchNextQuote = useCallback(
    async (forceRefresh: boolean, categoryOverride?: string) => {
      const activeCat = categoryOverride !== undefined ? categoryOverride : category;
      const targetCacheKey = `${item.id}:${activeCat}`;
      const cached = QUOTE_MEM_CACHE.get(targetCacheKey);
      if (!forceRefresh && cached) {
        setQuote(cached);
        return;
      }

      const seq = ++reqSeqRef.current;
      setLoading(true);
      if (forceRefresh) {
        setAnimating(true);
      }

      try {
        const res = await widgetsApi.quote(activeCat || undefined, forceRefresh);
        if (seq !== reqSeqRef.current) return;
        if (res?.text?.trim()) {
          QUOTE_MEM_CACHE.set(targetCacheKey, res);
          setQuote(res);
        }
      } catch {
        if (seq !== reqSeqRef.current) return;
        const fallback = pickFallbackQuote();
        QUOTE_MEM_CACHE.set(targetCacheKey, fallback);
        setQuote(fallback);
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          window.setTimeout(() => setAnimating(false), 180);
        }
      }
    },
    [item.id, category],
  );

  const handleSelectCategory = (nextCat: string) => {
    setSelectedCategory(nextCat);
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        category: nextCat,
      },
    });
    void fetchNextQuote(true, nextCat);
  };

  useEffect(() => {
    void fetchNextQuote(false);
  }, [fetchNextQuote]);

  // Listen to ContextMenu '刷新组件数据' event
  useEffect(() => {
    const onRefreshWidget = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; widgetType?: string }>).detail;
      if (detail?.id !== item.id) return;
      void fetchNextQuote(true);
    };
    window.addEventListener('webdesk:refresh-widget', onRefreshWidget);
    return () => window.removeEventListener('webdesk:refresh-widget', onRefreshWidget);
  }, [item.id, fetchNextQuote]);

  // Low-power auto-rotation when tab is visible
  useEffect(() => {
    if (!isPageVisible || autoRefreshMinutes <= 0) return;
    const intervalId = window.setInterval(() => {
      void fetchNextQuote(true);
    }, autoRefreshMinutes * 60_000);
    return () => window.clearInterval(intervalId);
  }, [isPageVisible, autoRefreshMinutes, fetchNextQuote]);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const sourceLine = formatQuoteSource(quote);
    const fullText = sourceLine ? `${quote.text} —— ${sourceLine}` : quote.text;
    const ok = await copyToClipboard(fullText);
    if (ok) {
      toast.success('已复制语录到剪贴板');
    }
  };

  const handleSwitchNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    void fetchNextQuote(true);
  };

  const sourceText = showAuthor ? formatQuoteSource(quote) : '';

  const renderPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={400}
      maxHeight={340}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Quote className="w-4 h-4 text-violet-400" />
          <span>每日一言</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] text-white/85 transition cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          <button
            type="button"
            onClick={handleSwitchNext}
            disabled={loading}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/25 hover:bg-violet-500/40 text-[11px] text-violet-200 transition cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>换一条</span>
          </button>
          <button
            type="button"
            onClick={() => setPopoverOpen(false)}
            className="mac-traffic-close ml-1"
            aria-label="关闭一言"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <div className="px-4 py-2 border-b border-white/10 bg-black/15 flex flex-wrap items-center gap-1.5">
        {QUOTE_CATEGORIES.map((cat) => (
          <button
            key={cat.id || 'all'}
            type="button"
            onClick={() => handleSelectCategory(cat.id)}
            className={`px-2 py-0.5 rounded-full text-[11px] transition cursor-pointer ${
              category === cat.id
                ? 'bg-violet-500 text-white font-medium shadow-xs'
                : 'bg-white/8 text-white/70 hover:bg-white/16 hover:text-white'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      <div className="p-6 flex flex-col justify-center gap-4 bg-gradient-to-br from-indigo-950/60 via-slate-900/70 to-purple-950/60">
        <p
          className={`text-base leading-relaxed text-white/95 tracking-wide transition-all duration-200 ${
            animating ? 'opacity-40 translate-y-0.5' : 'opacity-100 translate-y-0'
          }`}
        >
          「{quote.text}」
        </p>
        {sourceText && <div className="text-xs text-violet-200/80 text-right">—— {sourceText}</div>}
      </div>
    </ActionPopover>
  );

  // 1x1: Compact Quote Launcher
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-indigo-500/80 via-purple-600/78 to-slate-900/85 text-white p-1.5 select-none hover:brightness-110 transition cursor-pointer"
          title={`${quote.text}（点击展开）`}
        >
          <Quote className="w-5 h-5 text-violet-200 drop-shadow-sm" />
          <span className="text-[10px] font-medium">每日一言</span>
        </div>
        {renderPopover()}
      </>
    );
  }

  // 2x1 / 1x2 / 2x2 / 4x2: Literary Frosted Quote Card with Hover Copy & Next Animation
  const isWide = item.size === '4x2';
  const isCompactStrip = item.size === '2x1';
  const isVertical = item.size === '1x2';

  return (
    <>
      <div
        ref={cardRef}
        role={isCompactStrip || isVertical ? 'button' : undefined}
        tabIndex={isCompactStrip || isVertical ? 0 : undefined}
        onClick={() => {
          if (isCompactStrip || isVertical) {
            setPopoverOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (isCompactStrip || isVertical) {
            handleRoleButtonKeyDown(e, () => setPopoverOpen(true));
          }
        }}
        className={`group relative w-full h-full flex flex-col justify-between ${
          isWide ? 'px-5 py-4' : isCompactStrip ? 'px-3 py-2' : 'p-3'
        } bg-gradient-to-br from-slate-900/68 via-indigo-950/62 to-purple-950/68 text-white select-none overflow-hidden ${
          isCompactStrip || isVertical ? 'cursor-pointer' : ''
        }`}
      >
        {/* Subtle Decorative Watermark Quote */}
        <Quote className="w-14 h-14 text-white/[0.05] absolute -top-2 -left-1 pointer-events-none" />

        {/* Hover Quick Actions (Copy + Switch Next) */}
        <div
          className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-10"
          onPointerDown={stopPointer}
        >
          <button
            type="button"
            onClick={handleCopy}
            className="p-1 rounded-md bg-black/35 hover:bg-black/55 text-white/85 hover:text-white backdrop-blur-md transition cursor-pointer"
            title="复制此句"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={handleSwitchNext}
            disabled={loading}
            className="p-1 rounded-md bg-black/35 hover:bg-black/55 text-white/85 hover:text-white backdrop-blur-md transition cursor-pointer"
            title="换一条"
            aria-label="换一条语录"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {!isCompactStrip && !isVertical && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPopoverOpen(true);
              }}
              className="p-1 rounded-md bg-black/35 hover:bg-black/55 text-white/85 hover:text-white backdrop-blur-md transition cursor-pointer"
              title="展开并切换语录分类"
              aria-label="展开语录分类"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Quote Text */}
        <div className="flex-1 flex items-center min-h-0">
          <p
            className={`w-full text-white/95 tracking-wide transition-all duration-200 ${
              animating ? 'opacity-35 translate-y-0.5' : 'opacity-100 translate-y-0'
            } ${
              isWide
                ? 'text-base leading-relaxed line-clamp-3 font-medium'
                : isCompactStrip
                  ? 'text-[11px] leading-snug line-clamp-2 pr-8'
                  : isVertical
                    ? 'text-[11px] leading-relaxed line-clamp-6'
                    : 'text-xs leading-relaxed line-clamp-4'
            }`}
          >
            {isCompactStrip ? quote.text : `「${quote.text}」`}
          </p>
        </div>

        {/* Author / Source Footer */}
        {sourceText && (
          <div
            className={`text-right truncate shrink-0 transition-opacity duration-200 ${
              animating ? 'opacity-30' : 'opacity-80'
            } ${isCompactStrip ? 'text-[9px] text-violet-200/80' : 'text-[10px] text-violet-200/85 mt-1'}`}
          >
            —— {sourceText}
          </div>
        )}
      </div>
      {renderPopover()}
    </>
  );
};

export default QuotesWidget;
