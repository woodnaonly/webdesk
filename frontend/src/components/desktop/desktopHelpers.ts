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
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Batch-opens all valid HTTP/HTTPS link items inside a folder in background tabs,
 * prompting for confirmation when > 10 links are present.
 */
export function openFolderUrlsInBackground(
  folderName: string,
  children: readonly DesktopItem[] | undefined,
): void {
  const urls = (children ?? [])
    .filter((c) => c.type === 'link' && Boolean(c.url))
    .map((c) => sanitizeHttpUrl(normalizeUrl(c.url!)))
    .filter((u): u is string => Boolean(u));

  if (urls.length === 0) {
    toast.info(`「${folderName}」内暂无可批量打开的网址`);
    return;
  }

  if (
    urls.length > 10 &&
    typeof window !== 'undefined' &&
    !window.confirm(`确定要在后台一次性打开「${folderName}」内的全部 ${urls.length} 个网页吗？`)
  ) {
    return;
  }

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
