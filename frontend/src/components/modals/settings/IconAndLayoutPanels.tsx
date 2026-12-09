import type React from 'react';
import { useEffect, useId, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Cpu,
  LifeBuoy,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Type,
} from 'lucide-react';
import { TEXT_COLOR_SWATCHES } from '@/data/defaultPresets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { PotatoModePref } from '@/types';
import { MAX_CUSTOM_CSS_LENGTH, sanitizeCustomCss } from '@/utils/cssSafety';
import {
  detectAvailableLocalFonts,
  validateCustomFontUrl,
  type DetectedFontOption,
} from '@/utils/fontLoader';
import { detectSoftwareRenderer } from '@/utils/potatoMode';
import { MacColorPicker, MacSwitch } from '../ModalShell';
import { CardGroup, Row, SliderRow } from './SettingsShared';

const POTATO_OPTIONS: ReadonlyArray<{ id: PotatoModePref; label: string; desc: string }> = [
  { id: 'auto', label: '智能检测', desc: '软渲染时自动降级' },
  { id: 'on', label: '强制开启', desc: '省电与极致流畅' },
  { id: 'off', label: '始终关闭', desc: '完整毛玻璃动效' },
];

export const IconSettingsPanel: React.FC = () => {
  const icon = useDesktopStore((s) => s.settings.icon);
  const showAdvanced = useDesktopStore((s) => Boolean(s.settings.layout.showAdvancedSettings));
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const shapePresets = [
    { label: '方形', radius: 10 },
    { label: '标准', radius: 16 },
    { label: '圆形', radius: 36 },
  ];

  return (
    <div className="space-y-4">
      <CardGroup title="图标形状与尺寸">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
            快捷圆角形状
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {shapePresets.map((p) => {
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
                      ? 'bg-[#1890ff] text-white border-[#1890ff]'
                      : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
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

export const LayoutSettingsPanel: React.FC = () => {
  const layout = useDesktopStore((s) => s.settings.layout);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const setRescueModalOpen = useModalStore((s) => s.setRescueModalOpen);

  const showAdvanced = Boolean(layout.showAdvancedSettings);
  const [detectedFonts, setDetectedFonts] = useState<DetectedFontOption[]>([]);
  const [isSoftwareGpu, setIsSoftwareGpu] = useState(false);
  const [fontUrlDraft, setFontUrlDraft] = useState<string>(() => layout.customFontUrl ?? '');
  const [fontUrlFeedback, setFontUrlFeedback] = useState<{
    tone: 'error' | 'success';
    text: string;
  } | null>(null);
  const [cssDraft, setCssDraft] = useState<string>(() => layout.customCss ?? '');
  const [cssSavedHint, setCssSavedHint] = useState<string | null>(null);

  const fontFamilyInputId = useId();
  const fontUrlInputId = useId();
  const customCssTextareaId = useId();

  useEffect(() => {
    setFontUrlDraft(layout.customFontUrl ?? '');
    setFontUrlFeedback(null);
  }, [layout.customFontUrl]);

  useEffect(() => {
    setCssDraft(layout.customCss ?? '');
    setCssSavedHint(null);
  }, [layout.customCss]);

  useEffect(() => {
    if (!showAdvanced) return;
    setDetectedFonts(detectAvailableLocalFonts(false));
    setIsSoftwareGpu(detectSoftwareRenderer(false));
  }, [showAdvanced]);

  const handleCommitFontUrl = (rawInput: string) => {
    const trimmed = rawInput.trim();
    const validation = validateCustomFontUrl(trimmed);
    if (!validation.ok) {
      setFontUrlFeedback({
        tone: 'error',
        text: '仅支持安全的 https:// 字体直链（.woff2/.woff/.ttf/.otf）或受信任字体 CDN 样式表（如 Google Fonts、Bunny Fonts、jsDelivr @fontsource）',
      });
      return;
    }

    if (validation.kind === 'empty') {
      const hadUrl = Boolean(layout.customFontUrl?.trim());
      updateSettings({ layout: { customFontUrl: undefined } });
      setFontUrlDraft('');
      setFontUrlFeedback(hadUrl ? { tone: 'success', text: '已清空自定义 WebFont 地址' } : null);
      return;
    }

    updateSettings({ layout: { customFontUrl: validation.normalizedUrl } });
    setFontUrlDraft(validation.normalizedUrl);
    setFontUrlFeedback({
      tone: 'success',
      text:
        validation.kind === 'direct'
          ? '已应用直链 WebFont 字体文件'
          : '已应用受信任字体 CDN 样式表',
    });
  };

  const handleApplyCustomCss = (rawInput: string) => {
    const trimmed = rawInput.trim();
    const sanitized = trimmed ? sanitizeCustomCss(trimmed) : '';
    updateSettings({ layout: { customCss: sanitized || undefined } });
    setCssDraft(sanitized);
    setCssSavedHint(
      trimmed
        ? sanitized !== trimmed
          ? '已应用并自动过滤不安全规则（如 @import 或非法外链）'
          : '安全自定义 CSS 已即时生效'
        : '已清空自定义 CSS',
    );
  };

  const renderAdvancedCustomizationCards = () => {
    if (!showAdvanced) {
      return (
        <div className="bg-mac p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-xl bg-[#1890ff]/12 text-[#1890ff] flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                极客高级定制已折叠
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                开启后可配置低配流畅模式、本机与 WebFont 自定义字体、以及安全自定义 CSS
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => updateSettings({ layout: { showAdvancedSettings: true } })}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer shrink-0"
          >
            展开高级设置
          </button>
        </div>
      );
    }

    const currentPotato = layout.potatoMode ?? 'auto';
    const currentFontFamily = layout.customFontFamily ?? '';
    const currentFontUrl = layout.customFontUrl ?? '';
    const fontUrlValidation = validateCustomFontUrl(fontUrlDraft);
    const hasFontUrlDraftError = fontUrlDraft.trim().length > 0 && !fontUrlValidation.ok;
    const isFontUrlDirty = fontUrlDraft.trim() !== currentFontUrl.trim();

    return (
      <div className="space-y-4">
        <CardGroup title="高级性能 · 低配流畅模式 (Potato Mode)">
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#1890ff]" />
                <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  软渲染与核显流畅降级策略
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                  isSoftwareGpu
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {isSoftwareGpu ? '检测到软渲染环境 · 建议开启' : 'GPU 硬件加速正常'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {POTATO_OPTIONS.map((opt) => {
                const active = currentPotato === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ layout: { potatoMode: opt.id } })}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                        : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                      }`}
                    >
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </CardGroup>

        <CardGroup
          title="高级排版 · 自定义全局字体"
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDetectedFonts(detectAvailableLocalFonts(true))}
                className="inline-flex items-center gap-1 text-[11px] text-[#1890ff] hover:underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                重新嗅探本机字体
              </button>
              {(currentFontFamily || currentFontUrl || fontUrlDraft.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    updateSettings({
                      layout: { customFontFamily: undefined, customFontUrl: undefined },
                    });
                    setFontUrlDraft('');
                    setFontUrlFeedback(null);
                  }}
                  className="text-[11px] text-amber-600 dark:text-amber-300 hover:underline cursor-pointer"
                >
                  恢复系统默认
                </button>
              )}
            </div>
          }
        >
          <div className="p-4 space-y-3.5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--mac-text-primary)]">
                <Type className="w-3.5 h-3.5 text-[#1890ff]" />
                <span>一键选用本机已安装的精选字体（零权限离线嗅探）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    updateSettings({
                      layout: { customFontFamily: undefined, customFontUrl: undefined },
                    });
                    setFontUrlDraft('');
                    setFontUrlFeedback(null);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    !currentFontFamily && !currentFontUrl
                      ? 'bg-[#1890ff] text-white border-[#1890ff]'
                      : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)]'
                  }`}
                >
                  系统默认字体栈
                </button>
                {detectedFonts.map((font) => {
                  const active =
                    currentFontFamily.toLowerCase() === font.matchedFamily.toLowerCase() ||
                    currentFontFamily.toLowerCase() === font.family.toLowerCase();
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() =>
                        updateSettings({ layout: { customFontFamily: font.matchedFamily } })
                      }
                      style={{ fontFamily: `"${font.matchedFamily}", sans-serif` }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                        active
                          ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                          : font.available
                            ? 'bg-white/80 dark:bg-white/10 text-[var(--mac-text-primary)] border-emerald-500/35 hover:border-[#1890ff]'
                            : 'bg-black/4 dark:bg-white/5 text-[var(--mac-text-secondary)] border-[var(--mac-card-border)] opacity-75'
                      }`}
                    >
                      <span>{font.label}</span>
                      {font.available && (
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-sans ${
                            active
                              ? 'bg-white/25 text-white'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          已安装
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="space-y-1">
                <label
                  htmlFor={fontFamilyInputId}
                  className="text-xs font-medium text-[var(--mac-text-primary)]"
                >
                  自定义 Font-Family 名称
                </label>
                <input
                  id={fontFamilyInputId}
                  type="text"
                  value={currentFontFamily}
                  onChange={(e) =>
                    updateSettings({
                      layout: { customFontFamily: e.target.value || undefined },
                    })
                  }
                  placeholder="例如：LXGW WenKai / JetBrains Mono"
                  className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={fontUrlInputId}
                  className="text-xs font-medium text-[var(--mac-text-primary)]"
                >
                  HTTPS WebFont 样式表或 .woff2 地址（可选）
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id={fontUrlInputId}
                    type="url"
                    value={fontUrlDraft}
                    onChange={(e) => {
                      setFontUrlDraft(e.target.value);
                      setFontUrlFeedback(null);
                    }}
                    onBlur={() => {
                      if (isFontUrlDirty) {
                        handleCommitFontUrl(fontUrlDraft);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleCommitFontUrl(fontUrlDraft);
                      }
                    }}
                    placeholder="https://.../font.woff2 或 Google Fonts CSS"
                    aria-invalid={hasFontUrlDraftError || fontUrlFeedback?.tone === 'error'}
                    className={`flex-1 min-w-0 px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50 ${
                      hasFontUrlDraftError || fontUrlFeedback?.tone === 'error'
                        ? 'border-red-500'
                        : 'border-[var(--mac-card-border)]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => handleCommitFontUrl(fontUrlDraft)}
                    disabled={!isFontUrlDirty && !fontUrlDraft.trim()}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-45 text-white shrink-0 cursor-pointer disabled:cursor-not-allowed"
                  >
                    应用
                  </button>
                </div>
                {fontUrlFeedback ? (
                  <div
                    className={`text-[10px] leading-snug ${
                      fontUrlFeedback.tone === 'error'
                        ? 'text-red-500'
                        : 'text-emerald-600 dark:text-emerald-300'
                    }`}
                  >
                    {fontUrlFeedback.text}
                  </div>
                ) : hasFontUrlDraftError ? (
                  <div className="text-[10px] leading-snug text-amber-600 dark:text-amber-300">
                    请输入完整的 https:// 字体直链或受信任字体 CDN
                    样式表地址，失焦或点击「应用」生效
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </CardGroup>

        <CardGroup title="高级样式 · 安全自定义 CSS 注入">
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1 max-w-[520px]">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mac-text-primary)]">
                  <Code2 className="w-4 h-4 text-[#1890ff]" />
                  <span>自定义桌面 CSS（MV3 CSP 零脚本沙箱保护）</span>
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed flex items-start gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                  <span>
                    已启用自动消毒过滤：严禁并自动剥离 <code>@import</code> 外链样式与危险{' '}
                    <code>url(...)</code> 数据外带，上限 64KB。
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setRescueModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25 hover:bg-amber-500/20 cursor-pointer shrink-0"
              >
                <LifeBuoy className="w-3.5 h-3.5" />
                紧急自救面板 (Ctrl+Shift+?)
              </button>
            </div>

            <label htmlFor={customCssTextareaId} className="sr-only">
              自定义桌面 CSS 编辑器
            </label>
            <textarea
              id={customCssTextareaId}
              value={cssDraft}
              onChange={(e) => {
                setCssDraft(e.target.value);
                setCssSavedHint(null);
              }}
              rows={5}
              maxLength={MAX_CUSTOM_CSS_LENGTH}
              placeholder={`/* 示例：自定义时钟阴影或搜索框细节 */\n.clock-tabular {\n  letter-spacing: 0.04em;\n}`}
              className="w-full resize-y rounded-xl p-3 font-mono text-xs leading-relaxed bg-slate-900/90 text-emerald-200 placeholder:text-slate-500 border border-white/15 focus:outline-none focus:ring-2 focus:ring-[#1890ff]/60 mac-scrollbar"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {cssSavedHint ? (
                  <span className="text-emerald-600 dark:text-emerald-300 font-medium">
                    {cssSavedHint}
                  </span>
                ) : (
                  <span>
                    提示：若自定义 CSS 误遮挡界面，随时按{' '}
                    <kbd className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/10 font-mono text-[10px]">
                      Ctrl + Shift + ?
                    </kbd>{' '}
                    一键禁用自救
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {cssDraft.trim() && (
                  <button
                    type="button"
                    onClick={() => handleApplyCustomCss('')}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:text-red-500 text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    清空样式
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleApplyCustomCss(cssDraft)}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer"
                >
                  应用安全 CSS
                </button>
              </div>
            </div>
          </div>
        </CardGroup>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <CardGroup title="桌面布局模式">
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'widget' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'widget'
                ? 'border-[#1890ff] bg-[#1890ff]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-indigo-500/80 via-blue-500/75 to-cyan-400/75 p-3 flex flex-col items-center justify-between mb-2.5 overflow-hidden">
              <div className="text-white/95 text-xs font-semibold tracking-wider">16:42</div>
              <div className="w-24 h-3 rounded-full bg-white/75" />
              <div className="grid grid-cols-5 gap-1.5 w-full max-w-[140px]">
                <div className="col-span-2 h-6 rounded bg-white/45" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
              </div>
              <div className="w-20 h-2.5 rounded-full bg-white/45" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">组件模式</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  完整展示多页图标、文件夹与桌面小组件
                </div>
              </div>
              {layout.mode === 'widget' && (
                <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'minimal' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'minimal'
                ? 'border-[#1890ff] bg-[#1890ff]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-slate-700 via-slate-800 to-indigo-900 p-3 flex flex-col items-center justify-center gap-2 mb-2.5">
              <div className="text-white text-base font-semibold tracking-wider">16:42</div>
              <div className="w-28 h-3.5 rounded-full bg-white/80" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">极简模式</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  隐藏图标网格，只保留居中的时间与搜索栏
                </div>
              </div>
              {layout.mode === 'minimal' && (
                <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
              )}
            </div>
          </button>
        </div>
      </CardGroup>

      <CardGroup title="分页与渐进式复杂度">
        <Row label="鼠标滚轮切换桌面分页" desc="在桌面空白区域滚动鼠标滚轮快速翻页">
          <MacSwitch
            checked={layout.scrollSwitchPage}
            onChange={(val) => updateSettings({ layout: { scrollSwitchPage: val } })}
          />
        </Row>
        <Row label="显示底部分页指示器" desc="在 Dock 上方展示多页切换与管理圆点">
          <MacSwitch
            checked={layout.showPageIndicator}
            onChange={(val) => updateSettings({ layout: { showPageIndicator: val } })}
          />
        </Row>
        <Row
          label="显示高级极客设置"
          desc="展开低配流畅降级、本机与 WebFont 字体定制、安全自定义 CSS 编辑器及自托管服务器配置"
        >
          <MacSwitch
            checked={showAdvanced}
            onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
            ariaLabel="显示高级极客设置"
          />
        </Row>
      </CardGroup>

      {renderAdvancedCustomizationCards()}
    </div>
  );
};
