import type React from 'react';
import { Image as ImageIcon, Monitor, Moon, Sun, Sunrise } from 'lucide-react';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { ThemeMode } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { escapeCssUrl } from '@/utils/urlSafety';
import { MacSwitch } from '../ModalShell';
import { CardGroup, Row, SliderRow } from './SettingsShared';

const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'auto', label: '跟随系统', icon: Monitor },
  { id: 'sunset', label: '日出日落', icon: Sunrise },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
];

export const WallpaperSettingsPanel: React.FC = () => {
  const wp = useDesktopStore((s) => s.settings.wallpaper);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const openModal = useModalStore((s) => s.openModal);

  const resolvedWpThumb = useIdbAssetUrl(resolveAssetUrl(wp.thumbnail || wp.value), true);
  const safeWpThumbCss = escapeCssUrl(resolvedWpThumb);
  const previewBg: React.CSSProperties =
    wp.type === 'solid' || wp.type === 'gradient'
      ? { background: wp.value }
      : {
          backgroundImage: safeWpThumbCss ? `url("${safeWpThumbCss}")` : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        };

  return (
    <div className="space-y-4">
      <CardGroup title="当前壁纸">
        <div className="p-4 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div
            className="relative w-full sm:w-40 h-24 rounded-xl overflow-hidden shrink-0 border border-black/15 shadow-sm bg-slate-800"
            style={previewBg}
          >
            <div
              className="absolute inset-0"
              style={{
                backgroundColor: `rgba(0, 0, 0, ${wp.maskOpacity})`,
                backdropFilter: `blur(${Math.min(wp.blur, 12)}px)`,
              }}
            />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
              {wp.type === 'bing'
                ? '必应每日 4K 壁纸'
                : wp.type === 'solid'
                  ? '纯色壁纸'
                  : wp.type === 'gradient'
                    ? '渐变壁纸'
                    : '精选 / 本地自定义图片壁纸'}
            </div>
            <div className="text-xs text-[var(--mac-text-secondary)] truncate">{wp.value}</div>
            <button
              type="button"
              onClick={() => openModal('wallpaper')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer shadow-sm"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              更换壁纸
            </button>
          </div>
        </div>
      </CardGroup>

      <CardGroup title="界面主题模式（支持日出日落自动昼夜）">
        <div className="p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {THEME_OPTIONS.map((t) => {
            const Icon = t.icon;
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => updateSettings({ layout: { theme: t.id } })}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                    : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
        {theme === 'sunset' && (
          <div className="px-4 py-2.5 text-[11px] text-[var(--mac-text-secondary)]">
            落日暖琥珀模式已开启：白天呈现温润暖调琥珀外观，日落后自动切换深色琥珀暮光护眼主题。
          </div>
        )}
      </CardGroup>

      <CardGroup title="遮罩与景深">
        <SliderRow
          label="壁纸遮罩暗度"
          desc="适当压暗浅色壁纸，提升桌面图标与白色文字的清晰度"
          value={wp.maskOpacity}
          min={0}
          max={0.8}
          step={0.02}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(val) => updateSettings({ wallpaper: { maskOpacity: val } })}
        />
        <SliderRow
          label="背景模糊程度"
          desc="模糊度 >= 15px 时自动切换低分辨率轻量纹理，大幅降低 GPU 功耗"
          value={wp.blur}
          min={0}
          max={50}
          step={1}
          unit="px"
          onChange={(val) => updateSettings({ wallpaper: { blur: val } })}
        />
        <Row label="每日自动更新必应壁纸" desc="每天首次访问时自动拉取当日最新必应高清壁纸">
          <MacSwitch
            checked={wp.autoRotateBing}
            onChange={(val) => updateSettings({ wallpaper: { autoRotateBing: val } })}
          />
        </Row>
      </CardGroup>
    </div>
  );
};
