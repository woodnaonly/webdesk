import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  type AppLocale,
  getLocale,
  setLocale,
  subscribeLocale,
  type TranslationParams,
} from '../../i18n/core.ts';
import { adminEnUS } from './en-US.ts';
import { type AdminI18nDictionary, type AdminI18nKey, adminZhCN } from './zh-CN.ts';

export type { AdminI18nDictionary, AdminI18nKey, AppLocale, TranslationParams };
export { getLocale, setLocale, subscribeLocale };

const DICTIONARIES: Record<AppLocale, AdminI18nDictionary> = {
  'zh-CN': adminZhCN,
  'en-US': adminEnUS,
};

export function adminT(
  key: AdminI18nKey,
  params?: TranslationParams,
  localeOverride?: AppLocale,
): string {
  const active = localeOverride ?? getLocale();
  const dict = DICTIONARIES[active] ?? adminZhCN;
  let template = dict[key] ?? adminZhCN[key] ?? key;
  if (params) {
    template = template.replace(/\{(\w+)\}/g, (_m, token: string) => {
      const value = params[token];
      return value !== undefined ? String(value) : `{${token}}`;
    });
  }
  return template;
}

export function useAdminI18n() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = adminT('app.title', undefined, locale);
    }
  }, [locale]);

  const t = useMemo(
    () => (key: AdminI18nKey, params?: TranslationParams) => adminT(key, params, locale),
    [locale],
  );

  return useMemo(
    () => ({
      locale,
      setLocale,
      t,
    }),
    [locale, t],
  );
}
