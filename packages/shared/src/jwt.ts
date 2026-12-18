/**
 * Zero-DOM, zero-dependency JWT payload & expiration (`exp`) preflight utilities
 * shared across Web frontend and Chrome MV3 Extension contexts.
 *
 * NOTE: These helpers only decode the unverified JWT payload for client-side UI hints
 * and preflight checks. Cryptographic signature verification always happens on the backend.
 */

export interface JwtPayloadClaims {
  exp?: number;
  iat?: number;
  nbf?: number;
  sub?: string;
  jti?: string;
  [key: string]: unknown;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64UrlToUtf8(segment: string): string | null {
  if (!segment || !/^[A-Za-z0-9_-]+={0,2}$/.test(segment)) {
    return null;
  }

  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);

  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(padded[i]);
    const c2 = BASE64_ALPHABET.indexOf(padded[i + 1]);
    const c3 = padded[i + 2] === '=' ? -1 : BASE64_ALPHABET.indexOf(padded[i + 2]);
    const c4 = padded[i + 3] === '=' ? -1 : BASE64_ALPHABET.indexOf(padded[i + 3]);

    if (
      c1 < 0 ||
      c2 < 0 ||
      (padded[i + 2] !== '=' && c3 < 0) ||
      (padded[i + 3] !== '=' && c4 < 0)
    ) {
      return null;
    }

    const triple = (c1 << 18) | (c2 << 12) | (Math.max(c3, 0) << 6) | Math.max(c4, 0);
    bytes.push((triple >>> 16) & 0xff);
    if (padded[i + 2] !== '=') {
      bytes.push((triple >>> 8) & 0xff);
    }
    if (padded[i + 3] !== '=') {
      bytes.push(triple & 0xff);
    }
  }

  // Decode UTF-8 bytes without requiring DOM/Node globals
  const TextDecoderCtor = (
    globalThis as unknown as {
      TextDecoder?: new (
        label?: string,
        options?: { fatal?: boolean },
      ) => {
        decode: (input: Uint8Array) => string;
      };
    }
  ).TextDecoder;

  if (typeof TextDecoderCtor === 'function') {
    try {
      return new TextDecoderCtor('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    } catch {
      return null;
    }
  }

  let result = '';
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      result += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80) return null;
      result += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      result += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      result += String.fromCodePoint(cp);
    } else {
      return null;
    }
  }
  return result;
}

/**
 * Decode the JSON payload claims of a compact JWS (`header.payload.signature`) without verifying the signature.
 * Returns `null` if the token is missing, malformed, or not a JSON object.
 */
export function decodeJwtPayload(token: string | undefined | null): JwtPayloadClaims | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed) return null;

  const parts = trimmed.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null;
  }

  const decoded = decodeBase64UrlToUtf8(parts[1]);
  if (!decoded) return null;

  try {
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as JwtPayloadClaims;
  } catch {
    return null;
  }
}

/**
 * Extract the numeric `exp` (Unix timestamp in seconds, per RFC 7519) from a JWT.
 * Returns `null` if the token is invalid or lacks a finite numeric `exp` claim.
 */
export function decodeJwtExp(token: string | undefined | null): number | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
}

/**
 * Extract the numeric `iat` (issued-at Unix timestamp in seconds, per RFC 7519) from a JWT.
 * Returns `null` if the token is invalid or lacks a finite numeric `iat` claim.
 */
export function decodeJwtIat(token: string | undefined | null): number | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  return typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : null;
}

/**
 * Determine whether an active session window `[iatSec, expSec]` has crossed the sliding
 * renewal threshold (half of its lifetime elapsed, or <= 24h remaining for multi-day sessions).
 * Returns `false` if already expired (callers should let auth verification handle expiration).
 */
export function shouldRefreshSessionWindow(
  iatSec: number | null | undefined,
  expSec: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (typeof expSec !== 'number' || !Number.isFinite(expSec)) {
    return false;
  }
  const nowSec = nowMs / 1000;
  const remaining = expSec - nowSec;
  if (remaining <= 0) {
    return false;
  }
  if (typeof iatSec === 'number' && Number.isFinite(iatSec) && expSec > iatSec) {
    const ttl = expSec - iatSec;
    return remaining <= ttl / 2 || (ttl > 86_400 && remaining <= 86_400);
  }
  return remaining <= 86_400;
}

/**
 * Determine whether a local JWT should be silently refreshed via `POST /api/v1/auth/refresh`.
 * Mirrors the backend sliding-session policy:
 * - Returns `false` if missing, malformed, or already expired.
 * - Returns `true` for legacy tokens lacking a `sid` claim so they upgrade to tracked sessions.
 * - Returns `true` once half the token lifetime has elapsed (or <= 24h remaining on multi-day tokens).
 */
export function shouldRefreshJwt(
  token: string | undefined | null,
  nowMs: number = Date.now(),
): boolean {
  const payload = decodeJwtPayload(token);
  if (!payload) return false;
  const exp = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  if (exp === null) return false;
  const nowSec = nowMs / 1000;
  if (exp <= nowSec) return false;

  const sid = typeof payload.sid === 'string' ? payload.sid.trim() : '';
  if (!sid) return true;

  const iat = typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : null;
  return shouldRefreshSessionWindow(iat, exp, nowMs);
}

/**
 * Determine whether a JWT is expired (or within `skewSeconds` of expiring) for client-side preflight checks.
 * Fails closed (`true`) when the token is empty, malformed, or missing a valid `exp` claim.
 */
export function isJwtExpired(
  token: string | undefined | null,
  skewSeconds: number = 30,
  nowMs: number = Date.now(),
): boolean {
  const exp = decodeJwtExp(token);
  if (exp === null) return true;
  const safeSkew = Number.isFinite(skewSeconds) ? Math.max(0, skewSeconds) : 0;
  const nowSec = nowMs / 1000;
  return exp <= nowSec + safeSkew;
}
