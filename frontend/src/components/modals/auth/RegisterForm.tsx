import type React from 'react';
import { useId, useState } from 'react';
import { Loader2, Mail } from 'lucide-react';
import { validateRegisterInput } from './authValidation';

export interface RegisterFormProps {
  isLoading: boolean;
  onRegister: (payload: {
    username: string;
    email: string | null;
    password: string;
    nickname: string;
  }) => Promise<unknown>;
  onSuccess: () => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

export const RegisterForm: React.FC<RegisterFormProps> = ({
  isLoading,
  onRegister,
  onSuccess,
  onError,
  onClearMessages,
}) => {
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const usernameInputId = useId();
  const nicknameInputId = useId();
  const emailInputId = useId();
  const passwordInputId = useId();
  const confirmPasswordInputId = useId();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onClearMessages();

    const validationError = validateRegisterInput({
      username,
      email,
      password,
      confirmPassword,
    });
    if (validationError) {
      onError(validationError);
      return;
    }

    const uname = username.trim();
    try {
      await onRegister({
        username: uname,
        email: email.trim() || null,
        password,
        nickname: nickname.trim() || uname,
      });
      setPassword('');
      setConfirmPassword('');
      onSuccess();
    } catch {
      // storeError is already set by auth store
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor={usernameInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            用户名 *
          </label>
          <input
            id={usernameInputId}
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="3~32 位字母/数字"
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor={nicknameInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            昵称
          </label>
          <input
            id={nicknameInputId}
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="可选，默认同用户名"
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={emailInputId}
          className="text-xs font-medium text-[var(--mac-text-primary)]"
        >
          电子邮箱（可选）
        </label>
        <div className="relative">
          <Mail className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id={emailInputId}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor={passwordInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            设置密码 *
          </label>
          <input
            id={passwordInputId}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 6 位"
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor={confirmPasswordInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            确认密码 *
          </label>
          <input
            id={confirmPasswordInputId}
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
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
  );
};
