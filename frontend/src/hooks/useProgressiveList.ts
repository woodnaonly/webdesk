import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface UseProgressiveListOptions {
  /** Enable progressive batching only when total items exceed this threshold (default: 60). */
  threshold?: number;
  /** Number of items mounted on initial render when progressive mode is active (default: 60). */
  initialCount?: number;
  /** Number of items appended on each scroll-to-bottom trigger (default: 60). */
  batchSize?: number;
  /** Key whose change resets the mounted count back to `initialCount`. */
  resetKey?: string;
}

export interface ProgressiveListResult<T> {
  visibleItems: readonly T[];
  totalCount: number;
  visibleCount: number;
  hasMore: boolean;
  isProgressive: boolean;
  loadMore: () => void;
  sentinelRef: (node: HTMLElement | null) => void;
}

/**
 * Incrementally mounts large lists in batches of 60 items using `IntersectionObserver`
 * when `items.length > threshold`, preventing thousands of simultaneous DOM nodes and
 * favicon network requests while preserving full-dataset search/filtering upstream.
 */
export function useProgressiveList<T>(
  items: readonly T[],
  options: UseProgressiveListOptions = {},
): ProgressiveListResult<T> {
  const {
    threshold = 60,
    initialCount = 60,
    batchSize = 60,
    resetKey = '',
  } = options;

  const totalCount = items.length;
  const isProgressive = totalCount > threshold;

  const [mountedLimit, setMountedLimit] = useState<number>(initialCount);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const sentinelNodeRef = useRef<HTMLElement | null>(null);
  const lastResetKeyRef = useRef<string>(resetKey);

  useEffect(() => {
    lastResetKeyRef.current = resetKey;
    setMountedLimit(initialCount);
  }, [initialCount, resetKey]);

  const loadMore = useCallback(() => {
    setMountedLimit((prev) => (prev >= totalCount ? prev : Math.min(totalCount, prev + batchSize)));
  }, [batchSize, totalCount]);

  const disconnectObserver = useCallback(() => {
    if (observerRef.current) {
      observerRef.current.disconnect();
      observerRef.current = null;
    }
  }, []);

  const attachObserver = useCallback(
    (node: HTMLElement | null) => {
      disconnectObserver();
      if (!node || !isProgressive || mountedLimit >= totalCount) return;
      if (typeof IntersectionObserver === 'undefined') return;

      const scrollRoot = node.closest('[data-progressive-scroll-root="1"]');
      observerRef.current = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            loadMore();
          }
        },
        {
          root: scrollRoot instanceof Element ? scrollRoot : null,
          rootMargin: '240px 0px',
          threshold: 0,
        },
      );
      observerRef.current.observe(node);
    },
    [disconnectObserver, isProgressive, loadMore, mountedLimit, totalCount],
  );

  const sentinelRef = useCallback(
    (node: HTMLElement | null) => {
      sentinelNodeRef.current = node;
      attachObserver(node);
    },
    [attachObserver],
  );

  useEffect(() => {
    attachObserver(sentinelNodeRef.current);
    return () => disconnectObserver();
  }, [attachObserver, disconnectObserver]);

  const visibleCount = isProgressive ? Math.min(totalCount, mountedLimit) : totalCount;

  const visibleItems = useMemo(
    () => (isProgressive ? items.slice(0, visibleCount) : items),
    [isProgressive, items, visibleCount],
  );

  return {
    visibleItems,
    totalCount,
    visibleCount,
    hasMore: isProgressive && visibleCount < totalCount,
    isProgressive,
    loadMore,
    sentinelRef,
  };
}
