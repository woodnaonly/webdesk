import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  LogIn,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { uploadApi } from '@/api/endpoints';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  UploadListResponse,
  UploadPurpose,
  UploadedAssetItem,
  WallpaperSettings,
  WallpaperType,
} from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import { saveLocalWallpaperToIdb } from '@/utils/wallpaperCache';
import { WallpaperThumbImg, type FavoriteWallpaperEntry } from './WallpaperGalleryGrid';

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

export interface CustomUploadPanelProps {
  isAuthenticated: boolean;
  currentWallpaperValue: string;
  localIdbWallpapers: readonly FavoriteWallpaperEntry[];
  onApplyWallpaper: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onSetWallpaper: (patch: Partial<WallpaperSettings>) => void;
  onToggleLocalFavorite: (url: string) => void;
  onOpenAuthModal: () => void;
  onNotice: (notice: { type: 'ok' | 'err'; text: string } | null) => void;
}

export const CustomUploadPanel: React.FC<CustomUploadPanelProps> = ({
  isAuthenticated,
  currentWallpaperValue,
  localIdbWallpapers,
  onApplyWallpaper,
  onSetWallpaper,
  onToggleLocalFavorite,
  onOpenAuthModal,
  onNotice,
}) => {
  const [customUrl, setCustomUrl] = useState('');
  const [previewError, setPreviewError] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Cloud upload quota & asset management state (authenticated users only; gracefully degrades on older backends)
  const [cloudQuota, setCloudQuota] = useState<UploadListResponse | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaAvailable, setQuotaAvailable] = useState(true);
  const [quotaExpanded, setQuotaExpanded] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadCloudUploads = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAuthenticated) return;
      setQuotaLoading(true);
      try {
        const res = await uploadApi.listUploads({ signal });
        if (signal?.aborted) return;
        if (res && Array.isArray(res.items)) {
          setCloudQuota({
            items: res.items,
            usedBytes: Number.isFinite(res.usedBytes) ? Math.max(0, res.usedBytes) : 0,
            quotaBytes:
              Number.isFinite(res.quotaBytes) && res.quotaBytes > 0
                ? res.quotaBytes
                : 100 * 1024 * 1024,
          });
          setQuotaAvailable(true);
        } else {
          setQuotaAvailable(false);
        }
      } catch (err) {
        if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
          return;
        }
        // Graceful silent degradation when connected to an older backend without GET /api/v1/uploads
        setQuotaAvailable(false);
      } finally {
        if (!signal?.aborted) {
          setQuotaLoading(false);
        }
      }
    },
    [isAuthenticated],
  );

  useEffect(() => {
    if (!isAuthenticated) {
      setCloudQuota(null);
      setQuotaExpanded(false);
      return;
    }
    const controller = new AbortController();
    void loadCloudUploads(controller.signal);
    return () => controller.abort();
  }, [isAuthenticated, loadCloudUploads]);

  const handleDeleteCloudAsset = async (asset: UploadedAssetItem) => {
    if (deletingId) return;
    setDeletingId(asset.id);
    try {
      await uploadApi.deleteUpload(asset.id);
      setCloudQuota((prev) => {
        if (!prev) return prev;
        const remaining = prev.items.filter((it) => it.id !== asset.id);
        const freed = Math.max(0, asset.sizeBytes || 0);
        return {
          ...prev,
          items: remaining,
          usedBytes: Math.max(0, prev.usedBytes - freed),
        };
      });
      onNotice({
        type: 'ok',
        text: `已删除云端素材「${asset.originalName || asset.filename}」并释放存储空间`,
      });
    } catch (err) {
      onNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '删除云端素材失败，请稍后重试',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const trimmedCustom = customUrl.trim();
  const resolvedCustomPreviewUrl = useIdbAssetUrl(
    trimmedCustom ? resolveAssetUrl(trimmedCustom) : '',
    false,
  );
  const isPendingIdbResolve = isIdbAssetUrl(trimmedCustom) && !resolvedCustomPreviewUrl;
  const safeCustomPreviewSrc = trimmedCustom ? sanitizeHttpUrl(resolvedCustomPreviewUrl, true) : '';
  const isValidCustomCandidate = Boolean(safeCustomPreviewSrc || isIdbAssetUrl(trimmedCustom));

  const processSelectedWallpaperFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      onNotice({ type: 'err', text: '请选择有效的图片文件（JPG / PNG / WebP）' });
      return;
    }

    setUploading(true);
    onNotice(null);
    try {
      if (!isAuthenticated) {
        const idbHandle = await saveLocalWallpaperToIdb(file);
        setCustomUrl(idbHandle);
        setPreviewError(false);
        onSetWallpaper({
          type: 'image',
          value: idbHandle,
          thumbnail: idbHandle,
        });
        if (!useDesktopStore.getState().favoriteWallpapers.includes(idbHandle)) {
          onToggleLocalFavorite(idbHandle);
        }
        onNotice({
          type: 'ok',
          text: `本地高清壁纸「${file.name}」已缓存至浏览器并设为桌面背景（已加入收藏）`,
        });
      } else {
        try {
          const uploaded = await uploadApi.uploadImage(file, 'wallpaper');
          setCustomUrl(uploaded.url);
          setPreviewError(false);
          onApplyWallpaper('image', uploaded.url, uploaded.url);
          onNotice({ type: 'ok', text: `壁纸「${uploaded.originalName}」上传并应用成功` });
          void loadCloudUploads();
        } catch {
          const idbHandle = await saveLocalWallpaperToIdb(file);
          setCustomUrl(idbHandle);
          setPreviewError(false);
          onSetWallpaper({
            type: 'image',
            value: idbHandle,
            thumbnail: idbHandle,
          });
          if (!useDesktopStore.getState().favoriteWallpapers.includes(idbHandle)) {
            onToggleLocalFavorite(idbHandle);
          }
          onNotice({
            type: 'ok',
            text: `云端暂不可达，已将「${file.name}」存入本地高清缓存并应用`,
          });
        }
      }
    } catch (err) {
      onNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '图片处理失败，请稍后重试',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processSelectedWallpaperFile(file);
  };

  return (
    <div className="space-y-4">
      <div className="bg-mac p-4 space-y-3">
        <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
          外部图片链接（URL）
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={customUrl}
            onChange={(e) => {
              setCustomUrl(e.target.value);
              setPreviewError(false);
            }}
            placeholder="粘贴高清图片链接，例如 https://images.unsplash.com/..."
            className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
          />
          <button
            type="button"
            disabled={!isValidCustomCandidate || previewError}
            onClick={() => onApplyWallpaper('image', trimmedCustom, trimmedCustom)}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer disabled:opacity-50 shrink-0"
          >
            应用为壁纸
          </button>
        </div>

        {trimmedCustom && (
          <div className="mt-2 rounded-xl overflow-hidden border border-[var(--mac-card-border)] bg-black/10 aspect-[16/9] max-h-[220px] flex items-center justify-center relative">
            {isPendingIdbResolve ? (
              <div className="text-xs text-[var(--mac-text-secondary)] flex items-center gap-1.5">
                <Loader2 className="w-4 h-4 animate-spin text-[#1890ff]" />
                正在读取本地高清缓存...
              </div>
            ) : !safeCustomPreviewSrc ? (
              <div className="text-xs text-red-500 flex items-center gap-1.5">
                <ImageIcon className="w-4 h-4" />
                仅支持有效的 HTTP / HTTPS 图片链接或本地壁纸
              </div>
            ) : previewError ? (
              <div className="text-xs text-red-500 flex items-center gap-1.5">
                <ImageIcon className="w-4 h-4" />
                无法加载该图片链接，请检查地址或跨域权限
              </div>
            ) : (
              <img
                src={safeCustomPreviewSrc}
                alt="自定义壁纸预览"
                className="w-full h-full object-cover"
                onError={() => setPreviewError(true)}
              />
            )}
          </div>
        )}
      </div>

      <div className="bg-mac p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                本地高清壁纸上传
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                {isAuthenticated ? '云端同步模式' : '游客免登录 · 本地高清缓存'}
              </span>
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              {isAuthenticated
                ? '支持 JPG / PNG / WebP 格式，上传后自动保存并跨设备同步'
                : '无需登录即可选择本地 4K 高清图！自动生成双分辨率帧缓存在浏览器 IndexedDB，0ms 瞬开不丢帧'}
            </div>
          </div>
          {!isAuthenticated && (
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5 text-[#1890ff]" />
              登录开启跨端同步
            </button>
          )}
        </div>

        <div
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            const droppedFile = e.dataTransfer.files?.[0];
            if (droppedFile) {
              void processSelectedWallpaperFile(droppedFile);
            }
          }}
          className={`border-2 border-dashed rounded-xl p-8 flex flex-col items-center justify-center gap-2 text-center transition-colors cursor-pointer ${
            isDragOver
              ? 'border-[#1890ff] bg-[#1890ff]/10'
              : 'border-[#1890ff]/40 hover:border-[#1890ff] bg-white/40 dark:bg-white/5'
          }`}
        >
          {uploading ? (
            <>
              <Loader2 className="w-7 h-7 text-[#1890ff] animate-spin" />
              <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                {isAuthenticated ? '正在上传高清壁纸...' : '正在解码并生成本地双分辨率高清缓存...'}
              </div>
            </>
          ) : (
            <>
              <Upload className="w-7 h-7 text-[#1890ff]" />
              <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                点击选择本地图片，或直接将高清壁纸拖拽至此
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                推荐 1920×1080 / 4K 分辨率（JPG / PNG / WebP）
              </div>
            </>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={(e) => void handleFileUpload(e)}
          className="hidden"
        />
      </div>

      {/* Cloud Upload Storage Quota Management (Authenticated Mode) */}
      {isAuthenticated && quotaAvailable && cloudQuota && (
        <div className="bg-mac p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4 text-[#1890ff]" />
              <span className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                云端上传空间管理
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
                {cloudQuota.items.length} 个素材
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-medium tabular-nums text-[var(--mac-text-secondary)]">
                {formatStorageSize(cloudQuota.usedBytes)} /{' '}
                {formatStorageSize(cloudQuota.quotaBytes)}
              </span>
              <button
                type="button"
                onClick={() => void loadCloudUploads()}
                disabled={quotaLoading}
                title="刷新云端配额"
                aria-label="刷新云端配额"
                className="p-1.5 rounded-lg bg-white/70 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${quotaLoading ? 'animate-spin text-[#1890ff]' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={() => setQuotaExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition cursor-pointer"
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

          {/* Quota Progress Bar */}
          {(() => {
            const ratio =
              cloudQuota.quotaBytes > 0
                ? Math.min(100, Math.max(0, (cloudQuota.usedBytes / cloudQuota.quotaBytes) * 100))
                : 0;
            const barColor =
              ratio >= 90 ? 'bg-rose-500' : ratio >= 75 ? 'bg-amber-500' : 'bg-[#1890ff]';
            return (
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
                    剩余可用{' '}
                    {formatStorageSize(Math.max(0, cloudQuota.quotaBytes - cloudQuota.usedBytes))}
                  </span>
                </div>
              </div>
            );
          })()}

          {/* Expandable Historical Uploaded Assets List */}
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
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--mac-card-border)] bg-white/55 dark:bg-white/6 p-2 transition hover:border-[#1890ff]/50"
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
                              <span className="absolute top-0.5 left-0.5 rounded bg-[#1890ff] px-1 py-0.2 text-[9px] font-semibold text-white shadow">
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
                              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#1890ff]/12 hover:bg-[#1890ff] text-[#1890ff] hover:text-white transition cursor-pointer"
                            >
                              设为壁纸
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleDeleteCloudAsset(asset)}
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
      )}

      {/* Quick Local Cached Wallpapers Gallery */}
      {localIdbWallpapers.length > 0 && (
        <div className="space-y-2">
          <div className="px-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--mac-text-primary)]">
            <HardDrive className="w-3.5 h-3.5 text-[#1890ff]" />
            <span>本机已缓存的本地壁纸 ({localIdbWallpapers.length})</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {localIdbWallpapers.map((item) => {
              const active = currentWallpaperValue === item.url;
              return (
                <div
                  key={item.url}
                  onClick={() => onApplyWallpaper('image', item.url, item.url)}
                  className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all hover:-translate-y-0.5 hover:shadow-md bg-slate-800 ${
                    active ? 'border-[#1890ff] ring-2 ring-[#1890ff]/35' : 'border-transparent'
                  }`}
                >
                  <WallpaperThumbImg rawSrc={item.url} alt={item.title} />
                  {active && (
                    <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#1890ff] text-white text-[10px] font-medium flex items-center gap-1 shadow">
                      <Check className="w-3 h-3 stroke-[3]" />
                      使用中
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/70 to-transparent text-white text-xs font-medium truncate">
                    {item.title}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
