import { BookmarkPlus, Check, Layers, Loader2, Play, Trash2, X } from 'lucide-react';
import type React from 'react';
import { useId, useState } from 'react';
import type { ExtensionProfile } from '@/types';

export interface ApplyingProfileProgress {
  id: string;
  name: string;
  done: number;
  total: number;
}

export interface ExtensionProfilesBarProps {
  profiles: ExtensionProfile[];
  maxProfiles?: number;
  applyingProfile: ApplyingProfileProgress | null;
  disabled?: boolean;
  onSaveCurrent: (name: string) => void;
  onApplyProfile: (profile: ExtensionProfile) => void;
  onDeleteProfile: (profileId: string) => void;
}

export const ExtensionProfilesBar: React.FC<ExtensionProfilesBarProps> = ({
  profiles,
  maxProfiles = 20,
  applyingProfile,
  disabled = false,
  onSaveCurrent,
  onApplyProfile,
  onDeleteProfile,
}) => {
  const nameInputId = useId();
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState('');

  const isBusy = disabled || applyingProfile !== null;

  const handleConfirmSave = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim();
    if (!clean) return;
    onSaveCurrent(clean);
    setDraftName('');
    setCreating(false);
  };

  return (
    <div className="px-5 py-2.5 border-b border-[var(--mac-divider)] bg-black/[0.02] dark:bg-white/[0.03] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-3.5 h-3.5 text-[var(--p-c)] shrink-0" />
          <span className="text-xs font-semibold text-[var(--mac-text-primary)]">场景预设</span>
          <span className="text-[11px] text-[var(--mac-text-secondary)]">
            ({profiles.length}/{maxProfiles})
          </span>
        </div>

        {!creating && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setDraftName('');
              setCreating(true);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--p-c)]/12 hover:bg-[var(--p-c)]/20 text-[var(--p-c)] border border-[var(--p-c)]/25 transition-colors cursor-pointer disabled:opacity-50"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            保存当前为预设
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={handleConfirmSave} className="flex items-center gap-2">
          <label htmlFor={nameInputId} className="sr-only">
            场景预设名称
          </label>
          <input
            id={nameInputId}
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="输入预设名称（如：开发模式、专注模式）"
            maxLength={32}
            className="flex-1 min-w-[160px] px-2.5 py-1 rounded-lg text-xs bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
          <button
            type="submit"
            disabled={!draftName.trim() || isBusy}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white cursor-pointer disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            保存预设
          </button>
          <button
            type="button"
            onClick={() => {
              setCreating(false);
              setDraftName('');
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] bg-black/5 dark:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            取消
          </button>
        </form>
      )}

      {applyingProfile && (
        <div
          role="status"
          className="px-2.5 py-1.5 rounded-lg bg-[var(--p-c)]/12 border border-[var(--p-c)]/25 text-[11px] text-[var(--mac-text-primary)] flex items-center gap-2"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--p-c)] shrink-0" />
          <span>
            正在切换场景「{applyingProfile.name}」({applyingProfile.done}/{applyingProfile.total}
            )...
          </span>
        </div>
      )}

      {profiles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {profiles.map((profile) => {
            const isApplyingThis = applyingProfile?.id === profile.id;
            return (
              <div
                key={profile.id}
                className="inline-flex items-center rounded-lg bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] overflow-hidden shadow-2xs"
              >
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onApplyProfile(profile)}
                  title={`点击切换到「${profile.name}」（启用 ${profile.enabledIds.length} 个 / 禁用 ${profile.disabledIds.length} 个）`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[var(--mac-text-primary)] hover:bg-[var(--p-c)]/12 hover:text-[var(--p-c)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isApplyingThis ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Play className="w-2.5 h-2.5 fill-current opacity-70" />
                  )}
                  <span className="max-w-[140px] truncate">{profile.name}</span>
                  <span className="text-[10px] text-[var(--mac-text-secondary)]">
                    {profile.enabledIds.length}开/{profile.disabledIds.length}关
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onDeleteProfile(profile.id)}
                  aria-label={`删除预设 ${profile.name}`}
                  title={`删除预设「${profile.name}」`}
                  className="px-1.5 py-1 border-l border-[var(--mac-divider)] text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        !creating && (
          <p className="text-[11px] text-[var(--mac-text-secondary)]">
            可将当前扩展启停状态保存为「开发模式」「专注模式」等预设，随时一键批量切换。
          </p>
        )
      )}
    </div>
  );
};
