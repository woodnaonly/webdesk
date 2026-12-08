import { WEB_STORAGE_KEYS, buildAccountScopedStorageKey } from '@webdesk/shared';
import type { AiMessage, DesktopConfig, LocalAiConfig } from '../types/index.ts';
import { toast } from './toastBus.ts';

export const GUEST_CONFIG_STORAGE_KEY = WEB_STORAGE_KEYS.GUEST_CONFIG;
export const USER_CONFIG_STORAGE_PREFIX = WEB_STORAGE_KEYS.USER_CONFIG_PREFIX;
export const BOUND_USER_ID_STORAGE_KEY = WEB_STORAGE_KEYS.BOUND_USER_ID;
export const GUEST_DIRTY_STORAGE_KEY = WEB_STORAGE_KEYS.GUEST_DIRTY;
export const CLOUD_DIRTY_STORAGE_KEY = WEB_STORAGE_KEYS.CLOUD_DIRTY;
export const CLOUD_DIRTY_USER_PREFIX = WEB_STORAGE_KEYS.CLOUD_DIRTY_USER_PREFIX;

export const GUEST_AI_CONFIG_STORAGE_KEY = WEB_STORAGE_KEYS.AI_CONFIG;
export const USER_AI_CONFIG_STORAGE_PREFIX = WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX;
export const GUEST_AI_SESSIONS_STORAGE_KEY = WEB_STORAGE_KEYS.AI_SESSIONS;
export const USER_AI_SESSIONS_STORAGE_PREFIX = WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX;
export const GUEST_CONFIG_META_STORAGE_KEY = 'webdesk_config_meta_v1';

export interface StoredConfigSyncMeta {
  configVersion: number;
  lastSyncedAt: string | null;
}

const AI_SESSION_ONLY_KEY_SUFFIX = ':session_api_key';
const inMemorySessionAiKeys = new Map<string, string>();
let lastAiQuotaNotifyAt = 0;

function isStorageQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { name?: string; code?: number };
  return (
    record.name === 'QuotaExceededError' ||
    record.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    record.code === 22 ||
    record.code === 1014
  );
}

export interface SaveAiSessionsOptions {
  onQuotaTrimmed?: (keptCount: number, droppedCount: number) => void;
  onError?: (err: unknown) => void;
}

export interface SaveAiSessionsResult {
  savedCount: number;
  trimmed: boolean;
}

export type BoundUserId = string | number;

export interface StoredAiChatSession {
  id: string;
  title: string;
  messages: AiMessage[];
  updatedAt: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function getDefaultSessionStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  return window.sessionStorage;
}

export function normalizeBoundUserId(
  userId: BoundUserId | null | undefined,
): BoundUserId | null {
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

export function getUserAiConfigStorageKey(userId: BoundUserId): string {
  return buildAccountScopedStorageKey(GUEST_AI_CONFIG_STORAGE_KEY, userId);
}

export function getAiConfigStorageKeyForUser(boundUserId: BoundUserId | null | undefined): string {
  const normalized = normalizeBoundUserId(boundUserId);
  return buildAccountScopedStorageKey(GUEST_AI_CONFIG_STORAGE_KEY, normalized);
}

export function getAiSessionApiKeyStorageKeyForUser(
  boundUserId: BoundUserId | null | undefined,
): string {
  return `${getAiConfigStorageKeyForUser(boundUserId)}${AI_SESSION_ONLY_KEY_SUFFIX}`;
}

export function getUserAiSessionsStorageKey(userId: BoundUserId): string {
  return buildAccountScopedStorageKey(GUEST_AI_SESSIONS_STORAGE_KEY, userId);
}

export function getAiSessionsStorageKeyForUser(
  boundUserId: BoundUserId | null | undefined,
): string {
  const normalized = normalizeBoundUserId(boundUserId);
  return buildAccountScopedStorageKey(GUEST_AI_SESSIONS_STORAGE_KEY, normalized);
}

export function sanitizeStoredAiConfig(raw: unknown, defaults: LocalAiConfig): LocalAiConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...defaults };
  }
  const record = raw as Record<string, unknown>;
  const baseUrl =
    typeof record.baseUrl === 'string' && record.baseUrl.trim()
      ? record.baseUrl.trim()
      : defaults.baseUrl;
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey : defaults.apiKey;
  const model =
    typeof record.model === 'string' && record.model.trim()
      ? record.model.trim()
      : defaults.model;
  const syncEnabled =
    typeof record.syncEnabled === 'boolean' ? record.syncEnabled : defaults.syncEnabled;
  const systemPrompt =
    typeof record.systemPrompt === 'string' ? record.systemPrompt : defaults.systemPrompt;
  const persistKeyLocally =
    typeof record.persistKeyLocally === 'boolean'
      ? record.persistKeyLocally
      : typeof record.apiKey === 'string' &&
          record.apiKey.length > 0 &&
          defaults.persistKeyLocally !== undefined
        ? true
        : defaults.persistKeyLocally;

  return {
    baseUrl,
    apiKey,
    model,
    syncEnabled,
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    ...(persistKeyLocally !== undefined ? { persistKeyLocally } : {}),
  };
}

export function sanitizeStoredAiMessage(raw: unknown): AiMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const role = record.role;
  if (role !== 'system' && role !== 'user' && role !== 'assistant') {
    return null;
  }
  if (typeof record.content !== 'string') {
    return null;
  }
  return {
    role,
    content: record.content,
  };
}

export function sanitizeStoredAiSessions(raw: unknown, maxSessions = 30): StoredAiChatSession[] {
  if (!Array.isArray(raw)) return [];
  const valid: StoredAiChatSession[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id.trim()) continue;
    if (typeof record.title !== 'string') continue;
    if (!Array.isArray(record.messages)) continue;

    const messages: AiMessage[] = [];
    for (const msg of record.messages) {
      const cleanMsg = sanitizeStoredAiMessage(msg);
      if (cleanMsg) {
        messages.push(cleanMsg);
      }
    }

    const updatedAt =
      typeof record.updatedAt === 'string' && record.updatedAt.trim()
        ? record.updatedAt.trim()
        : new Date().toISOString();

    valid.push({
      id: record.id.trim(),
      title: record.title || '新对话',
      messages,
      updatedAt,
    });

    if (valid.length >= maxSessions) {
      break;
    }
  }

  return valid;
}

export function clearAccountScopedSessionAiKey(
  boundUserId: BoundUserId | null | undefined,
  sessionStorage: StorageLike | null = getDefaultSessionStorage(),
): void {
  const sessionKey = getAiSessionApiKeyStorageKeyForUser(boundUserId);
  inMemorySessionAiKeys.delete(sessionKey);
  if (!sessionStorage) return;
  try {
    sessionStorage.removeItem(sessionKey);
  } catch {
    // ignore storage errors
  }
}

export function readAccountScopedAiConfig(
  boundUserId: BoundUserId | null | undefined,
  defaults: LocalAiConfig,
  storage: StorageLike | null = getDefaultStorage(),
  sessionStorage: StorageLike | null = getDefaultSessionStorage(),
): LocalAiConfig {
  const sessionKey = getAiSessionApiKeyStorageKeyForUser(boundUserId);
  const readSessionKey = (): string => {
    if (sessionStorage) {
      try {
        const val = sessionStorage.getItem(sessionKey);
        if (typeof val === 'string' && val.length > 0) {
          return val;
        }
      } catch {
        // fall back to in-memory map
      }
    }
    return inMemorySessionAiKeys.get(sessionKey) ?? '';
  };

  if (!storage) {
    const fallback = { ...defaults };
    if (fallback.persistKeyLocally === false) {
      const ephemeralKey = readSessionKey();
      if (ephemeralKey) fallback.apiKey = ephemeralKey;
    }
    return fallback;
  }

  const targetKey = getAiConfigStorageKeyForUser(boundUserId);
  try {
    const raw = storage.getItem(targetKey);
    const parsed = raw ? sanitizeStoredAiConfig(JSON.parse(raw), defaults) : { ...defaults };
    if (parsed.persistKeyLocally === false) {
      const ephemeralKey = readSessionKey();
      return {
        ...parsed,
        apiKey: ephemeralKey || parsed.apiKey,
      };
    }
    return parsed;
  } catch {
    const fallback = { ...defaults };
    if (fallback.persistKeyLocally === false) {
      const ephemeralKey = readSessionKey();
      if (ephemeralKey) fallback.apiKey = ephemeralKey;
    }
    return fallback;
  }
}

export function saveAccountScopedAiConfig(
  config: LocalAiConfig,
  boundUserId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
  sessionStorage: StorageLike | null = getDefaultSessionStorage(),
): void {
  const targetKey = getAiConfigStorageKeyForUser(boundUserId);
  const sessionKey = getAiSessionApiKeyStorageKeyForUser(boundUserId);

  if (config.persistKeyLocally === false) {
    if (config.apiKey) {
      inMemorySessionAiKeys.set(sessionKey, config.apiKey);
      if (sessionStorage) {
        try {
          sessionStorage.setItem(sessionKey, config.apiKey);
        } catch {
          // keep in-memory copy if sessionStorage fails
        }
      }
    } else {
      clearAccountScopedSessionAiKey(boundUserId, sessionStorage);
    }

    if (storage) {
      try {
        const scrubbedForDisk: LocalAiConfig = {
          ...config,
          apiKey: '',
        };
        storage.setItem(targetKey, JSON.stringify(scrubbedForDisk));
      } catch {
        // Ignore quota errors
      }
    }
    return;
  }

  // persistKeyLocally is true or omitted -> clear ephemeral session copy and persist to storage
  clearAccountScopedSessionAiKey(boundUserId, sessionStorage);
  if (!storage) return;
  try {
    storage.setItem(targetKey, JSON.stringify(config));
  } catch {
    // Ignore quota errors
  }
}

export function readAccountScopedAiSessions(
  boundUserId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): StoredAiChatSession[] {
  if (!storage) return [];
  const targetKey = getAiSessionsStorageKeyForUser(boundUserId);
  try {
    const raw = storage.getItem(targetKey);
    if (!raw) return [];
    return sanitizeStoredAiSessions(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveAccountScopedAiSessions(
  sessions: StoredAiChatSession[],
  boundUserId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
  options?: SaveAiSessionsOptions,
): SaveAiSessionsResult {
  if (!storage) return { savedCount: 0, trimmed: false };
  const targetKey = getAiSessionsStorageKeyForUser(boundUserId);
  const capped = sessions.slice(0, 30);

  try {
    storage.setItem(targetKey, JSON.stringify(capped));
    return { savedCount: capped.length, trimmed: false };
  } catch (err) {
    if (!isStorageQuotaExceededError(err)) {
      options?.onError?.(err);
      return { savedCount: 0, trimmed: false };
    }

    // Progressively drop oldest sessions from the tail to retain as many recent conversations as fit
    for (let keep = capped.length - 1; keep >= 1; keep -= 1) {
      const candidate = capped.slice(0, keep);
      try {
        storage.setItem(targetKey, JSON.stringify(candidate));
        const dropped = capped.length - keep;
        if (options?.onQuotaTrimmed) {
          options.onQuotaTrimmed(keep, dropped);
        } else {
          const now = Date.now();
          if (now - lastAiQuotaNotifyAt > 5000) {
            lastAiQuotaNotifyAt = now;
            toast.warning(
              `本地存储空间不足，已自动清理 ${dropped} 条较早的 AI 对话记录（保留最近 ${keep} 条）`,
            );
          }
        }
        return { savedCount: keep, trimmed: true };
      } catch (retryErr) {
        if (!isStorageQuotaExceededError(retryErr)) {
          options?.onError?.(retryErr);
          return { savedCount: 0, trimmed: false };
        }
      }
    }

    // Even a single session exceeded quota: try trimming older messages inside the latest session
    if (capped.length > 0) {
      const latest = capped[0];
      let keepMsgs = Math.floor(latest.messages.length / 2);
      while (keepMsgs >= 0) {
        const shrunk: StoredAiChatSession = {
          ...latest,
          messages: keepMsgs > 0 ? latest.messages.slice(-keepMsgs) : [],
        };
        try {
          storage.setItem(targetKey, JSON.stringify([shrunk]));
          const dropped = Math.max(0, capped.length - 1);
          if (options?.onQuotaTrimmed) {
            options.onQuotaTrimmed(1, dropped);
          } else {
            const now = Date.now();
            if (now - lastAiQuotaNotifyAt > 5000) {
              lastAiQuotaNotifyAt = now;
              toast.warning('本地存储空间不足，已自动精简较早的 AI 对话历史');
            }
          }
          return { savedCount: 1, trimmed: true };
        } catch (shrinkErr) {
          if (!isStorageQuotaExceededError(shrinkErr)) {
            options?.onError?.(shrinkErr);
            return { savedCount: 0, trimmed: false };
          }
        }
        if (keepMsgs === 0) break;
        keepMsgs = keepMsgs === 1 ? 0 : Math.floor(keepMsgs / 2);
      }
    }

    if (options?.onError) {
      options.onError(err);
    } else {
      const now = Date.now();
      if (now - lastAiQuotaNotifyAt > 5000) {
        lastAiQuotaNotifyAt = now;
        toast.error('本地存储空间已满，AI 对话记录未能保存，请清理历史对话');
      }
    }
    return { savedCount: 0, trimmed: false };
  }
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
 * Remove account-scoped AI config, AI chat sessions, and ephemeral session API key for a specific user.
 * Never removes guest AI storage keys (`boundUserId === null`).
 */
export function clearAccountScopedAiData(
  userId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
  sessionStorage: StorageLike | null = getDefaultSessionStorage(),
): void {
  const normalized = normalizeBoundUserId(userId);
  if (normalized === null) return;
  clearAccountScopedSessionAiKey(normalized, sessionStorage);
  if (!storage) return;
  try {
    storage.removeItem(getUserAiConfigStorageKey(normalized));
    storage.removeItem(getUserAiSessionsStorageKey(normalized));
  } catch {
    // ignore storage errors
  }
}

/**
 * Purge all local desktop and AI caches belonging to a specific account (used in extension
 * `session` privacy mode on logout and on self-service account deletion).
 */
export function clearAllAccountScopedData(
  userId: BoundUserId | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
  sessionStorage: StorageLike | null = getDefaultSessionStorage(),
): void {
  clearAccountScopedDesktopData(userId, storage);
  clearAccountScopedAiData(userId, storage, sessionStorage);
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

export function readGuestDirtyFlag(
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(GUEST_DIRTY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function removeGuestDirtyFlag(
  storage: StorageLike | null = getDefaultStorage(),
): void {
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
