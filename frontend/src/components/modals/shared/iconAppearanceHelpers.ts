import { isIdbAssetUrl } from '../../../utils/urlSafety.ts';

export interface IconAppearanceNotice {
  type: 'ok' | 'err';
  text: string;
}

export interface IconifyMeta {
  iconifyId: string;
  iconifyColor: string;
}

export function isCompactIconSource(icon: string): boolean {
  const trimmed = icon.trim();
  return trimmed.startsWith('data:image/') || isIdbAssetUrl(trimmed);
}

export function formatIconSourceDisplay(icon: string, iconifyId?: string): string {
  const trimmed = icon.trim();
  if (!isCompactIconSource(icon)) {
    return icon;
  }
  if (isIdbAssetUrl(trimmed)) {
    return `[本地高清缓存] ${trimmed}`;
  }
  if (iconifyId) {
    return `[Iconify 2x 位图] ${iconifyId}`;
  }
  return '[内联优化位图 DataURI]';
}

export function stripIconifyMetaFromConfig(
  prev: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...prev };
  delete next.iconifyId;
  delete next.iconifyColor;
  return next;
}

export function extractIconifyMeta(config?: Record<string, unknown>): IconifyMeta | null {
  if (!config) return null;
  const iconifyId = typeof config.iconifyId === 'string' ? config.iconifyId : '';
  const iconifyColor = typeof config.iconifyColor === 'string' ? config.iconifyColor : '';
  if (!iconifyId) return null;
  return { iconifyId, iconifyColor };
}

export function resolveHostnameFallbackName(normalizedUrl: string): string {
  try {
    return new URL(normalizedUrl).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
