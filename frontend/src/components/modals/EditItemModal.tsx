import type React from 'react';
import { useCallback, useId, useMemo, useState } from 'react';
import { Blocks, Folder, Pencil, Trash2, Wrench } from 'lucide-react';
import { useI18n } from '@/i18n';
import { getWidgetConfigSchema } from '@/registry/widgetConfigSchemas';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore, type EditingItemTarget } from '@/store/useModalStore';
import type { DesktopItem, ItemSize } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { ITEM_SIZES, getFallbackColor, getFallbackIconText, normalizeUrl } from '@/utils/layout';
import { MacCloseButton, ModalShell } from './ModalShell';
import { SchemaConfigForm } from './SchemaConfigForm';
import {
  IconItemPreviewCard,
  ShellOverrideSection,
  WidgetOrFolderPreviewCard,
} from './edit-item/EditItemPreviewCards';
import { WeatherConfigPanel } from './edit-item/WeatherConfigPanel';
import { WeatherLivePreviewCard } from './edit-item/WeatherLivePreviewCard';
import {
  buildTileShellPatch,
  findLatestItem,
  shellToFormValues,
} from './edit-item/editItemHelpers';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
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
  const { t, locale } = useI18n();
  const isFolder = item.type === 'folder';
  const isWidget = item.type === 'widget';
  const isWeatherWidget = isWidget && item.widgetType === 'weather';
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
    if (
      isWeatherWidget &&
      configState.clickAction === 'external' &&
      configState.externalProvider === 'custom' &&
      typeof configState.externalUrl === 'string' &&
      configState.externalUrl.trim()
    ) {
      const probe = configState.externalUrl
        .trim()
        .replace(/\{city\}/g, 'Shanghai')
        .replace(/\{lat\}/g, '31.23')
        .replace(/\{lon\}/g, '121.47');
      if (!sanitizeHttpUrl(probe, false)) {
        appearance.setNotice({
          type: 'err',
          text: '天气自定义外链仅支持合法的 http:// 或 https:// 链接',
        });
        return;
      }
    }

    const prunedConfig: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(configState)) {
      if (v !== undefined) {
        prunedConfig[k] = v;
      }
    }
    const cleanedConfig = Object.keys(prunedConfig).length > 0 ? prunedConfig : undefined;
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
    ? `${t('editItem.titleWidget')} · ${widgetEntry?.name ?? item.name}`
    : locale === 'en-US'
      ? t('editItem.title')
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
            <Blocks className="w-4 h-4 text-[var(--p-c)] shrink-0" />
          ) : isFolder ? (
            <Folder className="w-4 h-4 text-[var(--p-c)] shrink-0" />
          ) : isSystemOrTool ? (
            <Wrench className="w-4 h-4 text-[var(--p-c)] shrink-0" />
          ) : (
            <Pencil className="w-4 h-4 text-[var(--p-c)] shrink-0" />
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

      <form
        noValidate
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) {
            e.preventDefault();
          }
        }}
        className="flex-1 min-h-0 flex flex-col"
      >
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-[var(--mac-divider)] overflow-y-auto md:overflow-hidden mac-scrollbar">
          {/* LEFT PANE */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar">
            {isWeatherWidget ? (
              <WeatherLivePreviewCard
                item={item}
                displayName={appearance.name.trim()}
                size={appearance.size}
                configState={configState}
                shellRadius={previewShellRadius}
                shellOpacity={previewShellOpacity}
                shellFrameless={previewShellFrameless}
                shellGlass={previewShellGlass}
                shellTint={previewShellTint}
              />
            ) : isWidget || isFolder ? (
              <WidgetOrFolderPreviewCard
                isFolder={isFolder}
                item={item}
                displayName={appearance.name.trim()}
                size={appearance.size}
                widgetAccentGradient={widgetEntry?.accentGradient}
                widgetDescription={widgetEntry?.description}
                shellRadius={previewShellRadius}
                shellOpacity={previewShellOpacity}
                shellFrameless={previewShellFrameless}
                shellGlass={previewShellGlass}
                shellTint={previewShellTint}
              />
            ) : (
              <IconItemPreviewCard
                name={appearance.name}
                url={appearance.url}
                isLink={isLink}
                description={item.description}
                iconBorderRadius={iconBorderRadius}
                bgColor={appearance.bgColor}
                safePreviewIconSrc={appearance.safePreviewIconSrc}
                iconText={appearance.iconText}
                hasIconValue={Boolean(appearance.icon.trim())}
                currentIconifyId={currentIconifyId}
                onPreviewImageError={appearance.handlePreviewImageError}
                onClearIcon={appearance.handleClearIcon}
              />
            )}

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
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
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
                showSizeSelector={!editingItem.folderId && editingItem.pageIndex !== -1}
                size={appearance.size}
                supportedSizes={supportedSizes}
                onSizeChange={appearance.setSize}
                showIconifyHint
              />
            )}

            {isWidget && (
              <ShellOverrideSection
                title="卡片外壳材质 (Shell)"
                resetLabel="恢复跟随全局设置"
                defaultStatusText="当前跟随全局设置"
                shellEnabled={shellEnabled}
                shellValues={shellValues}
                onChange={handleShellChange}
                onReset={handleResetShell}
              />
            )}
          </div>

          {/* RIGHT PANE */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar bg-black/[0.015] dark:bg-white/[0.015]">
            {isWeatherWidget ? (
              <WeatherConfigPanel
                values={configState}
                onChange={(patch) => setConfigState((prev) => ({ ...prev, ...patch }))}
                onResetDefaults={() => setConfigState({ ...(widgetEntry?.defaultConfig ?? {}) })}
                shellOverridesBackground={previewShellFrameless || Boolean(previewShellTint)}
              />
            ) : isWidget ? (
              <SchemaConfigForm
                title={`${widgetEntry?.name ?? '组件'}实例专属配置`}
                schema={widgetEntry ? getWidgetConfigSchema(widgetEntry.type) : []}
                values={configState}
                onChange={(patch) => setConfigState((prev) => ({ ...prev, ...patch }))}
                onResetDefaults={() => setConfigState({ ...(widgetEntry?.defaultConfig ?? {}) })}
                emptyText="该小组件开箱即用，无需额外实例参数配置"
              />
            ) : isFolder ? (
              <ShellOverrideSection
                title="文件夹外壳样式覆盖"
                resetLabel="恢复跟随全局"
                defaultStatusText="跟随全局图标圆角与透明度"
                shellEnabled={shellEnabled}
                shellValues={shellValues}
                onChange={handleShellChange}
                onReset={handleResetShell}
              />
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
            {locale === 'en-US' ? t('common.delete') : '删除此项'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm cursor-pointer"
            >
              {locale === 'en-US' ? t('common.save') : '保存修改'}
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
  const dock = useDesktopStore((s) => s.dock);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const liveItem = useMemo(() => {
    if (!editingItem) return null;
    if (editingItem.pageIndex === -1) {
      const latestDock = dock.find((d) => d.id === editingItem.item.id);
      if (latestDock) {
        return {
          ...editingItem.item,
          ...latestDock,
          size: '1x1' as const,
        };
      }
      return editingItem.item;
    }
    return findLatestItem(pages, editingItem.item.id, editingItem.item);
  }, [dock, editingItem, pages]);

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
