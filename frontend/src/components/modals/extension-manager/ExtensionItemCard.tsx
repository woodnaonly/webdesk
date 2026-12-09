import type React from 'react';
import { useState } from 'react';
import { ExternalLink, Loader2, Puzzle, Settings, Trash2 } from 'lucide-react';
import {
  type ChromeExtensionInfo,
  isSafeExtensionIconUrl,
  isSafeExtensionOptionsUrl,
  openExtensionOptionsUrl,
} from '@/utils/extensionOptionalApis';
import { MacSwitch } from '../ModalShell';

export interface ExtensionItemCardProps {
  ext: ChromeExtensionInfo;
  isToggling: boolean;
  isUninstalling: boolean;
  confirmingUninstall: boolean;
  onRequestConfirmUninstall: (id: string) => void;
  onCancelConfirmUninstall: () => void;
  onConfirmUninstall: (ext: ChromeExtensionInfo) => void;
  onToggleEnabled: (ext: ChromeExtensionInfo, next: boolean) => void;
}

export const ExtensionItemCard: React.FC<ExtensionItemCardProps> = ({
  ext,
  isToggling,
  isUninstalling,
  confirmingUninstall,
  onRequestConfirmUninstall,
  onCancelConfirmUninstall,
  onConfirmUninstall,
  onToggleEnabled,
}) => {
  const [failedIconUrl, setFailedIconUrl] = useState<string | null>(null);
  const isBusy = isToggling || isUninstalling;
  const canOpenExtOptions = isSafeExtensionOptionsUrl(ext.optionsUrl);
  const safeIconUrl = isSafeExtensionIconUrl(ext.iconUrl) ? ext.iconUrl?.trim() : undefined;
  const showIcon = Boolean(safeIconUrl) && failedIconUrl !== safeIconUrl;

  return (
    <div
      className={`bg-mac p-3.5 flex flex-col justify-between gap-3 transition-opacity ${
        ext.enabled ? 'opacity-100' : 'opacity-75'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] flex items-center justify-center overflow-hidden shrink-0 shadow-sm">
          {showIcon && safeIconUrl ? (
            <img
              src={safeIconUrl}
              alt={ext.name}
              decoding="async"
              onError={() => setFailedIconUrl(safeIconUrl)}
              className="w-7 h-7 object-contain"
            />
          ) : (
            <Puzzle className="w-5 h-5 text-[var(--p-c)]" aria-hidden="true" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
              {ext.name}
            </span>
            {ext.version && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)] font-mono">
                v{ext.version}
              </span>
            )}
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                ext.enabled
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-black/10 dark:bg-white/10 text-[var(--mac-text-secondary)]'
              }`}
            >
              {ext.enabled ? '已启用' : '已禁用'}
            </span>
            {ext.isSelf && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--p-c)]/15 text-[var(--p-c)] font-medium">
                当前扩展
              </span>
            )}
          </div>
          <p className="text-[11px] text-[var(--mac-text-secondary)] mt-1 line-clamp-2 leading-relaxed">
            {ext.description || '暂无扩展简介'}
          </p>
        </div>
      </div>

      <div className="pt-2.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {canOpenExtOptions && ext.optionsUrl && (
            <button
              type="button"
              onClick={() => {
                if (ext.optionsUrl) openExtensionOptionsUrl(ext.optionsUrl);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
            >
              <Settings className="w-3 h-3" />
              选项
              <ExternalLink className="w-2.5 h-2.5 opacity-60" />
            </button>
          )}

          {!ext.isSelf &&
            ext.mayDisable &&
            (confirmingUninstall ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onConfirmUninstall(ext)}
                  className="px-2 py-1 rounded-md text-[11px] font-medium bg-red-500 hover:bg-red-600 text-white cursor-pointer disabled:opacity-50"
                >
                  {isUninstalling ? '卸载中...' : '确认卸载'}
                </button>
                <button
                  type="button"
                  onClick={onCancelConfirmUninstall}
                  className="px-2 py-1 rounded-md text-[11px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onRequestConfirmUninstall(ext.id)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                卸载
              </button>
            ))}
        </div>

        <div className="flex items-center gap-2">
          {isToggling && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--p-c)]" />}
          <MacSwitch
            checked={ext.enabled}
            disabled={ext.isSelf || !ext.mayDisable || isBusy}
            onChange={(val) => onToggleEnabled(ext, val)}
            ariaLabel={`切换 ${ext.name} 启用状态`}
          />
        </div>
      </div>
    </div>
  );
};
