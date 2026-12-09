import { isApiSuccessEnvelope } from '@webdesk/shared';
import { buildApiUrl, notifySessionExpired } from '../../../api/client.ts';
import { configApi } from '../../../api/endpoints.ts';
import type { SaveConfigRequest, SaveConfigResponse } from '../../../types/index.ts';
import { saveAccountScopedConfigMeta } from '../../../utils/accountStorage.ts';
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
} from './runtimeState.ts';

export type PendingHydrationSetter = (
  pending: boolean,
  options?: {
    status?: SyncStatus;
    error?: string | null;
    scheduleRetry?: boolean;
  },
) => void;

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
  const targetSeq = cloudSyncRuntime.mutationSeq;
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
        notifySessionExpired('登录已过期，请重新登录');
        return;
      }
      if (res.status === 409) {
        bridge.setState({
          cloudSyncEnabled: false,
          syncStatus: 'error',
          syncError: '检测到多端配置版本冲突，请选择合并策略',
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
          });
        } catch {
          const currentBridge = cloudSyncRuntime.storeBridge;
          if (
            currentBridge &&
            isSameBoundUser(currentBridge.getState().boundUserId, requestBoundUserId)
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
      const latestBridge = cloudSyncRuntime.storeBridge;
      if (
        !latestBridge ||
        !isSameBoundUser(latestBridge.getState().boundUserId, requestBoundUserId)
      ) {
        return;
      }
      if (isApiSuccessEnvelope<SaveConfigResponse>(payload) && payload.data) {
        resetReconnectBackoff();
        cloudSyncRuntime.syncedSeq = Math.max(cloudSyncRuntime.syncedSeq, targetSeq);
        const caughtUp = cloudSyncRuntime.syncedSeq >= cloudSyncRuntime.mutationSeq;
        if (caughtUp) {
          saveAccountScopedConfigMeta(
            { configVersion: payload.data.version, lastSyncedAt: payload.data.updatedAt },
            requestBoundUserId,
          );
          clearGuestDirtyFlag();
          clearCloudDirtyFlag(requestBoundUserId);
          latestBridge.setState({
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
          latestBridge.setState({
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
