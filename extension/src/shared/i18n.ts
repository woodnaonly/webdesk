/**
 * Lightweight bilingual (zh-CN / en-US) locale manager for Extension Popup & Options UI.
 * Keeps `localStorage['webdesk_locale_v1']` and `chrome.storage.local['webdesk_locale_v1']`
 * strictly synchronized without overwriting fresh New Tab locale changes with stale values.
 */
import {
  chromeStorageLocalGet,
  chromeStorageLocalSetAsync,
  getChromeGlobal,
} from '@webdesk/shared/chrome';
import {
  type AppLocale,
  EXTENSION_STORAGE_KEYS,
  normalizeAppLocale,
  SUPPORTED_LOCALES,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

export { type AppLocale, normalizeAppLocale, SUPPORTED_LOCALES };

export const LOCALE_STORAGE_KEY = WEB_STORAGE_KEYS.LOCALE;

interface ChromeI18nLike {
  runtime?: { id?: string };
  i18n?: { getUILanguage?: () => string };
  storage?: {
    local?: unknown;
    onChanged?: {
      addListener: (
        cb: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string,
        ) => void,
      ) => void;
      removeListener: (
        cb: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string,
        ) => void,
      ) => void;
    };
  };
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function readExplicitLocalStorageLocale(): AppLocale | null {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    const stored = ls.getItem(LOCALE_STORAGE_KEY);
    if (stored?.trim()) {
      return normalizeAppLocale(stored);
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function readInitialExtensionLocale(): AppLocale {
  const explicitLocal = readExplicitLocalStorageLocale();
  if (explicitLocal) {
    return explicitLocal;
  }

  const api = getChromeGlobal<ChromeI18nLike>();
  try {
    const uiLang = api?.i18n?.getUILanguage?.();
    if (typeof uiLang === 'string' && uiLang.trim()) {
      return normalizeAppLocale(uiLang);
    }
  } catch {
    // Ignore i18n API errors
  }

  return 'zh-CN';
}

export function applyDocumentLocale(locale: AppLocale, title?: string): void {
  if (typeof document === 'undefined') return;
  try {
    if (document.documentElement) {
      document.documentElement.lang = locale;
    }
    if (title) {
      document.title = title;
    }
  } catch {
    // Ignore DOM errors
  }
}

export async function persistExtensionLocale(nextLocale: AppLocale): Promise<AppLocale> {
  const normalized = normalizeAppLocale(nextLocale);
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(LOCALE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors
    }
  }

  applyDocumentLocale(normalized);

  const api = getChromeGlobal<ChromeI18nLike>();
  if (api?.runtime?.id && api.storage?.local) {
    await chromeStorageLocalSetAsync({
      [EXTENSION_STORAGE_KEYS.LOCALE]: normalized,
    }).catch(() => {});
  }

  return normalized;
}

export function useExtensionLocale(pageTitle?: { zh: string; en: string }) {
  const [locale, setLocaleState] = useState<AppLocale>(() => readInitialExtensionLocale());
  const mutatedSinceMountRef = useRef(false);

  const titleZh = pageTitle?.zh;
  const titleEn = pageTitle?.en;

  useEffect(() => {
    const resolvedTitle = locale === 'en-US' ? titleEn : titleZh;
    applyDocumentLocale(locale, resolvedTitle);
  }, [locale, titleEn, titleZh]);

  useEffect(() => {
    let active = true;
    const api = getChromeGlobal<ChromeI18nLike>();

    if (api?.runtime?.id && api.storage?.local) {
      void chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.LOCALE])
        .then((data) => {
          if (!active || mutatedSinceMountRef.current) return;
          const rawChrome = data[EXTENSION_STORAGE_KEYS.LOCALE];
          const chromeLocale =
            typeof rawChrome === 'string' && rawChrome.trim()
              ? normalizeAppLocale(rawChrome)
              : null;
          const explicitLocal = readExplicitLocalStorageLocale();

          if (explicitLocal) {
            // Preserve explicit same-origin `localStorage[LOCALE]` (e.g. freshly switched in New Tab)
            // instead of letting a stale or missing `chrome.storage.local` entry revert it, and
            // backfill `chrome.storage.local` so all extension contexts & SW context menus stay synced.
            setLocaleState(explicitLocal);
            if (chromeLocale !== explicitLocal) {
              void chromeStorageLocalSetAsync({
                [EXTENSION_STORAGE_KEYS.LOCALE]: explicitLocal,
              }).catch(() => {});
            }
            return;
          }

          if (chromeLocale) {
            setLocaleState(chromeLocale);
            try {
              getSafeLocalStorage()?.setItem(LOCALE_STORAGE_KEY, chromeLocale);
            } catch {
              // Ignore
            }
          }
        })
        .catch(() => {});
    }

    const handleChromeStorageChange = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !(EXTENSION_STORAGE_KEYS.LOCALE in changes)) return;
      const nextRaw = changes[EXTENSION_STORAGE_KEYS.LOCALE]?.newValue;
      if (typeof nextRaw === 'string' && nextRaw.trim()) {
        mutatedSinceMountRef.current = true;
        const normalized = normalizeAppLocale(nextRaw);
        setLocaleState(normalized);
        try {
          getSafeLocalStorage()?.setItem(LOCALE_STORAGE_KEY, normalized);
        } catch {
          // Ignore
        }
      }
    };

    const handleWindowStorage = (e: StorageEvent) => {
      if (e.key === LOCALE_STORAGE_KEY && typeof e.newValue === 'string' && e.newValue.trim()) {
        mutatedSinceMountRef.current = true;
        const normalized = normalizeAppLocale(e.newValue);
        setLocaleState(normalized);
        if (api?.runtime?.id && api.storage?.local) {
          void chromeStorageLocalSetAsync({
            [EXTENSION_STORAGE_KEYS.LOCALE]: normalized,
          }).catch(() => {});
        }
      }
    };

    api?.storage?.onChanged?.addListener(handleChromeStorageChange);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', handleWindowStorage);
    }

    return () => {
      active = false;
      api?.storage?.onChanged?.removeListener(handleChromeStorageChange);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', handleWindowStorage);
      }
    };
  }, []);

  const setLocale = useCallback((next: AppLocale) => {
    mutatedSinceMountRef.current = true;
    const normalized = normalizeAppLocale(next);
    setLocaleState(normalized);
    void persistExtensionLocale(normalized);
  }, []);

  const toggleLocale = useCallback(() => {
    mutatedSinceMountRef.current = true;
    setLocaleState((prev) => {
      const next: AppLocale = prev === 'en-US' ? 'zh-CN' : 'en-US';
      void persistExtensionLocale(next);
      return next;
    });
  }, []);

  return {
    locale,
    isEn: locale === 'en-US',
    setLocale,
    toggleLocale,
  };
}
