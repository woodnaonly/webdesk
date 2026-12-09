import { ApiError } from '../../api/client.ts';
import { configApi } from '../../api/endpoints.ts';
import {
  GUEST_DIRTY_STORAGE_KEY,
  saveAccountScopedConfigMeta,
  type BoundUserId,
} from '../../utils/accountStorage.ts';
import {
  bindAuthBroadcastChannel,
  broadcastAuthAccountChange,
  handleCrossTabBoundUserChange,
  handleCrossTabStorageEvent,
  unbindAuthBroadcastChannel,
  type CrossTabStorageEventLike,
} from './cloudSync/crossTabSync.ts';
import { runKeepaliveCloudConfigFlush } from './cloudSync/keepaliveFlush.ts';
import { bindLifecycleListeners, unbindLifecycleListeners } from './cloudSync/lifecycle.ts';
import {
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  clearLastWrittenConfigCacheForTests,
  computeReconnectBackoffDelayMs,
  configureReconnectBackoffForTests,
  flushLocalPersistence,
  hasPendingInitialHydration,
  hasPendingLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  markSequenceSyncedToCurrent,
  resetReconnectBackoff,
  saveLocalConfig,
  scheduleLocalPersistence,
  setCloudDirtyFlag,
} from './cloudSync/localPersistence.ts';
import {
  CLOUD_SYNC_DEBOUNCE_MS,
  LOCAL_PERSIST_DEBOUNCE_MS,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  cloudSyncRuntime,
  getConfigConflictHandler,
  hasActiveAuthSession,
  isBrowserOffline,
  isSameBoundUser,
  isTransientSyncError,
  isWebCookieOrSessionAuthenticated,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  registerCrossTabBoundUserChangeHandler,
  registerInitialHydrationHandler,
  type ApplyRemoteConfigOptions,
  type CloudSyncNotifier,
  type CloudSyncStoreBridge,
  type CloudSyncStoreSlice,
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type CrossTabBoundUserChangeHandler,
  type CrossTabHydrationMeta,
  type InitialHydrationRecoveryHandler,
  type InitialHydrationResult,
  type SyncStatus,
} from './cloudSync/runtimeState.ts';

export {
  CLOUD_SYNC_DEBOUNCE_MS,
  LOCAL_PERSIST_DEBOUNCE_MS,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  broadcastAuthAccountChange,
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  clearLastWrittenConfigCacheForTests,
  computeReconnectBackoffDelayMs,
  configureReconnectBackoffForTests,
  flushLocalPersistence,
  getConfigConflictHandler,
  handleCrossTabBoundUserChange,
  handleCrossTabStorageEvent,
  hasPendingInitialHydration,
  hasPendingLocalPersistence,
  isBrowserOffline,
  isCloudConfigDirty,
  isGuestConfigDirty,
  isWebCookieOrSessionAuthenticated,
  markSequenceSyncedToCurrent,
  registerAuthStatusGetter,
  registerCloudSyncNotifier,
  registerConfigConflictHandler,
  registerCrossTabBoundUserChangeHandler,
  registerInitialHydrationHandler,
  resetReconnectBackoff,
  saveLocalConfig,
  scheduleLocalPersistence,
  setCloudDirtyFlag,
  type ApplyRemoteConfigOptions,
  type CloudSyncNotifier,
  type CloudSyncStoreBridge,
  type CloudSyncStoreSlice,
  type ConfigConflictHandler,
  type ConfigConflictPayload,
  type CrossTabBoundUserChangeHandler,
  type CrossTabHydrationMeta,
  type CrossTabStorageEventLike,
  type InitialHydrationRecoveryHandler,
  type InitialHydrationResult,
  type SyncStatus,
};

function hasUnsyncedLocalWork(state: CloudSyncStoreSlice): boolean {
  return (
    state.isDirty ||
    cloudSyncRuntime.mutationSeq > cloudSyncRuntime.syncedSeq ||
    isCloudConfigDirty(state.boundUserId) ||
    (state.boundUserId !== null && isGuestConfigDirty())
  );
}

function scheduleAutoReconnect(): void {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || isBrowserOffline() || !hasActiveAuthSession()) {
    return;
  }
  if (
    !cloudSyncRuntime.pendingInitialHydration &&
    (!state.cloudSyncEnabled || !hasUnsyncedLocalWork(state))
  ) {
    return;
  }
  if (
    cloudSyncRuntime.reconnectTimer !== null ||
    cloudSyncRuntime.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS
  ) {
    return;
  }

  const delayMs = computeReconnectBackoffDelayMs(cloudSyncRuntime.reconnectAttempt);
  cloudSyncRuntime.reconnectAttempt += 1;
  cloudSyncRuntime.reconnectTimer = setTimeout(() => {
    cloudSyncRuntime.reconnectTimer = null;
    if (!cloudSyncRuntime.storeBridge || isBrowserOffline() || !hasActiveAuthSession()) {
      return;
    }
    const latest = cloudSyncRuntime.storeBridge.getState();
    if (latest.isPreviewMode) return;
    if (
      cloudSyncRuntime.pendingInitialHydration ||
      (latest.cloudSyncEnabled && hasUnsyncedLocalWork(latest))
    ) {
      void executeCloudSyncNow();
    }
  }, delayMs);
}

export function setPendingInitialHydrationState(
  pending: boolean,
  options?: {
    status?: SyncStatus;
    error?: string | null;
    scheduleRetry?: boolean;
  },
): void {
  cloudSyncRuntime.pendingInitialHydration = pending;
  if (!pending) {
    resetReconnectBackoff();
    return;
  }

  if (cloudSyncRuntime.storeBridge && !cloudSyncRuntime.storeBridge.getState().isPreviewMode) {
    const resolvedStatus: SyncStatus =
      options?.status ?? (isBrowserOffline() ? 'offline' : 'error');
    cloudSyncRuntime.storeBridge.setState({
      syncStatus: resolvedStatus,
      syncError:
        options?.error !== undefined
          ? options.error
          : resolvedStatus === 'offline'
            ? '当前处于离线状态，联网后将自动同步云端配置'
            : '首次拉取云端配置失败，将在网络恢复后自动重试',
    });
  }

  if (options?.scheduleRetry && !isBrowserOffline()) {
    scheduleAutoReconnect();
  }
}

async function handleVersionConflict(expectedBoundUserId?: BoundUserId | null): Promise<void> {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  resetReconnectBackoff();
  const conflictBoundUserId =
    expectedBoundUserId !== undefined ? expectedBoundUserId : storeBridge.getState().boundUserId;
  if (!isSameBoundUser(storeBridge.getState().boundUserId, conflictBoundUserId)) {
    return;
  }
  setCloudDirtyFlag(conflictBoundUserId);
  storeBridge.setState({
    cloudSyncEnabled: false,
    syncStatus: 'error',
    syncError: '检测到多端配置版本冲突，正在拉取最新云端版本',
    isDirty: true,
  });

  try {
    const latest = await configApi.get();
    const currentBridge = cloudSyncRuntime.storeBridge;
    if (
      !currentBridge ||
      !isSameBoundUser(currentBridge.getState().boundUserId, conflictBoundUserId)
    ) {
      return;
    }
    if (cloudSyncRuntime.configConflictHandler) {
      cloudSyncRuntime.configConflictHandler({
        remoteConfig: latest.config,
        remoteVersion: latest.version,
        remoteUpdatedAt: latest.updatedAt,
      });
    } else {
      currentBridge.getState().applyRemoteConfig(latest.config, latest.version, latest.updatedAt);
      currentBridge.setState({ cloudSyncEnabled: true, syncStatus: 'synced' });
      cloudSyncRuntime.syncNotifier?.info('检测到云端配置有新版本，已自动同步最新配置');
    }
  } catch {
    const currentBridge = cloudSyncRuntime.storeBridge;
    if (
      !currentBridge ||
      !isSameBoundUser(currentBridge.getState().boundUserId, conflictBoundUserId)
    ) {
      return;
    }
    setPendingInitialHydrationState(true, {
      status: isBrowserOffline() ? 'offline' : 'error',
      error: '检测到云端版本冲突，但拉取最新云端配置失败，将在网络恢复后自动重试',
      scheduleRetry: true,
    });
    cloudSyncRuntime.syncNotifier?.error('检测到云端版本冲突，但拉取最新云端配置失败，请稍后重试');
  }
}

async function runPendingInitialHydration(): Promise<InitialHydrationResult> {
  if (!cloudSyncRuntime.pendingInitialHydration || !cloudSyncRuntime.initialHydrationHandler) {
    return 'aborted';
  }
  if (cloudSyncRuntime.inFlightInitialHydration) {
    return cloudSyncRuntime.inFlightInitialHydration;
  }

  cloudSyncRuntime.inFlightInitialHydration = cloudSyncRuntime
    .initialHydrationHandler()
    .finally(() => {
      cloudSyncRuntime.inFlightInitialHydration = null;
    });

  return cloudSyncRuntime.inFlightInitialHydration;
}

/**
 * Schedule debounced local persistence (250ms) and cloud sync (800ms).
 * Deliberately performs NO synchronous DOM appearance side effects so high-frequency
 * note typing (`updateNote`) and todo edits stay O(1) and jank-free.
 */
export function persistAndScheduleSync(): void {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  const state = storeBridge.getState();

  // Sandbox isolation: in preview mode, write ONLY to sessionStorage (debounced 250ms);
  // never touch localStorage, cloud, or extensionBridge
  if (state.isPreviewMode) {
    scheduleLocalPersistence();
    return;
  }

  cloudSyncRuntime.mutationSeq += 1;
  scheduleLocalPersistence();

  if (!state.cloudSyncEnabled) {
    if (state.boundUserId !== null) {
      setCloudDirtyFlag(state.boundUserId);
    } else if (hasActiveAuthSession()) {
      setCloudDirtyFlag();
    } else {
      // Lightweight O(1) dirty flag mark for pure guest mode
      try {
        window.localStorage?.setItem(GUEST_DIRTY_STORAGE_KEY, '1');
      } catch {
        // ignore
      }
    }

    if (cloudSyncRuntime.pendingInitialHydration) {
      const nextStatus: SyncStatus = isBrowserOffline()
        ? 'offline'
        : state.syncStatus === 'error' || state.syncStatus === 'offline'
          ? state.syncStatus
          : 'error';
      storeBridge.setState({ isDirty: true, syncStatus: nextStatus });
      if (!isBrowserOffline()) {
        scheduleAutoReconnect();
      }
      return;
    }

    if (!state.isDirty || state.syncStatus !== 'idle') {
      storeBridge.setState({ isDirty: true, syncStatus: 'idle' });
    }
    return;
  }

  setCloudDirtyFlag(state.boundUserId);

  if (isBrowserOffline()) {
    cancelCloudSyncDebounce();
    cancelCloudSyncReconnect();
    if (!state.isDirty || state.syncStatus !== 'offline') {
      storeBridge.setState({
        isDirty: true,
        syncStatus: 'offline',
        syncError: '当前处于离线状态，修改已保存在本地，联网后将自动同步',
      });
    }
    return;
  }

  if (!state.isDirty || state.syncStatus !== 'syncing' || state.syncError !== null) {
    storeBridge.setState({ isDirty: true, syncStatus: 'syncing', syncError: null });
  }
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  cloudSyncRuntime.syncDebounceTimer = setTimeout(() => {
    cloudSyncRuntime.syncDebounceTimer = null;
    flushLocalPersistence();
    void cloudSyncRuntime.storeBridge?.getState().syncNow();
  }, CLOUD_SYNC_DEBOUNCE_MS);
}

export async function executeCloudSyncNow(): Promise<void> {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  const initial = storeBridge.getState();
  if (initial.isPreviewMode) return;

  flushLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();

  // Recover from initial login `configApi.get()` transient disconnect BEFORE pushing local config
  if (cloudSyncRuntime.pendingInitialHydration && hasActiveAuthSession()) {
    if (isBrowserOffline()) {
      storeBridge.setState({
        syncStatus: 'offline',
        syncError: '当前处于离线状态，联网后将自动同步云端配置',
      });
      return;
    }

    storeBridge.setState({ syncStatus: 'syncing', syncError: null });
    const hydrationOutcome = await runPendingInitialHydration();
    if (hydrationOutcome === 'failed') {
      scheduleAutoReconnect();
      return;
    }
    if (hydrationOutcome !== 'needsPush') {
      if (hydrationOutcome === 'synced') {
        resetReconnectBackoff();
      }
      return;
    }
  }

  const current = cloudSyncRuntime.storeBridge?.getState();
  if (!current || current.isPreviewMode || !current.cloudSyncEnabled) return;

  if (isBrowserOffline()) {
    cloudSyncRuntime.storeBridge?.setState({
      syncStatus: 'offline',
      syncError: '当前处于离线状态，修改已保存在本地，联网后将自动同步',
    });
    return;
  }

  if (cloudSyncRuntime.inFlightSyncPromise) {
    await cloudSyncRuntime.inFlightSyncPromise;
    const afterWait = cloudSyncRuntime.storeBridge?.getState();
    if (
      afterWait &&
      !afterWait.isPreviewMode &&
      afterWait.cloudSyncEnabled &&
      cloudSyncRuntime.mutationSeq > cloudSyncRuntime.syncedSeq
    ) {
      return executeCloudSyncNow();
    }
    return;
  }

  const runSyncLoop = async () => {
    let firstIteration = true;

    while (
      cloudSyncRuntime.storeBridge &&
      !cloudSyncRuntime.storeBridge.getState().isPreviewMode &&
      cloudSyncRuntime.storeBridge.getState().cloudSyncEnabled &&
      (firstIteration || cloudSyncRuntime.mutationSeq > cloudSyncRuntime.syncedSeq)
    ) {
      firstIteration = false;
      flushLocalPersistence();
      cancelCloudSyncDebounce();

      const activeBridge = cloudSyncRuntime.storeBridge;
      const targetSeq = cloudSyncRuntime.mutationSeq;
      const snapshotState = activeBridge.getState();
      const requestBoundUserId = snapshotState.boundUserId;
      const config = snapshotState.getDesktopConfig();
      const expectedVersion =
        snapshotState.configVersion > 0 ? snapshotState.configVersion : undefined;

      activeBridge.setState({ syncStatus: 'syncing', syncError: null });

      try {
        const res = await configApi.save({
          config,
          expectedVersion,
        });

        const latestBridge = cloudSyncRuntime.storeBridge;
        if (
          !latestBridge ||
          !isSameBoundUser(latestBridge.getState().boundUserId, requestBoundUserId)
        ) {
          break;
        }

        resetReconnectBackoff();
        cloudSyncRuntime.syncedSeq = Math.max(cloudSyncRuntime.syncedSeq, targetSeq);
        const caughtUp = cloudSyncRuntime.syncedSeq >= cloudSyncRuntime.mutationSeq;

        if (caughtUp) {
          saveLocalConfig(config, requestBoundUserId, false);
          saveAccountScopedConfigMeta(
            { configVersion: res.version, lastSyncedAt: res.updatedAt },
            requestBoundUserId,
          );
          clearGuestDirtyFlag();
          clearCloudDirtyFlag(requestBoundUserId);
          latestBridge.setState({
            configVersion: res.version,
            lastSyncedAt: res.updatedAt,
            syncStatus: 'synced',
            syncError: null,
            isDirty: false,
          });
          break;
        } else {
          saveAccountScopedConfigMeta(
            { configVersion: res.version, lastSyncedAt: res.updatedAt },
            requestBoundUserId,
          );
          setCloudDirtyFlag(requestBoundUserId);
          latestBridge.setState({
            configVersion: res.version,
            lastSyncedAt: res.updatedAt,
            syncStatus: 'syncing',
            syncError: null,
            isDirty: true,
          });
        }
      } catch (err) {
        const latestBridge = cloudSyncRuntime.storeBridge;
        if (
          !latestBridge ||
          !isSameBoundUser(latestBridge.getState().boundUserId, requestBoundUserId)
        ) {
          break;
        }
        if (err instanceof ApiError && err.status === 409) {
          await handleVersionConflict(requestBoundUserId);
          break;
        }
        const offline = isBrowserOffline();
        latestBridge.setState({
          syncStatus: offline ? 'offline' : 'error',
          syncError: offline
            ? '当前处于离线状态，修改已保存在本地，联网后将自动同步'
            : err instanceof Error
              ? err.message
              : '云同步失败',
        });
        if (!offline && isTransientSyncError(err)) {
          scheduleAutoReconnect();
        }
        break;
      }
    }
  };

  cloudSyncRuntime.inFlightSyncPromise = runSyncLoop().finally(() => {
    cloudSyncRuntime.inFlightSyncPromise = null;
  });

  await cloudSyncRuntime.inFlightSyncPromise;
}

export function handleNetworkOffline(): void {
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode) return;

  if (state.cloudSyncEnabled || cloudSyncRuntime.pendingInitialHydration) {
    storeBridge.setState({
      syncStatus: 'offline',
      syncError: '当前处于离线状态，修改已保存在本地，联网后将自动同步',
    });
  }
}

export function handleNetworkOnline(): void {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge || isBrowserOffline()) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || !hasActiveAuthSession()) return;

  resetReconnectBackoff();

  if (cloudSyncRuntime.pendingInitialHydration) {
    void executeCloudSyncNow();
    return;
  }

  if (!state.cloudSyncEnabled) return;

  if (hasUnsyncedLocalWork(state)) {
    void executeCloudSyncNow();
  } else if (state.syncStatus === 'offline') {
    storeBridge.setState({
      syncStatus: state.lastSyncedAt ? 'synced' : 'idle',
      syncError: null,
    });
  }
}

export function handleDocumentVisible(): void {
  if (isBrowserOffline()) return;
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || !hasActiveAuthSession()) return;

  if (
    cloudSyncRuntime.pendingInitialHydration ||
    (state.cloudSyncEnabled &&
      hasUnsyncedLocalWork(state) &&
      (state.syncStatus === 'offline' || state.syncStatus === 'error'))
  ) {
    resetReconnectBackoff();
    void executeCloudSyncNow();
  } else if (state.cloudSyncEnabled && state.syncStatus === 'offline') {
    storeBridge.setState({
      syncStatus: state.lastSyncedAt ? 'synced' : 'idle',
      syncError: null,
    });
  }
}

export function flushDirtyCloudConfigOnHide(): void {
  runKeepaliveCloudConfigFlush(setPendingInitialHydrationState);
}

export function bindGlobalLifecycleListeners(): void {
  bindAuthBroadcastChannel();
  bindLifecycleListeners({
    onOffline: handleNetworkOffline,
    onOnline: handleNetworkOnline,
    onPageHide: flushDirtyCloudConfigOnHide,
    onStorage: (event) => {
      handleCrossTabStorageEvent(event);
    },
    onDocumentVisible: handleDocumentVisible,
  });
}

export function unbindGlobalLifecycleListeners(): void {
  unbindAuthBroadcastChannel();
  unbindLifecycleListeners();
}

export function connectCloudSyncEngine(bridge: CloudSyncStoreBridge): void {
  cloudSyncRuntime.storeBridge = bridge;
  bindGlobalLifecycleListeners();
}

export function disconnectCloudSyncEngine(): void {
  unbindGlobalLifecycleListeners();
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  cloudSyncRuntime.storeBridge = null;
}
