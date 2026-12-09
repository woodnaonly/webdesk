import { DEFAULT_DOCK } from '../data/defaultPresets.ts';
import { getWidgetRegistryEntry } from '../registry/widgetRegistry.ts';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  NoteItem,
  SystemAction,
  TodoItem,
  WidgetType,
} from '../types/index.ts';
import { createId } from './layout.ts';

export function canonicalUrlKey(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

export function normalizeFolderNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function normalizeTodoTextKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function stableConfigSignature(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableConfigSignature(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableConfigSignature(record[key])}`).join(',')}}`;
}

function parseUpdatedAtMs(raw?: string): number {
  if (!raw) return Number.NaN;
  return Date.parse(raw);
}

/**
 * Losslessly merge guest/local desktop customizations into remote config:
 * - Top-level links (deduplicated by canonical URL)
 * - Top-level widgets (deduplicated by widgetType + normalized config/id, respecting allowMultiple)
 * - Top-level system/tool items (deduplicated by action or canonical URL)
 * - Recursive folder merging (same-name folders merge children deduplicated by URL/action;
 *   unique local folders are preserved as whole folders)
 * - Custom dock items added locally (excluding unmodified default preset dock items)
 * - Lossless union of widgetData.todos (deduplicated by id + normalized text)
 *   and widgetData.notes (merged by id keeping newer updatedAt, appending new notes)
 */
export function buildMergedDesktopConfig(
  local: DesktopConfig,
  remote: DesktopConfig,
  defaultDock: readonly DockItem[] = DEFAULT_DOCK,
): DesktopConfig {
  const seenUrls = new Set<string>();
  const usedIds = new Set<string>();
  const seenTopLevelActions = new Set<SystemAction>();
  const existingWidgetsByType = new Map<WidgetType, Array<{ id: string; configSig: string }>>();

  const registerWidget = (item: DesktopItem) => {
    if (item.type !== 'widget' || !item.widgetType) return;
    let list = existingWidgetsByType.get(item.widgetType);
    if (!list) {
      list = [];
      existingWidgetsByType.set(item.widgetType, list);
    }
    list.push({
      id: item.id,
      configSig: stableConfigSignature(item.config),
    });
  };

  const registerExistingTree = (items: DesktopItem[], isTopLevel: boolean) => {
    for (const item of items) {
      usedIds.add(item.id);
      if (item.url) {
        const key = canonicalUrlKey(item.url);
        if (key) seenUrls.add(key);
      }
      if (isTopLevel && (item.type === 'system' || item.type === 'tool') && item.action) {
        seenTopLevelActions.add(item.action);
      }
      if (item.type === 'widget') {
        registerWidget(item);
      }
      if (item.children?.length) {
        registerExistingTree(item.children, false);
      }
    }
  };

  for (const page of remote.pages) {
    usedIds.add(page.id);
    registerExistingTree(page.items, true);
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
    const seenChildActions = new Set<SystemAction>();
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
      } else if (child.action && !seenChildActions.has(child.action)) {
        seenChildActions.add(child.action);
        kept.push({
          ...child,
          id: ensureUniqueId(child.id, child.type),
        });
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
      } else if (item.type === 'widget' && item.widgetType) {
        const existingList = existingWidgetsByType.get(item.widgetType) ?? [];
        const registryEntry = getWidgetRegistryEntry(item.widgetType);
        const allowMultiple = registryEntry?.allowMultiple ?? true;

        if (!allowMultiple && existingList.length > 0) {
          continue;
        }

        const configSig = stableConfigSignature(item.config);
        const isDuplicate = existingList.some(
          (entry) => entry.id === item.id || entry.configSig === configSig,
        );
        if (isDuplicate) {
          continue;
        }

        const mergedWidget: DesktopItem = {
          ...item,
          id: ensureUniqueId(item.id, `widget-${item.widgetType}`),
        };
        registerWidget(mergedWidget);
        extraTopLevelItems.push(mergedWidget);
      } else if (item.type === 'system' || item.type === 'tool') {
        if (item.action) {
          if (!seenTopLevelActions.has(item.action)) {
            seenTopLevelActions.add(item.action);
            extraTopLevelItems.push({
              ...item,
              id: ensureUniqueId(item.id, item.type),
            });
          }
        } else if (item.url) {
          const key = canonicalUrlKey(item.url);
          if (key && !seenUrls.has(key)) {
            seenUrls.add(key);
            extraTopLevelItems.push({
              ...item,
              id: ensureUniqueId(item.id, item.type),
            });
          }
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
  const remoteDockUrls = new Set(remote.dock.map((d) => canonicalUrlKey(d.url)).filter(Boolean));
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

  const mergedDock = extraDockItems.length > 0 ? [...remote.dock, ...extraDockItems] : remote.dock;

  // Losslessly merge todos: union deduplicated by id + normalized text
  const remoteTodos = Array.isArray(remote.widgetData?.todos) ? remote.widgetData.todos : [];
  const localTodos = Array.isArray(local.widgetData?.todos) ? local.widgetData.todos : [];
  const mergedTodos: TodoItem[] = remoteTodos.map((todo) => ({ ...todo }));
  const seenTodoIds = new Set(mergedTodos.map((todo) => todo.id));
  const seenTodoTexts = new Set(
    mergedTodos.map((todo) => normalizeTodoTextKey(todo.text)).filter(Boolean),
  );

  for (const localTodo of localTodos) {
    const textKey = normalizeTodoTextKey(localTodo.text);
    if (localTodo.id && seenTodoIds.has(localTodo.id)) continue;
    if (textKey && seenTodoTexts.has(textKey)) continue;

    const todoId = localTodo.id || createId('todo');
    seenTodoIds.add(todoId);
    if (textKey) seenTodoTexts.add(textKey);
    mergedTodos.push({
      ...localTodo,
      id: todoId,
    });
  }

  // Losslessly merge notes: merge by id keeping newer updatedAt, append unique local notes
  const remoteNotes = Array.isArray(remote.widgetData?.notes) ? remote.widgetData.notes : [];
  const localNotes = Array.isArray(local.widgetData?.notes) ? local.widgetData.notes : [];
  const mergedNotes: NoteItem[] = remoteNotes.map((note) => ({ ...note }));
  const noteIndexById = new Map<string, number>();
  mergedNotes.forEach((note, idx) => {
    if (note.id) {
      noteIndexById.set(note.id, idx);
    }
  });

  for (const localNote of localNotes) {
    const existingIdx = localNote.id ? noteIndexById.get(localNote.id) : undefined;
    if (existingIdx !== undefined) {
      const existingNote = mergedNotes[existingIdx];
      const localTs = parseUpdatedAtMs(localNote.updatedAt);
      const remoteTs = parseUpdatedAtMs(existingNote.updatedAt);
      if (Number.isFinite(localTs) && (!Number.isFinite(remoteTs) || localTs > remoteTs)) {
        mergedNotes[existingIdx] = { ...localNote };
      }
      continue;
    }

    const noteId = localNote.id || createId('note');
    noteIndexById.set(noteId, mergedNotes.length);
    mergedNotes.push({
      ...localNote,
      id: noteId,
    });
  }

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
