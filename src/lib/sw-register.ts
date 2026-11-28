const FLAG = "shadow-sw-claimed";

export async function ensureServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  try {
    const base = import.meta.env.BASE_URL;
    await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller && sessionStorage.getItem(FLAG) !== "1") {
      sessionStorage.setItem(FLAG, "1");
      location.reload();
      await new Promise(() => undefined);
    }
  } catch (error) {
    console.error("Service worker registration failed", error);
  }
}
