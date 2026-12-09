import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CloudUpload,
  Download,
  GitCompare,
  HardDrive,
  Loader2,
  LogIn,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { backupApi, configApi } from '@/api/endpoints';
import { useAuthStore } from '@/store/useAuthStore';
import { type ConfigImportMode, useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { BackupDetailResponse, BackupRecord, DesktopConfig } from '@/types';
import { downloadTextFile, exportConfigToJson, parseConfigFromJson } from '@/utils/bookmarks';
import { type ConfigDiffSummary, computeDesktopConfigDiff } from '@/utils/configDiff';
import { formatBytes, formatDateTime } from '../../ModalShell';
import { CardGroup } from '../SettingsShared';

export interface CloudAndLocalBackupSectionProps {
  onNotify: (msg: { type: 'ok' | 'err'; text: string } | null) => void;
}

export const CloudAndLocalBackupSection: React.FC<CloudAndLocalBackupSectionProps> = ({
  onNotify,
}) => {
  const syncStatus = useDesktopStore((s) => s.syncStatus);
  const lastSyncedAt = useDesktopStore((s) => s.lastSyncedAt);
  const syncNow = useDesktopStore((s) => s.syncNow);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);
  const applyImportedConfig = useDesktopStore((s) => s.applyImportedConfig);
  const applyRemoteConfig = useDesktopStore((s) => s.applyRemoteConfig);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const openModal = useModalStore((s) => s.openModal);

  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [latestBackupAt, setLatestBackupAt] = useState<string | null>(null);
  const [totalBackups, setTotalBackups] = useState<number>(0);
  const [backupNote, setBackupNote] = useState('');
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupCreating, setBackupCreating] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<{
    backupId: string;
    detail: BackupDetailResponse;
    diff: ConfigDiffSummary;
  } | null>(null);
  const [pendingJsonImport, setPendingJsonImport] = useState<{
    fileName: string;
    config: DesktopConfig;
    diff: ConfigDiffSummary;
  } | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBackupData = useCallback(async () => {
    if (!isAuthenticated) {
      setBackups([]);
      setLatestBackupAt(null);
      setTotalBackups(0);
      return;
    }
    setBackupLoading(true);
    try {
      const [listRes, timeRes] = await Promise.all([
        backupApi.list(),
        backupApi.latestTime().catch(() => ({ latestBackupAt: null, totalBackups: 0 })),
      ]);
      setBackups(listRes.items ?? []);
      setLatestBackupAt(timeRes.latestBackupAt ?? listRes.items?.[0]?.createdAt ?? null);
      setTotalBackups(timeRes.totalBackups ?? listRes.items?.length ?? 0);
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '加载云端备份列表失败',
      });
    } finally {
      setBackupLoading(false);
    }
  }, [isAuthenticated, onNotify]);

  useEffect(() => {
    void loadBackupData();
  }, [loadBackupData]);

  const handleCreateBackup = async () => {
    if (!isAuthenticated) {
      openModal('auth');
      return;
    }
    setBackupCreating(true);
    onNotify(null);
    try {
      if (useDesktopStore.getState().isDirty) {
        await syncNow();
      }
      const config = getDesktopConfig();
      const created = await backupApi.create({
        note: backupNote.trim() || '手动云端备份',
        source: 'manual',
        config,
      });
      setBackupNote('');
      setBackups((prev) => [created, ...prev]);
      setLatestBackupAt(created.createdAt);
      setTotalBackups((c) => c + 1);
      onNotify({ type: 'ok', text: '云端备份创建成功' });
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '创建云端备份失败',
      });
    } finally {
      setBackupCreating(false);
    }
  };

  const handleRestoreBackup = async (id: string) => {
    setRestoringId(id);
    onNotify(null);
    try {
      const res = await backupApi.restore(id);
      applyRemoteConfig(res.config, res.version, res.updatedAt);
      setConfirmRestoreId(null);
      onNotify({ type: 'ok', text: '已成功恢复所选云端快照' });
      void loadBackupData();
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '恢复备份失败',
      });
    } finally {
      setRestoringId(null);
    }
  };

  const handleDeleteBackup = async (id: string) => {
    setDeletingId(id);
    onNotify(null);
    try {
      await backupApi.remove(id);
      setBackups((prev) => prev.filter((b) => b.id !== id));
      setTotalBackups((c) => Math.max(0, c - 1));
      onNotify({ type: 'ok', text: '已删除该备份记录' });
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '删除备份失败',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handlePreviewBackupDiff = async (rec: BackupRecord) => {
    if (diffPreview?.backupId === rec.id) {
      setDiffPreview(null);
      return;
    }
    setDetailLoadingId(rec.id);
    onNotify(null);
    try {
      const detail = await configApi.getBackupDetail(rec.id);
      const diff = computeDesktopConfigDiff(getDesktopConfig(), detail.config);
      setDiffPreview({ backupId: rec.id, detail, diff });
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '获取备份详情失败',
      });
    } finally {
      setDetailLoadingId(null);
    }
  };

  const handleDownloadCloudBackup = async (rec: BackupRecord) => {
    setDetailLoadingId(rec.id);
    onNotify(null);
    try {
      const detail =
        diffPreview?.backupId === rec.id
          ? diffPreview.detail
          : await configApi.getBackupDetail(rec.id);
      const content = exportConfigToJson(detail.config);
      const stamp = (rec.createdAt || new Date().toISOString()).slice(0, 10);
      downloadTextFile(
        `webdesk-cloud-backup-${stamp}-${rec.id.slice(0, 8)}.json`,
        content,
        'application/json;charset=utf-8',
      );
      onNotify({ type: 'ok', text: `已下载云端备份「${rec.note || rec.id}」的 JSON 文件` });
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '下载备份快照失败',
      });
    } finally {
      setDetailLoadingId(null);
    }
  };

  const handleExportJson = () => {
    const config = getDesktopConfig();
    const content = exportConfigToJson(config);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`webdesk-backup-${stamp}.json`, content, 'application/json;charset=utf-8');
    onNotify({ type: 'ok', text: '已导出本地 JSON 备份文件' });
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseConfigFromJson(text);
      const diff = computeDesktopConfigDiff(getDesktopConfig(), parsed);
      setPendingJsonImport({ fileName: file.name, config: parsed, diff });
      onNotify(null);
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : 'JSON 文件解析失败，请检查文件格式',
      });
    }
  };

  const handleConfirmJsonImport = (mode: ConfigImportMode) => {
    if (!pendingJsonImport) return;
    const baseName = pendingJsonImport.fileName.replace(/\.json$/i, '');
    applyImportedConfig(pendingJsonImport.config, mode, baseName);
    const modeLabel =
      mode === 'newPage'
        ? '已作为新分页导入'
        : mode === 'themeOnly'
          ? '已仅应用主题与外观'
          : '已全量恢复桌面配置';
    onNotify({ type: 'ok', text: `${modeLabel}（来源：${pendingJsonImport.fileName}）` });
    setPendingJsonImport(null);
  };

  const syncLabel = !isAuthenticated
    ? '访客本地模式（免登录可使用上方 6 位短码快传与本地 JSON 备份）'
    : syncStatus === 'syncing'
      ? '正在同步至云端...'
      : syncStatus === 'synced'
        ? `已实时云端同步（上次同步：${formatDateTime(lastSyncedAt)}）`
        : syncStatus === 'offline'
          ? '当前处于离线状态，网络恢复后将自动同步'
          : syncStatus === 'error'
            ? '云同步暂时失败，已保存在本地'
            : '云端同步已就绪';

  return (
    <>
      <CardGroup title="账号云端同步与历史快照">
        <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] flex items-center gap-2">
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  !isAuthenticated
                    ? 'bg-amber-400'
                    : syncStatus === 'error' || syncStatus === 'offline'
                      ? 'bg-red-500'
                      : syncStatus === 'syncing'
                        ? 'bg-blue-500 animate-pulse'
                        : 'bg-emerald-500'
                }`}
              />
              {syncLabel}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">
              最近云端快照时间：{formatDateTime(latestBackupAt)}
              {isAuthenticated ? ` · 共 ${totalBackups} 份历史备份` : ''}
            </div>
          </div>

          {isAuthenticated ? (
            <button
              type="button"
              onClick={() => void syncNow()}
              disabled={syncStatus === 'syncing'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              />
              立即同步
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openModal('auth')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              登录开启云备份
            </button>
          )}
        </div>

        {isAuthenticated && (
          <>
            <div className="p-4 flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={backupNote}
                onChange={(e) => setBackupNote(e.target.value)}
                placeholder="输入备份备注（可选，例如：调整工作台布局前）"
                className="flex-1 px-3 py-2 text-xs rounded-lg bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
              <button
                type="button"
                onClick={() => void handleCreateBackup()}
                disabled={backupCreating}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                {backupCreating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                立即备份
              </button>
            </div>

            <div className="p-3 space-y-2 max-h-[280px] overflow-y-auto mac-scrollbar">
              {backupLoading ? (
                <div className="py-5 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在加载历史快照...
                </div>
              ) : backups.length === 0 ? (
                <div className="py-5 text-center text-xs text-[var(--mac-text-secondary)]">
                  暂无云端历史快照，点击上方「立即备份」即可保存当前桌面。
                </div>
              ) : (
                backups.map((rec) => {
                  const isDiffOpen = diffPreview?.backupId === rec.id;
                  const isBusyDetail = detailLoadingId === rec.id;
                  return (
                    <div
                      key={rec.id}
                      className="rounded-lg bg-white/60 dark:bg-white/6 border border-[var(--mac-card-border)] overflow-hidden"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-[var(--mac-text-primary)] truncate">
                              {rec.note || '未命名备份'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)] shrink-0">
                              {rec.source === 'manual'
                                ? '手动'
                                : rec.source === 'pre-restore'
                                  ? '恢复前自动保护'
                                  : '自动'}
                            </span>
                          </div>
                          <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                            {formatDateTime(rec.createdAt)} · {formatBytes(rec.sizeBytes)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {confirmRestoreId === rec.id ? (
                            <>
                              <button
                                type="button"
                                disabled={restoringId === rec.id}
                                onClick={() => void handleRestoreBackup(rec.id)}
                                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer"
                              >
                                {restoringId === rec.id ? '恢复中...' : '确认恢复'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(null)}
                                className="px-2 py-1 rounded-md text-[11px] bg-black/10 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isBusyDetail}
                                onClick={() => void handlePreviewBackupDiff(rec)}
                                title="预览与当前桌面的差异"
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
                                  isDiffOpen
                                    ? 'border-[var(--p-c)] bg-[var(--p-c)]/15 text-[var(--p-c)]'
                                    : 'bg-white/80 dark:bg-white/10 border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)]'
                                }`}
                              >
                                {isBusyDetail ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <GitCompare className="w-3 h-3" />
                                )}
                                <span>预览差异</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusyDetail}
                                onClick={() => void handleDownloadCloudBackup(rec)}
                                title="下载此快照为 JSON"
                                aria-label={`下载快照 ${rec.note || rec.id} 的 JSON`}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                              >
                                <Download className="w-3 h-3" />
                                <span className="hidden sm:inline">下载 JSON</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(rec.id)}
                                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
                              >
                                恢复
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === rec.id}
                                onClick={() => void handleDeleteBackup(rec.id)}
                                title="删除备份"
                                className="p-1.5 rounded-md text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {isDiffOpen && diffPreview && (
                        <div className="px-3 py-2.5 bg-black/[0.03] dark:bg-white/[0.04] border-t border-[var(--mac-divider)] space-y-2">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--mac-text-primary)]">
                            <span>相对当前桌面的差异摘要</span>
                            <button
                              type="button"
                              onClick={() => setDiffPreview(null)}
                              className="text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <ul className="space-y-1 text-[11px] text-[var(--mac-text-secondary)]">
                            {diffPreview.diff.summaryLines.map((line) => (
                              <li key={line} className="flex items-start gap-1.5">
                                <span className="mt-1 h-1.5 w-1.5 rounded-full bg-[var(--p-c)] shrink-0" />
                                <span>{line}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </CardGroup>

      <CardGroup title="本地 JSON 备份与迁移">
        <div className="p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <HardDrive className="w-4 h-4 text-[var(--mac-text-secondary)] shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                本地配置文件导入 / 导出
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                包含所有桌面分页、文件夹、Dock、搜索引擎、小组件配置与安全过滤后的外观样式
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出 JSON
            </button>
            <button
              type="button"
              onClick={() => jsonFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              导入 JSON
            </button>
            <input
              ref={jsonFileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleImportJsonFile(e)}
              className="hidden"
            />
          </div>
        </div>

        {pendingJsonImport && (
          <div className="mx-4 mb-4 p-3.5 rounded-xl bg-[var(--p-c)]/8 border border-[var(--p-c)]/30 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                选择「{pendingJsonImport.fileName}」的应用方式
              </div>
              <button
                type="button"
                onClick={() => setPendingJsonImport(null)}
                className="text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <ul className="space-y-0.5 text-[11px] text-[var(--mac-text-secondary)]">
              {pendingJsonImport.diff.summaryLines.map((line) => (
                <li key={line}>· {line}</li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleConfirmJsonImport('replace')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer"
              >
                全量替换
              </button>
              <button
                type="button"
                onClick={() => handleConfirmJsonImport('newPage')}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
              >
                导入为新分页
              </button>
              <button
                type="button"
                onClick={() => handleConfirmJsonImport('themeOnly')}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
              >
                仅应用主题外观
              </button>
            </div>
          </div>
        )}
      </CardGroup>
    </>
  );
};
