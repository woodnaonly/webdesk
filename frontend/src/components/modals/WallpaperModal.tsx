import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Globe,
  Heart,
  Image as ImageIcon,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react';
import { wallpaperApi } from '@/api/endpoints';
import {
  DEFAULT_PRESETS,
  loadWallpaperGalleryAsync,
  type WallpaperGalleryPresets,
} from '@/data/defaultPresets';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { WallpaperFavorite, WallpaperItem, WallpaperType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, ModalShell } from './ModalShell';
import { CustomUploadPanel } from './wallpaper/CustomUploadPanel';
import { SolidGradientPanel } from './wallpaper/SolidGradientPanel';
import {
  BingGalleryPanel,
  CuratedGalleryPanel,
  FavoritesGalleryPanel,
  type FavoriteWallpaperEntry,
} from './wallpaper/WallpaperGalleryGrid';
import { WallpaperParamsPanel } from './wallpaper/WallpaperParamsPanel';

type WallpaperSectionId = 'bing' | 'curated' | 'solid' | 'custom' | 'favorites' | 'params';

const SIDEBAR_ITEMS: Array<{
  id: WallpaperSectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
}> = [
  { id: 'bing', label: '必应壁纸', icon: Globe, badgeBg: 'bg-sky-500' },
  { id: 'curated', label: '精选壁纸', icon: Sparkles, badgeBg: 'bg-violet-500' },
  { id: 'solid', label: '纯色 / 渐变', icon: Palette, badgeBg: 'bg-emerald-500' },
  { id: 'custom', label: '自定义壁纸', icon: Upload, badgeBg: 'bg-amber-500' },
  { id: 'favorites', label: '我的收藏', icon: Heart, badgeBg: 'bg-rose-500' },
  { id: 'params', label: '参数设置', icon: SlidersHorizontal, badgeBg: 'bg-slate-500' },
];

export interface WallpaperModalProps {
  open: boolean;
  onClose: () => void;
}

export const WallpaperModal: React.FC<WallpaperModalProps> = ({ open, onClose }) => {
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);
  const favoriteWallpapers = useDesktopStore((s) => s.favoriteWallpapers);
  const toggleFavoriteWallpaper = useDesktopStore((s) => s.toggleFavoriteWallpaper);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const wallpaperTab = useModalStore((s) => s.wallpaperTab);
  const setWallpaperTab = useModalStore((s) => s.setWallpaperTab);
  const openModal = useModalStore((s) => s.openModal);

  const activeSection: WallpaperSectionId = SIDEBAR_ITEMS.some((i) => i.id === wallpaperTab)
    ? (wallpaperTab as WallpaperSectionId)
    : 'bing';

  // Lazy-hydrated preset wallpapers (compatible with async bootPresets split)
  const [galleryPresets, setGalleryPresets] = useState<WallpaperGalleryPresets>(() => ({
    solidWallpapers: DEFAULT_PRESETS.solidWallpapers,
    curatedWallpapers: DEFAULT_PRESETS.curatedWallpapers,
  }));

  const [bingList, setBingList] = useState<WallpaperItem[]>([]);
  const [bingLoading, setBingLoading] = useState(false);

  const [curatedSub, setCuratedSub] = useState<string>('all');
  const [curatedList, setCuratedList] = useState<WallpaperItem[]>(
    () => DEFAULT_PRESETS.curatedWallpapers,
  );
  const [curatedLoading, setCuratedLoading] = useState(false);

  const [cloudFavorites, setCloudFavorites] = useState<WallpaperFavorite[]>([]);
  const [favLoading, setFavLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const bingReqSeqRef = useRef(0);
  const curatedReqSeqRef = useRef(0);
  const favReqSeqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      bingReqSeqRef.current += 1;
      curatedReqSeqRef.current += 1;
      favReqSeqRef.current += 1;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      bingReqSeqRef.current += 1;
      curatedReqSeqRef.current += 1;
      favReqSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadWallpaperGalleryAsync().then((loaded) => {
      if (cancelled) return;
      setGalleryPresets(loaded);
      setCuratedList((prev) => (prev.length > 0 ? prev : loaded.curatedWallpapers));
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const loadBing = useCallback(async () => {
    const seq = ++bingReqSeqRef.current;
    setBingLoading(true);
    try {
      const [res, loadedPresets] = await Promise.all([
        wallpaperApi.getList('bing').catch(() => ({ items: [] as WallpaperItem[] })),
        loadWallpaperGalleryAsync(),
      ]);
      if (seq !== bingReqSeqRef.current) return;
      if (res.items && res.items.length > 0) {
        setBingList(res.items);
      } else {
        setBingList(loadedPresets.curatedWallpapers.slice(0, 6));
      }
    } catch {
      if (seq !== bingReqSeqRef.current) return;
      setBingList(galleryPresets.curatedWallpapers.slice(0, 6));
    } finally {
      if (seq === bingReqSeqRef.current) {
        setBingLoading(false);
      }
    }
  }, [galleryPresets.curatedWallpapers]);

  const loadCurated = useCallback(async (subCat: string) => {
    const seq = ++curatedReqSeqRef.current;
    setCuratedLoading(true);
    const loadedPresets = await loadWallpaperGalleryAsync();
    if (seq !== curatedReqSeqRef.current) return;
    const localFiltered =
      subCat === 'all'
        ? loadedPresets.curatedWallpapers
        : loadedPresets.curatedWallpapers.filter((w) => w.category === subCat);

    try {
      const apiCat = subCat === 'all' ? 'curated' : subCat;
      const res = await wallpaperApi.getList(apiCat);
      if (seq !== curatedReqSeqRef.current) return;
      if (res.items && res.items.length > 0) {
        if (subCat === 'all') {
          const seen = new Set(res.items.map((x) => x.url));
          const extra = loadedPresets.curatedWallpapers.filter((x) => !seen.has(x.url));
          setCuratedList([...res.items, ...extra]);
        } else {
          setCuratedList(res.items);
        }
      } else {
        setCuratedList(localFiltered);
      }
    } catch {
      if (seq !== curatedReqSeqRef.current) return;
      setCuratedList(localFiltered);
    } finally {
      if (seq === curatedReqSeqRef.current) {
        setCuratedLoading(false);
      }
    }
  }, []);

  const loadFavorites = useCallback(async () => {
    const seq = ++favReqSeqRef.current;
    if (!isAuthenticated) {
      setCloudFavorites([]);
      setFavLoading(false);
      return;
    }
    setFavLoading(true);
    try {
      const res = await wallpaperApi.getFavorites();
      if (seq !== favReqSeqRef.current) return;
      setCloudFavorites(res.items ?? []);
    } catch {
      // Keep local favorites
    } finally {
      if (seq === favReqSeqRef.current) {
        setFavLoading(false);
      }
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!open) return;
    if (isAuthenticated) {
      void loadFavorites();
    } else {
      setCloudFavorites([]);
    }
    if (activeSection === 'bing' && bingList.length === 0) {
      void loadBing();
    }
    if (activeSection === 'curated') {
      void loadCurated(curatedSub);
    }
  }, [
    open,
    isAuthenticated,
    activeSection,
    bingList.length,
    curatedSub,
    loadBing,
    loadCurated,
    loadFavorites,
  ]);

  const allKnownWallpapers = useMemo(() => {
    const map = new Map<string, WallpaperItem>();
    for (const item of [
      ...galleryPresets.curatedWallpapers,
      ...galleryPresets.solidWallpapers,
      ...bingList,
      ...curatedList,
    ]) {
      map.set(item.url, item);
    }
    return map;
  }, [bingList, curatedList, galleryPresets]);

  const isFavorited = useCallback(
    (url: string) =>
      favoriteWallpapers.includes(url) || cloudFavorites.some((f) => f.url === url),
    [favoriteWallpapers, cloudFavorites],
  );

  const handleApplyWallpaper = (
    type: WallpaperType,
    value: string,
    thumbnail?: string | null,
  ) => {
    if (type === 'image' || type === 'bing') {
      const safeUrl = sanitizeHttpUrl(resolveAssetUrl(value), true);
      if (!safeUrl) {
        setNotice({
          type: 'err',
          text: '图片链接协议不安全或格式无效，仅支持 HTTP / HTTPS 或本地缓存壁纸',
        });
        return;
      }
    }
    setWallpaper({
      type,
      value,
      thumbnail: thumbnail || undefined,
    });
    setNotice({ type: 'ok', text: '壁纸已即时应用到桌面' });
  };

  const handleToggleFavorite = async (item: FavoriteWallpaperEntry) => {
    const alreadyFav = isFavorited(item.url);
    const hadLocalFav = favoriteWallpapers.includes(item.url);

    if (alreadyFav && hadLocalFav) {
      toggleFavoriteWallpaper(item.url);
    } else if (!alreadyFav && !hadLocalFav) {
      toggleFavoriteWallpaper(item.url);
    }

    if (isAuthenticated && !isIdbAssetUrl(item.url)) {
      if (alreadyFav) {
        const prevCloud = cloudFavorites;
        const knownMatches = prevCloud.filter((f) => f.url === item.url);
        setCloudFavorites((prev) => prev.filter((f) => f.url !== item.url));
        try {
          let targets = knownMatches;
          if (targets.length === 0) {
            const remote = await wallpaperApi.getFavorites();
            targets = (remote.items ?? []).filter((f) => f.url === item.url);
          }
          await Promise.all(targets.map((f) => wallpaperApi.removeFavorite(f.id)));
        } catch (err) {
          // Roll back optimistic removal across cloud and local store
          setCloudFavorites(prevCloud);
          const currentlyLocalFav = useDesktopStore
            .getState()
            .favoriteWallpapers.includes(item.url);
          if (hadLocalFav && !currentlyLocalFav) {
            toggleFavoriteWallpaper(item.url);
          }
          setNotice({
            type: 'err',
            text:
              err instanceof Error && err.message
                ? `取消云端收藏失败：${err.message}`
                : '取消云端收藏失败，已恢复原状态',
          });
        }
      } else {
        try {
          const created = await wallpaperApi.addFavorite({
            wallpaperId: item.id ?? null,
            type: item.type,
            url: item.url,
            thumbnail: item.thumbnail ?? null,
            title: item.title,
          });
          setCloudFavorites((prev) => [created, ...prev.filter((f) => f.url !== created.url)]);
        } catch (err) {
          // Roll back optimistic addition in local store
          const currentlyLocalFav = useDesktopStore
            .getState()
            .favoriteWallpapers.includes(item.url);
          if (!hadLocalFav && currentlyLocalFav) {
            toggleFavoriteWallpaper(item.url);
          }
          setNotice({
            type: 'err',
            text:
              err instanceof Error && err.message
                ? `云端收藏同步失败：${err.message}`
                : '云端收藏同步失败，已撤销本次收藏',
          });
        }
      }
    }
  };

  const mergedFavorites = useMemo<FavoriteWallpaperEntry[]>(() => {
    const byUrl = new Map<string, FavoriteWallpaperEntry>();

    for (const cf of cloudFavorites) {
      byUrl.set(cf.url, {
        id: cf.id,
        type: cf.type,
        url: cf.url,
        thumbnail: cf.thumbnail,
        title: cf.title,
      });
    }

    for (const url of favoriteWallpapers) {
      if (!byUrl.has(url)) {
        const known = allKnownWallpapers.get(url);
        const inferredType: WallpaperType = url.startsWith('linear-gradient')
          ? 'gradient'
          : url.startsWith('#') || url.startsWith('rgb')
            ? 'solid'
            : 'image';
        const defaultTitle = isIdbAssetUrl(url) ? '本地高清壁纸' : '收藏壁纸';
        byUrl.set(url, {
          id: known?.id,
          type: known?.type ?? inferredType,
          url,
          thumbnail: known?.thumbnail ?? url,
          title: known?.title ?? defaultTitle,
        });
      }
    }

    return Array.from(byUrl.values());
  }, [cloudFavorites, favoriteWallpapers, allKnownWallpapers]);

  const localIdbWallpapers = useMemo(
    () => mergedFavorites.filter((item) => isIdbAssetUrl(item.url)),
    [mergedFavorites],
  );

  const renderMainContent = () => {
    switch (activeSection) {
      case 'bing':
        return (
          <BingGalleryPanel
            bingList={bingList}
            bingLoading={bingLoading}
            autoRotateBing={wallpaper.autoRotateBing}
            currentWallpaperValue={wallpaper.value}
            isFavorited={isFavorited}
            onToggleAutoRotate={(val) => setWallpaper({ autoRotateBing: val })}
            onRefreshBing={() => void loadBing()}
            onApply={handleApplyWallpaper}
            onToggleFavorite={(item) => void handleToggleFavorite(item)}
          />
        );
      case 'curated':
        return (
          <CuratedGalleryPanel
            curatedSub={curatedSub}
            curatedList={curatedList}
            curatedLoading={curatedLoading}
            currentWallpaperValue={wallpaper.value}
            isFavorited={isFavorited}
            onSelectSubCategory={setCuratedSub}
            onApply={handleApplyWallpaper}
            onToggleFavorite={(item) => void handleToggleFavorite(item)}
          />
        );
      case 'solid':
        return (
          <SolidGradientPanel
            solidWallpapers={galleryPresets.solidWallpapers}
            currentWallpaperValue={wallpaper.value}
            isFavorited={isFavorited}
            onApply={handleApplyWallpaper}
            onToggleFavorite={(item) => void handleToggleFavorite(item)}
          />
        );
      case 'custom':
        return (
          <CustomUploadPanel
            isAuthenticated={isAuthenticated}
            currentWallpaperValue={wallpaper.value}
            localIdbWallpapers={localIdbWallpapers}
            onApplyWallpaper={handleApplyWallpaper}
            onSetWallpaper={setWallpaper}
            onToggleLocalFavorite={toggleFavoriteWallpaper}
            onOpenAuthModal={() => openModal('auth')}
            onNotice={setNotice}
          />
        );
      case 'favorites':
        return (
          <FavoritesGalleryPanel
            favLoading={favLoading}
            favorites={mergedFavorites}
            currentWallpaperValue={wallpaper.value}
            onApply={handleApplyWallpaper}
            onRemoveFavorite={(item) => void handleToggleFavorite(item)}
          />
        );
      case 'params':
        return (
          <WallpaperParamsPanel
            wallpaper={wallpaper}
            onSetWallpaper={setWallpaper}
            onOpenFullSettings={() => openModal('settings', { settingsTab: 'wallpaper' })}
          />
        );
      default:
        return null;
    }
  };

  const currentItem = SIDEBAR_ITEMS.find((i) => i.id === activeSection) ?? SIDEBAR_ITEMS[0];

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="壁纸库"
      className="w-[1124px] max-w-[95vw] h-[657px] max-h-[88vh] flex"
    >
      {/* Left Sidebar */}
      <aside className="w-[200px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
        <div className="h-12 px-4 border-b border-[var(--mac-divider)] flex items-center gap-2">
          <ImageIcon className="w-4 h-4 text-[#1890ff]" />
          <span className="text-sm font-semibold text-[var(--mac-text-primary)]">壁纸库</span>
        </div>

        <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto mac-scrollbar">
          {SIDEBAR_ITEMS.slice(0, 5).map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setNotice(null);
                  setWallpaperTab(item.id);
                }}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                    active ? 'bg-white/20 text-white' : `${item.badgeBg} text-white`
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </span>
                <span className="truncate flex-1 text-left">{item.label}</span>
                {item.id === 'favorites' && mergedFavorites.length > 0 && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                      active ? 'bg-white/25 text-white' : 'bg-black/10 dark:bg-white/10'
                    }`}
                  >
                    {mergedFavorites.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom quick Params tab */}
        <div className="p-2 border-t border-[var(--mac-divider)]">
          <button
            type="button"
            onClick={() => {
              setNotice(null);
              setWallpaperTab('params');
            }}
            className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
              activeSection === 'params'
                ? 'bg-[#1890ff] text-white shadow-sm'
                : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
            }`}
          >
            <span
              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                activeSection === 'params' ? 'bg-white/20 text-white' : 'bg-slate-500 text-white'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </span>
            <span>参数设置</span>
          </button>
        </div>
      </aside>

      {/* Right Content */}
      <div className="flex-1 min-w-0 mac-window-content flex flex-col">
        <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">
              {currentItem.label}
            </h2>
            {notice && (
              <span
                className={`text-xs px-2.5 py-0.5 rounded-full truncate ${
                  notice.type === 'ok'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/15 text-red-600 dark:text-red-300'
                }`}
              >
                {notice.text}
              </span>
            )}
          </div>
          <MacCloseButton onClick={onClose} />
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5">{renderMainContent()}</div>
      </div>
    </ModalShell>
  );
};
