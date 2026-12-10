import { configApi } from '../../../api/endpoints.ts';
import { createMinimalDefaultSettings } from '../../../data/minimalDefaults.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import {
  sanitizeClockSettings,
  sanitizeColorSettings,
  sanitizeDockSettings,
  sanitizeIconSettings,
  sanitizeLayoutSettings,
  sanitizeOpenModeSettings,
  sanitizeSearchBarSettings,
  sanitizeWallpaperSettings,
  type BootContext,
} from '../configSanitizer.ts';
import type { DesktopRuntimeRefs, DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type SettingsSlice = Pick<
  DesktopStoreState,
  | 'settings'
  | 'favoriteWallpapers'
  | 'extra'
  | 'updateSettings'
  | 'setWallpaper'
  | 'toggleFavoriteWallpaper'
  | 'toggleLayoutMode'
  | 'resetSettings'
  | 'resetIcons'
>;

export function createSettingsSlice(
  boot: BootContext,
  refs: DesktopRuntimeRefs,
): DesktopSliceCreator<SettingsSlice> {
  return (set, get) => ({
    settings: boot.config.settings,
    favoriteWallpapers: boot.config.favoriteWallpapers,
    extra: boot.config.extra,

    updateSettings: (patch) => {
      set((state) => {
        const prev = state.settings;
        const nextOpenMode =
          patch.openMode !== undefined
            ? sanitizeOpenModeSettings({ ...prev.openMode, ...patch.openMode }, prev.openMode)
            : prev.openMode;
        const nextSearchBar =
          patch.searchBar !== undefined
            ? sanitizeSearchBarSettings({ ...prev.searchBar, ...patch.searchBar }, prev.searchBar)
            : prev.searchBar;
        const nextDock =
          patch.dock !== undefined
            ? sanitizeDockSettings({ ...prev.dock, ...patch.dock }, prev.dock)
            : prev.dock;
        const nextIcon =
          patch.icon !== undefined
            ? sanitizeIconSettings({ ...prev.icon, ...patch.icon }, prev.icon)
            : prev.icon;
        const nextClock =
          patch.clock !== undefined
            ? sanitizeClockSettings({ ...prev.clock, ...patch.clock }, prev.clock)
            : prev.clock;
        const nextWallpaper =
          patch.wallpaper !== undefined
            ? sanitizeWallpaperSettings({ ...prev.wallpaper, ...patch.wallpaper }, prev.wallpaper)
            : prev.wallpaper;
        const nextLayout =
          patch.layout !== undefined
            ? sanitizeLayoutSettings({ ...prev.layout, ...patch.layout }, prev.layout)
            : prev.layout;
        const nextColor =
          patch.color !== undefined
            ? sanitizeColorSettings({ ...(prev.color ?? {}), ...patch.color })
            : prev.color;

        if (
          nextOpenMode === prev.openMode &&
          nextSearchBar === prev.searchBar &&
          nextDock === prev.dock &&
          nextIcon === prev.icon &&
          nextClock === prev.clock &&
          nextWallpaper === prev.wallpaper &&
          nextLayout === prev.layout &&
          nextColor === prev.color
        ) {
          return state;
        }

        return {
          settings: {
            openMode: nextOpenMode,
            searchBar: nextSearchBar,
            dock: nextDock,
            icon: nextIcon,
            clock: nextClock,
            wallpaper: nextWallpaper,
            layout: nextLayout,
            ...(nextColor !== undefined ? { color: nextColor } : {}),
          },
        };
      });
      persistAndScheduleSync();
    },

    setWallpaper: (wallpaper) => {
      get().updateSettings({ wallpaper });
    },

    toggleFavoriteWallpaper: (urlOrId) => {
      set((state) => {
        const exists = state.favoriteWallpapers.includes(urlOrId);
        return {
          favoriteWallpapers: exists
            ? state.favoriteWallpapers.filter((w) => w !== urlOrId)
            : [urlOrId, ...state.favoriteWallpapers],
        };
      });
      persistAndScheduleSync();
    },

    toggleLayoutMode: () => {
      const current = get().settings.layout.mode;
      get().updateSettings({
        layout: { mode: current === 'widget' ? 'minimal' : 'widget' },
      });
    },

    resetSettings: async () => {
      if (!get().isPreviewMode && get().cloudSyncEnabled) {
        try {
          const res = await configApi.resetSettings();
          get().applyRemoteConfig(res.config, res.version, res.updatedAt);
          return;
        } catch {
          // Fall through to local reset
        }
      }
      set({ settings: createMinimalDefaultSettings() });
      persistAndScheduleSync();
    },

    resetIcons: async () => {
      if (!get().isPreviewMode && get().cloudSyncEnabled) {
        try {
          const res = await configApi.resetIcons();
          get().applyRemoteConfig(res.config, res.version, res.updatedAt);
          return;
        } catch {
          // Fall through to local reset
        }
      }
      const { createDefaultDock, createDefaultPages } = await import(
        '../../../data/defaultPresets.ts'
      );
      get().clearUndoStack();
      refs.lastDeletedSnapshot = null;
      set({
        pages: createDefaultPages(),
        dock: createDefaultDock(),
        currentPage: 0,
      });
      persistAndScheduleSync();
    },
  });
}
