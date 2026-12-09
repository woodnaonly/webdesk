import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  Maximize2,
  Pin,
  Plus,
  Search,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { toast } from '@/components/desktop/ToastContainer';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem, NoteThemeId } from '@/types';
import { NotesEditorPopover } from './notes/NotesEditorPopover';
import { NotesThemeSwatches } from './notes/NotesThemeSwatches';
import {
  formatShortTime,
  isValidNoteThemeId,
  LEGACY_NOTE_COLORS_KEY,
  NOTE_THEMES,
  resolveNoteThemeId,
} from './notes/notesHelpers';
import { SafeMarkdownPreview, toggleMarkdownCheckboxAtLine } from './notes/SafeMarkdownPreview';
import { useDebouncedNoteDraft } from './notes/useDebouncedNoteDraft';
import { handleRoleButtonKeyDown, stopPointer } from './widgetShared';

export interface NotesWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

let lastHandledOpenNoteEvent: Event | null = null;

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
  const [cardPreviewMode, setCardPreviewMode] = useState(false);
  const [wideSearchQuery, setWideSearchQuery] = useState('');
  const { copied, copy: copyToClipboard } = useCopyToClipboard(1600);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const prevPinnedRef = useRef<string>(pinnedNoteId);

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
      window.localStorage.removeItem(LEGACY_NOTE_COLORS_KEY);
    } catch {
      try {
        window.localStorage.removeItem(LEGACY_NOTE_COLORS_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }, [updateNote]);

  // Only sync activeId when pinnedNoteId itself actually changes (never hijack while typing in another note)
  useEffect(() => {
    if (prevPinnedRef.current === pinnedNoteId) return;
    prevPinnedRef.current = pinnedNoteId;
    if (pinnedNoteId) {
      const currentNotes = useDesktopStore.getState().widgetData.notes;
      if (currentNotes.some((n) => n.id === pinnedNoteId)) {
        setActiveId(pinnedNoteId);
      }
    }
  }, [pinnedNoteId]);

  const activeIndex = useMemo(() => {
    const idx = notes.findIndex((n) => n.id === activeId);
    if (idx >= 0) return idx;
    if (pinnedNoteId) {
      const pIdx = notes.findIndex((n) => n.id === pinnedNoteId);
      if (pIdx >= 0) return pIdx;
    }
    return 0;
  }, [notes, activeId, pinnedNoteId]);

  const activeNote = notes[activeIndex] ?? null;

  useEffect(() => {
    if (activeNote && activeNote.id !== activeId) {
      setActiveId(activeNote.id);
    }
  }, [activeNote, activeId]);

  const {
    draftTitle,
    draftContent,
    handleTitleChange,
    handleContentChange,
    flushDraft,
    discardDraftForNote,
  } = useDebouncedNoteDraft(activeNote, updateNote);

  // Listen to OmniSearch `webdesk:open-note` custom event to open editor directly on target note
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpenNote = (e: Event) => {
      if (lastHandledOpenNoteEvent === e) return;
      const detail = (e as CustomEvent<{ noteId?: string }>).detail;
      const targetNoteId = typeof detail?.noteId === 'string' ? detail.noteId.trim() : '';
      if (!targetNoteId) return;
      const currentNotes = useDesktopStore.getState().widgetData.notes;
      if (!currentNotes.some((n) => n.id === targetNoteId)) return;
      lastHandledOpenNoteEvent = e;
      flushDraft();
      setActiveId(targetNoteId);
      setPopoverOpen(true);
    };
    window.addEventListener('webdesk:open-note', onOpenNote);
    return () => window.removeEventListener('webdesk:open-note', onOpenNote);
  }, [flushDraft]);

  const handleImmediateContentChange = useCallback(
    (nextContent: string) => {
      handleContentChange(nextContent);
      flushDraft();
    },
    [flushDraft, handleContentChange],
  );

  const handleCopyActiveNote = useCallback(async () => {
    if (!activeNote) return;
    const titlePart = draftTitle.trim();
    const contentPart = draftContent;
    const fullText =
      titlePart && contentPart ? `${titlePart}\n\n${contentPart}` : titlePart || contentPart;
    if (!fullText.trim()) return;
    const ok = await copyToClipboard(fullText);
    if (ok) {
      toast.success('已复制便签全文');
    }
  }, [activeNote, copyToClipboard, draftContent, draftTitle]);

  const currentTheme = useMemo(() => {
    const id = resolveNoteThemeId(activeNote, defaultTheme);
    return NOTE_THEMES.find((t) => t.id === id) ?? NOTE_THEMES[0];
  }, [activeNote, defaultTheme]);

  const wideFilteredNotes = useMemo(() => {
    const clean = wideSearchQuery.trim().toLowerCase();
    if (!clean) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(clean) || n.content.toLowerCase().includes(clean),
    );
  }, [notes, wideSearchQuery]);

  const selectNote = useCallback(
    (nextId: string) => {
      flushDraft();
      setActiveId(nextId);
    },
    [flushDraft],
  );

  const setNoteTheme = useCallback(
    (noteId: string, themeId: NoteThemeId) => {
      updateNote(noteId, { theme: themeId, color: themeId });
    },
    [updateNote],
  );

  const togglePinNoteToCard = useCallback(
    (noteId: string) => {
      const nextPinned = pinnedNoteId === noteId ? '' : noteId;
      updateItem(item.id, {
        config: {
          ...(item.config ?? {}),
          pinnedNoteId: nextPinned,
        },
      });
      if (nextPinned) {
        selectNote(nextPinned);
      }
    },
    [item.config, item.id, pinnedNoteId, selectNote, updateItem],
  );

  const handleAddNote = useCallback(() => {
    flushDraft();
    const created = addNote(`便签 ${notes.length + 1}`, '', defaultTheme, defaultTheme);
    setActiveId(created.id);
  }, [addNote, defaultTheme, flushDraft, notes.length]);

  const handleDeleteNote = useCallback(
    (id: string) => {
      discardDraftForNote(id);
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
    },
    [deleteNote, discardDraftForNote, item.config, item.id, notes, pinnedNoteId, updateItem],
  );

  const handlePrev = useCallback(() => {
    if (notes.length <= 1) return;
    const prevIdx = (activeIndex - 1 + notes.length) % notes.length;
    selectNote(notes[prevIdx].id);
  }, [activeIndex, notes, selectNote]);

  const handleNext = useCallback(() => {
    if (notes.length <= 1) return;
    const nextIdx = (activeIndex + 1) % notes.length;
    selectNote(notes[nextIdx].id);
  }, [activeIndex, notes, selectNote]);

  const isActivePinned = Boolean(activeNote && pinnedNoteId === activeNote.id);

  const editorPopover = (
    <NotesEditorPopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={cardRef.current}
      notes={notes}
      activeNote={activeNote}
      pinnedNoteId={pinnedNoteId}
      isActivePinned={isActivePinned}
      defaultTheme={defaultTheme}
      currentTheme={currentTheme}
      draftTitle={draftTitle}
      draftContent={draftContent}
      copied={copied}
      onSelectNote={selectNote}
      onAddNote={handleAddNote}
      onDeleteNote={handleDeleteNote}
      onTogglePin={togglePinNoteToCard}
      onSelectTheme={setNoteTheme}
      onTitleChange={handleTitleChange}
      onContentChange={handleContentChange}
      onImmediateContentChange={handleImmediateContentChange}
      onCopyNote={() => void handleCopyActiveNote()}
      onFlushDraft={flushDraft}
    />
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
          onKeyDown={(e) => handleRoleButtonKeyDown(e, () => setPopoverOpen(true))}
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
        {editorPopover}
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
                  aria-label="切换下一条便签"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={handleAddNote}
                className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                title="新建便签"
                aria-label="新建便签"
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
        {editorPopover}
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
        {editorPopover}
      </>
    );
  }

  // 4x2: Two-column mini Notes studio
  if (item.size === '4x2') {
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex bg-slate-900/65 text-white select-none overflow-hidden"
        >
          <div
            className="w-[128px] shrink-0 border-r border-white/12 bg-black/20 flex flex-col"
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
                aria-label="新建便签"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
            <div className="px-1.5 py-1 border-b border-white/8">
              <div className="relative">
                <Search className="w-2.5 h-2.5 text-white/45 absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={wideSearchQuery}
                  onChange={(e) => setWideSearchQuery(e.target.value)}
                  placeholder="筛选..."
                  aria-label="搜索便签"
                  className="w-full bg-white/8 rounded pl-5 pr-1.5 py-0.5 text-[10px] text-white placeholder:text-white/40 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto mac-scrollbar p-1 space-y-0.5">
              {wideFilteredNotes.map((n) => {
                const dot =
                  NOTE_THEMES.find((t) => t.id === resolveNoteThemeId(n, defaultTheme))?.swatch ??
                  '#f59e0b';
                const active = activeNote?.id === n.id;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => selectNote(n.id)}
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
                    value={draftTitle}
                    onPointerDown={stopPointer}
                    onChange={(e) => handleTitleChange(e.target.value)}
                    onBlur={flushDraft}
                    placeholder="标题..."
                    className="flex-1 min-w-0 bg-transparent text-xs font-semibold text-white placeholder:text-white/55 focus:outline-none"
                  />
                  <div className="flex items-center gap-0.5 shrink-0" onPointerDown={stopPointer}>
                    <NotesThemeSwatches
                      currentThemeId={currentTheme.id}
                      onSelect={(themeId) => setNoteTheme(activeNote.id, themeId)}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        flushDraft();
                        setCardPreviewMode((v) => !v);
                      }}
                      className={`ml-0.5 p-0.5 rounded transition cursor-pointer ${
                        cardPreviewMode
                          ? 'bg-white/25 text-white'
                          : 'hover:bg-black/20 text-white/75 hover:text-white'
                      }`}
                      title={cardPreviewMode ? '切换回编辑模式' : 'Markdown 预览'}
                      aria-label={cardPreviewMode ? '切换编辑模式' : 'Markdown 预览'}
                    >
                      {cardPreviewMode ? (
                        <Edit3 className="w-3 h-3" />
                      ) : (
                        <Eye className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyActiveNote()}
                      className="p-0.5 rounded hover:bg-black/20 text-white/75 hover:text-white cursor-pointer"
                      title="复制全文"
                      aria-label="复制便签全文"
                    >
                      {copied ? (
                        <Check className="w-3 h-3 text-emerald-200" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPopoverOpen(true)}
                      className="p-0.5 rounded hover:bg-black/20 text-white/75 hover:text-white cursor-pointer"
                      title="展开大屏弹窗"
                      aria-label="展开便签弹窗"
                    >
                      <Maximize2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => togglePinNoteToCard(activeNote.id)}
                      className={`p-0.5 rounded transition cursor-pointer ${
                        isActivePinned
                          ? 'bg-white/25 text-white'
                          : 'hover:bg-black/20 text-white/70 hover:text-white'
                      }`}
                      title={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
                      aria-label={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
                    >
                      <Pin className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteNote(activeNote.id)}
                      className="p-0.5 rounded hover:bg-black/20 text-white/75 hover:text-white cursor-pointer"
                      title="删除便签"
                      aria-label="删除便签"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                {cardPreviewMode ? (
                  <div
                    onPointerDown={stopPointer}
                    className="flex-1 min-h-0 overflow-y-auto bg-black/10 rounded-lg p-2 mac-scrollbar"
                  >
                    <SafeMarkdownPreview
                      compact
                      content={draftContent}
                      onToggleCheckbox={(lineIdx) =>
                        handleImmediateContentChange(
                          toggleMarkdownCheckboxAtLine(draftContent, lineIdx),
                        )
                      }
                    />
                  </div>
                ) : (
                  <textarea
                    value={draftContent}
                    onPointerDown={stopPointer}
                    onChange={(e) => handleContentChange(e.target.value)}
                    onBlur={flushDraft}
                    placeholder="记录灵感、待办草稿..."
                    className="flex-1 w-full resize-none bg-black/10 rounded-lg p-2 text-[11px] leading-relaxed text-white/95 placeholder:text-white/55 focus:outline-none mac-scrollbar"
                  />
                )}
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
        {editorPopover}
      </>
    );
  }

  // 2x2: Instant sticky note card with switcher + Markdown preview + expand + pin + color picker
  return (
    <>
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
                  aria-label="上一条便签"
                >
                  <ChevronLeft className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={handleNext}
                  className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                  title="下一条"
                  aria-label="下一条便签"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
              </>
            )}
            {activeNote && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    flushDraft();
                    setCardPreviewMode((v) => !v);
                  }}
                  className={`p-0.5 rounded cursor-pointer ${
                    cardPreviewMode ? 'bg-white/25 text-white' : 'hover:bg-black/20 text-white/80'
                  }`}
                  title={cardPreviewMode ? '编辑模式' : 'Markdown 预览'}
                  aria-label={cardPreviewMode ? '切换编辑模式' : 'Markdown 预览'}
                >
                  {cardPreviewMode ? <Edit3 className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => setPopoverOpen(true)}
                  className="p-0.5 rounded hover:bg-black/20 text-white/80 hover:text-white cursor-pointer"
                  title="展开大屏弹窗"
                  aria-label="展开便签弹窗"
                >
                  <Maximize2 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => togglePinNoteToCard(activeNote.id)}
                  className={`p-0.5 rounded cursor-pointer ${
                    isActivePinned ? 'bg-white/25 text-white' : 'hover:bg-black/20 text-white/80'
                  }`}
                  title={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
                  aria-label={isActivePinned ? '取消在此卡片置顶' : '置顶固定到此卡片'}
                >
                  <Pin className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleAddNote}
              className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
              title="新建便签"
              aria-label="新建便签"
            >
              <Plus className="w-3 h-3" />
            </button>
            {activeNote && (
              <button
                type="button"
                onClick={() => handleDeleteNote(activeNote.id)}
                className="p-0.5 rounded hover:bg-black/20 cursor-pointer"
                title="删除便签"
                aria-label="删除便签"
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
              value={draftTitle}
              onPointerDown={stopPointer}
              onChange={(e) => handleTitleChange(e.target.value)}
              onBlur={flushDraft}
              placeholder="标题..."
              className="w-full bg-transparent text-xs font-semibold text-white placeholder:text-white/55 border-b border-white/20 pb-1 mb-1.5 focus:outline-none"
            />
            {cardPreviewMode ? (
              <div
                onPointerDown={stopPointer}
                className="flex-1 min-h-0 overflow-y-auto mac-scrollbar pr-0.5"
              >
                <SafeMarkdownPreview
                  compact
                  content={draftContent}
                  onToggleCheckbox={(lineIdx) =>
                    handleImmediateContentChange(
                      toggleMarkdownCheckboxAtLine(draftContent, lineIdx),
                    )
                  }
                />
              </div>
            ) : (
              <textarea
                value={draftContent}
                onPointerDown={stopPointer}
                onChange={(e) => handleContentChange(e.target.value)}
                onBlur={flushDraft}
                placeholder="写点什么..."
                className="flex-1 w-full min-h-0 resize-none bg-transparent text-[11px] leading-relaxed text-white/95 placeholder:text-white/55 focus:outline-none mac-scrollbar"
              />
            )}
            <div
              className="flex items-center justify-between pt-1 mt-1 border-t border-white/15 shrink-0"
              onPointerDown={stopPointer}
            >
              <NotesThemeSwatches
                currentThemeId={currentTheme.id}
                onSelect={(themeId) => setNoteTheme(activeNote.id, themeId)}
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyActiveNote()}
                  className="p-0.5 rounded hover:bg-black/20 text-white/75 hover:text-white cursor-pointer"
                  title="复制全文"
                  aria-label="复制便签全文"
                >
                  {copied ? (
                    <Check className="w-2.5 h-2.5 text-emerald-200" />
                  ) : (
                    <Copy className="w-2.5 h-2.5" />
                  )}
                </button>
                <span className="text-[9px] text-white/70">
                  {formatShortTime(activeNote.updatedAt)}
                </span>
              </div>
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
      {editorPopover}
    </>
  );
};

export default NotesWidget;
