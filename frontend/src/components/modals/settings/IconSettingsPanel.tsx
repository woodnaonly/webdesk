import type React from 'react';
import { TEXT_COLOR_SWATCHES } from '@/data/constants';
import { useDesktopStore } from '@/store/useDesktopStore';
import { MacColorPicker, MacSwitch } from '../ModalShell';
import { CardGroup, Row, SliderRow } from './SettingsShared';

const SHAPE_PRESETS = [
  { label: '方形', radius: 10 },
  { label: '标准', radius: 16 },
  { label: '圆形', radius: 36 },
] as const;

export const IconSettingsPanel: React.FC = () => {
  const icon = useDesktopStore((s) => s.settings.icon);
  const showAdvanced = useDesktopStore((s) => Boolean(s.settings.layout.showAdvancedSettings));
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  return (
    <div className="space-y-4">
      <CardGroup title="图标形状与尺寸">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
            快捷圆角形状
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {SHAPE_PRESETS.map((p) => {
              const active =
                p.radius === 36
                  ? icon.borderRadius >= 30
                  : Math.abs(icon.borderRadius - p.radius) <= 2;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => updateSettings({ icon: { borderRadius: p.radius } })}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)] text-white border-[var(--p-c)]'
                      : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                  }`}
                >
                  <span
                    className={`inline-block w-3.5 h-3.5 border-2 ${
                      active ? 'border-white' : 'border-current'
                    }`}
                    style={{
                      borderRadius: p.radius >= 30 ? '9999px' : `${Math.round(p.radius / 3)}px`,
                    }}
                  />
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>
        <SliderRow
          label="图标大小"
          value={icon.size}
          min={48}
          max={96}
          unit="px"
          onChange={(val) => updateSettings({ icon: { size: val } })}
        />
        <SliderRow
          label="图标圆角"
          value={icon.borderRadius}
          min={4}
          max={40}
          unit="px"
          onChange={(val) => updateSettings({ icon: { borderRadius: val } })}
        />
        <SliderRow
          label="图标不透明度"
          value={icon.opacity}
          min={0.2}
          max={1}
          step={0.05}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(val) => updateSettings({ icon: { opacity: val } })}
        />
      </CardGroup>

      <CardGroup title="网格间距与宽度">
        <SliderRow
          label="列间距（水平）"
          value={icon.gapX}
          min={12}
          max={48}
          unit="px"
          onChange={(val) => updateSettings({ icon: { gapX: val } })}
        />
        <SliderRow
          label="行间距（垂直）"
          value={icon.gapY}
          min={12}
          max={48}
          unit="px"
          onChange={(val) => updateSettings({ icon: { gapY: val } })}
        />
        {showAdvanced && (
          <SliderRow
            label="图标区最大宽度"
            value={icon.maxWidth}
            min={960}
            max={1600}
            step={10}
            unit="px"
            onChange={(val) => updateSettings({ icon: { maxWidth: val } })}
          />
        )}
      </CardGroup>

      <CardGroup title="图标名称">
        <Row label="显示图标名称" desc="在桌面 1×1 图标与文件夹下方显示名称，关闭时悬停显示气泡">
          <MacSwitch
            checked={icon.showName}
            onChange={(val) => updateSettings({ icon: { showName: val } })}
            ariaLabel="显示图标名称"
          />
        </Row>
        {icon.showName && (
          <>
            <SliderRow
              label="名称字号"
              value={icon.nameFontSize}
              min={11}
              max={16}
              unit="px"
              onChange={(val) => updateSettings({ icon: { nameFontSize: val } })}
            />
            <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                名称颜色
              </span>
              <MacColorPicker
                value={icon.nameColor}
                swatches={TEXT_COLOR_SWATCHES}
                onChange={(color) => updateSettings({ icon: { nameColor: color } })}
              />
            </div>
          </>
        )}
      </CardGroup>
    </div>
  );
};
