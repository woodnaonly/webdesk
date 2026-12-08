import React, { useEffect, useState } from 'react';
import {
  Settings,
  Image as ImageIcon,
  Plus,
  BookOpen,
  Bookmark,
  Braces,
  QrCode,
  Sparkles,
  Languages,
  AppWindow,
} from 'lucide-react';
import { useModalStore } from '@/store/useModalStore';
import type { SystemAction } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText, getFaviconUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

interface SystemIconSpec {
  icon: React.ComponentType<{
    className?: string;
    strokeWidth?: number;
    style?: React.CSSProperties;
  }>;
  gradient: string;
}

const SYSTEM_ICON_MAP: Record<SystemAction, SystemIconSpec> = {
  settings: {
    icon: Settings,
    gradient: 'linear-gradient(145deg, #94a3b8 0%, #475569 100%)',
  },
  wallpaper: {
    icon: ImageIcon,
    gradient: 'linear-gradient(145deg, #f472b6 0%, #db2777 100%)',
  },
  'add-icon': {
    icon: Plus,
    gradient: 'linear-gradient(145deg, #38bdf8 0%, #2563eb 100%)',
  },
  guide: {
    icon: BookOpen,
    gradient: 'linear-gradient(145deg, #38bdf8 0%, #0284c7 100%)',
  },
  bookmarks: {
    icon: Bookmark,
    gradient: 'linear-gradient(145deg, #fbbf24 0%, #ea580c 100%)',
  },
  'json-tool': {
    icon: Braces,
    gradient: 'linear-gradient(145deg, #34d399 0%, #059669 100%)',
  },
  'qrcode-tool': {
    icon: QrCode,
    gradient: 'linear-gradient(145deg, #818cf8 0%, #4f46e5 100%)',
  },
  'ai-chat': {
    icon: Sparkles,
    gradient: 'linear-gradient(145deg, #8b5cf6 0%, #4f46e5 55%, #2563eb 100%)',
  },
  'translate-tool': {
    icon: Languages,
    gradient: 'linear-gradient(145deg, #22d3ee 0%, #0284c7 100%)',
  },
};

export function triggerSystemAction(action?: SystemAction): void {
  if (!action) return;
  const openModal = useModalStore.getState().openModal;
  switch (action) {
    case 'settings':
      openModal('settings');
      break;
    case 'wallpaper':
      openModal('wallpaper');
      break;
    case 'add-icon':
      openModal('addIcon');
      break;
    case 'bookmarks':
      openModal('bookmarks');
      break;
    case 'guide':
      openModal('guide');
      break;
    case 'json-tool':
      openModal('jsonTool');
      break;
    case 'qrcode-tool':
      openModal('qrTool');
      break;
    case 'ai-chat':
      openModal('aiChat');
      break;
    case 'translate-tool':
      window.dispatchEvent(new CustomEvent('webdesk:open-translate'));
      break;
  }
}

export interface TileIconVisualProps {
  id: string;
  type: 'link' | 'system' | 'tool' | 'folder' | 'widget';
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: SystemAction;
  size: number;
  borderRadius: number;
  mini?: boolean;
}

export const TileIconVisual: React.FC<TileIconVisualProps> = React.memo(({
  id,
  type,
  name,
  url,
  icon,
  iconText,
  bgColor,
  action,
  size,
  borderRadius,
  mini = false,
}) => {
  const [imgStage, setImgStage] = useState<'primary' | 'favicon' | 'fallback'>('primary');
  const [imgLoaded, setImgLoaded] = useState(false);

  const primarySrc = sanitizeHttpUrl(resolveAssetUrl(icon), true);
  const faviconSrc = !primarySrc && url ? sanitizeHttpUrl(getFaviconUrl(url), true) : '';

  useEffect(() => {
    setImgStage('primary');
    setImgLoaded(false);
  }, [primarySrc, url]);

  const clampedRadius = Math.min(borderRadius, Math.round(size / 2));

  // Built-in system / tool squircle with Lucide glyph
  if ((type === 'system' || type === 'tool') && !primarySrc) {
    const spec = action ? SYSTEM_ICON_MAP[action] : undefined;
    const Glyph = spec?.icon ?? AppWindow;
    const background =
      spec?.gradient ||
      (bgColor && bgColor !== 'transparent' ? bgColor : getFallbackColor(id || name));
    const glyphSize = Math.max(12, Math.round(size * (mini ? 0.56 : 0.48)));

    return (
      <div
        className="flex shrink-0 items-center justify-center overflow-hidden text-white shadow-[0_4px_14px_rgba(0,0,0,0.22),inset_0_1px_1px_rgba(255,255,255,0.35)]"
        style={{
          width: size,
          height: size,
          borderRadius: clampedRadius,
          background,
        }}
      >
        <Glyph
          className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.25)]"
          strokeWidth={mini ? 2.2 : 1.9}
          style={{ width: glyphSize, height: glyphSize }}
        />
      </div>
    );
  }

  // Determine active image URL with clean fallback stage
  const currentImgSrc =
    imgStage === 'primary'
      ? primarySrc || faviconSrc
      : imgStage === 'favicon' && primarySrc && url
        ? getFaviconUrl(url)
        : '';

  const fallbackBg =
    bgColor && bgColor !== 'transparent' ? bgColor : getFallbackColor(id || name || url || '');
  const labelText = (iconText?.trim() || getFallbackIconText(name, url)).slice(0, mini ? 1 : 3);

  const handleImgError = () => {
    setImgLoaded(false);
    if (imgStage === 'primary' && primarySrc && url) {
      const alt = getFaviconUrl(url);
      if (alt && alt !== primarySrc) {
        setImgStage('favicon');
        return;
      }
    }
    setImgStage('fallback');
  };

  // Crisp letter-badge fallback (always shown until image successfully loads with naturalWidth > 0)
  const fontSize = mini
    ? Math.max(8, Math.round(size * 0.45))
    : labelText.length >= 3
      ? Math.max(11, Math.round(size * 0.26))
      : labelText.length === 2
        ? Math.max(13, Math.round(size * 0.32))
        : Math.max(16, Math.round(size * 0.42));

  const shouldTryImage = Boolean(currentImgSrc) && imgStage !== 'fallback';
  const showImage = shouldTryImage && imgLoaded;
  const isTransparentBg = bgColor === 'transparent';

  return (
    <div
      className="relative flex shrink-0 items-center justify-center overflow-hidden font-semibold tracking-tight text-white shadow-[0_4px_14px_rgba(0,0,0,0.22),inset_0_1px_1px_rgba(255,255,255,0.28)] select-none"
      style={{
        width: size,
        height: size,
        borderRadius: clampedRadius,
        backgroundColor: showImage
          ? isTransparentBg
            ? 'rgba(255,255,255,0.88)'
            : '#ffffff'
          : fallbackBg,
        fontSize: `${fontSize}px`,
      }}
    >
      {!showImage && (
        <span className="leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)]">{labelText}</span>
      )}
      {shouldTryImage && (
        <img
          src={currentImgSrc}
          alt={name}
          loading="lazy"
          draggable={false}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setImgLoaded(true);
            } else {
              handleImgError();
            }
          }}
          onError={handleImgError}
          className={`object-contain transition-opacity duration-150 ${
            showImage ? 'opacity-100' : 'pointer-events-none absolute opacity-0'
          }`}
          style={{
            width: mini ? '74%' : '66%',
            height: mini ? '74%' : '66%',
            borderRadius: Math.max(2, Math.round(clampedRadius * 0.4)),
          }}
        />
      )}
    </div>
  );
});

TileIconVisual.displayName = 'TileIconVisual';
