import {
  API_BASE_PATH,
  API_SUCCESS_CODE,
  isApiErrorEnvelope,
  isApiSuccessEnvelope,
} from '@webdesk/shared';
import type { ApiErrorResponse, HealthData } from '../types/index.ts';
import {
  getAuthToken,
  getServerBaseUrl,
  isChromeExtension,
  normalizeServerBaseUrl,
  setAuthToken,
} from '../utils/extensionBridge.ts';

const API_BASE = API_BASE_PATH;

export const DEFAULT_API_TIMEOUT_MS = 15_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

export type SessionExpiredHandler = (message?: string) => void;
export type SessionAuthStatusGetter = () => boolean;

let sessionExpiredHandler: SessionExpiredHandler | null = null;
let sessionAuthStatusGetter: SessionAuthStatusGetter = () => false;

export function registerSessionExpiredHandler(handler: SessionExpiredHandler | null): void {
  sessionExpiredHandler = handler;
}

export function registerSessionAuthStatusGetter(getter: SessionAuthStatusGetter | null): void {
  sessionAuthStatusGetter = getter ?? (() => false);
}

export function isSessionAuthenticated(): boolean {
  return sessionAuthStatusGetter();
}

export function isAuthFlowPath(path: string): boolean {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const stripped = normalized.startsWith(API_BASE)
    ? normalized.slice(API_BASE.length)
    : normalized;
  return stripped.startsWith('/auth/');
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

export function notifySessionExpired(message?: string): void {
  setAuthToken(null);
  sessionExpiredHandler?.(message);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: number;

  constructor(message: string, status: number, code: number = status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Request timeout in milliseconds (default: 15000ms; pass 0 to disable). */
  timeoutMs?: number;
}

export interface UploadRequestOptions {
  signal?: AbortSignal | null;
  /** Upload timeout in milliseconds (default: 60000ms; pass 0 to disable). */
  timeoutMs?: number;
}

export interface ServerConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  version?: string;
  error?: string;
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
    baseUrlOverride !== undefined
      ? normalizeServerBaseUrl(baseUrlOverride)
      : getServerBaseUrl();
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

function attachAuthHeader(headers: Headers): boolean {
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
): { message: string; code: number } {
  if (isApiErrorEnvelope(payload)) {
    return {
      message: payload.message || fallbackMessage,
      code: payload.code,
    };
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rec = payload as Partial<ApiErrorResponse>;
    const message =
      typeof rec.message === 'string' && rec.message.trim() ? rec.message : fallbackMessage;
    const code =
      typeof rec.code === 'number' && rec.code !== API_SUCCESS_CODE ? rec.code : httpStatus;
    return { message, code };
  }
  return { message: fallbackMessage, code: httpStatus };
}

function isAbortLikeError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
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

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    body,
    query,
    headers: customHeaders,
    signal: externalSignal,
    timeoutMs = DEFAULT_API_TIMEOUT_MS,
    ...rest
  } = options;
  const url = buildApiUrl(path, query);

  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const headers = new Headers(customHeaders);
  if (body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const hadToken = attachAuthHeader(headers);
  const abortControl = createMergedAbortControl(externalSignal, timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      credentials: rest.credentials ?? (isChromeExtension() ? 'omit' : 'include'),
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: abortControl.signal,
    });
  } catch (err) {
    if (abortControl.didTimeout()) {
      const sec = Math.max(1, Math.round(timeoutMs / 1000));
      throw new ApiError(`请求超时（${sec}秒），请稍后重试`, 408, 408);
    }
    if (abortControl.wasExternallyAborted() || isAbortLikeError(err)) {
      throw isAbortLikeError(err) ? err : createAbortError();
    }
    throw new ApiError('网络连接失败，请检查后端服务是否启动', 0, 0);
  } finally {
    abortControl.cleanup();
  }

  // Safely support HTTP 204 No Content (and empty 205 Reset Content) responses
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
      notifySessionExpired('登录已过期，请重新登录');
    }
    if (response.ok && response.headers.get('content-length') === '0') {
      return undefined as T;
    }
    if (!response.ok) {
      throw new ApiError(`请求失败 (HTTP ${response.status})`, response.status);
    }
    throw new ApiError('服务器返回了非 JSON 响应', response.status);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
      notifySessionExpired('登录已过期，请重新登录');
    }
    throw new ApiError(
      response.ok ? '服务器返回了无效的 JSON 响应' : `请求失败 (HTTP ${response.status})`,
      response.status,
    );
  }

  if (!response.ok || !isApiSuccessEnvelope<T>(payload)) {
    const fallback = response.ok
      ? '服务器返回了非法的响应信封结构'
      : `请求失败 (HTTP ${response.status})`;
    const { message: errMsg, code: errCode } = extractEnvelopeError(
      payload,
      fallback,
      response.status,
    );
    if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
      notifySessionExpired(errMsg);
    }
    throw new ApiError(errMsg, response.status, errCode);
  }

  return payload.data;
}

export async function apiUpload<T>(
  path: string,
  formData: FormData,
  options: UploadRequestOptions = {},
): Promise<T> {
  const { signal: externalSignal, timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS } = options;
  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const url = buildApiUrl(path);
  const headers = new Headers();
  const hadToken = attachAuthHeader(headers);
  const abortControl = createMergedAbortControl(externalSignal, timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      credentials: isChromeExtension() ? 'omit' : 'include',
      headers,
      body: formData,
      signal: abortControl.signal,
    });
  } catch (err) {
    if (abortControl.didTimeout()) {
      const sec = Math.max(1, Math.round(timeoutMs / 1000));
      throw new ApiError(`文件上传超时（${sec}秒），请稍后重试`, 408, 408);
    }
    if (abortControl.wasExternallyAborted() || isAbortLikeError(err)) {
      throw isAbortLikeError(err) ? err : createAbortError();
    }
    throw new ApiError('文件上传失败，请检查网络连接', 0, 0);
  } finally {
    abortControl.cleanup();
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
      notifySessionExpired('登录已过期，请重新登录后再上传');
    }
    throw new ApiError(`文件上传失败 (HTTP ${response.status})`, response.status);
  }

  if (!response.ok || !isApiSuccessEnvelope<T>(payload)) {
    const fallback = response.ok
      ? '服务器返回了非法的上传响应结构'
      : `文件上传失败 (HTTP ${response.status})`;
    const { message: errMsg, code: errCode } = extractEnvelopeError(
      payload,
      fallback,
      response.status,
    );
    if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
      notifySessionExpired(errMsg);
    }
    throw new ApiError(errMsg, response.status, errCode);
  }

  return payload.data;
}

/**
 * Test connectivity to a WebDesk backend server URL via `GET {baseUrl}/api/v1/health`.
 */
export async function testServerConnection(baseUrl: string): Promise<ServerConnectionTestResult> {
  const normalized = normalizeServerBaseUrl(baseUrl);
  const url = buildApiUrl('/health', undefined, normalized);
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
    });
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    );

    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        error: `服务器返回异常状态码 (HTTP ${response.status})`,
      };
    }

    const payload: unknown = await response.json();
    if (
      !isApiSuccessEnvelope<HealthData>(payload) ||
      !payload.data ||
      typeof payload.data !== 'object' ||
      payload.data.status !== 'ok'
    ) {
      const errInfo = extractEnvelopeError(
        payload,
        '响应不是有效的 WebDesk 健康检查结果',
        response.status,
      );
      return {
        ok: false,
        latencyMs,
        error: errInfo.message,
      };
    }

    return {
      ok: true,
      latencyMs,
      version: payload.data.version,
    };
  } catch (err) {
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    );
    const isTimeout = (err as { name?: string })?.name === 'AbortError';
    return {
      ok: false,
      latencyMs,
      error: isTimeout ? '连接超时（5秒），请检查服务器地址或网络' : '无法连接到服务器，请确认后端已启动且地址正确',
    };
  } finally {
    clearTimeout(timer);
  }
}
