/**
 * Short-term Popup & Options Server Health Check Cache (`chrome.storage.session` + Memory Fallback).
 * Kept separate from MV3 Service Worker modules so SW cold-start never bundles UI cache logic.
 */
import {
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  isChromeStorageSessionAvailable,
} from '@webdesk/shared/chrome';
import { EXTENSION_STORAGE_KEYS } from '@webdesk/shared/contracts';

export const POPUP_HEALTH_CACHE_TTL_MS = 45_000;
export const POPUP_HEALTH_FAILED_CACHE_TTL_MS = 5_000;
export const POPUP_HEALTH_CACHE_KEY = EXTENSION_STORAGE_KEYS.POPUP_HEALTH_CACHE;
const MAX_CACHED_HEALTH_ORIGINS = 6;

interface CachedHealthEntry<T = unknown> {
  serverUrl: string;
  result: T;
  cachedAt: number;
}

type CachedHealthMap = Record<string, CachedHealthEntry<unknown>>;

const memoryHealthCache = new Map<string, CachedHealthEntry<unknown>>();

function normalizeHealthServerKey(serverUrl: string): string {
  return serverUrl.trim().replace(/\/+$/, '').toLowerCase();
}

async function readSessionHealthMap(): Promise<CachedHealthMap | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed(POPUP_HEALTH_CACHE_KEY);
  if (res.hasError) return null;
  const raw = res.data[POPUP_HEALTH_CACHE_KEY];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as CachedHealthMap) : {};
}

async function writeSessionHealthMap(nextMap: CachedHealthMap): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionSetAsync({ [POPUP_HEALTH_CACHE_KEY]: nextMap }).catch(() => {});
}

function isFailedHealthResult(result: unknown): boolean {
  return (
    Boolean(result) &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    (result as { ok?: unknown }).ok === false
  );
}

export async function getCachedPopupServerHealth<T>(
  serverUrl: string,
  ttlMs?: number,
  now: number = Date.now(),
  failedTtlMs: number = POPUP_HEALTH_FAILED_CACHE_TTL_MS,
): Promise<T | null> {
  const key = normalizeHealthServerKey(serverUrl);
  if (!key) return null;

  const sessionMap = await readSessionHealthMap();
  const candidate = sessionMap?.[key] ?? memoryHealthCache.get(key);

  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.cachedAt !== 'number' ||
    !('result' in candidate)
  ) {
    return null;
  }

  const effectiveTtlMs =
    typeof ttlMs === 'number'
      ? ttlMs
      : isFailedHealthResult(candidate.result)
        ? failedTtlMs
        : POPUP_HEALTH_CACHE_TTL_MS;

  const ageMs = now - candidate.cachedAt;
  if (ageMs < 0 || ageMs >= effectiveTtlMs) {
    memoryHealthCache.delete(key);
    return null;
  }

  memoryHealthCache.set(key, candidate);
  return candidate.result as T;
}

export async function setCachedPopupServerHealth<T>(
  serverUrl: string,
  result: T,
  now: number = Date.now(),
): Promise<void> {
  const key = normalizeHealthServerKey(serverUrl);
  if (!key) return;

  const entry: CachedHealthEntry<T> = {
    serverUrl: key,
    result,
    cachedAt: now,
  };

  memoryHealthCache.set(key, entry);
  while (memoryHealthCache.size > MAX_CACHED_HEALTH_ORIGINS) {
    const oldestKey = memoryHealthCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryHealthCache.delete(oldestKey);
  }

  const existingMap = (await readSessionHealthMap()) ?? {};
  const mergedEntries = Object.entries({ ...existingMap, [key]: entry })
    .filter(([, item]) => item && typeof item.cachedAt === 'number')
    .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
    .slice(0, MAX_CACHED_HEALTH_ORIGINS);

  await writeSessionHealthMap(Object.fromEntries(mergedEntries));
}

export async function clearCachedPopupServerHealth(): Promise<void> {
  memoryHealthCache.clear();
  if (isChromeStorageSessionAvailable()) {
    await chromeStorageSessionRemoveAsync(POPUP_HEALTH_CACHE_KEY).catch(() => {});
  }
}
