import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseCopyToClipboardResult {
  copied: boolean;
  copy: (text: string) => Promise<boolean>;
  reset: () => void;
}

/**
 * Reusable clipboard copy hook with automatic `setTimeout` cleanup on unmount
 * and overlapping-copy timer cancellation.
 */
export function useCopyToClipboard(resetDelayMs = 1600): UseCopyToClipboardResult {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const reset = useCallback(() => {
    clearTimer();
    if (mountedRef.current) {
      setCopied(false);
    }
  }, [clearTimer]);

  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        return false;
      }
      try {
        await navigator.clipboard.writeText(text);
        if (!mountedRef.current) return true;
        clearTimer();
        setCopied(true);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (mountedRef.current) {
            setCopied(false);
          }
        }, resetDelayMs);
        return true;
      } catch {
        return false;
      }
    },
    [clearTimer, resetDelayMs],
  );

  return { copied, copy, reset };
}
