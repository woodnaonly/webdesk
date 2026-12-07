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
  LogIn,
} from 'lucide-react';
import { directoryApi, uploadApi } from '@/api/endpoints';
import { CUSTOM_ICON_BG_SWATCHES, DEFAULT_PRESETS } from '@/data/defaultPresets';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { type AddIconTabId, useModalStore } from '@/store/useModalStore';
import type { DirectoryLink, ItemSize, WidgetType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import {
  ITEM_SIZES,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { FaviconBadge, MacCloseButton, MacColorPicker, ModalShell } from './ModalShell';

interface WidgetCatalogItem {
  widgetType: WidgetType;
  name: string;
  desc: string;
  defaultSize: ItemSize;
  supportedSizes: ItemSize[];
  gradient: string;
  icon: React.ComponentType<{ className?: string }>;
}

const WIDGET_CATALOG: WidgetCatalogItem[] = [
  {
    widgetType: 'todo',
    name: '待办清单',
    desc: '快速记录与勾选每日任务，支持优先级与云端实时同步',
    defaultSize: '2x2',
    supportedSizes: ['2x1', '2x2', '4x2'],
    gradient: 'from-blue-500 to-indigo-600',
    icon: CheckSquare,
  },
  {
    widgetType: 'notes',
    name: '快速便签',
    desc: '随手记下灵感片段、代码或会议要点，多便签无缝切换',
    defaultSize: '2x2',
    supportedSizes: ['2x1', '2x2', '4x2'],
    gradient: 'from-amber-400 to-orange-500',
    icon: StickyNote,
  },
  {
    widgetType: 'weather',
    name: '实时天气',
    desc: '展示当前城市温度、体感湿度与未来多日天气预报',
    defaultSize: '2x2',
    supportedSizes: ['1x1', '2x1', '2x2', '4x2'],
    gradient: 'from-sky-400 to-blue-600',
    icon: CloudSun,
  },
  {
    widgetType: 'pomodoro',
    name: '番茄钟',
    desc: '专注计时与短休提醒，助你保持高效心流节奏',
    defaultSize: '2x1',
    supportedSizes: ['1x1', '2x1', '2x2'],
    gradient: 'from-rose-500 to-red-600',
    icon: Timer,
  },
  {
    widgetType: 'translate',
    name: '快捷翻译',
    desc: '内置中英日韩互译卡片，一键直达各大在线翻译引擎',
    defaultSize: '2x2',
    supportedSizes: ['2x1', '2x2', '4x2'],
    gradient: 'from-emerald-500 to-teal-600',
    icon: Languages,
  },
];

export interface AddIconModalProps {
  open: boolean;
  onClose: () => void;
}

export const AddIconModal: React.FC<AddIconModalProps> = ({ open, onClose }) => {
  const addItemToDesktop = useDesktopStore((s) => s.addItemToDesktop);
  const addDockItem = useDesktopStore((s) => s.addDockItem);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const pages = useDesktopStore((s) => s.pages);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const addIconTab = useModalStore((s) => s.addIconTab);
  const setAddIconTab = useModalStore((s) => s.setAddIconTab);
  const openModal = useModalStore((s) => s.openModal);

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

  // Widget selected sizes per widgetType
  const [widgetSizes, setWidgetSizes] = useState<Record<string, ItemSize>>({
    todo: '2x2',
    notes: '2x2',
    weather: '2x2',
    pomodoro: '2x1',
    translate: '2x2',
  });

  // Custom icon form state
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [customIconUrl, setCustomIconUrl] = useState('');
  const [customIconText, setCustomIconText] = useState('');
  const [customBgColor, setCustomBgColor] = useState<string>(CUSTOM_ICON_BG_SWATCHES[1]);
  const [customSize, setCustomSize] = useState<ItemSize>('1x1');
  const [fetchingIcon, setFetchingIcon] = useState(false);
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [customNotice, setCustomNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const iconUploadRef = useRef<HTMLInputElement | null>(null);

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
          role: !trimmed && selectedCategory === 'career' && selectedRole !== 'recommended'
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

  const handleAddWidget = (item: WidgetCatalogItem) => {
    const size = widgetSizes[item.widgetType] ?? item.defaultSize;
    addItemToDesktop(
      {
        type: 'widget',
        name: item.name,
        size,
        widgetType: item.widgetType,
        description: item.desc,
      },
      currentPage,
    );
    setAddedIds((prev) => ({ ...prev, [`widget-${item.widgetType}`]: true }));
    setTimeout(() => {
      setAddedIds((prev) => ({ ...prev, [`widget-${item.widgetType}`]: false }));
    }, 1800);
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
      }
      if (info.iconText && !customIconText.trim()) {
        setCustomIconText(info.iconText);
      }
      if (info.fallbackColor) {
        setCustomBgColor(info.fallbackColor);
      }
      setCustomNotice({ type: 'ok', text: '已自动获取网站标题与图标' });
    } catch {
      // Fallback to direct favicon URL
      const fallbackIcon = getFaviconUrl(normalized);
      setCustomIconUrl(fallbackIcon);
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

    if (!isAuthenticated) {
      setCustomNotice({ type: 'err', text: '上传自定义图标需要先登录账号。' });
      return;
    }

    setUploadingIcon(true);
    setCustomNotice(null);
    try {
      const res = await uploadApi.uploadImage(file, 'icon');
      setCustomIconUrl(res.url);
      setCustomNotice({ type: 'ok', text: '本地图标上传成功' });
    } catch (err) {
      setCustomNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '上传图标失败',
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
  }> = [
    { id: 'directory', label: '网址导航', icon: Compass },
    { id: 'widgets', label: '桌面小组件', icon: Blocks },
    { id: 'custom', label: '自定义图标', icon: PlusCircle },
  ];

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="添加图标与小组件"
      className="w-[1000px] max-w-[95vw] h-[600px] max-h-[88vh] flex"
    >
      {/* Left Sidebar */}
      <aside className="w-[200px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
        {/* Top Search Input */}
        <div className="p-3 border-b border-[var(--mac-divider)]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                if (addIconTab !== 'directory' && e.target.value.trim()) {
                  setAddIconTab('directory');
                }
              }}
              placeholder="搜索精选网站..."
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg text-xs bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
            />
          </div>
        </div>

        {/* 3 Main Tabs */}
        <div className="p-2 space-y-0.5 border-b border-[var(--mac-divider)]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = addIconTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAddIconTab(tab.id)}
                className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* 17 Directory Categories in sidebar when on directory tab */}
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
        ) : (
          <div className="flex-1 p-3 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
            {addIconTab === 'widgets'
              ? '内置实用桌面小组件，支持多种尺寸自由排版，数据实时保存在本地并支持登录云端同步。'
              : '输入任意网址即可自动抓取网站图标与标题，也可上传自定义图片或制作纯文字极简徽标。'}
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
                  : '自定义网站图标'}
            </h2>
            {addIconTab === 'directory' && (
              <span className="text-xs text-[var(--mac-text-secondary)]">
                ({links.length} 个站点)
              </span>
            )}
          </div>
          <MacCloseButton onClick={onClose} />
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5">
          {/* TAB 1: DIRECTORY */}
          {addIconTab === 'directory' && (
            <div className="space-y-4">
              {/* Career 6 sub-roles */}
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

          {/* TAB 2: WIDGETS */}
          {addIconTab === 'widgets' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {WIDGET_CATALOG.map((w) => {
                const Icon = w.icon;
                const chosenSize = widgetSizes[w.widgetType] ?? w.defaultSize;
                const added = Boolean(addedIds[`widget-${w.widgetType}`]);
                return (
                  <div key={w.widgetType} className="bg-mac p-4 flex flex-col justify-between gap-4">
                    <div className="flex items-start gap-3.5">
                      <div
                        className={`w-14 h-14 rounded-2xl bg-gradient-to-br ${w.gradient} text-white flex items-center justify-center shadow-md shrink-0`}
                      >
                        <Icon className="w-7 h-7" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                          {w.name}
                        </div>
                        <div className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                          {w.desc}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--mac-divider)]">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[var(--mac-text-secondary)] mr-0.5">
                          尺寸:
                        </span>
                        {w.supportedSizes.map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() =>
                              setWidgetSizes((prev) => ({ ...prev, [w.widgetType]: sz }))
                            }
                            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                              chosenSize === sz
                                ? 'bg-[#1890ff] text-white'
                                : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-white'
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleAddWidget(w)}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                          added
                            ? 'bg-emerald-500 text-white'
                            : 'bg-[#1890ff] hover:bg-[#1677ff] text-white'
                        }`}
                      >
                        {added ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            已添加
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            添加到桌面
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 3: CUSTOM ICON */}
          {addIconTab === 'custom' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left Form */}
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
                    {!isAuthenticated && customNotice.type === 'err' && (
                      <button
                        type="button"
                        onClick={() => openModal('auth')}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1890ff] text-white text-[11px] cursor-pointer"
                      >
                        <LogIn className="w-3 h-3" />
                        去登录
                      </button>
                    )}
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
                      图标图片链接（或本地上传）
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={customIconUrl}
                        onChange={(e) => setCustomIconUrl(e.target.value)}
                        placeholder="可选，留空则显示纯文字背景图标"
                        className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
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
                        + 上传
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
                      图标尺寸
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {ITEM_SIZES.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setCustomSize(sz)}
                          className={`px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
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

              {/* Right Live Preview & Actions */}
              <div className="lg:col-span-4 flex flex-col gap-4">
                <div className="bg-mac p-5 flex-1 flex flex-col items-center justify-center gap-3 text-center">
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
                      {customIconUrl.trim() ? (
                        <img
                          src={resolveAssetUrl(customIconUrl.trim())}
                          alt={customName || '预览'}
                          className="w-[72%] h-[72%] object-contain"
                          onError={() => setCustomIconUrl('')}
                        />
                      ) : (
                        <span className="text-lg font-bold text-white select-none">
                          {customIconText.trim() ||
                            getFallbackIconText(customName || 'WD', customUrl)}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-white tile-label-shadow truncate max-w-[140px]">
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
