import type React from 'react';
import { CalendarClock, CalendarHeart, MoonStar, Repeat, Sparkles, X } from 'lucide-react';
import { ActionPopover } from '../ActionPopover';
import {
  ACCENT_SWATCHES,
  HOLIDAY_PRESETS,
  buildHolidayPresetConfig,
  type ComputedCountdown,
} from './countdownMath';

export interface CountdownEditPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  title: string;
  inputTitle?: string;
  onTitleBlur?: () => void;
  targetDateStr: string;
  mode: 'countdown' | 'anniversary';
  isLunar: boolean;
  repeatYearly: boolean;
  accentColor: string;
  summaryText: string;
  anniversaryLabel: string | null;
  details: ComputedCountdown;
  onPatchConfig: (patch: Record<string, unknown>) => void;
}

export const CountdownEditPopover: React.FC<CountdownEditPopoverProps> = ({
  open,
  onClose,
  anchorEl,
  title,
  inputTitle,
  onTitleBlur,
  targetDateStr,
  mode,
  isLunar,
  repeatYearly,
  accentColor,
  summaryText,
  anniversaryLabel,
  details,
  onPatchConfig,
}) => (
  <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={384} maxHeight={580}>
    <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
      <div className="flex items-center gap-2 text-sm font-semibold">
        {mode === 'anniversary' ? (
          <CalendarHeart className="w-4 h-4" style={{ color: accentColor }} />
        ) : (
          <CalendarClock className="w-4 h-4" style={{ color: accentColor }} />
        )}
        <span>倒数与纪念日设置</span>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="mac-traffic-close"
        aria-label="关闭倒数日面板"
      >
        <X className="w-2.5 h-2.5" />
      </button>
    </div>

    <div className="p-4 space-y-3.5 overflow-y-auto mac-scrollbar">
      {/* Hero Preview */}
      <div
        className="rounded-2xl p-3.5 text-white border border-white/15"
        style={{
          background: `linear-gradient(135deg, ${accentColor}cc 0%, rgba(15,23,42,0.92) 100%)`,
        }}
      >
        <div className="flex items-center justify-between text-xs text-white/85">
          <span className="font-medium truncate">{title}</span>
          <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px] shrink-0">
            {mode === 'anniversary' ? '纪念日正计时' : '倒计时'} · {isLunar ? '农历' : '公历'}
            {repeatYearly && mode !== 'anniversary' ? ' · 每年' : ''}
          </span>
        </div>
        <div className="my-2 flex items-baseline gap-1.5 flex-wrap">
          <span className="text-xs text-white/85">{summaryText}</span>
          {anniversaryLabel && (
            <span className="px-1.5 py-0.5 rounded-full bg-white/18 text-[10px] font-semibold">
              {anniversaryLabel}
            </span>
          )}
          {!details.isPast && !details.isToday && details.absDays <= 2 && (
            <span className="text-xs text-white/80 tabular-nums ml-1">
              {details.hoursPart}小时 {details.minutesPart}分
            </span>
          )}
        </div>
        <div className="text-[11px] text-white/75 flex items-center justify-between">
          <span>{details.formattedDateText}</span>
          <span>{details.lunarHint}</span>
        </div>
      </div>

      {/* Mode Switch: Countdown vs Anniversary */}
      <div className="grid grid-cols-2 gap-1.5 bg-white/8 p-1 rounded-xl border border-white/10">
        <button
          type="button"
          onClick={() => onPatchConfig({ mode: 'countdown', countUp: false })}
          className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
            mode === 'countdown'
              ? 'bg-sky-500 text-white shadow-xs'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <CalendarClock className="w-3.5 h-3.5" />
          <span>倒计时</span>
        </button>
        <button
          type="button"
          onClick={() => onPatchConfig({ mode: 'anniversary', repeatYearly: false })}
          className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
            mode === 'anniversary'
              ? 'bg-rose-500 text-white shadow-xs'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <CalendarHeart className="w-3.5 h-3.5" />
          <span>纪念日正计时</span>
        </button>
      </div>

      {/* Quick Holiday Presets */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1 text-[11px] text-white/65">
          <Sparkles className="w-3 h-3 text-amber-300" />
          <span>常用节假日快捷预设</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {HOLIDAY_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onPatchConfig(buildHolidayPresetConfig(preset))}
              className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/18 border border-white/10 text-[11px] text-white/90 transition cursor-pointer"
            >
              {preset.label}
              {preset.isLunar ? (
                <span className="text-[9px] text-amber-300/90 ml-0.5">农</span>
              ) : (
                ''
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Form Controls */}
      <div className="space-y-2.5 text-xs">
        <label className="block space-y-1">
          <span className="text-[11px] text-white/65">事件标题</span>
          <input
            type="text"
            value={inputTitle ?? title}
            onChange={(e) => onPatchConfig({ title: e.target.value })}
            onBlur={onTitleBlur}
            placeholder="例如：考研 / 发版日 / 恋爱纪念日 / 妈妈生日"
            className="w-full bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none focus:border-sky-400"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] text-white/65">
            {isLunar
              ? '目标农历年月日（按数字输入如 2026-08-15 代表农历八月十五）'
              : mode === 'anniversary'
                ? '纪念日起始公历日期'
                : '目标公历日期'}
          </span>
          <input
            type="date"
            value={targetDateStr}
            onChange={(e) => onPatchConfig({ targetDate: e.target.value })}
            className="w-full bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400"
          />
        </label>

        {/* Calendar Type & Repeat */}
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => onPatchConfig({ isLunar: !isLunar })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-xs transition cursor-pointer ${
              isLunar
                ? 'bg-amber-500/25 border-amber-400/40 text-amber-200 font-medium'
                : 'bg-white/8 border-white/12 text-white/75 hover:bg-white/14'
            }`}
          >
            <MoonStar className="w-3.5 h-3.5" />
            <span>{isLunar ? '农历模式' : '公历模式'}</span>
          </button>

          <button
            type="button"
            disabled={mode === 'anniversary'}
            onClick={() => onPatchConfig({ repeatYearly: !repeatYearly })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-xs transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              repeatYearly && mode !== 'anniversary'
                ? 'bg-sky-500/25 border-sky-400/40 text-sky-200 font-medium'
                : 'bg-white/8 border-white/12 text-white/75 hover:bg-white/14'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>
              {mode === 'anniversary' ? '正计时累计' : repeatYearly ? '每年自动循环' : '单次目标日'}
            </span>
          </button>
        </div>

        {/* Swatches */}
        <div className="pt-1">
          <span className="text-[11px] text-white/65 block mb-1.5">卡片主题色</span>
          <div className="flex items-center gap-2">
            {ACCENT_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                onClick={() => onPatchConfig({ accentColor: swatch })}
                className={`w-6 h-6 rounded-full border-2 transition cursor-pointer ${
                  accentColor.toLowerCase() === swatch.toLowerCase()
                    ? 'border-white scale-110'
                    : 'border-white/25 opacity-80 hover:opacity-100'
                }`}
                style={{ backgroundColor: swatch }}
                aria-label={`主题色 ${swatch}`}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  </ActionPopover>
);
