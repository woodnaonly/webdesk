import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  duration?: number;
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  duration: number;
  action?: ToastAction;
}

type ToastListener = (toast: ToastItem) => void;

const listeners = new Set<ToastListener>();
let toastCounter = 0;

function resolveToastOptions(
  durationOrOptions: number | ToastOptions | undefined,
  defaultDuration: number,
): { duration: number; action?: ToastAction } {
  if (typeof durationOrOptions === 'number') {
    return { duration: durationOrOptions };
  }
  if (durationOrOptions && typeof durationOrOptions === 'object') {
    return {
      duration: durationOrOptions.duration ?? defaultDuration,
      action: durationOrOptions.action,
    };
  }
  return { duration: defaultDuration };
}

function emitToast(
  type: ToastType,
  message: string,
  durationOrOptions?: number | ToastOptions,
  defaultDuration = 2600,
): void {
  toastCounter += 1;
  const { duration, action } = resolveToastOptions(durationOrOptions, defaultDuration);
  const item: ToastItem = {
    id: `toast-${Date.now()}-${toastCounter}`,
    type,
    message,
    duration,
    action,
  };
  listeners.forEach((fn) => {
    fn(item);
  });
}

export const toast = {
  success: (message: string, durationOrOptions?: number | ToastOptions) =>
    emitToast('success', message, durationOrOptions, 2600),
  error: (message: string, durationOrOptions?: number | ToastOptions) =>
    emitToast('error', message, durationOrOptions, 3400),
  info: (message: string, durationOrOptions?: number | ToastOptions) =>
    emitToast('info', message, durationOrOptions, 2600),
  warning: (message: string, durationOrOptions?: number | ToastOptions) =>
    emitToast('warning', message, durationOrOptions, 3000),
};

export const ToastContainer: React.FC = () => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    const onToast: ToastListener = (item) => {
      setItems((prev) => {
        const overflowCount = Math.max(0, prev.length - 4);
        if (overflowCount > 0) {
          for (let i = 0; i < overflowCount; i += 1) {
            const dropped = prev[i];
            const droppedTimer = timers.get(dropped.id);
            if (droppedTimer !== undefined) {
              window.clearTimeout(droppedTimer);
              timers.delete(dropped.id);
            }
          }
        }
        return [...prev.slice(-4), item];
      });
      const timer = window.setTimeout(() => {
        timers.delete(item.id);
        setItems((prev) => prev.filter((t) => t.id !== item.id));
      }, item.duration);
      timers.set(item.id, timer);
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
      timers.forEach((timer) => {
        window.clearTimeout(timer);
      });
      timers.clear();
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed top-5 left-1/2 z-[120] flex -translate-x-1/2 flex-col items-center gap-2"
      aria-live="polite"
    >
      {items.map((item) => {
        const Icon =
          item.type === 'success'
            ? CheckCircle2
            : item.type === 'error'
              ? AlertCircle
              : item.type === 'warning'
                ? AlertTriangle
                : Info;
        const iconColor =
          item.type === 'success'
            ? 'text-emerald-500'
            : item.type === 'error'
              ? 'text-rose-500'
              : item.type === 'warning'
                ? 'text-amber-500'
                : 'text-sky-500';

        return (
          <div
            key={item.id}
            className="animate-modal-in pointer-events-auto flex max-w-[90vw] items-center gap-2 rounded-full border border-white/35 bg-white/80 px-4 py-2 text-[13px] font-medium text-slate-800 shadow-[0_8px_28px_rgba(0,0,0,0.2)] backdrop-blur-xl dark:border-white/15 dark:bg-zinc-900/85 dark:text-zinc-100"
          >
            <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
            <span className="truncate">{item.message}</span>
            {item.action && (
              <button
                type="button"
                onClick={() => {
                  item.action?.onClick();
                  dismissToast(item.id);
                }}
                className="ml-1 shrink-0 rounded-full bg-[#1890ff] px-2.5 py-0.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#1677ff] cursor-pointer"
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => dismissToast(item.id)}
              className="ml-1 rounded-full p-0.5 text-slate-400 transition-colors hover:bg-black/5 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-zinc-200 cursor-pointer"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
