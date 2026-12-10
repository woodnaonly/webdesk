import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { X, Check } from 'lucide-react';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { t as translateGlobal, useI18n } from '@/i18n';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText } from '@/utils/layout';
import { isDarkCssColor } from '@/utils/themeTokens';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { useModalStackLayer } from './modalStack';
import { useFocusTrap } from './useFocusTrap';

export { ModalSuspenseFallback } from './ModalSuspenseFallback';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  backdropClassName?: string;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  /** Optional hook invoked before default Escape close; call `event.preventDefault()` to keep modal open. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Render children directly inside the dialog overlay without the default rounded card wrapper. */
  framelessContent?: boolean;
  zIndexClass?: string;
  role?: 'dialog' | 'alertdialog';
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
}

export const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  children,
  className = '',
  backdropClassName = '',
  closeOnBackdrop = true,
  closeOnEscape = true,
  onEscapeKeyDown,
  framelessContent = false,
  zIndexClass = 'z-50',
  role = 'dialog',
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const isTopModal = useModalStackLayer(open);
  useFocusTrap(dialogRef, open && isTopModal);

  useEffect(() => {
    if (!open || !isTopModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onEscapeKeyDown?.(e);
        if (e.defaultPrevented || !closeOnEscape) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closeOnEscape, onEscapeKeyDown, isTopModal, onClose]);

  if (!open) return null;

  const content = framelessContent ? (
    children
  ) : (
    <div
      className={`relative overflow-hidden rounded-[12px] glass-modal-shadow animate-modal-in border border-white/30 dark:border-white/12 ${className}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );

  const sharedBackdropProps = {
    ref: dialogRef,
    tabIndex: -1,
    'aria-modal': true as const,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    className: `fixed inset-0 ${zIndexClass} flex items-center justify-center p-3 sm:p-4 bg-black/35 backdrop-blur-[3px] outline-none ${backdropClassName}`,
    onMouseDown: (e: React.MouseEvent<HTMLDivElement>) => {
      if (closeOnBackdrop && e.target === e.currentTarget) {
        onClose();
      }
    },
  };

  if (role === 'alertdialog') {
    return (
      <div role="alertdialog" {...sharedBackdropProps}>
        {content}
      </div>
    );
  }

  return (
    <div role="dialog" {...sharedBackdropProps}>
      {content}
    </div>
  );
};

export interface MacCloseButtonProps {
  onClick: () => void;
  title?: string;
  className?: string;
}

export const MacCloseButton: React.FC<MacCloseButtonProps> = ({
  onClick,
  title,
  className = '',
}) => {
  const { t } = useI18n();
  const resolvedTitle = title ?? t('modal.closeWithEsc');
  return (
    <button
      type="button"
      onClick={onClick}
      title={resolvedTitle}
      aria-label={resolvedTitle}
      className={`mac-traffic-close shrink-0 ${className}`}
    >
      <X className="w-2.5 h-2.5 stroke-[3]" />
    </button>
  );
};

export interface MacSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export const MacSwitch: React.FC<MacSwitchProps> = ({
  id,
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => !disabled && onChange(!checked)}
    className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]/60 ${
      disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
    } ${checked ? 'bg-[var(--p-c)]' : 'bg-black/20 dark:bg-white/20'}`}
  >
    <span
      className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
        checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
      }`}
    />
  </button>
);

export interface MacSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  formatValue?: (val: number) => string;
  onChange: (val: number) => void;
  className?: string;
  ariaLabel?: string;
}

export const MacSlider: React.FC<MacSliderProps> = ({
  value,
  min,
  max,
  step = 1,
  unit = '',
  formatValue,
  onChange,
  className = '',
  ariaLabel,
}) => {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const display = formatValue ? formatValue(value) : `${value}${unit}`;

  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <div className="relative flex-1 flex items-center h-5">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={ariaLabel}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={display}
          onChange={(e) => onChange(Number(e.target.value))}
          className="peer absolute inset-0 z-10 w-full h-full opacity-0 cursor-pointer"
        />
        <div className="w-full h-1.5 rounded-full bg-black/12 dark:bg-white/15 overflow-hidden transition-shadow peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--p-c)] peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-transparent">
          <div
            className="h-full bg-[var(--p-c)] rounded-full transition-[width] duration-75"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border border-black/15 shadow-md transition-shadow peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--p-c)]"
          style={{ left: `${pct}%` }}
        />
      </div>
      <span className="min-w-[44px] text-right text-xs font-medium tabular-nums text-[var(--mac-text-secondary)]">
        {display}
      </span>
    </div>
  );
};

export interface MacColorPickerProps {
  value: string;
  swatches: readonly string[];
  onChange: (color: string) => void;
  allowCustom?: boolean;
  ariaLabel?: string;
}

export const MacColorPicker: React.FC<MacColorPickerProps> = ({
  value,
  swatches,
  onChange,
  allowCustom = true,
  ariaLabel,
}) => {
  const { t } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t('colorPicker.ariaLabel');
  const transparentLabel = t('colorPicker.transparent');
  const customColorLabel = t('colorPicker.customColor');
  const normalizedValue = value.toLowerCase();
  const isHexColor = /^#[0-9a-f]{6}$/i.test(value);

  return (
    <div
      role="radiogroup"
      aria-label={resolvedAriaLabel}
      className="flex flex-wrap items-center gap-2"
    >
      {swatches.map((swatch) => {
        const isTransparent = swatch === 'transparent';
        const isSelected = normalizedValue === swatch.toLowerCase();
        return (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-label={
              isTransparent ? transparentLabel : t('colorPicker.selectColor', { color: swatch })
            }
            onClick={() => onChange(swatch)}
            title={isTransparent ? transparentLabel : swatch}
            className={`relative w-6 h-6 rounded-full border transition-transform hover:scale-110 flex items-center justify-center cursor-pointer ${
              isSelected
                ? 'ring-2 ring-[var(--p-c)] ring-offset-2 ring-offset-[var(--mac-card-bg)] border-black/20'
                : 'border-black/20 dark:border-white/25'
            }`}
            style={
              isTransparent
                ? {
                    backgroundImage:
                      'linear-gradient(45deg, #ccc 25%, transparent 25%), linear-gradient(-45deg, #ccc 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ccc 75%), linear-gradient(-45deg, transparent 75%, #ccc 75%)',
                    backgroundSize: '8px 8px',
                    backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0px',
                    backgroundColor: '#fff',
                  }
                : { backgroundColor: swatch }
            }
          >
            {isSelected && (
              <Check
                className={`w-3.5 h-3.5 stroke-[3] ${
                  isTransparent || !isDarkCssColor(swatch)
                    ? 'text-[var(--p-c)]'
                    : 'text-white drop-shadow'
                }`}
              />
            )}
          </button>
        );
      })}
      {allowCustom && (
        <label
          title={customColorLabel}
          className="relative w-6 h-6 rounded-full overflow-hidden border border-black/20 dark:border-white/25 cursor-pointer hover:scale-110 transition-transform flex items-center justify-center"
          style={{
            background:
              'conic-gradient(#ef4444, #f59e0b, #22c55e, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
          }}
        >
          <input
            type="color"
            aria-label={customColorLabel}
            value={isHexColor ? value : '#1890ff'}
            onChange={(e) => onChange(e.target.value)}
            className="opacity-0 w-full h-full cursor-pointer"
          />
        </label>
      )}
    </div>
  );
};

export interface FaviconBadgeProps {
  src?: string | null;
  name: string;
  url?: string;
  bgColor?: string | null;
  iconText?: string | null;
  sizeClass?: string;
  roundedClass?: string;
  textClass?: string;
}

export const FaviconBadge: React.FC<FaviconBadgeProps> = ({
  src,
  name,
  url,
  bgColor,
  iconText,
  sizeClass = 'w-10 h-10',
  roundedClass = 'rounded-xl',
  textClass = 'text-xs font-semibold',
}) => {
  const rawAssetUrl = resolveAssetUrl(src);
  const idbResolvedUrl = useIdbAssetUrl(rawAssetUrl);
  const resolvedSrc = sanitizeHttpUrl(idbResolvedUrl, true);
  const [imgState, setImgState] = useState<{ src: string; failed: boolean; loaded: boolean }>({
    src: resolvedSrc,
    failed: false,
    loaded: false,
  });

  const failed = imgState.src === resolvedSrc && imgState.failed;
  const loaded = imgState.src === resolvedSrc && imgState.loaded;

  const normalizedBg = bgColor?.trim().toLowerCase();
  const isLightOrTransparent =
    !normalizedBg ||
    normalizedBg === 'transparent' ||
    normalizedBg === '#fff' ||
    normalizedBg === '#ffffff';

  const fallbackBg =
    isLightOrTransparent || !bgColor ? getFallbackColor(name + (url ?? '')) : bgColor;
  const label = iconText || getFallbackIconText(name, url);
  const shouldAttemptImage = Boolean(resolvedSrc && !failed);
  const showImage = shouldAttemptImage && loaded;

  return (
    <div
      className={`relative ${sizeClass} ${roundedClass} shrink-0 overflow-hidden flex items-center justify-center select-none shadow-sm transition-colors duration-150`}
      style={{
        backgroundColor: showImage
          ? bgColor === 'transparent'
            ? 'transparent'
            : bgColor || '#ffffff'
          : fallbackBg,
      }}
    >
      {!showImage && <span className={`${textClass} text-white leading-none`}>{label}</span>}
      {shouldAttemptImage && (
        <img
          src={resolvedSrc}
          alt={name}
          className={`w-[70%] h-[70%] object-contain transition-opacity duration-150 ${
            showImage ? 'opacity-100' : 'opacity-0 absolute pointer-events-none'
          }`}
          loading="lazy"
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setImgState({ src: resolvedSrc, failed: false, loaded: true });
            } else {
              setImgState({ src: resolvedSrc, failed: true, loaded: false });
            }
          }}
          onError={() => {
            setImgState({ src: resolvedSrc, failed: true, loaded: false });
          }}
        />
      )}
    </div>
  );
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return translateGlobal('common.noRecord');
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso;
  }
}
