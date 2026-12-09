import type React from 'react';
import { useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Upload,
  Download,
  Folder,
  Link2,
  FileJson,
  FileCode2,
  Check,
  AlertCircle,
  PlusSquare,
  Layers,
  Chrome,
  Loader2,
} from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import {
  BOOKMARK_IMPORT_WARN_COUNT,
  MAX_BOOKMARK_HTML_BYTES,
  downloadTextFile,
  exportConfigToJson,
  exportToNetscapeBookmarks,
  parseNetscapeBookmarks,
} from '@/utils/bookmarks';
import { isChromeExtension } from '@/utils/extensionBridge';
import { readChromeBookmarks, requestExtensionPermission } from '@/utils/extensionOptionalApis';
import { MacCloseButton, ModalShell } from './ModalShell';

export interface BookmarksModalProps {
  open: boolean;
  onClose: () => void;
}

export const BookmarksModal: React.FC<BookmarksModalProps> = ({ open, onClose }) => {
  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const addPage = useDesktopStore((s) => s.addPage);
  const addItemsToDesktop = useDesktopStore((s) => s.addItemsToDesktop);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);

  const [parsedItems, setParsedItems] = useState<DesktopItem[] | null>(null);
  const [sourceFilename, setSourceFilename] = useState<string>('');
  const [newPageName, setNewPageName] = useState<string>('导入书签');
  const [dragging, setDragging] = useState(false);
  const [readingChrome, setReadingChrome] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inExtension = isChromeExtension();

  const summary = useMemo(() => {
    if (!parsedItems) return null;
    let folderCount = 0;
    let linkCount = 0;
    for (const item of parsedItems) {
      if (item.type === 'folder') {
        folderCount += 1;
        linkCount += item.children?.length ?? 0;
      } else if (item.type === 'link') {
        linkCount += 1;
      }
    }
    return { folderCount, linkCount, topLevelCount: parsedItems.length };
  }, [parsedItems]);

  const handleReadChromeBookmarks = async () => {
    // CRITICAL: Invoke chrome.permissions.request synchronously on the click call stack
    // before any `await` so Transient User Activation is strictly preserved.
    const permissionPromise = requestExtensionPermission('bookmarks');
    setReadingChrome(true);
    setNotice(null);
    try {
      const granted = await permissionPromise;
      if (!granted) {
        setNotice({
          type: 'err',
          text: '未获得书签读取权限。请在浏览器授权弹窗中点击「允许」，或改用下方 HTML 书签文件导入。',
        });
        return;
      }
      const items = await readChromeBookmarks();
      if (items.length === 0) {
        setNotice({
          type: 'err',
          text: '未在 Chrome 书签中读取到有效的 HTTP/HTTPS 链接',
        });
        setParsedItems(null);
        return;
      }
      setParsedItems(items);
      setSourceFilename('Chrome 浏览器书签');
      setNewPageName('Chrome 书签');
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '读取 Chrome 书签失败',
      });
    } finally {
      setReadingChrome(false);
    }
  };

  const handleFileRead = async (file: File) => {
    setNotice(null);
    if (!/\.(html?|htm)$/i.test(file.name) && !file.type.includes('html')) {
      setNotice({ type: 'err', text: '请选择浏览器导出的 .html 书签文件' });
      return;
    }
    if (file.size > MAX_BOOKMARK_HTML_BYTES) {
      const maxMb = Math.round(MAX_BOOKMARK_HTML_BYTES / (1024 * 1024));
      setNotice({
        type: 'err',
        text: `书签文件体积超过 ${maxMb}MB 上限，请精简书签后再导入`,
      });
      setParsedItems(null);
      return;
    }
    try {
      const html = await file.text();
      const items = parseNetscapeBookmarks(html);
      if (items.length === 0) {
        setNotice({
          type: 'err',
          text: '未在文件中识别到有效的 HTTP/HTTPS 书签，请确认是否为标准书签 HTML 文件',
        });
        setParsedItems(null);
        return;
      }
      setParsedItems(items);
      setSourceFilename(file.name);
      const base = file.name.replace(/\.(html?|htm)$/i, '').slice(0, 16);
      setNewPageName(base || '导入书签');
    } catch {
      setNotice({ type: 'err', text: '解析书签文件失败，请检查文件编码是否为 UTF-8' });
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileRead(file);
    }
  };

  const handleImport = (mode: 'newPage' | 'mergeCurrent') => {
    if (!parsedItems || parsedItems.length === 0) return;

    const targetPageIndex =
      mode === 'newPage' ? addPage(newPageName.trim() || '导入书签') : currentPage;

    addItemsToDesktop(parsedItems, targetPageIndex);

    setNotice({
      type: 'ok',
      text:
        mode === 'newPage'
          ? `已创建新分页「${newPageName.trim() || '导入书签'}」并导入 ${summary?.linkCount ?? 0} 条书签`
          : `已成功将 ${summary?.linkCount ?? 0} 条书签合并到当前桌面页`,
    });
    setParsedItems(null);
    setSourceFilename('');
  };

  const handleExportHtml = () => {
    const html = exportToNetscapeBookmarks(pages);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`webdesk-bookmarks-${stamp}.html`, html, 'text/html;charset=utf-8');
    setNotice({
      type: 'ok',
      text: '已导出标准 Netscape HTML 书签文件，可直接导入 Chrome / Edge / Firefox',
    });
  };

  const handleExportJson = () => {
    const json = exportConfigToJson(getDesktopConfig());
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`webdesk-config-${stamp}.json`, json, 'application/json;charset=utf-8');
    setNotice({ type: 'ok', text: '已导出 WebDesk 完整配置 JSON 备份文件' });
  };

  const totalCurrentLinks = useMemo(() => {
    let count = 0;
    for (const p of pages) {
      for (const it of p.items) {
        if (it.type === 'link') count += 1;
        if (it.type === 'folder' && it.children) {
          count += it.children.filter((c) => c.type === 'link').length;
        }
      }
    }
    return count;
  }, [pages]);

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="书签导入与导出"
      className="w-[740px] max-w-[95vw] max-h-[86vh] mac-window-content flex flex-col"
    >
      <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bookmark className="w-4 h-4 text-[#1890ff]" />
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">
            浏览器书签导入 / 导出
          </h2>
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-5">
        {notice && (
          <div
            className={`px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 ${
              notice.type === 'ok'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
            }`}
          >
            {notice.type === 'ok' ? (
              <Check className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Chrome Extension Direct Bookmark Sync Card */}
        {inExtension && (
          <section className="rounded-xl p-4 bg-gradient-to-r from-[#1890ff]/14 via-indigo-500/10 to-sky-500/12 border border-[#1890ff]/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#1890ff] text-white flex items-center justify-center shrink-0 shadow-sm">
                <Chrome className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                  一键直接读取 Chrome 书签
                </div>
                <p className="text-xs text-[var(--mac-text-secondary)] mt-0.5">
                  按需授权书签读取权限后，无需导出 HTML 文件，直接读取浏览器书签目录并预览批量导入。
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={readingChrome}
              onClick={() => void handleReadChromeBookmarks()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors cursor-pointer disabled:opacity-60 shrink-0"
            >
              {readingChrome ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Chrome className="w-3.5 h-3.5" />
              )}
              {readingChrome ? '读取中...' : '一键直接读取 Chrome 书签'}
            </button>
          </section>
        )}

        {/* Import Section */}
        <section className="bg-mac p-4 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-[var(--mac-text-primary)]">
              从 Chrome / Edge / Firefox 导入 HTML 书签
            </h3>
            <p className="text-xs text-[var(--mac-text-secondary)] mt-0.5">
              在浏览器书签管理器中选择「导出书签」得到 .html
              文件，拖入下方即可自动识别文件夹与网站图标。
            </p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-7 text-center transition-all cursor-pointer flex flex-col items-center gap-2 ${
              dragging
                ? 'border-[#1890ff] bg-[#1890ff]/10 scale-[1.01]'
                : 'border-[var(--mac-card-border)] hover:border-[#1890ff]/60 bg-white/45 dark:bg-white/5'
            }`}
          >
            <div className="w-11 h-11 rounded-2xl bg-[#1890ff]/12 text-[#1890ff] flex items-center justify-center">
              <Upload className="w-5 h-5" />
            </div>
            <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
              拖拽 .html 书签文件到此处，或点击选择文件
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">
              纯浏览器本地解析，无需上传服务器，安全快速
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".html,.htm,text/html"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleFileRead(file);
            }}
            className="hidden"
          />

          {/* Preview parsed bookmarks */}
          {parsedItems && summary && (
            <div className="rounded-xl p-4 bg-white/75 dark:bg-white/8 border border-[#1890ff]/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                  解析成功：{sourceFilename}
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300 font-medium">
                    <Folder className="w-3.5 h-3.5" />
                    {summary.folderCount} 个文件夹
                  </span>
                  <span className="inline-flex items-center gap-1 text-[#1890ff] font-medium">
                    <Link2 className="w-3.5 h-3.5" />
                    {summary.linkCount} 条网站链接
                  </span>
                </div>
              </div>

              {/* Large bookmark volume warning */}
              {summary.linkCount >= BOOKMARK_IMPORT_WARN_COUNT && (
                <div className="px-3 py-2 rounded-lg text-[11px] bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/30 flex items-start gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
                  <span>
                    本次解析共包含 {summary.linkCount} 条书签（已自动对超大内嵌图标降级为在线
                    Favicon 以防超出浏览器存储配额），建议作为新分页导入或分批整理。
                  </span>
                </div>
              )}

              {/* Sample chips */}
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto mac-scrollbar">
                {parsedItems.slice(0, 24).map((it) => (
                  <span
                    key={it.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] bg-black/6 dark:bg-white/10 text-[var(--mac-text-primary)]"
                  >
                    {it.type === 'folder' ? (
                      <Folder className="w-3 h-3 text-amber-500" />
                    ) : (
                      <Link2 className="w-3 h-3 text-[#1890ff]" />
                    )}
                    <span className="max-w-[140px] truncate">{it.name}</span>
                    {it.type === 'folder' && (
                      <span className="text-[10px] text-[var(--mac-text-secondary)]">
                        ({it.children?.length ?? 0})
                      </span>
                    )}
                  </span>
                ))}
                {parsedItems.length > 24 && (
                  <span className="text-[11px] text-[var(--mac-text-secondary)] px-1">
                    等共 {parsedItems.length} 项...
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-[var(--mac-divider)]">
                <input
                  type="text"
                  value={newPageName}
                  onChange={(e) => setNewPageName(e.target.value)}
                  placeholder="新分页名称"
                  className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
                <button
                  type="button"
                  onClick={() => handleImport('newPage')}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer shrink-0"
                >
                  <PlusSquare className="w-3.5 h-3.5" />
                  作为新页面导入
                </button>
                <button
                  type="button"
                  onClick={() => handleImport('mergeCurrent')}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                >
                  <Layers className="w-3.5 h-3.5" />
                  合并到当前页
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Export Section */}
        <section className="bg-mac p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--mac-text-primary)]">
              导出当前桌面数据
            </h3>
            <p className="text-xs text-[var(--mac-text-secondary)] mt-0.5">
              当前桌面共 {pages.length} 个分页、{totalCurrentLinks} 个网站快捷方式，随时可无损迁出。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleExportHtml}
              className="flex items-center gap-3 p-3.5 rounded-xl bg-white/75 dark:bg-white/8 border border-[var(--mac-card-border)] hover:border-[#1890ff] transition-all text-left cursor-pointer group"
            >
              <div className="w-10 h-10 rounded-xl bg-blue-500/15 text-[#1890ff] flex items-center justify-center shrink-0">
                <FileCode2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)] group-hover:text-[#1890ff] transition-colors">
                  导出为标准 HTML 书签
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                  兼容 Chrome / Edge / Firefox / Safari 导入
                </div>
              </div>
              <Download className="w-4 h-4 text-[var(--mac-text-secondary)] group-hover:text-[#1890ff]" />
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              className="flex items-center gap-3 p-3.5 rounded-xl bg-white/75 dark:bg-white/8 border border-[var(--mac-card-border)] hover:border-[#1890ff] transition-all text-left cursor-pointer group"
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <FileJson className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)] group-hover:text-[#1890ff] transition-colors">
                  导出为完整 JSON 备份
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                  含壁纸、小组件、搜索引擎与个性化外观配置
                </div>
              </div>
              <Download className="w-4 h-4 text-[var(--mac-text-secondary)] group-hover:text-[#1890ff]" />
            </button>
          </div>
        </section>
      </div>
    </ModalShell>
  );
};
