import type React from 'react';
import { Calendar, Eraser, ListTodo, Plus, X } from 'lucide-react';
import type { TodoItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { ActionPopover } from '../ActionPopover';
import {
  PRIORITY_META,
  TODO_FILTER_TABS,
  formatLocalDateYmd,
  type TodoFilter,
} from './todoConstants';
import { TodoItemRow } from './TodoItemRow';

export interface TodoPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  cardTitle: string;
  completedCount: number;
  totalCount: number;
  progress: number;
  filter: TodoFilter;
  onFilterChange: (filter: TodoFilter) => void;
  todos: readonly TodoItem[];
  inputValue: string;
  dueDateInput: string;
  priority: NonNullable<TodoItem['priority']>;
  onInputChange: (value: string) => void;
  onDueDateInputChange: (value: string) => void;
  onCyclePriority: () => void;
  onSubmit: (e?: React.FormEvent) => void;
  onToggleTodo: (id: string) => void;
  onUpdateTodo: (id: string, patch: Partial<TodoItem>) => void;
  onDeleteTodo: (id: string) => void;
  onClearCompleted: () => void;
}

export const TodoPopover: React.FC<TodoPopoverProps> = ({
  open,
  onClose,
  anchorEl,
  cardTitle,
  completedCount,
  totalCount,
  progress,
  filter,
  onFilterChange,
  todos,
  inputValue,
  dueDateInput,
  priority,
  onInputChange,
  onDueDateInputChange,
  onCyclePriority,
  onSubmit,
  onToggleTodo,
  onUpdateTodo,
  onDeleteTodo,
  onClearCompleted,
}) => {
  const todayYmd = formatLocalDateYmd();

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={420} maxHeight={520}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2">
          <ListTodo className="w-4 h-4 text-sky-400" />
          <span className="text-sm font-semibold">{cardTitle}</span>
          <span className="text-xs px-2 py-0.5 rounded-full bg-white/12 text-white/80">
            {completedCount}/{totalCount}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {completedCount > 0 && (
            <button
              type="button"
              onClick={onClearCompleted}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/8 hover:bg-rose-500/25 text-[11px] text-white/75 hover:text-rose-200 transition cursor-pointer"
              title="清除已完成待办"
            >
              <Eraser className="w-3 h-3" />
              <span>清除已完成</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="mac-traffic-close"
            aria-label="关闭待办浮层"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <div className="px-4 pt-3 pb-2 shrink-0 space-y-2.5">
        <div className="h-1.5 w-full rounded-full bg-white/12 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-0.5 bg-white/10 rounded-lg p-0.5">
            {TODO_FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onFilterChange(tab.id)}
                title={tab.title}
                className={`px-2.5 py-0.5 rounded-md text-[11px] transition cursor-pointer ${
                  filter === tab.id
                    ? 'bg-sky-500 text-white font-medium'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 text-[11px] text-white/65">
            <Calendar className="w-3 h-3 shrink-0" />
            <input
              type="date"
              value={dueDateInput}
              onChange={(e) => onDueDateInputChange(e.target.value)}
              aria-label="浮层新待办截止日期"
              className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-white focus:outline-none focus:border-sky-400"
            />
            {dueDateInput && (
              <button
                type="button"
                onClick={() => onDueDateInputChange('')}
                className="p-0.5 rounded hover:bg-white/15 text-white/60 hover:text-white cursor-pointer"
                aria-label="清除浮层截止日期"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <form onSubmit={onSubmit} className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCyclePriority}
            title={`优先级：${PRIORITY_META[priority].label}（点击切换）`}
            className={`shrink-0 px-2 py-1.5 rounded-lg text-xs border transition cursor-pointer ${PRIORITY_META[priority].badgeClass}`}
          >
            {PRIORITY_META[priority].label}
          </button>
          <input
            type="text"
            value={inputValue}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isImeComposing(e)) {
                e.preventDefault();
              }
            }}
            placeholder="添加新的待办事项，回车确认..."
            className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400/70"
          />
          <button
            type="submit"
            className="shrink-0 p-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-white transition cursor-pointer"
            aria-label="添加待办"
          >
            <Plus className="w-4 h-4" />
          </button>
        </form>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar px-3 pb-3 space-y-1.5">
        {todos.length === 0 ? (
          <div className="py-10 text-center text-xs text-white/50">
            {filter === 'done' ? '暂无已完成事项' : '暂无待办事项，先添一条吧'}
          </div>
        ) : (
          todos.map((todo) => (
            <TodoItemRow
              key={todo.id}
              todo={todo}
              todayYmd={todayYmd}
              variant="popover"
              onToggle={onToggleTodo}
              onUpdate={onUpdateTodo}
              onDelete={onDeleteTodo}
            />
          ))
        )}
      </div>
    </ActionPopover>
  );
};
