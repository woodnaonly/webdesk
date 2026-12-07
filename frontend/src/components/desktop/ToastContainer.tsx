import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  duration: number;
}

type ToastListener = (toast: ToastItem) => void;

const listeners = new Set<ToastListener>();
let toastCounter = 0;

function emitToast(type: ToastType, message: string, duration = 2600): void {
  toastCounter += 1;
  const item: ToastItem = {
    id: `toast-${Date.now()}-${toastCounter}`,
    type,
    message,
    duration,
  };
  listeners.forEach((fn) => fn(item));
}

export const toast = {
  success: (message: string, duration?: number) => emitToast('success', message, duration),
  error: (message: string, duration?: number) => emitToast('error', message, duration ?? 3400),
  info: (message: string, duration?: number) => emitToast('info', message, duration),
};

export const ToastContainer: React.FC = () => {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onToast: ToastListener = (item) => {
      setItems((prev) => [...prev.slice(-4), item]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((t) => t.id !== item.id));
      }, item.duration);
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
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
              : Info;
        const iconColor =
          item.type === 'success'
            ? 'text-emerald-500'
            : item.type === 'error'
              ? 'text-rose-500'
              : 'text-sky-500';

        return (
          <div
            key={item.id}
            className="animate-modal-in pointer-events-auto flex max-w-[90vw] items-center gap-2 rounded-full border border-white/35 bg-white/80 px-4 py-2 text-[13px] font-medium text-slate-800 shadow-[0_8px_28px_rgba(0,0,0,0.2)] backdrop-blur-xl dark:border-white/15 dark:bg-zinc-900/85 dark:text-zinc-100"
          >
            <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
            <span className="truncate">{item.message}</span>
            <button
              type="button"
              onClick={() => setItems((prev) => prev.filter((t) => t.id !== item.id))}
              className="ml-1 rounded-full p-0.5 text-slate-400 transition-colors hover:bg-black/5 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-zinc-200"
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
