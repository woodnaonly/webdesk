import {
  ApiError,
  attachAuthHeader,
  buildApiUrl,
  isAbortLikeError,
  notifySessionExpired,
  shouldTriggerSessionExpired,
} from './client.ts';
import { isChromeExtension } from '../utils/extensionBridge.ts';

export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 60_000;

export interface SseStreamOptions {
  path: string;
  method?: string;
  body?: unknown;
  headers?: HeadersInit;
  signal?: AbortSignal;
  idleTimeoutMs?: number;
  errorFallbackPrefix?: string;
  idleTimeoutMessage?: string;
  /**
   * Invoked for each non-empty `data:` payload (excluding `[DONE]`).
   * Return `true` to stop consuming the stream early and cancel the underlying reader.
   */
  onData: ((data: string) => boolean | undefined) | ((data: string) => void);
  /**
   * Optional handler when the server returns a non-streaming `application/json` response.
   */
  onJsonResponse?: (payload: unknown, status: number) => void;
  onDone?: () => void;
  onError?: (err: Error) => void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractSseErrorMessage(payload: unknown, fallback: string): string {
  if (!isPlainRecord(payload)) return fallback;
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message;
  }
  if (
    isPlainRecord(payload.error) &&
    typeof payload.error.message === 'string' &&
    payload.error.message.trim()
  ) {
    return payload.error.message;
  }
  return fallback;
}

/**
 * Low-level Server-Sent Events (SSE) fetch client.
 * Handles auth header attachment, HTTP error + 401 session expiration handling,
 * UTF-8 incremental streaming decoding, per-chunk idle timeout, and explicit
 * `reader.cancel()` on early `data: [DONE]` termination to release the underlying connection.
 */
export async function streamSseRequest(options: SseStreamOptions): Promise<void> {
  const {
    path,
    method = 'POST',
    body,
    headers: customHeaders,
    signal,
    idleTimeoutMs = DEFAULT_SSE_IDLE_TIMEOUT_MS,
    errorFallbackPrefix = '流式请求失败',
    idleTimeoutMessage = `响应超时（${Math.max(1, Math.round(idleTimeoutMs / 1000))}秒无新数据），请重试`,
    onData,
    onJsonResponse,
    onDone,
    onError,
  } = options;

  const url = buildApiUrl(path);
  const streamController = new AbortController();
  let userAborted = Boolean(signal?.aborted);
  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  const finishDone = () => {
    if (!settled) {
      settled = true;
      onDone?.();
    }
  };

  const finishError = (err: Error) => {
    if (!settled) {
      settled = true;
      onError?.(err);
    }
  };

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const resetIdleTimer = () => {
    clearIdleTimer();
    if (idleTimeoutMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      streamController.abort();
    }, idleTimeoutMs);
  };

  const onExternalAbort = () => {
    userAborted = true;
    streamController.abort();
  };

  if (signal) {
    if (signal.aborted) {
      finishDone();
      return;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const processSseLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return false;
    if (!line.startsWith('data:')) return false;

    const dataStr = line.slice(5).trim();
    if (!dataStr) return false;
    if (dataStr === '[DONE]') {
      return true;
    }

    return onData(dataStr) === true;
  };

  try {
    const headers = new Headers(customHeaders);
    if (body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (!headers.has('Accept')) {
      headers.set('Accept', 'text/event-stream');
    }
    const hadToken = attachAuthHeader(headers);

    resetIdleTimer();
    const response = await fetch(url, {
      method,
      credentials: isChromeExtension() ? 'omit' : 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: streamController.signal,
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      let message = `${errorFallbackPrefix} (HTTP ${response.status})`;
      if (contentType.includes('application/json')) {
        try {
          const errJson: unknown = await response.json();
          message = extractSseErrorMessage(errJson, message);
        } catch {
          // keep default message
        }
      }
      if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
        notifySessionExpired(message);
      }
      throw new ApiError(message, response.status);
    }

    if (contentType.includes('application/json') && onJsonResponse) {
      const json: unknown = await response.json();
      onJsonResponse(json, response.status);
      finishDone();
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new ApiError('浏览器不支持流式响应读取', 500);
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let doneSignaled = false;

    try {
      while (true) {
        resetIdleTimer();
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          if (processSseLine(rawLine)) {
            doneSignaled = true;
            break;
          }
        }
        if (doneSignaled) {
          void reader.cancel().catch(() => {});
          break;
        }
      }

      if (!doneSignaled) {
        // Flush any trailing multi-byte UTF-8 bytes and parse residual SSE buffer
        buffer += decoder.decode();
        if (buffer.trim()) {
          const trailingLines = buffer.split(/\r?\n/);
          for (const rawLine of trailingLines) {
            if (processSseLine(rawLine)) {
              break;
            }
          }
        }
      }
    } catch (streamErr) {
      void reader.cancel().catch(() => {});
      throw streamErr;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release errors
      }
    }

    finishDone();
  } catch (err) {
    if (idleTimedOut) {
      finishError(new ApiError(idleTimeoutMessage, 408));
      return;
    }
    if (userAborted || isAbortLikeError(err)) {
      finishDone();
      return;
    }
    finishError(err instanceof Error ? err : new Error(errorFallbackPrefix));
  } finally {
    clearIdleTimer();
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
