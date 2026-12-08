export { WallpaperLayer } from './WallpaperLayer';
export { TopBar } from './TopBar';
export { ClockWidget } from './ClockWidget';
export { SearchBar } from './SearchBar';
export { DesktopTile } from './DesktopTile';
export type { DesktopTileProps } from './DesktopTile';
export { DesktopGrid } from './DesktopGrid';
export {
  DesktopDndCoordinator,
  useActiveDrag,
  useDesktopDnd,
  useDesktopGridDnd,
  useDesktopOverlayDnd,
  useRegisterFolderPanel,
} from './DesktopDndCoordinator';
export type {
  ActiveDragMeta,
  DesktopDndContextValue,
  DesktopDndGridFeedbackValue,
  DesktopDndOverlayTargetsValue,
  DragZone,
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
