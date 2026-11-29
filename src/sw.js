import { cleanupOutdatedCaches, matchPrecache, precache } from "workbox-precaching";

precache(self.__WB_MANIFEST);
cleanupOutdatedCaches();

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.clients.claim().then(async () => {
      await dropCachedCloudConfig();
      try {
        const response = await fetch(freshCloudUrl(), { cache: "no-store" });
        rememberWake(response);
      } catch {
        /* the page will fetch cloud.json itself */
      }
    }),
  );
});

const MODEL_CACHE = "shadow-models";

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") {
    // Only same-origin writes, plus encrypted chat POSTs and wake/status calls.
    const allowedPost = isCloudHost(url) && (url.pathname === "/chat" || url.pathname === "/wake");
    if (url.origin !== self.location.origin && !allowedPost) event.respondWith(Response.error());
    return;
  }

  // Network guard for the page and the model worker: only this site, Hugging Face model files, and Shadow's own endpoints.
  if (url.origin !== self.location.origin && !isModelHost(url.hostname) && !isCloudHost(url)) {
    event.respondWith(Response.error());
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(serveNavigation());
    return;
  }

  if (url.origin === self.location.origin && url.pathname.endsWith("/cloud.json")) {
    event.respondWith(fetchCloudConfig());
    return;
  }

  if (url.origin === self.location.origin && url.pathname.includes("/models/")) {
    event.respondWith(cacheModel(event.request));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(serveShell(event.request));
  }
});

async function serveNavigation() {
  const shell = await findShell();
  if (!shell) {
    try {
      return isolate(await fetch(new URL("index.html", self.registration.scope)));
    } catch {
      return Response.error();
    }
  }
  return isolate(shell);
}

async function findShell() {
  const scopePath = new URL(self.registration.scope).pathname.replace(/\/$/, "");
  const candidates = ["index.html", "/index.html", `${scopePath}/index.html`];
  for (const name of candidates) {
    const hit = await matchPrecache(name);
    if (hit) return hit;
  }
  const names = await caches.keys();
  for (const name of names) {
    if (!name.includes("precache")) continue;
    const cache = await caches.open(name);
    const keys = await cache.keys();
    const index = keys.find((request) => request.url.endsWith("/index.html"));
    if (!index) continue;
    const hit = await cache.match(index);
    if (hit) return hit;
  }
  return null;
}

async function serveShell(request) {
  const url = new URL(request.url);
  const scopePath = new URL(self.registration.scope).pathname;
  const relative = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname.replace(/^\//, "");
  const hit =
    (await matchPrecache(relative)) ||
    (await matchPrecache(url.pathname)) ||
    (await matchPrecache(decodeURIComponent(relative)));
  if (hit) return isolateSameOrigin(hit, request);
  return isolateSameOrigin(await fetch(request), request);
}

// Worker scripts (onnxruntime spawns pthread workers from its .mjs file) must carry
// COEP themselves, otherwise Chrome blocks them with ERR_BLOCKED_BY_RESPONSE.
function isolateSameOrigin(response, request) {
  if (!response || response.type === "opaque" || response.type === "opaqueredirect" || response.status === 206 || response.status === 101) {
    return response;
  }
  return isolate(response);
}

function isolate(response) {
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function cacheModel(request) {
  const cache = await caches.open(MODEL_CACHE);
  const clean = new URL(request.url);
  clean.search = "";
  const key = clean.toString();
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.status !== 206 && !request.headers.has("range")) {
    const copy = response.clone();
    cache.put(key, copy).then(
      () => notify({ ok: true, url: key }),
      (error) => notify({ ok: false, url: key, error: String(error) }),
    );
  }
  return response;
}

function notify(data) {
  self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
    for (const client of clients) client.postMessage({ type: "shadow-model-cached", ...data });
  });
}

// Encrypted chat tunnel, plus the optional always-on wake worker listed in cloud.json.
let wakeOrigin = "";

function freshCloudUrl() {
  const url = new URL("cloud.json", self.registration.scope);
  url.searchParams.set("t", String(Date.now()));
  return url.href;
}

async function dropCachedCloudConfig() {
  const names = await caches.keys();
  await Promise.all(
    names.map(async (name) => {
      const cache = await caches.open(name);
      const keys = await cache.keys();
      await Promise.all(keys.filter((request) => new URL(request.url).pathname.endsWith("/cloud.json")).map((request) => cache.delete(request)));
    }),
  );
}

async function fetchCloudConfig() {
  try {
    const response = await fetch(freshCloudUrl(), { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    rememberWake(response.clone());
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch {
    // Never serve an empty config: that makes a live server look asleep.
    return Response.error();
  }
}

function rememberWake(response) {
  response
    .clone()
    .json()
    .then((cfg) => {
      if (cfg && typeof cfg.wake === "string") {
        try {
          const parsed = new URL(cfg.wake);
          if (parsed.protocol === "https:") wakeOrigin = parsed.origin;
        } catch {
          /* ignore bad wake URL */
        }
      }
    })
    .catch(() => undefined);
}

function isCloudHost(url) {
  if (url.protocol === "https:" && url.hostname.endsWith(".trycloudflare.com")) return true;
  return Boolean(wakeOrigin) && url.origin === wakeOrigin;
}

function isModelHost(host) {
  return host === "huggingface.co" || host.endsWith(".huggingface.co") || host === "hf.co" || host.endsWith(".hf.co");
}
