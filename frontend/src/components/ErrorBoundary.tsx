import React from 'react';
import { AlertTriangle, Download, RefreshCw, RotateCcw } from 'lucide-react';

const EMERGENCY_CLEAR_KEYS = [
  'webdesk_guest_config_v1',
  'webdesk_guest_dirty',
  'webdesk_cloud_dirty',
  'webdesk_ai_sessions_v1',
  'webdesk_note_colors_v1',
  'webdesk_last_bing_rotate_date',
] as const;

function downloadEmergencyBackup(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const rawConfig = window.localStorage.getItem('webdesk_guest_config_v1');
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
  try {
    for (const key of EMERGENCY_CLEAR_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }

  try {
    const chromeCandidate = (
      globalThis as unknown as {
        chrome?: {
          runtime?: { id?: string };
          storage?: { local?: { remove?: (keys: string[], cb?: () => void) => void } };
        };
      }
    ).chrome;
    if (chromeCandidate?.runtime?.id && chromeCandidate.storage?.local?.remove) {
      chromeCandidate.storage.local.remove(['webdesk_meta', 'webdesk_pending_adds'], () => {
        window.location.reload();
      });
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
