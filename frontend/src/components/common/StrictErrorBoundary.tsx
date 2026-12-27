"use client";

import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";

interface Props {
  children?: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class StrictErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[StrictErrorBoundary] CRITICAL RENDER CRASH CAUGHT:", error);
    console.error("[StrictErrorBoundary] Component Stack:", errorInfo.componentStack);
    this.setState({ errorInfo });
  }

  public handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
    this.props.onReset?.();
  };

  public handleReload = () => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  public render() {
    if (this.state.hasError) {
      const error = this.state.error;
      const errorInfo = this.state.errorInfo;

      return (
        <div className="flex min-h-[400px] w-full items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-4xl rounded-card border-2 border-danger-border bg-surface p-6 sm:p-8 text-fg shadow-e3">
            <div className="flex items-center gap-3 border-b border-danger-border pb-4">
              <div className="grid size-10 shrink-0 place-items-center rounded-control bg-danger-bg text-danger">
                <AlertTriangle className="size-6" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-danger">
                  {this.props.fallbackTitle ?? "Critical Frontend Render Crash Caught"}
                </h2>
                <p className="text-xs text-fg-muted">
                  An unhandled exception stopped this component from rendering. Diagnostic stack trace is displayed below.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-4">
              {/* Error Message */}
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-fg-muted">
                  Error Message:
                </span>
                <p className="mt-1 rounded-field border border-danger-border bg-danger-bg p-3 font-mono text-sm font-semibold text-danger">
                  {error?.message || "Unknown error occurred"}
                </p>
              </div>

              {/* Error Stack */}
              {error?.stack && (
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-fg-muted">
                    Error Stack:
                  </span>
                  <pre className="mt-1 max-h-48 overflow-auto rounded-field border border-border bg-bg-subtle p-3 font-mono text-xs text-fg whitespace-pre-wrap select-all">
                    {error.stack}
                  </pre>
                </div>
              )}

              {/* Component Stack */}
              {errorInfo?.componentStack && (
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-fg-muted">
                    Component Stack Trace:
                  </span>
                  <pre className="mt-1 max-h-36 overflow-auto rounded-field border border-border bg-bg-subtle p-3 font-mono text-xs text-fg-muted whitespace-pre-wrap select-all">
                    {errorInfo.componentStack}
                  </pre>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="mt-6 flex flex-wrap gap-3 border-t border-border pt-4">
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex items-center gap-2 rounded-control bg-danger px-4 py-2 text-sm font-semibold text-brand-fg shadow-e1 hover:opacity-90 transition-opacity cursor-pointer"
              >
                <RotateCcw className="size-4" />
                Sahifani qayta yuklash (Reload)
              </button>
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm font-semibold text-fg hover:bg-surface-hover transition-colors cursor-pointer"
              >
                <RefreshCw className="size-4" />
                Komponentni qayta tiklash (Retry)
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
