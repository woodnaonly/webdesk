import { useCallback, useState } from 'react';
import type React from 'react';
import { uploadApi } from '@/api/endpoints';
import { QUOTA_LIMITS } from '@/types';
import { isIdbAssetUrl } from '@/utils/urlSafety';
import { saveLocalIconToIdb } from '@/utils/wallpaperCache';

export const LOCAL_ICON_INLINE_THRESHOLD_BYTES = 6 * 1024;

export interface IconUploadNotice {
  type: 'ok' | 'err';
  text: string;
}

export interface IconUploadMessageOverrides {
  invalidMime?: string;
  tooLarge?: string;
  idbCached?: string;
  inlineRasterized?: string;
  cloudUploaded?: string;
  cloudFallbackIdb?: string;
  processFailed?: string;
}

const DEFAULT_ICON_UPLOAD_MESSAGES: Required<IconUploadMessageOverrides> = {
  invalidMime: '请选择有效的图片文件（PNG / WebP / JPG / SVG / ICO）',
  tooLarge: '图标文件大小不能超过 10MB',
  idbCached: '高清图标已离线缓存至本地 IndexedDB',
  inlineRasterized: '图标已光栅化优化并内联保存',
  cloudUploaded: '图标已上传并支持云端多端同步',
  cloudFallbackIdb: '云端不可达，已自动转为本地离线图标保存',
  processFailed: '处理本地图标失败',
};

export interface UseIconFileUploadOptions {
  isAuthenticated: boolean;
  onSuccess: (iconUrlOrHandle: string) => void;
  onNotice: (notice: IconUploadNotice | null) => void;
  messages?: IconUploadMessageOverrides;
}

/**
 * Shared local icon upload & offline IndexedDB rasterization fallback hook
 * used across `EditItemModal` and `CustomIconFormPanel`.
 */
export function useIconFileUpload({
  isAuthenticated,
  onSuccess,
  onNotice,
  messages,
}: UseIconFileUploadOptions) {
  const [uploadingIcon, setUploadingIcon] = useState(false);

  const uploadIconFile = useCallback(
    async (file: File): Promise<boolean> => {
      const msg = { ...DEFAULT_ICON_UPLOAD_MESSAGES, ...messages };

      if (!file.type.startsWith('image/')) {
        onNotice({ type: 'err', text: msg.invalidMime });
        return false;
      }

      if (file.size > QUOTA_LIMITS.MAX_SINGLE_UPLOAD_BYTES) {
        onNotice({ type: 'err', text: msg.tooLarge });
        return false;
      }

      setUploadingIcon(true);
      onNotice(null);

      try {
        const isSvg =
          file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');

        if (!isAuthenticated || isSvg || file.size > LOCAL_ICON_INLINE_THRESHOLD_BYTES) {
          // Guest or SVG or >6KB: rasterize & store safely via saveLocalIconToIdb (<=6KB inline DataURI, >6KB idb://icon-*)
          const localHandleOrDataUri = await saveLocalIconToIdb(file);
          onSuccess(localHandleOrDataUri);
          onNotice({
            type: 'ok',
            text: isIdbAssetUrl(localHandleOrDataUri) ? msg.idbCached : msg.inlineRasterized,
          });
          return true;
        }

        try {
          const uploaded = await uploadApi.uploadImage(file, 'icon');
          onSuccess(uploaded.url);
          onNotice({ type: 'ok', text: msg.cloudUploaded });
          return true;
        } catch {
          const fallbackLocal = await saveLocalIconToIdb(file);
          onSuccess(fallbackLocal);
          onNotice({ type: 'ok', text: msg.cloudFallbackIdb });
          return true;
        }
      } catch (err) {
        onNotice({
          type: 'err',
          text: err instanceof Error && err.message ? err.message : msg.processFailed,
        });
        return false;
      } finally {
        setUploadingIcon(false);
      }
    },
    [isAuthenticated, messages, onNotice, onSuccess],
  );

  const handleIconInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await uploadIconFile(file);
    },
    [uploadIconFile],
  );

  return {
    uploadingIcon,
    uploadIconFile,
    handleIconInputChange,
  };
}
