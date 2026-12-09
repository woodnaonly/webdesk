import type React from 'react';
import { useCallback, useId, useMemo, useState } from 'react';
import { Blocks, Folder, Pencil, RotateCcw, Trash2, Wrench, X } from 'lucide-react';
import { SHELL_CONFIG_SCHEMA, getWidgetConfigSchema } from '@/registry/widgetConfigSchemas';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore, type EditingItemTarget } from '@/store/useModalStore';
import type { DesktopItem, ItemSize, TileShellStyle } from '@/types';
import { ITEM_SIZES, getFallbackColor, getFallbackIconText, normalizeUrl } from '@/utils/layout';
import { MacCloseButton, ModalShell } from './ModalShell';
import { SchemaConfigForm } from './SchemaConfigForm';
import {
  extractIconifyMeta,
  stripIconifyMetaFromConfig,
  type IconifyMeta,
} from './shared/iconAppearanceHelpers';
import {
  IconAppearanceEditor,
  IconifyPickerPanel,
  TileSizeSelector,
} from './shared/IconAppearanceEditor';
import { useIconAppearanceForm } from './shared/useIconAppearanceForm';

export interface EditItemModalProps {
  open: boolean;
  onClose: () => void;
}

const DEFAULT_SHELL_VALUES: Record<string, unknown> = {
  glass: true,
  frameless: false,
  opacity: 0.9,
  borderRadius: 18,
  bgTint: '',
};

function shellToFormValues(shell?: TileShellStyle): Record<string, unknown> {
  return {
    glass: shell?.glass ?? DEFAULT_SHELL_VALUES.glass,
    frameless: shell?.frameless ?? DEFAULT_SHELL_VALUES.frameless,
    opacity: shell?.opacity ?? DEFAULT_SHELL_VALUES.opacity,
    borderRadius: shell?.borderRadius ?? DEFAULT_SHELL_VALUES.borderRadius,
    bgTint: shell?.bgTint ?? DEFAULT_SHELL_VALUES.bgTint,
  };
}

function buildTileShellPatch(
  enabled: boolean,
  values: Record<string, unknown>,
): TileShellStyle | undefined {
  if (!enabled) return undefined;
  const opacity =
    typeof values.opacity === 'number' && Number.isFinite(values.opacity)
      ? Math.max(0.05, Math.min(1, Number(values.opacity.toFixed(2))))
      : 0.9;
  const borderRadius =
    typeof values.borderRadius === 'number' && Number.isFinite(values.borderRadius)
      ? Math.max(0, Math.min(64, Math.round(values.borderRadius)))
      : 18;
  const glass = Boolean(values.glass);
  const frameless = Boolean(values.frameless);
  const bgTint =
    typeof values.bgTint === 'string' && values.bgTint.trim() ? values.bgTint.trim() : undefined;

  return {
    opacity,
    borderRadius,
    glass,
    frameless,
    ...(bgTint ? { bgTint } : {}),
  };
}

function findLatestItem(
  pages: ReadonlyArray<{ items: DesktopItem[] }>,
  targetId: string,
  fallback: DesktopItem,
): DesktopItem {
  for (const page of pages) {
    for (const item of page.items) {
      if (item.id === targetId) return item;
      if (item.type === 'folder' && item.children) {
        const child = item.children.find((c) => c.id === targetId);
        if (child) return child;
      }
    }
  }
  return fallback;
}

interface EditItemModalFormProps {
  open: boolean;
  onClose: () => void;
  editingItem: EditingItemTarget;
  item: DesktopItem;
  iconBorderRadius: number;
  isAuthenticated: boolean;
  onUpdateItem: (itemId: string, patch: Partial<DesktopItem>, pageIndex?: number) => void;
  onRemoveItem: (itemId: string, pageIndex?: number) => void;
}

const EditItemModalForm: React.FC<EditItemModalFormProps> = ({
  open,
  onClose,
  editingItem,
  item,
  iconBorderRadius,
  isAuthenticated,
  onUpdateItem,
  onRemoveItem,
}) => {
  const isFolder = item.type === 'folder';
  const isWidget = item.type === 'widget';
  const isLink = item.type === 'link';
  const isSystemOrTool = item.type === 'system' || item.type === 'tool';
  const widgetNameInputId = useId();
  const widgetEntry = isWidget ? getWidgetRegistryEntry(item.widgetType) : undefined;
  const supportedSizes: readonly ItemSize[] = isWidget
    ? (widgetEntry?.supportedSizes ?? ITEM_SIZES)
    : ITEM_SIZES;

  const [configState, setConfigState] = useState<Record<string, unknown>>(() => ({
    ...(widgetEntry?.defaultConfig ?? {}),
    ...(item.config ?? {}),
  }));

  const [shellEnabled, setShellEnabled] = useState<boolean>(() =>
    Boolean(item.shell && Object.keys(item.shell).length > 0),
  );
  const [shellValues, setShellValues] = useState<Record<string, unknown>>(() =>
    shellToFormValues(
      item.shell ?? {
        opacity: 0.9,
        borderRadius: iconBorderRadius,
        glass: true,
        frameless: false,
      },
    ),
  );

  const handleIconifyMetaSync = useCallback((meta: IconifyMeta | null) => {
    setConfigState((prev) => {
      if (!meta) {
        return stripIconifyMetaFromConfig(prev);
      }
      return {
        ...prev,
        iconifyId: meta.iconifyId,
        iconifyColor: meta.iconifyColor,
      };
    });
  }, []);

  const appearance = useIconAppearanceForm({
    isAuthenticated,
    initialName: item.name || '',
    initialUrl: item.url || '',
    initialIcon: item.icon || '',
    initialIconText: item.iconText || '',
    initialBgColor: item.bgColor || getFallbackColor(item.name + (item.url ?? '')),
    initialSize: item.size || widgetEntry?.defaultSize || '1x1',
    initialIconifyMeta: extractIconifyMeta(item.config),
    onIconifyMetaChange: handleIconifyMetaSync,
  });

  const currentIconifyId =
    typeof configState.iconifyId === 'string' ? configState.iconifyId : undefined;
  const currentIconifyColor =
    typeof configState.iconifyColor === 'string' ? configState.iconifyColor : undefined;

  const handleShellChange = (patch: Record<string, unknown>) => {
    setShellEnabled(true);
    setShellValues((prev) => ({ ...prev, ...patch }));
  };

  const handleResetShell = () => {
    setShellEnabled(false);
    setShellValues(
      shellToFormValues({
        opacity: 0.9,
        borderRadius: iconBorderRadius,
        glass: true,
        frameless: false,
      }),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = appearance.name.trim();
    if (!trimmedName) {
      appearance.setNotice({ type: 'err', text: '名称不能为空' });
      return;
    }
    if (isLink && !appearance.url.trim()) {
      appearance.setNotice({ type: 'err', text: '网站链接不能为空' });
      return;
    }

    const cleanedConfig = Object.keys(configState).length > 0 ? configState : undefined;
    const cleanedShell = buildTileShellPatch(shellEnabled, shellValues);

    if (isWidget) {
      onUpdateItem(
        item.id,
        {
          name: trimmedName,
          size: appearance.size,
          config: cleanedConfig,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    } else if (isFolder) {
      onUpdateItem(
        item.id,
        {
          name: trimmedName,
          size: appearance.size,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    } else {
      const normalizedLinkUrl = isLink ? normalizeUrl(appearance.url) : item.url;
      onUpdateItem(
        item.id,
        {
          name: trimmedName,
          size: editingItem.folderId ? '1x1' : appearance.size,
          ...(isLink ? { url: normalizedLinkUrl } : {}),
          icon: appearance.icon.trim() || undefined,
          iconText:
            appearance.iconText.trim() || getFallbackIconText(trimmedName, normalizedLinkUrl),
          bgColor: appearance.bgColor,
          config: cleanedConfig,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    }

    onClose();
  };

  const handleDelete = () => {
    onRemoveItem(item.id, editingItem.pageIndex);
    onClose();
  };

  const headerTitle = isWidget
    ? `配置小组件 · ${widgetEntry?.name ?? item.name}`
    : isFolder
      ? '编辑文件夹与卡片外观'
      : isSystemOrTool
        ? '编辑系统工具磁贴'
        : '编辑图标与矢量改色';

  const previewShellRadius = shellEnabled
    ? Number(shellValues.borderRadius ?? iconBorderRadius)
    : iconBorderRadius;
  const previewShellOpacity = shellEnabled ? Number(shellValues.opacity ?? 0.9) : 0.9;
  const previewShellFrameless = shellEnabled && Boolean(shellValues.frameless);
  const previewShellGlass = !shellEnabled || Boolean(shellValues.glass);
  const previewShellTint =
    shellEnabled && typeof shellValues.bgTint === 'string' && shellValues.bgTint.trim()
      ? shellValues.bgTint.trim()
      : '';

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={headerTitle}
      className="w-[860px] max-w-[95vw] mac-window-content flex flex-col max-h-[90vh]"
    >
      {/* Header */}
      <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {isWidget ? (
            <Blocks className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : isFolder ? (
            <Folder className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : isSystemOrTool ? (
            <Wrench className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : (
            <Pencil className="w-4 h-4 text-[#1890ff] shrink-0" />
          )}
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {headerTitle}
          </h2>
          {appearance.notice && (
            <span
              className={`text-[11px] px-2.5 py-0.5 rounded-full truncate ${
                appearance.notice.type === 'ok'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/15 text-red-600 dark:text-red-300'
              }`}
            >
              {appearance.notice.text}
            </span>
          )}
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
        {/* Dual-Column Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-[var(--mac-divider)] overflow-y-auto md:overflow-hidden mac-scrollbar">
          {/* LEFT PANE: Appearance, Size & Shell / Icon Base Props */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar">
            {/* Live Preview Card */}
            {isWidget || isFolder ? (
              <div className="rounded-2xl p-4 bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-900 flex items-center justify-between gap-4">
                <div
                  className={`flex-1 p-3.5 transition-all flex items-center gap-3 ${
                    previewShellFrameless ? '' : 'border border-white/25 shadow-lg'
                  } ${previewShellGlass && !previewShellFrameless ? 'backdrop-blur-md' : ''}`}
                  style={{
                    borderRadius: `${previewShellRadius}px`,
                    backgroundColor: previewShellFrameless
                      ? 'transparent'
                      : previewShellTint
                        ? previewShellTint
                        : `rgba(255, 255, 255, ${Math.max(0.12, previewShellOpacity * 0.22)})`,
                  }}
                >
                  <div
                    className="w-11 h-11 rounded-xl flex items-center justify-center text-white shadow shrink-0"
                    style={{
                      background:
                        widgetEntry?.accentGradient ??
                        'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
                    }}
                  >
                    {isFolder ? <Folder className="w-5 h-5" /> : <Blocks className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0 flex-1 text-white">
                    <div className="text-sm font-semibold truncate">
                      {appearance.name.trim() || item.name}
                    </div>
                    <div className="text-[11px] text-white/75 truncate mt-0.5">
                      {isFolder
                        ? `包含 ${item.children?.length ?? 0} 个项目 · 尺寸 ${appearance.size}`
                        : `${widgetEntry?.description ?? '桌面组件'} · 尺寸 ${appearance.size}`}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-mac p-3.5 flex items-center gap-4">
                <div
                  className="w-14 h-14 shrink-0 overflow-hidden flex items-center justify-center shadow-md transition-all"
                  style={{
                    borderRadius: `${iconBorderRadius}px`,
                    backgroundColor:
                      appearance.bgColor === 'transparent' ? 'transparent' : appearance.bgColor,
                  }}
                >
                  {appearance.safePreviewIconSrc ? (
                    <img
                      src={appearance.safePreviewIconSrc}
                      alt={appearance.name}
                      className="w-[72%] h-[72%] object-contain"
                      onError={appearance.handlePreviewImageError}
                    />
                  ) : (
                    <span className="text-base font-bold text-white select-none">
                      {appearance.iconText.trim() ||
                        getFallbackIconText(appearance.name, appearance.url)}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
                      {appearance.name || '未命名图标'}
                    </span>
                    {currentIconifyId && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#1890ff]/12 text-[#1890ff] shrink-0">
                        {currentIconifyId}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] truncate mt-0.5">
                    {isLink
                      ? appearance.url || 'https://...'
                      : item.description || '内置系统工具磁贴'}
                  </div>
                </div>
                {appearance.icon.trim() && (
                  <button
                    type="button"
                    title="清除图标图片，改用纯文字徽标"
                    onClick={appearance.handleClearIcon}
                    className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            {/* Shared Appearance Fields for Link / System / Tool, or Name + Size for Widget / Folder */}
            {isWidget || isFolder ? (
              <>
                <div className="space-y-1">
                  <label
                    htmlFor={widgetNameInputId}
                    className="text-xs font-medium text-[var(--mac-text-primary)]"
                  >
                    名称 *
                  </label>
                  <input
                    id={widgetNameInputId}
                    type="text"
                    value={appearance.name}
                    onChange={(e) => appearance.setName(e.target.value)}
                    placeholder="输入磁贴显示名称"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                  />
                </div>
                {!editingItem.folderId && (
                  <TileSizeSelector
                    value={appearance.size}
                    sizes={supportedSizes}
                    onChange={appearance.setSize}
                  />
                )}
              </>
            ) : (
              <IconAppearanceEditor
                layout="edit"
                name={appearance.name}
                onNameChange={appearance.setName}
                showUrlField={isLink}
                url={appearance.url}
                onUrlChange={appearance.setUrl}
                fetchingIcon={appearance.fetchingIcon}
                onFetchIcon={() => void appearance.handleFetchIcon()}
                icon={appearance.icon}
                iconSourceDisplay={appearance.iconSourceDisplay}
                isCompactIcon={appearance.isCompactIcon}
                onIconUrlChange={appearance.handleIconUrlChange}
                uploadingIcon={appearance.uploadingIcon}
                onLocalIconUpload={(e) => void appearance.handleLocalIconUpload(e)}
                iconText={appearance.iconText}
                onIconTextChange={appearance.setIconText}
                bgColor={appearance.bgColor}
                onBgColorChange={appearance.setBgColor}
                showSizeSelector={!editingItem.folderId}
                size={appearance.size}
                supportedSizes={supportedSizes}
                onSizeChange={appearance.setSize}
                showIconifyHint
              />
            )}

            {/* Widget Shell Style Config in Left Pane */}
            {isWidget && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
                    卡片外壳材质 (Shell)
                  </span>
                  {shellEnabled ? (
                    <button
                      type="button"
                      onClick={handleResetShell}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1890ff] hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复跟随全局设置
                    </button>
                  ) : (
                    <span className="text-[11px] text-[var(--mac-text-secondary)]">
                      当前跟随全局设置
                    </span>
                  )}
                </div>
                <SchemaConfigForm
                  schema={SHELL_CONFIG_SCHEMA}
                  values={shellValues}
                  onChange={handleShellChange}
                  onResetDefaults={handleResetShell}
                />
              </div>
            )}
          </div>

          {/* RIGHT PANE: Widget Schema Config OR Iconify Picker OR Folder Shell */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar bg-black/[0.015] dark:bg-white/[0.015]">
            {isWidget ? (
              <SchemaConfigForm
                title={`${widgetEntry?.name ?? '组件'}实例专属配置`}
                schema={widgetEntry ? getWidgetConfigSchema(widgetEntry.type) : []}
                values={configState}
                onChange={(patch) => setConfigState((prev) => ({ ...prev, ...patch }))}
                onResetDefaults={() => setConfigState({ ...(widgetEntry?.defaultConfig ?? {}) })}
                emptyText="该小组件开箱即用，无需额外实例参数配置"
              />
            ) : isFolder ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
                    文件夹外壳样式覆盖
                  </span>
                  {shellEnabled ? (
                    <button
                      type="button"
                      onClick={handleResetShell}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1890ff] hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复跟随全局
                    </button>
                  ) : (
                    <span className="text-[11px] text-[var(--mac-text-secondary)]">
                      跟随全局图标圆角与透明度
                    </span>
                  )}
                </div>
                <SchemaConfigForm
                  schema={SHELL_CONFIG_SCHEMA}
                  values={shellValues}
                  onChange={handleShellChange}
                  onResetDefaults={handleResetShell}
                />
              </div>
            ) : (
              <IconifyPickerPanel
                initialIconifyId={currentIconifyId}
                initialColor={currentIconifyColor}
                previewBgColor={appearance.bgColor}
                onPreviewBgColorChange={appearance.setBgColor}
                onSelect={appearance.handleSelectIconify}
              />
            )}
          </div>
        </div>

        {/* Footer */}
        <footer className="shrink-0 px-5 py-3.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-3 mac-window-content">
          <button
            type="button"
            onClick={handleDelete}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除此项
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer"
            >
              保存修改
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};

export const EditItemModal: React.FC<EditItemModalProps> = ({ open, onClose }) => {
  const editingItem = useModalStore((s) => s.editingItem);
  const pages = useDesktopStore((s) => s.pages);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const liveItem = useMemo(() => {
    if (!editingItem) return null;
    return findLatestItem(pages, editingItem.item.id, editingItem.item);
  }, [editingItem, pages]);

  if (!open || !editingItem || !liveItem) return null;

  return (
    <EditItemModalForm
      key={editingItem.item.id}
      open={open}
      onClose={onClose}
      editingItem={editingItem}
      item={liveItem}
      iconBorderRadius={iconBorderRadius}
      isAuthenticated={isAuthenticated}
      onUpdateItem={updateItem}
      onRemoveItem={removeItem}
    />
  );
};
