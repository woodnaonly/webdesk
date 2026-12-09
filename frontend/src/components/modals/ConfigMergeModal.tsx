import type React from 'react';
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cloud,
  GitCompare,
  GitMerge,
  Laptop,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import { type ConfigMergeStrategy, useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopPage } from '@/types';
import { computeDesktopConfigDiff } from '@/utils/configDiff';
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
  const { t } = useI18n();
  const pendingMerge = useAuthStore((s) => s.pendingMerge);
  const resolveConfigMerge = useAuthStore((s) => s.resolveConfigMerge);
  const localPages = useDesktopStore((s) => s.pages);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);

  const [busyStrategy, setBusyStrategy] = useState<ConfigMergeStrategy | null>(null);
  const [showDiffDetails, setShowDiffDetails] = useState(true);

  const stats = useMemo(() => {
    if (!pendingMerge) return null;
    return {
      localCount: countLinks(localPages),
      localPageCount: localPages.length,
      remoteCount: countLinks(pendingMerge.remoteConfig.pages),
      remotePageCount: pendingMerge.remoteConfig.pages.length,
    };
  }, [pendingMerge, localPages]);

  const diffSummary = useMemo(() => {
    if (!pendingMerge) return null;
    return computeDesktopConfigDiff(getDesktopConfig(), pendingMerge.remoteConfig);
  }, [getDesktopConfig, pendingMerge]);

  if (!pendingMerge || !stats) return null;

  const isVersionConflict = pendingMerge.reason === 'version_conflict';
  const formattedTime = formatDateTime(pendingMerge.remoteUpdatedAt);

  const handleChoose = async (strategy: ConfigMergeStrategy) => {
    setBusyStrategy(strategy);
    try {
      await resolveConfigMerge(strategy);
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : t('merge.syncFailedFallback');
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
  }> = isVersionConflict
    ? [
        {
          strategy: 'mergeIcons',
          title: t('merge.conflict.mergeTitle'),
          desc: t('merge.conflict.mergeDesc'),
          recommended: true,
          icon: GitMerge,
          accent: 'text-[var(--p-c)] bg-[var(--p-c)]/12',
        },
        {
          strategy: 'useRemote',
          title: t('merge.conflict.useRemoteTitle'),
          desc: t('merge.conflict.useRemoteDesc', {
            version: pendingMerge.remoteVersion,
            pages: stats.remotePageCount,
            items: stats.remoteCount,
          }),
          icon: Cloud,
          accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12',
        },
        {
          strategy: 'useLocal',
          title: t('merge.conflict.useLocalTitle'),
          desc: t('merge.conflict.useLocalDesc', {
            version: pendingMerge.remoteVersion,
            pages: stats.localPageCount,
            items: stats.localCount,
          }),
          icon: Laptop,
          accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/12',
        },
      ]
    : [
        {
          strategy: 'mergeIcons',
          title: t('merge.guest.mergeTitle'),
          desc: t('merge.guest.mergeDesc'),
          recommended: true,
          icon: GitMerge,
          accent: 'text-[var(--p-c)] bg-[var(--p-c)]/12',
        },
        {
          strategy: 'useRemote',
          title: t('merge.guest.useRemoteTitle'),
          desc: t('merge.guest.useRemoteDesc', {
            pages: stats.remotePageCount,
            items: stats.remoteCount,
          }),
          icon: Cloud,
          accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12',
        },
        {
          strategy: 'useLocal',
          title: t('merge.guest.useLocalTitle'),
          desc: t('merge.guest.useLocalDesc', {
            pages: stats.localPageCount,
            items: stats.localCount,
          }),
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
      ariaLabel={t('merge.ariaLabel')}
      className="w-[540px] max-w-[94vw] mac-window-content"
    >
      <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-center gap-3">
        <div
          className={`w-9 h-9 rounded-xl text-white flex items-center justify-center shadow-sm shrink-0 ${
            isVersionConflict
              ? 'bg-gradient-to-br from-amber-500 to-orange-500'
              : 'bg-gradient-to-br from-[var(--p-c)] to-indigo-500'
          }`}
        >
          {isVersionConflict ? (
            <AlertTriangle className="w-5 h-5" />
          ) : (
            <Sparkles className="w-5 h-5" />
          )}
        </div>
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold text-[var(--mac-text-primary)]">
            {isVersionConflict ? t('merge.conflict.title') : t('merge.guest.title')}
          </h2>
          <p className="text-xs text-[var(--mac-text-secondary)]">
            {isVersionConflict
              ? t('merge.conflict.subtitle', {
                  version: pendingMerge.remoteVersion,
                  time: formattedTime,
                })
              : t('merge.guest.subtitle', { time: formattedTime })}
          </p>
        </div>
      </div>

      <div className="p-5 space-y-3 max-h-[75vh] overflow-y-auto mac-scrollbar">
        {isVersionConflict && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] font-medium text-amber-800 dark:text-amber-200">
            {t('merge.conflict.diffSummary', {
              localPages: stats.localPageCount,
              localItems: stats.localCount,
              remotePages: stats.remotePageCount,
              remoteItems: stats.remoteCount,
            })}
          </div>
        )}

        {diffSummary && (
          <div className="rounded-xl border border-[var(--mac-card-border)] bg-black/[0.03] dark:bg-white/[0.04] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowDiffDetails((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--mac-text-primary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <GitCompare className="w-3.5 h-3.5 text-[var(--p-c)]" />
                <span>
                  本地与云端差异对比（
                  {diffSummary.hasChanges
                    ? `${diffSummary.summaryLines.length} 项变化`
                    : '无明显变化'}
                  ）
                </span>
              </span>
              {showDiffDetails ? (
                <ChevronUp className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
              )}
            </button>
            {showDiffDetails && (
              <ul className="px-3 pb-2.5 space-y-1 text-[11px] text-[var(--mac-text-secondary)] border-t border-[var(--mac-divider)] pt-2">
                {diffSummary.summaryLines.map((line) => (
                  <li key={line} className="flex items-start gap-1.5 leading-snug">
                    <span className="mt-1 h-1.5 w-1.5 rounded-full bg-[var(--p-c)] shrink-0" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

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
                  ? 'border-[var(--p-c)] bg-[var(--p-c)]/6 hover:bg-[var(--p-c)]/10 shadow-sm'
                  : 'border-[var(--mac-card-border)] bg-mac hover:border-[var(--p-c)]/60'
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
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--p-c)] text-white">
                      {t('common.recommended')}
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
