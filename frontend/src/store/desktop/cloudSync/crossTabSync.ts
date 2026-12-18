import { bumpApiSessionEpoch } from '../../../api/client.ts';
import type { DesktopConfig } from '../../../types/index.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  type BoundUserId,
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  normalizeBoundUserId,
  readAccountScopedConfigMeta,
  type StorageLike,
} from '../../../utils/accountStorage.ts';
import { mergeWithDefaults } from '../configSanitizer.ts';
import {
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  flushLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  markSequenceSyncedToCurrent,
  saveLocalConfig,
  scheduleLocalPersistence,
  setCloudDirtyFlag,
} from './localPersistence.ts';
import {
  CLOUD_SYNC_DEBOUNCE_MS,
  type CloudSyncStoreBridge,
  type CloudSyncStoreSlice,
  cloudSyncRuntime,
  isBrowserOffline,
  isSameBoundUser,
  isWebCookieOrSessionAuthenticated,
} from './runtimeState.ts';

export const AUTH_SYNC_BROADCAST_CHANNEL = 'webdesk_auth_sync_v1';

export interface CrossTabStorageEventLike {
  key: string | null;
  newValue: string | null;
  storageArea?: StorageLike | null;
}

interface AuthBroadcastPayload {
  type: 'bound-user-change';
  boundUserId: BoundUserId | null;
}

interface SessionRefreshedBroadcastPayload {
  type: 'session-refreshed';
  userId: string;
  iat: number | null;
  exp: number;
}

type AuthChannelMessage = AuthBroadcastPayload | SessionRefreshedBroadcastPayload;

type MergeDesktopConfigsCoreFn =
  typeof import('../../../utils/configMergeCore.ts').mergeDesktopConfigsCore;

let cachedMergeDesktopConfigsCore: MergeDesktopConfigsCoreFn | null = null;
let pendingMergeCoreLoad: Promise<MergeDesktopConfigsCoreFn> | null = null;
let crossTabMergeSeq = 0;

function loadMergeDesktopConfigsCore(): Promise<MergeDesktopConfigsCoreFn> {
  if (cachedMergeDesktopConfigsCore) {
    return Promise.resolve(cachedMergeDesktopConfigsCore);
  }
  if (!pendingMergeCoreLoad) {
    pendingMergeCoreLoad = import('../../../utils/configMergeCore.ts')
      .then((mod) => {
        cachedMergeDesktopConfigsCore = mod.mergeDesktopConfigsCore;
        return mod.mergeDesktopConfigsCore;
      })
      .finally(() => {
        pendingMergeCoreLoad = null;
      });
  }
  return pendingMergeCoreLoad;
}

function applyMergedCrossTabDraft(params: {
  mergeFn: MergeDesktopConfigsCoreFn;
  storeBridge: CloudSyncStoreBridge;
  state: CloudSyncStoreSlice;
  expectedConfigKey: string;
  incomingRawValue: string;
  sanitizedIncoming: DesktopConfig;
  localDraft: DesktopConfig;
  baseConfig: DesktopConfig | null;
  nextVersion: number;
  nextSyncedAt: string | null;
}): void {
  const {
    mergeFn,
    storeBridge,
    state,
    expectedConfigKey,
    incomingRawValue,
    sanitizedIncoming,
    localDraft,
    baseConfig,
    nextVersion,
    nextSyncedAt,
  } = params;

  const { merged, preservedLocalDraft } = mergeFn({
    local: localDraft,
    remote: sanitizedIncoming,
    base: baseConfig,
    skipUnmodifiedDefaultDock: false,
  });

  cancelPendingLocalPersistence();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();

  if (preservedLocalDraft) {
    const markGuestDirty = state.boundUserId === null && !state.cloudSyncEnabled;
    saveLocalConfig(merged, state.boundUserId, markGuestDirty);
    bumpMutationSequence();
    if (state.boundUserId !== null) {
      setCloudDirtyFlag(state.boundUserId);
    }

    if (state.applyCrossTabConfig) {
      state.applyCrossTabConfig(merged, {
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
        preserveDirty: true,
      });
    } else {
      storeBridge.setState({
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
        isDirty: true,
      });
    }

    if (state.cloudSyncEnabled && !isBrowserOffline()) {
      cloudSyncRuntime.syncDebounceTimer = setTimeout(() => {
        cloudSyncRuntime.syncDebounceTimer = null;
        void cloudSyncRuntime.storeBridge?.getState().syncNow();
      }, CLOUD_SYNC_DEBOUNCE_MS);
    }
    return;
  }

  // No unique local draft changes to rescue: adopt incoming cleanly without writeback
  cloudSyncRuntime.lastWrittenSerializedByKey.set(expectedConfigKey, incomingRawValue);
  markSequenceSyncedToCurrent();
  if (state.applyCrossTabConfig) {
    state.applyCrossTabConfig(sanitizedIncoming, {
      configVersion: nextVersion,
      lastSyncedAt: nextSyncedAt,
    });
  } else {
    storeBridge.setState({
      configVersion: nextVersion,
      lastSyncedAt: nextSyncedAt,
    });
  }
}

/**
 * Broadcast an account change (`userId` or `null` on logout) to sibling browser tabs via BroadcastChannel
 * as a fast companion to the `webdesk_bound_user_id` localStorage `storage` event.
 */
export function broadcastAuthAccountChange(boundUserId: BoundUserId | null): void {
  const normalized = normalizeBoundUserId(boundUserId);
  const payload: AuthBroadcastPayload = {
    type: 'bound-user-change',
    boundUserId: normalized,
  };
  try {
    if (cloudSyncRuntime.authBroadcastChannel) {
      cloudSyncRuntime.authBroadcastChannel.postMessage(payload);
      return;
    }
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(AUTH_SYNC_BROADCAST_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore environments without BroadcastChannel or closed channel errors
  }
}

/**
 * Broadcast a silent sliding-session refresh (`iat`/`exp`) to sibling same-origin Web tabs so
 * they update their local expiry tracking without issuing duplicate `POST /auth/refresh` requests
 * and drop any stale in-memory Bearer token in favor of the newly refreshed HttpOnly cookie.
 */
export function broadcastSessionRefreshed(userId: string, iat: number | null, exp: number): void {
  if (!userId || !Number.isFinite(exp)) return;
  const payload: SessionRefreshedBroadcastPayload = {
    type: 'session-refreshed',
    userId: String(userId),
    iat: typeof iat === 'number' && Number.isFinite(iat) ? iat : null,
    exp,
  };
  try {
    if (cloudSyncRuntime.authBroadcastChannel) {
      cloudSyncRuntime.authBroadcastChannel.postMessage(payload);
      return;
    }
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(AUTH_SYNC_BROADCAST_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore environments without BroadcastChannel or closed channel errors
  }
}

export function handleCrossTabBoundUserChange(nextBoundUserId: BoundUserId | null): boolean {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return false;

  const state = storeBridge.getState();
  const prevBoundUserId = state.boundUserId;
  const normalizedNext = normalizeBoundUserId(nextBoundUserId);

  if (isSameBoundUser(prevBoundUserId, normalizedNext)) {
    // Even if boundUserId already reads null, ensure an authenticated/cloud-syncing tab still logs out
    if (
      normalizedNext !== null ||
      (!state.cloudSyncEnabled && !isWebCookieOrSessionAuthenticated())
    ) {
      return false;
    }
  }

  // Immediately invalidate in-flight API requests and freeze all pending cloud sync timers
  // so Account A's in-memory desktop can NEVER overwrite Account B's cloud config via Account B's cookie.
  crossTabMergeSeq += 1;
  bumpApiSessionEpoch();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();

  if (normalizedNext === null) {
    cancelPendingLocalPersistence();
    markSequenceSyncedToCurrent();
    storeBridge.setState({
      cloudSyncEnabled: false,
      syncStatus: 'idle',
      syncError: null,
    });

    if (cloudSyncRuntime.crossTabBoundUserChangeHandler) {
      cloudSyncRuntime.crossTabBoundUserChangeHandler(null, prevBoundUserId);
    } else if (state.resetAfterLogout) {
      state.resetAfterLogout();
    } else {
      storeBridge.setState({
        boundUserId: null,
        cloudSyncEnabled: false,
        syncStatus: 'idle',
        syncError: null,
      });
    }
    return true;
  }

  // Another tab logged in or switched to a different account:
  // Safely flush any pending keystrokes to the outgoing scope before freezing cloudSyncEnabled: false.
  if (prevBoundUserId !== null && cloudSyncRuntime.hasPendingLocalPersist && !state.isPreviewMode) {
    flushLocalPersistence();
  }
  storeBridge.setState({
    cloudSyncEnabled: false,
    syncStatus: 'idle',
    syncError: null,
  });

  if (cloudSyncRuntime.crossTabBoundUserChangeHandler) {
    cloudSyncRuntime.crossTabBoundUserChangeHandler(normalizedNext, prevBoundUserId);
  }
  return true;
}

export function bindAuthBroadcastChannel(): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  if (cloudSyncRuntime.authBroadcastChannel) return;
  try {
    const channel = new BroadcastChannel(AUTH_SYNC_BROADCAST_CHANNEL);
    // In Node.js test environments, unref the channel so it never keeps worker event loops alive
    const maybeNodeChannel = channel as unknown as { unref?: () => void };
    if (typeof maybeNodeChannel.unref === 'function') {
      maybeNodeChannel.unref();
    }
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const payload = event.data as Partial<AuthChannelMessage> | null;
      if (!payload || typeof payload !== 'object') {
        return;
      }
      if (payload.type === 'bound-user-change') {
        handleCrossTabBoundUserChange(normalizeBoundUserId(payload.boundUserId ?? null));
        return;
      }
      if (
        payload.type === 'session-refreshed' &&
        typeof payload.userId === 'string' &&
        payload.userId.trim() &&
        typeof payload.exp === 'number' &&
        Number.isFinite(payload.exp)
      ) {
        const iat =
          typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : null;
        cloudSyncRuntime.crossTabSessionRefreshedHandler?.({
          userId: payload.userId.trim(),
          iat,
          exp: payload.exp,
        });
      }
    };
    cloudSyncRuntime.authBroadcastChannel = channel;
  } catch {
    // Ignore restricted environments where BroadcastChannel throws
  }
}

export function unbindAuthBroadcastChannel(): void {
  if (cloudSyncRuntime.authBroadcastChannel) {
    try {
      cloudSyncRuntime.authBroadcastChannel.close();
    } catch {
      // ignore
    }
    cloudSyncRuntime.authBroadcastChannel = null;
  }
}

/**
 * Synchronize in-memory desktop state when another same-origin browser tab updates
 * the active account (`webdesk_bound_user_id`), its `localStorage` config, or `configVersion` sync metadata.
 * Strictly suppresses re-persisting to `localStorage` and never schedules `PUT /config` loops
 * unless rescuing genuine unsaved local draft changes.
 */
export function handleCrossTabStorageEvent(event: CrossTabStorageEventLike): boolean {
  const { storeBridge, lastWrittenSerializedByKey } = cloudSyncRuntime;
  if (!storeBridge || !event?.key) return false;
  if (
    event.storageArea &&
    typeof window !== 'undefined' &&
    window.localStorage &&
    event.storageArea !== window.localStorage
  ) {
    return false;
  }

  if (event.key === BOUND_USER_ID_STORAGE_KEY) {
    const nextBoundUserId = normalizeBoundUserId(event.newValue);
    return handleCrossTabBoundUserChange(nextBoundUserId);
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

    const hadPendingLocalPersist = cloudSyncRuntime.hasPendingLocalPersist;

    // Loopback guard 2: if this tab has no pending timer and its current serialized snapshot is identical
    if (!hadPendingLocalPersist) {
      try {
        if (JSON.stringify(state.getDesktopConfig()) === event.newValue) {
          lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
          return false;
        }
      } catch {
        // Proceed with sanitization if stringify fails
      }
    }

    const sanitized = mergeWithDefaults(parsed as Partial<DesktopConfig>);
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    const nextVersion =
      storedMeta && storedMeta.configVersion > 0
        ? Math.max(state.configVersion, storedMeta.configVersion)
        : state.configVersion;
    const nextSyncedAt = storedMeta?.lastSyncedAt ?? state.lastSyncedAt;

    // When this tab has pending debounced local edits, perform a lossless draft merge
    // instead of unconditionally discarding the user's unsaved keystrokes/items.
    if (hadPendingLocalPersist) {
      const incomingRawValue = event.newValue;
      const localDraft = state.getDesktopConfig();
      const baseSerialized = lastWrittenSerializedByKey.get(expectedConfigKey);

      // Fast path: pending persist timer fired without any actual diff against lastWritten baseline.
      // Adopt incoming synchronously without lazily downloading the merge engine chunk.
      let matchesBaseline = false;
      if (baseSerialized) {
        try {
          matchesBaseline = JSON.stringify(localDraft) === baseSerialized;
        } catch {
          matchesBaseline = false;
        }
      }

      if (!matchesBaseline) {
        let baseConfig: DesktopConfig | null = null;
        if (baseSerialized) {
          try {
            const parsedBase: unknown = JSON.parse(baseSerialized);
            if (parsedBase && typeof parsedBase === 'object' && !Array.isArray(parsedBase)) {
              baseConfig = mergeWithDefaults(parsedBase as Partial<DesktopConfig>);
            }
          } catch {
            baseConfig = null;
          }
        }

        const mergeToken = ++crossTabMergeSeq;

        if (cachedMergeDesktopConfigsCore) {
          applyMergedCrossTabDraft({
            mergeFn: cachedMergeDesktopConfigsCore,
            storeBridge,
            state,
            expectedConfigKey,
            incomingRawValue,
            sanitizedIncoming: sanitized,
            localDraft,
            baseConfig,
            nextVersion,
            nextSyncedAt,
          });
          return true;
        }

        // Cancel local/cloud timers immediately so stale timers cannot overwrite Tab B
        // while `configMergeCore.ts` is being dynamically imported on demand.
        cancelPendingLocalPersistence();
        cancelCloudSyncDebounce();
        cancelCloudSyncReconnect();
        const capturedBoundUserId = state.boundUserId;

        void loadMergeDesktopConfigsCore()
          .then((mergeFn) => {
            if (mergeToken !== crossTabMergeSeq) return;
            const latestBridge = cloudSyncRuntime.storeBridge;
            if (!latestBridge) return;
            const latestState = latestBridge.getState();
            if (
              latestState.isPreviewMode ||
              !isSameBoundUser(latestState.boundUserId, capturedBoundUserId)
            ) {
              return;
            }
            applyMergedCrossTabDraft({
              mergeFn,
              storeBridge: latestBridge,
              state: latestState,
              expectedConfigKey,
              incomingRawValue,
              sanitizedIncoming: sanitized,
              localDraft: latestState.getDesktopConfig(),
              baseConfig,
              nextVersion,
              nextSyncedAt,
            });
          })
          .catch(() => {
            if (mergeToken !== crossTabMergeSeq) return;
            const latestBridge = cloudSyncRuntime.storeBridge;
            if (!latestBridge) return;
            const latestState = latestBridge.getState();
            if (
              !latestState.isPreviewMode &&
              isSameBoundUser(latestState.boundUserId, capturedBoundUserId)
            ) {
              scheduleLocalPersistence();
            }
          });
        return true;
      }
    }

    // Confirmed genuine external write from another browser tab (no local pending draft):
    // Record incoming serialized string, cancel any stale pending local/cloud timers on this tab
    // so this tab will NOT silently overwrite the other tab's newer edits 250ms/800ms later.
    crossTabMergeSeq += 1;
    lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
    cancelPendingLocalPersistence();
    cancelCloudSyncDebounce();
    cancelCloudSyncReconnect();
    markSequenceSyncedToCurrent();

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
    if (
      typeof event.newValue !== 'string' ||
      !event.newValue.trim() ||
      cloudSyncRuntime.hasPendingLocalPersist
    ) {
      return false;
    }
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    if (!storedMeta || storedMeta.configVersion < state.configVersion) {
      return false;
    }
    const stillDirty =
      state.boundUserId !== null ? isCloudConfigDirty(state.boundUserId) : isGuestConfigDirty();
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
