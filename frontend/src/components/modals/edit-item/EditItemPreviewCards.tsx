import type React from 'react';
import { Blocks, Folder, RotateCcw, X } from 'lucide-react';
import { SHELL_CONFIG_SCHEMA } from '@/registry/widgetConfigSchemas';
import type { DesktopItem, ItemSize } from '@/types';
import { getFallbackIconText } from '@/utils/layout';
import { SchemaConfigForm } from '../SchemaConfigForm';

export interface WidgetOrFolderPreviewCardProps {
  isFolder: boolean;
  item: DesktopItem;
  displayName: string;
  size: ItemSize;
  widgetAccentGradient?: string;
  widgetDescription?: string;
  shellRadius: number;
  shellOpacity: number;
  shellFrameless: boolean;
  shellGlass: boolean;
  shellTint: string;
}

export const WidgetOrFolderPreviewCard: React.FC<WidgetOrFolderPreviewCardProps> = ({
  isFolder,
  item,
  displayName,
  size,
  widgetAccentGradient,
  widgetDescription,
  shellRadius,
  shellOpacity,
  shellFrameless,
  shellGlass,
  shellTint,
}) => (
  <div className="rounded-2xl p-4 bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-900 flex items-center justify-between gap-4">
    <div
      className={`flex-1 p-3.5 transition-all flex items-center gap-3 ${
        shellFrameless ? '' : 'border border-white/25 shadow-lg'
      } ${shellGlass && !shellFrameless ? 'backdrop-blur-md' : ''}`}
      style={{
        borderRadius: `${shellRadius}px`,
        backgroundColor: shellFrameless
          ? 'transparent'
          : shellTint
            ? shellTint
            : `rgba(255, 255, 255, ${Math.max(0.12, shellOpacity * 0.22)})`,
      }}
    >
      <div
        className="w-11 h-11 rounded-xl flex items-center justify-center text-white shadow shrink-0"
        style={{
          background: widgetAccentGradient ?? 'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
        }}
      >
        {isFolder ? <Folder className="w-5 h-5" /> : <Blocks className="w-5 h-5" />}
      </div>
      <div className="min-w-0 flex-1 text-white">
        <div className="text-sm font-semibold truncate">{displayName || item.name}</div>
        <div className="text-[11px] text-white/75 truncate mt-0.5">
          {isFolder
            ? `包含 ${item.children?.length ?? 0} 个项目 · 尺寸 ${size}`
            : `${widgetDescription ?? '桌面组件'} · 尺寸 ${size}`}
        </div>
      </div>
    </div>
  </div>
);

export interface IconItemPreviewCardProps {
  name: string;
  url: string;
  isLink: boolean;
  description?: string;
  iconBorderRadius: number;
  bgColor: string;
  safePreviewIconSrc: string | null;
  iconText: string;
  hasIconValue: boolean;
  currentIconifyId?: string;
  onPreviewImageError: () => void;
  onClearIcon: () => void;
}

export const IconItemPreviewCard: React.FC<IconItemPreviewCardProps> = ({
  name,
  url,
  isLink,
  description,
  iconBorderRadius,
  bgColor,
  safePreviewIconSrc,
  iconText,
  hasIconValue,
  currentIconifyId,
  onPreviewImageError,
  onClearIcon,
}) => (
  <div className="bg-mac p-3.5 flex items-center gap-4">
    <div
      className="w-14 h-14 shrink-0 overflow-hidden flex items-center justify-center shadow-md transition-all"
      style={{
        borderRadius: `${iconBorderRadius}px`,
        background: bgColor === 'transparent' ? 'transparent' : bgColor,
      }}
    >
      {safePreviewIconSrc ? (
        <img
          src={safePreviewIconSrc}
          alt={name}
          className="w-[72%] h-[72%] object-contain"
          onError={onPreviewImageError}
        />
      ) : (
        <span className="text-base font-bold text-white select-none">
          {iconText.trim() || getFallbackIconText(name, url)}
        </span>
      )}
    </div>
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5">
        <span className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
          {name || '未命名图标'}
        </span>
        {currentIconifyId && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[var(--p-c)]/12 text-[var(--p-c)] shrink-0">
            {currentIconifyId}
          </span>
        )}
      </div>
      <div className="text-xs text-[var(--mac-text-secondary)] truncate mt-0.5">
        {isLink ? url || 'https://...' : description || '内置系统工具磁贴'}
      </div>
    </div>
    {hasIconValue && (
      <button
        type="button"
        title="清除图标图片，改用纯文字徽标"
        onClick={onClearIcon}
        className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    )}
  </div>
);

export interface ShellOverrideSectionProps {
  title: string;
  resetLabel: string;
  defaultStatusText: string;
  shellEnabled: boolean;
  shellValues: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  onReset: () => void;
}

export const ShellOverrideSection: React.FC<ShellOverrideSectionProps> = ({
  title,
  resetLabel,
  defaultStatusText,
  shellEnabled,
  shellValues,
  onChange,
  onReset,
}) => (
  <div className="space-y-2 pt-1">
    <div className="flex items-center justify-between px-0.5">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
        {title}
      </span>
      {shellEnabled ? (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--p-c)] hover:underline cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          {resetLabel}
        </button>
      ) : (
        <span className="text-[11px] text-[var(--mac-text-secondary)]">{defaultStatusText}</span>
      )}
    </div>
    <SchemaConfigForm
      schema={SHELL_CONFIG_SCHEMA}
      values={shellValues}
      onChange={onChange}
      onResetDefaults={onReset}
    />
  </div>
);
