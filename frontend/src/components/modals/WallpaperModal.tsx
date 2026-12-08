import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Palette,
  Sparkles,
  Globe,
  Upload,
  Heart,
  SlidersHorizontal,
  Download,
  Check,
  Loader2,
  Image as ImageIcon,
  RefreshCw,
  LogIn,
  ExternalLink,
  HardDrive,
} from 'lucide-react';
import { uploadApi, wallpaperApi } from '@/api/endpoints';
import { DEFAULT_PRESETS } from '@/data/defaultPresets';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { WallpaperFavorite, WallpaperItem, WallpaperType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { escapeCssUrl, isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import { saveLocalWallpaperToIdb } from '@/utils/wallpaperCache';
import {
  MacCloseButton,
  MacSlider,
  MacSwitch,
  ModalShell,
} from './ModalShell';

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

const CURATED_SUBCATS = [
  { id: 'all', label: '全部精选' },
  { id: 'curated', label: '编辑推荐' },
  { id: 'scenery', label: '自然风景' },
  { id: 'minimal', label: '极简抽象' },
  { id: 'cyber', label: '赛博星空' },
  { id: 'nature', label: '森林雪原' },
];

interface WallpaperThumbImgProps {
  rawSrc?: string | null;
  alt: string;
  className?: string;
  preferSmall?: boolean;
}

const WallpaperThumbImg: React.FC<WallpaperThumbImgProps> = ({
  rawSrc,
  alt,
  className = 'w-full h-full object-cover',
  preferSmall = true,
}) => {
  const assetUrl = resolveAssetUrl(rawSrc);
  const resolved = useIdbAssetUrl(assetUrl, preferSmall);
  const safeSrc = sanitizeHttpUrl(resolved, true);

  if (!safeSrc) return null;

  return (
    <img
      src={safeSrc}
      alt={alt}
      loading="lazy"
      className={className}
      onError={(e) => {
        (e.currentTarget as HTMLImageElement).style.opacity = '0';
      }}
    />
  );
};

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

  // Bing & Curated state
  const [bingList, setBingList] = useState<WallpaperItem[]>([]);
  const [bingLoading, setBingLoading] = useState(false);

  const [curatedSub, setCuratedSub] = useState<string>('all');
  const [curatedList, setCuratedList] = useState<WallpaperItem[]>(DEFAULT_PRESETS.curatedWallpapers);
  const [curatedLoading, setCuratedLoading] = useState(false);

  // Cloud favorites
  const [cloudFavorites, setCloudFavorites] = useState<WallpaperFavorite[]>([]);
  const [favLoading, setFavLoading] = useState(false);

  // Solid custom color
  const [customSolidColor, setCustomSolidColor] = useState('#1e293b');
  const [gradStart, setGradStart] = useState('#1d2671');
  const [gradEnd, setGradEnd] = useState('#c33764');

  // Custom image URL & upload
  const [customUrl, setCustomUrl] = useState('');
  const [previewError, setPreviewError] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Resolve IDB URLs for custom preview & params preview at top-level Hook call sites
  const resolvedCustomPreviewUrl = useIdbAssetUrl(
    customUrl.trim() ? resolveAssetUrl(customUrl.trim()) : '',
    false,
  );
  const resolvedParamWallpaperUrl = useIdbAssetUrl(
    resolveAssetUrl(wallpaper.thumbnail || wallpaper.value),
    true,
  );

  const loadBing = useCallback(async () => {
    setBingLoading(true);
    try {
      const res = await wallpaperApi.getList('bing');
      if (res.items && res.items.length > 0) {
        setBingList(res.items);
      } else {
        setBingList(DEFAULT_PRESETS.curatedWallpapers.slice(0, 6));
      }
    } catch {
      setBingList(DEFAULT_PRESETS.curatedWallpapers.slice(0, 6));
    } finally {
      setBingLoading(false);
    }
  }, []);

  const loadCurated = useCallback(async (subCat: string) => {
    setCuratedLoading(true);
    const localFiltered =
      subCat === 'all'
        ? DEFAULT_PRESETS.curatedWallpapers
        : DEFAULT_PRESETS.curatedWallpapers.filter((w) => w.category === subCat);

    try {
      const apiCat = subCat === 'all' ? 'curated' : subCat;
      const res = await wallpaperApi.getList(apiCat);
      if (res.items && res.items.length > 0) {
        if (subCat === 'all') {
          const seen = new Set(res.items.map((x) => x.url));
          const extra = DEFAULT_PRESETS.curatedWallpapers.filter((x) => !seen.has(x.url));
          setCuratedList([...res.items, ...extra]);
        } else {
          setCuratedList(res.items);
        }
      } else {
        setCuratedList(localFiltered);
      }
    } catch {
      setCuratedList(localFiltered);
    } finally {
      setCuratedLoading(false);
    }
  }, []);

  const loadFavorites = useCallback(async () => {
    if (!isAuthenticated) {
      setCloudFavorites([]);
      return;
    }
    setFavLoading(true);
    try {
      const res = await wallpaperApi.getFavorites();
      setCloudFavorites(res.items ?? []);
    } catch {
      // Keep local favorites
    } finally {
      setFavLoading(false);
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
      ...DEFAULT_PRESETS.curatedWallpapers,
      ...DEFAULT_PRESETS.solidWallpapers,
      ...bingList,
      ...curatedList,
    ]) {
      map.set(item.url, item);
    }
    return map;
  }, [bingList, curatedList]);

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

  const handleToggleFavorite = async (item: {
    id?: string;
    type: WallpaperType;
    url: string;
    thumbnail?: string | null;
    title: string;
  }) => {
    const alreadyFav = isFavorited(item.url);

    if (alreadyFav && favoriteWallpapers.includes(item.url)) {
      toggleFavoriteWallpaper(item.url);
    } else if (!alreadyFav && !favoriteWallpapers.includes(item.url)) {
      toggleFavoriteWallpaper(item.url);
    }

    // Do not push local-only `idb://wp-*` handles to cloud favorites endpoint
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
        } catch {
          // Keep local un-favorite intent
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
        } catch {
          // Local favorite state still persists
        }
      }
    }
  };

  const processSelectedWallpaperFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'err', text: '请选择有效的图片文件（JPG / PNG / WebP）' });
      return;
    }

    setUploading(true);
    setNotice(null);
    try {
      if (!isAuthenticated) {
        // Guest mode: store dual-resolution frames + 0ms tiny poster in IndexedDB
        const idbHandle = await saveLocalWallpaperToIdb(file);
        setCustomUrl(idbHandle);
        setPreviewError(false);
        setWallpaper({
          type: 'image',
          value: idbHandle,
          thumbnail: idbHandle,
        });
        if (!useDesktopStore.getState().favoriteWallpapers.includes(idbHandle)) {
          toggleFavoriteWallpaper(idbHandle);
        }
        setNotice({
          type: 'ok',
          text: `本地高清壁纸「${file.name}」已缓存至浏览器并设为桌面背景（已加入收藏）`,
        });
      } else {
        try {
          const uploaded = await uploadApi.uploadImage(file, 'wallpaper');
          setCustomUrl(uploaded.url);
          setPreviewError(false);
          handleApplyWallpaper('image', uploaded.url, uploaded.url);
          setNotice({ type: 'ok', text: `壁纸「${uploaded.originalName}」上传并应用成功` });
        } catch {
          // Offline / unreachable backend fallback to local IndexedDB dual-frame cache
          const idbHandle = await saveLocalWallpaperToIdb(file);
          setCustomUrl(idbHandle);
          setPreviewError(false);
          setWallpaper({
            type: 'image',
            value: idbHandle,
            thumbnail: idbHandle,
          });
          if (!useDesktopStore.getState().favoriteWallpapers.includes(idbHandle)) {
            toggleFavoriteWallpaper(idbHandle);
          }
          setNotice({
            type: 'ok',
            text: `云端暂不可达，已将「${file.name}」存入本地高清缓存并应用`,
          });
        }
      }
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '图片处理失败，请稍后重试',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processSelectedWallpaperFile(file);
  };

  const mergedFavorites = useMemo(() => {
    const byUrl = new Map<
      string,
      { id?: string; type: WallpaperType; url: string; thumbnail?: string | null; title: string }
    >();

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

  const renderImageGrid = (items: WallpaperItem[], sourceType: WallpaperType) => (
    <div className="grid grid-cols-2 md:grid-cols-3 gap-3.5">
      {items.map((item) => {
        const active = wallpaper.value === item.url;
        const fav = isFavorited(item.url);
        const fallbackStyle = item.fallbackColor
          ? { background: item.fallbackColor }
          : { background: 'linear-gradient(135deg, #2b5876, #4e4376)' };

        const safeDownloadHref = !isIdbAssetUrl(item.url)
          ? sanitizeHttpUrl(resolveAssetUrl(item.url), true)
          : '';

        return (
          <div
            key={item.id + item.url}
            onClick={() => handleApplyWallpaper(sourceType, item.url, item.thumbnail)}
            className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg ${
              active ? 'border-[#1890ff] ring-2 ring-[#1890ff]/35' : 'border-transparent'
            }`}
            style={fallbackStyle}
          >
            <WallpaperThumbImg
              rawSrc={item.thumbnail || item.url}
              alt={item.title}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            />

            {/* Top-right action pills */}
            <div className="absolute top-2 right-2 flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                type="button"
                title={fav ? '取消收藏' : '收藏壁纸'}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleToggleFavorite({
                    id: item.id,
                    type: sourceType,
                    url: item.url,
                    thumbnail: item.thumbnail,
                    title: item.title,
                  });
                }}
                className={`w-7 h-7 rounded-full backdrop-blur-md flex items-center justify-center transition-colors cursor-pointer ${
                  fav
                    ? 'bg-rose-500 text-white'
                    : 'bg-black/45 text-white hover:bg-rose-500/90'
                }`}
              >
                <Heart className={`w-3.5 h-3.5 ${fav ? 'fill-current' : ''}`} />
              </button>
              {safeDownloadHref && (
                <a
                  href={safeDownloadHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  download
                  title="查看 / 下载高清原图"
                  onClick={(e) => e.stopPropagation()}
                  className="w-7 h-7 rounded-full bg-black/45 hover:bg-black/70 text-white backdrop-blur-md flex items-center justify-center transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
              )}
            </div>

            {active && (
              <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#1890ff] text-white text-[10px] font-medium flex items-center gap-1 shadow">
                <Check className="w-3 h-3 stroke-[3]" />
                使用中
              </div>
            )}

            {/* Bottom title gradient */}
            <div className="absolute inset-x-0 bottom-0 px-2.5 py-2 bg-gradient-to-t from-black/75 via-black/35 to-transparent text-white">
              <div className="text-xs font-medium truncate">{item.title}</div>
              {item.copyright && (
                <div className="text-[10px] text-white/75 truncate">{item.copyright}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderMainContent = () => {
    switch (activeSection) {
      case 'bing':
        return (
          <div className="space-y-4">
            <div className="bg-mac px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                  必应每日 4K 精选壁纸
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  点击任意壁纸立即应用，支持一键收藏与高清原图下载
                </div>
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 text-xs text-[var(--mac-text-primary)]">
                  <span>每日自动更新</span>
                  <MacSwitch
                    checked={wallpaper.autoRotateBing}
                    onChange={(val) => setWallpaper({ autoRotateBing: val })}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void loadBing()}
                  disabled={bingLoading}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${bingLoading ? 'animate-spin' : ''}`} />
                  刷新
                </button>
              </div>
            </div>

            {bingLoading && bingList.length === 0 ? (
              <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                正在加载必应高清壁纸...
              </div>
            ) : (
              renderImageGrid(bingList, 'bing')
            )}
          </div>
        );

      case 'curated':
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {CURATED_SUBCATS.map((cat) => {
                const active = curatedSub === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCuratedSub(cat.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                      active
                        ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                        : 'bg-white/65 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            {curatedLoading ? (
              <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                正在加载精选壁纸...
              </div>
            ) : (
              renderImageGrid(curatedList, 'image')
            )}
          </div>
        );

      case 'solid':
        return (
          <div className="space-y-5">
            {/* Custom solid & gradient pickers */}
            <div className="bg-mac p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                    自定义纯色壁纸
                  </div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)]">
                    选择任意颜色作为极简纯色背景
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={customSolidColor}
                    onChange={(e) => setCustomSolidColor(e.target.value)}
                    className="w-8 h-8 rounded-lg border border-[var(--mac-card-border)] cursor-pointer bg-transparent"
                  />
                  <button
                    type="button"
                    onClick={() => handleApplyWallpaper('solid', customSolidColor, customSolidColor)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer"
                  >
                    应用纯色
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 md:border-l md:border-[var(--mac-divider)] md:pl-4">
                <div>
                  <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                    自定义双色渐变
                  </div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)]">
                    自由组合 135° 柔和渐变背景
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={gradStart}
                    onChange={(e) => setGradStart(e.target.value)}
                    className="w-7 h-7 rounded-md cursor-pointer bg-transparent"
                    title="起始色"
                  />
                  <input
                    type="color"
                    value={gradEnd}
                    onChange={(e) => setGradEnd(e.target.value)}
                    className="w-7 h-7 rounded-md cursor-pointer bg-transparent"
                    title="结束色"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const css = `linear-gradient(135deg, ${gradStart} 0%, ${gradEnd} 100%)`;
                      handleApplyWallpaper('gradient', css, css);
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer"
                  >
                    应用渐变
                  </button>
                </div>
              </div>
            </div>

            {/* 20 Preset Solid / Gradient Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {DEFAULT_PRESETS.solidWallpapers.map((item) => {
                const active = wallpaper.value === item.url;
                const fav = isFavorited(item.url);
                return (
                  <div
                    key={item.id}
                    onClick={() =>
                      handleApplyWallpaper(
                        item.type === 'gradient' ? 'gradient' : 'solid',
                        item.url,
                        item.url,
                      )
                    }
                    className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md ${
                      active ? 'border-[#1890ff] ring-2 ring-[#1890ff]/35' : 'border-black/10'
                    }`}
                    style={{ background: item.url }}
                  >
                    <button
                      type="button"
                      title={fav ? '取消收藏' : '收藏'}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleFavorite({
                          id: item.id,
                          type: item.type === 'gradient' ? 'gradient' : 'solid',
                          url: item.url,
                          thumbnail: item.url,
                          title: item.title,
                        });
                      }}
                      className={`absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer ${
                        fav ? 'bg-rose-500 text-white opacity-100' : 'bg-black/35 text-white'
                      }`}
                    >
                      <Heart className={`w-3 h-3 ${fav ? 'fill-current' : ''}`} />
                    </button>

                    {active && (
                      <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded-full bg-white/90 text-[#1890ff] text-[10px] font-semibold flex items-center gap-0.5 shadow">
                        <Check className="w-3 h-3 stroke-[3]" />
                        使用中
                      </div>
                    )}

                    <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/55 to-transparent text-white text-xs font-medium truncate">
                      {item.title}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );

      case 'custom': {
        const trimmedCustom = customUrl.trim();
        const isPendingIdbResolve = isIdbAssetUrl(trimmedCustom) && !resolvedCustomPreviewUrl;
        const safeCustomPreviewSrc = trimmedCustom
          ? sanitizeHttpUrl(resolvedCustomPreviewUrl, true)
          : '';
        const isValidCustomCandidate = Boolean(
          safeCustomPreviewSrc || isIdbAssetUrl(trimmedCustom),
        );

        return (
          <div className="space-y-4">
            <div className="bg-mac p-4 space-y-3">
              <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                外部图片链接（URL）
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={customUrl}
                  onChange={(e) => {
                    setCustomUrl(e.target.value);
                    setPreviewError(false);
                  }}
                  placeholder="粘贴高清图片链接，例如 https://images.unsplash.com/..."
                  className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
                <button
                  type="button"
                  disabled={!isValidCustomCandidate || previewError}
                  onClick={() => handleApplyWallpaper('image', trimmedCustom, trimmedCustom)}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer disabled:opacity-50 shrink-0"
                >
                  应用为壁纸
                </button>
              </div>

              {trimmedCustom && (
                <div className="mt-2 rounded-xl overflow-hidden border border-[var(--mac-card-border)] bg-black/10 aspect-[16/9] max-h-[220px] flex items-center justify-center relative">
                  {isPendingIdbResolve ? (
                    <div className="text-xs text-[var(--mac-text-secondary)] flex items-center gap-1.5">
                      <Loader2 className="w-4 h-4 animate-spin text-[#1890ff]" />
                      正在读取本地高清缓存...
                    </div>
                  ) : !safeCustomPreviewSrc ? (
                    <div className="text-xs text-red-500 flex items-center gap-1.5">
                      <ImageIcon className="w-4 h-4" />
                      仅支持有效的 HTTP / HTTPS 图片链接或本地壁纸
                    </div>
                  ) : previewError ? (
                    <div className="text-xs text-red-500 flex items-center gap-1.5">
                      <ImageIcon className="w-4 h-4" />
                      无法加载该图片链接，请检查地址或跨域权限
                    </div>
                  ) : (
                    <img
                      src={safeCustomPreviewSrc}
                      alt="自定义壁纸预览"
                      className="w-full h-full object-cover"
                      onError={() => setPreviewError(true)}
                    />
                  )}
                </div>
              )}
            </div>

            <div className="bg-mac p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                      本地高清壁纸上传
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                      {isAuthenticated ? '云端同步模式' : '游客免登录 · 本地高清缓存'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                    {isAuthenticated
                      ? '支持 JPG / PNG / WebP 格式，上传后自动保存并跨设备同步'
                      : '无需登录即可选择本地 4K 高清图！自动生成双分辨率帧缓存在浏览器 IndexedDB，0ms 瞬开不丢帧'}
                  </div>
                </div>
                {!isAuthenticated && (
                  <button
                    type="button"
                    onClick={() => openModal('auth')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5 text-[#1890ff]" />
                    登录开启跨端同步
                  </button>
                )}
              </div>

              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOver(false);
                  const droppedFile = e.dataTransfer.files?.[0];
                  if (droppedFile) {
                    void processSelectedWallpaperFile(droppedFile);
                  }
                }}
                className={`border-2 border-dashed rounded-xl p-8 flex flex-col items-center justify-center gap-2 text-center transition-colors cursor-pointer ${
                  isDragOver
                    ? 'border-[#1890ff] bg-[#1890ff]/10'
                    : 'border-[#1890ff]/40 hover:border-[#1890ff] bg-white/40 dark:bg-white/5'
                }`}
              >
                {uploading ? (
                  <>
                    <Loader2 className="w-7 h-7 text-[#1890ff] animate-spin" />
                    <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                      {isAuthenticated ? '正在上传高清壁纸...' : '正在解码并生成本地双分辨率高清缓存...'}
                    </div>
                  </>
                ) : (
                  <>
                    <Upload className="w-7 h-7 text-[#1890ff]" />
                    <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                      点击选择本地图片，或直接将高清壁纸拖拽至此
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)]">
                      推荐 1920×1080 / 4K 分辨率（JPG / PNG / WebP）
                    </div>
                  </>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleFileUpload(e)}
                className="hidden"
              />
            </div>

            {/* Quick Local Cached Wallpapers Gallery */}
            {localIdbWallpapers.length > 0 && (
              <div className="space-y-2">
                <div className="px-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--mac-text-primary)]">
                  <HardDrive className="w-3.5 h-3.5 text-[#1890ff]" />
                  <span>本机已缓存的本地壁纸 ({localIdbWallpapers.length})</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {localIdbWallpapers.map((item) => {
                    const active = wallpaper.value === item.url;
                    return (
                      <div
                        key={item.url}
                        onClick={() => handleApplyWallpaper('image', item.url, item.url)}
                        className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all hover:-translate-y-0.5 hover:shadow-md bg-slate-800 ${
                          active ? 'border-[#1890ff] ring-2 ring-[#1890ff]/35' : 'border-transparent'
                        }`}
                      >
                        <WallpaperThumbImg rawSrc={item.url} alt={item.title} />
                        {active && (
                          <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#1890ff] text-white text-[10px] font-medium flex items-center gap-1 shadow">
                            <Check className="w-3 h-3 stroke-[3]" />
                            使用中
                          </div>
                        )}
                        <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/70 to-transparent text-white text-xs font-medium truncate">
                          {item.title}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      }

      case 'favorites':
        return (
          <div className="space-y-4">
            {favLoading ? (
              <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                正在同步云端收藏...
              </div>
            ) : mergedFavorites.length === 0 ? (
              <div className="py-20 text-center space-y-2">
                <Heart className="w-10 h-10 mx-auto text-[var(--mac-text-secondary)]/40" />
                <div className="text-sm font-medium text-[var(--mac-text-primary)]">
                  还没有收藏任何壁纸
                </div>
                <div className="text-xs text-[var(--mac-text-secondary)]">
                  在「必应壁纸」「精选壁纸」或上传本地壁纸后即可在此快速切换
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3.5">
                {mergedFavorites.map((fav) => {
                  const active = wallpaper.value === fav.url;
                  const isColor = fav.type === 'solid' || fav.type === 'gradient';
                  const isLocal = isIdbAssetUrl(fav.url);
                  return (
                    <div
                      key={fav.url}
                      onClick={() => handleApplyWallpaper(fav.type, fav.url, fav.thumbnail)}
                      className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all hover:-translate-y-0.5 hover:shadow-md ${
                        active ? 'border-[#1890ff] ring-2 ring-[#1890ff]/35' : 'border-transparent'
                      }`}
                      style={isColor ? { background: fav.url } : { background: '#1e293b' }}
                    >
                      {!isColor && (
                        <WallpaperThumbImg rawSrc={fav.thumbnail || fav.url} alt={fav.title} />
                      )}
                      <button
                        type="button"
                        title="取消收藏"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleFavorite(fav);
                        }}
                        className="absolute top-2 right-2 w-7 h-7 rounded-full bg-rose-500 text-white flex items-center justify-center shadow cursor-pointer"
                      >
                        <Heart className="w-3.5 h-3.5 fill-current" />
                      </button>
                      {active && (
                        <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#1890ff] text-white text-[10px] font-medium">
                          使用中
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/65 to-transparent text-white text-xs font-medium flex items-center justify-between gap-2">
                        <span className="truncate">{fav.title}</span>
                        {isLocal && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] bg-white/20 backdrop-blur-sm shrink-0">
                            本地
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );

      case 'params': {
        const safeParamCssUrl = escapeCssUrl(resolvedParamWallpaperUrl);
        const previewStyle: React.CSSProperties =
          wallpaper.type === 'solid' || wallpaper.type === 'gradient'
            ? { background: wallpaper.value }
            : {
                backgroundImage: safeParamCssUrl ? `url("${safeParamCssUrl}")` : undefined,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              };
        return (
          <div className="space-y-4">
            <div className="bg-mac p-4 space-y-3">
              <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                实时遮罩与模糊预览
              </div>
              <div
                className="relative h-44 rounded-xl overflow-hidden border border-black/15 flex items-center justify-center"
                style={previewStyle}
              >
                <div
                  className="absolute inset-0 transition-all"
                  style={{
                    backgroundColor: `rgba(0, 0, 0, ${wallpaper.maskOpacity})`,
                    backdropFilter: `blur(${wallpaper.blur}px)`,
                  }}
                />
                <div className="relative z-10 text-center text-white drop-shadow">
                  <div className="text-3xl font-semibold tracking-tight clock-tabular">16:42</div>
                  <div className="text-xs opacity-85 mt-1">实时预览文字对比度</div>
                </div>
              </div>
            </div>

            <div className="bg-mac divide-y divide-[var(--mac-divider)]">
              <div className="px-4 py-3.5 space-y-2">
                <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  壁纸遮罩暗度
                </div>
                <MacSlider
                  value={wallpaper.maskOpacity}
                  min={0}
                  max={0.8}
                  step={0.02}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(val) => setWallpaper({ maskOpacity: val })}
                />
              </div>
              <div className="px-4 py-3.5 space-y-2">
                <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  背景模糊半径
                </div>
                <MacSlider
                  value={wallpaper.blur}
                  min={0}
                  max={50}
                  step={1}
                  unit="px"
                  onChange={(val) => setWallpaper({ blur: val })}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => openModal('settings', { settingsTab: 'wallpaper' })}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                前往完整主题与壁纸设置
              </button>
            </div>
          </div>
        );
      }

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
