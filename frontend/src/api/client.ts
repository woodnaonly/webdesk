import {
  API_BASE_PATH,
  API_SUCCESS_CODE,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
} from '@webdesk/shared';
import {
  type ServerConnectionTestResult,
  testServerConnection,
} from '@webdesk/shared/server-probe';
import { getLocale, translateErrorCode } from '../i18n/core.ts';
import {
  getAuthToken,
  getServerBaseUrl,
  isChromeExtension,
  normalizeServerBaseUrl,
  setAuthToken,
} from '../utils/extensionBridge.ts';

export { type ServerConnectionTestResult, testServerConnection };

const API_BASE = API_BASE_PATH;

export const DEFAULT_API_TIMEOUT_MS = 15_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
export const DEFAULT_GET_RETRY_DELAY_MS = 200;
export const SESSION_EXPIRED_LOCK_WINDOW_MS = 1_000;

export type SessionExpiredHandler = (message?: string) => void;
export type SessionAuthStatusGetter = () => boolean;

let sessionExpiredHandler: SessionExpiredHandler | null = null;
let sessionAuthStatusGetter: SessionAuthStatusGetter = () => false;
let sessionExpiredLockUntil = 0;
let sessionWasLoggedOutAfterExpiry = false;
let sessionEpoch = 0;

export function getApiSessionEpoch(): number {
  return sessionEpoch;
}

export function bumpApiSessionEpoch(): number {
  sessionEpoch += 1;
  inFlightGetRequests.clear();
  return sessionEpoch;
}

export function resetSessionExpiredLockForTests(): void {
  sessionExpiredLockUntil = 0;
  sessionWasLoggedOutAfterExpiry = false;
}

export function registerSessionExpiredHandler(handler: SessionExpiredHandler | null): void {
  sessionExpiredHandler = handler;
  resetSessionExpiredLockForTests();
}

export function registerSessionAuthStatusGetter(getter: SessionAuthStatusGetter | null): void {
  sessionAuthStatusGetter = getter ?? (() => false);
  resetSessionExpiredLockForTests();
}

export function isSessionAuthenticated(): boolean {
  return sessionAuthStatusGetter();
}

const AUTH_FLOW_EXEMPT_PATHS = new Set(['/auth/login', '/auth/register', '/auth/logout']);

export function isAuthFlowPath(path: string): boolean {
  const withoutQuery = path.split(/[?#]/, 1)[0] ?? '';
  const normalized = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  const stripped = normalized.startsWith(API_BASE) ? normalized.slice(API_BASE.length) : normalized;
  const trimmed = stripped.replace(/\/+$/, '');
  return AUTH_FLOW_EXEMPT_PATHS.has(trimmed);
}

export function shouldTriggerSessionExpired(
  status: number,
  path: string,
  hadToken: boolean,
): boolean {
  return (
    status === 401 &&
    (hadToken || (!isChromeExtension() && isSessionAuthenticated())) &&
    !isAuthFlowPath(path)
  );
}

/**
 * Notify the application that the current auth session expired.
 * Uses a short-window idempotent lock to prevent concurrent 401 responses from
 * triggering duplicate session resets, while still allowing a fresh expiry if
 * the user genuinely re-authenticates (`false -> true`) within the window.
 */
export function notifySessionExpired(message?: string): void {
  const now = Date.now();
  const reAuthenticatedAfterExpiry =
    sessionWasLoggedOutAfterExpiry && (Boolean(getAuthToken()) || isSessionAuthenticated());

  if (now < sessionExpiredLockUntil && !reAuthenticatedAfterExpiry) {
    setAuthToken(null);
    return;
  }

  sessionExpiredLockUntil = now + SESSION_EXPIRED_LOCK_WINDOW_MS;
  sessionWasLoggedOutAfterExpiry = false;

  setAuthToken(null);
  bumpApiSessionEpoch();
  sessionExpiredHandler?.(message);

  sessionWasLoggedOutAfterExpiry = !getAuthToken() && !isSessionAuthenticated();
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: number;
  readonly errorCode?: string;

  constructor(message: string, status: number, code: number = status, errorCode?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (errorCode) {
      this.errorCode = errorCode;
    }
  }
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Request timeout in milliseconds (default: 15000ms; pass 0 to disable). */
  timeoutMs?: number;
  /** Retry once on transient network error (status 0) for idempotent GET requests (default: true). */
  retryOnNetworkError?: boolean;
  /** Backoff delay in milliseconds before the single GET retry (default: 200ms). */
  retryDelayMs?: number;
  /** Deduplicate concurrent identical in-flight GET requests (default: false). */
  dedupe?: boolean;
  /** Optional observer invoked with the HTTP response headers on successful responses. */
  onResponseHeaders?: (headers: Headers) => void;
}

export interface UploadRequestOptions {
  signal?: AbortSignal | null;
  /** Upload timeout in milliseconds (default: 60000ms; pass 0 to disable). */
  timeoutMs?: number;
}

export interface ExecuteFetchOptions {
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  fetchInit: Omit<RequestInit, 'signal' | 'headers'>;
  headers?: HeadersInit;
  signal?: AbortSignal | null;
  timeoutMs: number;
  allowEmptySuccess?: boolean;
  timeoutMessage?: (seconds: number) => string;
  networkErrorMessage?: string;
  failurePrefix?: string;
  nonJsonMessage?: string;
  invalidJsonMessage?: string;
  invalidEnvelopeMessage?: string;
  sessionExpiredFallbackMessage?: string;
  onResponseHeaders?: (headers: Headers) => void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function buildApiUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>,
  baseUrlOverride?: string,
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const apiPath = normalizedPath.startsWith(API_BASE)
    ? normalizedPath
    : `${API_BASE}${normalizedPath}`;

  const base =
    baseUrlOverride !== undefined ? normalizeServerBaseUrl(baseUrlOverride) : getServerBaseUrl();
  const fullPath = base ? `${base}${apiPath}` : apiPath;

  if (!query) return fullPath;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${fullPath}?${qs}` : fullPath;
}

export function attachAuthHeader(headers: Headers): boolean {
  if (headers.has('Authorization')) {
    return true;
  }
  const token = getAuthToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
    return true;
  }
  return false;
}

function extractEnvelopeError(
  payload: unknown,
  fallbackMessage: string,
  httpStatus: number,
): { message: string; code: number; errorCode?: string } {
  if (isApiErrorEnvelope(payload)) {
    const rawErrorCode =
      typeof payload.errorCode === 'string' && payload.errorCode.trim()
        ? payload.errorCode.trim()
        : undefined;
    const rawMessage = payload.message || fallbackMessage;
    return {
      message: translateErrorCode(rawErrorCode, rawMessage),
      code: payload.code,
      errorCode: rawErrorCode,
    };
  }
  if (isPlainRecord(payload)) {
    const rawMsg = payload.message;
    const rawCode = payload.code;
    const rawErrorCode =
      typeof payload.errorCode === 'string' && payload.errorCode.trim()
        ? payload.errorCode.trim()
        : undefined;
    const baseMessage = typeof rawMsg === 'string' && rawMsg.trim() ? rawMsg : fallbackMessage;
    const code = typeof rawCode === 'number' && rawCode !== API_SUCCESS_CODE ? rawCode : httpStatus;
    return {
      message: translateErrorCode(rawErrorCode, baseMessage),
      code,
      errorCode: rawErrorCode,
    };
  }
  return { message: fallbackMessage, code: httpStatus };
}

export function isAbortLikeError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const fallback = new Error('The operation was aborted.');
  fallback.name = 'AbortError';
  return fallback;
}

interface MergedAbortControl {
  signal: AbortSignal;
  didTimeout: () => boolean;
  wasExternallyAborted: () => boolean;
  cleanup: () => void;
}

function createMergedAbortControl(
  externalSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): MergedAbortControl {
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = Boolean(externalSignal?.aborted);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    wasExternallyAborted: () => externallyAborted || Boolean(externalSignal?.aborted),
    cleanup,
  };
}

function readJsonWithAbortSignal(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<unknown>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    response.json().then(
      (data) => {
        signal.removeEventListener('abort', onAbort);
        resolve(data);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function sleepWithAbortSignal(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function racePromiseWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal | null,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

const inFlightGetRequests = new Map<string, Promise<unknown>>();

/**
 * Shared HTTP fetch executor for JSON API calls (`apiRequest`) and multipart uploads (`apiUpload`).
 * Handles URL construction, auth headers, merged AbortSignal + timeout (covering BOTH headers AND
 * `response.json()` body reading), content-type validation, envelope verification, and idempotent
 * 401 session expiration notification.
 */
export async function executeFetch<T>(options: ExecuteFetchOptions): Promise<T> {
  const isEn = getLocale() === 'en-US';
  const {
    path,
    query,
    fetchInit,
    headers: customHeaders,
    signal: externalSignal,
    timeoutMs,
    allowEmptySuccess = false,
    timeoutMessage = (sec) =>
      isEn
        ? `Request timed out (${sec}s). Please try again later.`
        : `请求超时（${sec}秒），请稍后重试`,
    networkErrorMessage = isEn
      ? 'Network connection failed. Please check if the server is running.'
      : '网络连接失败，请检查后端服务是否启动',
    failurePrefix = isEn ? 'Request failed' : '请求失败',
    nonJsonMessage = isEn ? 'Server returned a non-JSON response' : '服务器返回了非 JSON 响应',
    invalidJsonMessage = isEn
      ? 'Server returned an invalid JSON response'
      : '服务器返回了无效的 JSON 响应',
    invalidEnvelopeMessage = isEn
      ? 'Server returned an invalid response envelope'
      : '服务器返回了非法的响应信封结构',
    sessionExpiredFallbackMessage = isEn
      ? 'Your session has expired. Please sign in again.'
      : '登录已过期，请重新登录',
    onResponseHeaders,
  } = options;

  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const url = buildApiUrl(path, query);
  const headers = new Headers(customHeaders);
  const hadToken = attachAuthHeader(headers);
  const abortControl = createMergedAbortControl(externalSignal, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        ...fetchInit,
        credentials: fetchInit.credentials ?? (isChromeExtension() ? 'omit' : 'include'),
        headers,
        signal: abortControl.signal,
      });
    } catch (err) {
      if (abortControl.didTimeout()) {
        const sec = Math.max(1, Math.round(timeoutMs / 1000));
        throw new ApiError(timeoutMessage(sec), 408, 408);
      }
      if (abortControl.wasExternallyAborted() || isAbortLikeError(err)) {
        throw isAbortLikeError(err) ? err : createAbortError();
      }
      throw new ApiError(networkErrorMessage, 0, 0);
    }

    if (allowEmptySuccess && (response.status === 204 || response.status === 205)) {
      onResponseHeaders?.(response.headers);
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
        notifySessionExpired(sessionExpiredFallbackMessage);
      }
      if (allowEmptySuccess && response.ok && response.headers.get('content-length') === '0') {
        return undefined as T;
      }
      if (!response.ok) {
        throw new ApiError(`${failurePrefix} (HTTP ${response.status})`, response.status);
      }
      throw new ApiError(nonJsonMessage, response.status);
    }

    let payload: unknown;
    try {
      payload = await readJsonWithAbortSignal(response, abortControl.signal);
    } catch (err) {
      if (abortControl.didTimeout()) {
        const sec = Math.max(1, Math.round(timeoutMs / 1000));
        throw new ApiError(timeoutMessage(sec), 408, 408);
      }
      if (abortControl.wasExternallyAborted() || isAbortLikeError(err)) {
        throw isAbortLikeError(err) ? err : createAbortError();
      }
      if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
        notifySessionExpired(sessionExpiredFallbackMessage);
      }
      throw new ApiError(
        response.ok ? invalidJsonMessage : `${failurePrefix} (HTTP ${response.status})`,
        response.status,
      );
    }

    if (!response.ok || !isApiSuccessEnvelope<T>(payload)) {
      const fallback = response.ok
        ? invalidEnvelopeMessage
        : `${failurePrefix} (HTTP ${response.status})`;
      const {
        message: errMsg,
        code: errCode,
        errorCode,
      } = extractEnvelopeError(payload, fallback, response.status);
      if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
        notifySessionExpired(errMsg);
      }
      throw new ApiError(errMsg, response.status, errCode, errorCode);
    }

    onResponseHeaders?.(response.headers);
    return payload.data;
  } finally {
    abortControl.cleanup();
  }
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    body,
    query,
    headers: customHeaders,
    signal,
    timeoutMs = DEFAULT_API_TIMEOUT_MS,
    retryOnNetworkError = true,
    retryDelayMs = DEFAULT_GET_RETRY_DELAY_MS,
    dedupe = false,
    onResponseHeaders,
    ...rest
  } = options;

  const headers = new Headers(customHeaders);
  if (body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const method = (rest.method ?? 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' && body === undefined;
  const allowSingleRetry = isIdempotentGet && retryOnNetworkError;

  const runWithRetry = async (attemptSignal?: AbortSignal | null): Promise<T> => {
    try {
      return await executeFetch<T>({
        path,
        query,
        headers,
        signal: attemptSignal,
        timeoutMs,
        allowEmptySuccess: true,
        onResponseHeaders,
        fetchInit: {
          ...rest,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        },
      });
    } catch (err) {
      const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const canRetry =
        allowSingleRetry &&
        !isBrowserOffline &&
        !attemptSignal?.aborted &&
        err instanceof ApiError &&
        err.status === 0;
      if (!canRetry) {
        throw err;
      }
      await sleepWithAbortSignal(retryDelayMs, attemptSignal);
      return executeFetch<T>({
        path,
        query,
        headers,
        signal: attemptSignal,
        timeoutMs,
        allowEmptySuccess: true,
        onResponseHeaders,
        fetchInit: {
          ...rest,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        },
      });
    }
  };

  if (isIdempotentGet && dedupe) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const dedupeKey = `GET:${buildApiUrl(path, query)}:epoch=${sessionEpoch}`;
    let shared = inFlightGetRequests.get(dedupeKey) as Promise<T> | undefined;
    if (!shared) {
      // Do not bind a single caller's AbortSignal to the shared fetch so aborting one caller
      // never cancels sibling callers awaiting the same in-flight GET request.
      shared = runWithRetry(undefined).finally(() => {
        if (inFlightGetRequests.get(dedupeKey) === shared) {
          inFlightGetRequests.delete(dedupeKey);
        }
      });
      inFlightGetRequests.set(dedupeKey, shared);
    }
    return racePromiseWithAbortSignal(shared, signal);
  }

  return runWithRetry(signal);
}

export async function apiUpload<T>(
  path: string,
  formData: FormData,
  options: UploadRequestOptions = {},
): Promise<T> {
  const { signal, timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS } = options;
  const isEn = getLocale() === 'en-US';

  return executeFetch<T>({
    path,
    signal,
    timeoutMs,
    allowEmptySuccess: false,
    fetchInit: {
      method: 'POST',
      body: formData,
    },
    timeoutMessage: (sec) =>
      isEn
        ? `File upload timed out (${sec}s). Please try again later.`
        : `文件上传超时（${sec}秒），请稍后重试`,
    networkErrorMessage: isEn
      ? 'File upload failed. Please check your network connection.'
      : '文件上传失败，请检查网络连接',
    failurePrefix: isEn ? 'File upload failed' : '文件上传失败',
    nonJsonMessage: isEn
      ? 'Server returned a non-JSON upload response'
      : '服务器返回了非 JSON 上传响应',
    invalidJsonMessage: isEn
      ? 'Server returned an invalid upload JSON response'
      : '服务器返回了无效的上传 JSON 响应',
    invalidEnvelopeMessage: isEn
      ? 'Server returned an invalid upload response structure'
      : '服务器返回了非法的上传响应结构',
    sessionExpiredFallbackMessage: isEn
      ? 'Your session has expired. Please sign in again before uploading.'
      : '登录已过期，请重新登录后再上传',
  });
}
