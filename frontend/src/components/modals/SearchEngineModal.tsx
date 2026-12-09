import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { Search, Check, Plus, Trash2, Wand2, Loader2, AlertCircle } from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import { getFaviconUrl, normalizeUrl } from '@/utils/layout';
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
  const removeCustomSearchEngine = useDesktopStore((s) => s.removeCustomSearchEngine);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [icon, setIcon] = useState('');
  const [fetching, setFetching] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const engineNameInputId = useId();
  const engineUrlInputId = useId();
  const engineIconInputId = useId();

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

    const created = addCustomSearchEngine({
      name: trimmedName,
      url: normalized,
      icon: safeIcon || undefined,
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

    setName('');
    setUrl('');
    setIcon('');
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
          <Search className="w-4 h-4 text-[#1890ff]" />
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">搜索引擎管理</h2>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#1890ff]/12 text-[#1890ff]">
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

        {/* Preset & Custom Engine Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
          {searchEngines.map((engine) => {
            const active = engine.enabled;
            return (
              <div
                key={engine.id}
                onClick={() => handleToggle(engine.id, active)}
                className={`group relative flex items-center gap-2.5 px-3 py-2.5 rounded-xl border transition-all cursor-pointer select-none ${
                  active
                    ? 'border-[#1890ff] bg-[#1890ff]/10 shadow-sm'
                    : 'border-[var(--mac-card-border)] bg-mac hover:border-[#1890ff]/50'
                }`}
              >
                <FaviconBadge
                  src={engine.icon}
                  name={engine.name}
                  url={engine.url}
                  sizeClass="w-7 h-7"
                  roundedClass="rounded-lg"
                  textClass="text-[10px] font-bold"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--mac-text-primary)] truncate">
                    {engine.name}
                  </div>
                  {engine.isCustom && <div className="text-[10px] text-[#1890ff]">自定义</div>}
                </div>

                {engine.isCustom && (
                  <button
                    type="button"
                    title="删除自定义搜索引擎"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeCustomSearchEngine(engine.id);
                    }}
                    className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}

                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                    active
                      ? 'bg-[#1890ff] text-white'
                      : 'border border-black/20 dark:border-white/25 bg-white/50 dark:bg-white/5'
                  }`}
                >
                  {active && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>
            );
          })}
        </div>

        {/* Add Custom Search Engine Form */}
        <form onSubmit={handleAddCustom} className="bg-mac p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              添加自定义搜索引擎
            </div>
            <span className="text-[11px] text-[var(--mac-text-secondary)]">
              搜索关键词占位符请使用{' '}
              <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10">{'{query}'}</code>
            </span>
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
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
            </div>

            <div className="sm:col-span-5 space-y-1">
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
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
            </div>

            <div className="sm:col-span-4 space-y-1">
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
                  className="flex-1 min-w-0 px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
                <button
                  type="button"
                  disabled={fetching}
                  onClick={() => void handleFetchIcon()}
                  className="px-2.5 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {fetching ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  获取图标
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              添加搜索引擎
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
