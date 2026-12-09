import { isJwtExpired } from '@webdesk/shared';
import { create } from 'zustand';
import {
  ApiError,
  bumpApiSessionEpoch,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
} from '../api/client.ts';
import { authApi, configApi } from '../api/endpoints.ts';
import { toast } from '../utils/toastBus.ts';
import type {
  DesktopConfig,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '../types/index.ts';
import { buildMergedDesktopConfig } from '../utils/configMerge.ts';
import {
  getAuthToken,
  hydrateExtensionStorage,
  isChromeExtension,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '../utils/extensionBridge.ts';
import {
  isBrowserOffline,
  registerInitialHydrationHandler,
  setPendingInitialHydrationState,
  type InitialHydrationResult,
} from './desktop/cloudSyncEngine.ts';
import {
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  isCloudConfigDirty,
  isGuestConfigDirty,
  registerAuthStatusGetter,
  registerConfigConflictHandler,
  useDesktopStore,
} from './useDesktopStore.ts';
import { useAiStore } from './useAiStore.ts';

export type ConfigMergeStrategy = 'useRemote' | 'useLocal' | 'mergeIcons';

export interface PendingConfigMerge {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
}

interface PendingHydrationContext {
  userId: string;
  hadGuestDirtyOnLogin: boolean;
}

export interface AuthStoreState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  pendingMerge: PendingConfigMerge | null;
  pendingInitialHydration: boolean;
  pendingAuthRecovery: boolean;

  initAuth: () => Promise<void>;
  refreshAuth: () => Promise<void>;
  login: (req: LoginRequest) => Promise<UserProfile>;
  register: (req: RegisterRequest) => Promise<UserProfile>;
  logout: () => Promise<void>;
  deleteAccount: (currentPassword: string) => Promise<void>;
  updateProfile: (req: UpdateProfileRequest) => Promise<UserProfile>;
  resolveConfigMerge: (strategy: ConfigMergeStrategy) => Promise<void>;
  clearError: () => void;
}

let pendingHydrationContext: PendingHydrationContext | null = null;

function clearInitialHydrationTracking(): void {
  pendingHydrationContext = null;
  setPendingInitialHydrationState(false);
}

async function performRemoteInitialHydration(
  userId: string,
  hadGuestDirtyOnLogin: boolean,
  setPendingMerge: (pending: PendingConfigMerge | null) => void,
  setPendingHydrationFlag: (pending: boolean) => void,
  triggerImmediateSaveOnPush: boolean,
): Promise<InitialHydrationResult> {
  try {
    const remote = await configApi.get();

    // Guard against stale async completion if user logged out or switched accounts mid-flight
    const currentAuth = useAuthStore.getState();
    if (!currentAuth.isAuthenticated || String(currentAuth.user?.id ?? '') !== String(userId)) {
      clearInitialHydrationTracking();
      setPendingHydrationFlag(false);
      return 'aborted';
    }

    const desktop = useDesktopStore.getState();
    const hasUnsyncedLocal =
      hadGuestDirtyOnLogin || isGuestConfigDirty() || isCloudConfigDirty(userId) || desktop.isDirty;

    clearInitialHydrationTracking();
    setPendingHydrationFlag(false);

    if (remote.isDefault && hasUnsyncedLocal) {
      // Brand new account with modified local desktop -> adopt base version, enable sync, push to cloud
      desktop.setConfigVersion(remote.version);
      desktop.setCloudSyncEnabled(true);
      if (triggerImmediateSaveOnPush) {
        await desktop.syncNow();
        return 'synced';
      }
      return 'needsPush';
    }

    if (!remote.isDefault && hasUnsyncedLocal) {
      // Both cloud and local have customizations -> pause cloud sync and let user decide
      setPendingMerge({
        remoteConfig: remote.config,
        remoteVersion: remote.version,
        remoteUpdatedAt: remote.updatedAt,
      });
      useDesktopStore.setState({ syncStatus: 'idle', syncError: null });
      return 'pendingMerge';
    }

    if (!remote.isDefault) {
      // Clean login -> enable sync and hydrate desktop from cloud
      desktop.setCloudSyncEnabled(true);
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
      return 'synced';
    }

    // Both default -> mark synced and enable cloud sync
    clearGuestDirtyFlag();
    clearCloudDirtyFlag(userId);
    desktop.setCloudSyncEnabled(true);
    desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
    return 'synced';
  } catch (err) {
    const currentAuth = useAuthStore.getState();
    if (
      (err instanceof ApiError && err.status === 401) ||
      !currentAuth.isAuthenticated ||
      String(currentAuth.user?.id ?? '') !== String(userId)
    ) {
      clearInitialHydrationTracking();
      setPendingHydrationFlag(false);
      return 'aborted';
    }

    // Transient network / server failure: record pendingInitialHydration so manual `syncNow()`
    // or automatic `online` reconnect re-runs `configApi.get()` first instead of leaving cloudSyncEnabled stuck at false
    const isOffline = isBrowserOffline() || (err instanceof ApiError && err.status === 0);
    const errMsg =
      err instanceof Error ? err.message : '首次获取云端桌面配置失败，网络恢复后将自动重连';

    pendingHydrationContext = { userId, hadGuestDirtyOnLogin };
    setPendingHydrationFlag(true);
    setPendingInitialHydrationState(true, {
      status: isOffline ? 'offline' : 'error',
      error: errMsg,
      scheduleRetry: !isOffline,
    });
    return 'failed';
  }
}

async function syncDesktopAfterAuth(
  user: UserProfile,
  setPendingMerge: (pending: PendingConfigMerge | null) => void,
  setPendingHydrationFlag: (pending: boolean) => void,
): Promise<void> {
  const desktop = useDesktopStore.getState();
  // Flush any pending 250ms debounced local edits under the previous scope BEFORE binding user.id
  desktop.flushLocalPersistence();
  clearInitialHydrationTracking();
  setPendingHydrationFlag(false);

  const prevBoundUserId = desktop.boundUserId;
  const isTransitionFromGuest = prevBoundUserId === null;
  const isAccountSwitch = prevBoundUserId !== null && String(prevBoundUserId) !== String(user.id);

  // Keep cloudSyncEnabled OFF until we verify there is no conflict (or merge is resolved)
  desktop.setCloudSyncEnabled(false);

  const guestHadEdits = isTransitionFromGuest && isGuestConfigDirty();

  if (isAccountSwitch) {
    // Switching directly between two logged-in accounts: discard User A's in-memory desktop and load User B's local cache
    desktop.setBoundUserId(user.id, { hydrateUserCache: true });
  } else if (isTransitionFromGuest) {
    // Guest -> User login: only keep guest's in-memory desktop if guest actually made unsaved edits
    desktop.setBoundUserId(user.id, { hydrateUserCache: !guestHadEdits });
  } else {
    desktop.setBoundUserId(user.id);
  }

  // Bind isolated AI storage namespace to user.id BEFORE fetching user's cloud AI settings
  useAiStore.getState().bindAccount(user.id);
  void useAiStore.getState().loadCloudSettings();

  await performRemoteInitialHydration(
    user.id,
    guestHadEdits,
    setPendingMerge,
    setPendingHydrationFlag,
    true,
  );
}

let extensionStorageSubscribed = false;
let isSilentAuthCheckInProgress = false;
let lastSessionExpiredToastAt = 0;
let inFlightRefreshAuth: Promise<void> | null = null;
let inFlightInitAuth: Promise<void> | null = null;
let authRecoveryCleanup: (() => void) | null = null;

function isTransientAuthFailure(err: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (err instanceof ApiError) {
    return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
  }
  return err instanceof TypeError;
}

function clearAuthRecoveryListeners(): void {
  if (authRecoveryCleanup) {
    authRecoveryCleanup();
    authRecoveryCleanup = null;
  }
}

function registerAuthRecoveryListeners(): void {
  if (authRecoveryCleanup || typeof window === 'undefined') return;

  const triggerRecovery = () => {
    if (isBrowserOffline()) return;
    const state = useAuthStore.getState();
    if (!state.pendingAuthRecovery || state.isAuthenticated) {
      clearAuthRecoveryListeners();
      return;
    }
    void state.refreshAuth();
  };

  const onOnline = () => {
    triggerRecovery();
  };
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      triggerRecovery();
    }
  };

  const win = window;
  const doc = typeof document !== 'undefined' ? document : null;
  win.addEventListener('online', onOnline);
  doc?.addEventListener('visibilitychange', onVisibilityChange);

  authRecoveryCleanup = () => {
    win.removeEventListener('online', onOnline);
    doc?.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

export function resetAuthStoreInternalsForTests(): void {
  clearAuthRecoveryListeners();
  clearInitialHydrationTracking();
  inFlightRefreshAuth = null;
  inFlightInitAuth = null;
  isSilentAuthCheckInProgress = false;
  extensionStorageSubscribed = false;
  lastSessionExpiredToastAt = 0;
}

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  isInitialized: false,
  error: null,
  pendingMerge: null,
  pendingInitialHydration: false,
  pendingAuthRecovery: false,

  clearError: () => set({ error: null }),

  refreshAuth: async () => {
    if (inFlightRefreshAuth) {
      return inFlightRefreshAuth;
    }

    const task = (async () => {
      set({ isLoading: true });
      await hydrateExtensionStorage();

      const inExtension = isChromeExtension();
      const tokenBeforeCheck = getAuthToken();

      // Only short-circuit in Chrome Extension mode where Bearer token is required;
      // in regular Web mode, `getAuthToken()` is null after page reload because auth relies on HttpOnly session cookies (`credentials: 'include'`).
      if (inExtension && !tokenBeforeCheck) {
        bumpApiSessionEpoch();
        clearInitialHydrationTracking();
        clearAuthRecoveryListeners();
        if (
          useDesktopStore.getState().boundUserId !== null ||
          useAiStore.getState().boundUserId !== null
        ) {
          useDesktopStore.getState().resetAfterLogout();
          useAiStore.getState().resetOnLogout();
        } else {
          useAiStore.getState().bindAccount(null);
          syncExtensionMetadata(useDesktopStore.getState().pages, null);
          useDesktopStore.getState().setCloudSyncEnabled(false);
        }
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          isInitialized: true,
          pendingMerge: null,
          pendingInitialHydration: false,
          pendingAuthRecovery: false,
        });
        return;
      }

      const hasValidLocalToken = Boolean(tokenBeforeCheck && !isJwtExpired(tokenBeforeCheck, 0));
      const hadPriorSession =
        Boolean(tokenBeforeCheck) ||
        get().isAuthenticated ||
        useDesktopStore.getState().boundUserId !== null ||
        useAiStore.getState().boundUserId !== null;

      isSilentAuthCheckInProgress = true;
      try {
        const user = await authApi.me();
        isSilentAuthCheckInProgress = false;
        clearAuthRecoveryListeners();
        if (String(get().user?.id ?? '') !== String(user.id)) {
          bumpApiSessionEpoch();
        }
        useAiStore.getState().bindAccount(user.id);
        set({
          user,
          isAuthenticated: true,
          isLoading: false,
          isInitialized: true,
          pendingAuthRecovery: false,
          error: null,
        });
        await syncDesktopAfterAuth(
          user,
          (pending) => set({ pendingMerge: pending }),
          (pendingHydration) => set({ pendingInitialHydration: pendingHydration }),
        );
        syncExtensionMetadata(useDesktopStore.getState().pages, user);
      } catch (err) {
        isSilentAuthCheckInProgress = false;
        clearInitialHydrationTracking();
        if (err instanceof ApiError && err.status === 401) {
          clearAuthRecoveryListeners();
          setAuthToken(null);
          bumpApiSessionEpoch();
          if (hadPriorSession) {
            useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
            useAiStore.getState().resetOnLogout();
            const now = Date.now();
            if (now - lastSessionExpiredToastAt > 3000) {
              lastSessionExpiredToastAt = now;
              toast.info('登录状态已过期，请重新登录');
            }
          } else {
            useAiStore.getState().bindAccount(null);
            syncExtensionMetadata(useDesktopStore.getState().pages, null);
            useDesktopStore.getState().setCloudSyncEnabled(false);
          }
          set({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            isInitialized: true,
            pendingMerge: null,
            pendingInitialHydration: false,
            pendingAuthRecovery: false,
          });
          return;
        }

        // Offline / transient network or 5xx cold boot with a valid (unexpired) local token
        // (or prior Web bound account): preserve META.user and local bound cache, mark offline/error,
        // and register `online` / `visibilitychange` listeners to auto-retry `refreshAuth()`.
        if (
          isTransientAuthFailure(err) &&
          (hasValidLocalToken || (!inExtension && hadPriorSession))
        ) {
          const offline = isBrowserOffline() || (err instanceof ApiError && err.status === 0);
          const errMsg = offline
            ? '当前处于离线状态，联网后将自动恢复登录与云同步'
            : err instanceof Error && err.message
              ? err.message
              : '连接服务器失败，网络恢复后将自动重连';

          useDesktopStore.setState({
            cloudSyncEnabled: false,
            syncStatus: offline ? 'offline' : 'error',
            syncError: errMsg,
          });
          set({
            isLoading: false,
            isInitialized: true,
            pendingAuthRecovery: true,
            error: errMsg,
          });
          registerAuthRecoveryListeners();
          return;
        }

        clearAuthRecoveryListeners();
        syncExtensionMetadata(useDesktopStore.getState().pages, null);
        useDesktopStore.getState().setCloudSyncEnabled(false);
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          isInitialized: true,
          pendingMerge: null,
          pendingInitialHydration: false,
          pendingAuthRecovery: false,
        });
      }
    })().finally(() => {
      if (inFlightRefreshAuth === task) {
        inFlightRefreshAuth = null;
      }
    });

    inFlightRefreshAuth = task;
    return task;
  },

  initAuth: async () => {
    if (get().isInitialized) return;
    if (inFlightInitAuth) {
      return inFlightInitAuth;
    }

    const task = (async () => {
      if (get().isInitialized) return;
      if (!extensionStorageSubscribed) {
        extensionStorageSubscribed = true;
        subscribeExtensionStorageChanges({
          onAuthTokenChange: (token) => {
            bumpApiSessionEpoch();
            if (!token && (get().isAuthenticated || get().pendingAuthRecovery)) {
              clearInitialHydrationTracking();
              clearAuthRecoveryListeners();
              useDesktopStore.getState().resetAfterLogout();
              useAiStore.getState().resetOnLogout();
              syncExtensionMetadata(useDesktopStore.getState().pages, null);
              set({
                user: null,
                isAuthenticated: false,
                pendingMerge: null,
                pendingInitialHydration: false,
                pendingAuthRecovery: false,
              });
            } else if (token && !get().isAuthenticated) {
              void get().refreshAuth();
            }
          },
          onAuthStorageModeChange: (mode) => {
            bumpApiSessionEpoch();
            if (mode === 'session' && !getAuthToken()) {
              const hasBoundSession =
                get().isAuthenticated ||
                get().pendingAuthRecovery ||
                useDesktopStore.getState().boundUserId !== null ||
                useAiStore.getState().boundUserId !== null;
              if (hasBoundSession) {
                clearInitialHydrationTracking();
                clearAuthRecoveryListeners();
                useDesktopStore.getState().resetAfterLogout({ purgeAccountData: true });
                useAiStore.getState().resetOnLogout({ purgeAccountData: true });
                syncExtensionMetadata(useDesktopStore.getState().pages, null);
                set({
                  user: null,
                  isAuthenticated: false,
                  pendingMerge: null,
                  pendingInitialHydration: false,
                  pendingAuthRecovery: false,
                });
              }
            }
          },
          onServerUrlChange: () => {
            bumpApiSessionEpoch();
            void get().refreshAuth();
          },
        });
      }
      await get().refreshAuth();
    })().finally(() => {
      if (inFlightInitAuth === task) {
        inFlightInitAuth = null;
      }
    });

    inFlightInitAuth = task;
    return task;
  },

  login: async (req) => {
    set({ isLoading: true, error: null });
    try {
      const res = await authApi.login(req);
      clearAuthRecoveryListeners();
      setAuthToken(res.token);
      bumpApiSessionEpoch();
      useAiStore.getState().bindAccount(res.user.id);
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        isInitialized: true,
        pendingAuthRecovery: false,
        error: null,
      });
      await syncDesktopAfterAuth(
        res.user,
        (pending) => set({ pendingMerge: pending }),
        (pendingHydration) => set({ pendingInitialHydration: pendingHydration }),
      );
      syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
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
      clearAuthRecoveryListeners();
      setAuthToken(res.token);
      bumpApiSessionEpoch();
      useAiStore.getState().bindAccount(res.user.id);
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        isInitialized: true,
        pendingAuthRecovery: false,
        error: null,
      });
      await syncDesktopAfterAuth(
        res.user,
        (pending) => set({ pendingMerge: pending }),
        (pendingHydration) => set({ pendingInitialHydration: pendingHydration }),
      );
      syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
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
    clearInitialHydrationTracking();
    clearAuthRecoveryListeners();
    const outgoingUserId = get().user?.id ?? useDesktopStore.getState().boundUserId;
    setAuthToken(null);
    bumpApiSessionEpoch();
    clearCloudDirtyFlag(outgoingUserId);
    useDesktopStore.getState().resetAfterLogout();
    useAiStore.getState().resetOnLogout();
    syncExtensionMetadata(useDesktopStore.getState().pages, null);
    set({
      user: null,
      isAuthenticated: false,
      pendingMerge: null,
      pendingInitialHydration: false,
      pendingAuthRecovery: false,
      error: null,
    });
  },

  deleteAccount: async (currentPassword) => {
    set({ isLoading: true, error: null });
    try {
      await authApi.deleteAccount(currentPassword);
      clearInitialHydrationTracking();
      clearAuthRecoveryListeners();
      const outgoingUserId = get().user?.id ?? useDesktopStore.getState().boundUserId;
      setAuthToken(null);
      bumpApiSessionEpoch();
      clearCloudDirtyFlag(outgoingUserId);
      useDesktopStore.getState().resetAfterLogout({ purgeAccountData: true });
      useAiStore.getState().resetOnLogout({ purgeAccountData: true });
      syncExtensionMetadata(useDesktopStore.getState().pages, null);
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        pendingMerge: null,
        pendingInitialHydration: false,
        pendingAuthRecovery: false,
        error: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '注销账号失败';
      set({ isLoading: false, error: msg });
      throw err;
    }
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
    clearInitialHydrationTracking();
    set({ pendingMerge: null, pendingInitialHydration: false });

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

      desktop.applyRemoteConfig(mergedConfig, pending.remoteVersion, pending.remoteUpdatedAt);
      desktop.setCloudSyncEnabled(true);
      await desktop.syncNow();
    }
  },
}));

// Wire global 401 session expiration, session auth status query, initial hydration recovery & 409 conflict handlers
registerSessionAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);
registerAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);

registerInitialHydrationHandler(async () => {
  const authState = useAuthStore.getState();
  if (!authState.isAuthenticated || !authState.user) {
    clearInitialHydrationTracking();
    useAuthStore.setState({ pendingInitialHydration: false });
    return 'aborted';
  }

  const ctx = pendingHydrationContext ?? {
    userId: authState.user.id,
    hadGuestDirtyOnLogin: false,
  };

  void useAiStore.getState().loadCloudSettings();

  return performRemoteInitialHydration(
    ctx.userId,
    ctx.hadGuestDirtyOnLogin,
    (pending) => useAuthStore.setState({ pendingMerge: pending }),
    (pendingHydration) => useAuthStore.setState({ pendingInitialHydration: pendingHydration }),
    false,
  );
});

registerSessionExpiredHandler((message) => {
  if (isSilentAuthCheckInProgress) return;
  const wasAuthenticated = useAuthStore.getState().isAuthenticated;
  const hasBoundSession =
    wasAuthenticated ||
    useDesktopStore.getState().boundUserId !== null ||
    useAiStore.getState().boundUserId !== null;

  clearInitialHydrationTracking();
  clearAuthRecoveryListeners();
  setAuthToken(null);
  if (hasBoundSession) {
    useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
    useAiStore.getState().resetOnLogout();
  } else {
    useDesktopStore.getState().setCloudSyncEnabled(false);
  }
  syncExtensionMetadata(useDesktopStore.getState().pages, null);
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    pendingMerge: null,
    pendingInitialHydration: false,
    pendingAuthRecovery: false,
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
