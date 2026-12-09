import type { HotListResponse, HotSourceId } from '@/types';

export interface HotSourceMeta {
  id: HotSourceId;
  shortLabel: string;
  fullName: string;
  accent: string;
}

export const ALL_HOT_SOURCES: ReadonlyArray<HotSourceMeta> = [
  { id: 'github', shortLabel: 'GitHub', fullName: 'GitHub Trending', accent: 'text-sky-300' },
  { id: 'hackernews', shortLabel: 'HN', fullName: 'Hacker News', accent: 'text-orange-300' },
  { id: 'v2ex', shortLabel: 'V2EX', fullName: 'V2EX 热门', accent: 'text-slate-200' },
  { id: 'bilibili', shortLabel: 'B站', fullName: '哔哩哔哩热榜', accent: 'text-pink-300' },
  { id: 'juejin', shortLabel: '掘金', fullName: '稀土掘金', accent: 'text-blue-300' },
  { id: 'sspai', shortLabel: '少数派', fullName: '少数派热门', accent: 'text-rose-300' },
  { id: 'weibo', shortLabel: '微博', fullName: '微博热搜', accent: 'text-amber-300' },
  { id: 'zhihu', shortLabel: '知乎', fullName: '知乎热榜', accent: 'text-cyan-300' },
];

export const HOT_MEM_CACHE = new Map<HotSourceId, { data: HotListResponse; fetchedAt: number }>();
export const HOT_CACHE_TTL_MS = 5 * 60 * 1000;

export function formatHotMetric(hot?: string | number): string {
  if (hot === undefined || hot === null || hot === '') return '';
  if (typeof hot === 'number') {
    if (hot >= 10_000) return `${(hot / 10_000).toFixed(1)}w`;
    if (hot >= 1_000) return `${(hot / 1_000).toFixed(1)}k`;
    return String(hot);
  }
  return String(hot).trim();
}

export function getRankBadgeClass(index: number): string {
  if (index === 0) return 'bg-rose-500 text-white font-bold shadow-xs shadow-rose-500/40';
  if (index === 1) return 'bg-orange-500 text-white font-bold shadow-xs shadow-orange-500/40';
  if (index === 2) return 'bg-amber-500 text-slate-950 font-bold shadow-xs shadow-amber-500/40';
  return 'bg-white/10 text-white/65 font-medium';
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}
