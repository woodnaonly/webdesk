import React, { useEffect, useRef, useState } from 'react';
import {
  User,
  Lock,
  Mail,
  Sparkles,
  LogOut,
  Check,
  Loader2,
  Camera,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { authApi, uploadApi } from '@/api/endpoints';
import { useAuthStore } from '@/store/useAuthStore';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, ModalShell, formatDateTime } from './ModalShell';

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
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const clearError = useAuthStore((s) => s.clearError);

  const [mode, setMode] = useState<'login' | 'register'>('login');

  // Login fields
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');

  // Register fields
  const [regUsername, setRegUsername] = useState('');
  const [regNickname, setRegNickname] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');

  // Profile edit fields
  const [editNickname, setEditNickname] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Password change fields
  const [showPwdPanel, setShowPwdPanel] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFormError(null);
      setSuccessMsg(null);
      clearError();
      if (user) {
        setEditNickname(user.nickname || '');
        setEditEmail(user.email || '');
      }
    }
  }, [open, user, clearError]);

  const activeError = formError || storeError;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);
    if (!account.trim()) {
      setFormError('请输入用户名或邮箱');
      return;
    }
    if (!password) {
      setFormError('请输入登录密码');
      return;
    }
    try {
      await login({ account: account.trim(), password });
      setPassword('');
      onClose();
    } catch {
      // storeError is already set
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);

    const uname = regUsername.trim();
    if (uname.length < 3 || uname.length > 32) {
      setFormError('用户名长度需在 3 到 32 个字符之间');
      return;
    }
    if (!/^[a-zA-Z0-9_\-.]+$/.test(uname)) {
      setFormError('用户名仅支持字母、数字、下划线、点或连字符');
      return;
    }
    if (regEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim())) {
      setFormError('请输入有效的电子邮箱地址');
      return;
    }
    if (regPassword.length < 6) {
      setFormError('密码长度至少为 6 位');
      return;
    }
    if (regPassword !== regConfirm) {
      setFormError('两次输入的密码不一致');
      return;
    }

    try {
      await register({
        username: uname,
        email: regEmail.trim() || null,
        password: regPassword,
        nickname: regNickname.trim() || uname,
      });
      setRegPassword('');
      setRegConfirm('');
      onClose();
    } catch {
      // storeError is set
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);
    const trimmedEmail = editEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('请输入有效的邮箱格式');
      return;
    }
    try {
      await updateProfile({
        nickname: editNickname.trim() || user?.username,
        email: trimmedEmail || null,
      });
      setSuccessMsg('个人资料已更新');
    } catch {
      // storeError shown
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    setFormError(null);
    setSuccessMsg(null);
    try {
      const uploaded = await uploadApi.uploadImage(file, 'avatar');
      await updateProfile({ avatar: uploaded.url });
      setSuccessMsg('头像已更新');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '头像上传失败');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);
    if (!currentPassword || newPassword.length < 6) {
      setFormError('请输入当前密码，且新密码长度不少于 6 位');
      return;
    }
    setPwdBusy(true);
    try {
      await authApi.updatePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setShowPwdPanel(false);
      setSuccessMsg('登录密码已修改成功');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setPwdBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    onClose();
  };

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
          <div className="space-y-4">
            {/* User Header Card */}
            <div className="bg-mac p-4 flex items-center gap-3.5">
              <div className="relative group shrink-0">
                {user.avatar && sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) ? (
                  <img
                    src={sanitizeHttpUrl(resolveAssetUrl(user.avatar), true)}
                    alt={user.nickname}
                    className="w-14 h-14 rounded-full object-cover border-2 border-white/60 shadow"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-full bg-gradient-to-br from-[#1890ff] to-indigo-500 text-white flex items-center justify-center text-lg font-bold shadow">
                    {(user.nickname || user.username).slice(0, 1).toUpperCase()}
                  </div>
                )}
                <button
                  type="button"
                  disabled={uploadingAvatar}
                  onClick={() => avatarInputRef.current?.click()}
                  title="更换头像"
                  className="absolute inset-0 rounded-full bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white cursor-pointer"
                >
                  {uploadingAvatar ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                </button>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleAvatarUpload(e)}
                  className="hidden"
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-[var(--mac-text-primary)] truncate">
                  {user.nickname || user.username}
                </div>
                <div className="text-xs text-[var(--mac-text-secondary)] truncate">
                  @{user.username}
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  注册于 {formatDateTime(user.createdAt)}
                </div>
              </div>
            </div>

            {/* Profile Edit Form */}
            <form onSubmit={(e) => void handleSaveProfile(e)} className="bg-mac p-4 space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">昵称</label>
                <input
                  type="text"
                  value={editNickname}
                  onChange={(e) => setEditNickname(e.target.value)}
                  placeholder="输入展示昵称"
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  电子邮箱
                </label>
                <input
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  placeholder="可选，用于登录与账号找回"
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setShowPwdPanel((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-[#1890ff] hover:underline cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {showPwdPanel ? '收起修改密码' : '修改登录密码'}
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="px-4 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isLoading ? '保存中...' : '保存资料'}
                </button>
              </div>
            </form>

            {showPwdPanel && (
              <form onSubmit={(e) => void handleChangePassword(e)} className="bg-mac p-4 space-y-3">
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
            )}

            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full py-2.5 rounded-xl text-xs font-medium border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300 hover:bg-red-500/18 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              退出当前账号
            </button>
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
              <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-3.5">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    用户名或邮箱
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      autoComplete="username"
                      value={account}
                      onChange={(e) => setAccount(e.target.value)}
                      placeholder="请输入用户名或注册邮箱"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    登录密码
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="请输入密码"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isLoading ? '正在登录...' : '立即登录'}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handleRegisterSubmit(e)} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      用户名 *
                    </label>
                    <input
                      type="text"
                      autoComplete="username"
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      placeholder="3~32 位字母/数字"
                      className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      昵称
                    </label>
                    <input
                      type="text"
                      value={regNickname}
                      onChange={(e) => setRegNickname(e.target.value)}
                      placeholder="可选，默认同用户名"
                      className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    电子邮箱（可选）
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      autoComplete="email"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="name@example.com"
                      className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      设置密码 *
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="至少 6 位"
                      className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      确认密码 *
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={regConfirm}
                      onChange={(e) => setRegConfirm(e.target.value)}
                      placeholder="再次输入密码"
                      className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isLoading ? '正在创建账号...' : '注册并开启云同步'}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
};
