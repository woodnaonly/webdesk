import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { SearchEngine } from '../types/index.ts';
import { isImeComposing } from '../utils/keyboard.ts';
import type { OmniCommandItem } from '../utils/omniCommands.ts';
import type { SafeMathEvalResult } from '../utils/safeMathEval.ts';

export const ENGINE_SWITCH_HINT_DURATION_MS = 1450;

export interface SearchHitBase {
  uid: string;
}

export type SearchNavigableRow<THit extends SearchHitBase = SearchHitBase> =
  | { kind: 'command'; key: string; command: OmniCommandItem }
  | { kind: 'math'; key: string; result: SafeMathEvalResult }
  | { kind: 'direct-url'; key: string; url: string }
  | { kind: 'web-search'; key: string; query: string }
  | { kind: 'local'; key: string; hit: THit }
  | { kind: 'suggestion'; key: string; text: string }
  | { kind: 'history'; key: string; text: string };

export interface BuildNavigableRowsParams<THit extends SearchHitBase> {
  isOpen: boolean;
  trimmedQuery: string;
  directUrl: string | null;
  localHits: readonly THit[];
  suggestions: readonly string[];
  searchHistory: readonly string[];
  showHistory: boolean;
  showSuggestions: boolean;
  localSearchFirst: boolean;
  isCommandMode?: boolean;
  commands?: readonly OmniCommandItem[];
  mathResult?: SafeMathEvalResult | null;
}

/**
 * Build unified navigable list across commands, inline math, direct-url, local hits,
 * web-search fallback, online suggestions, or search history.
 */
export function buildNavigableRows<THit extends SearchHitBase>(
  params: BuildNavigableRowsParams<THit>,
): SearchNavigableRow<THit>[] {
  const {
    isOpen,
    trimmedQuery,
    directUrl,
    localHits,
    suggestions,
    searchHistory,
    showHistory,
    showSuggestions,
    localSearchFirst,
    isCommandMode = false,
    commands = [],
    mathResult = null,
  } = params;

  if (!isOpen) return [];

  if (!trimmedQuery) {
    if (showHistory && searchHistory.length > 0) {
      return searchHistory.slice(0, 12).map((h) => ({
        kind: 'history' as const,
        key: `hist-${h}`,
        text: h,
      }));
    }
    return [];
  }

  if (isCommandMode) {
    return commands.map((command) => ({
      kind: 'command' as const,
      key: `cmd-${command.id}`,
      command,
    }));
  }

  const rows: SearchNavigableRow<THit>[] = [];

  if (mathResult) {
    rows.push({
      kind: 'math',
      key: `math-${mathResult.copyText}`,
      result: mathResult,
    });
  }

  if (directUrl) {
    rows.push({
      kind: 'direct-url',
      key: `direct-${directUrl}`,
      url: directUrl,
    });
    rows.push({
      kind: 'web-search',
      key: `web-${trimmedQuery}`,
      query: trimmedQuery,
    });
  }

  for (const hit of localHits) {
    rows.push({
      kind: 'local',
      key: `local-${hit.uid}`,
      hit,
    });
  }

  if (!directUrl && localSearchFirst && localHits.length > 0) {
    rows.push({
      kind: 'web-search',
      key: `web-fallback-${trimmedQuery}`,
      query: trimmedQuery,
    });
  }

  if (showSuggestions) {
    for (let i = 0; i < suggestions.length; i += 1) {
      const text = suggestions[i];
      rows.push({
        kind: 'suggestion',
        key: `sug-${i}-${text}`,
        text,
      });
    }
  }

  return rows;
}

export function computeDefaultActiveIndex(params: {
  trimmedQuery: string;
  directUrl: string | null;
  localSearchFirst: boolean;
  localHitsCount: number;
  isCommandMode?: boolean;
  commandsCount?: number;
  hasMathResult?: boolean;
}): number {
  const {
    trimmedQuery,
    directUrl,
    localSearchFirst,
    localHitsCount,
    isCommandMode = false,
    commandsCount = 0,
    hasMathResult = false,
  } = params;
  if (!trimmedQuery) return -1;
  if (isCommandMode) return commandsCount > 0 ? 0 : -1;
  if (hasMathResult) return 0;
  if (directUrl) return 0;
  if (localSearchFirst && localHitsCount > 0) return 0;
  return -1;
}

export function stepActiveIndex(
  currentIndex: number,
  direction: 1 | -1,
  totalRows: number,
): number {
  if (totalRows <= 0) return -1;
  if (direction === 1) {
    return (currentIndex + 1) % totalRows;
  }
  return currentIndex <= 0 ? totalRows - 1 : currentIndex - 1;
}

export function cycleEngineIndex(
  currentIndex: number,
  direction: 1 | -1,
  totalEngines: number,
): number {
  if (totalEngines <= 0) return -1;
  return (currentIndex + direction + totalEngines) % totalEngines;
}

export type EnterKeyAction<THit extends SearchHitBase> =
  | { type: 'translate-external' }
  | { type: 'translate-run' }
  | { type: 'execute-command'; command: OmniCommandItem }
  | { type: 'copy-math'; result: SafeMathEvalResult }
  | { type: 'locate-local-hit'; hit: THit }
  | { type: 'execute-local-hit'; hit: THit }
  | { type: 'direct-url'; url: string }
  | { type: 'web-search'; query: string; syncQueryText?: boolean };

export function resolveEnterKeyAction<THit extends SearchHitBase>(params: {
  translateOpen: boolean;
  shiftKey: boolean;
  ctrlOrMetaKey: boolean;
  altKey: boolean;
  query: string;
  trimmedQuery: string;
  directUrl: string | null;
  activeIndex: number;
  navigableRows: readonly SearchNavigableRow<THit>[];
  localHits: readonly THit[];
}): EnterKeyAction<THit> {
  const {
    translateOpen,
    shiftKey,
    ctrlOrMetaKey,
    altKey,
    query,
    trimmedQuery,
    directUrl,
    activeIndex,
    navigableRows,
    localHits,
  } = params;

  if (translateOpen) {
    if (shiftKey && trimmedQuery) {
      return { type: 'translate-external' };
    }
    return { type: 'translate-run' };
  }

  const activeRow =
    activeIndex >= 0 && activeIndex < navigableRows.length ? navigableRows[activeIndex] : null;

  // Ctrl/Cmd + Enter: jump to desktop page / open folder & flash-highlight target tile
  if (ctrlOrMetaKey) {
    const targetHit = activeRow?.kind === 'local' ? activeRow.hit : (localHits[0] ?? null);
    if (targetHit) {
      return { type: 'locate-local-hit', hit: targetHit };
    }
  }

  // Alt + Enter: instant-open the first local hit (or currently selected local hit)
  if (altKey) {
    const targetHit = activeRow?.kind === 'local' ? activeRow.hit : (localHits[0] ?? null);
    if (targetHit) {
      return { type: 'execute-local-hit', hit: targetHit };
    }
  }

  if (activeRow) {
    switch (activeRow.kind) {
      case 'command':
        return { type: 'execute-command', command: activeRow.command };
      case 'math':
        return { type: 'copy-math', result: activeRow.result };
      case 'direct-url':
        return { type: 'direct-url', url: activeRow.url };
      case 'web-search':
        return { type: 'web-search', query: activeRow.query };
      case 'local':
        return { type: 'execute-local-hit', hit: activeRow.hit };
      case 'suggestion':
      case 'history':
        return { type: 'web-search', query: activeRow.text, syncQueryText: true };
    }
  }

  if (directUrl) {
    return { type: 'direct-url', url: directUrl };
  }

  return { type: 'web-search', query };
}

export interface UseSearchKeyboardNavOptions<THit extends SearchHitBase> {
  containerRef: React.RefObject<HTMLDivElement | null>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  trimmedQuery: string;
  isFocused: boolean;
  engineMenuOpen: boolean;
  translateOpen: boolean;
  directUrl: string | null;
  localHits: readonly THit[];
  suggestions: readonly string[];
  searchHistory: readonly string[];
  showHistory: boolean;
  showSuggestions: boolean;
  localSearchFirst: boolean;
  isCommandMode?: boolean;
  commands?: readonly OmniCommandItem[];
  mathResult?: SafeMathEvalResult | null;
  /** Optional legacy preference (default false to comply with WCAG 2.1.2 keyboard navigation) */
  tabSwitchEngine?: boolean;
  enabledEngines: readonly SearchEngine[];
  activeEngine: SearchEngine | undefined;
  onSetActiveEngine: (engineId: string) => void;
  onSetQuery: (query: string) => void;
  onCloseAllPopovers: () => void;
  onFocusSearchShortcut: () => void;
  onOpenTranslateShortcut: () => void;
  onExecuteDirectUrl: (url: string) => void;
  onExecuteSearch: (query: string) => void;
  onExecuteLocalHit: (hit: THit) => void;
  onLocateLocalHit: (hit: THit) => boolean;
  onExecuteCommand?: (command: OmniCommandItem) => void;
  onCopyMathResult?: (result: SafeMathEvalResult) => void;
  onRunTranslate: () => void;
  onOpenExternalTranslate: () => void;
}

export function useSearchKeyboardNav<THit extends SearchHitBase>({
  containerRef,
  inputRef,
  query,
  trimmedQuery,
  isFocused,
  engineMenuOpen,
  translateOpen,
  directUrl,
  localHits,
  suggestions,
  searchHistory,
  showHistory,
  showSuggestions,
  localSearchFirst,
  isCommandMode = false,
  commands = [],
  mathResult = null,
  tabSwitchEngine = false,
  enabledEngines,
  activeEngine,
  onSetActiveEngine,
  onSetQuery,
  onCloseAllPopovers,
  onFocusSearchShortcut,
  onOpenTranslateShortcut,
  onExecuteDirectUrl,
  onExecuteSearch,
  onExecuteLocalHit,
  onLocateLocalHit,
  onExecuteCommand,
  onCopyMathResult,
  onRunTranslate,
  onOpenExternalTranslate,
}: UseSearchKeyboardNavOptions<THit>) {
  const [activeIndex, setActiveIndex] = useState(-1);
  const [engineSwitchHint, setEngineSwitchHint] = useState<string | null>(null);
  const keyboardNavRef = useRef(false);
  const engineHintTimerRef = useRef<number | null>(null);

  const resetActiveIndex = useCallback(() => {
    setActiveIndex(-1);
  }, []);

  useEffect(() => {
    return () => {
      if (engineHintTimerRef.current !== null) {
        window.clearTimeout(engineHintTimerRef.current);
      }
    };
  }, []);

  // Close engine switcher, translate panel, or search dropdown on Escape
  useEffect(() => {
    if (!engineMenuOpen && !translateOpen && !isFocused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseAllPopovers();
        if (document.activeElement === inputRef.current) {
          inputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [engineMenuOpen, translateOpen, isFocused, onCloseAllPopovers, inputRef]);

  // Listen for global keyboard shortcut focus & translate triggers
  useEffect(() => {
    window.addEventListener('webdesk:focus-search', onFocusSearchShortcut);
    window.addEventListener('webdesk:open-translate', onOpenTranslateShortcut);
    return () => {
      window.removeEventListener('webdesk:focus-search', onFocusSearchShortcut);
      window.removeEventListener('webdesk:open-translate', onOpenTranslateShortcut);
    };
  }, [onFocusSearchShortcut, onOpenTranslateShortcut]);

  // Reset default active highlight ONLY when query, command mode, math, directUrl, or localSearchFirst changes
  const hasMathResult = mathResult !== null;
  useEffect(() => {
    setActiveIndex(
      computeDefaultActiveIndex({
        trimmedQuery,
        directUrl,
        localSearchFirst,
        localHitsCount: localHits.length,
        isCommandMode,
        commandsCount: commands.length,
        hasMathResult,
      }),
    );
  }, [
    trimmedQuery,
    directUrl,
    localSearchFirst,
    localHits.length,
    isCommandMode,
    commands.length,
    hasMathResult,
  ]);

  const navigableRows: SearchNavigableRow<THit>[] = useMemo(
    () =>
      buildNavigableRows({
        isOpen: isFocused && !translateOpen && !engineMenuOpen,
        trimmedQuery,
        directUrl,
        localHits,
        suggestions,
        searchHistory,
        showHistory,
        showSuggestions,
        localSearchFirst,
        isCommandMode,
        commands,
        mathResult,
      }),
    [
      isFocused,
      translateOpen,
      engineMenuOpen,
      trimmedQuery,
      directUrl,
      localHits,
      suggestions,
      searchHistory,
      showHistory,
      showSuggestions,
      localSearchFirst,
      isCommandMode,
      commands,
      mathResult,
    ],
  );

  const rowIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    navigableRows.forEach((r, idx) => {
      map.set(r.key, idx);
    });
    return map;
  }, [navigableRows]);

  // Keep active candidate visible inside scrollable dropdown during ArrowUp / ArrowDown navigation
  useEffect(() => {
    if (!keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    if (activeIndex < 0 || !containerRef.current) return;
    const activeEl = containerRef.current.querySelector<HTMLElement>(
      `[data-nav-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, containerRef]);

  const handleCycleEngine = useCallback(
    (direction: 1 | -1) => {
      if (enabledEngines.length <= 1 || !activeEngine) return;
      const idx = enabledEngines.findIndex((e) => e.id === activeEngine.id);
      const nextIdx = cycleEngineIndex(idx, direction, enabledEngines.length);
      const next = enabledEngines[nextIdx];
      if (!next) return;
      onSetActiveEngine(next.id);

      setEngineSwitchHint(next.name);
      if (engineHintTimerRef.current !== null) {
        window.clearTimeout(engineHintTimerRef.current);
      }
      engineHintTimerRef.current = window.setTimeout(() => {
        setEngineSwitchHint(null);
        engineHintTimerRef.current = null;
      }, ENGINE_SWITCH_HINT_DURATION_MS);
    },
    [enabledEngines, activeEngine, onSetActiveEngine],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Never intercept keys while an IME composition session is active (e.g. CJK Pinyin confirmation)
      if (isImeComposing(e)) {
        return;
      }

      // Standard non-trapping shortcuts for switching search engines:
      // Alt + ArrowDown / ArrowUp, or Ctrl/Cmd + ] / [
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        handleCycleEngine(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === ']' || e.key === '[')) {
        e.preventDefault();
        handleCycleEngine(e.key === ']' ? 1 : -1);
        return;
      }

      // Tab / Shift+Tab engine cycling is opt-in (default false) to preserve standard WCAG 2.1.2 focus flow
      if (e.key === 'Tab') {
        if (tabSwitchEngine) {
          e.preventDefault();
          handleCycleEngine(e.shiftKey ? -1 : 1);
        }
        return;
      }

      if (e.key === 'Escape') {
        onCloseAllPopovers();
        inputRef.current?.blur();
        return;
      }

      if (e.key === 'ArrowDown' && !e.altKey && navigableRows.length > 0) {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((prev) => stepActiveIndex(prev, 1, navigableRows.length));
        return;
      }

      if (e.key === 'ArrowUp' && !e.altKey && navigableRows.length > 0) {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((prev) => stepActiveIndex(prev, -1, navigableRows.length));
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        const action = resolveEnterKeyAction({
          translateOpen,
          shiftKey: e.shiftKey,
          ctrlOrMetaKey: e.ctrlKey || e.metaKey,
          altKey: e.altKey,
          query,
          trimmedQuery,
          directUrl,
          activeIndex,
          navigableRows,
          localHits,
        });

        switch (action.type) {
          case 'translate-external':
            onOpenExternalTranslate();
            return;
          case 'translate-run':
            onRunTranslate();
            return;
          case 'execute-command':
            onExecuteCommand?.(action.command);
            return;
          case 'copy-math':
            onCopyMathResult?.(action.result);
            return;
          case 'locate-local-hit':
            if (!onLocateLocalHit(action.hit)) {
              onExecuteLocalHit(action.hit);
            }
            return;
          case 'execute-local-hit':
            onExecuteLocalHit(action.hit);
            return;
          case 'direct-url':
            onExecuteDirectUrl(action.url);
            return;
          case 'web-search':
            if (isCommandMode) return;
            if (action.syncQueryText) {
              onSetQuery(action.query);
            }
            onExecuteSearch(action.query);
            return;
        }
      }
    },
    [
      activeIndex,
      directUrl,
      handleCycleEngine,
      inputRef,
      isCommandMode,
      localHits,
      navigableRows,
      onCloseAllPopovers,
      onCopyMathResult,
      onExecuteCommand,
      onExecuteDirectUrl,
      onExecuteLocalHit,
      onExecuteSearch,
      onLocateLocalHit,
      onOpenExternalTranslate,
      onRunTranslate,
      onSetQuery,
      query,
      tabSwitchEngine,
      translateOpen,
      trimmedQuery,
    ],
  );

  return {
    activeIndex,
    setActiveIndex,
    resetActiveIndex,
    navigableRows,
    rowIndexByKey,
    engineSwitchHint,
    handleKeyDown,
  };
}
