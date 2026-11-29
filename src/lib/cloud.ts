/**
 * Encrypted replies from George's own GPU instance on Vast.ai.
 * Every request is sealed with AES-256-GCM under a key from ECDH P-256 between a fresh per-session
 * browser key and the server key pinned below. TLS (Cloudflare tunnel) is a second layer on top.
 * The server keeps no logs and stores nothing; see cloud/server.py.
 * The Vast API key is never in the browser. Waking the instance is done by a separate always-on
 * worker (cloud/wake-worker) when `cloud.json` includes a `wake` URL.
 */
import { CLOUD_PUBKEY } from "../config";

const INFO = new TextEncoder().encode("shadow-cloud-v1");
const CONNECT_MS = 8000;
const FIRST_MS = 30_000;
const STALL_MS = 20_000;
const WAKE_TIMEOUT_MS = 240_000;
const WAKE_POLL_MS = 3000;

export type CloudState = "off" | "checking" | "online" | "asleep" | "waking" | "unavailable";
export type Receipt = { sentBytes: number; receivedBytes: number; sample: string; server: string };
export type WakeTick = { elapsedMs: number; state: "waking" | "ready" | "blocked" | "asleep" };

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

let endpoint: string | null = null;
let wakeEndpoint: string | null = null;
let session: { pair: CryptoKeyPair; epk: Uint8Array; key: CryptoKey } | null = null;

declare global {
  interface Window {
    shadowCloudHost?: string;
    shadowWakeHost?: string;
  }
}

async function timed(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function validTunnel(url: string): boolean {
  return /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url);
}

function validWake(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (parsed.hostname.endsWith(".workers.dev") || parsed.hostname.endsWith(".trycloudflare.com"));
  } catch {
    return false;
  }
}

async function verifyEndpoint(url: string): Promise<boolean> {
  if (!CLOUD_PUBKEY || !validTunnel(url)) return false;
  try {
    window.shadowCloudHost = new URL(url).host;
    const health = await (await timed(`${url}/health`, { cache: "no-store" }, CONNECT_MS)).json();
    if (!health.ok || !health.ready || health.pub !== CLOUD_PUBKEY) {
      console.info(`Shadow: endpoint check failed (ready ${health.ready}, key ${health.pub === CLOUD_PUBKEY ? "ok" : "mismatch"})`);
      return false;
    }
    endpoint = url;
    return true;
  } catch (error) {
    console.info("Shadow: endpoint unreachable", error instanceof Error ? error.message : error);
    return false;
  }
}

async function readConfig(): Promise<{ url: string; until: number | null; wake: string | null }> {
  const cfg = await (await timed(`${import.meta.env.BASE_URL}cloud.json?t=${Date.now()}`, { cache: "no-store", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } }, CONNECT_MS)).json();
  const url = String(cfg.url || "");
  const until = typeof cfg.until === "number" ? cfg.until : null;
  const wake = typeof cfg.wake === "string" && validWake(cfg.wake) ? cfg.wake.replace(/\/$/, "") : null;
  wakeEndpoint = wake;
  if (wake) {
    try {
      window.shadowWakeHost = new URL(wake).host;
    } catch {
      window.shadowWakeHost = undefined;
    }
  }
  return { url, until, wake };
}

/** Reads the current server address (it changes when the server wakes) and checks it holds the pinned key. */
export async function checkCloud(): Promise<boolean> {
  if (!CLOUD_PUBKEY) return false;
  try {
    const cfg = await readConfig();
    // If a scheduled window is set and still open, try that URL first.
    if (cfg.url && (cfg.until == null || Date.now() <= cfg.until) && (await verifyEndpoint(cfg.url))) return true;
    if (!cfg.wake) {
      // After a scheduled window lapses, do not knock on a dead tunnel.
      console.info("Shadow: outside a scheduled awake window");
      return false;
    }
    // Woken through the wake worker: cloud.json stays empty, so re-check the address we
    // already verified, then ask the worker (read-only GET, never starts anything).
    if (endpoint && (await verifyEndpoint(endpoint))) return true;
    const st = await (await timed(`${cfg.wake}/status`, { cache: "no-store" }, CONNECT_MS)).json();
    const url = typeof st.url === "string" ? st.url : "";
    return Boolean(url) && (await verifyEndpoint(url));
  } catch (error) {
    console.info("Shadow: cloud unreachable", error instanceof Error ? error.message : error);
    return false;
  }
}

export function hasWakeEndpoint(): boolean {
  return Boolean(wakeEndpoint);
}

let wakeFlight: Promise<boolean> | null = null;
let wakeListeners = new Set<(tick: WakeTick) => void>();

async function runWake(): Promise<boolean> {
  const tick = (t: WakeTick) => {
    for (const listener of wakeListeners) listener(t);
  };
  if (await checkCloud()) return true;
  if (!wakeEndpoint) return false;
  tick({ elapsedMs: 0, state: "waking" });
  try {
    await timed(`${wakeEndpoint}/wake`, { method: "POST" }, CONNECT_MS);
  } catch {
    /* still poll /status; the start may already be in flight */
  }
  const started = Date.now();
  while (Date.now() - started < WAKE_TIMEOUT_MS) {
    tick({ elapsedMs: Date.now() - started, state: "waking" });
    try {
      const st = await (await timed(`${wakeEndpoint}/status`, { cache: "no-store" }, CONNECT_MS)).json();
      if (st.state === "blocked") {
        tick({ elapsedMs: Date.now() - started, state: "blocked" });
        return false;
      }
      const url = typeof st.url === "string" ? st.url : "";
      if (url && (await verifyEndpoint(url))) {
        tick({ elapsedMs: Date.now() - started, state: "ready" });
        return true;
      }
    } catch {
      /* keep waiting */
    }
    await new Promise((resolve) => setTimeout(resolve, WAKE_POLL_MS));
  }
  tick({ elapsedMs: Date.now() - started, state: "asleep" });
  return false;
}

/**
 * Starts the instance if needed, polls until the pinned-key health check passes, or times out.
 * Only one wake runs at a time: a page-open wake and a send share the same wait. Aborting `signal`
 * stops this caller waiting; it does not cancel the shared wake.
 */
export async function ensureAwake(onTick?: (tick: WakeTick) => void, signal?: AbortSignal): Promise<boolean> {
  if (!wakeFlight) {
    if (await checkCloud()) return true;
    if (!wakeEndpoint) return false;
    if (!wakeFlight) {
      wakeFlight = runWake().finally(() => {
        wakeFlight = null;
        wakeListeners = new Set();
      });
    }
  }
  const flight = wakeFlight;
  if (onTick) wakeListeners.add(onTick);
  try {
    if (!signal) return await flight;
    if (signal.aborted) return false;
    return await new Promise<boolean>((resolve) => {
      const stop = () => resolve(false);
      signal.addEventListener("abort", stop, { once: true });
      flight.then(resolve, () => resolve(false)).finally(() => signal.removeEventListener("abort", stop));
    });
  } finally {
    if (onTick) wakeListeners.delete(onTick);
  }
}

/** The wake currently running, if any (does not start one). */
export function wakeInFlight(): Promise<boolean> | null {
  return wakeFlight;
}

/** Page opened: if a wake worker is configured and the server is not already up, start waking it now. */
export async function wakeOnVisit(): Promise<boolean> {
  if (!CLOUD_PUBKEY) return false;
  if (!wakeEndpoint) {
    try {
      await readConfig();
    } catch {
      return false;
    }
  }
  if (!wakeEndpoint) return false;
  return ensureAwake();
}

async function getSession() {
  if (session) return session;
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
  const epk = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const spkBytes = unb64(CLOUD_PUBKEY);
  const spk = await crypto.subtle.importKey("raw", spkBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: spk }, pair.privateKey, 256);
  const hk = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const salt = new Uint8Array(epk.length + spkBytes.length);
  salt.set(epk);
  salt.set(spkBytes, epk.length);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: INFO }, hk, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  session = { pair, epk, key };
  return session;
}

export class CloudError extends Error {
  partial: boolean;
  constructor(message: string, partial: boolean) {
    super(message);
    this.partial = partial;
  }
}

/** Streams an encrypted reply. Rejects with CloudError; `partial` tells whether some text already arrived. */
export async function cloudReply(
  messages: { role: string; content: string | unknown }[],
  onText: (chunk: string) => void,
  signal: AbortSignal,
): Promise<{ text: string; tokens: number; receipt: Receipt }> {
  if (!endpoint) throw new CloudError("Cloud is not connected.", false);
  const hasImage = messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part && typeof part === "object" && (part as { type?: string }).type === "image_url"));
  const firstMs = hasImage ? 60_000 : FIRST_MS;
  const s = await getSession();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ ts: Date.now(), messages, max_tokens: 1024 }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: INFO }, s.key, plain));
  const body = JSON.stringify({ epk: b64(s.epk), iv: b64(iv), ct: b64(ct) });
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  signal.addEventListener("abort", abort);
  let timer = setTimeout(abort, CONNECT_MS);
  let text = "";
  let tokens = 0;
  let received = 0;
  try {
    let response: Response;
    try {
      response = await fetch(`${endpoint}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: ctl.signal, cache: "no-store" });
    } catch {
      throw new CloudError(signal.aborted ? "cancelled" : "Cloud unreachable", false);
    }
    if (!response.ok || !response.body) throw new CloudError(`Cloud error ${response.status}`, false);
    clearTimeout(timer);
    timer = setTimeout(abort, firstMs);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        throw new CloudError(signal.aborted ? "cancelled" : "Cloud stream stalled", text.length > 0);
      }
      if (chunk.done) break;
      received += chunk.value.byteLength;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const raw = unb64(line);
        const msg = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: INFO }, s.key, raw.slice(12))));
        if (msg.error) throw new CloudError(String(msg.error), text.length > 0);
        if (typeof msg.t === "string") {
          const piece = text ? msg.t : msg.t.replace(/^\s+/, "");
          text += piece;
          tokens += 1;
          if (piece) onText(piece);
          clearTimeout(timer);
          timer = setTimeout(abort, STALL_MS);
        }
        if (msg.done) tokens = msg.tokens || tokens;
      }
    }
    return { text, tokens, receipt: { sentBytes: body.length, receivedBytes: received, sample: b64(ct.slice(0, 24)), server: new URL(endpoint).host } };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
