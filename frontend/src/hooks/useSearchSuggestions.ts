import { useCallback, useEffect, useRef, useState } from 'react';
import { searchApi } from '../api/endpoints.ts';

export const DEFAULT_SUGGESTION_DEBOUNCE_MS = 180;
export const DEFAULT_SUGGESTION_LIMIT = 6;

export interface SuggestionFetcherResult {
  suggestions?: string[];
}

export type SuggestionFetcher = (
  query: string,
  engineId: string,
  options: { signal: AbortSignal },
) => Promise<SuggestionFetcherResult>;

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

export function normalizeSuggestionList(
  suggestions: readonly string[] | undefined,
  limit = DEFAULT_SUGGESTION_LIMIT,
): string[] {
  if (!Array.isArray(suggestions) || limit <= 0) return [];
  return suggestions.slice(0, limit);
}

export interface SuggestionRequesterController {
  request: (
    query: string,
    engineId: string,
    onResult: (suggestions: string[]) => void,
    limit?: number,
  ) => AbortController;
  abortPending: () => void;
}

/**
 * Sequence-guarded, AbortController-backed suggestion fetcher controller.
 * Ensures stale responses never overwrite newer queries and pending requests abort cleanly.
 */
export function createSuggestionRequester(
  fetcher: SuggestionFetcher = (q, engineId, opts) => searchApi.suggest(q, engineId, opts),
): SuggestionRequesterController {
  let reqSeq = 0;
  let activeController: AbortController | null = null;

  const abortPending = () => {
    if (activeController !== null) {
      activeController.abort();
      activeController = null;
    }
  };

  const request = (
    query: string,
    engineId: string,
    onResult: (suggestions: string[]) => void,
    limit = DEFAULT_SUGGESTION_LIMIT,
  ): AbortController => {
    abortPending();
    const reqId = ++reqSeq;
    const controller = new AbortController();
    activeController = controller;

    fetcher(query, engineId, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || reqSeq !== reqId) return;
        onResult(normalizeSuggestionList(res.suggestions, limit));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err) || reqSeq !== reqId) {
          return;
        }
        onResult([]);
      });

    return controller;
  };

  return { request, abortPending };
}

export interface UseSearchSuggestionsOptions {
  query: string;
  engineId: string;
  enabled: boolean;
  debounceMs?: number;
  limit?: number;
}

export function useSearchSuggestions({
  query,
  engineId,
  enabled,
  debounceMs = DEFAULT_SUGGESTION_DEBOUNCE_MS,
  limit = DEFAULT_SUGGESTION_LIMIT,
}: UseSearchSuggestionsOptions) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const controllerRef = useRef<SuggestionRequesterController | null>(null);

  if (controllerRef.current === null) {
    controllerRef.current = createSuggestionRequester();
  }

  const clearSuggestions = useCallback(() => {
    controllerRef.current?.abortPending();
    setSuggestions([]);
  }, []);

  useEffect(() => {
    const requester = controllerRef.current;
    if (!requester) return;

    requester.abortPending();

    const trimmed = query.trim();
    if (!trimmed || !enabled) {
      setSuggestions([]);
      return;
    }

    let firedController: AbortController | null = null;
    const timer = window.setTimeout(() => {
      firedController = requester.request(trimmed, engineId || 'baidu', setSuggestions, limit);
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      if (firedController) {
        firedController.abort();
      }
      requester.abortPending();
    };
  }, [query, engineId, enabled, debounceMs, limit]);

  useEffect(() => {
    return () => {
      controllerRef.current?.abortPending();
    };
  }, []);

  return {
    suggestions,
    clearSuggestions,
  };
}
