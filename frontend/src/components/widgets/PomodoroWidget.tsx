import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Flame,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { toast } from '@/components/desktop/ToastContainer';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import {
  getPomodoroRemainingSeconds,
  pausePomodoroRuntime,
  readPomodoroRuntime,
  resetPomodoroRuntime,
  startPomodoroRuntime,
  subscribePomodoroSync,
  type PomodoroMode,
  type PomodoroRuntimeState,
} from '@/utils/pomodoroSync';
import { ActionPopover } from './ActionPopover';

export interface PomodoroWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const MODE_META: Record<
  PomodoroMode,
  { label: string; shortLabel: string; strokeColor: string; pillBg: string; gradient: string }
> = {
  focus: {
    label: '专注中',
    shortLabel: '专注',
    strokeColor: '#fb7185',
    pillBg: 'bg-rose-500 text-white',
    gradient: 'from-rose-600/75 via-red-700/72 to-slate-900/82',
  },
  shortBreak: {
    label: '短休息',
    shortLabel: '短休',
    strokeColor: '#34d399',
    pillBg: 'bg-emerald-500 text-white',
    gradient: 'from-emerald-600/75 via-teal-700/72 to-slate-900/82',
  },
  longBreak: {
    label: '长休息',
    shortLabel: '长休',
    strokeColor: '#38bdf8',
    pillBg: 'bg-sky-500 text-white',
    gradient: 'from-sky-600/75 via-blue-700/72 to-slate-900/82',
  },
};

function playCompletionChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 - E5 - G5 - C6 pleasant chord arpeggio
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.13);
      gain.gain.setValueAtTime(0.001, now + idx * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.15, now + idx * 0.13 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.13 + 0.58);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.13);
      osc.stop(now + idx * 0.13 + 0.62);
    });

    setTimeout(() => {
      void ctx.close();
    }, 1300);
  } catch {
    // Ignore audio autoplay policy errors
  }
}

function formatSeconds(totalSec: number): string {
  const safe = Math.max(0, Math.ceil(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface PomodoroHistoryStats {
  todayCount: number;
  weekCount: number;
  monthCount: number;
  recent7Days: Array<{ key: string; label: string; count: number }>;
}

function computeHistoryStats(
  dailyHistory: Record<string, number> | undefined,
): PomodoroHistoryStats {
  const map = dailyHistory ?? {};
  const now = new Date();
  const todayKey = formatDateKey(now);
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-`;

  const todayCount = Math.max(0, Math.round(map[todayKey] ?? 0));

  let weekCount = 0;
  const recent7Days: Array<{ key: string; label: string; count: number }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = formatDateKey(d);
    const count = Math.max(0, Math.round(map[key] ?? 0));
    weekCount += count;
    recent7Days.push({
      key,
      label: offset === 0 ? '今' : `${d.getDate()}日`,
      count,
    });
  }

  let monthCount = 0;
  for (const [k, v] of Object.entries(map)) {
    if (k.startsWith(monthPrefix) && typeof v === 'number' && Number.isFinite(v)) {
      monthCount += Math.max(0, Math.round(v));
    }
  }

  return { todayCount, weekCount, monthCount, recent7Days };
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const PomodoroWidget: React.FC<PomodoroWidgetProps> = ({ item, width }) => {
  const pomodoro = useDesktopStore((s) => s.widgetData.pomodoro);
  const updatePomodoroConfig = useDesktopStore((s) => s.updatePomodoroConfig);
  const recordPomodoroCompletion = useDesktopStore((s) => s.recordPomodoroCompletion);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const configShowDailyCount = item.config?.showDailyCount !== false;
  const configMuted = Boolean(item.config?.muted);
  const configShowTitle = item.config?.showInTitle !== false && item.config?.showTitle !== false;

  const [runtime, setRuntime] = useState<PomodoroRuntimeState>(() =>
    readPomodoroRuntime(pomodoro.focusMinutes),
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(() =>
    getPomodoroRemainingSeconds(readPomodoroRuntime(pomodoro.focusMinutes)),
  );
  const [showSettings, setShowSettings] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const baseDocTitleRef = useRef<string>(
    typeof document !== 'undefined' ? document.title || 'WebDesk' : 'WebDesk',
  );
  const mutedRef = useRef(configMuted);
  mutedRef.current = configMuted;

  const pomodoroRef = useRef(pomodoro);
  pomodoroRef.current = pomodoro;

  const getDurationSeconds = useCallback(
    (targetMode: PomodoroMode) => {
      if (targetMode === 'shortBreak') return Math.max(1, pomodoro.shortBreakMinutes) * 60;
      if (targetMode === 'longBreak') return Math.max(1, pomodoro.longBreakMinutes) * 60;
      return Math.max(1, pomodoro.focusMinutes) * 60;
    },
    [pomodoro.focusMinutes, pomodoro.shortBreakMinutes, pomodoro.longBreakMinutes],
  );

  // Subscribe to cross-tab BroadcastChannel + localStorage runtime state & single-leader bell
  useEffect(() => {
    const unsubscribe = subscribePomodoroSync({
      defaultFocusMinutes: pomodoroRef.current.focusMinutes,
      onStateChange: (nextState) => {
        setRuntime(nextState);
        setSecondsLeft(getPomodoroRemainingSeconds(nextState));
      },
      resolveNextOnComplete: (completedMode) => {
        const currentPomo = pomodoroRef.current;
        if (completedMode === 'focus') {
          const nextTotal = (currentPomo.completedCount || 0) + 1;
          const isLongBreak = nextTotal % 4 === 0;
          const nextMode: PomodoroMode = isLongBreak ? 'longBreak' : 'shortBreak';
          const nextMin = isLongBreak
            ? currentPomo.longBreakMinutes
            : currentPomo.shortBreakMinutes;
          return {
            nextMode,
            nextDurationSec: Math.max(1, nextMin) * 60,
          };
        }
        return {
          nextMode: 'focus',
          nextDurationSec: Math.max(1, currentPomo.focusMinutes) * 60,
        };
      },
      onLeaderComplete: (completedMode) => {
        if (!mutedRef.current) {
          playCompletionChime();
        }
        if (completedMode === 'focus') {
          recordPomodoroCompletion();
          toast.success('专注番茄完成！起来活动一下休息片刻吧');
        } else {
          toast.info('休息结束，准备好开启下一个专注番茄了吗？');
        }
      },
    });

    return unsubscribe;
  }, [recordPomodoroCompletion]);

  // Zero-power foreground UI tick: completely paused when tab is hidden, 0ms instant recovery on visible
  useEffect(() => {
    setSecondsLeft(getPomodoroRemainingSeconds(runtime));

    if (!runtime.isRunning || !isPageVisible) {
      return;
    }

    const tick = () => {
      setSecondsLeft(getPomodoroRemainingSeconds(runtime));
    };

    const intervalId = window.setInterval(tick, 500);
    return () => window.clearInterval(intervalId);
  }, [runtime, isPageVisible]);

  // Optional browser tab title sync when running
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (runtime.isRunning && configShowTitle) {
      const label = MODE_META[runtime.mode].shortLabel;
      document.title = `${formatSeconds(secondsLeft)} · ${label} | WebDesk`;
    } else if (document.title.includes(' | WebDesk')) {
      document.title = baseDocTitleRef.current.includes(' | WebDesk')
        ? 'WebDesk'
        : baseDocTitleRef.current;
    }
  }, [runtime.isRunning, runtime.mode, secondsLeft, configShowTitle]);

  useEffect(() => {
    return () => {
      if (typeof document !== 'undefined' && document.title.includes(' | WebDesk')) {
        document.title = 'WebDesk';
      }
    };
  }, []);

  const mode = runtime.mode;
  const isRunning = runtime.isRunning;
  const totalSeconds = getDurationSeconds(mode);
  const clampedDisplaySec =
    !isRunning && runtime.pausedRemainingSec > totalSeconds
      ? totalSeconds
      : secondsLeft;
  const progress = totalSeconds > 0 ? 1 - clampedDisplaySec / totalSeconds : 0;
  const meta = MODE_META[mode];

  const stats = useMemo(
    () => computeHistoryStats(pomodoro.dailyHistory),
    [pomodoro.dailyHistory],
  );

  const toggleMuted = () => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        muted: !configMuted,
      },
    });
  };

  const toggleShowInTitle = () => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        showInTitle: !configShowTitle,
      },
    });
  };

  const toggleRun = () => {
    if (isRunning) {
      const next = pausePomodoroRuntime(pomodoro.focusMinutes);
      setRuntime(next);
      setSecondsLeft(getPomodoroRemainingSeconds(next));
    } else {
      const next = startPomodoroRuntime(getDurationSeconds(mode), mode);
      setRuntime(next);
      setSecondsLeft(getPomodoroRemainingSeconds(next));
    }
  };

  const resetTimer = () => {
    const next = resetPomodoroRuntime(mode, getDurationSeconds(mode));
    setRuntime(next);
    setSecondsLeft(getPomodoroRemainingSeconds(next));
  };

  const switchMode = (nextMode: PomodoroMode) => {
    const next = resetPomodoroRuntime(nextMode, getDurationSeconds(nextMode));
    setRuntime(next);
    setSecondsLeft(getPomodoroRemainingSeconds(next));
  };

  const handleDurationChange = (
    field: 'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes',
    minutes: number,
  ) => {
    updatePomodoroConfig({ [field]: minutes });
    const matchesCurrent =
      (field === 'focusMinutes' && mode === 'focus') ||
      (field === 'shortBreakMinutes' && mode === 'shortBreak') ||
      (field === 'longBreakMinutes' && mode === 'longBreak');
    if (matchesCurrent && !isRunning) {
      const next = resetPomodoroRuntime(mode, minutes * 60);
      setRuntime(next);
      setSecondsLeft(getPomodoroRemainingSeconds(next));
    }
  };

  const renderRing = (sizePx: number, strokeWidth: number, children?: React.ReactNode) => {
    const r = (sizePx - strokeWidth) / 2;
    const circumference = 2 * Math.PI * r;
    const dashOffset = circumference * (1 - Math.max(0, Math.min(1, progress)));
    return (
      <div
        className="relative flex items-center justify-center shrink-0"
        style={{ width: sizePx, height: sizePx }}
      >
        <svg width={sizePx} height={sizePx} className="-rotate-90">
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
            stroke={meta.strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          {children}
        </div>
      </div>
    );
  };

  const renderStatsPopover = () => {
    const maxBar = Math.max(1, ...stats.recent7Days.map((d) => d.count));
    return (
      <ActionPopover
        open={popoverOpen}
        onClose={() => setPopoverOpen(false)}
        anchorEl={cardRef.current}
        width={380}
        maxHeight={480}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/12">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Flame className="w-4 h-4 text-rose-400" />
            <span>番茄专注工作台</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleMuted}
              className="p-1.5 rounded-lg bg-white/8 hover:bg-white/16 text-white/80 hover:text-white transition cursor-pointer"
              title={configMuted ? '开启到点提示音' : '到点静音'}
            >
              {configMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="mac-traffic-close"
              aria-label="关闭番茄钟面板"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3.5 overflow-y-auto mac-scrollbar">
          {/* Mode Tabs + Timer */}
          <div className="flex items-center justify-between gap-3 bg-white/6 rounded-2xl p-3 border border-white/10">
            {renderRing(
              76,
              5,
              <span className="text-base font-bold tabular-nums">
                {formatSeconds(clampedDisplaySec)}
              </span>,
            )}
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex items-center gap-1 bg-black/25 rounded-lg p-0.5 w-fit">
                {(['focus', 'shortBreak', 'longBreak'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => switchMode(m)}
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
                  onClick={toggleRun}
                  className="flex-1 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-xs font-semibold flex items-center justify-center gap-1 transition cursor-pointer"
                >
                  {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isRunning ? '暂停' : '开始'}</span>
                </button>
                <button
                  type="button"
                  onClick={resetTimer}
                  className="px-2.5 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs transition cursor-pointer"
                  title="重置当前计时"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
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
                <div className="text-lg font-bold text-rose-300 tabular-nums">
                  {stats.todayCount}
                </div>
                <div className="text-[10px] text-white/60">今日完成</div>
              </div>
              <div className="rounded-xl bg-white/8 border border-white/10 px-2.5 py-2 text-center">
                <div className="text-lg font-bold text-amber-300 tabular-nums">
                  {stats.weekCount}
                </div>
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
                  const pct = day.count > 0 ? Math.max(18, Math.round((day.count / maxBar) * 100)) : 8;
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

          {/* Duration & Title Preferences */}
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
                    handleDurationChange(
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
                    handleDurationChange(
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
                    handleDurationChange(
                      'longBreakMinutes',
                      Math.max(1, Math.min(90, Number(e.target.value) || 15)),
                    )
                  }
                  className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none mt-0.5"
                />
              </label>
            </div>

            <label className="flex items-center justify-between text-xs text-white/80 cursor-pointer pt-1">
              <span>计时中在浏览器标签页标题显示倒计时</span>
              <input
                type="checkbox"
                checked={configShowTitle}
                onChange={toggleShowInTitle}
                className="accent-rose-500 cursor-pointer"
              />
            </label>
          </div>
        </div>
      </ActionPopover>
    );
  };

  // 1x1: Compact ring + quick play/pause + top-right stats popover trigger
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          onPointerDown={stopPointer}
          onClick={toggleRun}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setPopoverOpen(true);
          }}
          className={`relative w-full h-full flex items-center justify-center bg-gradient-to-br ${meta.gradient} text-white hover:brightness-110 transition cursor-pointer p-1`}
          title={`番茄钟（${meta.shortLabel}）：单击开始/暂停，点击右上角查看专注统计`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPopoverOpen(true);
            }}
            className="absolute top-1 right-1 p-0.5 rounded bg-black/25 hover:bg-black/45 text-white/80 hover:text-white transition cursor-pointer z-10"
            title="展开专注统计与设置"
          >
            <BarChart3 className="w-2.5 h-2.5" />
          </button>
          {renderRing(
            52,
            3.5,
            <>
              <span className="text-[11px] font-bold tabular-nums leading-none">
                {formatSeconds(clampedDisplaySec)}
              </span>
              <span className="text-[8px] text-white/75 mt-0.5 leading-none">
                {isRunning ? '暂停' : meta.shortLabel}
              </span>
            </>,
          )}
        </div>
        {renderStatsPopover()}
      </>
    );
  }

  // 2x1: Sleek horizontal focus bar + ActionPopover stats trigger
  if (item.size === '2x1') {
    const showRing = width >= 190;
    const progressPct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
    return (
      <>
        <div
          ref={cardRef}
          className={`relative w-full h-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 bg-gradient-to-br ${meta.gradient} text-white select-none overflow-hidden`}
        >
          <div
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
            title="点击展开今日 / 近7天 / 本月专注统计"
          >
            {showRing &&
              renderRing(
                34,
                3,
                <Flame
                  className={`w-3.5 h-3.5 ${isRunning ? 'text-rose-300 animate-pulse' : 'text-white/80'}`}
                />,
              )}
            <div className="min-w-0 flex flex-col justify-center">
              <div className="flex items-center gap-1 whitespace-nowrap leading-none mb-0.5">
                {!showRing && (
                  <Flame
                    className={`w-3 h-3 shrink-0 ${
                      isRunning ? 'text-rose-300 animate-pulse' : 'text-white/80'
                    }`}
                  />
                )}
                <span className="text-[10px] font-medium text-white/90 whitespace-nowrap shrink-0">
                  {meta.shortLabel}
                </span>
                {configShowDailyCount && (
                  <span className="text-[9px] text-white/70 whitespace-nowrap shrink-0">
                    · 今日 {stats.todayCount}
                  </span>
                )}
              </div>
              <div className="text-[17px] font-bold tabular-nums leading-tight whitespace-nowrap">
                {formatSeconds(clampedDisplaySec)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0" onPointerDown={stopPointer}>
            <button
              type="button"
              onClick={toggleRun}
              className="w-6 h-6 rounded-full bg-white/22 hover:bg-white/32 flex items-center justify-center transition cursor-pointer"
              aria-label={isRunning ? '暂停' : '开始'}
            >
              {isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={resetTimer}
              className="w-5 h-5 rounded-full bg-white/12 hover:bg-white/22 flex items-center justify-center transition cursor-pointer"
              aria-label="重置"
            >
              <RotateCcw className="w-2.5 h-2.5" />
            </button>
          </div>

          {!showRing && (
            <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/15">
              <div
                className="h-full transition-all duration-300"
                style={{ width: `${progressPct}%`, backgroundColor: meta.strokeColor }}
              />
            </div>
          )}
        </div>
        {renderStatsPopover()}
      </>
    );
  }

  // 1x2: Vertical focus card
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 bg-gradient-to-b ${meta.gradient} text-white select-none`}
        >
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => switchMode(mode === 'focus' ? 'shortBreak' : 'focus')}
            className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
          >
            {meta.shortLabel}
          </button>

          <div
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            className="cursor-pointer"
            title="点击展开专注统计"
          >
            {renderRing(
              52,
              3.5,
              <span className="text-xs font-bold tabular-nums">
                {formatSeconds(clampedDisplaySec)}
              </span>,
            )}
          </div>

          <div className="flex flex-col items-center gap-1" onPointerDown={stopPointer}>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={toggleRun}
                className="w-6 h-6 rounded-full bg-white/22 hover:bg-white/32 flex items-center justify-center cursor-pointer"
              >
                {isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={resetTimer}
                className="w-6 h-6 rounded-full bg-white/12 hover:bg-white/22 flex items-center justify-center cursor-pointer"
              >
                <RotateCcw className="w-2.5 h-2.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => setPopoverOpen(true)}
              className="text-[9px] text-white/75 hover:text-white cursor-pointer"
            >
              今日 {stats.todayCount} · 7天 {stats.weekCount}
            </button>
          </div>
        </div>
        {renderStatsPopover()}
      </>
    );
  }

  // 4x2: Wide Focus Studio with inline Today / 7d / Month stats
  if (item.size === '4x2') {
    return (
      <>
        <div
          ref={cardRef}
          className={`w-full h-full flex items-center gap-3 p-3 bg-gradient-to-br ${meta.gradient} text-white select-none`}
        >
          {/* Left Ring */}
          <div
            className="flex items-center justify-center pl-1 cursor-pointer"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            title="点击展开 7 日专注趋势图"
          >
            {renderRing(
              114,
              6,
              <>
                <span className="text-[10px] text-white/75">{meta.label}</span>
                <span className="text-2xl font-bold tabular-nums leading-tight">
                  {formatSeconds(clampedDisplaySec)}
                </span>
                {configShowDailyCount && (
                  <span className="text-[10px] text-white/75 mt-0.5">
                    今日 {stats.todayCount} 个
                  </span>
                )}
              </>,
            )}
          </div>

          {/* Right Controls, Stats & Config */}
          <div className="flex-1 min-w-0 h-full flex flex-col justify-between py-0.5">
            <div className="flex items-center justify-between gap-1" onPointerDown={stopPointer}>
              <div className="flex items-center gap-1 bg-black/20 rounded-lg p-0.5">
                {(['focus', 'shortBreak', 'longBreak'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => switchMode(m)}
                    className={`px-2 py-0.5 rounded-md text-[10px] transition cursor-pointer ${
                      mode === m ? MODE_META[m].pillBg : 'text-white/70 hover:text-white'
                    }`}
                  >
                    {MODE_META[m].shortLabel}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPopoverOpen(true)}
                  className="p-1 rounded-md hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
                  title="查看 7 日专注统计与时长设置"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={toggleMuted}
                  className="p-1 rounded-md hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
                  title={configMuted ? '开启提示音' : '静音'}
                >
                  {configMuted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Inline Today / 7 Days / Month Stats */}
            <div
              className="grid grid-cols-3 gap-1.5 cursor-pointer"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
            >
              <div className="bg-white/10 hover:bg-white/15 transition rounded-lg px-2 py-1 flex flex-col">
                <span className="text-[9px] text-white/65">今日专注</span>
                <span className="text-xs font-bold tabular-nums">{stats.todayCount} 番茄</span>
              </div>
              <div className="bg-white/10 hover:bg-white/15 transition rounded-lg px-2 py-1 flex flex-col">
                <span className="text-[9px] text-white/65">近 7 天</span>
                <span className="text-xs font-bold tabular-nums">{stats.weekCount} 番茄</span>
              </div>
              <div className="bg-white/10 hover:bg-white/15 transition rounded-lg px-2 py-1 flex flex-col">
                <span className="text-[9px] text-white/65">本月累计</span>
                <span className="text-xs font-bold tabular-nums">{stats.monthCount} 番茄</span>
              </div>
            </div>

            <div className="flex items-center gap-2" onPointerDown={stopPointer}>
              <button
                type="button"
                onClick={toggleRun}
                className="flex-1 py-1.5 rounded-lg bg-white/22 hover:bg-white/30 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isRunning ? '暂停计时' : '开始专注'}
              </button>
              <button
                type="button"
                onClick={resetTimer}
                className="px-2.5 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs flex items-center justify-center transition cursor-pointer"
                title="重置计时"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
        {renderStatsPopover()}
      </>
    );
  }

  // 2x2: Standard full circular Pomodoro card with Today / 7d / Month stats bar
  return (
    <>
      <div
        ref={cardRef}
        className={`w-full h-full flex flex-col justify-between p-2.5 bg-gradient-to-br ${meta.gradient} text-white select-none`}
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-1 shrink-0">
          <div
            className="flex items-center gap-0.5 bg-black/20 rounded-md p-0.5"
            onPointerDown={stopPointer}
          >
            {(['focus', 'shortBreak', 'longBreak'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                className={`px-1.5 py-0.5 rounded text-[10px] transition cursor-pointer ${
                  mode === m ? MODE_META[m].pillBg : 'text-white/70 hover:text-white'
                }`}
              >
                {MODE_META[m].shortLabel}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-0.5" onPointerDown={stopPointer}>
            <button
              type="button"
              onClick={() => setPopoverOpen(true)}
              className="p-0.5 rounded hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
              title="查看今日 / 近7天 / 本月统计"
            >
              <BarChart3 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={toggleMuted}
              className="p-0.5 rounded hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
              title={configMuted ? '开启提示音' : '静音'}
            >
              {configMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className={`p-0.5 rounded hover:bg-white/15 cursor-pointer ${
                showSettings ? 'bg-white/20 text-white' : 'text-white/75'
              }`}
              title="时长设置"
            >
              <Settings2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Center Ring or Quick Settings */}
        {showSettings ? (
          <div
            className="flex-1 flex flex-col justify-center gap-1.5 my-1"
            onPointerDown={stopPointer}
          >
            <div className="flex items-center justify-between text-[11px] bg-white/10 rounded-lg px-2 py-1">
              <span>专注时长</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={pomodoro.focusMinutes}
                  onChange={(e) =>
                    handleDurationChange(
                      'focusMinutes',
                      Math.max(1, Math.min(180, Number(e.target.value) || 25)),
                    )
                  }
                  className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-xs tabular-nums focus:outline-none"
                />
                <span className="text-[10px] text-white/70">分</span>
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] bg-white/10 rounded-lg px-2 py-1">
              <span>短休时长</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={pomodoro.shortBreakMinutes}
                  onChange={(e) =>
                    handleDurationChange(
                      'shortBreakMinutes',
                      Math.max(1, Math.min(60, Number(e.target.value) || 5)),
                    )
                  }
                  className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-xs tabular-nums focus:outline-none"
                />
                <span className="text-[10px] text-white/70">分</span>
              </div>
            </div>
          </div>
        ) : (
          <div
            className="flex-1 flex flex-col items-center justify-center my-0.5 cursor-pointer"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            title="点击查看完整专注统计"
          >
            {renderRing(
              74,
              4.5,
              <>
                <span className="text-base font-bold tabular-nums leading-none">
                  {formatSeconds(clampedDisplaySec)}
                </span>
                {configShowDailyCount && (
                  <span className="text-[9px] text-white/80 mt-0.5">今日 {stats.todayCount}</span>
                )}
              </>,
            )}
            {configShowDailyCount && (
              <div className="mt-1 flex items-center gap-2 text-[9px] text-white/70 tabular-nums">
                <span>7天 {stats.weekCount}</span>
                <span>·</span>
                <span>本月 {stats.monthCount}</span>
              </div>
            )}
          </div>
        )}

        {/* Bottom Controls */}
        <div
          className="flex items-center justify-center gap-1.5 shrink-0"
          onPointerDown={stopPointer}
        >
          <button
            type="button"
            onClick={toggleRun}
            className="flex-1 py-1 rounded-lg bg-white/22 hover:bg-white/30 text-[11px] font-medium flex items-center justify-center gap-1 transition cursor-pointer"
          >
            {isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            <span>{isRunning ? '暂停' : '开始'}</span>
          </button>
          <button
            type="button"
            onClick={resetTimer}
            className="px-2 py-1 rounded-lg bg-white/12 hover:bg-white/22 transition cursor-pointer"
            title="重置"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>
      {renderStatsPopover()}
    </>
  );
};
