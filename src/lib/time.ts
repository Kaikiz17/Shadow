export type TtlId = "off" | "30s" | "5m" | "1h" | "24h";

export const TTL_OPTIONS: { id: TtlId; label: string; ms: number | null }[] = [
  { id: "off", label: "Off", ms: null },
  { id: "30s", label: "30 seconds", ms: 30_000 },
  { id: "5m", label: "5 minutes", ms: 5 * 60_000 },
  { id: "1h", label: "1 hour", ms: 60 * 60_000 },
  { id: "24h", label: "24 hours", ms: 24 * 60 * 60_000 },
];

export function ttlIdFromMs(ms: number | null): TtlId {
  const match = TTL_OPTIONS.find((option) => option.ms === ms);
  return match?.id ?? "off";
}

export function isExpired(expiresAt: number | null, now: number): boolean {
  return expiresAt != null && now >= expiresAt;
}

export function formatRemaining(ms: number): string {
  const safe = Math.max(0, ms);
  const total = Math.ceil(safe / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function chatTitle(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "New chat";
  if (flat.length <= 48) return flat;
  return `${flat.slice(0, 47)}…`;
}
