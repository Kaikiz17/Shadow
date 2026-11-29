/** Pure helpers for the wake worker, unit-tested without Cloudflare bindings. */

export const TUNNEL_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;

export function parseTunnelUrl(label) {
  if (!label) return "";
  const m = String(label).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  return m && TUNNEL_RE.test(m[0]) ? m[0] : "";
}

export function instanceState(inst, now, wakingUntil) {
  const actual = inst?.actual_status || inst?.cur_state || "";
  const intended = inst?.intended_status || inst?.next_state || "";
  const url = parseTunnelUrl(inst?.label);
  const running = actual === "running" || intended === "running";
  if (running && url) return { state: "ready", url };
  if (running || (wakingUntil && now < wakingUntil)) return { state: "waking", url: url || undefined };
  return { state: "asleep" };
}

export function creditOk(credit, floor) {
  const n = Number(credit);
  return Number.isFinite(n) && n >= Number(floor);
}

export function pruneStarts(starts, now, windowMs = 60 * 60 * 1000) {
  return (Array.isArray(starts) ? starts : []).filter((t) => now - Number(t) < windowMs);
}

export function canStart(starts, maxPerHour, now) {
  return pruneStarts(starts, now).length < Number(maxPerHour);
}

export function validReportUrl(url) {
  return typeof url === "string" && TUNNEL_RE.test(url);
}

/** HMAC-SHA256 hex of `${ts}:${url}` — used by POST /report. */
export async function signReport(secret, ts, url) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${url}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function reportFresh(ts, now, skewSec = 120) {
  const t = Number(ts);
  return Number.isFinite(t) && Math.abs(now - t) <= skewSec;
}
