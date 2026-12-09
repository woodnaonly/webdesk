import type React from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cloud,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { UploadListResponse, UploadPurpose, UploadedAssetItem, WallpaperType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  }
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

function formatUploadPurposeLabel(purpose: UploadPurpose): string {
  switch (purpose) {
    case 'wallpaper':
      return '壁纸';
    case 'icon':
      return '图标';
    case 'avatar':
      return '头像';
    default:
      return '素材';
  }
}

function formatUploadDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface CloudAssetsQuotaCardProps {
  cloudQuota: UploadListResponse;
  quotaLoading: boolean;
  quotaExpanded: boolean;
  deletingId: string | null;
  currentWallpaperValue: string;
  onRefresh: () => void;
  onToggleExpand: () => void;
  onApplyWallpaper: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onDeleteAsset: (asset: UploadedAssetItem) => void;
}

export const CloudAssetsQuotaCard: React.FC<CloudAssetsQuotaCardProps> = ({
  cloudQuota,
  quotaLoading,
  quotaExpanded,
  deletingId,
  currentWallpaperValue,
  onRefresh,
  onToggleExpand,
  onApplyWallpaper,
  onDeleteAsset,
}) => {
  const ratio =
    cloudQuota.quotaBytes > 0
      ? Math.min(100, Math.max(0, (cloudQuota.usedBytes / cloudQuota.quotaBytes) * 100))
      : 0;
  const barColor = ratio >= 90 ? 'bg-rose-500' : ratio >= 75 ? 'bg-amber-500' : 'bg-[var(--p-c)]';

  return (
    <div className="bg-mac p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cloud className="w-4 h-4 text-[var(--p-c)]" />
          <span className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
            云端上传空间管理
          </span>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--p-c)]/12 text-[var(--p-c)]">
            {cloudQuota.items.length} 个素材
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium tabular-nums text-[var(--mac-text-secondary)]">
            {formatStorageSize(cloudQuota.usedBytes)} / {formatStorageSize(cloudQuota.quotaBytes)}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={quotaLoading}
            title="刷新云端配额"
            aria-label="刷新云端配额"
            className="p-1.5 rounded-lg bg-white/70 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${quotaLoading ? 'animate-spin text-[var(--p-c)]' : ''}`}
            />
          </button>
          <button
            type="button"
            onClick={onToggleExpand}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition cursor-pointer"
          >
            <span>{quotaExpanded ? '收起列表' : '管理素材'}</span>
            {quotaExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="space-y-1">
        <div className="h-2 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/12">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${ratio > 0 ? Math.max(1.5, ratio) : 0}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
          <span>
            已使用 {ratio.toFixed(1)}%
            {ratio >= 90 ? ' · 空间即将耗尽，可展开删除不常用历史素材' : ''}
          </span>
          <span>
            剩余可用 {formatStorageSize(Math.max(0, cloudQuota.quotaBytes - cloudQuota.usedBytes))}
          </span>
        </div>
      </div>

      {quotaExpanded && (
        <div className="pt-2 border-t border-[var(--mac-card-border)]">
          {cloudQuota.items.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--mac-text-secondary)]">
              当前账号暂无已上传的云端图片素材
            </div>
          ) : (
            <div className="max-h-[260px] overflow-y-auto mac-scrollbar space-y-2 pr-1">
              {cloudQuota.items.map((asset) => {
                const resolvedUrl = resolveAssetUrl(asset.url);
                const safeSrc = sanitizeHttpUrl(resolvedUrl, true);
                const isCurrentWp =
                  currentWallpaperValue === asset.url || currentWallpaperValue === resolvedUrl;
                const displayTitle = asset.originalName || asset.filename || '上传图片';
                const isDeleting = deletingId === asset.id;

                return (
                  <div
                    key={asset.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--mac-card-border)] bg-white/55 dark:bg-white/6 p-2 transition hover:border-[var(--p-c)]/50"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="relative h-11 w-16 shrink-0 overflow-hidden rounded-lg bg-slate-800/80 border border-black/10 dark:border-white/10">
                        {safeSrc ? (
                          <img
                            src={safeSrc}
                            alt={displayTitle}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-white/50">
                            <ImageIcon className="h-4 w-4" />
                          </div>
                        )}
                        {isCurrentWp && (
                          <span className="absolute top-0.5 left-0.5 rounded bg-[var(--p-c)] px-1 py-0.2 text-[9px] font-semibold text-white shadow">
                            使用中
                          </span>
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[var(--mac-text-primary)]">
                          {displayTitle}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
                          <span className="rounded bg-black/6 dark:bg-white/10 px-1.5 py-0.2 text-[10px]">
                            {formatUploadPurposeLabel(asset.purpose)}
                          </span>
                          <span>{formatStorageSize(asset.sizeBytes)}</span>
                          {asset.createdAt && (
                            <>
                              <span>·</span>
                              <span>{formatUploadDate(asset.createdAt)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {asset.purpose === 'wallpaper' && !isCurrentWp && (
                        <button
                          type="button"
                          onClick={() => onApplyWallpaper('image', asset.url, asset.url)}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--p-c)]/12 hover:bg-[var(--p-c)] text-[var(--p-c)] hover:text-white transition cursor-pointer"
                        >
                          设为壁纸
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => onDeleteAsset(asset)}
                        title="删除此云端素材并释放配额"
                        aria-label={`删除 ${displayTitle}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-500/10 hover:bg-rose-500 text-rose-600 dark:text-rose-300 hover:text-white transition cursor-pointer disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
