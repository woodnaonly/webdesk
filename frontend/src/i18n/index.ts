import { useMemo, useSyncExternalStore } from 'react';
import {
  type AppLocale,
  detectLocaleFromNavigator,
  getLocale,
  handleLocaleStorageEvent,
  type I18nDictionary,
  type I18nKey,
  LOCALE_STORAGE_KEY,
  type SetLocaleOptions,
  SUPPORTED_LOCALES,
  setLocale,
  subscribeLocale,
  type TranslationParams,
  t,
  translateApiErrorCode,
  translateErrorCode,
} from './core.ts';

export {
  type AppLocale,
  detectLocaleFromNavigator,
  getLocale,
  handleLocaleStorageEvent,
  type I18nDictionary,
  type I18nKey,
  LOCALE_STORAGE_KEY,
  type SetLocaleOptions,
  SUPPORTED_LOCALES,
  setLocale,
  subscribeLocale,
  type TranslationParams,
  t,
  translateApiErrorCode,
  translateErrorCode,
};

const TRANSLATORS_BY_LOCALE: Record<
  AppLocale,
  (key: I18nKey, params?: TranslationParams) => string
> = {
  'zh-CN': (key, params) => t(key, params, 'zh-CN'),
  'en-US': (key, params) => t(key, params, 'en-US'),
};

export function useI18n() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const translate = TRANSLATORS_BY_LOCALE[locale] ?? TRANSLATORS_BY_LOCALE['zh-CN'];
  return useMemo(
    () => ({
      locale,
      setLocale,
      t: translate,
    }),
    [locale, translate],
  );
}
