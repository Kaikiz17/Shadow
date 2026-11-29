(function () {
  const state = {
    bytesSent: 0,
    attempts: 0,
    blocked: 0,
    externalAttempts: 0,
    externalBlocked: 0,
    externalSucceeded: 0,
    sameOrigin: 0,
    modelDownloads: 0,
    cloudRequests: 0,
    cloudBytes: 0,
    log: [],
  };
  const listeners = new Set();

  function snapshot() {
    return {
      bytesSent: state.bytesSent,
      attempts: state.attempts,
      blocked: state.blocked,
      externalAttempts: state.externalAttempts,
      externalBlocked: state.externalBlocked,
      externalSucceeded: state.externalSucceeded,
      sameOrigin: state.sameOrigin,
      modelDownloads: state.modelDownloads,
      cloudRequests: state.cloudRequests,
      cloudBytes: state.cloudBytes,
      log: state.log.map((entry) => ({ ...entry })),
    };
  }

  function emit() {
    const next = snapshot();
    for (const listener of listeners) listener(next);
  }

  function record(entry) {
    state.attempts += 1;
    if (entry.cloud && entry.bytesSent > 0 && entry.ok) {
      // Encrypted chat to the user's own Shadow Cloud server (ciphertext only), counted separately.
      state.cloudRequests += 1;
      state.cloudBytes += entry.bytesSent || 0;
    } else if (!entry.cloud) state.bytesSent += entry.bytesSent || 0;
    if (entry.cloud) {
      /* the user's own Shadow Cloud server: health checks and encrypted chat, never counted as a leak */
    } else if (entry.external && entry.model) {
      // One-time model weight download from Hugging Face: a body-less GET, nothing of yours leaves.
      state.modelDownloads += 1;
    } else if (entry.external) {
      state.externalAttempts += 1;
      if (entry.blocked) state.externalBlocked += 1;
      if (entry.ok && !entry.blocked) state.externalSucceeded += 1;
    } else {
      state.sameOrigin += 1;
    }
    if (entry.blocked) state.blocked += 1;
    state.log.unshift(entry);
    if (state.log.length > 40) state.log.pop();
    emit();
  }

  function isExternal(url) {
    try {
      const parsed = new URL(url, location.href);
      if (parsed.protocol === "blob:" || parsed.protocol === "data:") return false;
      return parsed.origin !== location.origin;
    } catch {
      return true;
    }
  }

  function isModelDownload(url, method, bytes) {
    if (bytes !== 0 || (method !== "GET" && method !== "HEAD")) return false;
    try {
      const host = new URL(url, location.href).hostname;
      return host === "huggingface.co" || host.endsWith(".huggingface.co") || host === "hf.co" || host.endsWith(".hf.co");
    } catch {
      return false;
    }
  }

  function isCloud(url) {
    try {
      const host = new URL(url, location.href).hostname;
      if (window.shadowCloudHost && host === window.shadowCloudHost && host.endsWith(".trycloudflare.com")) return true;
      if (window.shadowWakeHost && host === window.shadowWakeHost) return true;
      return false;
    } catch {
      return false;
    }
  }

  function bodySize(body) {
    if (body == null) return 0;
    if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
    if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString()).byteLength;
    if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
    if (body instanceof ArrayBuffer) return body.byteLength;
    if (ArrayBuffer.isView(body)) return body.byteLength;
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      let total = 0;
      for (const [, value] of body.entries()) {
        total += typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.size || 0;
      }
      return total;
    }
    return 0;
  }

  const originalFetch = window.fetch.bind(window);
  window.fetch = async function shadowFetch(input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method =
      (init && init.method) ||
      (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET");
    const bytes = bodySize(init && "body" in init ? init.body : null);
    const external = isExternal(url);
    const model = external && isModelDownload(url, String(method || "GET").toUpperCase(), bytes);
    const cloud = external && isCloud(url);
    const started = performance.now();
    try {
      const response = await originalFetch(input, init);
      record({
        kind: "fetch",
        method: String(method || "GET").toUpperCase(),
        url: String(url).slice(0, 180),
        bytesSent: bytes,
        external,
        model,
        cloud,
        blocked: false,
        ok: true,
        status: response.status,
        error: "",
        ms: Math.round(performance.now() - started),
      });
      return response;
    } catch (error) {
      record({
        kind: "fetch",
        method: String(method || "GET").toUpperCase(),
        url: String(url).slice(0, 180),
        bytesSent: 0,
        external,
        model,
        cloud,
        blocked: true,
        ok: false,
        status: 0,
        error: error && error.message ? String(error.message).slice(0, 200) : "failed",
        ms: Math.round(performance.now() - started),
      });
      throw error;
    }
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function shadowOpen(method, url) {
    this.__shadow = { method: String(method || "GET"), url: String(url) };
    return originalOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function shadowSend(body) {
    const meta = this.__shadow || { method: "GET", url: "" };
    const external = isExternal(meta.url);
    const bytes = bodySize(body);
    const started = performance.now();
    const xhr = this;
    const finish = (blocked, ok, status, error) => {
      if (xhr.__shadowLogged) return;
      xhr.__shadowLogged = true;
      record({
        kind: "xhr",
        method: String(meta.method || "GET").toUpperCase(),
        url: String(meta.url).slice(0, 180),
        bytesSent: blocked ? 0 : bytes,
        external,
        blocked,
        ok,
        status: status || 0,
        error: error || "",
        ms: Math.round(performance.now() - started),
      });
    };
    xhr.addEventListener("load", () => finish(false, true, xhr.status, ""));
    xhr.addEventListener("error", () => finish(true, false, xhr.status, "network error"));
    xhr.addEventListener("timeout", () => finish(true, false, xhr.status, "timeout"));
    xhr.addEventListener("abort", () => finish(false, false, xhr.status, "abort"));
    try {
      return originalSend.call(xhr, body);
    } catch (error) {
      finish(true, false, 0, error && error.message ? error.message : "blocked");
      throw error;
    }
  };

  const OriginalWebSocket = window.WebSocket;
  function ShadowWebSocket(url, protocols) {
    const external = isExternal(url);
    let socket;
    try {
      socket = protocols === undefined ? new OriginalWebSocket(url) : new OriginalWebSocket(url, protocols);
    } catch (error) {
      record({
        kind: "websocket",
        method: "WS",
        url: String(url).slice(0, 180),
        bytesSent: 0,
        external,
        blocked: true,
        ok: false,
        status: 0,
        error: error && error.message ? String(error.message).slice(0, 200) : "blocked",
        ms: 0,
      });
      throw error;
    }
    if (external) {
      let settled = false;
      const settle = (blocked, ok, error) => {
        if (settled) return;
        settled = true;
        record({
          kind: "websocket",
          method: "WS",
          url: String(url).slice(0, 180),
          bytesSent: 0,
          external: true,
          blocked,
          ok,
          status: 0,
          error,
          ms: 0,
        });
      };
      socket.addEventListener("open", () => settle(false, true, ""));
      socket.addEventListener("error", () => settle(true, false, "error"));
      socket.addEventListener("close", () => settle(true, false, "closed"));
    } else {
      record({
        kind: "websocket",
        method: "WS",
        url: String(url).slice(0, 180),
        bytesSent: 0,
        external: false,
        blocked: false,
        ok: true,
        status: 0,
        error: "",
        ms: 0,
      });
    }
    const originalSocketSend = socket.send.bind(socket);
    socket.send = function shadowSocketSend(data) {
      const size = bodySize(data);
      state.bytesSent += size;
      emit();
      return originalSocketSend(data);
    };
    return socket;
  }
  ShadowWebSocket.prototype = OriginalWebSocket.prototype;
  ShadowWebSocket.CONNECTING = OriginalWebSocket.CONNECTING;
  ShadowWebSocket.OPEN = OriginalWebSocket.OPEN;
  ShadowWebSocket.CLOSING = OriginalWebSocket.CLOSING;
  ShadowWebSocket.CLOSED = OriginalWebSocket.CLOSED;
  window.WebSocket = ShadowWebSocket;

  if (navigator.sendBeacon) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function shadowBeacon(url, data) {
      const external = isExternal(url);
      const bytes = bodySize(data);
      try {
        const ok = originalBeacon(url, data);
        record({
          kind: "beacon",
          method: "BEACON",
          url: String(url).slice(0, 180),
          bytesSent: ok ? bytes : 0,
          external,
          blocked: !ok,
          ok,
          status: ok ? 200 : 0,
          error: ok ? "" : "rejected",
          ms: 0,
        });
        return ok;
      } catch (error) {
        record({
          kind: "beacon",
          method: "BEACON",
          url: String(url).slice(0, 180),
          bytesSent: 0,
          external,
          blocked: true,
          ok: false,
          status: 0,
          error: error && error.message ? String(error.message).slice(0, 200) : "blocked",
          ms: 0,
        });
        throw error;
      }
    };
  }

  function probeResult(kind, result, detail) {
    return { kind, result, detail: detail || "" };
  }

  async function leakTest() {
    const target = "https://example.com/shadow-leak-probe";
    const results = [];
    try {
      await window.fetch(target, { method: "POST", body: "shadow-leak", cache: "no-store", mode: "cors" });
      results.push(probeResult("fetch", "succeeded", "The request was allowed."));
    } catch (error) {
      results.push(probeResult("fetch", "blocked", error && error.message ? error.message : "blocked"));
    }

    results.push(
      await new Promise((resolve) => {
        try {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", target);
          xhr.timeout = 4000;
          xhr.onload = () => resolve(probeResult("xhr", "succeeded", `status ${xhr.status}`));
          xhr.onerror = () => resolve(probeResult("xhr", "blocked", "network error"));
          xhr.ontimeout = () => resolve(probeResult("xhr", "failed", "timeout"));
          xhr.send("shadow-leak");
        } catch (error) {
          resolve(probeResult("xhr", "blocked", error && error.message ? error.message : "blocked"));
        }
      }),
    );

    try {
      const socket = new WebSocket("wss://example.com/shadow-leak-probe");
      results.push(
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              socket.close();
            } catch {
              /* already closed */
            }
            resolve(
              probeResult(
                "websocket",
                socket.readyState === WebSocket.OPEN ? "succeeded" : "failed",
                `readyState ${socket.readyState}`,
              ),
            );
          }, 1500);
          socket.addEventListener("error", () => {
            clearTimeout(timer);
            resolve(probeResult("websocket", "blocked", "error event"));
          });
          socket.addEventListener("open", () => {
            clearTimeout(timer);
            try {
              socket.close();
            } catch {
              /* ignore */
            }
            resolve(probeResult("websocket", "succeeded", "opened"));
          });
        }),
      );
    } catch (error) {
      results.push(probeResult("websocket", "blocked", error && error.message ? error.message : "blocked"));
    }
    return results;
  }

  window.shadowNet = {
    getState: snapshot,
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    noteModelDownload: function (url) {
      record({ kind: "model", method: "GET", url: String(url).slice(0, 180), bytesSent: 0, external: true, model: true, blocked: false, ok: true, status: 200, error: "", ms: 0 });
    },
    leakTest,
  };
})();
