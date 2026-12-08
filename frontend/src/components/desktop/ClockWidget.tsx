import React, { useEffect, useState } from 'react';
import { useDesktopStore } from '@/store/useDesktopStore';
import {
  formatClockTime,
  formatLunarShort,
  formatMonthDay,
  formatWeekday,
} from '@/utils/lunar';
import { toast } from './ToastContainer';

export const ClockWidget: React.FC = () => {
  const clock = useDesktopStore((s) => s.settings.clock);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);

  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (!clock.visible) return;

    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      const current = new Date();
      setNow(current);
      // Align to next second when showing seconds; otherwise align to next minute rollover
      const delayMs = clock.showSeconds
        ? 1000 - (current.getTime() % 1000) + 10
        : (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 20;
      timerId = window.setTimeout(scheduleNext, Math.max(200, delayMs));
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();
      } else {
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [clock.visible, clock.showSeconds]);

  if (!clock.visible) {
    return <div className={layoutMode === 'minimal' ? 'h-4' : 'h-8'} />;
  }

  const { time, period } = formatClockTime(now, clock.format24h, clock.showSeconds);
  const dateParts: string[] = [];
  if (clock.showDate) dateParts.push(formatMonthDay(now));
  if (clock.showWeekday) dateParts.push(formatWeekday(now));
  if (clock.showLunar) dateParts.push(formatLunarShort(now));

  const handleDoubleClick = () => {
    const nextMinimal = layoutMode === 'widget';
    toggleLayoutMode();
    toast.info(nextMinimal ? '已进入极简模式' : '已返回组件模式');
  };

  return (
    <div
      onDoubleClick={handleDoubleClick}
      title="双击切换极简 / 组件模式"
      className="group flex cursor-pointer flex-col items-center justify-center select-none"
      style={{ color: clock.color || '#ffffff' }}
    >
      <div className="flex items-baseline justify-center gap-1.5">
        <time
          className="clock-tabular transition-transform duration-200 group-hover:scale-[1.015]"
          style={{
            fontSize: `${clock.fontSize}px`,
            fontWeight: clock.fontWeight || 500,
          }}
        >
          {time}
        </time>
        {!clock.format24h && period && (
          <span
            className="font-medium tracking-wider opacity-85"
            style={{
              fontSize: `${Math.max(14, Math.round(clock.fontSize * 0.28))}px`,
              textShadow: '0 2px 8px rgba(0,0,0,0.28)',
            }}
          >
            {period}
          </span>
        )}
      </div>

      {dateParts.length > 0 && (
        <div
          className="mt-1 flex items-center gap-2.5 text-[14px] font-normal tracking-wide opacity-85"
          style={{ textShadow: '0 1px 6px rgba(0,0,0,0.35)' }}
        >
          {dateParts.map((part, idx) => (
            <span key={`${part}-${idx}`}>{part}</span>
          ))}
        </div>
      )}
    </div>
  );
};
