import type { NoteItem, NoteThemeId, TodoItem } from '../../../types/index.ts';
import { isValidNoteTheme } from '../../../utils/tileStyleSafety.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import { sanitizePomodoroNumbers, type BootContext } from '../configSanitizer.ts';
import { formatLocalTodayKey } from '../itemTreeHelpers.ts';
import type { DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type WidgetsSlice = Pick<
  DesktopStoreState,
  | 'widgetData'
  | 'addTodo'
  | 'toggleTodo'
  | 'deleteTodo'
  | 'updateTodo'
  | 'addNote'
  | 'updateNote'
  | 'deleteNote'
  | 'setWeatherCity'
  | 'updatePomodoroConfig'
  | 'incrementPomodoroCount'
  | 'recordPomodoroCompletion'
>;

export function createWidgetsSlice(boot: BootContext): DesktopSliceCreator<WidgetsSlice> {
  return (set, get) => ({
    widgetData: boot.config.widgetData,

    addTodo: (text, priority = 'medium') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const todo: TodoItem = {
        id: createId('todo'),
        text: trimmed,
        done: false,
        priority,
        createdAt: new Date().toISOString(),
      };
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: [todo, ...state.widgetData.todos],
        },
      }));
      persistAndScheduleSync();
    },

    toggleTodo: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
        },
      }));
      persistAndScheduleSync();
    },

    deleteTodo: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.filter((t) => t.id !== id),
        },
      }));
      persistAndScheduleSync();
    },

    updateTodo: (id, patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          todos: state.widgetData.todos.map((t) => (t.id === id ? { ...t, ...patch } : t)),
        },
      }));
      persistAndScheduleSync();
    },

    addNote: (title = '新建便签', content = '', color = 'amber', theme) => {
      const resolvedTheme: NoteThemeId = theme ?? (isValidNoteTheme(color) ? color : 'amber');
      const note: NoteItem = {
        id: createId('note'),
        title,
        content,
        color,
        theme: resolvedTheme,
        updatedAt: new Date().toISOString(),
      };
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: [note, ...state.widgetData.notes],
        },
      }));
      persistAndScheduleSync();
      return note;
    },

    updateNote: (id, patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: state.widgetData.notes.map((n) => {
            if (n.id !== id) return n;
            const nextTheme: NoteThemeId | undefined =
              patch.theme ?? (isValidNoteTheme(patch.color) ? patch.color : n.theme);
            const nextColor = patch.color ?? (patch.theme ? patch.theme : n.color);
            return {
              ...n,
              ...patch,
              color: nextColor,
              theme: nextTheme,
              updatedAt: new Date().toISOString(),
            };
          }),
        },
      }));
      persistAndScheduleSync();
    },

    deleteNote: (id) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          notes: state.widgetData.notes.filter((n) => n.id !== id),
        },
      }));
      persistAndScheduleSync();
    },

    setWeatherCity: (city, coords) => {
      const trimmed = city.trim();
      if (!trimmed) return;
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          weatherCity: trimmed,
          weatherCoords: coords,
        },
      }));
      persistAndScheduleSync();
    },

    updatePomodoroConfig: (patch) => {
      set((state) => ({
        widgetData: {
          ...state.widgetData,
          pomodoro: sanitizePomodoroNumbers({
            ...state.widgetData.pomodoro,
            ...patch,
          }),
        },
      }));
      persistAndScheduleSync();
    },

    incrementPomodoroCount: () => {
      get().recordPomodoroCompletion();
    },

    recordPomodoroCompletion: () => {
      const todayKey = formatLocalTodayKey();
      set((state) => {
        const prev = state.widgetData.pomodoro;
        const prevDaily = prev.dailyHistory ?? {};
        const nextDaily: Record<string, number> = {
          ...prevDaily,
          [todayKey]: (prevDaily[todayKey] ?? 0) + 1,
        };
        return {
          widgetData: {
            ...state.widgetData,
            pomodoro: sanitizePomodoroNumbers({
              ...prev,
              completedCount: prev.completedCount + 1,
              dailyHistory: nextDaily,
            }),
          },
        };
      });
      persistAndScheduleSync();
    },
  });
}
