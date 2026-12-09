import { ApiError } from '../../../api/client.ts';
import type { DesktopConfig } from '../../../types/index.ts';
import type { BoundUserId } from '../../../utils/accountStorage.ts';
import { getAuthToken, isChromeExtension } from '../../../utils/extensionBridge.ts';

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
  preserveDirty?: boolean;
}

export interface ApplyRemoteConfigOptions {
  preserveDirty?: boolean;
}

export type CrossTabBoundUserChangeHandler = (
  nextBoundUserId: BoundUserId | null,
  prevBoundUserId: BoundUserId | null,
) => void;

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
  lastWrittenSerializedByKey: new Map<string, string>(),
};

export function registerConfigConflictHandler(handler: ConfigConflictHandler | null): void {
  cloudSyncRuntime.configConflictHandler = handler;
}

export function registerCrossTabBoundUserChangeHandler(
  handler: CrossTabBoundUserChangeHandler | null,
): void {
  cloudSyncRuntime.crossTabBoundUserChangeHandler = handler;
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
