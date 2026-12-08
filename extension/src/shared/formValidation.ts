/**
 * Pure, zero-DOM form validation helpers for Extension OptionsApp & PopupApp.
 * Extracted for direct unit testing without mounting React components.
 */
import {
  DEFAULT_OFFICIAL_SERVER_URL,
  normalizeServerBaseUrl,
  validateServerUrlInput,
  type ItemSize,
  type ServerUrlValidationResult,
} from '@webdesk/shared';
import {
  MAX_FAVICON_URL_LENGTH,
  deriveFaviconFromUrl,
  extractWebHostname,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
  validateCustomFaviconUrl,
} from './urlUtils.ts';

/**
 * Validate the server URL input entered in `OptionsApp`.
 * - Empty/whitespace input falls back to `DEFAULT_OFFICIAL_SERVER_URL`.
 * - Non-empty invalid inputs (e.g. `ftp://bad`, missing `http(s)://`, IPv6 literal)
 *   immediately fail with a clear error instead of silently falling back.
 */
export function validateOptionsServerUrlInput(rawInput: string): ServerUrlValidationResult {
  return validateServerUrlInput(rawInput, {
    emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
    checkExtensionHostPermission: true,
  });
}

/**
 * Determine whether the OptionsApp server input differs from the currently persisted server URL.
 * Non-empty invalid inputs are always treated as dirty so the user knows the field is unsaved.
 */
export function isOptionsServerInputDirty(serverInput: string, savedServerUrl: string): boolean {
  const validated = validateOptionsServerUrlInput(serverInput);
  if (!validated.ok) return true;
  const savedNormalized = normalizeServerBaseUrl(savedServerUrl) || DEFAULT_OFFICIAL_SERVER_URL;
  return validated.url !== savedNormalized;
}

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
): PopupBookmarkFormValidationResult {
  const normalizedUrl = validateAndNormalizeWebUrl(input.url);
  if (!normalizedUrl) {
    return {
      ok: false,
      error: '请输入有效的网页地址（如 https://github.com 或 http://localhost:3000）',
    };
  }

  if (input.targetType === 'folder' && !input.targetFolderId?.trim()) {
    return {
      ok: false,
      error: '当前页面暂无文件夹，请切换页面或改选「桌面页面」',
    };
  }

  let candidateIcon = input.favicon;
  if (input.isFaviconManuallyEdited) {
    const customCheck = validateCustomFaviconUrl(input.favicon);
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
      input.targetType === 'page' || input.targetType === 'folder'
        ? input.targetPageId
        : undefined,
    targetFolderId: input.targetType === 'folder' ? input.targetFolderId : undefined,
  };
}
