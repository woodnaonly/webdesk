import { createContext, useContext } from 'react';
import type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  FreeDragPreviewState,
  FreeStageSnapshotProvider,
} from './types';

export const EMPTY_FREE_DRAG_PREVIEW: FreeDragPreviewState = {
  activeItemId: null,
  ghostRect: null,
  groupPreviewRects: null,
  guides: [],
  snapBypassed: false,
};

export const DesktopDndActiveContext = createContext<ActiveDragMeta | null>(null);

export const DesktopDndGridFeedbackContext = createContext<DesktopDndGridFeedbackValue>({
  mergeTargetId: null,
  mergeTargetLabel: null,
  insertionIndicator: null,
  altBadgesVisible: false,
});

export const DesktopDndOverlayTargetsContext = createContext<DesktopDndOverlayTargetsValue>({
  hoveredPageDotIndex: null,
  isDockDropActive: false,
  isDraggingOutOfFolder: false,
});

export const DesktopDndFreeFeedbackContext =
  createContext<FreeDragPreviewState>(EMPTY_FREE_DRAG_PREVIEW);

export const DesktopDndActionsContext = createContext<(el: HTMLElement | null) => void>(() => {});

export const DesktopDndFreeStageContext = createContext<
  (provider: FreeStageSnapshotProvider | null) => void
>(() => {});

export function useActiveDrag(): ActiveDragMeta | null {
  return useContext(DesktopDndActiveContext);
}

export function useDesktopGridDnd(): DesktopDndGridFeedbackValue {
  return useContext(DesktopDndGridFeedbackContext);
}

export function useDesktopOverlayDnd(): DesktopDndOverlayTargetsValue {
  return useContext(DesktopDndOverlayTargetsContext);
}

export function useDesktopFreeDnd(): FreeDragPreviewState {
  return useContext(DesktopDndFreeFeedbackContext);
}

export function useRegisterFolderPanel(): (el: HTMLElement | null) => void {
  return useContext(DesktopDndActionsContext);
}

export function useRegisterFreeStage(): (provider: FreeStageSnapshotProvider | null) => void {
  return useContext(DesktopDndFreeStageContext);
}
