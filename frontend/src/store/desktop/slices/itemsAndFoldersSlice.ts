import type { DesktopItem, DockItem, ItemSize } from '../../../types/index.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import { normalizeDesktopItemMetadata } from '../configSanitizer.ts';
import {
  UNDO_DELETE_DURATION_MS,
  cloneDockSnapshot,
  clonePagesSnapshot,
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
  | 'removeItemFromFolder'
  | 'reorderFolderChildren'
  | 'moveItemOutOfFolder'
  | 'moveItemBetweenGridAndDock'
  | 'dissolveFolder'
  | 'createEmptyFolder'
  | 'renameFolder'
>;

export function createItemsAndFoldersSlice(
  refs: DesktopRuntimeRefs,
): DesktopSliceCreator<ItemsAndFoldersSlice> {
  return (set, get) => {
    const performMergeItems = (
      pageIndex: number,
      sourceId: string,
      targetId: string,
      folderName = '新建文件夹',
    ) => {
      let didMerge = false;
      set((state) => {
        const page = state.pages[pageIndex];
        if (!page) return state;
        const nextItems = computeMergedFolderPageItems(
          page.items,
          sourceId,
          targetId,
          folderName,
        );
        if (!nextItems) return state;
        didMerge = true;
        const pages = state.pages.map((p, idx) =>
          idx === pageIndex ? { ...p, items: nextItems } : p,
        );
        return { pages };
      });
      if (didMerge) {
        persistAndScheduleSync();
      }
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
        const prevState = get();
        const targetItem = findItemByIdInPages(prevState.pages, itemId, pageIndex);
        if (!targetItem) return;

        refs.lastDeletedSnapshot = {
          itemName: targetItem.name,
          isFolder: targetItem.type === 'folder',
          pages: clonePagesSnapshot(prevState.pages),
          dock: cloneDockSnapshot(prevState.dock),
          currentPage: prevState.currentPage,
          createdAt: Date.now(),
        };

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
                    p.items.some(
                      (orig) => orig.id === item.id && (orig.children?.length ?? 0) > 0,
                    ),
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

        const childCount = targetItem.type === 'folder' ? (targetItem.children?.length ?? 0) : 0;
        const message =
          targetItem.type === 'folder'
            ? `已删除文件夹「${targetItem.name}」${childCount > 0 ? `（含 ${childCount} 个图标）` : ''}`
            : `已删除「${targetItem.name}」`;

        refs.notifyInfo(message, {
          duration: UNDO_DELETE_DURATION_MS,
          action: {
            label: '撤销',
            onClick: () => {
              get().undoLastDelete();
            },
          },
        });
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

      moveItemToPage: (
        itemId: string,
        pageOrFromIndex: number,
        maybeToPageIndex?: number,
      ) => {
        const destroyedFolders = new Set<string>();

        set((state) => {
          let fromPageIndex = -1;
          let sourceFolderId: string | null = null;
          let movingItem: DesktopItem | null = null;
          const toPageIndex =
            maybeToPageIndex !== undefined ? maybeToPageIndex : pageOrFromIndex;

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
              nextItems = [...nextItems, movingItem];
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

      mergeItemsToFolder: (
        arg0: number | string,
        arg1: string,
        arg2?: string,
        arg3?: string,
      ) => {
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
          refs.lastDeletedSnapshot = {
            itemName: deletedChild.name,
            isFolder: deletedChild.type === 'folder',
            pages: clonePagesSnapshot(prevState.pages),
            dock: cloneDockSnapshot(prevState.dock),
            currentPage: prevState.currentPage,
            createdAt: Date.now(),
          };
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
          refs.notifyInfo(`已删除「${deletedChild.name}」`, {
            duration: UNDO_DELETE_DURATION_MS,
            action: {
              label: '撤销',
              onClick: () => {
                get().undoLastDelete();
              },
            },
          });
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

      moveItemOutOfFolder: (folderId, childId, targetPageIndex) => {
        const destroyedFolders = new Set<string>();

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
              nextItems = [...nextItems, { ...extractedChild, size: '1x1' as ItemSize }];
            }

            return nextItems === page.items ? page : { ...page, items: nextItems };
          });

          return { pages };
        });

        closeOpenFolderIfAutoDestroyed(destroyedFolders);
        persistAndScheduleSync();
      },

      moveItemBetweenGridAndDock: (itemId, direction, targetIndex) => {
        const destroyedFolders = new Set<string>();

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
    };
  };
}
