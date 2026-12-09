import type { DesktopConfig } from '../../../types/index.ts';
import {
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  readAccountScopedConfigMeta,
  type StorageLike,
} from '../../../utils/accountStorage.ts';
import { mergeWithDefaults } from '../configSanitizer.ts';
import {
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  markSequenceSyncedToCurrent,
} from './localPersistence.ts';
import { cloudSyncRuntime } from './runtimeState.ts';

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
    if (!cloudSyncRuntime.hasPendingLocalPersist) {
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
