import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { AlertTriangle, Loader2, Lock } from 'lucide-react';
import { ModalShell } from '@/components/modals/ModalShell';
import { useAdminI18n } from '../../i18n/index.ts';

export interface DangerConfirmContext {
  adminPassword: string;
}

export interface DangerConfirmModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  requireAdminPassword?: boolean;
  requireConfirmText?: string;
  children?: React.ReactNode;
  onConfirm: (ctx: DangerConfirmContext) => Promise<void> | void;
}

export const DangerConfirmModal: React.FC<DangerConfirmModalProps> = ({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  danger = true,
  requireAdminPassword = false,
  requireConfirmText,
  children,
  onConfirm,
}) => {
  const { t } = useAdminI18n();
  const titleId = useId();
  const descId = useId();
  const passwordId = useId();
  const confirmInputId = useId();

  const [adminPassword, setAdminPassword] = useState('');
  const [confirmInput, setConfirmInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setAdminPassword('');
      setConfirmInput('');
      setSubmitting(false);
      setErrorMsg(null);
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    if (requireConfirmText && confirmInput.trim() !== requireConfirmText) {
      setErrorMsg(t('danger.confirmTextMismatch', { keyword: requireConfirmText }));
      return;
    }
    if (requireAdminPassword && !adminPassword) {
      setErrorMsg(t('danger.adminPasswordRequired'));
      return;
    }

    setSubmitting(true);
    try {
      await onConfirm({ adminPassword });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      closeOnBackdrop={!submitting}
      closeOnEscape={!submitting}
      zIndexClass="z-[70]"
      role="alertdialog"
      ariaLabelledBy={titleId}
      ariaDescribedBy={descId}
      className="w-[460px] max-w-[94vw] mac-window-content"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              danger ? 'bg-rose-500/15 text-rose-500' : 'bg-[var(--p-c)]/12 text-[var(--p-c)]'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-[var(--mac-text-primary)]">
              {title}
            </h2>
            <p
              id={descId}
              className="mt-1 text-xs leading-relaxed text-[var(--mac-text-secondary)]"
            >
              {description}
            </p>
          </div>
        </div>

        {children}

        {requireConfirmText && (
          <div className="space-y-1.5">
            <label
              htmlFor={confirmInputId}
              className="block text-xs font-medium text-[var(--mac-text-primary)]"
            >
              {t('danger.confirmTextLabel', { keyword: requireConfirmText })}
            </label>
            <input
              id={confirmInputId}
              type="text"
              value={confirmInput}
              onChange={(e) => setConfirmInput(e.target.value)}
              placeholder={requireConfirmText}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
        )}

        {requireAdminPassword && (
          <div className="space-y-1.5">
            <label
              htmlFor={passwordId}
              className="block text-xs font-medium text-[var(--mac-text-primary)]"
            >
              {t('danger.adminPasswordLabel')}
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder={t('danger.adminPasswordPlaceholder')}
                className="admin-input w-full rounded-lg pl-8 pr-3 py-2 text-xs"
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15 transition-colors cursor-pointer disabled:opacity-50"
          >
            {t('app.cancel')}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white shadow-sm transition-all cursor-pointer disabled:opacity-55 ${
              danger ? 'bg-rose-500 hover:bg-rose-600' : 'bg-[var(--p-c)] hover:brightness-95'
            }`}
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{confirmLabel ?? t('app.confirm')}</span>
          </button>
        </div>
      </form>
    </ModalShell>
  );
};
