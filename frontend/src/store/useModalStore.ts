import { create } from 'zustand';
import type { DesktopItem, DockItem, SettingsTabId } from '../types/index.ts';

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
  | 'backup'
  | 'editItem'
  | 'extensions'
  | 'share'
  | null;

export type ModalType = ModalId;

export type AddIconTabId = 'directory' | 'widgets' | 'tools' | 'custom';
export type AuthModalInitialTab = 'login' | 'register';

export interface EditingItemTarget {
  item: DesktopItem;
  pageIndex: number;
  folderId?: string | null;
}

export interface IframePreviewTarget {
  url: string;
  title: string;
}

export interface ConfirmDialogRequest {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}

export type ContextMenuTarget =
  | { type: 'desktop'; pageIndex: number }
  | { type: 'item'; item: DesktopItem; pageIndex: number; folderId?: string | null }
  | { type: 'dock'; item: DockItem }
  | { type: 'clock' }
  | { type: 'searchBar' }
  | { type: 'pageDot'; pageIndex: number; pageId?: string };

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
  authInitialTab: AuthModalInitialTab;
  authPrefillInviteCode: string;
  openFolderId: string | null;
  editingItem: EditingItemTarget | null;
  contextMenu: ContextMenuState | null;

  /** In-page iframe quick preview modal state */
  iframePreview: IframePreviewTarget | null;
  /** Non-blocking in-app confirmation dialog (replaces blocking window.confirm) */
  confirmDialog: ConfirmDialogRequest | null;
  /** Emergency custom CSS / config rescue modal (`Ctrl/Cmd + Shift + ?`) */
  rescueModalOpen: boolean;
  /** Transient item ID highlighted after Omni-Search `Ctrl+Enter` jump */
  highlightedItemId: string | null;

  openModal: (
    modal: Exclude<ModalId, null>,
    options?: {
      settingsTab?: SettingsTabId;
      wallpaperTab?: string;
      addIconTab?: AddIconTabId;
      authTab?: AuthModalInitialTab;
      inviteCode?: string;
    },
  ) => void;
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

  openIframePreview: (urlOrTarget: string | IframePreviewTarget, title?: string) => void;
  closeIframePreview: () => void;

  openConfirmDialog: (request: ConfirmDialogRequest) => void;
  closeConfirmDialog: () => void;

  setRescueModalOpen: (open: boolean) => void;
  flashHighlightItem: (id: string | null, durationMs?: number) => void;
}

let highlightClearTimer: ReturnType<typeof setTimeout> | null = null;

export const useModalStore = create<ModalStoreState>((set, get) => ({
  activeModal: null,
  settingsTab: 'openMode',
  wallpaperTab: 'bing',
  addIconTab: 'directory',
  authInitialTab: 'login',
  authPrefillInviteCode: '',
  openFolderId: null,
  editingItem: null,
  contextMenu: null,

  iframePreview: null,
  confirmDialog: null,
  rescueModalOpen: false,
  highlightedItemId: null,

  openModal: (modal, options) =>
    set((state) => ({
      activeModal: modal,
      contextMenu: null,
      settingsTab: options?.settingsTab ?? state.settingsTab,
      wallpaperTab: options?.wallpaperTab ?? state.wallpaperTab,
      addIconTab: options?.addIconTab ?? state.addIconTab,
      authInitialTab: modal === 'auth' ? (options?.authTab ?? 'login') : state.authInitialTab,
      authPrefillInviteCode:
        modal === 'auth' ? (options?.inviteCode ?? '') : state.authPrefillInviteCode,
    })),

  closeModal: () =>
    set({
      activeModal: null,
      editingItem: null,
      authInitialTab: 'login',
      authPrefillInviteCode: '',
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

  openIframePreview: (urlOrTarget, title) => {
    const target: IframePreviewTarget =
      typeof urlOrTarget === 'string'
        ? { url: urlOrTarget, title: title?.trim() || urlOrTarget }
        : urlOrTarget;
    set({
      iframePreview: target,
      contextMenu: null,
    });
  },

  closeIframePreview: () => set({ iframePreview: null }),

  openConfirmDialog: (confirmDialog) => {
    const previous = get().confirmDialog;
    if (previous && previous !== confirmDialog && typeof previous.onCancel === 'function') {
      set({ confirmDialog: null });
      try {
        previous.onCancel();
      } catch {
        // Isolate previous dialog cancel callback errors
      }
    }
    set({ confirmDialog, contextMenu: null });
  },

  closeConfirmDialog: () => set({ confirmDialog: null }),

  setRescueModalOpen: (rescueModalOpen) => set({ rescueModalOpen }),

  flashHighlightItem: (id, durationMs = 2400) => {
    if (highlightClearTimer !== null) {
      clearTimeout(highlightClearTimer);
      highlightClearTimer = null;
    }
    set({ highlightedItemId: id });
    if (id) {
      highlightClearTimer = setTimeout(
        () => {
          highlightClearTimer = null;
          set((state) => (state.highlightedItemId === id ? { highlightedItemId: null } : state));
        },
        Math.max(300, durationMs),
      );
    }
  },
}));
