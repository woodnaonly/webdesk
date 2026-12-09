import type React from 'react';
import { Suspense, useId, useRef } from 'react';
import { Loader2, Sparkles, Upload, Wand2 } from 'lucide-react';
import { lazyWithRetry } from '@/components/ErrorBoundary';
import { MacColorPicker } from '@/components/modals/ModalShell';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/constants';
import type { ItemSize } from '@/types';
import { ITEM_SIZES } from '@/utils/layout';

const IconifyPicker = lazyWithRetry(() =>
  import('@/components/modals/IconifyPicker').then((m) => ({ default: m.IconifyPicker })),
);

export interface TileSizeSelectorProps {
  value: ItemSize;
  sizes?: readonly ItemSize[];
  onChange: (size: ItemSize) => void;
  label?: string;
  compact?: boolean;
}

export const TileSizeSelector: React.FC<TileSizeSelectorProps> = ({
  value,
  sizes = ITEM_SIZES,
  onChange,
  label = '磁贴布局尺寸（5 档自由比例）',
  compact = false,
}) => {
  const groupLabelId = useId();
  return (
    <div className="space-y-1.5">
      <div id={groupLabelId} className="text-xs font-medium text-[var(--mac-text-primary)]">
        {label}
      </div>
      <div
        role="group"
        aria-labelledby={groupLabelId}
        className={`flex flex-wrap ${compact ? 'gap-1.5' : 'gap-2'}`}
      >
        {sizes.map((sz) => (
          <button
            key={sz}
            type="button"
            onClick={() => onChange(sz)}
            className={`${compact ? 'px-2.5 py-1' : 'px-3 py-1.5'} rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              value === sz
                ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
            }`}
          >
            {sz}
          </button>
        ))}
      </div>
    </div>
  );
};

export interface IconifyPickerPanelProps {
  initialIconifyId?: string;
  initialColor?: string;
  previewBgColor: string;
  onPreviewBgColorChange: (color: string) => void;
  onSelect: (result: { dataUri: string; iconifyId: string; iconifyColor: string }) => void;
}

export const IconifyPickerPanel: React.FC<IconifyPickerPanelProps> = ({
  initialIconifyId,
  initialColor,
  previewBgColor,
  onPreviewBgColorChange,
  onSelect,
}) => (
  <Suspense
    fallback={
      <div className="flex items-center justify-center py-12 text-xs text-[var(--mac-text-secondary)]">
        正在加载图标库选择器…
      </div>
    }
  >
    <IconifyPicker
      initialIconifyId={initialIconifyId}
      initialColor={initialColor}
      previewBgColor={previewBgColor}
      onPreviewBgColorChange={onPreviewBgColorChange}
      onSelect={onSelect}
    />
  </Suspense>
);

export interface IconAppearanceEditorProps {
  layout?: 'edit' | 'custom';
  name: string;
  onNameChange: (name: string) => void;
  nameLabel?: string;
  namePlaceholder?: string;
  showUrlField?: boolean;
  url: string;
  onUrlChange: (url: string) => void;
  urlLabel?: string;
  fetchButtonLabel?: string;
  fetchingIcon: boolean;
  onFetchIcon: () => void;
  icon: string;
  iconSourceDisplay: string;
  isCompactIcon: boolean;
  onIconUrlChange: (value: string) => void;
  onClearIcon?: () => void;
  showClearIconButton?: boolean;
  iconSourceLabel?: string;
  iconSourcePlaceholder?: string;
  uploadingIcon: boolean;
  onLocalIconUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  iconText: string;
  onIconTextChange: (text: string) => void;
  iconTextLabel?: string;
  iconTextPlaceholder?: string;
  bgColor: string;
  onBgColorChange: (color: string) => void;
  bgColorLabel?: string;
  showSizeSelector?: boolean;
  size: ItemSize;
  supportedSizes?: readonly ItemSize[];
  onSizeChange: (size: ItemSize) => void;
  sizeLabel?: string;
  showIconifyHint?: boolean;
}

const INPUT_CLASS =
  'w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50';

/**
 * Shared icon appearance form fields used by both `EditItemModal` and `CustomIconFormPanel`.
 * Unifies URL input + favicon fetch, icon source + local upload, text badge,
 * background color palette, and tile size selector.
 */
export const IconAppearanceEditor: React.FC<IconAppearanceEditorProps> = ({
  layout = 'edit',
  name,
  onNameChange,
  nameLabel = '名称 *',
  namePlaceholder = '输入磁贴显示名称',
  showUrlField = true,
  url,
  onUrlChange,
  urlLabel = '网站链接（URL）*',
  fetchButtonLabel = '抓取图标',
  fetchingIcon,
  onFetchIcon,
  icon,
  iconSourceDisplay,
  isCompactIcon,
  onIconUrlChange,
  onClearIcon,
  showClearIconButton = false,
  iconSourceLabel = '图标来源（外链或本地上传，免登录可用）',
  iconSourcePlaceholder = '粘贴 https:// 图标地址，或点击右侧本地上传',
  uploadingIcon,
  onLocalIconUpload,
  iconText,
  onIconTextChange,
  iconTextLabel = '文字徽标（无图标时显示）',
  iconTextPlaceholder = '如 GH',
  bgColor,
  onBgColorChange,
  bgColorLabel = '图标背景底色',
  showSizeSelector = true,
  size,
  supportedSizes = ITEM_SIZES,
  onSizeChange,
  sizeLabel = '磁贴布局尺寸（5 档自由比例）',
  showIconifyHint = false,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputId = useId();
  const iconSourceInputId = useId();
  const nameInputId = useId();
  const iconTextInputId = useId();

  const urlField = showUrlField ? (
    <div className="space-y-1.5">
      <label htmlFor={urlInputId} className="text-xs font-medium text-[var(--mac-text-primary)]">
        {urlLabel}
      </label>
      <div className="flex gap-2">
        <input
          id={urlInputId}
          type="url"
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          placeholder="https://example.com"
          className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
        />
        <button
          type="button"
          disabled={fetchingIcon}
          onClick={onFetchIcon}
          className={
            layout === 'custom'
              ? 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer disabled:opacity-60 shrink-0'
              : 'inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer shrink-0'
          }
        >
          {fetchingIcon ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Wand2 className="w-3.5 h-3.5" />
          )}
          {fetchButtonLabel}
        </button>
      </div>
    </div>
  ) : null;

  const iconSourceField = (
    <div className="space-y-1.5">
      <label
        htmlFor={iconSourceInputId}
        className="text-xs font-medium text-[var(--mac-text-primary)]"
      >
        {iconSourceLabel}
      </label>
      <div className="flex gap-2">
        <input
          id={iconSourceInputId}
          type="text"
          value={iconSourceDisplay}
          readOnly={isCompactIcon}
          onChange={(e) => onIconUrlChange(e.target.value)}
          placeholder={iconSourcePlaceholder}
          className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
        />
        {showClearIconButton && icon.trim() && onClearIcon && (
          <button
            type="button"
            title="清除已选图标图片"
            onClick={onClearIcon}
            className="px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:text-red-500 text-[var(--mac-text-secondary)] cursor-pointer shrink-0"
          >
            清除
          </button>
        )}
        <button
          type="button"
          disabled={uploadingIcon}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
        >
          {uploadingIcon ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Upload className="w-3.5 h-3.5" />
          )}
          本地上传
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={onLocalIconUpload}
          className="hidden"
        />
      </div>
    </div>
  );

  if (layout === 'custom') {
    return (
      <div className="bg-mac p-4 space-y-3.5">
        {urlField}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label
              htmlFor={nameInputId}
              className="text-xs font-medium text-[var(--mac-text-primary)]"
            >
              {nameLabel}
            </label>
            <input
              id={nameInputId}
              type="text"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder={namePlaceholder}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={iconTextInputId}
              className="text-xs font-medium text-[var(--mac-text-primary)]"
            >
              {iconTextLabel}
            </label>
            <input
              id={iconTextInputId}
              type="text"
              maxLength={4}
              value={iconText}
              onChange={(e) => onIconTextChange(e.target.value)}
              placeholder={iconTextPlaceholder}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        {iconSourceField}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[var(--mac-text-primary)]">{bgColorLabel}</div>
            <MacColorPicker
              value={bgColor}
              swatches={CUSTOM_ICON_BG_SWATCHES}
              onChange={onBgColorChange}
              ariaLabel={bgColorLabel}
            />
          </div>

          {showSizeSelector && (
            <TileSizeSelector
              value={size}
              sizes={supportedSizes}
              onChange={onSizeChange}
              label={sizeLabel}
              compact
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-1">
        <label htmlFor={nameInputId} className="text-xs font-medium text-[var(--mac-text-primary)]">
          {nameLabel}
        </label>
        <input
          id={nameInputId}
          type="text"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={namePlaceholder}
          className={INPUT_CLASS}
        />
      </div>

      {urlField}

      {iconSourceField}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor={iconTextInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            {iconTextLabel}
          </label>
          <input
            id={iconTextInputId}
            type="text"
            maxLength={4}
            value={iconText}
            onChange={(e) => onIconTextChange(e.target.value)}
            placeholder={iconTextPlaceholder}
            className={INPUT_CLASS}
          />
        </div>
        {showIconifyHint && (
          <div className="space-y-1 flex flex-col justify-end">
            <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-[var(--p-c)] shrink-0" />
              右侧可搜索 20万+ 矢量图标并自由着色
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-[var(--mac-text-primary)]">{bgColorLabel}</div>
        <MacColorPicker
          value={bgColor}
          swatches={CUSTOM_ICON_BG_SWATCHES}
          onChange={onBgColorChange}
          ariaLabel={bgColorLabel}
        />
      </div>

      {showSizeSelector && (
        <TileSizeSelector
          value={size}
          sizes={supportedSizes}
          onChange={onSizeChange}
          label={sizeLabel}
        />
      )}
    </>
  );
};
