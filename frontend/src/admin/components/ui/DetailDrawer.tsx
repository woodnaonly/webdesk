import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { useAdminI18n } from '../../i18n/index.ts';

export interface DetailDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  widthClass?: string;
  children: React.ReactNode;
}

export const DetailDrawer: React.FC<DetailDrawerProps> = ({
  open,
  onClose,
  title,
  subtitle,
  widthClass = 'max-w-lg',
  children,
}) => {
  const { t } = useAdminI18n();
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const isTop = useModalStackLayer(open);
  useFocusTrap(containerRef, open && isTop);

  useEffect(() => {
    if (!open || !isTop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isTop, onClose]);

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-[2px] outline-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`admin-drawer-in w-full ${widthClass} h-full mac-window-content border-l border-[var(--mac-divider)] shadow-2xl flex flex-col`}
      >
        <header className="shrink-0 px-5 py-3.5 border-b border-[var(--mac-divider)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-sm font-semibold text-[var(--mac-text-primary)] truncate"
            >
              {title}
            </h2>
            {subtitle && (
              <p className="text-[11px] text-[var(--mac-text-secondary)] truncate mt-0.5">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('app.close')}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5 space-y-4">{children}</div>
      </div>
    </div>
  );
};
