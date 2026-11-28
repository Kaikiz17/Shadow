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
  } catch (error) {
    console.error("Service worker registration failed", error);
  }
}
