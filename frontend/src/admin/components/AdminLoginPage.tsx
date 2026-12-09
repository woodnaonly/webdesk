import type React from 'react';
import { useId, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Check,
  Copy,
  Globe,
  Loader2,
  Lock,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Shield,
  ShieldAlert,
  Sun,
  User,
} from 'lucide-react';
import { validateLoginInput } from '@/components/modals/auth/authValidation';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useAdminI18n } from '../i18n/index.ts';
import { useAdminAuthStore } from '../store/useAdminAuthStore.ts';
import { useAdminThemeStore } from '../store/useAdminThemeStore.ts';

export const AdminLoginPage: React.FC = () => {
  const { t, locale, setLocale } = useAdminI18n();
  const status = useAdminAuthStore((s) => s.status);
  const user = useAdminAuthStore((s) => s.user);
  const storeError = useAdminAuthStore((s) => s.error);
  const isSubmitting = useAdminAuthStore((s) => s.isSubmitting);
  const login = useAdminAuthStore((s) => s.login);
  const logout = useAdminAuthStore((s) => s.logout);
  const checkAuth = useAdminAuthStore((s) => s.checkAuth);
  const clearError = useAdminAuthStore((s) => s.clearError);

  const theme = useAdminThemeStore((s) => s.theme);
  const cycleTheme = useAdminThemeStore((s) => s.cycleTheme);

  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const { copied, copy } = useCopyToClipboard();

  const accountInputId = useId();
  const passwordInputId = useId();

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const grantCommand = `webdesk-backend --grant-admin ${user?.username || '<username>'}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();
    const validationErr = validateLoginInput(account, password);
    if (validationErr) {
      setLocalError(validationErr);
      return;
    }
    const ok = await login({ account: account.trim(), password });
    if (ok) {
      setPassword('');
    }
  };

  return (
    <div className="min-h-screen w-full admin-surface-bg flex flex-col">
      {/* Compact Top Utility Strip */}
      <header className="px-4 sm:px-6 h-14 flex items-center justify-between border-b border-[var(--mac-divider)]">
        <a
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{t('app.backToDesktop')}</span>
        </a>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}
            aria-label={t('app.locale.switchAria')}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
            <span>{locale === 'zh-CN' ? 'EN' : '中文'}</span>
          </button>
          <button
            type="button"
            onClick={cycleTheme}
            aria-label={t('app.theme.switchAria')}
            title={t(`app.theme.${theme}`)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
          >
            <ThemeIcon className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
            <span className="hidden sm:inline">{t(`app.theme.${theme}`)}</span>
          </button>
        </div>
      </header>

      {/* Main Centered Stage */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6 overflow-y-auto mac-scrollbar">
        {status === 'loading' ? (
          <div className="admin-card w-[400px] max-w-full p-8 text-center space-y-3 shadow-lg">
            <Loader2 className="w-7 h-7 animate-spin text-[var(--p-c)] mx-auto" />
            <div className="text-xs font-medium text-[var(--mac-text-secondary)]">
              {t('auth.checkingSession')}
            </div>
          </div>
        ) : status === 'forbidden' ? (
          <div className="admin-card w-[480px] max-w-full p-6 space-y-4 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h1 className="text-base font-bold text-[var(--mac-text-primary)]">
                  {t('auth.forbiddenTitle')}
                </h1>
                <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                  {t('auth.forbiddenDesc')}
                </p>
                {user?.username && (
                  <p className="text-xs font-medium text-[var(--mac-text-primary)] pt-0.5">
                    {t('auth.forbiddenCurrentAccount', { username: user.username })}
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3.5 space-y-2.5 text-xs">
              <div className="font-semibold text-[var(--mac-text-primary)]">
                {t('auth.forbiddenGuideTitle')}
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--mac-text-secondary)]">
                {t('auth.forbiddenGuideEnv')}
              </p>
              <div className="space-y-1.5">
                <p className="text-[11px] text-[var(--mac-text-secondary)]">
                  {t('auth.forbiddenGuideCli')}
                </p>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--mac-card-border)] bg-black/5 dark:bg-black/30 px-3 py-2">
                  <code className="font-mono text-[11px] text-[var(--mac-text-primary)] break-all">
                    {grantCommand}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copy(grantCommand)}
                    aria-label={t('app.copy')}
                    className="p-1 rounded text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => void checkAuth()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-2 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t('auth.forbiddenRecheck')}</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] hover:brightness-95 px-3.5 py-2 text-xs font-semibold text-white transition-all cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('auth.forbiddenSwitchAccount')}</span>
              </button>
            </div>
          </div>
        ) : status === 'disabled' ? (
          <div className="admin-card w-[440px] max-w-full p-6 space-y-4 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0">
                <Ban className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h1 className="text-base font-bold text-[var(--mac-text-primary)]">
                  {t('auth.disabledTitle')}
                </h1>
                <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                  {storeError || t('auth.disabledDesc')}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <a
                href="/"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-2 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors"
              >
                {t('app.backToDesktop')}
              </a>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] hover:brightness-95 px-3.5 py-2 text-xs font-semibold text-white transition-all cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('auth.forbiddenSwitchAccount')}</span>
              </button>
            </div>
          </div>
        ) : status === 'error' ? (
          <div className="admin-card w-[440px] max-w-full p-6 space-y-4 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h1 className="text-base font-bold text-[var(--mac-text-primary)]">
                  {t('auth.networkErrorTitle')}
                </h1>
                <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                  {storeError || t('auth.networkErrorDesc')}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void checkAuth()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] hover:brightness-95 px-4 py-2 text-xs font-semibold text-white transition-all cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t('app.retrying')}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="admin-card w-[400px] max-w-full p-6 sm:p-7 space-y-5 shadow-lg">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center mx-auto shadow-md">
                <Shield className="w-6 h-6" />
              </div>
              <h1 className="text-lg font-bold tracking-tight text-[var(--mac-text-primary)]">
                {t('auth.loginTitle')}
              </h1>
              <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                {t('auth.loginSubtitle')}
              </p>
            </div>

            {(localError || storeError) && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                {localError || storeError}
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor={accountInputId}
                  className="block text-xs font-medium text-[var(--mac-text-primary)]"
                >
                  {t('auth.accountLabel')}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={accountInputId}
                    type="text"
                    autoComplete="username"
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder={t('auth.accountPlaceholder')}
                    className="admin-input w-full rounded-xl pl-9 pr-3 py-2.5 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={passwordInputId}
                  className="block text-xs font-medium text-[var(--mac-text-primary)]"
                >
                  {t('auth.passwordLabel')}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={passwordInputId}
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('auth.passwordPlaceholder')}
                    className="admin-input w-full rounded-xl pl-9 pr-3 py-2.5 text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isSubmitting ? t('auth.submitting') : t('auth.submit')}</span>
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
};
