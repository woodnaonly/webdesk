import { create } from 'zustand';
import { ApiError, registerSessionExpiredHandler } from '@/api/client';
import { authApi, configApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import type {
  DesktopConfig,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '@/types';
import { buildMergedDesktopConfig } from '@/utils/configMerge';
import {
  getAuthToken,
  hydrateExtensionStorage,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '@/utils/extensionBridge';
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

// buildMergedDesktopConfig extracted to @/utils/configMerge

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
