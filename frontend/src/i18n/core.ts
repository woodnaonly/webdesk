import {
  type AppLocale,
  chromeStorageLocalSetAsync,
  EXTENSION_STORAGE_KEYS,
  isChromeExtensionRuntime,
  normalizeAppLocale,
  SUPPORTED_LOCALES,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import { enUS } from './en-US.ts';
import { translateApiErrorCode } from './errorCodes.ts';
import { type I18nDictionary, type I18nKey, zhCN } from './zh-CN.ts';

export {
  type AppLocale,
  type I18nDictionary,
  type I18nKey,
  SUPPORTED_LOCALES,
  translateApiErrorCode,
};

export const LOCALE_STORAGE_KEY = WEB_STORAGE_KEYS.LOCALE;

const DICTIONARIES: Record<AppLocale, I18nDictionary> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

function isAutomatedTestRuntime(): boolean {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
    if (metaEnv?.MODE === 'test' || metaEnv?.VITEST === true) {
      return true;
    }
  } catch {
    // ignore
  }
  if (typeof process !== 'undefined') {
    if (process.env?.VITEST || process.env?.NODE_ENV === 'test' || process.env?.NODE_TEST_CONTEXT) {
      return true;
    }
    if (
      (Array.isArray(process.execArgv) && process.execArgv.includes('--test')) ||
      (Array.isArray(process.argv) && process.argv.includes('--test'))
    ) {
      return true;
    }
  }
  if (
    typeof navigator !== 'undefined' &&
    /HappyDOM|jsdom|Node\.js/i.test(navigator.userAgent ?? '')
  ) {
    return true;
  }
  return false;
}

export function detectLocaleFromNavigator(languageOverride?: string): AppLocale {
  const candidate =
    languageOverride !== undefined
      ? languageOverride
      : typeof navigator !== 'undefined'
        ? navigator.language || navigator.languages?.[0] || ''
        : '';
  if (!candidate.trim()) return 'zh-CN';
  return normalizeAppLocale(candidate);
}

function readPersistedLocale(): AppLocale | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (typeof raw === 'string' && raw.trim()) {
      return normalizeAppLocale(raw);
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

const DOCUMENT_TITLES: Record<AppLocale, string> = {
  'zh-CN': 'WebDesk - 云桌面',
  'en-US': 'WebDesk - Cloud Desktop',
};

function syncDocumentLocaleAttributes(locale: AppLocale): void {
  if (typeof document === 'undefined') return;
  if (document.documentElement) {
    document.documentElement.lang = locale;
  }
  if (document.documentElement?.dataset?.app === 'admin') {
    return;
  }
  try {
    document.title = DOCUMENT_TITLES[locale] ?? DOCUMENT_TITLES['zh-CN'];
  } catch {
    // Ignore read-only document.title in restricted test environments
  }
}

function resolveInitialLocale(): AppLocale {
  const persisted = readPersistedLocale();
  if (persisted) return persisted;
  if (isAutomatedTestRuntime()) {
    return 'zh-CN';
  }
  return detectLocaleFromNavigator();
}

let currentLocale: AppLocale = resolveInitialLocale();
syncDocumentLocaleAttributes(currentLocale);

const listeners = new Set<() => void>();

export function getLocale(): AppLocale {
  return currentLocale;
}

export interface SetLocaleOptions {
  persist?: boolean;
  syncExtension?: boolean;
}

export function setLocale(next: AppLocale | string, options?: SetLocaleOptions): AppLocale {
  const normalized = normalizeAppLocale(next);
  const shouldPersist = options?.persist !== false;
  const shouldSyncExtension = options?.syncExtension ?? shouldPersist;

  if (shouldPersist && typeof window !== 'undefined' && window.localStorage) {
    try {
      if (window.localStorage.getItem(LOCALE_STORAGE_KEY) !== normalized) {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
      }
    } catch {
      // ignore storage errors
    }
  }

  if (shouldSyncExtension && isChromeExtensionRuntime()) {
    void chromeStorageLocalSetAsync({
      [EXTENSION_STORAGE_KEYS.LOCALE]: normalized,
    }).catch(() => {});
  }

  syncDocumentLocaleAttributes(normalized);

  if (normalized !== currentLocale) {
    currentLocale = normalized;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // isolate subscriber errors
      }
    }
  }
  return currentLocale;
}

export function handleLocaleStorageEvent(event: {
  key: string | null;
  newValue: string | null;
  storageArea?: unknown;
}): boolean {
  if (!event || event.key !== LOCALE_STORAGE_KEY) return false;
  if (
    event.storageArea &&
    typeof window !== 'undefined' &&
    window.localStorage &&
    event.storageArea !== window.localStorage
  ) {
    return false;
  }
  if (typeof event.newValue !== 'string' || !event.newValue.trim()) {
    return false;
  }
  setLocale(normalizeAppLocale(event.newValue), { persist: false, syncExtension: false });
  return true;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    handleLocaleStorageEvent(event);
  });
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type TranslationParams = Record<string, string | number>;

export function t(key: I18nKey, params?: TranslationParams, localeOverride?: AppLocale): string {
  const active = localeOverride ?? currentLocale;
  const dict = DICTIONARIES[active] ?? zhCN;
  let template = dict[key] ?? zhCN[key] ?? key;

  if (params) {
    template = template.replace(/\{(\w+)\}/g, (_match, token: string) => {
      const value = params[token];
      return value !== undefined ? String(value) : `{${token}}`;
    });
  }
  return template;
}

export function translateErrorCode(
  errorCode: string | undefined | null,
  fallbackMessage: string,
  localeOverride?: AppLocale,
): string {
  return translateApiErrorCode(errorCode, fallbackMessage, localeOverride ?? currentLocale);
}
