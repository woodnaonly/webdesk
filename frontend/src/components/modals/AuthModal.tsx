import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import { authApi, uploadApi } from '@/api/endpoints';
import { useAuthStore } from '@/store/useAuthStore';
import { toast } from '@/utils/toastBus';
import { LoginForm } from './auth/LoginForm';
import { ProfilePanel } from './auth/ProfilePanel';
import { RegisterForm } from './auth/RegisterForm';
import { MacCloseButton, ModalShell } from './ModalShell';

export interface AuthModalProps {
  open: boolean;
  onClose: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ open, onClose }) => {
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

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const clearMessages = useCallback(() => {
    setFormError(null);
    setSuccessMsg(null);
  }, []);

  useEffect(() => {
    if (open) {
      clearMessages();
      clearError();
    }
  }, [open, clearError, clearMessages]);

  const activeError = formError || storeError;

  const handleLogout = useCallback(async () => {
    await logout();
    onClose();
  }, [logout, onClose]);

  const handleUploadAvatar = useCallback(
    (file: File) => uploadApi.uploadImage(file, 'avatar'),
    [],
  );

  const handleUpdatePassword = useCallback(
    async (payload: { currentPassword: string; newPassword: string }) => {
      await authApi.updatePassword(payload);
    },
    [],
  );

  const handleDeleteAccount = useCallback(
    async (currentPassword: string) => {
      await deleteAccount(currentPassword);
      toast.success('账号及云端数据已永久注销');
      onClose();
    },
    [deleteAccount, onClose],
  );

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={isAuthenticated ? '个人中心' : '登录 / 注册'}
      className="w-[440px] max-w-[94vw] mac-window-content"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#1890ff] to-indigo-500 text-white flex items-center justify-center shadow-sm">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[var(--mac-text-primary)]">
              {isAuthenticated ? '账号与云同步中心' : 'WebDesk 云账号'}
            </h2>
            <p className="text-[11px] text-[var(--mac-text-secondary)]">
              {isAuthenticated
                ? '多端桌面配置、壁纸与小组件实时加密同步'
                : '登录即可跨设备同步您的云桌面与历史快照'}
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
                账号登录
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
                注册新账号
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
