import { create } from 'zustand';
import { ApiError } from '@/api/client';
import { authApi, configApi } from '@/api/endpoints';
import type {
  DesktopConfig,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '@/types';
import {
  hydrateExtensionStorage,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '@/utils/extensionBridge';
import { clearGuestDirtyFlag, isGuestConfigDirty, useDesktopStore } from './useDesktopStore';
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

async function syncDesktopAfterAuth(
  setPendingMerge: (pending: PendingConfigMerge | null) => void,
): Promise<void> {
  const desktop = useDesktopStore.getState();
  desktop.setCloudSyncEnabled(true);
  void useAiStore.getState().loadCloudSettings();

  try {
    const remote = await configApi.get();
    const guestDirty = isGuestConfigDirty();

    if (remote.isDefault && guestDirty) {
      // Brand new account with modified guest desktop -> push local config to cloud
      await desktop.syncNow();
    } else if (!remote.isDefault && guestDirty) {
      // Both cloud and local have customizations -> let user decide (and keep remote ready)
      setPendingMerge({
        remoteConfig: remote.config,
        remoteVersion: remote.version,
        remoteUpdatedAt: remote.updatedAt,
      });
    } else if (!remote.isDefault) {
      // Clean login -> hydrate desktop from cloud
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
    } else {
      // Both default -> mark synced
      clearGuestDirtyFlag();
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
    }
  } catch {
    // Backend may be offline or config fetch failed; keep local state usable
  }
}

let extensionStorageSubscribed = false;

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
    try {
      const user = await authApi.me();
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
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
      }
      syncExtensionMetadata(useDesktopStore.getState().pages, null);
      useDesktopStore.getState().setCloudSyncEnabled(false);
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        isInitialized: true,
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

    if (strategy === 'useRemote') {
      desktop.applyRemoteConfig(
        pending.remoteConfig,
        pending.remoteVersion,
        pending.remoteUpdatedAt,
      );
    } else if (strategy === 'useLocal') {
      await desktop.syncNow();
    } else if (strategy === 'mergeIcons') {
      const local = desktop.getDesktopConfig();
      const remote = pending.remoteConfig;

      // Collect existing remote URLs to avoid duplicates
      const existingUrls = new Set<string>();
      for (const page of remote.pages) {
        for (const item of page.items) {
          if (item.url) existingUrls.add(item.url);
          if (item.children) {
            for (const c of item.children) {
              if (c.url) existingUrls.add(c.url);
            }
          }
        }
      }

      const extraItems = local.pages.flatMap((p) =>
        p.items.filter((it) => it.type === 'link' && it.url && !existingUrls.has(it.url)),
      );

      const mergedPages = remote.pages.map((p, idx) =>
        idx === 0 ? { ...p, items: [...p.items, ...extraItems] } : p,
      );

      desktop.applyRemoteConfig(
        { ...remote, pages: mergedPages },
        pending.remoteVersion,
        pending.remoteUpdatedAt,
      );
      await desktop.syncNow();
    }

    set({ pendingMerge: null });
  },
}));
