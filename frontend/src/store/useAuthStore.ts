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
  LocalAiConfig,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '../types/index.ts';
import {
  clearAccountScopedAiData,
  clearAccountScopedSessionAiKey,
  readAccountScopedAiConfig,
  saveAccountScopedAiConfig,
  type BoundUserId,
} from '../utils/accountStorage.ts';
import {
  getAuthStorageMode,
  getAuthToken,
  hydrateExtensionStorage,
  isChromeExtension,
  setAuthToken,
  subscribeExtensionStorageChanges,
  syncExtensionMetadata,
} from '../utils/extensionBridge.ts';
import { getRegisteredAiStore } from './aiStoreBridge.ts';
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

const FALLBACK_AI_SCRUB_DEFAULTS: LocalAiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  syncEnabled: false,
  persistKeyLocally: false,
};

function getRegisteredAiBoundUserId(): BoundUserId | null {
  return getRegisteredAiStore()?.getState().boundUserId ?? null;
}

function bindAiStoreAccountIfLoaded(userId: BoundUserId | null): void {
  getRegisteredAiStore()?.getState().bindAccount(userId);
}

function loadAiCloudSettingsIfLoaded(): void {
  const aiStore = getRegisteredAiStore();
  if (aiStore) {
    void aiStore.getState().loadCloudSettings();
  }
}

/**
 * Clean up AI credentials/cache on logout without pulling `useAiStore.ts` into the cold-boot bundle.
 */
function resetAiStoreOnLogoutLightweight(
  outgoingUserId: BoundUserId | null,
  options?: { purgeAccountData?: boolean },
): void {
  const aiStore = getRegisteredAiStore();
  if (aiStore) {
    aiStore.getState().resetOnLogout(options);
    return;
  }

  if (outgoingUserId !== null) {
    const shouldPurge =
      Boolean(options?.purgeAccountData) ||
      (isChromeExtension() && getAuthStorageMode() === 'session');
    if (shouldPurge) {
      clearAccountScopedAiData(outgoingUserId);
    } else {
      clearAccountScopedSessionAiKey(outgoingUserId);
      const existingCfg = readAccountScopedAiConfig(outgoingUserId, FALLBACK_AI_SCRUB_DEFAULTS);
      saveAccountScopedAiConfig(
        {
          ...existingCfg,
          syncEnabled: false,
          apiKey: '',
        },
        outgoingUserId,
      );
    }
  }
  clearAccountScopedSessionAiKey(null);
}

async function resetAiStoreOnLogoutAsync(
  outgoingUserId: BoundUserId | null,
  options?: { purgeAccountData?: boolean },
): Promise<void> {
  resetAiStoreOnLogoutLightweight(outgoingUserId, options);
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
      desktop.setConfigVersion(remote.version);
      desktop.setCloudSyncEnabled(true);
      if (triggerImmediateSaveOnPush) {
        await desktop.syncNow();
        return 'synced';
      }
      return 'needsPush';
    }

    if (!remote.isDefault && hasUnsyncedLocal) {
      setPendingMerge({
        remoteConfig: remote.config,
        remoteVersion: remote.version,
        remoteUpdatedAt: remote.updatedAt,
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
      clearInitialHydrationTracking();
      setPendingHydrationFlag(false);
      return 'aborted';
    }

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
  desktop.flushLocalPersistence();
  clearInitialHydrationTracking();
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

  bindAiStoreAccountIfLoaded(user.id);
  loadAiCloudSettingsIfLoaded();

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
let inFlightCrossTabTargetUserId: BoundUserId | null = null;
let pendingCrossTabTargetUserId: BoundUserId | null = null;
let pendingCrossTabRefresh = false;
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
  inFlightCrossTabTargetUserId = null;
  pendingCrossTabTargetUserId = null;
  pendingCrossTabRefresh = false;
  inFlightInitAuth = null;
  isSilentAuthCheckInProgress = false;
  extensionStorageSubscribed = false;
  lastSessionExpiredToastAt = 0;
}

export const useAuthStore = create<AuthStoreState>((set, get) => {
  const buildActionContext = (): AuthActionContext => ({
    getState: get,
    setState: set,
    clearAuthRecoveryListeners,
    clearInitialHydrationTracking,
    bindAiStoreAccountIfLoaded,
    resetAiStoreOnLogoutAsync,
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
      if (inFlightRefreshAuth) {
        return inFlightRefreshAuth;
      }

      const task = (async () => {
        set({ isLoading: true });
        await hydrateExtensionStorage();

        const inExtension = isChromeExtension();
        const tokenBeforeCheck = getAuthToken();

        if (inExtension && !tokenBeforeCheck) {
          bumpApiSessionEpoch();
          clearInitialHydrationTracking();
          clearAuthRecoveryListeners();
          const outgoingBound =
            useDesktopStore.getState().boundUserId ?? getRegisteredAiBoundUserId();
          if (outgoingBound !== null) {
            useDesktopStore.getState().resetAfterLogout();
            resetAiStoreOnLogoutLightweight(outgoingBound);
          } else {
            bindAiStoreAccountIfLoaded(null);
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
          getRegisteredAiBoundUserId() !== null;

        isSilentAuthCheckInProgress = true;
        try {
          const user = await authApi.me();
          isSilentAuthCheckInProgress = false;
          clearAuthRecoveryListeners();
          if (String(get().user?.id ?? '') !== String(user.id)) {
            bumpApiSessionEpoch();
          }
          bindAiStoreAccountIfLoaded(user.id);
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
            const outgoingBound =
              get().user?.id ??
              useDesktopStore.getState().boundUserId ??
              getRegisteredAiBoundUserId();
            if (hadPriorSession) {
              useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
              resetAiStoreOnLogoutLightweight(outgoingBound);
              const now = Date.now();
              if (now - lastSessionExpiredToastAt > 3000) {
                lastSessionExpiredToastAt = now;
                toast.info('登录状态已过期，请重新登录');
              }
            } else {
              bindAiStoreAccountIfLoaded(null);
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
        inFlightCrossTabTargetUserId = null;
        if (pendingCrossTabRefresh) {
          const nextTarget = pendingCrossTabTargetUserId;
          pendingCrossTabRefresh = false;
          pendingCrossTabTargetUserId = null;
          inFlightCrossTabTargetUserId = nextTarget;
          void get().refreshAuth();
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
                const outgoingBound =
                  get().user?.id ??
                  useDesktopStore.getState().boundUserId ??
                  getRegisteredAiBoundUserId();
                useDesktopStore.getState().resetAfterLogout();
                resetAiStoreOnLogoutLightweight(outgoingBound);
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
                const outgoingBound =
                  get().user?.id ??
                  useDesktopStore.getState().boundUserId ??
                  getRegisteredAiBoundUserId();
                const hasBoundSession =
                  get().isAuthenticated || get().pendingAuthRecovery || outgoingBound !== null;
                if (hasBoundSession) {
                  clearInitialHydrationTracking();
                  clearAuthRecoveryListeners();
                  useDesktopStore.getState().resetAfterLogout({ purgeAccountData: true });
                  resetAiStoreOnLogoutLightweight(outgoingBound, { purgeAccountData: true });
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

registerCrossTabBoundUserChangeHandler((nextBoundUserId, prevBoundUserId) => {
  clearInitialHydrationTracking();
  clearAuthRecoveryListeners();
  bumpApiSessionEpoch();

  if (nextBoundUserId === null) {
    const outgoingUserId =
      useAuthStore.getState().user?.id ??
      prevBoundUserId ??
      useDesktopStore.getState().boundUserId ??
      getRegisteredAiBoundUserId();
    setAuthToken(null);
    useDesktopStore.getState().resetAfterLogout();
    resetAiStoreOnLogoutLightweight(outgoingUserId);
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

  if (inFlightRefreshAuth) {
    // Deduplicate back-to-back storage + BroadcastChannel events targeting the exact same account
    if (
      inFlightCrossTabTargetUserId !== null &&
      String(inFlightCrossTabTargetUserId) === String(nextBoundUserId)
    ) {
      return;
    }
    pendingCrossTabTargetUserId = nextBoundUserId;
    pendingCrossTabRefresh = true;
  } else {
    inFlightCrossTabTargetUserId = nextBoundUserId;
    void useAuthStore.getState().refreshAuth();
  }
});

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

  loadAiCloudSettingsIfLoaded();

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
  const outgoingBound =
    useAuthStore.getState().user?.id ??
    useDesktopStore.getState().boundUserId ??
    getRegisteredAiBoundUserId();
  const hasBoundSession = wasAuthenticated || outgoingBound !== null;

  clearInitialHydrationTracking();
  clearAuthRecoveryListeners();
  setAuthToken(null);
  if (hasBoundSession) {
    useDesktopStore.getState().resetAfterLogout({ preserveCloudDirty: true });
    resetAiStoreOnLogoutLightweight(outgoingBound);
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
  toast.info('检测到云端配置已在其他设备更新，请选择冲突合并策略');
});
