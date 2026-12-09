import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import {
  ExternalLink,
  Folder,
  Image as ImageIcon,
  Link2,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  type AdminDirectoryCategory,
  type AdminDirectoryLink,
  type AdminWallpaperItem,
  type AdminWallpaperType,
  sanitizeHttpUrl,
} from '@webdesk/shared';
import { ModalShell } from '@/components/modals/ModalShell';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';

type ContentTab = 'categories' | 'links' | 'wallpapers';

function isSafeAdminUrl(raw: string, allowRelative = false): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (
    allowRelative &&
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.includes('..')
  ) {
    return true;
  }
  return Boolean(sanitizeHttpUrl(trimmed, allowRelative));
}

export const ContentPage: React.FC = () => {
  const { t } = useAdminI18n();
  const [tab, setTab] = useState<ContentTab>('categories');

  // Categories State
  const [categories, setCategories] = useState<AdminDirectoryCategory[]>([]);
  const [catLoading, setCatLoading] = useState(true);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<AdminDirectoryCategory | null>(null);
  const [catForm, setCatForm] = useState({ id: '', name: '', icon: '', sortOrder: 0 });
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [deletingCat, setDeletingCat] = useState<AdminDirectoryCategory | null>(null);

  // Links State
  const [links, setLinks] = useState<AdminDirectoryLink[]>([]);
  const [linksTotal, setLinksTotal] = useState(0);
  const [linksPage, setLinksPage] = useState(1);
  const [linksSearch, setLinksSearch] = useState('');
  const [linksAppliedSearch, setLinksAppliedSearch] = useState('');
  const [linksCatFilter, setLinksCatFilter] = useState('');
  const [linksLoading, setLinksLoading] = useState(false);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [editingLink, setEditingLink] = useState<AdminDirectoryLink | null>(null);
  const [linkForm, setLinkForm] = useState({
    name: '',
    url: '',
    description: '',
    categoryId: '',
    roleTag: '',
    icon: '',
    bgColor: '',
    iconText: '',
    sortOrder: 0,
  });
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [deletingLink, setDeletingLink] = useState<AdminDirectoryLink | null>(null);

  // Wallpapers State
  const [wallpapers, setWallpapers] = useState<AdminWallpaperItem[]>([]);
  const [wpTotal, setWpTotal] = useState(0);
  const [wpPage, setWpPage] = useState(1);
  const [wpSearch, setWpSearch] = useState('');
  const [wpAppliedSearch, setWpAppliedSearch] = useState('');
  const [wpCatFilter, setWpCatFilter] = useState('');
  const [wpLoading, setWpLoading] = useState(false);
  const [wpModalOpen, setWpModalOpen] = useState(false);
  const [editingWp, setEditingWp] = useState<AdminWallpaperItem | null>(null);
  const [wpForm, setWpForm] = useState<{
    category: string;
    type: AdminWallpaperType;
    title: string;
    url: string;
    thumbnail: string;
    fallbackColor: string;
    copyright: string;
    sortOrder: number;
  }>({
    category: 'curated',
    type: 'image',
    title: '',
    url: '',
    thumbnail: '',
    fallbackColor: '',
    copyright: '',
    sortOrder: 0,
  });
  const [wpSaving, setWpSaving] = useState(false);
  const [wpError, setWpError] = useState<string | null>(null);
  const [deletingWp, setDeletingWp] = useState<AdminWallpaperItem | null>(null);

  const formIdPrefix = useId();
  const pageSize = 20;

  const loadCategories = useCallback(async (signal?: AbortSignal) => {
    setCatLoading(true);
    try {
      const res = await adminApi.listDirectoryCategories(signal);
      setCategories(res.items);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCatLoading(false);
    }
  }, []);

  const loadLinks = useCallback(
    async (signal?: AbortSignal) => {
      setLinksLoading(true);
      try {
        const res = await adminApi.listDirectoryLinks(
          {
            categoryId: linksCatFilter || undefined,
            q: linksAppliedSearch || undefined,
            page: linksPage,
            pageSize,
          },
          signal,
        );
        setLinks(res.items);
        setLinksTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLinksLoading(false);
      }
    },
    [linksCatFilter, linksAppliedSearch, linksPage],
  );

  const loadWallpapers = useCallback(
    async (signal?: AbortSignal) => {
      setWpLoading(true);
      try {
        const res = await adminApi.listWallpapers(
          {
            category: wpCatFilter || undefined,
            q: wpAppliedSearch || undefined,
            page: wpPage,
            pageSize,
          },
          signal,
        );
        setWallpapers(res.items);
        setWpTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setWpLoading(false);
      }
    },
    [wpCatFilter, wpAppliedSearch, wpPage],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadCategories(controller.signal);
    return () => controller.abort();
  }, [loadCategories]);

  useEffect(() => {
    if (tab !== 'links') return;
    const controller = new AbortController();
    void loadLinks(controller.signal);
    return () => controller.abort();
  }, [tab, loadLinks]);

  useEffect(() => {
    if (tab !== 'wallpapers') return;
    const controller = new AbortController();
    void loadWallpapers(controller.signal);
    return () => controller.abort();
  }, [tab, loadWallpapers]);

  // Category CRUD handlers
  const openCategoryModal = (cat: AdminDirectoryCategory | null) => {
    setEditingCat(cat);
    setCatForm({
      id: cat?.id ?? '',
      name: cat?.name ?? '',
      icon: cat?.icon ?? '',
      sortOrder: cat?.sortOrder ?? categories.length,
    });
    setCatError(null);
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (catSaving) return;
    setCatError(null);
    if (!catForm.name.trim()) {
      setCatError(t('content.validation.required'));
      return;
    }
    setCatSaving(true);
    try {
      const payload = {
        id: !editingCat && catForm.id.trim() ? catForm.id.trim() : undefined,
        name: catForm.name.trim(),
        icon: catForm.icon.trim() || null,
        sortOrder: Number.isFinite(catForm.sortOrder) ? catForm.sortOrder : 0,
      };
      if (editingCat) {
        await adminApi.updateDirectoryCategory(editingCat.id, payload);
      } else {
        await adminApi.createDirectoryCategory(payload);
      }
      toast.success(t('content.cat.saved'));
      setCatModalOpen(false);
      void loadCategories();
    } catch (err) {
      setCatError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatSaving(false);
    }
  };

  // Link CRUD handlers
  const openLinkModal = (item: AdminDirectoryLink | null) => {
    setEditingLink(item);
    setLinkForm({
      name: item?.name ?? '',
      url: item?.url ?? '',
      description: item?.description ?? '',
      categoryId: item?.categoryId ?? categories[0]?.id ?? '',
      roleTag: item?.roleTag ?? '',
      icon: item?.icon ?? '',
      bgColor: item?.bgColor ?? '',
      iconText: item?.iconText ?? '',
      sortOrder: item?.sortOrder ?? 0,
    });
    setLinkError(null);
    setLinkModalOpen(true);
  };

  const handleSaveLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (linkSaving) return;
    setLinkError(null);
    if (!linkForm.name.trim() || !linkForm.url.trim() || !linkForm.categoryId.trim()) {
      setLinkError(t('content.validation.required'));
      return;
    }
    if (!isSafeAdminUrl(linkForm.url, false)) {
      setLinkError(t('content.validation.invalidUrl'));
      return;
    }
    if (linkForm.icon.trim() && !isSafeAdminUrl(linkForm.icon, true)) {
      setLinkError(t('content.validation.invalidUrl'));
      return;
    }
    setLinkSaving(true);
    try {
      const payload = {
        name: linkForm.name.trim(),
        url: linkForm.url.trim(),
        description: linkForm.description.trim(),
        categoryId: linkForm.categoryId.trim(),
        roleTag: linkForm.roleTag.trim() || null,
        icon: linkForm.icon.trim() || null,
        bgColor: linkForm.bgColor.trim() || null,
        iconText: linkForm.iconText.trim() || null,
        sortOrder: Number.isFinite(linkForm.sortOrder) ? linkForm.sortOrder : 0,
      };
      if (editingLink) {
        await adminApi.updateDirectoryLink(editingLink.id, payload);
      } else {
        await adminApi.createDirectoryLink(payload);
      }
      toast.success(t('content.link.saved'));
      setLinkModalOpen(false);
      void loadLinks();
      void loadCategories();
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : String(err));
    } finally {
      setLinkSaving(false);
    }
  };

  // Wallpaper CRUD handlers
  const openWpModal = (item: AdminWallpaperItem | null) => {
    setEditingWp(item);
    setWpForm({
      category: item?.category ?? 'curated',
      type: item?.type ?? 'image',
      title: item?.title ?? '',
      url: item?.url ?? '',
      thumbnail: item?.thumbnail ?? '',
      fallbackColor: item?.fallbackColor ?? '',
      copyright: item?.copyright ?? '',
      sortOrder: item?.sortOrder ?? 0,
    });
    setWpError(null);
    setWpModalOpen(true);
  };

  const handleSaveWp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wpSaving) return;
    setWpError(null);
    if (!wpForm.title.trim() || !wpForm.category.trim() || !wpForm.url.trim()) {
      setWpError(t('content.validation.required'));
      return;
    }
    if (wpForm.type === 'image' && !isSafeAdminUrl(wpForm.url, true)) {
      setWpError(t('content.validation.invalidUrl'));
      return;
    }
    if (wpForm.thumbnail.trim() && !isSafeAdminUrl(wpForm.thumbnail, true)) {
      setWpError(t('content.validation.invalidUrl'));
      return;
    }
    setWpSaving(true);
    try {
      const payload = {
        category: wpForm.category.trim(),
        type: wpForm.type,
        title: wpForm.title.trim(),
        url: wpForm.url.trim(),
        thumbnail: wpForm.thumbnail.trim() || null,
        fallbackColor: wpForm.fallbackColor.trim() || null,
        copyright: wpForm.copyright.trim() || null,
        sortOrder: Number.isFinite(wpForm.sortOrder) ? wpForm.sortOrder : 0,
      };
      if (editingWp) {
        await adminApi.updateWallpaper(editingWp.id, payload);
      } else {
        await adminApi.createWallpaper(payload);
      }
      toast.success(t('content.wp.saved'));
      setWpModalOpen(false);
      void loadWallpapers();
    } catch (err) {
      setWpError(err instanceof Error ? err.message : String(err));
    } finally {
      setWpSaving(false);
    }
  };

  const catColumns: DataTableColumn<AdminDirectoryCategory>[] = [
    {
      key: 'id',
      header: t('content.cat.id'),
      render: (c) => <span className="font-mono text-[11px]">{c.id}</span>,
    },
    {
      key: 'name',
      header: t('content.cat.name'),
      render: (c) => <span className="font-semibold">{c.name}</span>,
    },
    {
      key: 'icon',
      header: t('content.cat.icon'),
      render: (c) => (
        <span className="font-mono text-[11px] text-[var(--mac-text-secondary)]">
          {c.icon || '—'}
        </span>
      ),
    },
    {
      key: 'sortOrder',
      header: t('content.cat.sortOrder'),
      render: (c) => <span className="tabular-nums">{c.sortOrder}</span>,
    },
    {
      key: 'linkCount',
      header: t('content.cat.linkCount'),
      render: (c) => (
        <StatusBadge tone="neutral">{c.linkCount !== undefined ? c.linkCount : '—'}</StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (c) => (
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => openCategoryModal(c)}
            title={t('app.edit')}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setDeletingCat(c)}
            title={t('app.delete')}
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  const linkColumns: DataTableColumn<AdminDirectoryLink>[] = [
    {
      key: 'name',
      header: t('content.link.name'),
      render: (l) => {
        const safeUrl = sanitizeHttpUrl(l.url, false);
        return (
          <div className="min-w-0 max-w-[260px]">
            <div className="font-semibold truncate">{l.name}</div>
            {safeUrl ? (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-[var(--p-c)] hover:underline truncate max-w-full"
              >
                <span className="truncate">{l.url}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
            ) : (
              <span className="text-[11px] text-[var(--mac-text-secondary)] truncate block">
                {l.url}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'category',
      header: t('content.link.category'),
      render: (l) => <StatusBadge tone="info">{l.categoryId}</StatusBadge>,
    },
    {
      key: 'desc',
      header: t('content.link.desc'),
      render: (l) => (
        <span className="text-[11px] text-[var(--mac-text-secondary)] line-clamp-2 max-w-[260px]">
          {l.description || '—'}
        </span>
      ),
    },
    {
      key: 'sortOrder',
      header: t('content.cat.sortOrder'),
      render: (l) => <span className="tabular-nums">{l.sortOrder}</span>,
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (l) => (
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => openLinkModal(l)}
            title={t('app.edit')}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setDeletingLink(l)}
            title={t('app.delete')}
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  const wpColumns: DataTableColumn<AdminWallpaperItem>[] = [
    {
      key: 'preview',
      header: t('content.wp.preview'),
      render: (w) => {
        const previewSrc = w.type === 'image' ? sanitizeHttpUrl(w.thumbnail || w.url, true) : '';
        return (
          <div
            className="w-16 h-10 rounded-lg overflow-hidden border border-[var(--mac-card-border)] shrink-0 flex items-center justify-center bg-slate-800/40"
            style={
              w.type === 'solid'
                ? { backgroundColor: w.url }
                : w.type === 'gradient'
                  ? { background: w.url }
                  : w.fallbackColor
                    ? { backgroundColor: w.fallbackColor }
                    : undefined
            }
          >
            {w.type === 'image' && previewSrc ? (
              <img
                src={previewSrc}
                alt={w.title}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            ) : w.type === 'image' ? (
              <ImageIcon className="w-4 h-4 text-white/60" />
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'title',
      header: t('content.wp.title'),
      render: (w) => (
        <div className="min-w-0 max-w-[220px]">
          <div className="font-semibold truncate">{w.title}</div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] truncate">{w.url}</div>
        </div>
      ),
    },
    {
      key: 'category',
      header: t('content.wp.category'),
      render: (w) => <StatusBadge tone="info">{w.category}</StatusBadge>,
    },
    {
      key: 'type',
      header: t('content.wp.type'),
      render: (w) => <StatusBadge tone="neutral">{t(`content.wp.type.${w.type}`)}</StatusBadge>,
    },
    {
      key: 'sortOrder',
      header: t('content.cat.sortOrder'),
      render: (w) => <span className="tabular-nums">{w.sortOrder}</span>,
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (w) => (
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => openWpModal(w)}
            title={t('app.edit')}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setDeletingWp(w)}
            title={t('app.delete')}
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-navigation Tabs */}
      <div
        role="tablist"
        aria-label={t('nav.content')}
        className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-card-bg)] p-1"
      >
        {(
          [
            { id: 'categories', icon: Folder, label: t('content.tab.categories') },
            { id: 'links', icon: Link2, label: t('content.tab.links') },
            { id: 'wallpapers', icon: ImageIcon, label: t('content.tab.wallpapers') },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-[var(--p-c)] text-white shadow-sm'
                  : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Categories */}
      {tab === 'categories' && (
        <div className="space-y-3">
          <FilterBar
            onRefresh={() => void loadCategories()}
            refreshing={catLoading}
            actions={
              <button
                type="button"
                onClick={() => openCategoryModal(null)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-95 transition-all cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('content.cat.add')}</span>
              </button>
            }
          />
          <DataTable
            columns={catColumns}
            rows={categories}
            rowKey={(c) => c.id}
            loading={catLoading}
          />
        </div>
      )}

      {/* Tab 2: Links */}
      {tab === 'links' && (
        <div className="space-y-3">
          <FilterBar
            searchValue={linksSearch}
            onSearchChange={(val) => {
              setLinksSearch(val);
              if (!val) {
                setLinksAppliedSearch('');
                setLinksPage(1);
              }
            }}
            onSearchSubmit={() => {
              setLinksAppliedSearch(linksSearch.trim());
              setLinksPage(1);
            }}
            searchPlaceholder={t('content.link.searchPlaceholder')}
            onRefresh={() => void loadLinks()}
            refreshing={linksLoading}
            filters={
              <>
                <select
                  aria-label={t('content.link.filterCategory')}
                  value={linksCatFilter}
                  onChange={(e) => {
                    setLinksCatFilter(e.target.value);
                    setLinksPage(1);
                  }}
                  className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
                >
                  <option value="">{`${t('content.link.filterCategory')}: ${t('app.all')}`}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.id})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setLinksAppliedSearch(linksSearch.trim());
                    setLinksPage(1);
                  }}
                  className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
                >
                  {t('app.search')}
                </button>
              </>
            }
            actions={
              <button
                type="button"
                onClick={() => openLinkModal(null)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-95 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('content.link.add')}</span>
              </button>
            }
          />
          <DataTable
            columns={linkColumns}
            rows={links}
            rowKey={(l) => l.id}
            loading={linksLoading}
            pagination={{
              page: linksPage,
              pageSize,
              total: linksTotal,
              onPageChange: setLinksPage,
            }}
          />
        </div>
      )}

      {/* Tab 3: Wallpapers */}
      {tab === 'wallpapers' && (
        <div className="space-y-3">
          <FilterBar
            searchValue={wpSearch}
            onSearchChange={(val) => {
              setWpSearch(val);
              if (!val) {
                setWpAppliedSearch('');
                setWpPage(1);
              }
            }}
            onSearchSubmit={() => {
              setWpAppliedSearch(wpSearch.trim());
              setWpPage(1);
            }}
            searchPlaceholder={t('content.wp.searchPlaceholder')}
            onRefresh={() => void loadWallpapers()}
            refreshing={wpLoading}
            filters={
              <>
                <input
                  type="text"
                  value={wpCatFilter}
                  onChange={(e) => {
                    setWpCatFilter(e.target.value);
                    setWpPage(1);
                  }}
                  placeholder={t('content.wp.filterCategory')}
                  aria-label={t('content.wp.filterCategory')}
                  className="admin-input rounded-lg px-2.5 py-1.5 text-xs w-36"
                />
                <button
                  type="button"
                  onClick={() => {
                    setWpAppliedSearch(wpSearch.trim());
                    setWpPage(1);
                  }}
                  className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
                >
                  {t('app.search')}
                </button>
              </>
            }
            actions={
              <button
                type="button"
                onClick={() => openWpModal(null)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-95 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('content.wp.add')}</span>
              </button>
            }
          />
          <DataTable
            columns={wpColumns}
            rows={wallpapers}
            rowKey={(w) => w.id}
            loading={wpLoading}
            pagination={{ page: wpPage, pageSize, total: wpTotal, onPageChange: setWpPage }}
          />
        </div>
      )}

      {/* Category Modal */}
      <ModalShell
        open={catModalOpen}
        onClose={() => !catSaving && setCatModalOpen(false)}
        ariaLabel={editingCat ? t('content.cat.edit') : t('content.cat.add')}
        className="w-[440px] max-w-[94vw] mac-window-content"
      >
        <form onSubmit={(e) => void handleSaveCategory(e)} className="p-5 space-y-3.5">
          <h2 className="text-sm font-semibold">
            {editingCat ? t('content.cat.edit') : t('content.cat.add')}
          </h2>
          {catError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {catError}
            </div>
          )}
          {!editingCat && (
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-cat-id`} className="block text-xs font-medium">
                {t('content.cat.id')}
              </label>
              <input
                id={`${formIdPrefix}-cat-id`}
                type="text"
                value={catForm.id}
                onChange={(e) => setCatForm((s) => ({ ...s, id: e.target.value }))}
                placeholder={t('content.cat.idPlaceholder')}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor={`${formIdPrefix}-cat-name`} className="block text-xs font-medium">
              {t('content.cat.name')}
            </label>
            <input
              id={`${formIdPrefix}-cat-name`}
              type="text"
              value={catForm.name}
              onChange={(e) => setCatForm((s) => ({ ...s, name: e.target.value }))}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-cat-icon`} className="block text-xs font-medium">
                {t('content.cat.icon')}
              </label>
              <input
                id={`${formIdPrefix}-cat-icon`}
                type="text"
                value={catForm.icon}
                onChange={(e) => setCatForm((s) => ({ ...s, icon: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-cat-sort`} className="block text-xs font-medium">
                {t('content.cat.sortOrder')}
              </label>
              <input
                id={`${formIdPrefix}-cat-sort`}
                type="number"
                value={catForm.sortOrder}
                onChange={(e) => setCatForm((s) => ({ ...s, sortOrder: Number(e.target.value) }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={catSaving}
              onClick={() => setCatModalOpen(false)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 cursor-pointer"
            >
              {t('app.cancel')}
            </button>
            <button
              type="submit"
              disabled={catSaving}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer disabled:opacity-55"
            >
              {catSaving ? t('app.saving') : t('app.save')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Link Modal */}
      <ModalShell
        open={linkModalOpen}
        onClose={() => !linkSaving && setLinkModalOpen(false)}
        ariaLabel={editingLink ? t('content.link.edit') : t('content.link.add')}
        className="w-[520px] max-w-[94vw] mac-window-content"
      >
        <form
          onSubmit={(e) => void handleSaveLink(e)}
          className="p-5 space-y-3 max-h-[85vh] overflow-y-auto mac-scrollbar"
        >
          <h2 className="text-sm font-semibold">
            {editingLink ? t('content.link.edit') : t('content.link.add')}
          </h2>
          {linkError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {linkError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-name`} className="block text-xs font-medium">
                {t('content.link.name')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-name`}
                type="text"
                value={linkForm.name}
                onChange={(e) => setLinkForm((s) => ({ ...s, name: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-cat`} className="block text-xs font-medium">
                {t('content.link.category')}
              </label>
              <select
                id={`${formIdPrefix}-lnk-cat`}
                value={linkForm.categoryId}
                onChange={(e) => setLinkForm((s) => ({ ...s, categoryId: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.id})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formIdPrefix}-lnk-url`} className="block text-xs font-medium">
              {t('content.link.url')}
            </label>
            <input
              id={`${formIdPrefix}-lnk-url`}
              type="url"
              value={linkForm.url}
              onChange={(e) => setLinkForm((s) => ({ ...s, url: e.target.value }))}
              placeholder="https://example.com"
              className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formIdPrefix}-lnk-desc`} className="block text-xs font-medium">
              {t('content.link.desc')}
            </label>
            <input
              id={`${formIdPrefix}-lnk-desc`}
              type="text"
              value={linkForm.description}
              onChange={(e) => setLinkForm((s) => ({ ...s, description: e.target.value }))}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-icon`} className="block text-xs font-medium">
                {t('content.link.icon')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-icon`}
                type="text"
                value={linkForm.icon}
                onChange={(e) => setLinkForm((s) => ({ ...s, icon: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-role`} className="block text-xs font-medium">
                {t('content.link.roleTag')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-role`}
                type="text"
                value={linkForm.roleTag}
                onChange={(e) => setLinkForm((s) => ({ ...s, roleTag: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-bg`} className="block text-xs font-medium">
                {t('content.link.bgColor')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-bg`}
                type="text"
                value={linkForm.bgColor}
                onChange={(e) => setLinkForm((s) => ({ ...s, bgColor: e.target.value }))}
                placeholder="#1890ff"
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-text`} className="block text-xs font-medium">
                {t('content.link.iconText')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-text`}
                type="text"
                value={linkForm.iconText}
                onChange={(e) => setLinkForm((s) => ({ ...s, iconText: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-lnk-sort`} className="block text-xs font-medium">
                {t('content.cat.sortOrder')}
              </label>
              <input
                id={`${formIdPrefix}-lnk-sort`}
                type="number"
                value={linkForm.sortOrder}
                onChange={(e) => setLinkForm((s) => ({ ...s, sortOrder: Number(e.target.value) }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={linkSaving}
              onClick={() => setLinkModalOpen(false)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 cursor-pointer"
            >
              {t('app.cancel')}
            </button>
            <button
              type="submit"
              disabled={linkSaving}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer disabled:opacity-55"
            >
              {linkSaving ? t('app.saving') : t('app.save')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Wallpaper Modal */}
      <ModalShell
        open={wpModalOpen}
        onClose={() => !wpSaving && setWpModalOpen(false)}
        ariaLabel={editingWp ? t('content.wp.edit') : t('content.wp.add')}
        className="w-[520px] max-w-[94vw] mac-window-content"
      >
        <form
          onSubmit={(e) => void handleSaveWp(e)}
          className="p-5 space-y-3 max-h-[85vh] overflow-y-auto mac-scrollbar"
        >
          <h2 className="text-sm font-semibold">
            {editingWp ? t('content.wp.edit') : t('content.wp.add')}
          </h2>
          {wpError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {wpError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-title`} className="block text-xs font-medium">
                {t('content.wp.title')}
              </label>
              <input
                id={`${formIdPrefix}-wp-title`}
                type="text"
                value={wpForm.title}
                onChange={(e) => setWpForm((s) => ({ ...s, title: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-cat`} className="block text-xs font-medium">
                {t('content.wp.category')}
              </label>
              <input
                id={`${formIdPrefix}-wp-cat`}
                type="text"
                value={wpForm.category}
                onChange={(e) => setWpForm((s) => ({ ...s, category: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-type`} className="block text-xs font-medium">
                {t('content.wp.type')}
              </label>
              <select
                id={`${formIdPrefix}-wp-type`}
                value={wpForm.type}
                onChange={(e) =>
                  setWpForm((s) => ({ ...s, type: e.target.value as AdminWallpaperType }))
                }
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="image">{t('content.wp.type.image')}</option>
                <option value="solid">{t('content.wp.type.solid')}</option>
                <option value="gradient">{t('content.wp.type.gradient')}</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-sort`} className="block text-xs font-medium">
                {t('content.cat.sortOrder')}
              </label>
              <input
                id={`${formIdPrefix}-wp-sort`}
                type="number"
                value={wpForm.sortOrder}
                onChange={(e) => setWpForm((s) => ({ ...s, sortOrder: Number(e.target.value) }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formIdPrefix}-wp-url`} className="block text-xs font-medium">
              {t('content.wp.url')}
            </label>
            <input
              id={`${formIdPrefix}-wp-url`}
              type="text"
              value={wpForm.url}
              onChange={(e) => setWpForm((s) => ({ ...s, url: e.target.value }))}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-thumb`} className="block text-xs font-medium">
                {t('content.wp.thumbnail')}
              </label>
              <input
                id={`${formIdPrefix}-wp-thumb`}
                type="text"
                value={wpForm.thumbnail}
                onChange={(e) => setWpForm((s) => ({ ...s, thumbnail: e.target.value }))}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${formIdPrefix}-wp-fb`} className="block text-xs font-medium">
                {t('content.wp.fallbackColor')}
              </label>
              <input
                id={`${formIdPrefix}-wp-fb`}
                type="text"
                value={wpForm.fallbackColor}
                onChange={(e) => setWpForm((s) => ({ ...s, fallbackColor: e.target.value }))}
                placeholder="#0f172a"
                className="admin-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${formIdPrefix}-wp-copy`} className="block text-xs font-medium">
              {t('content.wp.copyright')}
            </label>
            <input
              id={`${formIdPrefix}-wp-copy`}
              type="text"
              value={wpForm.copyright}
              onChange={(e) => setWpForm((s) => ({ ...s, copyright: e.target.value }))}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={wpSaving}
              onClick={() => setWpModalOpen(false)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 cursor-pointer"
            >
              {t('app.cancel')}
            </button>
            <button
              type="submit"
              disabled={wpSaving}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer disabled:opacity-55"
            >
              {wpSaving ? t('app.saving') : t('app.save')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Delete Confirmations */}
      {deletingCat && (
        <DangerConfirmModal
          open
          onClose={() => setDeletingCat(null)}
          title={t('content.cat.deleteTitle', { name: deletingCat.name })}
          description={t('content.cat.deleteDesc')}
          onConfirm={async () => {
            await adminApi.deleteDirectoryCategory(deletingCat.id);
            toast.success(t('content.cat.deleted'));
            void loadCategories();
          }}
        />
      )}

      {deletingLink && (
        <DangerConfirmModal
          open
          onClose={() => setDeletingLink(null)}
          title={t('content.link.deleteTitle', { name: deletingLink.name })}
          description={t('content.link.deleteDesc')}
          onConfirm={async () => {
            await adminApi.deleteDirectoryLink(deletingLink.id);
            toast.success(t('content.link.deleted'));
            void loadLinks();
            void loadCategories();
          }}
        />
      )}

      {deletingWp && (
        <DangerConfirmModal
          open
          onClose={() => setDeletingWp(null)}
          title={t('content.wp.deleteTitle', { title: deletingWp.title })}
          description={t('content.wp.deleteDesc')}
          onConfirm={async () => {
            await adminApi.deleteWallpaper(deletingWp.id);
            toast.success(t('content.wp.deleted'));
            void loadWallpapers();
          }}
        />
      )}
    </div>
  );
};
