/**
 * Zero-DOM fallback icon color palette & deterministic hash color picker
 * shared across Web frontend and Chrome MV3 Extension (Service Worker / Popup / Options).
 */

/** Fallback icon palette (10 colors aligned with design-and-presets.md) */
export const ICON_FALLBACK_COLORS: readonly string[] = [
  '#F97316',
  '#EF4444',
  '#F59E0B',
  '#EAB308',
  '#84CC16',
  '#22C55E',
  '#3B82F6',
  '#6366F1',
  '#EC4899',
  '#F43F5E',
];

export function pickFallbackColor(seed: string): string {
  if (!seed) return ICON_FALLBACK_COLORS[0];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % ICON_FALLBACK_COLORS.length;
  return ICON_FALLBACK_COLORS[index];
}
