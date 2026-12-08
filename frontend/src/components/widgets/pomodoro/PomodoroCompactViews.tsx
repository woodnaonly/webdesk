import type React from 'react';
import { BarChart3, Flame, Pause, Play, RotateCcw } from 'lucide-react';
import type { PomodoroMode } from '@/utils/pomodoroSync';
import { handleRoleButtonKeyDown, stopPointer } from '../widgetShared';
import { formatSeconds, type ModeMeta, type PomodoroHistoryStats } from './pomodoroHelpers';
import { PomodoroProgressRing } from './PomodoroStatsPopover';

export interface PomodoroCompactViewProps {
  size: '1x1' | '2x1' | '1x2';
  width: number;
  cardRef: React.RefObject<HTMLDivElement | null>;
  mode: PomodoroMode;
  meta: ModeMeta;
  isRunning: boolean;
  clampedDisplaySec: number;
  progress: number;
  configShowDailyCount: boolean;
  stats: PomodoroHistoryStats;
  onToggleRun: () => void;
  onResetTimer: () => void;
  onSwitchMode: (mode: PomodoroMode) => void;
  onOpenStats: () => void;
}

export const PomodoroCompactView: React.FC<PomodoroCompactViewProps> = ({
  size,
  width,
  cardRef,
  mode,
  meta,
  isRunning,
  clampedDisplaySec,
  progress,
  configShowDailyCount,
  stats,
  onToggleRun,
  onResetTimer,
  onSwitchMode,
  onOpenStats,
}) => {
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

  // 1x1: Compact ring + quick play/pause + top-right stats popover trigger
  if (size === '1x1') {
    return (
      <div
        ref={cardRef}
        role="button"
        tabIndex={0}
        onPointerDown={stopPointer}
        onClick={onToggleRun}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          handleRoleButtonKeyDown(e, onToggleRun);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onOpenStats();
        }}
        className={`relative w-full h-full flex items-center justify-center bg-gradient-to-br ${meta.gradient} text-white hover:brightness-110 transition cursor-pointer p-1`}
        title={`番茄钟（${meta.shortLabel}）：单击开始/暂停，点击右上角查看专注统计`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenStats();
          }}
          className="absolute top-1 right-1 p-0.5 rounded bg-black/25 hover:bg-black/45 text-white/80 hover:text-white transition cursor-pointer z-10"
          title="展开专注统计与设置"
          aria-label="展开专注统计与设置"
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
    );
  }

  // 2x1: Sleek horizontal focus bar + ActionPopover stats trigger
  if (size === '2x1') {
    const showRing = width >= 190;
    const progressPct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
    return (
      <div
        ref={cardRef}
        className={`relative w-full h-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 bg-gradient-to-br ${meta.gradient} text-white select-none overflow-hidden`}
      >
        <div
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={onOpenStats}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, onOpenStats)}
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
            onClick={onToggleRun}
            className="w-6 h-6 rounded-full bg-white/22 hover:bg-white/32 flex items-center justify-center transition cursor-pointer"
            aria-label={isRunning ? '暂停' : '开始'}
          >
            {isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={onResetTimer}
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
  return (
    <div
      ref={cardRef}
      className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 bg-gradient-to-b ${meta.gradient} text-white select-none`}
    >
      <button
        type="button"
        onPointerDown={stopPointer}
        onClick={() => onSwitchMode(mode === 'focus' ? 'shortBreak' : 'focus')}
        className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
      >
        {meta.shortLabel}
      </button>

      <div
        role="button"
        tabIndex={0}
        onPointerDown={stopPointer}
        onClick={onOpenStats}
        onKeyDown={(e) => handleRoleButtonKeyDown(e, onOpenStats)}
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
            onClick={onToggleRun}
            aria-label={isRunning ? '暂停' : '开始'}
            className="w-6 h-6 rounded-full bg-white/22 hover:bg-white/32 flex items-center justify-center cursor-pointer"
          >
            {isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={onResetTimer}
            aria-label="重置"
            className="w-6 h-6 rounded-full bg-white/12 hover:bg-white/22 flex items-center justify-center cursor-pointer"
          >
            <RotateCcw className="w-2.5 h-2.5" />
          </button>
        </div>
        <button
          type="button"
          onClick={onOpenStats}
          className="text-[9px] text-white/75 hover:text-white cursor-pointer"
        >
          今日 {stats.todayCount} · 7天 {stats.weekCount}
        </button>
      </div>
    </div>
  );
};
