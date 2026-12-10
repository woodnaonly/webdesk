import { t } from '../../../i18n/core.ts';
import type { DesktopItem, DockItem, ItemSize } from '../../../types/index.ts';
import { sanitizeFreePosition } from '../../../utils/freeLayout.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import { normalizeDesktopItemMetadata } from '../configSanitizer.ts';
import {
  cloneItemTreeWithFreshIds,
  computeMergedFolderPageItems,
  findItemByIdInPages,
} from '../itemTreeHelpers.ts';
import {
  closeOpenFolderIfAutoDestroyed,
  type DesktopRuntimeRefs,
  type DesktopSliceCreator,
  type DesktopStoreState,
} from './types.ts';

export type ItemsAndFoldersSlice = Pick<
  DesktopStoreState,
  | 'addItemToDesktop'
  | 'addItemsToDesktop'
  | 'updateItem'
  | 'removeItem'
  | 'resizeItem'
  | 'reorderItems'
  | 'moveItemToPage'
  | 'mergeItemsIntoFolder'
  | 'mergeItemsToFolder'
  | 'addItemToFolder'
  | 'moveItemToFolder'
  | 'moveItemToNewFolder'
  | 'removeItemFromFolder'
  | 'reorderFolderChildren'
  | 'moveItemOutOfFolder'
  | 'moveItemBetweenGridAndDock'
  | 'dissolveFolder'
  | 'createEmptyFolder'
  | 'renameFolder'
  | 'duplicateItem'
  | 'batchMoveItems'
  | 'batchMoveItemsToFolder'
  | 'batchGroupIntoFolder'
  | 'batchRemoveItems'
  | 'sortCurrentPageItems'
>;

const ITEM_TYPE_SORT_ORDER: Record<DesktopItem['type'], number> = {
  folder: 0,
  widget: 1,
  link: 2,
  tool: 3,
  system: 4,
};

export function createItemsAndFoldersSlice(
  _refs: DesktopRuntimeRefs,
): DesktopSliceCreator<ItemsAndFoldersSlice> {
  return (set, get) => {
    const performMergeItems = (
      pageIndex: number,
      sourceId: string,
      targetId: string,
      folderName = '新建文件夹',
    ) => {
      const prevState = get();
      const page = prevState.pages[pageIndex];
      if (!page) return;
      const source = page.items.find((i) => i.id === sourceId);
      const target = page.items.find((i) => i.id === targetId);
      const nextItems = computeMergedFolderPageItems(page.items, sourceId, targetId, folderName);
      if (!nextItems || !source || !target) return;

      let undoLabel = `合并为文件夹「${folderName}」`;
      let toastMessage = `已合并为「${folderName}」`;
      if (source.type === 'folder' && target.type === 'folder') {
        undoLabel = `合并文件夹「${source.name}」到「${target.name}」`;
        toastMessage = `已合并文件夹到「${target.name}」`;
      } else if (target.type === 'folder') {
        undoLabel = `移入「${source.name}」到「${target.name}」`;
        toastMessage = `已移入「${target.name}」`;
      } else if (source.type === 'folder') {
        undoLabel = `收纳「${target.name}」进「${source.name}」`;
        toastMessage = `已收纳进「${source.name}」`;
      }

      get().pushUndoSnapshot(undoLabel);
      set((state) => {
        const currentPageData = state.pages[pageIndex];
        if (!currentPageData) return state;
        const computed = computeMergedFolderPageItems(
          currentPageData.items,
          sourceId,
          targetId,
          folderName,
        );
        if (!computed) return state;
        const pages = state.pages.map((p, idx) =>
          idx === pageIndex ? { ...p, items: computed } : p,
        );
        return { pages };
      });
      persistAndScheduleSync();
      get().notifyUndoableAction(toastMessage);
    };

    return {
      addItemToDesktop: (item, pageIndex) => {
        const targetIdx = pageIndex ?? get().currentPage;
        const created: DesktopItem = normalizeDesktopItemMetadata({
          ...item,
          id: item.id || createId(item.type),
        });
        set((state) => {
          const safeIdx = Math.max(0, Math.min(targetIdx, state.pages.length - 1));
          const pages = state.pages.map((page, idx) =>
            idx === safeIdx ? { ...page, items: [...page.items, created] } : page,
          );
          return { pages };
        });
        persistAndScheduleSync();
        return created;
      },

      addItemsToDesktop: (items, targetPageIndex) => {
        if (!Array.isArray(items) || items.length === 0) return;
        const targetIdx = targetPageIndex ?? get().currentPage;
        const prepared: DesktopItem[] = items.map((item) =>
          normalizeDesktopItemMetadata({
            ...item,
            id: item.id || createId(item.type),
            size: item.size || '1x1',
          }),
        );

        set((state) => {
          const safeIdx = Math.max(0, Math.min(targetIdx, state.pages.length - 1));
          const pages = state.pages.map((page, idx) =>
            idx === safeIdx ? { ...page, items: [...page.items, ...prepared] } : page,
          );
          return { pages };
        });
        persistAndScheduleSync();
      },

      updateItem: (itemId, patch, pageIndex) => {
        if (pageIndex === -1) {
          get().updateDockItem(itemId, {
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.url !== undefined ? { url: patch.url } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
            ...(patch.iconText !== undefined ? { iconText: patch.iconText } : {}),
            ...(patch.bgColor !== undefined ? { bgColor: patch.bgColor } : {}),
            ...(patch.action !== undefined ? { action: patch.action } : {}),
          });
          return;
        }
        set((state) => {
          const updateList = (items: DesktopItem[]): DesktopItem[] =>
            items.map((item) => {
              if (item.id === itemId) {
                return normalizeDesktopItemMetadata({ ...item, ...patch });
              }
              if (item.type === 'folder' && item.children) {
                return { ...item, children: updateList(item.children) };
              }
              return item;
            });

          const pages = state.pages.map((page, idx) =>
            pageIndex === undefined || idx === pageIndex
              ? { ...page, items: updateList(page.items) }
              : page,
          );
          return { pages };
        });
        persistAndScheduleSync();
      },

      removeItem: (itemId, pageIndex) => {
        if (pageIndex === -1) {
          get().removeDockItem(itemId);
          return;
        }
        const prevState = get();
        const targetItem = findItemByIdInPages(prevState.pages, itemId, pageIndex);
        if (!targetItem) return;

        const childCount = targetItem.type === 'folder' ? (targetItem.children?.length ?? 0) : 0;
        const label =
          targetItem.type === 'folder'
            ? `删除文件夹「${targetItem.name}」`
            : `删除「${targetItem.name}」`;
        get().pushUndoSnapshot(label);

        const destroyedFolders = new Set<string>();

        set((state) => {
          const filterList = (items: DesktopItem[]): DesktopItem[] =>
            items
              .filter((item) => item.id !== itemId)
              .map((item) => {
                if (item.type === 'folder' && item.children) {
                  const nextChildren = item.children.filter((c) => c.id !== itemId);
                  return { ...item, children: nextChildren };
                }
                return item;
              })
              .filter((item) => {
                if (
                  item.type === 'folder' &&
                  Array.isArray(item.children) &&
                  item.children.length === 0 &&
                  targetItem.id !== item.id
                ) {
                  const hadChild = state.pages.some((p) =>
                    p.items.some((orig) => orig.id === item.id && (orig.children?.length ?? 0) > 0),
                  );
                  if (hadChild) {
                    destroyedFolders.add(item.id);
                    return false;
                  }
                }
                return true;
              });

          const pages = state.pages.map((page, idx) =>
            pageIndex === undefined || idx === pageIndex
              ? { ...page, items: filterList(page.items) }
              : page,
          );
          return { pages };
        });
        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();

        const message =
          targetItem.type === 'folder'
            ? `已删除文件夹「${targetItem.name}」${childCount > 0 ? `（含 ${childCount} 个图标）` : ''}`
            : `已删除「${targetItem.name}」`;

        get().notifyUndoableAction(message);
      },

      resizeItem: (itemId, size, pageIndex) => {
        get().updateItem(itemId, { size }, pageIndex);
      },

      reorderItems: (pageIndex, fromIndex, toIndex) => {
        if (fromIndex === toIndex) return;
        set((state) => {
          const page = state.pages[pageIndex];
          if (!page) return state;
          if (
            fromIndex < 0 ||
            fromIndex >= page.items.length ||
            toIndex < 0 ||
            toIndex >= page.items.length
          ) {
            return state;
          }
          const nextItems = [...page.items];
          const [moved] = nextItems.splice(fromIndex, 1);
          nextItems.splice(toIndex, 0, moved);
          const pages = state.pages.map((p, idx) =>
            idx === pageIndex ? { ...p, items: nextItems } : p,
          );
          return { pages };
        });
        persistAndScheduleSync();
      },

      moveItemToPage: (itemId: string, pageOrFromIndex: number, maybeToPageIndex?: number) => {
        const destroyedFolders = new Set<string>();

        set((state) => {
          let fromPageIndex = -1;
          let sourceFolderId: string | null = null;
          let movingItem: DesktopItem | null = null;
          const toPageIndex = maybeToPageIndex !== undefined ? maybeToPageIndex : pageOrFromIndex;

          if (toPageIndex < 0 || toPageIndex >= state.pages.length) {
            return state;
          }

          const searchPages =
            maybeToPageIndex !== undefined ? [pageOrFromIndex] : state.pages.map((_, i) => i);

          for (const pIdx of searchPages) {
            const p = state.pages[pIdx];
            if (!p) continue;
            const topHit = p.items.find((it) => it.id === itemId);
            if (topHit) {
              fromPageIndex = pIdx;
              movingItem = topHit;
              break;
            }
            for (const it of p.items) {
              if (it.type === 'folder' && it.children) {
                const childHit = it.children.find((c) => c.id === itemId);
                if (childHit) {
                  fromPageIndex = pIdx;
                  sourceFolderId = it.id;
                  movingItem = { ...childHit, size: '1x1' };
                  break;
                }
              }
            }
            if (movingItem) break;
          }

          if (!movingItem || fromPageIndex === -1) return state;
          if (fromPageIndex === toPageIndex && !sourceFolderId) return state;

          const pages = state.pages.map((p, idx) => {
            let nextItems = p.items;

            if (idx === fromPageIndex) {
              if (sourceFolderId) {
                nextItems = nextItems
                  .map((it) => {
                    if (it.id === sourceFolderId && it.type === 'folder') {
                      const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                      if (remaining.length === 0) {
                        destroyedFolders.add(it.id);
                      }
                      return { ...it, children: remaining };
                    }
                    return it;
                  })
                  .filter((it) => !destroyedFolders.has(it.id));
              } else {
                nextItems = nextItems.filter((it) => it.id !== itemId);
              }
            }

            if (idx === toPageIndex) {
              const relocated: DesktopItem =
                fromPageIndex !== toPageIndex ? { ...movingItem, freePos: undefined } : movingItem;
              nextItems = [...nextItems, relocated];
            }

            return nextItems === p.items ? p : { ...p, items: nextItems };
          });

          return { pages, currentPage: toPageIndex };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
      },

      mergeItemsIntoFolder: (pageIndex, sourceId, targetId, folderName = '新建文件夹') => {
        performMergeItems(pageIndex, sourceId, targetId, folderName);
      },

      mergeItemsToFolder: (arg0: number | string, arg1: string, arg2?: string, arg3?: string) => {
        if (typeof arg0 === 'number') {
          performMergeItems(arg0, arg1, arg2 ?? '', arg3 ?? '新建文件夹');
        } else {
          const pages = get().pages;
          const detectedPageIdx = pages.findIndex((p) =>
            p.items.some((it) => it.id === arg0 || it.id === arg1),
          );
          performMergeItems(
            detectedPageIdx >= 0 ? detectedPageIdx : get().currentPage,
            arg0,
            arg1,
            arg2 ?? '新建文件夹',
          );
        }
      },

      addItemToFolder: (folderId, item, pageIndex) => {
        const child: DesktopItem = normalizeDesktopItemMetadata({
          ...item,
          id: item.id || createId(item.type),
          size: '1x1',
        });
        set((state) => {
          const pages = state.pages.map((page, idx) => {
            if (pageIndex !== undefined && idx !== pageIndex) return page;
            return {
              ...page,
              items: page.items.map((it) =>
                it.id === folderId && it.type === 'folder'
                  ? { ...it, children: [...(it.children ?? []), child] }
                  : it,
              ),
            };
          });
          return { pages };
        });
        persistAndScheduleSync();
      },

      moveItemToFolder: (itemId, targetFolderId, options) => {
        if (!itemId || !targetFolderId || itemId === targetFolderId) return false;
        const prevState = get();

        let targetPageIdx = -1;
        let targetFolder: DesktopItem | undefined;
        for (let idx = 0; idx < prevState.pages.length; idx += 1) {
          const found = prevState.pages[idx].items.find(
            (it) => it.id === targetFolderId && it.type === 'folder',
          );
          if (found) {
            targetPageIdx = idx;
            targetFolder = found;
            break;
          }
        }
        if (!targetFolder || targetPageIdx === -1) return false;

        let sourcePageIdx = -1;
        let sourceFolderId: string | null = null;
        let sourceItem: DesktopItem | null = null;
        let fromDock = false;

        if (!options?.fromDock) {
          for (let pIdx = 0; pIdx < prevState.pages.length; pIdx += 1) {
            const p = prevState.pages[pIdx];
            const topHit = p.items.find((it) => it.id === itemId);
            if (topHit) {
              sourcePageIdx = pIdx;
              sourceItem = topHit;
              break;
            }
            for (const it of p.items) {
              if (it.type === 'folder' && it.children) {
                const childHit = it.children.find((c) => c.id === itemId);
                if (childHit) {
                  sourcePageIdx = pIdx;
                  sourceFolderId = it.id;
                  sourceItem = childHit;
                  break;
                }
              }
            }
            if (sourceItem) break;
          }
        }

        if (!sourceItem) {
          const dockHit = prevState.dock.find((d) => d.id === itemId);
          if (dockHit) {
            fromDock = true;
            sourceItem = normalizeDesktopItemMetadata({
              id: dockHit.id,
              type: dockHit.type,
              name: dockHit.name,
              size: '1x1',
              url: dockHit.url,
              icon: dockHit.icon,
              iconText: dockHit.iconText,
              bgColor: dockHit.bgColor,
              action: dockHit.action,
            });
          }
        }

        if (!sourceItem || sourceItem.type === 'widget') return false;
        if (sourceFolderId === targetFolderId) return false;

        const incomingChildren: DesktopItem[] =
          sourceItem.type === 'folder'
            ? (sourceItem.children ?? []).map((c) => ({ ...c, size: '1x1' as ItemSize }))
            : [{ ...sourceItem, size: '1x1' as ItemSize }];

        const undoLabel =
          sourceItem.type === 'folder'
            ? `合并文件夹「${sourceItem.name}」到「${targetFolder.name}」`
            : `移入「${sourceItem.name}」到「${targetFolder.name}」`;
        get().pushUndoSnapshot(undoLabel);

        const destroyedFolders = new Set<string>();

        set((state) => {
          const pages = state.pages.map((page, idx) => {
            let nextItems = page.items;

            if (!fromDock && idx === sourcePageIdx) {
              if (sourceFolderId) {
                nextItems = nextItems
                  .map((it) => {
                    if (it.id === sourceFolderId && it.type === 'folder') {
                      const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                      if (remaining.length === 0) {
                        destroyedFolders.add(it.id);
                      }
                      return { ...it, children: remaining };
                    }
                    return it;
                  })
                  .filter((it) => !destroyedFolders.has(it.id));
              } else {
                nextItems = nextItems.filter((it) => it.id !== itemId);
              }
            }

            if (idx === targetPageIdx) {
              nextItems = nextItems.map((it) => {
                if (it.id === targetFolderId && it.type === 'folder') {
                  const existingIds = new Set((it.children ?? []).map((c) => c.id));
                  const dedupedIncoming = incomingChildren.filter((c) => !existingIds.has(c.id));
                  return {
                    ...it,
                    children: [...(it.children ?? []), ...dedupedIncoming],
                  };
                }
                return it;
              });
            }

            return nextItems === page.items ? page : { ...page, items: nextItems };
          });

          return {
            pages,
            ...(fromDock ? { dock: state.dock.filter((d) => d.id !== itemId) } : {}),
          };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();

        const toastMsg =
          sourceItem.type === 'folder'
            ? `已合并文件夹到「${targetFolder.name}」`
            : `已将「${sourceItem.name}」移入「${targetFolder.name}」`;
        get().notifyUndoableAction(toastMsg);
        return true;
      },

      moveItemToNewFolder: (itemId, folderName = '新建文件夹', targetPageIndex, options) => {
        if (!itemId) return null;
        const prevState = get();

        let sourcePageIdx = -1;
        let sourceFolderId: string | null = null;
        let sourceItem: DesktopItem | null = null;
        let fromDock = false;

        if (!options?.fromDock) {
          for (let pIdx = 0; pIdx < prevState.pages.length; pIdx += 1) {
            const p = prevState.pages[pIdx];
            const topHit = p.items.find((it) => it.id === itemId);
            if (topHit) {
              sourcePageIdx = pIdx;
              sourceItem = topHit;
              break;
            }
            for (const it of p.items) {
              if (it.type === 'folder' && it.children) {
                const childHit = it.children.find((c) => c.id === itemId);
                if (childHit) {
                  sourcePageIdx = pIdx;
                  sourceFolderId = it.id;
                  sourceItem = childHit;
                  break;
                }
              }
            }
            if (sourceItem) break;
          }
        }

        if (!sourceItem) {
          const dockHit = prevState.dock.find((d) => d.id === itemId);
          if (dockHit) {
            fromDock = true;
            sourceItem = normalizeDesktopItemMetadata({
              id: dockHit.id,
              type: dockHit.type,
              name: dockHit.name,
              size: '1x1',
              url: dockHit.url,
              icon: dockHit.icon,
              iconText: dockHit.iconText,
              bgColor: dockHit.bgColor,
              action: dockHit.action,
            });
          }
        }

        if (!sourceItem || sourceItem.type === 'widget' || sourceItem.type === 'folder') {
          return null;
        }

        const resolvedPageIdx = Math.max(
          0,
          Math.min(
            targetPageIndex ?? (sourcePageIdx >= 0 ? sourcePageIdx : prevState.currentPage),
            Math.max(0, prevState.pages.length - 1),
          ),
        );
        const resolvedName = folderName.trim() || '新建文件夹';
        const newFolder: DesktopItem = normalizeDesktopItemMetadata({
          id: createId('folder'),
          type: 'folder',
          name: resolvedName,
          size: '1x1',
          children: [{ ...sourceItem, size: '1x1' as ItemSize }],
        });

        get().pushUndoSnapshot(`新建文件夹「${resolvedName}」并移入「${sourceItem.name}」`);
        const destroyedFolders = new Set<string>();

        set((state) => {
          const pages = state.pages.map((page, idx) => {
            let nextItems = page.items;
            const replaceInPlace =
              !fromDock && !sourceFolderId && idx === sourcePageIdx && idx === resolvedPageIdx;

            if (replaceInPlace) {
              nextItems = nextItems.map((it) => (it.id === itemId ? newFolder : it));
              return { ...page, items: nextItems };
            }

            if (!fromDock && idx === sourcePageIdx) {
              if (sourceFolderId) {
                nextItems = nextItems
                  .map((it) => {
                    if (it.id === sourceFolderId && it.type === 'folder') {
                      const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                      if (remaining.length === 0) {
                        destroyedFolders.add(it.id);
                      }
                      return { ...it, children: remaining };
                    }
                    return it;
                  })
                  .filter((it) => !destroyedFolders.has(it.id));
              } else {
                nextItems = nextItems.filter((it) => it.id !== itemId);
              }
            }

            if (idx === resolvedPageIdx) {
              nextItems = [...nextItems, newFolder];
            }

            return nextItems === page.items ? page : { ...page, items: nextItems };
          });

          return {
            pages,
            ...(fromDock ? { dock: state.dock.filter((d) => d.id !== itemId) } : {}),
          };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
        get().notifyUndoableAction(`已新建文件夹「${resolvedName}」并移入「${sourceItem.name}」`);
        return newFolder;
      },

      removeItemFromFolder: (folderId, childId, moveToDesktop = false, pageIndex) => {
        const prevState = get();
        let deletedChild: DesktopItem | undefined;
        for (let idx = 0; idx < prevState.pages.length; idx += 1) {
          if (pageIndex !== undefined && idx !== pageIndex) continue;
          const folder = prevState.pages[idx].items.find(
            (it) => it.id === folderId && it.type === 'folder',
          );
          if (folder) {
            deletedChild = folder.children?.find((c) => c.id === childId);
            if (deletedChild) break;
          }
        }
        if (!deletedChild) return;

        if (!moveToDesktop) {
          get().pushUndoSnapshot(`删除「${deletedChild.name}」`);
        }

        const destroyedFolders = new Set<string>();

        set((state) => {
          const pages = state.pages.map((page, idx) => {
            if (pageIndex !== undefined && idx !== pageIndex) return page;
            const folder = page.items.find((it) => it.id === folderId && it.type === 'folder');
            if (!folder) return page;
            const extracted = folder.children?.find((c) => c.id === childId);
            const remainingChildren = (folder.children ?? []).filter((c) => c.id !== childId);

            let nextItems: DesktopItem[];
            if (remainingChildren.length === 0) {
              destroyedFolders.add(folderId);
              nextItems = page.items.filter((it) => it.id !== folderId);
            } else {
              nextItems = page.items.map((it) =>
                it.id === folderId ? { ...it, children: remainingChildren } : it,
              );
            }

            if (moveToDesktop && extracted) {
              nextItems = [...nextItems, { ...extracted, size: '1x1' }];
            }
            return { ...page, items: nextItems };
          });
          return { pages };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();

        if (!moveToDesktop) {
          get().notifyUndoableAction(`已删除「${deletedChild.name}」`);
        }
      },

      reorderFolderChildren: (folderId, activeId, overId) => {
        if (!activeId || !overId || activeId === overId) return;
        set((state) => {
          let changed = false;
          const pages = state.pages.map((page) => {
            const folderIdx = page.items.findIndex(
              (it) => it.id === folderId && it.type === 'folder',
            );
            if (folderIdx === -1) return page;

            const folder = page.items[folderIdx];
            const children = folder.children ?? [];
            const fromIdx = children.findIndex((c) => c.id === activeId);
            const toIdx = children.findIndex((c) => c.id === overId);
            if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return page;

            changed = true;
            const nextChildren = [...children];
            const [moved] = nextChildren.splice(fromIdx, 1);
            nextChildren.splice(toIdx, 0, moved);

            const nextItems = page.items.map((it, i) =>
              i === folderIdx ? { ...it, children: nextChildren } : it,
            );
            return { ...page, items: nextItems };
          });
          return changed ? { pages } : state;
        });
        persistAndScheduleSync();
      },

      moveItemOutOfFolder: (folderId, childId, targetPageIndex, freePos) => {
        const destroyedFolders = new Set<string>();
        const safeFreePos = sanitizeFreePosition(freePos);

        set((state) => {
          let folderPageIdx = -1;
          let extractedChild: DesktopItem | undefined;

          for (let i = 0; i < state.pages.length; i += 1) {
            const folder = state.pages[i].items.find(
              (it) => it.id === folderId && it.type === 'folder',
            );
            if (folder) {
              extractedChild = folder.children?.find((c) => c.id === childId);
              if (extractedChild) {
                folderPageIdx = i;
                break;
              }
            }
          }

          if (!extractedChild || folderPageIdx === -1) return state;

          const destPageIdx =
            targetPageIndex !== undefined
              ? Math.max(0, Math.min(targetPageIndex, state.pages.length - 1))
              : folderPageIdx;

          const pages = state.pages.map((page, idx) => {
            let nextItems = page.items;

            if (idx === folderPageIdx) {
              const folder = nextItems.find((it) => it.id === folderId && it.type === 'folder');
              if (folder) {
                const remaining = (folder.children ?? []).filter((c) => c.id !== childId);
                if (remaining.length === 0) {
                  destroyedFolders.add(folderId);
                  nextItems = nextItems.filter((it) => it.id !== folderId);
                } else {
                  nextItems = nextItems.map((it) =>
                    it.id === folderId ? { ...it, children: remaining } : it,
                  );
                }
              }
            }

            if (idx === destPageIdx) {
              nextItems = [
                ...nextItems,
                {
                  ...extractedChild,
                  size: '1x1' as ItemSize,
                  ...(safeFreePos ? { freePos: safeFreePos } : { freePos: undefined }),
                },
              ];
            }

            return nextItems === page.items ? page : { ...page, items: nextItems };
          });

          return { pages };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
      },

      moveItemBetweenGridAndDock: (itemId, direction, targetIndex, freePos) => {
        const destroyedFolders = new Set<string>();
        const safeFreePos = sanitizeFreePosition(freePos);

        set((state) => {
          if (direction === 'toDock') {
            let sourceItem: DesktopItem | null = null;
            let sourcePageIdx = -1;
            let sourceFolderId: string | null = null;

            for (let pIdx = 0; pIdx < state.pages.length; pIdx += 1) {
              const page = state.pages[pIdx];
              const top = page.items.find((it) => it.id === itemId);
              if (top) {
                sourceItem = top;
                sourcePageIdx = pIdx;
                break;
              }
              for (const it of page.items) {
                if (it.type === 'folder' && it.children) {
                  const child = it.children.find((c) => c.id === itemId);
                  if (child) {
                    sourceItem = child;
                    sourcePageIdx = pIdx;
                    sourceFolderId = it.id;
                    break;
                  }
                }
              }
              if (sourceItem) break;
            }

            if (
              !sourceItem ||
              sourcePageIdx === -1 ||
              (sourceItem.type !== 'link' &&
                sourceItem.type !== 'system' &&
                sourceItem.type !== 'tool')
            ) {
              return state;
            }

            const newDockItem: DockItem = {
              id: sourceItem.id,
              type: sourceItem.type,
              name: sourceItem.name,
              url: sourceItem.url,
              icon: sourceItem.icon,
              iconText: sourceItem.iconText,
              bgColor: sourceItem.bgColor,
              action: sourceItem.action,
            };

            const pages = state.pages.map((p, idx) => {
              if (idx !== sourcePageIdx) return p;
              if (sourceFolderId) {
                const nextItems = p.items
                  .map((it) => {
                    if (it.id === sourceFolderId && it.type === 'folder') {
                      const remaining = (it.children ?? []).filter((c) => c.id !== itemId);
                      if (remaining.length === 0) {
                        destroyedFolders.add(it.id);
                      }
                      return { ...it, children: remaining };
                    }
                    return it;
                  })
                  .filter((it) => !destroyedFolders.has(it.id));
                return { ...p, items: nextItems };
              }
              return { ...p, items: p.items.filter((it) => it.id !== itemId) };
            });

            const filteredDock = state.dock.filter((d) => d.id !== newDockItem.id);
            const nextDock = [...filteredDock];
            if (targetIndex !== undefined && Number.isFinite(targetIndex)) {
              const insertIdx = Math.max(0, Math.min(Math.round(targetIndex), nextDock.length));
              nextDock.splice(insertIdx, 0, newDockItem);
            } else {
              nextDock.push(newDockItem);
            }

            return { pages, dock: nextDock };
          }

          // direction === 'toGrid'
          const dockItem = state.dock.find((d) => d.id === itemId);
          if (!dockItem) return state;

          const gridItem: DesktopItem = {
            id: dockItem.id,
            type: dockItem.type,
            name: dockItem.name,
            size: '1x1',
            url: dockItem.url,
            icon: dockItem.icon,
            iconText: dockItem.iconText,
            bgColor: dockItem.bgColor,
            action: dockItem.action,
            ...(safeFreePos ? { freePos: safeFreePos } : {}),
          };

          const safePageIdx = Math.max(0, Math.min(state.currentPage, state.pages.length - 1));
          const pages = state.pages.map((p, idx) => {
            if (idx !== safePageIdx) return p;
            const withoutDup = p.items.filter((it) => it.id !== gridItem.id);
            const nextItems = [...withoutDup];
            if (targetIndex !== undefined && Number.isFinite(targetIndex)) {
              const insertIdx = Math.max(0, Math.min(Math.round(targetIndex), nextItems.length));
              nextItems.splice(insertIdx, 0, gridItem);
            } else {
              nextItems.push(gridItem);
            }
            return { ...p, items: nextItems };
          });

          return {
            pages,
            dock: state.dock.filter((d) => d.id !== itemId),
          };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
      },

      dissolveFolder: (folderId, pageIndex) => {
        const prevState = get();
        const targetFolder = findItemByIdInPages(prevState.pages, folderId, pageIndex);
        if (targetFolder?.type !== 'folder') return;

        get().pushUndoSnapshot(`解散文件夹「${targetFolder.name}」`);
        const destroyedFolders = new Set<string>([folderId]);
        set((state) => {
          const pages = state.pages.map((page, idx) => {
            if (pageIndex !== undefined && idx !== pageIndex) return page;
            const folderIndex = page.items.findIndex(
              (it) => it.id === folderId && it.type === 'folder',
            );
            if (folderIndex === -1) return page;
            const folder = page.items[folderIndex];
            const released = (folder.children ?? []).map((c) => ({
              ...c,
              size: '1x1' as ItemSize,
            }));
            const nextItems = [...page.items];
            nextItems.splice(folderIndex, 1, ...released);
            return { ...page, items: nextItems };
          });
          return { pages };
        });
        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
        get().notifyUndoableAction(t('contextMenu.toastDissolved', { name: targetFolder.name }));
      },

      createEmptyFolder: (name = '新建文件夹', pageIndex) => {
        return get().addItemToDesktop(
          {
            type: 'folder',
            name,
            size: '1x1',
            children: [],
          },
          pageIndex,
        );
      },

      renameFolder: (folderId, name, pageIndex) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        get().updateItem(folderId, { name: trimmed }, pageIndex);
      },

      duplicateItem: (itemId, pageIndex) => {
        const state = get();
        let created: DesktopItem | null = null;
        const nextPages = state.pages.map((page, idx) => {
          if (pageIndex !== undefined && idx !== pageIndex) return page;
          const topIdx = page.items.findIndex((it) => it.id === itemId);
          if (topIdx !== -1) {
            const source = page.items[topIdx];
            const clonedBase = cloneItemTreeWithFreshIds(source);
            const cloned = normalizeDesktopItemMetadata({
              ...clonedBase,
              name: `${source.name} 副本`,
              freePos: source.freePos
                ? {
                    ...source.freePos,
                    x: source.freePos.x + 28,
                  }
                : undefined,
            });
            created = cloned;
            const nextItems = [...page.items];
            nextItems.splice(topIdx + 1, 0, cloned);
            return { ...page, items: nextItems };
          }
          let updatedInFolder = false;
          const mappedItems = page.items.map((it) => {
            if (it.type !== 'folder' || !it.children) return it;
            const childIdx = it.children.findIndex((c) => c.id === itemId);
            if (childIdx === -1) return it;
            const source = it.children[childIdx];
            const cloned = normalizeDesktopItemMetadata({
              ...cloneItemTreeWithFreshIds(source),
              name: `${source.name} 副本`,
              size: '1x1',
            });
            created = cloned;
            updatedInFolder = true;
            const nextChildren = [...it.children];
            nextChildren.splice(childIdx + 1, 0, cloned);
            return { ...it, children: nextChildren };
          });
          return updatedInFolder ? { ...page, items: mappedItems } : page;
        });

        if (!created) return null;
        set({ pages: nextPages });
        persistAndScheduleSync();
        return created;
      },

      batchMoveItems: (itemIds, targetPageIndex) => {
        const idSet = new Set(itemIds);
        if (idSet.size === 0) return 0;
        const state = get();
        if (targetPageIndex < 0 || targetPageIndex >= state.pages.length) return 0;

        const moving: DesktopItem[] = [];
        const nextPages = state.pages.map((page, idx) => {
          if (idx === targetPageIndex) return page;
          const remaining: DesktopItem[] = [];
          for (const item of page.items) {
            if (idSet.has(item.id)) {
              moving.push(item);
            } else {
              remaining.push(item);
            }
          }
          return remaining.length === page.items.length ? page : { ...page, items: remaining };
        });

        if (moving.length === 0) return 0;
        nextPages[targetPageIndex] = {
          ...nextPages[targetPageIndex],
          items: [...nextPages[targetPageIndex].items, ...moving],
        };

        set({ pages: nextPages, currentPage: targetPageIndex });
        persistAndScheduleSync();
        return moving.length;
      },

      batchMoveItemsToFolder: (itemIds, targetFolderId) => {
        const idSet = new Set(itemIds.filter((id) => id && id !== targetFolderId));
        if (idSet.size === 0 || !targetFolderId) return 0;

        const state = get();
        let targetPageIdx = -1;
        let targetFolder: DesktopItem | undefined;
        for (let idx = 0; idx < state.pages.length; idx += 1) {
          const found = state.pages[idx].items.find(
            (it) => it.id === targetFolderId && it.type === 'folder',
          );
          if (found) {
            targetPageIdx = idx;
            targetFolder = found;
            break;
          }
        }
        if (!targetFolder || targetPageIdx === -1) return 0;

        const movingChildren: DesktopItem[] = [];
        let movedTopCount = 0;

        const intermediatePages = state.pages.map((page) => {
          const remaining: DesktopItem[] = [];
          for (const item of page.items) {
            if (idSet.has(item.id) && item.type !== 'widget') {
              movedTopCount += 1;
              if (item.type === 'folder') {
                for (const child of item.children ?? []) {
                  movingChildren.push({ ...child, size: '1x1' as ItemSize });
                }
              } else {
                movingChildren.push({ ...item, size: '1x1' as ItemSize });
              }
            } else {
              remaining.push(item);
            }
          }
          return remaining.length === page.items.length ? page : { ...page, items: remaining };
        });

        if (movedTopCount === 0) return 0;

        get().pushUndoSnapshot(`批量移入 ${movedTopCount} 项到「${targetFolder.name}」`);

        const nextPages = intermediatePages.map((page, idx) => {
          if (idx !== targetPageIdx) return page;
          return {
            ...page,
            items: page.items.map((it) => {
              if (it.id === targetFolderId && it.type === 'folder') {
                const existingIds = new Set((it.children ?? []).map((c) => c.id));
                const deduped = movingChildren.filter((c) => !existingIds.has(c.id));
                return {
                  ...it,
                  children: [...(it.children ?? []), ...deduped],
                };
              }
              return it;
            }),
          };
        });

        set({ pages: nextPages });
        persistAndScheduleSync();
        get().notifyUndoableAction(`已移入 ${movedTopCount} 项到文件夹「${targetFolder.name}」`);
        return movedTopCount;
      },

      batchGroupIntoFolder: (itemIds, folderName) => {
        const idSet = new Set(itemIds);
        if (idSet.size < 2) return null;
        const state = get();
        const pageIdx = state.currentPage;
        const page = state.pages[pageIdx];
        if (!page) return null;

        const groupable: DesktopItem[] = [];
        let firstInsertIdx = -1;
        let primaryFolder: DesktopItem | null = null;
        let primaryFolderIdx = -1;

        for (let i = 0; i < page.items.length; i += 1) {
          const item = page.items[i];
          if (!idSet.has(item.id) || item.type === 'widget') continue;
          if (firstInsertIdx === -1) firstInsertIdx = i;
          if (item.type === 'folder' && !primaryFolder) {
            primaryFolder = item;
            primaryFolderIdx = i;
          }
          groupable.push(item);
        }

        if (groupable.length < 2) return null;

        const removedIds = new Set<string>();
        let resultFolder: DesktopItem;
        let insertAtIdx: number;

        if (primaryFolder) {
          const mergedChildren: DesktopItem[] = [...(primaryFolder.children ?? [])];
          const existingChildIds = new Set(mergedChildren.map((c) => c.id));

          for (const item of groupable) {
            removedIds.add(item.id);
            if (item.id === primaryFolder.id) continue;
            if (item.type === 'folder') {
              for (const child of item.children ?? []) {
                if (!existingChildIds.has(child.id)) {
                  existingChildIds.add(child.id);
                  mergedChildren.push({ ...child, size: '1x1' });
                }
              }
            } else if (!existingChildIds.has(item.id)) {
              existingChildIds.add(item.id);
              mergedChildren.push({ ...item, size: '1x1' });
            }
          }

          const explicitName = folderName?.trim();
          resultFolder = normalizeDesktopItemMetadata({
            ...primaryFolder,
            name: explicitName || primaryFolder.name,
            children: mergedChildren,
          });
          insertAtIdx = primaryFolderIdx;
        } else {
          const children: DesktopItem[] = [];
          for (const item of groupable) {
            removedIds.add(item.id);
            children.push({ ...item, size: '1x1' });
          }
          resultFolder = normalizeDesktopItemMetadata({
            id: createId('folder'),
            type: 'folder',
            name: folderName?.trim() || '新建文件夹',
            size: '1x1',
            children,
          });
          insertAtIdx = firstInsertIdx;
        }

        get().pushUndoSnapshot(
          primaryFolder
            ? `合并 ${groupable.length} 项到「${resultFolder.name}」`
            : `合并 ${groupable.length} 项为文件夹「${resultFolder.name}」`,
        );

        const nextItems: DesktopItem[] = [];
        let inserted = false;
        for (let i = 0; i < page.items.length; i += 1) {
          const item = page.items[i];
          if (removedIds.has(item.id)) {
            if (!inserted && i >= insertAtIdx) {
              nextItems.push(resultFolder);
              inserted = true;
            }
            continue;
          }
          nextItems.push(item);
        }
        if (!inserted) nextItems.push(resultFolder);

        const pages = state.pages.map((p, idx) =>
          idx === pageIdx ? { ...p, items: nextItems } : p,
        );
        set({ pages });
        persistAndScheduleSync();
        get().notifyUndoableAction(
          primaryFolder
            ? `已收纳 ${groupable.length - 1} 项到文件夹「${resultFolder.name}」`
            : `已合并 ${groupable.length} 项到文件夹「${resultFolder.name}」`,
        );
        return resultFolder;
      },

      batchRemoveItems: (itemIds) => {
        const idSet = new Set(itemIds);
        if (idSet.size === 0) return 0;

        const prevState = get();
        let matchCount = 0;
        for (const page of prevState.pages) {
          for (const item of page.items) {
            if (idSet.has(item.id)) {
              matchCount += 1;
            } else if (item.type === 'folder' && item.children) {
              for (const child of item.children) {
                if (idSet.has(child.id)) matchCount += 1;
              }
            }
          }
        }
        if (matchCount === 0) return 0;

        get().pushUndoSnapshot(`批量删除 ${matchCount} 项`);
        const destroyedFolders = new Set<string>();

        set((state) => {
          const pages = state.pages.map((page) => {
            const nextItems = page.items
              .filter((item) => !idSet.has(item.id))
              .map((item) => {
                if (item.type === 'folder' && item.children) {
                  const nextChildren = item.children.filter((c) => !idSet.has(c.id));
                  if (item.children.length > 0 && nextChildren.length === 0) {
                    destroyedFolders.add(item.id);
                  }
                  return { ...item, children: nextChildren };
                }
                return item;
              })
              .filter((item) => !destroyedFolders.has(item.id));
            return { ...page, items: nextItems };
          });
          return { pages };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
        get().notifyUndoableAction(`已批量删除 ${matchCount} 项`);
        return matchCount;
      },

      sortCurrentPageItems: (by) => {
        set((state) => {
          const pageIdx = state.currentPage;
          const page = state.pages[pageIdx];
          if (!page || page.items.length < 2) return state;

          const sorted = [...page.items].sort((a, b) => {
            if (by === 'type') {
              const diff =
                (ITEM_TYPE_SORT_ORDER[a.type] ?? 99) - (ITEM_TYPE_SORT_ORDER[b.type] ?? 99);
              if (diff !== 0) return diff;
            }
            return a.name.localeCompare(b.name, 'zh-Hans-CN', {
              numeric: true,
              sensitivity: 'base',
            });
          });

          const pages = state.pages.map((p, idx) =>
            idx === pageIdx ? { ...p, items: sorted } : p,
          );
          return { pages };
        });
        persistAndScheduleSync();
      },
    };
  };
}
