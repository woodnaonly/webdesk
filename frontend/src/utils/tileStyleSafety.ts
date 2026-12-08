import type {
  DesktopPage,
  NoteItem,
  NoteThemeId,
  TileShellStyle,
  TodoItem,
} from '../types/index.ts';
import { createId } from './layout.ts';

export function isSafeColorOrGradient(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (
    /[\\;{}<>]|(?:url|image-set|expression)\s*\(|-moz-binding|behavior\s*:|javascript:|vbscript:|@import|@charset|\/\*/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  return true;
}

export function sanitizeTileShell(rawShell: unknown): TileShellStyle | undefined {
  if (!rawShell || typeof rawShell !== 'object' || Array.isArray(rawShell)) {
    return undefined;
  }
  const s = rawShell as Record<string, unknown>;
  const out: TileShellStyle = {};

  if (typeof s.opacity === 'number' && Number.isFinite(s.opacity)) {
    out.opacity = Math.round(Math.min(1, Math.max(0, s.opacity)) * 100) / 100;
  }
  if (typeof s.borderRadius === 'number' && Number.isFinite(s.borderRadius)) {
    out.borderRadius = Math.round(Math.min(80, Math.max(0, s.borderRadius)));
  }
  if (typeof s.glass === 'boolean') {
    out.glass = s.glass;
  }
  if (typeof s.frameless === 'boolean') {
    out.frameless = s.frameless;
  }
  if (typeof s.bgTint === 'string' && s.bgTint.trim() && isSafeColorOrGradient(s.bgTint)) {
    out.bgTint = s.bgTint.trim();
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizePlainRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  return { ...(raw as Record<string, unknown>) };
}

export function isValidNoteTheme(val: unknown): val is NoteThemeId {
  return (
    val === 'amber' ||
    val === 'sky' ||
    val === 'emerald' ||
    val === 'rose' ||
    val === 'slate'
  );
}

export function sanitizeNoteItem(raw: NoteItem): NoteItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const resolvedTheme: NoteThemeId | undefined = isValidNoteTheme(raw.theme)
    ? raw.theme
    : isValidNoteTheme(raw.color)
      ? raw.color
      : undefined;
  const safeColor =
    typeof raw.color === 'string' && raw.color.trim() && isSafeColorOrGradient(raw.color)
      ? raw.color.trim()
      : resolvedTheme;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : createId('note'),
    title: typeof raw.title === 'string' ? raw.title : '便签',
    content: typeof raw.content === 'string' ? raw.content : '',
    color: safeColor,
    theme: resolvedTheme,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt
        ? raw.updatedAt
        : new Date().toISOString(),
  };
}

export function isValidTodoPriority(val: unknown): val is NonNullable<TodoItem['priority']> {
  return val === 'low' || val === 'medium' || val === 'high';
}

export function sanitizeTodoItem(raw: unknown): TodoItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.text !== 'string') return null;
  const trimmedText = record.text.trim();
  if (!trimmedText) return null;

  const id =
    typeof record.id === 'string' && record.id.trim()
      ? record.id.trim()
      : createId('todo');
  const done = record.done === true;
  const priority: TodoItem['priority'] =
    record.priority === undefined
      ? undefined
      : isValidTodoPriority(record.priority)
        ? record.priority
        : 'medium';
  const createdAt =
    typeof record.createdAt === 'string' && record.createdAt.trim()
      ? record.createdAt.trim()
      : new Date().toISOString();

  return {
    id,
    text: trimmedText,
    done,
    ...(priority !== undefined ? { priority } : {}),
    createdAt,
  };
}

export function sanitizeTodoItems(raw: unknown, fallback: TodoItem[] = []): TodoItem[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const out: TodoItem[] = [];
  for (const item of raw) {
    const clean = sanitizeTodoItem(item);
    if (clean) {
      out.push(clean);
    }
  }
  return out;
}

export function sanitizeDailyHistory(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(
      ([dateKey, count]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(dateKey) &&
        typeof count === 'number' &&
        Number.isFinite(count) &&
        count >= 0,
    )
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 120);

  if (entries.length === 0) return undefined;

  const out: Record<string, number> = {};
  for (const [dateKey, count] of entries) {
    out[dateKey] = Math.min(10_000, Math.round(count as number));
  }
  return out;
}

/**
 * Enforce single primary pinned home page invariant:
 * At most one page may have `pinned: true`, and if present, it is locked at `pages[0]`.
 */
export function normalizePinnedPages(pages: DesktopPage[]): DesktopPage[] {
  if (pages.length === 0) return pages;
  const firstPinnedIdx = pages.findIndex((p) => p.pinned === true);
  if (firstPinnedIdx === -1) {
    return pages;
  }
  const normalized = pages.map((page, idx) => ({
    ...page,
    pinned: idx === firstPinnedIdx ? true : undefined,
  }));
  if (firstPinnedIdx === 0) {
    return normalized;
  }
  const pinnedPage = normalized[firstPinnedIdx];
  return [pinnedPage, ...normalized.filter((_, idx) => idx !== firstPinnedIdx)];
}
