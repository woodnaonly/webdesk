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
import { DesktopDragOverlayContent } from './dnd/DesktopDragOverlay';
import {
  DesktopDndActionsContext,
  DesktopDndActiveContext,
  DesktopDndFreeFeedbackContext,
  DesktopDndFreeStageContext,
  DesktopDndGridFeedbackContext,
  DesktopDndOverlayTargetsContext,
  useActiveDrag,
  useDesktopFreeDnd,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
  useRegisterFreeStage,
} from './dnd/dndContexts';
import type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
  FreeDragPreviewState,
  FreeStageSnapshotProvider,
} from './dnd/types';
import { useAltQuickLaunch } from './dnd/useAltQuickLaunch';
import { useDesktopDragFeedback } from './dnd/useDesktopDragFeedback';

export {
  useActiveDrag,
  useDesktopFreeDnd,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
  useRegisterFreeStage,
};
export type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
  FreeDragPreviewState,
  FreeStageSnapshotProvider,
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
  const iconRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const dockIconSize = useDesktopStore((s) => s.settings.dock.iconSize);
  const folderTileSize = useDesktopStore((s) => Math.max(56, Math.min(72, s.settings.icon.size)));

  const closeContextMenu = useModalStore((s) => s.closeContextMenu);

  const folderPanelElRef = useRef<HTMLElement | null>(null);
  const registerFolderPanelElement = useCallback((el: HTMLElement | null) => {
    folderPanelElRef.current = el;
  }, []);

  const freeStageProviderRef = useRef<FreeStageSnapshotProvider | null>(null);
  const registerFreeStageProvider = useCallback((provider: FreeStageSnapshotProvider | null) => {
    freeStageProviderRef.current = provider;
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
    freeDragPreview,
    getCachedFolderPanelRect,
    handleDragStart,
    evaluateDragFeedback,
    handleDragEnd,
    resetAllDragTransient,
  } = useDesktopDragFeedback({
    currentItems,
    folderPanelElRef,
    freeStageProviderRef,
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
      <DesktopDndFreeStageContext.Provider value={registerFreeStageProvider}>
        <DesktopDndActiveContext.Provider value={activeDrag}>
          <DesktopDndGridFeedbackContext.Provider value={gridFeedbackValue}>
            <DesktopDndOverlayTargetsContext.Provider value={overlayTargetsValue}>
              <DesktopDndFreeFeedbackContext.Provider value={freeDragPreview}>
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

                  <DragOverlay
                    zIndex={120}
                    dropAnimation={
                      activeDrag?.zone === 'free'
                        ? null
                        : { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
                    }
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
              </DesktopDndFreeFeedbackContext.Provider>
            </DesktopDndOverlayTargetsContext.Provider>
          </DesktopDndGridFeedbackContext.Provider>
        </DesktopDndActiveContext.Provider>
      </DesktopDndFreeStageContext.Provider>
    </DesktopDndActionsContext.Provider>
  );
};
