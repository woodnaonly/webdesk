import type React from 'react';
import { useMemo, useState } from 'react';
import { Cloud, Laptop, GitMerge, Loader2, Sparkles } from 'lucide-react';
import { type ConfigMergeStrategy, useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopPage } from '@/types';
import { toast } from '@/utils/toastBus';
import { ModalShell, formatDateTime } from './ModalShell';

function countLinks(pages: DesktopPage[]): number {
  let count = 0;
  for (const p of pages) {
    for (const item of p.items) {
      if (item.type === 'folder' && item.children) {
        count += item.children.length;
      } else {
        count += 1;
      }
    }
  }
  return count;
}

export const ConfigMergeModal: React.FC = () => {
  const pendingMerge = useAuthStore((s) => s.pendingMerge);
  const resolveConfigMerge = useAuthStore((s) => s.resolveConfigMerge);
  const localPages = useDesktopStore((s) => s.pages);

  const [busyStrategy, setBusyStrategy] = useState<ConfigMergeStrategy | null>(null);

  const stats = useMemo(() => {
    if (!pendingMerge) return null;
    return {
      localCount: countLinks(localPages),
      localPageCount: localPages.length,
      remoteCount: countLinks(pendingMerge.remoteConfig.pages),
      remotePageCount: pendingMerge.remoteConfig.pages.length,
    };
  }, [pendingMerge, localPages]);

  if (!pendingMerge || !stats) return null;

  const handleChoose = async (strategy: ConfigMergeStrategy) => {
    setBusyStrategy(strategy);
    try {
      await resolveConfigMerge(strategy);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : '同步云端配置失败，请检查网络后点击重试';
      toast.error(message);
    } finally {
      setBusyStrategy(null);
    }
  };

  const options: Array<{
    strategy: ConfigMergeStrategy;
    title: string;
    desc: string;
    recommended?: boolean;
    icon: React.ComponentType<{ className?: string }>;
    accent: string;
  }> = [
    {
      strategy: 'mergeIcons',
      title: '合并图标保留两份',
      desc: '以云端外观设置为基准，并将您刚才在访客模式下新增的本地图标自动合并追加进来，不丢任何收藏。',
      recommended: true,
      icon: GitMerge,
      accent: 'text-[#1890ff] bg-[#1890ff]/12',
    },
    {
      strategy: 'useRemote',
      title: '使用云端配置',
      desc: `放弃当前浏览器未同步的访客改动，直接恢复云端桌面（${stats.remotePageCount} 页 / ${stats.remoteCount} 项）。`,
      icon: Cloud,
      accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12',
    },
    {
      strategy: 'useLocal',
      title: '使用本地配置覆盖云端',
      desc: `将当前本地桌面（${stats.localPageCount} 页 / ${stats.localCount} 项）立即推送并覆盖云端配置。`,
      icon: Laptop,
      accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/12',
    },
  ];

  return (
    <ModalShell
      open={Boolean(pendingMerge)}
      onClose={() => undefined}
      closeOnBackdrop={false}
      closeOnEscape={false}
      zIndexClass="z-[60]"
      ariaLabel="检测到本地与云端配置冲突"
      className="w-[540px] max-w-[94vw] mac-window-content"
    >
      <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#1890ff] to-indigo-500 text-white flex items-center justify-center shadow-sm shrink-0">
          <Sparkles className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-[15px] font-bold text-[var(--mac-text-primary)]">
            同步您的云端桌面配置
          </h2>
          <p className="text-xs text-[var(--mac-text-secondary)]">
            检测到本地访客配置与云端快照（更新于 {formatDateTime(pendingMerge.remoteUpdatedAt)}
            ）均存在自定义修改
          </p>
        </div>
      </div>

      <div className="p-5 space-y-3">
        {options.map((opt) => {
          const Icon = opt.icon;
          const isBusy = busyStrategy === opt.strategy;
          return (
            <button
              key={opt.strategy}
              type="button"
              disabled={busyStrategy !== null}
              onClick={() => void handleChoose(opt.strategy)}
              className={`w-full text-left p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3.5 disabled:opacity-60 ${
                opt.recommended
                  ? 'border-[#1890ff] bg-[#1890ff]/6 hover:bg-[#1890ff]/10 shadow-sm'
                  : 'border-[var(--mac-card-border)] bg-mac hover:border-[#1890ff]/60'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${opt.accent}`}
              >
                {isBusy ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Icon className="w-5 h-5" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                    {opt.title}
                  </span>
                  {opt.recommended && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#1890ff] text-white">
                      推荐
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                  {opt.desc}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </ModalShell>
  );
};
