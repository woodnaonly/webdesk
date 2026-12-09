import { create } from 'zustand';
import {
  applyThemeColorMeta,
  resolveDomThemeAttributes,
  resolveThemeMetaColor,
  subscribeSystemColorScheme,
} from '../../utils/themeTokens.ts';

export type AdminThemePreference = 'auto' | 'light' | 'dark';

const ADMIN_THEME_STORAGE_KEY = 'webdesk_admin_theme_v1';

function readPersistedTheme(): AdminThemePreference {
  if (typeof window === 'undefined' || !window.localStorage) return 'auto';
  try {
    const raw = window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'auto') {
      return raw;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'auto';
}

export function applyAdminThemeToDom(theme: AdminThemePreference): void {
  if (typeof document === 'undefined') return;
  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const { isDark, dataTheme } = resolveDomThemeAttributes(theme, prefersDark);
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', dataTheme);
  if (root.style) {
    root.style.colorScheme = isDark ? 'dark' : 'light';
  }
  applyThemeColorMeta(resolveThemeMetaColor(dataTheme, isDark));
}

export interface AdminThemeState {
  theme: AdminThemePreference;
  setTheme: (theme: AdminThemePreference) => void;
  cycleTheme: () => void;
}

const initialTheme = readPersistedTheme();
applyAdminThemeToDom(initialTheme);

export const useAdminThemeStore = create<AdminThemeState>((set, get) => ({
  theme: initialTheme,
  setTheme: (theme) => {
    try {
      window.localStorage?.setItem(ADMIN_THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors
    }
    applyAdminThemeToDom(theme);
    set({ theme });
  },
  cycleTheme: () => {
    const order: AdminThemePreference[] = ['auto', 'light', 'dark'];
    const currentIdx = order.indexOf(get().theme);
    const next = order[(currentIdx + 1) % order.length] ?? 'auto';
    get().setTheme(next);
  },
}));

export function subscribeAdminThemeSystemChanges(): () => void {
  return subscribeSystemColorScheme(() => {
    if (useAdminThemeStore.getState().theme === 'auto') {
      applyAdminThemeToDom('auto');
    }
  });
}
