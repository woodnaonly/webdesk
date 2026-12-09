import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { wallpaperApi } from '@/api/endpoints';
import { markBingRotationSkippedForToday } from '@/components/desktop/WallpaperLayer';
import {
  DEFAULT_PRESETS,
  loadWallpaperGalleryAsync,
  type WallpaperGalleryPresets,
} from '@/data/defaultPresets';
import { t } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { WallpaperFavorite, WallpaperItem, WallpaperType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import type { FavoriteWallpaperEntry } from './WallpaperGalleryGrid';

export type WallpaperSectionId = 'bing' | 'curated' | 'solid' | 'custom' | 'favorites' | 'params';

export function useWallpaperModalData(open: boolean, activeSection: WallpaperSectionId) {
  const wallpaper = useDesktopStore((s) => s.settings.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);
  const favoriteWallpapers = useDesktopStore((s) => s.favoriteWallpapers);
  const toggleFavoriteWallpaper = useDesktopStore((s) => s.toggleFavoriteWallpaper);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const [galleryPresets, setGalleryPresets] = useState<WallpaperGalleryPresets>(() => ({
    solidWallpapers: DEFAULT_PRESETS.solidWallpapers,
    curatedWallpapers: DEFAULT_PRESETS.curatedWallpapers,
  }));
  const galleryPresetsRef = useRef(galleryPresets);
  galleryPresetsRef.current = galleryPresets;

  const [bingList, setBingList] = useState<WallpaperItem[]>([]);
  const [bingLoading, setBingLoading] = useState(false);

  const [curatedSub, setCuratedSub] = useState<string>('all');
  const [curatedList, setCuratedList] = useState<WallpaperItem[]>(
    () => DEFAULT_PRESETS.curatedWallpapers,
  );
  const [curatedLoading, setCuratedLoading] = useState(false);

  const [cloudFavorites, setCloudFavorites] = useState<WallpaperFavorite[]>([]);
  const cloudFavoritesRef = useRef(cloudFavorites);
  cloudFavoritesRef.current = cloudFavorites;
  const favOpSeqByUrlRef = useRef<Map<string, number>>(new Map());
  const [favLoading, setFavLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const bingReqSeqRef = useRef(0);
  const curatedReqSeqRef = useRef(0);
  const favReqSeqRef = useRef(0);
  const bingLoadedRef = useRef(false);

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
    void loadWallpaperGalleryAsync()
      .then((loaded) => {
        if (cancelled) return;
        setGalleryPresets(loaded);
        setCuratedList((prev) => (prev.length > 0 ? prev : loaded.curatedWallpapers));
      })
      .catch(() => {
        // Keep fallback gallery presets on chunk load failure
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Decoupled from `galleryPresets` state so preset hydration never triggers duplicate Bing requests
  const loadBing = useCallback(async () => {
    const seq = ++bingReqSeqRef.current;
    setBingLoading(true);
    try {
      const [res, loadedPresets] = await Promise.all([
        wallpaperApi.getList('bing').catch(() => ({ items: [] as WallpaperItem[] })),
        loadWallpaperGalleryAsync(),
      ]);
      if (seq !== bingReqSeqRef.current) return;
      bingLoadedRef.current = true;
      if (res.items && res.items.length > 0) {
        setBingList(res.items);
      } else {
        setBingList(loadedPresets.curatedWallpapers.slice(0, 6));
      }
    } catch {
      if (seq !== bingReqSeqRef.current) return;
      bingLoadedRef.current = true;
      setBingList(galleryPresetsRef.current.curatedWallpapers.slice(0, 6));
    } finally {
      if (seq === bingReqSeqRef.current) {
        setBingLoading(false);
      }
    }
  }, []);

  const loadCurated = useCallback(async (subCat: string) => {
    const seq = ++curatedReqSeqRef.current;
    setCuratedLoading(true);
    let localFiltered: WallpaperItem[] =
      subCat === 'all'
        ? galleryPresetsRef.current.curatedWallpapers
        : galleryPresetsRef.current.curatedWallpapers.filter((w) => w.category === subCat);

    try {
      const loadedPresets = await loadWallpaperGalleryAsync();
      if (seq !== curatedReqSeqRef.current) return;
      localFiltered =
        subCat === 'all'
          ? loadedPresets.curatedWallpapers
          : loadedPresets.curatedWallpapers.filter((w) => w.category === subCat);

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

  // 1. Independent favorites effect — only runs on modal open or auth status change
  useEffect(() => {
    if (!open) return;
    if (isAuthenticated) {
      void loadFavorites();
    } else {
      setCloudFavorites([]);
    }
  }, [open, isAuthenticated, loadFavorites]);

  // 2. Independent Bing effect — only runs when entering Bing tab for the first time
  useEffect(() => {
    if (!open || activeSection !== 'bing' || bingLoadedRef.current) return;
    void loadBing();
  }, [open, activeSection, loadBing]);

  // 3. Independent Curated effect — only runs when viewing curated tab or switching sub-category
  useEffect(() => {
    if (!open || activeSection !== 'curated') return;
    void loadCurated(curatedSub);
  }, [open, activeSection, curatedSub, loadCurated]);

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
    (url: string) => favoriteWallpapers.includes(url) || cloudFavorites.some((f) => f.url === url),
    [favoriteWallpapers, cloudFavorites],
  );

  const handleApplyWallpaper = useCallback(
    (type: WallpaperType, value: string, thumbnail?: string | null) => {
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
      // Explicitly turn off Bing auto-rotation and mark today skipped when user manually picks a non-Bing wallpaper
      const wasAutoRotateBing = useDesktopStore.getState().settings.wallpaper.autoRotateBing;
      if (type !== 'bing') {
        markBingRotationSkippedForToday();
        setWallpaper({
          type,
          value,
          thumbnail: thumbnail || undefined,
          autoRotateBing: false,
        });
        setNotice({
          type: 'ok',
          text: wasAutoRotateBing
            ? t('wallpaper.autoRotateDisabledNotice')
            : t('wallpaper.appliedNotice'),
        });
      } else {
        setWallpaper({
          type,
          value,
          thumbnail: thumbnail || undefined,
        });
        setNotice({ type: 'ok', text: t('wallpaper.appliedNotice') });
      }
    },
    [setWallpaper],
  );

  const handleToggleFavorite = useCallback(
    async (item: FavoriteWallpaperEntry) => {
      const opSeq = (favOpSeqByUrlRef.current.get(item.url) ?? 0) + 1;
      favOpSeqByUrlRef.current.set(item.url, opSeq);

      const hadLocalFav = useDesktopStore.getState().favoriteWallpapers.includes(item.url);
      const knownMatches = cloudFavoritesRef.current.filter((f) => f.url === item.url);
      const alreadyFav = hadLocalFav || knownMatches.length > 0;

      if (alreadyFav && hadLocalFav) {
        toggleFavoriteWallpaper(item.url);
      } else if (!alreadyFav && !hadLocalFav) {
        toggleFavoriteWallpaper(item.url);
      }

      if (isAuthenticated && !isIdbAssetUrl(item.url)) {
        if (alreadyFav) {
          setCloudFavorites((prev) => prev.filter((f) => f.url !== item.url));
          let failedToRestore: WallpaperFavorite[] = knownMatches;
          try {
            let targets = knownMatches;
            if (targets.length === 0) {
              const remote = await wallpaperApi.getFavorites();
              targets = (remote.items ?? []).filter((f) => f.url === item.url);
              failedToRestore = targets;
            }
            if (targets.length > 0) {
              const results = await Promise.allSettled(
                targets.map((f) => wallpaperApi.removeFavorite(f.id)),
              );
              const failedTargets: WallpaperFavorite[] = [];
              let firstError: unknown = null;
              results.forEach((result, idx) => {
                if (result.status === 'rejected') {
                  failedTargets.push(targets[idx]);
                  if (firstError === null) {
                    firstError = result.reason;
                  }
                }
              });
              if (failedTargets.length > 0) {
                failedToRestore = failedTargets;
                throw firstError ?? new Error('取消云端收藏失败');
              }
            }
          } catch (err) {
            if (favOpSeqByUrlRef.current.get(item.url) === opSeq) {
              if (failedToRestore.length > 0) {
                setCloudFavorites((prev) => {
                  const existingIds = new Set(prev.map((f) => f.id));
                  const toReinsert = failedToRestore.filter((f) => !existingIds.has(f.id));
                  return toReinsert.length > 0 ? [...toReinsert, ...prev] : prev;
                });
              }
              const currentlyLocalFav = useDesktopStore
                .getState()
                .favoriteWallpapers.includes(item.url);
              if (hadLocalFav && !currentlyLocalFav) {
                toggleFavoriteWallpaper(item.url);
              }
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
            if (favOpSeqByUrlRef.current.get(item.url) === opSeq) {
              setCloudFavorites((prev) => [created, ...prev.filter((f) => f.url !== created.url)]);
            }
          } catch (err) {
            if (favOpSeqByUrlRef.current.get(item.url) === opSeq) {
              const currentlyLocalFav = useDesktopStore
                .getState()
                .favoriteWallpapers.includes(item.url);
              if (!hadLocalFav && currentlyLocalFav) {
                toggleFavoriteWallpaper(item.url);
              }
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
    },
    [isAuthenticated, toggleFavoriteWallpaper],
  );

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

  return {
    wallpaper,
    setWallpaper,
    toggleFavoriteWallpaper,
    isAuthenticated,
    galleryPresets,
    bingList,
    bingLoading,
    curatedSub,
    setCuratedSub,
    curatedList,
    curatedLoading,
    favLoading,
    notice,
    setNotice,
    loadBing,
    isFavorited,
    handleApplyWallpaper,
    handleToggleFavorite,
    mergedFavorites,
    localIdbWallpapers,
  };
}
