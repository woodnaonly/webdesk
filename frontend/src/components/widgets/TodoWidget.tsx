import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ListTodo, Plus } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, TodoItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { TodoFullCard } from './todo/TodoFullCard';
import { TodoPopover } from './todo/TodoPopover';
import {
  PRIORITY_META,
  addTodoWithDueDate,
  clearCompletedTodosCompat,
  type TodoFilter,
} from './todo/todoConstants';
import { stopPointer } from './widgetShared';

export interface TodoWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const TodoWidget: React.FC<TodoWidgetProps> = ({ item }) => {
  const { t } = useI18n();
  const todos = useDesktopStore((s) => s.widgetData.todos);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);
  const updateTodo = useDesktopStore((s) => s.updateTodo);
  const deleteTodo = useDesktopStore((s) => s.deleteTodo);

  const cardTitle =
    typeof item.config?.title === 'string' && item.config.title.trim()
      ? item.config.title.trim()
      : t('widget.todo');
  const hideCompleted = Boolean(item.config?.hideCompleted);
  const filterPriority =
    item.config?.filterPriority === 'high' ||
    item.config?.filterPriority === 'medium' ||
    item.config?.filterPriority === 'low'
      ? item.config.filterPriority
      : 'all';

  const [inputValue, setInputValue] = useState('');
  const [dueDateInput, setDueDateInput] = useState('');
  const [priority, setPriority] = useState<NonNullable<TodoItem['priority']>>('medium');
  const [filter, setFilter] = useState<TodoFilter>('all');
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const [quickAdding, setQuickAdding] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  const openPopover = () => {
    setPopoverAnchorEl(cardRef.current);
    setPopoverOpen(true);
  };

  const baseScopedTodos = useMemo(() => {
    if (filterPriority === 'high') {
      return todos.filter((todo) => todo.priority === 'high');
    }
    if (filterPriority === 'medium') {
      return todos.filter(
        (todo) => todo.priority === 'high' || (todo.priority ?? 'medium') === 'medium',
      );
    }
    if (filterPriority === 'low') {
      return todos.filter((todo) => todo.priority === 'low');
    }
    return todos;
  }, [todos, filterPriority]);

  const stats = useMemo(() => {
    const total = baseScopedTodos.length;
    const completed = baseScopedTodos.filter((todo) => todo.done).length;
    const pending = total - completed;
    const progress = total === 0 ? 0 : Math.round((completed / total) * 100);
    return { total, completed, pending, progress };
  }, [baseScopedTodos]);

  const filteredTodos = useMemo(() => {
    let list = baseScopedTodos;
    if (filter === 'active' || (filter === 'all' && hideCompleted)) {
      list = list.filter((todo) => !todo.done);
    } else if (filter === 'done') {
      list = list.filter((todo) => todo.done);
    }
    return list;
  }, [baseScopedTodos, filter, hideCompleted]);

  const pendingTodos = useMemo(
    () => baseScopedTodos.filter((todo) => !todo.done),
    [baseScopedTodos],
  );

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    addTodoWithDueDate(trimmed, priority, dueDateInput || undefined);
    setInputValue('');
    setDueDateInput('');
    setQuickAdding(false);
  };

  const handleClearCompleted = () => {
    clearCompletedTodosCompat();
  };

  const cyclePriority = () => {
    setPriority((prev) => PRIORITY_META[prev].next);
  };

  const isCompactSize = item.size === '1x1' || item.size === '2x1' || item.size === '1x2';
  const popoverNode = isCompactSize ? (
    <TodoPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={popoverAnchorEl}
      cardTitle={cardTitle}
      completedCount={stats.completed}
      totalCount={stats.total}
      progress={stats.progress}
      filter={filter}
      onFilterChange={setFilter}
      todos={filteredTodos}
      inputValue={inputValue}
      dueDateInput={dueDateInput}
      priority={priority}
      onInputChange={setInputValue}
      onDueDateInputChange={setDueDateInput}
      onCyclePriority={cyclePriority}
      onSubmit={handleSubmit}
      onToggleTodo={toggleTodo}
      onUpdateTodo={updateTodo}
      onDeleteTodo={deleteTodo}
      onClearCompleted={handleClearCompleted}
    />
  ) : null;

  // 1x1: Compact badge tile -> click opens ActionPopover
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openPopover();
            }
          }}
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-sky-500/80 to-blue-700/85 text-white hover:brightness-110 transition cursor-pointer p-1.5"
          title={`${cardTitle}：${stats.pending} 项未完成`}
        >
          <div className="relative">
            <ListTodo className="w-6 h-6 drop-shadow-sm" />
            {stats.pending > 0 && (
              <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[10px] font-bold flex items-center justify-center shadow">
                {stats.pending > 99 ? '99+' : stats.pending}
              </span>
            )}
          </div>
          <span className="text-[10px] font-medium text-white/90 leading-none">
            {stats.pending > 0 ? `${stats.pending} 待办` : '已完成'}
          </span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x1: Compact horizontal strip showing next tasks + quick add + ActionPopover
  if (item.size === '2x1') {
    const visibleItems = (pendingTodos.length > 0 ? pendingTodos : filteredTodos).slice(0, 2);
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col justify-between bg-slate-900/58 text-white px-2.5 py-2 select-none"
        >
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={openPopover}
              className="flex items-center gap-1 text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer min-w-0"
              title="原位展开待办清单"
            >
              <ListTodo className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{cardTitle}</span>
              <span className="text-[10px] font-normal text-white/65 shrink-0">
                {stats.completed}/{stats.total}
              </span>
            </button>
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => {
                if (focusTimerRef.current !== null) {
                  window.clearTimeout(focusTimerRef.current);
                  focusTimerRef.current = null;
                }
                const nextQuickAdding = !quickAdding;
                setQuickAdding(nextQuickAdding);
                if (nextQuickAdding) {
                  focusTimerRef.current = window.setTimeout(() => {
                    focusTimerRef.current = null;
                    inputRef.current?.focus();
                  }, 0);
                }
              }}
              className="p-0.5 rounded bg-white/12 hover:bg-white/22 text-white/85 transition cursor-pointer shrink-0"
              title="快速添加"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {quickAdding ? (
            <form
              onSubmit={handleSubmit}
              onPointerDown={stopPointer}
              className="flex items-center gap-1"
            >
              <input
                ref={inputRef}
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isImeComposing(e)) {
                    e.preventDefault();
                    return;
                  }
                  if (e.key === 'Escape') setQuickAdding(false);
                }}
                placeholder="输入待办..."
                className="flex-1 min-w-0 bg-white/12 border border-white/20 rounded px-1.5 py-0.5 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400"
              />
              <button
                type="submit"
                className="px-1.5 py-0.5 rounded bg-sky-500 text-[10px] font-medium hover:bg-sky-400 cursor-pointer"
              >
                添
              </button>
            </form>
          ) : visibleItems.length === 0 ? (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={openPopover}
              className="text-left text-[11px] text-white/60 truncate cursor-pointer"
            >
              全部完成，点击查看或新增
            </button>
          ) : (
            <div className="space-y-0.5 overflow-hidden">
              {visibleItems.map((todo) => (
                <button
                  key={todo.id}
                  type="button"
                  onPointerDown={stopPointer}
                  onClick={() => toggleTodo(todo.id)}
                  className="w-full flex items-center gap-1.5 text-left group cursor-pointer"
                >
                  <span
                    className={`w-3 h-3 rounded-full border flex items-center justify-center shrink-0 transition ${
                      todo.done
                        ? 'bg-emerald-400 border-emerald-400 text-slate-900'
                        : 'border-white/50 group-hover:border-sky-300'
                    }`}
                  >
                    {todo.done && <Check className="w-2 h-2 stroke-[3]" />}
                  </span>
                  <span
                    className={`text-[11px] truncate ${
                      todo.done ? 'line-through text-white/45' : 'text-white/92'
                    }`}
                  >
                    {todo.text}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        {popoverNode}
      </>
    );
  }

  // 1x2: Vertical compact card
  if (item.size === '1x2') {
    const visibleItems = (pendingTodos.length > 0 ? pendingTodos : filteredTodos).slice(0, 4);
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col bg-slate-900/58 text-white p-2 select-none"
        >
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={openPopover}
            className="flex flex-col items-center gap-0.5 pb-1.5 border-b border-white/12 cursor-pointer"
          >
            <ListTodo className="w-4 h-4 text-sky-400" />
            <span className="text-[10px] font-semibold">
              {stats.completed}/{stats.total}
            </span>
          </button>

          <div className="h-1 w-full rounded-full bg-white/12 overflow-hidden my-1.5 shrink-0">
            <div
              className="h-full bg-sky-400 transition-all duration-300"
              style={{ width: `${stats.progress}%` }}
            />
          </div>

          <div
            className="flex-1 overflow-y-auto desktop-scrollbar space-y-1.5"
            onPointerDown={stopPointer}
          >
            {visibleItems.map((todo) => (
              <button
                key={todo.id}
                type="button"
                onClick={() => toggleTodo(todo.id)}
                className="w-full text-left flex items-start gap-1 cursor-pointer"
                title={todo.text}
              >
                <span
                  className={`mt-0.5 w-2.5 h-2.5 rounded-full border shrink-0 ${
                    todo.done ? 'bg-emerald-400 border-emerald-400' : 'border-white/55'
                  }`}
                />
                <span
                  className={`text-[10px] leading-tight line-clamp-2 ${
                    todo.done ? 'line-through text-white/45' : 'text-white/90'
                  }`}
                >
                  {todo.text}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={openPopover}
            className="mt-1 w-full py-0.5 rounded bg-white/12 hover:bg-white/22 text-[10px] flex items-center justify-center gap-0.5 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x2 and 4x2: Full interactive list
  return (
    <TodoFullCard
      cardRef={cardRef}
      isWide={item.size === '4x2'}
      cardTitle={cardTitle}
      completedCount={stats.completed}
      totalCount={stats.total}
      progress={stats.progress}
      filter={filter}
      onFilterChange={setFilter}
      priority={priority}
      onCyclePriority={cyclePriority}
      inputValue={inputValue}
      onInputChange={setInputValue}
      dueDateInput={dueDateInput}
      onDueDateInputChange={setDueDateInput}
      onSubmit={handleSubmit}
      filteredTodos={filteredTodos}
      onToggleTodo={toggleTodo}
      onUpdateTodo={updateTodo}
      onDeleteTodo={deleteTodo}
      onClearCompleted={handleClearCompleted}
    />
  );
};

export default TodoWidget;
