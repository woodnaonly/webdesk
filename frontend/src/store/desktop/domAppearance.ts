import type { UserSettings } from '../../types/index.ts';
import { applyCustomCssToDom } from '../../utils/cssSafety.ts';
import { applyCustomFont } from '../../utils/fontLoader.ts';
import { applyPotatoMode } from '../../utils/potatoMode.ts';
import { applyDomThemeTokens, resolveSunsetIsDark } from '../../utils/themeTokens.ts';

let lastAppliedAppearanceSig: string | null = null;

export function computeAppearanceSignature(
  settings: UserSettings,
  allowCustomCss: boolean,
): string {
  const sunsetBit = settings.layout.theme === 'sunset' ? (resolveSunsetIsDark() ? '1' : '0') : '-';
  return [
    settings.layout.theme,
    sunsetBit,
    settings.layout.potatoMode ?? 'auto',
    settings.layout.customFontFamily ?? '',
    allowCustomCss ? (settings.layout.customFontUrl ?? '') : '',
    allowCustomCss ? '1' : '0',
    allowCustomCss ? (settings.layout.customCss ?? '') : '',
    settings.wallpaper.blur,
    settings.wallpaper.maskOpacity,
    settings.dock.visible ? '1' : '0',
    settings.dock.autoHide ? '1' : '0',
    settings.dock.iconSize,
  ].join('|');
}

/**
 * Synchronously apply theme tokens, low-spec `.potato` degradation, custom font,
 * and sanitized custom CSS to the DOM.
 * Invoked once during initial store hydration (preventing FOUC before React mounts)
 * and on sandbox preview transitions; runtime edits are driven reactively by fine-grained
 * `useEffect` hooks in `App.tsx` so high-frequency keystrokes (`updateNote`, `addTodo`)
 * incur zero DOM appearance overhead.
 */
export function applyAllDomAppearanceEffects(
  settings: UserSettings,
  allowCustomCss: boolean,
  force = false,
): void {
  const nextSig = computeAppearanceSignature(settings, allowCustomCss);
  if (!force && nextSig === lastAppliedAppearanceSig) {
    return;
  }
  lastAppliedAppearanceSig = nextSig;

  applyDomThemeTokens(settings);
  applyPotatoMode(settings.layout.potatoMode ?? 'auto');
  applyCustomFont(
    settings.layout.customFontFamily,
    allowCustomCss ? settings.layout.customFontUrl : undefined,
  );
  applyCustomCssToDom(settings.layout.customCss, allowCustomCss);
}
