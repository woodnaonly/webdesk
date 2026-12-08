import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoteItem } from '@/types';

interface PendingNotePatch {
  noteId: string;
  title?: string;
  content?: string;
}

const NOTE_DRAFT_DEBOUNCE_MS = 200;

/**
 * Maintains local input state for the active note's title & content and debounces
 * store commits (200ms) while flushing immediately on blur, note switch, or unmount.
 */
export function useDebouncedNoteDraft(
  activeNote: NoteItem | null,
  updateNote: (id: string, patch: Partial<Pick<NoteItem, 'title' | 'content'>>) => void,
) {
  const [draftTitle, setDraftTitle] = useState<string>(activeNote?.title ?? '');
  const [draftContent, setDraftContent] = useState<string>(activeNote?.content ?? '');

  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<PendingNotePatch | null>(null);
  const lastNoteIdRef = useRef<string>(activeNote?.id ?? '');
  const updateNoteRef = useRef(updateNote);
  updateNoteRef.current = updateNote;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushDraft = useCallback(() => {
    clearTimer();
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;

    const patch: Partial<Pick<NoteItem, 'title' | 'content'>> = {};
    if (pending.title !== undefined) patch.title = pending.title;
    if (pending.content !== undefined) patch.content = pending.content;
    if (Object.keys(patch).length > 0) {
      updateNoteRef.current(pending.noteId, patch);
    }
  }, [clearTimer]);

  const discardDraftForNote = useCallback(
    (noteId: string) => {
      if (pendingRef.current?.noteId === noteId) {
        clearTimer();
        pendingRef.current = null;
      }
    },
    [clearTimer],
  );

  // Sync draft when switching active note or receiving external updates
  const activeNoteId = activeNote?.id ?? '';
  const activeNoteTitle = activeNote?.title ?? '';
  const activeNoteContent = activeNote?.content ?? '';

  useEffect(() => {
    if (lastNoteIdRef.current !== activeNoteId) {
      flushDraft();
      lastNoteIdRef.current = activeNoteId;
      setDraftTitle(activeNoteTitle);
      setDraftContent(activeNoteContent);
      return;
    }

    const pending = pendingRef.current;
    if (!pending || pending.noteId !== activeNoteId || pending.title === undefined) {
      setDraftTitle(activeNoteTitle);
    }
    if (!pending || pending.noteId !== activeNoteId || pending.content === undefined) {
      setDraftContent(activeNoteContent);
    }
  }, [activeNoteId, activeNoteTitle, activeNoteContent, flushDraft]);

  // Flush any pending edits on unmount
  useEffect(() => {
    return () => {
      flushDraft();
    };
  }, [flushDraft]);

  const scheduleCommit = useCallback(
    (noteId: string, patch: Partial<Pick<NoteItem, 'title' | 'content'>>) => {
      if (pendingRef.current && pendingRef.current.noteId !== noteId) {
        flushDraft();
      }
      pendingRef.current = {
        ...(pendingRef.current ?? { noteId }),
        noteId,
        ...patch,
      };
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        flushDraft();
      }, NOTE_DRAFT_DEBOUNCE_MS);
    },
    [clearTimer, flushDraft],
  );

  const handleTitleChange = useCallback(
    (value: string) => {
      setDraftTitle(value);
      if (!activeNoteId) return;
      scheduleCommit(activeNoteId, { title: value });
    },
    [activeNoteId, scheduleCommit],
  );

  const handleContentChange = useCallback(
    (value: string) => {
      setDraftContent(value);
      if (!activeNoteId) return;
      scheduleCommit(activeNoteId, { content: value });
    },
    [activeNoteId, scheduleCommit],
  );

  return {
    draftTitle,
    draftContent,
    handleTitleChange,
    handleContentChange,
    flushDraft,
    discardDraftForNote,
  };
}
