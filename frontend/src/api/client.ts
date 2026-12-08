import type { ApiErrorResponse, ApiResponse, HealthData } from '@/types';
import {
  getAuthToken,
  getServerBaseUrl,
  normalizeServerBaseUrl,
  setAuthToken,
} from '@/utils/extensionBridge';

const API_BASE = '/api/v1';

export type SessionExpiredHandler = (message?: string) => void;

let sessionExpiredHandler: SessionExpiredHandler | null = null;

export function registerSessionExpiredHandler(handler: SessionExpiredHandler | null): void {
  sessionExpiredHandler = handler;
}

export function isAuthFlowPath(path: string): boolean {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const stripped = normalized.startsWith(API_BASE)
    ? normalized.slice(API_BASE.length)
    : normalized;
  return stripped.startsWith('/auth/');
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

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, query, headers: customHeaders, ...rest } = options;
  const url = buildApiUrl(path, query);

  const headers = new Headers(customHeaders);
  if (body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const hadToken = attachAuthHeader(headers);

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      credentials: 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('网络连接失败，请检查后端服务是否启动', 0, 0);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (response.status === 401 && hadToken && !isAuthFlowPath(path)) {
      notifySessionExpired('登录已过期，请重新登录');
    }
    if (!response.ok) {
      throw new ApiError(`请求失败 (HTTP ${response.status})`, response.status);
    }
    throw new ApiError('服务器返回了非 JSON 响应', response.status);
  }

  const payload = (await response.json()) as ApiResponse<T> | ApiErrorResponse;

  if (!response.ok || payload.code !== 0) {
    const errMsg = payload.message || `请求失败 (HTTP ${response.status})`;
    if (response.status === 401 && hadToken && !isAuthFlowPath(path)) {
      notifySessionExpired(errMsg);
    }
    throw new ApiError(errMsg, response.status, payload.code ?? response.status);
  }

  return (payload as ApiResponse<T>).data;
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const url = buildApiUrl(path);
  const headers = new Headers();
  const hadToken = attachAuthHeader(headers);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: formData,
    });
  } catch {
    throw new ApiError('文件上传失败，请检查网络连接', 0, 0);
  }

  let payload: ApiResponse<T> | ApiErrorResponse;
  try {
    payload = (await response.json()) as ApiResponse<T> | ApiErrorResponse;
  } catch {
    if (response.status === 401 && hadToken && !isAuthFlowPath(path)) {
      notifySessionExpired('登录已过期，请重新登录后再上传');
    }
    throw new ApiError(`文件上传失败 (HTTP ${response.status})`, response.status);
  }

  if (!response.ok || payload.code !== 0) {
    const errMsg = payload.message || `文件上传失败 (HTTP ${response.status})`;
    if (response.status === 401 && hadToken && !isAuthFlowPath(path)) {
      notifySessionExpired(errMsg);
    }
    throw new ApiError(errMsg, response.status, payload.code ?? response.status);
  }

  return (payload as ApiResponse<T>).data;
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
      credentials: 'include',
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

    const payload = (await response.json()) as ApiResponse<HealthData>;
    if (payload?.code !== 0 || payload?.data?.status !== 'ok') {
      return {
        ok: false,
        latencyMs,
        error: payload?.message || '响应不是有效的 WebDesk 健康检查结果',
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
