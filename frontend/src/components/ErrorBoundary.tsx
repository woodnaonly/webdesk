import React from 'react';
import { AlertTriangle, Download, RefreshCw, RotateCcw } from 'lucide-react';
import { type AppLocale, getLocale, subscribeLocale, t } from '@/i18n';
import {
  clearLocalCacheAndReload,
  downloadEmergencyBackup,
} from './error-boundary/emergencyRecovery';

export {
  ModalErrorBoundary,
  type ModalErrorBoundaryProps,
  lazyWithRetry,
} from './error-boundary/ModalErrorBoundary';
export {
  WidgetErrorBoundary,
  type WidgetErrorBoundaryProps,
} from './error-boundary/WidgetErrorBoundary';

// ============================================================================
// Root-level Fatal Render Self-Rescue Boundary
// ============================================================================

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  confirmingReset: boolean;
  backupExported: boolean;
  locale: AppLocale;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  private unsubscribeLocale: (() => void) | null = null;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      confirmingReset: false,
      backupExported: false,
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

    const locale = this.state.locale;
    const errMsg = this.state.error?.message || t('error.unknownRender', undefined, locale);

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
              <h1 className="text-base font-bold tracking-tight">
                {t('error.appTitle', undefined, locale)}
              </h1>
              <p className="text-xs text-white/75 leading-relaxed">
                {t('error.appDesc', undefined, locale)}
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-black/30 border border-white/12 px-3 py-2 font-mono text-[11px] text-rose-200/90 break-words max-h-24 overflow-y-auto mac-scrollbar select-text">
            {errMsg}
          </div>

          {this.state.backupExported && (
            <div className="rounded-xl bg-emerald-500/20 border border-emerald-400/30 px-3 py-2 text-xs text-emerald-200">
              {t('error.backupExportedHint', undefined, locale)}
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
                {t('error.tryRecover', undefined, locale)}
              </button>

              <button
                type="button"
                onClick={this.handleDownloadBackup}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--p-c)] hover:brightness-95 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {t('error.exportBackup', undefined, locale)}
              </button>
            </div>

            {this.state.confirmingReset ? (
              <div className="rounded-xl bg-rose-500/20 border border-rose-400/35 p-3 space-y-2">
                <p className="text-xs text-rose-100 leading-relaxed">
                  {t('error.confirmResetDesc', undefined, locale)}
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => this.setState({ confirmingReset: false })}
                    className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs text-white transition cursor-pointer"
                  >
                    {t('common.cancel', undefined, locale)}
                  </button>
                  <button
                    type="button"
                    onClick={this.handleResetAndReload}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-xs font-semibold text-white transition cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {t('error.confirmResetBtn', undefined, locale)}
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
                {t('error.clearCacheReload', undefined, locale)}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
