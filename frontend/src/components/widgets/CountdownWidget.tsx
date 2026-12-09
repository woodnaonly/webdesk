import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CalendarHeart, Sparkles } from 'lucide-react';
import { usePageVisibility } from '@/hooks/usePageVisibility';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import { CountdownEditPopover } from './countdown/CountdownEditPopover';
import {
  computeCountdownDetails,
  getDefaultNextNewYear,
  sanitizeAccentColor,
} from './countdown/countdownMath';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';

export interface CountdownWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const CountdownWidget: React.FC<CountdownWidgetProps> = ({ item }) => {
  const { t, locale } = useI18n();
  const updateItem = useDesktopStore((s) => s.updateItem);
  const isPageVisible = usePageVisibility();

  const defaultTitle = locale === 'en-US' ? t('widget.countdown') : '新年倒计时';
  const rawTitle = typeof item.config?.title === 'string' ? item.config.title : defaultTitle;
  const title = rawTitle.trim() ? rawTitle.trim() : defaultTitle;
  const targetDateStr =
    typeof item.config?.targetDate === 'string' && item.config.targetDate.trim()
      ? item.config.targetDate.trim()
      : getDefaultNextNewYear();
  const repeatYearly = Boolean(item.config?.repeatYearly);
  const isLunar = Boolean(item.config?.isLunar || item.config?.calendarType === 'lunar');
  const mode: 'countdown' | 'anniversary' =
    item.config?.mode === 'anniversary' || item.config?.countUp === true
      ? 'anniversary'
      : 'countdown';
  const isAnniversaryMode = mode === 'anniversary';
  const accentColor = sanitizeAccentColor(item.config?.accentColor);

  const [now, setNow] = useState(() => new Date());
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const details = useMemo(
    () => computeCountdownDetails(now, targetDateStr, isLunar, repeatYearly, isAnniversaryMode),
    [now, targetDateStr, isLunar, repeatYearly, isAnniversaryMode],
  );

  // Adaptive low-power timer: 60s when within 48h, 15min otherwise; 0 wakeups when tab is hidden
  const isNearTarget = !details.isPast && details.absDays <= 2;
  useEffect(() => {
    if (!isPageVisible) return;
    setNow(new Date());
    const intervalMs = isNearTarget ? 60_000 : 15 * 60_000;
    const id = window.setInterval(() => {
      setNow(new Date());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [isPageVisible, isNearTarget]);

  const patchConfig = (patch: Record<string, unknown>) => {
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        ...patch,
      },
    });
  };

  const openPopover = () => {
    setPopoverAnchorEl(cardRef.current);
    setPopoverOpen(true);
  };

  const commitTitleFallbackIfEmpty = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) {
      patchConfig({ title: defaultTitle });
    } else if (trimmed !== candidate) {
      patchConfig({ title: trimmed });
    }
  };

  const closePopover = () => {
    if (typeof item.config?.title === 'string') {
      commitTitleFallbackIfEmpty(item.config.title);
    }
    setPopoverOpen(false);
  };

  const badgeText = details.isToday
    ? '就是今天'
    : details.isPast
      ? '已经过去'
      : isAnniversaryMode
        ? '即将开始'
        : '还有';

  const anniversaryLabel =
    isAnniversaryMode && details.isPast && details.anniversaryYears >= 1
      ? `第 ${details.anniversaryYears} 周年`
      : null;

  const summaryText = details.isToday
    ? `${title} · 就是今天`
    : details.isPast
      ? `已经过去 ${details.absDays} 天`
      : `距离 ${title} 还有 ${details.absDays} 天`;

  const popoverNode = (
    <CountdownEditPopover
      open={popoverOpen}
      onClose={closePopover}
      anchorEl={popoverAnchorEl}
      title={title}
      inputTitle={rawTitle}
      onTitleBlur={() => commitTitleFallbackIfEmpty(rawTitle)}
      targetDateStr={targetDateStr}
      mode={mode}
      isLunar={isLunar}
      repeatYearly={repeatYearly}
      accentColor={accentColor}
      summaryText={summaryText}
      anniversaryLabel={anniversaryLabel}
      details={details}
      onPatchConfig={patchConfig}
    />
  );

  const cardStyle: React.CSSProperties = {
    background: `linear-gradient(135deg, ${accentColor}bf 0%, rgba(15, 23, 42, 0.88) 100%)`,
  };

  // 1x1: Compact Day Badge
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
          className="w-full h-full flex flex-col items-center justify-between p-1.5 text-white select-none hover:brightness-110 transition cursor-pointer"
          style={cardStyle}
          title={`${title} · ${badgeText} ${details.absDays} 天`}
        >
          <span className="text-[9px] text-white/85 truncate max-w-full leading-tight font-medium">
            {title}
          </span>
          <div className="flex items-baseline gap-0.5">
            {details.isToday ? (
              <span className="text-xs font-extrabold">今天🎉</span>
            ) : (
              <>
                <span className="text-lg font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[8px] text-white/80">天</span>
              </>
            )}
          </div>
          <span className="text-[8px] px-1 rounded bg-black/25 text-white/80 leading-tight">
            {badgeText}
          </span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x1: Sleek Horizontal Milestone Banner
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
          className="relative w-full h-full flex items-center justify-between gap-2 px-3 py-2 text-white select-none hover:brightness-108 transition cursor-pointer overflow-hidden"
          style={cardStyle}
          title="点击编辑倒数纪念日"
        >
          <div className="min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 text-[11px] font-semibold truncate">
              {details.isPast ? (
                <CalendarHeart className="w-3.5 h-3.5 shrink-0 text-white/90" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5 shrink-0 text-white/90" />
              )}
              <span className="truncate">{title}</span>
            </div>
            <div className="text-[10px] text-white/75 truncate mt-0.5">
              {isLunar ? details.lunarHint : details.formattedDateText.slice(0, 10)}
            </div>
          </div>

          <div className="flex flex-col items-end justify-center shrink-0">
            <span className="text-[9px] text-white/80 leading-none mb-0.5">
              {anniversaryLabel ? `${badgeText} · ${anniversaryLabel}` : badgeText}
            </span>
            {details.isToday ? (
              <span className="text-base font-extrabold flex items-center gap-0.5">
                <Sparkles className="w-3.5 h-3.5" /> 今天
              </span>
            ) : (
              <div className="flex items-baseline gap-0.5">
                <span className="text-2xl font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[10px] text-white/85 font-medium">天</span>
              </div>
            )}
          </div>
        </div>
        {popoverNode}
      </>
    );
  }

  // 1x2: Vertical Milestone Poster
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
          className="w-full h-full flex flex-col items-center justify-between py-2.5 px-1.5 text-white select-none hover:brightness-108 transition cursor-pointer"
          style={cardStyle}
          title="点击编辑倒数纪念日"
        >
          <span className="text-[10px] font-semibold text-center line-clamp-2 leading-tight px-0.5">
            {title}
          </span>
          <div className="flex flex-col items-center">
            <span className="text-[9px] text-white/75 mb-0.5">{badgeText}</span>
            {details.isToday ? (
              <span className="text-sm font-extrabold">今天🎉</span>
            ) : (
              <>
                <span className="text-2xl font-extrabold tabular-nums leading-none">
                  {details.absDays}
                </span>
                <span className="text-[10px] text-white/80 mt-0.5">DAYS</span>
              </>
            )}
          </div>
          <span className="text-[9px] text-white/75 truncate max-w-full">
            {details.formattedDateText.slice(5, 10)}
          </span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x2 & 4x2: Rich Milestone Card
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
            ? 'flex-row items-center justify-between px-5 py-3.5'
            : 'flex-col justify-between p-3'
        } text-white select-none hover:brightness-106 transition cursor-pointer`}
        style={cardStyle}
        title="点击配置倒数日 / 纪念日"
      >
        <div
          className={isWide ? 'space-y-1.5 max-w-[55%]' : 'flex items-center justify-between gap-1'}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {details.isPast ? (
              <CalendarHeart className="w-4 h-4 shrink-0" />
            ) : (
              <CalendarClock className="w-4 h-4 shrink-0" />
            )}
            <span className={`${isWide ? 'text-base' : 'text-xs'} font-semibold truncate`}>
              {title}
            </span>
          </div>
          {isWide ? (
            <div className="text-xs text-white/80 space-y-0.5">
              <div>
                {isAnniversaryMode ? '起始日' : '目标日'}：{details.formattedDateText}
              </div>
              <div className="text-white/65">
                {details.lunarHint}
                {repeatYearly && !isAnniversaryMode ? ' · 每年循环' : ''}
                {anniversaryLabel ? ` · ${anniversaryLabel}` : ''}
              </div>
            </div>
          ) : (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/25 text-white/85 shrink-0">
              {anniversaryLabel ?? badgeText}
            </span>
          )}
        </div>

        <div className={isWide ? 'text-right' : 'my-1'}>
          <div className={`${isWide ? 'text-xs' : 'text-[10px]'} text-white/80 mb-0.5`}>
            {details.isToday
              ? '就是今天'
              : details.isPast
                ? `已经过去 ${details.absDays} 天`
                : `距离 ${title} 还有 ${details.absDays} 天`}
          </div>
          {details.isToday ? (
            <div className="text-2xl font-extrabold flex items-center gap-1.5">
              <Sparkles className="w-5 h-5" />
              <span>就是今天！</span>
            </div>
          ) : (
            <div className={`flex items-baseline gap-1 ${isWide ? 'justify-end' : ''}`}>
              <span
                className={`${
                  isWide ? 'text-5xl' : 'text-3xl'
                } font-extrabold tabular-nums leading-none tracking-tight`}
              >
                {details.absDays}
              </span>
              <span className="text-xs text-white/85 font-medium">天</span>
              {!details.isPast && details.absDays <= 2 && (
                <span className="text-[11px] text-white/80 tabular-nums ml-1">
                  {details.hoursPart}h {details.minutesPart}m
                </span>
              )}
            </div>
          )}
        </div>

        {!isWide && (
          <div className="space-y-1.5">
            <div className="h-1 w-full rounded-full bg-black/25 overflow-hidden">
              <div
                className="h-full rounded-full bg-white/85 transition-all duration-500"
                style={{ width: `${details.yearProgressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-white/80">
              <span className="truncate">{details.formattedDateText.slice(0, 10)}</span>
              <span className="truncate text-white/70">{details.lunarHint}</span>
            </div>
          </div>
        )}
      </div>
      {popoverNode}
    </>
  );
};

export default CountdownWidget;
