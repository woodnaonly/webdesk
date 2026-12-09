import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { Loader2, Lock, Mail, Ticket } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { RegisterRequest, RegistrationMode } from '@/types';
import { normalizeInviteCode } from '@/utils/inviteLink';
import { validateRegisterInput } from './authValidation';

export interface RegisterFormProps {
  isLoading: boolean;
  registrationMode?: RegistrationMode;
  policyLoading?: boolean;
  initialInviteCode?: string;
  onRegister: (payload: RegisterRequest) => Promise<unknown>;
  onSuccess: () => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

export const RegisterForm: React.FC<RegisterFormProps> = ({
  isLoading,
  registrationMode = 'open',
  policyLoading = false,
  initialInviteCode = '',
  onRegister,
  onSuccess,
  onError,
  onClearMessages,
}) => {
  const { t } = useI18n();
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(() => normalizeInviteCode(initialInviteCode));
  const usernameInputId = useId();
  const nicknameInputId = useId();
  const emailInputId = useId();
  const passwordInputId = useId();
  const confirmPasswordInputId = useId();
  const inviteCodeInputId = useId();

  useEffect(() => {
    const normalized = normalizeInviteCode(initialInviteCode);
    if (normalized) {
      setInviteCode(normalized);
    }
  }, [initialInviteCode]);

  const isClosed = registrationMode === 'closed';
  const isInviteOnly = registrationMode === 'invite_only';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isClosed || policyLoading) return;
    onClearMessages();

    const normalizedInviteCode = normalizeInviteCode(inviteCode);
    const validationError = validateRegisterInput({
      username,
      email,
      password,
      confirmPassword,
      inviteCode: normalizedInviteCode,
      inviteCodeRequired: isInviteOnly,
    });
    if (validationError) {
      onError(validationError);
      return;
    }

    const uname = username.trim();
    try {
      const payload: RegisterRequest = {
        username: uname,
        email: email.trim() || null,
        password,
        nickname: nickname.trim() || uname,
        ...(isInviteOnly ? { inviteCode: normalizedInviteCode } : {}),
      };
      await onRegister(payload);
      setPassword('');
      setConfirmPassword('');
      onSuccess();
    } catch {
      // storeError is already set by auth store
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
      {isClosed && (
        <div
          role="status"
          className="px-3.5 py-3 rounded-xl bg-amber-500/12 border border-amber-500/30 text-amber-800 dark:text-amber-200 flex items-start gap-2.5"
        >
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
          <div className="space-y-0.5">
            <p className="text-xs font-semibold">{t('auth.register.closedBannerTitle')}</p>
            <p className="text-[11px] opacity-90">{t('auth.register.closedBannerDesc')}</p>
          </div>
        </div>
      )}

      {isInviteOnly && (
        <div className="space-y-1.5">
          <label
            htmlFor={inviteCodeInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.register.inviteCodeLabel')}
          </label>
          <div className="relative">
            <Ticket className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              id={inviteCodeInputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.replace(/\s+/g, '').toUpperCase())}
              placeholder={t('auth.register.inviteCodePlaceholder')}
              className="w-full pl-9 pr-3 py-2 rounded-xl text-xs font-mono uppercase tracking-wider bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
          </div>
          <p className="text-[11px] text-[var(--mac-text-secondary)]">
            {t('auth.register.inviteOnlyHint')}
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor={usernameInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.register.usernameLabel')}
          </label>
          <input
            id={usernameInputId}
            type="text"
            autoComplete="username"
            disabled={isClosed}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t('auth.register.usernamePlaceholder')}
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 disabled:opacity-55 disabled:cursor-not-allowed"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor={nicknameInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.register.nicknameLabel')}
          </label>
          <input
            id={nicknameInputId}
            type="text"
            disabled={isClosed}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder={t('auth.register.nicknamePlaceholder')}
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 disabled:opacity-55 disabled:cursor-not-allowed"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={emailInputId}
          className="text-xs font-medium text-[var(--mac-text-primary)]"
        >
          {t('auth.register.emailLabel')}
        </label>
        <div className="relative">
          <Mail className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id={emailInputId}
            type="email"
            autoComplete="email"
            disabled={isClosed}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 disabled:opacity-55 disabled:cursor-not-allowed"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor={passwordInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.register.passwordLabel')}
          </label>
          <input
            id={passwordInputId}
            type="password"
            autoComplete="new-password"
            disabled={isClosed}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('auth.register.passwordPlaceholder')}
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 disabled:opacity-55 disabled:cursor-not-allowed"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor={confirmPasswordInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.register.confirmPasswordLabel')}
          </label>
          <input
            id={confirmPasswordInputId}
            type="password"
            autoComplete="new-password"
            disabled={isClosed}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t('auth.register.confirmPasswordPlaceholder')}
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 disabled:opacity-55 disabled:cursor-not-allowed"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={isLoading || isClosed || policyLoading}
        className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {(isLoading || policyLoading) && <Loader2 className="w-4 h-4 animate-spin" />}
        {isLoading ? t('auth.register.submitting') : t('auth.registerBtn')}
      </button>
    </form>
  );
};
