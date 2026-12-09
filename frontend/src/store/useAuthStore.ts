import { isJwtExpired } from '@webdesk/shared';
import { create } from 'zustand';
import {
  ApiError,
  bumpApiSessionEpoch,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
} from '../api/client.ts';
import { authApi, configApi } from '../api/endpoints.ts';
import type {
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '../types/index.ts';
import type { BoundUserId } from '../utils/accountStorage.ts';
import {
  getAuthToken,
  hydrateExtensionStorage,
  isChromeExtension,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '../utils/extensionBridge.ts';
import { toast } from '../utils/toastBus.ts';
import type {
  AuthActionContext,
  ConfigMergeStrategy,
  PendingConfigMerge,
} from './auth/authUserActions.ts';
import {
  isBrowserOffline,
  registerCrossTabBoundUserChangeHandler,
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

export type { ConfigMergeStrategy, PendingConfigMerge };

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

interface AuthRuntimeCoordinator {
  pendingHydrationContext: PendingHydrationContext | null;
  extensionStorageSubscribed: boolean;
  isSilentAuthCheckInProgress: boolean;
  lastSessionExpiredToastAt: number;
  inFlightRefreshAuth: Promise<void> | null;
  inFlightCrossTabTargetUserId: BoundUserId | null;
  pendingCrossTabTargetUserId: BoundUserId | null;
  pendingCrossTabRefresh: boolean;
  inFlightInitAuth: Promise<void> | null;
  authRecoveryCleanup: (() => void) | null;
  clearAuthRecoveryListeners: () => void;
  clearInitialHydrationTracking: () => void;
  reset: () => void;
}

function createAuthRuntimeCoordinator(): AuthRuntimeCoordinator {
  const coordinator: AuthRuntimeCoordinator = {
    pendingHydrationContext: null,
    extensionStorageSubscribed: false,
    isSilentAuthCheckInProgress: false,
    lastSessionExpiredToastAt: 0,
    inFlightRefreshAuth: null,
    inFlightCrossTabTargetUserId: null,
    pendingCrossTabTargetUserId: null,
    pendingCrossTabRefresh: false,
    inFlightInitAuth: null,
    authRecoveryCleanup: null,

    clearAuthRecoveryListeners() {
      if (coordinator.authRecoveryCleanup) {
        coordinator.authRecoveryCleanup();
        coordinator.authRecoveryCleanup = null;
      }
    },

    clearInitialHydrationTracking() {
      coordinator.pendingHydrationContext = null;
      setPendingInitialHydrationState(false);
    },

    reset() {
      coordinator.clearAuthRecoveryListeners();
      coordinator.clearInitialHydrationTracking();
      coordinator.inFlightRefreshAuth = null;
      coordinator.inFlightCrossTabTargetUserId = null;
      coordinator.pendingCrossTabTargetUserId = null;
      coordinator.pendingCrossTabRefresh = false;
      coordinator.inFlightInitAuth = null;
      coordinator.isSilentAuthCheckInProgress = false;
      coordinator.extensionStorageSubscribed = false;
      coordinator.lastSessionExpiredToastAt = 0;
    },
  };
  return coordinator;
}

const authCoordinator = createAuthRuntimeCoordinator();

async function performRemoteInitialHydration(
  userId: string,
  hadGuestDirtyOnLogin: boolean,
  setPendingMerge: (pending: PendingConfigMerge | null) => void,
  setPendingHydrationFlag: (pending: boolean) => void,
  triggerImmediateSaveOnPush: boolean,
): Promise<InitialHydrationResult> {
  try {
    const remote = await configApi.get();

    const currentAuth = useAuthStore.getState();
    if (!currentAuth.isAuthenticated || String(currentAuth.user?.id ?? '') !== String(userId)) {
      authCoordinator.clearInitialHydrationTracking();
      setPendingHydrationFlag(false);
      return 'aborted';
    }

    const desktop = useDesktopStore.getState();
    const hasUnsyncedLocal =
      hadGuestDirtyOnLogin || isGuestConfigDirty() || isCloudConfigDirty(userId) || desktop.isDirty;

    authCoordinator.clearInitialHydrationTracking();
    setPendingHydrationFlag(false);

    if (remote.isDefault && hasUnsyncedLocal) {
      desktop.setConfigVersion(remote.version);
      desktop.setCloudSyncEnabled(true);
      if (triggerImmediateSaveOnPush) {
        await desktop.syncNow();
        return 'synced';
      }
      return 'needsPush';
    }

    if (!remote.isDefault && hasUnsyncedLocal) {
      const mergeReason =
        hadGuestDirtyOnLogin || isGuestConfigDirty() ? 'guest_login' : 'version_conflict';
      setPendingMerge({
        remoteConfig: remote.config,
        remoteVersion: remote.version,
        remoteUpdatedAt: remote.updatedAt,
        reason: mergeReason,
      });
      useDesktopStore.setState({ syncStatus: 'idle', syncError: null });
      return 'pendingMerge';
    }

    if (!remote.isDefault) {
      desktop.setCloudSyncEnabled(true);
      desktop.applyRemoteConfig(remote.config, remote.version, remote.updatedAt);
      return 'synced';
    }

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
      authCoordinator.clearInitialHydrationTracking();
      setPendingHydrationFlag(false);
      return 'aborted';
    }

    const isOffline = isBrowserOffline() || (err instanceof ApiError && err.status === 0);
    const errMsg =
      err instanceof Error ? err.message : '首次获取云端桌面配置失败，网络恢复后将自动重连';

    authCoordinator.pendingHydrationContext = { userId, hadGuestDirtyOnLogin };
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
  desktop.flushLocalPersistence();
  authCoordinator.clearInitialHydrationTracking();
  setPendingHydrationFlag(false);

  const prevBoundUserId = desktop.boundUserId;
  const isTransitionFromGuest = prevBoundUserId === null;
  const isAccountSwitch = prevBoundUserId !== null && String(prevBoundUserId) !== String(user.id);

  desktop.setCloudSyncEnabled(false);

  const guestHadEdits = isTransitionFromGuest && isGuestConfigDirty();

  if (isAccountSwitch) {
    desktop.setBoundUserId(user.id, { hydrateUserCache: true });
  } else if (isTransitionFromGuest) {
    desktop.setBoundUserId(user.id, { hydrateUserCache: !guestHadEdits });
  } else {
    desktop.setBoundUserId(user.id);
  }

  await performRemoteInitialHydration(
    user.id,
    guestHadEdits,
    setPendingMerge,
    setPendingHydrationFlag,
    true,
  );
}

function isTransientAuthFailure(err: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (err instanceof ApiError) {
    return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
  }
  return err instanceof TypeError;
}

function registerAuthRecoveryListeners(): void {
  if (authCoordinator.authRecoveryCleanup || typeof window === 'undefined') return;

  const triggerRecovery = () => {
    if (isBrowserOffline()) return;
    const state = useAuthStore.getState();
    if (!state.pendingAuthRecovery || state.isAuthenticated) {
      authCoordinator.clearAuthRecoveryListeners();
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

  authCoordinator.authRecoveryCleanup = () => {
    win.removeEventListener('online', onOnline);
    doc?.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

export function resetAuthStoreInternalsForTests(): void {
  authCoordinator.reset();
}

export const useAuthStore = create<AuthStoreState>((set, get) => {
  const buildActionContext = (): AuthActionContext => ({
    getState: get,
    setState: set,
    clearAuthRecoveryListeners: authCoordinator.clearAuthRecoveryListeners,
    clearInitialHydrationTracking: authCoordinator.clearInitialHydrationTracking,
    syncDesktopAfterAuth,
  });

  return {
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
      if (authCoordinator.inFlightRefreshAuth) {
        return authCoordinator.inFlightRefreshAuth;
      }

      const task = (async () => {
        set({ isLoading: true });
        await hydrateExtensionStorage();

        const inExtension = isChromeExtension();
        const tokenBeforeCheck = getAuthToken();

        if (inExtension && !tokenBeforeCheck) {
          bumpApiSessionEpoch();
          authCoordinator.clearInitialHydrationTracking();
          authCoordinator.clearAuthRecoveryListeners();
          const outgoingBound = useDesktopStore.getState().boundUserId;
          if (outgoingBound !== null) {
            useDesktopStore.getState().resetAfterLogout();
          } else {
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
          useDesktopStore.getState().boundUserId !== null;

        authCoordinator.isSilentAuthCheckInProgress = true;
        try {
          const user = await authApi.me();
          authCoordinator.isSilentAuthCheckInProgress = false;
          authCoordinator.clearAuthRecoveryListeners();
          if (String(get().user?.id ?? '') !== String(user.id)) {
            bumpApiSessionEpoch();
          }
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
          authCoordinator.isSilentAuthCheckInProgress = false;
          authCoordinator.clearInitialHydrationTracking();
          if (err instanceof ApiError && err.status === 401) {
            authCoordinator.clearAuthRecoveryListeners();
            setAuthToken(null);
            bumpApiSessionEpoch();
            if (hadPriorSession) {
              useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
              const now = Date.now();
              if (now - authCoordinator.lastSessionExpiredToastAt > 3000) {
                authCoordinator.lastSessionExpiredToastAt = now;
                toast.info('登录状态已过期，请重新登录');
              }
            } else {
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

          authCoordinator.clearAuthRecoveryListeners();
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
        if (authCoordinator.inFlightRefreshAuth === task) {
          authCoordinator.inFlightRefreshAuth = null;
        }
        authCoordinator.inFlightCrossTabTargetUserId = null;
        if (authCoordinator.pendingCrossTabRefresh) {
          const nextTarget = authCoordinator.pendingCrossTabTargetUserId;
          authCoordinator.pendingCrossTabRefresh = false;
          authCoordinator.pendingCrossTabTargetUserId = null;
          authCoordinator.inFlightCrossTabTargetUserId = nextTarget;
          void get().refreshAuth();
        }
      });

      authCoordinator.inFlightRefreshAuth = task;
      return task;
    },

    initAuth: async () => {
      if (get().isInitialized) return;
      if (authCoordinator.inFlightInitAuth) {
        return authCoordinator.inFlightInitAuth;
      }

      const task = (async () => {
        if (get().isInitialized) return;
        if (!authCoordinator.extensionStorageSubscribed) {
          authCoordinator.extensionStorageSubscribed = true;
          subscribeExtensionStorageChanges({
            onAuthTokenChange: (token) => {
              bumpApiSessionEpoch();
              if (!token && (get().isAuthenticated || get().pendingAuthRecovery)) {
                authCoordinator.clearInitialHydrationTracking();
                authCoordinator.clearAuthRecoveryListeners();
                useDesktopStore.getState().resetAfterLogout();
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
                const outgoingBound = get().user?.id ?? useDesktopStore.getState().boundUserId;
                const hasBoundSession =
                  get().isAuthenticated || get().pendingAuthRecovery || outgoingBound !== null;
                if (hasBoundSession) {
                  authCoordinator.clearInitialHydrationTracking();
                  authCoordinator.clearAuthRecoveryListeners();
                  useDesktopStore.getState().resetAfterLogout({ purgeAccountData: true });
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
        if (authCoordinator.inFlightInitAuth === task) {
          authCoordinator.inFlightInitAuth = null;
        }
      });

      authCoordinator.inFlightInitAuth = task;
      return task;
    },

    login: async (req) => {
      const { runLoginAction } = await import('./auth/authUserActions.ts');
      return runLoginAction(buildActionContext(), req);
    },

    register: async (req) => {
      const { runRegisterAction } = await import('./auth/authUserActions.ts');
      return runRegisterAction(buildActionContext(), req);
    },

    logout: async () => {
      const { runLogoutAction } = await import('./auth/authUserActions.ts');
      return runLogoutAction(buildActionContext());
    },

    deleteAccount: async (currentPassword) => {
      const { runDeleteAccountAction } = await import('./auth/authUserActions.ts');
      return runDeleteAccountAction(buildActionContext(), currentPassword);
    },

    updateProfile: async (req) => {
      const { runUpdateProfileAction } = await import('./auth/authUserActions.ts');
      return runUpdateProfileAction(buildActionContext(), req);
    },

    resolveConfigMerge: async (strategy) => {
      const { runResolveConfigMergeAction } = await import('./auth/authUserActions.ts');
      return runResolveConfigMergeAction(buildActionContext(), strategy);
    },
  };
});

// Wire global 401 session expiration, session auth status query, initial hydration recovery,
// cross-tab Web account sync & 409 conflict handlers
registerSessionAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);
registerAuthStatusGetter(() => useAuthStore.getState().isAuthenticated);

registerCrossTabBoundUserChangeHandler((nextBoundUserId) => {
  authCoordinator.clearInitialHydrationTracking();
  authCoordinator.clearAuthRecoveryListeners();
  bumpApiSessionEpoch();

  if (nextBoundUserId === null) {
    setAuthToken(null);
    useDesktopStore.getState().resetAfterLogout();
    syncExtensionMetadata(useDesktopStore.getState().pages, null);
    useAuthStore.setState({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      pendingMerge: null,
      pendingInitialHydration: false,
      pendingAuthRecovery: false,
      error: null,
    });
    return;
  }

  useDesktopStore.getState().setCloudSyncEnabled(false);
  useAuthStore.setState({
    pendingMerge: null,
    pendingInitialHydration: false,
    pendingAuthRecovery: false,
    error: null,
  });

  if (authCoordinator.inFlightRefreshAuth) {
    // Deduplicate back-to-back storage + BroadcastChannel events targeting the exact same account
    if (
      authCoordinator.inFlightCrossTabTargetUserId !== null &&
      String(authCoordinator.inFlightCrossTabTargetUserId) === String(nextBoundUserId)
    ) {
      return;
    }
    authCoordinator.pendingCrossTabTargetUserId = nextBoundUserId;
    authCoordinator.pendingCrossTabRefresh = true;
  } else {
    authCoordinator.inFlightCrossTabTargetUserId = nextBoundUserId;
    void useAuthStore.getState().refreshAuth();
  }
});

registerInitialHydrationHandler(async () => {
  const authState = useAuthStore.getState();
  if (!authState.isAuthenticated || !authState.user) {
    authCoordinator.clearInitialHydrationTracking();
    useAuthStore.setState({ pendingInitialHydration: false });
    return 'aborted';
  }

  const ctx = authCoordinator.pendingHydrationContext ?? {
    userId: authState.user.id,
    hadGuestDirtyOnLogin: false,
  };

  return performRemoteInitialHydration(
    ctx.userId,
    ctx.hadGuestDirtyOnLogin,
    (pending) => useAuthStore.setState({ pendingMerge: pending }),
    (pendingHydration) => useAuthStore.setState({ pendingInitialHydration: pendingHydration }),
    false,
  );
});

registerSessionExpiredHandler((message) => {
  if (authCoordinator.isSilentAuthCheckInProgress) return;
  const wasAuthenticated = useAuthStore.getState().isAuthenticated;
  const outgoingBound = useAuthStore.getState().user?.id ?? useDesktopStore.getState().boundUserId;
  const hasBoundSession = wasAuthenticated || outgoingBound !== null;

  authCoordinator.clearInitialHydrationTracking();
  authCoordinator.clearAuthRecoveryListeners();
  setAuthToken(null);
  if (hasBoundSession) {
    useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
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
    if (now - authCoordinator.lastSessionExpiredToastAt > 3000) {
      authCoordinator.lastSessionExpiredToastAt = now;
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
      reason: conflict.reason ?? 'version_conflict',
    },
  });
  toast.info('检测到云端配置已在其他设备更新，请选择冲突合并策略');
});
