/// <reference lib="webworker" />
const ctx = self as unknown as DedicatedWorkerGlobalScope;

// Network guard: this worker may only read this site and Hugging Face, and only with body-less GETs.
const originalFetch = ctx.fetch.bind(ctx);
function allowedHost(url: URL): boolean {
  if (url.origin === ctx.location.origin) return true;
  const host = url.hostname;
  return host === "huggingface.co" || host.endsWith(".huggingface.co") || host === "hf.co" || host.endsWith(".hf.co");
}
ctx.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, ctx.location.href);
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (!allowedHost(url) || (method !== "GET" && method !== "HEAD") || (init && init.body != null)) {
    throw new TypeError("Blocked by Shadow: the model worker only downloads model files.");
  }
  if (url.origin !== ctx.location.origin) ctx.postMessage({ type: "net", url: url.href.slice(0, 180) });
  return originalFetch(input, init);
};


export {};
