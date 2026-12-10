import { type ChromeTabLike, callChromeSafe, getChromeGlobal } from '@webdesk/shared/chrome';
import { type AppLocale, type ExtensionMetaPage, QUOTA_LIMITS } from '@webdesk/shared/contracts';
import {
  enqueuePendingBookmark,
  type PendingExtensionBookmark,
} from '@webdesk/shared/pending-queue';
import {
  CheckSquare,
  Folder,
  FolderPlus,
  Globe,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AuthTokenState } from '../shared/authInspect.ts';
import {
  hasOptionalExtensionPermission,
  requestOptionalExtensionPermission,
} from '../shared/extensionRuntime.ts';
import {
  createExtensionBookmarkId,
  hasActiveWebDeskNewTab,
  syncPendingQueueActionBadge,
} from '../shared/tabFocus.ts';
import {
  filterSavableWindowTabs,
  flattenExtensionFolders,
  formatDefaultTabGroupName,
  MAX_ONETAB_BATCH_ITEMS,
  type SelectableWindowTab,
} from './popupHelpers.ts';

interface BatchTabsPanelProps {
  pages: readonly ExtensionMetaPage[];
  defaultPageId: string;
  locale: AppLocale;
  isEn: boolean;
  authState: AuthTokenState;
  onSaved: (info: {
    title: string;
    targetLabel: string;
    liveSynced: boolean;
    authState: AuthTokenState;
  }) => void;
}

function getChromeSafe(): typeof chrome | null {
  const api = getChromeGlobal<typeof chrome>();
  return api?.runtime?.id ? api : null;
}

export function BatchTabsPanel({
  pages,
  defaultPageId,
  locale,
  isEn,
  authState,
  onSaved,
}: BatchTabsPanelProps) {
  const folderNameInputId = useId();
  const batchPageSelectId = useId();
  const batchFolderSelectId = useId();
  const mountedRef = useRef(true);

  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(null);
  const [loadingTabs, setLoadingTabs] = useState(false);
  const [tabs, setTabs] = useState<SelectableWindowTab[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [failedIconKeys, setFailedIconKeys] = useState<Set<string>>(new Set());
  const [batchTargetMode, setBatchTargetMode] = useState<'new' | 'existing'>('new');
  const [folderName, setFolderName] = useState(() => formatDefaultTabGroupName(new Date(), locale));
  const [selectedPageId, setSelectedPageId] = useState(
    defaultPageId || pages[0]?.id || 'page-home',
  );
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const allFolders = useMemo(
    () => flattenExtensionFolders(pages, selectedPageId),
    [pages, selectedPageId],
  );

  const orderedPagesWithFolders = useMemo(() => {
    const withFolders = pages.filter((p) => p.folders.length > 0);
    return [...withFolders].sort((a, b) => {
      const aCur = a.id === selectedPageId ? 0 : 1;
      const bCur = b.id === selectedPageId ? 0 : 1;
      return aCur - bCur;
    });
  }, [pages, selectedPageId]);

  useEffect(() => {
    if (allFolders.length === 0) {
      setSelectedFolderId('');
      if (batchTargetMode === 'existing') {
        setBatchTargetMode('new');
      }
      return;
    }
    if (!allFolders.some((f) => f.folderId === selectedFolderId)) {
      setSelectedFolderId(allFolders[0].folderId);
    }
  }, [allFolders, batchTargetMode, selectedFolderId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const userPickedPageRef = useRef(false);

  useEffect(() => {
    if (pages.length === 0) return;
    if (!userPickedPageRef.current && defaultPageId && pages.some((p) => p.id === defaultPageId)) {
      setSelectedPageId(defaultPageId);
      return;
    }
    if (!pages.some((p) => p.id === selectedPageId)) {
      const fallback = pages.some((p) => p.id === defaultPageId) ? defaultPageId : pages[0].id;
      setSelectedPageId(fallback);
    }
  }, [defaultPageId, pages, selectedPageId]);

  const queryCurrentWindowTabs = useCallback(async () => {
    const api = getChromeSafe();
    if (!api?.tabs?.query) {
      if (mountedRef.current) {
        setTabs([]);
        setSelectedKeys(new Set());
      }
      return;
    }

    setLoadingTabs(true);
    setErrorMsg(null);
    try {
      const rawTabs = await callChromeSafe<ChromeTabLike[]>(
        (cb) =>
          api.tabs.query(
            { currentWindow: true },
            cb as unknown as (result: chrome.tabs.Tab[]) => void,
          ) as unknown as Promise<ChromeTabLike[]> | undefined,
        [],
      );
      if (!mountedRef.current) return;
      const savable = filterSavableWindowTabs(Array.isArray(rawTabs) ? rawTabs : []);
      setTabs(savable);
      setFailedIconKeys(new Set());
      // Select up to MAX_ONETAB_BATCH_ITEMS by default
      setSelectedKeys(new Set(savable.slice(0, MAX_ONETAB_BATCH_ITEMS).map((item) => item.tabKey)));
    } catch {
      if (mountedRef.current) {
        setErrorMsg(isEn ? 'Failed to read current window tabs.' : '读取当前窗口标签页失败');
      }
    } finally {
      if (mountedRef.current) {
        setLoadingTabs(false);
      }
    }
  }, [isEn]);

  // Read-only permission check on mount (zero user activation consumed)
  useEffect(() => {
    let active = true;
    void hasOptionalExtensionPermission('tabs').then((granted) => {
      if (!active || !mountedRef.current) return;
      setPermissionGranted(granted);
      if (granted) {
        void queryCurrentWindowTabs();
      }
    });
    return () => {
      active = false;
    };
  }, [queryCurrentWindowTabs]);

  const handleGrantTabsPermission = async () => {
    // CRITICAL: Trigger chrome.permissions.request synchronously on click call stack
    // BEFORE any `await` so Transient User Activation is strictly preserved.
    const permPromise = requestOptionalExtensionPermission('tabs');
    setErrorMsg(null);
    setLoadingTabs(true);
    try {
      const granted = await permPromise;
      if (!mountedRef.current) return;
      setPermissionGranted(granted);
      if (!granted) {
        setErrorMsg(
          isEn
            ? 'Tabs permission was not granted. Click "Allow" in the browser prompt to continue.'
            : '未授予标签页读取权限，请在浏览器弹窗中点击「允许」后再试',
        );
        return;
      }
      await queryCurrentWindowTabs();
    } finally {
      if (mountedRef.current) {
        setLoadingTabs(false);
      }
    }
  };

  const selectedTabs = useMemo(
    () => tabs.filter((t) => selectedKeys.has(t.tabKey)),
    [tabs, selectedKeys],
  );

  const effectiveBatchTabs = useMemo(
    () => selectedTabs.slice(0, MAX_ONETAB_BATCH_ITEMS),
    [selectedTabs],
  );

  const toggleTab = (tabKey: string) => {
    setErrorMsg(null);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(tabKey)) {
        next.delete(tabKey);
      } else {
        next.add(tabKey);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    setErrorMsg(null);
    setSelectedKeys(new Set(tabs.slice(0, MAX_ONETAB_BATCH_ITEMS).map((t) => t.tabKey)));
  };

  const handleSelectNone = () => {
    setErrorMsg(null);
    setSelectedKeys(new Set());
  };

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (effectiveBatchTabs.length === 0) {
      setErrorMsg(
        isEn ? 'Please select at least one tab to save.' : '请至少勾选一个要收纳的标签页',
      );
      return;
    }

    const api = getChromeSafe();
    if (!api?.storage?.local) {
      setErrorMsg(
        isEn
          ? 'Extension storage is unavailable outside the browser extension popup.'
          : '当前非扩展运行时环境，无法写入扩展存储，请在浏览器扩展弹窗中重试',
      );
      return;
    }

    const chosenExistingFolder =
      batchTargetMode === 'existing'
        ? allFolders.find((f) => f.folderId === selectedFolderId)
        : undefined;

    if (batchTargetMode === 'existing' && !chosenExistingFolder) {
      setErrorMsg(isEn ? 'Please select a target folder.' : '请选择要追加的目标文件夹');
      return;
    }

    const finalTitle = chosenExistingFolder
      ? chosenExistingFolder.folderName
      : folderName.trim().slice(0, 60) || formatDefaultTabGroupName(new Date(), locale);
    const targetPage = chosenExistingFolder
      ? pages.find((p) => p.id === chosenExistingFolder.pageId)
      : (pages.find((p) => p.id === selectedPageId) ?? pages[0]);
    const targetPageId = chosenExistingFolder?.pageId ?? targetPage?.id ?? 'page-home';

    const entry: PendingExtensionBookmark = {
      id: createExtensionBookmarkId(),
      title: finalTitle,
      url: effectiveBatchTabs[0].url,
      targetType: 'folder_batch',
      targetPageId,
      targetFolderId: chosenExistingFolder?.folderId,
      batchItems: effectiveBatchTabs.map((t) => ({
        title: t.title,
        url: t.url,
        icon: t.icon || undefined,
      })),
      createdAt: Date.now(),
    };

    setSubmitting(true);
    try {
      await enqueuePendingBookmark(entry, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS);
      const liveSynced = await hasActiveWebDeskNewTab();
      void syncPendingQueueActionBadge();

      if (!mountedRef.current) return;
      const pageLabel = targetPage?.name ?? (isEn ? 'Desktop Home' : '桌面主页');
      const countLabel = isEn
        ? `${effectiveBatchTabs.length} tabs`
        : `${effectiveBatchTabs.length} 个标签页`;
      onSaved({
        title: `${finalTitle} (${countLabel})`,
        targetLabel: chosenExistingFolder
          ? `${chosenExistingFolder.pageName} / ${chosenExistingFolder.folderName}`
          : pageLabel,
        liveSynced,
        authState,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const detail = err instanceof Error && err.message ? err.message : '';
      setErrorMsg(
        isEn
          ? `Failed to queue tab group${detail ? ` (${detail})` : ''}`
          : `保存失败，扩展存储写入异常${detail ? `（${detail}）` : ''}`,
      );
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  if (permissionGranted === null) {
    return (
      <div className="p-6 flex items-center justify-center gap-2 text-xs ext-text-secondary">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isEn ? 'Checking permission...' : '检查权限状态中...'}</span>
      </div>
    );
  }

  if (permissionGranted === false) {
    return (
      <div className="p-4 space-y-3 text-center">
        <div className="w-11 h-11 mx-auto rounded-2xl ext-badge-sky flex items-center justify-center">
          <Lock className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-[13px] font-semibold ext-text-primary">
            {isEn ? 'Optional "tabs" Permission Required' : '需要按需授权「读取标签页」权限'}
          </h2>
          <p className="text-[11px] ext-text-secondary leading-relaxed">
            {isEn
              ? 'To protect your privacy, WebDesk never requests resident tab access. Grant temporary access below to read http(s) tabs in the current window and save them into a desktop folder. Revocable anytime in Options.'
              : '遵循最小权限原则，WebDesk 默认不申请常驻标签页权限。点击下方授权后，仅读取当前窗口的网页标签一键收纳为桌面文件夹，并可随时在扩展设置页撤销。'}
          </p>
        </div>

        {errorMsg && (
          <div className="px-2.5 py-1.5 rounded-lg ext-badge-rose text-[11px] text-left">
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          disabled={loadingTabs}
          onClick={() => void handleGrantTabsPermission()}
          className="w-full h-9 rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-violet-500 hover:from-blue-400 hover:via-indigo-400 hover:to-violet-400 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
        >
          {loadingTabs ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <ShieldCheck className="w-4 h-4" />
          )}
          <span>{isEn ? 'Grant Access & Load Window Tabs' : '授权并读取当前窗口标签页'}</span>
        </button>
      </div>
    );
  }

  const activeExistingFolder =
    batchTargetMode === 'existing'
      ? allFolders.find((f) => f.folderId === selectedFolderId)
      : undefined;

  return (
    <form onSubmit={handleBatchSubmit} className="p-3.5 space-y-3">
      {/* Mode Switcher: New Folder vs Append to Existing Folder */}
      {allFolders.length > 0 && (
        <div
          role="group"
          aria-label={isEn ? 'Folder save mode' : '收纳方式'}
          className="grid grid-cols-2 gap-1 p-1 rounded-xl ext-surface-inset"
        >
          <button
            type="button"
            aria-pressed={batchTargetMode === 'new'}
            onClick={() => {
              setBatchTargetMode('new');
              setErrorMsg(null);
            }}
            className={`h-7 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
              batchTargetMode === 'new'
                ? 'bg-gradient-to-r from-blue-500 to-indigo-500 text-white shadow'
                : 'ext-seg-btn'
            }`}
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>{isEn ? 'New Folder' : '新建文件夹'}</span>
          </button>
          <button
            type="button"
            aria-pressed={batchTargetMode === 'existing'}
            onClick={() => {
              setBatchTargetMode('existing');
              setErrorMsg(null);
            }}
            className={`h-7 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
              batchTargetMode === 'existing'
                ? 'bg-gradient-to-r from-blue-500 to-indigo-500 text-white shadow'
                : 'ext-seg-btn'
            }`}
          >
            <Folder className="w-3.5 h-3.5" />
            <span>{isEn ? 'Append to Folder' : '追加到已有文件夹'}</span>
          </button>
        </div>
      )}

      {/* Folder Name & Target Page (New Mode) OR Cross-Page Folder Picker (Append Mode) */}
      {batchTargetMode === 'existing' && allFolders.length > 0 ? (
        <div>
          <label
            htmlFor={batchFolderSelectId}
            className="block text-[11px] ext-text-secondary mb-1"
          >
            {isEn ? 'Target Folder' : '目标文件夹'}
          </label>
          <select
            id={batchFolderSelectId}
            value={selectedFolderId}
            onChange={(e) => setSelectedFolderId(e.target.value)}
            className="ext-select w-full h-8 px-2 rounded-lg text-xs"
          >
            {orderedPagesWithFolders.map((page) => (
              <optgroup key={page.id} label={page.name}>
                {page.folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor={folderNameInputId}
              className="block text-[11px] ext-text-secondary mb-1"
            >
              {isEn ? 'Folder Name' : '文件夹名称'}
            </label>
            <input
              id={folderNameInputId}
              type="text"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder={isEn ? 'Tab Group' : '标签组名称'}
              maxLength={60}
              className="ext-input w-full h-8 px-2 rounded-lg text-xs"
            />
          </div>
          <div>
            <label
              htmlFor={batchPageSelectId}
              className="block text-[11px] ext-text-secondary mb-1"
            >
              {isEn ? 'Target Page' : '目标页面'}
            </label>
            <select
              id={batchPageSelectId}
              value={selectedPageId}
              onChange={(e) => {
                userPickedPageRef.current = true;
                setSelectedPageId(e.target.value);
              }}
              className="ext-select w-full h-8 px-2 rounded-lg text-xs"
            >
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Selection toolbar */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 ext-text-secondary">
          <Layers className="w-3.5 h-3.5 ext-text-sky" />
          <span>
            {isEn
              ? `Selected ${effectiveBatchTabs.length} / ${tabs.length}`
              : `已选 ${effectiveBatchTabs.length} / ${tabs.length} 个网页`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSelectAll}
            disabled={tabs.length === 0}
            className="px-2 py-0.5 rounded-md ext-btn-subtle text-[10px] cursor-pointer disabled:opacity-40"
          >
            {isEn ? 'All' : '全选'}
          </button>
          <button
            type="button"
            onClick={handleSelectNone}
            disabled={selectedKeys.size === 0}
            className="px-2 py-0.5 rounded-md ext-btn-subtle text-[10px] cursor-pointer disabled:opacity-40"
          >
            {isEn ? 'None' : '全不选'}
          </button>
          <button
            type="button"
            disabled={loadingTabs}
            onClick={() => void queryCurrentWindowTabs()}
            title={isEn ? 'Reload current window tabs' : '重新读取本窗标签页'}
            aria-label={isEn ? 'Reload current window tabs' : '重新读取本窗标签页'}
            className="p-1 rounded-md ext-btn-subtle cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3 h-3 ${loadingTabs ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {tabs.length > MAX_ONETAB_BATCH_ITEMS && (
        <div className="px-2.5 py-1.5 rounded-lg ext-badge-amber text-[10px] leading-snug">
          {isEn
            ? `Up to ${MAX_ONETAB_BATCH_ITEMS} tabs can be saved per folder (${selectedTabs.length > MAX_ONETAB_BATCH_ITEMS ? `first ${MAX_ONETAB_BATCH_ITEMS} selected will be saved` : 'select your favorites'}).`
            : `单个文件夹最多收纳 ${MAX_ONETAB_BATCH_ITEMS} 个标签页${selectedTabs.length > MAX_ONETAB_BATCH_ITEMS ? `（将保存前 ${MAX_ONETAB_BATCH_ITEMS} 项）` : ''}。`}
        </div>
      )}

      {/* Tabs List */}
      <div className="ext-glass-card rounded-xl max-h-[210px] overflow-y-auto divide-y divide-white/10">
        {loadingTabs ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs ext-text-secondary">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isEn ? 'Loading window tabs...' : '正在读取当前窗口标签页...'}</span>
          </div>
        ) : tabs.length === 0 ? (
          <div className="py-8 px-4 text-center text-xs ext-text-muted">
            {isEn
              ? 'No savable http(s) web tabs found in the current window.'
              : '当前窗口暂无可收纳的 http(s) 网页标签。'}
          </div>
        ) : (
          tabs.map((tab) => {
            const checked = selectedKeys.has(tab.tabKey);
            const iconFailed = failedIconKeys.has(tab.tabKey);
            return (
              <label
                key={tab.tabKey}
                className="flex items-center gap-2 px-2.5 py-2 hover:bg-white/5 transition-colors cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleTab(tab.tabKey)}
                  className="sr-only"
                />
                {checked ? (
                  <CheckSquare className="w-3.5 h-3.5 ext-text-sky shrink-0" />
                ) : (
                  <Square className="w-3.5 h-3.5 ext-text-muted shrink-0" />
                )}
                <div className="w-4 h-4 rounded shrink-0 flex items-center justify-center overflow-hidden bg-white/10">
                  {tab.icon && !iconFailed ? (
                    <img
                      src={tab.icon}
                      alt=""
                      className="w-3.5 h-3.5 object-contain"
                      onError={() =>
                        setFailedIconKeys((prev) => {
                          const next = new Set(prev);
                          next.add(tab.tabKey);
                          return next;
                        })
                      }
                    />
                  ) : (
                    <Globe className="w-3 h-3 ext-text-muted" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium ext-text-primary truncate">
                    {tab.title}
                  </div>
                  <div className="text-[10px] ext-text-muted truncate font-mono">
                    {tab.hostname}
                  </div>
                </div>
              </label>
            );
          })
        )}
      </div>

      {errorMsg && (
        <div className="px-2.5 py-1.5 rounded-lg ext-badge-rose text-[11px]">{errorMsg}</div>
      )}

      <button
        type="submit"
        disabled={submitting || effectiveBatchTabs.length === 0}
        className="w-full h-9.5 rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-violet-500 hover:from-blue-400 hover:via-indigo-400 hover:to-violet-400 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isEn ? 'Saving...' : '正在收纳...'}</span>
          </>
        ) : (
          <>
            {activeExistingFolder ? (
              <Folder className="w-4 h-4" />
            ) : (
              <FolderPlus className="w-4 h-4" />
            )}
            <span className="truncate">
              {activeExistingFolder
                ? isEn
                  ? `Append ${effectiveBatchTabs.length} Tabs to "${activeExistingFolder.folderName}"`
                  : `追加 ${effectiveBatchTabs.length} 个标签页到「${activeExistingFolder.folderName}」`
                : isEn
                  ? `Save ${effectiveBatchTabs.length} Tabs as Folder`
                  : `一键收纳为桌面文件夹 (${effectiveBatchTabs.length})`}
            </span>
          </>
        )}
      </button>
    </form>
  );
}
