import type React from 'react';
import { useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { validatePasswordChangeInput } from './authValidation';

export interface PasswordPanelProps {
  onUpdatePassword: (payload: { currentPassword: string; newPassword: string }) => Promise<unknown>;
  onDeleteAccount?: (currentPassword: string) => Promise<unknown>;
  onSuccess: (message: string) => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

export const PasswordPanel: React.FC<PasswordPanelProps> = ({
  onUpdatePassword,
  onDeleteAccount,
  onSuccess,
  onError,
  onClearMessages,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);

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

  const handleDeleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onDeleteAccount || deleteBusy) return;
    onClearMessages();
    if (!deletePassword.trim()) {
      onError('请输入当前登录密码以确认注销账号');
      return;
    }
    setDeleteBusy(true);
    try {
      await onDeleteAccount(deletePassword);
      setDeletePassword('');
      setShowDeleteConfirm(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : '注销账号失败');
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="space-y-3">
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

      {onDeleteAccount && (
        <div className="bg-mac p-4 space-y-2.5 border border-red-500/25">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>危险操作：永久注销账号</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowDeleteConfirm((v) => !v);
                setDeletePassword('');
                onClearMessages();
              }}
              className="text-[11px] text-red-600 dark:text-red-300 hover:underline cursor-pointer"
            >
              {showDeleteConfirm ? '取消' : '展开注销'}
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--mac-text-secondary)]">
            注销后将永久删除云端配置、历史备份快照、上传壁纸与 AI 加密凭据，且不可恢复。
          </p>
          {showDeleteConfirm && (
            <form onSubmit={(e) => void handleDeleteSubmit(e)} className="space-y-2.5 pt-1">
              <input
                type="password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="输入当前登录密码以确认永久注销"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-red-500/35 text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/45"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={deleteBusy || !deletePassword.trim()}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-700 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deleteBusy ? '正在注销...' : '确认永久注销账号'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
