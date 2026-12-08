import type React from 'react';
import {
  AppWindow,
  Blocks,
  BookOpen,
  Bookmark,
  Braces,
  CalendarClock,
  CheckSquare,
  Clock,
  CloudSun,
  Flame,
  Image as ImageIcon,
  Languages,
  Plus,
  Puzzle,
  QrCode,
  Quote,
  Settings,
  Sparkles,
  StickyNote,
  Timer,
} from 'lucide-react';

export type LucideGlyph = React.ComponentType<{
  className?: string;
  strokeWidth?: number;
  style?: React.CSSProperties;
}>;

export const REGISTRY_LUCIDE_ICONS: Record<string, LucideGlyph> = {
  AppWindow,
  Blocks,
  BookOpen,
  Bookmark,
  Braces,
  CalendarClock,
  CheckSquare,
  Clock,
  CloudSun,
  Flame,
  Image: ImageIcon,
  Languages,
  Plus,
  Puzzle,
  QrCode,
  Quote,
  Settings,
  Sparkles,
  StickyNote,
  Timer,
};

export function resolveRegistryLucideIcon(
  iconName?: string | null,
  fallback: LucideGlyph = Blocks,
): LucideGlyph {
  if (!iconName) return fallback;
  return REGISTRY_LUCIDE_ICONS[iconName] ?? fallback;
}
