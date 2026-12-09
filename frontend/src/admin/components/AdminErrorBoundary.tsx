import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { adminT, type AppLocale, getLocale, subscribeLocale } from '../i18n/index.ts';

export interface AdminErrorBoundaryProps {
  children: React.ReactNode;
}

interface AdminErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  locale: AppLocale;
}

export class AdminErrorBoundary extends React.Component<
  AdminErrorBoundaryProps,
  AdminErrorBoundaryState
> {
  private unsubscribeLocale: (() => void) | null = null;

  constructor(props: AdminErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      locale: getLocale(),
    };
  }

  componentDidMount(): void {
    this.unsubscribeLocale = subscribeLocale(() => {
      const next = getLocale();
      if (next !== this.state.locale) {
        this.setState({ locale: next });
      }
    });
  }

  componentWillUnmount(): void {
    this.unsubscribeLocale?.();
    this.unsubscribeLocale = null;
  }

  static getDerivedStateFromError(error: Error): Partial<AdminErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('[WebDesk AdminErrorBoundary]', error, errorInfo);
  }

  private handleRecover = (): void => {
    this.setState({ hasError: false, error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = this.state.locale;
    return (
      <div className="min-h-screen w-full admin-surface-bg flex items-center justify-center p-4">
        <div className="admin-card w-[460px] max-w-full p-6 space-y-4 shadow-xl">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h1 className="text-sm font-bold text-[var(--mac-text-primary)]">
                {adminT('error.title', undefined, locale)}
              </h1>
              <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                {adminT('error.desc', undefined, locale)}
              </p>
            </div>
          </div>

          {this.state.error?.message && (
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 font-mono text-[11px] text-rose-700 dark:text-rose-300 break-words max-h-28 overflow-y-auto mac-scrollbar">
              {this.state.error.message}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-2 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {adminT('error.retry', undefined, locale)}
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] hover:brightness-95 px-3.5 py-2 text-xs font-semibold text-white transition-all cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {adminT('error.reload', undefined, locale)}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
