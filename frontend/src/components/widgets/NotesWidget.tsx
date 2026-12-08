import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pin, Plus, StickyNote, Trash2, X } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, NoteItem, NoteThemeId } from '@/types';
import { ActionPopover } from './ActionPopover';

export interface NotesWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

interface NoteTheme {
  id: NoteThemeId;
  label: string;
  swatch: string;
  bgClass: string;
}

const NOTE_THEMES: readonly NoteTheme[] = [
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

const LEGACY_NOTE_COLORS_KEY = 'webdesk_note_colors_v1';

function isValidNoteThemeId(value: unknown): value is NoteThemeId {
  return (
    value === 'amber' ||
    value === 'sky' ||
    value === 'emerald' ||
    value === 'rose' ||
    value === 'slate'
  );
}

function resolveNoteThemeId(
  note: NoteItem | null | undefined,
  fallbackTheme: NoteThemeId,
): NoteThemeId {
  if (!note) return fallbackTheme;
  if (isValidNoteThemeId(note.theme)) return note.theme;
  if (isValidNoteThemeId(note.color)) return note.color;
  return fallbackTheme;
}

function formatShortTime(iso: string): string {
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

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const NotesWidget: React.FC<NotesWidgetProps> = ({ item }) => {
  const notes = useDesktopStore((s) => s.widgetData.notes);
  const addNote = useDesktopStore((s) => s.addNote);
  const updateNote = useDesktopStore((s) => s.updateNote);
  const deleteNote = useDesktopStore((s) => s.deleteNote);
  const updateItem = useDesktopStore((s) => s.updateItem);

  const defaultTheme: NoteThemeId = isValidNoteThemeId(item.config?.defaultTheme)
    ? item.config.defaultTheme
    : 'amber';
  const pinnedNoteId =
    typeof item.config?.pinnedNoteId === 'string' ? item.config.pinnedNoteId.trim() : '';

  const [activeId, setActiveId] = useState<string>(() => {
    if (pinnedNoteId && notes.some((n) => n.id === pinnedNoteId)) {
      return pinnedNoteId;
    }
    return notes[0]?.id ?? '';
  });
  const [popoverOpen, setPopoverOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // One-time migration of legacy localStorage['webdesk_note_colors_v1'] -> NoteItem.theme & orphan cleanup
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(LEGACY_NOTE_COLORS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const currentNotes = useDesktopStore.getState().widgetData.notes;
        for (const note of currentNotes) {
          const legacyVal = parsed[note.id];
          if (
            isValidNoteThemeId(legacyVal) &&
            !isValidNoteThemeId(note.theme) &&
            !isValidNoteThemeId(note.color)
          ) {
            updateNote(note.id, { theme: legacyVal, color: legacyVal });
          } else if (isValidNoteThemeId(note.color) && !isValidNoteThemeId(note.theme)) {
            updateNote(note.id, { theme: note.color });
          }
        }
      }
      // Clean up legacy isolated storage permanently so themes sync exclusively via cloud & JSON backup
      window.localStorage.removeItem(LEGACY_NOTE_COLORS_KEY);
    } catch {
      try {
        window.localStorage.removeItem(LEGACY_NOTE_COLORS_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }, [updateNote]);

  // Keep card synced when pinnedNoteId changes from config
  useEffect(() => {
    if (pinnedNoteId && notes.some((n) => n.id === pinnedNoteId)) {
      setActiveId(pinnedNoteId);
    }
  }, [pinnedNoteId, notes]);

  const activeIndex = useMemo(() => {
    if (pinnedNoteId) {
      const pIdx = notes.findIndex((n) => n.id === pinnedNoteId);
      if (pIdx >= 0 && activeId === pinnedNoteId) return pIdx;
    }
    const idx = notes.findIndex((n) => n.id === activeId);
    return idx >= 0 ? idx : 0;
  }, [notes, activeId, pinnedNoteId]);

  const activeNote = notes[activeIndex] ?? null;

  useEffect(() => {
    if (activeNote && activeNote.id !== activeId) {
      setActiveId(activeNote.id);
    }
  }, [activeNote, activeId]);

  const currentTheme = useMemo(() => {
    const id = resolveNoteThemeId(activeNote, defaultTheme);
    return NOTE_THEMES.find((t) => t.id === id) ?? NOTE_THEMES[0];
  }, [activeNote, defaultTheme]);

  const setNoteTheme = (noteId: string, themeId: NoteThemeId) => {
    updateNote(noteId, { theme: themeId, color: themeId });
  };

  const togglePinNoteToCard = (noteId: string) => {
    const nextPinned = pinnedNoteId === noteId ? '' : noteId;
    updateItem(item.id, {
      config: {
        ...(item.config ?? {}),
        pinnedNoteId: nextPinned,
      },
    });
    if (nextPinned) {
      setActiveId(nextPinned);
    }
  };

  const handleAddNote = () => {
    const created = addNote(`便签 ${notes.length + 1}`, '', defaultTheme, defaultTheme);
    setActiveId(created.id);
  };

  const handleDeleteNote = (id: string) => {
    if (pinnedNoteId === id) {
      updateItem(item.id, {
        config: {
          ...(item.config ?? {}),
          pinnedNoteId: '',
        },
      });
    }
    deleteNote(id);
    const remaining = notes.filter((n) => n.id !== id);
    setActiveId(remaining[0]?.id ?? '');
  };

  const handlePrev = () => {
    if (notes.length <= 1) return;
    const prevIdx = (activeIndex - 1 + notes.length) % notes.length;
    setActiveId(notes[prevIdx].id);
  };

  const handleNext = () => {
    if (notes.length <= 1) return;
    const nextIdx = (activeIndex + 1) % notes.length;
    setActiveId(notes[nextIdx].id);
  };

  const isActivePinned = Boolean(activeNote && pinnedNoteId === activeNote.id);

  const renderEditorPopover = () => (
    <ActionPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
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
              onClick={handleAddNote}
              className="p-1 rounded-md bg-white/12 hover:bg-white/22 transition cursor-pointer"
              title="新建便签"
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
                  onClick={() => setActiveId(n.id)}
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
            <div className="flex items-center gap-1.5">
              {NOTE_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => activeNote && setNoteTheme(activeNote.id, t.id)}
                  title={t.label}
                  className={`w-3.5 h-3.5 rounded-full border transition cursor-pointer ${
                    currentTheme.id === t.id
                      ? 'border-white scale-110'
                      : 'border-white/30 opacity-75 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: t.swatch }}
                />
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              {activeNote && (
                <>
                  <button
                    type="button"
                    onClick={() => togglePinNoteToCard(activeNote.id)}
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
                    onClick={() => handleDeleteNote(activeNote.id)}
                    className="p-1 rounded hover:bg-black/20 text-white/75 hover:text-white transition cursor-pointer"
                    title="删除当前便签"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setPopoverOpen(false)}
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
                value={activeNote.title}
                onChange={(e) => updateNote(activeNote.id, { title: e.target.value })}
                placeholder="便签标题..."
                className="w-full bg-transparent text-sm font-semibold text-white placeholder:text-white/55 focus:outline-none border-b border-white/15 pb-1.5"
              />
              <textarea
                value={activeNote.content}
                onChange={(e) => updateNote(activeNote.id, { content: e.target.value })}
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
                onClick={handleAddNote}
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

  // 1x1: Compact sticky icon -> click opens origin-growing ActionPopover
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={() => setPopoverOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopoverOpen(true);
            }
          }}
          className={`w-full h-full flex flex-col items-center justify-center gap-0.5 text-white hover:brightness-110 transition cursor-pointer p-1.5 ${currentTheme.bgClass}`}
          title={activeNote ? `${activeNote.title}：${activeNote.content}` : '便签'}
        >
          <div className="relative">
            <StickyNote className="w-6 h-6 drop-shadow-sm" />
            {notes.length > 0 && (
              <span className="absolute -top-1.5 -right-2 min-w-[15px] h-3.5 px-1 rounded-full bg-black/40 text-[9px] font-bold flex items-center justify-center">
                {notes.length}
              </span>
            )}
          </div>
          <span className="text-[10px] font-medium text-white/95 truncate max-w-full">
            {activeNote?.title?.slice(0, 4) || '便签'}
          </span>
        </div>
        {renderEditorPopover()}
      </>
    );
  }

  // 2x1: Compact note preview strip
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          className={`w-full h-full flex flex-col justify-between text-white px-2.5 py-2 select-none ${currentTheme.bgClass}`}
        >
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
              className="flex items-center gap-1 min-w-0 text-[11px] font-semibold hover:underline cursor-pointer"
            >
              <StickyNote className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{activeNote?.title || '便签'}</span>
              {isActivePinned && <Pin className="w-2.5 h-2.5 shrink-0 opacity-85" />}
            </button>
            <div className="flex items-center gap-0.5 shrink-0" onPointerDown={stopPointer}>
              {notes.length > 1 && (
                <button
                  type="button"
                  onClick={handleNext}
                  className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                  title="切换下一条"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={handleAddNote}
                className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                title="新建便签"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
          </div>
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            className="text-left text-[11px] leading-snug text-white/88 line-clamp-2 cursor-pointer"
          >
            {activeNote?.content || '点击原位展开记录灵感或备忘...'}
          </button>
        </div>
        {renderEditorPopover()}
      </>
    );
  }

  // 1x2: Vertical sticky preview
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          className={`w-full h-full flex flex-col justify-between text-white p-2 select-none ${currentTheme.bgClass}`}
        >
          <div className="flex items-center justify-between border-b border-white/15 pb-1">
            <StickyNote className="w-3.5 h-3.5 shrink-0" />
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => setPopoverOpen(true)}
              className="text-[10px] px-1 py-0.5 rounded bg-black/20 hover:bg-black/30 cursor-pointer"
            >
              展开
            </button>
          </div>
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => setPopoverOpen(true)}
            className="flex-1 text-left py-1 overflow-hidden cursor-pointer flex flex-col gap-1"
          >
            <span className="text-[11px] font-semibold line-clamp-2 leading-tight">
              {activeNote?.title || '便签'}
            </span>
            <span className="text-[10px] text-white/85 line-clamp-5 leading-snug">
              {activeNote?.content || '点击添加内容...'}
            </span>
          </button>
          {notes.length > 1 && (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={handleNext}
              className="text-[10px] text-center py-0.5 rounded bg-black/20 hover:bg-black/30 cursor-pointer"
            >
              {activeIndex + 1}/{notes.length}
            </button>
          )}
        </div>
        {renderEditorPopover()}
      </>
    );
  }

  // 4x2: Two-column mini Notes studio
  if (item.size === '4x2') {
    return (
      <div
        ref={cardRef}
        className="w-full h-full flex bg-slate-900/65 text-white select-none overflow-hidden"
      >
        <div
          className="w-[122px] shrink-0 border-r border-white/12 bg-black/20 flex flex-col"
          onPointerDown={stopPointer}
        >
          <div className="flex items-center justify-between px-2 py-1.5 border-b border-white/10">
            <span className="text-[11px] font-semibold flex items-center gap-1">
              <StickyNote className="w-3 h-3 text-amber-300" />
              便签
            </span>
            <button
              type="button"
              onClick={handleAddNote}
              className="p-0.5 rounded bg-white/12 hover:bg-white/22 cursor-pointer"
              title="新建便签"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto mac-scrollbar p-1 space-y-0.5">
            {notes.map((n) => {
              const dot =
                NOTE_THEMES.find((t) => t.id === resolveNoteThemeId(n, defaultTheme))?.swatch ??
                '#f59e0b';
              const active = activeNote?.id === n.id;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => setActiveId(n.id)}
                  className={`w-full text-left px-1.5 py-1 rounded-md transition cursor-pointer ${
                    active ? 'bg-white/18 text-white' : 'text-white/70 hover:bg-white/8'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: dot }}
                      />
                      <span className="text-[11px] font-medium truncate">
                        {n.title || '无标题'}
                      </span>
                    </div>
                    {pinnedNoteId === n.id && (
                      <Pin className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className={`flex-1 flex flex-col min-w-0 p-2.5 ${currentTheme.bgClass}`}>
          {activeNote ? (
            <>
              <div className="flex items-center justify-between gap-1.5 mb-1.5 shrink-0">
                <input
                  type="text"
                  value={activeNote.title}
                  onPointerDown={stopPointer}
                  onChange={(e) => updateNote(activeNote.id, { title: e.target.value })}
                  placeholder="标题..."
                  className="flex-1 min-w-0 bg-transparent text-xs font-semibold text-white placeholder:text-white/55 focus:outline-none"
                />
                <div className="flex items-center gap-1 shrink-0" onPointerDown={stopPointer}>
                  {NOTE_THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setNoteTheme(activeNote.id, t.id)}
                      title={t.label}
                      className={`w-2.5 h-2.5 rounded-full border transition cursor-pointer ${
                        currentTheme.id === t.id
                          ? 'border-white scale-115'
                          : 'border-white/35 opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: t.swatch }}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={() => togglePinNoteToCard(activeNote.id)}
                    className={`ml-0.5 p-0.5 rounded transition cursor-pointer ${
                      isActivePinned
                        ? 'bg-white/25 text-white'
                        : 'hover:bg-black/20 text-white/70 hover:text-white'
                    }`}
                    title={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
                  >
                    <Pin className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteNote(activeNote.id)}
                    className="p-0.5 rounded hover:bg-black/20 text-white/75 hover:text-white cursor-pointer"
                    title="删除便签"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <textarea
                value={activeNote.content}
                onPointerDown={stopPointer}
                onChange={(e) => updateNote(activeNote.id, { content: e.target.value })}
                placeholder="记录灵感、待办草稿..."
                className="flex-1 w-full resize-none bg-black/10 rounded-lg p-2 text-[11px] leading-relaxed text-white/95 placeholder:text-white/55 focus:outline-none mac-scrollbar"
              />
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs">
              <button
                type="button"
                onPointerDown={stopPointer}
                onClick={handleAddNote}
                className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 cursor-pointer"
              >
                + 新建便签
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2x2: Instant sticky note card with switcher + pin + color picker
  return (
    <div
      ref={cardRef}
      className={`w-full h-full flex flex-col text-white p-2.5 select-none ${currentTheme.bgClass}`}
    >
      <div className="flex items-center justify-between gap-1 mb-1.5 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <StickyNote className="w-3.5 h-3.5 shrink-0" />
          <span className="text-[11px] font-semibold truncate">
            便签{notes.length > 1 ? ` ${activeIndex + 1}/${notes.length}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0" onPointerDown={stopPointer}>
          {notes.length > 1 && (
            <>
              <button
                type="button"
                onClick={handlePrev}
                className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                title="上一条"
              >
                <ChevronLeft className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleNext}
                className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                title="下一条"
              >
                <ChevronRight className="w-3 h-3" />
              </button>
            </>
          )}
          {activeNote && (
            <button
              type="button"
              onClick={() => togglePinNoteToCard(activeNote.id)}
              className={`p-0.5 rounded cursor-pointer ${
                isActivePinned ? 'bg-white/25 text-white' : 'hover:bg-black/20 text-white/80'
              }`}
              title={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
            >
              <Pin className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={handleAddNote}
            className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
            title="新建便签"
          >
            <Plus className="w-3 h-3" />
          </button>
          {activeNote && (
            <button
              type="button"
              onClick={() => handleDeleteNote(activeNote.id)}
              className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
              title="删除便签"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {activeNote ? (
        <>
          <input
            type="text"
            value={activeNote.title}
            onPointerDown={stopPointer}
            onChange={(e) => updateNote(activeNote.id, { title: e.target.value })}
            placeholder="标题..."
            className="w-full bg-transparent text-xs font-semibold text-white placeholder:text-white/55 border-b border-white/20 pb-1 mb-1.5 focus:outline-none"
          />
          <textarea
            value={activeNote.content}
            onPointerDown={stopPointer}
            onChange={(e) => updateNote(activeNote.id, { content: e.target.value })}
            placeholder="写点什么..."
            className="flex-1 w-full min-h-0 resize-none bg-transparent text-[11px] leading-relaxed text-white/95 placeholder:text-white/55 focus:outline-none mac-scrollbar"
          />
          <div
            className="flex items-center justify-between pt-1 mt-1 border-t border-white/15 shrink-0"
            onPointerDown={stopPointer}
          >
            <div className="flex items-center gap-1">
              {NOTE_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setNoteTheme(activeNote.id, t.id)}
                  title={t.label}
                  className={`w-2.5 h-2.5 rounded-full border transition cursor-pointer ${
                    currentTheme.id === t.id
                      ? 'border-white scale-110'
                      : 'border-white/35 opacity-70 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: t.swatch }}
                />
              ))}
            </div>
            <span className="text-[9px] text-white/70">
              {formatShortTime(activeNote.updatedAt)}
            </span>
          </div>
        </>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center gap-1.5 text-[11px]">
          <span className="text-white/80">暂无便签</span>
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={handleAddNote}
            className="px-2.5 py-1 rounded-md bg-white/20 hover:bg-white/30 cursor-pointer"
          >
            + 新建
          </button>
        </div>
      )}
    </div>
  );
};

export default NotesWidget;
