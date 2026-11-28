const FLAG = "shadow-sw-claimed";

export async function ensureServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  try {
    const base = import.meta.env.BASE_URL;
    await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
    // The first install precaches ~50 MB. Never keep the user on a blank page for that:
    // give the worker a few seconds to take over, otherwise start the app without it.
    const ready = await Promise.race([
      navigator.serviceWorker.ready.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
    ]);
    if (ready && !navigator.serviceWorker.controller && sessionStorage.getItem(FLAG) !== "1") {
      sessionStorage.setItem(FLAG, "1");
      location.reload();
      await new Promise(() => undefined);
    }
    // Controlled but not isolated (e.g. page came from the HTTP cache): one reload fixes it.
    if (navigator.serviceWorker.controller && !globalThis.crossOriginIsolated && sessionStorage.getItem(`${FLAG}-coi`) !== "1") {
      sessionStorage.setItem(`${FLAG}-coi`, "1");
      console.info("Shadow: reloading once to enable cross-origin isolation (multi-threaded WASM)");
      location.reload();
      await new Promise(() => undefined);
    }
    if (!globalThis.crossOriginIsolated) console.info("Shadow: not cross-origin isolated yet; WASM uses 1 thread until the next open");
  } catch (error) {
    console.error("Service worker registration failed", error);
  }
}
