/**
 * Shadow wake-on-demand API. The Vast key never leaves this worker.
 * Chat itself goes to the instance tunnel, end-to-end encrypted, after GET /status.
 */
import { canStart, creditOk, instanceState, parseTunnelUrl, pruneStarts, reportFresh, validReportUrl } from "../logic.js";

const VAST = "https://console.vast.ai/api/v0";
const STARTS_KEY = "starts";
const WAKING_KEY = "waking_until";
const URL_KEY = "url";

function cfg(env) {
  return {
    instanceId: env.INSTANCE_ID || "63063845",
    floor: Number(env.CREDIT_FLOOR || "1.70"),
    maxStarts: Number(env.MAX_STARTS_PER_HOUR || "3"),
    allow: env.ALLOW_ORIGIN || "https://kaikiz17.github.io",
    key: env.VAST_API_KEY || "",
    reportSecret: env.REPORT_SECRET || "",
  };
}

function withCors(request, body, status, allow) {
  const origin = request.headers.get("Origin") || "";
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
  if (origin === allow) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers.Vary = "Origin";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Max-Age"] = "600";
  }
  return new Response(body == null ? null : JSON.stringify(body), { status, headers });
}

async function vast(env, method, path, json) {
  const c = cfg(env);
  const res = await fetch(`${VAST}${path}`, {
    method,
    headers: { Authorization: `Bearer ${c.key}`, "Content-Type": "application/json" },
    body: json ? JSON.stringify(json) : undefined,
  });
  if (!res.ok) throw new Error("vast");
  return res.json();
}

async function storeGet(env, key) {
  if (env.KV) {
    return await env.KV.get(key, "json");
  }
  try {
    const hit = await caches.default.match(new URL(`https://shadow-wake.internal/${key}`));
    return hit ? await hit.json() : null;
  } catch {
    return null;
  }
}

async function storePut(env, key, value, ttlSec) {
  if (env.KV) {
    await env.KV.put(key, JSON.stringify(value), ttlSec ? { expirationTtl: ttlSec } : undefined);
    return;
  }
  try {
    await caches.default.put(
      new URL(`https://shadow-wake.internal/${key}`),
      new Response(JSON.stringify(value), { headers: { "Cache-Control": `max-age=${ttlSec || 86400}`, "Content-Type": "application/json" } }),
    );
  } catch {
    /* best-effort without KV */
  }
}

async function getInstance(env) {
  const c = cfg(env);
  const data = await vast(env, "GET", `/instances/${c.instanceId}/`);
  return data.instances || data;
}

async function statusPayload(env) {
  const inst = await getInstance(env);
  const now = Date.now();
  const wakingUntil = Number((await storeGet(env, WAKING_KEY)) || 0);
  const reported = await storeGet(env, URL_KEY);
  const fromLabel = parseTunnelUrl(inst?.label);
  const recent = reported && validReportUrl(reported.url) && now - Number(reported.at || 0) < 30 * 60 * 1000;
  const url = (recent && reported.url) || fromLabel || "";
  const instForState = { ...inst, label: url ? `shadow ${url}` : inst?.label };
  return instanceState(instForState, now, wakingUntil);
}

async function handleWake(env) {
  const c = cfg(env);
  const inst = await getInstance(env);
  const now = Date.now();
  const wakingUntil = Number((await storeGet(env, WAKING_KEY)) || 0);
  const current = instanceState(inst, now, wakingUntil);
  if (current.state === "ready" || current.state === "waking") return current;

  const user = await vast(env, "GET", "/users/current/");
  if (!creditOk(user.credit, c.floor)) return { state: "blocked" };

  const starts = pruneStarts((await storeGet(env, STARTS_KEY)) || [], now);
  if (!canStart(starts, c.maxStarts, now)) return { state: "blocked" };

  await vast(env, "PUT", `/instances/${c.instanceId}/`, { state: "running", label: inst?.label || "shadow waking" });
  starts.push(now);
  await storePut(env, STARTS_KEY, starts, 3600);
  await storePut(env, WAKING_KEY, now + 15 * 60 * 1000, 15 * 60);
  return { state: "waking" };
}

async function handleReport(request, env) {
  const c = cfg(env);
  if (!c.reportSecret) return { ok: false, status: 404 };
  let body;
  try {
    body = await request.json();
  } catch {
    return { ok: false, status: 400 };
  }
  const ts = String(body.ts || "");
  const url = String(body.url || "");
  const sig = String(body.sig || "");
  if (!validReportUrl(url) || !reportFresh(ts, Math.floor(Date.now() / 1000))) return { ok: false, status: 400 };
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(c.reportSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const hex = sig.replace(/[^0-9a-f]/g, "");
  if (hex.length !== 64) return { ok: false, status: 403 };
  const bytes = new Uint8Array(hex.match(/../g).map((b) => parseInt(b, 16)));
  const ok = await crypto.subtle.verify("HMAC", key, bytes, enc.encode(`${ts}:${url}`));
  if (!ok) return { ok: false, status: 403 };
  await storePut(env, URL_KEY, { url, at: Date.now() }, 3600);
  return { ok: true, status: 200, body: { ok: true } };
}

export default {
  async fetch(request, env) {
    const c = cfg(env);
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (origin !== c.allow) return withCors(request, null, 403, c.allow);
      return withCors(request, null, 204, c.allow);
    }

    try {
      if (request.method === "GET" && url.pathname === "/status") {
        if (origin && origin !== c.allow) return withCors(request, { state: "asleep" }, 403, c.allow);
        const st = await statusPayload(env);
        return withCors(request, st, 200, c.allow);
      }
      if (request.method === "POST" && url.pathname === "/wake") {
        if (origin !== c.allow) return withCors(request, { state: "asleep" }, 403, c.allow);
        if (!c.key) return withCors(request, { state: "blocked" }, 200, c.allow);
        const st = await handleWake(env);
        return withCors(request, st, 200, c.allow);
      }
      if (request.method === "POST" && url.pathname === "/report") {
        const result = await handleReport(request, env);
        return withCors(request, result.body || { ok: false }, result.status, c.allow);
      }
      return withCors(request, { ok: false }, 404, c.allow);
    } catch {
      return withCors(request, { state: "asleep" }, 200, c.allow);
    }
  },
};
