import type { DockItem, SearchEngine } from '../../../types/index.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import type { BootContext } from '../configSanitizer.ts';
import type { DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type DockAndSearchSlice = Pick<
  DesktopStoreState,
  | 'dock'
  | 'searchEngines'
  | 'activeEngineId'
  | 'searchHistory'
  | 'addDockItem'
  | 'removeDockItem'
  | 'reorderDockItems'
  | 'setActiveEngine'
  | 'toggleSearchEngine'
  | 'addCustomSearchEngine'
  | 'removeCustomSearchEngine'
  | 'addSearchHistory'
  | 'clearSearchHistory'
  | 'removeSearchHistoryItem'
>;

export function createDockAndSearchSlice(
  boot: BootContext,
): DesktopSliceCreator<DockAndSearchSlice> {
  return (set) => ({
    dock: boot.config.dock,
    searchEngines: boot.config.searchEngines,
    activeEngineId: boot.config.activeEngineId,
    searchHistory: boot.config.searchHistory,

    addDockItem: (item) => {
      set((state) => {
        const exists = state.dock.some(
          (d) =>
            (item.url && d.url === item.url) ||
            (item.action && d.action === item.action) ||
            (item.id && d.id === item.id),
        );
        if (exists) return state;
        const created: DockItem = {
          ...item,
          id: item.id || createId('dock'),
        };
        return { dock: [...state.dock, created] };
      });
      persistAndScheduleSync();
    },

    removeDockItem: (id) => {
      set((state) => ({
        dock: state.dock.filter((d) => d.id !== id),
      }));
      persistAndScheduleSync();
    },

    reorderDockItems: (fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        if (
          fromIndex < 0 ||
          fromIndex >= state.dock.length ||
          toIndex < 0 ||
          toIndex >= state.dock.length
        ) {
          return state;
        }
        const next = [...state.dock];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { dock: next };
      });
      persistAndScheduleSync();
    },

    setActiveEngine: (engineId) => {
      set({ activeEngineId: engineId });
      persistAndScheduleSync();
    },

    toggleSearchEngine: (engineId, enabled) => {
      set((state) => {
        const nextEngines = state.searchEngines.map((e) =>
          e.id === engineId ? { ...e, enabled: enabled ?? !e.enabled } : e,
        );
        const enabledList = nextEngines.filter((e) => e.enabled);
        if (enabledList.length === 0) return state;

        const nextActive = enabledList.some((e) => e.id === state.activeEngineId)
          ? state.activeEngineId
          : enabledList[0].id;
        return { searchEngines: nextEngines, activeEngineId: nextActive };
      });
      persistAndScheduleSync();
    },

    addCustomSearchEngine: ({ name, url, icon }) => {
      const created: SearchEngine = {
        id: createId('engine'),
        name: name.trim(),
        url: url.trim(),
        icon: icon?.trim() || undefined,
        enabled: true,
        isCustom: true,
      };
      set((state) => ({
        searchEngines: [...state.searchEngines, created],
      }));
      persistAndScheduleSync();
      return created;
    },

    removeCustomSearchEngine: (engineId) => {
      set((state) => {
        const nextEngines = state.searchEngines.filter((e) => e.id !== engineId);
        const enabledList = nextEngines.filter((e) => e.enabled);
        const nextActive = enabledList.some((e) => e.id === state.activeEngineId)
          ? state.activeEngineId
          : (enabledList[0]?.id ?? nextEngines[0]?.id ?? 'baidu');
        return { searchEngines: nextEngines, activeEngineId: nextActive };
      });
      persistAndScheduleSync();
    },

    addSearchHistory: (query) => {
      const trimmed = query.trim();
      if (!trimmed) return;
      set((state) => {
        const filtered = state.searchHistory.filter((q) => q !== trimmed);
        return { searchHistory: [trimmed, ...filtered].slice(0, 20) };
      });
      persistAndScheduleSync();
    },

    clearSearchHistory: () => {
      set({ searchHistory: [] });
      persistAndScheduleSync();
    },

    removeSearchHistoryItem: (query) => {
      set((state) => ({
        searchHistory: state.searchHistory.filter((q) => q !== query),
      }));
      persistAndScheduleSync();
    },
  });
}
