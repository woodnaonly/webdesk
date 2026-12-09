import type React from 'react';
import { useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, Circle, ListTodo, Plus, Trash2, X } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, TodoItem } from '@/types';
import { ActionPopover } from './ActionPopover';
import { stopPointer } from './widgetShared';

export interface TodoWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

type TodoFilter = 'all' | 'active' | 'done';

const PRIORITY_META: Record<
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

export const TodoWidget: React.FC<TodoWidgetProps> = ({ item }) => {
  const todos = useDesktopStore((s) => s.widgetData.todos);
  const addTodo = useDesktopStore((s) => s.addTodo);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);
  const deleteTodo = useDesktopStore((s) => s.deleteTodo);

  const cardTitle =
    typeof item.config?.title === 'string' && item.config.title.trim()
      ? item.config.title.trim()
      : '待办清单';
  const hideCompleted = Boolean(item.config?.hideCompleted);
  const filterPriority =
    item.config?.filterPriority === 'high' ||
    item.config?.filterPriority === 'medium' ||
    item.config?.filterPriority === 'low'
      ? item.config.filterPriority
      : 'all';

  const [inputValue, setInputValue] = useState('');
  const [priority, setPriority] = useState<NonNullable<TodoItem['priority']>>('medium');
  const [filter, setFilter] = useState<TodoFilter>('all');
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [quickAdding, setQuickAdding] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const baseScopedTodos = useMemo(() => {
    if (filterPriority === 'high') {
      return todos.filter((t) => t.priority === 'high');
    }
    if (filterPriority === 'medium') {
      return todos.filter((t) => t.priority === 'high' || (t.priority ?? 'medium') === 'medium');
    }
    if (filterPriority === 'low') {
      return todos.filter((t) => t.priority === 'low');
    }
    return todos;
  }, [todos, filterPriority]);

  const stats = useMemo(() => {
    const total = baseScopedTodos.length;
    const completed = baseScopedTodos.filter((t) => t.done).length;
    const pending = total - completed;
    const progress = total === 0 ? 0 : Math.round((completed / total) * 100);
    return { total, completed, pending, progress };
  }, [baseScopedTodos]);

  const filteredTodos = useMemo(() => {
    let list = baseScopedTodos;
    if (filter === 'active' || (filter === 'all' && hideCompleted)) {
      list = list.filter((t) => !t.done);
    } else if (filter === 'done') {
      list = list.filter((t) => t.done);
    }
    return list;
  }, [baseScopedTodos, filter, hideCompleted]);

  const pendingTodos = useMemo(() => baseScopedTodos.filter((t) => !t.done), [baseScopedTodos]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    addTodo(trimmed, priority);
    setInputValue('');
    setQuickAdding(false);
  };

  const cyclePriority = () => {
    setPriority((prev) => PRIORITY_META[prev].next);
  };

  const renderPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      width={400}
      maxHeight={480}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2">
          <ListTodo className="w-4 h-4 text-sky-400" />
          <span className="text-sm font-semibold">{cardTitle}</span>
          <span className="text-xs px-2 py-0.5 rounded-full bg-white/12 text-white/80">
            {stats.completed}/{stats.total}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setPopoverOpen(false)}
          className="mac-traffic-close"
          aria-label="关闭待办浮层"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="px-4 pt-3 pb-2 shrink-0">
        <div className="h-1.5 w-full rounded-full bg-white/12 overflow-hidden mb-3">
          <div
            className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
            style={{ width: `${stats.progress}%` }}
          />
        </div>

        <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={cyclePriority}
            title={`优先级：${PRIORITY_META[priority].label}（点击切换）`}
            className={`shrink-0 px-2 py-1.5 rounded-lg text-xs border transition cursor-pointer ${PRIORITY_META[priority].badgeClass}`}
          >
            {PRIORITY_META[priority].label}
          </button>
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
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
        {baseScopedTodos.length === 0 ? (
          <div className="py-10 text-center text-xs text-white/50">暂无待办事项，先添一条吧</div>
        ) : (
          baseScopedTodos.map((todo) => {
            const p = todo.priority ?? 'medium';
            return (
              <div
                key={todo.id}
                className="group flex items-start gap-2 rounded-xl px-2.5 py-2 bg-white/6 hover:bg-white/12 transition"
              >
                <button
                  type="button"
                  onClick={() => toggleTodo(todo.id)}
                  className="mt-0.5 shrink-0 text-white/75 hover:text-sky-300 transition cursor-pointer"
                  aria-label={todo.done ? '标记未完成' : '标记完成'}
                >
                  {todo.done ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Circle className="w-4 h-4" />
                  )}
                </button>
                <span
                  onClick={() => toggleTodo(todo.id)}
                  className={`flex-1 text-xs leading-relaxed cursor-pointer select-none break-words ${
                    todo.done ? 'line-through text-white/45' : 'text-white/95'
                  }`}
                >
                  {todo.text}
                </span>
                <span
                  className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_META[p].dotClass}`}
                  title={`优先级：${PRIORITY_META[p].label}`}
                />
                <button
                  type="button"
                  onClick={() => deleteTodo(todo.id)}
                  className="opacity-0 group-hover:opacity-100 text-white/45 hover:text-rose-400 transition cursor-pointer shrink-0"
                  aria-label="删除待办"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </ActionPopover>
  );

  // 1x1: Compact badge tile -> click opens ActionPopover
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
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
        {renderPopover()}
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
              onClick={() => setPopoverOpen(true)}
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
                setQuickAdding((v) => !v);
                setTimeout(() => inputRef.current?.focus(), 0);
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
              onClick={() => setPopoverOpen(true)}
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
        {renderPopover()}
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
            onClick={() => setPopoverOpen(true)}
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
            onClick={() => setPopoverOpen(true)}
            className="mt-1 w-full py-0.5 rounded bg-white/12 hover:bg-white/22 text-[10px] flex items-center justify-center gap-0.5 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
        {renderPopover()}
      </>
    );
  }

  // 2x2 and 4x2: Full interactive list
  const isWide = item.size === '4x2';

  return (
    <div
      ref={cardRef}
      className="w-full h-full flex flex-col bg-slate-900/58 text-white p-2.5 select-none"
    >
      <div className="flex items-center justify-between gap-2 mb-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <ListTodo className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold truncate">{cardTitle}</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/14 text-white/80 shrink-0">
            {stats.completed}/{stats.total}
          </span>
        </div>

        {isWide && (
          <div
            className="flex items-center gap-0.5 bg-white/10 rounded-lg p-0.5 shrink-0"
            onPointerDown={stopPointer}
          >
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'active', label: '待办' },
                { id: 'done', label: '已完成' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-2 py-0.5 rounded-md text-[10px] transition cursor-pointer ${
                  filter === tab.id
                    ? 'bg-sky-500 text-white font-medium'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="h-1 w-full rounded-full bg-white/12 overflow-hidden mb-2 shrink-0">
        <div
          className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
          style={{ width: `${stats.progress}%` }}
        />
      </div>

      <form
        onSubmit={handleSubmit}
        onPointerDown={stopPointer}
        className="flex items-center gap-1 mb-2 shrink-0"
      >
        <button
          type="button"
          onClick={cyclePriority}
          title={`优先级：${PRIORITY_META[priority].label}（点击切换）`}
          className={`shrink-0 px-1.5 py-1 rounded-md text-[10px] border transition cursor-pointer ${PRIORITY_META[priority].badgeClass}`}
        >
          {PRIORITY_META[priority].label}
        </button>
        <input
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          placeholder="添加待办..."
          className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-md px-2 py-1 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400/80"
        />
        <button
          type="submit"
          className="shrink-0 p-1 rounded-md bg-sky-500/90 hover:bg-sky-400 text-white transition cursor-pointer"
          aria-label="添加待办"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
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
          filteredTodos.map((todo) => {
            const p = todo.priority ?? 'medium';
            return (
              <div
                key={todo.id}
                className="group flex items-center gap-1.5 rounded-lg px-1.5 py-1 bg-white/6 hover:bg-white/12 transition"
              >
                <button
                  type="button"
                  onClick={() => toggleTodo(todo.id)}
                  className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 transition cursor-pointer ${
                    todo.done
                      ? 'bg-emerald-400 border-emerald-400 text-slate-950'
                      : 'border-white/50 hover:border-sky-300'
                  }`}
                  aria-label={todo.done ? '取消完成' : '标记完成'}
                >
                  {todo.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </button>
                <span
                  onClick={() => toggleTodo(todo.id)}
                  className={`flex-1 min-w-0 text-[11px] truncate cursor-pointer ${
                    todo.done ? 'line-through text-white/45' : 'text-white/92'
                  }`}
                  title={todo.text}
                >
                  {todo.text}
                </span>
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_META[p].dotClass}`}
                  title={`优先级：${PRIORITY_META[p].label}`}
                />
                <button
                  type="button"
                  onClick={() => deleteTodo(todo.id)}
                  className="opacity-0 group-hover:opacity-100 text-white/45 hover:text-rose-400 transition cursor-pointer shrink-0"
                  aria-label="删除"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default TodoWidget;
