import type { DesktopPage, DockItem, WidgetData } from '../../../types/index.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import {
  UNDO_DELETE_DURATION_MS,
  cloneDockSnapshot,
  clonePagesSnapshot,
  cloneWidgetDataSnapshot,
} from '../itemTreeHelpers.ts';
import type { DesktopRuntimeRefs, DesktopSliceCreator, DesktopStoreState } from './types.ts';

export const MAX_UNDO_STACK_SIZE = 10;

export interface UndoSnapshot {
  label: string;
  pages: DesktopPage[];
  currentPage: number;
  dock: DockItem[];
  widgetData: WidgetData;
  createdAt: number;
}

export type UndoSlice = Pick<
  DesktopStoreState,
  | 'undoStack'
  | 'canUndo'
  | 'pushUndoSnapshot'
  | 'notifyUndoableAction'
  | 'undoLastAction'
  | 'undoLastDelete'
  | 'clearUndoStack'
>;

export function createUndoSlice(refs: DesktopRuntimeRefs): DesktopSliceCreator<UndoSlice> {
  return (set, get) => ({
    undoStack: [],
    canUndo: false,

    pushUndoSnapshot: (label) => {
      const state = get();
      const entry: UndoSnapshot = {
        label,
        pages: clonePagesSnapshot(state.pages),
        currentPage: state.currentPage,
        dock: cloneDockSnapshot(state.dock),
        widgetData: cloneWidgetDataSnapshot(state.widgetData),
        createdAt: Date.now(),
      };
      set((prev) => {
        const nextStack = [...prev.undoStack, entry].slice(-MAX_UNDO_STACK_SIZE);
        return {
          undoStack: nextStack,
          canUndo: nextStack.length > 0,
        };
      });
    },

    notifyUndoableAction: (message) => {
      refs.notifyInfo(message, {
        duration: UNDO_DELETE_DURATION_MS,
        action: {
          label: '撤销',
          onClick: () => {
            const label = get().undoLastAction();
            if (label) {
              refs.notifySuccess(`已撤销：${label}`);
            }
          },
        },
      });
    },

    undoLastAction: () => {
      const state = get();
      if (state.undoStack.length === 0) return null;
      const snapshot = state.undoStack[state.undoStack.length - 1];
      const nextStack = state.undoStack.slice(0, -1);
      refs.lastDeletedSnapshot = null;

      set({
        pages: snapshot.pages,
        currentPage: Math.min(snapshot.currentPage, Math.max(0, snapshot.pages.length - 1)),
        dock: snapshot.dock,
        widgetData: snapshot.widgetData,
        undoStack: nextStack,
        canUndo: nextStack.length > 0,
      });
      persistAndScheduleSync();
      return snapshot.label;
    },

    undoLastDelete: () => {
      const label = get().undoLastAction();
      if (!label) return false;
      refs.notifySuccess(`已撤销：${label}`);
      return true;
    },

    clearUndoStack: () => {
      refs.lastDeletedSnapshot = null;
      if (get().undoStack.length > 0 || get().canUndo) {
        set({ undoStack: [], canUndo: false });
      }
    },
  });
}
