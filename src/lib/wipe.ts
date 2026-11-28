import { deleteDatabase } from "./db";
import { cancelGeneration } from "./engine";

export async function clearSiteData(): Promise<void> {
  cancelGeneration();
  try {
    await deleteDatabase();
  } catch {
    /* still clear the rest */
  }
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  }
  if ("serviceWorker" in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  }
  localStorage.clear();
  sessionStorage.clear();
}

export async function wipeAndReload(): Promise<void> {
  await clearSiteData();
  location.replace("/");
}
