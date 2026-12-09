import type React from 'react';
import { useId, useRef, useState } from 'react';
import { Camera, KeyRound, Loader2, LogOut, ShieldCheck } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { UserProfile } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { formatDateTime } from '../ModalShell';
import { validateProfileInput } from './authValidation';
import { PasswordPanel } from './PasswordPanel';

export interface ProfilePanelProps {
  user: UserProfile;
  isLoading: boolean;
  onUpdateProfile: (payload: {
    nickname?: string;
    email?: string | null;
    avatar?: string;
  }) => Promise<unknown>;
  onUploadAvatar: (file: File) => Promise<{ url: string }>;
  onUpdatePassword: (payload: { currentPassword: string; newPassword: string }) => Promise<unknown>;
  onDeleteAccount?: (currentPassword: string) => Promise<unknown>;
  onLogout: () => Promise<unknown>;
  onError: (msg: string | null) => void;
  onSuccess: (msg: string | null) => void;
  onClearMessages: () => void;
  defaultShowPasswordPanel?: boolean;
}

export const ProfilePanel: React.FC<ProfilePanelProps> = ({
  user,
  isLoading,
  onUpdateProfile,
  onUploadAvatar,
  onUpdatePassword,
  onDeleteAccount,
  onLogout,
  onError,
  onSuccess,
  onClearMessages,
  defaultShowPasswordPanel = false,
}) => {
  const { t } = useI18n();
  const [editNickname, setEditNickname] = useState(user.nickname || '');
  const [editEmail, setEditEmail] = useState(user.email || '');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [showPwdPanel, setShowPwdPanel] = useState(defaultShowPasswordPanel);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const nicknameInputId = useId();
  const emailInputId = useId();

  const safeAvatarUrl = user.avatar ? sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) : '';

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    onClearMessages();
    const validationError = validateProfileInput(editEmail);
    if (validationError) {
      onError(validationError);
      return;
    }
    const trimmedEmail = editEmail.trim();
    try {
      await onUpdateProfile({
        nickname: editNickname.trim() || user.username,
        email: trimmedEmail || null,
      });
      onSuccess(t('auth.profile.updatedSuccess'));
    } catch {
      // storeError is already set by auth store
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    onClearMessages();
    try {
      const uploaded = await onUploadAvatar(file);
      await onUpdateProfile({ avatar: uploaded.url });
      onSuccess(t('auth.profile.avatarUpdated'));
    } catch (err) {
      onError(err instanceof Error ? err.message : t('auth.profile.avatarFailed'));
    } finally {
      setUploadingAvatar(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* User Header Card */}
      <div className="bg-mac p-4 flex items-center gap-3.5">
        <div className="relative group shrink-0">
          {safeAvatarUrl ? (
            <img
              src={safeAvatarUrl}
              alt={user.nickname}
              className="w-14 h-14 rounded-full object-cover border-2 border-white/60 shadow"
            />
          ) : (
            <div className="w-14 h-14 rounded-full bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center text-lg font-bold shadow">
              {(user.nickname || user.username).slice(0, 1).toUpperCase()}
            </div>
          )}
          <button
            type="button"
            disabled={uploadingAvatar}
            onClick={() => avatarInputRef.current?.click()}
            title={t('auth.profile.changeAvatar')}
            aria-label={t('auth.profile.changeAvatar')}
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
          <div className="text-xs text-[var(--mac-text-secondary)] truncate">@{user.username}</div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            {t('auth.profile.registeredAt', { time: formatDateTime(user.createdAt) })}
          </div>
        </div>
      </div>

      {/* Profile Edit Form */}
      <form onSubmit={(e) => void handleSaveProfile(e)} className="bg-mac p-4 space-y-3">
        <div className="space-y-1">
          <label
            htmlFor={nicknameInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.profile.nicknameLabel')}
          </label>
          <input
            id={nicknameInputId}
            type="text"
            value={editNickname}
            onChange={(e) => setEditNickname(e.target.value)}
            placeholder={t('auth.profile.nicknamePlaceholder')}
            className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor={emailInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {t('auth.profile.emailLabel')}
          </label>
          <input
            id={emailInputId}
            type="email"
            value={editEmail}
            onChange={(e) => setEditEmail(e.target.value)}
            placeholder={t('auth.profile.emailPlaceholder')}
            className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </div>
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => setShowPwdPanel((v) => !v)}
            className="inline-flex items-center gap-1 text-xs text-[var(--p-c)] hover:underline cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {showPwdPanel
              ? t('auth.profile.hidePasswordPanel')
              : t('auth.profile.showPasswordPanel')}
          </button>
          <button
            type="submit"
            disabled={isLoading}
            className="px-4 py-1.5 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-all cursor-pointer disabled:opacity-60"
          >
            {isLoading ? t('common.saving') : t('auth.profile.saveBtn')}
          </button>
        </div>
      </form>

      {showPwdPanel && (
        <PasswordPanel
          onUpdatePassword={onUpdatePassword}
          onDeleteAccount={onDeleteAccount}
          onSuccess={(msg) => {
            setShowPwdPanel(false);
            onSuccess(msg);
          }}
          onError={onError}
          onClearMessages={onClearMessages}
        />
      )}

      <button
        type="button"
        onClick={() => void onLogout()}
        className="w-full py-2.5 rounded-xl text-xs font-medium border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300 hover:bg-red-500/18 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
      >
        <LogOut className="w-3.5 h-3.5" />
        {t('auth.logoutBtn')}
      </button>
    </div>
  );
};
