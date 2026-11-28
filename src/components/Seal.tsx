import type { ReactNode } from "react";
import type { NetState } from "../types";
import { cn } from "../lib/cn";

export function Seal({
  state,
  onClick,
  className,
}: {
  state: NetState;
  onClick: () => void;
  className?: string;
}) {
  const leaking = state.externalSucceeded > 0;
  const cloud = !leaking && (state.cloudRequests ?? 0) > 0;
  const label = leaking ? "Leak" : cloud ? "🔒 Encrypted · your server" : state.bytesSent === 0 ? "0 bytes sent" : `${state.bytesSent} bytes sent`;
  return (
    <button
      type="button"
      data-testid="seal"
      onClick={onClick}
      aria-label={`Network seal, ${label}`}
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-2.5 text-xs font-medium sm:px-3 sm:text-sm",
        leaking ? "bg-danger text-ink" : cloud || state.bytesSent === 0 ? "bg-seal text-seal-ink" : "bg-warn text-ink",
        className,
      )}
    >
      <span className={cn("h-2 w-2 rounded-full", leaking ? "bg-ink" : "bg-seal-ink")} />
      {label}
    </button>
  );
}

export function Wordmark({ children }: { children?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="font-serif text-2xl leading-none tracking-tight text-paper">Shadow</p>
      {children}
    </div>
  );
}
