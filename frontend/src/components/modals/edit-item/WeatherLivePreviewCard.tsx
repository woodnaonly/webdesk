import type React from 'react';
import { useMemo } from 'react';
import { Eye } from 'lucide-react';
import { WeatherWidget } from '@/components/widgets/WeatherWidget';
import { resolveWeatherConfig } from '@/components/widgets/weather/weatherHelpers';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, ItemSize } from '@/types';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';

export interface WeatherLivePreviewCardProps {
  item: DesktopItem;
  displayName: string;
  size: ItemSize;
  configState: Record<string, unknown>;
  shellRadius: number;
  shellOpacity: number;
  shellFrameless: boolean;
  shellGlass: boolean;
  shellTint: string;
}

const PREVIEW_DIMS: Record<ItemSize, { width: number; height: number }> = {
  '1x1': { width: 88, height: 88 },
  '2x1': { width: 192, height: 88 },
  '1x2': { width: 100, height: 176 },
  '2x2': { width: 192, height: 176 },
  '4x2': { width: 364, height: 168 },
};

export const WeatherLivePreviewCard: React.FC<WeatherLivePreviewCardProps> = ({
  item,
  displayName,
  size,
  configState,
  shellRadius,
  shellOpacity,
  shellFrameless,
  shellGlass,
  shellTint,
}) => {
  const globalCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const resolvedCfg = useMemo(() => resolveWeatherConfig(configState), [configState]);
  const dims = PREVIEW_DIMS[size] ?? PREVIEW_DIMS['2x2'];

  const safeBgTint =
    !shellFrameless && shellTint && isSafeColorOrGradient(shellTint) ? shellTint : '';

  const draftItem = useMemo<DesktopItem>(
    () => ({
      ...item,
      name: displayName || item.name,
      size,
      config: configState,
    }),
    [configState, displayName, item, size],
  );

  const shellClassName = useMemo(() => {
    const classes = ['relative overflow-hidden transition-all duration-200 max-w-full'];
    if (shellFrameless) {
      classes.push(
        'bg-transparent border-none shadow-none [&>:first-child]:bg-transparent [&>:first-child]:bg-none [text-shadow:0_1px_6px_rgba(0,0,0,0.45)]',
      );
    } else {
      if (shellGlass) {
        classes.push('glass-widget shadow-[0_12px_28px_rgba(0,0,0,0.3)]');
      } else {
        classes.push(
          'bg-slate-900/88 border border-white/15 shadow-[0_10px_24px_rgba(0,0,0,0.28)]',
        );
      }
      if (safeBgTint) {
        classes.push('[&>:first-child]:bg-transparent [&>:first-child]:bg-none');
      }
    }
    return classes.join(' ');
  }, [safeBgTint, shellFrameless, shellGlass]);

  const shellStyle: React.CSSProperties = {
    width: dims.width,
    height: dims.height,
    borderRadius: shellFrameless ? 0 : shellRadius,
    opacity: shellOpacity,
    ...(safeBgTint ? { background: safeBgTint } : {}),
  };

  const targetCityLabel = resolvedCfg.cityAlias
    ? `${resolvedCfg.cityAlias} (${resolvedCfg.city || globalCity})`
    : resolvedCfg.city || `${globalCity} · 全局`;

  return (
    <div className="rounded-2xl overflow-hidden bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-900 border border-white/10 shadow-inner">
      <div className="px-3.5 pt-2.5 pb-1.5 flex items-center justify-between gap-2 text-[10px] text-white/70">
        <span className="inline-flex items-center gap-1 font-medium text-white/85">
          <Eye className="w-3 h-3 text-sky-400" />
          实时天气预览
        </span>
        <span className="truncate">
          {targetCityLabel} · 尺寸 {size}
        </span>
      </div>

      <div className="px-3 pb-3.5 pt-1 flex items-center justify-center min-h-[186px]">
        <div className={shellClassName} style={shellStyle}>
          <WeatherWidget item={draftItem} width={dims.width} height={dims.height} previewMode />
        </div>
      </div>
    </div>
  );
};
