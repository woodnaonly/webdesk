import type React from 'react';
import { Suspense, useMemo } from 'react';
import { WidgetErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, WidgetType } from '@/types';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';

export interface WidgetTileProps {
  item: DesktopItem;
  width: number;
  height: number;
}

type LazyWidgetComponent = React.ComponentType<{
  item: DesktopItem;
  width: number;
  height: number;
}>;

const LAZY_WIDGET_MAP: Record<WidgetType, LazyWidgetComponent> = {
  weather: lazyWithRetry(() =>
    import('./WeatherWidget').then((m) => ({ default: m.WeatherWidget })),
  ),
  todo: lazyWithRetry(() =>
    import('./TodoWidget').then((m) => ({ default: m.TodoWidget })),
  ),
  notes: lazyWithRetry(() =>
    import('./NotesWidget').then((m) => ({ default: m.NotesWidget })),
  ),
  pomodoro: lazyWithRetry(() =>
    import('./PomodoroWidget').then((m) => ({ default: m.PomodoroWidget })),
  ),
  translate: lazyWithRetry(() =>
    import('./QuickTranslateWidget').then((m) => ({ default: m.QuickTranslateWidget })),
  ),
  ai: lazyWithRetry(() =>
    import('./AiQuickWidget').then((m) => ({ default: m.AiQuickWidget })),
  ),
  clock: lazyWithRetry(() =>
    import('./WorldClockWidget').then((m) => ({ default: m.WorldClockWidget })),
  ),
  countdown: lazyWithRetry(() =>
    import('./CountdownWidget').then((m) => ({ default: m.CountdownWidget })),
  ),
  hotlist: lazyWithRetry(() =>
    import('./HotListWidget').then((m) => ({ default: m.HotListWidget })),
  ),
  quotes: lazyWithRetry(() =>
    import('./QuotesWidget').then((m) => ({ default: m.QuotesWidget })),
  ),
};

const WidgetChunkFallback: React.FC<{ compact?: boolean }> = ({ compact }) => (
  <div className="w-full h-full bg-slate-900/45 p-2.5 flex flex-col justify-between animate-pulse">
    <div className="h-2.5 w-1/3 rounded bg-white/18" />
    {!compact && <div className="h-5 w-2/3 rounded bg-white/14" />}
    <div className="h-2 w-1/2 rounded bg-white/12" />
  </div>
);

export const WidgetTile: React.FC<WidgetTileProps> = ({ item, width, height }) => {
  const defaultBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const defaultOpacity = useDesktopStore((s) => s.settings.icon.opacity);

  // Merge widgetRegistry defaultConfig with instance item.config for multi-instance isolation
  const resolvedItem = useMemo<DesktopItem>(() => {
    const entry = getWidgetRegistryEntry(item.widgetType);
    if (!entry) return item;
    return {
      ...item,
      config: {
        ...entry.defaultConfig,
        ...(item.config ?? {}),
      },
    };
  }, [item]);

  const shell = item.shell;
  const frameless = Boolean(shell?.frameless);
  const useGlass = !frameless && shell?.glass !== false;
  const resolvedRadius =
    typeof shell?.borderRadius === 'number' && Number.isFinite(shell.borderRadius)
      ? Math.max(0, Math.min(80, shell.borderRadius))
      : defaultBorderRadius;
  const resolvedOpacity =
    typeof shell?.opacity === 'number' && Number.isFinite(shell.opacity)
      ? Math.max(0.05, Math.min(1, shell.opacity))
      : defaultOpacity;
  const safeBgTint =
    !frameless &&
    typeof shell?.bgTint === 'string' &&
    shell.bgTint.trim() &&
    isSafeColorOrGradient(shell.bgTint)
      ? shell.bgTint.trim()
      : '';

  const shellClassName = useMemo(() => {
    const classes = ['relative overflow-hidden transition-shadow duration-200'];
    if (frameless) {
      classes.push(
        'bg-transparent border-none shadow-none [&>:first-child]:bg-transparent [&>:first-child]:bg-none [text-shadow:0_1px_6px_rgba(0,0,0,0.45)]',
      );
    } else {
      if (useGlass) {
        classes.push('glass-widget hover:shadow-[0_12px_30px_rgba(0,0,0,0.28)]');
      } else {
        classes.push(
          'bg-slate-900/88 border border-white/14 shadow-[0_8px_24px_rgba(0,0,0,0.2)] hover:shadow-[0_12px_30px_rgba(0,0,0,0.28)]',
        );
      }
      if (safeBgTint) {
        classes.push('[&>:first-child]:bg-transparent [&>:first-child]:bg-none');
      }
    }
    return classes.join(' ');
  }, [frameless, useGlass, safeBgTint]);

  const shellStyle: React.CSSProperties = {
    width,
    height,
    borderRadius: frameless ? 0 : resolvedRadius,
    opacity: resolvedOpacity,
    ...(safeBgTint ? { background: safeBgTint } : {}),
  };

  const renderLazyWidget = () => {
    const LazyComp = resolvedItem.widgetType
      ? LAZY_WIDGET_MAP[resolvedItem.widgetType]
      : undefined;
    if (!LazyComp) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-slate-900/55 text-white/80 text-xs p-2">
          {resolvedItem.name}
        </div>
      );
    }
    return (
      <Suspense fallback={<WidgetChunkFallback compact={resolvedItem.size === '1x1'} />}>
        <LazyComp item={resolvedItem} width={width} height={height} />
      </Suspense>
    );
  };

  return (
    <div
      className={shellClassName}
      style={shellStyle}
      data-widget-type={resolvedItem.widgetType}
      data-frameless={frameless ? 'true' : undefined}
    >
      <WidgetErrorBoundary
        widgetId={resolvedItem.id}
        widgetName={resolvedItem.name}
        compact={resolvedItem.size === '1x1'}
      >
        {renderLazyWidget()}
      </WidgetErrorBoundary>
    </div>
  );
};
