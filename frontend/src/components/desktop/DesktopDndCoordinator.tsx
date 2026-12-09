import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { createDesktopCollisionDetection } from './dnd/collisionDetection';
import { DesktopDragOverlayContent, EditModeFloatingBar } from './dnd/DesktopDragOverlay';
import type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
} from './dnd/types';
import { useAltQuickLaunch } from './dnd/useAltQuickLaunch';
import { useDesktopDragFeedback } from './dnd/useDesktopDragFeedback';

export type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
};

const DesktopDndActiveContext = createContext<ActiveDragMeta | null>(null);

const DesktopDndGridFeedbackContext = createContext<DesktopDndGridFeedbackValue>({
  mergeTargetId: null,
  centerHoverTargetId: null,
  altBadgesVisible: false,
});

const DesktopDndOverlayTargetsContext = createContext<DesktopDndOverlayTargetsValue>({
  hoveredPageDotIndex: null,
  isDockDropActive: false,
  isDraggingOutOfFolder: false,
});

const DesktopDndActionsContext = createContext<(el: HTMLElement | null) => void>(() => {});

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

export const DesktopDndCoordinator: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const safePageIndex = useDesktopStore((s) =>
    Math.max(0, Math.min(s.currentPage, Math.max(0, s.pages.length - 1))),
  );
  const currentItems = useDesktopStore(
    (s) => s.pages[Math.max(0, Math.min(s.currentPage, Math.max(0, s.pages.length - 1)))]?.items,
  );
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const iconRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const dockIconSize = useDesktopStore((s) => s.settings.dock.iconSize);
  const folderTileSize = useDesktopStore((s) => Math.max(56, Math.min(72, s.settings.icon.size)));

  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const openModal = useModalStore((s) => s.openModal);
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);

  const folderPanelElRef = useRef<HTMLElement | null>(null);
  const registerFolderPanelElement = useCallback((el: HTMLElement | null) => {
    folderPanelElRef.current = el;
  }, []);

  const { altBadgesVisible, hideAltBadges } = useAltQuickLaunch();

  const onDragStartCleanups = useCallback(() => {
    closeContextMenu();
    hideAltBadges();
  }, [closeContextMenu, hideAltBadges]);

  const {
    activeDrag,
    mergeTargetId,
    centerHoverTargetId,
    hoveredPageDotIndex,
    isDockDropActive,
    isDraggingOutOfFolder,
    handleDragStart,
    evaluateDragFeedback,
    handleDragEnd,
    resetAllDragTransient,
  } = useDesktopDragFeedback({
    currentItems,
    folderPanelElRef,
    onDragStartCleanups,
  });

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const collisionDetection = useMemo(
    () =>
      createDesktopCollisionDetection(
        () => folderPanelElRef.current?.getBoundingClientRect() ?? null,
      ),
    [],
  );

  const gridFeedbackValue = useMemo<DesktopDndGridFeedbackValue>(
    () => ({
      mergeTargetId,
      centerHoverTargetId,
      altBadgesVisible,
    }),
    [altBadgesVisible, centerHoverTargetId, mergeTargetId],
  );

  const overlayTargetsValue = useMemo<DesktopDndOverlayTargetsValue>(
    () => ({
      hoveredPageDotIndex,
      isDockDropActive,
      isDraggingOutOfFolder,
    }),
    [hoveredPageDotIndex, isDockDropActive, isDraggingOutOfFolder],
  );

  return (
    <DesktopDndActionsContext.Provider value={registerFolderPanelElement}>
      <DesktopDndActiveContext.Provider value={activeDrag}>
        <DesktopDndGridFeedbackContext.Provider value={gridFeedbackValue}>
          <DesktopDndOverlayTargetsContext.Provider value={overlayTargetsValue}>
            <DndContext
              sensors={sensors}
              collisionDetection={collisionDetection}
              onDragStart={handleDragStart}
              onDragMove={evaluateDragFeedback}
              onDragOver={evaluateDragFeedback}
              onDragEnd={handleDragEnd}
              onDragCancel={resetAllDragTransient}
            >
              {children}

              {isEditMode && layoutMode !== 'minimal' && (
                <EditModeFloatingBar
                  onAddIcon={() => openModal('addIcon')}
                  onFinishEditMode={() => setEditMode(false)}
                />
              )}

              <DragOverlay
                zIndex={120}
                dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}
              >
                <DesktopDragOverlayContent
                  activeDrag={activeDrag}
                  safePageIndex={safePageIndex}
                  isDraggingOutOfFolder={isDraggingOutOfFolder}
                  iconRadius={iconRadius}
                  dockIconSize={dockIconSize}
                  folderTileSize={folderTileSize}
                />
              </DragOverlay>
            </DndContext>
          </DesktopDndOverlayTargetsContext.Provider>
        </DesktopDndGridFeedbackContext.Provider>
      </DesktopDndActiveContext.Provider>
    </DesktopDndActionsContext.Provider>
  );
};
