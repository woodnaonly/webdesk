import type React from 'react';
import type { NoteThemeId } from '@/types';
import { NOTE_THEMES } from './notesHelpers';

interface NotesThemeSwatchesProps {
  currentThemeId: NoteThemeId;
  onSelect: (themeId: NoteThemeId) => void;
  size?: 'sm' | 'md';
}

export const NotesThemeSwatches: React.FC<NotesThemeSwatchesProps> = ({
  currentThemeId,
  onSelect,
  size = 'sm',
}) => {
  const dotSizeClass = size === 'md' ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5';

  return (
    <div className="flex items-center gap-1" role="group" aria-label="便签主题色">
      {NOTE_THEMES.map((t) => {
        const isSelected = currentThemeId === t.id;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelect(t.id)}
            title={t.label}
            aria-label={`选择${t.label}主题色`}
            aria-pressed={isSelected}
            className={`${dotSizeClass} rounded-full border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
              isSelected
                ? 'border-white scale-110'
                : 'border-white/35 opacity-75 hover:opacity-100'
            }`}
            style={{ backgroundColor: t.swatch }}
          />
        );
      })}
    </div>
  );
};
