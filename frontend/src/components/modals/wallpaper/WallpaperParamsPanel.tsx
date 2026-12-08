import type React from 'react';
import { ExternalLink } from 'lucide-react';
import { MacSlider } from '@/components/modals/ModalShell';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import type { WallpaperSettings } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { escapeCssUrl } from '@/utils/urlSafety';

export interface WallpaperParamsPanelProps {
  wallpaper: WallpaperSettings;
  onSetWallpaper: (patch: Partial<WallpaperSettings>) => void;
  onOpenFullSettings: () => void;
}

export const WallpaperParamsPanel: React.FC<WallpaperParamsPanelProps> = ({
  wallpaper,
  onSetWallpaper,
  onOpenFullSettings,
}) => {
  const resolvedParamWallpaperUrl = useIdbAssetUrl(
    resolveAssetUrl(wallpaper.thumbnail || wallpaper.value),
    true,
  );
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
            onChange={(val) => onSetWallpaper({ maskOpacity: val })}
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
            onChange={(val) => onSetWallpaper({ blur: val })}
          />
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={onOpenFullSettings}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          前往完整主题与壁纸设置
        </button>
      </div>
    </div>
  );
};
