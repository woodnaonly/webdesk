import { useSyncExternalStore } from 'react';
import type { LayoutSettings } from '../types/index.ts';

function readDomDarkState(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark';
}

function subscribeDomDarkState(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {};
  }

  const observer = new MutationObserver(() => {
    onStoreChange();
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });

  return () => {
    observer.disconnect();
  };
}

/**
 * Reactively resolves whether the application is currently in dark mode,
 * keeping `auto` and `sunset` modes in sync with DOM class/data-theme mutations.
 */
export function useResolvedDarkTheme(theme: LayoutSettings['theme']): boolean {
  const domIsDark = useSyncExternalStore(
    subscribeDomDarkState,
    readDomDarkState,
    () => false,
  );

  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return domIsDark;
}
