import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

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
      // biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard; retry action is a semantic button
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
