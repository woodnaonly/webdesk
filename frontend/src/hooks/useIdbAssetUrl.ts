import { useEffect, useState } from 'react';
import { isIdbAssetUrl } from '@/utils/urlSafety';
import {
  acquireIdbObjectUrl,
  peekPooledIdbObjectUrl,
  releaseIdbObjectUrl,
} from '@/utils/wallpaperCache';

/**
 * Resolve an asset URL that may be an internal IndexedDB handle (`idb://wp-...` or `idb://icon-...`)
 * into a same-origin `blob:` ObjectURL with automatic reference-counted cleanup on unmount.
 * Non-`idb://` URLs are returned synchronously without overhead.
 */
export function useIdbAssetUrl(
  url: string | undefined | null,
  preferSmall = false,
  updateTinyPoster = false,
): string {
  const normalized = typeof url === 'string' ? url.trim() : '';
  const isIdb = isIdbAssetUrl(normalized);

  const [resolvedIdbState, setResolvedIdbState] = useState<{
    key: string;
    objectUrl: string;
  }>(() => {
    if (!isIdb) {
      return { key: '', objectUrl: '' };
    }
    const cached = peekPooledIdbObjectUrl(normalized, preferSmall);
    return {
      key: `${normalized}::${preferSmall ? '1' : '0'}`,
      objectUrl: cached ?? '',
    };
  });

  useEffect(() => {
    if (!isIdb || !normalized) {
      return;
    }

    const requestKey = `${normalized}::${preferSmall ? '1' : '0'}`;
    let cancelled = false;
    let acquired = false;

    void acquireIdbObjectUrl(normalized, preferSmall, { updateTinyPoster }).then((objectUrl) => {
      if (cancelled) {
        if (objectUrl) {
          releaseIdbObjectUrl(normalized, preferSmall);
        }
        return;
      }
      if (objectUrl) {
        acquired = true;
      }
      setResolvedIdbState({
        key: requestKey,
        objectUrl,
      });
    });

    return () => {
      cancelled = true;
      if (acquired) {
        releaseIdbObjectUrl(normalized, preferSmall);
      }
    };
  }, [isIdb, normalized, preferSmall, updateTinyPoster]);

  if (!normalized) return '';
  if (!isIdb) return normalized;

  const currentKey = `${normalized}::${preferSmall ? '1' : '0'}`;
  if (resolvedIdbState.key === currentKey && resolvedIdbState.objectUrl) {
    return resolvedIdbState.objectUrl;
  }

  return peekPooledIdbObjectUrl(normalized, preferSmall) ?? '';
}
