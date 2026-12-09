import type React from 'react';
import { Suspense } from 'react';
import { lazyWithRetry } from '@/components/ErrorBoundary';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { useI18n } from '@/i18n';
import type { SearchEngine } from '@/types';
import type { OmniCommandItem } from '@/utils/omniCommands';
import type { SafeMathEvalResult } from '@/utils/safeMathEval';
import { toast } from '../ToastContainer';
import type { QuickTranslateControllerHandle } from './QuickTranslateController';

const LazySearchAssistBridge = lazyWithRetry(() =>
  import('./SearchAssistBridge').then((m) => ({ default: m.SearchAssistBridge })),
);
const LazyEngineSwitcherDropdown = lazyWithRetry(() =>
  import('./EngineSwitcherDropdown').then((m) => ({ default: m.EngineSwitcherDropdown })),
);
const LazyOmniSuggestionsDropdown = lazyWithRetry(() =>
  import('./OmniSuggestionsDropdown').then((m) => ({
    default: m.OmniSuggestionsDropdown,
  })),
);
const LazySearchHistoryDropdown = lazyWithRetry(() =>
  import('./OmniSuggestionsDropdown').then((m) => ({
    default: m.SearchHistoryDropdown,
  })),
);
const LazyQuickTranslateController = lazyWithRetry(() =>
  import('./QuickTranslateController').then((m) => ({
    default: m.QuickTranslateController,
  })),
);

export interface SearchBarPopoversState {
  assistActivated: boolean;
  query: string;
  trimmedQuery: string;
  assistQuery: string;
  assistEngineId: string;
  isCommandMode: boolean;
  commands: OmniCommandItem[];
  mathResult: SafeMathEvalResult | null;
  activeEngine?: SearchEngine;
  displayEngineName?: string;
  enabledEngines: SearchEngine[];
  showSuggestions: boolean;
  localSearchFirst: boolean;
  tabSwitchEngine: boolean;
  engineMenuOpen: boolean;
  showingOmniDropdown: boolean;
  showingHistory: boolean;
  translateOpen: boolean;
  translateAutoRunOnMount: boolean;
  omniListboxId: string;
  historyListboxId: string;
  effectiveDirectUrl: string | null;
  localHits: OmniSearchHit[];
  suggestions: string[];
  searchHistory: string[];
  activeIndex: number;
  rowIndexByKey: Map<string, number>;
}

export interface SearchBarPopoversActions {
  onSyncAssistResults: (
    nextDirectUrl: string | null,
    nextLocalHits: OmniSearchHit[],
    nextSuggestions: string[],
  ) => void;
  onSelectEngine: (engineId: string) => void;
  onOpenManageModal: () => void;
  onSetActiveIndex: (index: number) => void;
  onExecuteCommand: (command: OmniCommandItem) => void;
  onCopyMathResult: (result: SafeMathEvalResult) => void;
  onExecuteDirectUrl: (url: string) => void;
  onExecuteSearch: (text: string) => void;
  onSelectSuggestionOrHistory: (text: string) => void;
  onExecuteLocalHit: (hit: OmniSearchHit) => void;
  onLocateLocalHit: (hit: OmniSearchHit) => void;
  onRemoveHistoryItem: (item: string) => void;
  onClearHistory: () => void;
}

export interface SearchBarPopoversRefs {
  clearSuggestionsRef: React.MutableRefObject<() => void>;
  translateControllerRef: React.MutableRefObject<QuickTranslateControllerHandle | null>;
}

export interface SearchBarPopoversProps {
  state: SearchBarPopoversState;
  actions: SearchBarPopoversActions;
  refs: SearchBarPopoversRefs;
}

export const SearchBarPopovers: React.FC<SearchBarPopoversProps> = ({ state, actions, refs }) => {
  const { t } = useI18n();

  return (
    <>
      {state.assistActivated && (
        <Suspense fallback={null}>
          <LazySearchAssistBridge
            query={state.isCommandMode ? '' : state.assistQuery}
            engineId={state.assistEngineId}
            suggestionsEnabled={
              state.showSuggestions &&
              !state.translateOpen &&
              !state.isCommandMode &&
              !state.mathResult
            }
            onSyncResults={actions.onSyncAssistResults}
            clearSuggestionsRef={refs.clearSuggestionsRef}
          />
        </Suspense>
      )}

      {state.engineMenuOpen && (
        <Suspense fallback={null}>
          <LazyEngineSwitcherDropdown
            enabledEngines={state.enabledEngines}
            activeEngineId={state.activeEngine?.id}
            tabSwitchEngine={state.tabSwitchEngine}
            onSelectEngine={actions.onSelectEngine}
            onOpenManageModal={actions.onOpenManageModal}
          />
        </Suspense>
      )}

      {state.showingOmniDropdown && (
        <Suspense fallback={null}>
          <LazyOmniSuggestionsDropdown
            listboxId={state.omniListboxId}
            trimmedQuery={state.trimmedQuery}
            isCommandMode={state.isCommandMode}
            commands={state.commands}
            mathResult={state.mathResult}
            directUrl={state.effectiveDirectUrl}
            localHits={state.localHits}
            suggestions={state.suggestions}
            showSuggestions={state.showSuggestions && !state.isCommandMode}
            localSearchFirst={state.localSearchFirst}
            activeEngineName={state.displayEngineName ?? state.activeEngine?.name}
            activeIndex={state.activeIndex}
            rowIndexByKey={state.rowIndexByKey}
            onSetActiveIndex={actions.onSetActiveIndex}
            onExecuteCommand={actions.onExecuteCommand}
            onCopyMathResult={actions.onCopyMathResult}
            onExecuteDirectUrl={actions.onExecuteDirectUrl}
            onExecuteSearch={actions.onExecuteSearch}
            onSelectSuggestion={actions.onSelectSuggestionOrHistory}
            onExecuteLocalHit={actions.onExecuteLocalHit}
            onLocateLocalHit={actions.onLocateLocalHit}
          />
        </Suspense>
      )}

      {state.showingHistory && (
        <Suspense fallback={null}>
          <LazySearchHistoryDropdown
            listboxId={state.historyListboxId}
            history={state.searchHistory}
            activeIndex={state.activeIndex}
            onSelectHistoryItem={actions.onSelectSuggestionOrHistory}
            onRemoveHistoryItem={actions.onRemoveHistoryItem}
            onClearHistory={() => {
              actions.onClearHistory();
              toast.info(t('search.historyCleared'));
            }}
          />
        </Suspense>
      )}

      {state.translateOpen && (
        <Suspense fallback={null}>
          <LazyQuickTranslateController
            query={state.query}
            trimmedQuery={state.trimmedQuery}
            autoRunOnMount={state.translateAutoRunOnMount}
            controllerRef={refs.translateControllerRef}
          />
        </Suspense>
      )}
    </>
  );
};
