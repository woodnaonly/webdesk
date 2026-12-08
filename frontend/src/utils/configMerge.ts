import { DEFAULT_DOCK } from '../data/defaultPresets.ts';
import type { DesktopConfig, DesktopItem, DesktopPage, DockItem } from '../types/index.ts';
import { createId } from './layout.ts';

export function canonicalUrlKey(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

export function normalizeFolderNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Merge guest/local desktop customizations into remote config:
 * - Top-level links (deduplicated by canonical URL)
 * - Recursive folder merging (same-name folders merge children deduplicated by URL;
 *   unique local folders are preserved as whole folders)
 * - Custom dock items added locally (excluding unmodified default preset dock items)
 * - Non-empty local widgetData (todos / notes) preserved when remote todos / notes are empty
 */
export function buildMergedDesktopConfig(
  local: DesktopConfig,
  remote: DesktopConfig,
  defaultDock: readonly DockItem[] = DEFAULT_DOCK,
): DesktopConfig {
  const seenUrls = new Set<string>();
  const usedIds = new Set<string>();

  const registerExistingTree = (items: DesktopItem[]) => {
    for (const item of items) {
      usedIds.add(item.id);
      if (item.url) {
        const key = canonicalUrlKey(item.url);
        if (key) seenUrls.add(key);
      }
      if (item.children?.length) {
        registerExistingTree(item.children);
      }
    }
  };

  for (const page of remote.pages) {
    usedIds.add(page.id);
    registerExistingTree(page.items);
  }
  for (const dockItem of remote.dock) {
    usedIds.add(dockItem.id);
  }

  const ensureUniqueId = (preferredId: string, prefix: string): string => {
    if (preferredId && !usedIds.has(preferredId)) {
      usedIds.add(preferredId);
      return preferredId;
    }
    const fresh = createId(prefix);
    usedIds.add(fresh);
    return fresh;
  };

  // Clone remote pages so we can safely mutate folder children during recursive merge
  const cloneItemTree = (item: DesktopItem): DesktopItem => ({
    ...item,
    children: item.children ? item.children.map(cloneItemTree) : undefined,
  });

  const mergedPages: DesktopPage[] =
    remote.pages.length > 0
      ? remote.pages.map((p) => ({
          ...p,
          items: p.items.map(cloneItemTree),
        }))
      : [
          {
            id: ensureUniqueId('page-1', 'page'),
            name: '主页',
            items: [],
          },
        ];

  const findRemoteFolderByName = (
    items: DesktopItem[],
    folderNameKey: string,
  ): DesktopItem | null => {
    for (const item of items) {
      if (item.type === 'folder') {
        if (normalizeFolderNameKey(item.name) === folderNameKey) {
          return item;
        }
        if (item.children?.length) {
          const nested = findRemoteFolderByName(item.children, folderNameKey);
          if (nested) return nested;
        }
      }
    }
    return null;
  };

  const findExistingFolderAcrossPages = (folderName: string): DesktopItem | null => {
    const key = normalizeFolderNameKey(folderName);
    if (!key) return null;
    for (const page of mergedPages) {
      const found = findRemoteFolderByName(page.items, key);
      if (found) return found;
    }
    return null;
  };

  const extractUniqueFolderChildren = (children: DesktopItem[]): DesktopItem[] => {
    const kept: DesktopItem[] = [];
    for (const child of children) {
      if (child.type === 'folder') {
        const subChildren = extractUniqueFolderChildren(child.children ?? []);
        if (subChildren.length > 0 || (child.children?.length ?? 0) === 0) {
          kept.push({
            ...child,
            id: ensureUniqueId(child.id, 'folder'),
            children: subChildren,
          });
        }
      } else if (child.url) {
        const key = canonicalUrlKey(child.url);
        if (key && !seenUrls.has(key)) {
          seenUrls.add(key);
          kept.push({
            ...child,
            id: ensureUniqueId(child.id, child.type),
          });
        }
      }
    }
    return kept;
  };

  const mergeFolderIntoTarget = (sourceFolder: DesktopItem, targetFolder: DesktopItem) => {
    const targetChildren = targetFolder.children ? [...targetFolder.children] : [];
    const existingActions = new Set(
      targetChildren.map((c) => c.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
    );

    for (const child of sourceFolder.children ?? []) {
      if (child.type === 'folder') {
        const matchingSub = findRemoteFolderByName(
          targetChildren,
          normalizeFolderNameKey(child.name),
        );
        if (matchingSub) {
          mergeFolderIntoTarget(child, matchingSub);
        } else {
          const uniqueSubChildren = extractUniqueFolderChildren(child.children ?? []);
          if (uniqueSubChildren.length > 0 || (child.children?.length ?? 0) === 0) {
            targetChildren.push({
              ...child,
              id: ensureUniqueId(child.id, 'folder'),
              children: uniqueSubChildren,
            });
          }
        }
      } else if (child.url) {
        const key = canonicalUrlKey(child.url);
        if (key && !seenUrls.has(key)) {
          seenUrls.add(key);
          targetChildren.push({
            ...child,
            id: ensureUniqueId(child.id, child.type),
            size: '1x1',
          });
        }
      } else if (child.action && !existingActions.has(child.action)) {
        existingActions.add(child.action);
        targetChildren.push({
          ...child,
          id: ensureUniqueId(child.id, child.type),
          size: '1x1',
        });
      }
    }

    targetFolder.children = targetChildren;
  };

  const extraTopLevelItems: DesktopItem[] = [];

  for (const localPage of local.pages) {
    for (const item of localPage.items) {
      if (item.type === 'folder') {
        const existingFolder = findExistingFolderAcrossPages(item.name);
        if (existingFolder) {
          mergeFolderIntoTarget(item, existingFolder);
        } else {
          const uniqueChildren = extractUniqueFolderChildren(item.children ?? []);
          if (uniqueChildren.length > 0 || (item.children?.length ?? 0) === 0) {
            extraTopLevelItems.push({
              ...item,
              id: ensureUniqueId(item.id, 'folder'),
              children: uniqueChildren,
            });
          }
        }
      } else if (item.type === 'link' && item.url) {
        const key = canonicalUrlKey(item.url);
        if (key && !seenUrls.has(key)) {
          seenUrls.add(key);
          extraTopLevelItems.push({
            ...item,
            id: ensureUniqueId(item.id, 'link'),
          });
        }
      }
    }
  }

  if (extraTopLevelItems.length > 0) {
    mergedPages[0] = {
      ...mergedPages[0],
      items: [...mergedPages[0].items, ...extraTopLevelItems],
    };
  }

  // Merge custom dock items from local
  const defaultDockIds = new Set(defaultDock.map((d) => d.id));
  const defaultDockUrlKeys = new Set(
    defaultDock.map((d) => canonicalUrlKey(d.url)).filter(Boolean),
  );
  const remoteDockUrls = new Set(
    remote.dock.map((d) => canonicalUrlKey(d.url)).filter(Boolean),
  );
  const remoteDockActions = new Set(
    remote.dock.map((d) => d.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
  );
  const remoteDockIds = new Set(remote.dock.map((d) => d.id));

  const extraDockItems: DockItem[] = [];
  for (const dockItem of local.dock) {
    const urlKey = canonicalUrlKey(dockItem.url);
    const isUnmodifiedPreset =
      remote.dock.length > 0 &&
      (defaultDockIds.has(dockItem.id) || (urlKey !== '' && defaultDockUrlKeys.has(urlKey)));
    if (isUnmodifiedPreset) continue;

    if (dockItem.id && remoteDockIds.has(dockItem.id)) continue;
    if (urlKey && remoteDockUrls.has(urlKey)) continue;
    if (dockItem.action && remoteDockActions.has(dockItem.action)) continue;

    if (urlKey) remoteDockUrls.add(urlKey);
    if (dockItem.action) remoteDockActions.add(dockItem.action);

    extraDockItems.push({
      ...dockItem,
      id: ensureUniqueId(dockItem.id, 'dock'),
    });
  }

  const mergedDock =
    extraDockItems.length > 0 ? [...remote.dock, ...extraDockItems] : remote.dock;

  // Preserve non-empty local todos / notes when remote widgetData lists are empty
  const remoteTodos = Array.isArray(remote.widgetData?.todos) ? remote.widgetData.todos : [];
  const localTodos = Array.isArray(local.widgetData?.todos) ? local.widgetData.todos : [];
  const mergedTodos =
    remoteTodos.length === 0 && localTodos.length > 0 ? localTodos : remoteTodos;

  const remoteNotes = Array.isArray(remote.widgetData?.notes) ? remote.widgetData.notes : [];
  const localNotes = Array.isArray(local.widgetData?.notes) ? local.widgetData.notes : [];
  const mergedNotes =
    remoteNotes.length === 0 && localNotes.length > 0 ? localNotes : remoteNotes;

  return {
    ...remote,
    pages: mergedPages,
    dock: mergedDock,
    widgetData: {
      ...remote.widgetData,
      todos: mergedTodos,
      notes: mergedNotes,
    },
  };
}
