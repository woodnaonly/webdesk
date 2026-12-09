import { useDesktopStore } from '@/store/useDesktopStore';
import type { TodoItem } from '@/types';

export type TodoFilter = 'all' | 'active' | 'done';

export const TODO_FILTER_TABS: ReadonlyArray<{
  id: TodoFilter;
  label: string;
  title: string;
}> = [
  { id: 'all', label: '全部', title: '全部待办' },
  { id: 'active', label: '待办', title: '未完成待办' },
  { id: 'done', label: '已完成', title: '已完成待办' },
];

export const PRIORITY_META: Record<
  NonNullable<TodoItem['priority']>,
  { label: string; dotClass: string; badgeClass: string; next: NonNullable<TodoItem['priority']> }
> = {
  high: {
    label: '高',
    dotClass: 'bg-rose-400',
    badgeClass: 'bg-rose-500/25 text-rose-200 border-rose-400/30',
    next: 'low',
  },
  medium: {
    label: '中',
    dotClass: 'bg-amber-400',
    badgeClass: 'bg-amber-500/25 text-amber-200 border-amber-400/30',
    next: 'high',
  },
  low: {
    label: '低',
    dotClass: 'bg-sky-400',
    badgeClass: 'bg-sky-500/25 text-sky-200 border-sky-400/30',
    next: 'medium',
  },
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function formatLocalDateYmd(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeDueDate(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return YMD_RE.test(trimmed) ? trimmed : undefined;
}

export interface DueDateBadgeInfo {
  label: string;
  status: 'overdue' | 'today' | 'upcoming' | 'done';
  className: string;
  title: string;
}

export function getDueDateBadgeInfo(
  dueDate: string | undefined,
  done: boolean,
  todayYmd: string = formatLocalDateYmd(),
): DueDateBadgeInfo | null {
  const normalized = normalizeDueDate(dueDate);
  if (!normalized) return null;
  const shortMd = normalized.slice(5);

  if (done) {
    return {
      label: shortMd,
      status: 'done',
      className: 'bg-white/8 text-white/40 border-white/10',
      title: `截止日期：${normalized}（已完成）`,
    };
  }

  if (normalized < todayYmd) {
    return {
      label: `逾期 ${shortMd}`,
      status: 'overdue',
      className: 'bg-rose-500/25 text-rose-200 border-rose-400/40',
      title: `已逾期（原定 ${normalized}）`,
    };
  }

  if (normalized === todayYmd) {
    return {
      label: '今天',
      status: 'today',
      className: 'bg-amber-500/25 text-amber-200 border-amber-400/40',
      title: `今日截止（${normalized}）`,
    };
  }

  return {
    label: shortMd,
    status: 'upcoming',
    className: 'bg-sky-500/15 text-sky-200/90 border-sky-400/25',
    title: `截止日期：${normalized}`,
  };
}

/**
 * Cross-track safe helper that passes optional `dueDate` to `addTodo` when supported,
 * and falls back to patching the newly added todo via `updateTodo` if the store only
 * accepts `(text, priority)`.
 */
export function addTodoWithDueDate(
  text: string,
  priority: NonNullable<TodoItem['priority']>,
  dueDate?: string,
): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const normalizedDue = normalizeDueDate(dueDate);
  const store = useDesktopStore.getState();
  const beforeIds = new Set(store.widgetData.todos.map((item) => item.id));

  (store.addTodo as (text: string, priority?: TodoItem['priority'], dueDate?: string) => void)(
    trimmed,
    priority,
    normalizedDue,
  );

  if (normalizedDue) {
    const afterTodos = useDesktopStore.getState().widgetData.todos;
    const created = afterTodos.find((item) => !beforeIds.has(item.id));
    if (created && created.dueDate !== normalizedDue) {
      useDesktopStore.getState().updateTodo(created.id, { dueDate: normalizedDue });
    }
  }
}

/**
 * Cross-track safe helper to clear all completed todos using `clearCompletedTodos()`
 * when present in store, falling back to deleting each completed todo individually.
 */
export function clearCompletedTodosCompat(): void {
  const store = useDesktopStore.getState() as {
    clearCompletedTodos?: () => void;
    widgetData: { todos: TodoItem[] };
    deleteTodo: (id: string) => void;
  };
  if (typeof store.clearCompletedTodos === 'function') {
    store.clearCompletedTodos();
    return;
  }
  const doneIds = store.widgetData.todos.filter((item) => item.done).map((item) => item.id);
  for (const id of doneIds) {
    store.deleteTodo(id);
  }
}
