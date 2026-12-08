/**
 * Zero-DOM fallback icon color palettes & deterministic hash color picker
 * shared across Web frontend, Chrome MV3 Extension, and backend directory contracts.
 */

/** Fallback icon palette (10 colors aligned with design-and-presets.md, preserved for backward compatibility) */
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

/** Extended 12-color directory fallback palette aligned with backend `directory.rs` */
export const DIRECTORY_FALLBACK_COLORS: readonly string[] = [
  '#3B82F6',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#10B981',
  '#14B8A6',
  '#06B6D4',
  '#0EA5E9',
  '#64748B',
];

export function pickFallbackColor(
  seed: string,
  palette: readonly string[] = ICON_FALLBACK_COLORS,
): string {
  const activePalette = palette.length > 0 ? palette : ICON_FALLBACK_COLORS;
  if (!seed) return activePalette[0];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % activePalette.length;
  return activePalette[index];
}
