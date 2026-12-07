import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Flame,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';

export interface PomodoroWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

type PomodoroMode = 'focus' | 'shortBreak' | 'longBreak';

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

    const notes = [523.25, 659.25, 783.99]; // C5 - E5 - G5 pleasant chord arpeggio
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.6);
    });

    setTimeout(() => {
      void ctx.close();
    }, 1200);
  } catch {
    // Ignore audio permission errors
  }
}

function formatSeconds(totalSec: number): string {
  const safe = Math.max(0, Math.ceil(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const PomodoroWidget: React.FC<PomodoroWidgetProps> = ({ item, width }) => {
  const pomodoro = useDesktopStore((s) => s.widgetData.pomodoro);
  const updatePomodoroConfig = useDesktopStore((s) => s.updatePomodoroConfig);
  const incrementPomodoroCount = useDesktopStore((s) => s.incrementPomodoroCount);

  const [mode, setMode] = useState<PomodoroMode>('focus');
  const [isRunning, setIsRunning] = useState(false);
  const [muted, setMuted] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const getDurationSeconds = useCallback(
    (targetMode: PomodoroMode) => {
      if (targetMode === 'shortBreak') return Math.max(1, pomodoro.shortBreakMinutes) * 60;
      if (targetMode === 'longBreak') return Math.max(1, pomodoro.longBreakMinutes) * 60;
      return Math.max(1, pomodoro.focusMinutes) * 60;
    },
    [pomodoro.focusMinutes, pomodoro.shortBreakMinutes, pomodoro.longBreakMinutes],
  );

  const totalSeconds = getDurationSeconds(mode);
  const [secondsLeft, setSecondsLeft] = useState<number>(() => getDurationSeconds('focus'));
  const endTimeRef = useRef<number | null>(null);

  // Sync remaining time when user changes duration while paused
  useEffect(() => {
    if (!isRunning) {
      setSecondsLeft(getDurationSeconds(mode));
    }
  }, [getDurationSeconds, mode, isRunning]);

  useEffect(() => {
    if (!isRunning) {
      endTimeRef.current = null;
      return;
    }

    endTimeRef.current = Date.now() + secondsLeft * 1000;

    const timer = window.setInterval(() => {
      if (!endTimeRef.current) return;
      const remaining = Math.max(0, Math.round((endTimeRef.current - Date.now()) / 1000));
      setSecondsLeft(remaining);

      if (remaining <= 0) {
        window.clearInterval(timer);
        endTimeRef.current = null;
        setIsRunning(false);
        if (!muted) playCompletionChime();

        if (mode === 'focus') {
          incrementPomodoroCount();
          setMode('shortBreak');
          setSecondsLeft(getDurationSeconds('shortBreak'));
        } else {
          setMode('focus');
          setSecondsLeft(getDurationSeconds('focus'));
        }
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [isRunning, mode, muted, incrementPomodoroCount, getDurationSeconds]);

  const toggleRun = () => {
    setIsRunning((prev) => !prev);
  };

  const resetTimer = () => {
    setIsRunning(false);
    endTimeRef.current = null;
    setSecondsLeft(getDurationSeconds(mode));
  };

  const switchMode = (nextMode: PomodoroMode) => {
    setIsRunning(false);
    endTimeRef.current = null;
    setMode(nextMode);
    setSecondsLeft(getDurationSeconds(nextMode));
  };

  const progress = totalSeconds > 0 ? 1 - secondsLeft / totalSeconds : 0;
  const meta = MODE_META[mode];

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

  // 1x1: Compact ring + MM:SS; click toggles start/pause
  if (item.size === '1x1') {
    return (
      <button
        type="button"
        onPointerDown={stopPointer}
        onClick={toggleRun}
        onDoubleClick={(e) => {
          e.stopPropagation();
          resetTimer();
        }}
        className={`w-full h-full flex items-center justify-center bg-gradient-to-br ${meta.gradient} text-white hover:brightness-110 transition cursor-pointer p-1`}
        title={`番茄钟（${meta.shortLabel}）：单击开始/暂停，双击重置`}
      >
        {renderRing(
          52,
          3.5,
          <>
            <span className="text-[11px] font-bold tabular-nums leading-none">
              {formatSeconds(secondsLeft)}
            </span>
            <span className="text-[8px] text-white/75 mt-0.5 leading-none">
              {isRunning ? '暂停' : meta.shortLabel}
            </span>
          </>,
        )}
      </button>
    );
  }

  // 2x1: Sleek horizontal focus bar (compact at 160px width so labels never wrap)
  if (item.size === '2x1') {
    const showRing = width >= 190;
    const progressPct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
    return (
      <div
        className={`relative w-full h-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 bg-gradient-to-br ${meta.gradient} text-white select-none overflow-hidden`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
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
              <button
                type="button"
                onPointerDown={stopPointer}
                onClick={() => switchMode(mode === 'focus' ? 'shortBreak' : 'focus')}
                className="text-[10px] font-medium text-white/85 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                title="切换专注/休息"
              >
                {meta.shortLabel}
              </button>
              <span className="text-[9px] text-white/65 whitespace-nowrap shrink-0">
                · {pomodoro.completedCount}次
              </span>
            </div>
            <div className="text-[17px] font-bold tabular-nums leading-tight whitespace-nowrap">
              {formatSeconds(secondsLeft)}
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
    );
  }

  // 1x2: Vertical focus card
  if (item.size === '1x2') {
    return (
      <div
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

        {renderRing(
          52,
          3.5,
          <span className="text-xs font-bold tabular-nums">{formatSeconds(secondsLeft)}</span>,
        )}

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
          <span className="text-[9px] text-white/70">完成 {pomodoro.completedCount}</span>
        </div>
      </div>
    );
  }

  // 4x2: Wide Focus Studio
  if (item.size === '4x2') {
    return (
      <div
        className={`w-full h-full flex items-center gap-3 p-3 bg-gradient-to-br ${meta.gradient} text-white select-none`}
      >
        {/* Left Ring */}
        <div className="flex items-center justify-center pl-1">
          {renderRing(
            116,
            6,
            <>
              <span className="text-[10px] text-white/75">{meta.label}</span>
              <span className="text-2xl font-bold tabular-nums leading-tight">
                {formatSeconds(secondsLeft)}
              </span>
              <span className="text-[10px] text-white/70 mt-0.5">
                已完成 {pomodoro.completedCount} 个
              </span>
            </>,
          )}
        </div>

        {/* Right Controls & Config */}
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
            <button
              type="button"
              onClick={() => setMuted((v) => !v)}
              className="p-1 rounded-md hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
              title={muted ? '开启提示音' : '静音'}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Inline Duration Adjusters */}
          <div className="grid grid-cols-3 gap-1.5" onPointerDown={stopPointer}>
            <label className="bg-white/10 rounded-lg px-2 py-1 flex flex-col">
              <span className="text-[9px] text-white/65">专注(分)</span>
              <input
                type="number"
                min={5}
                max={90}
                value={pomodoro.focusMinutes}
                onChange={(e) =>
                  updatePomodoroConfig({
                    focusMinutes: Math.max(1, Math.min(90, Number(e.target.value) || 25)),
                  })
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none"
              />
            </label>
            <label className="bg-white/10 rounded-lg px-2 py-1 flex flex-col">
              <span className="text-[9px] text-white/65">短休(分)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={pomodoro.shortBreakMinutes}
                onChange={(e) =>
                  updatePomodoroConfig({
                    shortBreakMinutes: Math.max(1, Math.min(30, Number(e.target.value) || 5)),
                  })
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none"
              />
            </label>
            <label className="bg-white/10 rounded-lg px-2 py-1 flex flex-col">
              <span className="text-[9px] text-white/65">长休(分)</span>
              <input
                type="number"
                min={5}
                max={60}
                value={pomodoro.longBreakMinutes}
                onChange={(e) =>
                  updatePomodoroConfig({
                    longBreakMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 15)),
                  })
                }
                className="w-full bg-transparent text-xs font-semibold tabular-nums focus:outline-none"
              />
            </label>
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
    );
  }

  // 2x2: Standard full circular Pomodoro card
  return (
    <div
      className={`w-full h-full flex flex-col justify-between p-2.5 bg-gradient-to-br ${meta.gradient} text-white select-none`}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-1 shrink-0">
        <div
          className="flex items-center gap-0.5 bg-black/20 rounded-md p-0.5"
          onPointerDown={stopPointer}
        >
          {(['focus', 'shortBreak'] as const).map((m) => (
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
            onClick={() => setMuted((v) => !v)}
            className="p-0.5 rounded hover:bg-white/15 text-white/75 hover:text-white cursor-pointer"
            title={muted ? '开启提示音' : '静音'}
          >
            {muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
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

      {/* Center Ring or Settings */}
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
                min={5}
                max={90}
                value={pomodoro.focusMinutes}
                onChange={(e) =>
                  updatePomodoroConfig({
                    focusMinutes: Math.max(1, Math.min(90, Number(e.target.value) || 25)),
                  })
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
                max={30}
                value={pomodoro.shortBreakMinutes}
                onChange={(e) =>
                  updatePomodoroConfig({
                    shortBreakMinutes: Math.max(1, Math.min(30, Number(e.target.value) || 5)),
                  })
                }
                className="w-10 text-right bg-black/20 rounded px-1 py-0.5 text-xs tabular-nums focus:outline-none"
              />
              <span className="text-[10px] text-white/70">分</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center my-0.5">
          {renderRing(
            82,
            4.5,
            <>
              <span className="text-lg font-bold tabular-nums leading-none">
                {formatSeconds(secondsLeft)}
              </span>
              <span className="text-[9px] text-white/75 mt-0.5">
                已完成 {pomodoro.completedCount}
              </span>
            </>,
          )}
        </div>
      )}

      {/* Bottom Controls */}
      <div className="flex items-center justify-center gap-2 shrink-0" onPointerDown={stopPointer}>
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
  );
};
