import { t } from '@/i18n';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { normalizeUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { toast } from './ToastContainer';

/**
 * Shared guard determining whether a keyboard event target is an interactive text/form input.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function executeBatchOpenUrls(folderName: string, urls: readonly string[]): void {
  const chromeTabsCreate = (
    globalThis as {
      chrome?: {
        tabs?: {
          create?: (createProperties: { url: string; active?: boolean }) => void;
        };
      };
    }
  ).chrome?.tabs?.create;

  if (typeof chromeTabsCreate === 'function') {
    for (const url of urls) {
      chromeTabsCreate({ url, active: false });
    }
  } else if (typeof window !== 'undefined') {
    for (const url of urls) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  toast.success(`已在后台打开「${folderName}」中的 ${urls.length} 个网页`);
}

/**
 * Batch-opens all valid HTTP/HTTPS link items inside a folder in background tabs,
 * prompting with a non-blocking in-app confirmation modal when > 10 links are present.
 */
export function openFolderUrlsInBackground(
  folderName: string,
  children: readonly DesktopItem[] | undefined,
): void {
  const urls = (children ?? [])
    .flatMap((c) => (c.type === 'link' && c.url ? [sanitizeHttpUrl(normalizeUrl(c.url))] : []))
    .filter((u): u is string => Boolean(u));

  if (urls.length === 0) {
    toast.info(`「${folderName}」内暂无可批量打开的网址`);
    return;
  }

  if (urls.length > 10) {
    useModalStore.getState().openConfirmDialog({
      title: t('confirm.batchOpenFolderTitle', { name: folderName }),
      description: t('confirm.batchOpenFolderDesc', { name: folderName, count: urls.length }),
      confirmLabel: t('confirm.batchOpenFolderBtn', { count: urls.length }),
      cancelLabel: t('common.cancel'),
      onConfirm: () => executeBatchOpenUrls(folderName, urls),
    });
    return;
  }

  executeBatchOpenUrls(folderName, urls);
}
