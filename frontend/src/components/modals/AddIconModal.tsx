import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Compass,
  Blocks,
  PlusCircle,
  Plus,
  Check,
  Sparkles,
  Upload,
  Loader2,
  CheckSquare,
  StickyNote,
  CloudSun,
  Timer,
  Languages,
  Wand2,
  Wrench,
  Settings,
  Image as ImageIcon,
  Bookmark,
  Puzzle,
  BookOpen,
  Braces,
  QrCode,
  Clock,
  CalendarClock,
  Flame,
  Quote,
  PanelBottom,
  ExternalLink,
  X,
} from 'lucide-react';
import { directoryApi, uploadApi } from '@/api/endpoints';
import { CUSTOM_ICON_BG_SWATCHES, DEFAULT_PRESETS } from '@/data/defaultPresets';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { TOOL_LIST, type ToolRegistryEntry } from '@/registry/toolRegistry';
import {
  WIDGET_CATEGORY_LABELS,
  WIDGET_LIST,
  type WidgetCategory,
  type WidgetRegistryEntry,
} from '@/registry/widgetRegistry';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { type AddIconTabId, useModalStore } from '@/store/useModalStore';
import type { DesktopItem, DirectoryLink, ItemSize } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import {
  ITEM_SIZES,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import { saveLocalIconToIdb } from '@/utils/wallpaperCache';
import { IconifyPicker } from './IconifyPicker';
import { FaviconBadge, MacCloseButton, MacColorPicker, ModalShell } from './ModalShell';

const ICON_COMPONENTS: Record<string, React.ComponentType<{ className?: string }>> = {
  CloudSun,
  CheckSquare,
  StickyNote,
  Timer,
  Languages,
  Sparkles,
  Clock,
  CalendarClock,
  Flame,
  Quote,
  Settings,
  Image: ImageIcon,
  Bookmark,
  Puzzle,
  BookOpen,
  Braces,
  QrCode,
};

function resolveRegistryIcon(iconName: string): React.ComponentType<{ className?: string }> {
  return ICON_COMPONENTS[iconName] ?? Blocks;
}

function matchesToolOnItem(item: DesktopItem, tool: ToolRegistryEntry): boolean {
  if (item.config && item.config.toolId === tool.id) return true;
  if (tool.action && item.action === tool.action) return true;
  return false;
}

export interface AddIconModalProps {
  open: boolean;
  onClose: () => void;
}

export const AddIconModal: React.FC<AddIconModalProps> = ({ open, onClose }) => {
  const addItemToDesktop = useDesktopStore((s) => s.addItemToDesktop);
  const addDockItem = useDesktopStore((s) => s.addDockItem);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const pages = useDesktopStore((s) => s.pages);
  const dock = useDesktopStore((s) => s.dock);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const addIconTab = useModalStore((s) => s.addIconTab);
  const setAddIconTab = useModalStore((s) => s.setAddIconTab);

  // Search & Directory state
  const [keyword, setKeyword] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>(
    DEFAULT_PRESETS.categories[0]?.id ?? 'career',
  );
  const [selectedRole, setSelectedRole] = useState<string>(
    DEFAULT_PRESETS.roles[0]?.id ?? 'recommended',
  );
  const [links, setLinks] = useState<DirectoryLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [addedIds, setAddedIds] = useState<Record<string, boolean>>({});

  // Widget category filter & selected sizes
  const [widgetCategoryFilter, setWidgetCategoryFilter] = useState<'all' | WidgetCategory>('all');
  const [widgetSizes, setWidgetSizes] = useState<Record<string, ItemSize>>(() => {
    const initial: Record<string, ItemSize> = {};
    for (const w of WIDGET_LIST) {
      initial[w.type] = w.defaultSize;
    }
    return initial;
  });

  // Custom icon form state
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [customIconUrl, setCustomIconUrl] = useState('');
  const [customIconText, setCustomIconText] = useState('');
  const [customBgColor, setCustomBgColor] = useState<string>(CUSTOM_ICON_BG_SWATCHES[1]);
  const [customSize, setCustomSize] = useState<ItemSize>('1x1');
  const [customIconifyMeta, setCustomIconifyMeta] = useState<{
    iconifyId: string;
    iconifyColor: string;
  } | null>(null);
  const [fetchingIcon, setFetchingIcon] = useState(false);
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [customNotice, setCustomNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const iconUploadRef = useRef<HTMLInputElement | null>(null);

  const rawCustomIconResolved = resolveAssetUrl(customIconUrl.trim());
  const idbCustomIconResolved = useIdbAssetUrl(rawCustomIconResolved);
  const safeCustomPreviewSrc = sanitizeHttpUrl(idbCustomIconResolved, true);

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

  // Count existing widgets across current page and all desktop pages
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

  // Track which system/utility tools are already placed on Desktop or Dock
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
      return DEFAULT_PRESETS.directoryLinks.filter((link) => {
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
    [],
  );

  useEffect(() => {
    if (!open || addIconTab !== 'directory') return;

    const trimmed = keyword.trim();
    const localResult = filterLocalLinks(selectedCategory, selectedRole, trimmed);
    setLinks(localResult);

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLinksLoading(true);
      try {
        const res = await directoryApi.getLinks({
          category: trimmed ? undefined : selectedCategory,
          role:
            !trimmed && selectedCategory === 'career' && selectedRole !== 'recommended'
              ? selectedRole
              : undefined,
          q: trimmed || undefined,
          limit: 120,
        });
        if (!cancelled && res.items && res.items.length > 0) {
          setLinks(res.items);
        }
      } catch {
        // Keep seamless local fallback
      } finally {
        if (!cancelled) setLinksLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, addIconTab, selectedCategory, selectedRole, keyword, filterLocalLinks]);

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

  const flashAddedFlag = (flagKey: string) => {
    setAddedIds((prev) => ({ ...prev, [flagKey]: true }));
    window.setTimeout(() => {
      setAddedIds((prev) => ({ ...prev, [flagKey]: false }));
    }, 1600);
  };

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

  const handleFetchIcon = async () => {
    const normalized = normalizeUrl(customUrl);
    if (!normalized) {
      setCustomNotice({ type: 'err', text: '请先输入有效的网站地址' });
      return;
    }
    setFetchingIcon(true);
    setCustomNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.title && !customName.trim()) {
        setCustomName(info.title.slice(0, 20));
      }
      if (info.icon) {
        setCustomIconUrl(info.icon);
        setCustomIconifyMeta(null);
      }
      if (info.iconText && !customIconText.trim()) {
        setCustomIconText(info.iconText);
      }
      if (info.fallbackColor) {
        setCustomBgColor(info.fallbackColor);
      }
      setCustomNotice({ type: 'ok', text: '已自动获取网站标题与图标' });
    } catch {
      const fallbackIcon = getFaviconUrl(normalized);
      setCustomIconUrl(fallbackIcon);
      setCustomIconifyMeta(null);
      if (!customName.trim()) {
        try {
          setCustomName(new URL(normalized).hostname.replace(/^www\./, ''));
        } catch {
          // ignore
        }
      }
      setCustomNotice({ type: 'ok', text: '已生成网站默认 Favicon，可直接预览保存' });
    } finally {
      setFetchingIcon(false);
    }
  };

  const handleUploadIconFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setCustomNotice({ type: 'err', text: '请选择有效的图片文件（PNG / WebP / JPG / SVG / ICO）' });
      return;
    }

    setUploadingIcon(true);
    setCustomNotice(null);
    try {
      const isSvg = file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
      if (!isAuthenticated || isSvg || file.size > 6 * 1024) {
        const savedHandleOrUri = await saveLocalIconToIdb(file);
        setCustomIconUrl(savedHandleOrUri);
        setCustomIconifyMeta(null);
        setCustomNotice({
          type: 'ok',
          text: isIdbAssetUrl(savedHandleOrUri)
            ? '本地图标已存入 IndexedDB 高清离线缓存'
            : '本地图标已安全光栅化为轻量高清位图',
        });
      } else {
        try {
          const res = await uploadApi.uploadImage(file, 'icon');
          setCustomIconUrl(res.url);
          setCustomIconifyMeta(null);
          setCustomNotice({ type: 'ok', text: '本地图标已上传并支持云端同步' });
        } catch {
          const fallbackLocal = await saveLocalIconToIdb(file);
          setCustomIconUrl(fallbackLocal);
          setCustomIconifyMeta(null);
          setCustomNotice({ type: 'ok', text: '已离线固化保存本地图标' });
        }
      }
    } catch (err) {
      setCustomNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '处理图标失败',
      });
    } finally {
      setUploadingIcon(false);
    }
  };

  const handleSaveCustomIcon = (target: 'desktop' | 'dock') => {
    const normalized = normalizeUrl(customUrl);
    const name = customName.trim();
    if (!normalized) {
      setCustomNotice({ type: 'err', text: '请输入网站地址（URL）' });
      return;
    }
    if (!name) {
      setCustomNotice({ type: 'err', text: '请输入图标名称' });
      return;
    }

    const iconText = customIconText.trim() || getFallbackIconText(name, normalized);
    const bgColor = customBgColor || getFallbackColor(name + normalized);
    const icon = customIconUrl.trim() || undefined;

    if (target === 'desktop') {
      addItemToDesktop(
        {
          type: 'link',
          name,
          url: normalized,
          size: customSize,
          icon,
          iconText,
          bgColor,
          config: customIconifyMeta
            ? {
                iconifyId: customIconifyMeta.iconifyId,
                iconifyColor: customIconifyMeta.iconifyColor,
              }
            : undefined,
        },
        currentPage,
      );
      setCustomNotice({ type: 'ok', text: `已将「${name}」添加到当前桌面页` });
    } else {
      addDockItem({
        type: 'link',
        name,
        url: normalized,
        icon,
        iconText,
        bgColor,
      });
      setCustomNotice({ type: 'ok', text: `已将「${name}」固定到底部 Dock 栏` });
    }
  };

  const tabs: Array<{
    id: AddIconTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    { id: 'directory', label: '网址导航', icon: Compass },
    { id: 'widgets', label: '桌面小组件', icon: Blocks, badge: String(WIDGET_LIST.length) },
    { id: 'tools', label: '系统与工具', icon: Wrench, badge: String(TOOL_LIST.length) },
    { id: 'custom', label: '自定义图标', icon: PlusCircle },
  ];

  const isCompactCustomIcon =
    customIconUrl.startsWith('data:image/') || isIdbAssetUrl(customIconUrl.trim());

  const searchPlaceholder =
    addIconTab === 'widgets'
      ? '搜索 10 款小组件...'
      : addIconTab === 'tools'
        ? '搜索系统与内置工具...'
        : '搜索精选网站...';

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="添加图标、小组件与系统工具"
      className="w-[1040px] max-w-[95vw] h-[640px] max-h-[90vh] flex"
    >
      {/* Left Sidebar */}
      <aside className="w-[208px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
        {/* Top Search Input */}
        <div className="p-3 border-b border-[var(--mac-divider)]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                if (addIconTab === 'custom' && e.target.value.trim()) {
                  setAddIconTab('directory');
                }
              }}
              placeholder={searchPlaceholder}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg text-xs bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
            />
          </div>
        </div>

        {/* 4 Main Tabs */}
        <div className="p-2 space-y-0.5 border-b border-[var(--mac-divider)]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = addIconTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAddIconTab(tab.id)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </span>
                {tab.badge && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                      active
                        ? 'bg-white/25 text-white'
                        : 'bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)]'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Contextual Lower Sidebar */}
        {addIconTab === 'directory' ? (
          <nav className="flex-1 overflow-y-auto mac-scrollbar p-2 space-y-0.5">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              导航分类 ({DEFAULT_PRESETS.categories.length})
            </div>
            {DEFAULT_PRESETS.categories.map((cat) => {
              const active = !keyword.trim() && selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setKeyword('');
                    setSelectedCategory(cat.id);
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#1890ff]/15 text-[#1890ff] font-semibold'
                      : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </nav>
        ) : addIconTab === 'widgets' ? (
          <div className="flex-1 p-2 space-y-1 overflow-y-auto mac-scrollbar">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              小组件分类
            </div>
            {(
              [
                ['all', `全部小组件 (${WIDGET_LIST.length})`],
                ['productivity', WIDGET_CATEGORY_LABELS.productivity],
                ['lifestyle', WIDGET_CATEGORY_LABELS.lifestyle],
                ['information', WIDGET_CATEGORY_LABELS.information],
                ['ai-tools', WIDGET_CATEGORY_LABELS['ai-tools']],
              ] as const
            ).map(([catId, label]) => {
              const active = widgetCategoryFilter === catId;
              return (
                <button
                  key={catId}
                  type="button"
                  onClick={() => setWidgetCategoryFilter(catId)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#1890ff]/15 text-[#1890ff] font-semibold'
                      : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
            <div className="px-2 pt-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
              支持 5 档尺寸自由混排，标记「多实例」的组件可重复添加并右键独立配置城市、时区、热榜源与纪念日。
            </div>
          </div>
        ) : addIconTab === 'tools' ? (
          <div className="flex-1 p-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed space-y-2">
            <p>
              汇总全部 <strong className="text-[var(--mac-text-primary)]">9 项</strong> 系统入口与极客效率工具。
            </p>
            <p>
              误删「系统设置」「壁纸画廊」或「AI 助手」后，随时在此一键恢复到当前桌面页或固定回底部 Dock 栏。
            </p>
          </div>
        ) : (
          <div className="flex-1 p-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed space-y-2">
            <p>
              输入任意网址自动抓取图标与标题，免登录支持本地图片上传及 <strong className="text-[var(--mac-text-primary)]">Iconify 20万+ 矢量图标</strong> 自由改色。
            </p>
          </div>
        )}
      </aside>

      {/* Right Main Area */}
      <div className="flex-1 min-w-0 mac-window-content flex flex-col">
        <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
              {addIconTab === 'directory'
                ? keyword.trim()
                  ? `搜索「${keyword.trim()}」`
                  : DEFAULT_PRESETS.categories.find((c) => c.id === selectedCategory)?.name ??
                    '网址导航'
                : addIconTab === 'widgets'
                  ? '桌面小组件中心'
                  : addIconTab === 'tools'
                    ? '系统入口与内置工具箱'
                    : '自定义网站与矢量图标'}
            </h2>
            {addIconTab === 'directory' && (
              <span className="text-xs text-[var(--mac-text-secondary)]">
                ({links.length} 个站点)
              </span>
            )}
            {addIconTab === 'widgets' && (
              <span className="text-xs text-[var(--mac-text-secondary)]">
                ({filteredWidgets.length} 款组件)
              </span>
            )}
            {addIconTab === 'tools' && (
              <span className="text-xs text-[var(--mac-text-secondary)]">
                ({filteredTools.length} 项工具)
              </span>
            )}
          </div>
          <MacCloseButton onClick={onClose} />
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5">
          {/* TAB 1: DIRECTORY */}
          {addIconTab === 'directory' && (
            <div className="space-y-4">
              {!keyword.trim() && selectedCategory === 'career' && (
                <div className="flex flex-wrap items-center gap-2">
                  {DEFAULT_PRESETS.roles.map((role) => {
                    const active = selectedRole === role.id;
                    return (
                      <button
                        key={role.id}
                        type="button"
                        onClick={() => setSelectedRole(role.id)}
                        className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                          active
                            ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                            : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                        }`}
                      >
                        {role.name}
                      </button>
                    );
                  })}
                </div>
              )}

              {linksLoading && links.length === 0 ? (
                <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在加载网址导航...
                </div>
              ) : links.length === 0 ? (
                <div className="py-16 text-center space-y-2">
                  <div className="text-sm font-medium text-[var(--mac-text-primary)]">
                    未找到匹配的站点
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)]">
                    试试其他关键词，或切换到「自定义图标」手动添加任意网站
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {links.map((link) => {
                    const isAdded = Boolean(addedIds[link.id] || existingUrls.has(link.url));
                    return (
                      <div
                        key={link.id}
                        className="nav-card-lift bg-mac p-3 flex items-center gap-3"
                      >
                        <FaviconBadge
                          src={link.icon || getFaviconUrl(link.url)}
                          name={link.name}
                          url={link.url}
                          bgColor={link.bgColor}
                          iconText={link.iconText}
                          sizeClass="w-10 h-10"
                          roundedClass="rounded-xl"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
                            {link.name}
                          </div>
                          <div className="text-[11px] text-[var(--mac-text-secondary)] truncate mt-0.5">
                            {link.description || link.url}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAddDirectoryLink(link)}
                          className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                            isAdded
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30'
                              : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm'
                          }`}
                        >
                          {isAdded ? (
                            <>
                              <Check className="w-3 h-3" />
                              已添加
                            </>
                          ) : (
                            <>
                              <Plus className="w-3 h-3" />
                              添加
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ALL 10 WIDGETS FROM WIDGET_LIST */}
          {addIconTab === 'widgets' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredWidgets.map((entry) => {
                const Icon = resolveRegistryIcon(entry.iconName);
                const chosenSize = widgetSizes[entry.type] ?? entry.defaultSize;
                const justAdded = Boolean(addedIds[`widget-${entry.type}`]);
                const totalCount = widgetInstanceStats.totalByType[entry.type] ?? 0;
                const currentPageCount = widgetInstanceStats.currentPageByType[entry.type] ?? 0;
                const singleLockedOnCurrent = !entry.allowMultiple && currentPageCount > 0;

                return (
                  <div
                    key={entry.type}
                    className="bg-mac p-4 flex flex-col justify-between gap-3.5"
                  >
                    <div className="flex items-start gap-3.5">
                      <div
                        className="w-13 h-13 rounded-2xl text-white flex items-center justify-center shadow-md shrink-0"
                        style={{ background: entry.accentGradient }}
                      >
                        <Icon className="w-6 h-6" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-[var(--mac-text-primary)]">
                            {entry.name}
                          </span>
                          {entry.allowMultiple && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
                              多实例
                            </span>
                          )}
                          {totalCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                              桌面已有 {totalCount}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                          {entry.description}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--mac-divider)]">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] text-[var(--mac-text-secondary)] mr-0.5">
                          尺寸:
                        </span>
                        {entry.supportedSizes.map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() =>
                              setWidgetSizes((prev) => ({ ...prev, [entry.type]: sz }))
                            }
                            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                              chosenSize === sz
                                ? 'bg-[#1890ff] text-white'
                                : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-white dark:hover:bg-white/20'
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        disabled={singleLockedOnCurrent}
                        onClick={() => handleAddWidget(entry)}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                          justAdded
                            ? 'bg-emerald-500 text-white cursor-pointer'
                            : singleLockedOnCurrent
                              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 cursor-default'
                              : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer'
                        }`}
                      >
                        {justAdded ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            已添加
                          </>
                        ) : singleLockedOnCurrent ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            本页已存在
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            {entry.allowMultiple && totalCount > 0 ? '再添一张' : '添加到桌面'}
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 3: SYSTEM & BUILT-IN TOOLS RECOVERY */}
          {addIconTab === 'tools' && (
            <div className="space-y-4">
              {(['system', 'utility'] as const).map((cat) => {
                const groupTools = filteredTools.filter((t) => t.category === cat);
                if (groupTools.length === 0) return null;
                return (
                  <div key={cat} className="space-y-2.5">
                    <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
                      {cat === 'system' ? '核心系统入口 (5)' : '内置效率工具箱 (4)'}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {groupTools.map((tool) => {
                        const Icon = resolveRegistryIcon(tool.iconName);
                        const inDesktop = toolPlacementStats.onDesktop.has(tool.id);
                        const inCurrentPage = toolPlacementStats.onCurrentPage.has(tool.id);
                        const inDock = toolPlacementStats.onDock.has(tool.id);
                        const justAddedDesk = Boolean(addedIds[`tool-desk-${tool.id}`]);
                        const justAddedDock = Boolean(addedIds[`tool-dock-${tool.id}`]);

                        return (
                          <div
                            key={tool.id}
                            className="bg-mac p-4 flex flex-col justify-between gap-3.5"
                          >
                            <div className="flex items-start gap-3.5">
                              <div
                                className="w-12 h-12 rounded-2xl text-white flex items-center justify-center shadow-md shrink-0"
                                style={{ background: tool.gradient }}
                              >
                                <Icon className="w-6 h-6" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-semibold text-[var(--mac-text-primary)]">
                                    {tool.name}
                                  </span>
                                  {inDesktop ? (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                                      已在桌面
                                    </span>
                                  ) : (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300">
                                      桌面未放置
                                    </span>
                                  )}
                                  {inDock && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
                                      已在 Dock
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                                  {tool.description}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--mac-divider)]">
                              <button
                                type="button"
                                onClick={() => tool.triggerAction()}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" />
                                立即打开
                              </button>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={inDock}
                                  onClick={() => handlePinToolToDock(tool)}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                                    justAddedDock
                                      ? 'bg-emerald-500 text-white'
                                      : inDock
                                        ? 'bg-black/6 dark:bg-white/8 text-[var(--mac-text-secondary)] cursor-default'
                                        : 'bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer'
                                  }`}
                                >
                                  {justAddedDock || inDock ? (
                                    <>
                                      <Check className="w-3 h-3" />
                                      已在 Dock
                                    </>
                                  ) : (
                                    <>
                                      <PanelBottom className="w-3 h-3" />
                                      固定到 Dock
                                    </>
                                  )}
                                </button>

                                <button
                                  type="button"
                                  disabled={inCurrentPage}
                                  onClick={() => handleAddToolToDesktop(tool)}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                                    justAddedDesk
                                      ? 'bg-emerald-500 text-white'
                                      : inCurrentPage
                                        ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 cursor-default'
                                        : 'bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer'
                                  }`}
                                >
                                  {justAddedDesk ? (
                                    <>
                                      <Check className="w-3 h-3" />
                                      已添加
                                    </>
                                  ) : inCurrentPage ? (
                                    <>
                                      <Check className="w-3 h-3" />
                                      本页已有
                                    </>
                                  ) : (
                                    <>
                                      <Plus className="w-3 h-3" />
                                      添加到当前页
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 4: CUSTOM ICON (WITH ICONIFY & GUEST LOCAL UPLOAD) */}
          {addIconTab === 'custom' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left Form + Iconify Vector Picker */}
              <div className="lg:col-span-8 space-y-4">
                {customNotice && (
                  <div
                    className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between ${
                      customNotice.type === 'ok'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                        : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
                    }`}
                  >
                    <span>{customNotice.text}</span>
                    <button
                      type="button"
                      onClick={() => setCustomNotice(null)}
                      className="opacity-70 hover:opacity-100 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="bg-mac p-4 space-y-3.5">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      网站地址（URL）
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={customUrl}
                        onChange={(e) => setCustomUrl(e.target.value)}
                        placeholder="https://example.com"
                        className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
                      <button
                        type="button"
                        disabled={fetchingIcon}
                        onClick={() => void handleFetchIcon()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                      >
                        {fetchingIcon ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wand2 className="w-3.5 h-3.5" />
                        )}
                        获取图标
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                        图标名称
                      </label>
                      <input
                        type="text"
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder="例如：GitHub"
                        className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                        纯文字徽标（无图片时显示）
                      </label>
                      <input
                        type="text"
                        maxLength={4}
                        value={customIconText}
                        onChange={(e) => setCustomIconText(e.target.value)}
                        placeholder="自动取前 2 字"
                        className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      图标图片链接（或本地上传，游客免登录可用）
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={
                          isCompactCustomIcon
                            ? isIdbAssetUrl(customIconUrl.trim())
                              ? `[本地高清缓存] ${customIconUrl.trim()}`
                              : customIconifyMeta
                                ? `[Iconify 2x 位图] ${customIconifyMeta.iconifyId}`
                                : '[内联优化位图 DataURI]'
                            : customIconUrl
                        }
                        readOnly={isCompactCustomIcon}
                        onChange={(e) => {
                          setCustomIconUrl(e.target.value);
                          setCustomIconifyMeta(null);
                        }}
                        placeholder="可选，留空则显示纯文字背景图标"
                        className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
                      {customIconUrl.trim() && (
                        <button
                          type="button"
                          title="清除已选图标图片"
                          onClick={() => {
                            setCustomIconUrl('');
                            setCustomIconifyMeta(null);
                          }}
                          className="px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:text-red-500 text-[var(--mac-text-secondary)] cursor-pointer shrink-0"
                        >
                          清除
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={uploadingIcon}
                        onClick={() => iconUploadRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                      >
                        {uploadingIcon ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        本地上传
                      </button>
                      <input
                        ref={iconUploadRef}
                        type="file"
                        accept="image/*"
                        onChange={(e) => void handleUploadIconFile(e)}
                        className="hidden"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                        背景底色
                      </label>
                      <MacColorPicker
                        value={customBgColor}
                        swatches={CUSTOM_ICON_BG_SWATCHES}
                        onChange={setCustomBgColor}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                        图标尺寸（5 档比例）
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {ITEM_SIZES.map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setCustomSize(sz)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                              customSize === sz
                                ? 'bg-[#1890ff] text-white border-[#1890ff]'
                                : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)]'
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Embedded Iconify 200k+ Vector Search & Recolor */}
                <IconifyPicker
                  initialIconifyId={customIconifyMeta?.iconifyId}
                  initialColor={customIconifyMeta?.iconifyColor}
                  previewBgColor={customBgColor}
                  onPreviewBgColorChange={setCustomBgColor}
                  onSelect={({ dataUri, iconifyId, iconifyColor }) => {
                    setCustomIconUrl(dataUri);
                    setCustomIconifyMeta({ iconifyId, iconifyColor });
                    setCustomNotice({
                      type: 'ok',
                      text: `已选用矢量图标 ${iconifyId} 并安全光栅化`,
                    });
                  }}
                />
              </div>

              {/* Right Live Preview & Actions */}
              <div className="lg:col-span-4 flex flex-col gap-4">
                <div className="bg-mac p-5 flex flex-col items-center justify-center gap-3 text-center">
                  <div className="text-xs font-medium text-[var(--mac-text-secondary)]">
                    桌面图标实时预览
                  </div>
                  <div className="p-6 rounded-2xl bg-gradient-to-br from-slate-700 via-indigo-900 to-slate-800 flex flex-col items-center justify-center gap-2 w-full">
                    <div
                      className="w-16 h-16 overflow-hidden flex items-center justify-center shadow-lg transition-all"
                      style={{
                        borderRadius: `${iconBorderRadius}px`,
                        backgroundColor:
                          customBgColor === 'transparent' ? 'transparent' : customBgColor,
                      }}
                    >
                      {safeCustomPreviewSrc ? (
                        <img
                          src={safeCustomPreviewSrc}
                          alt={customName || '预览'}
                          className="w-[72%] h-[72%] object-contain"
                          onError={() => {
                            if (!isIdbAssetUrl(customIconUrl.trim())) {
                              setCustomIconUrl('');
                            }
                          }}
                        />
                      ) : (
                        <span className="text-lg font-bold text-white select-none">
                          {customIconText.trim() ||
                            getFallbackIconText(customName || 'WD', customUrl)}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-white tile-label-shadow truncate max-w-[150px]">
                      {customName.trim() || '图标名称'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-[#1890ff]" />
                    尺寸 {customSize} · 圆角 {iconBorderRadius}px
                  </div>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => handleSaveCustomIcon('desktop')}
                    className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors cursor-pointer"
                  >
                    保存到当前桌面页
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveCustomIcon('dock')}
                    className="w-full py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
                  >
                    固定到底部 Dock 栏
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
};
