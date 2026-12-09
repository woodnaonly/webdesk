import type React from 'react';

export interface StatCardProps {
  label: string;
  value: string | number;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  accentClass?: string;
  progressPercent?: number;
  badge?: React.ReactNode;
}

export const StatCard: React.FC<StatCardProps> = ({
  label,
  value,
  subtitle,
  icon: Icon,
  accentClass = 'bg-[var(--p-c)]/12 text-[var(--p-c)]',
  progressPercent,
  badge,
}) => {
  const clampedPct =
    typeof progressPercent === 'number' && Number.isFinite(progressPercent)
      ? Math.max(0, Math.min(100, progressPercent))
      : null;

  return (
    <div className="admin-card p-4 flex flex-col justify-between gap-3 transition-colors hover:border-[var(--p-c)]/35">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="text-xs font-medium text-[var(--mac-text-secondary)] truncate">
            {label}
          </div>
          <div className="text-2xl font-bold tracking-tight tabular-nums text-[var(--mac-text-primary)]">
            {value}
          </div>
        </div>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${accentClass}`}
        >
          <Icon className="w-4.5 h-4.5" />
        </div>
      </div>

      {clampedPct !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/12">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              clampedPct >= 90
                ? 'bg-rose-500'
                : clampedPct >= 75
                  ? 'bg-amber-500'
                  : 'bg-[var(--p-c)]'
            }`}
            style={{ width: `${clampedPct > 0 ? Math.max(2, clampedPct) : 0}%` }}
          />
        </div>
      )}

      {(subtitle || badge) && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--mac-text-secondary)]">
          <span className="truncate">{subtitle}</span>
          {badge}
        </div>
      )}
    </div>
  );
};
