import { create } from 'zustand';
import type { DesktopItem, DockItem, SettingsTabId } from '@/types';

export type ModalId =
  | 'settings'
  | 'wallpaper'
  | 'addIcon'
  | 'auth'
  | 'searchEngines'
  | 'guide'
  | 'bookmarks'
  | 'jsonTool'
  | 'qrTool'
  | 'aiChat'
  | 'backup'
  | 'editItem'
  | 'extensions'
  | null;

export type ModalType = ModalId;

export type AddIconTabId = 'directory' | 'widgets' | 'custom';

export interface EditingItemTarget {
  item: DesktopItem;
  pageIndex: number;
  folderId?: string | null;
}

export type ContextMenuTarget =
  | { type: 'desktop'; pageIndex: number }
  | { type: 'item'; item: DesktopItem; pageIndex: number; folderId?: string | null }
  | { type: 'dock'; item: DockItem };

export interface ContextMenuState {
  x: number;
  y: number;
  target: ContextMenuTarget;
}

export interface ModalStoreState {
  activeModal: ModalId;
  settingsTab: SettingsTabId;
  wallpaperTab: string;
  addIconTab: AddIconTabId;
  openFolderId: string | null;
  editingItem: EditingItemTarget | null;
  contextMenu: ContextMenuState | null;

  openModal: (modal: Exclude<ModalId, null>, options?: {
    settingsTab?: SettingsTabId;
    wallpaperTab?: string;
    addIconTab?: AddIconTabId;
  }) => void;
  closeModal: () => void;
  setSettingsTab: (tab: SettingsTabId) => void;
  setWallpaperTab: (tab: string) => void;
  setAddIconTab: (tab: AddIconTabId) => void;
  openFolder: (folderId: string) => void;
  closeFolder: () => void;
  openEditItem: (target: EditingItemTarget) => void;
  closeEditItem: () => void;
  openContextMenu: (x: number, y: number, target: ContextMenuTarget) => void;
  closeContextMenu: () => void;
}

export const useModalStore = create<ModalStoreState>((set) => ({
  activeModal: null,
  settingsTab: 'openMode',
  wallpaperTab: 'bing',
  addIconTab: 'directory',
  openFolderId: null,
  editingItem: null,
  contextMenu: null,

  openModal: (modal, options) =>
    set((state) => ({
      activeModal: modal,
      contextMenu: null,
      settingsTab: options?.settingsTab ?? state.settingsTab,
      wallpaperTab: options?.wallpaperTab ?? state.wallpaperTab,
      addIconTab: options?.addIconTab ?? state.addIconTab,
    })),

  closeModal: () =>
    set({
      activeModal: null,
      editingItem: null,
    }),

  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setWallpaperTab: (wallpaperTab) => set({ wallpaperTab }),
  setAddIconTab: (addIconTab) => set({ addIconTab }),

  openFolder: (folderId) =>
    set({
      openFolderId: folderId,
      contextMenu: null,
    }),

  closeFolder: () => set({ openFolderId: null }),

  openEditItem: (editingItem) =>
    set({
      editingItem,
      activeModal: 'editItem',
      contextMenu: null,
    }),

  closeEditItem: () =>
    set((state) => ({
      editingItem: null,
      activeModal: state.activeModal === 'editItem' ? null : state.activeModal,
    })),

  openContextMenu: (x, y, target) =>
    set({
      contextMenu: { x, y, target },
    }),

  closeContextMenu: () => set({ contextMenu: null }),
}));
