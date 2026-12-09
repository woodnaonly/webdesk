/**
 * Pure, zero-DOM form validation helpers for Extension PopupApp.
 * Extracted for direct unit testing without mounting React components.
 */
import type { AppLocale, ItemSize } from '@webdesk/shared';
import {
  deriveFaviconFromUrl,
  extractWebHostname,
  MAX_FAVICON_URL_LENGTH,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
  validateCustomFaviconUrl,
} from './urlUtils.ts';

export type PopupTargetType = 'page' | 'folder' | 'dock';
export type PopupSelectableSize = Extract<ItemSize, '1x1' | '2x1' | '2x2'>;

export interface PopupBookmarkFormInput {
  title: string;
  url: string;
  favicon: string;
  isFaviconManuallyEdited: boolean;
  bgColor: string;
  size: PopupSelectableSize;
  targetType: PopupTargetType;
  targetPageId?: string;
  targetFolderId?: string;
}

export type PopupBookmarkFormValidationResult =
  | {
      ok: true;
      normalizedUrl: string;
      finalTitle: string;
      safeIcon: string;
      finalSize: ItemSize;
      targetType: PopupTargetType;
      targetPageId?: string;
      targetFolderId?: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Pure validation & normalization pipeline for `PopupApp` bookmark submission.
 */
export function validatePopupBookmarkForm(
  input: PopupBookmarkFormInput,
  sanitizeIcon: (rawIcon: string | undefined | null, pageUrl: string) => string = (
    rawIcon,
    pageUrl,
  ) => sanitizeBookmarkFaviconUrl(rawIcon, pageUrl, MAX_FAVICON_URL_LENGTH),
  locale: AppLocale = 'zh-CN',
): PopupBookmarkFormValidationResult {
  const isEn = locale === 'en-US';
  const normalizedUrl = validateAndNormalizeWebUrl(input.url);
  if (!normalizedUrl) {
    return {
      ok: false,
      error: isEn
        ? 'Enter a valid web URL (e.g. https://github.com or http://localhost:3000)'
        : '请输入有效的网页地址（如 https://github.com 或 http://localhost:3000）',
    };
  }

  if (input.targetType === 'folder' && !input.targetFolderId?.trim()) {
    return {
      ok: false,
      error: isEn
        ? 'No folders on this page yet. Switch pages or choose "Desktop Page".'
        : '当前页面暂无文件夹，请切换页面或改选「桌面页面」',
    };
  }

  let candidateIcon = input.favicon;
  if (input.isFaviconManuallyEdited) {
    const customCheck = validateCustomFaviconUrl(input.favicon, MAX_FAVICON_URL_LENGTH, locale);
    if (!customCheck.ok) {
      return { ok: false, error: customCheck.error };
    }
    candidateIcon = customCheck.sanitized;
  } else {
    candidateIcon = input.favicon || deriveFaviconFromUrl(normalizedUrl);
  }

  const finalTitle = input.title.trim() || extractWebHostname(normalizedUrl);
  const safeIcon = sanitizeIcon(candidateIcon, normalizedUrl);

  return {
    ok: true,
    normalizedUrl,
    finalTitle,
    safeIcon,
    finalSize: input.targetType === 'page' ? input.size : '1x1',
    targetType: input.targetType,
    targetPageId:
      input.targetType === 'page' || input.targetType === 'folder' ? input.targetPageId : undefined,
    targetFolderId: input.targetType === 'folder' ? input.targetFolderId : undefined,
  };
}
