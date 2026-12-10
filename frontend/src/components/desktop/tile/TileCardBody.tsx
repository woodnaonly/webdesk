import type React from 'react';
import { memo } from 'react';
import { WidgetTile } from '@/components/widgets';
import type { DesktopItem, ItemSize } from '@/types';
import { extractDomain, getFolderPreviewLayout } from '@/utils/layout';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';
import { TileIconVisual } from '../TileVisual';

export interface TileCardBodyProps {
  item: DesktopItem;
  effectiveSize: ItemSize;
  width: number;
  height: number;
  iconSize: number;
  iconBorderRadius: number;
  iconOpacity: number;
  toolId?: string;
  isFrameless: boolean;
  widgetRadius: number;
  folderRadius: number;
}

export const TileCardBody: React.FC<TileCardBodyProps> = memo(
  ({
    item,
    effectiveSize,
    width,
    height,
    iconSize,
    iconBorderRadius,
    iconOpacity,
    toolId,
    isFrameless,
    widgetRadius,
    folderRadius,
  }) => {
    const shell = item.shell;
    const isMultiSize = effectiveSize !== '1x1';

    // 1. Live Desktop Widget (opacity & shell are applied inside WidgetTile to avoid double-multiplication)
    if (item.type === 'widget') {
      const previewWidgetItem =
        effectiveSize !== item.size ? { ...item, size: effectiveSize } : item;
      return (
        <div
          className="relative overflow-hidden transition-transform duration-150"
          style={{
            width,
            height,
            borderRadius: widgetRadius,
          }}
        >
          <WidgetTile item={previewWidgetItem} width={width} height={height} />
        </div>
      );
    }

    // 2. Folder Tile with Adaptive Miniature Thumbnail Grid & item.shell overrides
    if (item.type === 'folder') {
      const layout = getFolderPreviewLayout(effectiveSize);
      const children = (item.children ?? []).slice(0, layout.maxCount);
      const miniRadius = Math.max(4, Math.round(iconBorderRadius / 2));

      const padPx = effectiveSize === '1x1' ? 12 : effectiveSize === '4x2' ? 32 : 20;
      const gapPx = effectiveSize === '1x1' ? 4 : effectiveSize === '4x2' ? 12 : 8;
      const availW = width - padPx - gapPx * (layout.cols - 1);
      const availH = height - padPx - gapPx * (layout.rows - 1);
      const miniSize = Math.max(
        12,
        Math.floor(Math.min(availW / layout.cols, availH / layout.rows)),
      );

      const folderOpacity =
        typeof shell?.opacity === 'number' && Number.isFinite(shell.opacity)
          ? Math.max(0.05, Math.min(1, shell.opacity))
          : iconOpacity;
      const folderUseGlass = shell?.glass !== false;
      const folderSafeBgTint =
        !isFrameless &&
        typeof shell?.bgTint === 'string' &&
        shell.bgTint.trim() &&
        isSafeColorOrGradient(shell.bgTint)
          ? shell.bgTint.trim()
          : '';

      const folderSurfaceClass = isFrameless
        ? 'bg-transparent border-none shadow-none'
        : folderUseGlass
          ? 'glass-folder-tile'
          : 'bg-slate-900/72 border border-white/15 shadow-[0_6px_18px_rgba(0,0,0,0.22)] transition-shadow duration-150 hover:shadow-[0_0_15px_rgba(0,0,0,0.3)]';

      return (
        <div
          className={`${folderSurfaceClass} grid place-items-center overflow-hidden ${layout.gridClass} ${layout.paddingClass} ${layout.gapClass}`}
          style={{
            width,
            height,
            borderRadius: folderRadius,
            opacity: folderOpacity,
            ...(folderSafeBgTint ? { background: folderSafeBgTint } : {}),
          }}
        >
          {children.length === 0 ? (
            <div
              className="col-span-full row-span-full flex items-center justify-center text-[11px]"
              style={{
                color: 'color-mix(in srgb, var(--folder-text-color, #ffffff) 72%, transparent)',
              }}
            >
              空
            </div>
          ) : (
            children.map((child) => (
              <TileIconVisual
                key={child.id}
                id={child.id}
                type={child.type}
                name={child.name}
                url={child.url}
                icon={child.icon}
                iconText={child.iconText}
                bgColor={child.bgColor}
                action={child.action}
                toolId={typeof child.config?.toolId === 'string' ? child.config.toolId : undefined}
                size={miniSize}
                borderRadius={miniRadius}
                mini
              />
            ))
          )}
        </div>
      );
    }

    // 3. Multi-size Link / System / Tool Card (2x1, 1x2, 2x2, 4x2)
    if (isMultiSize) {
      const innerIconSize =
        effectiveSize === '1x2'
          ? Math.min(48, Math.round(iconSize * 0.72))
          : effectiveSize === '2x1'
            ? Math.min(44, Math.round(height * 0.68))
            : Math.min(56, Math.round(iconSize * 0.85));

      return (
        <div
          className={`glass-widget glass-widget-card flex overflow-hidden p-3 text-white transition-colors duration-150 ${
            effectiveSize === '1x2'
              ? 'flex-col items-center justify-center gap-2.5 text-center'
              : effectiveSize === '2x1'
                ? 'flex-row items-center gap-3 text-left'
                : 'flex-col justify-between p-4 text-left'
          }`}
          style={{
            width,
            height,
            borderRadius: Math.min(iconBorderRadius, 24),
            opacity: iconOpacity,
          }}
        >
          <TileIconVisual
            id={item.id}
            type={item.type}
            name={item.name}
            url={item.url}
            icon={item.icon}
            iconText={item.iconText}
            bgColor={item.bgColor}
            action={item.action}
            toolId={toolId}
            size={innerIconSize}
            borderRadius={Math.max(10, Math.round(iconBorderRadius * 0.75))}
          />
          <div className="min-w-0 flex-1">
            <div
              className="tile-label-shadow truncate text-[13px] font-semibold"
              style={{ color: 'var(--desktop-text-color, #ffffff)' }}
            >
              {item.name}
            </div>
            {(item.description || item.url) && effectiveSize !== '1x2' && (
              <div
                className="mt-0.5 line-clamp-2 text-[11px] leading-snug"
                style={{
                  color: 'color-mix(in srgb, var(--desktop-text-color, #ffffff) 75%, transparent)',
                }}
              >
                {item.description || (item.url ? extractDomain(item.url) : '')}
              </div>
            )}
          </div>
        </div>
      );
    }

    // 4. Standard 1x1 Link / System / Tool Squircle Icon
    return (
      <div
        className="transition-transform duration-150 group-hover:scale-[1.06] group-active:scale-95"
        style={{ opacity: iconOpacity }}
      >
        <TileIconVisual
          id={item.id}
          type={item.type}
          name={item.name}
          url={item.url}
          icon={item.icon}
          iconText={item.iconText}
          bgColor={item.bgColor}
          action={item.action}
          toolId={toolId}
          size={iconSize}
          borderRadius={iconBorderRadius}
        />
      </div>
    );
  },
);

TileCardBody.displayName = 'TileCardBody';
