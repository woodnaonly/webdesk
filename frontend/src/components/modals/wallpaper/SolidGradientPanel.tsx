import type React from 'react';
import { useState } from 'react';
import { Check, Heart } from 'lucide-react';
import type { WallpaperItem, WallpaperType } from '@/types';
import type { FavoriteWallpaperEntry } from './WallpaperGalleryGrid';

export interface SolidGradientPanelProps {
  solidWallpapers: readonly WallpaperItem[];
  currentWallpaperValue: string;
  isFavorited: (url: string) => boolean;
  onApply: (type: WallpaperType, value: string, thumbnail?: string | null) => void;
  onToggleFavorite: (item: FavoriteWallpaperEntry) => void;
}

export const SolidGradientPanel: React.FC<SolidGradientPanelProps> = ({
  solidWallpapers,
  currentWallpaperValue,
  isFavorited,
  onApply,
  onToggleFavorite,
}) => {
  const [customSolidColor, setCustomSolidColor] = useState('#1e293b');
  const [gradStart, setGradStart] = useState('#1d2671');
  const [gradEnd, setGradEnd] = useState('#c33764');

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
              onClick={() => onApply('solid', customSolidColor, customSolidColor)}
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
                onApply('gradient', css, css);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer"
            >
              应用渐变
            </button>
          </div>
        </div>
      </div>

      {/* Preset Solid / Gradient Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {solidWallpapers.map((item) => {
          const active = currentWallpaperValue === item.url;
          const fav = isFavorited(item.url);
          return (
            <div
              key={item.id}
              onClick={() =>
                onApply(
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
                  onToggleFavorite({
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
};
