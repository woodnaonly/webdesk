import { useCallback } from 'react';
import type React from 'react';
import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { executeRegisteredTool } from '@/registry/toolRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { SearchEngine } from '@/types';
import { openUrl } from '@/utils/layout';
import { type OmniCommandItem, resolveSearchBang } from '@/utils/omniCommands';
import type { SafeMathEvalResult } from '@/utils/safeMathEval';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { triggerSystemAction } from '../TileVisual';
import { toast } from '../ToastContainer';

export function buildSearchUrl(engine: SearchEngine, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (engine.url.includes('{query}')) {
    return engine.url.replace(/\{query\}/g, encoded);
  }
  return `${engine.url}${encoded}`;
}

export interface UseSearchActionsOptions {
  activeEngine: SearchEngine | undefined;
  searchEngines?: readonly SearchEngine[];
  autoClearInput: boolean;
  searchOpenInNewTab: boolean;
  iconOpenInNewTab: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  setIsFocused: React.Dispatch<React.SetStateAction<boolean>>;
  clearSuggestions: () => void;
}

export function useSearchActions({
  activeEngine,
  searchEngines = [],
  autoClearInput,
  searchOpenInNewTab,
  iconOpenInNewTab,
  inputRef,
  setQuery,
  setIsFocused,
  clearSuggestions,
}: UseSearchActionsOptions) {
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const addSearchHistory = useDesktopStore((s) => s.addSearchHistory);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);
  const addTodo = useDesktopStore((s) => s.addTodo);
  const addNote = useDesktopStore((s) => s.addNote);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const toggleEditMode = useDesktopStore((s) => s.toggleEditMode);
  const undoLastAction = useDesktopStore((s) => s.undoLastAction);

  const openModal = useModalStore((s) => s.openModal);
  const openFolder = useModalStore((s) => s.openFolder);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const flashHighlightItem = useModalStore((s) => s.flashHighlightItem);

  const finishAndCloseSearch = useCallback(
    (forceClear = false) => {
      if (forceClear || autoClearInput) {
        setQuery('');
      }
      clearSuggestions();
      setIsFocused(false);
      inputRef.current?.blur();
    },
    [autoClearInput, clearSuggestions, inputRef, setIsFocused, setQuery],
  );

  const executeSearch = useCallback(
    (rawQuery: string, engineOverride?: SearchEngine) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;

      const bangMatch = !engineOverride ? resolveSearchBang(rawQuery, searchEngines) : null;
      const targetEngine = engineOverride ?? bangMatch?.engine ?? activeEngine;
      const effectiveQuery = bangMatch ? bangMatch.restQuery.trim() : trimmed;
      if (!targetEngine || !effectiveQuery) return;

      addSearchHistory(effectiveQuery);
      const url = buildSearchUrl(targetEngine, effectiveQuery);
      openUrl(url, searchOpenInNewTab);
      finishAndCloseSearch();
    },
    [activeEngine, addSearchHistory, finishAndCloseSearch, searchEngines, searchOpenInNewTab],
  );

  const executeCommand = useCallback(
    (command: OmniCommandItem) => {
      const { action } = command;
      switch (action.type) {
        case 'setTheme': {
          updateSettings({ layout: { theme: action.theme } });
          toast.success(`已切换为「${command.title.replace(/^切换/, '')}」`);
          break;
        }
        case 'toggleLayoutMode': {
          toggleLayoutMode();
          toast.success('已切换桌面布局模式');
          break;
        }
        case 'toggleEditMode': {
          toggleEditMode();
          break;
        }
        case 'undo': {
          const undone = undoLastAction();
          if (undone) {
            toast.success(`已撤销：${undone}`);
          } else {
            toast.info('当前没有可撤销的操作');
          }
          break;
        }
        case 'openModal': {
          openModal(
            action.modal,
            action.settingsTab ? { settingsTab: action.settingsTab } : undefined,
          );
          break;
        }
        case 'jumpPage': {
          setCurrentPage(action.pageIndex);
          toast.info(`已切换到第 ${action.pageIndex + 1} 页`);
          break;
        }
        case 'addTodo': {
          addTodo(action.text);
          toast.success(`已添加待办「${action.text.slice(0, 24)}」`);
          break;
        }
        case 'addNote': {
          const title = action.text.slice(0, 24);
          addNote(title, action.text);
          toast.success(`已新建便签「${title}」`);
          break;
        }
      }
      finishAndCloseSearch(true);
    },
    [
      addNote,
      addTodo,
      finishAndCloseSearch,
      openModal,
      setCurrentPage,
      toggleEditMode,
      toggleLayoutMode,
      undoLastAction,
      updateSettings,
    ],
  );

  const copyMathResult = useCallback(
    (result: SafeMathEvalResult) => {
      const copy = async () => {
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(result.copyText);
          }
          toast.success(`已复制结果：${result.copyText}`);
        } catch {
          toast.info(`计算结果：${result.formatted}`);
        }
      };
      void copy();
      finishAndCloseSearch(true);
    },
    [finishAndCloseSearch],
  );

  const executeDirectUrl = useCallback(
    (url: string) => {
      const safe = sanitizeHttpUrl(url);
      if (!safe) return;
      addSearchHistory(safe);
      openUrl(safe, searchOpenInNewTab);
      finishAndCloseSearch();
    },
    [addSearchHistory, finishAndCloseSearch, searchOpenInNewTab],
  );

  const locateLocalHit = useCallback(
    (hit: OmniSearchHit): boolean => {
      if (hit.pageIndex !== undefined) {
        setCurrentPage(hit.pageIndex);
        if (hit.folderId) {
          openFolder(hit.folderId);
          flashHighlightItem(hit.locateTileId || hit.id, 2600);
        } else {
          closeFolder();
          flashHighlightItem(hit.locateTileId || hit.id, 2600);
        }
        finishAndCloseSearch();
        return true;
      }

      if (hit.kind === 'dock') {
        closeFolder();
        flashHighlightItem(hit.id, 2600);
        finishAndCloseSearch();
        return true;
      }

      return false;
    },
    [closeFolder, finishAndCloseSearch, flashHighlightItem, openFolder, setCurrentPage],
  );

  const executeLocalHit = useCallback(
    (hit: OmniSearchHit) => {
      switch (hit.kind) {
        case 'bookmark':
        case 'dock': {
          if (hit.itemType === 'system' || hit.itemType === 'tool') {
            finishAndCloseSearch();
            if (!executeRegisteredTool(hit.toolId || hit.action)) {
              triggerSystemAction(hit.action);
            }
            return;
          }
          if (hit.url) {
            openUrl(hit.url, iconOpenInNewTab);
            finishAndCloseSearch();
            return;
          }
          locateLocalHit(hit);
          return;
        }
        case 'folder': {
          if (hit.pageIndex !== undefined) {
            setCurrentPage(hit.pageIndex);
          }
          finishAndCloseSearch();
          openFolder(hit.id);
          return;
        }
        case 'tool': {
          if (hit.itemType === 'widget') {
            locateLocalHit(hit);
            return;
          }
          finishAndCloseSearch();
          if (!executeRegisteredTool(hit.toolId || hit.action)) {
            triggerSystemAction(hit.action);
          }
          return;
        }
        case 'setting': {
          finishAndCloseSearch();
          openModal('settings', hit.settingsTab ? { settingsTab: hit.settingsTab } : undefined);
          return;
        }
        case 'note': {
          if (hit.pageIndex !== undefined) {
            setCurrentPage(hit.pageIndex);
            closeFolder();
          }
          if (hit.locateTileId) {
            flashHighlightItem(hit.locateTileId, 2600);
          }
          window.dispatchEvent(
            new CustomEvent('webdesk:open-note', {
              detail: { noteId: hit.id },
            }),
          );
          if (!hit.locateTileId) {
            toast.info(`${hit.title}：${hit.subtitle}`);
          }
          finishAndCloseSearch();
          return;
        }
        case 'todo': {
          toggleTodo(hit.id);
          toast.success(hit.todoDone ? '已恢复待办项' : '已勾选完成该待办');
          finishAndCloseSearch();
          return;
        }
      }
    },
    [
      closeFolder,
      finishAndCloseSearch,
      flashHighlightItem,
      iconOpenInNewTab,
      locateLocalHit,
      openFolder,
      openModal,
      setCurrentPage,
      toggleTodo,
    ],
  );

  return {
    executeSearch,
    executeDirectUrl,
    locateLocalHit,
    executeLocalHit,
    executeCommand,
    copyMathResult,
  };
}
