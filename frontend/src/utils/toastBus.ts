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

export type ToastListener = (toast: ToastItem) => void;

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

export function emitToast(
  type: ToastType,
  message: string,
  durationOrOptions?: number | ToastOptions,
  defaultDuration = 2600,
): ToastItem {
  toastCounter += 1;
  const { duration, action } = resolveToastOptions(durationOrOptions, defaultDuration);
  const item: ToastItem = {
    id: `toast-${Date.now()}-${toastCounter}`,
    type,
    message,
    duration,
    action,
  };
  for (const fn of listeners) {
    fn(item);
  }
  return item;
}

export function subscribeToast(listener: ToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const toast = {
  success: (message: string, durationOrOptions?: number | ToastOptions): void => {
    emitToast('success', message, durationOrOptions, 2600);
  },
  error: (message: string, durationOrOptions?: number | ToastOptions): void => {
    emitToast('error', message, durationOrOptions, 3400);
  },
  info: (message: string, durationOrOptions?: number | ToastOptions): void => {
    emitToast('info', message, durationOrOptions, 2600);
  },
  warning: (message: string, durationOrOptions?: number | ToastOptions): void => {
    emitToast('warning', message, durationOrOptions, 3000);
  },
  subscribe: subscribeToast,
};
