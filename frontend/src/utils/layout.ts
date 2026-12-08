import { ICON_FALLBACK_COLORS } from '@/data/defaultPresets';
import type { ItemSize } from '@/types';

export const ITEM_SIZES: readonly ItemSize[] = ['1x1', '2x1', '1x2', '2x2', '4x2'];

export interface ParsedSize {
  cols: number;
  rows: number;
}

export interface TileDimensions extends ParsedSize {
  width: number;
  height: number;
}

export interface FolderPreviewLayout {
  cols: number;
  rows: number;
  maxCount: number;
  gridClass: string;
  paddingClass: string;
  gapClass: string;
}

export function parseItemSize(size: ItemSize): ParsedSize {
  switch (size) {
    case '2x1':
      return { cols: 2, rows: 1 };
    case '1x2':
      return { cols: 1, rows: 2 };
    case '2x2':
      return { cols: 2, rows: 2 };
    case '4x2':
      return { cols: 4, rows: 2 };
    case '1x1':
    default:
      return { cols: 1, rows: 1 };
  }
}

/**
 * Multi-size tile pixel formula from docs/design-and-presets.md:
 *   width  = S * W + GX * (W - 1)
 *   height = S * H + GY * (H - 1)
 */
export function getTileDimensions(
  size: ItemSize,
  iconSize: number,
  gapX: number,
  gapY: number,
): TileDimensions {
  const { cols, rows } = parseItemSize(size);
  return {
    cols,
    rows,
    width: iconSize * cols + gapX * (cols - 1),
    height: iconSize * rows + gapY * (rows - 1),
  };
}

/**
 * Ensure sufficient vertical gap between desktop rows when external icon names
 * are visible so labels never overlap tiles on the row below.
 */
export function getEffectiveRowGap(
  gapY: number,
  showName: boolean,
  nameFontSize: number,
): number {
  if (!showName) return gapY;
  const minGapForLabel = Math.ceil(nameFontSize * 1.35) + 12;
  return Math.max(gapY, minGapForLabel);
}

export function getFolderPreviewLayout(size: ItemSize): FolderPreviewLayout {
  switch (size) {
    case '2x1':
      return {
        cols: 3,
        rows: 1,
        maxCount: 3,
        gridClass: 'grid-cols-3 grid-rows-1',
        paddingClass: 'p-2.5',
        gapClass: 'gap-2',
      };
    case '1x2':
      return {
        cols: 1,
        rows: 3,
        maxCount: 3,
        gridClass: 'grid-cols-1 grid-rows-3',
        paddingClass: 'p-2.5',
        gapClass: 'gap-2',
      };
    case '2x2':
      return {
        cols: 3,
        rows: 3,
        maxCount: 9,
        gridClass: 'grid-cols-3 grid-rows-3',
        paddingClass: 'p-3',
        gapClass: 'gap-2',
      };
    case '4x2':
      return {
        cols: 4,
        rows: 2,
        maxCount: 8,
        gridClass: 'grid-cols-4 grid-rows-2',
        paddingClass: 'p-4',
        gapClass: 'gap-3',
      };
    case '1x1':
    default:
      return {
        cols: 3,
        rows: 3,
        maxCount: 9,
        gridClass: 'grid-cols-3 grid-rows-3',
        paddingClass: 'p-1.5',
        gapClass: 'gap-1',
      };
  }
}

export function createId(prefix = 'item'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function extractDomain(rawUrl: string): string {
  try {
    const parsed = new URL(normalizeUrl(rawUrl));
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl.trim();
  }
}

export function getFallbackColor(seed: string): string {
  if (!seed) return ICON_FALLBACK_COLORS[0];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % ICON_FALLBACK_COLORS.length;
  return ICON_FALLBACK_COLORS[index];
}

export function getFallbackIconText(name: string, url?: string): string {
  const clean = name.trim();
  if (clean) {
    // Check if starts with CJK character
    if (/^[\u4e00-\u9fff]/.test(clean)) {
      return clean.slice(0, 2);
    }
    const words = clean.split(/[\s\-_]+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0][0]}${words[1][0]}`.toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }
  if (url) {
    const domain = extractDomain(url);
    return domain.slice(0, 2).toUpperCase();
  }
  return 'WD';
}

export function getFaviconUrl(rawUrl: string): string {
  try {
    const parsed = new URL(normalizeUrl(rawUrl));
    return `${parsed.origin}/favicon.ico`;
  } catch {
    return '';
  }
}

export function openUrl(url: string, newTab: boolean): void {
  const normalized = normalizeUrl(url);
  if (!normalized) return;
  if (newTab) {
    window.open(normalized, '_blank', 'noopener,noreferrer');
  } else {
    window.location.href = normalized;
  }
}
