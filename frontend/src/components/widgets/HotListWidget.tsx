import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Flame,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import { widgetsApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, HotListItem, HotListResponse, HotSourceId } from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { ActionPopover } from './ActionPopover';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';

export interface HotListWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const ALL_HOT_SOURCES: ReadonlyArray<{
  id: HotSourceId;
  shortLabel: string;
  fullName: string;
  accent: string;
}> = [
  { id: 'github', shortLabel: 'GitHub', fullName: 'GitHub Trending', accent: 'text-sky-300' },
  { id: 'hackernews', shortLabel: 'HN', fullName: 'Hacker News', accent: 'text-orange-300' },
  { id: 'v2ex', shortLabel: 'V2EX', fullName: 'V2EX 热门', accent: 'text-slate-200' },
  { id: 'bilibili', shortLabel: 'B站', fullName: '哔哩哔哩热榜', accent: 'text-pink-300' },
  { id: 'juejin', shortLabel: '掘金', fullName: '稀土掘金', accent: 'text-blue-300' },
  { id: 'sspai', shortLabel: '少数派', fullName: '少数派热门', accent: 'text-rose-300' },
  { id: 'weibo', shortLabel: '微博', fullName: '微博热搜', accent: 'text-amber-300' },
  { id: 'zhihu', shortLabel: '知乎', fullName: '知乎热榜', accent: 'text-cyan-300' },
];

const VALID_HOT_SOURCE_SET = new Set<string>(ALL_HOT_SOURCES.map((s) => s.id));

function isHotSourceId(val: unknown): val is HotSourceId {
  return typeof val === 'string' && VALID_HOT_SOURCE_SET.has(val);
}

const HOT_MEM_CACHE = new Map<HotSourceId, { data: HotListResponse; fetchedAt: number }>();
const HOT_CACHE_TTL_MS = 5 * 60 * 1000;

function formatHotMetric(hot?: string | number): string {
  if (hot === undefined || hot === null || hot === '') return '';
  if (typeof hot === 'number') {
    if (hot >= 10_000) return `${(hot / 10_000).toFixed(1)}w`;
    if (hot >= 1_000) return `${(hot / 1_000).toFixed(1)}k`;
    return String(hot);
  }
  return String(hot).trim();
}

function getRankBadgeClass(index: number): string {
  if (index === 0) return 'bg-rose-500 text-white font-bold shadow-xs shadow-rose-500/40';
  if (index === 1) return 'bg-orange-500 text-white font-bold shadow-xs shadow-orange-500/40';
  if (index === 2) return 'bg-amber-500 text-slate-950 font-bold shadow-xs shadow-amber-500/40';
  return 'bg-white/10 text-white/65 font-medium';
}

type HotApiWithSignal = (
  source: HotSourceId,
  refresh?: boolean,
  options?: { signal?: AbortSignal },
) => Promise<HotListResponse>;

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export const HotListWidget: React.FC<HotListWidgetProps> = ({ item }) => {
  const iconOpenInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const openIframePreview = useModalStore((s) => s.openIframePreview);

  const primarySource: HotSourceId = isHotSourceId(item.config?.source)
    ? item.config.source
    : 'github';

  const enabledSources = useMemo<HotSourceId[]>(() => {
    const rawList = Array.isArray(item.config?.enabledSources)
      ? item.config.enabledSources
      : Array.isArray(item.config?.sources)
        ? item.config.sources
        : ['github', 'hackernews', 'v2ex', 'juejin', 'sspai'];
    const valid = rawList.filter(isHotSourceId);
    const deduped = Array.from(new Set<HotSourceId>([primarySource, ...valid]));
    return deduped.length > 0 ? deduped : ['github', 'hackernews', 'v2ex'];
  }, [item.config?.enabledSources, item.config?.sources, primarySource]);

  const displayLimit = useMemo(() => {
    const raw = Number(item.config?.limit);
    if (!Number.isFinite(raw)) return 12;
    return Math.min(30, Math.max(5, Math.round(raw)));
  }, [item.config?.limit]);

  const openInIframe = Boolean(item.config?.openInIframe);

  const [activeSource, setActiveSource] = useState<HotSourceId>(primarySource);
  const [data, setData] = useState<HotListResponse | null>(() => {
    return HOT_MEM_CACHE.get(primarySource)?.data ?? null;
  });
  const [loading, setLoading] = useState<boolean>(!data);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const reqSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setActiveSource(primarySource);
  }, [primarySource]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const loadHotList = useCallback(async (source: HotSourceId, force = false) => {
    const seq = ++reqSeqRef.current;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    const cached = HOT_MEM_CACHE.get(source);
    if (!force && cached && Date.now() - cached.fetchedAt < HOT_CACHE_TTL_MS) {
      setData(cached.data);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setErrorMsg(null);

    try {
      const fetchHot = widgetsApi.hot as HotApiWithSignal;
      const res = await fetchHot(source, force, { signal: controller.signal });
      if (seq !== reqSeqRef.current || controller.signal.aborted) return;
      HOT_MEM_CACHE.set(source, { data: res, fetchedAt: Date.now() });
      setData(res);
    } catch (err) {
      if (seq !== reqSeqRef.current || controller.signal.aborted || isAbortError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : '热榜加载失败');
    } finally {
      if (seq === reqSeqRef.current) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadHotList(activeSource, false);
  }, [activeSource, loadHotList]);

  // Listen to ContextMenu '刷新组件数据' event
  useEffect(() => {
    const onRefreshWidget = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; widgetType?: string }>).detail;
      if (detail?.id !== item.id) return;
      void loadHotList(activeSource, true);
    };
    window.addEventListener('webdesk:refresh-widget', onRefreshWidget);
    return () => window.removeEventListener('webdesk:refresh-widget', onRefreshWidget);
  }, [item.id, activeSource, loadHotList]);

  const sourceMeta = useMemo(
    () => ALL_HOT_SOURCES.find((s) => s.id === activeSource) ?? ALL_HOT_SOURCES[0],
    [activeSource],
  );

  const handleOpenItem = (entry: HotListItem, e: React.MouseEvent) => {
    e.stopPropagation();
    const safeUrl = sanitizeHttpUrl(entry.url);
    if (!safeUrl) return;
    if (openInIframe && !e.ctrlKey && !e.metaKey) {
      openIframePreview(safeUrl, entry.title);
      return;
    }
    if (iconOpenInNewTab || e.ctrlKey || e.metaKey) {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
    } else {
      window.location.assign(safeUrl);
    }
  };

  const items = data?.items ?? [];

  const renderSkeletonRows = (count: number) => (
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

  const renderErrorState = (compact = false) => (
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
          void loadHotList(activeSource, true);
        }}
        className="px-2.5 py-1 rounded-lg bg-white/14 hover:bg-white/24 text-[11px] text-white transition cursor-pointer"
      >
        点击重试
      </button>
    </div>
  );

  const renderFullListPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={480}
      maxHeight={560}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2">
          <Flame className="w-4 h-4 text-orange-400" />
          <span className="text-sm font-semibold">{sourceMeta.fullName}</span>
          {items.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/70">
              Top {items.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadHotList(activeSource, true)}
            disabled={loading}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/18 text-white/80 hover:text-white transition cursor-pointer"
            title="强制刷新榜单"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPopoverOpen(false)}
            className="mac-traffic-close"
            aria-label="关闭热榜浮层"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      {/* Source Tabs */}
      <div className="px-3 py-2 border-b border-white/10 flex items-center gap-1 overflow-x-auto desktop-scrollbar shrink-0 bg-black/15">
        {ALL_HOT_SOURCES.filter((s) => enabledSources.includes(s.id)).map((src) => (
          <button
            key={src.id}
            type="button"
            onClick={() => setActiveSource(src.id)}
            className={`px-2.5 py-1 rounded-lg text-xs whitespace-nowrap transition cursor-pointer ${
              activeSource === src.id
                ? 'bg-orange-500 text-white font-semibold shadow-xs'
                : 'text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            {src.shortLabel}
          </button>
        ))}
      </div>

      {/* Full 30-item List */}
      <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-2.5 space-y-1">
        {loading && items.length === 0 ? (
          <div className="px-2">{renderSkeletonRows(10)}</div>
        ) : errorMsg && items.length === 0 ? (
          renderErrorState(false)
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-xs text-white/50">
            暂无热榜数据，请稍后刷新重试
          </div>
        ) : (
          items.slice(0, 30).map((entry, idx) => {
            const hotText = formatHotMetric(entry.hot);
            return (
              <button
                key={`${entry.id}-${idx}`}
                type="button"
                onClick={(e) => handleOpenItem(entry, e)}
                className="group w-full flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-white/10 transition cursor-pointer"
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
                <div className="flex items-center gap-1 shrink-0 mt-0.5">
                  {hotText && (
                    <span className="text-[10px] text-orange-300/85 tabular-nums">{hotText}</span>
                  )}
                  <ExternalLink className="w-3 h-3 text-white/30 opacity-0 group-hover:opacity-100 transition" />
                </div>
              </button>
            );
          })
        )}
      </div>
    </ActionPopover>
  );

  // 1x1: Compact Flame Launcher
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
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-orange-500/82 via-rose-600/80 to-slate-900/88 text-white p-1.5 select-none hover:brightness-110 transition cursor-pointer"
          title={`${sourceMeta.fullName}（点击展开完整 30 条热榜）`}
        >
          <Flame className="w-6 h-6 text-amber-200 drop-shadow-sm" />
          <span className="text-[10px] font-semibold truncate max-w-full">
            {sourceMeta.shortLabel}
          </span>
        </div>
        {renderFullListPopover()}
      </>
    );
  }

  // 2x1: Top 2 Headlines Ticker -> Click opens full 30-item ActionPopover
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
          className="w-full h-full flex flex-col justify-between bg-slate-900/66 text-white px-2.5 py-2 select-none hover:bg-slate-900/74 transition cursor-pointer"
          title="点击展开完整 30 条热榜与切换榜单源"
        >
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1 text-[11px] font-semibold min-w-0">
              <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0" />
              <span className={`truncate ${sourceMeta.accent}`}>{sourceMeta.shortLabel} 热榜</span>
            </div>
            <RefreshCw
              className={`w-2.5 h-2.5 text-white/50 shrink-0 ${loading ? 'animate-spin' : ''}`}
            />
          </div>

          {loading && items.length === 0 ? (
            <div className="space-y-1 animate-pulse">
              <div className="h-2.5 w-full rounded bg-white/15" />
              <div className="h-2.5 w-4/5 rounded bg-white/12" />
            </div>
          ) : items.length === 0 ? (
            <div className="text-[10px] text-white/55 truncate">
              {errorMsg ? '加载失败，点击重试' : '暂无榜单数据'}
            </div>
          ) : (
            <div className="space-y-0.5 overflow-hidden">
              {items.slice(0, 2).map((entry, idx) => (
                <div key={`${entry.id}-${idx}`} className="flex items-center gap-1.5 text-[11px]">
                  <span
                    className={`w-3.5 h-3.5 rounded text-[9px] flex items-center justify-center shrink-0 ${getRankBadgeClass(
                      idx,
                    )}`}
                  >
                    {idx + 1}
                  </span>
                  <span className="truncate text-white/90">{entry.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {renderFullListPopover()}
      </>
    );
  }

  // 1x2: Vertical Top 4 Headlines -> Click opens ActionPopover
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
          className="w-full h-full flex flex-col justify-between bg-slate-900/66 text-white p-2 select-none hover:bg-slate-900/75 transition cursor-pointer"
          title="点击展开完整 30 条榜单"
        >
          <div className="flex items-center justify-center gap-1 border-b border-white/12 pb-1">
            <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span className="text-[10px] font-semibold truncate">{sourceMeta.shortLabel}</span>
          </div>

          <div className="flex-1 overflow-hidden py-1 space-y-1.5">
            {loading && items.length === 0
              ? renderSkeletonRows(3)
              : items.slice(0, 4).map((entry, idx) => (
                  <div key={`${entry.id}-${idx}`} className="flex items-start gap-1">
                    <span
                      className={`mt-0.5 w-3.5 h-3.5 rounded text-[8px] flex items-center justify-center shrink-0 ${getRankBadgeClass(
                        idx,
                      )}`}
                    >
                      {idx + 1}
                    </span>
                    <span className="text-[10px] leading-tight text-white/90 line-clamp-2">
                      {entry.title}
                    </span>
                  </div>
                ))}
          </div>

          <span className="text-[9px] text-center text-orange-300/85 bg-white/8 rounded py-0.5">
            展开榜单
          </span>
        </div>
        {renderFullListPopover()}
      </>
    );
  }

  // 2x2 & 4x2: Interactive Multi-Source Tabbed Hot List Card
  const isWide = item.size === '4x2';
  const visibleSources = ALL_HOT_SOURCES.filter((s) => enabledSources.includes(s.id));

  return (
    <>
      <div
        ref={cardRef}
        className="w-full h-full flex flex-col bg-slate-900/66 text-white p-2.5 select-none"
      >
        {/* Header & Tabs */}
        <div className="flex items-center justify-between gap-1.5 pb-1.5 border-b border-white/12 shrink-0">
          <div
            className="flex items-center gap-1 overflow-x-auto desktop-scrollbar min-w-0"
            onPointerDown={stopPointer}
          >
            <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0 mr-0.5" />
            {visibleSources.length <= 1 ? (
              <span className="text-xs font-semibold truncate">{sourceMeta.fullName}</span>
            ) : (
              visibleSources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => setActiveSource(src.id)}
                  className={`px-1.5 py-0.5 rounded-md text-[10px] whitespace-nowrap transition cursor-pointer ${
                    activeSource === src.id
                      ? 'bg-orange-500 text-white font-semibold'
                      : 'text-white/65 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {src.shortLabel}
                </button>
              ))
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0" onPointerDown={stopPointer}>
            <button
              type="button"
              onClick={() => void loadHotList(activeSource, true)}
              disabled={loading}
              className="p-1 rounded hover:bg-white/14 text-white/70 hover:text-white transition cursor-pointer"
              title="刷新当前热榜"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setPopoverOpen(true)}
              className="p-1 rounded hover:bg-white/14 text-white/70 hover:text-white transition cursor-pointer"
              title="展开完整 30 条榜单"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Scrollable Ranked List */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto mac-scrollbar pt-1.5 pr-0.5 ${
            isWide ? 'grid grid-cols-2 gap-x-3 gap-y-1 content-start' : 'space-y-1'
          }`}
          onPointerDown={stopPointer}
        >
          {loading && items.length === 0 ? (
            <div className={isWide ? 'col-span-2' : ''}>{renderSkeletonRows(5)}</div>
          ) : errorMsg && items.length === 0 ? (
            <div className={isWide ? 'col-span-2' : ''}>{renderErrorState(false)}</div>
          ) : items.length === 0 ? (
            <div className={`py-8 text-center text-[11px] text-white/45 ${isWide ? 'col-span-2' : ''}`}>
              暂无热榜条目
            </div>
          ) : (
            items.slice(0, displayLimit).map((entry, idx) => {
              const hotText = formatHotMetric(entry.hot);
              return (
                <button
                  key={`${entry.id}-${idx}`}
                  type="button"
                  onClick={(e) => handleOpenItem(entry, e)}
                  title={entry.desc ? `${entry.title}\n${entry.desc}` : entry.title}
                  className="group w-full flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-left hover:bg-white/10 transition cursor-pointer"
                >
                  <span
                    className={`w-4 h-4 rounded text-[9px] flex items-center justify-center shrink-0 tabular-nums ${getRankBadgeClass(
                      idx,
                    )}`}
                  >
                    {idx + 1}
                  </span>
                  <span className="flex-1 min-w-0 text-[11px] text-white/92 group-hover:text-orange-200 truncate transition">
                    {entry.title}
                  </span>
                  {hotText && (
                    <span className="text-[9px] text-white/50 group-hover:text-orange-300/85 tabular-nums shrink-0">
                      {hotText}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
      {renderFullListPopover()}
    </>
  );
};

export default HotListWidget;
