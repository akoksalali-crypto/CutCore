import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, errorInfo: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error, errorInfo: null };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ error, errorInfo });
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleClearAutosaveAndReload = (): void => {
    try {
      window.localStorage.removeItem("lightcore-autosave-v1");
    } catch {
      // localStorage erişilemiyorsa yoksay
    }
    window.location.reload();
  };

  render(): ReactNode {
    const { error, errorInfo } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="min-h-screen w-screen bg-[#121417] text-[#e5e7eb] flex items-center justify-center p-6">
        <div className="max-w-xl w-full rounded-xl border border-red-500/40 bg-[#1e2228] shadow-2xl p-6 space-y-4">
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-red-400">
              LightCore Studio beklenmeyen bir hatayla karşılaştı
            </h1>
            <p className="text-xs text-[#94a3b8]">
              Arayüz güvenli bir duruma alındı. Çalışmanızı kurtarmayı deneyebilir veya otomatik
              yedeği temizleyerek yeniden başlatabilirsiniz.
            </p>
          </div>

          <div className="rounded border border-[#303641] bg-[#121417] p-3 text-xs font-mono text-red-300 break-words">
            {error.message || String(error)}
          </div>

          {errorInfo?.componentStack && (
            <details className="rounded border border-[#303641] bg-[#121417] p-2 text-[11px] font-mono text-[#94a3b8]">
              <summary className="cursor-pointer select-none text-[#e5e7eb]">
                Teknik detaylar (stack trace)
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap">
                {errorInfo.componentStack}
              </pre>
            </details>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={this.handleClearAutosaveAndReload}
              className="h-8 px-3 rounded border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-medium"
            >
              Otomatik Yedeği Temizle ve Yenile
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="h-8 px-3 rounded bg-[#3b82f6] hover:opacity-90 text-white text-xs font-medium"
            >
              Uygulamayı Yenile
            </button>
          </div>
        </div>
      </div>
    );
  }
}
