import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw, X } from 'lucide-react';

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

  componentDidUpdate(
    prevProps: ModalErrorBoundaryProps,
    prevState: ModalErrorBoundaryState,
  ): void {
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
