import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Eraser,
  ListTodo,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { TodoItem } from '@/types';
import { formatWeekday, getLunarDate, type LunarDateInfo } from '@/utils/lunar';
import { resolveZonedTime } from './world-clock/worldClockUtils';
import { ActionPopover } from './ActionPopover';
import {
  PRIORITY_META,
  addTodoWithDueDate,
  clearCompletedTodosCompat,
  formatLocalDateYmd,
} from './todo/todoConstants';
import { TodoItemRow } from './todo/TodoItemRow';

export interface CalendarTodoPopoverProps {
  open: boolean;
  onClose: () => void;
  onBackdropClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  anchorEl: HTMLElement | null;
  /** Optional IANA timezone (or 'local') for determining 'today' in the calendar */
  timezone?: string;
  /** Optional region/timezone label shown in header badge */
  timezoneLabel?: string;
}

function getTodayDateForTimezone(timezone?: string): Date {
  const now = new Date();
  if (!timezone || timezone === 'local') {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  }
  const zoned = resolveZonedTime(now, timezone, true, false);
  return new Date(zoned.year, zoned.month - 1, zoned.day, 12, 0, 0);
}

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** 24 Solar Terms minute offsets from 1900-01-06 02:05 UTC (standard astronomical approximation 1900-2100) */
const SOLAR_TERM_NAMES = [
  '小寒',
  '大寒',
  '立春',
  '雨水',
  '惊蛰',
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至',
] as const;

const SOLAR_TERM_INFO = [
  0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693, 263343,
  285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758,
] as const;

function getSolarTerm(year: number, month1To12: number, day: number): string | null {
  if (year < 1900 || year > 2100) return null;
  const baseEpoch = Date.UTC(1900, 0, 6, 2, 5);
  const idxA = (month1To12 - 1) * 2;
  const idxB = idxA + 1;

  for (const idx of [idxA, idxB]) {
    const ms = 31556925974.7 * (year - 1900) + SOLAR_TERM_INFO[idx] * 60_000 + baseEpoch;
    const termDate = new Date(ms);
    if (termDate.getUTCDate() === day) {
      return SOLAR_TERM_NAMES[idx];
    }
  }
  return null;
}

const SOLAR_HOLIDAYS: Record<string, string> = {
  '1-1': '元旦',
  '2-14': '情人节',
  '3-8': '妇女节',
  '4-1': '愚人节',
  '5-1': '劳动节',
  '5-4': '青年节',
  '6-1': '儿童节',
  '7-1': '建党节',
  '8-1': '建军节',
  '9-10': '教师节',
  '10-1': '国庆节',
  '12-24': '平安夜',
  '12-25': '圣诞节',
};

const LUNAR_FESTIVALS: Record<string, string> = {
  '1-1': '春节',
  '1-15': '元宵节',
  '2-2': '龙抬头',
  '5-5': '端午节',
  '7-7': '七夕',
  '7-15': '中元节',
  '8-15': '中秋节',
  '9-9': '重阳节',
  '12-8': '腊八节',
  '12-23': '小年',
};

function getLunarFestival(date: Date, lunar: LunarDateInfo): string | null {
  if (!lunar.isLeap) {
    const hit = LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`];
    if (hit) return hit;
    // Check New Year's Eve (除夕): tomorrow is Lunar 1-1
    if (lunar.month === 12 && (lunar.day === 29 || lunar.day === 30)) {
      const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      const nextLunar = getLunarDate(tomorrow);
      if (nextLunar.month === 1 && nextLunar.day === 1) {
        return '除夕';
      }
    }
  }
  return null;
}

interface CalendarCellData {
  date: Date;
  key: string;
  inCurrentMonth: boolean;
  isToday: boolean;
  isWeekend: boolean;
  lunar: LunarDateInfo;
  festival: string | null;
  solarTerm: string | null;
  subLabel: string;
  subHighlight: 'festival' | 'term' | 'lunar-milestone' | 'normal';
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function buildMonthGrid(viewYear: number, viewMonth0: number, today: Date): CalendarCellData[] {
  const firstDay = new Date(viewYear, viewMonth0, 1);
  // Monday-first index (0 = Mon ... 6 = Sun)
  const startWeekday = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(viewYear, viewMonth0, 1 - startWeekday);

  const cells: CalendarCellData[] = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i,
    );
    const y = cellDate.getFullYear();
    const m1 = cellDate.getMonth() + 1;
    const d = cellDate.getDate();
    const lunar = getLunarDate(cellDate);
    const lunarFest = getLunarFestival(cellDate, lunar);
    const solarFest = SOLAR_HOLIDAYS[`${m1}-${d}`] ?? null;
    const festival = lunarFest ?? solarFest;
    const solarTerm = getSolarTerm(y, m1, d);

    let subLabel = lunar.dayText;
    let subHighlight: CalendarCellData['subHighlight'] = 'normal';

    if (festival) {
      subLabel = festival;
      subHighlight = 'festival';
    } else if (solarTerm) {
      subLabel = solarTerm;
      subHighlight = 'term';
    } else if (lunar.day === 1) {
      subLabel = lunar.monthText;
      subHighlight = 'lunar-milestone';
    } else if (lunar.day === 15) {
      subLabel = '十五';
      subHighlight = 'lunar-milestone';
    }

    const dow = cellDate.getDay();
    cells.push({
      date: cellDate,
      key: `${y}-${String(m1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      inCurrentMonth: cellDate.getMonth() === viewMonth0,
      isToday: isSameDay(cellDate, today),
      isWeekend: dow === 0 || dow === 6,
      lunar,
      festival,
      solarTerm,
      subLabel,
      subHighlight,
    });
  }
  return cells;
}

export const CalendarTodoPopover: React.FC<CalendarTodoPopoverProps> = ({
  open,
  onClose,
  onBackdropClick,
  anchorEl,
  timezone,
  timezoneLabel,
}) => {
  const todos = useDesktopStore((s) => s.widgetData.todos);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);
  const updateTodo = useDesktopStore((s) => s.updateTodo);
  const deleteTodo = useDesktopStore((s) => s.deleteTodo);

  const [today, setToday] = useState(() => getTodayDateForTimezone(timezone));
  const [viewYear, setViewYear] = useState(() => today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => today.getMonth());
  const [selectedDate, setSelectedDate] = useState<Date>(() => today);
  const [filterBySelectedDate, setFilterBySelectedDate] = useState(false);
  const [todoInput, setTodoInput] = useState('');
  const [priority, setPriority] = useState<NonNullable<TodoItem['priority']>>('medium');

  useEffect(() => {
    if (!open) return;
    const nextToday = getTodayDateForTimezone(timezone);
    setToday(nextToday);
    setViewYear(nextToday.getFullYear());
    setViewMonth(nextToday.getMonth());
    setSelectedDate(nextToday);
  }, [open, timezone]);

  const todayYmd = useMemo(() => formatLocalDateYmd(today), [today]);
  const selectedYmd = useMemo(() => formatLocalDateYmd(selectedDate), [selectedDate]);

  const cells = useMemo(
    () => buildMonthGrid(viewYear, viewMonth, today),
    [viewYear, viewMonth, today],
  );

  const todosByDate = useMemo(() => {
    const map = new Map<string, { total: number; pending: number; hasHigh: boolean }>();
    for (const todo of todos) {
      if (!todo.dueDate) continue;
      const prev = map.get(todo.dueDate) ?? { total: 0, pending: 0, hasHigh: false };
      prev.total += 1;
      if (!todo.done) {
        prev.pending += 1;
        if (todo.priority === 'high') {
          prev.hasHigh = true;
        }
      }
      map.set(todo.dueDate, prev);
    }
    return map;
  }, [todos]);

  const selectedCell = useMemo(
    () =>
      cells.find((c) => isSameDay(c.date, selectedDate)) ??
      cells.find((c) => c.isToday) ??
      cells[0],
    [cells, selectedDate],
  );

  const isViewingTodayMonth = viewYear === today.getFullYear() && viewMonth === today.getMonth();

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => Math.max(1901, y - 1));
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => Math.min(2099, y + 1));
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleJumpToday = () => {
    const nextToday = getTodayDateForTimezone(timezone);
    setToday(nextToday);
    setViewYear(nextToday.getFullYear());
    setViewMonth(nextToday.getMonth());
    setSelectedDate(nextToday);
  };

  const handleAddTodo = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = todoInput.trim();
    if (!trimmed) return;
    addTodoWithDueDate(trimmed, priority, filterBySelectedDate ? selectedYmd : undefined);
    setTodoInput('');
  };

  const visibleTodos = useMemo(() => {
    if (!filterBySelectedDate) return todos;
    return todos.filter((todo) => todo.dueDate === selectedYmd);
  }, [todos, filterBySelectedDate, selectedYmd]);

  const pendingCount = useMemo(() => visibleTodos.filter((t) => !t.done).length, [visibleTodos]);
  const completedCount = useMemo(() => todos.filter((t) => t.done).length, [todos]);

  return (
    <ActionPopover
      open={open}
      onClose={onClose}
      onBackdropClick={onBackdropClick}
      anchorEl={anchorEl}
      width={620}
      maxHeight={480}
      preferPlacement="bottom-center"
      offset={14}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/12 bg-white/[0.03] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarIcon className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-sm font-semibold tracking-wide shrink-0">
            {viewYear}年 {viewMonth + 1}月
          </span>
          {timezoneLabel && (
            <span
              data-testid="calendar-timezone-badge"
              className="px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-200 border border-sky-400/25 text-[10px] font-medium truncate max-w-[120px]"
            >
              {timezoneLabel}
            </span>
          )}
          {selectedCell && (
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-white/65 ml-1">
              <span>·</span>
              <span>
                {selectedCell.lunar.ganZhiYear}({selectedCell.lunar.zodiac})年{' '}
                {selectedCell.lunar.shortText}
              </span>
              {(selectedCell.festival || selectedCell.solarTerm) && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/25 text-[10px]">
                  <Sparkles className="w-2.5 h-2.5 inline mr-0.5 -mt-0.5" />
                  {[selectedCell.festival, selectedCell.solarTerm].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(!isViewingTodayMonth || !isSameDay(selectedDate, today)) && (
            <button
              type="button"
              onClick={handleJumpToday}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 border border-sky-400/25 text-[11px] font-medium transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>回到今天</span>
            </button>
          )}
          <div className="flex items-center bg-white/8 rounded-lg p-0.5 border border-white/10">
            <button
              type="button"
              onClick={handlePrevMonth}
              className="p-1 rounded-md hover:bg-white/15 text-white/80 hover:text-white transition cursor-pointer"
              aria-label="上个月"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleNextMonth}
              className="p-1 rounded-md hover:bg-white/15 text-white/80 hover:text-white transition cursor-pointer"
              aria-label="下个月"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="mac-traffic-close ml-1"
            aria-label="关闭万年历浮层"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      {/* Body: Left Lunar Month Calendar + Right Today Todos */}
      <div className="flex-1 min-h-0 flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-white/10 overflow-hidden">
        {/* Left Monthly Calendar */}
        <div className="sm:w-[348px] shrink-0 p-3 flex flex-col justify-between select-none">
          <div className="grid grid-cols-7 gap-1 mb-1.5 text-center">
            {WEEKDAY_HEADERS.map((w, idx) => (
              <div
                key={w}
                className={`text-[11px] font-medium ${
                  idx >= 5 ? 'text-rose-300/80' : 'text-white/55'
                }`}
              >
                {w}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {cells.map((cell) => {
              const isSelected = isSameDay(cell.date, selectedDate);
              const todoStat = todosByDate.get(cell.key);
              let subColor = 'text-white/50';
              if (cell.subHighlight === 'festival') {
                subColor = 'text-rose-300 font-medium';
              } else if (cell.subHighlight === 'term') {
                subColor = 'text-emerald-300 font-medium';
              } else if (cell.subHighlight === 'lunar-milestone') {
                subColor = 'text-sky-300 font-medium';
              }

              return (
                <button
                  key={cell.key}
                  type="button"
                  data-calendar-date={cell.key}
                  data-has-todos={todoStat ? 'true' : undefined}
                  aria-pressed={isSelected && filterBySelectedDate}
                  title={
                    todoStat
                      ? `${cell.key} · ${todoStat.total} 项待办（${todoStat.pending} 项未完成）`
                      : cell.key
                  }
                  onClick={() => {
                    setSelectedDate(cell.date);
                    setFilterBySelectedDate(true);
                    if (!cell.inCurrentMonth) {
                      setViewYear(cell.date.getFullYear());
                      setViewMonth(cell.date.getMonth());
                    }
                  }}
                  className={`relative flex flex-col items-center justify-center rounded-xl py-1 px-0.5 transition cursor-pointer ${
                    cell.isToday && !(isSelected && filterBySelectedDate)
                      ? 'bg-sky-500 text-white shadow-sm shadow-sky-500/40'
                      : isSelected
                        ? 'bg-sky-500/35 text-white ring-1 ring-sky-300/80 shadow-xs'
                        : cell.inCurrentMonth
                          ? 'hover:bg-white/10 text-white/95'
                          : 'opacity-35 hover:opacity-65 text-white/70'
                  }`}
                >
                  <span
                    className={`text-xs font-semibold leading-tight tabular-nums ${
                      !cell.isToday && cell.isWeekend && cell.inCurrentMonth ? 'text-rose-200' : ''
                    }`}
                  >
                    {cell.date.getDate()}
                  </span>
                  <span
                    className={`text-[9px] leading-tight truncate max-w-full px-0.5 ${
                      cell.isToday ? 'text-white/90 font-medium' : subColor
                    }`}
                  >
                    {cell.subLabel}
                  </span>
                  {todoStat && (
                    <span
                      data-testid={`calendar-dot-${cell.key}`}
                      className={`mt-0.5 w-1.5 h-1.5 rounded-full ${
                        todoStat.hasHigh
                          ? 'bg-rose-400'
                          : todoStat.pending > 0
                            ? cell.isToday
                              ? 'bg-amber-200'
                              : 'bg-sky-300'
                            : 'bg-emerald-400/80'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Selected Date Lunar Summary Footer */}
          {selectedCell && (
            <div className="mt-2.5 pt-2 border-t border-white/10 flex items-center justify-between text-[11px] text-white/70">
              <span>
                {selectedCell.date.getMonth() + 1}月{selectedCell.date.getDate()}日{' '}
                {formatWeekday(selectedCell.date)}
              </span>
              <span className="text-white/85">
                农历{selectedCell.lunar.shortText}
                {selectedCell.lunar.day === 1 || selectedCell.lunar.day === 15
                  ? ` · ${selectedCell.lunar.day === 1 ? '朔日' : '望日'}`
                  : ''}
              </span>
            </div>
          )}
        </div>

        {/* Right Linked Todos */}
        <div className="flex-1 min-w-0 p-3 flex flex-col bg-black/15 min-h-[210px]">
          <div className="flex items-center justify-between gap-1.5 mb-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <ListTodo className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="text-xs font-semibold truncate">
                {filterBySelectedDate
                  ? `${selectedDate.getMonth() + 1}月${selectedDate.getDate()}日待办`
                  : '全部待办'}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {filterBySelectedDate ? (
                <button
                  type="button"
                  onClick={() => setFilterBySelectedDate(false)}
                  className="px-1.5 py-0.5 rounded-md bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 text-[10px] transition cursor-pointer"
                >
                  全部待办
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setFilterBySelectedDate(true)}
                  className="px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-white/75 text-[10px] transition cursor-pointer"
                >
                  仅看当日
                </button>
              )}
              {completedCount > 0 && (
                <button
                  type="button"
                  onClick={clearCompletedTodosCompat}
                  className="p-1 rounded-md bg-white/8 hover:bg-rose-500/25 text-white/70 hover:text-rose-200 transition cursor-pointer"
                  title="清除已完成"
                  aria-label="清除已完成"
                >
                  <Eraser className="w-3 h-3" />
                </button>
              )}
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/75">
                {pendingCount > 0 ? `待完成 ${pendingCount}` : '全部完成'}
              </span>
            </div>
          </div>

          <form onSubmit={handleAddTodo} className="space-y-1 mb-2.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPriority((p) => PRIORITY_META[p].next)}
                title={`优先级：${PRIORITY_META[priority].label}（点击切换）`}
                className={`px-1.5 py-1 rounded-lg text-[10px] border transition cursor-pointer shrink-0 ${PRIORITY_META[priority].badgeClass}`}
              >
                {PRIORITY_META[priority].label}
              </button>
              <input
                type="text"
                value={todoInput}
                onChange={(e) => setTodoInput(e.target.value)}
                placeholder={
                  filterBySelectedDate
                    ? `添加到 ${selectedYmd}，回车确认...`
                    : '新增待办，回车添加...'
                }
                className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-lg px-2.5 py-1 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400"
              />
              <button
                type="submit"
                disabled={!todoInput.trim()}
                className="p-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-white transition cursor-pointer shrink-0"
                aria-label="添加待办"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            {filterBySelectedDate && (
              <div className="text-[10px] text-sky-200/80 pl-1">
                新建待办将自动绑定截止日期：{selectedYmd}
              </div>
            )}
          </form>

          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar space-y-1.5 pr-0.5">
            {visibleTodos.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-6 text-[11px] text-white/45">
                <span>{filterBySelectedDate ? `${selectedYmd} 暂无到期任务` : '暂无待办事项'}</span>
                <span className="text-[10px] text-white/35 mt-0.5">
                  在上方输入框快速记下一件事吧
                </span>
              </div>
            ) : (
              visibleTodos.map((todo) => (
                <TodoItemRow
                  key={todo.id}
                  todo={todo}
                  todayYmd={todayYmd}
                  variant="popover"
                  onToggle={toggleTodo}
                  onUpdate={updateTodo}
                  onDelete={deleteTodo}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </ActionPopover>
  );
};
