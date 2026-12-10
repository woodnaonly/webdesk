import type { ColorSettings, PotatoModePref, ThemeMode, UserSettings } from '../../types/index.ts';
import { applyCustomCssLazy } from '../../utils/cssSafetyBridge.ts';
import { applyCustomFont } from '../../utils/fontLoader.ts';
import { applyPotatoMode, DEFAULT_POTATO_MODE } from '../../utils/potatoMode.ts';
import {
  applyColorAppearanceCssTokens,
  applyThemeColorMeta,
  applyWallpaperCssTokens,
  computeDotsBottomOffset,
  resolveDomThemeAttributes,
  resolveSunsetIsDark,
  resolveThemeMetaColor,
} from '../../utils/themeTokens.ts';

interface AppliedDomAppearanceCache {
  wallpaperSig: string | null;
  dockSig: string | null;
  themeSig: string | null;
  potatoSig: string | null;
  fontSig: string | null;
  cssSig: string | null;
  colorSig: string | null;
}

const appliedCache: AppliedDomAppearanceCache = {
  wallpaperSig: null,
  dockSig: null,
  themeSig: null,
  potatoSig: null,
  fontSig: null,
  cssSig: null,
  colorSig: null,
};

export function resetDomAppearanceCache(): void {
  appliedCache.wallpaperSig = null;
  appliedCache.dockSig = null;
  appliedCache.themeSig = null;
  appliedCache.potatoSig = null;
  appliedCache.fontSig = null;
  appliedCache.cssSig = null;
  appliedCache.colorSig = null;
}

function serializeColorSignature(color?: ColorSettings): string {
  if (!color) return '|||||||';
  return [
    color.folderBgColor ?? '',
    color.folderBgOpacity !== undefined ? String(color.folderBgOpacity) : '',
    color.textColor ?? '',
    color.textScale !== undefined ? String(color.textScale) : '',
    color.folderTextColor ?? '',
    color.folderTextSize !== undefined ? String(color.folderTextSize) : '',
    color.searchTextColor ?? '',
    color.uiTextColor ?? '',
  ].join('|');
}

export function computeAppearanceSignature(
  settings: UserSettings,
  allowCustomCss: boolean,
): string {
  const sunsetBit = settings.layout.theme === 'sunset' ? (resolveSunsetIsDark() ? '1' : '0') : '-';
  return [
    settings.layout.theme,
    sunsetBit,
    settings.layout.potatoMode ?? DEFAULT_POTATO_MODE,
    settings.layout.customFontFamily ?? '',
    allowCustomCss ? (settings.layout.customFontUrl ?? '') : '',
    allowCustomCss ? '1' : '0',
    allowCustomCss ? (settings.layout.customCss ?? '') : '',
    settings.wallpaper.blur,
    settings.wallpaper.maskOpacity,
    settings.dock.visible ? '1' : '0',
    settings.dock.autoHide ? '1' : '0',
    settings.dock.iconSize,
    serializeColorSignature(settings.color),
  ].join('|');
}

export function syncWallpaperTokensEffect(blur: number, maskOpacity: number, force = false): void {
  const nextSig = `${blur}|${maskOpacity}`;
  if (!force && appliedCache.wallpaperSig === nextSig) return;
  appliedCache.wallpaperSig = nextSig;
  applyWallpaperCssTokens({ blur, maskOpacity });
}

export function syncDockOffsetEffect(
  visible: boolean,
  autoHide: boolean,
  iconSize: number,
  force = false,
): void {
  const nextSig = `${visible ? '1' : '0'}|${autoHide ? '1' : '0'}|${iconSize}`;
  if (!force && appliedCache.dockSig === nextSig) return;
  appliedCache.dockSig = nextSig;
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty(
    '--dots-bottom',
    `${computeDotsBottomOffset({ visible, autoHide, iconSize })}px`,
  );
}

export function syncThemeEffect(theme: ThemeMode, force = false): void {
  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const { isDark, dataTheme } = resolveDomThemeAttributes(theme, prefersDark);
  const nextSig = `${theme}|${dataTheme}|${isDark ? '1' : '0'}`;
  if (!force && appliedCache.themeSig === nextSig) return;
  appliedCache.themeSig = nextSig;

  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', dataTheme);
  if (root.style) {
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.style.removeProperty?.('background-color');
    if (root.style.backgroundColor) {
      root.style.backgroundColor = '';
    }
    root.style.removeProperty?.('--webdesk-boot-poster');
    root.style.removeProperty?.('--webdesk-boot-bg-image');
  }
  applyThemeColorMeta(resolveThemeMetaColor(dataTheme, isDark));
}

export function syncPotatoModeEffect(potatoMode: PotatoModePref | undefined, force = false): void {
  const resolved = potatoMode ?? DEFAULT_POTATO_MODE;
  if (!force && appliedCache.potatoSig === resolved) return;
  appliedCache.potatoSig = resolved;
  applyPotatoMode(resolved);
}

export function syncCustomFontEffect(
  fontFamily: string | undefined,
  fontUrl: string | undefined,
  allowExternalFont: boolean,
  force = false,
): void {
  const effectiveUrl = allowExternalFont ? (fontUrl ?? '') : '';
  const nextSig = `${fontFamily ?? ''}|${effectiveUrl}`;
  if (!force && appliedCache.fontSig === nextSig) return;
  appliedCache.fontSig = nextSig;
  applyCustomFont(fontFamily, allowExternalFont ? fontUrl : undefined);
}

export function syncCustomCssEffect(
  customCss: string | undefined,
  allowCustomCss: boolean,
  force = false,
): void {
  const effectiveCss = allowCustomCss ? (customCss ?? '') : '';
  const nextSig = `${allowCustomCss ? '1' : '0'}|${effectiveCss}`;
  if (!force && appliedCache.cssSig === nextSig) return;
  appliedCache.cssSig = nextSig;
  applyCustomCssLazy(customCss, allowCustomCss, () => {
    // Allow subsequent retries when lazy-loading `cssSafety.ts` fails transiently
    if (appliedCache.cssSig === nextSig) {
      appliedCache.cssSig = null;
    }
  });
}

export function syncColorAppearanceEffect(color?: ColorSettings, force = false): void {
  const nextSig = serializeColorSignature(color);
  if (!force && appliedCache.colorSig === nextSig) return;
  appliedCache.colorSig = nextSig;
  applyColorAppearanceCssTokens(color);
}

/**
 * Synchronously apply theme tokens, low-spec `.potato` degradation, custom font,
 * custom color/text appearance tokens, and on-demand sanitized custom CSS to the DOM.
 * Shares a single per-property signature cache with `DomEffectsSync.tsx` so initial mount
 * never double-applies DOM writes and reactive updates stay strictly in sync.
 */
export function applyAllDomAppearanceEffects(
  settings: UserSettings,
  allowCustomCss: boolean,
  force = false,
): void {
  syncWallpaperTokensEffect(settings.wallpaper.blur, settings.wallpaper.maskOpacity, force);
  syncDockOffsetEffect(
    settings.dock.visible,
    settings.dock.autoHide,
    settings.dock.iconSize,
    force,
  );
  syncThemeEffect(settings.layout.theme, force);
  syncColorAppearanceEffect(settings.color, force);
  syncPotatoModeEffect(settings.layout.potatoMode, force);
  syncCustomFontEffect(
    settings.layout.customFontFamily,
    settings.layout.customFontUrl,
    allowCustomCss,
    force,
  );
  syncCustomCssEffect(settings.layout.customCss, allowCustomCss, force);
}
