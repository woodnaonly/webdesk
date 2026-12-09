import { bumpApiSessionEpoch } from '../../api/client.ts';
import { authApi } from '../../api/endpoints.ts';
import type {
  DesktopConfig,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from '../../types/index.ts';
import type { BoundUserId } from '../../utils/accountStorage.ts';
import { setAuthToken, syncExtensionMetadata } from '../../utils/extensionBridge.ts';
import { broadcastAuthAccountChange } from '../desktop/cloudSyncEngine.ts';
import { clearCloudDirtyFlag, useDesktopStore } from '../useDesktopStore.ts';

export type ConfigMergeStrategy = 'useRemote' | 'useLocal' | 'mergeIcons';

export interface PendingConfigMerge {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
}

export interface AuthActionContext {
  getState: () => {
    user: UserProfile | null;
    pendingMerge: PendingConfigMerge | null;
  };
  setState: (patch: {
    user?: UserProfile | null;
    isAuthenticated?: boolean;
    isLoading?: boolean;
    isInitialized?: boolean;
    error?: string | null;
    pendingMerge?: PendingConfigMerge | null;
    pendingInitialHydration?: boolean;
    pendingAuthRecovery?: boolean;
  }) => void;
  clearAuthRecoveryListeners: () => void;
  clearInitialHydrationTracking: () => void;
  bindAiStoreAccountIfLoaded: (userId: BoundUserId | null) => void;
  resetAiStoreOnLogoutAsync: (
    outgoingUserId: BoundUserId | null,
    options?: { purgeAccountData?: boolean },
  ) => Promise<void>;
  syncDesktopAfterAuth: (
    user: UserProfile,
    setPendingMerge: (pending: PendingConfigMerge | null) => void,
    setPendingHydrationFlag: (pending: boolean) => void,
  ) => Promise<void>;
}

export async function runLoginAction(
  ctx: AuthActionContext,
  req: LoginRequest,
): Promise<UserProfile> {
  ctx.setState({ isLoading: true, error: null });
  try {
    const res = await authApi.login(req);
    ctx.clearAuthRecoveryListeners();
    setAuthToken(res.token);
    bumpApiSessionEpoch();
    ctx.bindAiStoreAccountIfLoaded(res.user.id);
    ctx.setState({
      user: res.user,
      isAuthenticated: true,
      isLoading: false,
      isInitialized: true,
      pendingAuthRecovery: false,
      error: null,
    });
    await ctx.syncDesktopAfterAuth(
      res.user,
      (pending) => ctx.setState({ pendingMerge: pending }),
      (pendingHydration) => ctx.setState({ pendingInitialHydration: pendingHydration }),
    );
    broadcastAuthAccountChange(res.user.id);
    syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
    return res.user;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '登录失败';
    ctx.setState({ isLoading: false, error: msg });
    throw err;
  }
}

export async function runRegisterAction(
  ctx: AuthActionContext,
  req: RegisterRequest,
): Promise<UserProfile> {
  ctx.setState({ isLoading: true, error: null });
  try {
    const res = await authApi.register(req);
    ctx.clearAuthRecoveryListeners();
    setAuthToken(res.token);
    bumpApiSessionEpoch();
    ctx.bindAiStoreAccountIfLoaded(res.user.id);
    ctx.setState({
      user: res.user,
      isAuthenticated: true,
      isLoading: false,
      isInitialized: true,
      pendingAuthRecovery: false,
      error: null,
    });
    await ctx.syncDesktopAfterAuth(
      res.user,
      (pending) => ctx.setState({ pendingMerge: pending }),
      (pendingHydration) => ctx.setState({ pendingInitialHydration: pendingHydration }),
    );
    broadcastAuthAccountChange(res.user.id);
    syncExtensionMetadata(useDesktopStore.getState().pages, res.user);
    return res.user;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '注册失败';
    ctx.setState({ isLoading: false, error: msg });
    throw err;
  }
}

export async function runLogoutAction(ctx: AuthActionContext): Promise<void> {
  try {
    await authApi.logout();
  } catch {
    // Clear client state even if server request fails
  }
  ctx.clearInitialHydrationTracking();
  ctx.clearAuthRecoveryListeners();
  const outgoingUserId = ctx.getState().user?.id ?? useDesktopStore.getState().boundUserId;
  setAuthToken(null);
  bumpApiSessionEpoch();
  clearCloudDirtyFlag(outgoingUserId);
  useDesktopStore.getState().resetAfterLogout();
  await ctx.resetAiStoreOnLogoutAsync(outgoingUserId);
  broadcastAuthAccountChange(null);
  syncExtensionMetadata(useDesktopStore.getState().pages, null);
  ctx.setState({
    user: null,
    isAuthenticated: false,
    pendingMerge: null,
    pendingInitialHydration: false,
    pendingAuthRecovery: false,
    error: null,
  });
}

export async function runDeleteAccountAction(
  ctx: AuthActionContext,
  currentPassword: string,
): Promise<void> {
  ctx.setState({ isLoading: true, error: null });
  try {
    await authApi.deleteAccount(currentPassword);
    ctx.clearInitialHydrationTracking();
    ctx.clearAuthRecoveryListeners();
    const outgoingUserId = ctx.getState().user?.id ?? useDesktopStore.getState().boundUserId;
    setAuthToken(null);
    bumpApiSessionEpoch();
    clearCloudDirtyFlag(outgoingUserId);
    useDesktopStore.getState().resetAfterLogout({ purgeAccountData: true });
    await ctx.resetAiStoreOnLogoutAsync(outgoingUserId, { purgeAccountData: true });
    broadcastAuthAccountChange(null);
    syncExtensionMetadata(useDesktopStore.getState().pages, null);
    ctx.setState({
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
    ctx.setState({ isLoading: false, error: msg });
    throw err;
  }
}

export async function runUpdateProfileAction(
  ctx: AuthActionContext,
  req: UpdateProfileRequest,
): Promise<UserProfile> {
  ctx.setState({ isLoading: true, error: null });
  try {
    const updated = await authApi.updateProfile(req);
    syncExtensionMetadata(useDesktopStore.getState().pages, updated);
    ctx.setState({ user: updated, isLoading: false });
    return updated;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '更新资料失败';
    ctx.setState({ isLoading: false, error: msg });
    throw err;
  }
}

export async function runResolveConfigMergeAction(
  ctx: AuthActionContext,
  strategy: ConfigMergeStrategy,
): Promise<void> {
  const pending = ctx.getState().pendingMerge;
  if (!pending) return;

  const desktop = useDesktopStore.getState();
  ctx.clearInitialHydrationTracking();

  // If background auto-reconnect already succeeded in pushing the previously merged config, close cleanly
  if (
    strategy === 'mergeIcons' &&
    desktop.cloudSyncEnabled &&
    !desktop.isDirty &&
    desktop.syncStatus === 'synced' &&
    desktop.configVersion > pending.remoteVersion
  ) {
    ctx.setState({ pendingMerge: null, pendingInitialHydration: false });
    return;
  }

  if (strategy === 'useRemote') {
    desktop.setCloudSyncEnabled(true);
    desktop.applyRemoteConfig(pending.remoteConfig, pending.remoteVersion, pending.remoteUpdatedAt);
    ctx.setState({ pendingMerge: null, pendingInitialHydration: false });
    return;
  }

  if (strategy === 'useLocal') {
    desktop.setConfigVersion(pending.remoteVersion);
    desktop.setCloudSyncEnabled(true);
    await desktop.syncNow();
  } else if (strategy === 'mergeIcons') {
    const { buildMergedDesktopConfig } = await import('../../utils/configMerge.ts');
    const local = desktop.getDesktopConfig();
    const mergedConfig = buildMergedDesktopConfig(local, pending.remoteConfig);

    // Explicitly preserve dirty state + mutationSeq + cloudDirty until cloud sync succeeds
    desktop.applyRemoteConfig(mergedConfig, pending.remoteVersion, pending.remoteUpdatedAt, {
      preserveDirty: true,
    });
    desktop.setCloudSyncEnabled(true);
    await desktop.syncNow();
  }

  const latestPending = ctx.getState().pendingMerge;
  const latestDesktop = useDesktopStore.getState();

  // If a fresh 409 conflict arrived during syncNow(), keep the newly updated pendingMerge open
  if (latestPending && latestPending !== pending) {
    return;
  }

  if (
    latestDesktop.isDirty ||
    latestDesktop.syncStatus === 'error' ||
    latestDesktop.syncStatus === 'offline'
  ) {
    const errMsg =
      latestDesktop.syncError ||
      (strategy === 'mergeIcons'
        ? '合并后的配置暂未同步到云端，已保存在本地，请点击重试'
        : '上传本地配置至云端失败，请检查网络后重试');
    throw new Error(errMsg);
  }

  ctx.setState({ pendingMerge: null, pendingInitialHydration: false });
}
