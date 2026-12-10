import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDownAZ, ArrowUpRight, ExternalLink, Layers, Plus, Search, X } from 'lucide-react';
import { ModalShell } from '@/components/modals/ModalShell';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { normalizeUrl, openUrl } from '@/utils/layout';
import { isDarkCssColor, resolveTextScaleFactor } from '@/utils/themeTokens';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  useActiveDrag,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
} from './dnd/dndContexts';
import { openFolderUrlsInBackground } from './desktopHelpers';
import { TileIconVisual, triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

interface SortableFolderChildProps {
  child: DesktopItem;
  folderId: string;
  pageIndex: number;
  tileSize: number;
  borderRadius: number;
  labelFontSize: number;
  labelWidth: number;
  dragDisabled?: boolean;
  shortcutBadge?: number;
  onClick: (child: DesktopItem) => void;
  onContextMenu: (e: React.MouseEvent, child: DesktopItem) => void;
}

const SortableFolderChild: React.FC<SortableFolderChildProps> = React.memo(
  ({
    child,
    folderId,
    pageIndex,
    tileSize,
    borderRadius,
    labelFontSize,
    labelWidth,
    dragDisabled = false,
    shortcutBadge,
    onClick,
    onContextMenu,
  }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: `folder-item:${child.id}`,
      disabled: dragDisabled,
      data: {
        zone: 'folder-item',
        folderId,
        itemId: child.id,
        item: child,
        pageIndex,
      },
    });

    const isHighlighted = useModalStore((s) => s.highlightedItemId === child.id);

    const style: React.CSSProperties = {
      transform: CSS.Translate.toString(transform),
      transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: isDragging ? 60 : undefined,
    };

    const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;

    // Strip role="button" from dnd-kit attributes since we attach them directly to the native <button>
    const { role: _dndRole, ...buttonDndAttributes } = attributes;

    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`relative flex flex-col items-center select-none ${
          isDragging ? 'opacity-30' : 'opacity-100'
        }`}
      >
        <button
          type="button"
          {...buttonDndAttributes}
          {...listeners}
          aria-label={child.name}
          onClick={() => onClick(child)}
          onContextMenu={(e) => onContextMenu(e, child)}
          onKeyDown={(e) => {
            listeners?.onKeyDown?.(e);
            if (!e.defaultPrevented && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onClick(child);
            }
          }}
          title={child.description ? `${child.name} — ${child.description}` : child.name}
          className="group relative flex cursor-pointer flex-col items-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <div
            className={`relative rounded-[inherit] transition-transform duration-150 group-hover:scale-[1.07] group-active:scale-95 ${
              isHighlighted ? 'tile-highlight-pulse' : ''
            }`}
            style={{
              borderRadius: Math.min(borderRadius, Math.round(tileSize / 2)),
            }}
          >
            <TileIconVisual
              id={child.id}
              type={child.type}
              name={child.name}
              url={child.url}
              icon={child.icon}
              iconText={child.iconText}
              bgColor={child.bgColor}
              action={child.action}
              toolId={toolId}
              size={tileSize}
              borderRadius={borderRadius}
            />

            {shortcutBadge !== undefined && (
              <span
                aria-hidden="true"
                className="animate-modal-in pointer-events-none absolute -top-2 -right-2 z-20 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/65 bg-[var(--p-c)] px-1 text-[11px] font-bold text-white shadow-md"
              >
                {shortcutBadge}
              </span>
            )}
          </div>
          <span
            className="folder-label-shadow mt-1.5 truncate text-center leading-tight"
            style={{
              width: labelWidth,
              fontSize: `${labelFontSize}px`,
              color: 'var(--folder-text-color, #ffffff)',
            }}
          >
            {child.name}
          </span>
        </button>
      </div>
    );
  },
);

SortableFolderChild.displayName = 'SortableFolderChild';

export const FolderModal: React.FC = () => {
  const { t } = useI18n();
  const openFolderId = useModalStore((s) => s.openFolderId);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const pages = useDesktopStore((s) => s.pages);
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const colorSettings = useDesktopStore((s) => s.settings.color);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const renameFolder = useDesktopStore((s) => s.renameFolder);
  const addItemToFolder = useDesktopStore((s) => s.addItemToFolder);
  const updateItem = useDesktopStore((s) => s.updateItem);

  const activeDrag = useActiveDrag();
  const { altBadgesVisible } = useDesktopGridDnd();
  const { isDraggingOutOfFolder } = useDesktopOverlayDnd();
  const registerFolderPanelElement = useRegisterFolderPanel();

  const found = useMemo(() => {
    if (!openFolderId) return null;
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      const folder = pages[pageIndex].items.find(
        (it) => it.id === openFolderId && it.type === 'folder',
      );
      if (folder) {
        return { folder, pageIndex };
      }
    }
    return null;
  }, [openFolderId, pages]);

  const [title, setTitle] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const newUrlInputRef = useRef<HTMLInputElement>(null);

  const foundFolderId = found?.folder.id;
  const foundFolderName = found?.folder.name;
  const foundPageIndex = found?.pageIndex ?? 0;

  const handleChildClick = useCallback(
    (child: DesktopItem) => {
      if (child.type === 'system' || child.type === 'tool') {
        closeFolder();
        const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;
        triggerSystemAction(child.action, toolId);
        return;
      }
      if (child.url) {
        openUrl(child.url, openInNewTab);
      }
    },
    [closeFolder, openInNewTab],
  );

  const handleChildContextMenu = useCallback(
    (e: React.MouseEvent, child: DesktopItem) => {
      if (e.altKey || e.ctrlKey || !foundFolderId) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, {
        type: 'item',
        item: child,
        pageIndex: foundPageIndex,
        folderId: foundFolderId,
      });
    },
    [foundFolderId, foundPageIndex, openContextMenu],
  );

  useEffect(() => {
    if (foundFolderId !== undefined && foundFolderName !== undefined) {
      setTitle(foundFolderName);
    }
    setSearchKeyword('');
    setAdding(false);
    setNewName('');
    setNewUrl('');
  }, [foundFolderId, foundFolderName]);

  useEffect(() => {
    if (adding) {
      newUrlInputRef.current?.focus();
    }
  }, [adding]);

  useEffect(() => {
    return () => {
      registerFolderPanelElement(null);
    };
  }, [registerFolderPanelElement]);

  const children = found?.folder.children ?? [];
  const trimmedSearch = searchKeyword.trim().toLowerCase();

  const filteredChildren = useMemo(() => {
    if (!trimmedSearch) return children;
    return children.filter((child) => {
      const hay = `${child.name} ${child.description ?? ''} ${child.url ?? ''}`.toLowerCase();
      return hay.includes(trimmedSearch);
    });
  }, [children, trimmedSearch]);

  const {
    visibleItems: visibleChildren,
    totalCount: totalFilteredCount,
    visibleCount,
    hasMore,
    loadMore,
    sentinelRef,
  } = useProgressiveList(filteredChildren, {
    threshold: 60,
    initialCount: 60,
    batchSize: 60,
    resetKey: `${found?.folder.id ?? ''}:${trimmedSearch}`,
  });

  const childSortableIds = useMemo(
    () => visibleChildren.map((c) => `folder-item:${c.id}`),
    [visibleChildren],
  );

  if (!openFolderId || !found) return null;

  const { folder, pageIndex } = found;

  const commitTitle = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== folder.name) {
      renameFolder(folder.id, trimmed, pageIndex);
    } else {
      setTitle(folder.name);
    }
  };

  const handleOpenAllInFolder = () => {
    openFolderUrlsInBackground(folder.name, children);
  };

  const handleSortFolderChildren = (by: 'name' | 'type') => {
    if (children.length < 2) return;
    const typeOrder: Record<DesktopItem['type'], number> = {
      link: 0,
      tool: 1,
      system: 2,
      folder: 3,
      widget: 4,
    };
    const sorted = [...children].sort((a, b) => {
      if (by === 'type') {
        const diff = (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9);
        if (diff !== 0) return diff;
      }
      return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    });
    updateItem(folder.id, { children: sorted }, pageIndex);
    toast.success(by === 'name' ? '已按名称排序文件夹内图标' : '已按类型排序文件夹内图标');
  };

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(newUrl);
    if (!url || !sanitizeHttpUrl(url)) {
      toast.error('请输入有效网址');
      return;
    }
    const name = newName.trim() || url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0];
    addItemToFolder(
      folder.id,
      {
        type: 'link',
        name,
        size: '1x1',
        url,
      },
      pageIndex,
    );
    toast.success(`已添加「${name}」到文件夹`);
    setNewName('');
    setNewUrl('');
    setAdding(false);
  };

  const tileSize = Math.max(56, Math.min(72, iconSettings.size));
  const linkCount = children.filter((c) => c.type === 'link' && Boolean(c.url)).length;
  const isDraggingFolderChild = activeDrag?.zone === 'folder-item';

  const textScaleFactor = resolveTextScaleFactor(colorSettings?.textScale);
  const folderBaseFontSize = colorSettings?.folderTextSize ?? 12;
  const effectiveFolderLabelSize = Math.max(
    10,
    Math.min(28, Math.round(folderBaseFontSize * textScaleFactor)),
  );
  const effectiveFolderTitleSize = Math.max(
    16,
    Math.min(40, Math.round(folderBaseFontSize * 2 * textScaleFactor)),
  );
  const effectiveFolderHintSize = Math.max(
    10,
    Math.min(22, Math.round((folderBaseFontSize - 1) * textScaleFactor)),
  );
  const folderLabelWidth = Math.max(84, tileSize + 24, Math.round(effectiveFolderLabelSize * 6.5));
  const resolvedFolderTextColor =
    colorSettings?.folderTextColor || colorSettings?.textColor || '#ffffff';
  const darkFolderText = isDarkCssColor(resolvedFolderTextColor);
  const folderActionChipClass = darkFolderText
    ? 'bg-black/8 hover:bg-black/16'
    : 'bg-black/18 hover:bg-black/32';
  const folderCloseBtnClass = darkFolderText
    ? 'bg-black/8 hover:bg-black/18'
    : 'bg-black/15 hover:bg-black/30';
  const folderInputBgClass = darkFolderText
    ? 'bg-white/45 focus:bg-white/70'
    : 'bg-black/20 focus:bg-black/30';

  return (
    <ModalShell
      open
      onClose={closeFolder}
      closeOnBackdrop={!isDraggingFolderChild}
      framelessContent
      ariaLabel={`文件夹：${folder.name}`}
      backdropClassName={`folder-modal-backdrop flex-col px-4 transition-colors duration-200 ${
        isDraggingOutOfFolder
          ? 'folder-modal-backdrop-drag !backdrop-blur-[3px]'
          : '!backdrop-blur-[6px]'
      }`}
    >
      {/* Floating Editable Folder Title */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard; Escape is handled at dialog level */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-in mb-4 flex w-full max-w-[820px] items-center justify-center gap-2"
      >
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setTitle(folder.name);
              e.currentTarget.blur();
            }
          }}
          placeholder={t('folder.renamePlaceholder')}
          aria-label={t('folder.renamePlaceholder')}
          className="folder-label-shadow folder-modal-input w-full max-w-[380px] rounded-xl bg-transparent px-3 py-1 text-center font-medium outline-none transition-colors hover:bg-white/10 focus:bg-white/18"
          style={{
            fontSize: `${effectiveFolderTitleSize}px`,
            color: 'var(--folder-text-color, #ffffff)',
          }}
        />
      </div>

      {/* Frosted Folder Container */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard; Escape is handled at dialog level */}
      <div
        ref={registerFolderPanelElement}
        data-folder-modal="1"
        data-progressive-scroll-root="1"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={`glass-folder-modal animate-modal-in mac-scrollbar relative flex max-h-[72vh] min-h-[280px] w-[92vw] max-w-[820px] flex-col overflow-y-auto rounded-[20px] px-6 pt-6 pb-4 transition-all duration-150 sm:px-8 sm:pt-7 sm:pb-5 ${
          isDraggingOutOfFolder ? 'scale-[0.985] ring-2 ring-sky-400/75' : ''
        }`}
        style={{ color: 'var(--folder-text-color, #ffffff)' }}
      >
        {/* Top-Right Action Controls (Search & Sort when >= 6 items, Open All Links & Close) */}
        <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          {children.length >= 6 ? (
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
              <div className="relative min-w-[160px] max-w-[240px] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 opacity-65"
                  style={{ color: 'var(--folder-text-color, #ffffff)' }}
                />
                <input
                  type="text"
                  data-folder-input="1"
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && searchKeyword) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearchKeyword('');
                    }
                  }}
                  placeholder={`检索文件夹内全部 ${children.length} 项...`}
                  className={`folder-modal-input h-7 w-full rounded-full border pr-7 pl-8 text-xs outline-none transition-colors ${folderInputBgClass}`}
                  style={{
                    color: 'var(--folder-text-color, #ffffff)',
                    borderColor:
                      'color-mix(in srgb, var(--folder-text-color, #ffffff) 24%, transparent)',
                  }}
                />
                {searchKeyword && (
                  <button
                    type="button"
                    onClick={() => setSearchKeyword('')}
                    aria-label="清空文件夹搜索"
                    className="absolute top-1/2 right-2 -translate-y-1/2 opacity-70 hover:opacity-100 cursor-pointer"
                    style={{ color: 'var(--folder-text-color, #ffffff)' }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <button
                type="button"
                data-folder-chip="1"
                onClick={() => handleSortFolderChildren('name')}
                title="按名称 A-Z 排序"
                className={`flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium opacity-90 transition-colors hover:opacity-100 ${folderActionChipClass}`}
                style={{ color: 'var(--folder-text-color, #ffffff)' }}
              >
                <ArrowDownAZ className="h-3 w-3" />
                <span>名称</span>
              </button>
              <button
                type="button"
                data-folder-chip="1"
                onClick={() => handleSortFolderChildren('type')}
                title="按类型排序"
                className={`flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium opacity-90 transition-colors hover:opacity-100 ${folderActionChipClass}`}
                style={{ color: 'var(--folder-text-color, #ffffff)' }}
              >
                <Layers className="h-3 w-3" />
                <span>类型</span>
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {linkCount > 1 && (
              <button
                type="button"
                data-folder-chip="1"
                onClick={handleOpenAllInFolder}
                title="在后台打开此文件夹内的全部网址（桌面中键点击文件夹同样有效）"
                className={`flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium opacity-90 transition-colors hover:opacity-100 ${folderActionChipClass}`}
                style={{ color: 'var(--folder-text-color, #ffffff)' }}
              >
                <ExternalLink className="h-3 w-3" />
                <span>全部打开 ({linkCount})</span>
              </button>
            )}
            <button
              type="button"
              data-folder-chip="1"
              onClick={closeFolder}
              aria-label="关闭文件夹"
              className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full opacity-90 transition-colors hover:opacity-100 ${folderCloseBtnClass}`}
              style={{ color: 'var(--folder-text-color, #ffffff)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Content Wrapper (flex-1 pushes footer hint to bottom when folder has only 1 row) */}
        <div className="flex-1">
          {/* Child Items Sortable Grid */}
          <SortableContext items={childSortableIds} strategy={rectSortingStrategy}>
            {trimmedSearch && visibleChildren.length === 0 ? (
              <div
                className="py-12 text-center text-xs"
                style={{
                  color: 'color-mix(in srgb, var(--folder-text-color, #ffffff) 78%, transparent)',
                }}
              >
                未在此文件夹中找到匹配「{searchKeyword.trim()}」的图标
              </div>
            ) : (
              <>
                {!trimmedSearch && children.length === 0 && (
                  <div
                    className="mb-3 text-center text-xs"
                    style={{
                      color:
                        'color-mix(in srgb, var(--folder-text-color, #ffffff) 74%, transparent)',
                    }}
                  >
                    {t('folder.empty')}
                  </div>
                )}
                <div
                  className="mt-1 grid justify-items-center gap-x-6 gap-y-6"
                  style={{
                    gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(tileSize + 24, folderLabelWidth)}px, 1fr))`,
                  }}
                >
                  {visibleChildren.map((child, idx) => (
                    <SortableFolderChild
                      key={child.id}
                      child={child}
                      folderId={folder.id}
                      pageIndex={pageIndex}
                      tileSize={tileSize}
                      borderRadius={iconSettings.borderRadius}
                      labelFontSize={effectiveFolderLabelSize}
                      labelWidth={folderLabelWidth}
                      dragDisabled={Boolean(trimmedSearch)}
                      shortcutBadge={altBadgesVisible && idx < 9 ? idx + 1 : undefined}
                      onClick={handleChildClick}
                      onContextMenu={handleChildContextMenu}
                    />
                  ))}

                  {/* Quick "+ 添加" tile inside folder */}
                  {!trimmedSearch && (
                    <button
                      type="button"
                      onClick={() => setAdding((v) => !v)}
                      className="group flex cursor-pointer flex-col items-center outline-none select-none"
                    >
                      <div
                        className="flex items-center justify-center border border-dashed transition-all duration-150 group-hover:scale-[1.06]"
                        style={{
                          width: tileSize,
                          height: tileSize,
                          borderRadius: Math.min(
                            iconSettings.borderRadius,
                            Math.round(tileSize / 2),
                          ),
                          borderColor:
                            'color-mix(in srgb, var(--folder-text-color, #ffffff) 45%, transparent)',
                          backgroundColor:
                            'color-mix(in srgb, var(--folder-text-color, #ffffff) 12%, transparent)',
                          color:
                            'color-mix(in srgb, var(--folder-text-color, #ffffff) 90%, transparent)',
                        }}
                      >
                        <Plus className="h-6 w-6" />
                      </div>
                      <span
                        className="folder-label-shadow mt-1.5 leading-tight"
                        style={{
                          fontSize: `${effectiveFolderLabelSize}px`,
                          color:
                            'color-mix(in srgb, var(--folder-text-color, #ffffff) 92%, transparent)',
                        }}
                      >
                        {t('common.add')}
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}
          </SortableContext>

          {hasMore && (
            <div ref={sentinelRef} className="mt-5 flex justify-center">
              <button
                type="button"
                data-folder-chip="1"
                onClick={loadMore}
                className={`cursor-pointer rounded-full border px-3.5 py-1 text-[11px] opacity-90 transition hover:opacity-100 ${folderActionChipClass}`}
                style={{
                  color: 'var(--folder-text-color, #ffffff)',
                  borderColor:
                    'color-mix(in srgb, var(--folder-text-color, #ffffff) 26%, transparent)',
                }}
              >
                已展示 {visibleCount} / {totalFilteredCount} 项 · 向下滚动或点击加载更多
              </button>
            </div>
          )}

          {/* Inline Quick-Add Form */}
          {adding && (
            <form
              onSubmit={handleQuickAdd}
              className={`mt-6 flex flex-wrap items-center gap-2.5 rounded-2xl border p-3.5 backdrop-blur-md ${
                darkFolderText ? 'bg-white/45' : 'bg-black/25'
              }`}
              style={{
                borderColor:
                  'color-mix(in srgb, var(--folder-text-color, #ffffff) 25%, transparent)',
              }}
            >
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="网站名称（可选）"
                className={`folder-modal-input min-w-[140px] flex-1 rounded-lg border px-3 py-1.5 text-sm outline-none ${
                  darkFolderText ? 'bg-white/60' : 'bg-white/15'
                }`}
                style={{
                  color: 'var(--folder-text-color, #ffffff)',
                  borderColor:
                    'color-mix(in srgb, var(--folder-text-color, #ffffff) 22%, transparent)',
                }}
              />
              <input
                ref={newUrlInputRef}
                type="text"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="网址，如 https://github.com"
                className={`folder-modal-input min-w-[200px] flex-[1.6] rounded-lg border px-3 py-1.5 text-sm outline-none ${
                  darkFolderText ? 'bg-white/60' : 'bg-white/15'
                }`}
                style={{
                  color: 'var(--folder-text-color, #ffffff)',
                  borderColor:
                    'color-mix(in srgb, var(--folder-text-color, #ffffff) 22%, transparent)',
                }}
              />
              <button
                type="submit"
                className="flex items-center gap-1 rounded-lg bg-[var(--p-c)] px-4 py-1.5 text-xs font-medium text-white transition-all hover:brightness-95"
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                <span>添加到此文件夹</span>
              </button>
              <button
                type="button"
                data-folder-chip="1"
                onClick={() => setAdding(false)}
                className={`rounded-lg px-3 py-1.5 text-xs transition-colors ${folderActionChipClass}`}
                style={{ color: 'var(--folder-text-color, #ffffff)' }}
              >
                {t('common.cancel')}
              </button>
            </form>
          )}
        </div>

        <p
          data-testid="folder-modal-hint"
          className="mt-auto shrink-0 pt-6 text-center"
          style={{
            fontSize: `${effectiveFolderHintSize}px`,
            color: 'color-mix(in srgb, var(--folder-text-color, #ffffff) 72%, transparent)',
          }}
        >
          {isDraggingOutOfFolder
            ? '松开鼠标即可将图标移出文件夹回到桌面'
            : '提示：支持夹内拖拽排序、将图标拖出面板落回桌面，或按 Alt+1~9 快捷键直达'}
        </p>
      </div>
    </ModalShell>
  );
};
