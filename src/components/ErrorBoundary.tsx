import { Component, type ReactNode } from "react";

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="grid min-h-dvh place-items-center bg-ink px-6 text-paper">
        <div className="max-w-md">
          <h1 className="font-serif text-4xl">Something went wrong</h1>
          <p className="mt-3 text-sm leading-6 text-muted">Reload the page to continue. Your chats stay on this device.</p>
          <button type="button" className="mt-6 text-sm underline" onClick={() => location.reload()}>
            Reload Shadow
          </button>
        </div>
      </main>
    );
  }
}
