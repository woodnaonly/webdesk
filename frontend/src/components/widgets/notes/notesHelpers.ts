import type { NoteItem, NoteThemeId } from '@/types';

export interface NoteTheme {
  id: NoteThemeId;
  label: string;
  swatch: string;
  bgClass: string;
}

export const NOTE_THEMES: readonly NoteTheme[] = [
  {
    id: 'amber',
    label: '暖黄',
    swatch: '#f59e0b',
    bgClass: 'bg-gradient-to-br from-amber-500/75 via-amber-600/72 to-orange-700/78',
  },
  {
    id: 'sky',
    label: '天蓝',
    swatch: '#0ea5e9',
    bgClass: 'bg-gradient-to-br from-sky-500/75 via-blue-600/72 to-indigo-700/78',
  },
  {
    id: 'emerald',
    label: '薄荷',
    swatch: '#10b981',
    bgClass: 'bg-gradient-to-br from-emerald-500/75 via-teal-600/72 to-cyan-700/78',
  },
  {
    id: 'rose',
    label: '樱粉',
    swatch: '#f43f5e',
    bgClass: 'bg-gradient-to-br from-rose-500/75 via-pink-600/72 to-fuchsia-700/78',
  },
  {
    id: 'slate',
    label: '墨灰',
    swatch: '#64748b',
    bgClass: 'bg-slate-900/68',
  },
];

export const LEGACY_NOTE_COLORS_KEY = 'webdesk_note_colors_v1';

export function isValidNoteThemeId(value: unknown): value is NoteThemeId {
  return (
    value === 'amber' ||
    value === 'sky' ||
    value === 'emerald' ||
    value === 'rose' ||
    value === 'slate'
  );
}

export function resolveNoteThemeId(
  note: NoteItem | null | undefined,
  fallbackTheme: NoteThemeId,
): NoteThemeId {
  if (!note) return fallbackTheme;
  if (isValidNoteThemeId(note.theme)) return note.theme;
  if (isValidNoteThemeId(note.color)) return note.color;
  return fallbackTheme;
}

export function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}
