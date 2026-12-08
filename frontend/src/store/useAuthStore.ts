import { create } from 'zustand';
import { ApiError, registerSessionExpiredHandler } from '@/api/client';
import { authApi, configApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { DEFAULT_DOCK } from '@/data/defaultPresets';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '@/types';
import {
  getAuthToken,
  hydrateExtensionStorage,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '@/utils/extensionBridge';
import { createId } from '@/utils/layout';
import {
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  isCloudConfigDirty,
  isGuestConfigDirty,
  registerConfigConflictHandler,
  useDesktopStore,
} from './useDesktopStore';
import { useAiStore } from './useAiStore';

export type ConfigMergeStrategy = 'useRemote' | 'useLocal' | 'mergeIcons';

export interface PendingConfigMerge {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
}

export interface AuthStoreState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  pendingMerge: PendingConfigMerge | null;

  initAuth: () => Promise<void>;
  refreshAuth: () => Promise<void>;
  login: (req: LoginRequest) => Promise<UserProfile>;
  register: (req: RegisterRequest) => Promise<UserProfile>;
  logout: () => Promise<void>;
  updateProfile: (req: UpdateProfileRequest) => Promise<UserProfile>;
  resolveConfigMerge: (strategy: ConfigMergeStrategy) => Promise<void>;
  clearError: () => void;
}

function canonicalUrlKey(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

function normalizeFolderNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Merge guest/local desktop customizations into remote config:
 * - Top-level links (deduplicated by URL)
 * - Recursive folder merging (same-name folders merge children deduplicated by URL;
 *   unique local folders are preserved as whole folders)
 * - Custom dock items added locally (excluding unmodified default preset dock items)
 * - Non-empty local widgetData (todos / notes) preserved when remote todos / notes are empty
 */
function buildMergedDesktopConfig(local: DesktopConfig, remote: DesktopConfig): DesktopConfig {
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
  const defaultDockIds = new Set(DEFAULT_DOCK.map((d) => d.id));
  const defaultDockUrlKeys = new Set(
    DEFAULT_DOCK.map((d) => canonicalUrlKey(d.url)).filter(Boolean),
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

async function syncDesktopAfterAuth(
  setPendingMerge: (pending: PendingConfigMerge | null) => void,
): Promise<void> {
  const desktop = useDesktopStore.getState();
  // Keep cloudSyncEnabled OFF until we verify there is no conflict (or merge is resolved)
  desktop.setCloudSyncEnabled(false);
  void useAiStore.getState().loadCloudSettings();

  try {
    const remote = await configApi.get();
    const hasUnsyncedLocal = isGuestConfigDirty() || isCloudConfigDirty();

    if (remote.isDefault && hasUnsyncedLocal) {
      // Brand new account with modified local desktop -> adopt base version, enable sync, push to cloud
      desktop.setConfigVersion(remote.version);
      desktop.setCloudSyncEnabled(true);
      await desktop.syncNow();
    } else if (!remote.isDefault && hasUnsyncedLocal) {
      // Both cloud and local have customizations -> pause cloud sync and let user decide
      setPendingMerge({
        remoteConfig: remote.config,
        remoteVersion: remote.version,
        remoteUpdatedAt: remote.updatedAt,
      });
    } else if (!remote.isDefault) {
      // Clean login -> enable sync and hydrate desktop from cloud
      desktop.setCloudSyncEnabled(true);
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
    } else {
      // Both default -> mark synced and enable cloud sync
      clearGuestDirtyFlag();
      clearCloudDirtyFlag();
      desktop.setCloudSyncEnabled(true);
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
    }
  } catch {
    // Backend may be offline or config fetch failed; keep local state usable without overwriting cloud
  }
}

let extensionStorageSubscribed = false;
let isSilentAuthCheckInProgress = false;
let lastSessionExpiredToastAt = 0;

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  isInitialized: false,
  error: null,
  pendingMerge: null,

  clearError: () => set({ error: null }),

  refreshAuth: async () => {
    set({ isLoading: true });
    await hydrateExtensionStorage();

    const tokenBeforeCheck = getAuthToken();
    if (!tokenBeforeCheck) {
      syncExtensionMetadata(useDesktopStore.getState().pages, null);
      useDesktopStore.getState().setCloudSyncEnabled(false);
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        isInitialized: true,
        pendingMerge: null,
      });
      return;
    }

    isSilentAuthCheckInProgress = true;
    try {
      const user = await authApi.me();
      isSilentAuthCheckInProgress = false;
      syncExtensionMetadata(useDesktopStore.getState().pages, user);
      set({
        user,
        isAuthenticated: true,
        isLoading: false,
        isInitialized: true,
        error: null,
      });
      await syncDesktopAfterAuth((pending) => set({ pendingMerge: pending }));
    } catch (err) {
      isSilentAuthCheckInProgress = false;
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
        const now = Date.now();
        if (now - lastSessionExpiredToastAt > 3000) {
          lastSessionExpiredToastAt = now;
          toast.info('登录状态已过期，请重新登录');
        }
      }
      syncExtensionMetadata(useDesktopStore.getState().pages, null);
      useDesktopStore.getState().setCloudSyncEnabled(false);
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        isInitialized: true,
        pendingMerge: null,
      });
    }
  },

  initAuth: async () => {
    if (get().isInitialized) return;
    if (!extensionStorageSubscribed) {
      extensionStorageSubscribed = true;
      subscribeExtensionStorageChanges({
        onAuthTokenChange: (token) => {
          if (!token && get().isAuthenticated) {
            useDesktopStore.getState().setCloudSyncEnabled(false);
            syncExtensionMetadata(useDesktopStore.getState().pages, null);
            set({ user: null, isAuthenticated: false, pendingMerge: null });
          } else if (token && !get().isAuthenticated) {
            void get().refreshAuth();
          }
        },
        onServerUrlChange: () => {
          void get().refreshAuth();
        },
      });
    }
    await get().refreshAuth();
  },

  login: async (req) => {
    set({ isLoading: true, error: null });
    try {
      const res = await authApi.login(req);
      setAuthToken(res.token);
      syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        isInitialized: true,
        error: null,
      });
      await syncDesktopAfterAuth((pending) => set({ pendingMerge: pending }));
      return res.user;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录失败';
      set({ isLoading: false, error: msg });
      throw err;
    }
  },

  register: async (req) => {
    set({ isLoading: true, error: null });
    try {
      const res = await authApi.register(req);
      setAuthToken(res.token);
      syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        isInitialized: true,
        error: null,
      });
      await syncDesktopAfterAuth((pending) => set({ pendingMerge: pending }));
      return res.user;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '注册失败';
      set({ isLoading: false, error: msg });
      throw err;
    }
  },

  logout: async () => {
    try {
      await authApi.logout();
    } catch {
      // Clear client state even if server request fails
    }
    setAuthToken(null);
    clearCloudDirtyFlag();
    syncExtensionMetadata(useDesktopStore.getState().pages, null);
    useDesktopStore.getState().setCloudSyncEnabled(false);
    set({
      user: null,
      isAuthenticated: false,
      pendingMerge: null,
      error: null,
    });
  },

  updateProfile: async (req) => {
    set({ isLoading: true, error: null });
    try {
      const updated = await authApi.updateProfile(req);
      syncExtensionMetadata(useDesktopStore.getState().pages, updated);
      set({ user: updated, isLoading: false });
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新资料失败';
      set({ isLoading: false, error: msg });
      throw err;
    }
  },

  resolveConfigMerge: async (strategy) => {
    const pending = get().pendingMerge;
    if (!pending) return;

    const desktop = useDesktopStore.getState();
    set({ pendingMerge: null });

    if (strategy === 'useRemote') {
      desktop.setCloudSyncEnabled(true);
      desktop.applyRemoteConfig(
        pending.remoteConfig,
        pending.remoteVersion,
        pending.remoteUpdatedAt,
      );
    } else if (strategy === 'useLocal') {
      desktop.setConfigVersion(pending.remoteVersion);
      desktop.setCloudSyncEnabled(true);
      await desktop.syncNow();
    } else if (strategy === 'mergeIcons') {
      const local = desktop.getDesktopConfig();
      const mergedConfig = buildMergedDesktopConfig(local, pending.remoteConfig);

      desktop.applyRemoteConfig(
        mergedConfig,
        pending.remoteVersion,
        pending.remoteUpdatedAt,
      );
      desktop.setCloudSyncEnabled(true);
      await desktop.syncNow();
    }
  },
}));

// Wire global 401 session expiration & 409 optimistic lock conflict handlers
registerSessionExpiredHandler((message) => {
  if (isSilentAuthCheckInProgress) return;
  const wasAuthenticated = useAuthStore.getState().isAuthenticated;

  useDesktopStore.getState().setCloudSyncEnabled(false);
  syncExtensionMetadata(useDesktopStore.getState().pages, null);
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    pendingMerge: null,
    error: message || '登录状态已失效，请重新登录',
  });

  if (wasAuthenticated) {
    const now = Date.now();
    if (now - lastSessionExpiredToastAt > 3000) {
      lastSessionExpiredToastAt = now;
      toast.error('登录状态已失效，已降级为本地模式，请重新登录');
    }
  }
});

registerConfigConflictHandler((conflict) => {
  if (!useAuthStore.getState().isAuthenticated) return;
  useAuthStore.setState({
    pendingMerge: {
      remoteConfig: conflict.remoteConfig,
      remoteVersion: conflict.remoteVersion,
      remoteUpdatedAt: conflict.remoteUpdatedAt,
    },
  });
  toast.info('检测到云端配置版本更新，请选择合并方式');
});
