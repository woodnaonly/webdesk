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
  newFolderName?: string;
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
      newFolderName?: string;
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

  const cleanFolderId = input.targetFolderId?.trim() ?? '';
  const cleanNewFolderName = input.newFolderName?.trim().slice(0, 40) ?? '';

  if (input.targetType === 'folder' && !cleanFolderId && !cleanNewFolderName) {
    return {
      ok: false,
      error: isEn
        ? 'Select a target folder or enter a new folder name.'
        : '请选择目标文件夹，或输入要新建的文件夹名称',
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
    targetFolderId: input.targetType === 'folder' && cleanFolderId ? cleanFolderId : undefined,
    newFolderName:
      input.targetType === 'folder' && !cleanFolderId && cleanNewFolderName
        ? cleanNewFolderName
        : undefined,
  };
}
