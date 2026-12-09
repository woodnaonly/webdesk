import type { DesktopConfig } from '../../../types/index.ts';
import {
  getConfigStorageKeyForUser,
  readCloudDirtyFlag,
  readGuestDirtyFlag,
  readPersistedBoundUserId,
  removeCloudDirtyFlag,
  removeGuestDirtyFlag,
  saveAccountScopedConfig,
  writeCloudDirtyFlag,
  type BoundUserId,
} from '../../../utils/accountStorage.ts';
import { syncExtensionMetadata } from '../../../utils/extensionBridge.ts';
import { writePreviewSessionConfig } from '../../../utils/previewQuery.ts';
import { isQuotaExceededError } from '../configSanitizer.ts';
import {
  LOCAL_PERSIST_DEBOUNCE_MS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  cloudSyncRuntime,
} from './runtimeState.ts';

function notifyQuotaIfExceeded(err: unknown): void {
  if (isQuotaExceededError(err)) {
    const now = Date.now();
    if (now - cloudSyncRuntime.lastQuotaToastAt > 5000) {
      cloudSyncRuntime.lastQuotaToastAt = now;
      cloudSyncRuntime.syncNotifier?.error(
        '本地存储空间已满（QuotaExceeded），请清理自定义大图图标或开启云同步',
      );
    }
  }
}

export function computeReconnectBackoffDelayMs(
  attempt: number,
  baseMs = cloudSyncRuntime.reconnectBaseDelayMs,
  maxMs = cloudSyncRuntime.reconnectMaxDelayMs,
): number {
  const safeAttempt = Math.max(0, Math.min(20, Math.floor(attempt)));
  return Math.min(maxMs, baseMs * 2 ** safeAttempt);
}

export function configureReconnectBackoffForTests(options?: {
  baseDelayMs?: number;
  maxDelayMs?: number;
}): void {
  cloudSyncRuntime.reconnectBaseDelayMs = options?.baseDelayMs ?? RECONNECT_BASE_DELAY_MS;
  cloudSyncRuntime.reconnectMaxDelayMs = options?.maxDelayMs ?? RECONNECT_MAX_DELAY_MS;
}

export function cancelCloudSyncReconnect(): void {
  if (cloudSyncRuntime.reconnectTimer !== null) {
    clearTimeout(cloudSyncRuntime.reconnectTimer);
    cloudSyncRuntime.reconnectTimer = null;
  }
}

export function resetReconnectBackoff(): void {
  cancelCloudSyncReconnect();
  cloudSyncRuntime.reconnectAttempt = 0;
}

export function hasPendingInitialHydration(): boolean {
  return cloudSyncRuntime.pendingInitialHydration;
}

export function saveLocalConfig(
  config: DesktopConfig,
  boundUserId: BoundUserId | null,
  markGuestDirty: boolean,
): boolean {
  const targetKey = getConfigStorageKeyForUser(boundUserId);
  const serialized = JSON.stringify(config);
  const savedSerialized = saveAccountScopedConfig(config, boundUserId, {
    markGuestDirty,
    onError: notifyQuotaIfExceeded,
    serializedConfig: serialized,
  });
  if (savedSerialized !== null) {
    cloudSyncRuntime.lastWrittenSerializedByKey.set(targetKey, savedSerialized);
    return true;
  }
  return false;
}

export function clearLastWrittenConfigCacheForTests(): void {
  cloudSyncRuntime.lastWrittenSerializedByKey.clear();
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
  return cloudSyncRuntime.hasPendingLocalPersist;
}

export function cancelPendingLocalPersistence(): void {
  if (cloudSyncRuntime.localPersistTimer !== null) {
    clearTimeout(cloudSyncRuntime.localPersistTimer);
    cloudSyncRuntime.localPersistTimer = null;
  }
  cloudSyncRuntime.hasPendingLocalPersist = false;
}

export function cancelCloudSyncDebounce(): void {
  if (cloudSyncRuntime.syncDebounceTimer !== null) {
    clearTimeout(cloudSyncRuntime.syncDebounceTimer);
    cloudSyncRuntime.syncDebounceTimer = null;
  }
}

export function markSequenceSyncedToCurrent(): void {
  cloudSyncRuntime.syncedSeq = cloudSyncRuntime.mutationSeq;
  resetReconnectBackoff();
}

export function bumpMutationSequence(): number {
  cloudSyncRuntime.mutationSeq += 1;
  return cloudSyncRuntime.mutationSeq;
}

export function getCloudSyncMutationSeq(): number {
  return cloudSyncRuntime.mutationSeq;
}

export function flushLocalPersistence(): boolean {
  if (cloudSyncRuntime.localPersistTimer !== null) {
    clearTimeout(cloudSyncRuntime.localPersistTimer);
    cloudSyncRuntime.localPersistTimer = null;
  }
  if (!cloudSyncRuntime.hasPendingLocalPersist) return true;
  if (!cloudSyncRuntime.storeBridge) return false;
  cloudSyncRuntime.hasPendingLocalPersist = false;

  const state = cloudSyncRuntime.storeBridge.getState();
  const config = state.getDesktopConfig();

  if (state.isPreviewMode) {
    const ok = writePreviewSessionConfig(config);
    if (!ok) {
      cloudSyncRuntime.hasPendingLocalPersist = true;
    }
    return ok;
  }

  const markGuestDirty = state.boundUserId === null && !state.cloudSyncEnabled;
  const persisted = saveLocalConfig(config, state.boundUserId, markGuestDirty);
  if (!persisted) {
    cloudSyncRuntime.hasPendingLocalPersist = true;
    return false;
  }
  syncExtensionMetadata(config.pages, undefined, config.dock);
  return true;
}

export function scheduleLocalPersistence(): void {
  cloudSyncRuntime.hasPendingLocalPersist = true;
  if (cloudSyncRuntime.localPersistTimer !== null) {
    clearTimeout(cloudSyncRuntime.localPersistTimer);
  }
  cloudSyncRuntime.localPersistTimer = setTimeout(() => {
    cloudSyncRuntime.localPersistTimer = null;
    flushLocalPersistence();
  }, LOCAL_PERSIST_DEBOUNCE_MS);
}
