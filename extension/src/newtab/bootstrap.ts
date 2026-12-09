/**
 * Race-free New Tab bootstrap orchestrator.
 * Extracted into a dependency-injectable zero-CSS helper so unit tests can verify:
 * 1. `__WEBDESK_DEFER_STORE_INIT__ = true` is set BEFORE evaluating `@/App` / `@/store/useDesktopStore`;
 * 2. `rehydrateDesktopStoreFromStorage?.()` executes AFTER `hydrateExtensionStorage()` settles and
 *    BEFORE mounting `<App />`;
 * 3. Slow storage I/O falls back gracefully after `HYDRATION_BOOT_TIMEOUT_MS` (250ms) without
 *    blocking first paint, passing `{ lateHydration: true }` when late hydration settles;
 * 4. When `localStorage` contains a `BOUND_USER_ID` under `session` privacy mode, the 250ms guard
 *    NEVER triggers an early unverified private desktop render — it waits up to
 *    `SESSION_PRIVACY_HYDRATION_TIMEOUT_MS` (1500ms) for `hydrationTask` to verify/sweep caches
 *    and fails closed (deferring rehydration until settle) if storage still hasn't settled.
 */
import {
  EXTENSION_STORAGE_KEYS,
  normalizeExtensionAuthStorageMode,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';

export const HYDRATION_BOOT_TIMEOUT_MS = 250;
export const SESSION_PRIVACY_HYDRATION_TIMEOUT_MS = 1500;

export interface RehydrateDesktopStoreOptions {
  lateHydration?: boolean;
}

export interface DesktopStoreBootModule {
  rehydrateDesktopStoreFromStorage?: (options?: RehydrateDesktopStoreOptions) => void;
}

export interface NewTabBootstrapDeps<TApp = unknown> {
  globalScope?: Record<string, unknown>;
  localStorage?: Pick<Storage, 'getItem'> | null;
  hydrateStorage: () => Promise<unknown>;
  importApp: () => Promise<{ default: TApp }>;
  importDesktopStore: () => Promise<DesktopStoreBootModule>;
  renderApp: (App: TApp) => void;
  onPostHydrate?: () => void;
  timeoutMs?: number;
  sessionPrivacyTimeoutMs?: number;
}

export interface NewTabBootstrapOutcome {
  timedOut: boolean;
  rehydrated: boolean;
  sessionPrivacyGuarded: boolean;
}

function getDefaultLocalStorage(): Pick<Storage, 'getItem'> | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage security errors
  }
  return null;
}

export function requiresSessionPrivacyHydrationGuard(
  storage: Pick<Storage, 'getItem'> | null = getDefaultLocalStorage(),
): boolean {
  if (!storage || typeof storage.getItem !== 'function') {
    return false;
  }
  try {
    const mode = normalizeExtensionAuthStorageMode(
      storage.getItem(EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE),
    );
    if (mode !== 'session') {
      return false;
    }
    const boundUserId = storage.getItem(WEB_STORAGE_KEYS.BOUND_USER_ID);
    return typeof boundUserId === 'string' && boundUserId.trim().length > 0;
  } catch {
    return false;
  }
}

export async function runNewTabBootstrap<TApp>(
  deps: NewTabBootstrapDeps<TApp>,
): Promise<NewTabBootstrapOutcome> {
  const scope = deps.globalScope ?? (globalThis as Record<string, unknown>);
  const timeoutMs = deps.timeoutMs ?? HYDRATION_BOOT_TIMEOUT_MS;
  const sessionPrivacyTimeoutMs =
    deps.sessionPrivacyTimeoutMs ?? SESSION_PRIVACY_HYDRATION_TIMEOUT_MS;
  const storage = deps.localStorage !== undefined ? deps.localStorage : getDefaultLocalStorage();
  const sessionPrivacyGuarded = requiresSessionPrivacyHydrationGuard(storage);
  const effectiveTimeoutMs = sessionPrivacyGuarded
    ? Math.max(timeoutMs, sessionPrivacyTimeoutMs)
    : timeoutMs;

  // CRITICAL: Defer desktop store localStorage read BEFORE initiating parallel `@/App` chunk evaluation
  // so `useDesktopStore` never reads stale/uncleaned localStorage before `hydrateExtensionStorage()`.
  scope.__WEBDESK_DEFER_STORE_INIT__ = true;

  // Start evaluating the App & store chunk graph in parallel with chrome.storage hydration
  // to eliminate the first-paint serial waterfall.
  const appModulePromise = deps.importApp();
  const desktopStoreModulePromise = deps.importDesktopStore();

  let hydrationSettled = false;
  let timedOut = false;
  const hydrationTask = Promise.resolve()
    .then(() => deps.hydrateStorage())
    .catch(() => undefined)
    .then(() => {
      hydrationSettled = true;
    });

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      hydrationTask,
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
          if (!hydrationSettled) {
            timedOut = true;
          }
          resolve();
        }, effectiveTimeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }

  deps.onPostHydrate?.();

  const [{ default: App }, desktopStoreModule] = await Promise.all([
    appModulePromise,
    desktopStoreModulePromise,
  ]);

  const invokeRehydrate = (lateHydration: boolean): boolean => {
    const fn = desktopStoreModule?.rehydrateDesktopStoreFromStorage;
    if (typeof fn === 'function') {
      if (lateHydration) {
        fn({ lateHydration: true });
      } else {
        fn();
      }
      return true;
    }
    return false;
  };

  // Fail-closed privacy guard: if session-mode verification still hasn't settled,
  // keep the deferred empty placeholder instead of rendering an unverified BOUND_USER_ID desktop.
  const deferRehydrateForSessionPrivacy = sessionPrivacyGuarded && !hydrationSettled;

  scope.__WEBDESK_DEFER_STORE_INIT__ = false;
  const rehydrated = deferRehydrateForSessionPrivacy ? false : invokeRehydrate(false);

  // If the first-paint guard fired while chrome.storage I/O was still pending,
  // trigger safe late rehydration once hydrationTask finally settles.
  if (!hydrationSettled) {
    void hydrationTask.then(() => {
      invokeRehydrate(true);
    });
  }

  deps.renderApp(App);

  return { timedOut, rehydrated, sessionPrivacyGuarded };
}
