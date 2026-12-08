import React from 'react';
import { AlertTriangle, Download, RefreshCw, RotateCcw, X } from 'lucide-react';
import { EXTENSION_STORAGE_KEYS, WEB_STORAGE_KEYS } from '@webdesk/shared';

import {
  BOUND_USER_ID_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  GUEST_CONFIG_STORAGE_KEY,
  USER_CONFIG_STORAGE_PREFIX,
  getConfigStorageKeyForUser,
  readPersistedBoundUserId,
} from '@/utils/accountStorage';

const EMERGENCY_CLEAR_KEYS = [
  GUEST_CONFIG_STORAGE_KEY,
  BOUND_USER_ID_STORAGE_KEY,
  WEB_STORAGE_KEYS.GUEST_DIRTY,
  WEB_STORAGE_KEYS.CLOUD_DIRTY,
  WEB_STORAGE_KEYS.AI_CONFIG,
  WEB_STORAGE_KEYS.AI_SESSIONS,
  'webdesk_note_colors_v1',
  'webdesk_last_bing_rotate_date',
  WEB_STORAGE_KEYS.POTATO_DETECT,
  'webdesk_custom_css',
] as const;

function shouldPurgeEmergencyKey(key: string): boolean {
  return (
    key.startsWith(USER_CONFIG_STORAGE_PREFIX) ||
    key.startsWith(CLOUD_DIRTY_USER_PREFIX) ||
    key.startsWith(WEB_STORAGE_KEYS.AI_CONFIG_USER_PREFIX) ||
    key.startsWith(WEB_STORAGE_KEYS.AI_SESSIONS_USER_PREFIX) ||
    key.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX) ||
    key.startsWith('webdesk_custom_css')
  );
}

function downloadEmergencyBackup(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const activeConfigKey = getConfigStorageKeyForUser(readPersistedBoundUserId());
    const rawConfig =
      window.localStorage.getItem(activeConfigKey) ??
      window.localStorage.getItem(GUEST_CONFIG_STORAGE_KEY);
    let payloadText: string;

    if (rawConfig) {
      try {
        const parsed: unknown = JSON.parse(rawConfig);
        payloadText = JSON.stringify(parsed, null, 2);
      } catch {
        payloadText = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            note: 'Raw localStorage emergency dump (JSON parse fallback)',
            rawDesktopConfig: rawConfig,
          },
          null,
          2,
        );
      }
    } else {
      const snapshot: Record<string, string | null> = {};
      for (const key of EMERGENCY_CLEAR_KEYS) {
        snapshot[key] = window.localStorage.getItem(key);
      }
      payloadText = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          localStorageSnapshot: snapshot,
        },
        null,
        2,
      );
    }

    const blob = new Blob([payloadText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement('a');
    link.href = url;
    link.download = `webdesk-emergency-backup-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function clearLocalCacheAndReload(): void {
  if (typeof window === 'undefined') return;
  const scopedKeysToRemove: string[] = [];
  try {
    if (typeof document !== 'undefined') {
      document.getElementById('webdesk-custom-css')?.remove();
    }
    for (const key of EMERGENCY_CLEAR_KEYS) {
      window.localStorage.removeItem(key);
    }
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && shouldPurgeEmergencyKey(k)) {
        scopedKeysToRemove.push(k);
      }
    }
    for (const k of scopedKeysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }

  try {
    const chromeCandidate = (
      globalThis as unknown as {
        chrome?: {
          storage?: {
            local?: {
              get?: (
                keys: null,
                cb?: (items: Record<string, unknown>) => void,
              ) => Promise<Record<string, unknown>> | void;
              remove?: (keys: string[], cb?: () => void) => Promise<void> | void;
            };
          };
        };
      }
    ).chrome;

    const removeFn = chromeCandidate?.storage?.local?.remove;
    if (typeof removeFn === 'function') {
      let reloaded = false;
      const finishReload = () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      };

      const safetyTimer = window.setTimeout(finishReload, 300);
      const baseRemoveKeys = Array.from(
        new Set<string>([
          ...EMERGENCY_CLEAR_KEYS,
          ...scopedKeysToRemove,
          EXTENSION_STORAGE_KEYS.META,
          EXTENSION_STORAGE_KEYS.PENDING_ADDS,
        ]),
      );

      const invokeRemove = (keys: string[]) => {
        try {
          const maybePromise = chromeCandidate?.storage?.local?.remove?.(keys, () => {
            window.clearTimeout(safetyTimer);
            finishReload();
          });
          if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
            (maybePromise as Promise<void>).then(
              () => {
                window.clearTimeout(safetyTimer);
                finishReload();
              },
              () => {
                window.clearTimeout(safetyTimer);
                finishReload();
              },
            );
          }
        } catch {
          window.clearTimeout(safetyTimer);
          finishReload();
        }
      };

      const getFn = chromeCandidate?.storage?.local?.get;
      if (typeof getFn === 'function') {
        try {
          const handleItems = (items?: Record<string, unknown>) => {
            const extraKeys =
              items && typeof items === 'object'
                ? Object.keys(items).filter((k) => shouldPurgeEmergencyKey(k))
                : [];
            invokeRemove(Array.from(new Set([...baseRemoveKeys, ...extraKeys])));
          };
          const maybeGet = chromeCandidate?.storage?.local?.get?.(null, handleItems);
          if (
            maybeGet &&
            typeof (maybeGet as Promise<Record<string, unknown>>).then === 'function'
          ) {
            (maybeGet as Promise<Record<string, unknown>>).then(handleItems, () =>
              invokeRemove(baseRemoveKeys),
            );
          }
          return;
        } catch {
          // fall back to direct remove
        }
      }

      invokeRemove(baseRemoveKeys);
      return;
    }
  } catch {
    // fall through to reload
  }

  window.location.reload();
}

// ============================================================================
// 1. Root-level Fatal Render Self-Rescue Boundary
// ============================================================================

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  confirmingReset: boolean;
  backupExported: boolean;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      confirmingReset: false,
      backupExported: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('[WebDesk AppErrorBoundary]', error, errorInfo);
  }

  private handleRetry = (): void => {
    this.setState({
      hasError: false,
      error: null,
      confirmingReset: false,
    });
  };

  private handleDownloadBackup = (): void => {
    const ok = downloadEmergencyBackup();
    if (ok) {
      this.setState({ backupExported: true });
    }
  };

  private handleResetAndReload = (): void => {
    if (!this.state.confirmingReset) {
      this.setState({ confirmingReset: true });
      return;
    }
    clearLocalCacheAndReload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const errMsg = this.state.error?.message || '未知界面渲染异常';

    return (
      <div
        className="fixed inset-0 flex items-center justify-center p-4 select-none"
        style={{
          background: 'linear-gradient(135deg, #1d2671 0%, #c33764 55%, #f2994a 100%)',
        }}
      >
        <div className="w-[480px] max-w-[94vw] rounded-2xl border border-white/25 bg-slate-900/78 p-6 text-white shadow-2xl backdrop-blur-2xl space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-rose-500/25 border border-rose-400/35 text-rose-200 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="text-base font-bold tracking-tight">桌面遇到异常，已启动安全保护</h1>
              <p className="text-xs text-white/75 leading-relaxed">
                部分本地配置数据或组件渲染出现问题。您可以先尝试重新加载界面，或先下载本地配置备份后再重置缓存恢复桌面。
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-black/30 border border-white/12 px-3 py-2 font-mono text-[11px] text-rose-200/90 break-words max-h-24 overflow-y-auto mac-scrollbar select-text">
            {errMsg}
          </div>

          {this.state.backupExported && (
            <div className="rounded-xl bg-emerald-500/20 border border-emerald-400/30 px-3 py-2 text-xs text-emerald-200">
              已导出本地配置备份 JSON 文件，请妥善保存。
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 px-4 py-2.5 text-xs font-semibold text-white transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                尝试恢复渲染
              </button>

              <button
                type="button"
                onClick={this.handleDownloadBackup}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                下载当前本地配置备份 JSON
              </button>
            </div>

            {this.state.confirmingReset ? (
              <div className="rounded-xl bg-rose-500/20 border border-rose-400/35 p-3 space-y-2">
                <p className="text-xs text-rose-100 leading-relaxed">
                  确认清空本地桌面缓存并刷新页面？（已登录账号的云端快照不会受影响；未登录建议先点击上方按钮下载备份 JSON）
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => this.setState({ confirmingReset: false })}
                    className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs text-white transition cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={this.handleResetAndReload}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-xs font-semibold text-white transition cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    确认重置并刷新
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={this.handleResetAndReload}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 px-4 py-2 text-xs font-medium text-rose-200 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                重置本地缓存并刷新
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

// ============================================================================
// 2. Lightweight Per-Widget Tile Isolation Boundary
// ============================================================================

export interface WidgetErrorBoundaryProps {
  widgetId?: string;
  widgetName?: string;
  compact?: boolean;
  children: React.ReactNode;
}

interface WidgetErrorBoundaryState {
  hasError: boolean;
}

export class WidgetErrorBoundary extends React.Component<
  WidgetErrorBoundaryProps,
  WidgetErrorBoundaryState
> {
  constructor(props: WidgetErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): WidgetErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error(
      `[WebDesk WidgetErrorBoundary:${this.props.widgetName ?? this.props.widgetId ?? 'widget'}]`,
      error,
      errorInfo,
    );
  }

  componentDidUpdate(prevProps: WidgetErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.widgetId !== this.props.widgetId) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = (e: React.MouseEvent): void => {
    e.stopPropagation();
    this.setState({ hasError: false });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.compact) {
      return (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={this.handleRetry}
          title={`${this.props.widgetName ?? '小组件'}渲染异常，点击重试`}
          className="w-full h-full flex flex-col items-center justify-center gap-1 bg-slate-900/75 text-rose-200 p-1 hover:bg-slate-900/85 transition cursor-pointer select-none"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span className="text-[10px] font-medium leading-none">重试</span>
        </button>
      );
    }

    return (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-slate-900/72 text-white p-2.5 text-center select-none"
      >
        <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
        <div className="text-[11px] font-medium text-white/90 truncate max-w-full">
          {this.props.widgetName ? `${this.props.widgetName}异常` : '小组件加载异常'}
        </div>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1 text-[10px] font-medium text-white transition cursor-pointer"
        >
          <RefreshCw className="w-2.5 h-2.5" />
          重试
        </button>
      </div>
    );
  }
}

// ============================================================================
// 3. Retryable React.lazy Wrapper & Modal / Tool Isolation Boundary
// ============================================================================

/**
 * Wraps dynamic `import()` for `React.lazy` so that if a chunk fetch fails
 * (e.g. transient offline state), clicking "重试加载" inside `ModalErrorBoundary`
 * creates a fresh uninitialized lazy target instead of re-throwing a cached rejection.
 */
type LazyComponentConstraint =
  Parameters<typeof React.lazy>[0] extends () => Promise<{ default: infer C }> ? C : never;

export function lazyWithRetry<T extends LazyComponentConstraint>(
  importer: () => Promise<{ default: T }>,
): React.FC<React.ComponentProps<T>> {
  const load = (): Promise<{ default: T }> =>
    importer().catch((err: unknown) => {
      LazyTarget = React.lazy(load);
      throw err;
    });

  let LazyTarget: React.LazyExoticComponent<T> = React.lazy(load);

  const RetryableLazyComponent: React.FC<React.ComponentProps<T>> = (props) =>
    React.createElement(LazyTarget, props);

  return RetryableLazyComponent;
}

function isChunkLoadFailure(error: Error | null): boolean {
  if (!error) return false;
  const text = `${error.name} ${error.message}`.toLowerCase();
  return (
    text.includes('failed to fetch dynamically imported module') ||
    text.includes('importing a module script failed') ||
    text.includes('error loading dynamically imported module') ||
    text.includes('loading chunk') ||
    text.includes('chunkloaderror')
  );
}

export interface ModalErrorBoundaryProps {
  modalKey?: string | null;
  modalName?: string;
  onClose: () => void;
  children: React.ReactNode;
}

interface ModalErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  retryCount: number;
}

export class ModalErrorBoundary extends React.Component<
  ModalErrorBoundaryProps,
  ModalErrorBoundaryState
> {
  constructor(props: ModalErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      retryCount: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ModalErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error(
      `[WebDesk ModalErrorBoundary:${this.props.modalName ?? this.props.modalKey ?? 'modal'}]`,
      error,
      errorInfo,
    );
    this.syncEscapeListener(true);
  }

  componentDidUpdate(prevProps: ModalErrorBoundaryProps, prevState: ModalErrorBoundaryState): void {
    if (this.state.hasError && prevProps.modalKey !== this.props.modalKey) {
      this.setState({ hasError: false, error: null });
      return;
    }
    if (prevState.hasError !== this.state.hasError) {
      this.syncEscapeListener(this.state.hasError);
    }
  }

  componentWillUnmount(): void {
    this.syncEscapeListener(false);
  }

  private escapeAttached = false;

  private handleEscapeKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.state.hasError) {
      e.stopPropagation();
      this.handleClose();
    }
  };

  private syncEscapeListener(shouldAttach: boolean): void {
    if (typeof window === 'undefined') return;
    if (shouldAttach && !this.escapeAttached) {
      window.addEventListener('keydown', this.handleEscapeKey);
      this.escapeAttached = true;
    } else if (!shouldAttach && this.escapeAttached) {
      window.removeEventListener('keydown', this.handleEscapeKey);
      this.escapeAttached = false;
    }
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      retryCount: prev.retryCount + 1,
    }));
  };

  private handleReloadPage = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  private handleClose = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onClose();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return (
        <React.Fragment key={this.state.retryCount}>
          {this.props.children}
        </React.Fragment>
      );
    }

    const chunkFailed = isChunkLoadFailure(this.state.error);
    const errMsg = this.state.error?.message || '弹窗模块加载或渲染出现异常';
    const title = chunkFailed
      ? `${this.props.modalName ?? '弹窗模块'}加载失败`
      : `${this.props.modalName ?? '弹窗'}遇到渲染异常`;
    const description = chunkFailed
      ? '可能是网络暂时断开，或云桌面已发布新版本导致旧资源失效。您可以重试加载、刷新页面获取最新版本，或先关闭返回桌面（您的桌面数据完好无损）。'
      : '当前弹窗内部渲染发生局部错误，已被安全隔离，不会影响您的云桌面主界面与本地数据。';

    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4 select-none"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            this.handleClose();
          }
        }}
      >
        <div
          className="w-[460px] max-w-[94vw] rounded-2xl border border-white/30 dark:border-white/14 bg-white/86 dark:bg-zinc-900/88 p-5 text-[var(--mac-text-primary)] glass-modal-shadow animate-modal-in backdrop-blur-2xl space-y-4"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-bold tracking-tight">{title}</h2>
                <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                  {description}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={this.handleClose}
              title="关闭返回桌面 (Esc)"
              aria-label="关闭返回桌面"
              className="mac-traffic-close shrink-0 mt-0.5"
            >
              <X className="w-2.5 h-2.5 stroke-[3]" />
            </button>
          </div>

          <div className="rounded-xl bg-black/6 dark:bg-black/35 border border-black/10 dark:border-white/10 px-3 py-2 font-mono text-[11px] text-rose-600 dark:text-rose-300 break-words max-h-24 overflow-y-auto mac-scrollbar select-text">
            {errMsg}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleClose}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-mac hover:brightness-95 dark:hover:brightness-110 px-3.5 py-2 text-xs font-medium text-[var(--mac-text-primary)] transition cursor-pointer"
            >
              关闭返回桌面
            </button>
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-mac hover:brightness-95 dark:hover:brightness-110 px-3.5 py-2 text-xs font-medium text-[var(--mac-text-primary)] transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#1890ff]" />
              重试加载
            </button>
            <button
              type="button"
              onClick={this.handleReloadPage}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              刷新页面获取最新版本
            </button>
          </div>
        </div>
      </div>
    );
  }
}
