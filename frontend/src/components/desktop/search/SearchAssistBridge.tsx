import type React from 'react';
import { useEffect } from 'react';
import { type OmniSearchHit, useOmniSearch } from '@/hooks/useOmniSearch';
import { useSearchSuggestions } from '@/hooks/useSearchSuggestions';

export interface SearchAssistBridgeProps {
  query: string;
  engineId: string;
  suggestionsEnabled: boolean;
  onSyncResults: (
    directUrl: string | null,
    localHits: OmniSearchHit[],
    suggestions: string[],
  ) => void;
  clearSuggestionsRef: React.MutableRefObject<() => void>;
}

export const SearchAssistBridge: React.FC<SearchAssistBridgeProps> = ({
  query,
  engineId,
  suggestionsEnabled,
  onSyncResults,
  clearSuggestionsRef,
}) => {
  const { directUrl, localHits } = useOmniSearch(query, 6);
  const { suggestions, clearSuggestions } = useSearchSuggestions({
    query,
    engineId,
    enabled: suggestionsEnabled,
  });

  useEffect(() => {
    clearSuggestionsRef.current = clearSuggestions;
  }, [clearSuggestions, clearSuggestionsRef]);

  useEffect(() => {
    onSyncResults(directUrl, localHits, suggestions);
  }, [directUrl, localHits, onSyncResults, suggestions]);

  return null;
};

export default SearchAssistBridge;
