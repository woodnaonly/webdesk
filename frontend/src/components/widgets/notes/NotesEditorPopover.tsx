import type React from 'react';
import { Pin, Plus, StickyNote, Trash2, X } from 'lucide-react';
import type { NoteItem, NoteThemeId } from '@/types';
import { ActionPopover } from '../ActionPopover';
import {
  formatShortTime,
  NOTE_THEMES,
  type NoteTheme,
  resolveNoteThemeId,
} from './notesHelpers';
import { NotesThemeSwatches } from './NotesThemeSwatches';

interface NotesEditorPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  notes: NoteItem[];
  activeNote: NoteItem | null;
  pinnedNoteId: string;
  isActivePinned: boolean;
  defaultTheme: NoteThemeId;
  currentTheme: NoteTheme;
  draftTitle: string;
  draftContent: string;
  onSelectNote: (id: string) => void;
  onAddNote: () => void;
  onDeleteNote: (id: string) => void;
  onTogglePin: (id: string) => void;
  onSelectTheme: (noteId: string, themeId: NoteThemeId) => void;
  onTitleChange: (value: string) => void;
  onContentChange: (value: string) => void;
  onFlushDraft: () => void;
}

export const NotesEditorPopover: React.FC<NotesEditorPopoverProps> = ({
  open,
  onClose,
  anchorEl,
  notes,
  activeNote,
  pinnedNoteId,
  isActivePinned,
  defaultTheme,
  currentTheme,
  draftTitle,
  draftContent,
  onSelectNote,
  onAddNote,
  onDeleteNote,
  onTogglePin,
  onSelectTheme,
  onTitleChange,
  onContentChange,
  onFlushDraft,
}) => {
  const handleClose = () => {
    onFlushDraft();
    onClose();
  };

  return (
    <ActionPopover
      open={open}
      onClose={handleClose}
      anchorEl={anchorEl}
      width={540}
      maxHeight={430}
    >
      <div className="flex flex-1 min-h-[360px] max-h-[430px] overflow-hidden">
        {/* Sidebar list */}
        <div className="w-[164px] shrink-0 border-r border-white/12 bg-black/22 flex flex-col">
          <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/10">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <StickyNote className="w-3.5 h-3.5 text-amber-400" />
              便签 ({notes.length})
            </span>
            <button
              type="button"
              onClick={onAddNote}
              className="p-1 rounded-md bg-white/12 hover:bg-white/22 transition cursor-pointer"
              title="新建便签"
              aria-label="新建便签"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto mac-scrollbar p-1.5 space-y-1">
            {notes.map((n) => {
              const isSelected = activeNote?.id === n.id;
              const isPinned = pinnedNoteId === n.id;
              const dotColor =
                NOTE_THEMES.find((t) => t.id === resolveNoteThemeId(n, defaultTheme))?.swatch ??
                '#f59e0b';
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectNote(n.id)}
                  className={`w-full text-left px-2 py-1.5 rounded-lg transition cursor-pointer ${
                    isSelected ? 'bg-white/18 text-white' : 'text-white/70 hover:bg-white/8'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: dotColor }}
                      />
                      <span className="text-xs font-medium truncate">
                        {n.title || '无标题便签'}
                      </span>
                    </div>
                    {isPinned && <Pin className="w-2.5 h-2.5 text-amber-300 shrink-0" />}
                  </div>
                  <p className="text-[10px] text-white/50 truncate mt-0.5">
                    {n.content || '空白内容'}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right editor */}
        <div className={`flex-1 flex flex-col min-w-0 ${currentTheme.bgClass}`}>
          <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/15 shrink-0">
            <NotesThemeSwatches
              currentThemeId={currentTheme.id}
              onSelect={(themeId) => {
                if (activeNote) onSelectTheme(activeNote.id, themeId);
              }}
              size="md"
            />
            <div className="flex items-center gap-1.5">
              {activeNote && (
                <>
                  <button
                    type="button"
                    onClick={() => onTogglePin(activeNote.id)}
                    className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition cursor-pointer ${
                      isActivePinned
                        ? 'bg-white/25 text-white font-medium'
                        : 'bg-black/15 hover:bg-black/25 text-white/80'
                    }`}
                    title="将此便签固定绑定到当前桌面便签卡片"
                  >
                    <Pin className="w-3 h-3" />
                    <span>{isActivePinned ? '已置顶此卡' : '置顶此卡'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteNote(activeNote.id)}
                    className="p-1 rounded hover:bg-black/20 text-white/75 hover:text-white transition cursor-pointer"
                    title="删除当前便签"
                    aria-label="删除当前便签"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="mac-traffic-close ml-0.5"
                aria-label="关闭便签"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>

          {activeNote ? (
            <div className="flex-1 flex flex-col p-3.5 gap-2 min-h-0">
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => onTitleChange(e.target.value)}
                onBlur={onFlushDraft}
                placeholder="便签标题..."
                className="w-full bg-transparent text-sm font-semibold text-white placeholder:text-white/55 focus:outline-none border-b border-white/15 pb-1.5"
              />
              <textarea
                value={draftContent}
                onChange={(e) => onContentChange(e.target.value)}
                onBlur={onFlushDraft}
                placeholder="随手记录灵感、备忘或草稿，配色与内容自动云同步..."
                className="flex-1 w-full resize-none bg-transparent text-xs leading-relaxed text-white/95 placeholder:text-white/55 focus:outline-none mac-scrollbar"
              />
              <div className="text-[10px] text-white/65 text-right">
                更新于 {formatShortTime(activeNote.updatedAt)}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-white/80">
              <span>还没有便签</span>
              <button
                type="button"
                onClick={onAddNote}
                className="px-3 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 transition cursor-pointer"
              >
                + 新建便签
              </button>
            </div>
          )}
        </div>
      </div>
    </ActionPopover>
  );
};
