import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Globe2 } from 'lucide-react';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';
import { AnalogClockDial } from './world-clock/AnalogClockDial';
import { WorldClockPopover } from './world-clock/WorldClockPopover';
import { type DialStyle, GLOBAL_TIMEZONES, resolveZonedTime } from './world-clock/worldClockUtils';

export interface WorldClockWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const WorldClockWidget: React.FC<WorldClockWidgetProps> = ({ item }) => {
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const timezone =
    typeof item.config?.timezone === 'string' && item.config.timezone.trim()
      ? item.config.timezone.trim()
      : 'local';
  const rawLabel =
    typeof item.config?.label === 'string' && item.config.label.trim()
      ? item.config.label.trim()
      : '';
  const defaultPresetLabel =
    GLOBAL_TIMEZONES.find((p) => p.tz === timezone)?.label ??
    (timezone === 'local' ? '本地时间' : timezone.split('/').pop()?.replace(/_/g, ' ') || '时钟');
  const displayLabel =
    rawLabel && !(rawLabel === '本地时间' && timezone !== 'local') ? rawLabel : defaultPresetLabel;

  const format24h = item.config?.format24h !== false;
  const dialStyle: DialStyle =
    item.config?.dialStyle === 'analog' || item.config?.style === 'analog' ? 'analog' : 'digital';
  const showSeconds =
    typeof item.config?.showSeconds === 'boolean'
      ? item.config.showSeconds
      : dialStyle === 'analog' || item.size === '2x2' || item.size === '4x2';

  const [now, setNow] = useState(() => new Date());
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const openPopover = () => {
    setPopoverAnchorEl(cardRef.current);
    setPopoverOpen(true);
  };

  useEffect(() => {
    if (!isPageVisible) return;

    let timerId: number | null = null;
    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      const current = new Date();
      setNow(current);
      const delayMs = showSeconds
        ? 1000 - (current.getTime() % 1000) + 10
        : (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 20;
      timerId = window.setTimeout(scheduleNext, Math.max(200, delayMs));
    };

    scheduleNext();
    return clearTimer;
  }, [showSeconds, isPageVisible]);

  const zoned = useMemo(
    () => resolveZonedTime(now, timezone, format24h, showSeconds),
    [now, timezone, format24h, showSeconds],
  );

  const patchConfig = (patch: Record<string, unknown>) => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        ...patch,
      },
    });
  };

  const popoverNode = (
    <WorldClockPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={popoverAnchorEl}
      displayLabel={displayLabel}
      timezone={timezone}
      dialStyle={dialStyle}
      format24h={format24h}
      showSeconds={showSeconds}
      now={now}
      onPatchConfig={patchConfig}
    />
  );

  const bgGradient = zoned.isDaytime
    ? 'bg-gradient-to-br from-slate-800/75 via-slate-900/78 to-indigo-950/82'
    : 'bg-gradient-to-br from-slate-950/86 via-slate-900/84 to-indigo-950/88';

  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className={`w-full h-full flex flex-col items-center justify-center ${bgGradient} text-white p-1 select-none hover:brightness-110 transition cursor-pointer`}
          title={`${displayLabel} ${zoned.timeText}（点击切换时区与表盘样式）`}
        >
          {dialStyle === 'analog' ? (
            <AnalogClockDial
              sizePx={46}
              hour24={zoned.hour24}
              minute={zoned.minute}
              second={zoned.second}
              showSeconds={showSeconds}
              isDaytime={zoned.isDaytime}
            />
          ) : (
            <>
              <span className="text-[9px] text-sky-300 truncate max-w-full leading-none mb-0.5">
                {displayLabel}
              </span>
              <span className="text-sm font-bold clock-tabular leading-tight">
                {zoned.timeText.slice(0, 5)}
              </span>
              <span className="text-[8px] text-white/60 leading-none mt-0.5">
                {zoned.dayDiffLabel}
              </span>
            </>
          )}
        </div>
        {popoverNode}
      </>
    );
  }

  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className={`w-full h-full flex items-center justify-between gap-2 px-3 py-2 ${bgGradient} text-white select-none hover:brightness-110 transition cursor-pointer`}
          title="点击切换时区或表盘/数字样式"
        >
          <div className="min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[10px] text-sky-300 font-medium">
              <span className="truncate">{displayLabel}</span>
              <span className="text-white/50 shrink-0">· {zoned.dayDiffLabel}</span>
            </div>
            <div className="flex items-baseline gap-1 mt-0.5">
              <span className="text-xl font-bold clock-tabular leading-none">{zoned.timeText}</span>
              {zoned.period && (
                <span className="text-[10px] text-white/70 font-medium">{zoned.period}</span>
              )}
            </div>
            <span className="text-[9px] text-white/60 truncate mt-0.5">{zoned.dateLabel}</span>
          </div>

          <AnalogClockDial
            sizePx={46}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
        </div>
        {popoverNode}
      </>
    );
  }

  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
          className={`w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 ${bgGradient} text-white select-none hover:brightness-110 transition cursor-pointer`}
          title="点击切换时区或表盘样式"
        >
          <span className="text-[10px] font-medium text-sky-300 truncate max-w-full">
            {displayLabel}
          </span>
          <AnalogClockDial
            sizePx={52}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
          <div className="flex flex-col items-center">
            <span className="text-xs font-bold clock-tabular">{zoned.timeText}</span>
            <span className="text-[9px] text-white/60">{zoned.dayDiffLabel}</span>
          </div>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x2 and 4x2
  const isWide = item.size === '4x2';
  return (
    <>
      <div
        ref={cardRef}
        role="button"
        tabIndex={0}
        onPointerDown={stopPointer}
        onClick={openPopover}
        onKeyDown={(e) => handleRoleButtonKeyDown(e, openPopover)}
        className={`w-full h-full flex ${
          isWide
            ? 'flex-row items-center justify-around px-5'
            : 'flex-col items-center justify-between p-3'
        } ${bgGradient} text-white select-none hover:brightness-108 transition cursor-pointer`}
        title="点击切换世界时钟城市与表盘样式"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
          <Globe2 className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{displayLabel}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/75">
            {zoned.dayDiffLabel} · {zoned.offsetDiffLabel}
          </span>
        </div>

        {dialStyle === 'analog' ? (
          <AnalogClockDial
            sizePx={isWide ? 96 : 78}
            hour24={zoned.hour24}
            minute={zoned.minute}
            second={zoned.second}
            showSeconds={showSeconds}
            isDaytime={zoned.isDaytime}
          />
        ) : (
          <div className="flex items-baseline gap-1.5">
            <span
              className={`font-bold clock-tabular leading-none ${isWide ? 'text-4xl' : 'text-2xl'}`}
            >
              {zoned.timeText}
            </span>
            {zoned.period && (
              <span className="text-xs text-white/70 font-medium">{zoned.period}</span>
            )}
          </div>
        )}

        <div className="text-[11px] text-white/75 flex items-center gap-1.5">
          {dialStyle === 'analog' && (
            <span className="font-semibold clock-tabular text-white">{zoned.timeText} ·</span>
          )}
          <span>{zoned.dateLabel}</span>
        </div>
      </div>
      {popoverNode}
    </>
  );
};

export default WorldClockWidget;
