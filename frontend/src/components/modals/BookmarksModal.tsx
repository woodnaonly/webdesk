import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Chrome,
  Download,
  FileCode2,
  FileJson,
  Filter,
  Folder,
  Layers,
  Link2,
  Loader2,
  PlusSquare,
  Upload,
} from 'lucide-react';
import type React from 'react';
import { useMemo, useRef, useState } from 'react';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import {
  BOOKMARK_IMPORT_WARN_COUNT,
  downloadTextFile,
  exportConfigToJson,
  exportToNetscapeBookmarks,
  MAX_BOOKMARK_HTML_BYTES,
  parseNetscapeBookmarks,
} from '@/utils/bookmarks';
import { canonicalizeExistingUrl, isChromeExtension } from '@/utils/extensionBridge';
import { readChromeBookmarks, requestExtensionPermission } from '@/utils/extensionOptionalApis';
import { extractDomain } from '@/utils/layout';
import { MacCloseButton, ModalShell } from './ModalShell';

export interface BookmarksModalProps {
  open: boolean;
  onClose: () => void;
}

function collectAllLinkIds(items: readonly DesktopItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.type === 'link') {
      ids.add(item.id);
    } else if (item.type === 'folder' && item.children) {
      for (const child of item.children) {
        if (child.type === 'link') {
          ids.add(child.id);
        }
      }
    }
  }
  return ids;
}

export const BookmarksModal: React.FC<BookmarksModalProps> = ({ open, onClose }) => {
  const pages = useDesktopStore((s) => s.pages);
  const dock = useDesktopStore((s) => s.dock);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const addPage = useDesktopStore((s) => s.addPage);
  const addItemsToDesktop = useDesktopStore((s) => s.addItemsToDesktop);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);

  const [parsedItems, setParsedItems] = useState<DesktopItem[] | null>(null);
  const [selectedLinkIds, setSelectedLinkIds] = useState<Set<string>>(new Set());
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set());
  const [skipExisting, setSkipExisting] = useState<boolean>(true);
  const [sourceFilename, setSourceFilename] = useState<string>('');
  const [newPageName, setNewPageName] = useState<string>('导入书签');
  const [dragging, setDragging] = useState(false);
  const [readingChrome, setReadingChrome] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inExtension = isChromeExtension();

  // Normalized URLs already present across desktop pages, folders, and Dock
  const existingDesktopUrls = useMemo(() => {
    const set = new Set<string>();
    for (const page of pages) {
      for (const item of page.items) {
        if (item.type === 'link') {
          const norm = canonicalizeExistingUrl(item.url);
          if (norm) set.add(norm);
        } else if (item.type === 'folder' && item.children) {
          for (const child of item.children) {
            if (child.type === 'link') {
              const norm = canonicalizeExistingUrl(child.url);
              if (norm) set.add(norm);
            }
          }
        }
      }
    }
    for (const dockItem of dock) {
      if (dockItem.type === 'link') {
        const norm = canonicalizeExistingUrl(dockItem.url);
        if (norm) set.add(norm);
      }
    }
    return set;
  }, [pages, dock]);

  const loadParsedPreview = (items: DesktopItem[], filename: string, suggestedPageName: string) => {
    setParsedItems(items);
    setSelectedLinkIds(collectAllLinkIds(items));
    setExpandedFolderIds(new Set());
    setSourceFilename(filename);
    setNewPageName(suggestedPageName);
  };

  const importStats = useMemo(() => {
    if (!parsedItems) return null;

    let totalFolderCount = 0;
    let totalLinkCount = 0;
    let selectedLinkCount = 0;
    let selectedDuplicateCount = 0;
    let effectiveLinkCount = 0;
    let effectiveFolderCount = 0;
    const filteredItems: DesktopItem[] = [];

    for (const item of parsedItems) {
      if (item.type === 'folder') {
        totalFolderCount += 1;
        const rawChildren = (item.children ?? []).filter((c) => c.type === 'link');
        totalLinkCount += rawChildren.length;

        const keptChildren: DesktopItem[] = [];
        for (const child of rawChildren) {
          if (!selectedLinkIds.has(child.id)) continue;
          selectedLinkCount += 1;
          const norm = canonicalizeExistingUrl(child.url);
          const isDup = Boolean(norm && existingDesktopUrls.has(norm));
          if (isDup) {
            selectedDuplicateCount += 1;
            if (skipExisting) continue;
          }
          keptChildren.push(child);
        }

        if (keptChildren.length > 0) {
          effectiveFolderCount += 1;
          effectiveLinkCount += keptChildren.length;
          filteredItems.push({
            ...item,
            children: keptChildren,
          });
        }
      } else if (item.type === 'link') {
        totalLinkCount += 1;
        if (!selectedLinkIds.has(item.id)) continue;
        selectedLinkCount += 1;
        const norm = canonicalizeExistingUrl(item.url);
        const isDup = Boolean(norm && existingDesktopUrls.has(norm));
        if (isDup) {
          selectedDuplicateCount += 1;
          if (skipExisting) continue;
        }
        effectiveLinkCount += 1;
        filteredItems.push(item);
      }
    }

    return {
      totalFolderCount,
      totalLinkCount,
      selectedLinkCount,
      selectedDuplicateCount,
      effectiveLinkCount,
      effectiveFolderCount,
      filteredItems,
    };
  }, [parsedItems, selectedLinkIds, existingDesktopUrls, skipExisting]);

  const toggleLinkSelection = (linkId: string) => {
    setSelectedLinkIds((prev) => {
      const next = new Set(prev);
      if (next.has(linkId)) {
        next.delete(linkId);
      } else {
        next.add(linkId);
      }
      return next;
    });
  };

  const toggleFolderSelection = (folder: DesktopItem) => {
    const childLinks = (folder.children ?? []).filter((c) => c.type === 'link');
    if (childLinks.length === 0) return;
    setSelectedLinkIds((prev) => {
      const next = new Set(prev);
      const allSelected = childLinks.every((c) => next.has(c.id));
      for (const child of childLinks) {
        if (allSelected) {
          next.delete(child.id);
        } else {
          next.add(child.id);
        }
      }
      return next;
    });
  };

  const toggleFolderExpanded = (folderId: string) => {
    setExpandedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    if (!parsedItems) return;
    setSelectedLinkIds(collectAllLinkIds(parsedItems));
  };

  const handleSelectNone = () => {
    setSelectedLinkIds(new Set());
  };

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
      loadParsedPreview(items, 'Chrome 浏览器书签', 'Chrome 书签');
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
      const base = file.name.replace(/\.(html?|htm)$/i, '').slice(0, 16);
      loadParsedPreview(items, file.name, base || '导入书签');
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
    if (!importStats || importStats.filteredItems.length === 0) return;

    const targetPageIndex =
      mode === 'newPage' ? addPage(newPageName.trim() || '导入书签') : currentPage;

    addItemsToDesktop(importStats.filteredItems, targetPageIndex);

    const skippedSuffix =
      skipExisting && importStats.selectedDuplicateCount > 0
        ? `（已跳过 ${importStats.selectedDuplicateCount} 条重复网址）`
        : '';

    setNotice({
      type: 'ok',
      text:
        mode === 'newPage'
          ? `已创建新分页「${newPageName.trim() || '导入书签'}」并导入 ${importStats.effectiveLinkCount} 条书签${skippedSuffix}`
          : `已成功将 ${importStats.effectiveLinkCount} 条书签合并到当前桌面页${skippedSuffix}`,
    });
    setParsedItems(null);
    setSelectedLinkIds(new Set());
    setExpandedFolderIds(new Set());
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
          <Bookmark className="w-4 h-4 text-[var(--p-c)]" />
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
          <section className="rounded-xl p-4 bg-gradient-to-r from-[var(--p-c)]/14 via-indigo-500/10 to-sky-500/12 border border-[var(--p-c)]/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[var(--p-c)] text-white flex items-center justify-center shrink-0 shadow-sm">
                <Chrome className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                  一键直接读取 Chrome 书签
                </div>
                <p className="text-xs text-[var(--mac-text-secondary)] mt-0.5">
                  按需授权书签读取权限后，无需导出 HTML 文件，直接读取浏览器书签目录并勾选去重导入。
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={readingChrome}
              onClick={() => void handleReadChromeBookmarks()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-colors cursor-pointer disabled:opacity-60 shrink-0"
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
            role="button"
            tabIndex={0}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`border-2 border-dashed rounded-xl p-7 text-center transition-all cursor-pointer flex flex-col items-center gap-2 ${
              dragging
                ? 'border-[var(--p-c)] bg-[var(--p-c)]/10 scale-[1.01]'
                : 'border-[var(--mac-card-border)] hover:border-[var(--p-c)]/60 bg-white/45 dark:bg-white/5'
            }`}
          >
            <div className="w-11 h-11 rounded-2xl bg-[var(--p-c)]/12 text-[var(--p-c)] flex items-center justify-center">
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

          {/* Interactive Selective & Deduplicated Preview Tree */}
          {parsedItems && importStats && (
            <div className="rounded-xl p-4 bg-white/75 dark:bg-white/8 border border-[var(--p-c)]/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                  解析成功：{sourceFilename}
                </div>
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300 font-medium">
                    <Folder className="w-3.5 h-3.5" />
                    {importStats.totalFolderCount} 个文件夹
                  </span>
                  <span className="inline-flex items-center gap-1 text-[var(--p-c)] font-medium">
                    <Link2 className="w-3.5 h-3.5" />
                    已选 {importStats.selectedLinkCount} / {importStats.totalLinkCount} 条
                  </span>
                </div>
              </div>

              {/* Large bookmark volume warning */}
              {importStats.totalLinkCount >= BOOKMARK_IMPORT_WARN_COUNT && (
                <div className="px-3 py-2 rounded-lg text-[11px] bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/30 flex items-start gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
                  <span>
                    本次解析共包含 {importStats.totalLinkCount}{' '}
                    条书签（已自动对超大内嵌图标降级为在线 Favicon
                    以防超出浏览器存储配额），建议按需勾选文件夹或作为新分页导入。
                  </span>
                </div>
              )}

              {/* Selection Controls & Deduplication Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/[0.03] dark:bg-white/[0.06] border border-[var(--mac-divider)]">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectNone}
                    className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    全不选
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--mac-text-primary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={skipExisting}
                      onChange={(e) => setSkipExisting(e.target.checked)}
                      className="rounded accent-[var(--p-c)] cursor-pointer"
                    />
                    <Filter className="w-3 h-3 text-[var(--p-c)]" />
                    <span>自动跳过桌面已存在网址</span>
                  </label>
                  {importStats.selectedDuplicateCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                      {skipExisting
                        ? `将跳过 ${importStats.selectedDuplicateCount} 条重复`
                        : `含 ${importStats.selectedDuplicateCount} 条桌面已存在`}
                    </span>
                  )}
                </div>
              </div>

              {/* Interactive Tree */}
              <div className="max-h-60 overflow-y-auto mac-scrollbar rounded-lg border border-[var(--mac-divider)] bg-white/60 dark:bg-black/15 divide-y divide-[var(--mac-divider)]">
                {parsedItems.map((item) => {
                  if (item.type === 'folder') {
                    const childLinks = (item.children ?? []).filter((c) => c.type === 'link');
                    const checkedCount = childLinks.filter((c) => selectedLinkIds.has(c.id)).length;
                    const allChecked = childLinks.length > 0 && checkedCount === childLinks.length;
                    const someChecked = checkedCount > 0 && checkedCount < childLinks.length;
                    const isExpanded = expandedFolderIds.has(item.id);
                    const folderDupCount = childLinks.filter((c) => {
                      const norm = canonicalizeExistingUrl(c.url);
                      return Boolean(norm && existingDesktopUrls.has(norm));
                    }).length;

                    return (
                      <div key={item.id}>
                        <div className="flex items-center gap-2 px-2.5 py-2 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                          <button
                            type="button"
                            onClick={() => toggleFolderExpanded(item.id)}
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? '折叠' : '展开'}文件夹 ${item.name}`}
                            className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-[var(--mac-text-secondary)] cursor-pointer shrink-0"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <input
                            type="checkbox"
                            checked={allChecked}
                            ref={(el) => {
                              if (el) el.indeterminate = someChecked;
                            }}
                            onChange={() => toggleFolderSelection(item)}
                            aria-label={`选择文件夹 ${item.name}`}
                            className="rounded accent-[var(--p-c)] cursor-pointer shrink-0"
                          />
                          <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          <button
                            type="button"
                            onClick={() => toggleFolderExpanded(item.id)}
                            className="flex-1 min-w-0 text-left text-xs font-medium text-[var(--mac-text-primary)] truncate cursor-pointer"
                          >
                            {item.name}
                          </button>
                          <span className="text-[10px] text-[var(--mac-text-secondary)] shrink-0">
                            {checkedCount}/{childLinks.length}
                          </span>
                          {folderDupCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                              {folderDupCount} 已存在
                            </span>
                          )}
                        </div>

                        {isExpanded && (
                          <div className="pl-8 pr-2.5 pb-1.5 space-y-1 bg-black/[0.015] dark:bg-white/[0.02]">
                            {childLinks.map((child) => {
                              const checked = selectedLinkIds.has(child.id);
                              const norm = canonicalizeExistingUrl(child.url);
                              const isDup = Boolean(norm && existingDesktopUrls.has(norm));
                              return (
                                <label
                                  key={child.id}
                                  className="flex items-center gap-2 py-1 px-2 rounded-md hover:bg-black/[0.04] dark:hover:bg-white/[0.05] cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleLinkSelection(child.id)}
                                    aria-label={`选择书签 ${child.name}`}
                                    className="rounded accent-[var(--p-c)] cursor-pointer shrink-0"
                                  />
                                  <Link2 className="w-3 h-3 text-[var(--p-c)] shrink-0" />
                                  <span
                                    className={`text-[11px] truncate flex-1 ${
                                      isDup && skipExisting
                                        ? 'line-through text-[var(--mac-text-secondary)]'
                                        : 'text-[var(--mac-text-primary)]'
                                    }`}
                                  >
                                    {child.name}
                                  </span>
                                  <span className="text-[10px] font-mono text-[var(--mac-text-secondary)] max-w-[140px] truncate hidden sm:inline">
                                    {extractDomain(child.url ?? '')}
                                  </span>
                                  {isDup && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                                      已存在
                                    </span>
                                  )}
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }

                  const checked = selectedLinkIds.has(item.id);
                  const norm = canonicalizeExistingUrl(item.url);
                  const isDup = Boolean(norm && existingDesktopUrls.has(norm));
                  return (
                    <label
                      key={item.id}
                      className="flex items-center gap-2 px-3 py-2 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleLinkSelection(item.id)}
                        aria-label={`选择书签 ${item.name}`}
                        className="rounded accent-[var(--p-c)] cursor-pointer shrink-0"
                      />
                      <Link2 className="w-3.5 h-3.5 text-[var(--p-c)] shrink-0" />
                      <span
                        className={`text-xs truncate flex-1 ${
                          isDup && skipExisting
                            ? 'line-through text-[var(--mac-text-secondary)]'
                            : 'text-[var(--mac-text-primary)]'
                        }`}
                      >
                        {item.name}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--mac-text-secondary)] max-w-[160px] truncate hidden sm:inline">
                        {extractDomain(item.url ?? '')}
                      </span>
                      {isDup && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                          已存在
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-[var(--mac-divider)]">
                <input
                  type="text"
                  value={newPageName}
                  onChange={(e) => setNewPageName(e.target.value)}
                  placeholder="新分页名称"
                  aria-label="新分页名称"
                  className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                />
                <button
                  type="button"
                  disabled={importStats.effectiveLinkCount === 0}
                  onClick={() => handleImport('newPage')}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <PlusSquare className="w-3.5 h-3.5" />
                  作为新页面导入 ({importStats.effectiveLinkCount})
                </button>
                <button
                  type="button"
                  disabled={importStats.effectiveLinkCount === 0}
                  onClick={() => handleImport('mergeCurrent')}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Layers className="w-3.5 h-3.5" />
                  合并到当前页 ({importStats.effectiveLinkCount})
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
              className="flex items-center gap-3 p-3.5 rounded-xl bg-white/75 dark:bg-white/8 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] transition-all text-left cursor-pointer group"
            >
              <div className="w-10 h-10 rounded-xl bg-blue-500/15 text-[var(--p-c)] flex items-center justify-center shrink-0">
                <FileCode2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)] group-hover:text-[var(--p-c)] transition-colors">
                  导出为标准 HTML 书签
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                  兼容 Chrome / Edge / Firefox / Safari 导入
                </div>
              </div>
              <Download className="w-4 h-4 text-[var(--mac-text-secondary)] group-hover:text-[var(--p-c)]" />
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              className="flex items-center gap-3 p-3.5 rounded-xl bg-white/75 dark:bg-white/8 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] transition-all text-left cursor-pointer group"
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <FileJson className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--mac-text-primary)] group-hover:text-[var(--p-c)] transition-colors">
                  导出为完整 JSON 备份
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                  含壁纸、小组件、搜索引擎与个性化外观配置
                </div>
              </div>
              <Download className="w-4 h-4 text-[var(--mac-text-secondary)] group-hover:text-[var(--p-c)]" />
            </button>
          </div>
        </section>
      </div>
    </ModalShell>
  );
};
