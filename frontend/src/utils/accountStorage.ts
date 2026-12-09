import { WEB_STORAGE_KEYS, buildAccountScopedStorageKey } from '@webdesk/shared';
import type { DesktopConfig } from '../types/index.ts';

export const GUEST_CONFIG_STORAGE_KEY = WEB_STORAGE_KEYS.GUEST_CONFIG;
export const USER_CONFIG_STORAGE_PREFIX = WEB_STORAGE_KEYS.USER_CONFIG_PREFIX;
export const BOUND_USER_ID_STORAGE_KEY = WEB_STORAGE_KEYS.BOUND_USER_ID;
export const GUEST_DIRTY_STORAGE_KEY = WEB_STORAGE_KEYS.GUEST_DIRTY;
export const CLOUD_DIRTY_STORAGE_KEY = WEB_STORAGE_KEYS.CLOUD_DIRTY;
export const CLOUD_DIRTY_USER_PREFIX = WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX;
export const GUEST_CONFIG_META_STORAGE_KEY = 'webdesk_config_meta_v1';

export interface StoredConfigSyncMeta {
  configVersion: number;
  lastSyncedAt: string | null;
}

export type BoundUserId = string | number;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

export function normalizeBoundUserId(userId: BoundUserId | null | undefined): BoundUserId | null {
  if (typeof userId === 'number') {
    return Number.isFinite(userId) ? userId : null;
  }
  if (typeof userId === 'string') {
    const trimmed = userId.trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

export function getUserConfigStorageKey(userId: BoundUserId): string {
  return buildAccountScopedStorageKey(GUEST_CONFIG_STORAGE_KEY, userId);
}

export function getConfigStorageKeyForUser(boundUserId: BoundUserId | null | undefined): string {
  const normalized = normalizeBoundUserId(boundUserId);
  return buildAccountScopedStorageKey(GUEST_CONFIG_STORAGE_KEY, normalized);
}

export function getConfigMetaStorageKeyForUser(
  boundUserId: BoundUserId | null | undefined,
): string {
  const normalized = normalizeBoundUserId(boundUserId);
  return buildAccountScopedStorageKey(GUEST_CONFIG_META_STORAGE_KEY, normalized);
}

export function getUserCloudDirtyStorageKey(userId: BoundUserId): string {
  return buildAccountScopedStorageKey(CLOUD_DIRTY_STORAGE_KEY, userId);
}

/**
 * Remove account-scoped desktop config, sync metadata, and cloud dirty flag for a specific user.
 * Never removes guest storage keys (`boundUserId === null`).
 */
export function clearAccountScopedDesktopData(
  userId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  const normalized = normalizeBoundUserId(userId);
  if (normalized === null || !storage) return;
  try {
    storage.removeItem(getUserConfigStorageKey(normalized));
    storage.removeItem(getConfigMetaStorageKeyForUser(normalized));
    storage.removeItem(getUserCloudDirtyStorageKey(normalized));
  } catch {
    // ignore storage errors
  }
}

/**
 * Purge all local desktop caches belonging to a specific account (used in extension
 * `session` privacy mode on logout and on self-service account deletion).
 */
export function clearAllAccountScopedData(
  userId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  clearAccountScopedDesktopData(userId, storage);
}

export function readPersistedBoundUserId(
  storage: StorageLike | null = getDefaultStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BOUND_USER_ID_STORAGE_KEY);
    return raw?.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function writePersistedBoundUserId(
  userId: BoundUserId | null,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  const normalized = normalizeBoundUserId(userId);
  try {
    if (normalized === null) {
      storage.removeItem(BOUND_USER_ID_STORAGE_KEY);
    } else {
      storage.setItem(BOUND_USER_ID_STORAGE_KEY, String(normalized));
    }
  } catch {
    // ignore storage errors
  }
}

export function saveAccountScopedConfig(
  config: DesktopConfig,
  boundUserId: BoundUserId | null,
  options: {
    markGuestDirty?: boolean;
    storage?: StorageLike | null;
    onError?: (err: unknown) => void;
    serializedConfig?: string;
  } = {},
): string | null {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  if (!storage) return null;

  const normalizedUser = normalizeBoundUserId(boundUserId);
  const targetKey =
    normalizedUser !== null ? getUserConfigStorageKey(normalizedUser) : GUEST_CONFIG_STORAGE_KEY;
  const serialized = options.serializedConfig ?? JSON.stringify(config);

  try {
    storage.setItem(targetKey, serialized);
    // Strictly isolate guest dirty flag: NEVER touch webdesk_guest_dirty or webdesk_guest_config_v1 when boundUserId !== null
    if (normalizedUser === null && options.markGuestDirty) {
      storage.setItem(GUEST_DIRTY_STORAGE_KEY, '1');
    }
    return serialized;
  } catch (err) {
    options.onError?.(err);
    return null;
  }
}

export function saveAccountScopedConfigMeta(
  meta: StoredConfigSyncMeta,
  boundUserId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  const targetKey = getConfigMetaStorageKeyForUser(boundUserId);
  const safeVersion =
    typeof meta.configVersion === 'number' && Number.isFinite(meta.configVersion)
      ? Math.max(0, Math.round(meta.configVersion))
      : 0;
  const safeSyncedAt =
    typeof meta.lastSyncedAt === 'string' && meta.lastSyncedAt.trim()
      ? meta.lastSyncedAt.trim()
      : null;
  try {
    storage.setItem(
      targetKey,
      JSON.stringify({
        configVersion: safeVersion,
        lastSyncedAt: safeSyncedAt,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

export function readAccountScopedConfigMeta(
  boundUserId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): StoredConfigSyncMeta | null {
  if (!storage) return null;
  const targetKey = getConfigMetaStorageKeyForUser(boundUserId);
  try {
    const raw = storage.getItem(targetKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredConfigSyncMeta>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const configVersion =
      typeof parsed.configVersion === 'number' && Number.isFinite(parsed.configVersion)
        ? Math.max(0, Math.round(parsed.configVersion))
        : 0;
    const lastSyncedAt =
      typeof parsed.lastSyncedAt === 'string' && parsed.lastSyncedAt.trim()
        ? parsed.lastSyncedAt.trim()
        : null;
    return { configVersion, lastSyncedAt };
  } catch {
    return null;
  }
}

export function readAccountScopedRawConfig(
  boundUserId: BoundUserId | null,
  storage: StorageLike | null = getDefaultStorage(),
): Partial<DesktopConfig> | null {
  if (!storage) return null;
  const targetKey = getConfigStorageKeyForUser(boundUserId);
  try {
    const raw = storage.getItem(targetKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Partial<DesktopConfig>;
  } catch {
    return null;
  }
}

export function readGuestDirtyFlag(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(GUEST_DIRTY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function removeGuestDirtyFlag(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(GUEST_DIRTY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function readCloudDirtyFlag(
  boundUserId?: BoundUserId | null,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  const normalized = normalizeBoundUserId(boundUserId);
  try {
    if (normalized !== null) {
      return storage.getItem(getUserCloudDirtyStorageKey(normalized)) === '1';
    }
    return storage.getItem(CLOUD_DIRTY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCloudDirtyFlag(
  boundUserId?: BoundUserId | null,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  const normalized = normalizeBoundUserId(boundUserId);
  try {
    if (normalized !== null) {
      storage.setItem(getUserCloudDirtyStorageKey(normalized), '1');
    } else {
      storage.setItem(CLOUD_DIRTY_STORAGE_KEY, '1');
    }
  } catch {
    // ignore
  }
}

export function removeCloudDirtyFlag(
  boundUserId?: BoundUserId | null,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  const normalized = normalizeBoundUserId(boundUserId);
  try {
    if (normalized !== null) {
      storage.removeItem(getUserCloudDirtyStorageKey(normalized));
    }
    storage.removeItem(CLOUD_DIRTY_STORAGE_KEY);
  } catch {
    // ignore
  }
}
