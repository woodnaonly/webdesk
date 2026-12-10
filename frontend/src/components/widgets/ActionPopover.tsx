import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { stopPointer } from './widgetShared';

export interface ActionPopoverProps {
  open: boolean;
  onClose: () => void;
  /** Direct DOM element or React ref of the clicked widget/trigger */
  anchorEl?: HTMLElement | null;
  anchorRef?: React.RefObject<HTMLElement | null>;
  /** Optional backdrop click handler; when omitted, clicking the backdrop calls `onClose` */
  onBackdropClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  /** Preferred panel width in px (clamped to viewport width - 24px) */
  width?: number;
  /** Preferred max height in px (clamped to viewport height - 24px) */
  maxHeight?: number;
  /** Pixel gap between anchor and popover when docked adjacent */
  offset?: number;
  /** Smart 4-quadrant placement or bottom-centered under main clock */
  preferPlacement?: 'auto' | 'bottom-center';
  /** Extra Tailwind classes on the frosted glass panel */
  className?: string;
  /** Optional subtle dim backdrop */
  showBackdrop?: boolean;
  /** Accessible dialog label */
  ariaLabel?: string;
  children: React.ReactNode;
}

interface ComputedLayout {
  left: number;
  top: number;
  transformOrigin: string;
  ready: boolean;
}

const VIEWPORT_MARGIN = 12;

/**
 * Origin-growing frosted-glass popover container.
 * Measures the trigger's `getBoundingClientRect()` and the panel dimensions to pick
 * the optimal viewport quadrant while computing the exact pixel `transform-origin`
 * so the panel visually expands out of (and collapses back into) the clicked widget.
 */
export const ActionPopover: React.FC<ActionPopoverProps> = ({
  open,
  onClose,
  onBackdropClick,
  anchorEl,
  anchorRef,
  width = 420,
  maxHeight = 520,
  offset = 10,
  preferPlacement = 'auto',
  className = '',
  showBackdrop = true,
  ariaLabel = '快捷操作面板',
  children,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const isTopLayer = useModalStackLayer(open);
  useFocusTrap(panelRef, open && isTopLayer);
  const [entered, setEntered] = useState(false);
  const [layout, setLayout] = useState<ComputedLayout>({
    left: 0,
    top: 0,
    transformOrigin: '50% 50%',
    ready: false,
  });

  const resolveAnchor = useCallback((): HTMLElement | null => {
    return anchorEl ?? anchorRef?.current ?? null;
  }, [anchorEl, anchorRef]);

  const recomputePosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const panel = panelRef.current;
    const targetW = Math.min(width, vw - VIEWPORT_MARGIN * 2);
    const measuredW = panel?.offsetWidth || targetW;
    const measuredH = panel?.offsetHeight || Math.min(360, maxHeight, vh - VIEWPORT_MARGIN * 2);

    const anchor = resolveAnchor();
    if (!anchor) {
      const fallbackLeft = Math.max(VIEWPORT_MARGIN, Math.round((vw - measuredW) / 2));
      const fallbackTop = Math.max(VIEWPORT_MARGIN, Math.round((vh - measuredH) / 2));
      setLayout({
        left: fallbackLeft,
        top: fallbackTop,
        transformOrigin: '50% 50%',
        ready: true,
      });
      return;
    }

    const rect = anchor.getBoundingClientRect();
    const anchorCenterX = rect.left + rect.width / 2;
    const anchorCenterY = rect.top + rect.height / 2;

    let left = 0;
    let top = 0;

    if (preferPlacement === 'bottom-center') {
      left = anchorCenterX - measuredW / 2;
      const spaceBelow = vh - rect.bottom - offset - VIEWPORT_MARGIN;
      const spaceAbove = rect.top - offset - VIEWPORT_MARGIN;
      if (spaceBelow >= measuredH || spaceBelow >= spaceAbove) {
        top = rect.bottom + offset;
      } else {
        top = rect.top - offset - measuredH;
      }
    } else {
      // Four-quadrant smart placement
      const isLeftHalf = anchorCenterX <= vw / 2;
      const isTopHalf = anchorCenterY <= vh / 2;

      left = isLeftHalf ? rect.left : rect.right - measuredW;

      const spaceBelow = vh - rect.bottom - offset - VIEWPORT_MARGIN;
      const spaceAbove = rect.top - offset - VIEWPORT_MARGIN;

      if (isTopHalf) {
        if (spaceBelow >= measuredH) {
          top = rect.bottom + offset;
        } else {
          top = rect.top;
        }
      } else {
        if (spaceAbove >= measuredH) {
          top = rect.top - offset - measuredH;
        } else {
          top = rect.bottom - measuredH;
        }
      }
    }

    // Clamp strictly inside viewport bounds
    const clampedLeft = Math.round(
      Math.min(
        Math.max(VIEWPORT_MARGIN, left),
        Math.max(VIEWPORT_MARGIN, vw - measuredW - VIEWPORT_MARGIN),
      ),
    );
    const clampedTop = Math.round(
      Math.min(
        Math.max(VIEWPORT_MARGIN, top),
        Math.max(VIEWPORT_MARGIN, vh - measuredH - VIEWPORT_MARGIN),
      ),
    );

    // Exact affine fixed-point origin pointing straight back to the clicked widget center
    const originX = Math.round(anchorCenterX - clampedLeft);
    const originY = Math.round(anchorCenterY - clampedTop);

    setLayout({
      left: clampedLeft,
      top: clampedTop,
      transformOrigin: `${originX}px ${originY}px`,
      ready: true,
    });
  }, [width, maxHeight, offset, preferPlacement, resolveAnchor]);

  useLayoutEffect(() => {
    if (!open) {
      setEntered(false);
      setLayout((prev) => ({ ...prev, ready: false }));
      return;
    }

    recomputePosition();
    const rafId = window.requestAnimationFrame(() => {
      recomputePosition();
      setEntered(true);
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [open, recomputePosition]);

  useEffect(() => {
    if (!open) return;

    let viewportRafId: number | null = null;

    const scheduleRecompute = () => {
      if (viewportRafId !== null) return;
      viewportRafId = window.requestAnimationFrame(() => {
        viewportRafId = null;
        recomputePosition();
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopLayer) {
        e.stopPropagation();
        onClose();
      }
    };

    const onViewportChange = (e: Event) => {
      if (e.type === 'scroll' && e.target instanceof Node && panelRef.current?.contains(e.target)) {
        return;
      }
      scheduleRecompute();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
      observer = new ResizeObserver(() => {
        scheduleRecompute();
      });
      observer.observe(panelRef.current);
    }

    return () => {
      if (viewportRafId !== null) {
        window.cancelAnimationFrame(viewportRafId);
        viewportRafId = null;
      }
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
      observer?.disconnect();
    };
  }, [open, isTopLayer, onClose, recomputePosition]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: Backdrop click dismissal; Escape key is handled by popover keydown listener
    <div
      className={`fixed inset-0 z-50 overscroll-none ${
        showBackdrop ? 'bg-black/25 backdrop-blur-[2px]' : 'bg-transparent'
      } transition-opacity duration-150 ${entered ? 'opacity-100' : 'opacity-0'}`}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onWheel={(e) => {
        e.stopPropagation();
      }}
      onTouchStart={(e) => {
        e.stopPropagation();
      }}
      onTouchMove={(e) => {
        e.stopPropagation();
      }}
      onTouchEnd={(e) => {
        e.stopPropagation();
      }}
      onTouchCancel={(e) => {
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (onBackdropClick) {
          onBackdropClick(e);
          return;
        }
        onClose();
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
      }}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard inside popover dialog */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        tabIndex={-1}
        onPointerDown={stopPointer}
        onClick={stopPointer}
        style={{
          position: 'fixed',
          left: `${layout.left}px`,
          top: `${layout.top}px`,
          width: `min(${width}px, calc(100vw - ${VIEWPORT_MARGIN * 2}px))`,
          maxHeight: `min(${maxHeight}px, calc(100vh - ${VIEWPORT_MARGIN * 2}px))`,
          transformOrigin: layout.transformOrigin,
          opacity: layout.ready && entered ? 1 : 0,
          transform: layout.ready && entered ? 'scale(1)' : 'scale(0.76)',
          transition:
            'transform 210ms cubic-bezier(0.2, 0.88, 0.24, 1), opacity 160ms cubic-bezier(0.2, 0, 0, 1)',
        }}
        className={`rounded-2xl bg-slate-900/90 backdrop-blur-2xl border border-white/20 text-white shadow-[0_24px_64px_rgba(0,0,0,0.45)] overflow-hidden flex flex-col ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
};
