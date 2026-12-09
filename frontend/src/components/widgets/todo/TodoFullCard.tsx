import type React from 'react';
import { useState } from 'react';
import { Calendar, Eraser, ListTodo, Plus, X } from 'lucide-react';
import type { TodoItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { stopPointer } from '../widgetShared';
import {
  PRIORITY_META,
  TODO_FILTER_TABS,
  formatLocalDateYmd,
  type TodoFilter,
} from './todoConstants';
import { TodoItemRow } from './TodoItemRow';

export interface TodoFullCardProps {
  cardRef: React.RefObject<HTMLDivElement | null>;
  isWide: boolean;
  cardTitle: string;
  completedCount: number;
  totalCount: number;
  progress: number;
  filter: TodoFilter;
  onFilterChange: (filter: TodoFilter) => void;
  priority: NonNullable<TodoItem['priority']>;
  onCyclePriority: () => void;
  inputValue: string;
  onInputChange: (value: string) => void;
  dueDateInput: string;
  onDueDateInputChange: (value: string) => void;
  onSubmit: (e?: React.FormEvent) => void;
  filteredTodos: readonly TodoItem[];
  onToggleTodo: (id: string) => void;
  onUpdateTodo: (id: string, patch: Partial<TodoItem>) => void;
  onDeleteTodo: (id: string) => void;
  onClearCompleted: () => void;
}

export const TodoFullCard: React.FC<TodoFullCardProps> = ({
  cardRef,
  isWide,
  cardTitle,
  completedCount,
  totalCount,
  progress,
  filter,
  onFilterChange,
  priority,
  onCyclePriority,
  inputValue,
  onInputChange,
  dueDateInput,
  onDueDateInputChange,
  onSubmit,
  filteredTodos,
  onToggleTodo,
  onUpdateTodo,
  onDeleteTodo,
  onClearCompleted,
}) => {
  const [showDatePicker, setShowDatePicker] = useState(false);
  const todayYmd = formatLocalDateYmd();

  const filterTabs = (
    <div
      className="flex items-center gap-0.5 bg-white/10 rounded-lg p-0.5 shrink-0"
      onPointerDown={stopPointer}
    >
      {TODO_FILTER_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onFilterChange(tab.id)}
          title={tab.title}
          className={`px-1.5 py-0.5 rounded-md text-[10px] transition cursor-pointer ${
            filter === tab.id
              ? 'bg-sky-500 text-white font-medium'
              : 'text-white/70 hover:text-white'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );

  return (
    <div
      ref={cardRef}
      className="w-full h-full flex flex-col bg-slate-900/58 text-white p-2.5 select-none"
    >
      <div className="flex items-center justify-between gap-1.5 mb-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <ListTodo className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold truncate">{cardTitle}</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/14 text-white/80 shrink-0">
            {completedCount}/{totalCount}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0" onPointerDown={stopPointer}>
          {completedCount > 0 && (
            <button
              type="button"
              onClick={onClearCompleted}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-white/8 hover:bg-rose-500/25 text-[10px] text-white/75 hover:text-rose-200 transition cursor-pointer"
              title="清除已完成待办"
            >
              <Eraser className="w-2.5 h-2.5" />
              <span>清除已完成</span>
            </button>
          )}
          {isWide && filterTabs}
        </div>
      </div>

      <div className="h-1 w-full rounded-full bg-white/12 overflow-hidden mb-1.5 shrink-0">
        <div
          className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
          style={{ width: `${progress}%` }}
        />
      </div>

      {!isWide && (
        <div className="flex items-center justify-between gap-1 mb-1.5 shrink-0">{filterTabs}</div>
      )}

      <form
        onSubmit={(e) => {
          onSubmit(e);
          setShowDatePicker(false);
        }}
        onPointerDown={stopPointer}
        className="space-y-1 mb-1.5 shrink-0"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCyclePriority}
            title={`优先级：${PRIORITY_META[priority].label}（点击切换）`}
            className={`shrink-0 px-1.5 py-1 rounded-md text-[10px] border transition cursor-pointer ${PRIORITY_META[priority].badgeClass}`}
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
            placeholder="添加待办..."
            className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-md px-2 py-1 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400/80"
          />
          <button
            type="button"
            onClick={() => setShowDatePicker((v) => !v)}
            className={`shrink-0 p-1 rounded-md border transition cursor-pointer ${
              dueDateInput || showDatePicker
                ? 'bg-sky-500/25 border-sky-400/40 text-sky-200'
                : 'bg-white/8 border-white/12 text-white/65 hover:text-white'
            }`}
            title={dueDateInput ? `截止日期：${dueDateInput}` : '设置截止日期'}
            aria-label="设置新待办截止日期"
          >
            <Calendar className="w-3 h-3" />
          </button>
          <button
            type="submit"
            className="shrink-0 p-1 rounded-md bg-sky-500/90 hover:bg-sky-400 text-white transition cursor-pointer"
            aria-label="添加待办"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {(showDatePicker || dueDateInput) && (
          <div className="flex items-center gap-1.5 text-[10px] text-white/75">
            <span className="shrink-0">截止</span>
            <input
              type="date"
              value={dueDateInput}
              onChange={(e) => onDueDateInputChange(e.target.value)}
              aria-label="新待办截止日期"
              className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded px-1.5 py-0.5 text-[10px] text-white focus:outline-none focus:border-sky-400"
            />
            {dueDateInput && (
              <button
                type="button"
                onClick={() => {
                  onDueDateInputChange('');
                  setShowDatePicker(false);
                }}
                className="p-0.5 rounded hover:bg-white/15 text-white/60 hover:text-white cursor-pointer"
                aria-label="清除新待办截止日期"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </form>

      <div
        className="flex-1 min-h-0 overflow-y-auto mac-scrollbar space-y-1 pr-0.5"
        onPointerDown={stopPointer}
      >
        {filteredTodos.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[11px] text-white/45">
            {filter === 'done' ? '暂无已完成事项' : '暂无待办事项'}
          </div>
        ) : (
          filteredTodos.map((todo) => (
            <TodoItemRow
              key={todo.id}
              todo={todo}
              todayYmd={todayYmd}
              variant="card"
              onToggle={onToggleTodo}
              onUpdate={onUpdateTodo}
              onDelete={onDeleteTodo}
            />
          ))
        )}
      </div>
    </div>
  );
};
