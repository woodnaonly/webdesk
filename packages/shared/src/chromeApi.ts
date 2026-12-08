/**
 * Zero-DOM Chrome MV3 API Primitives, Dual-Mode Storage/Permission Wrappers,
 * Action Badge Sync & Timestamp Self-Heal, Host Permission Pattern Resolution,
 * and Shared Server URL Input Validation.
 *
 * Strictly avoids `window` / `document` references so it is safe across MV3 Service Worker,
 * Popup, Options, New Tab, Frontend Web, and Node.js test environments.
 */

import { DEFAULT_OFFICIAL_SERVER_URL, EXTENSION_STORAGE_KEYS } from './constants.ts';
import {
  isIpv6LiteralHost,
  isNonLoopbackHttpUrl,
  normalizeServerBaseUrl,
} from './urlSecurity.ts';

// ============================================================================
// 1. Minimal Zero-DOM Chrome MV3 Structural Contracts
// ============================================================================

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
    getManifest?: () => { version?: string };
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
  };
  action?: {
    getBadgeText?: (
      details: { tabId?: number },
      callback?: (result: string) => void,
    ) => Promise<string> | undefined;
    setBadgeText?: (
      details: { text: string },
      callback?: () => void,
    ) => Promise<void> | undefined;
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

// ============================================================================
// 2. Chrome Global Accessor & Dual-Mode Callback/Promise Call Guard
// ============================================================================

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

// ============================================================================
// 3. Dual-Mode `chrome.storage.local` / `chrome.storage.session` & Permissions
// ============================================================================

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

export function chromePermissionsCall(
  method: 'contains' | 'request' | 'remove',
  req: ChromePermissionsRequest,
): Promise<boolean> {
  const api = getChromeGlobal();
  const permissionsApi = api?.permissions;
  const fn = permissionsApi?.[method];
  if (typeof fn !== 'function') return Promise.resolve(false);

  return callChromeSafe<boolean>(
    (cb) => fn.call(permissionsApi, req, (result) => cb(Boolean(result))),
    false,
  ).then((result) => Boolean(result));
}

// ============================================================================
// 4. Action Badge Sync & Timestamp-Guarded Transient Feedback Self-Heal
// ============================================================================

export const PENDING_BADGE_BG_COLOR = '#3B82F6' as const;
export const ACTION_FEEDBACK_BADGE_DURATION_MS = 2500 as const;
export const ACTION_FEEDBACK_BADGE_STALE_MS = 3500 as const;

const TRANSIENT_FEEDBACK_BADGE_TEXTS = new Set(['✓', '!']);

export function formatPendingBadgeText(pendingCount: number): string {
  if (!Number.isFinite(pendingCount) || pendingCount <= 0) return '';
  return pendingCount > 99 ? '99+' : String(Math.floor(pendingCount));
}

export function isTransientFeedbackBadgeText(text: string | null | undefined): boolean {
  return typeof text === 'string' && TRANSIENT_FEEDBACK_BADGE_TEXTS.has(text);
}

export function readActionBadgeTextSafe(): Promise<string | null> {
  const api = getChromeGlobal();
  const actionApi = api?.action;
  const getFn = actionApi?.getBadgeText;
  if (typeof getFn !== 'function') return Promise.resolve(null);

  return callChromeSafe<string | null>(
    (cb) =>
      getFn.call(actionApi, {}, (text) => {
        cb(typeof text === 'string' ? text : '');
      }),
    null,
  ).then((text) => (typeof text === 'string' ? text : null));
}

export function setActionBadgeSafe(text: string, bgColor?: string): void {
  const api = getChromeGlobal();
  const actionApi = api?.action;
  if (!actionApi?.setBadgeText) return;

  try {
    if (bgColor && typeof actionApi.setBadgeBackgroundColor === 'function') {
      void callChromeSafe<void>(
        (cb) => actionApi.setBadgeBackgroundColor?.({ color: bgColor }, () => cb(undefined)),
        undefined,
      );
    }
    void callChromeSafe<void>(
      (cb) => actionApi.setBadgeText?.({ text }, () => cb(undefined)),
      undefined,
    );
  } catch {
    // Ignore action badge errors
  }
}

export async function recordActionFeedbackBadgeTimestamp(
  nowMs: number = Date.now(),
): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  const safeTs = Number.isFinite(nowMs) ? nowMs : Date.now();
  await chromeStorageSessionSetAsync({
    [EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS]: safeTs,
  }).catch(() => {});
}

export async function getActionFeedbackBadgeTimestamp(): Promise<number | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed([EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS]);
  if (res.hasError) return null;
  const raw = res.data[EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

export async function clearActionFeedbackBadgeTimestamp(): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS).catch(() => {});
}

export interface ActionBadgeSyncResult {
  pendingCount: number;
  hasActiveTab: boolean;
  badgeText: string;
}

/**
 * Synchronize the browser toolbar badge given a known pending bookmark count and
 * whether an active WebDesk New Tab is open. Never clears a positive count unless
 * an active New Tab is open to consume it live.
 */
export function syncActionBadgeForCount(
  pendingCount: number,
  hasActiveTab = false,
): ActionBadgeSyncResult {
  const safeCount = Number.isFinite(pendingCount) && pendingCount > 0 ? Math.floor(pendingCount) : 0;
  if (safeCount <= 0) {
    setActionBadgeSafe('');
    return { pendingCount: 0, hasActiveTab: false, badgeText: '' };
  }
  if (hasActiveTab) {
    setActionBadgeSafe('');
    return { pendingCount: safeCount, hasActiveTab: true, badgeText: '' };
  }
  const badgeText = formatPendingBadgeText(safeCount);
  setActionBadgeSafe(badgeText, PENDING_BADGE_BG_COLOR);
  return { pendingCount: safeCount, hasActiveTab: false, badgeText };
}

export interface HealActionFeedbackBadgeOptions {
  getPendingCount: () => Promise<number>;
  hasActiveTab?: boolean | (() => Promise<boolean>);
  hasActiveFeedbackTimer?: () => boolean;
  now?: () => number;
  staleAfterMs?: number;
}

/**
 * Self-heal stale `'✓'` or `'!'` temporary action feedback badges left behind if the
 * MV3 Service Worker was suspended before the clear timer fired.
 *
 * Race protection:
 * 1. If `hasActiveFeedbackTimer()` is true, skips healing immediately.
 * 2. Reads `chrome.storage.session[webdesk_feedback_badge_ts]`; if a valid timestamp is
 *    newer than `staleAfterMs` (default 3500ms), preserves the active transient feedback.
 * 3. Only when expired (or no timestamp is recorded) clears the timestamp and reconciles
 *    the badge with the actual pending bookmark count (never clearing `remaining > 0`).
 */
export async function healStaleActionFeedbackBadgeCore(
  options: HealActionFeedbackBadgeOptions,
): Promise<boolean> {
  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  const currentBadge = await readActionBadgeTextSafe();
  if (!isTransientFeedbackBadgeText(currentBadge)) {
    return false;
  }

  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  const staleAfterMs =
    typeof options.staleAfterMs === 'number' && Number.isFinite(options.staleAfterMs)
      ? Math.max(0, options.staleAfterMs)
      : ACTION_FEEDBACK_BADGE_STALE_MS;
  const nowMs = options.now ? options.now() : Date.now();
  const feedbackTs = await getActionFeedbackBadgeTimestamp();

  if (feedbackTs !== null) {
    const ageMs = nowMs - feedbackTs;
    if (ageMs >= 0 && ageMs < staleAfterMs) {
      return false;
    }
  }

  // Re-check timer after async session read in case contextMenus.onClicked fired mid-flight
  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  await clearActionFeedbackBadgeTimestamp();
  const pendingCount = await options.getPendingCount();
  const activeTab =
    typeof options.hasActiveTab === 'function'
      ? await options.hasActiveTab()
      : Boolean(options.hasActiveTab);

  syncActionBadgeForCount(pendingCount, activeTab);
  return true;
}

// ============================================================================
// 5. Host Permission Target Resolution & Server URL Input Validation
// ============================================================================

/**
 * Only the official cloud endpoint is declared in resident `manifest.json` `host_permissions`.
 * Local development (`http://localhost/*`, `http://127.0.0.1/*`) and self-hosted origins are
 * requested on demand via `optional_host_permissions`.
 */
export const DEFAULT_PERMITTED_HOSTS: ReadonlySet<string> = new Set<string>([
  `${DEFAULT_OFFICIAL_SERVER_URL.toLowerCase()}/*`,
]);

export const IPV6_HOST_PERMISSION_ERROR_MESSAGE =
  '受浏览器扩展权限规则限制，暂不支持 IPv6 字面量地址，本机地址请改用 http://localhost:3000 或 http://127.0.0.1:3000';

export interface HostPermissionTargetResolution {
  ok: boolean;
  builtinAllowed: boolean;
  pattern?: string;
  isIpv6Literal?: boolean;
  error?: string;
}

interface MinimalParsedUrl {
  protocol: string;
  hostname: string;
}

type MinimalUrlCtor = new (input: string) => MinimalParsedUrl;

function parseUrlZeroDom(raw: string): MinimalParsedUrl | null {
  const UrlCtor = (globalThis as unknown as { URL?: MinimalUrlCtor }).URL;
  if (typeof UrlCtor !== 'function') return null;
  try {
    return new UrlCtor(raw);
  } catch {
    return null;
  }
}

/**
 * Resolve a server URL into its Chromium MV3 `<scheme>://<hostname>/*` match pattern.
 * - Only `https://webdesk.dyos.top/*` is treated as `builtinAllowed: true`.
 * - `http://localhost:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://localhost/*" }`.
 * - `http://127.0.0.1:3000` -> `{ ok: true, builtinAllowed: false, pattern: "http://127.0.0.1/*" }`.
 * - IPv6 literal hosts (`http://[::1]:3000`) -> `{ ok: false, builtinAllowed: false, isIpv6Literal: true, error }`
 *   because Chromium Match Patterns do not support bracketed IPv6 host literals.
 */
export function resolveHostPermissionTarget(serverUrl: string): HostPermissionTargetResolution {
  const trimmed = typeof serverUrl === 'string' ? serverUrl.trim() : '';
  if (!trimmed) {
    return { ok: true, builtinAllowed: true };
  }

  const parsed = parseUrlZeroDom(trimmed);
  if (!parsed) {
    return {
      ok: false,
      builtinAllowed: false,
      error: `请输入有效的服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      builtinAllowed: false,
      error: '服务器地址仅支持 http:// 或 https:// 协议',
    };
  }

  if (isIpv6LiteralHost(parsed.hostname)) {
    return {
      ok: false,
      builtinAllowed: false,
      isIpv6Literal: true,
      error: IPV6_HOST_PERMISSION_ERROR_MESSAGE,
    };
  }

  // Chrome MV3 match patterns use `<scheme>://<hostname>/*` without port numbers
  const pattern = `${parsed.protocol}//${parsed.hostname}/*`;

  if (DEFAULT_PERMITTED_HOSTS.has(pattern.toLowerCase())) {
    return { ok: true, builtinAllowed: true, pattern };
  }

  return { ok: true, builtinAllowed: false, pattern };
}

/**
 * Return `true` only when `serverUrl` is covered by the extension's resident `host_permissions`
 * (`https://webdesk.dyos.top/*`), requiring no dynamic `chrome.permissions.request`.
 */
export function isDefaultPermittedServer(serverUrl: string): boolean {
  const resolved = resolveHostPermissionTarget(serverUrl);
  return resolved.ok && resolved.builtinAllowed;
}

export interface ValidateServerUrlInputOptions {
  /**
   * Fallback URL used ONLY when the trimmed input is empty (`""`).
   * Non-empty invalid inputs NEVER fall back and are always rejected with an explicit error.
   */
  emptyFallbackUrl?: string;
  /**
   * When `true` (Chrome Extension mode), validates Chromium MV3 host permission pattern
   * compatibility (e.g., rejecting bracketed IPv6 literals like `http://[::1]:3000`).
   */
  checkExtensionHostPermission?: boolean;
}

export type ServerUrlValidationResult =
  | {
      ok: true;
      url: string;
      usedDefaultFallback: boolean;
      requiresInsecureHttpConfirm: boolean;
      hostPermission?: HostPermissionTargetResolution;
    }
  | {
      ok: false;
      error: string;
      isIpv6Literal?: boolean;
    };

/**
 * Canonical pure validator for user-entered WebDesk backend server URLs shared between
 * `extension/src/options/OptionsApp.tsx` and `frontend/.../ServerConfigSection.tsx`.
 *
 * - Empty/whitespace input falls back to `options.emptyFallbackUrl ?? ''`.
 * - Non-empty invalid input (e.g. `ftp://bad`, `javascript:alert(1)`, or missing `http(s)://`
 *   protocol like `webdesk.dyos.top`) is strictly rejected and NEVER silently falls back.
 */
export function validateServerUrlInput(
  rawInput: string,
  options: ValidateServerUrlInputOptions = {},
): ServerUrlValidationResult {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';

  if (!trimmed) {
    const fallbackRaw = options.emptyFallbackUrl ?? '';
    const normalizedFallback = fallbackRaw ? normalizeServerBaseUrl(fallbackRaw) : '';
    const hostPermission =
      options.checkExtensionHostPermission && normalizedFallback
        ? resolveHostPermissionTarget(normalizedFallback)
        : undefined;
    return {
      ok: true,
      url: normalizedFallback,
      usedDefaultFallback: true,
      requiresInsecureHttpConfirm: isNonLoopbackHttpUrl(normalizedFallback),
      hostPermission,
    };
  }

  const parsed = parseUrlZeroDom(trimmed);
  if (!parsed) {
    return {
      ok: false,
      error: `请输入有效的 http:// 或 https:// 服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: '服务器地址仅支持 http:// 或 https:// 协议',
    };
  }

  const normalized = normalizeServerBaseUrl(trimmed);
  if (!normalized) {
    return {
      ok: false,
      error: `请输入有效的 http:// 或 https:// 服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
    };
  }

  let hostPermission: HostPermissionTargetResolution | undefined;
  if (options.checkExtensionHostPermission) {
    hostPermission = resolveHostPermissionTarget(normalized);
    if (!hostPermission.ok) {
      return {
        ok: false,
        error:
          hostPermission.error ||
          `请输入有效的服务器地址（例如 ${DEFAULT_OFFICIAL_SERVER_URL}）`,
        isIpv6Literal: hostPermission.isIpv6Literal,
      };
    }
  }

  return {
    ok: true,
    url: normalized,
    usedDefaultFallback: false,
    requiresInsecureHttpConfirm: isNonLoopbackHttpUrl(normalized),
    hostPermission,
  };
}
