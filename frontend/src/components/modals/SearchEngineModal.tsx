import type React from 'react';
import { useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { SearchEngine } from '@/types';
import { getFaviconUrl, normalizeUrl } from '@/utils/layout';
import { getEffectiveEngineBang } from '@/utils/omniCommands';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { FaviconBadge, MacCloseButton, ModalShell } from './ModalShell';

const MAX_ENABLED_ENGINES = 8;

export interface SearchEngineModalProps {
  open: boolean;
  onClose: () => void;
}

export const SearchEngineModal: React.FC<SearchEngineModalProps> = ({ open, onClose }) => {
  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const toggleSearchEngine = useDesktopStore((s) => s.toggleSearchEngine);
  const addCustomSearchEngine = useDesktopStore((s) => s.addCustomSearchEngine);
  const updateSearchEngine = useDesktopStore((s) => s.updateSearchEngine);
  const reorderSearchEngines = useDesktopStore((s) => s.reorderSearchEngines);
  const removeCustomSearchEngine = useDesktopStore((s) => s.removeCustomSearchEngine);

  const [editingEngineId, setEditingEngineId] = useState<string | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [icon, setIcon] = useState('');
  const [bang, setBang] = useState('');
  const [fetching, setFetching] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const engineNameInputId = useId();
  const engineUrlInputId = useId();
  const engineIconInputId = useId();
  const engineBangInputId = useId();

  const resetForm = () => {
    setEditingEngineId(null);
    setName('');
    setUrl('');
    setIcon('');
    setBang('');
  };

  const startEditEngine = (engine: SearchEngine) => {
    setEditingEngineId(engine.id);
    setName(engine.name);
    setUrl(engine.url);
    setIcon(engine.icon ?? '');
    setBang(engine.bang ?? '');
    setNotice(null);
  };

  const enabledCount = useMemo(
    () => searchEngines.filter((e) => e.enabled).length,
    [searchEngines],
  );

  const handleToggle = (engineId: string, currentlyEnabled: boolean) => {
    setNotice(null);
    if (currentlyEnabled && enabledCount <= 1) {
      setNotice({ type: 'err', text: '最少需保留 1 种已启用的搜索引擎' });
      return;
    }
    if (!currentlyEnabled && enabledCount >= MAX_ENABLED_ENGINES) {
      setNotice({
        type: 'err',
        text: `最多只能同时启用 ${MAX_ENABLED_ENGINES} 种搜索引擎，请先取消其他引擎`,
      });
      return;
    }
    toggleSearchEngine(engineId, !currentlyEnabled);
  };

  const handleFetchIcon = async () => {
    const cleanUrl = url.replace(/\{query\}/gi, 'test');
    const normalized = sanitizeHttpUrl(normalizeUrl(cleanUrl), false);
    if (!normalized) {
      setNotice({ type: 'err', text: '请先填写合法的 HTTP / HTTPS 搜索 URL 后再获取图标' });
      return;
    }
    setFetching(true);
    setNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.icon) setIcon(info.icon);
      if (info.title && !name.trim()) setName(info.title.slice(0, 12));
      setNotice({ type: 'ok', text: '已自动获取网站图标' });
    } catch {
      const fallback = getFaviconUrl(normalized);
      if (fallback) setIcon(fallback);
      setNotice({ type: 'ok', text: '已填充默认网站 Favicon 链接' });
    } finally {
      setFetching(false);
    }
  };

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      setNotice({ type: 'err', text: '请输入搜索引擎名称' });
      return;
    }
    if (!trimmedUrl) {
      setNotice({ type: 'err', text: '请输入搜索 URL' });
      return;
    }
    const normalized = normalizeUrl(trimmedUrl);
    if (!normalized.includes('{query}')) {
      setNotice({
        type: 'err',
        text: '搜索 URL 必须包含 {query} 占位符，例如 https://example.com/search?q={query}',
      });
      return;
    }
    const probeUrl = sanitizeHttpUrl(normalized.replace(/\{query\}/g, 'webdesk'), false);
    if (!probeUrl) {
      setNotice({
        type: 'err',
        text: '搜索 URL 无效或不受支持，仅允许合法的 HTTP / HTTPS 地址',
      });
      return;
    }
    const trimmedIcon = icon.trim();
    const safeIcon = trimmedIcon ? sanitizeHttpUrl(trimmedIcon, true) : getFaviconUrl(probeUrl);
    if (trimmedIcon && !safeIcon) {
      setNotice({
        type: 'err',
        text: '图标 URL 无效或不受支持，请使用安全的 HTTP / HTTPS 或图片地址',
      });
      return;
    }

    const trimmedBang = bang
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 12);

    if (editingEngineId) {
      updateSearchEngine(editingEngineId, {
        name: trimmedName,
        url: normalized,
        icon: safeIcon || undefined,
        bang: trimmedBang,
      });
      setNotice({ type: 'ok', text: `已保存搜索引擎「${trimmedName}」的修改` });
      resetForm();
      return;
    }

    const created = addCustomSearchEngine({
      name: trimmedName,
      url: normalized,
      icon: safeIcon || undefined,
      bang: trimmedBang || undefined,
    });

    if (enabledCount >= MAX_ENABLED_ENGINES) {
      // Keep within 8 enabled limit by disabling the newly added one until user toggles
      toggleSearchEngine(created.id, false);
      setNotice({
        type: 'ok',
        text: `已添加「${trimmedName}」，当前已达 8 个上限，请取消其他引擎后勾选启用`,
      });
    } else {
      setNotice({ type: 'ok', text: `已添加并启用自定义搜索引擎「${trimmedName}」` });
    }

    resetForm();
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="搜索引擎管理"
      className="w-[820px] max-w-[95vw] max-h-[86vh] mac-window-content flex flex-col"
    >
      {/* Header */}
      <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--p-c)]" />
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">搜索引擎管理</h2>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--p-c)]/12 text-[var(--p-c)]">
            已启用 {enabledCount} / {MAX_ENABLED_ENGINES}
          </span>
          <span className="hidden sm:inline text-xs text-[var(--mac-text-secondary)]">
            最少添加 1 种，最多添加 8 种
          </span>
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-5">
        {notice && (
          <div
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-2 ${
              notice.type === 'ok'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
            }`}
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{notice.text}</span>
          </div>
        )}

        {/* Preset & Custom Engine Grid (supports drag reorder, up/down reorder & inline edit) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
          {searchEngines.map((engine, index) => {
            const active = engine.enabled;
            const effectiveBang = getEffectiveEngineBang(engine);
            const isEditing = editingEngineId === engine.id;
            return (
              <div
                key={engine.id}
                draggable
                onDragStart={(e) => {
                  setDraggingIndex(index);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(index));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverIndex !== index) setDragOverIndex(index);
                }}
                onDragLeave={() => {
                  if (dragOverIndex === index) setDragOverIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const fromIdx =
                    draggingIndex ?? Number.parseInt(e.dataTransfer.getData('text/plain'), 10);
                  if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx !== index) {
                    reorderSearchEngines(fromIdx, index);
                  }
                  setDraggingIndex(null);
                  setDragOverIndex(null);
                }}
                onDragEnd={() => {
                  setDraggingIndex(null);
                  setDragOverIndex(null);
                }}
                role="button"
                tabIndex={0}
                onClick={() => handleToggle(engine.id, active)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleToggle(engine.id, active);
                  }
                }}
                className={`group relative flex items-center gap-2 px-2.5 py-2.5 rounded-xl border transition-all cursor-pointer select-none ${
                  isEditing
                    ? 'border-amber-500 bg-amber-500/10 ring-1 ring-amber-500/40'
                    : dragOverIndex === index && draggingIndex !== index
                      ? 'border-[var(--p-c)] bg-[var(--p-c)]/20 scale-[1.01]'
                      : active
                        ? 'border-[var(--p-c)] bg-[var(--p-c)]/10 shadow-sm'
                        : 'border-[var(--mac-card-border)] bg-mac hover:border-[var(--p-c)]/50'
                }`}
              >
                <GripVertical className="w-3.5 h-3.5 shrink-0 text-[var(--mac-text-secondary)]/55 cursor-grab" />
                <FaviconBadge
                  src={engine.icon}
                  name={engine.name}
                  url={engine.url}
                  sizeClass="w-7 h-7"
                  roundedClass="rounded-lg"
                  textClass="text-[10px] font-bold"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-[var(--mac-text-primary)] truncate">
                      {engine.name}
                    </span>
                    {effectiveBang && (
                      <span
                        title={`在搜索栏输入「${effectiveBang} 关键词」快速切换`}
                        className="shrink-0 rounded bg-black/8 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-[var(--p-c)] dark:bg-white/12"
                      >
                        {effectiveBang}
                      </span>
                    )}
                  </div>
                  {engine.isCustom && <div className="text-[10px] text-[var(--p-c)]">自定义</div>}
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="上移"
                    aria-label={`上移 ${engine.name}`}
                    disabled={index === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      reorderSearchEngines(index, index - 1);
                    }}
                    className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:bg-black/8 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="下移"
                    aria-label={`下移 ${engine.name}`}
                    disabled={index === searchEngines.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      reorderSearchEngines(index, index + 1);
                    }}
                    className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:bg-black/8 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="编辑搜索引擎"
                    aria-label={`编辑 ${engine.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      startEditEngine(engine);
                    }}
                    className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  {engine.isCustom && (
                    <button
                      type="button"
                      title="删除自定义搜索引擎"
                      aria-label={`删除 ${engine.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (editingEngineId === engine.id) resetForm();
                        removeCustomSearchEngine(engine.id);
                      }}
                      className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                    active
                      ? 'bg-[var(--p-c)] text-white'
                      : 'border border-black/20 dark:border-white/25 bg-white/50 dark:bg-white/5'
                  }`}
                >
                  {active && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>
            );
          })}
        </div>

        {/* Add / Edit Search Engine Form */}
        <form onSubmit={handleAddCustom} className="bg-mac p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              {editingEngineId ? '编辑搜索引擎' : '添加自定义搜索引擎'}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--mac-text-secondary)]">
                占位符{' '}
                <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10">
                  {'{query}'}
                </code>
                {' · '}短前缀如{' '}
                <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10">g 关键词</code>
              </span>
              {editingEngineId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--mac-text-secondary)] hover:bg-black/8 dark:hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>取消编辑</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-3 space-y-1">
              <label
                htmlFor={engineNameInputId}
                className="text-[11px] font-medium text-[var(--mac-text-secondary)]"
              >
                网址名称 *
              </label>
              <input
                id={engineNameInputId}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：NPM"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
            </div>

            <div className="sm:col-span-4 space-y-1">
              <label
                htmlFor={engineUrlInputId}
                className="text-[11px] font-medium text-[var(--mac-text-secondary)]"
              >
                搜索 URL（含 {'{query}'}）*
              </label>
              <input
                id={engineUrlInputId}
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.npmjs.com/search?q={query}"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label
                htmlFor={engineBangInputId}
                className="text-[11px] font-medium text-[var(--mac-text-secondary)]"
              >
                Bang 前缀（可选）
              </label>
              <input
                id={engineBangInputId}
                type="text"
                maxLength={12}
                value={bang}
                onChange={(e) => setBang(e.target.value)}
                placeholder="如 npm / g"
                className="w-full px-2.5 py-2 rounded-lg text-xs font-mono bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
            </div>

            <div className="sm:col-span-3 space-y-1">
              <label
                htmlFor={engineIconInputId}
                className="text-[11px] font-medium text-[var(--mac-text-secondary)]"
              >
                网址图标（可选）
              </label>
              <div className="flex gap-1.5">
                <input
                  id={engineIconInputId}
                  type="url"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="图标 URL"
                  className="flex-1 min-w-0 px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                />
                <button
                  type="button"
                  disabled={fetching}
                  onClick={() => void handleFetchIcon()}
                  className="px-2.5 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {fetching ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  获取
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer shadow-sm"
            >
              {editingEngineId ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              {editingEngineId ? '保存修改' : '添加搜索引擎'}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
