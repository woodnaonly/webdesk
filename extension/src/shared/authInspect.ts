/**
 * Popup & Options Auth Token Inspection & Extension Origin Info Helpers.
 * Kept decoupled from Service Worker chunks so SW never bundles JWT decoding or Options copy.
 */
import type { AppLocale } from '@webdesk/shared/contracts';
import { decodeJwtExp, decodeJwtPayload, isJwtExpired } from '@webdesk/shared/jwt';

export { decodeJwtPayload };

export interface ExtensionOriginInfo {
  protocol: 'chrome-extension:' | 'moz-extension:' | 'other';
  isFirefox: boolean;
  /** The Origin host token required by backend `ALLOWED_EXTENSION_IDS` (UUID on Firefox, 32-char ID on Chromium). */
  originId: string;
  /** Raw `runtime.id` (e.g. `webdesk@dyos.top` on Firefox or 32-char ID on Chromium). */
  runtimeId: string;
  /** True when `originId` is a per-profile UUID distinct from `runtimeId` (Firefox). */
  usesPerProfileUuid: boolean;
  /** Protocol-aware keyboard shortcut configuration hint. */
  shortcutGuideText: string;
}

export interface ExtensionRuntimeOriginApi {
  runtime?: {
    id?: string;
    getURL?: (path: string) => string;
  };
}

export function resolveExtensionOriginInfo(
  api: ExtensionRuntimeOriginApi | null,
  locale: AppLocale = 'zh-CN',
): ExtensionOriginInfo {
  const isEn = locale === 'en-US';
  const runtimeId = typeof api?.runtime?.id === 'string' ? api.runtime.id.trim() : '';

  if (typeof api?.runtime?.getURL === 'function') {
    try {
      const parsed = new URL(api.runtime.getURL(''));
      if (parsed.protocol === 'moz-extension:') {
        const originId = parsed.hostname.trim();
        return {
          protocol: 'moz-extension:',
          isFirefox: true,
          originId,
          runtimeId,
          usesPerProfileUuid: Boolean(originId && originId !== runtimeId),
          shortcutGuideText: isEn
            ? 'Customize shortcuts in Firefox Add-ons (about:addons → Gear icon → Manage Extension Shortcuts)'
            : '可在 Firefox 扩展管理页（about:addons → 右上角齿轮 → 管理扩展快捷键）自定义快捷键',
        };
      }
      if (parsed.protocol === 'chrome-extension:') {
        const originId = parsed.hostname.trim() || runtimeId;
        return {
          protocol: 'chrome-extension:',
          isFirefox: false,
          originId,
          runtimeId,
          usesPerProfileUuid: false,
          shortcutGuideText: isEn
            ? 'Customize shortcuts at chrome://extensions/shortcuts (or edge://extensions/shortcuts on Edge)'
            : '可在 chrome://extensions/shortcuts（Edge 为 edge://extensions/shortcuts）自定义快捷键',
        };
      }
    } catch {
      // Fall through to protocol-agnostic fallback
    }
  }

  return {
    protocol: 'other',
    isFirefox: false,
    originId: runtimeId,
    runtimeId,
    usesPerProfileUuid: false,
    shortcutGuideText: isEn
      ? 'Customize shortcuts in your browser extension settings'
      : '可在浏览器扩展管理页的「快捷键设置」中自定义快捷键',
  };
}

export type AuthTokenState = 'none' | 'valid' | 'expired' | 'invalid';

export function getJwtExpiryMs(token: string): number | null {
  const exp = decodeJwtExp(token);
  if (exp === null) return null;
  return exp * 1000;
}

/**
 * Inspect local JWT expiration without network round-trips using `@webdesk/shared`
 * fail-closed JWT helpers (`decodeJwtExp` / `isJwtExpired`).
 */
export function inspectAuthTokenState(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  skewSeconds: number = 0,
): AuthTokenState {
  if (typeof token !== 'string' || !token.trim()) {
    return 'none';
  }
  const exp = decodeJwtExp(token);
  if (exp === null) {
    return 'invalid';
  }
  return isJwtExpired(token, skewSeconds, nowMs) ? 'expired' : 'valid';
}
