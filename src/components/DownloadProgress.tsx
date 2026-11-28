import type { ModelStatus } from "../lib/engine";
import { cn } from "../lib/cn";

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(bytes > 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function DownloadProgress({ model, className }: { model: ModelStatus; className?: string }) {
  const pct = model.progress == null ? null : Math.round(model.progress);
  const sizes = model.totalBytes ? `${mb(model.loadedBytes ?? 0)} of ${mb(model.totalBytes)}` : null;
  return (
    <div className={cn("text-sm", className)} data-testid="download-progress">
      <div className="flex items-baseline justify-between gap-3">
        <p className="truncate text-paper">{model.detail}</p>
        <p className="shrink-0 tabular-nums text-faint">{sizes ?? (pct != null ? `${pct}%` : "")}</p>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-sunken">
        <div
          className={cn("h-full rounded-full bg-seal transition-[width] duration-300", pct == null && "w-1/3 animate-pulse")}
          style={pct != null ? { width: `${Math.max(2, pct)}%` } : undefined}
        />
      </div>
      {model.downloading ? (
        <p className="mt-1 text-xs text-faint">
          One-time download. Keep this screen open until it finishes. Once it is done, Shadow works offline and never downloads it again.
        </p>
      ) : null}
    </div>
  );
}
