import { useCallback, useId, useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * Lightweight module-level stack for layered dialogs/popovers.
 * Ensures only the top-most active modal handles `Escape` and focus trapping
 * when business modals, `IframeModal`, `ConfigMergeModal`, or `ActionPopover`
 * are open simultaneously.
 */
const modalStack: string[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function pushModalLayer(id: string): void {
  const existingIdx = modalStack.indexOf(id);
  if (existingIdx !== -1) {
    modalStack.splice(existingIdx, 1);
  }
  modalStack.push(id);
  notify();
}

export function removeModalLayer(id: string): void {
  const idx = modalStack.indexOf(id);
  if (idx !== -1) {
    modalStack.splice(idx, 1);
    notify();
  }
}

export function isTopModalLayer(id: string): boolean {
  return modalStack.length > 0 && modalStack[modalStack.length - 1] === id;
}

export function getTopModalLayerId(): string | null {
  return modalStack.length > 0 ? modalStack[modalStack.length - 1] : null;
}

export function subscribeModalStack(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers an active modal layer on mount/open and returns whether it is
 * currently the top-most layer in the global modal stack.
 */
export function useModalStackLayer(active: boolean): boolean {
  const modalId = useId();

  useLayoutEffect(() => {
    if (!active) return;
    pushModalLayer(modalId);
    return () => {
      removeModalLayer(modalId);
    };
  }, [active, modalId]);

  const getSnapshot = useCallback(
    () => (active ? isTopModalLayer(modalId) : false),
    [active, modalId],
  );
  const getServerSnapshot = useCallback(() => active, [active]);

  return useSyncExternalStore(subscribeModalStack, getSnapshot, getServerSnapshot);
}
