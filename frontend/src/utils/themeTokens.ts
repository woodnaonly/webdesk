import type { DockSettings, ThemeMode, UserSettings, WallpaperSettings } from '../types/index.ts';

export interface DomThemeTokenInput {
  wallpaper: Pick<WallpaperSettings, 'blur' | 'maskOpacity'>;
  dock: Pick<DockSettings, 'visible' | 'autoHide' | 'iconSize'>;
  layout: Pick<UserSettings['layout'], 'theme'>;
}

export function computeDotsBottomOffset(
  dock: Pick<DockSettings, 'visible' | 'autoHide' | 'iconSize'>,
): number {
  return dock.visible && !dock.autoHide ? dock.iconSize + 36 : 24;
}

export function resolveIsDarkTheme(theme: ThemeMode, systemPrefersDark = false): boolean {
  return theme === 'dark' || (theme === 'auto' && systemPrefersDark);
}

export function applyWallpaperCssTokens(
  wallpaper: Pick<WallpaperSettings, 'blur' | 'maskOpacity'>,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--bg-filter', `${wallpaper.blur}px`);
  root.style.setProperty('--bg-mask', String(wallpaper.maskOpacity));
}

export function applyDomThemeTokens(input: DomThemeTokenInput): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  applyWallpaperCssTokens(input.wallpaper);
  root.style.setProperty('--dots-bottom', `${computeDotsBottomOffset(input.dock)}px`);

  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const shouldDark = resolveIsDarkTheme(input.layout.theme, prefersDark);

  root.classList.toggle('dark', shouldDark);
  root.setAttribute('data-theme', shouldDark ? 'dark' : 'light');
}

export function subscribeSystemColorScheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
