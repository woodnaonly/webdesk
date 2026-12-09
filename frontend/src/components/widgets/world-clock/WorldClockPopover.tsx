import type React from 'react';
import { useMemo, useState } from 'react';
import { Clock as ClockIcon, Globe2, Search, Watch, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { ActionPopover } from '../ActionPopover';
import { type DialStyle, GLOBAL_TIMEZONES, resolveZonedTime } from './worldClockUtils';

export interface WorldClockPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  displayLabel: string;
  timezone: string;
  dialStyle: DialStyle;
  format24h: boolean;
  showSeconds: boolean;
  now?: Date;
  onPatchConfig: (patch: Record<string, unknown>) => void;
}

export const WorldClockPopover: React.FC<WorldClockPopoverProps> = ({
  open,
  onClose,
  anchorEl,
  displayLabel,
  timezone,
  dialStyle,
  format24h,
  showSeconds,
  now,
  onPatchConfig,
}) => {
  const { t } = useI18n();
  const [query, setQuery] = useState('');

  const referenceNow = now ?? new Date();

  const filteredTimezones = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return GLOBAL_TIMEZONES;
    return GLOBAL_TIMEZONES.filter(
      (item) =>
        item.label.toLowerCase().includes(clean) ||
        item.enLabel.toLowerCase().includes(clean) ||
        item.tz.toLowerCase().includes(clean) ||
        (item.region?.toLowerCase().includes(clean) ?? false) ||
        (item.keywords?.toLowerCase().includes(clean) ?? false),
    );
  }, [query]);

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={380} maxHeight={520}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-1.5 text-sm font-semibold min-w-0">
          <Globe2 className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="truncate">
            {t('widget.clock')} · {displayLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mac-traffic-close"
          aria-label="关闭世界时钟配置"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="p-4 space-y-3 overflow-y-auto mac-scrollbar">
        {/* Dial Style Switcher: Digital vs Analog */}
        <div className="grid grid-cols-2 gap-2 bg-white/8 p-1 rounded-xl border border-white/10">
          <button
            type="button"
            onClick={() => onPatchConfig({ dialStyle: 'digital' })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              dialStyle === 'digital' ? 'bg-sky-500 text-white' : 'text-white/70 hover:text-white'
            }`}
          >
            <ClockIcon className="w-3.5 h-3.5" />
            <span>数字时钟</span>
          </button>
          <button
            type="button"
            onClick={() => onPatchConfig({ dialStyle: 'analog' })}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              dialStyle === 'analog' ? 'bg-sky-500 text-white' : 'text-white/70 hover:text-white'
            }`}
          >
            <Watch className="w-3.5 h-3.5" />
            <span>石英表盘</span>
          </button>
        </div>

        {/* Searchable IANA Timezone List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-white/60">
            <span>选择城市与 IANA 时区（支持多实例并排）</span>
            <span>{filteredTimezones.length} 个城市</span>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-white/45 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索城市、国家或 IANA 时区（如 首尔 / London / Asia/Tokyo）"
              aria-label="搜索世界时钟时区"
              className="w-full bg-white/8 border border-white/15 rounded-lg pl-8 pr-7 py-1.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-sky-400"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-white/45 hover:text-white cursor-pointer"
                aria-label="清除时区搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto mac-scrollbar space-y-1 pr-0.5">
            {filteredTimezones.length === 0 ? (
              <div className="py-6 text-center text-xs text-white/45">
                未找到匹配的时区「{query.trim()}」
              </div>
            ) : (
              filteredTimezones.map((preset) => {
                const preview = resolveZonedTime(referenceNow, preset.tz, format24h, false);
                const isSelected = timezone === preset.tz && displayLabel === preset.label;
                const isSameTz = timezone === preset.tz;
                return (
                  <button
                    key={`${preset.tz}-${preset.label}`}
                    type="button"
                    onClick={() =>
                      onPatchConfig({
                        timezone: preset.tz,
                        label: preset.label,
                      })
                    }
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
                      isSelected || isSameTz
                        ? 'bg-sky-500 text-white font-medium'
                        : 'bg-white/6 hover:bg-white/14 text-white/85'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs truncate">{preset.label}</div>
                      <div
                        className={`text-[10px] truncate ${
                          isSelected || isSameTz ? 'text-white/80' : 'text-white/45'
                        }`}
                      >
                        {preset.tz === 'local' ? '系统本地时区' : preset.tz}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums ${
                          isSelected || isSameTz
                            ? 'bg-black/20 text-white'
                            : 'bg-white/10 text-sky-200'
                        }`}
                      >
                        {preview.offsetDiffLabel}
                      </span>
                      <span className="text-xs font-semibold tabular-nums">
                        {preview.timeText}
                        {preview.period ? ` ${preview.period}` : ''}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Format toggles */}
        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-xs text-white/80">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={format24h}
              onChange={() => onPatchConfig({ format24h: !format24h })}
              className="accent-sky-500 cursor-pointer"
            />
            <span>24 小时制</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showSeconds}
              onChange={() => onPatchConfig({ showSeconds: !showSeconds })}
              className="accent-sky-500 cursor-pointer"
            />
            <span>显示秒针/秒数</span>
          </label>
        </div>
      </div>
    </ActionPopover>
  );
};
