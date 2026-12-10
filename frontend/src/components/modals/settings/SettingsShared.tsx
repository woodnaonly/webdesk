import type React from 'react';
import {
  Clock,
  CloudUpload,
  ExternalLink,
  Image as ImageIcon,
  Info,
  Layers,
  LayoutGrid,
  Palette,
  PanelBottom,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { SettingsTabId, TranslateEngine } from '@/types';
import { MacSlider } from '../ModalShell';

export const TRANSLATE_ENGINE_STORAGE_KEY = 'webdesk_translate_engine';

export type TranslateEngineOption = {
  id: TranslateEngine;
  label: string;
  tag: string;
};

export const TRANSLATE_ENGINES: readonly TranslateEngineOption[] = [
  { id: 'google', label: 'Google 翻译', tag: '内置直译' },
  { id: 'mymemory', label: 'MyMemory', tag: '内置直译' },
  { id: 'baidu', label: '百度翻译', tag: '外部跳转' },
  { id: 'deepl', label: 'DeepL 翻译', tag: '外部跳转' },
];

export function readLegacyTranslateEngine(): TranslateEngine {
  if (typeof window === 'undefined') return 'google';
  try {
    const saved = window.localStorage.getItem(TRANSLATE_ENGINE_STORAGE_KEY);
    if (saved === 'google' || saved === 'mymemory' || saved === 'baidu' || saved === 'deepl') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'google';
}

export interface NavCategory {
  id: SettingsTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
}

export const CATEGORIES: readonly NavCategory[] = [
  { id: 'openMode', label: '打开方式', icon: ExternalLink, badgeBg: 'bg-blue-500' },
  { id: 'searchBar', label: '搜索栏', icon: Search, badgeBg: 'bg-sky-500' },
  { id: 'dock', label: 'Dock', icon: PanelBottom, badgeBg: 'bg-indigo-500' },
  { id: 'icon', label: '图标', icon: LayoutGrid, badgeBg: 'bg-violet-500' },
  { id: 'clock', label: '时间日期', icon: Clock, badgeBg: 'bg-rose-500' },
  { id: 'wallpaper', label: '主题壁纸', icon: ImageIcon, badgeBg: 'bg-emerald-500' },
  { id: 'color', label: '颜色设置', icon: Palette, badgeBg: 'bg-pink-500' },
  { id: 'layout', label: '布局与定制', icon: Layers, badgeBg: 'bg-amber-500' },
  { id: 'backup', label: '备份与分享', icon: CloudUpload, badgeBg: 'bg-cyan-600' },
  { id: 'reset', label: '重置', icon: RotateCcw, badgeBg: 'bg-orange-500' },
  { id: 'about', label: '关于', icon: Info, badgeBg: 'bg-slate-500' },
];

export const Row: React.FC<{
  label: string;
  desc?: string;
  children: React.ReactNode;
}> = ({ label, desc, children }) => (
  <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 px-4 py-3">
    <div className="min-w-0 flex-1">
      <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">{label}</div>
      {desc && (
        <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
          {desc}
        </div>
      )}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

export const SliderRow: React.FC<{
  label: string;
  desc?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  onChange: (v: number) => void;
}> = ({ label, desc, value, min, max, step, unit, formatValue, onChange }) => (
  <div className="px-4 py-3 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <div>
        <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">{label}</div>
        {desc && <div className="text-[11px] text-[var(--mac-text-secondary)]">{desc}</div>}
      </div>
    </div>
    <MacSlider
      value={value}
      min={min}
      max={max}
      step={step}
      unit={unit}
      ariaLabel={label}
      formatValue={formatValue}
      onChange={onChange}
    />
  </div>
);

export const CardGroup: React.FC<{
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, action, children }) => (
  <div className="space-y-1.5">
    {(title || action) && (
      <div className="px-1 flex items-center justify-between gap-2">
        {title ? (
          <span className="text-[11px] font-semibold tracking-wide text-[var(--mac-text-secondary)] uppercase">
            {title}
          </span>
        ) : (
          <span />
        )}
        {action}
      </div>
    )}
    <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">{children}</div>
  </div>
);
