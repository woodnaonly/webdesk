import type React from 'react';

export type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface StatusBadgeProps {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  success: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  warning: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
  danger: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
  info: 'bg-[var(--p-c)]/12 text-[var(--p-c)] border-[var(--p-c)]/25',
  neutral:
    'bg-black/6 dark:bg-white/10 text-[var(--mac-text-secondary)] border-[var(--mac-card-border)]',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = 'neutral',
  children,
  className = '',
}) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
  >
    {children}
  </span>
);
