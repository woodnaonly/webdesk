import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useModalStore, type ContextMenuState } from '@/store/useModalStore';
import {
  ClockContextMenu,
  EmptyDesktopMenu,
  SearchBarContextMenu,
} from './context-menu/DesktopCanvasMenu';
import { DockContextMenu, PageDotContextMenu } from './context-menu/DockAndPageMenu';
import { TileItemContextMenu } from './context-menu/TileItemMenu';

export const ContextMenu: React.FC = () => {
  const contextMenu = useModalStore((s) => s.contextMenu);
  if (!contextMenu) return null;
  const menuKey = `${contextMenu.x}:${contextMenu.y}:${contextMenu.target.type}`;
  return <ContextMenuOpen key={menuKey} contextMenu={contextMenu} />;
};

const ContextMenuOpen: React.FC<{ contextMenu: ContextMenuState }> = ({ contextMenu }) => {
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: contextMenu.x,
    top: contextMenu.y,
  });
  const [inlineEditing, setInlineEditing] = useState(false);

  const recomputePosition = useCallback(() => {
    const margin = 12;
    const width = menuRef.current?.offsetWidth ?? 228;
    const height = menuRef.current?.offsetHeight ?? 280;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    setPos({
      left: Math.max(margin, Math.min(contextMenu.x, maxLeft)),
      top: Math.max(margin, Math.min(contextMenu.y, maxTop)),
    });
  }, [contextMenu.x, contextMenu.y]);

  const notifyLayoutChange = useCallback(() => {
    window.requestAnimationFrame(recomputePosition);
  }, [recomputePosition]);

  useLayoutEffect(() => {
    recomputePosition();
    const el = menuRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(recomputePosition);
    observer.observe(el);
    return () => observer.disconnect();
  }, [recomputePosition]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };
    const onResize = () => closeContextMenu();
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [closeContextMenu]);

  // Capture previously focused element once on mount and restore it only when menu actually unmounts,
  // preventing inline rename transitions from stealing focus away from the rename input.
  useEffect(() => {
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (prevFocused && document.contains(prevFocused)) {
        try {
          prevFocused.focus({ preventScroll: true });
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Focus menu container when not in inline editing mode so ArrowDown / ArrowUp work immediately
  useEffect(() => {
    if (inlineEditing) return;
    const rafId = window.requestAnimationFrame(() => {
      if (menuRef.current && !menuRef.current.contains(document.activeElement)) {
        menuRef.current.focus({ preventScroll: true });
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [inlineEditing]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const container = menuRef.current;
    if (!container) return;

    const items = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
    );
    if (items.length === 0) return;

    e.preventDefault();
    e.stopPropagation();

    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = items.length - 1;
    } else if (e.key === 'ArrowDown') {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
    } else {
      nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
    }

    const nextEl = items[nextIdx];
    nextEl?.focus();
    nextEl?.scrollIntoView?.({ block: 'nearest' });
  };

  const { target } = contextMenu;
  const targetResetKey = `${contextMenu.x}:${contextMenu.y}:${target.type}`;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="桌面快捷菜单"
      tabIndex={-1}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(e) => {
        if (e.altKey || e.ctrlKey) return;
        e.preventDefault();
      }}
      style={{ left: pos.left, top: pos.top }}
      className="glass-context-menu mac-scrollbar fixed z-[90] max-h-[84vh] w-[232px] overflow-y-auto rounded-[12px] p-2 outline-none select-none"
    >
      {target.type === 'desktop' && <EmptyDesktopMenu pageIndex={target.pageIndex} />}

      {target.type === 'item' && (
        <TileItemContextMenu
          key={`${targetResetKey}:${target.item.id}`}
          item={target.item}
          pageIndex={target.pageIndex}
          folderId={target.folderId ?? undefined}
          onLayoutChange={notifyLayoutChange}
        />
      )}

      {target.type === 'dock' && (
        <DockContextMenu
          key={`${targetResetKey}:${target.item.id}`}
          item={target.item}
          onEditingChange={(editing) => {
            setInlineEditing(editing);
            notifyLayoutChange();
          }}
          onLayoutChange={notifyLayoutChange}
        />
      )}

      {target.type === 'clock' && <ClockContextMenu />}

      {target.type === 'searchBar' && <SearchBarContextMenu />}

      {target.type === 'pageDot' && (
        <PageDotContextMenu
          key={`${targetResetKey}:${target.pageIndex}`}
          pageIndex={target.pageIndex}
          onEditingChange={(editing) => {
            setInlineEditing(editing);
            notifyLayoutChange();
          }}
        />
      )}
    </div>
  );
};
