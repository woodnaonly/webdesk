/**
 * Zero-DOM cross-workspace server health probe & fallback icon text utilities.
 * Allows Chrome/Firefox extension Popup & Options pages to probe WebDesk backends
 * without importing private modules from `frontend/src`.
 */
import { API_BASE_PATH, isApiErrorEnvelope, isApiSuccessEnvelope } from './constants.ts';
import type { HealthData } from './types/api.ts';
import { extractWebHostname, normalizeServerBaseUrl } from './urlSecurity.ts';

export interface ServerConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  version?: string;
  error?: string;
}

interface MinimalAbortController {
  readonly signal: unknown;
  abort(): void;
}

interface MinimalResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

type MinimalFetch = (
  input: string,
  init?: {
    method?: string;
    credentials?: string;
    headers?: Record<string, string>;
    signal?: unknown;
  },
) => Promise<MinimalResponse>;

type MinimalTimerSet = (cb: () => void, ms: number) => unknown;
type MinimalTimerClear = (id: unknown) => void;

function nowMs(): number {
  const perf = (globalThis as unknown as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

export function getFallbackIconText(name: string, url?: string): string {
  const clean = name.trim();
  if (clean) {
    if (/^[\u4e00-\u9fff]/.test(clean)) {
      return clean.slice(0, 2);
    }
    const words = clean.split(/[\s\-_]+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0][0]}${words[1][0]}`.toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }
  if (url) {
    const domain = extractWebHostname(url);
    return domain.slice(0, 2).toUpperCase();
  }
  return 'WD';
}

/**
 * Test connectivity to a WebDesk backend server URL via `GET {baseUrl}/api/v1/health`.
 */
export async function testServerConnection(
  baseUrl: string,
  timeoutMs = 5000,
): Promise<ServerConnectionTestResult> {
  const normalized = normalizeServerBaseUrl(baseUrl);
  const url = `${normalized}${API_BASE_PATH}/health`;
  const startedAt = nowMs();

  const g = globalThis as unknown as {
    fetch?: MinimalFetch;
    AbortController?: new () => MinimalAbortController;
    setTimeout?: MinimalTimerSet;
    clearTimeout?: MinimalTimerClear;
  };

  if (typeof g.fetch !== 'function') {
    return {
      ok: false,
      latencyMs: 1,
      error: '当前运行环境不支持 fetch 请求',
    };
  }

  const controller = typeof g.AbortController === 'function' ? new g.AbortController() : null;
  const timer =
    controller && typeof g.setTimeout === 'function'
      ? g.setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await g.fetch(url, {
      method: 'GET',
      credentials: 'omit',
      signal: controller?.signal,
    });
    const latencyMs = Math.max(1, Math.round(nowMs() - startedAt));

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
      const msg = isApiErrorEnvelope(payload)
        ? payload.message
        : '响应不是有效的 WebDesk 健康检查结果';
      return {
        ok: false,
        latencyMs,
        error: msg,
      };
    }

    return {
      ok: true,
      latencyMs,
      version: payload.data.version,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(nowMs() - startedAt));
    const isTimeout = isAbortLikeError(err);
    const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
    return {
      ok: false,
      latencyMs,
      error: isTimeout
        ? `连接超时（${timeoutSeconds}秒），请检查服务器地址或网络`
        : '无法连接到服务器，请确认后端已启动且地址正确',
    };
  } finally {
    if (timer !== null && typeof g.clearTimeout === 'function') {
      g.clearTimeout(timer);
    }
  }
}

/**
 * Best-effort remote session revocation (`POST {baseUrl}/api/v1/auth/logout`) shared
 * between Web frontend and Chrome/Firefox MV3 extension contexts.
 * Returns `true` only when the server explicitly acknowledges revocation (2xx) or
 * confirms the token is already unauthorized/revoked (401). Network errors and 5xx/4xx
 * failures return `false` so callers never falsely claim remote logout succeeded.
 */
export async function revokeRemoteSessionBestEffort(
  serverBaseUrl: string,
  token: string | null | undefined,
  timeoutMs = 4000,
): Promise<boolean> {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) return false;

  const normalized = normalizeServerBaseUrl(serverBaseUrl);
  if (!normalized) return false;

  const g = globalThis as unknown as {
    fetch?: MinimalFetch;
    AbortController?: new () => MinimalAbortController;
    setTimeout?: MinimalTimerSet;
    clearTimeout?: MinimalTimerClear;
  };
  if (typeof g.fetch !== 'function') return false;

  const controller = typeof g.AbortController === 'function' ? new g.AbortController() : null;
  const timer =
    controller && typeof g.setTimeout === 'function'
      ? g.setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await g.fetch(`${normalized}${API_BASE_PATH}/auth/logout`, {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
      },
      signal: controller?.signal,
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  } finally {
    if (timer !== null && typeof g.clearTimeout === 'function') {
      g.clearTimeout(timer);
    }
  }
}
