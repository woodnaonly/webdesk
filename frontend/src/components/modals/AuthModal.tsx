import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Check, Laptop, Sparkles, User as UserIcon } from 'lucide-react';
import { authApi, uploadApi } from '@/api/endpoints';
import { useI18n } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import type { RegistrationMode } from '@/types';
import { toast } from '@/utils/toastBus';
import { AccountSessionsPanel } from './auth/AccountSessionsPanel';
import { LoginForm } from './auth/LoginForm';
import { ProfilePanel } from './auth/ProfilePanel';
import { RegisterForm } from './auth/RegisterForm';
import { MacCloseButton, ModalShell } from './ModalShell';

export interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  initialMode?: 'login' | 'register';
  initialInviteCode?: string;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  onClose,
  initialMode,
  initialInviteCode = '',
}) => {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const storeError = useAuthStore((s) => s.error);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const logout = useAuthStore((s) => s.logout);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const clearError = useAuthStore((s) => s.clearError);

  const [mode, setMode] = useState<'login' | 'register'>(
    initialMode ?? (initialInviteCode.trim() ? 'register' : 'login'),
  );
  const [accountTab, setAccountTab] = useState<'profile' | 'sessions'>('profile');
  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [registrationMode, setRegistrationMode] = useState<RegistrationMode>('open');
  const [policyLoading, setPolicyLoading] = useState(false);

  const clearMessages = useCallback(() => {
    setFormError(null);
    setSuccessMsg(null);
  }, []);

  useEffect(() => {
    if (open) {
      setMode(initialMode ?? (initialInviteCode.trim() ? 'register' : 'login'));
      setAccountTab('profile');
      clearMessages();
      clearError();
    }
  }, [open, initialMode, initialInviteCode, clearError, clearMessages]);

  useEffect(() => {
    if (!open || isAuthenticated) return;
    const controller = new AbortController();
    setPolicyLoading(true);

    void authApi
      .getPolicy({ signal: controller.signal })
      .then((policy) => {
        if (controller.signal.aborted) return;
        const resolvedMode: RegistrationMode =
          policy.registrationMode === 'closed' ||
          policy.registrationMode === 'invite_only' ||
          policy.registrationMode === 'open'
            ? policy.registrationMode
            : policy.allowRegistration === false
              ? 'closed'
              : policy.inviteCodeRequired
                ? 'invite_only'
                : 'open';
        setRegistrationMode(resolvedMode);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // Safe degradation to open registration for older servers or transient probe failures
        setRegistrationMode('open');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setPolicyLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [open, isAuthenticated]);

  const activeError = formError || storeError;

  const handleLogout = useCallback(async () => {
    await logout();
    onClose();
  }, [logout, onClose]);

  const handleUploadAvatar = useCallback((file: File) => uploadApi.uploadImage(file, 'avatar'), []);

  const handleUpdatePassword = useCallback(
    async (payload: { currentPassword: string; newPassword: string }) => {
      await authApi.updatePassword(payload);
    },
    [],
  );

  const handleDeleteAccount = useCallback(
    async (currentPassword: string) => {
      await deleteAccount(currentPassword);
      toast.success(t('auth.delete.successToast'));
      onClose();
    },
    [deleteAccount, onClose, t],
  );

  const modalTitle = isAuthenticated
    ? t('auth.title.profile')
    : mode === 'register'
      ? t('auth.title.register')
      : t('auth.title.login');

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={modalTitle}
      className="w-[460px] max-w-[94vw] mac-window-content"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center shadow-sm">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[var(--mac-text-primary)]">{modalTitle}</h2>
            <p className="text-[11px] text-[var(--mac-text-secondary)]">
              {isAuthenticated ? t('auth.subtitle.authenticated') : t('auth.subtitle.guest')}
            </p>
          </div>
        </div>
        <MacCloseButton onClick={onClose} />
      </div>

      <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto mac-scrollbar">
        {activeError && (
          <div className="px-3.5 py-2.5 rounded-xl bg-red-500/12 border border-red-500/30 text-xs text-red-600 dark:text-red-300">
            {activeError}
          </div>
        )}
        {successMsg && (
          <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
            <Check className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {isAuthenticated && user ? (
          <div className="space-y-4">
            <div
              role="tablist"
              aria-label={t('auth.title.profile')}
              className="grid grid-cols-2 p-1 rounded-xl bg-black/8 dark:bg-white/10"
            >
              <button
                type="button"
                role="tab"
                aria-selected={accountTab === 'profile'}
                onClick={() => {
                  setAccountTab('profile');
                  clearMessages();
                }}
                className={`py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  accountTab === 'profile'
                    ? 'bg-white dark:bg-white/20 text-[var(--mac-text-primary)] shadow-sm'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                <UserIcon className="w-3.5 h-3.5" />
                <span>{t('auth.tab.profile')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={accountTab === 'sessions'}
                onClick={() => {
                  setAccountTab('sessions');
                  clearMessages();
                }}
                className={`py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  accountTab === 'sessions'
                    ? 'bg-white dark:bg-white/20 text-[var(--mac-text-primary)] shadow-sm'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                <Laptop className="w-3.5 h-3.5" />
                <span>{t('auth.tab.sessions')}</span>
              </button>
            </div>

            {accountTab === 'profile' ? (
              <ProfilePanel
                key={`${user.id}:${open ? 'open' : 'closed'}`}
                user={user}
                isLoading={isLoading}
                onUpdateProfile={updateProfile}
                onUploadAvatar={handleUploadAvatar}
                onUpdatePassword={handleUpdatePassword}
                onDeleteAccount={handleDeleteAccount}
                onLogout={handleLogout}
                onError={setFormError}
                onSuccess={setSuccessMsg}
                onClearMessages={clearMessages}
              />
            ) : (
              <AccountSessionsPanel
                onError={setFormError}
                onSuccess={setSuccessMsg}
                onClearMessages={clearMessages}
              />
            )}
          </div>
        ) : (
          <>
            {/* Segmented Mode Switcher */}
            <div className="grid grid-cols-2 p-1 rounded-xl bg-black/8 dark:bg-white/10">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setFormError(null);
                  clearError();
                }}
                className={`py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  mode === 'login'
                    ? 'bg-white dark:bg-white/20 text-[var(--mac-text-primary)] shadow-sm'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                {t('auth.mode.login')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setFormError(null);
                  clearError();
                }}
                className={`py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  mode === 'register'
                    ? 'bg-white dark:bg-white/20 text-[var(--mac-text-primary)] shadow-sm'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                {t('auth.mode.register')}
              </button>
            </div>

            {mode === 'login' ? (
              <LoginForm
                isLoading={isLoading}
                onLogin={login}
                onSuccess={onClose}
                onError={setFormError}
                onClearMessages={clearMessages}
              />
            ) : (
              <RegisterForm
                isLoading={isLoading}
                registrationMode={registrationMode}
                policyLoading={policyLoading}
                initialInviteCode={initialInviteCode}
                onRegister={register}
                onSuccess={onClose}
                onError={setFormError}
                onClearMessages={clearMessages}
              />
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
};
