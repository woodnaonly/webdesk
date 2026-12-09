import { EXTENSION_RUNTIME_MESSAGES, isApiSuccessEnvelope } from '@webdesk/shared';
import { buildApiUrl, notifySessionExpired } from '../../../api/client.ts';
import { configApi } from '../../../api/endpoints.ts';
import { getLocale } from '../../../i18n/core.ts';
import type { DesktopConfig, SaveConfigRequest, SaveConfigResponse } from '../../../types/index.ts';
import { type BoundUserId, saveAccountScopedConfigMeta } from '../../../utils/accountStorage.ts';
import { getAuthToken, isChromeExtension } from '../../../utils/extensionBridge.ts';
import {
  cancelCloudSyncDebounce,
  clearCloudDirtyFlag,
  clearGuestDirtyFlag,
  flushLocalPersistence,
  isCloudConfigDirty,
  resetReconnectBackoff,
} from './localPersistence.ts';
import {
  cloudSyncRuntime,
  isBrowserOffline,
  isSameBoundUser,
  type SyncStatus,
  setLastSyncedSnapshot,
} from './runtimeState.ts';

export type PendingHydrationSetter = (
  pending: boolean,
  options?: {
    status?: SyncStatus;
    error?: string | null;
    scheduleRetry?: boolean;
  },
) => void;

interface FlushCloudSyncMessageResponse {
  ok?: unknown;
  status?: unknown;
  version?: unknown;
  updatedAt?: unknown;
}

function applyKeepaliveSyncSuccess(
  requestBoundUserId: BoundUserId | null,
  targetSeq: number,
  config: DesktopConfig,
  version: number,
  updatedAt?: string,
): void {
  const latestBridge = cloudSyncRuntime.storeBridge;
  if (!latestBridge || !isSameBoundUser(latestBridge.getState().boundUserId, requestBoundUserId)) {
    return;
  }

  const resolvedUpdatedAt =
    typeof updatedAt === 'string' && updatedAt.trim() ? updatedAt : new Date().toISOString();

  resetReconnectBackoff();
  setLastSyncedSnapshot(requestBoundUserId, config);
  cloudSyncRuntime.syncedSeq = Math.max(cloudSyncRuntime.syncedSeq, targetSeq);
  const caughtUp = cloudSyncRuntime.syncedSeq >= cloudSyncRuntime.mutationSeq;

  saveAccountScopedConfigMeta(
    { configVersion: version, lastSyncedAt: resolvedUpdatedAt },
    requestBoundUserId,
  );

  if (caughtUp) {
    clearGuestDirtyFlag();
    clearCloudDirtyFlag(requestBoundUserId);
    latestBridge.setState({
      configVersion: version,
      lastSyncedAt: resolvedUpdatedAt,
      syncStatus: 'synced',
      syncError: null,
      isDirty: false,
    });
  } else {
    latestBridge.setState({
      configVersion: version,
      lastSyncedAt: resolvedUpdatedAt,
    });
  }
}

async function handleKeepaliveVersionConflict(
  requestBoundUserId: BoundUserId | null,
  setPendingInitialHydrationState: PendingHydrationSetter,
): Promise<void> {
  const bridge = cloudSyncRuntime.storeBridge;
  if (!bridge || !isSameBoundUser(bridge.getState().boundUserId, requestBoundUserId)) {
    return;
  }

  bridge.setState({
    cloudSyncEnabled: false,
    syncStatus: 'error',
    syncError:
      getLocale() === 'en-US'
        ? 'Cloud config version conflict detected. Please choose a merge strategy.'
        : '检测到多端配置版本冲突，请选择合并策略',
    isDirty: true,
  });

  try {
    const latest = await configApi.get();
    const currentBridge = cloudSyncRuntime.storeBridge;
    if (
      !currentBridge ||
      !isSameBoundUser(currentBridge.getState().boundUserId, requestBoundUserId)
    ) {
      return;
    }
    cloudSyncRuntime.configConflictHandler?.({
      remoteConfig: latest.config,
      remoteVersion: latest.version,
      remoteUpdatedAt: latest.updatedAt,
      reason: 'version_conflict',
    });
  } catch {
    const currentBridge = cloudSyncRuntime.storeBridge;
    if (
      currentBridge &&
      isSameBoundUser(currentBridge.getState().boundUserId, requestBoundUserId)
    ) {
      setPendingInitialHydrationState(true, {
        status: isBrowserOffline() ? 'offline' : 'error',
        error:
          getLocale() === 'en-US'
            ? 'Cloud config version conflict detected, but fetching the latest cloud config failed. Will retry automatically.'
            : '检测到云端版本冲突，但拉取最新云端配置失败，将在网络恢复后自动重试',
        scheduleRetry: true,
      });
    }
  }
}

/**
 * Page lifecycle `keepalive` cloud config flush (prevents losing 800ms debounced edits on tab close).
 * Supports both Chrome Extension Bearer token auth AND Web HttpOnly Cookie session auth!
 */
export function runKeepaliveCloudConfigFlush(
  setPendingInitialHydrationState: PendingHydrationSetter,
): void {
  flushLocalPersistence();
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge || isBrowserOffline()) return;
  const state = storeBridge.getState();
  if (state.isPreviewMode) return;

  const token = getAuthToken();
  const hasAuth = Boolean(token || (!isChromeExtension() && cloudSyncRuntime.authStatusGetter()));
  if (!state.cloudSyncEnabled || !hasAuth) return;

  if (
    !state.isDirty &&
    !isCloudConfigDirty(state.boundUserId) &&
    cloudSyncRuntime.mutationSeq <= cloudSyncRuntime.syncedSeq
  ) {
    return;
  }
  if (cloudSyncRuntime.inFlightSyncPromise) return;

  const now = Date.now();
  if (
    cloudSyncRuntime.lastKeepaliveFlushSeq === cloudSyncRuntime.mutationSeq &&
    now - cloudSyncRuntime.lastKeepaliveFlushAt < 2000
  ) {
    return;
  }

  cancelCloudSyncDebounce();

  const requestBoundUserId = state.boundUserId;
  const targetSeq = cloudSyncRuntime.mutationSeq;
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

  // Browser `keepalive: true` enforces a 64KB body cap; when >= 60KB in extension mode,
  // delegate the final PUT request to the MV3 Service Worker so closing the tab does not abort it.
  if (byteLength >= 60_000) {
    if (isChromeExtension()) {
      const runtime = (
        globalThis as unknown as {
          chrome?: {
            runtime?: {
              sendMessage?: (msg: Record<string, unknown>) => Promise<unknown> | unknown;
            };
          };
        }
      ).chrome?.runtime;
      if (typeof runtime?.sendMessage === 'function') {
        try {
          cloudSyncRuntime.lastKeepaliveFlushSeq = targetSeq;
          cloudSyncRuntime.lastKeepaliveFlushAt = now;
          const result = runtime.sendMessage({
            type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
            url: buildApiUrl('/config'),
            token,
            body: serialized,
            expectedVersion: reqBody.expectedVersion,
            boundUserId: requestBoundUserId,
          });
          void Promise.resolve(result)
            .then(async (rawOutcome) => {
              if (!rawOutcome || typeof rawOutcome !== 'object') return;
              const outcome = rawOutcome as FlushCloudSyncMessageResponse;
              const bridge = cloudSyncRuntime.storeBridge;
              if (!bridge || !isSameBoundUser(bridge.getState().boundUserId, requestBoundUserId)) {
                return;
              }
              if (outcome.status === 401) {
                notifySessionExpired(
                  getLocale() === 'en-US'
                    ? 'Your session has expired. Please sign in again.'
                    : '登录已过期，请重新登录',
                );
                return;
              }
              if (outcome.status === 409) {
                await handleKeepaliveVersionConflict(
                  requestBoundUserId,
                  setPendingInitialHydrationState,
                );
                return;
              }
              if (
                outcome.ok === true &&
                typeof outcome.version === 'number' &&
                Number.isFinite(outcome.version)
              ) {
                applyKeepaliveSyncSuccess(
                  requestBoundUserId,
                  targetSeq,
                  config,
                  outcome.version,
                  typeof outcome.updatedAt === 'string' ? outcome.updatedAt : undefined,
                );
              }
            })
            .catch(() => {
              // Keep webdesk_cloud_dirty = '1' in localStorage so next boot recovers unsynced changes
            });
          return;
        } catch {
          // Fall back to direct syncNow if messaging fails
        }
      }
    }
    void state.syncNow();
    return;
  }

  cloudSyncRuntime.lastKeepaliveFlushSeq = targetSeq;
  cloudSyncRuntime.lastKeepaliveFlushAt = now;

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
      const bridge = cloudSyncRuntime.storeBridge;
      if (!bridge || !isSameBoundUser(bridge.getState().boundUserId, requestBoundUserId)) {
        return;
      }
      if (res.status === 401) {
        notifySessionExpired(
          getLocale() === 'en-US'
            ? 'Your session has expired. Please sign in again.'
            : '登录已过期，请重新登录',
        );
        return;
      }
      if (res.status === 409) {
        await handleKeepaliveVersionConflict(requestBoundUserId, setPendingInitialHydrationState);
        return;
      }
      if (!res.ok) return;

      const payload: unknown = await res.json();
      if (isApiSuccessEnvelope<SaveConfigResponse>(payload) && payload.data) {
        applyKeepaliveSyncSuccess(
          requestBoundUserId,
          targetSeq,
          config,
          payload.data.version,
          payload.data.updatedAt,
        );
      }
    })
    .catch(() => {
      // Keep webdesk_cloud_dirty = '1' in localStorage so next boot recovers unsynced changes
    });
}
