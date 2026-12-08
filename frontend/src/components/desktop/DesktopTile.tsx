import React, { useState } from 'react';
import { WidgetTile } from '@/components/widgets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import {
  extractDomain,
  getEffectiveRowGap,
  getFolderPreviewLayout,
  getTileDimensions,
  openUrl,
} from '@/utils/layout';
import { TileIconVisual, triggerSystemAction } from './TileVisual';

export interface DesktopTileProps {
  item: DesktopItem;
  pageIndex: number;
  isDragging?: boolean;
  isMergeTarget?: boolean;
  isOverlay?: boolean;
}

export const DesktopTile: React.FC<DesktopTileProps> = React.memo(
  ({ item, pageIndex, isDragging = false, isMergeTarget = false, isOverlay = false }) => {
    const iconSettings = useDesktopStore((s) => s.settings.icon);
    const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
    const openFolder = useModalStore((s) => s.openFolder);
    const openContextMenu = useModalStore((s) => s.openContextMenu);

    const [isHovered, setIsHovered] = useState(false);

    const effectiveGapY = getEffectiveRowGap(
      iconSettings.gapY,
      iconSettings.showName,
      iconSettings.nameFontSize,
    );

    const dims = getTileDimensions(
      item.size,
      iconSettings.size,
      iconSettings.gapX,
      effectiveGapY,
    );

    const isMultiSize = item.size !== '1x1';
    const shouldShowExternalLabel =
      item.type === 'folder' || (item.type !== 'widget' && !isMultiSize);
    const tileRadius = Math.min(
      iconSettings.borderRadius,
      Math.round(Math.min(dims.width, dims.height) / 2),
    );

    const handleClick = (e: React.MouseEvent) => {
      if (isOverlay) return;
      e.stopPropagation();

      if (item.type === 'folder') {
        openFolder(item.id);
        return;
      }

      if (item.type === 'system' || item.type === 'tool') {
        triggerSystemAction(item.action);
        return;
      }

      if (item.type === 'link' && item.url) {
        openUrl(item.url, openInNewTab);
      }
    };

    const handleContextMenu = (e: React.MouseEvent) => {
      if (isOverlay) return;
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, {
        type: 'item',
        item,
        pageIndex,
      });
    };

    const labelWidth = dims.width + Math.min(iconSettings.gapX, 24);

    const renderTileBody = () => {
      // 1. Live Desktop Widget
      if (item.type === 'widget') {
        return (
          <div
            className="relative overflow-hidden transition-transform duration-150"
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: Math.min(iconSettings.borderRadius, 24),
              opacity: iconSettings.opacity,
            }}
          >
            <WidgetTile item={item} width={dims.width} height={dims.height} />
          </div>
        );
      }

      // 2. Folder Tile with Adaptive Miniature Thumbnail Grid
      if (item.type === 'folder') {
        const layout = getFolderPreviewLayout(item.size);
        const children = (item.children ?? []).slice(0, layout.maxCount);
        const miniRadius = Math.max(4, Math.round(iconSettings.borderRadius / 2));

        // Compute clean miniature icon pixel size from folder inner box
        const padPx = item.size === '1x1' ? 12 : item.size === '4x2' ? 32 : 20;
        const gapPx = item.size === '1x1' ? 4 : item.size === '4x2' ? 12 : 8;
        const availW = dims.width - padPx - gapPx * (layout.cols - 1);
        const availH = dims.height - padPx - gapPx * (layout.rows - 1);
        const miniSize = Math.max(
          12,
          Math.floor(Math.min(availW / layout.cols, availH / layout.rows)),
        );

        return (
          <div
            className={`glass-folder-tile grid place-items-center overflow-hidden ${layout.gridClass} ${layout.paddingClass} ${layout.gapClass}`}
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: tileRadius,
              opacity: iconSettings.opacity,
            }}
          >
            {children.length === 0 ? (
              <div className="col-span-full row-span-full flex items-center justify-center text-[11px] text-white/65">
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
          item.size === '1x2'
            ? Math.min(48, Math.round(iconSettings.size * 0.72))
            : item.size === '2x1'
              ? Math.min(44, Math.round(dims.height * 0.68))
              : Math.min(56, Math.round(iconSettings.size * 0.85));

        return (
          <div
            className={`glass-widget flex overflow-hidden p-3 text-white transition-all duration-150 hover:bg-white/30 ${
              item.size === '1x2'
                ? 'flex-col items-center justify-center gap-2.5 text-center'
                : item.size === '2x1'
                  ? 'flex-row items-center gap-3 text-left'
                  : 'flex-col justify-between p-4 text-left'
            }`}
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: Math.min(iconSettings.borderRadius, 24),
              opacity: iconSettings.opacity,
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
              size={innerIconSize}
              borderRadius={Math.max(10, Math.round(iconSettings.borderRadius * 0.75))}
            />
            <div className="min-w-0 flex-1">
              <div className="tile-label-shadow truncate text-[13px] font-semibold text-white">
                {item.name}
              </div>
              {(item.description || item.url) && item.size !== '1x2' && (
                <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-white/75">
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
          style={{ opacity: iconSettings.opacity }}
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
            size={iconSettings.size}
            borderRadius={iconSettings.borderRadius}
          />
        </div>
      );
    };

    const showHoverTooltip =
      !iconSettings.showName && shouldShowExternalLabel && isHovered && !isDragging && !isOverlay;

    return (
      <div
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => {
          if (!iconSettings.showName && !isOverlay) setIsHovered(true);
        }}
        onMouseLeave={() => {
          if (isHovered) setIsHovered(false);
        }}
        title={
          iconSettings.showName || !shouldShowExternalLabel
            ? item.description
              ? `${item.name} — ${item.description}`
              : item.name
            : item.description || undefined
        }
        className={`group relative flex flex-col items-center select-none ${
          item.type === 'widget' ? 'cursor-default' : 'cursor-pointer'
        } ${isDragging ? 'opacity-30' : 'opacity-100'}`}
        style={{
          width: dims.width,
          height: dims.height,
        }}
      >
        {/* Merge-into-folder visual cue */}
        <div
          className={`relative rounded-[inherit] transition-all duration-150 ${
            isMergeTarget
              ? 'scale-[1.07] ring-[3px] ring-white/95 shadow-[0_0_24px_rgba(255,255,255,0.55)]'
              : ''
          }`}
          style={{
            borderRadius:
              item.type === 'widget' || isMultiSize
                ? Math.min(iconSettings.borderRadius, 24)
                : tileRadius,
          }}
        >
          {renderTileBody()}
          {isMergeTarget && (
            <div className="pointer-events-none absolute -top-6 left-1/2 z-20 -translate-x-1/2 rounded-full bg-zinc-900/90 px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-white shadow">
              {item.type === 'folder' ? '移入文件夹' : '合并文件夹'}
            </div>
          )}
        </div>

        {/* Tile Label (1x1 icons & folders when showName is ON) */}
        {iconSettings.showName && shouldShowExternalLabel && (
          <div
            className="tile-label-shadow pointer-events-none absolute top-full left-1/2 z-10 mt-1.5 -translate-x-1/2 truncate text-center leading-tight font-normal"
            style={{
              width: labelWidth,
              fontSize: `${iconSettings.nameFontSize}px`,
              color: iconSettings.nameColor || '#ffffff',
            }}
          >
            {item.name}
          </div>
        )}

        {/* Lightweight Hover Tooltip (mounted on hover only, no backdrop-filter compositor cost) */}
        {showHoverTooltip && (
          <div className="animate-modal-in pointer-events-none absolute top-full left-1/2 z-40 mt-2 -translate-x-1/2 whitespace-nowrap rounded-[10px] border border-black/10 bg-[#f5f5f7]/95 px-2.5 py-1 text-[11px] font-medium text-[#1f2937] shadow-lg dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100">
            {item.name}
          </div>
        )}
      </div>
    );
  },
);

DesktopTile.displayName = 'DesktopTile';
