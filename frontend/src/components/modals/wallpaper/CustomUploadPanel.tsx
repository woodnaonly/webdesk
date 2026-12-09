import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, HardDrive, Image as ImageIcon, Loader2, LogIn, Trash2, Upload } from 'lucide-react';
import { uploadApi } from '@/api/endpoints';
import { markBingRotationSkippedForToday } from '@/components/desktop/WallpaperLayer';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  UploadListResponse,
  UploadedAssetItem,
  WallpaperSettings,
  WallpaperType,
} from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  openAssetsDb,
  saveLocalWallpaperToIdb,
  setTinyWallpaperPoster,
  WALLPAPER_STORE_NAME,
} from '@/utils/wallpaperCache';

const FALLBACK_AFTER_DELETE_GRADIENT =
  'linear-gradient(135deg, #1d2671 0%, #c33764 55%, #f2994a 100%)';

async function deleteLocalWallpaperFromIdb(idbUrl: string): Promise<boolean> {
  if (!isIdbAssetUrl(idbUrl)) return false;
  const recordId = idbUrl.trim().slice('idb://'.length);
  const db = await openAssetsDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_STORE_NAME, 'readwrite');
      tx.objectStore(WALLPAPER_STORE_NAME).delete(recordId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
import { CloudAssetsQuotaCard } from './CloudAssetsQuotaCard';
import { WallpaperThumbImg, type FavoriteWallpaperEntry } from './WallpaperGalleryGrid';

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

  const [cloudQuota, setCloudQuota] = useState<UploadListResponse | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaAvailable, setQuotaAvailable] = useState(true);
  const [quotaExpanded, setQuotaExpanded] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingLocalUrl, setDeletingLocalUrl] = useState<string | null>(null);

  const handleDeleteLocalWallpaper = async (item: FavoriteWallpaperEntry) => {
    if (deletingLocalUrl) return;
    setDeletingLocalUrl(item.url);
    try {
      await deleteLocalWallpaperFromIdb(item.url);
      if (useDesktopStore.getState().favoriteWallpapers.includes(item.url)) {
        onToggleLocalFavorite(item.url);
      }
      if (currentWallpaperValue === item.url) {
        setTinyWallpaperPoster(null);
        onSetWallpaper({
          type: 'gradient',
          value: FALLBACK_AFTER_DELETE_GRADIENT,
          thumbnail: FALLBACK_AFTER_DELETE_GRADIENT,
        });
      }
      onNotice({ type: 'ok', text: `已删除本地缓存壁纸「${item.title}」` });
    } catch {
      onNotice({ type: 'err', text: '删除本地壁纸失败，请稍后重试' });
    } finally {
      setDeletingLocalUrl(null);
    }
  };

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

  const applyLocalIdbHandle = (idbHandle: string) => {
    markBingRotationSkippedForToday();
    setCustomUrl(idbHandle);
    setPreviewError(false);
    onSetWallpaper({
      type: 'image',
      value: idbHandle,
      thumbnail: idbHandle,
      autoRotateBing: false,
    });
    if (!useDesktopStore.getState().favoriteWallpapers.includes(idbHandle)) {
      onToggleLocalFavorite(idbHandle);
    }
  };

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
        applyLocalIdbHandle(idbHandle);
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
          applyLocalIdbHandle(idbHandle);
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
            className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
          <button
            type="button"
            disabled={!isValidCustomCandidate || previewError}
            onClick={() => onApplyWallpaper('image', trimmedCustom, trimmedCustom)}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white cursor-pointer disabled:opacity-50 shrink-0"
          >
            应用为壁纸
          </button>
        </div>

        {trimmedCustom && (
          <div className="mt-2 rounded-xl overflow-hidden border border-[var(--mac-card-border)] bg-black/10 aspect-[16/9] max-h-[220px] flex items-center justify-center relative">
            {isPendingIdbResolve ? (
              <div className="text-xs text-[var(--mac-text-secondary)] flex items-center gap-1.5">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5 text-[var(--p-c)]" />
              登录开启跨端同步
            </button>
          )}
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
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
              ? 'border-[var(--p-c)] bg-[var(--p-c)]/10'
              : 'border-[var(--p-c)]/40 hover:border-[var(--p-c)] bg-white/40 dark:bg-white/5'
          }`}
        >
          {uploading ? (
            <>
              <Loader2 className="w-7 h-7 text-[var(--p-c)] animate-spin" />
              <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                {isAuthenticated ? '正在上传高清壁纸...' : '正在解码并生成本地双分辨率高清缓存...'}
              </div>
            </>
          ) : (
            <>
              <Upload className="w-7 h-7 text-[var(--p-c)]" />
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

      {isAuthenticated && quotaAvailable && cloudQuota && (
        <CloudAssetsQuotaCard
          cloudQuota={cloudQuota}
          quotaLoading={quotaLoading}
          quotaExpanded={quotaExpanded}
          deletingId={deletingId}
          currentWallpaperValue={currentWallpaperValue}
          onRefresh={() => void loadCloudUploads()}
          onToggleExpand={() => setQuotaExpanded((prev) => !prev)}
          onApplyWallpaper={onApplyWallpaper}
          onDeleteAsset={(asset) => void handleDeleteCloudAsset(asset)}
        />
      )}

      {localIdbWallpapers.length > 0 && (
        <div className="space-y-2">
          <div className="px-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--mac-text-primary)]">
            <HardDrive className="w-3.5 h-3.5 text-[var(--p-c)]" />
            <span>本机已缓存的本地壁纸 ({localIdbWallpapers.length})</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {localIdbWallpapers.map((item) => {
              const active = currentWallpaperValue === item.url;
              return (
                <div
                  key={item.url}
                  role="button"
                  tabIndex={0}
                  onClick={() => onApplyWallpaper('image', item.url, item.url)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onApplyWallpaper('image', item.url, item.url);
                    }
                  }}
                  className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all hover:-translate-y-0.5 hover:shadow-md bg-slate-800 ${
                    active
                      ? 'border-[var(--p-c)] ring-2 ring-[var(--p-c)]/35'
                      : 'border-transparent'
                  }`}
                >
                  <WallpaperThumbImg rawSrc={item.url} alt={item.title} />
                  {active && (
                    <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[var(--p-c)] text-white text-[10px] font-medium flex items-center gap-1 shadow">
                      <Check className="w-3 h-3 stroke-[3]" />
                      使用中
                    </div>
                  )}
                  <button
                    type="button"
                    title="删除此本地壁纸缓存"
                    aria-label={`删除本地壁纸 ${item.title}`}
                    disabled={deletingLocalUrl === item.url}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteLocalWallpaper(item);
                    }}
                    className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/50 hover:bg-rose-500 text-white backdrop-blur-md flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {deletingLocalUrl === item.url ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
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
