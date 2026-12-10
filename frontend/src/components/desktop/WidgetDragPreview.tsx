import React from 'react';
import type { ClientRect } from '@dnd-kit/core';
import { Blocks } from 'lucide-react';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import { getEffectiveRowGap, getTileDimensions } from '@/utils/layout';
import { resolveTextScaleFactor } from '@/utils/themeTokens';
import { resolveRegistryLucideIcon } from './lucideIcons';

export function getActivatorCoords(ev: Event | null | undefined): { x: number; y: number } | null {
  if (!ev) return null;
  if ('clientX' in ev && typeof (ev as MouseEvent).clientX === 'number') {
    const m = ev as MouseEvent;
    return { x: m.clientX, y: m.clientY };
  }
  if ('touches' in ev && (ev as TouchEvent).touches?.length > 0) {
    const t = (ev as TouchEvent).touches[0];
    return { x: t.clientX, y: t.clientY };
  }
  return null;
}

/**
 * 20% / 60% / 20% zone geometry:
 * - Outer 20% left/right/top/bottom edges (`relX > 0.60 || relY > 0.60`): immediate tile reorder
 * - Inner 60% core (`relX <= 0.60 && relY <= 0.60`): hold sort steady & dwell-merge into folder
 */
export function isInSixtyPercentCenterCore(
  point: { x: number; y: number } | null,
  activeRect: ClientRect | null,
  overRect: ClientRect,
): boolean {
  const cx = point
    ? point.x
    : activeRect
      ? activeRect.left + activeRect.width / 2
      : overRect.left + overRect.width / 2;
  const cy = point
    ? point.y
    : activeRect
      ? activeRect.top + activeRect.height / 2
      : overRect.top + overRect.height / 2;

  const halfW = Math.max(1, overRect.width / 2);
  const halfH = Math.max(1, overRect.height / 2);
  const relX = Math.abs(cx - (overRect.left + halfW)) / halfW;
  const relY = Math.abs(cy - (overRect.top + halfH)) / halfH;

  return relX <= 0.6 && relY <= 0.6;
}

export function canItemsMerge(
  source: DesktopItem | undefined,
  target: DesktopItem | undefined,
): boolean {
  if (!source || !target) return false;
  if (source.id === target.id) return false;
  if (source.type === 'widget' || target.type === 'widget') return false;
  return true;
}

export function isDockCompatibleItem(item: DesktopItem | undefined): boolean {
  if (!item) return false;
  return (
    item.size === '1x1' && (item.type === 'link' || item.type === 'system' || item.type === 'tool')
  );
}

export function isPointOutsideRect(
  point: { x: number; y: number } | null,
  rect: DOMRect | null,
  margin = 22,
): boolean {
  if (!point || !rect) return false;
  return (
    point.x < rect.left - margin ||
    point.x > rect.right + margin ||
    point.y < rect.top - margin ||
    point.y > rect.bottom + margin
  );
}

export interface WidgetDragPreviewProps {
  item: DesktopItem;
}

/**
 * Lightweight static frosted-glass drag preview card for desktop widgets.
 * Prevents mounting a second live widget instance (eliminating duplicate API fetches,
 * intervals, and `<Suspense>` flash during drag start).
 */
export const WidgetDragPreview: React.FC<WidgetDragPreviewProps> = React.memo(({ item }) => {
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const textScale = useDesktopStore((s) => s.settings.color?.textScale);

  const scaledNameFontSize = Math.max(
    9,
    Math.min(36, Math.round(iconSettings.nameFontSize * resolveTextScaleFactor(textScale))),
  );
  const effectiveGapY = getEffectiveRowGap(
    iconSettings.gapY,
    iconSettings.showName,
    scaledNameFontSize,
  );
  const dims = getTileDimensions(item.size, iconSettings.size, iconSettings.gapX, effectiveGapY);

  const shell = item.shell;
  const isFrameless = shell?.frameless === true;
  const widgetRadius = isFrameless
    ? 12
    : typeof shell?.borderRadius === 'number' && Number.isFinite(shell.borderRadius)
      ? Math.max(8, Math.min(80, shell.borderRadius))
      : Math.min(iconSettings.borderRadius, 24);

  const entry = getWidgetRegistryEntry(item.widgetType);
  const Glyph = resolveRegistryLucideIcon(entry?.iconName, Blocks);
  const accentGradient =
    entry?.accentGradient ?? 'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)';
  const displayName = item.name || entry?.name || '桌面小组件';

  if (item.size === '1x1') {
    return (
      <div
        className="glass-widget relative flex flex-col items-center justify-center gap-1 overflow-hidden border border-white/30 bg-slate-900/68 p-1.5 text-white shadow-2xl backdrop-blur-xl select-none"
        style={{
          width: dims.width,
          height: dims.height,
          borderRadius: widgetRadius,
        }}
      >
        <div
          className="flex h-7 w-7 items-center justify-center rounded-xl text-white shadow-md"
          style={{ background: accentGradient }}
        >
          <Glyph className="h-4 w-4" />
        </div>
        <span className="max-w-full truncate text-[10px] font-medium leading-none text-white/90">
          {displayName}
        </span>
      </div>
    );
  }

  if (item.size === '2x1') {
    return (
      <div
        className="glass-widget flex items-center justify-between gap-2.5 overflow-hidden border border-white/30 bg-slate-900/68 px-3 py-2 text-white shadow-2xl backdrop-blur-xl select-none"
        style={{
          width: dims.width,
          height: dims.height,
          borderRadius: widgetRadius,
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-md"
            style={{ background: accentGradient }}
          >
            <Glyph className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-white">{displayName}</div>
            <div className="truncate text-[10px] text-white/65">拖拽移动小组件</div>
          </div>
        </div>
        <span className="shrink-0 rounded-full border border-white/25 bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-white/95">
          {item.size}
        </span>
      </div>
    );
  }

  if (item.size === '1x2') {
    return (
      <div
        className="glass-widget flex flex-col items-center justify-between overflow-hidden border border-white/30 bg-slate-900/68 px-2 py-3 text-center text-white shadow-2xl backdrop-blur-xl select-none"
        style={{
          width: dims.width,
          height: dims.height,
          borderRadius: widgetRadius,
        }}
      >
        <span className="rounded-full border border-white/25 bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-white/95">
          {item.size}
        </span>
        <div
          className="flex h-10 w-10 items-center justify-center rounded-2xl text-white shadow-md"
          style={{ background: accentGradient }}
        >
          <Glyph className="h-5 w-5" />
        </div>
        <div className="w-full truncate text-[11px] font-semibold text-white">{displayName}</div>
      </div>
    );
  }

  return (
    <div
      className="glass-widget flex flex-col justify-between overflow-hidden border border-white/30 bg-slate-900/68 p-3.5 text-white shadow-2xl backdrop-blur-xl select-none"
      style={{
        width: dims.width,
        height: dims.height,
        borderRadius: widgetRadius,
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-white shadow-md"
          style={{ background: accentGradient }}
        >
          <Glyph className="h-5 w-5" />
        </div>
        <span className="rounded-full border border-white/25 bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-white/95">
          {item.size}
        </span>
      </div>
      <div className="min-w-0 space-y-0.5">
        <div className="truncate text-sm font-semibold text-white">{displayName}</div>
        <div className="line-clamp-1 text-[11px] text-white/70">
          {entry?.description || '桌面小组件'}
        </div>
      </div>
    </div>
  );
});

WidgetDragPreview.displayName = 'WidgetDragPreview';
