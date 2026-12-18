import { ApiError } from '../../../api/client.ts';
import type { DesktopConfig } from '../../../types/index.ts';
import type { BoundUserId } from '../../../utils/accountStorage.ts';
import { getAuthToken, isChromeExtension } from '../../../utils/extensionBridge.ts';

export const LOCAL_PERSIST_DEBOUNCE_MS = 250;
export const CLOUD_SYNC_DEBOUNCE_MS = 800;
export const RECONNECT_BASE_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 30_000;
export const MAX_RECONNECT_ATTEMPTS = 6;
export const PASSIVE_VERSION_PROBE_THROTTLE_MS = 30_000;
export const DAILY_AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const AUTO_BACKUP_TIMESTAMP_PREFIX = 'webdesk_last_auto_backup_at:';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export type ConfigMergeReason = 'guest_login' | 'version_conflict';

export interface ConfigConflictPayload {
  remoteConfig: DesktopConfig;
  remoteVersion: number;
  remoteUpdatedAt: string;
  reason?: ConfigMergeReason;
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
  preserveDirty?: boolean;
}

export interface ApplyRemoteConfigOptions {
  preserveDirty?: boolean;
}

export type CrossTabBoundUserChangeHandler = (
  nextBoundUserId: BoundUserId | null,
  prevBoundUserId: BoundUserId | null,
) => void;

export interface CrossTabSessionRefreshedPayload {
  userId: string;
  iat: number | null;
  exp: number;
}

export type CrossTabSessionRefreshedHandler = (payload: CrossTabSessionRefreshedPayload) => void;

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
  applyRemoteConfig: (
    config: DesktopConfig,
    version?: number,
    updatedAt?: string,
    options?: ApplyRemoteConfigOptions,
  ) => void;
  applyCrossTabConfig?: (config: DesktopConfig, meta?: CrossTabHydrationMeta) => void;
  resetAfterLogout?: (options?: {
    preserveCloudDirty?: boolean;
    purgeAccountData?: boolean;
  }) => void;
  syncNow: () => Promise<void>;
}

export interface CloudSyncStoreBridge {
  getState: () => CloudSyncStoreSlice;
  setState: (patch: Partial<CloudSyncStoreSlice>) => void;
}

export const cloudSyncRuntime = {
  configConflictHandler: null as ConfigConflictHandler | null,
  crossTabBoundUserChangeHandler: null as CrossTabBoundUserChangeHandler | null,
  crossTabSessionRefreshedHandler: null as CrossTabSessionRefreshedHandler | null,
  authStatusGetter: (() => false) as () => boolean,
  initialHydrationHandler: null as InitialHydrationRecoveryHandler | null,
  syncNotifier: null as CloudSyncNotifier | null,
  storeBridge: null as CloudSyncStoreBridge | null,

  syncDebounceTimer: null as ReturnType<typeof setTimeout> | null,
  localPersistTimer: null as ReturnType<typeof setTimeout> | null,
  reconnectTimer: null as ReturnType<typeof setTimeout> | null,
  authBroadcastChannel: null as BroadcastChannel | null,

  reconnectBaseDelayMs: RECONNECT_BASE_DELAY_MS,
  reconnectMaxDelayMs: RECONNECT_MAX_DELAY_MS,
  reconnectAttempt: 0,

  pendingInitialHydration: false,
  inFlightInitialHydration: null as Promise<InitialHydrationResult> | null,

  hasPendingLocalPersist: false,
  mutationSeq: 0,
  syncedSeq: 0,
  inFlightSyncPromise: null as Promise<void> | null,
  lastKeepaliveFlushSeq: -1,
  lastKeepaliveFlushAt: 0,
  lastQuotaToastAt: 0,
  lastVersionProbeAt: 0,
  inFlightVersionProbe: null as Promise<void> | null,
  inFlightAutoBackup: false,
  lastWrittenSerializedByKey: new Map<string, string>(),
  lastSyncedSnapshotByUser: new Map<string, DesktopConfig>(),
};

function snapshotScopeKey(boundUserId: BoundUserId | null | undefined): string {
  return boundUserId === null || boundUserId === undefined ? '__guest__' : String(boundUserId);
}

function cloneSnapshotConfig(config: DesktopConfig): DesktopConfig {
  if (typeof structuredClone === 'function') {
    return structuredClone(config);
  }
  return JSON.parse(JSON.stringify(config)) as DesktopConfig;
}

export function setLastSyncedSnapshot(
  boundUserId: BoundUserId | null | undefined,
  config: DesktopConfig,
): void {
  cloudSyncRuntime.lastSyncedSnapshotByUser.set(
    snapshotScopeKey(boundUserId),
    cloneSnapshotConfig(config),
  );
}

export function getLastSyncedSnapshot(
  boundUserId: BoundUserId | null | undefined,
): DesktopConfig | null {
  return cloudSyncRuntime.lastSyncedSnapshotByUser.get(snapshotScopeKey(boundUserId)) ?? null;
}

export function clearLastSyncedSnapshot(boundUserId?: BoundUserId | null): void {
  if (boundUserId === undefined) {
    cloudSyncRuntime.lastSyncedSnapshotByUser.clear();
    return;
  }
  cloudSyncRuntime.lastSyncedSnapshotByUser.delete(snapshotScopeKey(boundUserId));
}

export function registerConfigConflictHandler(handler: ConfigConflictHandler | null): void {
  cloudSyncRuntime.configConflictHandler = handler;
}

export function registerCrossTabBoundUserChangeHandler(
  handler: CrossTabBoundUserChangeHandler | null,
): void {
  cloudSyncRuntime.crossTabBoundUserChangeHandler = handler;
}

export function registerCrossTabSessionRefreshedHandler(
  handler: CrossTabSessionRefreshedHandler | null,
): void {
  cloudSyncRuntime.crossTabSessionRefreshedHandler = handler;
}

export function registerAuthStatusGetter(getter: (() => boolean) | null): void {
  cloudSyncRuntime.authStatusGetter = getter ?? (() => false);
}

export function registerInitialHydrationHandler(
  handler: InitialHydrationRecoveryHandler | null,
): void {
  cloudSyncRuntime.initialHydrationHandler = handler;
}

export function registerCloudSyncNotifier(notifier: CloudSyncNotifier | null): void {
  cloudSyncRuntime.syncNotifier = notifier;
}

export function getConfigConflictHandler(): ConfigConflictHandler | null {
  return cloudSyncRuntime.configConflictHandler;
}

export function isWebCookieOrSessionAuthenticated(): boolean {
  return cloudSyncRuntime.authStatusGetter();
}

export function hasActiveAuthSession(): boolean {
  return Boolean(getAuthToken() || (!isChromeExtension() && cloudSyncRuntime.authStatusGetter()));
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function isTransientSyncError(err: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (err instanceof ApiError) {
    return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
  }
  return err instanceof TypeError;
}

export function isSameBoundUser(a: BoundUserId | null, b: BoundUserId | null): boolean {
  if (a === null || b === null) return a === b;
  return String(a) === String(b);
}
