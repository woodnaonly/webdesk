import { createContext, useContext } from 'react';
import type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
} from './types';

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

export const DesktopDndActionsContext = createContext<(el: HTMLElement | null) => void>(() => {});

export function useActiveDrag(): ActiveDragMeta | null {
  return useContext(DesktopDndActiveContext);
}

export function useDesktopGridDnd(): DesktopDndGridFeedbackValue {
  return useContext(DesktopDndGridFeedbackContext);
}

export function useDesktopOverlayDnd(): DesktopDndOverlayTargetsValue {
  return useContext(DesktopDndOverlayTargetsContext);
}

export function useRegisterFolderPanel(): (el: HTMLElement | null) => void {
  return useContext(DesktopDndActionsContext);
}
