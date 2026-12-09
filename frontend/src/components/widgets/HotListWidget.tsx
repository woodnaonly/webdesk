import { isHotlistSource } from '@webdesk/shared';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flame, Maximize2, RefreshCw, Rss } from 'lucide-react';
import { widgetsApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type {
  DesktopItem,
  HotListItem,
  HotListResponse,
  HotSourceId,
  RssFeedResponse,
} from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  HotListErrorState,
  HotListPopover,
  HotListSkeletonRows,
  type HotListActiveTab,
} from './hotlist/HotListPopover';
import {
  ALL_HOT_SOURCES,
  HOT_CACHE_TTL_MS,
  HOT_MEM_CACHE,
  formatHotMetric,
  getRankBadgeClass,
  isAbortError,
} from './hotlist/hotListUtils';
import { fetchRssFeed, getCachedRssFeed, rssItemsToHotListItems } from './hotlist/rssCache';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';

export interface HotListWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const HotListWidget: React.FC<HotListWidgetProps> = ({ item }) => {
  const iconOpenInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const openIframePreview = useModalStore((s) => s.openIframePreview);

  const primarySource: HotSourceId = isHotlistSource(item.config?.source)
    ? item.config.source
    : 'github';

  const enabledSources = useMemo<HotSourceId[]>(() => {
    const rawList = Array.isArray(item.config?.enabledSources)
      ? item.config.enabledSources
      : Array.isArray(item.config?.sources)
        ? item.config.sources
        : ['github', 'hackernews', 'v2ex', 'juejin', 'sspai'];
    const valid = rawList.filter(isHotlistSource);
    const deduped = Array.from(new Set<HotSourceId>([primarySource, ...valid]));
    return deduped.length > 0 ? deduped : ['github', 'hackernews', 'v2ex'];
  }, [item.config?.enabledSources, item.config?.sources, primarySource]);

  const displayLimit = useMemo(() => {
    const raw = Number(item.config?.limit);
    if (!Number.isFinite(raw)) return 12;
    return Math.min(30, Math.max(5, Math.round(raw)));
  }, [item.config?.limit]);

  const openInIframe = Boolean(item.config?.openInIframe);
  const configuredRssUrl = typeof item.config?.rssUrl === 'string' ? item.config.rssUrl.trim() : '';
  const configuredRssTitle =
    typeof item.config?.rssTitle === 'string' ? item.config.rssTitle.trim() : '';

  const [activeTab, setActiveTab] = useState<HotListActiveTab>(() =>
    configuredRssUrl ? 'rss' : primarySource,
  );
  const [hotData, setHotData] = useState<HotListResponse | null>(() => {
    return HOT_MEM_CACHE.get(primarySource)?.data ?? null;
  });
  const [rssData, setRssData] = useState<RssFeedResponse | null>(() => {
    return configuredRssUrl ? getCachedRssFeed(configuredRssUrl, 30) : null;
  });
  const [loading, setLoading] = useState<boolean>(configuredRssUrl ? !rssData : !hotData);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const reqSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const prevRssUrlRef = useRef(configuredRssUrl);

  useEffect(() => {
    if (prevRssUrlRef.current !== configuredRssUrl) {
      prevRssUrlRef.current = configuredRssUrl;
      if (configuredRssUrl) {
        setActiveTab('rss');
      } else if (activeTab === 'rss') {
        setActiveTab(primarySource);
      }
    }
  }, [configuredRssUrl, primarySource, activeTab]);

  useEffect(() => {
    if (!configuredRssUrl && activeTab !== 'rss' && !enabledSources.includes(activeTab)) {
      setActiveTab(primarySource);
    }
  }, [configuredRssUrl, enabledSources, primarySource, activeTab]);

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
      setHotData(cached.data);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await widgetsApi.hot(source, force, { signal: controller.signal });
      if (seq !== reqSeqRef.current || controller.signal.aborted) return;
      HOT_MEM_CACHE.set(source, { data: res, fetchedAt: Date.now() });
      setHotData(res);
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

  const loadRss = useCallback(async (url: string, force = false) => {
    const seq = ++reqSeqRef.current;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (!url.trim()) {
      setRssData(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetchRssFeed(url, 30, force, controller.signal);
      if (seq !== reqSeqRef.current || controller.signal.aborted) return;
      setRssData(res);
    } catch (err) {
      if (seq !== reqSeqRef.current || controller.signal.aborted || isAbortError(err)) return;
      setRssData(null);
      setErrorMsg(err instanceof Error ? err.message : 'RSS 订阅加载失败');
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
    if (activeTab === 'rss') {
      void loadRss(configuredRssUrl, false);
    } else {
      void loadHotList(activeTab, false);
    }
  }, [activeTab, configuredRssUrl, loadHotList, loadRss]);

  const handleForceRefresh = useCallback(() => {
    if (activeTab === 'rss') {
      void loadRss(configuredRssUrl, true);
    } else {
      void loadHotList(activeTab, true);
    }
  }, [activeTab, configuredRssUrl, loadHotList, loadRss]);

  useEffect(() => {
    const onRefreshWidget = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; widgetType?: string }>).detail;
      if (detail?.id !== item.id) return;
      handleForceRefresh();
    };
    window.addEventListener('webdesk:refresh-widget', onRefreshWidget);
    return () => window.removeEventListener('webdesk:refresh-widget', onRefreshWidget);
  }, [item.id, handleForceRefresh]);

  const sourceMeta = useMemo(
    () =>
      ALL_HOT_SOURCES.find((s) => s.id === (activeTab === 'rss' ? primarySource : activeTab)) ??
      ALL_HOT_SOURCES[0],
    [activeTab, primarySource],
  );

  const isRssActive = activeTab === 'rss';
  const rssDisplayTitle = configuredRssTitle || rssData?.title || 'RSS 订阅';

  const items = useMemo<HotListItem[]>(() => {
    if (isRssActive) {
      return rssData ? rssItemsToHotListItems(rssData.items) : [];
    }
    return hotData?.items ?? [];
  }, [isRssActive, rssData, hotData]);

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

  const handleBookmarkItem = (entry: HotListItem) => {
    const safeUrl = sanitizeHttpUrl(entry.url);
    if (!safeUrl) {
      toast.error('该条目链接无效，无法收藏');
      return;
    }
    const cleanName = entry.title.trim().slice(0, 32) || '热榜收藏';
    useDesktopStore.getState().addItemToDesktop({
      type: 'link',
      name: cleanName,
      url: safeUrl,
      size: '1x1',
      description: entry.desc?.trim().slice(0, 140),
    });
    toast.success(`已收藏「${cleanName}」到当前桌面`);
  };

  const handleToggleEnabledSource = (sourceId: HotSourceId) => {
    const exists = enabledSources.includes(sourceId);
    let nextSources: HotSourceId[];
    if (exists) {
      if (enabledSources.length <= 1) {
        toast.info('至少需要保留 1 个榜单数据源');
        return;
      }
      nextSources = enabledSources.filter((id) => id !== sourceId);
    } else {
      nextSources = [...enabledSources, sourceId];
    }

    const nextPrimary = nextSources.includes(primarySource) ? primarySource : nextSources[0];
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        source: nextPrimary,
        enabledSources: nextSources,
      },
    });

    if (activeTab === sourceId && exists) {
      setActiveTab(nextPrimary);
    }
  };

  const handleSaveRssConfig = (nextUrl: string, nextTitle: string) => {
    if (nextUrl && !sanitizeHttpUrl(nextUrl)) {
      toast.error('请输入有效的公网 http(s):// RSS/Atom 链接');
      return;
    }
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        rssUrl: nextUrl,
        rssTitle: nextTitle,
      },
    });
    if (nextUrl) {
      setActiveTab('rss');
      void loadRss(nextUrl, true);
    } else {
      setRssData(null);
      setErrorMsg(null);
    }
  };

  const openPopover = () => {
    setPopoverAnchorEl(cardRef.current);
    setPopoverOpen(true);
  };

  const popoverNode = (
    <HotListPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={popoverAnchorEl}
      sourceMeta={sourceMeta}
      activeTab={activeTab}
      enabledSources={enabledSources}
      rssUrl={configuredRssUrl}
      rssTitle={configuredRssTitle}
      rssFeedDisplayTitle={rssDisplayTitle}
      items={items}
      loading={loading}
      errorMsg={errorMsg}
      onSelectTab={setActiveTab}
      onToggleEnabledSource={handleToggleEnabledSource}
      onSaveRssConfig={handleSaveRssConfig}
      onRefresh={handleForceRefresh}
      onOpenItem={handleOpenItem}
      onBookmarkItem={handleBookmarkItem}
    />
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
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-orange-500/82 via-rose-600/80 to-slate-900/88 text-white p-1.5 select-none hover:brightness-110 transition cursor-pointer"
          title={`${isRssActive ? rssDisplayTitle : sourceMeta.fullName}（点击展开完整榜单）`}
        >
          {isRssActive ? (
            <Rss className="w-6 h-6 text-amber-200 drop-shadow-sm" />
          ) : (
            <Flame className="w-6 h-6 text-amber-200 drop-shadow-sm" />
          )}
          <span className="text-[10px] font-semibold truncate max-w-full">
            {isRssActive ? rssDisplayTitle : sourceMeta.shortLabel}
          </span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x1: Top 2 Headlines Ticker -> Click opens full ActionPopover
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className="w-full h-full flex flex-col justify-between bg-slate-900/66 text-white px-2.5 py-2 select-none hover:bg-slate-900/74 transition cursor-pointer"
          title="点击展开完整榜单、筛选或 RSS 订阅"
        >
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1 text-[11px] font-semibold min-w-0">
              {isRssActive ? (
                <Rss className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0" />
              )}
              <span className={`truncate ${isRssActive ? 'text-amber-300' : sourceMeta.accent}`}>
                {isRssActive ? rssDisplayTitle : `${sourceMeta.shortLabel} 热榜`}
              </span>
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
        {popoverNode}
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
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className="w-full h-full flex flex-col justify-between bg-slate-900/66 text-white p-2 select-none hover:bg-slate-900/75 transition cursor-pointer"
          title="点击展开完整榜单"
        >
          <div className="flex items-center justify-center gap-1 border-b border-white/12 pb-1">
            {isRssActive ? (
              <Rss className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            )}
            <span className="text-[10px] font-semibold truncate">
              {isRssActive ? rssDisplayTitle : sourceMeta.shortLabel}
            </span>
          </div>

          <div className="flex-1 overflow-hidden py-1 space-y-1.5">
            {loading && items.length === 0 ? (
              <HotListSkeletonRows count={3} />
            ) : (
              items.slice(0, 4).map((entry, idx) => (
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
              ))
            )}
          </div>

          <span className="text-[9px] text-center text-orange-300/85 bg-white/8 rounded py-0.5">
            展开榜单
          </span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x2 & 4x2: Interactive Multi-Source + Custom RSS Tabbed Hot List Card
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
            {isRssActive ? (
              <Rss className="w-3.5 h-3.5 text-amber-400 shrink-0 mr-0.5" />
            ) : (
              <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0 mr-0.5" />
            )}
            {visibleSources.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => setActiveTab(src.id)}
                className={`px-1.5 py-0.5 rounded-md text-[10px] whitespace-nowrap transition cursor-pointer ${
                  activeTab === src.id
                    ? 'bg-orange-500 text-white font-semibold'
                    : 'text-white/65 hover:text-white hover:bg-white/10'
                }`}
              >
                {src.shortLabel}
              </button>
            ))}
            {configuredRssUrl && (
              <button
                type="button"
                onClick={() => setActiveTab('rss')}
                className={`px-1.5 py-0.5 rounded-md text-[10px] whitespace-nowrap transition cursor-pointer ${
                  isRssActive
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-amber-200/80 hover:text-amber-100 hover:bg-white/10'
                }`}
              >
                {configuredRssTitle || 'RSS'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0" onPointerDown={stopPointer}>
            <button
              type="button"
              onClick={handleForceRefresh}
              disabled={loading}
              className="p-1 rounded hover:bg-white/14 text-white/70 hover:text-white transition cursor-pointer"
              title="刷新当前列表"
              aria-label="刷新当前热榜"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={openPopover}
              className="p-1 rounded hover:bg-white/14 text-white/70 hover:text-white transition cursor-pointer"
              title="展开完整榜单、筛选与 RSS 订阅"
              aria-label="展开完整 30 条榜单"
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
            <div className={isWide ? 'col-span-2' : ''}>
              <HotListSkeletonRows count={5} />
            </div>
          ) : errorMsg && items.length === 0 ? (
            <div className={isWide ? 'col-span-2' : ''}>
              <HotListErrorState errorMsg={errorMsg} onRetry={handleForceRefresh} />
            </div>
          ) : items.length === 0 ? (
            <div
              className={`py-8 text-center text-[11px] text-white/45 ${isWide ? 'col-span-2' : ''}`}
            >
              {isRssActive ? '暂无 RSS 条目' : '暂无热榜条目'}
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
      {popoverNode}
    </>
  );
};

export default HotListWidget;
