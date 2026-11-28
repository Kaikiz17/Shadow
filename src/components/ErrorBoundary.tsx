import { Component, type ReactNode } from "react";

export class ErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { message: error.message || "Unknown error" };
  }

  render() {
    if (!this.state.message) return this.props.children;
    return (
      <main className="grid min-h-dvh place-items-center bg-ink px-6 text-paper">
        <div className="max-w-md">
          <h1 className="font-serif text-4xl">Shadow hit a bug</h1>
          <p className="mt-3 text-sm leading-6 text-muted">{this.state.message}</p>
          <button type="button" className="mt-6 text-sm underline" onClick={() => location.reload()}>
            Reload Shadow
          </button>
        </div>
      </main>
    );
  }
}
