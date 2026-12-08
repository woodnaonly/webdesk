import { useSyncExternalStore } from 'react';

function subscribeVisibility(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  document.addEventListener('visibilitychange', onStoreChange);
  return () => {
    document.removeEventListener('visibilitychange', onStoreChange);
  };
}

function getVisibilitySnapshot(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  return document.visibilityState === 'visible';
}

function getServerSnapshot(): boolean {
  return true;
}

/**
 * Reactive hook returning `document.visibilityState === 'visible'`.
 */
export function usePageVisibility(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    getVisibilitySnapshot,
    getServerSnapshot,
  );
}
