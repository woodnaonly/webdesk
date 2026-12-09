import type { DockItem, SearchEngine } from '../../../types/index.ts';
import { createId } from '../../../utils/layout.ts';
import { isSafeColorOrGradient } from '../../../utils/tileStyleSafety.ts';
import { sanitizeHttpUrl } from '../../../utils/urlSafety.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import { sanitizeSearchEngineBang, type BootContext } from '../configSanitizer.ts';
import type { DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type DockAndSearchSlice = Pick<
  DesktopStoreState,
  | 'dock'
  | 'searchEngines'
  | 'activeEngineId'
  | 'searchHistory'
  | 'addDockItem'
  | 'updateDockItem'
  | 'removeDockItem'
  | 'reorderDockItems'
  | 'setActiveEngine'
  | 'toggleSearchEngine'
  | 'addCustomSearchEngine'
  | 'updateSearchEngine'
  | 'reorderSearchEngines'
  | 'removeCustomSearchEngine'
  | 'addSearchHistory'
  | 'clearSearchHistory'
  | 'removeSearchHistoryItem'
>;

export function createDockAndSearchSlice(
  boot: BootContext,
): DesktopSliceCreator<DockAndSearchSlice> {
  return (set, get) => ({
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

    updateDockItem: (id, patch) => {
      let changed = false;
      set((state) => {
        const nextDock = state.dock.map((d) => {
          if (d.id !== id) return d;
          changed = true;
          const nextName =
            typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : d.name;
          const nextUrl =
            patch.url !== undefined
              ? patch.url.trim()
                ? sanitizeHttpUrl(patch.url, false) || d.url
                : undefined
              : d.url;
          const nextIcon =
            patch.icon !== undefined
              ? patch.icon.trim()
                ? sanitizeHttpUrl(patch.icon, true) || undefined
                : undefined
              : d.icon;
          const nextBgColor =
            patch.bgColor !== undefined
              ? patch.bgColor.trim() && isSafeColorOrGradient(patch.bgColor)
                ? patch.bgColor.trim()
                : undefined
              : d.bgColor;
          const nextIconText =
            patch.iconText !== undefined ? patch.iconText.trim() || undefined : d.iconText;
          return {
            ...d,
            name: nextName,
            url: nextUrl,
            icon: nextIcon,
            iconText: nextIconText,
            bgColor: nextBgColor,
            ...(patch.action !== undefined ? { action: patch.action } : {}),
          };
        });
        return changed ? { dock: nextDock } : state;
      });
      if (changed) {
        persistAndScheduleSync();
      }
    },

    removeDockItem: (id) => {
      const target = get().dock.find((d) => d.id === id);
      if (!target) return;
      get().pushUndoSnapshot(`移除 Dock「${target.name}」`);
      set((state) => ({
        dock: state.dock.filter((d) => d.id !== id),
      }));
      persistAndScheduleSync();
      get().notifyUndoableAction(`已从 Dock 移除「${target.name}」`);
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

    addCustomSearchEngine: ({ name, url, icon, bang }) => {
      const safeBang = sanitizeSearchEngineBang(bang);
      const safeIcon = icon?.trim() ? sanitizeHttpUrl(icon, true) || undefined : undefined;
      const created: SearchEngine = {
        id: createId('engine'),
        name: name.trim(),
        url: url.trim(),
        ...(safeIcon ? { icon: safeIcon } : {}),
        ...(safeBang ? { bang: safeBang } : {}),
        enabled: true,
        isCustom: true,
      };
      set((state) => ({
        searchEngines: [...state.searchEngines, created],
      }));
      persistAndScheduleSync();
      return created;
    },

    updateSearchEngine: (id, patch) => {
      let changed = false;
      set((state) => {
        const nextEngines = state.searchEngines.map((engine) => {
          if (engine.id !== id) return engine;
          const nextName =
            typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : engine.name;
          let nextUrl = engine.url;
          if (typeof patch.url === 'string' && patch.url.trim()) {
            const candidate = patch.url.trim();
            if (sanitizeHttpUrl(candidate.replace(/\{query\}/g, 'webdesk'), false)) {
              nextUrl = candidate;
            }
          }
          const nextIcon =
            patch.icon !== undefined
              ? patch.icon.trim()
                ? sanitizeHttpUrl(patch.icon, true) || undefined
                : undefined
              : engine.icon;
          const nextBang =
            patch.bang !== undefined ? sanitizeSearchEngineBang(patch.bang) : engine.bang;
          const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : engine.enabled;
          changed = true;
          return {
            ...engine,
            name: nextName,
            url: nextUrl,
            icon: nextIcon,
            bang: nextBang,
            enabled: nextEnabled,
          };
        });
        if (!changed) return state;
        const enabledList = nextEngines.filter((e) => e.enabled);
        if (enabledList.length === 0) return state;
        const nextActive = enabledList.some((e) => e.id === state.activeEngineId)
          ? state.activeEngineId
          : enabledList[0].id;
        return { searchEngines: nextEngines, activeEngineId: nextActive };
      });
      if (changed) {
        persistAndScheduleSync();
      }
    },

    reorderSearchEngines: (fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        if (
          fromIndex < 0 ||
          fromIndex >= state.searchEngines.length ||
          toIndex < 0 ||
          toIndex >= state.searchEngines.length
        ) {
          return state;
        }
        const next = [...state.searchEngines];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { searchEngines: next };
      });
      persistAndScheduleSync();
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
