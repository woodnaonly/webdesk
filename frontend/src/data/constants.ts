/**
 * Zero-JSON-dependency constants shared by lightweight entrypoints
 * (re-exported from `@webdesk/shared` single source of truth).
 */
export { ICON_FALLBACK_COLORS, pickFallbackColor } from '@webdesk/shared';

/** Quick clock & label text color swatches (8 colors) */
export const TEXT_COLOR_SWATCHES: readonly string[] = [
  '#FFFFFF',
  '#AAAAAA',
  '#525252',
  '#DC2626',
  '#F97316',
  '#A16207',
  '#16A34A',
  '#0EA5E9',
];

/** Global & per-area text color swatches (includes high-contrast light & dark tones) */
export const GLOBAL_TEXT_COLOR_SWATCHES: readonly string[] = [
  '#FFFFFF',
  '#F8FAFC',
  '#1F2937',
  '#0F172A',
  '#64748B',
  '#FEF08A',
  '#F97316',
  '#EF4444',
  '#10B981',
  '#0EA5E9',
];

/** Folder background color swatches (light/dark frosted, tinted, and transparent) */
export const FOLDER_BG_SWATCHES: readonly string[] = [
  '#FFFFFF',
  '#F1F5F9',
  '#18181B',
  '#0F172A',
  '#1E293B',
  '#3B2416',
  '#1E3A5F',
  '#14532D',
  '#4C1D95',
  'transparent',
];

/** Custom icon background swatches (8 colors + transparent) */
export const CUSTOM_ICON_BG_SWATCHES: readonly string[] = [
  'rgb(20, 236, 243)',
  '#4D4DFF',
  '#F04006',
  '#A93400',
  '#3AAB75',
  '#00CAFC',
  '#F0DC82',
  '#F57918',
  'transparent',
];
