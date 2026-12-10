/**
 * Zero-DOM MV3 Service Worker Context Menu Specification, Bilingual Copy,
 * Click Dispatcher, and Session Signature Persistence.
 */
import {
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  isChromeStorageSessionAvailable,
} from '@webdesk/shared/chrome';
import {
  type AppLocale,
  EXTENSION_STORAGE_KEYS,
  normalizeAppLocale,
} from '@webdesk/shared/contracts';
import { createExtensionBookmarkId } from './tabFocus.ts';

export { createExtensionBookmarkId };

export const MENU_ID_ADD_PAGE = 'webdesk-add-page';
export const MENU_ID_ADD_LINK = 'webdesk-add-link';
export const MENU_ID_ADD_PAGE_ROOT = 'webdesk-add-page-root';
export const MENU_ID_ADD_LINK_ROOT = 'webdesk-add-link-root';
export const MENU_ID_ADD_PAGE_DOCK = 'webdesk-add-page:dock';
export const MENU_ID_ADD_LINK_DOCK = 'webdesk-add-link:dock';
export const MENU_PREFIX_ADD_PAGE_TARGET = 'webdesk-add-page:page:';
export const MENU_PREFIX_ADD_LINK_TARGET = 'webdesk-add-link:page:';
export const MENU_PREFIX_ADD_PAGE_SUBMENU = 'webdesk-add-page:page-sub:';
export const MENU_PREFIX_ADD_LINK_SUBMENU = 'webdesk-add-link:page-sub:';
export const MENU_PREFIX_ADD_PAGE_FOLDER = 'webdesk-add-page:folder:';
export const MENU_PREFIX_ADD_LINK_FOLDER = 'webdesk-add-link:folder:';
export const MENU_ID_CLIP_NOTE = 'webdesk-clip-note';
export const MENU_ID_CLIP_TODO = 'webdesk-clip-todo';

export const CONTEXT_MENU_SIGNATURE_SESSION_KEY = EXTENSION_STORAGE_KEYS.CONTEXT_MENU_SIGNATURE;
export const CONTEXT_MENU_DISABLED_SIGNATURE = '__disabled__' as const;
const MAX_CONTEXT_MENU_PAGES = 20;
export const MAX_CONTEXT_MENU_FOLDERS_PER_PAGE = 20;

export type ContextMenuContextType = 'page' | 'link' | 'selection';

export interface ContextMenuFolderSummary {
  id: string;
  name: string;
}

export interface ContextMenuPageSummary {
  id: string;
  name: string;
  folders?: ContextMenuFolderSummary[];
}

export interface ContextMenuItemDefinition {
  id: string;
  parentId?: string;
  title?: string;
  type?: 'normal' | 'separator';
  contexts: [ContextMenuContextType, ...ContextMenuContextType[]];
}

export interface ParsedContextMenuClickTarget {
  source: 'page' | 'link' | 'selection';
  targetType: 'page' | 'folder' | 'dock' | 'note' | 'todo';
  targetPageId?: string;
  targetFolderId?: string;
}

export function extractValidMetaPages(
  rawMeta: unknown,
  locale: AppLocale = 'zh-CN',
): ContextMenuPageSummary[] {
  if (!rawMeta || typeof rawMeta !== 'object') return [];
  const rawPages = (rawMeta as { pages?: unknown }).pages;
  if (!Array.isArray(rawPages)) return [];

  const isEn = normalizeAppLocale(locale) === 'en-US';
  const untitledPageLabel = isEn ? 'Untitled Page' : '未命名分页';
  const untitledFolderLabel = isEn ? 'Untitled Folder' : '未命名文件夹';
  const seenPageIds = new Set<string>();
  const out: ContextMenuPageSummary[] = [];

  for (const item of rawPages) {
    if (!item || typeof item !== 'object') continue;
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const id = rawId.trim();
    if (seenPageIds.has(id)) continue;
    seenPageIds.add(id);

    const rawName = (item as { name?: unknown }).name;
    const name =
      typeof rawName === 'string' && rawName.trim()
        ? rawName.trim().slice(0, 40)
        : untitledPageLabel;

    const folders: ContextMenuFolderSummary[] = [];
    const rawFolders = (item as { folders?: unknown }).folders;
    if (Array.isArray(rawFolders)) {
      const seenFolderIds = new Set<string>();
      for (const rawFolder of rawFolders) {
        if (!rawFolder || typeof rawFolder !== 'object') continue;
        const fIdRaw = (rawFolder as { id?: unknown }).id;
        if (typeof fIdRaw !== 'string' || !fIdRaw.trim()) continue;
        const folderId = fIdRaw.trim();
        if (seenFolderIds.has(folderId)) continue;
        seenFolderIds.add(folderId);

        const fNameRaw = (rawFolder as { name?: unknown }).name;
        const folderName =
          typeof fNameRaw === 'string' && fNameRaw.trim()
            ? fNameRaw.trim().slice(0, 40)
            : untitledFolderLabel;
        folders.push({ id: folderId, name: folderName });
        if (folders.length >= MAX_CONTEXT_MENU_FOLDERS_PER_PAGE) break;
      }
    }

    out.push({ id, name, folders });
    if (out.length >= MAX_CONTEXT_MENU_PAGES) break;
  }

  return out;
}

export function computeContextMenuPagesSignature(
  pages: readonly ContextMenuPageSummary[],
  locale: AppLocale = 'zh-CN',
  enabled = true,
): string {
  if (!enabled) {
    return CONTEXT_MENU_DISABLED_SIGNATURE;
  }
  const normalizedLocale = normalizeAppLocale(locale);
  const hasAnyFolders = pages.some((p) => (p.folders?.length ?? 0) > 0);
  const pagesPart =
    pages.length <= 1 && !hasAnyFolders
      ? '__single__'
      : pages
          .map((p) => {
            const foldersPart = (p.folders ?? [])
              .slice(0, MAX_CONTEXT_MENU_FOLDERS_PER_PAGE)
              .map((f) => `${f.id}\u0000${f.name}`)
              .join('\u0004');
            return `${p.id}\u0000${p.name}\u0003${foldersPart}`;
          })
          .join('\u0001');
  return `${normalizedLocale}\u0002${pagesPart}`;
}

function buildFolderMenuItemId(
  prefix: typeof MENU_PREFIX_ADD_PAGE_FOLDER | typeof MENU_PREFIX_ADD_LINK_FOLDER,
  pageId: string,
  folderId: string,
): string {
  return `${prefix}${encodeURIComponent(pageId)}/${encodeURIComponent(folderId)}`;
}

function parseFolderMenuItemPayload(
  payload: string,
): { targetPageId: string; targetFolderId: string } | null {
  const parts = payload.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const targetPageId = decodeURIComponent(parts[0]).trim();
    const targetFolderId = decodeURIComponent(parts[1]).trim();
    if (!targetPageId || !targetFolderId) return null;
    return { targetPageId, targetFolderId };
  } catch {
    return null;
  }
}

/**
 * Build bilingual (zh-CN / en-US) context menu item definitions in creation order
 * (parents before children):
 * - 0 or 1 desktop page without folders: flat single-level quick bookmark items (`page` + `link`).
 * - 2+ desktop pages OR any page with folders: structured submenus listing each desktop page
 *   (with nested folder entries up to 20 per page) + bottom Dock.
 * - Always registers two `selection` clip items (clip to Note / clip as To-Do).
 */
export function buildContextMenuDefinitions(
  pages: readonly ContextMenuPageSummary[],
  locale: AppLocale = 'zh-CN',
): ContextMenuItemDefinition[] {
  const isEn = normalizeAppLocale(locale) === 'en-US';
  const addPageTitle = isEn ? 'Add to WebDesk Cloud Desktop' : '添加到 WebDesk 云桌面';
  const addLinkTitle = isEn ? 'Bookmark Link to WebDesk' : '收藏此链接到 WebDesk';
  const dockTitle = isEn ? 'Bottom Dock' : '底部程序坞 (Dock)';
  const clipNoteTitle = isEn ? 'Clip Selection to WebDesk Note' : '剪藏选中文字到 WebDesk 便签';
  const clipTodoTitle = isEn ? 'Clip Selection as WebDesk To-Do' : '剪藏选中文字为 WebDesk 待办';

  const selectionItems: ContextMenuItemDefinition[] = [
    {
      id: MENU_ID_CLIP_NOTE,
      title: clipNoteTitle,
      contexts: ['selection'],
    },
    {
      id: MENU_ID_CLIP_TODO,
      title: clipTodoTitle,
      contexts: ['selection'],
    },
  ];

  const hasAnyFolders = pages.some((p) => (p.folders?.length ?? 0) > 0);

  if (pages.length <= 1 && !hasAnyFolders) {
    return [
      {
        id: MENU_ID_ADD_PAGE,
        title: addPageTitle,
        contexts: ['page'],
      },
      {
        id: MENU_ID_ADD_LINK,
        title: addLinkTitle,
        contexts: ['link'],
      },
      ...selectionItems,
    ];
  }

  const items: ContextMenuItemDefinition[] = [];

  const appendSourceTree = (source: 'page' | 'link') => {
    const isPage = source === 'page';
    const rootId = isPage ? MENU_ID_ADD_PAGE_ROOT : MENU_ID_ADD_LINK_ROOT;
    const rootTitle = isPage ? addPageTitle : addLinkTitle;
    const pagePrefix = isPage ? MENU_PREFIX_ADD_PAGE_TARGET : MENU_PREFIX_ADD_LINK_TARGET;
    const submenuPrefix = isPage ? MENU_PREFIX_ADD_PAGE_SUBMENU : MENU_PREFIX_ADD_LINK_SUBMENU;
    const folderPrefix = isPage ? MENU_PREFIX_ADD_PAGE_FOLDER : MENU_PREFIX_ADD_LINK_FOLDER;
    const sepId = isPage ? 'webdesk-add-page:sep' : 'webdesk-add-link:sep';
    const dockId = isPage ? MENU_ID_ADD_PAGE_DOCK : MENU_ID_ADD_LINK_DOCK;

    items.push({
      id: rootId,
      title: rootTitle,
      contexts: [source],
    });

    for (const page of pages) {
      const folders = (page.folders ?? []).slice(0, MAX_CONTEXT_MENU_FOLDERS_PER_PAGE);
      if (folders.length === 0) {
        items.push({
          id: `${pagePrefix}${page.id}`,
          parentId: rootId,
          title: page.name,
          contexts: [source],
        });
      } else {
        const pageSubId = `${submenuPrefix}${page.id}`;
        items.push({
          id: pageSubId,
          parentId: rootId,
          title: page.name,
          contexts: [source],
        });
        items.push({
          id: `${pagePrefix}${page.id}`,
          parentId: pageSubId,
          title: isEn ? `Save to "${page.name}"` : `保存到「${page.name}」`,
          contexts: [source],
        });
        items.push({
          id: `${pageSubId}:sep`,
          parentId: pageSubId,
          type: 'separator',
          contexts: [source],
        });
        for (const folder of folders) {
          items.push({
            id: buildFolderMenuItemId(folderPrefix, page.id, folder.id),
            parentId: pageSubId,
            title: `📁 ${folder.name}`,
            contexts: [source],
          });
        }
      }
    }

    items.push(
      {
        id: sepId,
        parentId: rootId,
        type: 'separator',
        contexts: [source],
      },
      {
        id: dockId,
        parentId: rootId,
        title: dockTitle,
        contexts: [source],
      },
    );
  };

  appendSourceTree('page');
  appendSourceTree('link');
  items.push(...selectionItems);

  return items;
}

export function parseContextMenuClickTarget(
  menuItemId: string | number,
): ParsedContextMenuClickTarget | null {
  if (typeof menuItemId !== 'string' || !menuItemId) return null;

  if (menuItemId === MENU_ID_CLIP_NOTE) {
    return { source: 'selection', targetType: 'note' };
  }
  if (menuItemId === MENU_ID_CLIP_TODO) {
    return { source: 'selection', targetType: 'todo' };
  }
  if (menuItemId === MENU_ID_ADD_PAGE) {
    return { source: 'page', targetType: 'page' };
  }
  if (menuItemId === MENU_ID_ADD_LINK) {
    return { source: 'link', targetType: 'page' };
  }
  if (menuItemId === MENU_ID_ADD_PAGE_DOCK) {
    return { source: 'page', targetType: 'dock' };
  }
  if (menuItemId === MENU_ID_ADD_LINK_DOCK) {
    return { source: 'link', targetType: 'dock' };
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_PAGE_FOLDER)) {
    const parsed = parseFolderMenuItemPayload(menuItemId.slice(MENU_PREFIX_ADD_PAGE_FOLDER.length));
    return parsed
      ? {
          source: 'page',
          targetType: 'folder',
          targetPageId: parsed.targetPageId,
          targetFolderId: parsed.targetFolderId,
        }
      : null;
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_LINK_FOLDER)) {
    const parsed = parseFolderMenuItemPayload(menuItemId.slice(MENU_PREFIX_ADD_LINK_FOLDER.length));
    return parsed
      ? {
          source: 'link',
          targetType: 'folder',
          targetPageId: parsed.targetPageId,
          targetFolderId: parsed.targetFolderId,
        }
      : null;
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_PAGE_TARGET)) {
    const pageId = menuItemId.slice(MENU_PREFIX_ADD_PAGE_TARGET.length).trim();
    return pageId ? { source: 'page', targetType: 'page', targetPageId: pageId } : null;
  }
  if (menuItemId.startsWith(MENU_PREFIX_ADD_LINK_TARGET)) {
    const pageId = menuItemId.slice(MENU_PREFIX_ADD_LINK_TARGET.length).trim();
    return pageId ? { source: 'link', targetType: 'page', targetPageId: pageId } : null;
  }

  return null;
}

export async function getPersistedContextMenuSignature(): Promise<string | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed(CONTEXT_MENU_SIGNATURE_SESSION_KEY);
  if (res.hasError) return null;
  const raw = res.data[CONTEXT_MENU_SIGNATURE_SESSION_KEY];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

export async function setPersistedContextMenuSignature(signature: string): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionSetAsync({
    [CONTEXT_MENU_SIGNATURE_SESSION_KEY]: signature,
  }).catch(() => {});
}

export async function clearPersistedContextMenuSignature(): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionRemoveAsync(CONTEXT_MENU_SIGNATURE_SESSION_KEY).catch(() => {});
}
