import { useCallback, useState } from 'react';
import { directoryApi } from '@/api/endpoints';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/defaultPresets';
import {
  useIconFileUpload,
  type IconUploadMessageOverrides,
} from '@/hooks/useIconFileUpload';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import type { ItemSize } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFaviconUrl, normalizeUrl } from '@/utils/layout';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  formatIconSourceDisplay,
  isCompactIconSource,
  resolveHostnameFallbackName,
  type IconAppearanceNotice,
  type IconifyMeta,
} from './iconAppearanceHelpers';

export interface UseIconAppearanceFormOptions {
  isAuthenticated: boolean;
  initialName?: string;
  initialUrl?: string;
  initialIcon?: string;
  initialIconText?: string;
  initialBgColor?: string;
  initialSize?: ItemSize;
  initialIconifyMeta?: IconifyMeta | null;
  fillHostnameOnFetchFallback?: boolean;
  uploadMessages?: IconUploadMessageOverrides;
  fetchMessages?: {
    invalidUrl?: string;
    fetched?: string;
    faviconFallback?: string;
    iconifyApplied?: (iconifyId: string) => string;
  };
  onIconifyMetaChange?: (meta: IconifyMeta | null) => void;
}

const DEFAULT_FETCH_MESSAGES = {
  invalidUrl: '请先输入有效的网站地址',
  fetched: '已自动抓取站点图标与信息',
  faviconFallback: '已使用站点默认 Favicon',
  iconifyApplied: (iconifyId: string) =>
    `已应用矢量图标 ${iconifyId} 并安全光栅化为 2x 高清位图`,
};

export function useIconAppearanceForm({
  isAuthenticated,
  initialName = '',
  initialUrl = '',
  initialIcon = '',
  initialIconText = '',
  initialBgColor = CUSTOM_ICON_BG_SWATCHES[1],
  initialSize = '1x1',
  initialIconifyMeta = null,
  fillHostnameOnFetchFallback = false,
  uploadMessages,
  fetchMessages,
  onIconifyMetaChange,
}: UseIconAppearanceFormOptions) {
  const [name, setName] = useState(initialName);
  const [url, setUrl] = useState(initialUrl);
  const [icon, setIcon] = useState(initialIcon);
  const [iconText, setIconText] = useState(initialIconText);
  const [bgColor, setBgColor] = useState<string>(initialBgColor);
  const [size, setSize] = useState<ItemSize>(initialSize);
  const [iconifyMeta, setIconifyMetaState] = useState<IconifyMeta | null>(initialIconifyMeta);
  const [fetchingIcon, setFetchingIcon] = useState(false);
  const [notice, setNotice] = useState<IconAppearanceNotice | null>(null);

  const updateIconifyMeta = useCallback(
    (meta: IconifyMeta | null) => {
      setIconifyMetaState(meta);
      onIconifyMetaChange?.(meta);
    },
    [onIconifyMetaChange],
  );

  const { uploadingIcon, handleIconInputChange: handleLocalIconUpload } = useIconFileUpload({
    isAuthenticated,
    onSuccess: (nextIcon) => {
      setIcon(nextIcon);
      updateIconifyMeta(null);
    },
    onNotice: setNotice,
    messages: uploadMessages,
  });

  const rawResolvedIcon = resolveAssetUrl(icon.trim());
  const idbResolvedIcon = useIdbAssetUrl(rawResolvedIcon);
  const safePreviewIconSrc = sanitizeHttpUrl(idbResolvedIcon, true);

  const isCompactIcon = isCompactIconSource(icon);
  const iconSourceDisplay = formatIconSourceDisplay(icon, iconifyMeta?.iconifyId);

  const handleIconUrlChange = useCallback(
    (nextIcon: string) => {
      setIcon(nextIcon);
      updateIconifyMeta(null);
    },
    [updateIconifyMeta],
  );

  const handleClearIcon = useCallback(() => {
    setIcon('');
    updateIconifyMeta(null);
  }, [updateIconifyMeta]);

  const handlePreviewImageError = useCallback(() => {
    if (!isIdbAssetUrl(icon.trim())) {
      setIcon('');
    }
  }, [icon]);

  const handleFetchIcon = useCallback(async () => {
    const msgs = { ...DEFAULT_FETCH_MESSAGES, ...fetchMessages };
    const normalized = normalizeUrl(url);
    if (!normalized) {
      setNotice({ type: 'err', text: msgs.invalidUrl });
      return;
    }

    setFetchingIcon(true);
    setNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.icon) {
        setIcon(info.icon);
        updateIconifyMeta(null);
      }
      if (info.title && !name.trim()) {
        setName(info.title.slice(0, 20));
      }
      if (info.fallbackColor) {
        setBgColor(info.fallbackColor);
      }
      if (info.iconText && !iconText.trim()) {
        setIconText(info.iconText);
      }
      setNotice({ type: 'ok', text: msgs.fetched });
    } catch {
      const fallback = getFaviconUrl(normalized);
      if (fallback) {
        setIcon(fallback);
        updateIconifyMeta(null);
      }
      if (fillHostnameOnFetchFallback && !name.trim()) {
        const hostName = resolveHostnameFallbackName(normalized);
        if (hostName) {
          setName(hostName);
        }
      }
      setNotice({ type: 'ok', text: msgs.faviconFallback });
    } finally {
      setFetchingIcon(false);
    }
  }, [fetchMessages, fillHostnameOnFetchFallback, iconText, name, updateIconifyMeta, url]);

  const handleSelectIconify = useCallback(
    ({
      dataUri,
      iconifyId,
      iconifyColor,
    }: {
      dataUri: string;
      iconifyId: string;
      iconifyColor: string;
    }) => {
      const msgs = { ...DEFAULT_FETCH_MESSAGES, ...fetchMessages };
      setIcon(dataUri);
      updateIconifyMeta({ iconifyId, iconifyColor });
      setNotice({
        type: 'ok',
        text: msgs.iconifyApplied(iconifyId),
      });
    },
    [fetchMessages, updateIconifyMeta],
  );

  return {
    name,
    setName,
    url,
    setUrl,
    icon,
    setIcon,
    iconText,
    setIconText,
    bgColor,
    setBgColor,
    size,
    setSize,
    iconifyMeta,
    fetchingIcon,
    uploadingIcon,
    notice,
    setNotice,
    safePreviewIconSrc,
    isCompactIcon,
    iconSourceDisplay,
    handleIconUrlChange,
    handleClearIcon,
    handlePreviewImageError,
    handleFetchIcon,
    handleLocalIconUpload,
    handleSelectIconify,
  };
}
