import type React from 'react';
import { useState } from 'react';
import { validatePasswordChangeInput } from './authValidation';

export interface PasswordPanelProps {
  onUpdatePassword: (payload: { currentPassword: string; newPassword: string }) => Promise<unknown>;
  onSuccess: (message: string) => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

export const PasswordPanel: React.FC<PasswordPanelProps> = ({
  onUpdatePassword,
  onSuccess,
  onError,
  onClearMessages,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onClearMessages();
    const validationError = validatePasswordChangeInput(currentPassword, newPassword);
    if (validationError) {
      onError(validationError);
      return;
    }
    setPwdBusy(true);
    try {
      await onUpdatePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      onSuccess('登录密码已修改成功');
    } catch (err) {
      onError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setPwdBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="bg-mac p-4 space-y-3">
      <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
        修改密码
      </div>
      <input
        type="password"
        value={currentPassword}
        onChange={(e) => setCurrentPassword(e.target.value)}
        placeholder="当前密码"
        className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
      />
      <input
        type="password"
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        placeholder="新密码（至少 6 位）"
        className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
      />
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={pwdBusy}
          className="px-4 py-1.5 rounded-lg text-xs font-medium bg-slate-800 dark:bg-white/20 text-white hover:opacity-90 cursor-pointer disabled:opacity-50"
        >
          {pwdBusy ? '提交中...' : '确认修改密码'}
        </button>
      </div>
    </form>
  );
};
