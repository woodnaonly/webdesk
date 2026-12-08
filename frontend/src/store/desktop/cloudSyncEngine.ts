import { isApiSuccessEnvelope } from '@webdesk/shared';
import { ApiError, buildApiUrl, notifySessionExpired } from '../../api/client.ts';
import { configApi } from '../../api/endpoints.ts';
import type {
  DesktopConfig,
  SaveConfigRequest,
  SaveConfigResponse,
} from '../../types/index.ts';
import {
  GUEST_DIRTY_STORAGE_KEY,
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  readAccountScopedConfigMeta,
  readCloudDirtyFlag,
  readGuestDirtyFlag,
  readPersistedBoundUserId,
  removeCloudDirtyFlag,
  removeGuestDirtyFlag,
  saveAccountScopedConfig,
  saveAccountScopedConfigMeta,
  writeCloudDirtyFlag,
  type BoundUserId,
  type StorageLike,
} from '../../utils/accountStorage.ts';
import {
  getAuthToken,
  isChromeExtension,
  syncExtensionMetadata,
} from '../../utils/extensionBridge.ts';
import { writePreviewSessionConfig } from '../../utils/previewQuery.ts';
import { isQuotaExceededError, mergeWithDefaults } from './configSanitizer.ts';

export const LOCAL_PERSIST_DEBOUNCE_MS = 250;
export const CLOUD_SYNC_DEBOUNCE_MS = 800;
export const RECONNECT_BASE_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 30_000;
export const MAX_RECONNECT_ATTEMPTS = 6;

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export interface ConfigConflictPayload {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
}

export type ConfigConflictHandler = (conflict: ConfigConflictPayload) => void;

export type InitialHydrationResult = 'synced' | 'needsPush' | 'pendingMerge' | 'failed' | 'aborted';
export type InitialHydrationRecoveryHandler = () => Promise<InitialHydrationResult>;

export interface CloudSyncNotifier {
  info: (message: string) => void;
  error: (message: string) => void;
}

export interface CrossTabHydrationMeta {
  configVersion?: number;
  lastSyncedAt?: string | null;
}

export interface CloudSyncStoreSlice {
  boundUserId: BoundUserId | null;
  cloudSyncEnabled: boolean;
  configVersion: number;
  lastSyncedAt: string | null;
  syncStatus: SyncStatus;
  syncError: string | null;
  isDirty: boolean;
  isPreviewMode: boolean;
  getDesktopConfig: () => DesktopConfig;
  applyRemoteConfig: (config: DesktopConfig, version?: number, updatedAt?: string) => void;
  applyCrossTabConfig?: (config: DesktopConfig, meta?: CrossTabHydrationMeta) => void;
  syncNow: () => Promise<void>;
}

export interface CloudSyncStoreBridge {
  getState: () => CloudSyncStoreSlice;
  setState: (patch: Partial<CloudSyncStoreSlice>) => void;
}

let configConflictHandler: ConfigConflictHandler | null = null;
let authStatusGetter: () => boolean = () => false;
let initialHydrationHandler: InitialHydrationRecoveryHandler | null = null;
let syncNotifier: CloudSyncNotifier | null = null;
let storeBridge: CloudSyncStoreBridge | null = null;
let lifecycleListenersBound = false;

let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let localPersistTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

let reconnectBaseDelayMs = RECONNECT_BASE_DELAY_MS;
let reconnectMaxDelayMs = RECONNECT_MAX_DELAY_MS;
let reconnectAttempt = 0;

let pendingInitialHydration = false;
let inFlightInitialHydration: Promise<InitialHydrationResult> | null = null;

let hasPendingLocalPersist = false;
let mutationSeq = 0;
let syncedSeq = 0;
let inFlightSyncPromise: Promise<void> | null = null;
let lastKeepaliveFlushSeq = -1;
let lastKeepaliveFlushAt = 0;
let lastQuotaToastAt = 0;
const lastWrittenSerializedByKey = new Map<string, string>();

export function registerConfigConflictHandler(handler: ConfigConflictHandler | null): void {
  configConflictHandler = handler;
}

export function registerAuthStatusGetter(getter: (() => boolean) | null): void {
  authStatusGetter = getter ?? (() => false);
}

export function registerInitialHydrationHandler(
  handler: InitialHydrationRecoveryHandler | null,
): void {
  initialHydrationHandler = handler;
}

export function registerCloudSyncNotifier(notifier: CloudSyncNotifier | null): void {
  syncNotifier = notifier;
}

export function isWebCookieOrSessionAuthenticated(): boolean {
  return authStatusGetter();
}

function hasActiveAuthSession(): boolean {
  return Boolean(getAuthToken() || (!isChromeExtension() && authStatusGetter()));
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isTransientSyncError(err: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (err instanceof ApiError) {
    return (
      err.status === 0 ||
      err.status === 408 ||
      err.status === 429 ||
      err.status >= 500
    );
  }
  return err instanceof TypeError;
}

function isSameBoundUser(a: BoundUserId | null, b: BoundUserId | null): boolean {
  if (a === null || b === null) return a === b;
  return String(a) === String(b);
}

export function computeReconnectBackoffDelayMs(
  attempt: number,
  baseMs = reconnectBaseDelayMs,
  maxMs = reconnectMaxDelayMs,
): number {
  const safeAttempt = Math.max(0, Math.min(20, Math.floor(attempt)));
  return Math.min(maxMs, baseMs * 2 ** safeAttempt);
}

export function configureReconnectBackoffForTests(options?: {
  baseDelayMs?: number;
  maxDelayMs?: number;
}): void {
  reconnectBaseDelayMs = options?.baseDelayMs ?? RECONNECT_BASE_DELAY_MS;
  reconnectMaxDelayMs = options?.maxDelayMs ?? RECONNECT_MAX_DELAY_MS;
}

export function cancelCloudSyncReconnect(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

export function resetReconnectBackoff(): void {
  cancelCloudSyncReconnect();
  reconnectAttempt = 0;
}

export function hasPendingInitialHydration(): boolean {
  return pendingInitialHydration;
}

export function setPendingInitialHydrationState(
  pending: boolean,
  options?: {
    status?: SyncStatus;
    error?: string | null;
    scheduleRetry?: boolean;
  },
): void {
  pendingInitialHydration = pending;
  if (!pending) {
    resetReconnectBackoff();
    return;
  }

  if (storeBridge && !storeBridge.getState().isPreviewMode) {
    const resolvedStatus: SyncStatus =
      options?.status ?? (isBrowserOffline() ? 'offline' : 'error');
    storeBridge.setState({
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

function hasUnsyncedLocalWork(state: CloudSyncStoreSlice): boolean {
  return (
    state.isDirty ||
    mutationSeq > syncedSeq ||
    isCloudConfigDirty(state.boundUserId) ||
    (state.boundUserId !== null && isGuestConfigDirty())
  );
}

function scheduleAutoReconnect(): void {
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || isBrowserOffline() || !hasActiveAuthSession()) {
    return;
  }
  if (!pendingInitialHydration && (!state.cloudSyncEnabled || !hasUnsyncedLocalWork(state))) {
    return;
  }
  if (reconnectTimer !== null || reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
    return;
  }

  const delayMs = computeReconnectBackoffDelayMs(reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!storeBridge || isBrowserOffline() || !hasActiveAuthSession()) {
      return;
    }
    const latest = storeBridge.getState();
    if (latest.isPreviewMode) return;
    if (pendingInitialHydration || (latest.cloudSyncEnabled && hasUnsyncedLocalWork(latest))) {
      void executeCloudSyncNow();
    }
  }, delayMs);
}

export function getConfigConflictHandler(): ConfigConflictHandler | null {
  return configConflictHandler;
}

function notifyQuotaIfExceeded(err: unknown): void {
  if (isQuotaExceededError(err)) {
    const now = Date.now();
    if (now - lastQuotaToastAt > 5000) {
      lastQuotaToastAt = now;
      syncNotifier?.error('本地存储空间已满（QuotaExceeded），请清理自定义大图图标或开启云同步');
    }
  }
}

export function saveLocalConfig(
  config: DesktopConfig,
  boundUserId: BoundUserId | null,
  markGuestDirty: boolean,
): void {
  const targetKey = getConfigStorageKeyForUser(boundUserId);
  const serialized = JSON.stringify(config);
  const savedSerialized = saveAccountScopedConfig(config, boundUserId, {
    markGuestDirty,
    onError: notifyQuotaIfExceeded,
    serializedConfig: serialized,
  });
  if (savedSerialized !== null) {
    lastWrittenSerializedByKey.set(targetKey, savedSerialized);
  }
}

export function clearLastWrittenConfigCacheForTests(): void {
  lastWrittenSerializedByKey.clear();
}

export function isGuestConfigDirty(): boolean {
  return readGuestDirtyFlag();
}

export function clearGuestDirtyFlag(): void {
  removeGuestDirtyFlag();
}

export function isCloudConfigDirty(userId?: BoundUserId | null): boolean {
  const targetUser = userId !== undefined ? userId : readPersistedBoundUserId();
  return readCloudDirtyFlag(targetUser);
}

export function setCloudDirtyFlag(userId?: BoundUserId | null): void {
  const targetUser = userId !== undefined ? userId : readPersistedBoundUserId();
  writeCloudDirtyFlag(targetUser);
}

export function clearCloudDirtyFlag(userId?: BoundUserId | null): void {
  const targetUser = userId !== undefined ? userId : readPersistedBoundUserId();
  removeCloudDirtyFlag(targetUser);
}

export function hasPendingLocalPersistence(): boolean {
  return hasPendingLocalPersist;
}

export function cancelPendingLocalPersistence(): void {
  if (localPersistTimer !== null) {
    clearTimeout(localPersistTimer);
    localPersistTimer = null;
  }
  hasPendingLocalPersist = false;
}

export function cancelCloudSyncDebounce(): void {
  if (syncDebounceTimer !== null) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
}

export function markSequenceSyncedToCurrent(): void {
  syncedSeq = mutationSeq;
  resetReconnectBackoff();
}

export function flushLocalPersistence(): void {
  if (localPersistTimer !== null) {
    clearTimeout(localPersistTimer);
    localPersistTimer = null;
  }
  if (!hasPendingLocalPersist || !storeBridge) return;
  hasPendingLocalPersist = false;

  const state = storeBridge.getState();
  const config = state.getDesktopConfig();

  if (state.isPreviewMode) {
    writePreviewSessionConfig(config);
    return;
  }

  const markGuestDirty = state.boundUserId === null && !state.cloudSyncEnabled;
  saveLocalConfig(config, state.boundUserId, markGuestDirty);
  syncExtensionMetadata(config.pages);
}

export function scheduleLocalPersistence(): void {
  hasPendingLocalPersist = true;
  if (localPersistTimer !== null) {
    clearTimeout(localPersistTimer);
  }
  localPersistTimer = setTimeout(() => {
    localPersistTimer = null;
    flushLocalPersistence();
  }, LOCAL_PERSIST_DEBOUNCE_MS);
}

async function handleVersionConflict(expectedBoundUserId?: BoundUserId | null): Promise<void> {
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
    if (!storeBridge || !isSameBoundUser(storeBridge.getState().boundUserId, conflictBoundUserId)) {
      return;
    }
    if (configConflictHandler) {
      configConflictHandler({
        remoteConfig: latest.config,
        remoteVersion: latest.version,
        remoteUpdatedAt: latest.updatedAt,
      });
      syncNotifier?.info('检测到云端配置已在其他设备更新，请选择冲突合并策略');
    } else {
      storeBridge.getState().applyRemoteConfig(latest.config, latest.version, latest.updatedAt);
      storeBridge.setState({ cloudSyncEnabled: true, syncStatus: 'synced' });
      syncNotifier?.info('检测到云端配置有新版本，已自动同步最新配置');
    }
  } catch {
    if (!storeBridge || !isSameBoundUser(storeBridge.getState().boundUserId, conflictBoundUserId)) {
      return;
    }
    setPendingInitialHydrationState(true, {
      status: isBrowserOffline() ? 'offline' : 'error',
      error: '检测到云端版本冲突，但拉取最新云端配置失败，将在网络恢复后自动重试',
      scheduleRetry: true,
    });
    syncNotifier?.error('检测到云端版本冲突，但拉取最新云端配置失败，请稍后重试');
  }
}

async function runPendingInitialHydration(): Promise<InitialHydrationResult> {
  if (!pendingInitialHydration || !initialHydrationHandler) {
    return 'aborted';
  }
  if (inFlightInitialHydration) {
    return inFlightInitialHydration;
  }

  inFlightInitialHydration = initialHydrationHandler().finally(() => {
    inFlightInitialHydration = null;
  });

  return inFlightInitialHydration;
}

/**
 * Schedule debounced local persistence (250ms) and cloud sync (800ms).
 * Deliberately performs NO synchronous DOM appearance side effects so high-frequency
 * note typing (`updateNote`) and todo edits stay O(1) and jank-free.
 */
export function persistAndScheduleSync(): void {
  if (!storeBridge) return;
  const state = storeBridge.getState();

  // Sandbox isolation: in preview mode, write ONLY to sessionStorage (debounced 250ms);
  // never touch localStorage, cloud, or extensionBridge
  if (state.isPreviewMode) {
    scheduleLocalPersistence();
    return;
  }

  mutationSeq += 1;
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

    if (pendingInitialHydration) {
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
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    flushLocalPersistence();
    void storeBridge?.getState().syncNow();
  }, CLOUD_SYNC_DEBOUNCE_MS);
}

export async function executeCloudSyncNow(): Promise<void> {
  if (!storeBridge) return;
  const initial = storeBridge.getState();
  if (initial.isPreviewMode) return;

  flushLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();

  // Recover from initial login `configApi.get()` transient disconnect BEFORE pushing local config
  if (pendingInitialHydration && hasActiveAuthSession()) {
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
      // 'synced' (already applied remote config), 'pendingMerge' (awaiting user dialog), or 'aborted'
      if (hydrationOutcome === 'synced') {
        resetReconnectBackoff();
      }
      return;
    }
  }

  const current = storeBridge.getState();
  if (current.isPreviewMode || !current.cloudSyncEnabled) return;

  if (isBrowserOffline()) {
    storeBridge.setState({
      syncStatus: 'offline',
      syncError: '当前处于离线状态，修改已保存在本地，联网后将自动同步',
    });
    return;
  }

  if (inFlightSyncPromise) {
    await inFlightSyncPromise;
    const afterWait = storeBridge.getState();
    if (!afterWait.isPreviewMode && afterWait.cloudSyncEnabled && mutationSeq > syncedSeq) {
      return executeCloudSyncNow();
    }
    return;
  }

  const runSyncLoop = async () => {
    let firstIteration = true;

    while (
      storeBridge &&
      !storeBridge.getState().isPreviewMode &&
      storeBridge.getState().cloudSyncEnabled &&
      (firstIteration || mutationSeq > syncedSeq)
    ) {
      firstIteration = false;
      flushLocalPersistence();
      cancelCloudSyncDebounce();

      const targetSeq = mutationSeq;
      const snapshotState = storeBridge.getState();
      const requestBoundUserId = snapshotState.boundUserId;
      const config = snapshotState.getDesktopConfig();
      const expectedVersion =
        snapshotState.configVersion > 0 ? snapshotState.configVersion : undefined;

      storeBridge.setState({ syncStatus: 'syncing', syncError: null });

      try {
        const res = await configApi.save({
          config,
          expectedVersion,
        });

        if (
          !storeBridge ||
          !isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
        ) {
          break;
        }

        resetReconnectBackoff();
        syncedSeq = Math.max(syncedSeq, targetSeq);
        const caughtUp = syncedSeq >= mutationSeq;

        if (caughtUp) {
          saveLocalConfig(config, requestBoundUserId, false);
          saveAccountScopedConfigMeta(
            { configVersion: res.version, lastSyncedAt: res.updatedAt },
            requestBoundUserId,
          );
          clearGuestDirtyFlag();
          clearCloudDirtyFlag(requestBoundUserId);
          storeBridge.setState({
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
          storeBridge.setState({
            configVersion: res.version,
            lastSyncedAt: res.updatedAt,
            syncStatus: 'syncing',
            syncError: null,
            isDirty: true,
          });
        }
      } catch (err) {
        if (
          !storeBridge ||
          !isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
        ) {
          break;
        }
        if (err instanceof ApiError && err.status === 409) {
          await handleVersionConflict(requestBoundUserId);
          break;
        }
        const offline = isBrowserOffline();
        storeBridge.setState({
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

  inFlightSyncPromise = runSyncLoop().finally(() => {
    inFlightSyncPromise = null;
  });

  await inFlightSyncPromise;
}

export function handleNetworkOffline(): void {
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode) return;

  if (state.cloudSyncEnabled || pendingInitialHydration) {
    storeBridge.setState({
      syncStatus: 'offline',
      syncError: '当前处于离线状态，修改已保存在本地，联网后将自动同步',
    });
  }
}

export function handleNetworkOnline(): void {
  if (!storeBridge || isBrowserOffline()) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || !hasActiveAuthSession()) return;

  resetReconnectBackoff();

  if (pendingInitialHydration) {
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
  if (!storeBridge) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode || !hasActiveAuthSession()) return;

  if (
    pendingInitialHydration ||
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

/**
 * Page lifecycle `keepalive` cloud config flush (prevents losing 800ms debounced edits on tab close).
 * Supports both Chrome Extension Bearer token auth AND Web HttpOnly Cookie session auth!
 */
export function flushDirtyCloudConfigOnHide(): void {
  flushLocalPersistence();
  if (!storeBridge || isBrowserOffline()) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode) return;

  const token = getAuthToken();
  const hasAuth = Boolean(token || (!isChromeExtension() && authStatusGetter()));
  if (!state.cloudSyncEnabled || !hasAuth) return;

  if (!state.isDirty && !isCloudConfigDirty(state.boundUserId) && mutationSeq <= syncedSeq) {
    return;
  }
  if (inFlightSyncPromise) return;

  const now = Date.now();
  if (lastKeepaliveFlushSeq === mutationSeq && now - lastKeepaliveFlushAt < 2000) {
    return;
  }

  cancelCloudSyncDebounce();

  const config = state.getDesktopConfig();
  const reqBody: SaveConfigRequest = {
    config,
    expectedVersion: state.configVersion > 0 ? state.configVersion : undefined,
  };
  const serialized = JSON.stringify(reqBody);
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(serialized).length
      : serialized.length * 2;

  // Browser `keepalive: true` enforces a 64KB body cap; only use keepalive when < 60KB
  if (byteLength >= 60_000) {
    void state.syncNow();
    return;
  }

  const requestBoundUserId = state.boundUserId;
  const targetSeq = mutationSeq;
  lastKeepaliveFlushSeq = targetSeq;
  lastKeepaliveFlushAt = now;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  void fetch(buildApiUrl('/config'), {
    method: 'PUT',
    credentials: isChromeExtension() ? 'omit' : 'include',
    keepalive: true,
    headers,
    body: serialized,
  })
    .then(async (res) => {
      if (
        !storeBridge ||
        !isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
      ) {
        return;
      }
      if (res.status === 401) {
        notifySessionExpired('登录已过期，请重新登录');
        return;
      }
      if (res.status === 409) {
        storeBridge.setState({
          cloudSyncEnabled: false,
          syncStatus: 'error',
          syncError: '检测到多端配置版本冲突，请选择合并策略',
          isDirty: true,
        });
        try {
          const latest = await configApi.get();
          if (
            !storeBridge ||
            !isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
          ) {
            return;
          }
          configConflictHandler?.({
            remoteConfig: latest.config,
            remoteVersion: latest.version,
            remoteUpdatedAt: latest.updatedAt,
          });
        } catch {
          if (
            storeBridge &&
            isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
          ) {
            setPendingInitialHydrationState(true, {
              status: isBrowserOffline() ? 'offline' : 'error',
              error: '检测到云端版本冲突，但拉取最新云端配置失败，将在网络恢复后自动重试',
              scheduleRetry: true,
            });
          }
        }
        return;
      }
      if (!res.ok) return;

      const payload: unknown = await res.json();
      if (
        !storeBridge ||
        !isSameBoundUser(storeBridge.getState().boundUserId, requestBoundUserId)
      ) {
        return;
      }
      if (isApiSuccessEnvelope<SaveConfigResponse>(payload) && payload.data) {
        resetReconnectBackoff();
        syncedSeq = Math.max(syncedSeq, targetSeq);
        const caughtUp = syncedSeq >= mutationSeq;
        if (caughtUp) {
          saveAccountScopedConfigMeta(
            { configVersion: payload.data.version, lastSyncedAt: payload.data.updatedAt },
            requestBoundUserId,
          );
          clearGuestDirtyFlag();
          clearCloudDirtyFlag(requestBoundUserId);
          storeBridge.setState({
            configVersion: payload.data.version,
            lastSyncedAt: payload.data.updatedAt,
            syncStatus: 'synced',
            syncError: null,
            isDirty: false,
          });
        } else {
          saveAccountScopedConfigMeta(
            { configVersion: payload.data.version, lastSyncedAt: payload.data.updatedAt },
            requestBoundUserId,
          );
          storeBridge.setState({
            configVersion: payload.data.version,
            lastSyncedAt: payload.data.updatedAt,
          });
        }
      }
    })
    .catch(() => {
      // Keep webdesk_cloud_dirty = '1' in localStorage so next boot recovers unsynced changes
    });
}

export interface CrossTabStorageEventLike {
  key: string | null;
  newValue: string | null;
  storageArea?: StorageLike | null;
}

/**
 * Synchronize in-memory desktop state when another same-origin browser tab updates
 * the active account's `localStorage` config or `configVersion` sync metadata.
 * Strictly suppresses re-persisting to `localStorage` and never schedules `PUT /config` loops.
 */
export function handleCrossTabStorageEvent(event: CrossTabStorageEventLike): boolean {
  if (!storeBridge || !event?.key) return false;
  if (
    event.storageArea &&
    typeof window !== 'undefined' &&
    window.localStorage &&
    event.storageArea !== window.localStorage
  ) {
    return false;
  }

  const state = storeBridge.getState();
  if (state.isPreviewMode) return false;

  const expectedConfigKey = getConfigStorageKeyForUser(state.boundUserId);
  const expectedMetaKey = getConfigMetaStorageKeyForUser(state.boundUserId);

  if (event.key === expectedConfigKey) {
    if (typeof event.newValue !== 'string' || !event.newValue.trim()) {
      return false;
    }

    // Loopback guard 1: exact match against the payload most recently serialized by this tab
    if (lastWrittenSerializedByKey.get(expectedConfigKey) === event.newValue) {
      return false;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(event.newValue);
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }

    // Loopback guard 2: if this tab has no pending timer and its current serialized snapshot is identical
    if (!hasPendingLocalPersist) {
      try {
        if (JSON.stringify(state.getDesktopConfig()) === event.newValue) {
          lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
          return false;
        }
      } catch {
        // Proceed with sanitization if stringify fails
      }
    }

    // Confirmed genuine external write from another browser tab:
    // Record incoming serialized string, cancel any stale pending local/cloud timers on this tab
    // so this tab will NOT silently overwrite the other tab's newer edits 250ms/800ms later.
    lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
    cancelPendingLocalPersistence();
    cancelCloudSyncDebounce();
    cancelCloudSyncReconnect();
    markSequenceSyncedToCurrent();

    const sanitized = mergeWithDefaults(parsed as Partial<DesktopConfig>);
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    const nextVersion =
      storedMeta && storedMeta.configVersion > 0
        ? Math.max(state.configVersion, storedMeta.configVersion)
        : state.configVersion;
    const nextSyncedAt = storedMeta?.lastSyncedAt ?? state.lastSyncedAt;

    if (state.applyCrossTabConfig) {
      state.applyCrossTabConfig(sanitized, {
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
      });
    } else {
      storeBridge.setState({
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
      });
    }
    return true;
  }

  if (event.key === expectedMetaKey) {
    if (typeof event.newValue !== 'string' || !event.newValue.trim() || hasPendingLocalPersist) {
      return false;
    }
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    if (!storedMeta || storedMeta.configVersion < state.configVersion) {
      return false;
    }
    const stillDirty =
      state.boundUserId !== null
        ? isCloudConfigDirty(state.boundUserId)
        : isGuestConfigDirty();
    if (!stillDirty) {
      markSequenceSyncedToCurrent();
    }
    storeBridge.setState({
      configVersion: storedMeta.configVersion,
      lastSyncedAt: storedMeta.lastSyncedAt ?? state.lastSyncedAt,
      ...(stillDirty
        ? {}
        : {
            isDirty: false,
            syncStatus: state.cloudSyncEnabled ? 'synced' : state.syncStatus,
            syncError: null,
          }),
    });
    return true;
  }

  return false;
}

interface BoundLifecycleTargets {
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'> | null;
  onOffline: () => void;
  onOnline: () => void;
  onPageHide: () => void;
  onStorage: (event: StorageEvent) => void;
  onVisibilityChange: () => void;
}

let boundLifecycleTargets: BoundLifecycleTargets | null = null;

export function bindGlobalLifecycleListeners(): void {
  if (typeof window === 'undefined') return;
  if (lifecycleListenersBound) {
    if (boundLifecycleTargets && boundLifecycleTargets.win === window) {
      return;
    }
    unbindGlobalLifecycleListeners();
  }
  lifecycleListenersBound = true;

  const onOffline = () => {
    handleNetworkOffline();
  };
  const onOnline = () => {
    handleNetworkOnline();
  };
  const onPageHide = () => {
    flushDirtyCloudConfigOnHide();
  };
  const onStorage = (event: StorageEvent) => {
    handleCrossTabStorageEvent(event);
  };
  const onVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      flushDirtyCloudConfigOnHide();
    } else if (document.visibilityState === 'visible') {
      handleDocumentVisible();
    }
  };

  const win = window;
  const doc = typeof document !== 'undefined' ? document : null;

  win.addEventListener('offline', onOffline);
  win.addEventListener('online', onOnline);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('storage', onStorage);
  if (doc) {
    doc.addEventListener('visibilitychange', onVisibilityChange);
  }

  boundLifecycleTargets = {
    win,
    doc,
    onOffline,
    onOnline,
    onPageHide,
    onStorage,
    onVisibilityChange,
  };
}

export function unbindGlobalLifecycleListeners(): void {
  if (!lifecycleListenersBound) return;
  lifecycleListenersBound = false;

  if (boundLifecycleTargets) {
    const { win, doc, onOffline, onOnline, onPageHide, onStorage, onVisibilityChange } =
      boundLifecycleTargets;
    win.removeEventListener('offline', onOffline);
    win.removeEventListener('online', onOnline);
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('storage', onStorage);
    if (doc) {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }
    boundLifecycleTargets = null;
  }
}

export function connectCloudSyncEngine(bridge: CloudSyncStoreBridge): void {
  storeBridge = bridge;
  bindGlobalLifecycleListeners();
}

export function disconnectCloudSyncEngine(): void {
  unbindGlobalLifecycleListeners();
  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();
  storeBridge = null;
}
