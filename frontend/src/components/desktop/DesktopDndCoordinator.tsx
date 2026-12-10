import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  type TouchSensorOptions,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { createDesktopCollisionDetection } from './dnd/collisionDetection';
import { DesktopDragOverlayContent, EditModeFloatingBar } from './dnd/DesktopDragOverlay';
import {
  DesktopDndActionsContext,
  DesktopDndActiveContext,
  DesktopDndGridFeedbackContext,
  DesktopDndOverlayTargetsContext,
  useActiveDrag,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
} from './dnd/dndContexts';
import type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
} from './dnd/types';
import { useAltQuickLaunch } from './dnd/useAltQuickLaunch';
import { useDesktopDragFeedback } from './dnd/useDesktopDragFeedback';

export { useActiveDrag, useDesktopGridDnd, useDesktopOverlayDnd, useRegisterFolderPanel };
export type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
};

/**
 * Guarded TouchSensor that stays inert outside desktop edit mode so touch
 * scrolling and horizontal page swipes never trigger accidental drags.
 * Keeping a constant sensor array prevents @dnd-kit's useSensorSetup effect
 * dependency list from changing length across edit-mode transitions.
 */
class EditModeTouchSensor extends TouchSensor {
  static activators = [
    {
      eventName: 'onTouchStart' as const,
      handler: (
        { nativeEvent: event }: React.TouchEvent,
        { onActivation }: TouchSensorOptions,
      ): boolean => {
        if (!useDesktopStore.getState().isEditMode) {
          return false;
        }
        if (event.touches.length > 1) {
          return false;
        }
        onActivation?.({ event });
        return true;
      },
    },
  ];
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
    mergeTargetLabel,
    insertionIndicator,
    hoveredPageDotIndex,
    isDockDropActive,
    isDraggingOutOfFolder,
    getCachedFolderPanelRect,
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
    useSensor(EditModeTouchSensor, {
      activationConstraint: {
        delay: 80,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const collisionDetection = useMemo(
    () => createDesktopCollisionDetection(getCachedFolderPanelRect),
    [getCachedFolderPanelRect],
  );

  const gridFeedbackValue = useMemo<DesktopDndGridFeedbackValue>(
    () => ({
      mergeTargetId,
      mergeTargetLabel,
      insertionIndicator,
      altBadgesVisible,
    }),
    [altBadgesVisible, insertionIndicator, mergeTargetId, mergeTargetLabel],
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
                  isMergingIntoTarget={mergeTargetId !== null}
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
