import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  ListTodo,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  SkipForward,
  Volume2,
  VolumeX,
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
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';
import { PomodoroCompactView } from './pomodoro/PomodoroCompactViews';
import {
  MODE_META,
  computeHistoryStats,
  formatSeconds,
  playCompletionChime,
} from './pomodoro/pomodoroHelpers';
import { PomodoroProgressRing, PomodoroStatsPopover } from './pomodoro/PomodoroStatsPopover';
import {
  claimPomodoroDocumentTitle,
  releasePomodoroDocumentTitle,
} from './pomodoro/pomodoroTitleCoordinator';

export interface PomodoroWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const PomodoroWidget: React.FC<PomodoroWidgetProps> = ({ item, width }) => {
  const pomodoro = useDesktopStore((s) => s.widgetData.pomodoro);
  const todos = useDesktopStore((s) => s.widgetData.todos);
  const toggleTodo = useDesktopStore((s) => s.toggleTodo);
  const updatePomodoroConfig = useDesktopStore((s) => s.updatePomodoroConfig);
  const recordPomodoroCompletion = useDesktopStore((s) => s.recordPomodoroCompletion);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const instanceId = useId();
  const configShowDailyCount = item.config?.showDailyCount !== false;
  const configMuted = Boolean(item.config?.muted);
  const configShowTitle = item.config?.showInTitle !== false && item.config?.showTitle !== false;
  const autoStartNext = Boolean(pomodoro.autoStartNext ?? item.config?.autoStartNext);
  const notifyDesktop = Boolean(pomodoro.notifyDesktop ?? item.config?.notifyDesktop);

  const unfinishedTodos = useMemo(() => todos.filter((todo) => !todo.done), [todos]);
  const boundTodo = useMemo(
    () =>
      pomodoro.boundTodoId ? (todos.find((t) => t.id === pomodoro.boundTodoId) ?? null) : null,
    [todos, pomodoro.boundTodoId],
  );

  const [runtime, setRuntime] = useState<PomodoroRuntimeState>(() =>
    readPomodoroRuntime(pomodoro.focusMinutes),
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(() =>
    getPomodoroRemainingSeconds(readPomodoroRuntime(pomodoro.focusMinutes)),
  );
  const [showSettings, setShowSettings] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [pendingCheckoffTodoId, setPendingCheckoffTodoId] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const mutedRef = useRef(configMuted);
  mutedRef.current = configMuted;
  const autoStartNextRef = useRef(autoStartNext);
  autoStartNextRef.current = autoStartNext;
  const notifyDesktopRef = useRef(notifyDesktop);
  notifyDesktopRef.current = notifyDesktop;

  const pomodoroRef = useRef(pomodoro);
  pomodoroRef.current = pomodoro;

  const boundTodoRef = useRef(boundTodo);
  boundTodoRef.current = boundTodo;

  const toggleTodoRef = useRef(toggleTodo);
  toggleTodoRef.current = toggleTodo;

  const getDurationSeconds = useCallback(
    (targetMode: PomodoroMode) => {
      if (targetMode === 'shortBreak') return Math.max(1, pomodoro.shortBreakMinutes) * 60;
      if (targetMode === 'longBreak') return Math.max(1, pomodoro.longBreakMinutes) * 60;
      return Math.max(1, pomodoro.focusMinutes) * 60;
    },
    [pomodoro.focusMinutes, pomodoro.shortBreakMinutes, pomodoro.longBreakMinutes],
  );

  const resolveNextPhaseSpec = useCallback((currentMode: PomodoroMode) => {
    const currentPomo = pomodoroRef.current;
    if (currentMode === 'focus') {
      const nextTotal = (currentPomo.completedCount || 0) + 1;
      const isLongBreak = nextTotal % 4 === 0;
      const nextMode: PomodoroMode = isLongBreak ? 'longBreak' : 'shortBreak';
      const nextMin = isLongBreak ? currentPomo.longBreakMinutes : currentPomo.shortBreakMinutes;
      return {
        nextMode,
        nextDurationSec: Math.max(1, nextMin) * 60,
      };
    }
    return {
      nextMode: 'focus' as PomodoroMode,
      nextDurationSec: Math.max(1, currentPomo.focusMinutes) * 60,
    };
  }, []);

  // Subscribe to cross-tab BroadcastChannel + localStorage runtime state & single-leader bell
  useEffect(() => {
    const unsubscribe = subscribePomodoroSync({
      defaultFocusMinutes: pomodoroRef.current.focusMinutes,
      onStateChange: (nextState) => {
        setRuntime(nextState);
        setSecondsLeft(getPomodoroRemainingSeconds(nextState));
      },
      resolveNextOnComplete: resolveNextPhaseSpec,
      onLeaderComplete: (completedMode, nextState) => {
        if (!mutedRef.current) {
          playCompletionChime();
        }
        const activeBoundTodo = boundTodoRef.current;
        if (completedMode === 'focus') {
          recordPomodoroCompletion();
          if (activeBoundTodo && !activeBoundTodo.done) {
            setPendingCheckoffTodoId(activeBoundTodo.id);
            toast.success(`专注完成！是否勾选「${activeBoundTodo.text}」？`, {
              duration: 6000,
              action: {
                label: '勾选完成',
                onClick: () => {
                  toggleTodoRef.current(activeBoundTodo.id);
                  setPendingCheckoffTodoId(null);
                },
              },
            });
          } else {
            toast.success('专注番茄完成！起来活动一下休息片刻吧');
          }
        } else {
          toast.info('休息结束，准备好开启下一个专注番茄了吗？');
        }

        if (
          notifyDesktopRef.current &&
          typeof document !== 'undefined' &&
          document.hidden &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          try {
            const title =
              completedMode === 'focus' ? 'WebDesk 番茄专注完成' : 'WebDesk 番茄休息结束';
            const body =
              completedMode === 'focus'
                ? activeBoundTodo && !activeBoundTodo.done
                  ? `已完成「${activeBoundTodo.text}」的一轮专注，休息一下吧`
                  : '一轮专注番茄已完成，起身放松片刻吧'
                : '休息时间已结束，准备开始下一轮专注！';
            new Notification(title, { body, tag: 'webdesk-pomodoro' });
          } catch {
            // Ignore browser notification construction restrictions
          }
        }

        if (autoStartNextRef.current) {
          const started = startPomodoroRuntime(nextState.pausedRemainingSec, nextState.mode);
          setRuntime(started);
          setSecondsLeft(getPomodoroRemainingSeconds(started));
        }
      },
    });

    return unsubscribe;
  }, [recordPomodoroCompletion, resolveNextPhaseSpec]);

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

  // Coordinated browser tab title sync across multiple Pomodoro widget instances
  useEffect(() => {
    if (runtime.isRunning && configShowTitle) {
      const label = MODE_META[runtime.mode].shortLabel;
      claimPomodoroDocumentTitle(instanceId, `${formatSeconds(secondsLeft)} · ${label}`);
    } else {
      releasePomodoroDocumentTitle(instanceId);
    }
  }, [instanceId, runtime.isRunning, runtime.mode, secondsLeft, configShowTitle]);

  useEffect(() => {
    return () => {
      releasePomodoroDocumentTitle(instanceId);
    };
  }, [instanceId]);

  const mode = runtime.mode;
  const isRunning = runtime.isRunning;
  const totalSeconds = getDurationSeconds(mode);
  const clampedDisplaySec =
    !isRunning && runtime.pausedRemainingSec > totalSeconds ? totalSeconds : secondsLeft;
  const progress = totalSeconds > 0 ? 1 - clampedDisplaySec / totalSeconds : 0;
  const meta = MODE_META[mode];

  const stats = useMemo(() => computeHistoryStats(pomodoro.dailyHistory), [pomodoro.dailyHistory]);

  const pendingCheckoffTodo = useMemo(
    () =>
      pendingCheckoffTodoId
        ? (todos.find((t) => t.id === pendingCheckoffTodoId && !t.done) ?? null)
        : null,
    [todos, pendingCheckoffTodoId],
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

  const toggleAutoStartNext = () => {
    const next = !autoStartNext;
    updatePomodoroConfig({ autoStartNext: next });
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        autoStartNext: next,
      },
    });
  };

  const toggleNotifyDesktop = async () => {
    if (notifyDesktop) {
      updatePomodoroConfig({ notifyDesktop: false });
      updateItem(item.id, {
        config: {
          ...(item.config ?? {}),
          notifyDesktop: false,
        },
      });
      return;
    }

    if (typeof Notification === 'undefined') {
      toast.error('当前浏览器不支持桌面系统通知');
      return;
    }

    let permission = Notification.permission;
    if (permission === 'default') {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = 'denied';
      }
    }

    if (permission === 'granted') {
      updatePomodoroConfig({ notifyDesktop: true });
      updateItem(item.id, {
        config: {
          ...(item.config ?? {}),
          notifyDesktop: true,
        },
      });
      toast.success('已开启番茄钟后台桌面通知');
    } else if (permission === 'denied') {
      toast.error('桌面通知权限已被拒绝，请在浏览器站点设置中允许通知');
    } else {
      toast.info('未授予通知权限，已保持关闭');
    }
  };

  const handleSelectBoundTodo = (todoId: string) => {
    updatePomodoroConfig({ boundTodoId: todoId || undefined });
  };

  const handleCompleteBoundTodo = (todoId: string) => {
    const target = todos.find((t) => t.id === todoId);
    if (target && !target.done) {
      toggleTodo(todoId);
      toast.success(`已完成待办「${target.text}」`);
    }
    if (pendingCheckoffTodoId === todoId) {
      setPendingCheckoffTodoId(null);
    }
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

  const skipCurrentPhase = () => {
    const { nextMode, nextDurationSec } = resolveNextPhaseSpec(mode);
    const next = resetPomodoroRuntime(nextMode, nextDurationSec);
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

  const renderRing = (sizePx: number, strokeWidth: number, children?: React.ReactNode) => (
    <PomodoroProgressRing
      sizePx={sizePx}
      strokeWidth={strokeWidth}
      progress={progress}
      strokeColor={meta.strokeColor}
    >
      {children}
    </PomodoroProgressRing>
  );

  const statsPopover = (
    <PomodoroStatsPopover
      open={popoverOpen}
      anchorEl={cardRef.current}
      mode={mode}
      isRunning={isRunning}
      clampedDisplaySec={clampedDisplaySec}
      progress={progress}
      pomodoro={pomodoro}
      stats={stats}
      unfinishedTodos={unfinishedTodos}
      boundTodo={boundTodo}
      pendingCheckoffTodo={pendingCheckoffTodo}
      configMuted={configMuted}
      configShowTitle={configShowTitle}
      autoStartNext={autoStartNext}
      notifyDesktop={notifyDesktop}
      onClose={() => setPopoverOpen(false)}
      onToggleMuted={toggleMuted}
      onToggleShowInTitle={toggleShowInTitle}
      onToggleAutoStartNext={toggleAutoStartNext}
      onToggleNotifyDesktop={() => void toggleNotifyDesktop()}
      onSelectBoundTodo={handleSelectBoundTodo}
      onCompleteBoundTodo={handleCompleteBoundTodo}
      onDismissCheckoff={() => setPendingCheckoffTodoId(null)}
      onToggleRun={toggleRun}
      onResetTimer={resetTimer}
      onSkipPhase={skipCurrentPhase}
      onSwitchMode={switchMode}
      onDurationChange={handleDurationChange}
    />
  );

  // Compact sizes (1x1, 2x1, 1x2)
  if (item.size === '1x1' || item.size === '2x1' || item.size === '1x2') {
    return (
      <>
        <PomodoroCompactView
          size={item.size}
          width={width}
          cardRef={cardRef}
          mode={mode}
          meta={meta}
          isRunning={isRunning}
          clampedDisplaySec={clampedDisplaySec}
          progress={progress}
          configShowDailyCount={configShowDailyCount}
          stats={stats}
          onToggleRun={toggleRun}
          onResetTimer={resetTimer}
          onSwitchMode={switchMode}
          onOpenStats={() => setPopoverOpen(true)}
        />
        {statsPopover}
      </>
    );
  }

  // 4x2: Wide Focus Studio with task binding + stats
  if (item.size === '4x2') {
    return (
      <>
        <div
          ref={cardRef}
          className={`w-full h-full flex items-center gap-3 p-3 bg-gradient-to-br ${meta.gradient} text-white select-none`}
        >
          {/* Left Ring */}
          <div
            role="button"
            tabIndex={0}
            className="flex items-center justify-center pl-1 cursor-pointer"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
            title="点击展开 7 日专注趋势图与设置"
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

          {/* Right Controls, Bound Task & Stats */}
          <div className="flex-1 min-w-0 h-full flex flex-col justify-between py-0.5 gap-1">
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
                  aria-label="查看 7 日专注统计与时长设置"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={toggleMuted}
                  className="p-1 rounded-md hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
                  title={configMuted ? '开启提示音' : '静音'}
                  aria-label={configMuted ? '开启提示音' : '静音'}
                >
                  {configMuted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Bound Task Selector / Checkoff Pill */}
            <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
              <ListTodo className="w-3 h-3 text-white/75 shrink-0" />
              <select
                value={boundTodo && !boundTodo.done ? boundTodo.id : ''}
                onChange={(e) => handleSelectBoundTodo(e.target.value)}
                aria-label="绑定专注待办任务"
                className="flex-1 min-w-0 bg-black/22 border border-white/12 rounded-lg px-2 py-0.5 text-[10px] text-white/90 focus:outline-none focus:border-white/40"
              >
                <option value="" className="bg-slate-900">
                  绑定专注任务...
                </option>
                {unfinishedTodos.map((todo) => (
                  <option key={todo.id} value={todo.id} className="bg-slate-900">
                    {todo.text}
                  </option>
                ))}
              </select>
              {boundTodo && !boundTodo.done && (
                <button
                  type="button"
                  onClick={() => handleCompleteBoundTodo(boundTodo.id)}
                  className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-400/25 hover:bg-emerald-400/40 text-emerald-100 text-[10px] transition cursor-pointer"
                  title={`勾选完成「${boundTodo.text}」`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  <span>完成</span>
                </button>
              )}
            </div>

            {/* Inline Today / 7 Days / Month Stats */}
            <div
              role="button"
              tabIndex={0}
              className="grid grid-cols-3 gap-1.5 cursor-pointer"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
              onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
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

            <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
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
                onClick={skipCurrentPhase}
                className="px-2 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs flex items-center justify-center transition cursor-pointer"
                title="跳过当前阶段"
                aria-label="跳过当前阶段"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={resetTimer}
                className="px-2 py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-xs flex items-center justify-center transition cursor-pointer"
                title="重置计时"
                aria-label="重置计时"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
        {statsPopover}
      </>
    );
  }

  // 2x2: Standard full circular Pomodoro card with quick settings & bound task pill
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
              aria-label="查看专注统计"
            >
              <BarChart3 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={toggleMuted}
              className="p-0.5 rounded hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
              title={configMuted ? '开启提示音' : '静音'}
              aria-label={configMuted ? '开启提示音' : '静音'}
            >
              {configMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className={`p-0.5 rounded hover:bg-white/15 cursor-pointer ${
                showSettings ? 'bg-white/20 text-white' : 'text-white/75'
              }`}
              title="时长与专注设置"
              aria-label="时长设置"
            >
              <Settings2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Center Ring or Quick Settings */}
        {showSettings ? (
          <div
            className="flex-1 min-h-0 overflow-y-auto mac-scrollbar flex flex-col gap-1 my-1 pr-0.5"
            onPointerDown={stopPointer}
          >
            <div className="flex items-center justify-between text-[10px] bg-white/10 rounded-lg px-2 py-0.5">
              <span>专注</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={180}
                  aria-label="专注时长"
                  value={pomodoro.focusMinutes}
                  onChange={(e) =>
                    handleDurationChange(
                      'focusMinutes',
                      Math.max(1, Math.min(180, Number(e.target.value) || 25)),
                    )
                  }
                  className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-[11px] tabular-nums focus:outline-none"
                />
                <span className="text-[9px] text-white/70">分</span>
              </div>
            </div>
            <div className="flex items-center justify-between text-[10px] bg-white/10 rounded-lg px-2 py-0.5">
              <span>短休</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={60}
                  aria-label="短休时长"
                  value={pomodoro.shortBreakMinutes}
                  onChange={(e) =>
                    handleDurationChange(
                      'shortBreakMinutes',
                      Math.max(1, Math.min(60, Number(e.target.value) || 5)),
                    )
                  }
                  className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-[11px] tabular-nums focus:outline-none"
                />
                <span className="text-[9px] text-white/70">分</span>
              </div>
            </div>
            <div className="flex items-center justify-between text-[10px] bg-white/10 rounded-lg px-2 py-0.5">
              <span>长休</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={90}
                  aria-label="长休时长"
                  value={pomodoro.longBreakMinutes}
                  onChange={(e) =>
                    handleDurationChange(
                      'longBreakMinutes',
                      Math.max(1, Math.min(90, Number(e.target.value) || 15)),
                    )
                  }
                  className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-[11px] tabular-nums focus:outline-none"
                />
                <span className="text-[9px] text-white/70">分</span>
              </div>
            </div>
            <select
              value={boundTodo && !boundTodo.done ? boundTodo.id : ''}
              onChange={(e) => handleSelectBoundTodo(e.target.value)}
              aria-label="绑定专注待办任务"
              className="w-full bg-black/25 border border-white/15 rounded-lg px-1.5 py-0.5 text-[10px] text-white focus:outline-none"
            >
              <option value="" className="bg-slate-900">
                绑定任务：无
              </option>
              {unfinishedTodos.map((todo) => (
                <option key={todo.id} value={todo.id} className="bg-slate-900">
                  {todo.text}
                </option>
              ))}
            </select>
            <div className="flex items-center justify-between gap-1 text-[9px] px-0.5">
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoStartNext}
                  onChange={toggleAutoStartNext}
                  className="accent-rose-500 cursor-pointer"
                />
                <span>自动续播</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyDesktop}
                  onChange={() => void toggleNotifyDesktop()}
                  className="accent-rose-500 cursor-pointer"
                />
                <span>桌面通知</span>
              </label>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center my-0.5 min-h-0">
            <div
              role="button"
              tabIndex={0}
              className="flex flex-col items-center justify-center cursor-pointer"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
              onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
              title="点击查看完整专注统计与任务绑定"
            >
              {renderRing(
                boundTodo && !boundTodo.done ? 66 : 74,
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
            </div>

            {pendingCheckoffTodo && !pendingCheckoffTodo.done ? (
              <div
                onPointerDown={stopPointer}
                className="mt-1 max-w-full flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/30 border border-emerald-300/40 text-[9px]"
              >
                <span className="truncate">{pendingCheckoffTodo.text}</span>
                <button
                  type="button"
                  onClick={() => handleCompleteBoundTodo(pendingCheckoffTodo.id)}
                  className="shrink-0 font-semibold text-emerald-100 underline cursor-pointer"
                >
                  完成
                </button>
              </div>
            ) : boundTodo && !boundTodo.done ? (
              <div
                onPointerDown={stopPointer}
                className="mt-1 max-w-full flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/25 text-[9px] text-white/90"
                title={`当前专注任务：${boundTodo.text}`}
              >
                <ListTodo className="w-2.5 h-2.5 shrink-0 text-sky-300" />
                <span className="truncate max-w-[100px]">{boundTodo.text}</span>
                <button
                  type="button"
                  onClick={() => handleCompleteBoundTodo(boundTodo.id)}
                  className="shrink-0 text-emerald-300 hover:text-emerald-200 cursor-pointer"
                  title="标记任务完成"
                  aria-label="标记绑定任务完成"
                >
                  <CheckCircle2 className="w-2.5 h-2.5" />
                </button>
              </div>
            ) : (
              configShowDailyCount && (
                <div className="mt-1 flex items-center gap-2 text-[9px] text-white/70 tabular-nums">
                  <span>7天 {stats.weekCount}</span>
                  <span>·</span>
                  <span>本月 {stats.monthCount}</span>
                </div>
              )
            )}
          </div>
        )}

        {/* Bottom Controls */}
        <div
          className="flex items-center justify-center gap-1 shrink-0"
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
            onClick={skipCurrentPhase}
            className="px-1.5 py-1 rounded-lg bg-white/12 hover:bg-white/22 transition cursor-pointer"
            title="跳过当前阶段"
            aria-label="跳过当前阶段"
          >
            <SkipForward className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={resetTimer}
            className="px-1.5 py-1 rounded-lg bg-white/12 hover:bg-white/22 transition cursor-pointer"
            title="重置"
            aria-label="重置"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>
      {statsPopover}
    </>
  );
};
