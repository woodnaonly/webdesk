import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { ConfirmDialogRequest } from '@/store/useModalStore';
import { ModalShell } from './ModalShell';

export interface ConfirmDialogModalProps {
  request: ConfirmDialogRequest | null;
  onClose: () => void;
}

export const ConfirmDialogModal: React.FC<ConfirmDialogModalProps> = ({ request, onClose }) => {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const isDanger = Boolean(
    request && (request.danger || (request as { variant?: string }).variant === 'danger'),
  );

  useEffect(() => {
    if (!request || !isDanger) return;
    cancelBtnRef.current?.focus({ preventScroll: true });
  }, [request, isDanger]);

  if (!request) return null;

  const handleCancel = () => {
    request.onCancel?.();
    onClose();
  };

  const handleConfirm = () => {
    const cb = request.onConfirm;
    onClose();
    cb();
  };

  return (
    <ModalShell
      open
      onClose={handleCancel}
      zIndexClass="z-[70]"
      role="alertdialog"
      ariaLabelledBy={titleId}
      ariaDescribedBy={descriptionId}
      className="w-[420px] max-w-[92vw] mac-window-content"
    >
      <div className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              isDanger ? 'bg-red-500/15 text-red-500' : 'bg-[var(--p-c)]/12 text-[var(--p-c)]'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-[var(--mac-text-primary)]">
              {request.title || t('confirm.defaultTitle')}
            </h2>
            <p
              id={descriptionId}
              className="mt-1.5 text-xs leading-relaxed text-[var(--mac-text-secondary)]"
            >
              {request.description}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={handleCancel}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]/60 transition-colors cursor-pointer"
          >
            {request.cancelLabel || t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 transition-all cursor-pointer ${
              isDanger
                ? 'bg-red-500 hover:bg-red-600 focus-visible:ring-red-400'
                : 'bg-[var(--p-c)] hover:brightness-95 focus-visible:ring-[var(--p-c)]'
            }`}
          >
            {request.confirmLabel || t('common.confirm')}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
