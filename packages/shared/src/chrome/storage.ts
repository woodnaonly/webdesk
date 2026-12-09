/**
 * Dual-mode (callback + Promise) `chrome.storage.local` and `chrome.storage.session` wrappers.
 */

import {
  type ChromeStorageReadOutcome,
  callChromeCallbackOrPromise,
  callChromeSafe,
  getChromeGlobal,
} from './types.ts';

function chromeStorageAreaGetDetailed(
  areaName: 'local' | 'session',
  keys: string | string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area || typeof area.get !== 'function') {
    return Promise.resolve({ data: {}, hasError: false });
  }

  return callChromeCallbackOrPromise<Record<string, unknown>>(
    (cb) => area.get(keys, cb),
    'Storage read failed',
  ).then(
    (items) => ({
      data: items && typeof items === 'object' ? items : {},
      hasError: false,
    }),
    () => ({ data: {}, hasError: true }),
  );
}

function chromeStorageAreaSetAsync(
  areaName: 'local' | 'session',
  items: Record<string, unknown>,
): Promise<void> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area || typeof area.set !== 'function') return Promise.resolve();

  return callChromeCallbackOrPromise<void>(
    (cb) => area.set(items, () => cb(undefined)),
    'Storage write failed',
  );
}

function chromeStorageAreaRemoveAsync(
  areaName: 'local' | 'session',
  keys: string | string[],
): Promise<void> {
  const api = getChromeGlobal();
  const area = api?.storage?.[areaName];
  if (!area || typeof area.remove !== 'function') return Promise.resolve();

  return callChromeCallbackOrPromise<void>(
    (cb) => area.remove(keys, () => cb(undefined)),
    'Storage remove failed',
  );
}

export function isChromeStorageSessionAvailable(): boolean {
  const session = getChromeGlobal()?.storage?.session;
  return Boolean(
    session &&
      typeof session.get === 'function' &&
      typeof session.set === 'function' &&
      typeof session.remove === 'function',
  );
}

/**
 * Dual-mode (callback + Promise) `chrome.storage.local.get` wrapper that distinguishes
 * storage read failures (`runtime.lastError` / Promise rejection) from empty keys.
 */
export function chromeStorageLocalGetDetailed(
  keys: string | string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  return chromeStorageAreaGetDetailed('local', keys);
}

export function chromeStorageLocalGet(
  keys: string | string[] | null = null,
): Promise<Record<string, unknown>> {
  return chromeStorageLocalGetDetailed(keys).then((res) => res.data);
}

export function chromeStorageSessionGetDetailed(
  keys: string | string[] | null = null,
): Promise<ChromeStorageReadOutcome> {
  return chromeStorageAreaGetDetailed('session', keys);
}

export function chromeStorageSessionGet(
  keys: string | string[] | null = null,
): Promise<Record<string, unknown>> {
  return chromeStorageSessionGetDetailed(keys).then((res) => res.data);
}

/**
 * Scan `chrome.storage.local` keys using Chromium 130+ `getKeys()` when available,
 * deserializing only matching prefix/extra keys and seamlessly falling back to `get(null)`.
 * Preserves `hasError` when `chrome.runtime.lastError` or a storage rejection occurs so
 * callers (such as capacity-bounded queue writers) never mistake transient read failures for empty storage.
 */
export async function chromeStorageLocalGetByPrefixDetailed(
  prefixes: readonly string[],
  extraKeys: readonly string[] = [],
): Promise<ChromeStorageReadOutcome> {
  const api = getChromeGlobal();
  const local = api?.storage?.local;
  if (!local || typeof local.get !== 'function') {
    return { data: {}, hasError: false };
  }

  if (typeof local.getKeys === 'function') {
    const getKeysFn = local.getKeys;
    const allKeys = await callChromeSafe<string[] | null>(
      (cb) => getKeysFn.call(local, (keys) => cb(Array.isArray(keys) ? keys : null)),
      null,
    );

    if (Array.isArray(allKeys)) {
      const extraSet = new Set(extraKeys);
      const matchingKeys = allKeys.filter(
        (key) => extraSet.has(key) || prefixes.some((prefix) => key.startsWith(prefix)),
      );
      if (matchingKeys.length === 0) {
        return { data: {}, hasError: false };
      }
      return chromeStorageLocalGetDetailed(matchingKeys);
    }
  }

  return chromeStorageLocalGetDetailed(null);
}

/**
 * Convenience wrapper over `chromeStorageLocalGetByPrefixDetailed` returning only `data`.
 */
export async function chromeStorageLocalGetByPrefix(
  prefixes: readonly string[],
  extraKeys: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const outcome = await chromeStorageLocalGetByPrefixDetailed(prefixes, extraKeys);
  return outcome.data;
}

export function chromeStorageLocalSetAsync(items: Record<string, unknown>): Promise<void> {
  return chromeStorageAreaSetAsync('local', items);
}

export function chromeStorageLocalRemoveAsync(keys: string | string[]): Promise<void> {
  return chromeStorageAreaRemoveAsync('local', keys);
}

export function chromeStorageSessionSetAsync(items: Record<string, unknown>): Promise<void> {
  return chromeStorageAreaSetAsync('session', items);
}

export function chromeStorageSessionRemoveAsync(keys: string | string[]): Promise<void> {
  return chromeStorageAreaRemoveAsync('session', keys);
}
