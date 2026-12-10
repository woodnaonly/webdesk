import { t } from '../i18n/core.ts';
import { getWidgetRegistryEntry } from '../registry/widgetRegistry.ts';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  NoteItem,
  PomodoroState,
  SearchEngine,
  SystemAction,
  TodoItem,
  UserSettings,
  WeatherCoords,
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

export function normalizePageNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function normalizeTodoTextKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function deepClone<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value as object)) {
    return seen.get(value as object) as T;
  }
  if (Array.isArray(value)) {
    const cloned: unknown[] = [];
    seen.set(value, cloned);
    for (const entry of value) {
      cloned.push(deepClone(entry, seen));
    }
    return cloned as unknown as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  const cloned: Record<string, unknown> = {};
  seen.set(value as object, cloned);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry !== undefined) {
      cloned[key] = deepClone(entry, seen);
    }
  }
  return cloned as T;
}

export function stableConfigSignature(value: unknown, seen = new WeakSet<object>()): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value !== 'object') {
    if (typeof value === 'number' && Number.isNaN(value)) return 'NaN';
    return JSON.stringify(value);
  }
  if (seen.has(value)) {
    return '"[Circular]"';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => stableConfigSignature(entry, seen)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableConfigSignature(record[key], seen)}`)
      .join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

function parseUpdatedAtMs(raw?: string): number {
  if (!raw) return Number.NaN;
  return Date.parse(raw);
}

function cloneItemTree(item: DesktopItem): DesktopItem {
  return deepClone(item);
}

interface ItemLocation {
  pageId: string;
  folderId: string | null;
}

interface IndexedItemNode {
  item: DesktopItem;
  location: ItemLocation;
}

interface TreeKeyIndex {
  pageById: Map<string, DesktopPage>;
  itemsById: Map<string, IndexedItemNode>;
  folderIds: Set<string>;
  ids: Set<string>;
  urls: Set<string>;
  topLevelActions: Set<SystemAction>;
  folderNames: Set<string>;
  widgetSigs: Set<string>;
}

function sameLocation(a: ItemLocation, b: ItemLocation): boolean {
  return a.pageId === b.pageId && a.folderId === b.folderId;
}

function indexPagesTree(pages: readonly DesktopPage[]): TreeKeyIndex {
  const pageById = new Map<string, DesktopPage>();
  const itemsById = new Map<string, IndexedItemNode>();
  const folderIds = new Set<string>();
  const ids = new Set<string>();
  const urls = new Set<string>();
  const topLevelActions = new Set<SystemAction>();
  const folderNames = new Set<string>();
  const widgetSigs = new Set<string>();

  const walk = (items: readonly DesktopItem[], pageId: string, parentFolderId: string | null) => {
    const isTopLevel = parentFolderId === null;
    for (const item of items) {
      ids.add(item.id);
      if (!itemsById.has(item.id)) {
        itemsById.set(item.id, {
          item,
          location: { pageId, folderId: parentFolderId },
        });
      }
      const urlKey = canonicalUrlKey(item.url);
      if (urlKey) urls.add(urlKey);
      if (isTopLevel && (item.type === 'system' || item.type === 'tool') && item.action) {
        topLevelActions.add(item.action);
      }
      if (item.type === 'folder') {
        folderIds.add(item.id);
        const folderKey = normalizeFolderNameKey(item.name);
        if (folderKey) folderNames.add(folderKey);
        if (item.children?.length) {
          walk(item.children, pageId, item.id);
        }
      } else if (isTopLevel && item.type === 'widget' && item.widgetType) {
        widgetSigs.add(`${item.widgetType}:${stableConfigSignature(item.config)}`);
      }
    }
  };

  for (const page of pages) {
    pageById.set(page.id, page);
    ids.add(page.id);
    walk(page.items, page.id, null);
  }

  return {
    pageById,
    itemsById,
    folderIds,
    ids,
    urls,
    topLevelActions,
    folderNames,
    widgetSigs,
  };
}

function folderMetaSignature(item: DesktopItem): string {
  const { children: _ignored, ...meta } = item;
  return stableConfigSignature(meta);
}

function mergeFolderMetaThreeWay(
  localFolder: DesktopItem,
  remoteFolder: DesktopItem,
  baseFolder: DesktopItem,
): { merged: DesktopItem; changed: boolean } {
  const merged = cloneItemTree(remoteFolder);
  let changed = false;

  const metaKeys = [
    'name',
    'size',
    'icon',
    'iconText',
    'bgColor',
    'description',
    'config',
    'freePos',
  ] as const;

  for (const key of metaKeys) {
    const baseVal = baseFolder[key];
    const localVal = localFolder[key];
    const remoteVal = remoteFolder[key];
    if (
      stableConfigSignature(localVal) !== stableConfigSignature(baseVal) &&
      stableConfigSignature(remoteVal) === stableConfigSignature(baseVal)
    ) {
      if (localVal === undefined) {
        delete merged[key];
      } else {
        (merged as unknown as Record<string, unknown>)[key] = deepClone(localVal);
      }
      changed = true;
    }
  }

  // Merge folder shell style field-by-field so non-conflicting shell edits on both devices survive
  const baseShell = (baseFolder.shell ?? {}) as Record<string, unknown>;
  const localShell = (localFolder.shell ?? {}) as Record<string, unknown>;
  const remoteShell = (remoteFolder.shell ?? {}) as Record<string, unknown>;
  const nextShell: Record<string, unknown> = deepClone(remoteShell);
  let shellChanged = false;
  const shellKeys = new Set([
    ...Object.keys(baseShell),
    ...Object.keys(localShell),
    ...Object.keys(remoteShell),
  ]);

  for (const key of shellKeys) {
    const baseVal = baseShell[key];
    const localVal = localShell[key];
    const remoteVal = remoteShell[key];
    if (
      stableConfigSignature(localVal) !== stableConfigSignature(baseVal) &&
      stableConfigSignature(remoteVal) === stableConfigSignature(baseVal)
    ) {
      if (localVal === undefined) {
        delete nextShell[key];
      } else {
        nextShell[key] = deepClone(localVal);
      }
      shellChanged = true;
    }
  }

  if (shellChanged) {
    if (Object.keys(nextShell).length === 0 && localFolder.shell === undefined) {
      delete merged.shell;
    } else {
      merged.shell = nextShell as DesktopItem['shell'];
    }
    changed = true;
  }

  return { merged, changed };
}

function isDescendantOrSelf(item: DesktopItem, targetFolderId: string): boolean {
  if (item.id === targetFolderId) return true;
  if (!item.children?.length) return false;
  for (const child of item.children) {
    if (isDescendantOrSelf(child, targetFolderId)) return true;
  }
  return false;
}

function mergeSettingsThreeWay(
  localSettings: UserSettings,
  remoteSettings: UserSettings,
  baseSettings: UserSettings,
): { settings: UserSettings; changed: boolean } {
  let changed = false;
  const sectionKeys: Array<keyof UserSettings> = [
    'openMode',
    'searchBar',
    'dock',
    'icon',
    'clock',
    'wallpaper',
    'layout',
    'color',
  ];

  const mergedSettings = deepClone(remoteSettings);

  for (const sectionKey of sectionKeys) {
    const baseSec = (baseSettings[sectionKey] ?? {}) as unknown as Record<string, unknown>;
    const localSec = (localSettings[sectionKey] ?? {}) as unknown as Record<string, unknown>;
    const remoteSec = (remoteSettings[sectionKey] ?? {}) as unknown as Record<string, unknown>;
    const nextSec: Record<string, unknown> = deepClone(remoteSec);
    let sectionChanged = false;

    const allKeys = new Set([
      ...Object.keys(baseSec),
      ...Object.keys(localSec),
      ...Object.keys(remoteSec),
    ]);

    for (const key of allKeys) {
      const baseVal = baseSec[key];
      const localVal = localSec[key];
      const remoteVal = remoteSec[key];

      const localDiffers = stableConfigSignature(localVal) !== stableConfigSignature(baseVal);
      const remoteUnchanged = stableConfigSignature(remoteVal) === stableConfigSignature(baseVal);

      if (localDiffers && remoteUnchanged) {
        if (localVal === undefined) {
          delete nextSec[key];
        } else {
          nextSec[key] = deepClone(localVal);
        }
        sectionChanged = true;
        changed = true;
      }
    }

    if (sectionChanged) {
      if (sectionKey === 'color' && Object.keys(nextSec).length === 0) {
        delete mergedSettings.color;
      } else {
        (mergedSettings as unknown as Record<string, unknown>)[sectionKey] = nextSec;
      }
    }
  }

  return { settings: mergedSettings, changed };
}

function mergeSearchEngines(
  localEngines: readonly SearchEngine[],
  remoteEngines: readonly SearchEngine[],
  baseEngines: readonly SearchEngine[] | null,
  localActiveId: string,
  remoteActiveId: string,
  baseActiveId: string | null,
): { searchEngines: SearchEngine[]; activeEngineId: string; changed: boolean } {
  const baseById = baseEngines ? new Map(baseEngines.map((e) => [e.id, e])) : null;
  const localById = new Map(localEngines.map((e) => [e.id, e]));

  const merged: SearchEngine[] = [];
  let changed = false;

  for (const remoteEngine of remoteEngines) {
    if (baseById) {
      const baseEngine = baseById.get(remoteEngine.id);
      if (baseEngine) {
        const localEngine = localById.get(remoteEngine.id);
        const remoteUnchanged =
          stableConfigSignature(remoteEngine) === stableConfigSignature(baseEngine);
        if (!localEngine && remoteUnchanged) {
          changed = true;
          continue;
        }
        if (
          localEngine &&
          remoteUnchanged &&
          stableConfigSignature(localEngine) !== stableConfigSignature(baseEngine)
        ) {
          merged.push(deepClone(localEngine));
          changed = true;
          continue;
        }
      }
    }
    merged.push(deepClone(remoteEngine));
  }

  const seenIds = new Set(merged.map((e) => e.id));
  const seenUrls = new Set(merged.map((e) => canonicalUrlKey(e.url)).filter(Boolean));

  for (const localEngine of localEngines) {
    if (seenIds.has(localEngine.id)) continue;
    if (baseById?.has(localEngine.id)) continue;
    const urlKey = canonicalUrlKey(localEngine.url);
    if (!baseById && urlKey && seenUrls.has(urlKey)) continue;
    seenIds.add(localEngine.id);
    if (urlKey) seenUrls.add(urlKey);
    merged.push(deepClone(localEngine));
    changed = true;
  }

  const finalEngines = merged.length > 0 ? merged : remoteEngines.map((e) => deepClone(e));

  let nextActiveId = remoteActiveId;
  if (baseActiveId !== null) {
    if (localActiveId !== baseActiveId && remoteActiveId === baseActiveId) {
      nextActiveId = localActiveId;
    }
  }
  if (!finalEngines.some((e) => e.id === nextActiveId)) {
    if (finalEngines.some((e) => e.id === remoteActiveId)) {
      nextActiveId = remoteActiveId;
    } else if (finalEngines.some((e) => e.id === localActiveId)) {
      nextActiveId = localActiveId;
    } else if (finalEngines[0]?.id) {
      nextActiveId = finalEngines[0].id;
    }
  }
  if (nextActiveId !== remoteActiveId) {
    changed = true;
  }
  if (!changed && stableConfigSignature(finalEngines) !== stableConfigSignature(remoteEngines)) {
    changed = true;
  }

  return { searchEngines: finalEngines, activeEngineId: nextActiveId, changed };
}

function mergeFavoriteWallpapers(
  localFavs: readonly string[],
  remoteFavs: readonly string[],
  baseFavs: readonly string[] | null,
): { favoriteWallpapers: string[]; changed: boolean } {
  const baseSet = baseFavs ? new Set(baseFavs) : null;
  const localSet = new Set(localFavs);
  const result: string[] = [];
  const seen = new Set<string>();

  for (const item of remoteFavs) {
    if (!item || seen.has(item)) continue;
    if (baseSet?.has(item) && !localSet.has(item)) {
      continue;
    }
    seen.add(item);
    result.push(item);
  }

  for (const item of localFavs) {
    if (!item || seen.has(item)) continue;
    if (baseSet?.has(item)) continue;
    seen.add(item);
    result.push(item);
  }

  const changed = stableConfigSignature(result) !== stableConfigSignature(remoteFavs);
  return { favoriteWallpapers: result, changed };
}

function mergePomodoroState(
  localPomo: PomodoroState | undefined,
  remotePomo: PomodoroState,
  basePomo: PomodoroState | undefined,
): { pomodoro: PomodoroState; changed: boolean } {
  if (!localPomo) {
    return { pomodoro: deepClone(remotePomo), changed: false };
  }

  const merged: PomodoroState = deepClone(remotePomo);

  const numericSettingKeys = ['focusMinutes', 'shortBreakMinutes', 'longBreakMinutes'] as const;
  if (basePomo) {
    for (const key of numericSettingKeys) {
      if (localPomo[key] !== basePomo[key] && remotePomo[key] === basePomo[key]) {
        merged[key] = localPomo[key];
      }
    }
  }

  const remoteCompleted = Number.isFinite(remotePomo.completedCount)
    ? remotePomo.completedCount
    : 0;
  const localCompleted = Number.isFinite(localPomo.completedCount) ? localPomo.completedCount : 0;
  merged.completedCount = Math.max(remoteCompleted, localCompleted);

  const remoteHistory = remotePomo.dailyHistory ?? {};
  const localHistory = localPomo.dailyHistory ?? {};
  const dateKeys = new Set([...Object.keys(remoteHistory), ...Object.keys(localHistory)]);
  if (dateKeys.size > 0) {
    const mergedHistory: Record<string, number> = {};
    for (const dateKey of Array.from(dateKeys).sort()) {
      const rVal = Number.isFinite(remoteHistory[dateKey]) ? remoteHistory[dateKey] : 0;
      const lVal = Number.isFinite(localHistory[dateKey]) ? localHistory[dateKey] : 0;
      const best = Math.max(rVal, lVal);
      if (best > 0) {
        mergedHistory[dateKey] = best;
      }
    }
    if (Object.keys(mergedHistory).length > 0) {
      merged.dailyHistory = mergedHistory;
    } else if (merged.dailyHistory !== undefined) {
      delete merged.dailyHistory;
    }
  }

  const changed = stableConfigSignature(merged) !== stableConfigSignature(remotePomo);
  return { pomodoro: merged, changed };
}

function mergeWeatherLocation(
  localCity: string | undefined,
  localCoords: WeatherCoords | undefined,
  remoteCity: string,
  remoteCoords: WeatherCoords | undefined,
  baseCity: string | undefined,
  baseCoords: WeatherCoords | undefined,
  hasBase: boolean,
): { weatherCity: string; weatherCoords: WeatherCoords | undefined; changed: boolean } {
  let nextCity = remoteCity;
  let nextCoords = remoteCoords ? deepClone(remoteCoords) : undefined;

  if (hasBase) {
    const localCityChanged = localCity !== baseCity;
    const remoteCityUnchanged = remoteCity === baseCity;
    const localCoordsChanged =
      stableConfigSignature(localCoords) !== stableConfigSignature(baseCoords);
    const remoteCoordsUnchanged =
      stableConfigSignature(remoteCoords) === stableConfigSignature(baseCoords);

    if ((localCityChanged || localCoordsChanged) && remoteCityUnchanged && remoteCoordsUnchanged) {
      if (typeof localCity === 'string') {
        nextCity = localCity;
      }
      nextCoords = localCoords ? deepClone(localCoords) : undefined;
    } else if (localCoordsChanged && remoteCoordsUnchanged && nextCity === localCity) {
      nextCoords = localCoords ? deepClone(localCoords) : undefined;
    }
  } else {
    if (!remoteCity && localCity) {
      nextCity = localCity;
      nextCoords = localCoords ? deepClone(localCoords) : undefined;
    } else if (!remoteCoords && localCoords && localCity === remoteCity) {
      nextCoords = deepClone(localCoords);
    }
  }

  const changed =
    nextCity !== remoteCity ||
    stableConfigSignature(nextCoords) !== stableConfigSignature(remoteCoords);

  return { weatherCity: nextCity, weatherCoords: nextCoords, changed };
}

function mergeExtraRecords(
  localExtra: Record<string, unknown> | undefined,
  remoteExtra: Record<string, unknown> | undefined,
  baseExtra: Record<string, unknown> | undefined,
  hasBase: boolean,
): { extra: Record<string, unknown> | undefined; changed: boolean } {
  if (!localExtra && !remoteExtra && !baseExtra) {
    return { extra: undefined, changed: false };
  }

  if (!hasBase) {
    const merged: Record<string, unknown> = {
      ...(localExtra ? deepClone(localExtra) : {}),
      ...(remoteExtra ? deepClone(remoteExtra) : {}),
    };
    const nextExtra = Object.keys(merged).length > 0 ? merged : undefined;
    const changed = stableConfigSignature(nextExtra) !== stableConfigSignature(remoteExtra);
    return { extra: nextExtra, changed };
  }

  const baseRec = baseExtra ?? {};
  const localRec = localExtra ?? {};
  const remoteRec = remoteExtra ?? {};
  const nextRec: Record<string, unknown> = deepClone(remoteRec);

  const allKeys = new Set([
    ...Object.keys(baseRec),
    ...Object.keys(localRec),
    ...Object.keys(remoteRec),
  ]);

  for (const key of allKeys) {
    const baseVal = baseRec[key];
    const localVal = localRec[key];
    const remoteVal = remoteRec[key];
    if (
      stableConfigSignature(localVal) !== stableConfigSignature(baseVal) &&
      stableConfigSignature(remoteVal) === stableConfigSignature(baseVal)
    ) {
      if (localVal === undefined) {
        delete nextRec[key];
      } else {
        nextRec[key] = deepClone(localVal);
      }
    }
  }

  const nextExtra =
    Object.keys(nextRec).length > 0 || remoteExtra !== undefined ? nextRec : undefined;
  const changed = stableConfigSignature(nextExtra) !== stableConfigSignature(remoteExtra);
  return { extra: nextExtra, changed };
}

export interface MergeDesktopConfigsOptions {
  local: DesktopConfig;
  remote: DesktopConfig;
  /** Optional last-synced common ancestor snapshot enabling true 3-way merge. */
  base?: DesktopConfig | null;
  /** Default dock preset list used when `skipUnmodifiedDefaultDock` is enabled. */
  defaultDock?: readonly DockItem[];
  /** Skip unmodified default preset dock items (recommended for guest-login merge). */
  skipUnmodifiedDefaultDock?: boolean;
}

export interface MergeDesktopConfigsResult {
  merged: DesktopConfig;
  preservedLocalDraft: boolean;
}

interface PendingRelocation {
  item: DesktopItem;
  targetLocation: ItemLocation;
}

/**
 * Unified desktop configuration merge engine shared by cloud conflict resolution,
 * guest-to-account login merge, and cross-tab draft rescue.
 *
 * - With `base` (`lastSyncedSnapshot`): performs full recursive 3-way merge respecting
 *   folder-level & nested item edits/deletions/additions, cross-folder/cross-page moves,
 *   page metadata & deletion/creation, dock, todos/notes/pomodoro/weather, search engines,
 *   favorite wallpapers, settings (deep-cloned), and `extra`.
 * - Without `base`: degrades safely to a lossless union placing items back into their
 *   original page (matching by `page.id` -> `page.name`, or creating a matching page
 *   instead of dumping multi-page items into `pages[0]`).
 */
export function mergeDesktopConfigsCore(
  options: MergeDesktopConfigsOptions,
): MergeDesktopConfigsResult {
  const {
    local,
    remote,
    base = null,
    defaultDock = [],
    skipUnmodifiedDefaultDock = false,
  } = options;

  let preservedLocalDraft = false;

  const baseIndex = base ? indexPagesTree(base.pages) : null;
  const remoteIndex = indexPagesTree(remote.pages);
  const localIndex = indexPagesTree(local.pages);

  // Clone remote pages first (with i18n fallback home page when remote has no pages)
  const mergedPages: DesktopPage[] =
    remote.pages.length > 0
      ? remote.pages.map((p) => ({
          ...p,
          items: p.items.map(cloneItemTree),
        }))
      : [
          {
            id: 'page-1',
            name: t('page.home'),
            items: [],
          },
        ];

  const pendingRelocations: PendingRelocation[] = [];
  const remoteTouchedPageIds = new Set<string>();

  // Phase 1 (3-way only): page metadata 3-way merge + recursive item deletion/update/move pass
  if (baseIndex) {
    const processRemoteItemsThreeWay = (
      items: DesktopItem[],
      pageId: string,
      parentFolderId: string | null,
    ): { nextItems: DesktopItem[]; hasRemoteMutation: boolean } => {
      const nextItems: DesktopItem[] = [];
      let hasRemoteMutation = false;

      for (const remoteItem of items) {
        const baseNode = baseIndex.itemsById.get(remoteItem.id);
        const localNode = localIndex.itemsById.get(remoteItem.id);
        const currentLoc: ItemLocation = { pageId, folderId: parentFolderId };

        if (!baseNode) {
          // Brand-new item added on remote -> always keep
          hasRemoteMutation = true;
          nextItems.push(remoteItem);
          continue;
        }

        const remoteMoved = !sameLocation(currentLoc, baseNode.location);
        if (remoteMoved) {
          hasRemoteMutation = true;
        }

        if (remoteItem.type === 'folder' && baseNode.item.type === 'folder') {
          const remoteMetaUnchanged =
            folderMetaSignature(remoteItem) === folderMetaSignature(baseNode.item);
          if (!remoteMetaUnchanged) {
            hasRemoteMutation = true;
          }

          const childRes = processRemoteItemsThreeWay(
            remoteItem.children ?? [],
            pageId,
            remoteItem.id,
          );
          if (childRes.hasRemoteMutation) {
            hasRemoteMutation = true;
          }

          if (!localNode) {
            // Local deleted this folder. Only drop it if remote didn't modify/move it
            // and no remote-added or remote-modified children remain inside.
            if (
              !remoteMoved &&
              remoteMetaUnchanged &&
              !childRes.hasRemoteMutation &&
              childRes.nextItems.length === 0
            ) {
              preservedLocalDraft = true;
              continue;
            }
            nextItems.push({
              ...remoteItem,
              children: childRes.nextItems,
            });
            continue;
          }

          // Folder exists in base, remote, AND local: 3-way merge folder metadata
          let mergedFolder = remoteItem;
          if (localNode.item.type === 'folder') {
            const metaRes = mergeFolderMetaThreeWay(localNode.item, remoteItem, baseNode.item);
            if (metaRes.changed) {
              mergedFolder = metaRes.merged;
              preservedLocalDraft = true;
            }
          }
          mergedFolder = {
            ...mergedFolder,
            children: childRes.nextItems,
          };

          const localMoved = !sameLocation(localNode.location, baseNode.location);
          if (localMoved && !remoteMoved) {
            pendingRelocations.push({
              item: mergedFolder,
              targetLocation: localNode.location,
            });
            preservedLocalDraft = true;
            continue;
          }

          nextItems.push(mergedFolder);
          continue;
        }

        // Non-folder item present in base & remote
        const remoteContentUnchanged =
          stableConfigSignature(remoteItem) === stableConfigSignature(baseNode.item);
        if (!remoteContentUnchanged) {
          hasRemoteMutation = true;
        }

        if (!localNode) {
          // Local explicitly deleted this item -> respect deletion if remote did not touch or move it
          if (!remoteMoved && remoteContentUnchanged) {
            preservedLocalDraft = true;
            continue;
          }
          nextItems.push(remoteItem);
          continue;
        }

        const localContentChanged =
          stableConfigSignature(localNode.item) !== stableConfigSignature(baseNode.item);
        const localMoved = !sameLocation(localNode.location, baseNode.location);

        let mergedItem = remoteItem;
        if (localContentChanged && remoteContentUnchanged) {
          mergedItem = cloneItemTree(localNode.item);
          preservedLocalDraft = true;
        }

        if (localMoved && !remoteMoved) {
          // Preserve local tile size when moving between folder and top-level unless remote changed size
          if (remoteItem.size === baseNode.item.size && mergedItem.size !== localNode.item.size) {
            mergedItem = { ...mergedItem, size: localNode.item.size };
          }
          pendingRelocations.push({
            item: mergedItem,
            targetLocation: localNode.location,
          });
          preservedLocalDraft = true;
          continue;
        }

        nextItems.push(mergedItem);
      }

      return { nextItems, hasRemoteMutation };
    };

    for (const page of mergedPages) {
      const basePage = baseIndex.pageById.get(page.id);
      const localPage = localIndex.pageById.get(page.id);

      if (!basePage) {
        remoteTouchedPageIds.add(page.id);
      } else {
        const remoteNameChanged = page.name !== basePage.name;
        const remotePinnedChanged = Boolean(page.pinned) !== Boolean(basePage.pinned);
        const remoteLayoutModeChanged =
          (page.layoutMode ?? 'grid') !== (basePage.layoutMode ?? 'grid');
        const remoteLayoutLockedChanged =
          Boolean(page.layoutLocked) !== Boolean(basePage.layoutLocked);
        if (
          remoteNameChanged ||
          remotePinnedChanged ||
          remoteLayoutModeChanged ||
          remoteLayoutLockedChanged
        ) {
          remoteTouchedPageIds.add(page.id);
        }

        if (localPage) {
          if (localPage.name !== basePage.name && !remoteNameChanged) {
            page.name = localPage.name;
            preservedLocalDraft = true;
          }
          if (Boolean(localPage.pinned) !== Boolean(basePage.pinned) && !remotePinnedChanged) {
            if (localPage.pinned) {
              page.pinned = true;
            } else {
              delete page.pinned;
            }
            preservedLocalDraft = true;
          }
          if (
            (localPage.layoutMode ?? 'grid') !== (basePage.layoutMode ?? 'grid') &&
            !remoteLayoutModeChanged
          ) {
            if (localPage.layoutMode === 'free') {
              page.layoutMode = 'free';
            } else {
              delete page.layoutMode;
            }
            preservedLocalDraft = true;
          }
          if (
            Boolean(localPage.layoutLocked) !== Boolean(basePage.layoutLocked) &&
            !remoteLayoutLockedChanged
          ) {
            if (localPage.layoutLocked) {
              page.layoutLocked = true;
            } else {
              delete page.layoutLocked;
            }
            preservedLocalDraft = true;
          }
        }
      }

      const res = processRemoteItemsThreeWay(page.items, page.id, null);
      page.items = res.nextItems;
      if (res.hasRemoteMutation) {
        remoteTouchedPageIds.add(page.id);
      }
    }

    // Drop pages explicitly deleted locally when remote did not touch or add items to them
    for (let idx = mergedPages.length - 1; idx >= 0; idx -= 1) {
      const page = mergedPages[idx];
      const existedInBase = baseIndex.pageById.has(page.id);
      const absentInLocal = !localIndex.pageById.has(page.id);
      if (
        existedInBase &&
        absentInLocal &&
        !remoteTouchedPageIds.has(page.id) &&
        page.items.length === 0
      ) {
        mergedPages.splice(idx, 1);
        preservedLocalDraft = true;
      }
    }
  }

  // Track used IDs & registries after Phase 1
  const seenUrls = new Set<string>();
  const usedIds = new Set<string>();
  const handledBaseItemIds = new Set<string>();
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
      if (baseIndex?.itemsById.has(item.id)) {
        handledBaseItemIds.add(item.id);
      }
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

  for (const page of mergedPages) {
    usedIds.add(page.id);
    registerExistingTree(page.items, true);
  }
  for (const reloc of pendingRelocations) {
    registerExistingTree([reloc.item], reloc.targetLocation.folderId === null);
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

  const findFolderByIdInItems = (items: DesktopItem[], folderId: string): DesktopItem | null => {
    for (const item of items) {
      if (item.type === 'folder') {
        if (item.id === folderId) return item;
        if (item.children?.length) {
          const nested = findFolderByIdInItems(item.children, folderId);
          if (nested) return nested;
        }
      }
    }
    return null;
  };

  const findFolderByIdAcrossPages = (folderId: string): DesktopItem | null => {
    for (const page of mergedPages) {
      const found = findFolderByIdInItems(page.items, folderId);
      if (found) return found;
    }
    return null;
  };

  // Map from local page ID -> resolved DesktopPage in mergedPages (for newly created/revived pages)
  const createdLocalPageById = new Map<string, DesktopPage>();

  const findOrCreateTargetPage = (
    localPageId: string,
    localPageIndex: number,
    allowCreate: boolean,
  ): DesktopPage | null => {
    const byId = mergedPages.find((p) => p.id === localPageId);
    if (byId) return byId;

    const alreadyCreated = createdLocalPageById.get(localPageId);
    if (alreadyCreated) return alreadyCreated;

    const localPage = localIndex.pageById.get(localPageId);
    if (!baseIndex && localPage) {
      const nameKey = normalizePageNameKey(localPage.name);
      if (nameKey) {
        const byName = mergedPages.find((p) => normalizePageNameKey(p.name) === nameKey);
        if (byName) return byName;
      }
      if (localPageIndex === 0 && mergedPages.length > 0) {
        return mergedPages[0];
      }
    }

    if (allowCreate && localPage) {
      const created: DesktopPage = {
        id: ensureUniqueId(localPage.id, 'page'),
        name: localPage.name || t('page.fallbackName'),
        ...(localPage.pinned ? { pinned: true } : {}),
        items: [],
      };
      mergedPages.push(created);
      createdLocalPageById.set(localPage.id, created);
      return created;
    }

    return mergedPages[0] ?? null;
  };

  // Phase 1.5: Preserve newly created local pages (including empty ones!)
  for (let idx = 0; idx < local.pages.length; idx += 1) {
    const localPage = local.pages[idx];
    const alreadyExists = mergedPages.some((p) => p.id === localPage.id);
    if (alreadyExists) continue;

    if (baseIndex) {
      // Brand new page created locally (not in base, not in remote) -> preserve even if empty
      if (!baseIndex.pageById.has(localPage.id)) {
        findOrCreateTargetPage(localPage.id, idx, true);
        preservedLocalDraft = true;
      }
    } else if (idx > 0) {
      // Without baseline: if secondary page has no matching id/name in remote, create it (even if empty)
      const nameKey = normalizePageNameKey(localPage.name);
      const matchedByName =
        nameKey !== '' && mergedPages.some((p) => normalizePageNameKey(p.name) === nameKey);
      if (!matchedByName) {
        findOrCreateTargetPage(localPage.id, idx, true);
        preservedLocalDraft = true;
      }
    }
  }

  // Ensure at least one page exists if all base pages were deleted locally without creating a new one
  if (mergedPages.length === 0) {
    mergedPages.push({
      id: 'page-1',
      name: t('page.home'),
      items: [],
    });
  }

  // Helper to revive a remote-deleted folder on-demand (walking ancestor folder chain if nested)
  const ensureFolderExistsInMerged = (
    folderId: string,
    fallbackPageId: string,
    visited = new Set<string>(),
  ): DesktopItem | null => {
    const existing = findFolderByIdAcrossPages(folderId);
    if (existing) return existing;
    if (visited.has(folderId)) return null;
    visited.add(folderId);

    const localFolderNode = localIndex.itemsById.get(folderId);
    if (localFolderNode?.item.type !== 'folder') return null;

    const revivedFolder: DesktopItem = {
      ...cloneItemTree(localFolderNode.item),
      id: ensureUniqueId(localFolderNode.item.id, 'folder'),
      children: [],
    };
    if (baseIndex?.itemsById.has(localFolderNode.item.id)) {
      handledBaseItemIds.add(localFolderNode.item.id);
    }

    const parentFolderId = localFolderNode.location.folderId;
    if (parentFolderId) {
      const parentFolder = ensureFolderExistsInMerged(
        parentFolderId,
        localFolderNode.location.pageId,
        visited,
      );
      if (parentFolder) {
        parentFolder.children = [...(parentFolder.children ?? []), revivedFolder];
        return revivedFolder;
      }
    }

    const pageIndex = local.pages.findIndex((p) => p.id === localFolderNode.location.pageId);
    const targetPage =
      findOrCreateTargetPage(localFolderNode.location.pageId, Math.max(pageIndex, 0), true) ??
      findOrCreateTargetPage(fallbackPageId, 0, true);

    if (targetPage) {
      targetPage.items = [...targetPage.items, revivedFolder];
      return revivedFolder;
    }
    return null;
  };

  // Phase 1.8 (3-way only): Apply cross-folder & cross-page relocations (folders first to avoid missing targets)
  if (pendingRelocations.length > 0) {
    const sortedRelocations = [
      ...pendingRelocations.filter((r) => r.item.type === 'folder'),
      ...pendingRelocations.filter((r) => r.item.type !== 'folder'),
    ];

    for (const reloc of sortedRelocations) {
      const { item, targetLocation } = reloc;
      if (targetLocation.folderId) {
        const targetFolder = ensureFolderExistsInMerged(
          targetLocation.folderId,
          targetLocation.pageId,
        );
        if (targetFolder && !isDescendantOrSelf(item, targetFolder.id)) {
          targetFolder.children = [...(targetFolder.children ?? []), item];
          continue;
        }
      }

      const localPageIdx = local.pages.findIndex((p) => p.id === targetLocation.pageId);
      const targetPage = findOrCreateTargetPage(
        targetLocation.pageId,
        Math.max(localPageIdx, 0),
        true,
      );
      if (targetPage) {
        targetPage.items = [...targetPage.items, item];
      }
    }
  }

  // Phase 2: Merge newly added local items (and rescue local additions/edits inside remote-deleted folders)
  const matchedRemoteFolderIds = new Set<string>();

  const findFolderForTwoWayMerge = (
    items: DesktopItem[],
    folderNameKey: string,
    folderId: string,
  ): DesktopItem | null => {
    // 1. Exact ID match first (never mis-merges distinct folders with the same name)
    const exact = findFolderByIdInItems(items, folderId);
    if (exact) {
      matchedRemoteFolderIds.add(exact.id);
      return exact;
    }
    // 2. Name match fallback ONLY when no baseline exists (guest login union) AND candidate
    //    folder is not already claimed by a same-id local folder.
    if (!baseIndex && folderNameKey) {
      for (const item of items) {
        if (item.type === 'folder') {
          if (
            normalizeFolderNameKey(item.name) === folderNameKey &&
            !localIndex.folderIds.has(item.id) &&
            !matchedRemoteFolderIds.has(item.id)
          ) {
            matchedRemoteFolderIds.add(item.id);
            return item;
          }
          if (item.children?.length) {
            const nested = findFolderForTwoWayMerge(item.children, folderNameKey, folderId);
            if (nested) return nested;
          }
        }
      }
    }
    return null;
  };

  const findExistingFolderAcrossPagesTwoWay = (
    folderName: string,
    folderId: string,
  ): DesktopItem | null => {
    const exact = findFolderByIdAcrossPages(folderId);
    if (exact) {
      matchedRemoteFolderIds.add(exact.id);
      return exact;
    }
    if (baseIndex) return null;
    const key = normalizeFolderNameKey(folderName);
    for (const page of mergedPages) {
      const found = findFolderForTwoWayMerge(page.items, key, folderId);
      if (found) return found;
    }
    return null;
  };

  const isLocallyModifiedOrMovedBaseItem = (item: DesktopItem, loc: ItemLocation): boolean => {
    if (!baseIndex) return true;
    const baseNode = baseIndex.itemsById.get(item.id);
    if (!baseNode) return true;
    if (!sameLocation(loc, baseNode.location)) return true;
    if (item.type === 'folder' && baseNode.item.type === 'folder') {
      return folderMetaSignature(item) !== folderMetaSignature(baseNode.item);
    }
    return stableConfigSignature(item) !== stableConfigSignature(baseNode.item);
  };

  const extractNewOrRescuedFolderChildren = (
    children: DesktopItem[],
    pageId: string,
    parentFolderId: string,
    isInsideRemoteDeletedFolder: boolean,
  ): DesktopItem[] => {
    const kept: DesktopItem[] = [];
    const seenChildActions = new Set<SystemAction>();

    for (const child of children) {
      // Already placed in mergedPages (base item kept or relocated in Phase 1)
      if (handledBaseItemIds.has(child.id)) {
        continue;
      }

      const childLoc: ItemLocation = { pageId, folderId: parentFolderId };
      const existedInBase = Boolean(baseIndex?.itemsById.has(child.id));

      if (child.type === 'folder') {
        const subChildren = extractNewOrRescuedFolderChildren(
          child.children ?? [],
          pageId,
          child.id,
          existedInBase || isInsideRemoteDeletedFolder,
        );
        if (existedInBase) {
          // Remote deleted this subfolder -> rescue only if it contains locally added/modified children
          if (subChildren.length > 0) {
            const revived: DesktopItem = {
              ...cloneItemTree(child),
              id: ensureUniqueId(child.id, 'folder'),
              children: subChildren,
            };
            handledBaseItemIds.add(child.id);
            kept.push(revived);
          }
          continue;
        }
        // Brand-new local subfolder
        if (subChildren.length > 0 || (child.children?.length ?? 0) === 0) {
          const addedFolder: DesktopItem = {
            ...cloneItemTree(child),
            id: ensureUniqueId(child.id, 'folder'),
            children: subChildren,
          };
          kept.push(addedFolder);
        }
        continue;
      }

      if (existedInBase && !isLocallyModifiedOrMovedBaseItem(child, childLoc)) {
        // Unchanged base child deleted by remote -> respect deletion
        continue;
      }

      if (child.url) {
        const key = canonicalUrlKey(child.url);
        if (!key || seenUrls.has(key)) continue;
        seenUrls.add(key);
        const added: DesktopItem = {
          ...cloneItemTree(child),
          id: ensureUniqueId(child.id, child.type),
          size: '1x1',
        };
        if (existedInBase) handledBaseItemIds.add(child.id);
        kept.push(added);
      } else if (child.action && !seenChildActions.has(child.action)) {
        seenChildActions.add(child.action);
        const added: DesktopItem = {
          ...cloneItemTree(child),
          id: ensureUniqueId(child.id, child.type),
          size: '1x1',
        };
        if (existedInBase) handledBaseItemIds.add(child.id);
        kept.push(added);
      } else if (child.type === 'widget' && child.widgetType) {
        const added: DesktopItem = {
          ...cloneItemTree(child),
          id: ensureUniqueId(child.id, `widget-${child.widgetType}`),
        };
        if (existedInBase) handledBaseItemIds.add(child.id);
        registerWidget(added);
        kept.push(added);
      }
    }

    return kept;
  };

  const mergeFolderChildrenIntoTarget = (
    sourceFolder: DesktopItem,
    targetFolder: DesktopItem,
    pageId: string,
  ): boolean => {
    let mutated = false;
    const targetChildren = targetFolder.children ? [...targetFolder.children] : [];
    const existingActions = new Set(
      targetChildren.map((c) => c.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
    );

    for (const child of sourceFolder.children ?? []) {
      const childLoc: ItemLocation = { pageId, folderId: sourceFolder.id };

      if (child.type === 'folder') {
        const matchingSub = baseIndex
          ? findFolderByIdInItems(targetChildren, child.id)
          : findFolderForTwoWayMerge(targetChildren, normalizeFolderNameKey(child.name), child.id);

        if (matchingSub) {
          if (mergeFolderChildrenIntoTarget(child, matchingSub, pageId)) {
            mutated = true;
          }
          continue;
        }

        if (handledBaseItemIds.has(child.id)) {
          // Folder exists elsewhere (e.g. moved on remote) -> recurse into it there
          const existingElsewhere = findFolderByIdAcrossPages(child.id);
          if (
            existingElsewhere &&
            mergeFolderChildrenIntoTarget(child, existingElsewhere, pageId)
          ) {
            preservedLocalDraft = true;
          }
          continue;
        }

        const existedInBase = Boolean(baseIndex?.itemsById.has(child.id));
        const subChildren = extractNewOrRescuedFolderChildren(
          child.children ?? [],
          pageId,
          child.id,
          existedInBase,
        );
        if (existedInBase) {
          if (subChildren.length > 0) {
            const revived: DesktopItem = {
              ...cloneItemTree(child),
              id: ensureUniqueId(child.id, 'folder'),
              children: subChildren,
            };
            handledBaseItemIds.add(child.id);
            targetChildren.push(revived);
            mutated = true;
          }
          continue;
        }
        if (subChildren.length > 0 || (child.children?.length ?? 0) === 0) {
          const addedFolder: DesktopItem = {
            ...cloneItemTree(child),
            id: ensureUniqueId(child.id, 'folder'),
            children: subChildren,
          };
          targetChildren.push(addedFolder);
          mutated = true;
        }
        continue;
      }

      // Skip base items already placed in merged tree (kept or relocated in Phase 1)
      if (handledBaseItemIds.has(child.id)) {
        continue;
      }

      const existedInBase = Boolean(baseIndex?.itemsById.has(child.id));
      if (existedInBase && !isLocallyModifiedOrMovedBaseItem(child, childLoc)) {
        continue;
      }

      if (child.url) {
        const key = canonicalUrlKey(child.url);
        if (key && !seenUrls.has(key)) {
          seenUrls.add(key);
          const added: DesktopItem = {
            ...cloneItemTree(child),
            id: ensureUniqueId(child.id, child.type),
            size: '1x1',
          };
          if (existedInBase) handledBaseItemIds.add(child.id);
          targetChildren.push(added);
          mutated = true;
        }
      } else if (child.action && !existingActions.has(child.action)) {
        existingActions.add(child.action);
        const added: DesktopItem = {
          ...cloneItemTree(child),
          id: ensureUniqueId(child.id, child.type),
          size: '1x1',
        };
        if (existedInBase) handledBaseItemIds.add(child.id);
        targetChildren.push(added);
        mutated = true;
      }
    }

    if (mutated) {
      targetFolder.children = targetChildren;
    }
    return mutated;
  };

  for (let localPageIndex = 0; localPageIndex < local.pages.length; localPageIndex += 1) {
    const localPage = local.pages[localPageIndex];
    const pageAdditions: DesktopItem[] = [];

    for (const item of localPage.items) {
      const itemLoc: ItemLocation = { pageId: localPage.id, folderId: null };

      if (item.type === 'folder') {
        const existingFolder = baseIndex
          ? findFolderByIdAcrossPages(item.id)
          : findExistingFolderAcrossPagesTwoWay(item.name, item.id);

        if (existingFolder) {
          if (mergeFolderChildrenIntoTarget(item, existingFolder, localPage.id)) {
            preservedLocalDraft = true;
          }
          continue;
        }

        const existedInBase = Boolean(baseIndex?.itemsById.has(item.id));
        const uniqueChildren = extractNewOrRescuedFolderChildren(
          item.children ?? [],
          localPage.id,
          item.id,
          existedInBase,
        );

        if (existedInBase) {
          // Remote deleted this folder, but local added/modified children inside -> retain folder with rescued children!
          if (uniqueChildren.length > 0) {
            const revived: DesktopItem = {
              ...cloneItemTree(item),
              id: ensureUniqueId(item.id, 'folder'),
              children: uniqueChildren,
            };
            handledBaseItemIds.add(item.id);
            pageAdditions.push(revived);
            preservedLocalDraft = true;
          }
          continue;
        }

        // Brand-new local folder (never mis-merged with same-name folder when base exists)
        if (uniqueChildren.length > 0 || (item.children?.length ?? 0) === 0) {
          const addedFolder: DesktopItem = {
            ...cloneItemTree(item),
            id: ensureUniqueId(item.id, 'folder'),
            children: uniqueChildren,
          };
          pageAdditions.push(addedFolder);
          preservedLocalDraft = true;
        }
        continue;
      }

      // Skip base non-folder items already present in mergedPages (kept or relocated in Phase 1)
      if (handledBaseItemIds.has(item.id)) {
        continue;
      }

      // In 3-way merge, skip untouched base items that remote deleted
      const existedInBase = Boolean(baseIndex?.itemsById.has(item.id));
      if (existedInBase && !isLocallyModifiedOrMovedBaseItem(item, itemLoc)) {
        continue;
      }

      if (item.type === 'link' && item.url) {
        const key = canonicalUrlKey(item.url);
        if (!key || seenUrls.has(key)) continue;
        seenUrls.add(key);
        const added: DesktopItem = {
          ...cloneItemTree(item),
          id: ensureUniqueId(item.id, 'link'),
        };
        if (existedInBase) handledBaseItemIds.add(item.id);
        pageAdditions.push(added);
        preservedLocalDraft = true;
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
        if (isDuplicate) continue;

        const mergedWidget: DesktopItem = {
          ...cloneItemTree(item),
          id: ensureUniqueId(item.id, `widget-${item.widgetType}`),
        };
        if (existedInBase) handledBaseItemIds.add(item.id);
        registerWidget(mergedWidget);
        pageAdditions.push(mergedWidget);
        preservedLocalDraft = true;
      } else if (item.type === 'system' || item.type === 'tool') {
        if (item.action) {
          if (seenTopLevelActions.has(item.action)) continue;
          seenTopLevelActions.add(item.action);
          const added: DesktopItem = {
            ...cloneItemTree(item),
            id: ensureUniqueId(item.id, item.type),
          };
          if (existedInBase) handledBaseItemIds.add(item.id);
          pageAdditions.push(added);
          preservedLocalDraft = true;
        } else if (item.url) {
          const key = canonicalUrlKey(item.url);
          if (!key || seenUrls.has(key)) continue;
          seenUrls.add(key);
          const added: DesktopItem = {
            ...cloneItemTree(item),
            id: ensureUniqueId(item.id, item.type),
          };
          if (existedInBase) handledBaseItemIds.add(item.id);
          pageAdditions.push(added);
          preservedLocalDraft = true;
        }
      }
    }

    if (pageAdditions.length > 0) {
      const targetPage = findOrCreateTargetPage(localPage.id, localPageIndex, true);
      if (targetPage) {
        targetPage.items = [...targetPage.items, ...pageAdditions];
      }
    }
  }

  // Ensure remoteIndex reference is kept clean (used for diagnostics / type checks)
  void remoteIndex;

  // Phase 3: Merge Dock (with 3-way local deletion & addition handling)
  const baseDockById = base ? new Map(base.dock.map((d) => [d.id, d])) : null;
  const localDockIds = new Set(local.dock.map((d) => d.id));
  const localDockById = new Map(local.dock.map((d) => [d.id, d]));

  const retainedRemoteDock: DockItem[] = [];
  for (const remoteDockItem of remote.dock) {
    if (baseDockById) {
      const baseDockItem = baseDockById.get(remoteDockItem.id);
      if (baseDockItem) {
        const remoteUnchanged =
          stableConfigSignature(remoteDockItem) === stableConfigSignature(baseDockItem);
        if (!localDockIds.has(remoteDockItem.id) && remoteUnchanged) {
          preservedLocalDraft = true;
          continue;
        }
        const localDockMatch = localDockById.get(remoteDockItem.id);
        if (
          localDockMatch &&
          remoteUnchanged &&
          stableConfigSignature(localDockMatch) !== stableConfigSignature(baseDockItem)
        ) {
          retainedRemoteDock.push(deepClone(localDockMatch));
          preservedLocalDraft = true;
          continue;
        }
      }
    }
    retainedRemoteDock.push(deepClone(remoteDockItem));
  }

  const defaultDockIds = new Set(defaultDock.map((d) => d.id));
  const defaultDockUrlKeys = new Set(
    defaultDock.map((d) => canonicalUrlKey(d.url)).filter(Boolean),
  );
  const mergedDockIds = new Set(retainedRemoteDock.map((d) => d.id));
  const mergedDockUrls = new Set(
    retainedRemoteDock.map((d) => canonicalUrlKey(d.url)).filter(Boolean),
  );
  const mergedDockActions = new Set(
    retainedRemoteDock.map((d) => d.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
  );

  const extraDockItems: DockItem[] = [];
  for (const dockItem of local.dock) {
    const urlKey = canonicalUrlKey(dockItem.url);
    if (
      skipUnmodifiedDefaultDock &&
      !base &&
      remote.dock.length > 0 &&
      (defaultDockIds.has(dockItem.id) || (urlKey !== '' && defaultDockUrlKeys.has(urlKey)))
    ) {
      continue;
    }

    if (dockItem.id && mergedDockIds.has(dockItem.id)) continue;
    if (urlKey && mergedDockUrls.has(urlKey)) continue;
    if (dockItem.action && mergedDockActions.has(dockItem.action)) continue;

    if (baseDockById?.has(dockItem.id)) {
      continue;
    }

    if (urlKey) mergedDockUrls.add(urlKey);
    if (dockItem.action) mergedDockActions.add(dockItem.action);
    extraDockItems.push({
      ...deepClone(dockItem),
      id: ensureUniqueId(dockItem.id, 'dock'),
    });
    preservedLocalDraft = true;
  }

  const mergedDock =
    extraDockItems.length > 0 ? [...retainedRemoteDock, ...extraDockItems] : retainedRemoteDock;

  // Phase 4: Merge Todos strictly by `id` (never swallow distinct same-text todos)
  const remoteTodos = Array.isArray(remote.widgetData?.todos) ? remote.widgetData.todos : [];
  const localTodos = Array.isArray(local.widgetData?.todos) ? local.widgetData.todos : [];
  const baseTodos = Array.isArray(base?.widgetData?.todos) ? base.widgetData.todos : null;
  const baseTodoById = baseTodos ? new Map(baseTodos.map((t) => [t.id, t])) : null;
  const localTodoIds = new Set(localTodos.map((t) => t.id));

  const mergedTodos: TodoItem[] = [];
  for (const remoteTodo of remoteTodos) {
    if (baseTodoById) {
      const baseTodo = baseTodoById.get(remoteTodo.id);
      if (
        baseTodo &&
        !localTodoIds.has(remoteTodo.id) &&
        stableConfigSignature(remoteTodo) === stableConfigSignature(baseTodo)
      ) {
        preservedLocalDraft = true;
        continue;
      }
    }
    mergedTodos.push(deepClone(remoteTodo));
  }

  const todoIndexById = new Map(mergedTodos.map((t, idx) => [t.id, idx]));

  for (const localTodo of localTodos) {
    const existingIdx = localTodo.id ? todoIndexById.get(localTodo.id) : undefined;
    if (existingIdx !== undefined) {
      if (baseTodoById) {
        const baseTodo = baseTodoById.get(localTodo.id);
        const incomingTodo = mergedTodos[existingIdx];
        const localChanged =
          !baseTodo || stableConfigSignature(localTodo) !== stableConfigSignature(baseTodo);
        const incomingUnchanged = Boolean(
          baseTodo && stableConfigSignature(incomingTodo) === stableConfigSignature(baseTodo),
        );
        if (localChanged && incomingUnchanged) {
          mergedTodos[existingIdx] = deepClone(localTodo);
          preservedLocalDraft = true;
        }
      }
      continue;
    }

    if (baseTodoById?.has(localTodo.id)) {
      continue;
    }

    const todoId = localTodo.id || createId('todo');
    todoIndexById.set(todoId, mergedTodos.length);
    mergedTodos.push({
      ...deepClone(localTodo),
      id: todoId,
    });
    preservedLocalDraft = true;
  }

  // Phase 5: Merge Notes (3-way deletion + newer updatedAt / unconflicted local edit + new notes)
  const remoteNotes = Array.isArray(remote.widgetData?.notes) ? remote.widgetData.notes : [];
  const localNotes = Array.isArray(local.widgetData?.notes) ? local.widgetData.notes : [];
  const baseNotes = Array.isArray(base?.widgetData?.notes) ? base.widgetData.notes : null;
  const baseNoteById = baseNotes ? new Map(baseNotes.map((n) => [n.id, n])) : null;
  const localNoteIds = new Set(localNotes.map((n) => n.id));

  const mergedNotes: NoteItem[] = [];
  for (const remoteNote of remoteNotes) {
    if (baseNoteById) {
      const baseNote = baseNoteById.get(remoteNote.id);
      if (
        baseNote &&
        !localNoteIds.has(remoteNote.id) &&
        stableConfigSignature(remoteNote) === stableConfigSignature(baseNote)
      ) {
        preservedLocalDraft = true;
        continue;
      }
    }
    mergedNotes.push(deepClone(remoteNote));
  }

  const noteIndexById = new Map<string, number>();
  mergedNotes.forEach((note, idx) => {
    if (note.id) noteIndexById.set(note.id, idx);
  });

  for (const localNote of localNotes) {
    const existingIdx = localNote.id ? noteIndexById.get(localNote.id) : undefined;
    if (existingIdx !== undefined) {
      const incomingNote = mergedNotes[existingIdx];
      if (stableConfigSignature(localNote) === stableConfigSignature(incomingNote)) continue;

      const localTs = parseUpdatedAtMs(localNote.updatedAt);
      const incomingTs = parseUpdatedAtMs(incomingNote.updatedAt);
      const localIsNewer =
        Number.isFinite(localTs) && (!Number.isFinite(incomingTs) || localTs > incomingTs);

      const baseNote = baseNoteById?.get(localNote.id);
      const incomingUnchangedFromBase = Boolean(
        baseNote && stableConfigSignature(incomingNote) === stableConfigSignature(baseNote),
      );
      const localChangedFromBase = Boolean(
        baseNote && stableConfigSignature(localNote) !== stableConfigSignature(baseNote),
      );

      if (localIsNewer || (localChangedFromBase && incomingUnchangedFromBase)) {
        mergedNotes[existingIdx] = deepClone(localNote);
        preservedLocalDraft = true;
      }
      continue;
    }

    if (baseNoteById?.has(localNote.id)) {
      continue;
    }

    const noteId = localNote.id || createId('note');
    noteIndexById.set(noteId, mergedNotes.length);
    mergedNotes.push({
      ...deepClone(localNote),
      id: noteId,
    });
    preservedLocalDraft = true;
  }

  // Phase 6: Merge Pomodoro, Weather City/Coords, Search Engines, Favorite Wallpapers, Settings, Extra
  const pomodoroRes = mergePomodoroState(
    local.widgetData?.pomodoro,
    remote.widgetData.pomodoro,
    base?.widgetData?.pomodoro,
  );
  if (pomodoroRes.changed) {
    preservedLocalDraft = true;
  }

  const weatherRes = mergeWeatherLocation(
    local.widgetData?.weatherCity,
    local.widgetData?.weatherCoords,
    remote.widgetData.weatherCity,
    remote.widgetData.weatherCoords,
    base?.widgetData?.weatherCity,
    base?.widgetData?.weatherCoords,
    Boolean(base),
  );
  if (weatherRes.changed) {
    preservedLocalDraft = true;
  }

  const enginesRes = mergeSearchEngines(
    local.searchEngines ?? [],
    remote.searchEngines ?? [],
    base ? (base.searchEngines ?? []) : null,
    local.activeEngineId,
    remote.activeEngineId,
    base ? base.activeEngineId : null,
  );
  if (enginesRes.changed) {
    preservedLocalDraft = true;
  }

  const favWallpapersRes = mergeFavoriteWallpapers(
    local.favoriteWallpapers ?? [],
    remote.favoriteWallpapers ?? [],
    base ? (base.favoriteWallpapers ?? []) : null,
  );
  if (favWallpapersRes.changed) {
    preservedLocalDraft = true;
  }

  let mergedSettings = remote.settings;
  if (base?.settings && local.settings && remote.settings) {
    const settingsRes = mergeSettingsThreeWay(local.settings, remote.settings, base.settings);
    if (settingsRes.changed) {
      mergedSettings = settingsRes.settings;
      preservedLocalDraft = true;
    }
  }

  const extraRes = mergeExtraRecords(local.extra, remote.extra, base?.extra, Boolean(base));
  if (extraRes.changed) {
    preservedLocalDraft = true;
  }

  if (!preservedLocalDraft) {
    return {
      merged: remote,
      preservedLocalDraft: false,
    };
  }

  const mergedWidgetData = {
    ...deepClone(remote.widgetData),
    todos: mergedTodos,
    notes: mergedNotes,
    pomodoro: pomodoroRes.pomodoro,
    weatherCity: weatherRes.weatherCity,
  };
  if (weatherRes.weatherCoords !== undefined) {
    mergedWidgetData.weatherCoords = weatherRes.weatherCoords;
  } else {
    delete mergedWidgetData.weatherCoords;
  }

  const mergedConfig: DesktopConfig = {
    ...remote,
    pages: mergedPages,
    dock: mergedDock,
    searchEngines: enginesRes.searchEngines,
    activeEngineId: enginesRes.activeEngineId,
    favoriteWallpapers: favWallpapersRes.favoriteWallpapers,
    settings: mergedSettings,
    widgetData: mergedWidgetData,
  };
  if (extraRes.extra !== undefined) {
    mergedConfig.extra = extraRes.extra;
  } else {
    delete mergedConfig.extra;
  }

  return {
    merged: mergedConfig,
    preservedLocalDraft: true,
  };
}
