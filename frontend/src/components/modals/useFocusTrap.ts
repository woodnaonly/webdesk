import { type RefObject, useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

type VisibilityCheckElement = HTMLElement & {
  checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
};

function hasHiddenOrInertAncestor(el: HTMLElement): boolean {
  if (typeof el.closest === 'function') {
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) {
      return true;
    }
    return false;
  }
  let cur: HTMLElement | null = el;
  while (cur) {
    if (
      cur.getAttribute?.('aria-hidden') === 'true' ||
      cur.hasAttribute?.('inert') ||
      cur.hasAttribute?.('hidden')
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export function isElementVisible(el: HTMLElement): boolean {
  if (el.isConnected === false) return false;
  if (hasHiddenOrInertAncestor(el)) return false;

  const checkVisibility = (el as VisibilityCheckElement).checkVisibility;
  if (typeof checkVisibility === 'function') {
    try {
      return Boolean(checkVisibility.call(el, { checkOpacity: false, checkVisibilityCSS: true }));
    } catch {
      // Fall through to legacy visibility checks
    }
  }

  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
    return false;
  }

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    let cur: HTMLElement | null = el;
    while (cur) {
      const style = window.getComputedStyle(cur);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse'
      ) {
        return false;
      }
      cur = cur.parentElement;
    }
  }

  return true;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => !el.hasAttribute('disabled') && isElementVisible(el));
}

/**
 * Standard accessible modal focus trap:
 * 1. Remembers `document.activeElement` before activation and restores focus on close/unmount;
 * 2. Moves initial focus inside the modal container (unless an inner `autoFocus` element already holds focus);
 * 3. Strictly cycles `Tab` / `Shift+Tab` among focusable elements within `containerRef`.
 */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active = true): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitialElement = () => {
      const container = containerRef.current;
      if (!container) return;
      const currentActive = document.activeElement;
      if (
        currentActive instanceof HTMLElement &&
        currentActive !== document.body &&
        container.contains(currentActive)
      ) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus({ preventScroll: true });
      } else {
        container.focus({ preventScroll: true });
      }
    };

    const rafId = window.requestAnimationFrame(focusInitialElement);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement as HTMLElement | null;
      const isInside = current ? container.contains(current) : false;

      if (e.shiftKey) {
        if (!isInside || current === first || current === container) {
          e.preventDefault();
          last.focus();
        }
      } else if (!isInside || current === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown, true);

      if (
        previousFocused &&
        typeof previousFocused.focus === 'function' &&
        document.contains(previousFocused)
      ) {
        try {
          previousFocused.focus({ preventScroll: true });
        } catch {
          // Ignore focus restoration failure on detached/disabled triggers
        }
      }
    };
  }, [active, containerRef]);
}
