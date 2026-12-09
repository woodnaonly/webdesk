import type React from 'react';
import {
  BarChart3,
  Bell,
  BellOff,
  CheckCircle2,
  Flame,
  ListTodo,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ActionPopover } from '@/components/widgets/ActionPopover';
import type { TodoItem, WidgetData } from '@/types';
import type { PomodoroMode } from '@/utils/pomodoroSync';
import { MODE_META, formatSeconds, type PomodoroHistoryStats } from './pomodoroHelpers';

export interface PomodoroProgressRingProps {
  sizePx: number;
  strokeWidth: number;
  progress: number;
  strokeColor: string;
  children?: React.ReactNode;
}

export const PomodoroProgressRing: React.FC<PomodoroProgressRingProps> = ({
  sizePx,
  strokeWidth,
  progress,
  strokeColor,
  children,
}) => {
  const r = (sizePx - strokeWidth) / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - Math.max(0, Math.min(1, progress)));

  return (
    <div
      className="relative flex items-center justify-center shrink-0"
      style={{ width: sizePx, height: sizePx }}
    >
      <svg width={sizePx} height={sizePx} className="-rotate-90" aria-hidden="true">
        <circle
          cx={sizePx / 2}
          cy={sizePx / 2}
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={sizePx / 2}
          cy={sizePx / 2}
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset] duration-300"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
};

export interface PomodoroStatsPopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  mode: PomodoroMode;
  isRunning: boolean;
  clampedDisplaySec: number;
  progress: number;
  pomodoro: WidgetData['pomodoro'];
  stats: PomodoroHistoryStats;
  unfinishedTodos: readonly TodoItem[];
  boundTodo: TodoItem | null;
  pendingCheckoffTodo: TodoItem | null;
  configMuted: boolean;
  configShowTitle: boolean;
  autoStartNext: boolean;
  notifyDesktop: boolean;
  onClose: () => void;
  onToggleMuted: () => void;
  onToggleShowInTitle: () => void;
  onToggleAutoStartNext: () => void;
  onToggleNotifyDesktop: () => void;
  onSelectBoundTodo: (todoId: string) => void;
  onCompleteBoundTodo: (todoId: string) => void;
  onDismissCheckoff: () => void;
  onToggleRun: () => void;
  onResetTimer: () => void;
  onSkipPhase: () => void;
  onSwitchMode: (mode: PomodoroMode) => void;
  onDurationChange: (
    field: 'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes',
    minutes: number,
  ) => void;
}

export const PomodoroStatsPopover: React.FC<PomodoroStatsPopoverProps> = ({
  open,
  anchorEl,
  mode,
  isRunning,
  clampedDisplaySec,
  progress,
  pomodoro,
  stats,
  unfinishedTodos,
  boundTodo,
  pendingCheckoffTodo,
  configMuted,
  configShowTitle,
  autoStartNext,
  notifyDesktop,
  onClose,
  onToggleMuted,
  onToggleShowInTitle,
  onToggleAutoStartNext,
  onToggleNotifyDesktop,
  onSelectBoundTodo,
  onCompleteBoundTodo,
  onDismissCheckoff,
  onToggleRun,
  onResetTimer,
  onSkipPhase,
  onSwitchMode,
  onDurationChange,
}) => {
  const maxBar = Math.max(1, ...stats.recent7Days.map((d) => d.count));
  const meta = MODE_META[mode];

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={400} maxHeight={560}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Flame className="w-4 h-4 text-rose-400" />
          <span>番茄专注工作台</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleNotifyDesktop}
            className={`p-1.5 rounded-lg transition cursor-pointer ${
              notifyDesktop
                ? 'bg-rose-500/25 text-rose-200 hover:bg-rose-500/35'
                : 'bg-white/8 hover:bg-white/16 text-white/80 hover:text-white'
            }`}
            title={notifyDesktop ? '关闭后台浏览器通知' : '开启后台浏览器通知'}
            aria-label={notifyDesktop ? '关闭后台浏览器通知' : '开启后台浏览器通知'}
          >
            {notifyDesktop ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onToggleMuted}
            className="p-1.5 rounded-lg bg-white/8 hover:bg-white/16 text-white/80 hover:text-white transition cursor-pointer"
            title={configMuted ? '开启到点提示音' : '到点静音'}
            aria-label={configMuted ? '开启到点提示音' : '到点静音'}
          >
            {configMuted ? (
              <VolumeX className="w-3.5 h-3.5" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mac-traffic-close"
            aria-label="关闭番茄钟面板"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-3.5 overflow-y-auto mac-scrollbar">
        {/* Pending Checkoff Prompt after Focus Session */}
        {pendingCheckoffTodo && !pendingCheckoffTodo.done && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-500/20 border border-emerald-400/35 px-3 py-2 text-xs">
            <span className="truncate text-emerald-100">
              专注完成！是否勾选「{pendingCheckoffTodo.text}」？
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => onCompleteBoundTodo(pendingCheckoffTodo.id)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px] transition cursor-pointer"
              >
                <CheckCircle2 className="w-3 h-3" />
                完成
              </button>
              <button
                type="button"
                onClick={onDismissCheckoff}
                className="px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-[11px] text-white/80 transition cursor-pointer"
              >
                稍后
              </button>
            </div>
          </div>
        )}

        {/* Mode Tabs + Timer */}
        <div className="flex items-center justify-between gap-3 bg-white/6 rounded-2xl p-3 border border-white/10">
          <PomodoroProgressRing
            sizePx={76}
            strokeWidth={5}
            progress={progress}
            strokeColor={meta.strokeColor}
          >
            <span className="text-base font-bold tabular-nums">
              {formatSeconds(clampedDisplaySec)}
            </span>
          </PomodoroProgressRing>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-1 bg-black/25 rounded-lg p-0.5 w-fit">
              {(['focus', 'shortBreak', 'longBreak'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onSwitchMode(m)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition cursor-pointer ${
                    mode === m ? MODE_META[m].pillBg : 'text-white/65 hover:text-white'
                  }`}
                >
                  {MODE_META[m].shortLabel}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleRun}
                className="flex-1 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-xs font-semibold flex items-center justify-center gap-1 transition cursor-pointer"
              >
                {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isRunning ? '暂停' : '开始'}</span>
              </button>
              <button
                type="button"
                onClick={onSkipPhase}
                className="px-2 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs transition cursor-pointer"
                title="跳过当前阶段"
                aria-label="跳过当前阶段"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onResetTimer}
                className="px-2 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs transition cursor-pointer"
                title="重置当前计时"
                aria-label="重置当前计时"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Bound Todo Task Selector */}
        <div className="rounded-xl bg-white/6 border border-white/10 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-white/70">
            <span className="flex items-center gap-1">
              <ListTodo className="w-3.5 h-3.5 text-sky-300" />
              绑定当前专注任务
            </span>
            {boundTodo && !boundTodo.done && (
              <button
                type="button"
                onClick={() => onCompleteBoundTodo(boundTodo.id)}
                className="inline-flex items-center gap-0.5 text-[10px] text-emerald-300 hover:text-emerald-200 transition cursor-pointer"
              >
                <CheckCircle2 className="w-3 h-3" />
                标记完成
              </button>
            )}
          </div>
          <select
            value={boundTodo && !boundTodo.done ? boundTodo.id : ''}
            onChange={(e) => onSelectBoundTodo(e.target.value)}
            aria-label="绑定专注待办任务"
            className="w-full bg-black/30 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-rose-400"
          >
            <option value="" className="bg-slate-900">
              未绑定待办（自由专注）
            </option>
            {unfinishedTodos.map((todo) => (
              <option key={todo.id} value={todo.id} className="bg-slate-900">
                {todo.text}
              </option>
            ))}
          </select>
        </div>

        {/* Today / 7 Days / Month Stats */}
        <div>
          <div className="flex items-center justify-between text-[11px] text-white/60 mb-1.5">
            <span className="flex items-center gap-1">
              <BarChart3 className="w-3.5 h-3.5 text-rose-300" />
              专注番茄统计（多标签自动防重同步）
            </span>
            <span>累计 {pomodoro.completedCount} 个</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-white/8 border border-white/10 px-2.5 py-2 text-center">
              <div className="text-lg font-bold text-rose-300 tabular-nums">{stats.todayCount}</div>
              <div className="text-[10px] text-white/60">今日完成</div>
            </div>
            <div className="rounded-xl bg-white/8 border border-white/10 px-2.5 py-2 text-center">
              <div className="text-lg font-bold text-amber-300 tabular-nums">{stats.weekCount}</div>
              <div className="text-[10px] text-white/60">近 7 天</div>
            </div>
            <div className="rounded-xl bg-white/8 border border-white/10 px-2.5 py-2 text-center">
              <div className="text-lg font-bold text-emerald-300 tabular-nums">
                {stats.monthCount}
              </div>
              <div className="text-[10px] text-white/60">本月累计</div>
            </div>
          </div>

          {/* 7-day mini bar chart */}
          <div className="mt-2.5 rounded-xl bg-white/5 border border-white/8 px-3 pt-3 pb-2">
            <div className="flex items-end justify-between gap-1.5 h-14">
              {stats.recent7Days.map((day) => {
                const pct =
                  day.count > 0 ? Math.max(18, Math.round((day.count / maxBar) * 100)) : 8;
                return (
                  <div
                    key={day.key}
                    className="flex-1 flex flex-col items-center justify-end h-full gap-1"
                    title={`${day.key}：完成 ${day.count} 个番茄`}
                  >
                    <div className="w-full flex items-end justify-center flex-1">
                      <div
                        className={`w-3.5 rounded-t-md transition-all ${
                          day.count > 0 ? 'bg-rose-400/85' : 'bg-white/12'
                        }`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="text-[9px] text-white/55 tabular-nums">{day.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Duration & Automation Preferences */}
        <div className="space-y-2 pt-1 border-t border-white/10">
          <div className="grid grid-cols-3 gap-1.5">
            <label className="bg-white/8 rounded-lg px-2 py-1.5 flex flex-col">
              <span className="text-[10px] text-white/60">专注 (分钟)</span>
              <input
                type="number"
                min={1}
                max={180}
                value={pomodoro.focusMinutes}
                onChange={(e) =>
                  onDurationChange(
                    'focusMinutes',
                    Math.max(1, Math.min(180, Number(e.target.value) || 25)),
                  )
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none mt-0.5"
              />
            </label>
            <label className="bg-white/8 rounded-lg px-2 py-1.5 flex flex-col">
              <span className="text-[10px] text-white/60">短休 (分钟)</span>
              <input
                type="number"
                min={1}
                max={60}
                value={pomodoro.shortBreakMinutes}
                onChange={(e) =>
                  onDurationChange(
                    'shortBreakMinutes',
                    Math.max(1, Math.min(60, Number(e.target.value) || 5)),
                  )
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none mt-0.5"
              />
            </label>
            <label className="bg-white/8 rounded-lg px-2 py-1.5 flex flex-col">
              <span className="text-[10px] text-white/60">长休 (分钟)</span>
              <input
                type="number"
                min={1}
                max={90}
                value={pomodoro.longBreakMinutes}
                onChange={(e) =>
                  onDurationChange(
                    'longBreakMinutes',
                    Math.max(1, Math.min(90, Number(e.target.value) || 15)),
                  )
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none mt-0.5"
              />
            </label>
          </div>

          <label className="flex items-center justify-between text-xs text-white/80 cursor-pointer pt-1">
            <span>自动开始下一阶段（专注 ↔ 休息）</span>
            <input
              type="checkbox"
              checked={autoStartNext}
              onChange={onToggleAutoStartNext}
              className="accent-rose-500 cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between text-xs text-white/80 cursor-pointer">
            <span>后台标签页到点推送浏览器桌面通知</span>
            <input
              type="checkbox"
              checked={notifyDesktop}
              onChange={onToggleNotifyDesktop}
              className="accent-rose-500 cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between text-xs text-white/80 cursor-pointer">
            <span>计时中在浏览器标签页标题显示倒计时</span>
            <input
              type="checkbox"
              checked={configShowTitle}
              onChange={onToggleShowInTitle}
              className="accent-rose-500 cursor-pointer"
            />
          </label>
        </div>
      </div>
    </ActionPopover>
  );
};
