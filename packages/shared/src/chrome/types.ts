/**
 * Zero-DOM Chrome MV3 Structural Contracts, Global Accessor,
 * and Dual-Mode Callback/Promise Invocation Guards.
 */

export interface ChromeRuntimeLastError {
  message?: string;
}

export interface ChromeStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface ChromePermissionsRequest {
  permissions?: string[];
  origins?: string[];
}

export interface ChromePermissionsEventLike {
  addListener: (cb: (permissions: ChromePermissionsRequest) => void) => void;
  removeListener: (cb: (permissions: ChromePermissionsRequest) => void) => void;
}

export interface ChromeStorageAreaLike {
  get: (
    keys?: string | string[] | Record<string, unknown> | null,
    callback?: (items: Record<string, unknown>) => void,
  ) => Promise<Record<string, unknown>> | undefined;
  getKeys?: (callback?: (keys: string[]) => void) => Promise<string[]> | undefined;
  set: (items: Record<string, unknown>, callback?: () => void) => Promise<void> | undefined;
  remove: (keys: string | string[], callback?: () => void) => Promise<void> | undefined;
}

export interface ChromeExtensionContextLike {
  contextType?: string;
  documentUrl?: string;
  tabId?: number;
  windowId?: number;
}

export interface ChromeTabLike {
  id?: number;
  windowId?: number;
  url?: string;
  pendingUrl?: string;
  active?: boolean;
}

export interface ChromeApiLike {
  runtime?: {
    id?: string;
    lastError?: ChromeRuntimeLastError;
    getURL?: (path: string) => string;
    getContexts?: (filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }) => Promise<ChromeExtensionContextLike[]>;
    openOptionsPage?: () => void;
    getManifest?: () => { version?: string; version_name?: string };
  };
  permissions?: {
    contains?: (
      permissions: ChromePermissionsRequest,
      callback?: (result: boolean) => void,
    ) => Promise<boolean> | undefined;
    request?: (
      permissions: ChromePermissionsRequest,
      callback?: (granted: boolean) => void,
    ) => Promise<boolean> | undefined;
    remove?: (
      permissions: ChromePermissionsRequest,
      callback?: (removed: boolean) => void,
    ) => Promise<boolean> | undefined;
    getAll?: (
      callback?: (permissions: ChromePermissionsRequest) => void,
    ) => Promise<ChromePermissionsRequest> | undefined;
    onAdded?: ChromePermissionsEventLike;
    onRemoved?: ChromePermissionsEventLike;
  };
  action?: {
    getBadgeText?: (
      details: { tabId?: number },
      callback?: (result: string) => void,
    ) => Promise<string> | undefined;
    setBadgeText?: (details: { text: string }, callback?: () => void) => Promise<void> | undefined;
    setBadgeBackgroundColor?: (
      details: { color: string },
      callback?: () => void,
    ) => Promise<void> | undefined;
  };
  tabs?: {
    query?: (
      queryInfo: { currentWindow?: boolean; active?: boolean; url?: string | string[] },
      callback?: (tabs: ChromeTabLike[]) => void,
    ) => Promise<ChromeTabLike[]> | undefined;
    update?: (
      tabId: number,
      updateProperties: { active?: boolean },
      callback?: (tab?: ChromeTabLike) => void,
    ) => Promise<ChromeTabLike | undefined> | undefined;
    create?: (
      createProperties: { url?: string; active?: boolean },
      callback?: (tab?: unknown) => void,
    ) => Promise<unknown> | undefined;
  };
  windows?: {
    update?: (
      windowId: number,
      updateInfo: { focused?: boolean },
      callback?: (win?: unknown) => void,
    ) => Promise<unknown> | undefined;
  };
  storage?: {
    local?: ChromeStorageAreaLike;
    session?: ChromeStorageAreaLike;
    onChanged?: {
      addListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
      removeListener: (
        cb: (changes: Record<string, ChromeStorageChange>, areaName: string) => void,
      ) => void;
    };
  };
}

export interface ChromeStorageReadOutcome {
  data: Record<string, unknown>;
  hasError: boolean;
}

export function getChromeGlobal<T extends object = ChromeApiLike>(): T | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { chrome?: T }).chrome;
  return candidate ?? null;
}

export function isChromeExtensionRuntime(): boolean {
  const api = getChromeGlobal();
  return Boolean(api?.runtime?.id);
}

/**
 * Invoke a Chrome MV2/MV3 API supporting both callback and Promise return modes
 * with a strict `settled` re-entrancy guard and `chrome.runtime.lastError` propagation.
 */
export function callChromeCallbackOrPromise<T>(
  invoke: (callback: (result: T) => void) => Promise<T> | undefined,
  defaultErrorMessage = 'Chrome API call failed',
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finishResolve = (value: T) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const finishReject = (err: unknown) => {
      if (!settled) {
        settled = true;
        reject(
          err instanceof Error
            ? err
            : new Error(typeof err === 'string' && err ? err : defaultErrorMessage),
        );
      }
    };

    const readLastError = (): string | null => {
      const lastErr = getChromeGlobal()?.runtime?.lastError;
      if (!lastErr) return null;
      return lastErr.message || defaultErrorMessage;
    };

    try {
      const maybePromise = invoke((result) => {
        const lastErrMsg = readLastError();
        if (lastErrMsg) {
          finishReject(new Error(lastErrMsg));
        } else {
          finishResolve(result);
        }
      });

      if (maybePromise && typeof (maybePromise as Promise<T>).then === 'function') {
        (maybePromise as Promise<T>).then(
          (result) => {
            const lastErrMsg = readLastError();
            if (lastErrMsg) {
              finishReject(new Error(lastErrMsg));
            } else {
              finishResolve(result);
            }
          },
          (err) => {
            finishReject(err);
          },
        );
      }
    } catch (err) {
      finishReject(err);
    }
  });
}

/**
 * Non-throwing wrapper around `callChromeCallbackOrPromise` that returns `fallback`
 * whenever `chrome.runtime.lastError`, a sync exception, or a Promise rejection occurs.
 */
export function callChromeSafe<T>(
  invoke: (callback: (result: T) => void) => Promise<T> | undefined,
  fallback: T,
): Promise<T> {
  return callChromeCallbackOrPromise<T>(invoke).catch(() => fallback);
}
