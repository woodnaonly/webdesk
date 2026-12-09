import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { directoryApi } from '@/api/endpoints';
import {
  DEFAULT_PRESETS,
  type DirectoryCatalogPresets,
  loadDirectoryCatalogAsync,
} from '@/data/defaultPresets';
import { TOOL_LIST, type ToolRegistryEntry } from '@/registry/toolRegistry';
import {
  WIDGET_LIST,
  type WidgetCategory,
  type WidgetRegistryEntry,
} from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { AddIconTabId } from '@/store/useModalStore';
import type { DesktopItem, DirectoryLink, ItemSize } from '@/types';
import { getFallbackColor, getFallbackIconText, getFaviconUrl } from '@/utils/layout';

function matchesToolOnItem(item: DesktopItem, tool: ToolRegistryEntry): boolean {
  if (item.config && item.config.toolId === tool.id) return true;
  if (tool.action && item.action === tool.action) return true;
  return false;
}

export function useAddIconCatalog(open: boolean, addIconTab: AddIconTabId) {
  const addItemToDesktop = useDesktopStore((s) => s.addItemToDesktop);
  const addItemToFolder = useDesktopStore((s) => s.addItemToFolder);
  const addDockItem = useDesktopStore((s) => s.addDockItem);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const pages = useDesktopStore((s) => s.pages);
  const dock = useDesktopStore((s) => s.dock);

  const [catalog, setCatalog] = useState<DirectoryCatalogPresets>(() => ({
    categories: DEFAULT_PRESETS.categories,
    roles: DEFAULT_PRESETS.roles,
    directoryLinks: DEFAULT_PRESETS.directoryLinks,
  }));

  const [keyword, setKeyword] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>(
    () => DEFAULT_PRESETS.categories[0]?.id ?? 'career',
  );
  const [selectedRole, setSelectedRole] = useState<string>(
    () => DEFAULT_PRESETS.roles[0]?.id ?? 'recommended',
  );
  const [links, setLinks] = useState<DirectoryLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [addedIds, setAddedIds] = useState<Record<string, boolean>>({});

  const [widgetCategoryFilter, setWidgetCategoryFilter] = useState<'all' | WidgetCategory>('all');
  const [widgetSizes, setWidgetSizes] = useState<Record<string, ItemSize>>(() => {
    const initial: Record<string, ItemSize> = {};
    for (const w of WIDGET_LIST) {
      initial[w.type] = w.defaultSize;
    }
    return initial;
  });

  const remoteCacheRef = useRef<Map<string, DirectoryLink[]>>(new Map());
  const flashTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = flashTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadDirectoryCatalogAsync()
      .then((loaded) => {
        if (cancelled) return;
        setCatalog(loaded);
        if (loaded.categories.length > 0) {
          setSelectedCategory((prev) =>
            loaded.categories.some((c) => c.id === prev) ? prev : loaded.categories[0].id,
          );
        }
        if (loaded.roles.length > 0) {
          setSelectedRole((prev) =>
            loaded.roles.some((r) => r.id === prev) ? prev : loaded.roles[0].id,
          );
        }
      })
      .catch(() => {
        // Keep minimal defaults on chunk load failure
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const existingUrls = useMemo(() => {
    const set = new Set<string>();
    const page = pages[currentPage];
    if (!page) return set;
    for (const it of page.items) {
      if (it.url) set.add(it.url);
      if (it.children) {
        for (const c of it.children) {
          if (c.url) set.add(c.url);
        }
      }
    }
    return set;
  }, [pages, currentPage]);

  const widgetInstanceStats = useMemo(() => {
    const totalByType: Record<string, number> = {};
    const currentPageByType: Record<string, number> = {};
    pages.forEach((page, pIdx) => {
      for (const item of page.items) {
        if (item.type === 'widget' && item.widgetType) {
          totalByType[item.widgetType] = (totalByType[item.widgetType] ?? 0) + 1;
          if (pIdx === currentPage) {
            currentPageByType[item.widgetType] = (currentPageByType[item.widgetType] ?? 0) + 1;
          }
        }
      }
    });
    return { totalByType, currentPageByType };
  }, [pages, currentPage]);

  const toolPlacementStats = useMemo(() => {
    const onDesktop = new Set<string>();
    const onCurrentPage = new Set<string>();
    const onDock = new Set<string>();

    for (const tool of TOOL_LIST) {
      pages.forEach((page, pIdx) => {
        for (const item of page.items) {
          if (matchesToolOnItem(item, tool)) {
            onDesktop.add(tool.id);
            if (pIdx === currentPage) onCurrentPage.add(tool.id);
          }
          if (item.type === 'folder' && item.children) {
            for (const child of item.children) {
              if (matchesToolOnItem(child, tool)) {
                onDesktop.add(tool.id);
                if (pIdx === currentPage) onCurrentPage.add(tool.id);
              }
            }
          }
        }
      });

      const inDock = dock.some((d) =>
        tool.action ? d.action === tool.action : d.name === tool.name,
      );
      if (inDock) {
        onDock.add(tool.id);
      }
    }

    return { onDesktop, onCurrentPage, onDock };
  }, [pages, currentPage, dock]);

  const filterLocalLinks = useCallback(
    (categoryId: string, roleId: string, q: string): DirectoryLink[] => {
      const trimmed = q.trim().toLowerCase();
      return catalog.directoryLinks.filter((link) => {
        if (trimmed) {
          const hay = `${link.name} ${link.description} ${link.url}`.toLowerCase();
          return hay.includes(trimmed);
        }
        if (categoryId === 'career') {
          if (link.categoryId !== 'career') return false;
          if (roleId && roleId !== 'recommended') {
            return link.roleTag === roleId;
          }
          return true;
        }
        return link.categoryId === categoryId;
      });
    },
    [catalog.directoryLinks],
  );

  const filterLocalLinksRef = useRef(filterLocalLinks);
  filterLocalLinksRef.current = filterLocalLinks;

  const trimmedKeyword = keyword.trim();
  const effectiveCategory = trimmedKeyword ? undefined : selectedCategory;
  const effectiveRole =
    !trimmedKeyword && selectedCategory === 'career' && selectedRole !== 'recommended'
      ? selectedRole
      : undefined;
  const directoryQueryKey = useMemo(
    () =>
      JSON.stringify({
        category: effectiveCategory ?? '',
        role: effectiveRole ?? '',
        q: trimmedKeyword,
      }),
    [effectiveCategory, effectiveRole, trimmedKeyword],
  );

  // Refresh local fallback results when async catalog finishes loading, without re-firing remote API requests
  useEffect(() => {
    if (!open || addIconTab !== 'directory') return;
    if (remoteCacheRef.current.has(directoryQueryKey)) return;
    setLinks(
      filterLocalLinks(
        effectiveCategory ?? 'career',
        effectiveRole ?? 'recommended',
        trimmedKeyword,
      ),
    );
  }, [
    open,
    addIconTab,
    directoryQueryKey,
    effectiveCategory,
    effectiveRole,
    trimmedKeyword,
    filterLocalLinks,
  ]);

  // Deduplicated, AbortController-guarded remote directory fetch decoupled from local catalog hydration
  useEffect(() => {
    if (!open || addIconTab !== 'directory') {
      setLinksLoading(false);
      return;
    }

    const cachedRemote = remoteCacheRef.current.get(directoryQueryKey);
    if (cachedRemote) {
      setLinks(cachedRemote);
      setLinksLoading(false);
      return;
    }

    const localResult = filterLocalLinksRef.current(
      effectiveCategory ?? 'career',
      effectiveRole ?? 'recommended',
      trimmedKeyword,
    );
    setLinks(localResult);
    setLinksLoading(false);

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      setLinksLoading(true);
      try {
        const res = await directoryApi.getLinks(
          {
            category: effectiveCategory,
            role: effectiveRole,
            q: trimmedKeyword || undefined,
            limit: 120,
          },
          { signal: controller.signal, dedupe: true },
        );
        if (!controller.signal.aborted && res.items && res.items.length > 0) {
          remoteCacheRef.current.set(directoryQueryKey, res.items);
          setLinks(res.items);
        }
      } catch {
        // Keep seamless local fallback (and silently ignore AbortError)
      } finally {
        if (!controller.signal.aborted) {
          setLinksLoading(false);
        }
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, addIconTab, effectiveCategory, effectiveRole, trimmedKeyword, directoryQueryKey]);

  const filteredWidgets = useMemo(() => {
    const q = addIconTab === 'widgets' ? keyword.trim().toLowerCase() : '';
    return WIDGET_LIST.filter((w) => {
      if (widgetCategoryFilter !== 'all' && w.category !== widgetCategoryFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `${w.name} ${w.description} ${w.keywords.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [addIconTab, keyword, widgetCategoryFilter]);

  const filteredTools = useMemo(() => {
    const q = addIconTab === 'tools' ? keyword.trim().toLowerCase() : '';
    if (!q) return TOOL_LIST;
    return TOOL_LIST.filter((tool) => {
      const hay = `${tool.name} ${tool.description} ${tool.keywords.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [addIconTab, keyword]);

  const flashAddedFlag = useCallback((flagKey: string) => {
    const existing = flashTimersRef.current.get(flagKey);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    setAddedIds((prev) => ({ ...prev, [flagKey]: true }));
    const timer = setTimeout(() => {
      flashTimersRef.current.delete(flagKey);
      setAddedIds((prev) => ({ ...prev, [flagKey]: false }));
    }, 1600);
    flashTimersRef.current.set(flagKey, timer);
  }, []);

  const handleAddDirectoryLink = (link: DirectoryLink) => {
    addItemToDesktop(
      {
        type: 'link',
        name: link.name,
        size: '1x1',
        url: link.url,
        icon: link.icon || getFaviconUrl(link.url),
        bgColor: link.bgColor || getFallbackColor(link.name + link.url),
        iconText: link.iconText || getFallbackIconText(link.name, link.url),
        description: link.description,
      },
      currentPage,
    );
    setAddedIds((prev) => ({ ...prev, [link.id]: true }));
  };

  const handleAddWidget = (entry: WidgetRegistryEntry) => {
    const chosenSize = widgetSizes[entry.type] ?? entry.defaultSize;
    const item = entry.createDesktopItem({ size: chosenSize });
    addItemToDesktop(item, currentPage);
    flashAddedFlag(`widget-${entry.type}`);
  };

  const handleAddToolToDesktop = (tool: ToolRegistryEntry) => {
    const item = tool.createDesktopItem('1x1');
    addItemToDesktop(item, currentPage);
    flashAddedFlag(`tool-desk-${tool.id}`);
  };

  const handlePinToolToDock = (tool: ToolRegistryEntry) => {
    if (toolPlacementStats.onDock.has(tool.id)) return;
    const dockItem = tool.createDockItem();
    addDockItem(dockItem);
    flashAddedFlag(`tool-dock-${tool.id}`);
  };

  return {
    catalog,
    keyword,
    setKeyword,
    selectedCategory,
    setSelectedCategory,
    selectedRole,
    setSelectedRole,
    links,
    linksLoading,
    addedIds,
    existingUrls,
    widgetCategoryFilter,
    setWidgetCategoryFilter,
    widgetSizes,
    setWidgetSizes,
    widgetInstanceStats,
    toolPlacementStats,
    filteredWidgets,
    filteredTools,
    handleAddDirectoryLink,
    handleAddWidget,
    handleAddToolToDesktop,
    handlePinToolToDock,
    addItemToDesktop,
    addItemToFolder,
    addDockItem,
    pages,
    currentPage,
  };
}
