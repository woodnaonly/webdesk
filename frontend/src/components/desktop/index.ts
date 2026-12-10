export { WallpaperLayer } from './WallpaperLayer';
export { TopBar } from './TopBar';
export { ClockWidget } from './ClockWidget';
export { SearchBar } from './SearchBar';
export { DesktopTile } from './DesktopTile';
export type { DesktopTileProps } from './DesktopTile';
export { DesktopGrid } from './DesktopGrid';
export { FreeDesktopCanvas } from './FreeDesktopCanvas';
export type { FreeDesktopCanvasProps } from './FreeDesktopCanvas';
export {
  DesktopDndCoordinator,
  useActiveDrag,
  useDesktopFreeDnd,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
  useRegisterFreeStage,
} from './DesktopDndCoordinator';
export type {
  ActiveDragMeta,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
  FreeDragPreviewState,
  FreeStageSnapshotProvider,
} from './DesktopDndCoordinator';
export { isEditableElement, openFolderUrlsInBackground } from './desktopHelpers';
export { REGISTRY_LUCIDE_ICONS, resolveRegistryLucideIcon } from './lucideIcons';
export type { LucideGlyph } from './lucideIcons';
export { FolderModal } from './FolderModal';
export { PageDots } from './PageDots';
export { DockBar } from './DockBar';
export { ContextMenu } from './ContextMenu';
export { PreviewBanner } from './PreviewBanner';
export { RescueModal } from './RescueModal';
export { ToastContainer, toast } from './ToastContainer';
export type { ToastItem, ToastType } from './ToastContainer';
export { TileIconVisual, triggerSystemAction } from './TileVisual';
export type { TileIconVisualProps } from './TileVisual';
