import React from 'react';
import {
  Globe,
  Heart,
  Image as ImageIcon,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react';
import { type I18nKey, useI18n } from '@/i18n';
import { useModalStore } from '@/store/useModalStore';
import { MacCloseButton, ModalShell } from './ModalShell';
import { CustomUploadPanel } from './wallpaper/CustomUploadPanel';
import { SolidGradientPanel } from './wallpaper/SolidGradientPanel';
import { useWallpaperModalData, type WallpaperSectionId } from './wallpaper/useWallpaperModalData';
import {
  BingGalleryPanel,
  CuratedGalleryPanel,
  FavoritesGalleryPanel,
} from './wallpaper/WallpaperGalleryGrid';
import { WallpaperParamsPanel } from './wallpaper/WallpaperParamsPanel';

const SIDEBAR_ITEMS: Array<{
  id: WallpaperSectionId;
  i18nKey: I18nKey;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
}> = [
  {
    id: 'bing',
    i18nKey: 'wallpaper.tab.bing',
    icon: Globe,
    badgeBg: 'bg-sky-500',
  },
  {
    id: 'curated',
    i18nKey: 'wallpaper.tab.curated',
    icon: Sparkles,
    badgeBg: 'bg-violet-500',
  },
  {
    id: 'solid',
    i18nKey: 'wallpaper.tab.solid',
    icon: Palette,
    badgeBg: 'bg-emerald-500',
  },
  {
    id: 'custom',
    i18nKey: 'wallpaper.tab.custom',
    icon: Upload,
    badgeBg: 'bg-amber-500',
  },
  {
    id: 'favorites',
    i18nKey: 'wallpaper.tab.favorites',
    icon: Heart,
    badgeBg: 'bg-rose-500',
  },
  {
    id: 'params',
    i18nKey: 'wallpaper.tab.params',
    icon: SlidersHorizontal,
    badgeBg: 'bg-slate-500',
  },
];

export interface WallpaperModalProps {
  open: boolean;
  onClose: () => void;
}

export const WallpaperModal: React.FC<WallpaperModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const wallpaperTab = useModalStore((s) => s.wallpaperTab);
  const setWallpaperTab = useModalStore((s) => s.setWallpaperTab);
  const openModal = useModalStore((s) => s.openModal);

  const activeSection: WallpaperSectionId = SIDEBAR_ITEMS.some((i) => i.id === wallpaperTab)
    ? (wallpaperTab as WallpaperSectionId)
    : 'bing';

  const {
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
  } = useWallpaperModalData(open, activeSection);

  const resolveItemLabel = (item: (typeof SIDEBAR_ITEMS)[number]) => t(item.i18nKey);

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
            rotateFavorites={Boolean(wallpaper.rotateFavorites)}
            onToggleRotateFavorites={(val) =>
              setWallpaper({
                rotateFavorites: val,
                ...(val ? { autoRotateBing: false } : {}),
              })
            }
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
      ariaLabel={t('wallpaper.title')}
      className="w-[1124px] max-w-[95vw] h-[657px] max-h-[88vh] flex flex-col sm:flex-row"
    >
      {/* Responsive Navigation: Horizontal Scrollable Capsule Bar (< 640px) / Left Sidebar (>= 640px) */}
      <aside className="w-full sm:w-[200px] shrink-0 mac-sidebar border-b sm:border-b-0 sm:border-r border-[var(--mac-divider)] flex flex-col">
        <div className="h-11 sm:h-12 px-3.5 sm:px-4 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ImageIcon className="w-4 h-4 text-[var(--p-c)] shrink-0" />
            <span className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
              {t('wallpaper.title')}
            </span>
          </div>
          <div className="sm:hidden shrink-0">
            <MacCloseButton onClick={onClose} />
          </div>
        </div>

        <nav
          aria-label={t('wallpaper.navAria')}
          className="flex sm:flex-col sm:flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar px-2.5 py-2 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-0.5"
        >
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <React.Fragment key={item.id}>
                {item.id === 'params' && (
                  <div
                    aria-hidden="true"
                    className="hidden sm:block sm:mt-auto sm:pt-2 sm:border-t sm:border-[var(--mac-divider)]"
                  />
                )}
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    setNotice(null);
                    setWallpaperTab(item.id);
                  }}
                  className={`shrink-0 sm:w-full flex items-center gap-1.5 sm:gap-2.5 px-3 py-1.5 sm:px-2.5 sm:py-2 rounded-full sm:rounded-lg text-xs sm:text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)] text-white shadow-sm'
                      : 'bg-black/5 dark:bg-white/8 sm:bg-transparent sm:dark:bg-transparent text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                  }`}
                >
                  <span
                    className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full sm:rounded-md flex items-center justify-center shrink-0 ${
                      active ? 'bg-white/20 text-white' : `${item.badgeBg} text-white`
                    }`}
                  >
                    <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  </span>
                  <span className="whitespace-nowrap sm:truncate sm:flex-1 sm:text-left">
                    {resolveItemLabel(item)}
                  </span>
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
              </React.Fragment>
            );
          })}
        </nav>
      </aside>

      {/* Right Content */}
      <div className="flex-1 min-w-0 min-h-0 mac-window-content flex flex-col">
        <header className="h-11 sm:h-12 shrink-0 px-4 sm:px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
              {resolveItemLabel(currentItem)}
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
          <div className="hidden sm:block shrink-0">
            <MacCloseButton onClick={onClose} />
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-4 sm:p-5">
          {renderMainContent()}
        </div>
      </div>
    </ModalShell>
  );
};
