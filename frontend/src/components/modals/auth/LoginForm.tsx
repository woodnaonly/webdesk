import type React from 'react';
import { useId, useState } from 'react';
import { Loader2, Lock, User } from 'lucide-react';
import { useI18n } from '@/i18n';
import { validateLoginInput } from './authValidation';

export interface LoginFormProps {
  isLoading: boolean;
  onLogin: (payload: { account: string; password: string }) => Promise<unknown>;
  onSuccess: () => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

export const LoginForm: React.FC<LoginFormProps> = ({
  isLoading,
  onLogin,
  onSuccess,
  onError,
  onClearMessages,
}) => {
  const { t } = useI18n();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const accountInputId = useId();
  const passwordInputId = useId();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onClearMessages();
    const validationError = validateLoginInput(account, password);
    if (validationError) {
      onError(validationError);
      return;
    }
    try {
      await onLogin({ account: account.trim(), password });
      setPassword('');
      onSuccess();
    } catch {
      // storeError is already set by auth store
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
      <div className="space-y-1.5">
        <label
          htmlFor={accountInputId}
          className="text-xs font-medium text-[var(--mac-text-primary)]"
        >
          {t('auth.login.accountLabel')}
        </label>
        <div className="relative">
          <User className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id={accountInputId}
            type="text"
            autoComplete="username"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            placeholder={t('auth.login.accountPlaceholder')}
            className="w-full pl-9 pr-3 py-2.5 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={passwordInputId}
          className="text-xs font-medium text-[var(--mac-text-primary)]"
        >
          {t('auth.login.passwordLabel')}
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id={passwordInputId}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('auth.login.passwordPlaceholder')}
            className="w-full pl-9 pr-3 py-2.5 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={isLoading}
        className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
      >
        {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
        {isLoading ? t('auth.login.submitting') : t('auth.loginBtn')}
      </button>
    </form>
  );
};
