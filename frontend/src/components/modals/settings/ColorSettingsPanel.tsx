import type React from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import { FOLDER_BG_SWATCHES, GLOBAL_TEXT_COLOR_SWATCHES } from '@/data/constants';
import { useDesktopStore } from '@/store/useDesktopStore';
import {
  isDarkCssColor,
  normalizeTextScalePercent,
  resolveFolderBackgroundStyle,
} from '@/utils/themeTokens';
import { MacColorPicker } from '../ModalShell';
import { CardGroup, SliderRow } from './SettingsShared';

const TEXT_SCALE_PRESETS = [
  { label: '紧凑', value: 90 },
  { label: '标准', value: 100 },
  { label: '偏大', value: 115 },
  { label: '大号', value: 130 },
] as const;

export const ColorSettingsPanel: React.FC = () => {
  const color = useDesktopStore((s) => s.settings.color);
  const icon = useDesktopStore((s) => s.settings.icon);
  const clock = useDesktopStore((s) => s.settings.clock);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const textScalePercent = normalizeTextScalePercent(color?.textScale);
  const textScaleFactor = textScalePercent / 100;
  const folderBgColor = color?.folderBgColor ?? '';
  const folderBgOpacity =
    color?.folderBgOpacity !== undefined
      ? color.folderBgOpacity
      : folderBgColor.toLowerCase() === 'transparent'
        ? 0
        : folderBgColor
          ? 0.55
          : 0.35;
  const folderBaseSize = color?.folderTextSize ?? 12;
  const effectiveFolderTextColor = color?.folderTextColor || color?.textColor || '#ffffff';
  const darkFolderText = isDarkCssColor(effectiveFolderTextColor);
  const previewFolderLabelSize = Math.max(
    10,
    Math.min(20, Math.round(folderBaseSize * textScaleFactor)),
  );
  const previewFolderHintSize = Math.max(
    9,
    Math.min(16, Math.round((folderBaseSize - 1) * textScaleFactor)),
  );
  const resolvedFolderBg = resolveFolderBackgroundStyle(
    color?.folderBgColor,
    color?.folderBgOpacity,
  );
  const previewFolderBackground =
    resolvedFolderBg.customFolderBg ??
    (resolvedFolderBg.customFolderBgOpacity !== null
      ? `rgba(var(--glass-folder-bg-rgb), ${resolvedFolderBg.customFolderBgOpacity})`
      : 'var(--glass-folder-bg)');

  const hasCustomFolderBg =
    color?.folderBgColor !== undefined || color?.folderBgOpacity !== undefined;
  const hasCustomGlobalText =
    color?.textColor !== undefined ||
    textScalePercent !== 100 ||
    icon.nameColor.toLowerCase() !== '#ffffff' ||
    clock.color.toLowerCase() !== '#ffffff';

  const handleSelectFolderBgColor = (nextColor: string) => {
    const isTransparent = nextColor.toLowerCase() === 'transparent';
    updateSettings({
      color: {
        folderBgColor: nextColor,
        ...(isTransparent
          ? { folderBgOpacity: 0 }
          : color?.folderBgOpacity === undefined || color.folderBgOpacity === 0
            ? { folderBgOpacity: 0.55 }
            : {}),
      },
    });
  };

  const handleResetFolderBg = () => {
    updateSettings({
      color: {
        folderBgColor: undefined,
        folderBgOpacity: undefined,
      },
    });
  };

  const handleSelectGlobalTextColor = (nextColor: string) => {
    updateSettings({
      color: {
        textColor: nextColor,
        folderTextColor: undefined,
      },
      icon: { nameColor: nextColor },
      clock: { color: nextColor },
    });
  };

  const handleResetGlobalText = () => {
    updateSettings({
      color: {
        textColor: undefined,
        textScale: undefined,
        folderTextColor: undefined,
      },
      icon: { nameColor: '#ffffff' },
      clock: { color: '#ffffff' },
    });
  };

  const handleResetAllColors = () => {
    updateSettings({
      color: {
        folderBgColor: undefined,
        folderBgOpacity: undefined,
        textColor: undefined,
        textScale: undefined,
        folderTextColor: undefined,
        folderTextSize: undefined,
        searchTextColor: undefined,
        uiTextColor: undefined,
      },
      icon: {
        nameColor: '#ffffff',
        nameFontSize: 12,
      },
      clock: {
        color: '#ffffff',
        fontSize: 62,
      },
    });
  };

  return (
    <div className="space-y-4">
      {/* 1. Folder Background Settings */}
      <CardGroup
        title="文件夹背景"
        action={
          hasCustomFolderBg ? (
            <button
              type="button"
              onClick={handleResetFolderBg}
              className="text-[11px] font-medium text-[var(--p-c)] hover:underline cursor-pointer"
            >
              跟随主题
            </button>
          ) : undefined
        }
      >
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              文件夹背景颜色
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
              同步应用于展开的文件夹弹窗与桌面文件夹图标背景，支持半透明与自定义取色
            </div>
          </div>
          <MacColorPicker
            value={folderBgColor}
            swatches={FOLDER_BG_SWATCHES}
            ariaLabel="文件夹背景颜色"
            onChange={handleSelectFolderBgColor}
          />
        </div>

        <SliderRow
          label="文件夹背景不透明度"
          desc={
            folderBgColor.toLowerCase() === 'transparent'
              ? '当前为完全透明，拖动滑块可恢复背景色不透明度'
              : '调节文件夹毛玻璃背景的深浅浓度，提高文字对比度'
          }
          value={folderBgOpacity}
          min={0}
          max={1}
          step={0.05}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(val) =>
            updateSettings({
              color: {
                folderBgOpacity: val,
                ...(folderBgColor.toLowerCase() === 'transparent' && val > 0
                  ? { folderBgColor: undefined }
                  : {}),
              },
            })
          }
        />

        {/* Live Folder Modal & Tile Preview */}
        <div className="p-4">
          <div className="text-[11px] text-[var(--mac-text-secondary)] mb-2">
            实时文件夹效果预览
          </div>
          <div className="rounded-xl bg-gradient-to-br from-sky-600/85 via-indigo-600/80 to-slate-800/90 p-3.5 flex flex-col sm:flex-row items-center gap-3.5">
            <div
              data-testid="color-settings-folder-preview"
              className="flex min-h-[138px] w-full flex-1 flex-col rounded-2xl border px-4 pt-3 pb-2.5 backdrop-blur-md shadow-lg transition-all"
              style={{
                background: previewFolderBackground,
                color: effectiveFolderTextColor,
                borderColor: `color-mix(in srgb, ${effectiveFolderTextColor} 24%, transparent)`,
              }}
            >
              <div className="flex items-center justify-end gap-1.5 mb-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    darkFolderText ? 'bg-black/8' : 'bg-black/20'
                  }`}
                >
                  全部打开 (2)
                </span>
              </div>

              <div className="flex-1 flex items-start gap-4">
                {[
                  { label: 'GitHub', bg: '#111827', text: 'GH' },
                  { label: 'Temp Mail', bg: '#ef4444', text: 'Te' },
                ].map((sample) => (
                  <div key={sample.label} className="flex flex-col items-center">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center text-[11px] font-bold text-white shadow-sm"
                      style={{ backgroundColor: sample.bg }}
                    >
                      {sample.text}
                    </div>
                    <span
                      className="mt-1 truncate max-w-[66px] leading-tight"
                      style={{
                        fontSize: `${previewFolderLabelSize}px`,
                        textShadow: darkFolderText
                          ? '0 1px 2px rgba(255,255,255,0.45)'
                          : '0 1px 3px rgba(0,0,0,0.48)',
                      }}
                    >
                      {sample.label}
                    </span>
                  </div>
                ))}
                <div className="flex flex-col items-center">
                  <div
                    className="w-9 h-9 rounded-xl border border-dashed flex items-center justify-center"
                    style={{
                      borderColor: `color-mix(in srgb, ${effectiveFolderTextColor} 45%, transparent)`,
                      backgroundColor: `color-mix(in srgb, ${effectiveFolderTextColor} 12%, transparent)`,
                    }}
                  >
                    <Plus className="w-4 h-4" />
                  </div>
                  <span
                    className="mt-1 leading-tight"
                    style={{ fontSize: `${previewFolderLabelSize}px` }}
                  >
                    添加
                  </span>
                </div>
              </div>

              <div
                className="mt-auto pt-3 text-center truncate"
                style={{
                  fontSize: `${previewFolderHintSize}px`,
                  color: `color-mix(in srgb, ${effectiveFolderTextColor} 72%, transparent)`,
                }}
              >
                提示：支持夹内拖拽排序、将图标拖出面板落回桌面
              </div>
            </div>
          </div>
        </div>
      </CardGroup>

      {/* 2. Unified Global Text Color & Size */}
      <CardGroup
        title="所有文字颜色与大小（全局统一）"
        action={
          hasCustomGlobalText ? (
            <button
              type="button"
              onClick={handleResetGlobalText}
              className="text-[11px] font-medium text-[var(--p-c)] hover:underline cursor-pointer"
            >
              恢复默认
            </button>
          ) : undefined
        }
      >
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              全局文字颜色
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
              一键统一桌面图标、文件夹、时钟、小组件、Dock 与顶栏文字颜色
            </div>
          </div>
          <MacColorPicker
            value={color?.textColor ?? ''}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="全局文字颜色"
            onChange={handleSelectGlobalTextColor}
          />
        </div>

        <div className="px-4 py-3 space-y-2.5">
          <div>
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              全局文字大小比例
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              等比缩放桌面、文件夹、时钟、小组件、搜索栏及弹窗界面内的所有文字
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {TEXT_SCALE_PRESETS.map((preset) => {
              const active = textScalePercent === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() =>
                    updateSettings({
                      color: {
                        textScale: preset.value === 100 ? undefined : preset.value,
                      },
                    })
                  }
                  className={`px-3 py-1 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                      : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                  }`}
                >
                  {preset.label} ({preset.value}%)
                </button>
              );
            })}
          </div>
        </div>

        <SliderRow
          label="精细调节全局字号"
          value={textScalePercent}
          min={75}
          max={150}
          step={5}
          unit="%"
          onChange={(val) =>
            updateSettings({
              color: { textScale: val === 100 ? undefined : val },
            })
          }
        />
      </CardGroup>

      {/* 3. Per-Area Text Color & Font Size Fine-Tuning */}
      <CardGroup title="各区域文字颜色与字号微调">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                文件夹文字颜色
              </span>
              {color?.folderTextColor && (
                <button
                  type="button"
                  onClick={() => updateSettings({ color: { folderTextColor: undefined } })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  跟随全局
                </button>
              )}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              控制文件夹标题、夹内图标名称、操作按钮及底部提示文字颜色
            </div>
          </div>
          <MacColorPicker
            value={effectiveFolderTextColor}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="文件夹文字颜色"
            onChange={(nextColor) => updateSettings({ color: { folderTextColor: nextColor } })}
          />
        </div>

        <SliderRow
          label="文件夹文字大小"
          desc="调节文件夹内图标名称、标题与底部提示字号（与全局缩放叠加生效）"
          value={folderBaseSize}
          min={10}
          max={24}
          unit="px"
          onChange={(val) =>
            updateSettings({
              color: { folderTextSize: val === 12 ? undefined : val },
            })
          }
        />

        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              桌面图标文字颜色
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              控制桌面 1×1 图标与桌面文件夹下方名称颜色
            </div>
          </div>
          <MacColorPicker
            value={icon.nameColor}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="桌面图标文字颜色"
            onChange={(nextColor) => updateSettings({ icon: { nameColor: nextColor } })}
          />
        </div>

        <SliderRow
          label="桌面图标文字大小"
          value={icon.nameFontSize}
          min={10}
          max={22}
          unit="px"
          onChange={(val) => updateSettings({ icon: { nameFontSize: val } })}
        />

        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              时钟与日期文字颜色
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              控制桌面主时钟、日期、农历与问候语文字颜色
            </div>
          </div>
          <MacColorPicker
            value={clock.color}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="时钟与日期文字颜色"
            onChange={(nextColor) => updateSettings({ clock: { color: nextColor } })}
          />
        </div>

        <SliderRow
          label="时钟主字号"
          value={clock.fontSize}
          min={36}
          max={96}
          unit="px"
          onChange={(val) => updateSettings({ clock: { fontSize: val } })}
        />
      </CardGroup>

      {/* 4. Search Bar & UI Modal Text Color */}
      <CardGroup title="搜索栏与界面文字颜色">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                搜索栏文字颜色
              </span>
              {color?.searchTextColor && (
                <button
                  type="button"
                  onClick={() => updateSettings({ color: { searchTextColor: undefined } })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  跟随主题
                </button>
              )}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              自定义主搜索框及下拉联想、历史记录的文字颜色，留空自动适配主题
            </div>
          </div>
          <MacColorPicker
            value={color?.searchTextColor ?? ''}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="搜索栏文字颜色"
            onChange={(nextColor) => updateSettings({ color: { searchTextColor: nextColor } })}
          />
        </div>

        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                设置与弹窗文字颜色
              </span>
              {color?.uiTextColor && (
                <button
                  type="button"
                  onClick={() => updateSettings({ color: { uiTextColor: undefined } })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  跟随主题
                </button>
              )}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              自定义设置窗口与各类弹窗面板的界面文字颜色，留空自动适配浅色/深色主题
            </div>
          </div>
          <MacColorPicker
            value={color?.uiTextColor ?? ''}
            swatches={GLOBAL_TEXT_COLOR_SWATCHES}
            ariaLabel="设置与弹窗文字颜色"
            onChange={(nextColor) => updateSettings({ color: { uiTextColor: nextColor } })}
          />
        </div>
      </CardGroup>

      {/* 5. Always-visible high-contrast Reset Action */}
      <div className="bg-mac px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
            恢复默认颜色与字号
          </div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
            一键清空所有自定义文件夹背景、文字颜色与字号缩放，恢复主题默认外观
          </div>
        </div>
        <button
          type="button"
          onClick={handleResetAllColors}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-all cursor-pointer shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>恢复全部默认</span>
        </button>
      </div>
    </div>
  );
};
