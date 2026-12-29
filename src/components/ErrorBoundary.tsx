import React from "react";
import { RefreshCw, AlertTriangle } from "lucide-react";

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
}

/**
 * Prevents unhandled React runtime or stale-chunk errors from leaving the PWA on a blank/black screen.
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const msg = String(error?.message || error || "").toLowerCase();
    const isChunkError =
      msg.includes("loading chunk") ||
      msg.includes("failed to fetch dynamically imported module") ||
      msg.includes("importing a module script failed") ||
      msg.includes("dynamically imported module");
    return { hasError: true, isChunkError };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[PWA ErrorBoundary]", error, info);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleReset = () => {
    this.setState({ hasError: false, isChunkError: false });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-dvh w-full bg-charcoal text-primary-foreground flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-sm rounded-3xl border border-gold/20 bg-charcoal/95 p-7 text-center shadow-2xl space-y-5">
          <div className="mx-auto w-14 h-14 rounded-full bg-rose/15 border border-rose/30 flex items-center justify-center">
            <AlertTriangle className="w-7 h-7 text-brand-soft" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-heading text-xl font-semibold text-primary-foreground">
              {this.state.isChunkError ? "Atualização disponível" : "Algo deu errado na tela"}
            </h1>
            <p className="font-body text-[13px] text-primary-foreground/70 leading-relaxed">
              {this.state.isChunkError
                ? "Uma nova versão do aplicativo foi publicada. Toque abaixo para atualizar."
                : "Ocorreu um erro inesperado ao exibir esta tela. Recarregue para continuar normalmente."}
            </p>
          </div>
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="ios-press w-full py-3.5 rounded-full bg-rose text-primary-foreground font-body font-semibold text-[14px] flex items-center justify-center gap-2 shadow-lg"
            >
              <RefreshCw className="w-4 h-4" />
              Recarregar aplicativo
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="ios-press w-full py-3 rounded-full bg-primary-foreground/[0.06] border border-primary-foreground/[0.1] text-primary-foreground/80 font-body text-[13px]"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
