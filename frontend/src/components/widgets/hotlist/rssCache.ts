import { apiRequest } from '@/api/client';
import type { HotListItem, RssFeedItem, RssFeedResponse } from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export const RSS_CACHE_TTL_MS = 10 * 60 * 1000;

export const RSS_MEM_CACHE = new Map<string, { data: RssFeedResponse; fetchedAt: number }>();

function makeRssCacheKey(url: string, limit: number): string {
  return `${url.trim()}|${limit}`;
}

export function getCachedRssFeed(url: string, limit = 20): RssFeedResponse | null {
  const clean = sanitizeHttpUrl(url);
  if (!clean) return null;
  const cached = RSS_MEM_CACHE.get(makeRssCacheKey(clean, limit));
  if (!cached) return null;
  return cached.data;
}

export function clearRssFeedCache(): void {
  RSS_MEM_CACHE.clear();
}

export async function fetchRssFeed(
  url: string,
  limit = 20,
  force = false,
  signal?: AbortSignal,
): Promise<RssFeedResponse> {
  const safeUrl = sanitizeHttpUrl(url);
  if (!safeUrl) {
    throw new Error('请输入有效的公网 http(s):// RSS/Atom 订阅地址');
  }
  const safeLimit = Math.min(30, Math.max(5, Math.round(limit)));
  const cacheKey = makeRssCacheKey(safeUrl, safeLimit);
  const cached = RSS_MEM_CACHE.get(cacheKey);
  if (!force && cached && Date.now() - cached.fetchedAt < RSS_CACHE_TTL_MS) {
    return cached.data;
  }

  const res = await apiRequest<RssFeedResponse>('/widgets/rss', {
    query: {
      url: safeUrl,
      limit: safeLimit,
    },
    signal,
  });

  RSS_MEM_CACHE.set(cacheKey, { data: res, fetchedAt: Date.now() });
  return res;
}

function formatRssPublishedAt(raw?: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    return raw.slice(0, 16);
  }
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function rssItemsToHotListItems(items: readonly RssFeedItem[]): HotListItem[] {
  return items.map((entry, idx) => ({
    id: entry.id || `rss-${idx}`,
    title: entry.title,
    url: entry.url,
    hot: formatRssPublishedAt(entry.publishedAt),
    desc: entry.desc,
  }));
}
