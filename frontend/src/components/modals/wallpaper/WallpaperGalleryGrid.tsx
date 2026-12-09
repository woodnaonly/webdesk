import type React from 'react';
import { useId } from 'react';
import { Check, Download, Heart, Loader2, RefreshCw } from 'lucide-react';
import { MacSwitch } from '@/components/modals/ModalShell';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import type { WallpaperItem, WallpaperType } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';

export const CURATED_SUBCATS = [
  { id: 'all', label: '全部精选' },
  { id: 'curated', label: '编辑推荐' },
  { id: 'scenery', label: '自然风景' },
  { id: 'minimal', label: '极简抽象' },
  { id: 'cyber', label: '赛博星空' },
  { id: 'nature', label: '森林雪原' },
] as const;

export interface FavoriteWallpaperEntry {
  id?: string;
  type: WallpaperType;
  url: string;
  thumbnail?: string | null;
  title: string;
}

export interface WallpaperThumbImgProps {
  rawSrc?: string | null;
  alt: string;
  className?: string;
  preferSmall?: boolean;
}

export const WallpaperThumbImg: React.FC<WallpaperThumbImgProps> = ({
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

interface WallpaperImageGridProps {
  items: readonly WallpaperItem[];
  sourceType: WallpaperType;
  currentWallpaperValue: string;
  isFavorited: (url: string) => boolean;
  onApply: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onToggleFavorite: (item: FavoriteWallpaperEntry) => void;
}

export const WallpaperImageGrid: React.FC<WallpaperImageGridProps> = ({
  items,
  sourceType,
  currentWallpaperValue,
  isFavorited,
  onApply,
  onToggleFavorite,
}) => (
  <div className="grid grid-cols-2 md:grid-cols-3 gap-3.5">
    {items.map((item) => {
      const active = currentWallpaperValue === item.url;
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
          role="button"
          tabIndex={0}
          onClick={() => onApply(sourceType, item.url, item.thumbnail)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onApply(sourceType, item.url, item.thumbnail);
            }
          }}
          className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg ${
            active ? 'border-[var(--p-c)] ring-2 ring-[var(--p-c)]/35' : 'border-transparent'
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
                onToggleFavorite({
                  id: item.id,
                  type: sourceType,
                  url: item.url,
                  thumbnail: item.thumbnail,
                  title: item.title,
                });
              }}
              className={`w-7 h-7 rounded-full backdrop-blur-md flex items-center justify-center transition-colors cursor-pointer ${
                fav ? 'bg-rose-500 text-white' : 'bg-black/45 text-white hover:bg-rose-500/90'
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
            <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[var(--p-c)] text-white text-[10px] font-medium flex items-center gap-1 shadow">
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

export interface BingGalleryPanelProps {
  bingList: readonly WallpaperItem[];
  bingLoading: boolean;
  autoRotateBing: boolean;
  currentWallpaperValue: string;
  isFavorited: (url: string) => boolean;
  onToggleAutoRotate: (val: boolean) => void;
  onRefreshBing: () => void;
  onApply: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onToggleFavorite: (item: FavoriteWallpaperEntry) => void;
}

export const BingGalleryPanel: React.FC<BingGalleryPanelProps> = ({
  bingList,
  bingLoading,
  autoRotateBing,
  currentWallpaperValue,
  isFavorited,
  onToggleAutoRotate,
  onRefreshBing,
  onApply,
  onToggleFavorite,
}) => {
  const autoRotateSwitchId = useId();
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
          <label
            htmlFor={autoRotateSwitchId}
            className="flex items-center gap-2 text-xs text-[var(--mac-text-primary)] cursor-pointer select-none"
          >
            <span>每日自动更新</span>
            <MacSwitch
              id={autoRotateSwitchId}
              checked={autoRotateBing}
              onChange={onToggleAutoRotate}
              ariaLabel="每日自动更新必应壁纸"
            />
          </label>
          <button
            type="button"
            onClick={onRefreshBing}
            disabled={bingLoading}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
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
        <WallpaperImageGrid
          items={bingList}
          sourceType="bing"
          currentWallpaperValue={currentWallpaperValue}
          isFavorited={isFavorited}
          onApply={onApply}
          onToggleFavorite={onToggleFavorite}
        />
      )}
    </div>
  );
};

export interface CuratedGalleryPanelProps {
  curatedSub: string;
  curatedList: readonly WallpaperItem[];
  curatedLoading: boolean;
  currentWallpaperValue: string;
  isFavorited: (url: string) => boolean;
  onSelectSubCategory: (subCat: string) => void;
  onApply: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onToggleFavorite: (item: FavoriteWallpaperEntry) => void;
}

export const CuratedGalleryPanel: React.FC<CuratedGalleryPanelProps> = ({
  curatedSub,
  curatedList,
  curatedLoading,
  currentWallpaperValue,
  isFavorited,
  onSelectSubCategory,
  onApply,
  onToggleFavorite,
}) => (
  <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      {CURATED_SUBCATS.map((cat) => {
        const active = curatedSub === cat.id;
        return (
          <button
            key={cat.id}
            type="button"
            onClick={() => onSelectSubCategory(cat.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer border ${
              active
                ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                : 'bg-white/65 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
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
      <WallpaperImageGrid
        items={curatedList}
        sourceType="image"
        currentWallpaperValue={currentWallpaperValue}
        isFavorited={isFavorited}
        onApply={onApply}
        onToggleFavorite={onToggleFavorite}
      />
    )}
  </div>
);

export interface FavoritesGalleryPanelProps {
  favLoading: boolean;
  favorites: readonly FavoriteWallpaperEntry[];
  currentWallpaperValue: string;
  rotateFavorites?: boolean;
  onToggleRotateFavorites?: (val: boolean) => void;
  onApply: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onRemoveFavorite: (item: FavoriteWallpaperEntry) => void;
}

export const FavoritesGalleryPanel: React.FC<FavoritesGalleryPanelProps> = ({
  favLoading,
  favorites,
  currentWallpaperValue,
  rotateFavorites = false,
  onToggleRotateFavorites,
  onApply,
  onRemoveFavorite,
}) => {
  const rotateSwitchId = useId();
  return (
    <div className="space-y-4">
      {onToggleRotateFavorites && (
        <div className="bg-mac px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              收藏壁纸轮播
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">
              每次打开新标签页自动按序轮播您收藏的壁纸（需收藏至少 2 张）
            </div>
          </div>
          <label
            htmlFor={rotateSwitchId}
            className="flex items-center gap-2 text-xs text-[var(--mac-text-primary)] cursor-pointer select-none"
          >
            <span>开启轮播</span>
            <MacSwitch
              id={rotateSwitchId}
              checked={rotateFavorites}
              onChange={onToggleRotateFavorites}
              ariaLabel="每次新标签页轮播收藏壁纸"
            />
          </label>
        </div>
      )}
      {favLoading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          正在同步云端收藏...
        </div>
      ) : favorites.length === 0 ? (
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
          {favorites.map((fav) => {
            const active = currentWallpaperValue === fav.url;
            const isColor = fav.type === 'solid' || fav.type === 'gradient';
            const isLocal = isIdbAssetUrl(fav.url);
            return (
              <div
                key={fav.url}
                role="button"
                tabIndex={0}
                onClick={() => onApply(fav.type, fav.url, fav.thumbnail)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onApply(fav.type, fav.url, fav.thumbnail);
                  }
                }}
                className={`group relative aspect-[16/10] rounded-xl overflow-hidden cursor-pointer border-2 transition-all hover:-translate-y-0.5 hover:shadow-md ${
                  active ? 'border-[var(--p-c)] ring-2 ring-[var(--p-c)]/35' : 'border-transparent'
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
                    onRemoveFavorite(fav);
                  }}
                  className="absolute top-2 right-2 w-7 h-7 rounded-full bg-rose-500 text-white flex items-center justify-center shadow cursor-pointer"
                >
                  <Heart className="w-3.5 h-3.5 fill-current" />
                </button>
                {active && (
                  <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[var(--p-c)] text-white text-[10px] font-medium">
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
};
