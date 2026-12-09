import type React from 'react';
import { useState } from 'react';
import { Calendar, Check, CheckCircle2, Circle, Pencil, Trash2, X } from 'lucide-react';
import type { TodoItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { handleRoleButtonKeyDown } from '../widgetShared';
import { PRIORITY_META, getDueDateBadgeInfo, normalizeDueDate } from './todoConstants';

export interface TodoItemRowProps {
  todo: TodoItem;
  todayYmd: string;
  variant: 'card' | 'popover';
  onToggle: (id: string) => void;
  onUpdate: (id: string, patch: Partial<TodoItem>) => void;
  onDelete: (id: string) => void;
}

export const TodoItemRow: React.FC<TodoItemRowProps> = ({
  todo,
  todayYmd,
  variant,
  onToggle,
  onUpdate,
  onDelete,
}) => {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(todo.text);
  const [editPriority, setEditPriority] = useState<NonNullable<TodoItem['priority']>>(
    todo.priority ?? 'medium',
  );
  const [editDueDate, setEditDueDate] = useState(todo.dueDate ?? '');

  const p = todo.priority ?? 'medium';
  const dueBadge = getDueDateBadgeInfo(todo.dueDate, todo.done, todayYmd);

  const startEdit = () => {
    setEditText(todo.text);
    setEditPriority(todo.priority ?? 'medium');
    setEditDueDate(todo.dueDate ?? '');
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
  };

  const commitEdit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = editText.trim();
    if (!trimmed) return;
    onUpdate(todo.id, {
      text: trimmed,
      priority: editPriority,
      dueDate: normalizeDueDate(editDueDate),
    });
    setEditing(false);
  };

  if (editing) {
    return (
      <form
        onSubmit={commitEdit}
        className="rounded-xl bg-white/12 border border-sky-400/40 p-1.5 space-y-1.5"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setEditPriority((prev) => PRIORITY_META[prev].next)}
            title={`优先级：${PRIORITY_META[editPriority].label}（点击切换）`}
            aria-label={`编辑优先级：${PRIORITY_META[editPriority].label}`}
            className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] border transition cursor-pointer ${PRIORITY_META[editPriority].badgeClass}`}
          >
            {PRIORITY_META[editPriority].label}
          </button>
          <input
            type="text"
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isImeComposing(e)) {
                e.preventDefault();
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                cancelEdit();
              }
            }}
            aria-label="编辑待办内容"
            className="flex-1 min-w-0 bg-black/25 border border-white/15 rounded-md px-2 py-0.5 text-[11px] text-white focus:outline-none focus:border-sky-400"
          />
        </div>

        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 min-w-0">
            <Calendar className="w-3 h-3 text-white/55 shrink-0" />
            <input
              type="date"
              value={editDueDate}
              onChange={(e) => setEditDueDate(e.target.value)}
              aria-label="截止日期"
              className="bg-black/25 border border-white/15 rounded px-1.5 py-0.5 text-[10px] text-white/90 focus:outline-none focus:border-sky-400 max-w-[122px]"
            />
            {editDueDate && (
              <button
                type="button"
                onClick={() => setEditDueDate('')}
                className="p-0.5 rounded text-white/55 hover:text-rose-300 transition cursor-pointer"
                title="清除截止日期"
                aria-label="清除截止日期"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={cancelEdit}
              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-white/80 transition cursor-pointer"
              aria-label="取消编辑"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!editText.trim()}
              className="px-2 py-0.5 rounded bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-[10px] font-medium text-white transition cursor-pointer"
              aria-label="保存待办"
            >
              保存
            </button>
          </div>
        </div>
      </form>
    );
  }

  if (variant === 'popover') {
    return (
      <div className="group flex items-start gap-2 rounded-xl px-2.5 py-2 bg-white/6 hover:bg-white/12 transition">
        <button
          type="button"
          onClick={() => onToggle(todo.id)}
          className="mt-0.5 shrink-0 text-white/75 hover:text-sky-300 transition cursor-pointer"
          aria-label={todo.done ? '标记未完成' : '标记完成'}
        >
          {todo.done ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          ) : (
            <Circle className="w-4 h-4" />
          )}
        </button>

        <div className="flex-1 min-w-0">
          <span
            role="button"
            tabIndex={0}
            onClick={() => onToggle(todo.id)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              startEdit();
            }}
            onKeyDown={(e) => handleRoleButtonKeyDown(e, () => onToggle(todo.id))}
            className={`block text-xs leading-relaxed cursor-pointer select-none break-words ${
              todo.done ? 'line-through text-white/45' : 'text-white/95'
            }`}
            title="单击切换完成，双击编辑"
          >
            {todo.text}
          </span>
          {dueBadge && (
            <span
              className={`mt-1 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full border text-[9px] leading-tight ${dueBadge.className}`}
              title={dueBadge.title}
            >
              <Calendar className="w-2.5 h-2.5" />
              {dueBadge.label}
            </span>
          )}
        </div>

        <span
          className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_META[p].dotClass}`}
          title={`优先级：${PRIORITY_META[p].label}`}
        />
        <button
          type="button"
          onClick={startEdit}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-white/50 hover:text-sky-300 transition cursor-pointer shrink-0 mt-0.5"
          title="编辑待办"
          aria-label="编辑待办"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onDelete(todo.id)}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-white/45 hover:text-rose-400 transition cursor-pointer shrink-0 mt-0.5"
          aria-label="删除待办"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="group flex items-center gap-1.5 rounded-lg px-1.5 py-1 bg-white/6 hover:bg-white/12 transition">
      <button
        type="button"
        onClick={() => onToggle(todo.id)}
        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 transition cursor-pointer ${
          todo.done
            ? 'bg-emerald-400 border-emerald-400 text-slate-950'
            : 'border-white/50 hover:border-sky-300'
        }`}
        aria-label={todo.done ? '取消完成' : '标记完成'}
      >
        {todo.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
      </button>

      <div className="flex-1 min-w-0 flex items-center gap-1">
        <span
          role="button"
          tabIndex={0}
          onClick={() => onToggle(todo.id)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            startEdit();
          }}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, () => onToggle(todo.id))}
          className={`flex-1 min-w-0 text-[11px] truncate cursor-pointer ${
            todo.done ? 'line-through text-white/45' : 'text-white/92'
          }`}
          title={`${todo.text}（双击编辑）`}
        >
          {todo.text}
        </span>
        {dueBadge && (
          <span
            className={`shrink-0 px-1 py-0 rounded border text-[9px] leading-tight ${dueBadge.className}`}
            title={dueBadge.title}
          >
            {dueBadge.label}
          </span>
        )}
      </div>

      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_META[p].dotClass}`}
        title={`优先级：${PRIORITY_META[p].label}`}
      />
      <button
        type="button"
        onClick={startEdit}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-white/45 hover:text-sky-300 transition cursor-pointer shrink-0"
        title="编辑待办"
        aria-label="编辑待办"
      >
        <Pencil className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={() => onDelete(todo.id)}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-white/45 hover:text-rose-400 transition cursor-pointer shrink-0"
        aria-label="删除"
      >
        <Trash2 className="w-3 h-3" />
      </button>
    </div>
  );
};
